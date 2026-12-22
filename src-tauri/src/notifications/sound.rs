//! An unpackaged toast cannot reference an embedded WAV. Leave audio to
//! Windows whenever its notification policy is restricted or unavailable.
use windows::UI::Notifications::{ToastNotificationManager, ToastNotificationMode};
use windows_sys::Win32::Media::Audio::{
    PlaySoundW, SND_ASYNC, SND_MEMORY, SND_NODEFAULT, SND_NOSTOP, SND_SYSTEM,
};
use winreg::HKCU;

static CHIME: &[u8] = include_bytes!("../../sounds/notification.wav");

pub(super) fn can_play(app_id: &str) -> bool {
    let mode = ToastNotificationManager::GetDefault().and_then(|user| user.NotificationMode());
    if !matches!(mode, Ok(ToastNotificationMode::Unrestricted)) {
        return false;
    }
    let Ok(settings) =
        HKCU.open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Notifications\Settings")
    else {
        return false;
    };
    if settings
        .get_value::<u32, _>("NOC_GLOBAL_SETTING_ALLOW_NOTIFICATION_SOUND")
        .ok()
        == Some(0)
    {
        return false;
    }
    match settings.open_subkey(app_id) {
        // An empty SoundFile means muted. Honor explicit overrides as well.
        Ok(app) => {
            app.get_raw_value("SoundFile").is_err()
                && app.get_value::<u32, _>("ShowBanner").ok() != Some(0)
        }
        // Windows creates the app key on the first successful delivery.
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    }
}

pub(super) fn play() {
    // SAFETY: SND_MEMORY treats the pointer as RIFF bytes. The static buffer
    // outlives asynchronous playback. Don't restart a chime already playing.
    unsafe {
        PlaySoundW(
            CHIME.as_ptr().cast(),
            std::ptr::null_mut(),
            SND_MEMORY | SND_ASYNC | SND_NODEFAULT | SND_NOSTOP | SND_SYSTEM,
        );
    }
}

#[test]
fn embedded_chime_is_a_complete_pcm_wave() {
    assert_eq!(&CHIME[..4], b"RIFF");
    assert_eq!(
        u32::from_le_bytes(CHIME[4..8].try_into().unwrap()) as usize + 8,
        CHIME.len()
    );
    assert_eq!(&CHIME[8..16], b"WAVEfmt ");
    assert_eq!(&CHIME[20..22], &[1, 0]);
    assert!(CHIME.windows(4).any(|s| s == b"data"));
}
