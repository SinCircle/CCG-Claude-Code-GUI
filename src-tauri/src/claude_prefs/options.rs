//! Individual user settings. Never send the entire settings file across IPC.
use super::{files, path, Object, INVALID};
use serde_json::{Map, Value};
use std::path::Path;

const CONCISE: &str = "CCG Concise";
const STYLE: &str = include_str!("ccg-concise.md");

// Install into the same config root as settings.json only on explicit choice.
// The CLI reads the Markdown itself, including its coding-instructions flag.
fn install_concise(settings: &Path) -> Result<(), String> {
    let file = settings
        .with_file_name("output-styles")
        .join("ccg-concise.md");
    match files::read(&file)? {
        None => files::write(&file, None, STYLE),
        Some(s) if s.replace("\r\n", "\n") == STYLE.replace("\r\n", "\n") => Ok(()),
        Some(_) => Err("style_exists".into()),
    }
}

enum Kind {
    Toggle,
    Name,
}

// This is both the read filter and the write allowlist, including resets.
fn kind(key: &str) -> Option<Kind> {
    match key {
        "autoCompactEnabled" | "enableWorkflows" => Some(Kind::Toggle),
        "language" | "outputStyle" => Some(Kind::Name),
        _ => None,
    }
}

impl Kind {
    fn readable(&self, value: &Value) -> bool {
        match self {
            Self::Toggle => value.is_boolean(),
            Self::Name => value.is_string(),
        }
    }

    fn writable(&self, value: &Value) -> bool {
        match (self, value) {
            (_, Value::Null) | (Self::Toggle, Value::Bool(_)) => true,
            (Self::Name, Value::String(s)) => {
                !s.trim().is_empty() && s.chars().count() <= 256 && !s.contains(char::is_control)
            }
            _ => false,
        }
    }
}

fn options(root: &Object<'_>) -> Result<Map<String, Value>, String> {
    let mut result = Map::new();
    for field in &root.fields {
        let Some(kind) = kind(&field.name) else {
            continue;
        };
        let value = serde_json::from_str(&root.text[field.value.clone()]).map_err(|_| INVALID)?;
        if !kind.readable(&value) {
            return Err(INVALID.into());
        }
        result.insert(field.name.clone(), value);
    }
    Ok(result)
}

#[tauri::command(async)]
pub fn claude_options() -> Result<Map<String, Value>, String> {
    let raw = files::read(&path("")?)?;
    options(&Object::parse(raw.as_deref().unwrap_or("{}"))?)
}

#[tauri::command(async)]
pub fn set_claude_option(
    key: String,
    value: Value,
    expected: Value,
) -> Result<Map<String, Value>, String> {
    write_option(&path("")?, &key, value, expected)
}

fn write_option(
    file: &Path,
    key: &str,
    value: Value,
    expected: Value,
) -> Result<Map<String, Value>, String> {
    if !kind(key).is_some_and(|option| option.writable(&value)) {
        return Err("invalid_preference".into());
    }
    let raw = files::read(file)?;
    let root = Object::parse(raw.as_deref().unwrap_or("{\n}\n"))?;
    let result = options(&root)?;
    // Merge unrelated CLI changes, but never overwrite a stale field. The
    // atomic writer checks the complete file again before replacing it.
    if result.get(key).unwrap_or(&Value::Null) != &expected {
        return Err("conflict".into());
    }
    if key == "outputStyle" && value.as_str() == Some(CONCISE) {
        install_concise(file)?;
    }
    if value == expected {
        return Ok(result);
    }
    let encoded = (!value.is_null()).then(|| value.to_string());
    let updated = root.edit(key, encoded.as_deref());
    let result = options(&Object::parse(&updated)?)?;
    files::write(file, raw.as_deref(), &updated)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    #[test]
    fn native_style_is_opt_in_and_keeps_user_edits() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        let style = dir.path().join("output-styles/ccg-concise.md");
        let select = |expected| write_option(&file, "outputStyle", json!(CONCISE), expected);
        assert_eq!(select(json!("Learning")).unwrap_err(), "conflict");
        assert!(!style.exists());
        let result = select(Value::Null).unwrap();
        assert_eq!(result["outputStyle"], CONCISE);
        let contents = fs::read_to_string(&style).unwrap();
        assert!(contents.contains("name: CCG Concise"));
        assert!(contents.contains("keep-coding-instructions: true"));
        select(json!(CONCISE)).unwrap();
        write_option(&file, "outputStyle", Value::Null, json!(CONCISE)).unwrap();
        fs::write(&style, "my own file").unwrap();
        assert_eq!(select(Value::Null).unwrap_err(), "style_exists");
        assert_eq!(fs::read_to_string(&style).unwrap(), "my own file");
        assert!(
            options(&Object::parse(&fs::read_to_string(&file).unwrap()).unwrap())
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn filters_private_data_and_preserves_custom_settings() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        let preserved = r#""env": { "ANTHROPIC_API_KEY": "hidden" }, "num": 4.9300e1000, "hooks": {}, "autoMemoryEnabled": true"#;
        let text =
            format!("\u{feff}{{\r\n  {preserved},\r\n  \"theme\": \"custom:my-theme\"\r\n}}\r\n");
        fs::write(&file, &text).unwrap();
        let reply = write_option(&file, "language", json!("简体中文"), Value::Null).unwrap();
        assert_eq!(json!(reply), json!({"language":"简体中文"}));
        write_option(&file, "language", Value::Null, json!("简体中文")).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), text);
        assert!(write_option(&file, "theme", Value::Null, json!("custom:my-theme")).is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), text);
    }

    #[test]
    fn reset_is_idempotent_and_edits_compare_only_the_selected_option() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        let edit = |value, expected| write_option(&file, "autoCompactEnabled", value, expected);
        edit(Value::Null, Value::Null).unwrap();
        assert!(!file.exists());
        edit(json!(false), Value::Null).unwrap();
        assert_eq!(edit(json!(true), Value::Null).unwrap_err(), "conflict");
        write_option(&file, "outputStyle", json!("My style"), Value::Null).unwrap();
        let result = edit(json!(true), json!(false)).unwrap();
        assert_eq!(
            json!(result),
            json!({"autoCompactEnabled":true, "outputStyle":"My style"})
        );
    }

    #[test]
    fn unknown_keys_and_bad_types_cannot_be_written_or_exposed() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        for (key, value) in [
            ("env", Value::Null),
            ("permissions", json!({})),
            ("alwaysThinkingEnabled", json!(true)),
            ("effortLevel", json!("high")),
            ("fileCheckpointingEnabled", json!(false)),
            ("enableWorkflows", json!("true")),
            ("autoCompactEnabled", json!(0)),
            ("language", json!("a\nb")),
            ("model", json!("provider/model")),
            ("bashOutputMaxChars", json!(8000)),
        ] {
            assert_eq!(
                write_option(&file, key, value, Value::Null).unwrap_err(),
                "invalid_preference"
            );
        }
        assert!(!file.exists());
        for text in [
            r#"{"language":{"token":"hidden"}}"#,
            r#"{"theme":"dark","theme":"light"}"#,
        ] {
            fs::write(&file, text).unwrap();
            assert_eq!(
                write_option(&file, "enableWorkflows", json!(true), Value::Null).unwrap_err(),
                INVALID
            );
            assert_eq!(fs::read_to_string(&file).unwrap(), text);
        }
    }
}
