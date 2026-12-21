//! The updater belongs to the same installed Claude CLI as our chat sessions.
//! The webview can request an update, never choose an executable or arguments.
use super::{claude_path, cli_info, Job};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    env,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

static UPDATE: Mutex<()> = Mutex::new(());

mod release;

pub(super) fn channel() -> Option<&'static str> {
    let path = crate::history::projects()
        .ok()?
        .with_file_name("settings.json");
    match std::fs::read(path) {
        Ok(bytes) => {
            let settings: Value = serde_json::from_slice(&bytes).ok()?;
            match settings.get("autoUpdatesChannel").and_then(Value::as_str) {
                Some("stable") => Some("stable"),
                Some("latest") | None => Some("latest"),
                _ => None,
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some("latest"),
        Err(_) => None,
    }
}

/// Claude's update command installs immediately. For a read-only check use
/// the small version pointer consumed by Anthropic's Windows installer.
#[tauri::command(async)]
pub fn check_cli_update(channel: String) -> Result<String, String> {
    release::fetch(&channel).map_err(str::to_owned)
}

fn drain(mut reader: impl Read + Send + 'static) -> thread::JoinHandle<String> {
    thread::spawn(move || {
        // Drain both streams even when the installer prints progress continuously.
        let mut out = Vec::new();
        let mut buf = [0; 4096];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            out.extend_from_slice(&buf[..n]);
            if out.len() > 16384 {
                out.drain(..out.len() - 16384);
            }
        }
        String::from_utf8_lossy(&out).into_owned()
    })
}

fn outcome(success: bool, changed: bool, text: &str) -> Result<&'static str, &'static str> {
    let has = |words: &[&str]| words.iter().any(|w| text.contains(w));
    if changed && success {
        return Ok("updated");
    }
    if has(&[
        "win-get",
        "winget upgrade",
        "scoop update",
        "brew upgrade",
        "package manager",
    ]) {
        return Err("managed");
    }
    if has(&[
        "access is denied",
        "eacces",
        "permission denied",
        "eperm",
        "being used by another process",
    ]) {
        return Err("access");
    }
    if has(&[
        "enotfound",
        "econn",
        "timed out",
        "network error",
        "unable to connect",
        "fetch failed",
        "failed to fetch",
        "certificate",
    ]) {
        return Err("network");
    }
    if has(&["already running", "in progress", "lock held"]) {
        return Err("busy");
    }
    if !success || has(&["update failed", "failed to update", "error:"]) {
        return Err("failed");
    }
    if has(&[
        "up to date",
        "up-to-date",
        "already on the latest",
        "already at the latest",
        "already the latest",
        "no updates available",
        "already on latest",
        "is current",
    ]) {
        return Ok("current");
    }
    Ok("unchanged")
}

// Installation, update and verification share the hidden, bounded job. Never
// run an installer in a user-selected project or accept commands from the UI.
fn run(cmd: &mut Command, seconds: u64) -> Result<(bool, String, String), String> {
    cmd.env_remove("CLAUDECODE")
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(home) = env::var_os("USERPROFILE").filter(|p| Path::new(p).is_dir()) {
        cmd.current_dir(home);
    }
    let (job, mut child) = Job::spawn(cmd).map_err(|_| "start")?;
    let stdout = drain(child.stdout.take().ok_or("start")?);
    let stderr = drain(child.stderr.take().ok_or("start")?);
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|_| "failed")? {
            break status;
        }
        if started.elapsed() > Duration::from_secs(seconds) {
            job.close();
            let _ = child.wait();
            return Err("timeout".into());
        }
        thread::sleep(Duration::from_millis(150));
    };
    job.close();
    Ok((
        status.success(),
        stdout.join().unwrap_or_default(),
        stderr.join().unwrap_or_default(),
    ))
}

pub(super) fn version(path: &Path) -> Result<String, String> {
    let (ok, stdout, _) = run(Command::new(path).arg("--version"), 15)?;
    let version = stdout.trim();
    if !ok || version.is_empty() {
        return Err("verify".into());
    }
    Ok(version.to_owned())
}

const INSTALL: &str = include_str!("update/install.ps1");

fn installer(channel: &str) -> Result<Command, String> {
    let root = PathBuf::from(env::var_os("SystemRoot").ok_or("start")?);
    if !root.is_absolute() || !matches!(channel, "stable" | "latest") {
        return Err("start".into());
    }
    let home = PathBuf::from(env::var_os("USERPROFILE").ok_or("access")?);
    if !home.is_absolute() || !home.is_dir() {
        return Err("access".into());
    }
    let mut command = Command::new(root.join(r"System32\WindowsPowerShell\v1.0\powershell.exe"));
    let script: Vec<u8> = INSTALL.encode_utf16().flat_map(u16::to_le_bytes).collect();
    command
        .current_dir(home)
        .env("CCG_INSTALL_CHANNEL", channel)
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
        ])
        .arg(STANDARD.encode(script));
    Ok(command)
}

#[tauri::command(async)]
pub fn install_cli() -> Result<Value, String> {
    let _lock = UPDATE.try_lock().map_err(|_| "busy")?;
    // A separate terminal may have installed Claude since Settings opened.
    if claude_path().is_ok() {
        return Err("changed".into());
    }
    let mut cmd = installer(channel().unwrap_or("latest"))?;
    let (ok, stdout, stderr) = run(&mut cmd, 600)?;
    if !ok {
        for code in ["network", "access", "integrity", "changed"] {
            if stderr
                .lines()
                .any(|line| line.trim() == format!("ccg:{code}"))
            {
                return Err(code.into());
            }
        }
        outcome(
            false,
            false,
            &(stdout + "\n" + &stderr).to_ascii_lowercase(),
        )?;
    }
    let info = cli_info().map_err(|_| "verify")?;
    Ok(json!({"info": info, "result": "installed"}))
}

#[tauri::command(async)]
pub fn update_cli(expected_path: String) -> Result<Value, String> {
    let _lock = UPDATE.try_lock().map_err(|_| "busy")?;
    let exe = claude_path().map_err(|_| "missing")?;
    if Path::new(&expected_path) != exe {
        return Err("changed".into());
    }
    let before = cli_info()?;
    let mut cmd = Command::new(&exe);
    let (ok, stdout, stderr) = run(cmd.arg("update"), 300)?;
    let text = (stdout + "\n" + &stderr).to_ascii_lowercase();
    if !ok {
        outcome(false, false, &text)?;
    }
    let info = cli_info().map_err(|_| "verify")?;
    if info["path"] != before["path"] || info["version"].as_str().unwrap_or_default().is_empty() {
        return Err("verify".into());
    }
    let result = outcome(ok, info["version"] != before["version"], &text)?;
    Ok(json!({"info": info, "result": result}))
}

#[cfg(test)]
mod tests {
    use super::outcome;
    #[test]
    fn update_results_require_evidence() {
        assert_eq!(outcome(true, true, "done"), Ok("updated"));
        assert_eq!(
            outcome(true, false, "claude code is already up to date"),
            Ok("current")
        );
        assert_eq!(outcome(true, false, "installed"), Ok("unchanged"));
        assert_eq!(outcome(false, false, "up to date"), Err("failed"));
        assert_eq!(outcome(false, false, "network error"), Err("network"));
        assert_eq!(
            outcome(true, false, "use winget upgrade instead"),
            Err("managed")
        );
    }
}
