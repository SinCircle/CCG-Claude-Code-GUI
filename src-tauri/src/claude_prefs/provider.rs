//! First-run provider setup. No saved token or raw provider response crosses IPC.
use super::{files, path, Object, INVALID};
use crate::{bridge::update, https};
use serde_json::{json, Value};
use std::{collections::HashSet, path::Path};
use tauri::Url;

const BASE: &str = "ANTHROPIC_BASE_URL";
const API_KEY: &str = "ANTHROPIC_API_KEY";
const TOKEN: &str = "ANTHROPIC_AUTH_TOKEN";
const MAX_MODELS: usize = 1000;

struct Provider {
    base: String,
    key: String,
    official: bool,
}

impl Provider {
    fn new(base: &str, key: String) -> Result<Self, String> {
        let base = base.trim();
        let url = Url::parse(base).map_err(|_| "invalid_url")?;
        let host = url.host_str().ok_or("invalid_url")?;
        // Literal loopback addresses only. Do not trust DNS for plain HTTP.
        let local = host == "localhost"
            || host
                .trim_matches(['[', ']'])
                .parse::<std::net::IpAddr>()
                .is_ok_and(|addr| addr.is_loopback());
        if base.len() > 2048
            || !base
                .split_once("://")
                .is_some_and(|(scheme, _)| scheme.eq_ignore_ascii_case(url.scheme()))
            || base.contains(|c: char| c == '\\' || c.is_whitespace() || c.is_control())
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.port() == Some(0)
            || !(url.scheme() == "https" || (url.scheme() == "http" && local))
        {
            return Err("invalid_url".into());
        }
        if key.is_empty() || key.len() > 8192 || !key.bytes().all(|b| b.is_ascii_graphic()) {
            return Err("invalid_key".into());
        }
        // Claude appends /v1/messages itself. Accept pasted /v1 endpoints too.
        let base = url.as_str().trim_end_matches('/');
        Ok(Self {
            base: base
                .strip_suffix("/v1")
                .unwrap_or(base)
                .trim_end_matches('/')
                .to_owned(),
            key,
            official: host == "api.anthropic.com",
        })
    }

    fn models(&self) -> Result<Vec<String>, String> {
        let url = Url::parse(&format!("{}/v1/models", self.base)).map_err(|_| "invalid_url")?;
        let auth = if self.official {
            format!("x-api-key: {}", self.key)
        } else {
            format!("Authorization: Bearer {}", self.key)
        };
        let headers = format!("{auth}\r\nanthropic-version: 2023-06-01\r\n");
        let bytes = https::models(&url, &headers).map_err(|err| match err {
            https::Error::Code("unauthorized") => "unauthorized",
            https::Error::Code("http" | "invalid") => "no_models",
            _ => "network",
        })?;
        parse_models(&bytes)
    }
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 512
        && !id.starts_with('-')
        && !id.contains(|c: char| c.is_control() || c.is_whitespace())
}

fn parse_models(bytes: &[u8]) -> Result<Vec<String>, String> {
    let response = serde_json::from_slice::<Value>(bytes).map_err(|_| "no_models")?;
    let data = response["data"]
        .as_array()
        .or_else(|| response["models"].as_array())
        .ok_or("no_models")?;
    let mut seen = HashSet::new();
    let models: Vec<String> = data
        .iter()
        .filter_map(|entry| entry["id"].as_str().or_else(|| entry.as_str()))
        .filter(|id| valid_id(id) && seen.insert(*id))
        .take(MAX_MODELS)
        .map(str::to_owned)
        .collect();
    if models.is_empty() {
        return Err("no_models".into());
    }
    Ok(models)
}

#[tauri::command(async)]
pub fn provider_models(base_url: String, api_key: String) -> Result<Vec<String>, String> {
    Provider::new(&base_url, api_key)?.models()
}

fn configured(
    root: &Object,
    authenticated: impl FnOnce() -> Result<bool, String>,
) -> Result<bool, String> {
    let env = Object::parse(root.get("env").unwrap_or("{}"))?;
    for value in [
        root.get("apiKeyHelper"),
        env.get(TOKEN),
        env.get(API_KEY),
        env.get("CLAUDE_CODE_OAUTH_TOKEN"),
    ]
    .into_iter()
    .flatten()
    {
        if !serde_json::from_str::<String>(value)
            .map_err(|_| INVALID)?
            .trim()
            .is_empty()
        {
            return Ok(true);
        }
    }
    authenticated()
}

#[tauri::command(async)]
pub fn claude_configured() -> Result<bool, String> {
    let raw = files::read(&path("")?)?;
    let root = Object::parse(raw.as_deref().unwrap_or("{}"))?;
    configured(&root, update::authenticated)
}

// A model allowlist would also restrict the user's other Claude sessions.
// Use the picker's own ordered rows, retaining any pre-existing labels.
fn picker(root: &Object, models: &[String]) -> Result<String, String> {
    let picker = Object::parse(
        root.get("modelPicker")
            .unwrap_or(r#"{"replaceBuiltInOptions": true}"#),
    )?;
    let mut options: Vec<Value> =
        serde_json::from_str(picker.get("options").unwrap_or("[]")).map_err(|_| INVALID)?;
    let mut seen: HashSet<String> = options
        .iter()
        .map(|row| row["model"].as_str().map(str::to_owned).ok_or(INVALID))
        .collect::<Result<_, _>>()?;
    for model in models {
        if seen.insert(model.clone()) {
            options.push(json!({ "model": model }));
        }
    }
    Ok(picker.edit("options", Some(&json!(options).to_string())))
}

fn configure(
    file: &Path,
    provider: Provider,
    models: Vec<String>,
    authenticated: impl FnOnce() -> Result<bool, String>,
) -> Result<(), String> {
    if models.is_empty() || models.len() > MAX_MODELS || !models.iter().all(|m| valid_id(m)) {
        return Err("invalid_models".into());
    }
    let raw = files::read(file)?;
    let root = Object::parse(raw.as_deref().unwrap_or("{\n}\n"))?;
    // Recheck before saving: CLI sign-in or another setup window could finish
    // while the user was choosing models. The atomic writer also checks raw.
    if configured(&root, authenticated)? {
        return Err("conflict".into());
    }
    let env = Object::parse(root.get("env").unwrap_or("{}"))?;
    let cred = if provider.official { API_KEY } else { TOKEN };
    let env = env.edit(BASE, Some(&json!(provider.base).to_string()));
    let env = Object::parse(&env)?.edit(cred, Some(&json!(provider.key).to_string()));
    let picker = picker(&root, &models)?;
    let text = root.edit("env", Some(&env));
    let text = Object::parse(&text)?.edit("model", Some(&json!(models[0]).to_string()));
    let text = Object::parse(&text)?.edit("modelPicker", Some(&picker));
    files::write(file, raw.as_deref(), &text)
}

#[tauri::command(async)]
pub fn configure_claude(
    base_url: String,
    api_key: String,
    models: Vec<String>,
) -> Result<(), String> {
    configure(
        &path("")?,
        Provider::new(&base_url, api_key)?,
        models,
        update::authenticated,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        io::{BufRead, BufReader, Write},
        net::TcpListener,
        time::Duration,
    };

    fn gateway() -> Provider {
        Provider::new("https://gateway.example/anthropic/v1/", "test-only".into()).unwrap()
    }

    #[test]
    fn validates_base_and_headers_before_contacting_any_host() {
        assert_eq!(gateway().base, "https://gateway.example/anthropic");
        for url in [
            "http://localhost:4000",
            "http://127.0.0.1:4000",
            "http://[::1]:4000",
        ] {
            assert_eq!(Provider::new(url, "key".into()).unwrap().base, url);
        }
        for url in [
            "not a URL",
            "ftp://invalid.example",
            "https:invalid.example",
            "file:///C:/test",
            "https://user:pass@gateway.example",
            "https://gateway.example/path?token=bad",
            "https://gateway.example#bad",
            "http://localhost.example",
            "http://192.168.1.1",
            "http://127.0.0.1:0",
            "https://bad.example\r\nheader:test",
        ] {
            assert_eq!(
                Provider::new(url, "key".into()).err().as_deref(),
                Some("invalid_url")
            );
        }
        for key in ["", "  ", "key\r\nOther: value", "key\0x"] {
            assert_eq!(
                Provider::new("https://gateway.example", key.into())
                    .err()
                    .as_deref(),
                Some("invalid_key")
            );
        }
    }

    #[test]
    fn detects_credentials_without_returning_or_replacing_them() {
        for text in [
            r#"{"env":{"ANTHROPIC_API_KEY":"key"}}"#,
            r#"{"env":{"ANTHROPIC_AUTH_TOKEN":"token"}}"#,
            r#"{"apiKeyHelper":"credential-helper"}"#,
        ] {
            assert!(configured(&Object::parse(text).unwrap(), || panic!(
                "already configured"
            ))
            .unwrap());
        }
        let root = Object::parse(r#"{"autoMemoryEnabled":false,"env":{"OTHER":"123"}}"#).unwrap();
        for signed_in in [true, false] {
            assert_eq!(configured(&root, || Ok(signed_in)).unwrap(), signed_in);
        }
    }

    #[test]
    fn setup_preserves_unrelated_settings_and_existing_model_labels() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        let original = concat!(
            "\u{feff}{\r\n  ",
            r#""env":{"OTHER":"keep","large":1234567890123456789012345678},"#,
            r#""modelPicker":{"options":[{"model":"a","label":"Keep"}]},"#,
            r#""autoMemoryEnabled":false}"#
        );
        fs::write(&file, original).unwrap();
        let models = vec!["b".to_string(), "a".into(), "b".into()];
        configure(&file, gateway(), models.clone(), || Ok(false)).unwrap();
        let text = fs::read_to_string(&file).unwrap();
        assert!(text.starts_with("\u{feff}{\r\n  "));
        assert!(text.contains(r#""OTHER":"keep","large":1234567890123456789012345678"#));
        let settings: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).unwrap();
        assert_eq!(settings["autoMemoryEnabled"], false);
        assert_eq!(settings["env"][BASE], "https://gateway.example/anthropic");
        assert_eq!(settings["env"][TOKEN], "test-only");
        assert!(settings["env"].get(API_KEY).is_none());
        assert_eq!(settings["model"], "b");
        assert_eq!(
            settings["modelPicker"]["options"],
            json!([{"model":"a","label":"Keep"},{"model":"b"}])
        );
        assert_eq!(
            configure(&file, gateway(), models, || Ok(false)).unwrap_err(),
            "conflict"
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), text);
    }

    #[test]
    fn first_setup_writes_the_selected_models_or_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(".claude/settings.json");
        for bad in [vec![], vec!["-invalid".into()], vec!["bad\nvalue".into()]] {
            assert_eq!(
                configure(&file, gateway(), bad, || Ok(false)).unwrap_err(),
                "invalid_models"
            );
        }
        let models = vec!["a".to_owned(), "b".to_owned()];
        assert_eq!(
            configure(&file, gateway(), models.clone(), || Ok(true)).unwrap_err(),
            "conflict"
        );
        assert!(!file.exists());
        let provider = Provider::new("https://api.anthropic.com/v1", "test-only".into()).unwrap();
        configure(&file, provider, models, || Ok(false)).unwrap();
        let settings: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(settings["model"], "a");
        assert_eq!(settings["env"][API_KEY], "test-only");
        assert_eq!(settings["env"][BASE], "https://api.anthropic.com");
        assert_eq!(
            settings["modelPicker"],
            json!({"replaceBuiltInOptions":true, "options":[{"model":"a"},{"model":"b"}]})
        );
    }

    #[test]
    fn broken_or_changed_configuration_is_not_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        for text in [
            "{",
            r#"{"env":[]}"#,
            r#"{"env":{"ANTHROPIC_API_KEY":123}}"#,
            r#"{"modelPicker":{"options":"bad"}}"#,
        ] {
            fs::write(&file, text).unwrap();
            assert_eq!(
                configure(&file, gateway(), vec!["a".into()], || Ok(false)).unwrap_err(),
                INVALID
            );
            assert_eq!(fs::read_to_string(&file).unwrap(), text);
        }
        fs::write(&file, "{}").unwrap();
        let changed = || {
            fs::write(&file, r#"{"changed":true}"#).unwrap();
            Ok(false)
        };
        assert_eq!(
            configure(&file, gateway(), vec!["a".into()], changed).unwrap_err(),
            "conflict"
        );
        assert_eq!(fs::read_to_string(file).unwrap(), r#"{"changed":true}"#);
    }

    #[test]
    fn model_lookup_uses_the_gateway_path_and_does_not_follow_redirects() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let provider =
            Provider::new(&format!("http://{addr}/gateway/v1"), "test-only".into()).unwrap();
        let server = std::thread::spawn(move || {
            for (status, body) in [
                (
                    "200 OK",
                    r#"{"data":[{"id":"a"},{"id":"a"},{"other":true},{"id":"b"}]}"#,
                ),
                ("401 Unauthorized", "private response"),
                ("302 Found", ""),
            ] {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let lines = BufReader::new(&stream)
                    .lines()
                    .map(Result::unwrap)
                    .take_while(|line| !line.is_empty())
                    .collect::<Vec<_>>()
                    .join("\n");
                assert!(lines.starts_with("GET /gateway/v1/models?limit=1000 HTTP/1.1"));
                assert!(lines.contains("Authorization: Bearer test-only"));
                assert!(lines.contains("anthropic-version: 2023-06-01"));
                write!(stream, "HTTP/1.1 {status}\r\nLocation: http://{addr}/must-not-follow\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            }
        });
        assert_eq!(provider.models().unwrap(), ["a", "b"]);
        assert_eq!(provider.models().unwrap_err(), "unauthorized");
        assert_eq!(provider.models().unwrap_err(), "no_models");
        server.join().unwrap();
    }
}
