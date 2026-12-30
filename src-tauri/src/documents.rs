//! Local file previews. Only an explicit open_document action invokes an association.

pub mod media;
pub mod transfer;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    fs::{self, OpenOptions},
    io::{self, Read},
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Path, PathBuf},
    ptr::null,
};
use windows_sys::Win32::{
    Storage::FileSystem::{
        FileAttributeTagInfo, GetDriveTypeW, GetFileInformationByHandleEx,
        FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS,
        FILE_ATTRIBUTE_RECALL_ON_OPEN, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    },
    System::{
        Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
        SystemServices::{IO_REPARSE_TAG_CLOUD, IO_REPARSE_TAG_CLOUD_MASK},
        WindowsProgramming::{DRIVE_CDROM, DRIVE_FIXED, DRIVE_RAMDISK, DRIVE_REMOVABLE},
    },
    UI::{
        Shell::{
            ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems, ShellExecuteExW,
            SEE_MASK_FLAG_NO_UI, SEE_MASK_IDLIST, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
        },
        WindowsAndMessaging::SW_SHOWNORMAL,
    },
};

const MAX_TEXT: u64 = 2 * 1024 * 1024;
const MAX_MEDIA: u64 = 24 * 1024 * 1024;
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Serialize)]
pub struct Document {
    path: PathBuf,
    kind: &'static str,
    content: String,
}

pub(crate) fn io_error(error: io::Error) -> &'static str {
    match error.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => "not_found",
        io::ErrorKind::PermissionDenied => "access_denied",
        io::ErrorKind::InvalidInput => "invalid_path",
        _ => "read_failed",
    }
}

fn device(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "CON" | "NUL" | "AUX" | "PRN" | "CONIN$" | "CONOUT$" | "CLOCK$"
    ) || stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|n| n.chars().count() == 1 && "0123456789¹²³".contains(n))
}

// Resolve from the conversation directory, never the process working directory.
// Only a drive letter may introduce a colon. This excludes UNC, device, ADS,
// URL, drive-relative and shell-namespace paths before filesystem access.
pub(crate) fn resolve(cwd: &str, path: &str) -> Result<PathBuf> {
    if path.trim().is_empty() || path.starts_with(['/', '\\']) {
        return Err("invalid_path");
    }
    let joined = if path.as_bytes().get(1) == Some(&b':') {
        path.to_owned()
    } else {
        if path.contains(':') || !Path::new(cwd).is_absolute() {
            return Err("invalid_path");
        }
        format!(r"{cwd}\{path}")
    };
    let local = joined.replace('/', r"\");
    if !matches!(
        local.as_bytes(),
        [b'a'..=b'z' | b'A'..=b'Z', b':', b'\\', ..]
    ) || local.encode_utf16().count() >= 32767
    {
        return Err("invalid_path");
    }
    let mut out = PathBuf::from(&local[..3]);
    for part in local[3..].split('\\') {
        match part {
            "" | "." => continue,
            ".." if out.pop() => continue,
            _ => {}
        }
        if part.ends_with([' ', '.'])
            || part.contains([':', '*', '?', '"', '<', '>', '|'])
            || part.chars().any(char::is_control)
            || device(part)
        {
            return Err("invalid_path");
        }
        out.push(part);
    }
    Ok(out)
}

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}

// Synced files keep their cloud tag even after becoming fully local. Only
// accept this tag family, never path redirects or data requiring a download.
fn check_cloud_tag(tag: u32, attributes: u32) -> Result<()> {
    if tag & !IO_REPARSE_TAG_CLOUD_MASK != IO_REPARSE_TAG_CLOUD {
        return Err("invalid_path");
    }
    let remote = FILE_ATTRIBUTE_OFFLINE
        | FILE_ATTRIBUTE_RECALL_ON_OPEN
        | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS;
    if attributes & FILE_ATTRIBUTE_DIRECTORY == 0 && attributes & remote != 0 {
        return Err("cloud_only");
    }
    Ok(())
}

fn check_cloud_file(file: &fs::File) -> Result<()> {
    let mut info = FILE_ATTRIBUTE_TAG_INFO::default();
    // SAFETY: the file owns the handle and the buffer matches the requested class.
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileAttributeTagInfo,
            (&raw mut info).cast(),
            size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
        )
    } == 0
    {
        return Err(io_error(io::Error::last_os_error()));
    }
    check_cloud_tag(info.ReparseTag, info.FileAttributes)
}

fn local_file(cwd: &str, path: &str) -> Result<(PathBuf, fs::Metadata)> {
    let path = resolve(cwd, path)?;
    let root = path.ancestors().last().ok_or("invalid_path")?;
    // A local-looking drive can be mapped to a network share. Do not follow
    // junctions or symlinks that could also redirect a local path elsewhere.
    match unsafe { GetDriveTypeW(wide(root).as_ptr()) } {
        DRIVE_CDROM | DRIVE_FIXED | DRIVE_RAMDISK | DRIVE_REMOVABLE => {}
        _ => return Err("invalid_path"),
    }
    let mut meta = fs::symlink_metadata(root).map_err(io_error)?;
    let mut current = root.to_owned();
    for part in path.strip_prefix(root).unwrap().iter() {
        current.push(part);
        meta = fs::symlink_metadata(&current).map_err(io_error)?;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            let handle = OpenOptions::new()
                .access_mode(0)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(&current)
                .map_err(io_error)?;
            check_cloud_file(&handle)?;
        }
    }
    Ok((path, meta))
}

fn decode(bytes: Vec<u8>) -> Option<String> {
    let text = if bytes.starts_with(b"\xff\xfe") || bytes.starts_with(b"\xfe\xff") {
        if !bytes.len().is_multiple_of(2) {
            return None;
        }
        let convert = if bytes[0] == 0xff {
            u16::from_le_bytes
        } else {
            u16::from_be_bytes
        };
        char::decode_utf16(bytes[2..].chunks_exact(2).map(|v| convert([v[0], v[1]])))
            .collect::<std::result::Result<String, _>>()
            .ok()?
    } else {
        let mut text = String::from_utf8(bytes).ok()?;
        if text.starts_with('\u{feff}') {
            text.remove(0);
        }
        text
    };
    if text
        .bytes()
        .any(|b| b < 32 && !matches!(b, b'\t' | b'\r' | b'\n' | 12))
    {
        return None;
    }
    Some(text)
}

fn format(head: &[u8]) -> &'static str {
    if head.starts_with(b"%PDF-") {
        "pdf"
    } else if head.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if head.starts_with(b"\xff\xd8\xff") {
        "jpeg"
    } else if head.starts_with(b"GIF87a") || head.starts_with(b"GIF89a") {
        "gif"
    } else if head.starts_with(b"RIFF") && head.get(8..12) == Some(b"WEBP") {
        "webp"
    } else if head.starts_with(b"BM") && head.get(6..10) == Some(&[0; 4]) {
        "bmp"
    } else if head.get(4..12) == Some(b"ftypavif") {
        "avif"
    } else {
        "text"
    }
}

fn verified_file(path: &Path) -> Result<(fs::File, u64)> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(io_error)?;
    let meta = file.metadata().map_err(io_error)?;
    if !meta.is_file() {
        return Err("invalid_path");
    }
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        check_cloud_file(&file)?;
    }
    Ok((file, meta.len()))
}

fn preview(cwd: &str, value: &str) -> Result<Document> {
    let (path, meta) = local_file(cwd, value)?;
    let mut doc = Document {
        path,
        kind: "large",
        content: String::new(),
    };
    if meta.is_dir() {
        doc.kind = "directory";
        return Ok(doc);
    }
    if meta.len() > MAX_MEDIA {
        return Ok(doc);
    }
    let (mut file, size) = verified_file(&doc.path)?;
    let mut bytes = vec![0; size.min(16) as usize];
    file.read_exact(&mut bytes).map_err(io_error)?;
    let kind = format(&bytes);
    let limit = if kind == "text" { MAX_TEXT } else { MAX_MEDIA };
    if size > limit {
        return Ok(doc);
    }
    // A file may grow while a write is in progress. Bound the actual read too.
    file.take(limit + 1 - bytes.len() as u64)
        .read_to_end(&mut bytes)
        .map_err(io_error)?;
    if bytes.len() as u64 > limit {
        return Ok(doc);
    }
    (doc.kind, doc.content) = match kind {
        "text" => match decode(bytes) {
            Some(text) => ("text", text),
            None => ("binary", String::new()),
        },
        "pdf" => (kind, STANDARD.encode(bytes)),
        mime => {
            let mut uri = format!("data:image/{mime};base64,");
            STANDARD.encode_string(bytes, &mut uri);
            ("image", uri)
        }
    };
    Ok(doc)
}

#[tauri::command]
pub async fn preview_document(cwd: String, path: String) -> Result<Document> {
    tauri::async_runtime::spawn_blocking(move || preview(&cwd, &path))
        .await
        .map_err(|_| "read_failed")?
}

// Automatic previews must stay inside the conversation's project.
fn project_target(cwd: &str, value: &str) -> Result<PathBuf> {
    let project = resolve(cwd, ".")?;
    let target = resolve(cwd, value)?;
    if !target
        .ancestors()
        .skip(1)
        .any(|p| p.as_os_str().eq_ignore_ascii_case(project.as_os_str()))
    {
        return Err("invalid_path");
    }
    Ok(target)
}

fn project_image(cwd: &str, value: &str) -> Result<String> {
    let target = project_target(cwd, value)?;
    if !matches!(
        target
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "avif"
    ) {
        return Err("invalid_path");
    }
    let doc = preview(cwd, value)?;
    if doc.kind != "image" {
        return Err("invalid_image");
    }
    Ok(doc.content)
}

#[tauri::command]
pub async fn inline_image(cwd: String, path: String) -> Result<String> {
    tauri::async_runtime::spawn_blocking(move || project_image(&cwd, &path))
        .await
        .map_err(|_| "read_failed")?
}

fn can_open(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|ext| ext.to_str()) else {
        return false;
    };
    concat!(
        include_str!("../../src/lib/document-extensions.txt"),
        "\n",
        include_str!("../../src/lib/external-extensions.txt")
    )
    .split_ascii_whitespace()
    .any(|allowed| allowed.eq_ignore_ascii_case(ext))
}

#[derive(Clone, Copy)]
enum FileAction {
    Reveal,
    Open,
}

async fn shell_action(cwd: String, path: String, action: FileAction) -> Result<()> {
    let failure = match action {
        FileAction::Reveal => "reveal_failed",
        FileAction::Open => "open_failed",
    };
    tauri::async_runtime::spawn_blocking(move || {
        let (path, meta) = local_file(&cwd, &path)?;
        if matches!(action, FileAction::Open) && (!meta.is_file() || !can_open(&path)) {
            return Err("invalid_path");
        }
        let target = wide(&path);
        // Pass a single absolute shell item, never a command line. Complete
        // the dispatch on this worker before releasing the PIDL and COM.
        unsafe {
            if CoInitializeEx(null(), COINIT_APARTMENTTHREADED as u32) < 0 {
                return Err(failure);
            }
            let pidl = ILCreateFromPathW(target.as_ptr());
            if pidl.is_null() {
                CoUninitialize();
                return Err(failure);
            }
            let ok = match action {
                FileAction::Reveal => SHOpenFolderAndSelectItems(pidl, 0, null(), 0) >= 0,
                FileAction::Open => {
                    let mut info = SHELLEXECUTEINFOW {
                        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
                        fMask: SEE_MASK_IDLIST | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
                        lpVerb: windows_sys::w!("open"),
                        lpIDList: pidl.cast(),
                        nShow: SW_SHOWNORMAL,
                        ..Default::default()
                    };
                    ShellExecuteExW(&mut info) != 0
                }
            };
            ILFree(pidl);
            CoUninitialize();
            ok.then_some(()).ok_or(failure)
        }
    })
    .await
    .map_err(|_| failure)?
}

#[tauri::command]
pub async fn open_document(cwd: String, path: String) -> Result<()> {
    shell_action(cwd, path, FileAction::Open).await
}

// A directory link opens the folder itself, never the associated application
// for a similarly named file. Keep the same drive and reparse checks as previews.
fn directory_target(cwd: &str, value: &str) -> Result<PathBuf> {
    let (path, meta) = local_file(cwd, value)?;
    meta.is_dir().then_some(path).ok_or("invalid_path")
}

// Visible links without an extension can be either files or directories.
// Check metadata only, under the same local-path rules as a click.
#[tauri::command]
pub async fn document_directories(cwd: String, paths: Vec<String>) -> Result<Vec<String>> {
    if paths.len() > 128 {
        return Err("invalid_path");
    }
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .into_iter()
            .filter(|path| directory_target(&cwd, path).is_ok())
            .collect()
    })
    .await
    .map_err(|_| "read_failed")
}

#[tauri::command]
pub async fn open_directory(cwd: String, path: String) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = directory_target(&cwd, &path)?;
        let cwd = target
            .into_os_string()
            .into_string()
            .map_err(|_| "invalid_path")?;
        crate::explore(cwd)
    })
    .await
    .map_err(|_| "open_failed")?
}

#[tauri::command]
pub async fn reveal_document(cwd: String, path: String) -> Result<()> {
    shell_action(cwd, path, FileAction::Reveal).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_local_cloud_data_is_allowed_through_reparse_checks() {
        use windows_sys::Win32::System::SystemServices::{
            IO_REPARSE_TAG_MOUNT_POINT, IO_REPARSE_TAG_SYMLINK,
        };
        for tag in [0x9000001a, 0x9000601a, 0x9000e01a, 0x9000f01a] {
            assert_eq!(check_cloud_tag(tag, FILE_ATTRIBUTE_REPARSE_POINT), Ok(()));
            for attr in [
                FILE_ATTRIBUTE_OFFLINE,
                FILE_ATTRIBUTE_RECALL_ON_OPEN,
                FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS,
            ] {
                assert_eq!(check_cloud_tag(tag, attr), Err("cloud_only"));
            }
        }
        for tag in [
            0,
            IO_REPARSE_TAG_MOUNT_POINT,
            IO_REPARSE_TAG_SYMLINK,
            0x9000601b,
        ] {
            assert_eq!(
                check_cloud_tag(tag, FILE_ATTRIBUTE_DIRECTORY),
                Err("invalid_path")
            );
        }
    }

    #[test]
    fn opens_documents_but_not_programs_or_shortcuts() {
        for name in [
            "汇报 1.PPTX",
            "report.pdf",
            "demo.xlsx",
            "notes.md",
            "photo.png",
        ] {
            assert!(can_open(Path::new(name)));
        }
        for name in [
            "run.cmd",
            "run.ps1",
            "file.pdf.exe",
            "a.url",
            "file.lnk",
            "run.js",
            ".docx",
        ] {
            assert!(!can_open(Path::new(name)));
        }
    }

    #[test]
    fn directory_links_require_real_local_folders() {
        let root = std::env::temp_dir().join(format!("ccg-folder-links-{}", std::process::id()));
        let child = root.join("示例 输出");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&child).unwrap();
        let cwd = root.to_str().unwrap();
        for raw in ["示例 输出/", r".\示例 输出\", child.to_str().unwrap()] {
            assert_eq!(directory_target(cwd, raw).unwrap(), child);
        }
        assert_eq!(directory_target(cwd, "missing/"), Err("not_found"));
        fs::write(root.join("README"), b"text").unwrap();
        let paths = [
            child.to_str().unwrap(),
            r".\示例 输出",
            "README",
            "missing",
            r"\\server\share",
            "NUL",
        ];
        let directories = tauri::async_runtime::block_on(document_directories(
            cwd.to_owned(),
            paths.iter().map(|s| s.to_string()).collect(),
        ))
        .unwrap();
        assert_eq!(directories, &paths[..2]);
        fs::remove_file(root.join("README")).unwrap();
        for raw in [r"\\server\share\", r"\\?\C:\", "NUL/", "dir:stream/"] {
            assert_eq!(directory_target(cwd, raw), Err("invalid_path"));
        }
        for name in ["run.cmd", "report.pdf", "link.lnk"] {
            let path = root.join(name);
            fs::write(&path, b"").unwrap();
            assert_eq!(
                directory_target(cwd, &format!("{name}/")),
                Err("invalid_path")
            );
            fs::remove_file(path).unwrap();
        }
        fs::remove_dir(child).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn resolves_local_paths_without_accepting_namespaces_or_devices() {
        let cwd = r"D:\资料";
        assert_eq!(
            resolve(cwd, "./src/../文档 1.md").unwrap(),
            Path::new(r"D:\资料\文档 1.md")
        );
        assert_eq!(
            resolve("", "C:/work/A.txt").unwrap(),
            Path::new(r"C:\work\A.txt")
        );
        for raw in [
            "",
            r"\\host\share\doc",
            "//host/share",
            r"\\?\C:\test",
            r"\\.\NUL",
            "C:relative",
            "/rooted",
            "file:///C:/test",
            "https://example.org",
            "a:ads",
            "example.txt:stream",
            r"C:\dir\file::$DATA",
            "dir/con.txt",
            "NUL .log",
            "lpt¹.txt",
            "COM9",
            "CONOUT$",
            "a\0b",
            "dir./file",
        ] {
            assert_eq!(resolve(cwd, raw).unwrap_err(), "invalid_path", "{raw:?}");
        }
        assert!(resolve(r"\\host\share", "test.txt").is_err());
    }

    #[test]
    fn handles_utf_boms_without_rendering_binary_as_source() {
        let source = "中文🦀\r\n";
        assert_eq!(
            decode(format!("\u{feff}{source}").into_bytes()).unwrap(),
            source
        );
        for order in [u16::to_le_bytes, u16::to_be_bytes] {
            let bytes = format!("\u{feff}{source}")
                .encode_utf16()
                .flat_map(order)
                .collect();
            assert_eq!(decode(bytes).unwrap(), source);
        }
        for bytes in [
            b"\xFF\xFE\x00".as_slice(),
            b"\xFF\xFE\x00\xD8",
            b"abc\0def",
            b"\xff",
        ] {
            assert_eq!(decode(bytes.to_vec()), None);
        }
    }

    #[test]
    fn automatic_images_stay_local_and_verify_content() {
        let dir = std::env::temp_dir().join(format!("ccg-automatic-images-{}", std::process::id()));
        let root = dir.join("project");
        fs::create_dir_all(&root).unwrap();
        let cwd = root.to_str().unwrap();
        let image = root.join("1_masked.png");
        fs::write(&image, b"\x89PNG\r\n\x1a\n").unwrap();
        assert!(project_image(cwd, "1_masked.png")
            .unwrap()
            .starts_with("data:image/png;base64,"));
        assert!(project_image(cwd, image.to_str().unwrap()).is_ok());
        for raw in [
            "../file.png",
            "../project2/cat.png",
            "//server/share/a.png",
            "doc.txt",
            "http://site/cat.jpg",
        ] {
            assert_eq!(project_image(cwd, raw).unwrap_err(), "invalid_path");
        }
        fs::write(&image, b"not a picture").unwrap();
        assert_eq!(
            project_image(cwd, "1_masked.png").unwrap_err(),
            "invalid_image"
        );
        fs::remove_file(image).unwrap();
        fs::remove_dir(root).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn previews_inert_source_media_and_size_limits() {
        let dir = std::env::temp_dir().join(format!("ccg-文档-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let cwd = dir.to_str().unwrap();
        assert_eq!(preview(cwd, ".").unwrap().kind, "directory");
        assert_eq!(preview(cwd, "missing").err(), Some("not_found"));
        for (name, bytes, kind) in [
            ("页面.html", b"<script>alert(1)</script>".as_slice(), "text"),
            ("a.svg", b"<svg></svg>", "text"),
            ("image.png", b"\x89PNG\r\n\x1a\n", "image"),
            ("source.pdf", b"%PDF-1.7", "pdf"),
            ("file.zip", b"PK\x03\x04hello", "binary"),
        ] {
            let path = dir.join(name);
            fs::write(&path, bytes).unwrap();
            let doc = preview(cwd, name).unwrap();
            fs::remove_file(&path).unwrap();
            assert_eq!(doc.path, path);
            assert_eq!(doc.kind, kind);
            match kind {
                "text" => assert_eq!(doc.content.as_bytes(), bytes),
                "image" => assert_eq!(
                    doc.content,
                    format!("data:image/png;base64,{}", STANDARD.encode(bytes))
                ),
                "binary" => assert!(doc.content.is_empty()),
                _ => assert_eq!(doc.content, STANDARD.encode(bytes)),
            }
        }
        let path = dir.join("large.txt");
        for limit in [MAX_TEXT, MAX_MEDIA] {
            fs::File::create(&path).unwrap().set_len(limit + 1).unwrap();
            let doc = preview("", path.to_str().unwrap()).unwrap();
            assert_eq!(doc.kind, "large");
            assert!(doc.content.is_empty());
        }
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
