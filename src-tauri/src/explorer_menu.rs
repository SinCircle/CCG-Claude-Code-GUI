//! Per-user Explorer integration. The same definitions ship in the installer.
//! Neither registry paths, launch arguments nor commands come from the webview.
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{env, os::windows::process::CommandExt, path::PathBuf, process::Command, sync::Mutex};

const MENU: &str = include_str!("../../scripts/explorer-menu.ps1");
static ACCESS: Mutex<()> = Mutex::new(());

fn apply(change: Option<(bool, bool)>) -> Result<bool, &'static str> {
    let _guard = ACCESS.lock().map_err(|_| "busy")?;
    let exe = env::current_exe().map_err(|_| "path")?;
    let windows = env::var_os("SystemRoot").ok_or("path")?;
    let mut script =
        String::from("$ErrorActionPreference='Stop'\n$WarningPreference='SilentlyContinue'\n");
    script.push_str(MENU.trim_start_matches('\u{feff}'));
    if let Some((enabled, chinese)) = change {
        script.push_str(&format!(
            "\nSet-CCGExplorerMenu -Exe $env:CCG_MENU_EXE -Enabled ${enabled} -Chinese ${chinese}"
        ));
    }
    script.push_str("\nif (Get-CCGExplorerMenu -Exe $env:CCG_MENU_EXE) { 'on' } else { 'off' }");
    // PowerShell 5.1 expects a UTF-16LE script. Pass the actual executable path
    // as data so Unicode, spaces and PowerShell metacharacters stay literal.
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let output = Command::new(
        PathBuf::from(windows).join(r"System32\WindowsPowerShell\v1.0\powershell.exe"),
    )
    .args([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
    ])
    .arg(STANDARD.encode(bytes))
    .env("CCG_MENU_EXE", exe)
    .creation_flags(0x08000000)
    .output()
    .map_err(|_| "shell")?;
    if !output.status.success() {
        return Err("registry");
    }
    match String::from_utf8_lossy(&output.stdout).trim() {
        "on" => Ok(true),
        "off" => Ok(false),
        _ => Err("registry"),
    }
}

#[tauri::command]
pub async fn explorer_menu() -> Result<bool, &'static str> {
    tauri::async_runtime::spawn_blocking(|| apply(None))
        .await
        .map_err(|_| "thread")?
}

#[tauri::command]
pub async fn set_explorer_menu(enabled: bool, chinese: bool) -> Result<bool, &'static str> {
    tauri::async_runtime::spawn_blocking(move || apply(Some((enabled, chinese))))
        .await
        .map_err(|_| "thread")?
}
