//! Exchange local file references and rendered replies with the Windows Shell.
mod jpeg;
use super::{local_file, resolve, wide, Result};
use std::{
    path::{Path, PathBuf},
    ptr, thread,
    time::Duration,
};
use windows::{
    core::{Interface, HSTRING},
    Win32::{
        System::Com::IDataObject,
        UI::Shell::{BHID_DataObject, IShellItem, SHCreateItemFromParsingName},
    },
};
use windows_sys::Win32::{
    Foundation::{GlobalFree, HGLOBAL, HWND},
    System::{
        DataExchange::{
            CloseClipboard, EmptyClipboard, GetClipboardData, GetClipboardOwner,
            IsClipboardFormatAvailable, OpenClipboard, SetClipboardData,
        },
        Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT},
        Ole::{OleInitialize, OleUninitialize, CF_HDROP, DROPEFFECT_COPY},
    },
    UI::{
        Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON},
        Shell::{DragQueryFileW, SHDoDragDrop, DROPFILES},
    },
};

const FAILED: &str = "clipboard_failed";
const DRAG_FAILED: &str = "drag_failed";
const READ_FAILED: &str = "clipboard_read_failed";

// CF_HDROP contains paths, including directories. Do not open the files or
// consume Explorer's cut operation. The borrowed HDROP stays on the clipboard.
fn file_paths(drop: HGLOBAL) -> Result<Vec<String>> {
    let count = unsafe { DragQueryFileW(drop, u32::MAX, ptr::null_mut(), 0) };
    let mut paths = Vec::new();
    for index in 0..count {
        let len = unsafe { DragQueryFileW(drop, index, ptr::null_mut(), 0) };
        if !(1..32767).contains(&len) {
            return Err("invalid_path");
        }
        let mut buf = vec![0; len as usize + 1];
        if unsafe { DragQueryFileW(drop, index, buf.as_mut_ptr(), len + 1) } != len {
            return Err(READ_FAILED);
        }
        let value = String::from_utf16(&buf[..len as usize]).map_err(|_| "invalid_path")?;
        // Only absolute local paths can become quoted CLI mentions.
        let path = resolve("", &value)?;
        paths.push(path.to_string_lossy().into_owned());
    }
    Ok(paths)
}

fn with_clipboard<T>(owner: HWND, op: impl FnOnce() -> Result<T>) -> Result<T> {
    for attempt in 0..5 {
        if attempt > 0 {
            thread::sleep(Duration::from_millis(12));
        }
        // SAFETY: open, perform the whole operation and close on one thread.
        if unsafe { OpenClipboard(owner) } != 0 {
            let result = op();
            unsafe { CloseClipboard() };
            return result;
        }
    }
    Err(if owner.is_null() { READ_FAILED } else { FAILED })
}

#[tauri::command]
pub async fn clipboard_files(window: tauri::WebviewWindow) -> Result<tauri::ipc::Response> {
    let owner = window.hwnd().map_err(|_| READ_FAILED)?.0 as usize;
    tauri::async_runtime::spawn_blocking(move || {
        let drop = u32::from(CF_HDROP);
        let jpeg = jpeg::format();
        let own_reply = || unsafe {
            jpeg != 0
                && GetClipboardOwner() == owner as HWND
                && IsClipboardFormatAvailable(jpeg) != 0
        };
        if unsafe { IsClipboardFormatAvailable(drop) } == 0 && !own_reply() {
            return Ok(tauri::ipc::Response::new("[]".to_string()));
        }
        with_clipboard(ptr::null_mut(), || unsafe {
            // Recheck under the lock. Explorer files keep priority over images.
            if IsClipboardFormatAvailable(drop) != 0 {
                let handle = GetClipboardData(drop);
                if handle.is_null() {
                    return Err(READ_FAILED);
                }
                let paths = file_paths(handle)?;
                let json = serde_json::to_string(&paths).map_err(|_| READ_FAILED)?;
                return Ok(tauri::ipc::Response::new(json));
            }
            if own_reply() {
                return jpeg::read(GetClipboardData(jpeg)).map(tauri::ipc::Response::new);
            }
            Ok(tauri::ipc::Response::new("[]".to_string()))
        })
    })
    .await
    .map_err(|_| READ_FAILED)?
}

fn transfer_source(cwd: &str, value: &str) -> Result<PathBuf> {
    let (path, meta) = local_file(cwd, value)?;
    // resolve() strips trailing separators. An explicit folder reference
    // must never silently export a regular file with the same name.
    if meta.is_dir() || (meta.is_file() && !value.ends_with(['/', '\\'])) {
        Ok(path)
    } else {
        Err("invalid_path")
    }
}

// Windows takes ownership only if SetClipboardData succeeds.
struct ClipboardData(HGLOBAL);

impl Drop for ClipboardData {
    fn drop(&mut self) {
        unsafe { GlobalFree(self.0) };
    }
}

impl ClipboardData {
    fn new(bytes: usize, fill: impl FnOnce(&mut [u8]) -> Result<()>) -> Result<Self> {
        // SAFETY: the handle is newly allocated and the slice is borrowed only
        // while locked. Zero padding so it cannot expose unrelated memory.
        unsafe {
            let handle = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, bytes);
            if handle.is_null() {
                return Err(FAILED);
            }
            let data = Self(handle);
            let p = GlobalLock(handle).cast::<u8>();
            if p.is_null() {
                return Err(FAILED);
            }
            let result = fill(std::slice::from_raw_parts_mut(p, bytes));
            GlobalUnlock(handle);
            result.map(|_| data)
        }
    }

    fn publish(self, format: u32) -> Result<()> {
        if unsafe { SetClipboardData(format, self.0) }.is_null() {
            return Err(FAILED);
        }
        std::mem::forget(self);
        Ok(())
    }
}

fn prepare(cwd: &str, value: &str) -> Result<ClipboardData> {
    let path = transfer_source(cwd, value)?;
    let mut names = wide(&path);
    names.push(0); // A second NUL terminates the list.
    pack_drop(&names)
}

fn pack_drop(names: &[u16]) -> Result<ClipboardData> {
    let offset = size_of::<DROPFILES>();
    ClipboardData::new(offset + size_of_val(names), |data| unsafe {
        let p = data.as_mut_ptr();
        p.cast::<DROPFILES>().write(DROPFILES {
            pFiles: offset as u32,
            fWide: 1,
            ..Default::default()
        });
        ptr::copy_nonoverlapping(names.as_ptr(), p.add(offset).cast(), names.len());
        Ok(())
    })
}

#[tauri::command]
pub async fn copy_file(window: tauri::WebviewWindow, cwd: String, path: String) -> Result<()> {
    let owner = window.hwnd().map_err(|_| FAILED)?.0 as usize;
    tauri::async_runtime::spawn_blocking(move || {
        // Validate and allocate before taking the clipboard. A broken link
        // must leave the previous clipboard contents intact.
        let data = prepare(&cwd, &path)?;
        with_clipboard(owner as HWND, || {
            if unsafe { EmptyClipboard() } == 0 {
                return Err(FAILED);
            }
            data.publish(CF_HDROP.into())
        })
    })
    .await
    .map_err(|_| FAILED)?
}

#[tauri::command]
pub async fn copy_reply_jpeg(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<()> {
    let owner = window.hwnd().map_err(|_| FAILED)?.0 as usize;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(FAILED);
    };
    jpeg::validate(bytes)?;
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || jpeg::copy(owner as HWND, &bytes))
        .await
        .map_err(|_| FAILED)?
}

fn with_shell_item<T>(path: &Path, use_item: impl FnOnce(&IDataObject) -> Result<T>) -> Result<T> {
    // Keep the apartment, Shell data object, and drag loop on the same thread.
    unsafe {
        if OleInitialize(ptr::null()) < 0 {
            return Err(DRAG_FAILED);
        }
        let result = (|| {
            let item: IShellItem =
                SHCreateItemFromParsingName(&HSTRING::from(path.as_os_str()), None)
                    .map_err(|_| DRAG_FAILED)?;
            let data: IDataObject = item
                .BindToHandler(None, &BHID_DataObject)
                .map_err(|_| DRAG_FAILED)?;
            use_item(&data)
        })();
        OleUninitialize();
        result
    }
}

fn drag(owner: HWND, path: &Path) -> Result<()> {
    with_shell_item(path, |data| unsafe {
        // A quick release while resolving the path cancels the gesture.
        if GetAsyncKeyState(VK_LBUTTON.into()) >= 0 {
            return Ok(());
        }
        let mut effect = 0;
        // Use Explorer's default drop source. Only offer copy, even for a
        // same-volume destination. Escape and rejected drops are normal.
        if SHDoDragDrop(
            owner,
            data.as_raw(),
            ptr::null_mut(),
            DROPEFFECT_COPY,
            &mut effect,
        ) < 0
        {
            return Err(DRAG_FAILED);
        }
        Ok(())
    })
}

#[tauri::command]
pub async fn drag_file(window: tauri::WebviewWindow, cwd: String, path: String) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = transfer_source(&cwd, &path)?;
        let owner = window.hwnd().map_err(|_| DRAG_FAILED)?.0 as usize;
        // Dispatch after the WebView's pointer handler has returned. Keep
        // the IPC request live until the native drop loop actually finishes.
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        window
            .run_on_main_thread(move || {
                let _ = tx.send(drag(owner as HWND, &path));
            })
            .map_err(|_| DRAG_FAILED)?;
        rx.recv().map_err(|_| DRAG_FAILED)?
    })
    .await
    .map_err(|_| DRAG_FAILED)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn read_drop(handle: HGLOBAL) -> (u32, PathBuf) {
        let mut buf = [0u16; 1024];
        // SAFETY: callers own the HDROP for the duration of both queries.
        let (count, len) = unsafe {
            (
                DragQueryFileW(handle, u32::MAX, ptr::null_mut(), 0),
                DragQueryFileW(handle, 0, buf.as_mut_ptr(), buf.len() as u32),
            )
        };
        (
            count,
            String::from_utf16(&buf[..len as usize]).unwrap().into(),
        )
    }

    #[test]
    fn reads_mixed_shell_paths_in_order_without_a_fixed_size_buffer() {
        let long = format!(r"C:\{}目录\记录.txt", "nested\\".repeat(200));
        let paths = [r"D:\资料 文件夹", long.as_str(), r"C:\pic 🖼.png"];
        let list = |paths: &[&str]| {
            let mut names = Vec::new();
            for path in paths {
                names.extend(wide(Path::new(path)));
            }
            names.push(0);
            pack_drop(&names).unwrap()
        };
        assert_eq!(file_paths(list(&paths).0).unwrap(), paths);
        for bad in [
            r"relative.txt",
            r"\\host\folder",
            r"C:\a.txt:stream",
            "C:\\a\ntext",
        ] {
            assert_eq!(file_paths(list(&[bad]).0), Err("invalid_path"));
        }
    }

    #[test]
    fn shell_reads_one_original_unicode_file_without_touching_the_clipboard() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_str().unwrap();
        let name = "要复制的 文件 #1 🦊.bin";
        let path = dir.path().join(name);
        fs::write(&path, [0, 253, 255]).unwrap();
        for value in [name, path.to_str().unwrap()] {
            let item = prepare(cwd, value).unwrap();
            assert_eq!(read_drop(item.0), (1, path.clone()));
            assert_eq!(file_paths(item.0).unwrap(), [path.to_str().unwrap()]);
        }
        assert_eq!(fs::read(&path).unwrap(), [0, 253, 255]);
        assert!(matches!(prepare(cwd, "absent.txt"), Err("not_found")));
        let folder = prepare(cwd, ".").unwrap();
        assert_eq!(file_paths(folder.0).unwrap(), [cwd]);
        for value in [r"\\host\file", "C:relative", "file:stream", "nul"] {
            assert!(matches!(prepare(cwd, value), Err("invalid_path")));
        }
    }

    #[test]
    fn drag_source_exports_one_shell_item_for_files_and_folders() {
        use windows::Win32::System::{
            Com::{DVASPECT_CONTENT, FORMATETC, TYMED_HGLOBAL},
            Ole::ReleaseStgMedium,
        };
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_str().unwrap();
        let path = dir.path().join("文件 & sheet #1.txt");
        fs::write(&path, "original").unwrap();
        let folder = dir.path().join("测试 资料");
        fs::create_dir_all(folder.join("sub.folder")).unwrap();
        let child = folder.join("sub.folder/keep.txt");
        fs::write(&child, "untouched").unwrap();
        for value in [
            path.to_str().unwrap(),
            folder.to_str().unwrap(),
            "./测试 资料",
            "测试 资料/",
            r"测试 资料\",
            "测试 资料/sub.folder",
        ] {
            let source = transfer_source(cwd, value).unwrap();
            let dropped = with_shell_item(&source, |item| {
                let format = FORMATETC {
                    cfFormat: CF_HDROP,
                    dwAspect: DVASPECT_CONTENT.0,
                    lindex: -1,
                    tymed: TYMED_HGLOBAL.0 as u32,
                    ..Default::default()
                };
                // Read the actual Explorer payload, without starting an interactive drag.
                unsafe {
                    let mut data = item.GetData(&format).unwrap();
                    let result = read_drop(data.u.hGlobal.0);
                    ReleaseStgMedium(&mut data);
                    Ok(result)
                }
            })
            .unwrap();
            assert_eq!(dropped, (1, source), "{value}");
        }
        assert_eq!(fs::read_to_string(child).unwrap(), "untouched");
        assert_eq!(fs::read_to_string(path).unwrap(), "original");
    }

    #[test]
    fn drag_requires_an_existing_local_target_and_respects_folder_separators() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_str().unwrap();
        fs::write(dir.path().join("file"), "untouched").unwrap();
        assert_eq!(transfer_source(cwd, "gone/"), Err("not_found"));
        for value in [
            "file/",
            r"file\",
            r"\\host\folder",
            "file:stream",
            "nul",
            "C:relative",
        ] {
            assert_eq!(transfer_source(cwd, value), Err("invalid_path"), "{value}");
        }
    }
}
