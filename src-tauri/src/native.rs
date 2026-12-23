//! An explicit native CLI view, launched only on demand. Never interpret terminal output as an API.
use portable_pty::{Child, CommandBuilder, MasterPty, NativePtySystem, PtySize, PtySystem};
use std::{
    io::{Read, Write},
    sync::Mutex,
    thread,
};
use tauri::{Emitter, State};
use windows_sys::Win32::{Foundation::CloseHandle, System::JobObjects::*};
struct Job(isize);
impl Drop for Job {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0 as _);
        }
    }
}
fn manage(child: &dyn Child) -> Result<Job, String> {
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let owner = Job(job as isize);
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &limits as *const _ as _,
            std::mem::size_of_val(&limits) as u32,
        ) == 0
            || AssignProcessToJobObject(job, child.as_raw_handle().ok_or("No process handle")? as _)
                == 0
        {
            return Err(std::io::Error::last_os_error().to_string());
        }
        Ok(owner)
    }
}
struct Pty {
    _job: Job,
    _child: Box<dyn Child + Send + Sync>,
    write: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    _prompt: Option<tempfile::TempPath>,
}
#[derive(Default)]
pub struct Native(Mutex<Option<Pty>>);
impl Native {
    pub fn stop(&self) {
        if let Ok(mut inner) = self.0.lock() {
            inner.take();
        }
    }
}
fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.clamp(10, 600),
        rows: rows.clamp(3, 300),
        pixel_width: 0,
        pixel_height: 0,
    }
}
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn native_start(
    app: tauri::AppHandle,
    state: State<'_, Native>,
    cwd: String,
    id: String,
    resume: bool,
    prompt_keys: Option<Vec<String>>,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    if !std::path::Path::new(&cwd).is_dir() || !crate::valid_id(&id) {
        return Err("Invalid directory or session".into());
    }
    let mut guard = state.0.lock().map_err(|_| "Terminal unavailable")?;
    if guard.is_some() {
        return Err("A terminal is running".into());
    }
    let pair = NativePtySystem::default()
        .openpty(size(cols, rows))
        .map_err(|e| e.to_string())?;
    let mut cmd = CommandBuilder::new(
        crate::bridge::claude_path()
            .map_err(|_| "Claude Code not found. Install it in Settings.")?,
    );
    cmd.cwd(cwd);
    cmd.env_remove("CLAUDECODE");
    cmd.env("TERM", "xterm-256color");
    cmd.arg(if resume { "--resume" } else { "--session-id" });
    cmd.arg(&id);
    let mut prompt = None;
    if let Some(text) = crate::settings::system_prompt(prompt_keys.as_deref().unwrap_or_default())?
    {
        // Keep prompt contents out of the command line and the file alive until PTY teardown.
        let mut file = tempfile::NamedTempFile::new().map_err(|e| e.to_string())?;
        file.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        cmd.arg("--system-prompt-snapshot");
        cmd.arg("off");
        cmd.arg("--append-system-prompt-file");
        cmd.arg(file.path());
        prompt = Some(file.into_temp_path());
    }
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let write = pair.master.take_writer().map_err(|e| e.to_string())?;
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    let job = manage(child.as_ref()).inspect_err(|_| {
        let _ = child.kill();
    })?;
    drop(pair.slave);
    *guard = Some(Pty {
        _job: job,
        _child: child,
        write,
        master: pair.master,
        _prompt: prompt,
    });
    thread::spawn(move || {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let mut buf = [0; 16384];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0
                || app
                    .emit("native-output", STANDARD.encode(&buf[..n]))
                    .is_err()
            {
                break;
            }
        }
        let _ = app.emit("native-exit", ());
    });
    Ok(())
}
#[tauri::command]
pub fn native_write(state: State<'_, Native>, data: String) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "Terminal unavailable")?;
    let pty = guard.as_mut().ok_or("Terminal closed")?;
    pty.write
        .write_all(data.as_bytes())
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub fn native_resize(state: State<'_, Native>, cols: u16, rows: u16) {
    if let Ok(Some(pty)) = state.0.lock().as_deref() {
        let _ = pty.master.resize(size(cols, rows));
    }
}
#[tauri::command]
pub fn native_stop(state: State<'_, Native>) {
    state.stop()
}
