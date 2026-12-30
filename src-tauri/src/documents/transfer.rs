//! Export a validated local file as a Shell item, never as a text path.
use super::{local_file, wide, Result};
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
        DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData},
        Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE},
        Ole::{OleInitialize, OleUninitialize, CF_HDROP, DROPEFFECT_COPY},
    },
    UI::{
        Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON},
        Shell::{SHDoDragDrop, DROPFILES},
    },
};

const FAILED: &str = "clipboard_failed";
const DRAG_FAILED: &str = "drag_failed";

fn source(cwd: &str, value: &str) -> Result<PathBuf> {
    let (path, meta) = local_file(cwd, value)?;
    if !meta.is_file() {
        return Err("directory");
    }
    Ok(path)
}

// Windows takes ownership only if SetClipboardData succeeds.
struct FileDrop(HGLOBAL);

impl Drop for FileDrop {
    fn drop(&mut self) {
        unsafe { GlobalFree(self.0) };
    }
}

fn prepare(cwd: &str, value: &str) -> Result<FileDrop> {
    let path = source(cwd, value)?;
    let mut names = wide(&path);
    names.push(0); // A second NUL terminates the list.
    let offset = size_of::<DROPFILES>();
    let bytes = offset + size_of_val(names.as_slice());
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
        let path = source(&cwd, &path)?;
        let owner = window.hwnd().map_err(|_| DRAG_FAILED)?.0 as usize;
        // Dispatch after the WebView's dragstart handler has returned. Keep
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
    use windows_sys::Win32::UI::Shell::DragQueryFileW;

    #[test]
    fn shell_reads_one_original_unicode_file_without_touching_the_clipboard() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_str().unwrap();
        let name = "要复制的 文件 #1 🦊.bin";
        let path = dir.path().join(name);
        fs::write(&path, [0, 253, 255]).unwrap();
        for value in [name, path.to_str().unwrap()] {
            let item = prepare(cwd, value).unwrap();
            let mut buf = [0u16; 1024];
            unsafe {
                assert_eq!(DragQueryFileW(item.0, u32::MAX, ptr::null_mut(), 0), 1);
                let n = DragQueryFileW(item.0, 0, buf.as_mut_ptr(), buf.len() as u32);
                assert_eq!(
                    String::from_utf16(&buf[..n as usize]).unwrap(),
                    path.to_str().unwrap()
                );
            }
        }
        assert_eq!(fs::read(&path).unwrap(), [0, 253, 255]);
        assert!(matches!(prepare(cwd, "absent.txt"), Err("not_found")));
        assert!(matches!(prepare(cwd, "."), Err("directory")));
        for value in [r"\\host\file", "C:relative", "file:stream", "nul"] {
            assert!(matches!(prepare(cwd, value), Err("invalid_path")));
        }
    }

    #[test]
    fn drag_source_offers_a_shell_file_drop() {
        use windows::Win32::System::Com::{DVASPECT_CONTENT, FORMATETC, TYMED_HGLOBAL};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("文件 & sheet #1.txt");
        fs::write(&path, "original").unwrap();
        with_shell_item(&path, |item| {
            let format = FORMATETC {
                cfFormat: CF_HDROP,
                dwAspect: DVASPECT_CONTENT.0,
                lindex: -1,
                tymed: TYMED_HGLOBAL.0 as u32,
                ..Default::default()
            };
            assert!(unsafe { item.QueryGetData(&format) }.is_ok());
            Ok(())
        })
        .unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), "original");
    }
}
