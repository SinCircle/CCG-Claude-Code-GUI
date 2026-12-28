//! Read-only hints from Claude Code's local manifests. No network, hooks or
//! plugin processes are started to paint a row or determine update availability.
use super::{applicable, files, json, manifest, name, Path, Value};
use semver::Version;
use std::{collections::HashMap, path::Component};

// The install registry doesn't describe effective enablement, managed policy or
// built-ins. Only use it to show names while the CLI resolves the real list.
pub(super) fn preview(config: &Path, cwd: &str) -> Value {
    let mut rows = Vec::new();
    if let Some(data) = manifest(config, "plugins/installed_plugins.json") {
        if let Some(plugins) = data["plugins"].as_object() {
            for (id, entries) in plugins {
                for entry in entries.as_array().into_iter().flatten() {
                    if !applicable(entry, cwd)
                        || (matches!(entry["scope"].as_str(), Some("project" | "local"))
                            && !entry["projectPath"].is_string())
                    {
                        continue;
                    }
                    rows.push(json!({"id":id, "scope":entry["scope"], "version":entry["version"]}));
                }
            }
        }
    }
    Value::Array(rows)
}

fn version(s: &str) -> Option<Version> {
    Version::parse(s.strip_prefix('v').unwrap_or(s)).ok()
}

// A relative source can override the marketplace entry's version. Never
// follow absolute paths or directory traversal supplied by a catalog.
fn published(root: &Path, entry: &Value) -> Option<String> {
    let source = &entry["source"];
    if let Some(relative) = source.as_str() {
        let path = Path::new(relative);
        if relative.is_empty()
            || !path
                .components()
                .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
        {
            return None;
        }
        let file = root.join(path).join(".claude-plugin/plugin.json");
        if let Some(text) = files::read(&file).ok()? {
            let data: Value = serde_json::from_str(&text).ok()?;
            if data["name"] != entry["name"] {
                return None;
            }
            if let Some(v) = data.get("version") {
                return Some(v.as_str()?.to_owned());
            }
        } else if entry["strict"] != false {
            return None;
        }
    } else if !source.is_object() || source["source"] == "command" {
        return None;
    }
    Some(entry["version"].as_str()?.to_owned())
}

pub(super) fn check_updates(rows: &mut [Value], config: &Path, cwd: &str) {
    let mut pending = HashMap::<&str, Vec<(&str, usize, Version)>>::new();
    for (index, row) in rows.iter().enumerate() {
        if !applicable(row, cwd)
            || !matches!(row["scope"].as_str(), Some("user" | "project" | "local"))
            || !row["enabled"].is_boolean()
            || row["readFromFolder"].is_string()
        {
            continue;
        }
        let Some((plugin, market)) = row["id"].as_str().and_then(|id| id.split_once('@')) else {
            continue;
        };
        if matches!(market, "builtin" | "skills-dir") || !name(plugin) || !name(market) {
            continue;
        }
        if let Some(current) = row["version"].as_str().and_then(version) {
            pending
                .entry(market)
                .or_default()
                .push((plugin, index, current));
        }
    }
    if pending.is_empty() {
        return;
    }
    let Some(markets) = manifest(config, "plugins/known_marketplaces.json") else {
        return;
    };
    let mut updates = Vec::new();
    for (market, plugins) in pending {
        let info = &markets[market];
        let Some(root) = info["installLocation"].as_str().map(Path::new) else {
            continue;
        };
        let Some(catalog) = manifest(root, ".claude-plugin/marketplace.json") else {
            continue;
        };
        if catalog["name"] != market {
            continue;
        }
        let Some(entries) = catalog["plugins"].as_array() else {
            continue;
        };
        for (plugin, index, current) in plugins {
            let mut matches = entries.iter().filter(|e| e["name"] == plugin);
            let Some(entry) = matches.next() else {
                continue;
            };
            if matches.next().is_some()
                || (info["source"]["source"] == "directory" && entry["source"].is_string())
            {
                continue;
            }
            let Some(target) = published(root, entry) else {
                continue;
            };
            if version(&target).is_some_and(|v| v.cmp_precedence(&current).is_gt()) {
                updates.push((index, target));
            }
        }
    }
    for (index, target) in updates {
        rows[index]["updateVersion"] = Value::String(target);
    }
}
