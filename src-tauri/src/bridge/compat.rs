//! Older CLIs may lack the history sandbox or subagent text forwarding.
//! Only act on explicit argument-parser diagnostics before any stdout.
use std::{ffi::OsStr, fs, path::PathBuf, process::Command, sync::Mutex, time::SystemTime};

pub(super) const SAFE_MODE: &str = "--safe-mode";
pub(super) const FORWARD: &str = "--forward-subagent-text";

#[derive(Debug, PartialEq)]
pub(super) struct Binary {
    path: PathBuf,
    modified: SystemTime,
    size: u64,
}

impl Binary {
    fn read(program: &OsStr) -> Option<Self> {
        let path = PathBuf::from(program);
        let metadata = fs::metadata(&path).ok()?;
        Some(Self {
            path,
            modified: metadata.modified().ok()?,
            size: metadata.len(),
        })
    }
}

// Remember only a confirmed rejection. Updating or replacing claude.exe
// enables forwarding on the next launch without a separate --help probe.
static NO_FORWARD: Mutex<Option<Binary>> = Mutex::new(None);

pub(super) fn can_forward(program: &OsStr) -> bool {
    let cached = NO_FORWARD.lock().unwrap_or_else(|e| e.into_inner());
    cached.is_none() || *cached != Binary::read(program)
}

pub(super) enum Startup {
    History,
    Project(Binary),
    Other,
}

impl Startup {
    pub(super) fn capture(command: &Command) -> Self {
        if command.get_args().any(|arg| arg == SAFE_MODE) {
            Self::History
        } else if command.get_args().any(|arg| arg == FORWARD) {
            Binary::read(command.get_program()).map_or(Self::Other, Self::Project)
        } else {
            Self::Other
        }
    }

    pub(super) fn rejected(self, stderr: &str) -> Option<&'static str> {
        let option = stderr.lines().find_map(|line| {
            line.trim()
                .strip_prefix("error: unknown option '")?
                .strip_suffix('\'')
        })?;
        match (self, option) {
            // Never retry history without its sandbox, even in an empty directory.
            (Self::History, SAFE_MODE) => Some("skip_landing"),
            (Self::Project(binary), FORWARD) => {
                *NO_FORWARD.lock().unwrap_or_else(|e| e.into_inner()) = Some(binary);
                Some("retry_without_forwarding")
            }
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_only_the_exact_option_in_the_matching_launch() {
        let landing = "error: unknown option '--safe-mode'";
        let forward = "error: unknown option '--forward-subagent-text'";
        let mut command = Command::new(std::env::current_exe().unwrap());
        assert_eq!(Startup::capture(&command).rejected(forward), None);
        command.arg(SAFE_MODE);
        assert_eq!(
            Startup::capture(&command).rejected(landing),
            Some("skip_landing")
        );
        assert_eq!(Startup::capture(&command).rejected(forward), None);
        let mut command = Command::new(std::env::current_exe().unwrap());
        command.arg(FORWARD);
        for diagnostic in [
            landing,
            "error: unknown option '--permission-prompt-tool'",
            "error: unknown option '--forward-subagent-text-extra'",
            "hook error: unknown option '--forward-subagent-text'",
            "Invalid API key",
        ] {
            assert_eq!(Startup::capture(&command).rejected(diagnostic), None);
        }
    }

    #[test]
    fn rejection_only_affects_the_same_executable_until_replaced() {
        let path = std::env::temp_dir().join(format!("ccg-compat-{}.tmp", std::process::id()));
        let mut file = fs::File::create_new(&path).unwrap();
        let mut command = Command::new(&path);
        command.arg(FORWARD);
        let diag = "warning\r\nerror: unknown option '--forward-subagent-text'\r\n";
        assert_eq!(
            Startup::capture(&command).rejected(diag),
            Some("retry_without_forwarding")
        );
        assert!(!can_forward(path.as_os_str()));
        assert!(can_forward(std::env::current_exe().unwrap().as_os_str()));
        std::io::Write::write_all(&mut file, b"replacement").unwrap();
        drop(file);
        assert!(can_forward(path.as_os_str()));
        fs::remove_file(path).unwrap();
    }
}
