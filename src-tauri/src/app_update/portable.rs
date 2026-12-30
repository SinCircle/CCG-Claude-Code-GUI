//! Stage beside the running image. ReplaceFileW with an explicit backup leaves
//! the process and active sessions alive, even on Windows.
use super::{sha256, Candidate, CURRENT, MAX_BYTES};
use std::{
    env, fs,
    io::{ErrorKind, Read, Write},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    ptr::{null, null_mut},
    time::{SystemTime, UNIX_EPOCH},
};
use windows::core::HSTRING;
use windows_sys::{core::w, Win32::Storage::FileSystem::*};

fn version(path: &Path) -> Option<String> {
    let path = HSTRING::from(path.as_os_str());
    // Query the numeric version resource emitted by tauri-build, without loading the image.
    unsafe {
        let size = GetFileVersionInfoSizeW(path.as_ptr(), null_mut());
        if !(1..=1024 * 1024).contains(&size) {
            return None;
        }
        let mut buf = vec![0u8; size as usize];
        let mut ptr = null_mut();
        let mut len = 0;
        if GetFileVersionInfoW(path.as_ptr(), 0, size, buf.as_mut_ptr().cast()) == 0
            || VerQueryValueW(buf.as_ptr().cast(), w!("\\"), &mut ptr, &mut len) == 0
            || ptr.is_null()
            || len < size_of::<VS_FIXEDFILEINFO>() as u32
        {
            return None;
        }
        let info = ptr.cast::<VS_FIXEDFILEINFO>().read_unaligned();
        let (ms, ls) = (info.dwFileVersionMS, info.dwFileVersionLS);
        Some(format!("{}.{}.{}", ms >> 16, ms & 0xffff, ls >> 16))
    }
}

fn regular(path: &Path) -> Option<fs::Metadata> {
    let meta = fs::symlink_metadata(path).ok()?;
    (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0).then_some(meta)
}

pub(super) fn file_hash(path: &Path) -> Option<String> {
    let meta = regular(path)?;
    if !meta.is_file() || meta.len() > MAX_BYTES as u64 {
        return None;
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    fs::File::open(path)
        .ok()?
        .take(MAX_BYTES as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() as u64 == meta.len()).then(|| sha256(&bytes))
}

fn staging(exe: &Path, target: &str) -> Option<PathBuf> {
    let name = exe.file_name()?.to_str()?;
    Some(exe.with_file_name(format!(".{name}.ccg-update-{target}")))
}

fn replace(exe: &Path, stage: &Path, backup: &Path) -> Result<(), &'static str> {
    let dest = HSTRING::from(exe.as_os_str());
    let src = HSTRING::from(stage.as_os_str());
    let old = HSTRING::from(backup.as_os_str());
    unsafe {
        if ReplaceFileW(dest.as_ptr(), src.as_ptr(), old.as_ptr(), 0, null(), null()) == 0 {
            // On a partial failure Windows can move the old image but leave the
            // destination vacant. MoveFileW never overwrites an existing file.
            MoveFileW(old.as_ptr(), dest.as_ptr());
            return Err("write_failed");
        }
    }
    Ok(())
}

pub(super) fn install(candidate: &Candidate, bytes: &[u8]) -> Result<PathBuf, &'static str> {
    let exe = env::current_exe().map_err(|_| "write_failed")?;
    install_at(&exe, candidate, bytes)?;
    Ok(exe)
}

fn install_at(exe: &Path, candidate: &Candidate, bytes: &[u8]) -> Result<(), &'static str> {
    let target = candidate.version.to_string();
    let dir = staging(exe, &target).ok_or("write_failed")?;
    // A forced exit may have left a partial file. Never reuse or truncate it.
    if let Err(e) = fs::create_dir(&dir) {
        if e.kind() != ErrorKind::AlreadyExists || !regular(&dir).is_some_and(|m| m.is_dir()) {
            return Err("write_failed");
        }
    }
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let stage = dir.join(format!("new-{nonce}.tmp"));
    let mut file = fs::File::create_new(&stage).map_err(|_| {
        let _ = fs::remove_dir(&dir);
        "write_failed"
    })?;
    let result = (|| {
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|_| "write_failed")?;
        drop(file);
        if file_hash(&stage).as_deref() != Some(&candidate.hash)
            || version(&stage).as_deref() != Some(&target)
        {
            return Err("verify");
        }
        let hash = file_hash(exe).ok_or("write_failed")?;
        if version(exe).as_deref() != Some(CURRENT) {
            return Err("changed");
        }
        let backup = dir.join(format!("previous-{hash}.bak"));
        // ReplaceFileW overwrites its backup, so reject any existing entry,
        // including a dangling symlink.
        if !matches!(fs::symlink_metadata(&backup), Err(e) if e.kind() == ErrorKind::NotFound) {
            return Err("write_failed");
        }
        replace(exe, &stage, &backup)
    })();
    if result.is_err() {
        let _ = fs::remove_file(stage);
        let _ = fs::remove_dir(dir);
    }
    result
}

// The old image remains mapped until exit. Only remove the matching backup
// after the version that replaced it has successfully started.
pub(super) fn cleanup() -> Option<String> {
    let exe = env::current_exe().ok()?;
    remove_backup(&staging(&exe, CURRENT)?)
}

fn remove_backup(dir: &Path) -> Option<String> {
    if !regular(dir)?.is_dir() {
        return None;
    }
    let (path, hash) = fs::read_dir(dir)
        .ok()?
        .take(32)
        .flatten()
        .find_map(|entry| {
            let name = entry.file_name();
            let hash = name
                .to_str()?
                .strip_prefix("previous-")?
                .strip_suffix(".bak")?;
            (hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
                .then(|| (entry.path(), hash.to_owned()))
        })?;
    if file_hash(&path)? != hash {
        return None;
    }
    // Older updaters saved the target version before restarting. Read the
    // verified old image's version resource while the backup still exists.
    let previous = version(&path);
    if fs::remove_file(path).is_ok() {
        let _ = fs::remove_dir(dir);
    }
    previous
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_swap_verified_files_and_remove_our_own_backup() {
        // Disposable copies of the test binary, never launched or installed.
        let dir = env::temp_dir().join(format!("ccg-update-test-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let exe = dir.join("renamed app.exe");
        let mut bytes = fs::read(env::current_exe().unwrap()).unwrap();
        fs::write(&exe, &bytes).unwrap();
        let original = sha256(&bytes);
        let stage = staging(&exe, CURRENT).unwrap();
        bytes.extend_from_slice(b"test overlay");
        let candidate = Candidate {
            version: CURRENT.parse().unwrap(),
            path: String::new(),
            size: bytes.len(),
            hash: sha256(&bytes),
        };
        assert_eq!(install_at(&exe, &candidate, b"MZbad"), Err("verify"));
        assert!(!stage.exists());
        assert_eq!(file_hash(&exe).unwrap(), original);
        fs::create_dir(&stage).unwrap();
        let unrelated = stage.join("new.exe");
        fs::write(&unrelated, b"keep").unwrap();
        install_at(&exe, &candidate, &bytes).unwrap();
        assert_eq!(file_hash(&exe).unwrap(), candidate.hash);
        let backup = stage.join(format!("previous-{original}.bak"));
        assert_eq!(file_hash(&backup).unwrap(), original);
        assert_eq!(remove_backup(&stage).as_deref(), Some(CURRENT));
        assert_eq!(fs::read(&unrelated).unwrap(), b"keep");
        assert!(!backup.exists());
        fs::remove_file(unrelated).unwrap();
        fs::remove_dir(stage).unwrap();
        fs::remove_file(exe).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
