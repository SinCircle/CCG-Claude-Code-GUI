//! Local text files managed from Settings.
pub(crate) mod files;
mod memory;
#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};
use std::{
    io::Read,
    path::{Path, PathBuf},
};

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Instructions,
    Memory,
    Prompts,
    Skills,
}

#[derive(Serialize)]
pub struct ClaudeFile {
    key: String,
    name: String,
    path: PathBuf,
    scope: &'static str,
    exists: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
}

struct Roots {
    config: PathBuf,
    project: Option<PathBuf>,
    memory: Option<PathBuf>,
}

const INSTRUCTIONS: [&str; 4] = [
    "user/CLAUDE.md",
    "project/CLAUDE.md",
    "project/.claude/CLAUDE.md",
    "local/CLAUDE.local.md",
];
const INDEX: &str = "project/MEMORY.md";
const PROMPTS: &str = r"ccg\prompts";

fn component(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with(['.', ' '])
        && !name.ends_with(['.', ' '])
        && !name.contains(['/', '\\', ':'])
        && name.encode_utf16().count() <= 255
        && crate::documents::resolve(r"C:\", name).is_ok()
}

impl Roots {
    fn current(cwd: &str, kind: Kind) -> Result<Self, String> {
        let config = files::config_dir()?;
        let project = (kind != Kind::Prompts && !cwd.is_empty())
            .then(|| files::project_dir(cwd))
            .transpose()?;
        let memory = match (&project, kind) {
            (Some(dir), Kind::Memory) => Some(memory::current(&config, dir)?),
            _ => None,
        };
        Ok(Self {
            config,
            project,
            memory,
        })
    }

    // The IPC key is an identity, not a path. Never pass the caller's entire
    // string into join(), even if the UI previously received it from list().
    fn target(&self, kind: Kind, key: &str) -> Result<ClaudeFile, String> {
        let (scope, name) = key.split_once('/').ok_or("invalid_name")?;
        let project = || self.project.as_ref().ok_or("invalid_path");
        let (scope, path) = match kind {
            Kind::Instructions => match key {
                "user/CLAUDE.md" => ("user", self.config.join("CLAUDE.md")),
                "project/CLAUDE.md" => ("project", project()?.join("CLAUDE.md")),
                "project/.claude/CLAUDE.md" => {
                    ("project", project()?.join(".claude").join("CLAUDE.md"))
                }
                "local/CLAUDE.local.md" => ("local", project()?.join("CLAUDE.local.md")),
                _ => return Err("invalid_name".into()),
            },
            Kind::Memory
                if scope == "project"
                    && component(name)
                    && name.to_ascii_lowercase().ends_with(".md")
                    && (!name.eq_ignore_ascii_case("MEMORY.md") || key == INDEX) =>
            {
                (
                    "project",
                    self.memory.as_ref().ok_or("invalid_path")?.join(name),
                )
            }
            Kind::Prompts
                if scope == "user"
                    && component(name)
                    && name.rsplit_once('.').is_some_and(|(_, ext)| {
                        ext.eq_ignore_ascii_case("txt") || ext.eq_ignore_ascii_case("md")
                    }) =>
            {
                ("user", self.config.join(PROMPTS).join(name))
            }
            Kind::Skills if component(name) => {
                let (scope, dir) = match scope {
                    "user" => ("user", self.config.join("skills")),
                    "project" => ("project", project()?.join(".claude").join("skills")),
                    _ => return Err("invalid_name".into()),
                };
                (scope, dir.join(name).join("SKILL.md"))
            }
            _ => return Err("invalid_name".into()),
        };
        Ok(ClaudeFile {
            scope,
            path,
            key: key.to_owned(),
            name: name.to_owned(),
            exists: false,
            description: None,
        })
    }

    fn item(&self, kind: Kind, key: &str) -> Result<ClaudeFile, String> {
        let mut item = self.target(kind, key)?;
        if let Some(file) = files::open(&item.path)? {
            item.exists = true;
            if kind == Kind::Skills {
                item.description = description(file);
            }
        }
        Ok(item)
    }

    fn list(&self, kind: Kind) -> Result<Vec<ClaudeFile>, String> {
        let mut items = Vec::new();
        let mut collect = |scope: &str, dir: PathBuf| -> Result<(), String> {
            for name in files::names(&dir)? {
                // Skip a malformed entry or an installed symlink without
                // hiding every other local skill or memory topic.
                if let Ok(item) = self.item(kind, &format!("{scope}/{name}")) {
                    if item.exists {
                        items.push(item);
                    }
                }
            }
            Ok(())
        };
        match kind {
            Kind::Instructions => {
                for key in INSTRUCTIONS {
                    if self.project.is_some() || key.starts_with("user/") {
                        items.push(self.item(kind, key)?);
                    }
                }
            }
            Kind::Memory => {
                if let Some(dir) = &self.memory {
                    collect("project", dir.clone())?;
                    items.retain(|item| item.key != INDEX);
                    items.insert(0, self.item(kind, INDEX)?);
                }
            }
            Kind::Prompts => collect("user", self.config.join(PROMPTS))?,
            Kind::Skills => {
                collect("user", self.config.join("skills"))?;
                if let Some(dir) = &self.project {
                    collect("project", dir.join(".claude/skills"))?;
                }
            }
        }
        Ok(items)
    }

    fn load(&self, kind: Kind, key: &str) -> Result<String, String> {
        let raw = files::read(&self.target(kind, key)?.path)?.ok_or("not_found")?;
        Ok(editor_text(&raw))
    }

    fn save(
        &self,
        kind: Kind,
        key: &str,
        original: Option<&str>,
        content: &str,
    ) -> Result<(), String> {
        let item = self.target(kind, key)?;
        if kind == Kind::Skills
            && original.is_none()
            && (matches!(item.name.as_str(), "constructor" | "prototype")
                || item.name.len() > 64
                || !item
                    .name
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))
        {
            return Err("invalid_name".into());
        }
        if content.len() > files::MAX_BYTES {
            return Err("too_large".into());
        }
        let raw = files::read(&item.path)?;
        if raw.as_deref().map(editor_text).as_deref() != original {
            return Err("conflict".into());
        }
        let old = raw.as_deref().unwrap_or_default();
        let mut encoded = editor_text(content);
        if kind == Kind::Prompts && encoded.trim().is_empty() {
            return Err("empty_prompt".into());
        }
        if old.contains("\r\n") {
            encoded = encoded.replace('\n', "\r\n");
        } else if old.contains('\r') && !old.contains('\n') {
            encoded = encoded.replace('\n', "\r");
        }
        if old.starts_with('\u{feff}') {
            encoded.insert(0, '\u{feff}');
        }
        files::write(&item.path, raw.as_deref(), &encoded)
    }

    fn import_prompt(&self, source: &Path) -> Result<(), String> {
        let name = source
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("invalid_name")?;
        let dest = self.target(Kind::Prompts, &format!("user/{name}"))?;
        files::write(&dest.path, None, &read_prompt(source)?)
    }

    fn join_prompts(&self, keys: &[String]) -> Result<String, String> {
        let mut prompt = String::new();
        for key in keys {
            let file = self.target(Kind::Prompts, key)?;
            let text = editor_text(&read_prompt(&file.path)?);
            let text = text.trim_matches('\n');
            if !prompt.is_empty() {
                prompt.push_str("\n\n");
            }
            if prompt.len() + text.len() > files::MAX_BYTES {
                return Err("too_large".into());
            }
            prompt.push_str(text);
        }
        Ok(prompt)
    }
}

pub(crate) fn system_prompt(keys: &[String]) -> Result<Option<String>, String> {
    if keys.is_empty() {
        return Ok(None);
    }
    Roots::current("", Kind::Prompts)
        .and_then(|roots| roots.join_prompts(keys))
        .map(Some)
        .map_err(|_| "prompt_unavailable".into())
}

fn read_prompt(path: &Path) -> Result<String, String> {
    let raw = files::read(path)?.ok_or("not_found")?;
    if raw.trim_start_matches('\u{feff}').trim().is_empty() {
        return Err("empty_prompt".into());
    }
    Ok(raw)
}

#[tauri::command(async)]
pub fn import_prompt_file(path: PathBuf) -> Result<(), String> {
    Roots::current("", Kind::Prompts)?.import_prompt(&path)
}

// The renderer supplies the stylesheet only. The user chooses the destination
// in the native Save As dialog, including its overwrite confirmation.
#[tauri::command(async)]
pub fn export_style(app: tauri::AppHandle, css: String) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    if css.len() > files::STYLE_LIMIT || !css.trim_start().starts_with("/* @ccg-style 1 |") {
        return Err("invalid_style".into());
    }
    let name = css
        .lines()
        .next()
        .and_then(|s| s.split('|').nth(1))
        .unwrap_or("")
        .trim_end_matches("*/")
        .trim()
        .chars()
        .filter(|c| c.is_alphanumeric() || " -_".contains(*c))
        .take(60)
        .collect::<String>();
    let name = if name.trim().is_empty() {
        "theme"
    } else {
        name.trim()
    };
    let Some(file) = app
        .dialog()
        .file()
        .set_file_name(format!("{name}.ccg.css"))
        .add_filter("CCG Style", &["css"])
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = file.into_path().map_err(|_| "invalid_path")?;
    files::save_style(&path, &css)?;
    Ok(true)
}

#[tauri::command(async)]
pub fn export_chat(app: tauri::AppHandle, title: String, markdown: String) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    let label: String = title
        .chars()
        .filter(|c| c.is_alphanumeric() || " -_".contains(*c))
        .take(64)
        .collect();
    let Some(file) = app
        .dialog()
        .file()
        .set_file_name(format!("CCG - {}.md", label.trim()))
        .add_filter("Markdown", &["md"])
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = file.into_path().map_err(|_| "invalid_path")?;
    files::save_markdown(&path, &markdown)?;
    Ok(true)
}

#[tauri::command]
pub async fn delete_prompt_file(key: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let item = Roots::current("", Kind::Prompts)?.target(Kind::Prompts, &key)?;
        files::recycle(&item.path)
    })
    .await
    .map_err(|_| "recycle_failed")?
}

fn editor_text(raw: &str) -> String {
    raw.strip_prefix('\u{feff}')
        .unwrap_or(raw)
        .replace("\r\n", "\n")
        .replace('\r', "\n")
}

// Only surface the optional one-line YAML field, never a body excerpt.
fn description(file: std::fs::File) -> Option<String> {
    let mut bytes = Vec::new();
    file.take(8192).read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next()? != "---" {
        return None;
    }
    let mut description = None;
    for line in lines {
        if line == "---" {
            return description;
        }
        if let Some(value) = line.strip_prefix("description:") {
            let value = value.trim().trim_matches(['\'', '"']);
            if !value.is_empty() && !value.starts_with(['|', '>']) {
                description = Some(value.chars().take(240).collect());
            }
        }
    }
    None
}

#[tauri::command(async)]
pub fn list_claude_files(cwd: String, kind: Kind) -> Result<Vec<ClaudeFile>, String> {
    Roots::current(&cwd, kind)?.list(kind)
}

#[tauri::command(async)]
pub fn prepare_instruction_directory(path: PathBuf) -> Result<PathBuf, String> {
    files::instruction_dir(files::config_dir()?, &path)
}

#[tauri::command(async)]
pub fn read_claude_file(cwd: String, kind: Kind, key: String) -> Result<String, String> {
    Roots::current(&cwd, kind)?.load(kind, &key)
}

#[tauri::command(async)]
pub fn save_claude_file(
    cwd: String,
    kind: Kind,
    key: String,
    original: Option<String>,
    content: String,
) -> Result<(), String> {
    Roots::current(&cwd, kind)?.save(kind, &key, original.as_deref(), &content)
}
