//! Relaunch only the verified, installed file. Tauri's built-in restart replays
//! the original argv, which may contain an obsolete launch or resume request.
use super::portable;
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    os::windows::{fs::OpenOptionsExt, process::CommandExt},
    path::Path,
    process::{self, Command},
};
use tauri::Manager;
use windows_sys::Win32::{
    Foundation::{CloseHandle, HWND, RECT, WAIT_OBJECT_0},
    Storage::FileSystem::FILE_SHARE_READ,
    System::Threading::{OpenProcess, WaitForSingleObject, CREATE_NO_WINDOW, PROCESS_SYNCHRONIZE},
    UI::WindowsAndMessaging::*,
};

const WINDOW: &str = "CCG_UPDATE_WINDOW";

#[derive(Serialize, Deserialize)]
pub struct WindowState {
    parent: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) recovery_key: Option<String>,
    normal: [i32; 4],
    hidden: bool,
    minimized: bool,
    maximized: bool,
    focused: bool,
}

impl WindowState {
    fn capture(hwnd: HWND) -> Result<Self, &'static str> {
        let mut placement = WINDOWPLACEMENT {
            length: size_of::<WINDOWPLACEMENT>() as u32,
            ..Default::default()
        };
        // Query only the app's main HWND. Workspace coordinates preserve the
        // restore rectangle when minimized or maximized on another monitor.
        unsafe {
            if GetWindowPlacement(hwnd, &mut placement) == 0 {
                return Err("restart_failed");
            }
            let rect = placement.rcNormalPosition;
            Ok(Self {
                parent: process::id(),
                recovery_key: None,
                normal: [rect.left, rect.top, rect.right, rect.bottom],
                hidden: IsWindowVisible(hwnd) == 0,
                minimized: IsIconic(hwnd) != 0,
                maximized: IsZoomed(hwnd) != 0 || placement.flags & WPF_RESTORETOMAXIMIZED != 0,
                focused: GetForegroundWindow() == hwnd,
            })
        }
    }

    // Called before Tauri creates threads, windows or the single-instance mutex.
    pub fn take() -> Option<Self> {
        let json = env::var(WINDOW).ok()?;
        env::remove_var(WINDOW);
        let state: Self = serde_json::from_str(&json).ok()?;
        if state.parent != 0 && state.parent != process::id() {
            // Waiting for actual process exit also releases the old image and
            // WebView2 profile. The parent may have exited before OpenProcess.
            unsafe {
                let parent = OpenProcess(PROCESS_SYNCHRONIZE, 0, state.parent);
                if !parent.is_null() {
                    let result = WaitForSingleObject(parent, 30_000);
                    CloseHandle(parent);
                    if result != WAIT_OBJECT_0 {
                        // Do not forward an extra launch to a still-running instance.
                        process::exit(1);
                    }
                }
            }
        }
        Some(state)
    }

    fn placement(&self) -> WINDOWPLACEMENT {
        let [left, top, right, bottom] = self.normal;
        let show = if self.hidden {
            SW_HIDE
        } else if self.minimized {
            SW_SHOWMINNOACTIVE
        } else if self.maximized {
            SW_SHOWMAXIMIZED
        } else if self.focused {
            SW_SHOWNORMAL
        } else {
            SW_SHOWNOACTIVATE
        };
        WINDOWPLACEMENT {
            length: size_of::<WINDOWPLACEMENT>() as u32,
            flags: if self.maximized && self.minimized {
                WPF_RESTORETOMAXIMIZED
            } else {
                0
            },
            rcNormalPosition: RECT {
                left,
                top,
                right,
                bottom,
            },
            showCmd: show as u32,
            ..Default::default()
        }
    }

    pub fn starts_minimized(&self) -> bool {
        !self.hidden && self.minimized
    }

    pub fn restore(&self, window: &tauri::WebviewWindow) {
        if let Ok(hwnd) = window.hwnd() {
            unsafe { SetWindowPlacement(hwnd.0, &self.placement()) };
        }
        // Sync Tao's visibility flag for the next hide(). Calling show() on
        // an iconic HWND would undo SW_SHOWMINNOACTIVE. Defer that sync until
        // the user actually restores the window from the taskbar.
        if !self.hidden && !self.minimized {
            let _ = window.show();
        }
    }
}

fn startup_args<'a>(cwd: Option<&'a str>, session: Option<&'a str>) -> Vec<&'a str> {
    let Some(cwd) = cwd.filter(|path| crate::is_project_folder(path)) else {
        return vec!["--global"];
    };
    match session {
        Some(id) if crate::valid_id(id) => vec!["--cwd", cwd, "--resume", id],
        Some(_) => vec!["--global"],
        None => vec!["--cwd", cwd],
    }
}

pub(super) fn launch(
    app: &tauri::AppHandle,
    exe: &Path,
    hash: &str,
    cwd: Option<&str>,
    session: Option<&str>,
    pending_startup: bool,
    recovery_key: Option<String>,
) -> Result<(), &'static str> {
    // Deny concurrent replacement while verifying and creating the process.
    let _image = fs::File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(exe)
        .map_err(|_| "restart_failed")?;
    if portable::file_hash(exe).as_deref() != Some(hash) {
        return Err("verify");
    }
    let mut command = Command::new(exe);
    if pending_startup {
        command.args(crate::history::launch_args().into_args());
    } else {
        command.args(startup_args(cwd, session));
    }
    let window = app.get_webview_window("main").ok_or("restart_failed")?;
    let mut state = WindowState::capture(window.hwnd().map_err(|_| "restart_failed")?.0)?;
    if !pending_startup {
        state.recovery_key = recovery_key.filter(|key| crate::valid_id(key));
    }
    let json = serde_json::to_string(&state).map_err(|_| "restart_failed")?;
    command
        .env(WINDOW, json)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|_| "restart_failed")?;
    // Bypass close-to-tray and use the normal Destroyed path to release both
    // the CLI and native terminal job objects. The child waits for this exit.
    if window.destroy().is_err() {
        crate::shutdown(app);
        app.exit(0);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_is_one_shot_and_old_restarts_only_restore_the_window() {
        use crate::app_update::UpdateLaunch;
        let previous = r#"{"parent":1,"normal":[0,0,800,600],"hidden":true,"minimized":false,"maximized":false,"focused":false}"#;
        let mut state: WindowState = serde_json::from_str(previous).unwrap();
        assert!(UpdateLaunch::new(None).take_recovery_key().is_none());
        assert!(UpdateLaunch::new(Some(&state))
            .take_recovery_key()
            .is_none());
        let key = "abcde000-0000-0000-0000-000000000001";
        state.recovery_key = Some(key.into());
        let child: WindowState =
            serde_json::from_str(&serde_json::to_string(&state).unwrap()).unwrap();
        let launch = UpdateLaunch::new(Some(&child));
        assert_eq!(launch.take_recovery_key().as_deref(), Some(key));
        assert!(launch.take_recovery_key().is_none());
    }

    #[test]
    fn restore_only_the_explicit_session() {
        let cwd = env!("CARGO_MANIFEST_DIR");
        let id = "abcde000-0000-0000-0000-000000000001";
        assert_eq!(
            startup_args(Some(cwd), Some(id)),
            ["--cwd", cwd, "--resume", id]
        );
        assert_eq!(startup_args(Some(cwd), None), ["--cwd", cwd]);
        assert_eq!(startup_args(Some(cwd), Some("--new")), ["--global"]);
        assert_eq!(startup_args(Some("."), Some(id)), ["--global"]);
        assert_eq!(startup_args(None, None), ["--global"]);
    }

    #[test]
    fn tray_minimized_and_maximized_are_distinct() {
        let mut state = WindowState {
            parent: 0,
            recovery_key: None,
            normal: [-1200, 80, -140, 820],
            hidden: true,
            minimized: true,
            maximized: true,
            focused: false,
        };
        assert_eq!(state.placement().showCmd, SW_HIDE as u32);
        assert!(!state.starts_minimized());
        state.hidden = false;
        assert_eq!(state.placement().showCmd, SW_SHOWMINNOACTIVE as u32);
        assert!(state.starts_minimized());
        assert_eq!(state.placement().flags, WPF_RESTORETOMAXIMIZED);
        state.minimized = false;
        assert!(!state.starts_minimized());
        assert_eq!(state.placement().showCmd, SW_SHOWMAXIMIZED as u32);
        state.maximized = false;
        assert_eq!(state.placement().showCmd, SW_SHOWNOACTIVATE as u32);
        assert_eq!(state.placement().rcNormalPosition.left, -1200);
    }
}
