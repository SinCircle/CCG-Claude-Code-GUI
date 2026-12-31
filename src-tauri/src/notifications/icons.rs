use std::path::{Path, PathBuf};
use tauri::Url;
use windows_sys::Win32::{
    Graphics::Gdi::{GetSysColor, COLOR_WINDOW},
    UI::{
        Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW},
        WindowsAndMessaging::{SystemParametersInfoW, SPI_GETHIGHCONTRAST},
    },
};
use winreg::HKCU;

#[derive(Clone, Copy)]
pub(super) struct Icon {
    pub name: &'static str,
    light: &'static [u8],
    dark: &'static [u8],
}

// CreateIconFromResourceEx expects DWORD-aligned resource data.
#[repr(align(4))]
struct Resource<const N: usize>([u8; N]);

macro_rules! png {
    ($file:expr) => {
        &Resource(*include_bytes!(concat!(
            "../../icons/notices/",
            $file,
            ".png"
        )))
        .0
    };
}

macro_rules! icon {
    ($name:literal) => {
        Icon {
            name: $name,
            light: png!($name),
            dark: png!(concat!($name, "-dark")),
        }
    };
}

const GENERIC: Icon = icon!("action");
const ICONS: &[Icon] = &[
    GENERIC,
    icon!("done"),
    icon!("subtask"),
    icon!("side"),
    icon!("error"),
    icon!("question"),
    icon!("plan"),
    icon!("approval"),
    icon!("command"),
    icon!("read"),
    icon!("write"),
    icon!("web"),
    icon!("workflow"),
    icon!("mcp"),
];

// The shell owns the notification background. Read it at delivery, including
// when Explorer drains queued balloons after a theme change.
pub(super) fn dark_background() -> bool {
    let mut contrast = HIGHCONTRASTW {
        cbSize: size_of::<HIGHCONTRASTW>() as u32,
        ..Default::default()
    };
    // SAFETY: SPI_GETHIGHCONTRAST writes to this initialized, sized structure.
    let ok = unsafe {
        SystemParametersInfoW(
            SPI_GETHIGHCONTRAST,
            contrast.cbSize,
            (&raw mut contrast).cast(),
            0,
        )
    };
    if ok != 0 && contrast.dwFlags & HCF_HIGHCONTRASTON != 0 {
        // SAFETY: COLOR_WINDOW is a valid system color index (COLORREF is BGR).
        let [r, g, b, _] = unsafe { GetSysColor(COLOR_WINDOW) }
            .to_le_bytes()
            .map(u32::from);
        return 299 * r + 587 * g + 114 * b < 128_000;
    }
    HKCU.open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
        .and_then(|prefs| {
            prefs
                .get_value::<u32, _>("SystemUsesLightTheme")
                .or_else(|_| prefs.get_value("AppsUseLightTheme"))
        })
        .unwrap_or(1)
        == 0
}

pub(super) fn install(dir: &Path, file: &str, png: &[u8]) -> std::io::Result<PathBuf> {
    let path = dir.join(file);
    if std::fs::read(&path).as_deref().ok() != Some(png) {
        std::fs::create_dir_all(dir)?;
        std::fs::write(&path, png)?;
    }
    Ok(path)
}

impl Icon {
    // Only bundled artwork can reach the filesystem or Windows notification XML.
    pub fn resolve(name: &str) -> Self {
        ICONS
            .iter()
            .copied()
            .find(|icon| icon.name == name)
            .unwrap_or(GENERIC)
    }

    pub fn png(self, dark: bool) -> &'static [u8] {
        if dark {
            self.dark
        } else {
            self.light
        }
    }

    pub fn uri(self, dir: &Path, dark: bool) -> Option<Url> {
        // Windows can reuse an earlier image by URI. Keep both variants stable.
        let dir = dir.join("notification-icons-v2");
        let suffix = if dark { "-dark" } else { "" };
        let path = install(&dir, &format!("{}{suffix}.png", self.name), self.png(dark)).ok()?;
        Url::from_file_path(path).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_local_artwork_decodes_for_the_tray_and_has_a_distinct_uri() {
        let dir = tempfile::tempdir().unwrap();
        let mut uris = std::collections::HashSet::new();
        for icon in ICONS {
            assert_eq!(Icon::resolve(icon.name).name, icon.name);
            assert_ne!(icon.light, icon.dark);
            for dark in [false, true] {
                let png = icon.png(dark);
                assert_eq!(&png[16..24], &[0, 0, 0, 96, 0, 0, 0, 96]);
                assert_eq!(png.as_ptr().align_offset(4), 0);
                let handle = crate::tray::Icon::from_png(png).expect(icon.name);
                assert!(!handle.handle().is_null());
                let uri = icon.uri(dir.path(), dark).unwrap();
                assert_eq!(std::fs::read(uri.to_file_path().unwrap()).unwrap(), png);
                assert!(uris.insert(uri));
            }
        }
    }

    #[test]
    fn unknown_names_are_generic_and_stale_artwork_is_repaired() {
        let dir = tempfile::tempdir().unwrap();
        let icon = Icon::resolve("../../private.png");
        assert_eq!(icon.name, "action");
        let path = icon.uri(dir.path(), false).unwrap().to_file_path().unwrap();
        assert_eq!(path, dir.path().join("notification-icons-v2/action.png"));
        std::fs::write(&path, b"stale").unwrap();
        assert!(icon.uri(dir.path(), false).is_some());
        assert_eq!(std::fs::read(&path).unwrap(), icon.light);
        assert!(icon.uri(&path, true).is_none());
    }
}
