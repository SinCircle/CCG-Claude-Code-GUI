//! Spawn suspended so startup hooks cannot create processes outside the job.
//! No inherited handle keeps this job alive after the window process exits.

use std::{
    io,
    mem::size_of,
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    process::{Child, Command},
    ptr,
    sync::{Arc, Mutex},
};
use windows_sys::Win32::{
    Foundation::{HANDLE, INVALID_HANDLE_VALUE},
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
        },
        JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        },
        Threading::{
            OpenThread, ResumeThread, CREATE_NO_WINDOW, CREATE_SUSPENDED, THREAD_SUSPEND_RESUME,
        },
    },
};

// The monitor and the stop command can both close the same job, exactly once.
#[derive(Clone)]
pub(super) struct Job(Arc<Mutex<Option<OwnedHandle>>>);

impl Job {
    pub(super) fn spawn(command: &mut Command) -> io::Result<(Self, Child)> {
        // SAFETY: Both arguments are optional and a null security descriptor
        // makes the returned handle non-inheritable. Own it on success.
        let job = unsafe { owned(CreateJobObjectW(ptr::null(), ptr::null()))? };
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: The information class matches the struct and its size.
        if unsafe {
            SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        let mut child = command
            .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED)
            .spawn()?;
        if let Err(error) = attach_and_resume(&job, &child) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        Ok((Self(Arc::new(Mutex::new(Some(job)))), child))
    }

    pub(super) fn close(&self) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).take();
    }
}

unsafe fn owned(handle: HANDLE) -> io::Result<OwnedHandle> {
    if handle.is_null() || handle == INVALID_HANDLE_VALUE {
        Err(io::Error::last_os_error())
    } else {
        // SAFETY: The caller transfers a freshly returned kernel handle.
        Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
    }
}

fn attach_and_resume(job: &OwnedHandle, child: &Child) -> io::Result<()> {
    // SAFETY: Both handles remain live. On stable Rust the initial thread
    // handle isn't exposed, so look up the thread of this suspended child.
    unsafe {
        if AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) == 0 {
            return Err(io::Error::last_os_error());
        }
        let snapshot = owned(CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0))?;
        let mut entry = THREADENTRY32 {
            dwSize: size_of::<THREADENTRY32>() as u32,
            ..Default::default()
        };
        let mut ok = Thread32First(snapshot.as_raw_handle(), &mut entry);
        while ok != 0 {
            if entry.th32OwnerProcessID == child.id() {
                let thread = owned(OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID))?;
                if ResumeThread(thread.as_raw_handle()) == u32::MAX {
                    return Err(io::Error::last_os_error());
                }
                return Ok(());
            }
            ok = Thread32Next(snapshot.as_raw_handle(), &mut entry);
        }
        Err(io::Error::new(
            io::ErrorKind::NotFound,
            "Claude startup thread missing",
        ))
    }
}
