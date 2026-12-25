//! Read only the selected branch's native Workflow receipts. A run can be
//! running, missing, partially written, or copied from a different session.
use super::{checked_child, session_dir};
use serde_json::{json, Value};
use std::{fs::File, io::Read, path::Path};

const MAX_RUNS: usize = 32;
const MAX_FILE: u64 = 2 * 1024 * 1024;
const MAX_TOTAL: u64 = 8 * 1024 * 1024;
const MAX_PHASES: usize = 128;
const MAX_PROGRESS: usize = 512;

pub(crate) fn valid_run_id(id: &str) -> bool {
    id.strip_prefix("wf_").is_some_and(|suffix| {
        !suffix.is_empty()
            && suffix.len() <= 96
            && suffix
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    })
}

fn text(from: &Value, to: &mut Value, field: &str, limit: usize) {
    if let Some(s) = from[field].as_str() {
        to[field] = s.chars().take(limit).collect::<String>().into();
    }
}

fn numbers(from: &Value, to: &mut Value, keys: &[&str]) {
    for &key in keys {
        if let Some(n) = from[key].as_u64() {
            to[key] = n.into();
        }
    }
}

// Keep the task link and outcome for replay. Some agent receipts only
// have an agentId. Never forward the raw tool payload or error message.
pub(super) fn receipt(result: &Value) -> Option<Value> {
    let task = result["taskId"]
        .as_str()
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let mut out = json!({});
    // Detached shells use a different link from Monitor and Workflow.
    if let Some(id) = result["backgroundTaskId"]
        .as_str()
        .map(str::trim)
        .filter(|id| {
            !id.is_empty()
                && id.len() <= 128
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        })
    {
        out["backgroundTaskId"] = id.into();
    }
    if let Some(id) = task {
        out["taskId"] = id.into();
    } else if !result["agentId"].is_string() {
        return out.get("backgroundTaskId").is_some().then_some(out);
    }
    if task.is_some() && result["taskType"] == "local_workflow" {
        out["taskType"] = "local_workflow".into();
        if let Some(id) = result["runId"].as_str().filter(|id| valid_run_id(id)) {
            out["runId"] = id.into();
        }
        text(result, &mut out, "workflowName", 160);
        text(result, &mut out, "summary", 1024);
        text(result, &mut out, "status", 32);
    } else if let Some(status) = super::task_status(result) {
        out["status"] = status.into();
    }
    for key in [
        "stoppedByUser",
        "interrupted",
        "isAsync",
        "isError",
        "is_error",
        "success",
    ] {
        if let Some(flag) = result[key].as_bool() {
            out[key] = flag.into();
        }
    }
    if result["error"].as_str().is_some_and(|s| !s.is_empty()) {
        out["is_error"] = true.into();
    }
    (!out.as_object()?.is_empty()).then_some(out)
}

fn phase(source: &Value) -> Option<Value> {
    source["title"].as_str()?;
    let mut out = json!({});
    text(source, &mut out, "title", 160);
    text(source, &mut out, "detail", 320);
    Some(out)
}

fn progress(source: &Value) -> Option<Value> {
    let index = source["index"].as_u64()?;
    match source["type"].as_str()? {
        "workflow_phase" => {
            let mut out = phase(source)?;
            out["type"] = "workflow_phase".into();
            out["index"] = index.into();
            Some(out)
        }
        "workflow_agent" => {
            let mut out = json!({ "type": "workflow_agent", "index": index });
            for field in [
                "agentId",
                "label",
                "model",
                "phaseTitle",
                "state",
                "lastToolName",
            ] {
                text(source, &mut out, field, 160);
            }
            numbers(
                source,
                &mut out,
                &[
                    "phaseIndex",
                    "startedAt",
                    "queuedAt",
                    "lastProgressAt",
                    "attempt",
                    "durationMs",
                    "tokens",
                    "toolCalls",
                ],
            );
            for field in ["cached", "skipped"] {
                if let Some(flag) = source[field].as_bool() {
                    out[field] = flag.into();
                }
            }
            Some(out)
        }
        _ => None,
    }
}

fn enrich(dir: &Path, session: &str, receipt: &mut Value, remaining: &mut u64) -> Option<()> {
    let id = receipt["runId"].as_str().filter(|id| valid_run_id(id))?;
    let path = checked_child(dir, &format!("{id}.json"), false).ok()?;
    let file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len > MAX_FILE || len > *remaining {
        return None;
    }
    *remaining -= len;
    let mut buf = Vec::with_capacity(len as usize);
    file.take(len + 1).read_to_end(&mut buf).ok()?;
    if buf.len() as u64 != len {
        return None;
    }
    let state: Value = serde_json::from_slice(&buf).ok()?;
    if state["runId"] != id
        || state["taskId"] != receipt["taskId"]
        || state.get("sessionId").is_some_and(|v| v != session)
    {
        return None;
    }
    // Never attach scripts, transcript paths, logs, prompts, tool payloads
    // or arbitrary model output from this separate archive to the webview.
    // Preserve the launch mode when replacing it with the final outcome.
    if receipt["status"] == "async_launched" {
        receipt["isAsync"] = true.into();
    }
    text(&state, receipt, "status", 32);
    text(&state, receipt, "summary", 1024);
    text(&state, receipt, "workflowName", 160);
    text(&state, receipt, "defaultModel", 160);
    numbers(
        &state,
        receipt,
        &[
            "startTime",
            "durationMs",
            "agentCount",
            "totalTokens",
            "totalToolCalls",
        ],
    );
    if let Some(phases) = state["phases"].as_array() {
        receipt["phases"] =
            Value::Array(phases.iter().take(MAX_PHASES).filter_map(phase).collect());
    }
    if let Some(steps) = state["workflowProgress"].as_array() {
        receipt["workflowProgress"] = Value::Array(
            steps
                .iter()
                .take(MAX_PROGRESS)
                .filter_map(progress)
                .collect(),
        );
    }
    Some(())
}

pub(super) fn restore(main: &Path, rows: &mut [Value]) {
    let Some(session) = main.file_stem().and_then(|s| s.to_str()) else {
        return;
    };
    let mut workflows = rows
        .iter_mut()
        .rev()
        .filter(|row| {
            row["type"] == "user"
                && row["tool_use_result"]["taskType"] == "local_workflow"
                && row["tool_use_result"]["runId"].is_string()
                && row.get("sessionId").is_none_or(|id| id == session)
        })
        .peekable();
    if workflows.peek().is_none() {
        return;
    }
    let Ok(dir) = session_dir(main).and_then(|base| checked_child(&base, "workflows", true)) else {
        return;
    };
    let mut remaining = MAX_TOTAL;
    for row in workflows.take(MAX_RUNS) {
        let _ = enrich(&dir, session, &mut row["tool_use_result"], &mut remaining);
    }
}
