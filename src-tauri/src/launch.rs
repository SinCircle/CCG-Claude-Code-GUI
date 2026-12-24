//! Startup routing and subsequent launches in the same WebView2 profile.
use crate::history::{forwarded, Launch};
use std::{
    ffi::OsStr,
    hash::{DefaultHasher, Hash, Hasher},
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager, State};
use windows_sys::Win32::{
    Foundation::INVALID_HANDLE_VALUE,
    System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    },
};

// Only the built-in folder can be provisioned. Never recreate a missing
// user-selected directory or change Claude's trust decision for it.
fn workspace_at(home: &Path, create: bool) -> Result<PathBuf, &'static str> {
    if !home.is_absolute() {
        return Err("invalid_path");
    }
    let path = home.join(".ccg").join("default-workspace");
    if create {
        std::fs::create_dir_all(&path).map_err(|_| "write_failed")?;
    }
    Ok(path)
}

#[tauri::command(async)]
pub fn default_workspace(create: bool) -> Result<PathBuf, &'static str> {
    let home = std::env::var_os("USERPROFILE").ok_or("invalid_path")?;
    workspace_at(Path::new(&home), create)
}

// The plugin uses the application identifier for its Windows mutex. Explicit
// WebView2 profiles (including the GUI tests) must not control the user's app.
pub fn scope_profile(identifier: &mut String, profile: Option<&OsStr>) {
    if let Some(path) = profile.filter(|path| !path.is_empty()) {
        let mut hash = DefaultHasher::new();
        path.hash(&mut hash);
        identifier.push_str(&format!(".profile-{:016x}", hash.finish()));
    }
}

#[derive(Default)]
pub struct Launches(Mutex<Vec<Launch>>);

impl Launches {
    fn enqueue(&self, launch: Launch) {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(launch);
    }

    fn take(&self) -> Vec<Launch> {
        std::mem::take(&mut *self.0.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

#[tauri::command]
pub fn take_launches(state: State<'_, Launches>) -> Vec<Launch> {
    state.take()
}

pub fn second_instance(app: &AppHandle, args: Vec<String>, cwd: String) {
    if let Some(launch) = forwarded(args, &cwd) {
        // The webview may still be booting. Its initial drain after registering
        // the listener also picks up any launches that predate the listener.
        app.state::<Launches>().enqueue(launch);
        let _ = app.emit("ccg-launch", ());
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        if window.is_minimized().unwrap_or(false) {
            let _ = window.unminimize();
        }
        let _ = window.set_focus();
    }
}

// The parent name is only a UI hint, never evidence of project trust.
pub fn from_shell() -> bool {
    // SAFETY: process snapshots take no pointers and ignore the PID argument.
    let raw = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if raw == INVALID_HANDLE_VALUE || raw.is_null() {
        return false;
    }
    // SAFETY: this is a newly created, valid snapshot. OwnedHandle takes sole
    // ownership and calls CloseHandle on every return path.
    let snapshot = unsafe { OwnedHandle::from_raw_handle(raw) };
    let this = std::process::id();
    // Look up both records in one snapshot. A parent can precede its child
    // in the list, or have already exited. Never fall back to a grandparent.
    find(&snapshot, this)
        .map(|p| p.th32ParentProcessID)
        .filter(|&id| id != 0 && id != this)
        .and_then(|id| find(&snapshot, id))
        .is_some_and(|parent| is_shell(&parent.szExeFile))
}

fn find(snapshot: &OwnedHandle, id: u32) -> Option<PROCESSENTRY32W> {
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    // SAFETY: the borrowed handle stays live, and the correctly sized entry
    // is writable for each call. Process32FirstW restarts enumeration.
    unsafe {
        let mut ok = Process32FirstW(snapshot.as_raw_handle(), &mut entry);
        while ok != 0 {
            if entry.th32ProcessID == id {
                return Some(entry);
            }
            ok = Process32NextW(snapshot.as_raw_handle(), &mut entry);
        }
    }
    None
}

fn is_shell(exe: &[u16]) -> bool {
    let name = exe.split(|&c| c == 0).next().unwrap_or_default();
    matches!(
        String::from_utf16_lossy(name).to_ascii_lowercase().as_str(),
        "powershell.exe"
            | "pwsh.exe"
            | "pwsh-preview.exe"
            | "cmd.exe"
            | "bash.exe"
            | "sh.exe"
            | "dash.exe"
            | "zsh.exe"
            | "fish.exe"
            | "nu.exe"
            | "elvish.exe"
            | "tcc.exe"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_workspace_is_lazy_and_preserves_existing_files() {
        let home = tempfile::tempdir().unwrap();
        let path = workspace_at(home.path(), false).unwrap();
        assert_eq!(path, home.path().join(".ccg").join("default-workspace"));
        assert!(!path.exists());
        assert_eq!(workspace_at(home.path(), true).unwrap(), path);
        std::fs::write(path.join("note"), "keep").unwrap();
        workspace_at(home.path(), true).unwrap();
        assert_eq!(std::fs::read_to_string(path.join("note")).unwrap(), "keep");
        assert!(workspace_at(Path::new("."), true).is_err());
    }

    #[test]
    fn isolated_profiles_do_not_forward_to_the_default_window() {
        let scope = |path: Option<&str>| {
            let mut id = String::from("ccg");
            scope_profile(&mut id, path.map(OsStr::new));
            id
        };
        assert_eq!(scope(None), "ccg");
        assert_eq!(scope(Some("")), "ccg");
        let first = scope(Some(r"D:\test one"));
        assert_ne!(first, scope(None));
        assert_eq!(first, scope(Some(r"D:\test one")));
        assert_ne!(first, scope(Some(r"D:\test two")));
    }

    #[test]
    fn startup_queue_drains_once_in_arrival_order() {
        let queue = Launches::default();
        let launch = |arg: &str| forwarded(vec!["ccg.exe".into(), arg.into()], r"C:\work").unwrap();
        queue.enqueue(launch("-c"));
        queue.enqueue(launch("--global"));
        let taken = serde_json::to_value(queue.take()).unwrap();
        assert_eq!(taken[0]["mode"], "continue");
        assert_eq!(taken[1]["mode"], "global");
        assert!(queue.take().is_empty());
        queue.enqueue(launch("--new"));
        assert_eq!(queue.take().len(), 1);
    }

    #[test]
    fn recognizes_shells_case_insensitively_and_stops_at_nul() {
        for name in [
            "PowerShell.EXE",
            "pwsh.exe",
            "CmD.Exe",
            "bash.exe",
            "nu.exe",
        ] {
            let exe: Vec<_> = name.encode_utf16().chain([0, 0xffff]).collect();
            assert!(is_shell(&exe), "{name}");
        }
    }

    #[test]
    fn explorer_unknown_and_lookalikes_open_history() {
        for name in [
            "",
            "explorer.exe",
            "ccg.exe",
            "node.exe",
            "notcmd.exe",
            "bash.exe.bak",
        ] {
            assert!(
                !is_shell(&name.encode_utf16().collect::<Vec<_>>()),
                "{name}"
            );
        }
    }
}
