//! Keep the JPEG intact for consumers that understand JFIF. Provide a
//! standard Windows bitmap for editors that can only paste pixels.
use super::{with_clipboard, ClipboardData, Result, FAILED, READ_FAILED};
use std::ptr;
use windows::Win32::{
    Graphics::Imaging::{
        CLSID_WICJpegDecoder, GUID_WICPixelFormat24bppBGR, IWICBitmapDecoder,
        WICConvertBitmapSource, WICDecodeMetadataCacheOnDemand,
    },
    System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
    UI::Shell::SHCreateMemStream,
};
use windows_sys::Win32::{
    Foundation::{HGLOBAL, HWND},
    Graphics::Gdi::BITMAPINFOHEADER,
    System::{
        DataExchange::{EmptyClipboard, RegisterClipboardFormatW},
        Memory::{GlobalLock, GlobalSize, GlobalUnlock},
        Ole::{OleInitialize, OleUninitialize, CF_DIB},
    },
};

const LIMIT: usize = 2 * 1024 * 1024;

pub(super) fn format() -> u32 {
    unsafe { RegisterClipboardFormatW(windows_sys::w!("JFIF")) }
}

pub(super) fn validate(bytes: &[u8]) -> Result<()> {
    if bytes.len() > LIMIT || !bytes.starts_with(b"\xff\xd8\xff") || !bytes.ends_with(b"\xff\xd9") {
        return Err(FAILED);
    }
    Ok(())
}

// The caller holds the clipboard open and has checked the owning window.
pub(super) unsafe fn read(handle: HGLOBAL) -> Result<Vec<u8>> {
    if handle.is_null() {
        return Err(READ_FAILED);
    }
    let size = GlobalSize(handle);
    if size == 0 || size > LIMIT + 4096 {
        return Err(READ_FAILED);
    }
    let p = GlobalLock(handle).cast::<u8>();
    if p.is_null() {
        return Err(READ_FAILED);
    }
    let data = std::slice::from_raw_parts(p, size);
    // GlobalSize can include allocator padding past the end-of-image marker.
    let end = data.iter().rposition(|&b| b != 0).map_or(0, |i| i + 1);
    let bytes = data[..end].to_vec();
    GlobalUnlock(handle);
    validate(&bytes).map_err(|_| READ_FAILED)?;
    Ok(bytes)
}

fn bitmap(bytes: &[u8]) -> Result<ClipboardData> {
    // Keep the WIC decoder and its stream in this worker's COM apartment.
    unsafe {
        if OleInitialize(ptr::null()) < 0 {
            return Err(FAILED);
        }
        let result = decode(bytes);
        OleUninitialize();
        result
    }
}

unsafe fn decode(bytes: &[u8]) -> Result<ClipboardData> {
    let stream = SHCreateMemStream(Some(bytes)).ok_or(FAILED)?;
    let decoder: IWICBitmapDecoder =
        CoCreateInstance(&CLSID_WICJpegDecoder, None, CLSCTX_INPROC_SERVER).map_err(|_| FAILED)?;
    decoder
        .Initialize(&stream, WICDecodeMetadataCacheOnDemand)
        .map_err(|_| FAILED)?;
    let frame = decoder.GetFrame(0).map_err(|_| FAILED)?;
    let (mut width, mut height) = (0, 0);
    frame.GetSize(&mut width, &mut height).map_err(|_| FAILED)?;
    // Match the renderer's 16k edge and allow for rounding the 16 MP limit.
    if !(1..=16384).contains(&width)
        || !(1..=16384).contains(&height)
        || width * height > 16 * 1024 * 1024
    {
        return Err(FAILED);
    }
    let pixels =
        WICConvertBitmapSource(&GUID_WICPixelFormat24bppBGR, &frame).map_err(|_| FAILED)?;
    let stride = (width * 3 + 3) & !3;
    let header = size_of::<BITMAPINFOHEADER>();
    // WIC writes top-down directly into the DWORD-aligned DIB allocation.
    ClipboardData::new(header + (stride * height) as usize, |data| {
        data.as_mut_ptr()
            .cast::<BITMAPINFOHEADER>()
            .write(BITMAPINFOHEADER {
                biSize: header as u32,
                biWidth: width as i32,
                biHeight: -(height as i32),
                biPlanes: 1,
                biBitCount: 24,
                biSizeImage: stride * height,
                ..Default::default()
            });
        pixels
            .CopyPixels(ptr::null(), stride, &mut data[header..])
            .map_err(|_| FAILED)
    })
}

pub(super) fn copy(owner: HWND, bytes: &[u8]) -> Result<()> {
    let jfif = format();
    if jfif == 0 {
        return Err(FAILED);
    }
    // Decode and allocate both formats before replacing the clipboard.
    let dib = bitmap(bytes)?;
    let jpeg = ClipboardData::new(bytes.len(), |data| {
        data.copy_from_slice(bytes);
        Ok(())
    })?;
    with_clipboard(owner, || {
        if unsafe { EmptyClipboard() } == 0 {
            return Err(FAILED);
        }
        jpeg.publish(jfif)?;
        dib.publish(CF_DIB.into())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};

    #[test]
    fn jpeg_and_compatible_bitmap_round_trip_without_opening_the_clipboard() {
        // 6 x 4 red JPEG. Each BGR scanline needs two padding bytes.
        let bytes = STANDARD
            .decode(concat!(
            "/9j/4AAQSkZJRgABAgAAAQABAAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcH",
            "CAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABNAAEBAAAAAAAAAAAAAAAAAAAABgEBAQEAAAAAAAAAAAAA",
            "AAAAAAYHEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgABAAGAwESAAISAAMSAP/a",
            "AAwDAQACEQMRAD8AixJjfx//2Q=="
        ))
            .unwrap();
        validate(&bytes).unwrap();
        let jpeg = ClipboardData::new(bytes.len() + 7, |dst| {
            dst[..bytes.len()].copy_from_slice(&bytes);
            Ok(())
        })
        .unwrap();
        assert_eq!(unsafe { read(jpeg.0) }.unwrap(), bytes);
        let dib = bitmap(&bytes).unwrap();
        unsafe {
            let header = GlobalLock(dib.0).cast::<BITMAPINFOHEADER>();
            assert!(!header.is_null());
            let info = header.read();
            let bgr = header.add(1).cast::<[u8; 3]>().read();
            GlobalUnlock(dib.0);
            assert_eq!((info.biWidth, info.biHeight, info.biBitCount), (6, -4, 24));
            assert_eq!(info.biSizeImage, 80);
            assert!(bgr[0] < 8 && bgr[1] < 8 && bgr[2] > 245);
        }
    }

    #[test]
    fn rejects_truncated_oversized_and_undecodable_replies_before_copying() {
        assert!(validate(b"\xff\xd8\xff").is_err());
        let mut large = vec![0; LIMIT + 1];
        large[..3].copy_from_slice(b"\xff\xd8\xff");
        large[LIMIT - 1..].copy_from_slice(b"\xff\xd9");
        assert!(validate(&large).is_err());
        assert!(bitmap(b"\xff\xd8\xff\x01\xff\xd9").is_err());
    }
}
