//! Only a decoded, square RGBA thumbnail crosses the WebView boundary.
//! Compose the same task symbols used for Claude over a custom static mark.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use sha2::{Digest, Sha256};
use std::{
    cell::RefCell,
    io::Cursor,
    path::{Path, PathBuf},
    sync::OnceLock,
};

const SIZE: usize = 96;
pub(crate) const PERSONA_BYTES: usize = SIZE * SIZE * 4;
thread_local! {
    static CURRENT: RefCell<Vec<u8>> = const {RefCell::new(Vec::new())};
}

pub(super) fn set(pixels: Vec<u8>) {
    CURRENT.set(pixels);
}

fn badges() -> &'static [u8] {
    static ATLAS: OnceLock<Vec<u8>> = OnceLock::new();
    ATLAS.get_or_init(|| {
        let file = include_bytes!("../../icons/notices/badges.png");
        let mut reader = png::Decoder::new(Cursor::new(file))
            .read_info()
            .expect("task badges");
        let mut buf = vec![0; PERSONA_BYTES * 16];
        let info = reader.next_frame(&mut buf).expect("task badges");
        assert_eq!(info.color_type, png::ColorType::Rgba);
        assert_eq!(info.buffer_size(), buf.len());
        buf
    })
}

// A 96 -> 64 box filter. Each target pixel spans 1.5 source pixels on
// each axis. Weight RGB by opacity to keep transparent edges clean.
fn thumbnail(src: &[u8], x: usize, y: usize, pixel: &mut [u8]) {
    let mut rgba = [0u32; 4];
    for j in 0..2 {
        for i in 0..2 {
            let offset = ((y * 3 / 2 + j) * SIZE + x * 3 / 2 + i) * 4;
            let weight = (1 + (i == x % 2) as u32) * (1 + (j == y % 2) as u32);
            let a = weight * src[offset + 3] as u32;
            for c in 0..3 {
                rgba[c] += a * src[offset + c] as u32;
            }
            rgba[3] += a;
        }
    }
    if rgba[3] > 0 {
        for c in 0..3 {
            pixel[c] = (rgba[c] / rgba[3]) as u8;
        }
        // Leave a curved, transparent gap around the task glyph.
        let edge = ((x as f32 - 68.).hypot(y as f32 - 68.) - 33.).clamp(0., 1.);
        pixel[3] = (edge * rgba[3] as f32 / 9.).round() as u8;
    }
}

fn compose(src: &[u8], index: usize, dark: bool) -> Vec<u8> {
    let atlas = badges();
    let ink = if dark { 248 } else { 32 };
    let mut out = vec![0; PERSONA_BYTES];
    for (i, pixel) in out.chunks_exact_mut(4).enumerate() {
        let (x, y) = (i % SIZE, i / SIZE);
        let offset = (index / 4 * SIZE + y) * SIZE * 4 + index % 4 * SIZE + x;
        let alpha = atlas[offset * 4 + 3];
        if alpha > 0 {
            pixel.copy_from_slice(&[ink, ink, ink, alpha]);
        } else if (3..67).contains(&x) && (3..67).contains(&y) {
            thumbnail(src, x - 3, y - 3, pixel);
        }
    }
    out
}

pub(super) struct Artwork {
    pub png: Vec<u8>,
}

impl Artwork {
    pub fn install(&self, dir: &Path) -> std::io::Result<PathBuf> {
        // Windows caches images by URI. File names never use a group name.
        let id = URL_SAFE_NO_PAD.encode(Sha256::digest(&self.png));
        super::icons::install(dir, &format!("persona-{}.png", &id[..16]), &self.png)
    }
}

pub(super) fn artwork(task: Option<&str>, dark: bool) -> Option<Artwork> {
    CURRENT.with_borrow(|source| {
        if source.len() != PERSONA_BYTES {
            return None;
        }
        let composed;
        let pixels = if let Some(name) = task {
            let index = super::icons::ICONS
                .iter()
                .position(|item| item.name == name)?;
            composed = compose(source, index, dark);
            &composed
        } else {
            source
        };
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, SIZE as u32, SIZE as u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        encoder.write_header().ok()?.write_image_data(pixels).ok()?;
        Some(Artwork { png })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_can_decode_all_persona_badges_and_reset_to_claude() {
        let dir = tempfile::tempdir().unwrap();
        let mut paths = std::collections::HashSet::new();
        set(vec![0; 4]);
        assert!(artwork(None, false).is_none());
        set([77, 107, 254, 255].repeat(SIZE * SIZE));
        let mark = artwork(None, false).unwrap();
        assert!(paths.insert(mark.install(dir.path()).unwrap()));
        for icon in super::super::icons::ICONS {
            for dark in [false, true] {
                let image = artwork(Some(icon.name), dark).unwrap();
                assert!(crate::tray::Icon::from_png(&image.png).is_some());
                assert!(paths.insert(image.install(dir.path()).unwrap()));
            }
        }
        set(vec![]);
        assert!(artwork(Some("done"), false).is_none());
        assert!(artwork(None, true).is_none());
    }
}
