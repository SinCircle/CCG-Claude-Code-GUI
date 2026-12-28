//! Narrow edits to Claude settings without exposing the full configuration to the UI.
pub mod hooks;
pub mod options;
pub mod provider;

use crate::settings::files;
use serde::{de::IgnoredAny, Serialize};
use serde_json::Deserializer;
use std::{
    collections::{BTreeMap, HashSet},
    ops::Range,
    path::{Path, PathBuf},
};

const MEMORY: &str = "autoMemoryEnabled";
const SKILLS: &str = "skillOverrides";
const INVALID: &str = "invalid_settings";
const SPACE: [char; 4] = [' ', '\n', '\r', '\t'];

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudePreferences {
    auto_memory_enabled: Option<bool>,
    skill_overrides: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    project_memory_override: Option<bool>,
}

fn path(cwd: &str) -> Result<PathBuf, String> {
    if cwd.is_empty() {
        Ok(files::config_dir()?.join("settings.json"))
    } else {
        Ok(files::project_dir(cwd)?
            .join(".claude")
            .join("settings.local.json"))
    }
}

fn valid_skill(name: &str) -> bool {
    name.len() <= 256
        && name.split(':').all(|part| {
            !matches!(
                part,
                "" | "." | ".." | "__proto__" | "constructor" | "prototype"
            ) && part
                .chars()
                .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.'))
        })
}

fn valid_mode(mode: &str) -> bool {
    matches!(mode, "on" | "off" | "name-only" | "user-invocable-only")
}

// Keep spans so an edit never reserializes other fields (including credentials
// and numeric literals outside the range of serde_json::Number). Serde consumes
// each entire JSON token, including nested arrays, objects and escaped strings.
struct Field {
    name: String,
    start: usize,
    value: Range<usize>,
}

struct Object<'a> {
    text: &'a str,
    start: usize,
    fields: Vec<Field>,
}

impl<'a> Object<'a> {
    fn parse(text: &'a str) -> Result<Self, String> {
        let mut rest = text
            .strip_prefix('\u{feff}')
            .unwrap_or(text)
            .trim_start_matches(SPACE)
            .strip_prefix('{')
            .ok_or(INVALID)?;
        let start = text.len() - rest.len();
        let mut fields = Vec::new();
        rest = rest.trim_start_matches(SPACE);
        while !rest.starts_with('}') {
            if !fields.is_empty() {
                rest = rest
                    .strip_prefix(',')
                    .ok_or(INVALID)?
                    .trim_start_matches(SPACE);
            }
            let key = text.len() - rest.len();
            let mut keys = Deserializer::from_str(rest).into_iter::<String>();
            let name = keys.next().and_then(Result::ok).ok_or(INVALID)?;
            rest = rest[keys.byte_offset()..]
                .trim_start_matches(SPACE)
                .strip_prefix(':')
                .ok_or(INVALID)?
                .trim_start_matches(SPACE);
            let offset = text.len() - rest.len();
            let mut values = Deserializer::from_str(rest).into_iter::<IgnoredAny>();
            values.next().and_then(Result::ok).ok_or(INVALID)?;
            fields.push(Field {
                name,
                start: key,
                value: offset..offset + values.byte_offset(),
            });
            rest = rest[values.byte_offset()..].trim_start_matches(SPACE);
        }
        let mut seen = HashSet::new();
        if !rest[1..].trim_matches(SPACE).is_empty() || fields.iter().any(|f| !seen.insert(&f.name))
        {
            return Err(INVALID.into());
        }
        Ok(Self {
            text,
            start,
            fields,
        })
    }

    fn get(&self, key: &str) -> Option<&'a str> {
        self.fields
            .iter()
            .find(|f| f.name == key)
            .map(|f| &self.text[f.value.clone()])
    }

    fn preferences(&self) -> Result<ClaudePreferences, String> {
        let mut prefs = ClaudePreferences::default();
        if let Some(raw) = self.get(MEMORY) {
            prefs.auto_memory_enabled = Some(serde_json::from_str(raw).map_err(|_| INVALID)?);
        }
        if let Some(raw) = self.get(SKILLS) {
            for field in Object::parse(raw)?.fields {
                let mode: String = serde_json::from_str(&raw[field.value]).map_err(|_| INVALID)?;
                if !valid_skill(&field.name) || !valid_mode(&mode) {
                    return Err(INVALID.into());
                }
                prefs.skill_overrides.insert(field.name, mode);
            }
        }
        Ok(prefs)
    }

    fn edit(&self, key: &str, value: Option<&str>) -> String {
        let mut text = self.text.to_owned();
        if let Some(i) = self.fields.iter().position(|f| f.name == key) {
            let field = &self.fields[i];
            if let Some(value) = value {
                text.replace_range(field.value.clone(), value);
            } else if let Some(next) = self.fields.get(i + 1) {
                text.replace_range(field.start..next.start, "");
            } else {
                let from = if i == 0 {
                    self.start
                } else {
                    self.fields[i - 1].value.end
                };
                text.replace_range(from..field.value.end, "");
            }
        } else if let Some(value) = value {
            let key = serde_json::json!(key);
            if let Some(last) = self.fields.last() {
                let space = &text[self.start..self.fields[0].start];
                let addition = format!(",{space}{key}: {value}");
                text.insert_str(last.value.end, &addition);
            } else {
                let space = if text[self.start..].starts_with("\r\n") {
                    "\r\n  "
                } else if text[self.start..].starts_with('\n') {
                    "\n  "
                } else {
                    ""
                };
                text.insert_str(self.start, &format!("{space}{key}: {value}"));
            }
        }
        text
    }
}

#[tauri::command(async)]
pub fn claude_preferences(cwd: String) -> Result<ClaudePreferences, String> {
    let path = path(&cwd)?;
    let raw = files::read(&path)?;
    let mut prefs = Object::parse(raw.as_deref().unwrap_or("{}"))?.preferences()?;
    if !cwd.is_empty() {
        // Read shared settings only for the advisory. A broken shared file
        // must not block local skills or replace an explicit local value.
        prefs.project_memory_override = prefs.auto_memory_enabled.or_else(|| {
            let shared = files::read(&path.with_file_name("settings.json")).ok()??;
            let value = Object::parse(&shared).ok()?.get(MEMORY)?;
            serde_json::from_str(value).ok()
        });
    }
    Ok(prefs)
}

#[tauri::command(async)]
pub fn set_claude_preference(
    cwd: String,
    skill: Option<String>,
    value: Option<String>,
    original: Option<String>,
) -> Result<ClaudePreferences, String> {
    let (skill, value, original) = (skill.as_deref(), value.as_deref(), original.as_deref());
    if (skill.is_none() && !cwd.is_empty())
        || skill.is_some_and(|name| !valid_skill(name))
        || [value, original]
            .into_iter()
            .flatten()
            .any(|v| match skill {
                Some(_) => !valid_mode(v),
                None => !matches!(v, "true" | "false"),
            })
    {
        return Err("invalid_preference".into());
    }
    write_preference(&path(&cwd)?, skill, value, original)
}

fn write_preference(
    path: &Path,
    skill: Option<&str>,
    value: Option<&str>,
    original: Option<&str>,
) -> Result<ClaudePreferences, String> {
    let raw = files::read(path)?;
    let text = raw.as_deref().unwrap_or("{\n}\n");
    let root = Object::parse(text)?;
    let prefs = root.preferences()?;
    let current = match skill {
        Some(name) => prefs.skill_overrides.get(name).map(String::as_str),
        None => prefs
            .auto_memory_enabled
            .map(|v| if v { "true" } else { "false" }),
    };
    if original != current {
        return Err("conflict".into());
    }
    if current == value {
        return Ok(prefs);
    }
    let updated = if let Some(name) = skill {
        let overrides = Object::parse(root.get(SKILLS).unwrap_or("{}"))?;
        if value.is_none() && overrides.fields.len() == 1 {
            root.edit(SKILLS, None)
        } else {
            let encoded = value.map(|v| serde_json::json!(v).to_string());
            let edited = overrides.edit(name, encoded.as_deref());
            root.edit(SKILLS, Some(&edited))
        }
    } else {
        root.edit(MEMORY, value)
    };
    let prefs = Object::parse(&updated)?.preferences()?;
    files::write(path, raw.as_deref(), &updated)?;
    Ok(prefs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn unsupported_or_ambiguous_settings_fail_closed() {
        for text in [
            "",
            "[]",
            "// header\n{}",
            "{/* comment */}",
            r#"{"x":1,}"#,
            r#"{"x": [1,2,]}"#,
            r#"{"x":true "y":false}"#,
            "{}{}",
            r#"{"skillOverrides":[]}"#,
            r#"{"autoMemoryEnabled":null}"#,
            r#"{"autoMemoryEnabled":"false"}"#,
            r#"{"skillOverrides":{"test":false}}"#,
            r#"{"autoMemoryEnabled":false,"autoMemory\u0045nabled":true}"#,
            r#"{"skillOverrides":{"a":"on","a":"off"}}"#,
            r#"{"skillOverrides":{"test":"secret"}}"#,
        ] {
            let got = Object::parse(text).and_then(|root| root.preferences());
            assert_eq!(got.unwrap_err(), INVALID, "{text}");
        }
    }

    #[test]
    fn request_limits_names_and_values() {
        for (name, value) in [
            (Some(""), "on"),
            (Some("../test"), "off"),
            (Some("a::b"), "on"),
            (Some("__proto__"), "off"),
            (Some("pdf"), "false"),
            (None, "on"),
        ] {
            let got = set_claude_preference(
                ".".into(),
                name.map(str::to_owned),
                Some(value.into()),
                None,
            );
            assert_eq!(got.unwrap_err(), "invalid_preference");
        }
        assert_eq!(claude_preferences(".".into()).unwrap_err(), "invalid_path");
    }

    fn temporary_root() -> PathBuf {
        let id = unsafe { windows::Win32::System::Com::CoCreateGuid() }.unwrap();
        let dir = std::env::temp_dir().join(format!("ccg-prefs-{id:?}"));
        fs::create_dir(&dir).unwrap();
        dir
    }

    #[test]
    fn user_memory_can_be_set_changed_and_cleared() {
        let dir = temporary_root();
        let file = dir.join("settings.json");
        let edit = |value, original| write_preference(&file, None, value, original);
        edit(None, None).unwrap();
        assert!(!file.exists());
        let prefs = edit(Some("true"), None).unwrap();
        assert_eq!(prefs.auto_memory_enabled, Some(true));
        assert!(serde_json::json!(prefs)
            .get("projectMemoryOverride")
            .is_none());
        assert_eq!(edit(Some("false"), None).unwrap_err(), "conflict");
        edit(Some("false"), Some("true")).unwrap();
        let raw = fs::read_to_string(&file).unwrap();
        assert_eq!(Object::parse(&raw).unwrap().get(MEMORY), Some("false"));
        edit(None, Some("false")).unwrap();
        let raw = fs::read_to_string(&file).unwrap();
        assert_eq!(Object::parse(&raw).unwrap().get(MEMORY), None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn project_memory_is_advisory_and_local_takes_precedence() {
        let dir = temporary_root();
        let cwd = dir.to_str().unwrap().to_owned();
        let shared = dir.join(".claude/settings.json");
        let local = dir.join(".claude/settings.local.json");
        fs::create_dir(dir.join(".claude")).unwrap();
        let read = || claude_preferences(cwd.clone()).unwrap();
        let data = r#"{"autoMemoryEnabled":true,"env":{"TOKEN":"hidden"}}"#;
        fs::write(&shared, data).unwrap();
        assert_eq!(
            serde_json::json!(read()),
            serde_json::json!({
                "autoMemoryEnabled":null, "skillOverrides":{}, "projectMemoryOverride":true
            })
        );
        let change = |value: Option<&str>, original: Option<&str>| {
            set_claude_preference(
                cwd.clone(),
                None,
                value.map(str::to_owned),
                original.map(str::to_owned),
            )
        };
        assert_eq!(
            change(Some("false"), None).unwrap_err(),
            "invalid_preference"
        );
        assert!(!local.exists());
        let local_data = r#"{"autoMemoryEnabled":false}"#;
        fs::write(&local, local_data).unwrap();
        assert_eq!(read().project_memory_override, Some(false));
        assert_eq!(read().auto_memory_enabled, Some(false));
        assert_eq!(
            change(None, Some("false")).unwrap_err(),
            "invalid_preference"
        );
        assert_eq!(fs::read_to_string(&local).unwrap(), local_data);
        assert_eq!(fs::read_to_string(&shared).unwrap(), data);
        fs::write(&local, r#"{"skillOverrides":{"example":"on"}}"#).unwrap();
        for bad in ["{", r#"{"autoMemoryEnabled":"false"}"#] {
            fs::write(&shared, bad).unwrap();
            let prefs = read();
            assert_eq!(prefs.project_memory_override, None);
            assert_eq!(prefs.skill_overrides["example"], "on");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn project_edits_are_scoped_and_preserve_other_content() {
        let dir = temporary_root();
        let cwd = dir.to_str().unwrap().to_owned();
        let file = dir.join(".claude/settings.local.json");
        let edit = |skill: Option<&str>, value: Option<&str>, original: Option<&str>| {
            set_claude_preference(
                cwd.clone(),
                skill.map(str::to_owned),
                value.map(str::to_owned),
                original.map(str::to_owned),
            )
        };
        let absent = serde_json::json!({"autoMemoryEnabled":null, "skillOverrides":{}});
        assert_eq!(
            serde_json::json!(claude_preferences(cwd.clone()).unwrap()),
            absent
        );
        edit(Some("demo"), None, None).unwrap();
        assert!(!file.exists());
        edit(Some("demo"), Some("on"), None).unwrap();
        assert_eq!(
            claude_preferences(cwd.clone()).unwrap().skill_overrides["demo"],
            "on"
        );
        assert!(!dir.join(".claude/settings.json").exists());
        let data = concat!(
            "\u{feff}{\r\n\t",
            r#""env": {"API_TOKEN":"a,\"}","nested":[999999999999999999999999,1.234567890123456789]},"#,
            "\r\n\t",
            r#""skillOverrides":{"a":"on", "文档":"user-invocable-only"}"#,
            "\r\n}\r\n"
        );
        fs::write(&file, data).unwrap();
        let prefs = edit(Some("a"), Some("name-only"), Some("on")).unwrap();
        assert_eq!(
            serde_json::json!(prefs),
            serde_json::json!({
                "autoMemoryEnabled": null,
                "skillOverrides":{"a":"name-only", "文档":"user-invocable-only"}
            })
        );
        assert_eq!(edit(Some("a"), None, Some("on")).unwrap_err(), "conflict");
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            data.replace("\"on\"", "\"name-only\"")
        );
        edit(Some("plugin:demo"), Some("off"), None).unwrap();
        edit(Some("文档"), None, Some("user-invocable-only")).unwrap();
        edit(Some("a"), None, Some("name-only")).unwrap();
        assert_eq!(
            serde_json::json!(edit(Some("plugin:demo"), None, Some("off")).unwrap()),
            absent
        );
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            format!("{}\r\n}}\r\n", data.split(",\r\n\t").next().unwrap())
        );
        let unsupported = "{ // header\n}";
        fs::write(&file, unsupported).unwrap();
        assert_eq!(edit(Some("demo"), Some("on"), None).unwrap_err(), INVALID);
        assert_eq!(fs::read_to_string(&file).unwrap(), unsupported);
        fs::remove_dir_all(dir).unwrap();
    }
}
