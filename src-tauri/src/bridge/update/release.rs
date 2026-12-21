//! A bounded HTTPS GET. WinHTTP uses the OS trust store and proxy settings.
//! No local paths, versions, credentials or CLI output are sent.
use std::{
    ffi::c_void,
    ptr::{null, null_mut},
    time::{Duration, Instant},
};
use windows_sys::{core::w, Win32::Networking::WinHttp::*};

struct Handle(*mut c_void);
impl Handle {
    fn new(ptr: *mut c_void) -> Result<Self, &'static str> {
        if ptr.is_null() {
            Err("network")
        } else {
            Ok(Self(ptr))
        }
    }
}
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            WinHttpCloseHandle(self.0);
        }
    }
}

fn version(bytes: &[u8]) -> Option<String> {
    let text = std::str::from_utf8(bytes).ok()?.trim();
    let mut parts = text.split('.');
    for _ in 0..3 {
        let part = parts.next()?;
        if part.parse::<u32>().ok()?.to_string() != part {
            return None;
        }
    }
    parts.next().is_none().then(|| text.to_string())
}

pub(super) fn fetch(channel: &str) -> Result<String, &'static str> {
    let path = match channel {
        "stable" => w!("/claude-code-releases/stable"),
        "latest" => w!("/claude-code-releases/latest"),
        _ => return Err("channel"),
    };
    let start = Instant::now();
    // All handles are synchronous, scoped to this worker, and closed in reverse
    // order. The HTTP status and body buffers remain live for their entire call.
    unsafe {
        let session = Handle::new(WinHttpOpen(
            w!("CCG"),
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            null(),
            null(),
            0,
        ))?;
        if WinHttpSetTimeouts(session.0, 3000, 3000, 3000, 5000) == 0 {
            return Err("network");
        }
        let host = Handle::new(WinHttpConnect(session.0, w!("downloads.claude.ai"), 443, 0))?;
        let request = Handle::new(WinHttpOpenRequest(
            host.0,
            w!("GET"),
            path,
            null(),
            null(),
            null(),
            WINHTTP_FLAG_SECURE | WINHTTP_FLAG_REFRESH,
        ))?;
        let policy = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
        if WinHttpSetOption(
            request.0,
            WINHTTP_OPTION_REDIRECT_POLICY,
            (&raw const policy).cast(),
            size_of::<u32>() as u32,
        ) == 0
            || WinHttpSendRequest(request.0, null(), 0, null(), 0, 0, 0) == 0
            || WinHttpReceiveResponse(request.0, null_mut()) == 0
        {
            return Err("network");
        }
        let mut status = 0u32;
        let mut size = size_of::<u32>() as u32;
        if WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            null(),
            (&raw mut status).cast(),
            &mut size,
            null_mut(),
        ) == 0
            || status != 200
        {
            return Err("network");
        }
        let mut buf = [0u8; 64];
        let mut used = 0;
        while used < buf.len() {
            if start.elapsed() > Duration::from_secs(12) {
                return Err("timeout");
            }
            let mut count = 0;
            if WinHttpReadData(
                request.0,
                buf[used..].as_mut_ptr().cast(),
                (buf.len() - used) as u32,
                &mut count,
            ) == 0
            {
                return Err("network");
            }
            if count == 0 {
                return version(&buf[..used]).ok_or("invalid");
            }
            used += count as usize;
        }
        Err("invalid")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_exact_release_versions_on_known_channels() {
        assert_eq!(version(b"2.1.353\r\n").as_deref(), Some("2.1.353"));
        for text in [
            "",
            "2.1",
            "2.1.353.1",
            "2.1.4-beta",
            "v2.1.4",
            "2.1.04",
            "2.1.4\n3.1.0",
            "<html>",
        ] {
            assert_eq!(version(text.as_bytes()), None);
        }
        assert_eq!(fetch("other"), Err("channel"));
    }
}
