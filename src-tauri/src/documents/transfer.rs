//! Exchange local file references with the Windows Shell.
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
            CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable,
            OpenClipboard, SetClipboardData,
        },
        Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE},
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

#[tauri::command]
pub async fn clipboard_files() -> Result<Vec<String>> {
    tauri::async_runtime::spawn_blocking(|| {
        let format = CF_HDROP.into();
        for attempt in 0..5 {
            if unsafe { IsClipboardFormatAvailable(format) } == 0 {
                return Ok(Vec::new());
            }
            if attempt > 0 {
                thread::sleep(Duration::from_millis(12));
            }
            // SAFETY: open, query and close on this worker thread. The OS
            // owns the handle; copy every name before releasing the clipboard.
            unsafe {
                if OpenClipboard(ptr::null_mut()) == 0 {
                    continue;
                }
                let handle = GetClipboardData(format);
                let result = if handle.is_null() {
                    Err(READ_FAILED)
                } else {
                    file_paths(handle)
                };
                CloseClipboard();
                return result;
            }
        }
        Err(READ_FAILED)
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
struct FileDrop(HGLOBAL);

impl Drop for FileDrop {
    fn drop(&mut self) {
        unsafe { GlobalFree(self.0) };
    }
}

fn prepare(cwd: &str, value: &str) -> Result<FileDrop> {
    let path = transfer_source(cwd, value)?;
    let mut names = wide(&path);
    names.push(0); // A second NUL terminates the list.
    pack_drop(&names)
}

fn pack_drop(names: &[u16]) -> Result<FileDrop> {
    let offset = size_of::<DROPFILES>();
    let bytes = offset + size_of_val(names);
    // SAFETY: one movable allocation holds the packed header followed by the
    // entire UTF-16 list. It is unlocked before either transfer or cleanup.
    unsafe {
        let handle = GlobalAlloc(GMEM_MOVEABLE, bytes);
        if handle.is_null() {
            return Err(FAILED);
        }
        let data = FileDrop(handle);
        let p = GlobalLock(handle).cast::<u8>();
        if p.is_null() {
            return Err(FAILED);
        }
        p.cast::<DROPFILES>().write(DROPFILES {
            pFiles: offset as u32,
            fWide: 1,
            ..Default::default()
        });
        ptr::copy_nonoverlapping(names.as_ptr(), p.add(offset).cast(), names.len());
        GlobalUnlock(handle);
        Ok(data)
    }
}

#[tauri::command]
pub async fn copy_file(window: tauri::WebviewWindow, cwd: String, path: String) -> Result<()> {
    let owner = window.hwnd().map_err(|_| FAILED)?.0 as usize;
    tauri::async_runtime::spawn_blocking(move || {
        // Validate and allocate before taking the clipboard. A broken link
        // must leave the previous clipboard contents intact.
        let data = prepare(&cwd, &path)?;
        for attempt in 0..5 {
            if attempt > 0 {
                thread::sleep(Duration::from_millis(12));
            }
            // SAFETY: open and close on the same thread using the owning
            // WebView window. No clipboard handle survives this block.
            unsafe {
                if OpenClipboard(owner as HWND) == 0 {
                    continue;
                }
                let copied =
                    EmptyClipboard() != 0 && !SetClipboardData(CF_HDROP.into(), data.0).is_null();
                CloseClipboard();
                if copied {
                    std::mem::forget(data);
                    return Ok(());
                }
                return Err(FAILED);
            }
        }
        Err(FAILED)
    })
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
