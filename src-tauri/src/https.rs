//! Bounded GETs. WinHTTP uses the OS trust store and proxy settings.
use std::{
    ffi::c_void,
    ptr::{null, null_mut},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use windows::core::HSTRING;
use windows_sys::{core::w, Win32::Networking::WinHttp::*};

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(untagged)]
pub enum Error {
    Code(&'static str),
    RateLimited { retry_after: u64 },
}

impl From<&'static str> for Error {
    fn from(code: &'static str) -> Self {
        Self::Code(code)
    }
}

fn transport_error() -> Error {
    match unsafe { windows_sys::Win32::Foundation::GetLastError() } {
        ERROR_WINHTTP_TIMEOUT => Error::Code("timeout"),
        _ => Error::Code("network"),
    }
}

fn response_error(status: u32, header: impl Fn(&str) -> Option<u64>, now: u64) -> Error {
    match status {
        403 | 429 => {
            let delay = header("Retry-After");
            let exhausted = header("X-RateLimit-Remaining") == Some(0);
            if status == 403 && !exhausted && delay.is_none() {
                return Error::Code("forbidden");
            }
            let reset = if exhausted {
                header("X-RateLimit-Reset")
            } else {
                None
            };
            let seconds = delay
                .or_else(|| reset.map(|ts| ts.saturating_sub(now)))
                .unwrap_or(60);
            Error::RateLimited {
                retry_after: seconds.clamp(1, 86400),
            }
        }
        408 | 504 => Error::Code("timeout"),
        500..=599 => Error::Code("unavailable"),
        _ => Error::Code("http"),
    }
}

struct Handle(*mut c_void);
impl Handle {
    fn new(ptr: *mut c_void) -> Result<Self, Error> {
        if ptr.is_null() {
            Err(transport_error())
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

pub(crate) fn get(host: &str, path: &str, limit: usize, seconds: u64) -> Result<Vec<u8>, Error> {
    get_with_progress(host, path, limit, seconds, |_| {})
}

pub(crate) fn get_with_progress(
    host: &str,
    path: &str,
    limit: usize,
    seconds: u64,
    mut received: impl FnMut(usize),
) -> Result<Vec<u8>, Error> {
    request(
        Endpoint::Public(host, path),
        limit,
        Instant::now() + Duration::from_secs(seconds),
        &mut received,
    )
}

// The public updater may follow a signed GitHub asset URL. Provider requests
// always remain on the configured origin, even if that origin is github.com.
enum Endpoint<'a> {
    Public(&'a str, &'a str),
    Models(&'a tauri::Url, &'a str),
}

pub(crate) fn models(url: &tauri::Url, headers: &str) -> Result<Vec<u8>, Error> {
    request(
        Endpoint::Models(url, headers),
        2 * 1024 * 1024,
        Instant::now() + Duration::from_secs(15),
        &mut |_| {},
    )
}

fn request(
    endpoint: Endpoint,
    limit: usize,
    deadline: Instant,
    received: &mut dyn FnMut(usize),
) -> Result<Vec<u8>, Error> {
    let model_path;
    let (domain, port, path, secure, headers) = match endpoint {
        Endpoint::Public(host, path) => (host, 443, path, true, HSTRING::new()),
        Endpoint::Models(url, headers) => {
            model_path = format!("{}?limit=1000", url.path());
            (
                url.host_str().ok_or("invalid")?,
                url.port_or_known_default().ok_or("invalid")?,
                model_path.as_str(),
                url.scheme() == "https",
                HSTRING::from(headers),
            )
        }
    };
    // All handles are synchronous, scoped to this worker, and closed in reverse
    // order. The HTTP status and body buffers remain live for their entire call.
    unsafe {
        let session = Handle::new(WinHttpOpen(
            w!("CCG"),
            // Plain HTTP is allowed only for loopback providers. Never hand
            // those credentials or the local connection off to a proxy.
            if secure {
                WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY
            } else {
                WINHTTP_ACCESS_TYPE_NO_PROXY
            },
            null(),
            null(),
            0,
        ))?;
        if WinHttpSetTimeouts(session.0, 3000, 5000, 5000, 10000) == 0 {
            return Err(transport_error());
        }
        let host = Handle::new(WinHttpConnect(
            session.0,
            HSTRING::from(domain).as_ptr(),
            port,
            0,
        ))?;
        let req = Handle::new(WinHttpOpenRequest(
            host.0,
            w!("GET"),
            HSTRING::from(path).as_ptr(),
            null(),
            null(),
            null(),
            WINHTTP_FLAG_REFRESH | if secure { WINHTTP_FLAG_SECURE } else { 0 },
        ))?;
        let policy = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
        if WinHttpSetOption(
            req.0,
            WINHTTP_OPTION_REDIRECT_POLICY,
            (&raw const policy).cast(),
            size_of::<u32>() as u32,
        ) == 0
            || WinHttpSendRequest(
                req.0,
                if headers.is_empty() {
                    null()
                } else {
                    headers.as_ptr()
                },
                headers.len() as u32,
                null(),
                0,
                0,
                0,
            ) == 0
            || WinHttpReceiveResponse(req.0, null_mut()) == 0
        {
            return Err(transport_error());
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
            return Err(transport_error());
        }
        if matches!(endpoint, Endpoint::Public("github.com", _)) && status == 302 {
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
                return Err(transport_error());
            }
            let location =
                String::from_utf16(&location[..size as usize / 2]).map_err(|_| "invalid")?;
            let path = release_path(&location).ok_or("invalid")?;
            return request(
                Endpoint::Public(RELEASE_HOST, path),
                limit,
                deadline,
                received,
            );
        }
        if matches!(endpoint, Endpoint::Models(..)) && matches!(status, 401 | 403) {
            return Err("unauthorized".into());
        }
        if status != 200 {
            let header = |name: &str| {
                let mut number = 0u32;
                let mut len = size_of_val(&number) as u32;
                let ok = WinHttpQueryHeaders(
                    req.0,
                    WINHTTP_QUERY_CUSTOM | WINHTTP_QUERY_FLAG_NUMBER,
                    HSTRING::from(name).as_ptr(),
                    (&raw mut number).cast(),
                    &mut len,
                    null_mut(),
                );
                (ok != 0).then_some(u64::from(number))
            };
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default();
            return Err(response_error(status, header, now.as_secs()));
        }
        let mut buf = [0u8; 32 * 1024];
        let mut body = Vec::with_capacity(limit.min(buf.len()));
        loop {
            if Instant::now() >= deadline {
                return Err("timeout".into());
            }
            let mut count = 0;
            if WinHttpReadData(req.0, buf.as_mut_ptr().cast(), buf.len() as u32, &mut count) == 0 {
                return Err(transport_error());
            }
            if count == 0 {
                return Ok(body);
            }
            if count as usize > limit - body.len() {
                return Err("invalid".into());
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
    fn classify_http_responses_and_respect_github_reset() {
        let quota = |name: &str| match name {
            "X-RateLimit-Remaining" => Some(0),
            "X-RateLimit-Reset" => Some(1797998010),
            _ => None,
        };
        assert_eq!(
            serde_json::to_value(response_error(403, quota, 1797997949)).unwrap(),
            serde_json::json!({"retry_after": 61})
        );
        for status in [403, 429] {
            assert_eq!(
                response_error(
                    status,
                    |name| if name == "Retry-After" {
                        Some(90)
                    } else {
                        quota(name)
                    },
                    1797997949
                ),
                Error::RateLimited { retry_after: 90 }
            );
        }
        assert_eq!(
            response_error(429, |_| None, 0),
            Error::RateLimited { retry_after: 60 }
        );
        assert_eq!(response_error(403, |_| None, 0), Error::Code("forbidden"));
        assert_eq!(response_error(503, |_| None, 0), Error::Code("unavailable"));
        assert_eq!(response_error(504, |_| None, 0), Error::Code("timeout"));
    }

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
