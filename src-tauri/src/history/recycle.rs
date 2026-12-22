use super::{checked_child, cwd_key, is_id, project_dirs, summary};
use std::io;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use windows::core::{implement, Ref, Result as WinResult, HRESULT, HSTRING, PCWSTR};
use windows::Win32::{
    Foundation::E_ABORT,
    System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    },
    UI::Shell::{
        FileOperation, IFileOperation, IFileOperationProgressSink, IFileOperationProgressSink_Impl,
        IShellItem, SHCreateItemFromParsingName, FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE,
        FOF_NORECURSION, FOF_NO_CONNECTED_ELEMENTS, FOF_NO_UI, TSF_DELETE_RECYCLE_IF_POSSIBLE,
    },
};
use windows_sys::Win32::{
    Storage::FileSystem::{GetDriveTypeW, FILE_ATTRIBUTE_REPARSE_POINT},
    System::WindowsProgramming::DRIVE_FIXED,
};

// The UI supplies an identity, never a file path. Unlike locate(), picking
// the newest transcript when two projects share an ID is unsafe here.
fn target(root: &Path, id: &str, cwd: &str) -> io::Result<PathBuf> {
    let invalid = || {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid session or history path",
        )
    };
    if !is_id(id) || cwd.is_empty() || !root.is_absolute() {
        return Err(invalid());
    }
    let drive = root.ancestors().last().ok_or_else(invalid)?;
    if unsafe { GetDriveTypeW(HSTRING::from(drive.as_os_str()).as_ptr()) } != DRIVE_FIXED {
        return Err(io::Error::other("Recycling requires a local fixed drive"));
    }
    for ancestor in root.ancestors() {
        if ancestor.symlink_metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(invalid());
        }
    }
    let root = root.canonicalize()?;
    let filename = format!("{id}.jsonl");
    let expected = cwd_key(cwd);
    let mut matches = Vec::new();
    for dir in project_dirs(&root)? {
        let name = dir
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(invalid)?;
        let dir = checked_child(&root, name, true)?;
        let path = match checked_child(&dir, &filename, false) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            result => result?,
        };
        if summary(&path, id, &mut Vec::new())?.is_some_and(|s| cwd_key(&s.cwd) == expected) {
            matches.push(path);
        }
    }
    let path = match matches.as_slice() {
        [path] => path,
        [] => {
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                "Claude session not found in this project",
            ))
        }
        _ => return Err(io::Error::other("Multiple matching Claude sessions")),
    };
    // The Shell parses an ordinary, non-verbatim Windows path. Ensure it
    // names the same file even in the presence of special Win32 names.
    let plain = Path::new(
        path.to_str()
            .and_then(|s| s.strip_prefix(r"\\?\"))
            .ok_or_else(invalid)?,
    );
    if !plain.is_absolute() || plain.canonicalize()? != *path {
        return Err(invalid());
    }
    Ok(plain.to_owned())
}

pub(super) fn session(root: &Path, id: &str, cwd: &str) -> io::Result<()> {
    let path = target(root, id, cwd)?;
    recycle_file(&path).map_err(io::Error::other)?;
    if path.try_exists()? {
        return Err(io::Error::other("Windows could not recycle the session"));
    }
    Ok(())
}

fn recycle_file(path: &Path) -> WinResult<()> {
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }
    // The shell objects must be released on this worker before COM teardown.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let _apartment = Apartment;
        let operation: IFileOperation =
            CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)?;
        operation.SetOperationFlags(
            FOFX_RECYCLEONDELETE
                | FOFX_EARLYFAILURE
                | FOF_NO_UI
                | FOF_NORECURSION
                | FOF_NO_CONNECTED_ELEMENTS,
        )?;
        let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(path.as_os_str()), None)?;
        let guard: IFileOperationProgressSink = RecycleOnly.into();
        operation.DeleteItem(&item, &guard)?;
        operation.PerformOperations()?;
        if operation.GetAnyOperationsAborted()?.as_bool() {
            return Err(E_ABORT.into());
        }
    }
    Ok(())
}

#[implement(IFileOperationProgressSink)]
struct RecycleOnly;

type Item<'a> = Ref<'a, IShellItem>;

macro_rules! ignore_events {
    ($($name:ident($($arg:ty),*);)*) => {
        $(fn $name(&self, $(_: $arg),*) -> WinResult<()> { Ok(()) })*
    };
}

impl IFileOperationProgressSink_Impl for RecycleOnly_Impl {
    // Windows can retry a failed recycle as a permanent deletion. Veto it
    // before execution, including when the Recycle Bin is disabled or full.
    fn PreDeleteItem(&self, flags: u32, _: Item) -> WinResult<()> {
        if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32 == 0 {
            return Err(E_ABORT.into());
        }
        Ok(())
    }

    ignore_events! {
        StartOperations();
        FinishOperations(HRESULT);
        PreRenameItem(u32, Item, &PCWSTR);
        PostRenameItem(u32, Item, &PCWSTR, HRESULT, Item);
        PreMoveItem(u32, Item, Item, &PCWSTR);
        PostMoveItem(u32, Item, Item, &PCWSTR, HRESULT, Item);
        PreCopyItem(u32, Item, Item, &PCWSTR);
        PostCopyItem(u32, Item, Item, &PCWSTR, HRESULT, Item);
        PostDeleteItem(u32, Item, HRESULT, Item);
        PreNewItem(u32, Item, &PCWSTR);
        PostNewItem(u32, Item, &PCWSTR, &PCWSTR, u32, HRESULT, Item);
        UpdateProgress(u32, u32);
        ResetTimer();
        PauseTimer();
        ResumeTimer();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    const ID: &str = "a1cfe375-b790-4dfa-a632-2b512a38bbac";
    const CWD: &str = "D:/Test project";

    struct Temp(PathBuf);
    impl Temp {
        fn new() -> Self {
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path =
                std::env::temp_dir().join(format!("ccg-recycle-{}-{nonce}", std::process::id()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }

        fn transcript(&self, project: &str, cwd: &str) -> PathBuf {
            let dir = self.0.join(project);
            fs::create_dir_all(&dir).unwrap();
            let path = dir.join(format!("{ID}.jsonl"));
            let row = serde_json::json!({"type":"user", "sessionId": ID, "cwd": cwd, "message":{"content":"CCG synthetic test"}});
            fs::write(&path, row.to_string()).unwrap();
            path
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn unique_match_by_project_and_id_only() {
        let temp = Temp::new();
        let selected = temp.transcript("project", CWD);
        let other = temp.transcript("other", "D:/Other");
        assert_eq!(target(&temp.0, ID, r"d:\test project\").unwrap(), selected);
        assert!(target(&temp.0, ID, "D:/Missing").is_err());
        assert!(target(&temp.0, "../project", CWD).is_err());
        temp.transcript("duplicate", CWD);
        assert!(target(&temp.0, ID, CWD).is_err());
        assert!(selected.is_file() && other.is_file());
    }

    #[test]
    fn reject_sidechains_and_nested_or_malformed_records() {
        let temp = Temp::new();
        temp.transcript("project/nested/subagents", CWD);
        let path = temp.transcript("project", CWD);
        fs::write(
            &path,
            r#"{"type":"user","cwd":"D:/Test project","isSidechain":true}"#,
        )
        .unwrap();
        assert!(target(&temp.0, ID, CWD).is_err());
        fs::write(path, "invalid").unwrap();
        assert!(target(&temp.0, ID, CWD).is_err());
    }

    #[test]
    fn reject_links_in_the_history_path() {
        use std::os::windows::fs::{symlink_dir, symlink_file};
        let temp = Temp::new();
        let outside = temp.transcript("isolated/fixture", CWD);
        let root = temp.0.join("projects");
        let project = root.join("project");
        fs::create_dir_all(&project).unwrap();
        if let Err(error) = symlink_file(&outside, project.join(format!("{ID}.jsonl"))) {
            // Creating test symlinks requires Developer Mode or a privilege.
            if error.raw_os_error() == Some(1314) {
                return;
            }
            panic!("{error}");
        }
        assert!(target(&root, ID, CWD).is_err());
        let alias = temp.0.join("link");
        symlink_dir(temp.0.join("isolated"), &alias).unwrap();
        assert!(target(&alias, ID, CWD).is_err());
        assert!(outside.is_file());
    }

    #[test]
    fn sink_vetoes_permanent_delete() {
        let guard: IFileOperationProgressSink = RecycleOnly.into();
        unsafe {
            guard
                .PreDeleteItem(TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32, None)
                .unwrap();
            assert_eq!(guard.PreDeleteItem(0, None).unwrap_err().code(), E_ABORT);
        }
    }

    #[test]
    #[ignore = "Sends one synthetic file from a fresh temporary folder to the Windows Recycle Bin"]
    fn shell_recycles_only_the_selected_transcript() {
        let temp = Temp::new();
        let selected = temp.transcript("project", CWD);
        let other = temp.transcript("other", "D:/Other");
        let child = temp.transcript(&format!("project/{ID}/subagents"), CWD);
        let index = temp.0.join("project/sessions-index.json");
        fs::write(&index, "untouched").unwrap();
        session(&temp.0, ID, CWD).unwrap();
        assert!(!selected.exists());
        assert!(other.is_file() && child.is_file());
        assert_eq!(fs::read_to_string(index).unwrap(), "untouched");
    }
}
