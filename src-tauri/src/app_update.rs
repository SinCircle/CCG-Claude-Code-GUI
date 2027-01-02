//! Portable CCG releases. The webview can only confirm a version, never a URL or destination.
use crate::{
    https,
    update_progress::{Progress, Stage},
};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::ipc::Channel;

mod portable;
mod restart;
pub use restart::WindowState;

const REPO: &str = "SinCircle/CCG-Claude-Code-GUI";
const CURRENT: &str = env!("CARGO_PKG_VERSION");
const CHECK_TTL: Duration = Duration::from_secs(10 * 60);
const MAX_BYTES: usize = 64 * 1024 * 1024;
const PORTABLE: bool = cfg!(all(
    feature = "custom-protocol",
    not(debug_assertions),
    target_arch = "x86_64"
));
// One process owns at most one candidate. No download or restart token can
// be supplied by a webview or recovered from an unrelated file on disk.
static UPDATE: Mutex<Phase> = Mutex::new(Phase::Idle);

enum Phase {
    Idle,
    Checked(Candidate, Instant),
    Downloaded(Candidate, Vec<u8>),
    Installed {
        version: String,
        hash: String,
        exe: PathBuf,
    },
    Restarting,
}

impl Phase {
    // A check followed immediately by a download is one GitHub metadata lookup.
    // Cache only the native response, never a path or digest supplied by the UI.
    fn check(&mut self) -> Result<Update, https::Error> {
        if matches!(self, Self::Installed { .. } | Self::Restarting) {
            return Err("busy".into());
        }
        let candidate = Candidate::latest()?;
        let status = candidate.status();
        *self = Self::Checked(candidate, Instant::now());
        Ok(status)
    }

    fn candidate(
        &mut self,
        expected: &str,
        fetch: impl FnOnce() -> Result<Candidate, https::Error>,
    ) -> Result<Candidate, https::Error> {
        if let Self::Checked(candidate, checked) = std::mem::replace(self, Self::Idle) {
            if checked.elapsed() < CHECK_TTL && candidate.version.to_string() == expected {
                return Ok(candidate);
            }
        }
        fetch()
    }

    fn ready(&self, expected: &str) -> Result<(&Candidate, &[u8]), &'static str> {
        match self {
            Self::Downloaded(release, bytes) if release.version.to_string() == expected => {
                Ok((release, bytes))
            }
            _ => Err("changed"),
        }
    }

    fn installed(&self, expected: &str) -> Result<(&std::path::Path, &str), &'static str> {
        match self {
            Self::Installed { version, hash, exe } if version == expected => Ok((exe, hash)),
            _ => Err("changed"),
        }
    }
}

#[derive(Serialize)]
pub struct Update {
    latest: String,
    available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    restarted_at: Option<u64>,
}

// Keep the original handoff time across webview reloads. A release downloaded
// earlier may have been superseded by the time the user chooses to install it.
pub struct UpdateLaunch {
    restarted_at: Option<u64>,
    previous: Option<String>,
    recovery_key: Mutex<Option<String>>,
}

impl UpdateLaunch {
    pub fn new(restore: Option<&WindowState>) -> Self {
        Self {
            restarted_at: restore.map(|_| {
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as u64
            }),
            previous: if PORTABLE { portable::cleanup() } else { None },
            recovery_key: Mutex::new(restore.and_then(|s| s.recovery_key.clone())),
        }
    }

    fn take_recovery_key(&self) -> Option<String> {
        self.recovery_key.lock().ok()?.take()
    }
}

// Only the verified replacement inherits this key. A WebView reload, a normal
// launch and an explicit --resume must never submit a follow-up by themselves.
#[tauri::command]
pub fn take_update_recovery_key(launch: tauri::State<'_, UpdateLaunch>) -> Option<String> {
    launch.take_recovery_key()
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    prerelease: bool,
    draft: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    state: String,
    size: usize,
    browser_download_url: String,
    digest: Option<String>,
}

struct Candidate {
    version: Version,
    path: String,
    size: usize,
    hash: String,
}

fn sha256(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut hash = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        write!(hash, "{byte:02x}").unwrap();
    }
    hash
}

impl Candidate {
    fn parse(bytes: &[u8]) -> Option<Self> {
        let release: Release = serde_json::from_slice(bytes).ok()?;
        let tag = release.tag_name;
        let version = Version::parse(tag.strip_prefix('v')?).ok()?;
        if release.prerelease
            || release.draft
            || !version.pre.is_empty()
            || !version.build.is_empty()
        {
            return None;
        }
        let path = format!("/{REPO}/releases/download/{tag}/ccg.exe");
        let mut exes = release.assets.into_iter().filter(|a| a.name == "ccg.exe");
        let asset = exes.next()?;
        if exes.next().is_some()
            || asset.state != "uploaded"
            || asset.browser_download_url != format!("https://github.com{path}")
            || !(1..=MAX_BYTES).contains(&asset.size)
        {
            return None;
        }
        let hash = asset.digest.as_deref()?.strip_prefix("sha256:")?;
        if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        Some(Self {
            version,
            path,
            size: asset.size,
            hash: hash.to_ascii_lowercase(),
        })
    }

    fn latest() -> Result<Self, https::Error> {
        let path = format!("/repos/{REPO}/releases/latest");
        let bytes = https::get("api.github.com", &path, 1024 * 1024, 20)?;
        Self::parse(&bytes).ok_or_else(|| "invalid".into())
    }

    fn status(&self) -> Update {
        Update {
            latest: self.version.to_string(),
            available: self.version > Version::parse(CURRENT).expect("Cargo package version"),
            restarted_at: None,
        }
    }

    fn download(&self, progress: &Channel<Progress>) -> Result<Vec<u8>, https::Error> {
        let report = |received| {
            let _ = progress.send(Progress {
                received: Some(received),
                total: Some(self.size),
                ..Stage::Downloading.progress()
            });
        };
        report(0);
        let mut last = Instant::now();
        let bytes = https::get_with_progress("github.com", &self.path, MAX_BYTES, 150, |n| {
            if n == self.size || (n < self.size && last.elapsed() >= Duration::from_millis(100)) {
                report(n);
                last = Instant::now();
            }
        })?;
        Stage::Verifying.report(progress);
        if !self.verified(&bytes) {
            return Err("verify".into());
        }
        Ok(bytes)
    }

    fn verified(&self, bytes: &[u8]) -> bool {
        bytes.len() == self.size && bytes.starts_with(b"MZ") && sha256(bytes) == self.hash
    }
}

#[tauri::command(async)]
pub fn check_ccg_update(launch: tauri::State<'_, UpdateLaunch>) -> Result<Update, https::Error> {
    let mut result = UPDATE.try_lock().map_err(|_| "busy")?.check()?;
    result.restarted_at = launch.restarted_at;
    Ok(result)
}

#[tauri::command(async)]
pub fn download_ccg_update(
    expected_version: String,
    progress: Channel<Progress>,
) -> Result<Update, https::Error> {
    if !PORTABLE {
        return Err("unsupported".into());
    }
    let mut phase = UPDATE.try_lock().map_err(|_| "busy")?;
    if let Ok((release, _)) = phase.ready(&expected_version) {
        return Ok(release.status());
    }
    if matches!(*phase, Phase::Installed { .. } | Phase::Restarting) {
        return Err("changed".into());
    }
    Stage::Checking.report(&progress);
    let candidate = phase.candidate(&expected_version, Candidate::latest)?;
    let status = candidate.status();
    if !status.available || status.latest != expected_version {
        return Err("changed".into());
    }
    let bytes = candidate.download(&progress)?;
    *phase = Phase::Downloaded(candidate, bytes);
    Ok(status)
}

#[tauri::command(async)]
pub fn install_ccg_update(expected_version: String) -> Result<Update, String> {
    if !PORTABLE {
        return Err("unsupported".into());
    }
    let mut phase = UPDATE.try_lock().map_err(|_| "busy")?;
    let (candidate, bytes) = phase.ready(&expected_version)?;
    let exe = portable::install(candidate, bytes)?;
    *phase = Phase::Installed {
        version: expected_version.clone(),
        hash: candidate.hash.clone(),
        exe,
    };
    Ok(Update {
        latest: expected_version,
        available: false,
        restarted_at: None,
    })
}

#[tauri::command(async)]
pub fn restart_ccg(
    app: tauri::AppHandle,
    expected_version: String,
    cwd: Option<String>,
    session_id: Option<String>,
    pending_startup: Option<bool>,
    recovery_key: Option<String>,
) -> Result<(), String> {
    if !PORTABLE {
        return Err("unsupported".into());
    }
    let mut phase = UPDATE.try_lock().map_err(|_| "busy")?;
    let (exe, hash) = phase.installed(&expected_version)?;
    restart::launch(
        &app,
        exe,
        hash,
        cwd.as_deref(),
        session_id.as_deref(),
        pending_startup.unwrap_or(false),
        recovery_key,
    )?;
    *phase = Phase::Restarting;
    Ok(())
}

#[tauri::command]
pub fn previous_ccg_version(launch: tauri::State<'_, UpdateLaunch>) -> Option<String> {
    launch.previous.clone()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn release(tag: &str) -> Value {
        json!({
            "tag_name": tag, "draft": false, "prerelease": false,
            "assets": [{
                "name": "ccg.exe",
                "state": "uploaded",
                "browser_download_url": format!("https://github.com/{REPO}/releases/download/{tag}/ccg.exe"),
                "size": 4,
                "digest": format!("sha256:{}", sha256(b"MZab")),
            }],
        })
    }

    fn parse(value: Value) -> Option<Candidate> {
        Candidate::parse(&serde_json::to_vec(&value).unwrap())
    }

    #[test]
    fn only_new_stable_releases_are_available() {
        for tag in [
            "1.2.3",
            "v1.2.3-alpha",
            "v1.2.3+build",
            "v1.2.3/..",
            "v01.2.3",
        ] {
            assert!(parse(release(tag)).is_none());
        }
        for key in ["draft", "prerelease"] {
            let mut data = release("v1.2.3");
            data[key] = json!(true);
            assert!(parse(data).is_none());
        }
        for version in [CURRENT, "0.0.1"] {
            let status = parse(release(&format!("v{version}"))).unwrap().status();
            assert!(!status.available);
            assert_eq!(status.latest, version);
        }
        assert!(parse(release("v999.0.0")).unwrap().status().available);
    }

    #[test]
    fn pin_asset_location_size_and_digest() {
        for (key, bad) in [
            ("browser_download_url", json!("https://example.org/ccg.exe")),
            ("name", json!("setup.exe")),
            ("state", json!("new")),
            ("size", json!(MAX_BYTES + 1)),
            ("digest", Value::Null),
            ("digest", json!("sha256:bad")),
        ] {
            let mut data = release("v1.2.3");
            data["assets"][0][key] = bad;
            assert!(parse(data).is_none());
        }
        let candidate = parse(release("v1.2.3")).unwrap();
        assert!(candidate.verified(b"MZab"));
        assert!(!candidate.verified(b"MZcd"));
        assert!(!candidate.verified(b"MZ"));
    }

    #[test]
    fn use_the_checked_candidate_once_for_an_immediate_matching_download() {
        let checked =
            |age| Phase::Checked(parse(release("v999.0.0")).unwrap(), Instant::now() - age);
        let mut phase = checked(Duration::from_secs(599));
        let cached = phase
            .candidate("999.0.0", || panic!("unnecessary second API call"))
            .unwrap();
        assert!(cached.verified(b"MZab"));
        assert!(matches!(phase, Phase::Idle));
        for (mut state, expected) in [
            (Phase::Idle, "999.0.0"),
            (checked(Duration::ZERO), "999.0.1"),
            (checked(CHECK_TTL), "999.0.0"),
        ] {
            assert!(matches!(
                state.candidate(expected, || Err("network".into())),
                Err(https::Error::Code("network"))
            ));
        }
    }

    #[test]
    fn installation_and_restart_require_the_matching_phase_and_version() {
        let version = "999.0.0";
        assert!(Phase::Idle.ready(version).is_err());
        let ready = Phase::Downloaded(parse(release("v999.0.0")).unwrap(), b"MZab".to_vec());
        assert!(ready.ready(CURRENT).is_err());
        assert_eq!(ready.ready(version).unwrap().1, b"MZab");
        assert!(ready.installed(version).is_err());
        let installed = Phase::Installed {
            version: version.into(),
            hash: sha256(b"MZab"),
            exe: "ccg.exe".into(),
        };
        assert!(installed.ready(version).is_err());
        assert!(installed.installed(CURRENT).is_err());
        assert!(installed.installed(version).is_ok());
        assert!(Phase::Restarting.installed(version).is_err());
    }

    #[test]
    #[ignore = "Download the public release into memory without installing"]
    fn verify_github_release() {
        let candidate = Candidate::latest().unwrap();
        println!("Release v{} SHA256 {}", candidate.version, candidate.hash);
        let (tx, rx) = std::sync::mpsc::channel();
        let progress = Channel::new(move |body| {
            tx.send(body.deserialize::<Value>().unwrap()).unwrap();
            Ok(())
        });
        let bytes = candidate.download(&progress).unwrap();
        let mut events: Vec<_> = rx.try_iter().collect();
        assert_eq!(events.pop(), Some(json!({"stage":"verifying"})));
        assert_eq!(events.first().unwrap()["received"], 0);
        assert_eq!(events.last().unwrap()["received"], bytes.len());
        assert!(events
            .windows(2)
            .all(|pair| pair[0]["received"].as_u64().unwrap()
                < pair[1]["received"].as_u64().unwrap()));
        for event in &events {
            assert_eq!(event["stage"], "downloading");
            assert_eq!(event["total"], candidate.size);
        }
        println!("Verified {} bytes", bytes.len());
    }
}
