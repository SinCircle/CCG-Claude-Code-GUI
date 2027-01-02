//! The application is unpackaged. Register the display name and icon in the
//! current user's volatile hive, never a startup command or a COM server.
use super::{icons, sound, Notice, MAX_PENDING};
use std::{
    cell::{Cell, RefCell},
    collections::VecDeque,
    hash::{DefaultHasher, Hash, Hasher},
    path::Path,
    rc::Rc,
    time::{Duration, SystemTime},
};
use tauri::{AppHandle, Manager};
use windows::{
    core::{h, Error, IInspectable, Interface, HRESULT, HSTRING},
    Data::Xml::Dom::XmlDocument,
    Foundation::{DateTime, IReference, PropertyValue, TypedEventHandler},
    Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_SINGLETHREADED},
    UI::Notifications::{
        NotificationMirroring, NotificationSetting, ToastFailedEventArgs, ToastNotification,
        ToastNotificationManager, ToastNotifier,
    },
};
use windows_sys::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
use winreg::{
    enums::{KEY_QUERY_VALUE, KEY_SET_VALUE, REG_CREATED_NEW_KEY, REG_OPTION_VOLATILE},
    HKCU,
};

const APP_ID: &str = "SinCircle.CCG.Desktop";
// The title bar uses the registered identity, independent of ToastGeneric's
// optional body image. Give this transparent, full-color mark its own URI
// so Explorer need not reuse the old single-color glyph or dark tile.
const NOTIFICATION_MARK: &[u8] = include_bytes!("../../icons/notification.png");
const MARK_FILE: &str = "ccg-notification-color-v1.png";

fn install_mark(dir: &Path) -> std::io::Result<std::path::PathBuf> {
    if let Some(art) = super::persona::artwork(None, false) {
        return art.install(&dir.join("notification-icons-v2"));
    }
    icons::install(dir, MARK_FILE, NOTIFICATION_MARK)
}

// Re-register the attribution icon with the next real notification.
// Existing toasts keep their own activation handlers.
pub(super) fn refresh_mark() {
    CLIENT.take();
}

pub fn identify() {
    if std::env::var_os("CCG_TEST_DISABLE_NOTIFICATIONS").is_none() {
        // SAFETY: the ID is a NUL-terminated, immutable string for this call.
        unsafe { SetCurrentProcessExplicitAppUserModelID(HSTRING::from(APP_ID).as_ptr()) };
    }
}

#[derive(Debug, PartialEq)]
pub(super) enum Failure {
    Disabled,
    Unavailable,
}

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        match error.code() {
            // E_ACCESSDENIED and ERROR_ACCESS_DISABLED_BY_POLICY.
            code if code == HRESULT::from_win32(5) || code == HRESULT::from_win32(1260) => {
                Self::Disabled
            }
            _ => Self::Unavailable,
        }
    }
}

struct Apartment;
impl Apartment {
    fn new() -> windows::core::Result<Self> {
        // SAFETY: CCG's WebView runs on an STA. Balance every successful
        // initialization, including S_FALSE, on this same message-loop thread.
        unsafe { RoInitialize(RO_INIT_SINGLETHREADED)? };
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { RoUninitialize() }
    }
}

struct Client {
    notifier: ToastNotifier,
    _apartment: Apartment,
}
impl Client {
    fn new(dir: Option<&Path>) -> Result<Self, Failure> {
        let apartment = Apartment::new()?;
        let (key, disposition) = HKCU
            .create_subkey_with_options_flags(
                format!(r"Software\Classes\AppUserModelId\{APP_ID}"),
                REG_OPTION_VOLATILE,
                KEY_QUERY_VALUE | KEY_SET_VALUE,
            )
            .map_err(|_| Failure::Unavailable)?;
        if disposition == REG_CREATED_NEW_KEY {
            key.set_value("DisplayName", &"CCG")
                .map_err(|_| Failure::Unavailable)?;
        } else if key.get_value::<String, _>("DisplayName").ok().as_deref() != Some("CCG")
            || key.get_raw_value("CustomActivator").is_ok()
        {
            return Err(Failure::Unavailable);
        }
        let _ = key.set_value("ShowInSettings", &1u32);
        if let Some(icon) = dir.and_then(|dir| install_mark(dir).ok()) {
            let _ = key.set_value("IconUri", &icon.as_os_str());
            let _ = key.set_value("IconBackgroundColor", &"0");
        }
        Ok(Self {
            notifier: ToastNotificationManager::CreateToastNotifierWithId(&APP_ID.into())?,
            _apartment: apartment,
        })
    }
}

struct Visible {
    id: u64,
    notice: Notice,
    // Keep the event source alive alongside its in-process activation handler.
    toast: ToastNotification,
}
thread_local! {
    static CLIENT: RefCell<Option<Rc<Client>>> = const { RefCell::new(None) };
    static CLOSED: Cell<bool> = const { Cell::new(false) };
    static NEXT: Cell<u64> = const { Cell::new(0) };
    static VISIBLE: RefCell<VecDeque<Visible>> = const { RefCell::new(VecDeque::new()) };
}

// Keep the apartment alive for the duration of each call. Never hold a
// RefCell borrow across WinRT calls: they may dispatch nested messages.
fn current() -> Option<Rc<Client>> {
    CLIENT.with_borrow(Clone::clone)
}

fn acquire(create: impl FnOnce() -> Result<Client, Failure>) -> Result<Rc<Client>, Failure> {
    if let Some(client) = current() {
        return Ok(client);
    }
    if CLOSED.get() {
        return Err(Failure::Disabled);
    }
    let created = Rc::new(create()?);
    if CLOSED.get() {
        return Err(Failure::Disabled);
    }
    Ok(current().unwrap_or_else(|| {
        CLIENT.set(Some(created.clone()));
        created
    }))
}

fn check(setting: NotificationSetting) -> Result<(), Failure> {
    (setting == NotificationSetting::Enabled)
        .then_some(())
        .ok_or(Failure::Disabled)
}

fn take(id: u64) -> Option<Notice> {
    let item = VISIBLE.with_borrow_mut(|items| {
        let index = items.iter().position(|item| item.id == id)?;
        items.remove(index)
    })?;
    Some(item.notice)
}

fn remember(item: Visible) -> Option<Visible> {
    VISIBLE.with_borrow_mut(|items| {
        let previous = items
            .iter()
            .position(|old| old.notice.key == item.notice.key);
        let old = if let Some(index) = previous {
            items.remove(index)
        } else if items.len() >= MAX_PENDING {
            items.pop_front()
        } else {
            None
        };
        items.push_back(item);
        old
    })
}

fn group() -> HSTRING {
    format!("ccg{:x}", std::process::id()).into()
}

fn tag(key: &str) -> HSTRING {
    let mut hasher = DefaultHasher::new();
    key.hash(&mut hasher);
    format!("{:016x}", hasher.finish()).into()
}

fn content(
    notice: &Notice,
    silent: bool,
    dir: Option<&Path>,
) -> windows::core::Result<XmlDocument> {
    let doc = XmlDocument::new()?;
    doc.LoadXml(h!(r#"<toast duration="short"><visual><binding template="ToastGeneric"><text hint-wrap="true" hint-maxLines="2"/><text hint-wrap="true" hint-maxLines="4"/></binding></visual></toast>"#))?;
    // Keep the app mark in the attribution area. An unavailable local cache
    // must never prevent the text, activation or sound from being delivered.
    if let Some(uri) = dir.and_then(|dir| notice.icon.uri(dir, icons::dark_background())) {
        let image = doc.CreateElement(h!("image"))?;
        image.SetAttribute(h!("placement"), h!("appLogoOverride"))?;
        image.SetAttribute(h!("src"), &HSTRING::from(uri.as_str()))?;
        image.SetAttribute(h!("alt"), h!(""))?;
        doc.GetElementsByTagName(h!("binding"))?
            .Item(0)?
            .AppendChild(&image)?;
    }
    if silent {
        let audio = doc.CreateElement(h!("audio"))?;
        audio.SetAttribute(h!("silent"), h!("true"))?;
        doc.DocumentElement()?.AppendChild(&audio)?;
    }
    let nodes = doc.GetElementsByTagName(h!("text"))?;
    for (i, value) in [&notice.title[..], &notice.body[..]].iter().enumerate() {
        let end = value.iter().position(|c| *c == 0).unwrap_or(value.len());
        let text = doc.CreateTextNode(&HSTRING::from_wide(&value[..end]))?;
        nodes.Item(i as u32)?.AppendChild(&text)?;
    }
    Ok(doc)
}

// WinRT callbacks may arrive on a worker. Always consume the original
// delivery once on CCG's main thread, never guess by the last active tab.
fn complete(app: &AppHandle, id: u64, failure: Option<Failure>) {
    let main = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(client) = current() else { return };
        let Some(mut notice) = take(id) else { return };
        match failure {
            None => super::open(&main, notice.key),
            Some(Failure::Unavailable) => {
                if matches!(client.notifier.Setting(), Ok(NotificationSetting::Enabled)) {
                    // A late failure can arrive after the chime has played.
                    notice.sound = false;
                    let _ = super::fallback(&main, notice);
                }
            }
            Some(Failure::Disabled) => {}
        }
    });
}

fn prepare(
    notice: &Notice,
    chime: bool,
    dir: Option<&Path>,
) -> windows::core::Result<ToastNotification> {
    let toast =
        ToastNotification::CreateToastNotification(&content(notice, !notice.sound || chime, dir)?)?;
    toast.SetTag(&tag(&notice.key))?;
    toast.SetGroup(&group())?;
    let _ = toast.SetNotificationMirroring(NotificationMirroring::Disabled);
    let _ = toast.SetExpiresOnReboot(true);
    // WinRT DateTime uses 100 ns ticks since 1601-01-01.
    let expiry = SystemTime::now() + Duration::from_secs(4 * 3600);
    if let Ok(since_epoch) = expiry.duration_since(SystemTime::UNIX_EPOCH) {
        let value = PropertyValue::CreateDateTime(DateTime {
            UniversalTime: 116_444_736_000_000_000 + (since_epoch.as_nanos() / 100) as i64,
        })?;
        toast.SetExpirationTime(&value.cast::<IReference<DateTime>>()?)?;
    }
    Ok(toast)
}

// Windows can return ERROR_NOT_FOUND for Setting until this sender's
// first Show. Never enqueue a second balloon if the toast was accepted.
fn submit(notifier: &ToastNotifier, toast: &ToastNotification) -> Result<(), Failure> {
    notifier.Show(toast)?;
    match notifier.Setting() {
        Ok(setting) => check(setting),
        Err(error) => match Failure::from(error) {
            Failure::Disabled => Err(Failure::Disabled),
            Failure::Unavailable => Ok(()),
        },
    }
}

pub(super) fn show(app: &AppHandle, notice: &Notice) -> Result<(), Failure> {
    let dir = app.path().app_local_data_dir().ok();
    let client = acquire(|| Client::new(dir.as_deref()))?;
    let notifier = &client.notifier;
    let chime = notice.sound && sound::can_play(APP_ID);
    let toast = prepare(notice, chime, dir.as_deref())?;
    let id = NEXT.with(|next| next.replace(next.get() + 1));
    let target = app.clone();
    toast.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(
        move |_, _| {
            complete(&target, id, None);
            Ok(())
        },
    ))?;
    let target = app.clone();
    toast.Failed(
        &TypedEventHandler::<ToastNotification, ToastFailedEventArgs>::new(move |_, args| {
            let error = args
                .as_ref()
                .and_then(|args| args.ErrorCode().ok())
                .map(|hr| Failure::from(Error::from_hresult(hr)))
                .unwrap_or(Failure::Unavailable);
            complete(&target, id, Some(error));
            Ok(())
        }),
    )?;
    if CLOSED.get() {
        return Err(Failure::Disabled);
    }
    if let Some(previous) = remember(Visible {
        id,
        notice: notice.clone(),
        toast: toast.clone(),
    }) {
        // Matching tags replace each other in Windows. Explicitly retire an
        // unrelated toast when its in-memory click target is evicted.
        if previous.notice.key != notice.key {
            let _ = notifier.Hide(&previous.toast);
        }
    }
    if let Err(error) = submit(notifier, &toast) {
        // A synchronous Failed callback may already have handled this ID.
        if take(id).is_some() {
            return Err(error);
        }
    } else if chime {
        // Show can dispatch a failure, dismissal or click before returning.
        if VISIBLE.with_borrow(|items| items.iter().any(|item| item.id == id)) {
            sound::play();
        }
    }
    Ok(())
}

pub(super) fn dismiss(key: &str) {
    let Some(client) = current() else { return };
    let item = VISIBLE.with_borrow_mut(|items| {
        let index = items.iter().position(|item| item.notice.key == key)?;
        items.remove(index)
    });
    let Some(item) = item else { return };
    let _ = client.notifier.Hide(&item.toast);
    if let Ok(history) = ToastNotificationManager::History() {
        let _ = history.RemoveGroupedTagWithId(&tag(key), &group(), &APP_ID.into());
    }
}

pub fn shutdown() {
    // Thread-local destructors run during DLL detach, too late for WinRT.
    // Detach first so callbacks cannot reacquire the notifier during teardown.
    CLOSED.set(true);
    let client = CLIENT.take();
    let _retired = VISIBLE.take();
    if client.is_none() {
        return;
    }
    if let Ok(history) = ToastNotificationManager::History() {
        let _ = history.RemoveGroupWithId(&group(), &APP_ID.into());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notifications::{wide, Icon};
    use std::time::Instant;

    #[test]
    fn notification_mark_is_distinct_and_repairs_a_stale_copy() {
        let dir = std::env::temp_dir().join(format!("ccg-toast-mark-{}", std::process::id()));
        let file = install_mark(&dir).unwrap();
        assert_ne!(NOTIFICATION_MARK, include_bytes!("../../icons/icon.png"));
        assert_eq!(&NOTIFICATION_MARK[16..24], &[0, 0, 0, 96, 0, 0, 0, 96]);
        assert_eq!(NOTIFICATION_MARK[25], 6); // RGBA
        std::fs::write(&file, b"stale").unwrap();
        assert_eq!(
            std::fs::read(install_mark(&dir).unwrap()).unwrap(),
            NOTIFICATION_MARK
        );
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    // Build real WinRT objects in memory. No notifier, registration, or popup.
    fn item(id: u64, key: &str) -> Visible {
        let notice = Notice {
            key: key.to_owned(),
            icon: Icon::resolve("done"),
            title: wide("CCG · 会话完成"),
            body: wide("A & <action/> 🧪\u{202e}"),
            created: Instant::now(),
            sound: true,
        };
        Visible {
            id,
            toast: prepare(&notice, false, None).unwrap(),
            notice,
        }
    }

    // Match the app's single UI apartment. Tearing down WinRT between
    // assertions can invalidate cached activation factories in this process.
    #[test]
    fn in_memory_toast_lifecycle() {
        let _runtime = Apartment::new().unwrap();
        toast_contains_only_literal_text_and_a_per_session_tag();
        task_image_uses_a_local_uri_and_falls_back_to_text();
        muting_and_custom_playback_silence_the_shell();
        out_of_order_clicks_and_failures_resolve_each_delivery_once();
        shutdown_retires_pending_toasts_and_blocks_late_delivery();
    }

    fn task_image_uses_a_local_uri_and_falls_back_to_text() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("通知 & icons #1");
        let mut original = item(1, "private-session").notice;
        original.icon = Icon::resolve("write");
        let toast = prepare(&original, true, Some(&dir)).unwrap();
        let path = task_image(&toast);
        let dark = icons::dark_background();
        let file = if dark { "write-dark.png" } else { "write.png" };
        assert_eq!(path, dir.join("notification-icons-v2").join(file));
        assert_eq!(std::fs::read(&path).unwrap(), original.icon.png(dark));
        assert_silent(toast);
        let plain = content(&original, false, Some(&path)).unwrap();
        assert_eq!(
            plain
                .GetElementsByTagName(h!("image"))
                .unwrap()
                .Length()
                .unwrap(),
            0
        );
        assert_eq!(
            plain
                .GetElementsByTagName(h!("text"))
                .unwrap()
                .Length()
                .unwrap(),
            2
        );
    }

    fn task_image(toast: &ToastNotification) -> std::path::PathBuf {
        let doc = toast.Content().unwrap();
        let images = doc.GetElementsByTagName(h!("image")).unwrap();
        assert_eq!(images.Length().unwrap(), 1);
        let image = images.Item(0).unwrap();
        assert_eq!(image.ParentNode().unwrap().NodeName().unwrap(), "binding");
        let attrs = image.Attributes().unwrap();
        assert_eq!(
            attrs
                .GetNamedItem(h!("placement"))
                .unwrap()
                .InnerText()
                .unwrap(),
            "appLogoOverride"
        );
        let src = attrs
            .GetNamedItem(h!("src"))
            .unwrap()
            .InnerText()
            .unwrap()
            .to_string();
        let url = tauri::Url::parse(&src).unwrap();
        assert_eq!(url.scheme(), "file");
        assert!(url.fragment().is_none());
        url.to_file_path().unwrap()
    }

    fn shutdown_retires_pending_toasts_and_blocks_late_delivery() {
        remember(item(1, "pending"));
        shutdown();
        shutdown();
        assert!(take(1).is_none());
        assert!(matches!(
            acquire(|| panic!("a late request must not initialize WinRT")),
            Err(Failure::Disabled)
        ));
    }

    fn toast_contains_only_literal_text_and_a_per_session_tag() {
        let toast = item(1, "private-session").toast;
        let doc = toast.Content().unwrap();
        let texts = doc.GetElementsByTagName(h!("text")).unwrap();
        assert_eq!(texts.Length().unwrap(), 2);
        assert_eq!(
            texts.Item(1).unwrap().InnerText().unwrap(),
            "A & <action/> 🧪"
        );
        assert_eq!(
            doc.GetElementsByTagName(h!("action"))
                .unwrap()
                .Length()
                .unwrap(),
            0
        );
        assert!(!doc
            .GetXml()
            .unwrap()
            .to_string()
            .contains("private-session"));
        assert_eq!(toast.Tag().unwrap(), tag("private-session"));
        assert_ne!(toast.Tag().unwrap(), tag("other"));
        assert_eq!(toast.Group().unwrap(), group());
    }

    fn muting_and_custom_playback_silence_the_shell() {
        let mut original = item(1, "audio");
        let system = original.toast.Content().unwrap();
        assert_eq!(
            system
                .GetElementsByTagName(h!("audio"))
                .unwrap()
                .Length()
                .unwrap(),
            0
        );
        assert_silent(prepare(&original.notice, true, None).unwrap());
        original.notice.sound = false;
        assert_silent(prepare(&original.notice, false, None).unwrap());
    }

    fn assert_silent(toast: ToastNotification) {
        let doc = toast.Content().unwrap();
        let audio = doc.GetElementsByTagName(h!("audio")).unwrap();
        assert_eq!(audio.Length().unwrap(), 1);
        let node = audio.Item(0).unwrap();
        assert_eq!(
            node.Attributes()
                .unwrap()
                .GetNamedItem(h!("silent"))
                .unwrap()
                .InnerText()
                .unwrap(),
            "true"
        );
        assert!(node.Attributes().unwrap().GetNamedItem(h!("src")).is_err());
    }

    fn out_of_order_clicks_and_failures_resolve_each_delivery_once() {
        assert!(remember(item(1, "first")).is_none());
        assert!(remember(item(2, "second")).is_none());
        assert_eq!(remember(item(3, "first")).unwrap().id, 1);
        assert!(take(1).is_none());
        assert_eq!(take(3).unwrap().key, "first");
        assert!(take(3).is_none());
        assert_eq!(take(2).unwrap().key, "second");
    }

    #[test]
    #[ignore = "submits a silent notification to the local Windows notification center"]
    fn local_silent_notification() {
        identify();
        let client = Client::new(None).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let toast = prepare(
            &Notice {
                key: "local-silent-probe".into(),
                icon: Icon::resolve("plan"),
                title: wide("CCG"),
                body: wide("系统通知测试"),
                created: Instant::now(),
                sound: false,
            },
            false,
            Some(dir.path()),
        )
        .unwrap();
        toast.SetSuppressPopup(true).unwrap();
        let history = ToastNotificationManager::History().unwrap();
        let app_id = HSTRING::from(APP_ID);
        let probe_tag = toast.Tag().unwrap();
        let probe_group = toast.Group().unwrap();
        let sent = submit(&client.notifier, &toast);
        let probe = || {
            std::thread::sleep(Duration::from_millis(100));
            history.GetHistoryWithId(&app_id).ok().and_then(|items| {
                items.into_iter().find(|row| {
                    row.Group().as_ref().ok() == Some(&probe_group)
                        && row.Tag().as_ref().ok() == Some(&probe_tag)
                })
            })
        };
        let found = (0..30).find_map(|_| probe());
        history
            .RemoveGroupedTagWithId(&probe_tag, &probe_group, &app_id)
            .unwrap();
        sent.unwrap();
        let found = found.expect("Windows did not retain the test notification");
        assert!(
            (0..30).any(|_| probe().is_none()),
            "Test notification was not withdrawn"
        );
        assert_eq!(task_image(&found), task_image(&toast));
        assert_silent(found);
    }

    #[test]
    fn policy_and_user_blocks_never_select_the_balloon_fallback() {
        assert_eq!(check(NotificationSetting::Enabled), Ok(()));
        for setting in [
            NotificationSetting::DisabledForApplication,
            NotificationSetting::DisabledForUser,
            NotificationSetting::DisabledByGroupPolicy,
            NotificationSetting::DisabledByManifest,
        ] {
            assert_eq!(check(setting), Err(Failure::Disabled));
        }
        for code in [5, 1260] {
            assert_eq!(
                Failure::from(Error::from_hresult(HRESULT::from_win32(code))),
                Failure::Disabled
            );
        }
    }
}
