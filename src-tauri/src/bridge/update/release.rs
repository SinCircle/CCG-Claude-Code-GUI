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
        "stable" => "/claude-code-releases/stable",
        "latest" => "/claude-code-releases/latest",
        _ => return Err("channel"),
    };
    let bytes =
        crate::https::get("downloads.claude.ai", path, 63, 12).map_err(|err| match err {
            crate::https::Error::Code(code) => code,
            crate::https::Error::RateLimited { .. } => "network",
        })?;
    version(&bytes).ok_or("invalid")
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
