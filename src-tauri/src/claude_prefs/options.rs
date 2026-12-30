//! Individual user settings. Never send the entire settings file across IPC.
use super::{files, path, Object, INVALID};
use serde_json::{Map, Value};
use std::path::Path;

const CONCISE: &str = "CCG Concise";
const STYLE: &str = include_str!("ccg-concise.md");
const POWERSHELL: &str = "powerShellTool";
const POWERSHELL_ENV: &str = "CLAUDE_CODE_USE_POWERSHELL_TOOL";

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

// Only these options map directly to top-level keys in settings.json.
fn top_level_kind(key: &str) -> Option<Kind> {
    match key {
        "autoCompactEnabled" | "enableWorkflows" => Some(Kind::Toggle),
        "language" | "outputStyle" => Some(Kind::Name),
        _ => None,
    }
}

// Windows environment names are case-insensitive. Preserve an existing spelling
// and refuse ambiguous entries rather than choosing which one to overwrite.
fn powershell_key<'a>(env: &'a Object<'_>) -> Result<&'a str, String> {
    let mut matching = env
        .fields
        .iter()
        .filter(|field| field.name.eq_ignore_ascii_case(POWERSHELL_ENV));
    let first = matching.next();
    if matching.next().is_some() {
        return Err(INVALID.into());
    }
    Ok(first.map_or(POWERSHELL_ENV, |field| field.name.as_str()))
}

fn powershell_value(root: &Object<'_>) -> Result<Option<bool>, String> {
    let env = Object::parse(root.get("env").unwrap_or("{}"))?;
    let Some(raw) = env.get(powershell_key(&env)?) else {
        return Ok(None);
    };
    // The CLI accepts boolean spellings and coerces numbers and booleans.
    // Only a normalized flag may cross IPC, never arbitrary env contents.
    let value: Value = serde_json::from_str(raw).map_err(|_| INVALID)?;
    let flag = match &value {
        Value::Bool(enabled) => return Ok(Some(*enabled)),
        Value::String(s) => s.as_str(),
        Value::Number(_) => raw,
        _ => return Err(INVALID.into()),
    };
    match flag.to_ascii_lowercase().as_str() {
        "1" | "true" | "on" | "yes" => Ok(Some(true)),
        "0" | "false" | "off" | "no" => Ok(Some(false)),
        _ => Err(INVALID.into()),
    }
}

fn edit_powershell(root: &Object<'_>, enabled: Option<bool>) -> Result<String, String> {
    let env = Object::parse(root.get("env").unwrap_or("{}"))?;
    let key = powershell_key(&env)?;
    if enabled.is_none() && env.fields.len() == 1 {
        return Ok(root.edit("env", None));
    }
    let updated = env.edit(key, enabled.map(|on| if on { r#""1""# } else { r#""0""# }));
    Ok(root.edit("env", Some(&updated)))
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
        let Some(kind) = top_level_kind(&field.name) else {
            continue;
        };
        let value = serde_json::from_str(&root.text[field.value.clone()]).map_err(|_| INVALID)?;
        if !kind.readable(&value) {
            return Err(INVALID.into());
        }
        result.insert(field.name.clone(), value);
    }
    // Missing means automatic. Null isolates a malformed env from the other rows.
    if let Some(flag) = powershell_value(root).transpose() {
        result.insert(
            POWERSHELL.into(),
            flag.map(Value::Bool).unwrap_or(Value::Null),
        );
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
    let kind = match key {
        POWERSHELL => Kind::Toggle,
        _ => top_level_kind(key).ok_or("invalid_preference")?,
    };
    if !kind.writable(&value) {
        return Err("invalid_preference".into());
    }
    let raw = files::read(file)?;
    let root = Object::parse(raw.as_deref().unwrap_or("{\n}\n"))?;
    let result = options(&root)?;
    if key == POWERSHELL && result.get(key).is_some_and(Value::is_null) {
        return Err(INVALID.into());
    }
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
    let updated = if key == POWERSHELL {
        edit_powershell(&root, value.as_bool())?
    } else {
        let encoded = (!value.is_null()).then(|| value.to_string());
        root.edit(key, encoded.as_deref())
    };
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
    fn powershell_only_changes_the_native_env_flag() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        let edit = |value, expected| write_option(&file, POWERSHELL, value, expected);
        let original = "\u{feff}{\r\n  \"env\": {\r\n    \"SOME_SECRET\": \"private\"\r\n  },\r\n  \"other\": 4.9300e1000\r\n}\r\n";
        fs::write(&file, original).unwrap();
        let on = edit(json!(true), Value::Null).unwrap();
        assert_eq!(json!(on), json!({"powerShellTool": true}));
        let text = fs::read_to_string(&file).unwrap();
        assert!(text.contains(r#""CLAUDE_CODE_USE_POWERSHELL_TOOL": "1""#));
        assert_eq!(edit(json!(false), Value::Null).unwrap_err(), "conflict");
        assert_eq!(fs::read_to_string(&file).unwrap(), text);
        fs::write(&file, text.replace("private", "updated")).unwrap();
        assert_eq!(edit(json!(false), json!(true)).unwrap()[POWERSHELL], false);
        let text = fs::read_to_string(&file).unwrap();
        assert!(text.contains(r#""CLAUDE_CODE_USE_POWERSHELL_TOOL": "0""#));
        assert!(edit(Value::Null, json!(false)).unwrap().is_empty());
        assert_eq!(
            fs::read_to_string(file).unwrap(),
            original.replace("private", "updated")
        );
    }

    #[test]
    fn powershell_default_is_distinct_from_an_explicit_off() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        let edit = |value, expected| write_option(&file, POWERSHELL, value, expected);
        edit(Value::Null, Value::Null).unwrap();
        assert!(!file.exists());
        edit(json!(false), Value::Null).unwrap();
        let read = || serde_json::from_str::<Value>(&fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(
            read(),
            json!({"env":{"CLAUDE_CODE_USE_POWERSHELL_TOOL":"0"}})
        );
        edit(Value::Null, json!(false)).unwrap();
        assert_eq!(read(), json!({}));
        for (value, on) in [
            (json!("TRUE"), true),
            (json!(1), true),
            (json!(false), false),
            (json!("off"), false),
        ] {
            let raw = json!({"powerShellTool":"unrelated","env":{"claude_code_use_powershell_tool":value}});
            fs::write(&file, raw.to_string()).unwrap();
            assert_eq!(edit(json!(on), json!(on)).unwrap()[POWERSHELL], on);
            assert_eq!(read(), raw);
            edit(json!(!on), json!(on)).unwrap();
            assert_eq!(
                read(),
                json!({"powerShellTool":"unrelated","env":{"claude_code_use_powershell_tool":if on {"0"} else {"1"}}})
            );
        }
    }

    #[test]
    fn malformed_powershell_environment_is_isolated_and_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        for env in [
            json!("private"),
            json!({"CLAUDE_CODE_USE_POWERSHELL_TOOL":"private"}),
            json!({"CLAUDE_CODE_USE_POWERSHELL_TOOL":"0","claude_code_use_powershell_tool":"1"}),
        ] {
            fs::write(&file, json!({"env":env}).to_string()).unwrap();
            let result = write_option(&file, "language", json!("English"), Value::Null).unwrap();
            assert_eq!(
                json!(result),
                json!({"language":"English", "powerShellTool":null})
            );
            for value in [json!(true), Value::Null] {
                assert_eq!(
                    write_option(&file, POWERSHELL, value, Value::Null).unwrap_err(),
                    INVALID
                );
            }
            assert_eq!(
                serde_json::from_str::<Value>(&fs::read_to_string(&file).unwrap()).unwrap()["env"],
                env
            );
        }
    }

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
            (POWERSHELL_ENV, Value::Null),
            (POWERSHELL, json!("1")),
            (POWERSHELL, json!({"env":{}})),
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
