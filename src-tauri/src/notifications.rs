//! Prefer native Windows notifications and keep Explorer's balloon queue as
//! a fallback on systems without a working WinRT notification service.
mod icons;
mod persona;
mod sound;
mod toast;
use icons::Icon;
pub(crate) use persona::PERSONA_BYTES;
pub use toast::{identify, shutdown};

pub(crate) fn set_persona(pixels: Vec<u8>) {
    persona::set(pixels);
    toast::refresh_mark();
}

use std::{
    cell::RefCell,
    collections::VecDeque,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};
use windows_sys::Win32::UI::Shell::{
    Shell_NotifyIconW, NIF_INFO, NIIF_LARGE_ICON, NIIF_NOSOUND, NIIF_RESPECT_QUIET_TIME, NIIF_USER,
    NIM_MODIFY, NIN_BALLOONHIDE, NIN_BALLOONTIMEOUT, NIN_BALLOONUSERCLICK,
};

const MAX_PENDING: usize = 8;
const EXPIRY: Duration = Duration::from_secs(90);

#[derive(Clone)]
struct Notice {
    key: String,
    icon: Icon,
    title: [u16; 64],
    body: [u16; 256],
    created: Instant,
    sound: bool,
}

// Shell reports only the tray icon ID on activation. Submit one notice at a
// time so a later session cannot steal the click from a visible notification.
#[derive(Default)]
struct Queue {
    current: Option<(String, Instant)>,
    pending: VecDeque<Notice>,
}

impl Queue {
    fn enqueue(&mut self, notice: Notice) {
        // Explorer may restart without delivering a dismissal.
        if self
            .current
            .as_ref()
            .is_some_and(|(_, sent)| sent.elapsed() >= EXPIRY)
        {
            self.current = None;
        }
        self.pending
            .retain(|p| p.key != notice.key && p.created.elapsed() < EXPIRY);
        if self.pending.len() >= MAX_PENDING {
            self.pending.pop_front();
        }
        self.pending.push_back(notice);
    }

    fn next(&mut self) -> Option<Notice> {
        if self.current.is_some() {
            return None;
        }
        while let Some(notice) = self.pending.pop_front() {
            if notice.created.elapsed() < EXPIRY {
                self.current = Some((notice.key.clone(), Instant::now()));
                return Some(notice);
            }
        }
        None
    }

    fn finish(&mut self, code: u32) -> Option<String> {
        let (key, _) = self.current.take()?;
        (code == NIN_BALLOONUSERCLICK).then_some(key)
    }
}

// Both dispatch and the tray window callback run on the main event loop.
thread_local! {
    static NOTICES: RefCell<Queue> = RefCell::new(Queue::default());
}

pub(crate) fn wide<const N: usize>(text: &str) -> [u16; N] {
    let mut result = [0; N];
    let mut offset = 0;
    for ch in text.trim().chars() {
        if matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{fffe}' | '\u{ffff}')
        {
            continue;
        }
        let ch = if ch.is_control() { ' ' } else { ch };
        let end = offset + ch.len_utf16();
        if end >= N {
            break;
        }
        ch.encode_utf16(&mut result[offset..end]);
        offset = end;
    }
    result
}

fn fallback(app: &AppHandle, notice: Notice) -> Result<(), String> {
    NOTICES.with_borrow_mut(|queue| queue.enqueue(notice));
    show_next(app)
}

fn show_next(app: &AppHandle) -> Result<(), String> {
    let Some(notice) = NOTICES.with_borrow_mut(Queue::next) else {
        return Ok(());
    };
    // Never pass the session key to the shell. Release the queue borrow
    // before calling User32/Shell32, which can dispatch nested messages.
    let dark = icons::dark_background();
    let custom = persona::artwork(Some(notice.icon.name), dark);
    let icon = crate::tray::Icon::from_png(
        custom
            .as_ref()
            .map_or_else(|| notice.icon.png(dark), |a| a.png.as_slice()),
    );
    let send = || {
        crate::tray::data(app).is_some_and(|(mut data, _image)| {
            data.uFlags = NIF_INFO;
            data.szInfoTitle = notice.title;
            data.szInfo = notice.body;
            data.dwInfoFlags = NIIF_RESPECT_QUIET_TIME;
            if !notice.sound {
                data.dwInfoFlags |= NIIF_NOSOUND;
            }
            if let Some(icon) = &icon {
                data.hBalloonIcon = icon.handle();
                data.dwInfoFlags |= NIIF_USER | NIIF_LARGE_ICON;
            } else if !data.hIcon.is_null() {
                data.hBalloonIcon = data.hIcon;
                data.dwInfoFlags |= NIIF_USER;
            }
            // SAFETY: both icons stay alive for the call and the fully initialized
            // fixed-size strings in data are NUL-terminated through this call.
            unsafe { Shell_NotifyIconW(NIM_MODIFY, &data) != 0 }
        })
    };
    // Explorer may have discarded the icon before sending TaskbarCreated.
    let sent =
        (crate::tray::available(app) && send()) || (crate::tray::update(app, false) && send());
    if !sent {
        NOTICES.with_borrow_mut(|queue| *queue = Queue::default());
        return Err("Windows notification unavailable".into());
    }
    Ok(())
}

fn open(app: &AppHandle, key: String) {
    // Route to the owning conversation before activation clears its badge.
    let _ = app.emit("notification-open", key);
    crate::tray::show(app);
}

pub fn event(app: &AppHandle, code: u32) {
    if !matches!(
        code,
        NIN_BALLOONUSERCLICK | NIN_BALLOONTIMEOUT | NIN_BALLOONHIDE
    ) {
        return;
    }
    if let Some(key) = NOTICES.with_borrow_mut(|queue| queue.finish(code)) {
        open(app, key);
    }
    let _ = show_next(app);
}

// Acknowledging one session must not affect another window's notification.
#[tauri::command]
pub fn clear_notification(app: AppHandle, key: String) -> Result<(), String> {
    if std::env::var_os("CCG_TEST_DISABLE_NOTIFICATIONS").is_some() {
        return app
            .emit("ccg-notification-cleared", key)
            .map_err(|e| e.to_string());
    }
    let handle = app.clone();
    app.run_on_main_thread(move || {
        toast::dismiss(&key);
        let current = NOTICES.with_borrow_mut(|queue| {
            queue.pending.retain(|p| p.key != key);
            queue.current.as_ref().is_some_and(|(id, _)| id == &key)
        });
        if current {
            if let Some((mut data, _image)) = crate::tray::data(&handle) {
                // Empty NIF_INFO dismisses only this icon's balloon. Wait for
                // the shell's completion before assigning another click target.
                data.uFlags = NIF_INFO;
                unsafe {
                    Shell_NotifyIconW(NIM_MODIFY, &data);
                }
            }
        }
    })
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn notify_session(
    app: AppHandle,
    title: String,
    body: String,
    key: String,
    icon: Option<String>,
    sound: Option<bool>,
) -> Result<(), String> {
    if key.trim().is_empty()
        || key.len() > 512
        || key.chars().any(char::is_control)
        || body.trim().is_empty()
    {
        return Err("Invalid session notification".into());
    }
    let sound = sound.unwrap_or(true);
    let icon = Icon::resolve(icon.as_deref().unwrap_or_default());
    if std::env::var_os("CCG_TEST_DISABLE_NOTIFICATIONS").is_some() {
        return app
            .emit(
                "ccg-notification-test",
                serde_json::json!({ "key": key, "title": title, "body": body, "icon": icon.name, "sound": sound }),
            )
            .map_err(|e| e.to_string());
    }
    let notice = Notice {
        key,
        icon,
        title: wide(&title),
        body: wide(&body),
        created: Instant::now(),
        sound,
    };
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let result = match toast::show(&handle, &notice) {
            Ok(()) => Ok(()),
            Err(toast::Failure::Disabled) => Err("notifications_disabled".into()),
            Err(toast::Failure::Unavailable) => fallback(&handle, notice),
        };
        let _ = tx.try_send(result);
    })
    .map_err(|e| e.to_string())?;
    rx.recv().await.ok_or("Notification window closed")?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn notice(key: &str) -> Notice {
        Notice {
            key: key.into(),
            icon: Icon::resolve("done"),
            title: wide("CCG"),
            body: wide("Done"),
            created: Instant::now(),
            sound: true,
        }
    }

    #[test]
    fn bounded_utf16_preserves_characters_and_terminator() {
        assert_eq!(wide::<3>("中🧪"), ['中' as u16, 0, 0]);
        let value = wide::<5>("中🧪文末");
        assert_eq!(String::from_utf16(&value[..4]).unwrap(), "中🧪文");
        assert_eq!(value[4], 0);
        assert_eq!(wide::<5>("a\0b\u{202e}c"), [97, 32, 98, 99, 0]);
    }

    #[test]
    fn only_a_click_opens_the_session_that_owns_the_visible_notice() {
        let mut queue = Queue::default();
        queue.enqueue(notice("first"));
        assert_eq!(queue.next().unwrap().key, "first");
        queue.enqueue(notice("second"));
        queue.enqueue(notice("second"));
        assert!(queue.next().is_none());
        assert_eq!(queue.finish(NIN_BALLOONUSERCLICK).as_deref(), Some("first"));
        assert_eq!(queue.next().unwrap().key, "second");
        assert!(queue.finish(NIN_BALLOONTIMEOUT).is_none());
        assert!(queue.next().is_none());
        assert!(queue.finish(NIN_BALLOONUSERCLICK).is_none());
    }

    #[test]
    fn missing_shell_callback_cannot_block_future_notifications() {
        let expired = Instant::now() - EXPIRY;
        let mut queue = Queue {
            current: Some(("old".into(), expired)),
            ..Queue::default()
        };
        queue.enqueue(Notice {
            created: expired,
            ..notice("stale")
        });
        queue.enqueue(notice("new"));
        assert_eq!(queue.next().unwrap().key, "new");
        assert!(queue.finish(NIN_BALLOONHIDE).is_none());
        assert!(queue.next().is_none());
    }

    #[test]
    fn bounded_backlog_drops_older_waiting_items_without_changing_the_click_target() {
        let mut queue = Queue::default();
        queue.enqueue(notice("visible"));
        assert!(queue.next().is_some());
        for id in 0..=MAX_PENDING {
            queue.enqueue(notice(&id.to_string()));
        }
        assert_eq!(queue.pending.len(), MAX_PENDING);
        assert_eq!(
            queue.finish(NIN_BALLOONUSERCLICK).as_deref(),
            Some("visible")
        );
        assert_eq!(queue.next().unwrap().key, "1");
    }
}
