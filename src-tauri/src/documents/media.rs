//! A media URL names a checked file handle, never a path supplied by a web request.
use super::{io_error, local_file, project_target, verified_file, Result};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{
    http::{header, Method, Request, Response, StatusCode},
    Manager, State, UriSchemeContext, UriSchemeResponder, Wry,
};

const CHUNK: u64 = 2 * 1024 * 1024;

struct Source {
    file: Mutex<File>,
    size: u64,
    mime: &'static str,
}

#[derive(Default)]
pub struct Streams(Mutex<HashMap<String, Arc<Source>>>);

#[derive(Serialize)]
pub struct Lease {
    id: String,
    path: PathBuf,
}

fn mime(ext: &str, head: &[u8]) -> Option<&'static str> {
    let iso = matches!(
        head.get(4..8),
        Some(b"ftyp" | b"moov" | b"mdat" | b"wide" | b"free")
    );
    let ebml = head.starts_with(b"\x1a\x45\xdf\xa3");
    let framed = head.starts_with(b"ID3") || matches!(head, [0xff, b, ..] if b & 0xe0 == 0xe0);
    let riff = head.starts_with(b"RIFF") || head.starts_with(b"RF64");
    Some(match ext {
        "mp3" if framed => "audio/mpeg",
        "aac" if framed => "audio/aac",
        "wav" if riff && head.get(8..12) == Some(b"WAVE") => "audio/wav",
        "flac" if head.starts_with(b"fLaC") => "audio/flac",
        "m4a" if iso => "audio/mp4",
        "ogg" | "oga" | "opus" if head.starts_with(b"OggS") => "audio/ogg",
        "weba" if ebml => "audio/webm",
        "mp4" | "m4v" if iso => "video/mp4",
        "mov" if iso => "video/quicktime",
        "webm" if ebml => "video/webm",
        "mkv" if ebml => "video/x-matroska",
        "ogv" if head.starts_with(b"OggS") => "video/ogg",
        "avi" if riff && head.get(8..12) == Some(b"AVI ") => "video/x-msvideo",
        "mpeg" | "mpg" if head.starts_with(b"\0\0\x01") => "video/mpeg",
        "flv" if head.starts_with(b"FLV") => "video/x-flv",
        "wmv" if head.starts_with(b"\x30\x26\xb2\x75\x8e\x66\xcf\x11") => "video/x-ms-wmv",
        _ => return None,
    })
}

fn open(cwd: &str, path: &str, inline: bool) -> Result<(PathBuf, Source)> {
    if inline {
        project_target(cwd, path)?;
    }
    let (path, metadata) = local_file(cwd, path)?;
    if metadata.is_dir() {
        return Err("directory");
    }
    let (mut file, size) = verified_file(&path)?;
    let mut head = [0; 16];
    let head = &mut head[..size.min(16) as usize];
    file.read_exact(head).map_err(io_error)?;
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let mime = mime(&ext.to_ascii_lowercase(), head).ok_or("invalid_media")?;
    Ok((
        path,
        Source {
            file: Mutex::new(file),
            size,
            mime,
        },
    ))
}

#[tauri::command]
pub async fn prepare_media(
    streams: State<'_, Streams>,
    cwd: String,
    path: String,
    inline: bool,
) -> Result<Lease> {
    let (path, source) = tauri::async_runtime::spawn_blocking(move || open(&cwd, &path, inline))
        .await
        .map_err(|_| "read_failed")??;
    let id = format!(
        "{:?}",
        windows_core::GUID::new().map_err(|_| "read_failed")?
    );
    streams
        .0
        .lock()
        .unwrap()
        .insert(id.clone(), Arc::new(source));
    Ok(Lease { id, path })
}

#[tauri::command]
pub fn release_media(streams: State<'_, Streams>, id: String) {
    streams.0.lock().unwrap().remove(&id);
}

// WebView2 issues single byte ranges for metadata, play and seek. Bound even
// open-ended requests so a long recording never becomes one giant IPC reply.
fn range(value: &str, size: u64) -> Option<(u64, u64)> {
    let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
    let last = size.checked_sub(1)?;
    let (start, end) = if start.is_empty() {
        (size.saturating_sub(end.parse().ok()?), last)
    } else {
        let start = start.parse().ok()?;
        let end = if end.is_empty() {
            last
        } else {
            last.min(end.parse().ok()?)
        };
        (start, end)
    };
    (start <= end).then(|| (start, end.min(start.saturating_add(CHUNK - 1))))
}

fn error(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder().status(status).body(Vec::new()).unwrap()
}

impl Source {
    fn respond(&self, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
        let head = request.method() == Method::HEAD;
        if !head && request.method() != Method::GET {
            return error(StatusCode::METHOD_NOT_ALLOWED);
        }
        let mut reply = Response::builder()
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_TYPE, self.mime)
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
        let size = self.size;
        if head {
            return reply
                .header(header::CONTENT_LENGTH, size)
                .body(Vec::new())
                .unwrap();
        }
        let range_header = request.headers().get(header::RANGE);
        let (start, end) = if let Some(value) = range_header {
            let Some(bounds) = value.to_str().ok().and_then(|r| range(r, size)) else {
                return reply
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                    .body(Vec::new())
                    .unwrap();
            };
            bounds
        } else {
            (0, size.min(CHUNK) - 1)
        };
        if range_header.is_some() || size > CHUNK {
            reply = reply
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
        }
        let mut bytes = vec![0; (end - start + 1) as usize];
        let mut file = self.file.lock().unwrap();
        if file
            .seek(SeekFrom::Start(start))
            .and_then(|_| file.read_exact(&mut bytes))
            .is_err()
        {
            return error(StatusCode::INTERNAL_SERVER_ERROR);
        }
        reply
            .header(header::CONTENT_LENGTH, bytes.len())
            .body(bytes)
            .unwrap()
    }
}

pub fn serve(
    ctx: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let streams = ctx.app_handle().state::<Streams>();
    let id = request.uri().path().strip_prefix('/').unwrap_or_default();
    let source = streams.0.lock().unwrap().get(id).cloned();
    tauri::async_runtime::spawn_blocking(move || {
        responder.respond(match source {
            Some(source) => source.respond(&request),
            None => error(StatusCode::NOT_FOUND),
        })
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn only_checked_project_files_can_be_preloaded() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("project");
        fs::create_dir(&dir).unwrap();
        let cwd = dir.to_str().unwrap();
        let wav = b"RIFF....WAVEfmt ";
        fs::write(dir.join("声音.WAV"), wav).unwrap();
        fs::write(tmp.path().join("outside.wav"), wav).unwrap();
        fs::write(dir.join("wrong.mp4"), wav).unwrap();
        fs::write(dir.join("page.webm"), "<html>").unwrap();
        fs::write(dir.join("not-media.txt"), wav).unwrap();
        for value in [
            "../outside.wav",
            "wrong.mp4",
            "page.webm",
            "not-media.txt",
            "//server/movie.mp4",
        ] {
            assert!(open(cwd, value, true).is_err(), "{value}");
        }
        assert!(open(cwd, "../outside.wav", false).is_ok());
        let (_, source) = open(cwd, "声音.WAV", true).unwrap();
        let call = |range| {
            source.respond(
                &Request::get("/")
                    .header("range", range)
                    .body(vec![])
                    .unwrap(),
            )
        };
        let tail = call("bytes=-4");
        assert_eq!(tail.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(tail.headers()["content-type"], "audio/wav");
        assert_eq!(tail.headers()["content-range"], "bytes 12-15/16");
        assert_eq!(tail.body(), b"fmt ");
        assert_eq!(call("bytes=0-3").body(), b"RIFF");
        assert_eq!(call("bytes=8-").body(), b"WAVEfmt ");
        let invalid = call("bytes=16-");
        assert_eq!(invalid.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(invalid.headers()["content-range"], "bytes */16");
        let head = source.respond(&Request::head("/").body(vec![]).unwrap());
        assert_eq!(head.headers()["content-length"], "16");
        assert!(head.body().is_empty());
    }

    #[test]
    fn seek_beyond_four_gib_and_bound_the_read() {
        let size = 1u64 << 34;
        assert_eq!(
            range("bytes=4294967296-", size),
            Some((1 << 32, (1 << 32) + CHUNK - 1))
        );
        assert_eq!(range("bytes=30-200", 50), Some((30, 49)));
        assert_eq!(range("bytes=-12", 5), Some((0, 4)));
        for invalid in [
            "bytes=3-2",
            "bytes=0-4,8-9",
            "bytes=-0",
            "bytes=-",
            "other=0-1",
        ] {
            assert_eq!(range(invalid, size), None);
        }
    }
}
