//! Manage the same plugins as the native CLI, without editing its registry.
use super::{claude_path, job::Job};
use crate::settings::files;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::{self, Read},
    path::Path,
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

mod registry;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Action {
    Preview,
    List,
    HookSources,
    Catalog,
    Markets,
    Install,
    Enable,
    Disable,
    Update,
    Uninstall,
    AddMarket,
    UpdateMarket,
    RemoveMarket,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Scope {
    User,
    Project,
    Local,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    action: Action,
    target: Option<String>,
    scope: Option<Scope>,
}

fn name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 256
        && !s.starts_with(['-', '.'])
        && s.chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn market_source(s: &str) -> bool {
    if s.is_empty() || s.len() > 4096 || s.chars().any(char::is_control) {
        return false;
    }
    if let Some(url) = s.strip_prefix("https://") {
        return url.split_once('/').is_some_and(|(host, path)| {
            !host.is_empty() && !host.contains('@') && !path.is_empty()
        }) && !s.chars().any(char::is_whitespace);
    }
    if Path::new(s).is_absolute() {
        return files::project_dir(s).is_ok()
            || (s.ends_with("marketplace.json") && Path::new(s).is_file());
    }
    s.split_once('/')
        .is_some_and(|(owner, repo)| name(owner) && name(repo))
}

impl Request {
    fn read_only(&self) -> bool {
        matches!(
            self.action,
            Action::Preview
                | Action::List
                | Action::HookSources
                | Action::Catalog
                | Action::Markets
        )
    }

    fn args(&self, project: bool) -> Result<Vec<&str>, String> {
        use Action::*;
        let mut args = vec!["plugin"];
        match self.action {
            Preview => return Err("unsupported".into()),
            List | HookSources => args.push("list"),
            Catalog => args.extend(["list", "--available"]),
            Markets => args.extend(["marketplace", "list"]),
            action => {
                let target = self.target.as_deref().unwrap_or("").trim();
                let (verb, market) = match action {
                    Install => ("install", false),
                    Enable => ("enable", false),
                    Disable => ("disable", false),
                    Update => ("update", false),
                    Uninstall => ("uninstall", false),
                    AddMarket => ("add", true),
                    UpdateMarket => ("update", true),
                    RemoveMarket => ("remove", true),
                    _ => unreachable!(),
                };
                if market {
                    args.push("marketplace");
                    if !(if action == AddMarket {
                        market_source(target)
                    } else {
                        name(target)
                    }) {
                        return Err("invalid_source".into());
                    }
                } else {
                    let (plugin, source) = target.split_once('@').ok_or("invalid_plugin")?;
                    if !name(plugin)
                        || !name(source)
                        || (matches!(source, "builtin" | "skills-dir")
                            && !matches!(action, Enable | Disable))
                    {
                        return Err("invalid_plugin".into());
                    }
                }
                args.extend([verb, target]);
                if action != UpdateMarket {
                    let scope = match self.scope {
                        Some(Scope::User) => "user",
                        Some(Scope::Local) if project => "local",
                        Some(Scope::Project) if project => "project",
                        _ => return Err("invalid_scope".into()),
                    };
                    args.extend(["--scope", scope]);
                }
                if action == Uninstall {
                    args.push("--keep-data");
                }
            }
        }
        // Never pass --yes or authorize a command a marketplace wants to run.
        args.push("--json");
        Ok(args)
    }
}

// The catalog can be several MiB. Drain both pipes even on overflow so
// the subprocess cannot deadlock while writing diagnostics.
fn pipe(
    mut reader: impl Read + Send + 'static,
    limit: usize,
) -> thread::JoinHandle<io::Result<Vec<u8>>> {
    thread::spawn(move || {
        let mut bytes = Vec::new();
        reader
            .by_ref()
            .take(limit as u64 + 1)
            .read_to_end(&mut bytes)?;
        io::copy(&mut reader, &mut io::sink())?;
        Ok(bytes)
    })
}

fn run(cmd: &mut Command, request: &Request, project: bool) -> Result<Value, String> {
    let catalog = request.action == Action::Catalog;
    let limit = if catalog {
        32 * 1024 * 1024
    } else {
        4 * 1024 * 1024
    };
    cmd.args(request.args(project)?)
        .env_remove("CLAUDECODE")
        .env("NO_COLOR", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let (job, mut child) = Job::spawn(cmd).map_err(|_| "start")?;
    let stdout = pipe(child.stdout.take().ok_or("start")?, limit);
    let stderr = pipe(child.stderr.take().ok_or("start")?, 8192);
    let started = Instant::now();
    let timeout = Duration::from_secs(if request.read_only() && !catalog {
        25
    } else {
        120
    });
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|_| "failed")? {
            break status;
        }
        if started.elapsed() > timeout {
            job.close();
            let _ = child.wait();
            return Err("timeout".into());
        }
        thread::sleep(Duration::from_millis(50));
    };
    job.close();
    let out = stdout.join().ok().and_then(Result::ok).ok_or("failed")?;
    let err = stderr.join().ok().and_then(Result::ok).unwrap_or_default();
    if out.len() > limit {
        return Err("too_large".into());
    }
    parse(&out, &err, status.success())
}

fn parse(out: &[u8], err: &[u8], success: bool) -> Result<Value, String> {
    // Marketplace operations can print progress before the final JSON line.
    let result = serde_json::from_slice::<Value>(out).ok().or_else(|| {
        out.rsplit(|b| *b == b'\n')
            .find(|line| line.starts_with(b"{"))
            .and_then(|line| serde_json::from_slice(line).ok())
    });
    if let Some(v) = result {
        if success && v["outcome"] != "failed" {
            return Ok(v);
        }
        if v.get("shownCommand").is_some() {
            return Err("command_required".into());
        }
        if let Some(msg) = v["message"].as_str() {
            return Err(msg.chars().take(500).collect());
        }
    }
    let error = String::from_utf8_lossy(err);
    if success || error.contains("unknown option") || error.contains("unknown command") {
        return Err("unsupported".into());
    }
    Err(error
        .lines()
        .find(|s| !s.trim().is_empty())
        .unwrap_or("failed")
        .chars()
        .take(500)
        .collect())
}

fn manifest(dir: &Path, file: &str) -> Option<Value> {
    let text = files::read(&dir.join(file)).ok()??;
    serde_json::from_str(&text).ok()
}

fn same_project(path: &str, cwd: &str) -> bool {
    let clean = |s: &str| {
        s.trim_end_matches(['/', '\\'])
            .replace('/', "\\")
            .to_lowercase()
    };
    !cwd.is_empty() && clean(path) == clean(cwd)
}

fn applicable(row: &Value, cwd: &str) -> bool {
    if let Some(path) = row["projectPath"].as_str() {
        return same_project(path, cwd);
    }
    !cwd.is_empty() || !matches!(row["scope"].as_str(), Some("local" | "project"))
}

fn installed(row: &Value, cwd: &str, hooks_only: bool) -> Option<Value> {
    let id = row["id"].as_str()?;
    let scope = row["scope"].as_str().unwrap_or("managed");
    if !applicable(row, cwd) {
        return None;
    }
    let mut description = row["summary"]
        .as_str()
        .or(row["description"].as_str())
        .map(str::to_owned);
    let mut is_mod = false;
    // Read metadata only. A mod declares a hooks module; never import its code.
    if let Some(dir) = row["readFromFolder"]
        .as_str()
        .or(row["installPath"].as_str())
        .and_then(|s| files::project_dir(s).ok())
    {
        if hooks_only {
            let metadata = manifest(&dir, ".claude-plugin/plugin.json");
            let sources = hook_sources(&dir, metadata.as_ref().and_then(|v| v.get("hooks")));
            if sources.is_empty() {
                return None;
            }
            return Some(
                json!({"id":id, "enabled":row["enabled"], "scope":scope, "sources":sources}),
            );
        }
        if description.is_none() {
            description = manifest(&dir, ".claude-plugin/plugin.json")
                .and_then(|p| p["description"].as_str().map(str::to_owned));
        }
        is_mod = manifest(&dir, "hooks/hooks.json")
            .is_some_and(|v| v["modules"].as_array().is_some_and(|m| !m.is_empty()));
    }
    if hooks_only {
        return None;
    }
    Some(json!({
        "id":id, "displayName":row["displayName"], "scope":scope,
        "version": row["version"], "enabled":row["enabled"], "isMod":is_mod,
        "updateVersion":row["updateVersion"],
        "description":description,
        "hasErrors": row["errors"].as_array().is_some_and(|errors| !errors.is_empty())
    }))
}

// Only inspect declarative files beneath the installed plugin. A mod's JS
// can register handlers dynamically, so show the module without loading it.
fn hook_sources(dir: &Path, extra: Option<&Value>) -> Vec<Value> {
    use std::path::Component;
    let mut sources = Vec::new();
    let mut add = |file: &str, data: &Value| {
        let hooks = data.get("hooks").filter(|v| v.is_object());
        let modules = data["modules"]
            .as_array()
            .map(|values| values.iter().filter_map(Value::as_str).collect::<Vec<_>>())
            .unwrap_or_default();
        if hooks.is_some() || !modules.is_empty() {
            sources.push(json!({"file":file,"hooks":hooks,"modules":modules}));
        }
    };
    let default = "hooks/hooks.json";
    if let Some(data) = manifest(dir, default) {
        add(default, &data)
    }
    if let Some(extra) = extra {
        for entry in extra
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(std::slice::from_ref(extra))
            .iter()
            .take(64)
        {
            if let Some(file) = entry.as_str() {
                let path = Path::new(file);
                if !path
                    .components()
                    .all(|p| matches!(p, Component::CurDir | Component::Normal(_)))
                    || dir.join(path) == dir.join(default)
                    || !file.ends_with(".json")
                {
                    continue;
                }
                if let Some(data) = manifest(dir, file) {
                    add(file, &data)
                }
            } else if entry.is_object() {
                add(".claude-plugin/plugin.json", entry)
            }
        }
    }
    sources
}

fn source_label(v: &Value) -> Option<&str> {
    v.as_str()
        .or(v["repo"].as_str())
        .or(v["url"].as_str())
        .or(v["path"].as_str())
        .map(|s| s.split(['?', '#']).next().unwrap_or(""))
        .filter(|s| !s.contains("://") || !s.contains('@'))
}

// marketplace list currently omits the declaration scope. Read only the
// names in the current project and user settings to preselect a safe scope.
// The CLI still owns the write, and we never call remove without a scope.
fn market_scopes(data: &mut Value, config: Option<&Path>, cwd: &str) {
    let Some(rows) = data.as_array_mut() else {
        return;
    };
    let project = (!cwd.is_empty()).then(|| Path::new(cwd));
    for (dir, file, scope) in [
        (project, ".claude/settings.local.json", "local"),
        (project, ".claude/settings.json", "project"),
        (config, "settings.json", "user"),
    ] {
        let Some(settings) = dir.and_then(|root| manifest(root, file)) else {
            continue;
        };
        let Some(markets) = settings["extraKnownMarketplaces"].as_object() else {
            continue;
        };
        for row in rows.iter_mut() {
            if row["scope"].is_null()
                && row["name"]
                    .as_str()
                    .is_some_and(|n| markets.contains_key(n))
            {
                row["scope"] = json!(scope);
            }
        }
    }
}

fn project_result(action: Action, data: Value, cwd: &str) -> Result<Value, String> {
    let rows = match action {
        Action::List | Action::HookSources | Action::Markets => data.as_array(),
        Action::Catalog => data["available"].as_array(),
        _ => return Ok(json!({"current":data["updateOutcome"] == "up_to_date"})),
    }
    .ok_or("unsupported")?;
    let result = rows
        .iter()
        .filter_map(|row| match action {
            Action::List | Action::HookSources => {
                installed(row, cwd, action == Action::HookSources)
            }
            Action::Catalog => Some(json!({
                "id": row["pluginId"].as_str()?,
                "description": row["description"],
                "version": row["version"],
                "source": source_label(&row["source"])
            })),
            Action::Markets => Some(json!({
                "name": row["name"].as_str()?,
                "source": source_label(row).or_else(|| source_label(&row["source"])),
                "scope": row["scope"]
            })),
            _ => unreachable!(),
        })
        .collect();
    Ok(Value::Array(result))
}

static WRITER: Mutex<()> = Mutex::new(());

#[tauri::command(async)]
pub fn plugin_request(app: AppHandle, cwd: String, request: Request) -> Result<Value, String> {
    let project = !cwd.is_empty();
    let dir = if project {
        files::project_dir(&cwd)?
    } else {
        let dir = app
            .path()
            .app_local_data_dir()
            .map_err(|_| "invalid_scope")?;
        std::fs::create_dir_all(&dir).map_err(|_| "invalid_scope")?;
        dir
    };
    if request.action == Action::Preview {
        return Ok(registry::preview(&files::config_dir()?, &cwd));
    }
    let _guard = if request.read_only() {
        None
    } else {
        Some(WRITER.try_lock().map_err(|_| "busy")?)
    };
    let mut cmd = Command::new(claude_path()?);
    let mut value = run(cmd.current_dir(dir), &request, project)?;
    if let (Action::List, Some(rows)) = (request.action, value.as_array_mut()) {
        for row in &mut *rows {
            if let Some(item) = row.as_object_mut() {
                item.remove("updateVersion");
            }
        }
        if let Ok(config) = files::config_dir() {
            registry::check_updates(rows, &config, &cwd);
        }
    }
    if request.action == Action::Markets {
        market_scopes(&mut value, files::config_dir().ok().as_deref(), &cwd);
    }
    project_result(request.action, value, &cwd)
}

#[cfg(test)]
mod tests;
