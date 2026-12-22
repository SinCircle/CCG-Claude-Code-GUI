use super::{component, files};
use serde::Deserialize;
use std::{
    env,
    io::{ErrorKind, Read},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

const UNAVAILABLE: &str = "memory_unavailable";
const CUSTOM: &str = "custom_memory";

pub(super) fn current(config: &Path, cwd: &Path) -> Result<PathBuf, String> {
    if env::var_os("CLAUDE_CODE_REMOTE_MEMORY_DIR").is_some_and(|v| !v.is_empty()) {
        return Err(CUSTOM.into());
    }
    let home = env::var_os("USERPROFILE").map(PathBuf::from);
    let project_name = env::var_os("CLAUDE_CONFIG_DIR")
        .filter(|v| !v.is_empty())
        .and_then(|_| env::var("CLAUDE_CODE_PROJECT_DIR_NAME").ok());
    resolve(config, cwd, home.as_deref(), project_name.as_deref())
}

#[derive(Deserialize)]
struct Location {
    #[serde(rename = "autoMemoryDirectory")]
    directory: Option<String>,
}

fn custom(path: &Path) -> Result<Option<String>, String> {
    let Some(raw) = files::read(path)? else {
        return Ok(None);
    };
    let settings: Location =
        serde_json::from_str(raw.trim_start_matches('\u{feff}')).map_err(|_| "invalid_settings")?;
    Ok(settings.directory)
}

pub(super) fn resolve(
    config: &Path,
    cwd: &Path,
    home: Option<&Path>,
    project_name: Option<&str>,
) -> Result<PathBuf, String> {
    let (worktree, git_file) = git_root(cwd)?;
    // A checked-out repository must not redirect a settings edit to an
    // arbitrary directory. Only honor an explicit user-controlled override.
    for dir in [cwd, worktree] {
        for file in [".claude/settings.local.json", ".claude/settings.json"] {
            if custom(&dir.join(file))?.is_some() {
                return Err(CUSTOM.into());
            }
        }
        if cwd == worktree {
            break;
        }
    }
    if let Some(name) = custom(&config.join("settings.json"))? {
        let dir = match name.strip_prefix("~/") {
            Some(rest)
                if !rest.is_empty() && !rest.starts_with(['/', '\\']) && !rest.contains(':') =>
            {
                home.ok_or(CUSTOM)?.join(rest)
            }
            _ => PathBuf::from(name),
        };
        if !dir.is_absolute() || dir.parent().is_none() {
            return Err(CUSTOM.into());
        }
        return Ok(dir);
    }
    let name = match project_name.filter(|name| {
        name.len() <= 64
            && component(name)
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    }) {
        Some(name) => name.to_owned(),
        None if git_file => slug(config, &main_checkout(worktree)?)?,
        None => slug(config, worktree)?,
    };
    Ok(config.join("projects").join(name).join("memory"))
}

fn git_root(cwd: &Path) -> Result<(&Path, bool), String> {
    for ancestor in cwd.ancestors() {
        match ancestor.join(".git").symlink_metadata() {
            Ok(meta) if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 => {
                return Ok((ancestor, meta.is_file()));
            }
            Ok(_) => return Err(UNAVAILABLE.into()),
            Err(e) if e.kind() == ErrorKind::NotFound => (),
            Err(_) => return Err(UNAVAILABLE.into()),
        }
    }
    Ok((cwd, false))
}

// Worktrees share the main checkout's memory. Validate the .git file against
// the checkout's backlink instead of trusting a path supplied by a repository.
fn main_checkout(root: &Path) -> Result<PathBuf, String> {
    let marker = root.join(".git");
    let gitdir = files::read(&marker)?.ok_or(UNAVAILABLE)?;
    let name = gitdir.trim().strip_prefix("gitdir: ").ok_or(UNAVAILABLE)?;
    let dir = crate::documents::resolve(root.to_str().ok_or(UNAVAILABLE)?, name)?;
    let worktrees = dir.parent().ok_or(UNAVAILABLE)?;
    if worktrees.file_name().is_none_or(|n| n != "worktrees") {
        // A submodule's .git file points into the parent's .git/modules.
        return Ok(root.to_owned());
    }
    let git = worktrees
        .parent()
        .filter(|p| p.ends_with(".git"))
        .ok_or(UNAVAILABLE)?;
    let link = files::read(&dir.join("gitdir"))?.ok_or(UNAVAILABLE)?;
    let back = crate::documents::resolve(dir.to_str().ok_or(UNAVAILABLE)?, link.trim())?;
    if !back
        .to_string_lossy()
        .eq_ignore_ascii_case(&marker.to_string_lossy())
    {
        return Err(UNAVAILABLE.into());
    }
    Ok(git.parent().ok_or(UNAVAILABLE)?.to_owned())
}

fn slug(config: &Path, path: &Path) -> Result<String, String> {
    // Claude's JS replacement works on UTF-16 code units. For longer paths
    // the CLI appends a runtime-dependent hash. Don't create a guessed path.
    let slug: String = path
        .to_str()
        .ok_or(UNAVAILABLE)?
        .encode_utf16()
        .map(|unit| {
            u8::try_from(unit)
                .ok()
                .filter(u8::is_ascii_alphanumeric)
                .map(char::from)
                .unwrap_or('-')
        })
        .collect();
    if slug.len() <= 200 {
        return Ok(slug);
    }
    let projects = config.join("projects");
    let prefix = format!("{}-", slug[..200].to_ascii_lowercase());
    let mut matched = None;
    for entry in files::names(&projects)? {
        if !component(&entry) || !entry.to_ascii_lowercase().starts_with(&prefix) {
            continue;
        }
        if matches_history(&projects.join(&entry), path)? {
            if matched.is_some() {
                return Err(UNAVAILABLE.into());
            }
            matched = Some(entry);
        }
    }
    matched.ok_or_else(|| UNAVAILABLE.into())
}

// Only inspect candidate directories for the truncated long-path case. Never
// use paths from the session itself to access the filesystem.
fn matches_history(dir: &Path, expected: &Path) -> Result<bool, String> {
    #[derive(Deserialize)]
    struct Record {
        cwd: String,
    }
    let expected = expected.to_string_lossy().to_lowercase();
    let mut found = false;
    for file in files::names(dir)?
        .iter()
        .filter(|name| name.strip_suffix(".jsonl").is_some_and(crate::valid_id))
        .take(8)
    {
        let Some(file) = files::open(&dir.join(file))? else {
            continue;
        };
        let mut head = Vec::new();
        file.take(64 * 1024)
            .read_to_end(&mut head)
            .map_err(|_| UNAVAILABLE)?;
        if let Some(record) = head
            .split(|&b| b == b'\n')
            .find_map(|line| serde_json::from_slice::<Record>(line).ok())
        {
            if record
                .cwd
                .replace('/', "\\")
                .trim_end_matches('\\')
                .to_lowercase()
                != expected
            {
                return Ok(false);
            }
            found = true;
        }
    }
    Ok(found)
}
