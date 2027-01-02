//! Shared local I/O for Claude settings. Callers choose fixed relative names.
use std::{
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Read, Write},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Path, PathBuf},
    ptr::null,
    sync::Mutex,
};
use windows::core::HSTRING;
use windows_sys::Win32::{
    Storage::FileSystem::{
        GetDriveTypeW, GetFileInformationByHandle, MoveFileExW, ReplaceFileW,
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE, MOVEFILE_WRITE_THROUGH,
    },
    System::WindowsProgramming::{DRIVE_FIXED, DRIVE_RAMDISK, DRIVE_REMOVABLE},
};

pub(super) const MAX_BYTES: usize = 4 * 1024 * 1024;
const INVALID: &str = "invalid_path";

fn local(path: &Path) -> Result<PathBuf, String> {
    if path.components().any(|p| p == Component::ParentDir) {
        return Err(INVALID.into());
    }
    let path = crate::documents::resolve("", path.to_str().ok_or(INVALID)?)?;
    let root = path.ancestors().last().ok_or(INVALID)?;
    match unsafe { GetDriveTypeW(HSTRING::from(root.as_os_str()).as_ptr()) } {
        DRIVE_FIXED | DRIVE_RAMDISK | DRIVE_REMOVABLE => Ok(path),
        _ => Err(INVALID.into()),
    }
}

// Open components in order without following links. Keep these handles alive
// without FILE_SHARE_DELETE so a directory cannot be swapped out mid-operation.
fn lock_dirs(dir: &Path, create: bool) -> Result<Option<Vec<File>>, String> {
    let mut handles = Vec::new();
    let mut path = dir.ancestors().last().ok_or(INVALID)?.to_owned();
    for part in dir.strip_prefix(&path).map_err(|_| INVALID)? {
        path.push(part);
        let open = || {
            OpenOptions::new()
                .access_mode(0)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
                .open(&path)
        };
        let file = match open() {
            Ok(f) => f,
            Err(e) if e.kind() == ErrorKind::NotFound => {
                if !create {
                    return Ok(None);
                }
                fs::create_dir(&path).map_err(|_| "write_failed")?;
                open().map_err(|_| INVALID)?
            }
            Err(_) => return Err(INVALID.into()),
        };
        let meta = file.metadata().map_err(|_| INVALID)?;
        if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(INVALID.into());
        }
        handles.push(file);
    }
    Ok(Some(handles))
}

pub(crate) fn config_dir() -> Result<PathBuf, String> {
    let projects = crate::history::projects().map_err(|_| INVALID)?;
    let root = local(projects.parent().ok_or(INVALID)?)?;
    lock_dirs(&root, false)?;
    Ok(root)
}

// Only the explicit session action may create a missing configuration
// directory. Revalidate the displayed target without reading its contents.
pub(super) fn instruction_dir(config: PathBuf, expected: &Path) -> Result<PathBuf, String> {
    let target = config.join("CLAUDE.md");
    if target != expected {
        return Err(INVALID.into());
    }
    let _lock = lock_dirs(&config, true)?;
    open(&target)?;
    Ok(config)
}

pub(crate) fn project_dir(cwd: &str) -> Result<PathBuf, String> {
    let root = local(Path::new(cwd))?;
    lock_dirs(&root, false)?.ok_or("not_found")?;
    Ok(root)
}

pub(super) fn names(dir: &Path) -> Result<Vec<String>, String> {
    let dir = local(dir)?;
    let Some(_lock) = lock_dirs(&dir, false)? else {
        return Ok(Vec::new());
    };
    let mut names: Vec<_> = fs::read_dir(&dir)
        .map_err(|_| "read_failed")?
        .filter_map(|e| e.ok()?.file_name().into_string().ok())
        .collect();
    names.sort_unstable();
    Ok(names)
}

pub(super) fn open(path: &Path) -> Result<Option<File>, String> {
    let path = local(path)?;
    let Some(_lock) = lock_dirs(path.parent().ok_or(INVALID)?, false)? else {
        return Ok(None);
    };
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(&path)
    {
        Ok(f) => f,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("read_failed".into()),
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
        || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || info.nNumberOfLinks != 1
    {
        return Err(INVALID.into());
    }
    Ok(Some(file))
}

pub(crate) fn read(path: &Path) -> Result<Option<String>, String> {
    read_limited(path, MAX_BYTES)
}

fn read_limited(path: &Path, limit: usize) -> Result<Option<String>, String> {
    let Some(file) = open(path)? else {
        return Ok(None);
    };
    let mut bytes = Vec::new();
    file.take((limit + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "read_failed")?;
    if bytes.len() > limit {
        return Err("too_large".into());
    }
    if bytes.contains(&0) {
        return Err("not_utf8".into());
    }
    Ok(Some(String::from_utf8(bytes).map_err(|_| "not_utf8")?))
}

pub(super) fn recycle(path: &Path) -> Result<(), String> {
    recycle_checked(path, None)
}
pub(crate) fn recycle_checked(path: &Path, expected: Option<&str>) -> Result<(), String> {
    let path = local(path)?;
    let root = path.ancestors().last().ok_or(INVALID)?;
    if unsafe { GetDriveTypeW(HSTRING::from(root.as_os_str()).as_ptr()) } != DRIVE_FIXED {
        return Err("recycle_failed".into());
    }
    let _lock = lock_dirs(path.parent().ok_or(INVALID)?, false)?.ok_or("not_found")?;
    let _file = open(&path)?.ok_or("not_found")?;
    if expected.is_some() && read(&path)?.as_deref() != expected {
        return Err("conflict".into());
    }
    crate::history::recycle_files(&[path]).map_err(|_| "recycle_failed".into())
}

pub(crate) fn write(path: &Path, original: Option<&str>, content: &str) -> Result<(), String> {
    write_limited(path, original, content, MAX_BYTES)
}

// A portable stylesheet may embed an 8 MiB wallpaper and an 8 MiB Persona.
// Keep the smaller limit on Claude configuration and workspace files.
pub(super) const STYLE_LIMIT: usize = 24 * 1024 * 1024;
pub(super) fn save_markdown(path: &Path, markdown: &str) -> Result<(), String> {
    const LIMIT: usize = 32 * 1024 * 1024;
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
    {
        return Err("invalid_path".into());
    }
    let original = read_limited(path, LIMIT)?;
    write_limited(path, original.as_deref(), markdown, LIMIT)
}
pub(super) fn save_style(path: &Path, css: &str) -> Result<(), String> {
    let name = path.file_name().and_then(|s| s.to_str()).ok_or(INVALID)?;
    if !name.to_ascii_lowercase().ends_with(".ccg.css") {
        // Only the exact filename in the native dialog has overwrite consent.
        let stem = if name.to_ascii_lowercase().ends_with(".css") {
            &name[..name.len() - 4]
        } else {
            name
        };
        return write_limited(
            &path.with_file_name(format!("{stem}.ccg.css")),
            None,
            css,
            STYLE_LIMIT,
        );
    }
    let original = read_limited(path, STYLE_LIMIT)?;
    write_limited(path, original.as_deref(), css, STYLE_LIMIT)
}

fn write_limited(
    path: &Path,
    original: Option<&str>,
    content: &str,
    limit: usize,
) -> Result<(), String> {
    static WRITES: Mutex<()> = Mutex::new(());
    let _guard = WRITES.lock().map_err(|_| "write_failed")?;
    if content.len() > limit {
        return Err("too_large".into());
    }
    if content.contains('\0') {
        return Err("not_utf8".into());
    }
    let path = local(path)?;
    let dir = path.parent().ok_or(INVALID)?;
    let _lock = lock_dirs(dir, original.is_none())?.ok_or("conflict")?;
    let id = unsafe { windows::Win32::System::Com::CoCreateGuid() }.map_err(|_| "write_failed")?;
    let temp = dir.join(format!(".ccg-{id:?}.tmp"));
    let mut file = File::create_new(&temp).map_err(|_| "write_failed")?;
    let result = (|| {
        file.write_all(content.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|_| "write_failed")?;
        drop(file);
        if read_limited(&path, limit)?.as_deref() != original {
            return Err("conflict".into());
        }
        // Both paths have already passed local(), which rules out UNC,
        // verbatim paths and parent components. Allow long project names.
        let wide = |p: &Path| HSTRING::from(format!(r"\\?\{}", p.display()).as_str());
        let dest = wide(&path);
        let src = wide(&temp);
        // ReplaceFile keeps the destination's ACLs and fails if it disappeared.
        // MoveFileEx without REPLACE_EXISTING can only create a new file.
        let ok = unsafe {
            if original.is_some() {
                ReplaceFileW(dest.as_ptr(), src.as_ptr(), null(), 0, null(), null())
            } else {
                MoveFileExW(src.as_ptr(), dest.as_ptr(), MOVEFILE_WRITE_THROUGH)
            }
        };
        if ok == 0 {
            return Err("write_failed".into());
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}
