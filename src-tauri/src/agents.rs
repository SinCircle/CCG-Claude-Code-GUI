//! Read-only subagent transcripts. The frontend can supply IDs, never paths.
use crate::history::{self, checked_child as child, valid_workflow_run};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const MAX_LOG: u64 = 8 * 1024 * 1024;
const MAX_META: u64 = 64 * 1024;
const MAX_WORKFLOW_AGENTS: usize = 2048;
const MAX_ACTIONS: usize = 32;
const ACTION_TAIL: u64 = 64 * 1024;

#[derive(Deserialize)]
pub struct WorkerAction {
    id: String,
    tool: String,
    summary: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Agent {
    id: String,
    modified: u64,
    bytes: u64,
    tool_use_id: String,
    parent_agent_id: String,
    description: String,
    name: String,
    agent_type: String,
    model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    workflow_run_id: Option<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    workflow_phase: String,
    status: String,
}

#[derive(Serialize, Default)]
pub struct Transcript {
    events: Vec<Value>,
    truncated: bool,
}

fn valid_agent(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn denied() -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, "Invalid subagent history")
}

// Both listing and reading use exactly one catalog. Never search other
// runs by agent ID, even when only one matching transcript exists.
fn directory(root: &Path, session: &str, run_id: Option<&str>) -> io::Result<PathBuf> {
    if run_id.is_some_and(|id| !valid_workflow_run(id)) {
        return Err(denied());
    }
    let main = history::locate(root, session)?;
    let dir = child(&history::session_dir(&main)?, "subagents", true)?;
    match run_id {
        Some(run) => child(&child(&dir, "workflows", true)?, run, true),
        None => Ok(dir),
    }
}

fn metadata(dir: &Path, id: &str) -> Option<Value> {
    let file = child(dir, &format!("agent-{id}.meta.json"), false).ok()?;
    serde_json::from_reader(File::open(file).ok()?.take(MAX_META)).ok()
}

// Native progress may contain just the first 59 UTF-16 units of a command
// and a trailing ellipsis. Never use that summary as the display text.
fn matches_summary(value: &str, summary: &str) -> bool {
    let value = value.trim();
    value == summary
        || summary
            .strip_suffix('…')
            .is_some_and(|prefix| prefix.encode_utf16().count() == 59 && value.starts_with(prefix))
}

fn action_description(block: &Value, worker: &WorkerAction) -> Option<String> {
    if block["name"].as_str()? != worker.tool {
        return None;
    }
    let input = &block["input"];
    let summary = worker.summary.trim();
    let description = input["description"].as_str()?.trim().lines().next()?.trim();
    if description.is_empty() || summary.is_empty() {
        return None;
    }
    if let Some(command) = input["command"].as_str() {
        if !matches_summary(command, summary)
            || command.trim().lines().next()?.trim() == description
            || description == summary
        {
            return None;
        }
    } else if matches!(worker.tool.as_str(), "Bash" | "PowerShell" | "Monitor")
        || !["file_path", "pattern", "query", "url", "description"]
            .iter()
            .filter_map(|k| input[*k].as_str())
            .any(|value| matches_summary(value, summary))
    {
        return None;
    }
    Some(description.chars().take(180).collect())
}

fn latest_action(dir: &Path, session: &str, worker: &WorkerAction) -> Option<String> {
    if !valid_agent(&worker.id) || worker.tool.is_empty() || worker.summary.is_empty() {
        return None;
    }
    let path = child(dir, &format!("agent-{}.jsonl", worker.id), false).ok()?;
    let mut file = File::open(path).ok()?;
    let offset = file.metadata().ok()?.len().saturating_sub(ACTION_TAIL);
    file.seek(SeekFrom::Start(offset)).ok()?;
    let mut tail = Vec::new();
    file.take(ACTION_TAIL).read_to_end(&mut tail).ok()?;
    let mut lines = tail.split(|&b| b == b'\n');
    if offset > 0 {
        lines.next(); // The first record may be cut in the middle.
    }
    for line in lines.rev().filter(|line| !line.trim_ascii().is_empty()) {
        let row: Value = serde_json::from_slice(line).ok()?;
        if row["type"] != "assistant"
            || row["isMeta"] == true
            || row["isCompactSummary"] == true
            || row["agentId"].as_str()? != worker.id
            || row["sessionId"].as_str()? != session
        {
            continue;
        }
        if let Some(block) = row["message"]["content"]
            .as_array()
            .and_then(|blocks| blocks.iter().rev().find(|b| b["type"] == "tool_use"))
        {
            // The transcript can get ahead of the progress event. Never
            // fall back to an earlier matching call if the latest differs.
            return action_description(block, worker);
        }
    }
    None
}

fn actions(
    root: &Path,
    session: &str,
    run_id: &str,
    workers: &[WorkerAction],
) -> io::Result<HashMap<String, String>> {
    let dir = match directory(root, session, Some(run_id)) {
        Ok(dir) => dir,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(HashMap::new()),
        Err(e) => return Err(e),
    };
    Ok(workers
        .iter()
        .take(MAX_ACTIONS)
        .filter_map(|worker| {
            latest_action(&dir, session, worker).map(|label| (worker.id.clone(), label))
        })
        .collect())
}

fn list(root: &Path, session: &str, run_id: Option<&str>) -> io::Result<Vec<Agent>> {
    let dir = match directory(root, session, run_id) {
        Ok(dir) => dir,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let mut records = Vec::new();
    for entry in fs::read_dir(&dir)?.flatten() {
        if run_id.is_some() && records.len() >= MAX_WORKFLOW_AGENTS {
            break;
        }
        let file = entry.file_name();
        let Some(name) = file.to_str() else { continue };
        let Some(id) = name
            .strip_prefix("agent-")
            .and_then(|s| s.strip_suffix(".jsonl"))
            .filter(|s| valid_agent(s))
        else {
            continue;
        };
        let Ok(stat) = child(&dir, name, false).and_then(fs::metadata) else {
            continue;
        };
        let meta = metadata(&dir, id).unwrap_or_default();
        let field = |key: &str| meta[key].as_str().unwrap_or("").chars().take(320).collect();
        records.push(Agent {
            id: id.into(),
            modified: stat
                .modified()
                .unwrap_or(UNIX_EPOCH)
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
            bytes: stat.len(),
            tool_use_id: field("toolUseId"),
            parent_agent_id: field("parentAgentId"),
            description: field("description"),
            name: field("name"),
            agent_type: field("agentType"),
            model: field("model"),
            workflow_run_id: run_id.map(str::to_owned),
            workflow_phase: field("workflowPhase"),
            status: if meta["stoppedByUser"] == true || meta["interrupted"] == true {
                "stopped"
            } else if meta["failed"] == true || meta["isError"] == true || meta["is_error"] == true
            {
                "failed"
            } else {
                history::task_status(&meta).unwrap_or(if meta["finished"] == true {
                    "completed"
                } else {
                    "unknown"
                })
            }
            .to_owned(),
        });
    }
    records.sort_unstable_by_key(|a| std::cmp::Reverse(a.modified));
    Ok(records)
}

fn read(
    root: &Path,
    session: &str,
    id: &str,
    workflow_run_id: Option<&str>,
) -> io::Result<Transcript> {
    if !valid_agent(id) {
        return Err(denied());
    }
    let dir = directory(root, session, workflow_run_id)?;
    let path = child(&dir, &format!("agent-{id}.jsonl"), false)?;
    let mut file = File::open(path)?;
    let offset = file.metadata()?.len().saturating_sub(MAX_LOG);
    file.seek(SeekFrom::Start(offset))?;
    let mut reader = BufReader::new(file.take(MAX_LOG));
    let mut result = Transcript {
        truncated: offset > 0,
        ..Default::default()
    };
    if offset > 0 {
        reader.skip_until(b'\n')?;
    }
    let mut line = Vec::new();
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line)? == 0 {
            break;
        }
        let Ok(mut row) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        if !(row["type"] == "user" || row["type"] == "assistant")
            || row["isMeta"] == true
            || row["isCompactSummary"] == true
            || row["agentId"].as_str().is_some_and(|s| s != id)
            || row["sessionId"].as_str().is_some_and(|s| s != session)
        {
            continue;
        }
        if let Some(blocks) = row
            .pointer_mut("/message/content")
            .and_then(Value::as_array_mut)
        {
            blocks.retain(|b| {
                matches!(
                    b["type"].as_str(),
                    Some(
                        "text"
                            | "tool_use"
                            | "tool_result"
                            | "server_tool_use"
                            | "web_search_tool_result"
                    )
                )
            });
            if blocks.is_empty() {
                continue;
            }
        } else if !row["message"]["content"].is_string() {
            continue;
        }
        // Exclude request snapshots, thinking and toolUseResult metadata.
        if let Some(message) = row["message"].as_object_mut() {
            message.retain(|k, _| matches!(k.as_str(), "content" | "model" | "stop_reason" | "id"));
        }
        if let Some(object) = row.as_object_mut() {
            object.retain(|k, _| matches!(k.as_str(), "message" | "uuid" | "timestamp" | "type"));
        }
        result.events.push(row);
    }
    Ok(result)
}

#[tauri::command]
pub async fn workflow_actions(
    session_id: String,
    workflow_run_id: String,
    workers: Vec<WorkerAction>,
) -> Result<HashMap<String, String>, String> {
    let root = history::projects()?;
    tauri::async_runtime::spawn_blocking(move || {
        actions(&root, &session_id, &workflow_run_id, &workers)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_agents(
    session_id: String,
    workflow_run_id: Option<String>,
) -> Result<Vec<Agent>, String> {
    let root = history::projects()?;
    tauri::async_runtime::spawn_blocking(move || {
        list(&root, &session_id, workflow_run_id.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn read_agent(
    session_id: String,
    agent_id: String,
    workflow_run_id: Option<String>,
) -> Result<Transcript, String> {
    let root = history::projects()?;
    tauri::async_runtime::spawn_blocking(move || {
        read(&root, &session_id, &agent_id, workflow_run_id.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    const SESSION: &str = "10000000-0000-4000-8000-000000000000";

    #[test]
    fn rejects_paths_and_invalid_ids() {
        for id in ["", "../readme", "..\\x", "a/b", "agent:stream", "a.log"] {
            assert!(!valid_agent(id));
        }
        assert!(valid_agent("a0123def"));
        assert!(read(Path::new("."), SESSION, "../outside", None).is_err());
        assert!(list(Path::new("."), "../outside", None).is_err());
    }

    #[test]
    fn workflow_actions_validate_native_summaries_and_never_echo_commands() {
        let prefix = format!("echo 🦀{}", "a".repeat(52));
        let mut worker = WorkerAction {
            id: "abc".into(),
            tool: "Bash".into(),
            summary: format!("{prefix}…"),
        };
        let command = format!("{prefix}more");
        let mut block = serde_json::json!({"name":"Bash","input":{"command":command,"description":"Inspect changes"}});
        assert_eq!(
            action_description(&block, &worker).as_deref(),
            Some("Inspect changes")
        );
        worker.summary = "echo…".into();
        assert!(action_description(&block, &worker).is_none());
        worker.summary = command.clone();
        worker.tool = "PowerShell".into();
        assert!(action_description(&block, &worker).is_none());
        worker.tool = "Bash".into();
        block["input"]["description"] = Value::String(command);
        assert!(action_description(&block, &worker).is_none());
        block["input"]["description"] = Value::Null;
        assert!(action_description(&block, &worker).is_none());
    }

    #[test]
    fn workflow_agents_are_addressed_by_session_run_and_agent() {
        let root = std::env::temp_dir().join(format!(
            "ccg-workflow-agent-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let project = root.join("project");
        let dir = project.join(SESSION).join("subagents");
        let workflows = dir.join("workflows");
        let first = "wf_00000001-001";
        let second = "wf_00000002-002";
        let id = "a0000000000000001";
        let name = format!("agent-{id}.jsonl");
        let save = |run: &str, answer: &str| {
            let target = workflows.join(run);
            fs::create_dir_all(&target).unwrap();
            let row = |sid: &str, agent: &str, content: &str| {
                serde_json::json!({
                    "type":"assistant","sessionId":sid,"agentId":agent,"isSidechain":true,
                    "message":{"role":"assistant","content":content}
                })
            };
            fs::write(
                target.join(&name),
                format!(
                    "{}\n{}\n{}\n",
                    row("other-session", id, "hidden"),
                    row(SESSION, "foreign-agent", "hidden"),
                    row(SESSION, id, answer)
                ),
            )
            .unwrap();
            fs::write(
                target.join(format!("agent-{id}.meta.json")),
                r#"{"workflowPhase":"First","description":"Worker","prompt":"hidden"}"#,
            )
            .unwrap();
            fs::write(target.join("journal.jsonl"), r#"{"type":"started"}"#).unwrap();
        };
        save(first, "one");
        save("not-a-run", "hidden");
        fs::write(project.join(format!("{SESSION}.jsonl")), "").unwrap();
        assert!(list(&root, SESSION, None).unwrap().is_empty());
        assert!(list(&root, SESSION, Some(second)).unwrap().is_empty());
        for invalid in ["", "not-a-run", "wf_../other", "wf_..\\other"] {
            assert!(list(&root, SESSION, Some(invalid)).is_err());
            assert!(read(&root, SESSION, id, Some(invalid)).is_err());
        }
        let records = list(&root, SESSION, Some(first)).unwrap();
        assert_eq!(records.len(), 1);
        let encoded = serde_json::to_value(&records[0]).unwrap();
        assert_eq!(encoded["workflowRunId"], first);
        assert_eq!(encoded["workflowPhase"], "First");
        assert_eq!(encoded["description"], "Worker");
        assert!(!encoded.to_string().contains("hidden"));
        assert!(read(&root, SESSION, id, None).is_err());
        let unique = read(&root, SESSION, id, Some(first)).unwrap();
        assert_eq!(unique.events.len(), 1);
        assert_eq!(unique.events[0]["message"]["content"], "one");
        assert!(read(&root, SESSION, id, Some(second)).is_err());
        save(second, "two");
        for run in [first, second] {
            let agents = list(&root, SESSION, Some(run)).unwrap();
            assert_eq!(agents.len(), 1);
            assert_eq!(agents[0].workflow_run_id.as_deref(), Some(run));
        }
        assert!(list(&root, SESSION, None).unwrap().is_empty());
        assert!(read(&root, SESSION, id, None).is_err());
        let scoped = read(&root, SESSION, id, Some(second)).unwrap();
        assert_eq!(scoped.events.len(), 1);
        assert_eq!(scoped.events[0]["message"]["content"], "two");
        fs::write(
            dir.join(&name),
            r#"{"type":"user","message":{"content":"direct"}}"#,
        )
        .unwrap();
        let direct = list(&root, SESSION, None).unwrap();
        assert_eq!(direct.len(), 1);
        assert_eq!(direct[0].workflow_run_id, None);
        assert!(read(&root, SESSION, id, Some("wf_missing")).is_err());
        assert_eq!(
            read(&root, SESSION, id, None).unwrap().events[0]["message"]["content"],
            "direct"
        );
        assert_eq!(
            read(&root, SESSION, id, Some(first)).unwrap().events[0]["message"]["content"],
            "one"
        );
        let worker = WorkerAction {
            id: id.into(),
            tool: "Bash".into(),
            summary: "git status".into(),
        };
        let labels = |run| actions(&root, SESSION, run, std::slice::from_ref(&worker)).unwrap();
        let call = |command: &str| {
            serde_json::json!({
                "type":"assistant", "sessionId": SESSION, "agentId":id,
                "message":{"content":[{"type":"tool_use","name":"Bash","input":{
                    "command": command, "description": "Check changes"
                }}]}
            })
        };
        let log = workflows.join(first).join(&name);
        let current = call("git status");
        let padding = "x".repeat(ACTION_TAIL as usize);
        fs::write(&log, format!("{padding}\n{current}\n")).unwrap();
        assert_eq!(
            labels(first),
            HashMap::from([(id.into(), "Check changes".into())])
        );
        assert!(labels(second).is_empty());
        fs::write(&log, format!("{current}\n{}\n", call("git diff"))).unwrap();
        assert!(labels(first).is_empty());
        fs::write(&log, format!("{current}\n{padding}\n")).unwrap();
        assert!(labels(first).is_empty());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn scopes_agent_metadata_and_messages() {
        let root = std::env::temp_dir().join(format!(
            "ccg-agent-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let project = root.join("demo");
        let dir = project.join(SESSION).join("subagents");
        fs::create_dir_all(&dir).unwrap();
        fs::write(project.join(format!("{SESSION}.jsonl")), "").unwrap();
        fs::write(
            dir.join("agent-abc.meta.json"),
            r#"{"agentType":"Explore","toolUseId":"call","finished":true}"#,
        )
        .unwrap();
        fs::write(dir.join("agent-abc.jsonl"), concat!(
            "{\"type\":\"api-request\",\"text\":\"hidden\"}\n",
            "{\"type\":\"user\",\"agentId\":\"abc\",\"message\":{\"content\":\"prompt\"}}\n",
            "{\"type\":\"user\",\"agentId\":\"other\",\"message\":{\"content\":\"hidden\"}}\n",
            "{\"type\":\"assistant\",\"requestRef\":\"hidden\",\"message\":{\"content\":[{\"type\":\"thinking\",\"thinking\":\"hidden\"},{\"type\":\"text\",\"text\":\"ok\"}]}}\n",
        )).unwrap();
        fs::write(dir.join("elsewhere.jsonl"), "{}").unwrap();
        let agents = list(&root, SESSION, None).unwrap();
        assert_eq!(agents.len(), 1);
        assert_eq!(agents[0].tool_use_id, "call");
        assert_eq!(agents[0].status, "completed");
        for status in ["error", "killed", "paused", "aborted", "done"] {
            fs::write(
                dir.join("agent-abc.meta.json"),
                serde_json::json!({"status": status, "finished": true}).to_string(),
            )
            .unwrap();
            let agents = list(&root, SESSION, None).unwrap();
            assert_eq!(agents[0].status, status);
        }
        let transcript = read(&root, SESSION, "abc", None).unwrap();
        assert_eq!(transcript.events.len(), 2);
        assert!(!serde_json::to_string(&transcript.events)
            .unwrap()
            .contains("hidden"));
        for name in ["agent-abc.meta.json", "agent-abc.jsonl", "elsewhere.jsonl"] {
            fs::remove_file(dir.join(name)).unwrap();
        }
        fs::remove_file(project.join(format!("{SESSION}.jsonl"))).unwrap();
        fs::remove_dir(dir).unwrap();
        fs::remove_dir(project.join(SESSION)).unwrap();
        fs::remove_dir(project).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
