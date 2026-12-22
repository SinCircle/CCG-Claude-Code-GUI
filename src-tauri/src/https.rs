//! A bounded HTTPS GET. WinHTTP uses the OS trust store and proxy settings.
use std::{
    ffi::c_void,
    ptr::{null, null_mut},
    time::{Duration, Instant},
};
use windows::core::HSTRING;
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

const RELEASE_HOST: &str = "release-assets.githubusercontent.com";

// GitHub serves public releases through one signed URL. Do not follow redirects
// from the CLI feed, API or CDN, or pass arbitrary hostnames to WinHTTP.
fn release_path(location: &str) -> Option<&str> {
    let path = location
        .strip_prefix("https://")?
        .strip_prefix(RELEASE_HOST)?;
    path.starts_with("/github-production-release-asset/")
        .then_some(path)
}

pub(crate) fn get(
    host: &str,
    path: &str,
    limit: usize,
    seconds: u64,
) -> Result<Vec<u8>, &'static str> {
    get_with_progress(host, path, limit, seconds, |_| {})
}

pub(crate) fn get_with_progress(
    host: &str,
    path: &str,
    limit: usize,
    seconds: u64,
    mut received: impl FnMut(usize),
) -> Result<Vec<u8>, &'static str> {
    request(
        host,
        path,
        limit,
        Instant::now() + Duration::from_secs(seconds),
        &mut received,
    )
}

fn request(
    domain: &str,
    path: &str,
    limit: usize,
    deadline: Instant,
    received: &mut dyn FnMut(usize),
) -> Result<Vec<u8>, &'static str> {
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
        if WinHttpSetTimeouts(session.0, 3000, 5000, 5000, 10000) == 0 {
            return Err("network");
        }
        let host = Handle::new(WinHttpConnect(
            session.0,
            HSTRING::from(domain).as_ptr(),
            443,
            0,
        ))?;
        let req = Handle::new(WinHttpOpenRequest(
            host.0,
            w!("GET"),
            HSTRING::from(path).as_ptr(),
            null(),
            null(),
            null(),
            WINHTTP_FLAG_SECURE | WINHTTP_FLAG_REFRESH,
        ))?;
        let policy = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
        if WinHttpSetOption(
            req.0,
            WINHTTP_OPTION_REDIRECT_POLICY,
            (&raw const policy).cast(),
            size_of::<u32>() as u32,
        ) == 0
            || WinHttpSendRequest(req.0, null(), 0, null(), 0, 0, 0) == 0
            || WinHttpReceiveResponse(req.0, null_mut()) == 0
        {
            return Err("network");
        }
        let mut status = 0u32;
        let mut size = size_of::<u32>() as u32;
        if WinHttpQueryHeaders(
            req.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            null(),
            (&raw mut status).cast(),
            &mut size,
            null_mut(),
        ) == 0
        {
            return Err("network");
        }
        if domain == "github.com" && status == 302 {
            let mut location = [0u16; 4096];
            size = size_of_val(&location) as u32;
            if WinHttpQueryHeaders(
                req.0,
                WINHTTP_QUERY_LOCATION,
                null(),
                location.as_mut_ptr().cast(),
                &mut size,
                null_mut(),
            ) == 0
            {
                return Err("network");
            }
            let location =
                String::from_utf16(&location[..size as usize / 2]).map_err(|_| "invalid")?;
            let path = release_path(&location).ok_or("invalid")?;
            return request(RELEASE_HOST, path, limit, deadline, received);
        }
        if status != 200 {
            return Err("network");
        }
        let mut buf = [0u8; 32 * 1024];
        let mut body = Vec::with_capacity(limit.min(buf.len()));
        loop {
            if Instant::now() >= deadline {
                return Err("timeout");
            }
            let mut count = 0;
            if WinHttpReadData(req.0, buf.as_mut_ptr().cast(), buf.len() as u32, &mut count) == 0 {
                return Err("network");
            }
            if count == 0 {
                return Ok(body);
            }
            if count as usize > limit - body.len() {
                return Err("invalid");
            }
            body.extend_from_slice(&buf[..count as usize]);
            received(body.len());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signed_assets_must_stay_on_githubs_release_host() {
        let path = "/github-production-release-asset/123/test?signature=x";
        assert_eq!(
            release_path(&format!("https://{RELEASE_HOST}{path}")),
            Some(path)
        );
        for origin in [
            format!("http://{RELEASE_HOST}"),
            format!("https://{RELEASE_HOST}.example.org"),
            format!("https://{RELEASE_HOST}@other"),
            format!("https://{RELEASE_HOST}/elsewhere"),
        ] {
            assert!(release_path(&format!("{origin}{path}")).is_none());
        }
    }
}
