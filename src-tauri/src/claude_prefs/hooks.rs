//! Edit only the two native hook settings, never an arbitrary settings path.
use super::{files, path, Object, INVALID};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

const RULES: &str = "hooks";
const DISABLED: &str = "disableAllHooks";

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    User,
    Project,
    Local,
}

fn file(cwd: &str, scope: Scope) -> Result<PathBuf, String> {
    match scope {
        Scope::User => path(""),
        _ if cwd.is_empty() => Err("invalid_scope".into()),
        Scope::Project => Ok(path(cwd)?.with_file_name("settings.json")),
        Scope::Local => path(cwd),
    }
}

#[derive(Serialize)]
pub struct Settings {
    hooks: Value,
    disabled: Option<bool>,
    revision: String,
}

#[derive(Deserialize)]
pub struct Index {
    event: String,
    group: usize,
    handler: usize,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Change {
    Policy {
        mode: Mode,
    },
    Delete {
        index: Index,
    },
    Save {
        index: Option<Index>,
        event: String,
        matcher: String,
        handler: Value,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Inherit,
    Enable,
    Disable,
}

fn read(root: &Object<'_>) -> Result<Settings, String> {
    let raw = root.get(RULES).unwrap_or("{}");
    Object::parse(raw)?;
    let hooks: Value = serde_json::from_str(raw).map_err(|_| INVALID)?;
    let disabled = root
        .get(DISABLED)
        .map(serde_json::from_str::<bool>)
        .transpose()
        .map_err(|_| INVALID)?;
    // Do not round-trip unrelated settings or credentials through the webview.
    let mut version = Sha256::new();
    version.update(raw);
    version.update([match disabled {
        None => 0,
        Some(false) => 1,
        Some(true) => 2,
    }]);
    Ok(Settings {
        hooks,
        disabled,
        revision: STANDARD.encode(version.finalize()),
    })
}

#[tauri::command(async)]
pub fn hook_settings(cwd: String, scope: Scope) -> Result<Settings, String> {
    let raw = files::read(&file(&cwd, scope)?)?;
    read(&Object::parse(raw.as_deref().unwrap_or("{}"))?)
}

fn valid(event: &str, matcher: &str, h: &Value) -> bool {
    if event.is_empty()
        || event.len() > 100
        || !event.bytes().all(|b| b.is_ascii_alphanumeric())
        || matcher.contains('\0')
        || matcher.contains('\n')
        || !h.is_object()
    {
        return false;
    }
    let nonempty = |key: &str| {
        h[key]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty() && !s.contains('\0'))
    };
    if h.get("timeout")
        .is_some_and(|n| !n.as_f64().is_some_and(|n| n > 0.0))
        || h.get("async").is_some_and(|v| !v.is_boolean())
    {
        return false;
    }
    match h["type"].as_str() {
        Some("command") => {
            nonempty("command")
                && h.get("args").is_none_or(|args| {
                    args.as_array()
                        .is_some_and(|a| a.iter().all(Value::is_string))
                })
        }
        Some("prompt" | "agent") => nonempty("prompt"),
        Some("http") => h["url"].as_str().is_some_and(|s| {
            tauri::Url::parse(s)
                .is_ok_and(|url| matches!(url.scheme(), "http" | "https") && url.has_host())
        }),
        Some("mcp_tool") => nonempty("server") && nonempty("tool"),
        _ => false,
    }
}

// Return the old group as a template when moving one handler. Its siblings
// retain their original matcher, position and any unrecognized settings.
fn detach(hooks: &mut Value, index: &Index) -> Result<Value, String> {
    let groups = hooks
        .get_mut(&index.event)
        .and_then(Value::as_array_mut)
        .ok_or("conflict")?;
    let group = groups.get_mut(index.group).ok_or("conflict")?;
    let handlers = group
        .get_mut("hooks")
        .and_then(Value::as_array_mut)
        .ok_or(INVALID)?;
    if index.handler >= handlers.len() {
        return Err("conflict".into());
    }
    handlers.remove(index.handler);
    let mut template = if handlers.is_empty() {
        groups.remove(index.group)
    } else {
        group.clone()
    };
    template.as_object_mut().ok_or(INVALID)?.remove("hooks");
    if groups.is_empty() {
        hooks.as_object_mut().ok_or(INVALID)?.remove(&index.event);
    }
    Ok(template)
}

fn change_rules(hooks: &mut Value, change: Change) -> Result<(), String> {
    match change {
        Change::Delete { index } => {
            detach(hooks, &index)?;
        }
        Change::Save {
            index,
            event,
            matcher,
            handler,
        } => {
            if !valid(&event, &matcher, &handler) {
                return Err("invalid_hook".into());
            }
            let mut group = json!({});
            if let Some(i) = index {
                if i.event == event {
                    let existing = hooks
                        .get_mut(&event)
                        .and_then(|v| v.get_mut(i.group))
                        .ok_or("conflict")?;
                    if existing["matcher"].as_str().unwrap_or("") == matcher {
                        let target = existing
                            .get_mut("hooks")
                            .and_then(|v| v.get_mut(i.handler))
                            .ok_or("conflict")?;
                        *target = handler;
                        return Ok(());
                    }
                }
                group = detach(hooks, &i)?;
            }
            if matcher.is_empty() {
                group.as_object_mut().ok_or(INVALID)?.remove("matcher");
            } else {
                group["matcher"] = Value::String(matcher);
            }
            group["hooks"] = Value::Array(vec![handler]);
            hooks
                .as_object_mut()
                .ok_or(INVALID)?
                .entry(event)
                .or_insert_with(|| json!([]))
                .as_array_mut()
                .ok_or(INVALID)?
                .push(group);
        }
        Change::Policy { .. } => unreachable!(),
    }
    Ok(())
}

fn write(file: &Path, revision: &str, change: Change) -> Result<Settings, String> {
    let original = files::read(file)?;
    let root = Object::parse(original.as_deref().unwrap_or("{\n}\n"))?;
    let mut current = read(&root)?;
    if revision != current.revision {
        return Err("conflict".into());
    }
    let text = match change {
        Change::Policy { mode } => root.edit(
            DISABLED,
            match mode {
                Mode::Inherit => None,
                Mode::Enable => Some("false"),
                Mode::Disable => Some("true"),
            },
        ),
        edit => {
            change_rules(&mut current.hooks, edit)?;
            let rules = serde_json::to_string_pretty(&current.hooks).map_err(|_| INVALID)?;
            let newline = if root.text.contains("\r\n") {
                "\r\n  "
            } else {
                "\n  "
            };
            let formatted = rules.replace('\n', newline);
            root.edit(RULES, (rules != "{}").then_some(formatted.as_str()))
        }
    };
    let updated = read(&Object::parse(&text)?)?;
    if text != root.text {
        files::write(file, original.as_deref(), &text)?;
    }
    Ok(updated)
}

#[tauri::command(async)]
pub fn change_hook(
    cwd: String,
    scope: Scope,
    revision: String,
    change: Change,
) -> Result<Settings, String> {
    write(&file(&cwd, scope)?, &revision, change)
}

#[cfg(test)]
mod tests;
