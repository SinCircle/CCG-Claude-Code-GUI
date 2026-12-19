//! One notification-area icon owns both the background controls and session
//! notifications. It belongs to the main HWND and never keeps an extra window alive.
use std::{
    mem::size_of,
    ptr::{null, null_mut},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use tauri::{image::Image, AppHandle, Emitter, Manager};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM},
        UI::{Shell::*, WindowsAndMessaging::*},
    },
};

const CALLBACK: u32 = WM_APP + 0x434;
const CHECK_ACTIVATION: u32 = WM_APP + 0x435;
const ICON_ID: u32 = 1;
const KEY_SELECT: u32 = NIN_SELECT | NINF_KEY;

struct Icon(isize);
impl Drop for Icon {
    fn drop(&mut self) {
        // Only handles created by CreateIcon are stored here.
        unsafe {
            DestroyIcon(self.0 as HICON);
        }
    }
}

fn badge(pixels: &mut [u8], width: u32, height: u32) {
    let size = width.min(height) as f32;
    let radius = size * 0.145;
    let inset = size * 0.19;
    for (i, pixel) in pixels.chunks_exact_mut(4).enumerate() {
        let x = (i as u32 % width) as f32 + 0.5 - (width as f32 - inset);
        let y = (i as u32 / width) as f32 + 0.5 - inset;
        let distance = x.hypot(y);
        if distance < radius + size * 0.06 {
            // A clear rim separates the badge from the underlying orange mark
            // without a light or dark outline tied to one taskbar theme.
            let alpha = (radius + 0.5 - distance).clamp(0., 1.);
            pixel.copy_from_slice(&[218, 56, 48, 255].map(|c| (c as f32 * alpha) as u8));
        }
    }
}

// The Windows taskbar scales a separate square overlay into the corner of
// the application icon. Keep the center opaque with a fine contrasting rim.
fn taskbar_dot() -> Image<'static> {
    const SIZE: u32 = 16;
    let mut pixels = vec![0u8; (SIZE * SIZE * 4) as usize];
    for (i, pixel) in pixels.chunks_exact_mut(4).enumerate() {
        let x = (i as u32 % SIZE) as f32 - 7.5;
        let y = (i as u32 / SIZE) as f32 - 7.5;
        let distance = x.hypot(y);
        let rim = (distance - 4.25).clamp(0., 1.);
        let alpha = (6.0 - distance).clamp(0., 1.);
        if alpha > 0.0 {
            let channel = |c: f32| (c + (255. - c) * rim) as u8;
            pixel.copy_from_slice(&[
                channel(218.),
                channel(56.),
                channel(48.),
                (255. * alpha) as u8,
            ]);
        }
    }
    Image::new_owned(pixels, SIZE, SIZE)
}

fn set_taskbar_unread(app: &AppHandle, unread: bool) {
    if let Some(window) = app.get_webview_window("main") {
        if let Err(error) = window.set_overlay_icon(unread.then(taskbar_dot)) {
            eprintln!("CCG taskbar overlay: {error}");
        } else if std::env::var_os("CCG_TEST_DISABLE_NOTIFICATIONS").is_some() {
            let _ = app.emit("ccg-overlay-test", unread);
        }
    }
}

fn icon(source: &Image<'_>, unread: bool) -> Option<Icon> {
    let (w, h) = (source.width(), source.height());
    let mut pixels = source.rgba().to_vec();
    if unread {
        badge(&mut pixels, w, h);
    }
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2); // Win32 uses BGRA.
    }
    let mask = vec![0u8; (w.div_ceil(16) * 2 * h) as usize];
    // CreateIcon copies both the word-aligned monochrome mask and the 32-bit pixels.
    let handle = unsafe {
        CreateIcon(
            null_mut(),
            w as i32,
            h as i32,
            1,
            32,
            mask.as_ptr(),
            pixels.as_ptr(),
        )
    };
    if handle.is_null() {
        None
    } else {
        Some(Icon(handle as isize))
    }
}

fn tooltip(text: &str) -> [u16; 128] {
    crate::notifications::wide(if text.trim().is_empty() { "CCG" } else { text })
}

struct Tray {
    hwnd: isize,
    taskbar_created: u32,
    normal: Icon,
    unread: Icon,
    zh: AtomicBool,
    registered: AtomicBool,
    menu_open: AtomicBool,
    status: Mutex<(bool, [u16; 128])>,
}

pub fn data(app: &AppHandle) -> Option<NOTIFYICONDATAW> {
    let tray = app.try_state::<Tray>()?;
    Some(NOTIFYICONDATAW {
        cbSize: size_of::<NOTIFYICONDATAW>() as u32,
        uID: ICON_ID,
        hWnd: tray.hwnd as HWND,
        hIcon: tray.normal.0 as HICON,
        ..Default::default()
    })
}

pub(crate) fn update(app: &AppHandle, register: bool) -> bool {
    let Some(mut info) = data(app) else {
        return false;
    };
    let tray = app.state::<Tray>();
    let (unread, tip) = *tray.status.lock().unwrap_or_else(|e| e.into_inner());
    info.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP;
    info.uCallbackMessage = CALLBACK;
    info.szTip = tip;
    if unread {
        info.hIcon = tray.unread.0 as HICON;
    }
    // Explorer can restart while CCG is hidden. Re-register the same ID,
    // preserving both the unread badge and the last localized tooltip.
    let ok = unsafe {
        if !register && Shell_NotifyIconW(NIM_MODIFY, &info) != 0 {
            true
        } else if Shell_NotifyIconW(NIM_ADD, &info) != 0 {
            info.Anonymous.uVersion = NOTIFYICON_VERSION_4;
            Shell_NotifyIconW(NIM_SETVERSION, &info);
            true
        } else {
            false
        }
    };
    tray.registered.store(ok, Ordering::Relaxed);
    ok
}

pub fn available(app: &AppHandle) -> bool {
    app.try_state::<Tray>()
        .is_some_and(|t| t.registered.load(Ordering::Relaxed))
        || update(app, true)
}

#[tauri::command]
pub fn tray_status(
    app: AppHandle,
    unread: bool,
    title: String,
    lang: String,
) -> Result<(), &'static str> {
    let Some(tray) = app.try_state::<Tray>() else {
        set_taskbar_unread(&app, unread);
        return Err("tray_unavailable");
    };
    tray.zh.store(lang == "zh", Ordering::Relaxed);
    let next = (unread, tooltip(&title));
    let mut status = tray.status.lock().unwrap_or_else(|e| e.into_inner());
    if *status == next && tray.registered.load(Ordering::Relaxed) {
        return Ok(());
    }
    let changed = status.0 != unread;
    *status = next;
    drop(status);
    if changed {
        set_taskbar_unread(&app, unread);
    }
    update(&app, false).then_some(()).ok_or("tray_unavailable")
}

// WebView2 focus can move between controls and can survive minimization.
// Use the top-level window both when a result arrives and on reactivation.
fn foreground(app: &AppHandle, hwnd: HWND) -> bool {
    if app
        .try_state::<Tray>()
        .is_some_and(|t| t.menu_open.load(Ordering::Relaxed))
    {
        return false;
    }
    unsafe { GetForegroundWindow() == hwnd && IsWindowVisible(hwnd) != 0 && IsIconic(hwnd) == 0 }
}

#[tauri::command]
pub fn window_in_foreground(window: tauri::Window) -> bool {
    window
        .hwnd()
        .is_ok_and(|hwnd| foreground(window.app_handle(), hwnd.0))
}

pub fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        if window.is_minimized().unwrap_or(false) {
            let _ = window.unminimize();
        }
        let _ = window.set_focus();
    }
}

fn popup(app: &AppHandle, hwnd: HWND) {
    let zh = app.state::<Tray>().zh.load(Ordering::Relaxed);
    let mut point = POINT::default();
    // The native menu is local to this invocation. Never hold a state lock
    // across TrackPopupMenu: its modal loop can dispatch other window messages.
    let choice = unsafe {
        if GetCursorPos(&mut point) == 0 {
            return;
        }
        let menu = CreatePopupMenu();
        if menu.is_null() {
            return;
        }
        AppendMenuW(
            menu,
            MF_STRING,
            1,
            if zh { w!("显示 CCG") } else { w!("Show CCG") },
        );
        AppendMenuW(menu, MF_SEPARATOR, 0, null());
        AppendMenuW(
            menu,
            MF_STRING,
            2,
            if zh {
                w!("完全退出")
            } else {
                w!("Quit CCG")
            },
        );
        let tray = app.state::<Tray>();
        tray.menu_open.store(true, Ordering::Relaxed);
        SetForegroundWindow(hwnd);
        let choice = TrackPopupMenu(
            menu,
            TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON,
            point.x,
            point.y,
            0,
            hwnd,
            null(),
        );
        tray.menu_open.store(false, Ordering::Relaxed);
        DestroyMenu(menu);
        PostMessageW(hwnd, WM_NULL, 0, 0);
        choice
    };
    match choice {
        1 => show(app),
        2 => {
            // The frontend confirms active sessions or unsent text, then
            // destroys the window, bypassing CloseRequested.
            let _ = app.emit("ccg-exit", ());
        }
        _ => {}
    }
}

// v4 packs the icon ID into LPARAM. If the shell didn't negotiate v4, it
// uses WPARAM for the ID and supplies ordinary mouse messages instead.
fn event_code(w: WPARAM, l: LPARAM) -> u32 {
    let code = l as u32;
    if code >> 16 == ICON_ID {
        return code & 0xffff;
    }
    if w != ICON_ID as usize {
        return 0;
    }
    match code {
        WM_LBUTTONUP => NIN_SELECT,
        WM_RBUTTONUP => WM_CONTEXTMENU,
        _ => code,
    }
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
    restart: usize,
    context: usize,
) -> LRESULT {
    // SetWindowSubclass owns this boxed handle until WM_NCDESTROY. Clone it
    // before callbacks that may dispatch nested events or close the window.
    let ptr = context as *mut AppHandle;
    if msg == WM_NCDESTROY {
        RemoveWindowSubclass(hwnd, Some(window_proc), restart);
        let app = Box::from_raw(ptr);
        if let Some(info) = data(&app) {
            Shell_NotifyIconW(NIM_DELETE, &info);
        }
    } else if msg == WM_ACTIVATE && (w & 0xffff) != WA_INACTIVE as usize {
        // Wait for the native restore/activation to finish, even if the
        // minimized WebView is not scheduling animation frames.
        PostMessageW(hwnd, CHECK_ACTIVATION, 0, 0);
    } else if msg == CHECK_ACTIVATION {
        let app = (*ptr).clone();
        if foreground(&app, hwnd) {
            let _ = app.emit("ccg-shown", ());
        }
        return 0;
    } else if msg == CALLBACK {
        let app = (*ptr).clone();
        match event_code(w, l) {
            NIN_SELECT | KEY_SELECT => show(&app),
            WM_CONTEXTMENU => popup(&app, hwnd),
            code @ (NIN_BALLOONUSERCLICK | NIN_BALLOONHIDE | NIN_BALLOONTIMEOUT) => {
                crate::notifications::event(&app, code)
            }
            _ => {}
        }
        return 0;
    } else if restart != 0 && msg as usize == restart {
        let app = (*ptr).clone();
        update(&app, true);
    } else if msg >= 0xc000 {
        // Explorer also recreates the taskbar button after a hidden window returns.
        let app = &*ptr;
        if let Some(tray) = app.try_state::<Tray>() {
            if msg == tray.taskbar_created {
                let unread = tray.status.lock().unwrap_or_else(|e| e.into_inner()).0;
                if unread {
                    set_taskbar_unread(app, true);
                }
            }
        }
    }
    DefSubclassProc(hwnd, msg, w, l)
}

pub fn install(app: &tauri::App) {
    let Some(hwnd) = app
        .get_webview_window("main")
        .and_then(|win| win.hwnd().ok())
    else {
        return;
    };
    let Some(image) = app.default_window_icon() else {
        return;
    };
    let (Some(normal), Some(unread)) = (icon(image, false), icon(image, true)) else {
        return;
    };
    let handle = Box::into_raw(Box::new(app.handle().clone()));
    // setup runs on the main window's owning thread. If subclass installation
    // fails, normal close behavior remains available instead of hiding forever.
    unsafe {
        let restart = RegisterWindowMessageW(w!("TaskbarCreated")) as usize;
        if SetWindowSubclass(hwnd.0, Some(window_proc), restart, handle as usize) == 0 {
            drop(Box::from_raw(handle));
            return;
        }
    }
    app.manage(Tray {
        hwnd: hwnd.0 as isize,
        taskbar_created: unsafe { RegisterWindowMessageW(w!("TaskbarButtonCreated")) },
        normal,
        unread,
        zh: AtomicBool::new(true),
        registered: AtomicBool::new(false),
        menu_open: AtomicBool::new(false),
        status: Mutex::new((false, tooltip("CCG"))),
    });
    update(app.handle(), true);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_click_menu_and_notification_events_for_the_owned_icon() {
        for code in [
            NIN_SELECT,
            KEY_SELECT,
            WM_CONTEXTMENU,
            NIN_BALLOONUSERCLICK,
            NIN_BALLOONTIMEOUT,
        ] {
            assert_eq!(event_code(345, ((ICON_ID << 16) | code) as isize), code);
        }
        assert_eq!(event_code(1, WM_LBUTTONUP as isize), NIN_SELECT);
        assert_eq!(event_code(1, WM_RBUTTONUP as isize), WM_CONTEXTMENU);
        assert_eq!(event_code(2, WM_LBUTTONUP as isize), 0);
    }

    #[test]
    fn taskbar_overlay_is_a_single_dot_with_transparent_corners() {
        let image = taskbar_dot();
        assert_eq!((image.width(), image.height()), (16, 16));
        let at = |x: usize, y: usize| &image.rgba()[(y * 16 + x) * 4..][..4];
        assert_eq!(at(8, 8), &[218, 56, 48, 255]);
        for (x, y) in [(0, 0), (15, 0), (0, 15), (15, 15)] {
            assert_eq!(at(x, y)[3], 0);
        }
    }

    #[test]
    fn unread_mark_is_localized_to_top_right() {
        let mut rgba = vec![127; 32 * 32 * 4];
        badge(&mut rgba, 32, 32);
        let at = |x: usize, y: usize| &rgba[(y * 32 + x) * 4..][..4];
        assert_eq!(at(26, 6), &[218, 56, 48, 255]);
        assert_eq!(at(16, 16), &[127; 4]);
        assert_eq!(at(26, 26), &[127; 4]);
        assert_eq!(tooltip(" "), tooltip("CCG"));
    }
}
