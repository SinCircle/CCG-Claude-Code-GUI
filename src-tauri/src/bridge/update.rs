//! The updater belongs to the same installed Claude CLI as our chat sessions.
//! The webview can request an update, never choose an executable or arguments.
use super::{claude_path, cli_info, Job};
use serde_json::{json, Value};
use std::{
    env,
    io::Read,
    path::Path,
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

static UPDATE: Mutex<()> = Mutex::new(());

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
        String::from_utf8_lossy(&out).to_ascii_lowercase()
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

#[tauri::command(async)]
pub fn update_cli(expected_path: String) -> Result<Value, String> {
    let _lock = UPDATE.try_lock().map_err(|_| "busy")?;
    let exe = claude_path().map_err(|_| "missing")?;
    if Path::new(&expected_path) != exe {
        return Err("changed".into());
    }
    let before = cli_info().map_err(|_| "missing")?;
    let mut cmd = Command::new(&exe);
    cmd.arg("update")
        .env_remove("CLAUDECODE")
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(home) = env::var_os("USERPROFILE").filter(|p| Path::new(p).is_dir()) {
        cmd.current_dir(home);
    }
    let (job, mut child) = Job::spawn(&mut cmd).map_err(|_| "start")?;
    let stdout = drain(child.stdout.take().ok_or("start")?);
    let stderr = drain(child.stderr.take().ok_or("start")?);
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|_| "failed")? {
            break status;
        }
        if started.elapsed() > Duration::from_secs(300) {
            job.close();
            let _ = child.wait();
            return Err("timeout".into());
        }
        thread::sleep(Duration::from_millis(150));
    };
    job.close();
    let text = stdout.join().unwrap_or_default() + "\n" + &stderr.join().unwrap_or_default();
    if !status.success() {
        outcome(false, false, &text)?;
    }
    let info = cli_info().map_err(|_| "verify")?;
    if info["path"] != before["path"] || info["version"].as_str().unwrap_or_default().is_empty() {
        return Err("verify".into());
    }
    let result = outcome(
        status.success(),
        info["version"] != before["version"],
        &text,
    )?;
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
