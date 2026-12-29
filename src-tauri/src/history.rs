//! Claude Code transcripts. Only explicit recycle commands can move a transcript.
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::env;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::time::{Instant, UNIX_EPOCH};

mod recycle;
pub mod review;
pub mod search;
pub mod usage;
mod workflow;
pub(crate) use recycle::recycle_files;
pub(crate) use workflow::valid_run_id as valid_workflow_run;

// An unrecognized status is distinct from an omitted one. Never pass
// arbitrary metadata from a transcript to the webview as a status.
pub(crate) fn task_status(value: &Value) -> Option<&str> {
    let status = value["status"].as_str()?;
    Some(match status {
        "async_launched" | "running" | "paused" | "done" | "completed" | "error" | "failed"
        | "stopped" | "killed" | "cancelled" | "canceled" | "interrupted" | "aborted" => status,
        _ => "unknown",
    })
}

#[derive(Debug, Serialize)]
pub struct Launch {
    mode: &'static str,
    cwd: String,
    id: Option<String>,
}

impl Launch {
    // A first-run update can precede the initial navigation. Forward only
    // that parsed destination, including relative paths resolved at startup.
    pub(crate) fn into_args(self) -> Vec<String> {
        if self.mode == "global" {
            return vec!["--global".into()];
        }
        let mut args = vec!["--cwd".into(), self.cwd];
        match self.mode {
            "continue" => args.push("--continue".into()),
            "resume" => {
                args.push("--resume".into());
                args.extend(self.id);
            }
            _ => {}
        }
        args
    }
}

#[tauri::command]
pub fn launch_args() -> Launch {
    let mut args = env::args_os()
        .skip(1)
        .map(|s| s.to_string_lossy().into_owned())
        .peekable();
    if args.peek().is_none() && crate::launch::from_shell() {
        return parse_args(std::iter::once("--new".to_owned()));
    }
    parse_args(args)
}

fn parse_args(args: impl Iterator<Item = String>) -> Launch {
    parse_at(args, &env::current_dir().unwrap_or_default())
}

// The single-instance callback supplies argv[0] and the *second* process's
// working directory. An Explorer double-click should only focus the window.
pub(crate) fn forwarded(args: Vec<String>, cwd: &str) -> Option<Launch> {
    let mut args = args.into_iter().skip(1).peekable();
    let first = args.peek()?;
    let base = Path::new(cwd);
    if !base.is_absolute() && first != "--global" {
        return None;
    }
    Some(parse_at(args, base))
}

fn parse_at(args: impl Iterator<Item = String>, base: &Path) -> Launch {
    let mut result = Launch {
        mode: "global",
        cwd: base.to_string_lossy().into_owned(),
        id: None,
    };
    let mut args = args.peekable();
    while let Some(a) = args.next() {
        match a.as_str() {
            "--global" => {
                result.mode = "global";
                result.id = None;
                break;
            }
            "-c" | "--continue" => {
                result.mode = "continue";
                result.id = None;
            }
            "-r" | "--resume" => {
                result.mode = "resume";
                result.id = args.next_if(|s| !s.starts_with('-'));
            }
            "--cwd" => {
                if let Some(path) = args.next() {
                    result.cwd = base.join(path).to_string_lossy().into_owned();
                    if result.mode == "global" {
                        result.mode = "new";
                    }
                }
            }
            "--new" => {
                result.mode = "new";
                result.id = None;
            }
            arg if !arg.starts_with('-') => {
                result.cwd = base.join(a).to_string_lossy().into_owned();
                if result.mode == "global" {
                    result.mode = "new";
                }
            }
            _ => {}
        }
    }
    // Explorer's background verb passes "%V\." to protect a drive root's
    // trailing backslash from the closing quote in Windows command parsing.
    if let Ok(abs) = std::path::absolute(&result.cwd) {
        result.cwd = abs.to_string_lossy().into_owned();
    }
    result
}

#[derive(Debug, Serialize, Default)]
pub struct Session {
    id: String,
    cwd: String,
    title: String,
    named: bool,
    updated: u64,
    entrypoint: String,
    branch: String,
}

pub(crate) fn projects() -> Result<PathBuf, String> {
    let dir = env::var_os("CLAUDE_CONFIG_DIR")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            env::var_os("USERPROFILE")
                .or_else(|| env::var_os("HOME"))
                .map(|s| PathBuf::from(s).join(".claude"))
        })
        .ok_or("Claude Code configuration directory unavailable")?;
    Ok(dir.join("projects"))
}

fn is_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == b'-',
            _ => c.is_ascii_hexdigit(),
        })
}

// Descend one level at a time from a canonical directory. Transcript metadata
// can contain arbitrary absolute paths: never follow them, links or junctions.
pub(crate) fn checked_child(dir: &Path, name: &str, directory: bool) -> io::Result<PathBuf> {
    use std::os::windows::fs::MetadataExt;
    const REPARSE_POINT: u32 = 0x400;
    let denied = || io::Error::new(io::ErrorKind::PermissionDenied, "Invalid history path");
    if matches!(name, "" | "." | "..") || name.contains(['/', '\\', ':']) {
        return Err(denied());
    }
    let path = dir.join(name);
    let meta = path.symlink_metadata()?;
    if meta.file_attributes() & REPARSE_POINT != 0
        || (directory && !meta.is_dir())
        || (!directory && !meta.is_file())
    {
        return Err(denied());
    }
    let real = path.canonicalize()?;
    if real.parent() != Some(dir) {
        return Err(denied());
    }
    Ok(real)
}

pub(crate) fn session_dir(main: &Path) -> io::Result<PathBuf> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidInput, "Invalid Claude session");
    let session = main
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| is_id(s))
        .ok_or_else(invalid)?;
    let project = main.parent().ok_or_else(invalid)?;
    let root = project.parent().ok_or_else(invalid)?.canonicalize()?;
    let name = project
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(invalid)?;
    let project = checked_child(&root, name, true)?;
    checked_child(&project, session, true)
}

// Only direct children are sessions. Nested <uuid>/subagents/agent-*.jsonl
// files belong to the parent conversation and must not be listed separately.
fn project_dirs(root: &Path) -> io::Result<Vec<PathBuf>> {
    let items = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e),
    };
    Ok(items
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .map(|e| e.path())
        .collect())
}

fn cwd_key(s: &str) -> String {
    s.trim_end_matches(['/', '\\'])
        .replace('\\', "/")
        .trim_start_matches("//?/")
        .to_lowercase()
}

fn title_line(s: &str) -> String {
    let s = s.trim();
    let s = s
        .strip_prefix("<command-message>")
        .and_then(|v| v.split_once("</command-message>"))
        .map(|(_, command)| command.trim_start())
        .filter(|command| command.starts_with("<command-name>"))
        .unwrap_or(s);
    let s = if let Some(cmd) = s.strip_prefix("<command-name>") {
        cmd.split("</command-name>").next().unwrap_or("").trim()
    } else {
        s
    };
    if [
        "<local-command-",
        "<system-reminder>",
        "<task-notification>",
        "<ide_",
        "[Request interrupted",
    ]
    .iter()
    .any(|start| s.starts_with(start))
    {
        return String::new();
    }
    let first = s.lines().next().unwrap_or("").trim();
    let mut chars = first.chars();
    let mut title: String = chars.by_ref().take(140).collect();
    if chars.next().is_some() {
        title.push('…');
    }
    title
}

fn prompt(v: &Value) -> String {
    match v.pointer("/message/content") {
        Some(Value::String(s)) => title_line(s),
        Some(Value::Array(blocks)) => blocks
            .iter()
            .filter(|b| b["type"] == "text")
            .filter_map(|b| b["text"].as_str())
            .map(title_line)
            .find(|s| !s.is_empty())
            .unwrap_or_default(),
        _ => String::new(),
    }
}

// Claude appends titles, prompt summaries and mode changes at the tail. Read
// bounded windows even for very large histories. A prompt with pasted images
// may itself exceed the head window, in which case parse just its first line.
const HEAD: usize = 16 * 1024;
const TAIL: usize = 96 * 1024;
const MAX_LINE: u64 = 64 * 1024 * 1024;

// --resume appends bookkeeping (e.g. tools-used and api-request-route) even
// when the user only reads a chat. Only a transcript message advances it.
// Deserialize the envelope, never the tool output or attachments inside it.
#[derive(Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Activity<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    timestamp: &'a str,
    is_sidechain: bool,
    is_meta: bool,
    is_synthetic: bool,
    is_compact_summary: bool,
}

fn last_message_time(bytes: &[u8]) -> Option<u64> {
    use time::{format_description::well_known::Rfc3339, OffsetDateTime};
    bytes
        .rsplit(|&b| b == b'\n')
        .filter(|line| !line.is_empty())
        .find_map(|line| {
            let row: Activity<'_> = serde_json::from_slice(line).ok()?;
            if !matches!(row.kind, "user" | "assistant")
                || row.is_sidechain
                || row.is_meta
                || row.is_synthetic
                || row.is_compact_summary
            {
                return None;
            }
            let at = OffsetDateTime::parse(row.timestamp, &Rfc3339).ok()?;
            u64::try_from(at.unix_timestamp_nanos() / 1_000_000).ok()
        })
}

#[derive(Default)]
struct Meta {
    session: Session,
    custom: String,
    ai: String,
    last: String,
    has_user: bool,
}

impl Meta {
    fn accept(&mut self, v: &Value) {
        if v["isSidechain"] == true {
            return;
        }
        let kind = v["type"].as_str().unwrap_or("");
        match kind {
            "custom-title" | "ai-title" | "last-prompt" => {
                if v["sessionId"]
                    .as_str()
                    .is_some_and(|s| s != self.session.id)
                {
                    return;
                }
                match kind {
                    "custom-title" => {
                        self.custom = title_line(v["customTitle"].as_str().unwrap_or(""))
                    }
                    "ai-title" => self.ai = title_line(v["aiTitle"].as_str().unwrap_or("")),
                    _ => self.last = title_line(v["lastPrompt"].as_str().unwrap_or("")),
                }
            }
            "user" | "assistant" => {
                for (target, key) in [
                    (&mut self.session.cwd, "cwd"),
                    (&mut self.session.entrypoint, "entrypoint"),
                    (&mut self.session.branch, "gitBranch"),
                ] {
                    if target.is_empty() {
                        if let Some(s) = v[key].as_str() {
                            *target = s.into();
                        }
                    }
                }
                if kind == "user"
                    && v["isMeta"] != true
                    && v["isSynthetic"] != true
                    && v["isCompactSummary"] != true
                    && !v["message"]["content"]
                        .as_array()
                        .is_some_and(|a| a.iter().any(|b| b["type"] == "tool_result"))
                {
                    self.has_user = true;
                    if self.session.title.is_empty() {
                        self.session.title = prompt(v);
                    }
                }
            }
            _ => {}
        }
    }

    fn finish(mut self) -> Option<Session> {
        if self.session.cwd.is_empty() || !self.has_user {
            return None;
        }
        self.session.named = !self.custom.is_empty() || !self.ai.is_empty();
        for title in [
            self.custom,
            self.ai,
            std::mem::take(&mut self.session.title),
            self.last,
        ] {
            if !title.is_empty() {
                self.session.title = title;
                break;
            }
        }
        if self.session.title.is_empty() {
            self.session.title = self.session.id[..8].into();
        }
        Some(self.session)
    }
}

fn summary(path: &Path, id: &str, buf: &mut Vec<u8>) -> io::Result<Option<Session>> {
    let mut file = File::open(path)?;
    let stat = file.metadata()?;
    let len = stat.len();
    let updated = stat
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|t| t.as_millis() as u64)
        .unwrap_or(0);
    let mut m = Meta {
        session: Session {
            id: id.into(),
            updated,
            ..Session::default()
        },
        ..Meta::default()
    };
    buf.clear();
    std::io::Read::by_ref(&mut file)
        .take(HEAD as u64)
        .read_to_end(buf)?;
    let mut offset = 0;
    for line in buf.split_inclusive(|&b| b == b'\n') {
        if !line.ends_with(b"\n") && len > buf.len() as u64 {
            break;
        }
        offset += line.len();
        if let Ok(v) = serde_json::from_slice::<Value>(line) {
            m.accept(&v);
        }
    }
    let mut activity = last_message_time(&buf[..offset]);
    if !m.has_user || m.session.cwd.is_empty() {
        file.seek(SeekFrom::Start(offset as u64))?;
        let mut reader = BufReader::new(&mut file).take(MAX_LINE);
        loop {
            buf.clear();
            if reader.read_until(b'\n', buf)? == 0 {
                break;
            }
            if let Ok(v) = serde_json::from_slice::<Value>(buf) {
                m.accept(&v);
            }
            if m.has_user && !m.session.cwd.is_empty() {
                break;
            }
        }
    }
    if len > offset as u64 {
        let mut start = len.saturating_sub(TAIL as u64).max(offset as u64);
        file.seek(SeekFrom::Start(start))?;
        buf.clear();
        std::io::Read::by_ref(&mut file)
            .take(TAIL as u64)
            .read_to_end(buf)?;
        for line in buf.split(|&b| b == b'\n') {
            // Avoid decoding tool outputs, API request records and base64 attachments.
            if line.len() > 16384 {
                continue;
            }
            let Ok(text) = std::str::from_utf8(line) else {
                continue;
            };
            if !text.contains("\"aiTitle\"")
                && !text.contains("\"customTitle\"")
                && !text.contains("\"lastPrompt\"")
            {
                continue;
            }
            if let Ok(v) = serde_json::from_str::<Value>(text) {
                m.accept(&v);
            }
        }
        // A long response or a block of metadata can span the entire tail.
        // Only then extend the read backwards, retaining a bounded scan.
        loop {
            if let Some(at) = last_message_time(buf) {
                activity = Some(at);
                break;
            }
            if start == offset as u64 || len - start >= MAX_LINE {
                break;
            }
            let size = ((len - start) * 2).min(MAX_LINE).min(len - offset as u64);
            let extra = (start - (len - size)) as usize;
            start -= extra as u64;
            file.seek(SeekFrom::Start(start))?;
            buf.resize(buf.len() + extra, 0);
            buf.rotate_right(extra);
            file.read_exact(&mut buf[..extra])?;
        }
    }
    if let Some(at) = activity {
        m.session.updated = at;
    }
    Ok(m.finish())
}

fn sessions(root: &Path, cwd: Option<&str>) -> io::Result<Vec<Session>> {
    let target = cwd.filter(|s| !s.is_empty()).map(cwd_key);
    let mut result = Vec::new();
    let mut buf = Vec::with_capacity(TAIL);
    for dir in project_dirs(root)? {
        let Ok(files) = fs::read_dir(dir) else {
            continue;
        };
        for e in files.flatten() {
            let name = e.file_name();
            let Some(id) = name
                .to_str()
                .and_then(|name| name.strip_suffix(".jsonl"))
                .filter(|id| is_id(id))
            else {
                continue;
            };
            if !e.file_type().is_ok_and(|t| t.is_file()) {
                continue;
            }
            if let Ok(Some(s)) = summary(&e.path(), id, &mut buf) {
                if target.as_ref().is_none_or(|t| cwd_key(&s.cwd) == *t) {
                    result.push(s);
                }
            }
        }
    }
    result.sort_unstable_by(|a, b| b.updated.cmp(&a.updated).then_with(|| a.id.cmp(&b.id)));
    let mut seen = HashSet::new();
    result.retain(|s| seen.insert(s.id.clone()));
    Ok(result)
}

async fn blocking<T: Send + 'static>(
    job: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_sessions(cwd: Option<String>) -> Result<Vec<Session>, String> {
    let root = projects()?;
    blocking(move || sessions(&root, cwd.as_deref())).await
}

// A user or the CLI may have supplied a title while automatic naming ran.
// Check only the relevant transcript, without rebuilding the sidebar.
#[tauri::command]
pub async fn assigned_title(id: String) -> Result<Option<String>, String> {
    let root = projects()?;
    blocking(move || {
        let path = locate(&root, &id)?;
        Ok(summary(&path, &id, &mut Vec::new())?
            .filter(|s| s.named)
            .map(|s| s.title))
    })
    .await
}

pub(crate) fn locate(root: &Path, id: &str) -> io::Result<PathBuf> {
    if !is_id(id) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid Claude session ID",
        ));
    }
    let filename = format!("{id}.jsonl");
    let mut latest = None;
    for dir in project_dirs(root)? {
        let path = dir.join(&filename);
        if let Ok(m) = path.symlink_metadata() {
            let t = m.modified().unwrap_or(UNIX_EPOCH);
            if m.is_file() && latest.as_ref().is_none_or(|(_, last)| t > *last) {
                latest = Some((path, t));
            }
        }
    }
    latest
        .map(|(path, _)| path)
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "Claude session not found"))
}

// A manual compact can refer to a command UUID that never made it to disk.
// The kept suffix still links to the earlier conversation. Its anchor is
// the new summary, so only use the old messages to walk backwards.
fn compact_tail(v: &Value, by_id: &HashMap<&str, usize>) -> Option<usize> {
    let meta = v
        .get("compactMetadata")
        .or_else(|| v.get("compact_metadata"))?;
    let resolve = |id: &Value| by_id.get(id.as_str()?).copied();
    let messages = meta
        .get("preservedMessages")
        .or_else(|| meta.get("preserved_messages"));
    if let Some(ids) = messages.and_then(|m| m["uuids"].as_array()) {
        if let Some(tail) = ids.iter().rev().find_map(resolve) {
            return Some(tail);
        }
    }
    let segment = meta
        .get("preservedSegment")
        .or_else(|| meta.get("preserved_segment"))?;
    resolve(&segment["tailUuid"]).or_else(|| resolve(&segment["tail_uuid"]))
}

// Local commands can also log raw invocations and internal metadata. Only
// replay the same stdout/stderr envelopes that the UI accepts from the CLI.
fn command_output(row: &Value) -> bool {
    row["type"] == "system"
        && row["subtype"] == "local_command"
        && row["isMeta"] != true
        && row["content"].as_str().is_some_and(|s| {
            let s = s.trim();
            (s.starts_with("<local-command-stdout>") && s.ends_with("</local-command-stdout>"))
                || (s.starts_with("<local-command-stderr>")
                    && s.ends_with("</local-command-stderr>"))
        })
}

// A replay uses the latest leaf, not every row in the append-only file. Rewind
// creates sibling branches. Parallel tool results are also siblings (each
// references its own tool call), so following parentUuid alone loses results.
fn active_branch(rows: &[Value]) -> HashSet<usize> {
    // Older logs without parent fields were linear.
    if !rows.iter().any(|v| v["parentUuid"].is_string()) {
        return (0..rows.len()).collect();
    }
    // Resolve against the prefix. A message copied after a boundary may
    // reuse its UUID, and following that later copy here would form a cycle.
    let mut by_id = HashMap::with_capacity(rows.len());
    let mut parents = Vec::with_capacity(rows.len());
    let mut cursor = None;
    let mut previous = None;
    for (i, v) in rows.iter().enumerate() {
        let resolve = |id: &Value| by_id.get(id.as_str()?).copied();
        let mut parent = resolve(&v["parentUuid"]).or_else(|| resolve(&v["logicalParentUuid"]));
        if v["subtype"] == "compact_boundary" {
            parent = parent.or_else(|| compact_tail(v, &by_id)).or(previous);
            previous = Some(i);
        } else if v["type"] == "last-prompt" && v["rewound"] == true {
            // A full compact may have no preserved segment. A rewind to
            // the beginning explicitly clears the fallback in that case.
            previous = resolve(&v["leafUuid"]);
        } else if v["type"] == "assistant" || v["type"] == "user" {
            if v["isCompactSummary"] == true && parent.is_none() {
                parent = previous;
            }
            cursor = Some(i);
            previous = cursor;
        } else if v["type"] == "active_goal" || command_output(v) {
            // A final check or command receipt can follow other records.
            // Only extend the current branch, never switch to a stale one.
            let mut ancestor = parent;
            while let Some(j) = ancestor {
                if Some(j) == cursor {
                    cursor = Some(i);
                    previous = cursor;
                    break;
                }
                if Some(j) < cursor {
                    break;
                }
                ancestor = parents[j];
            }
        }
        parents.push(parent);
        if let Some(id) = v["uuid"].as_str() {
            by_id.insert(id, i);
        }
    }
    let mut selected = HashSet::new();
    while let Some(i) = cursor {
        selected.insert(i);
        cursor = parents[i];
    }
    let messages: HashSet<_> = selected
        .iter()
        .filter_map(|&i| rows[i]["message"]["id"].as_str())
        .collect();
    let mut tools = HashSet::new();
    for (i, v) in rows.iter().enumerate() {
        if v["type"] != "assistant" {
            continue;
        }
        if v["message"]["id"]
            .as_str()
            .is_some_and(|id| messages.contains(id))
        {
            selected.insert(i);
        }
        if !selected.contains(&i) {
            continue;
        }
        if let Some(blocks) = v["message"]["content"].as_array() {
            for block in blocks {
                if block["type"] == "tool_use" {
                    if let Some(id) = block["id"].as_str() {
                        tools.insert(id);
                    }
                }
            }
        }
    }
    for (i, v) in rows.iter().enumerate() {
        if v["type"] == "user"
            && v["message"]["content"].as_array().is_some_and(|blocks| {
                blocks.iter().any(|b| {
                    b["tool_use_id"]
                        .as_str()
                        .is_some_and(|id| tools.contains(id))
                })
            })
        {
            selected.insert(i);
        }
    }
    selected
}

fn limit_tool(v: &mut Value) {
    const LIMIT: usize = 256 * 1024;
    match v {
        Value::String(text) if text.len() > LIMIT => {
            text.truncate(text.floor_char_boundary(LIMIT));
            text.push_str(" […]");
        }
        Value::Array(a) => a.iter_mut().for_each(limit_tool),
        Value::Object(m) => m.values_mut().for_each(limit_tool),
        _ => {}
    }
}

pub(crate) fn transcript(path: &Path) -> io::Result<Vec<Value>> {
    transcript_for(path, None)
}

// Original file contents are only needed when an explicit review is opened.
// Keep them out of ordinary replay, search, and the renderer's session cache.
fn transcript_for(path: &Path, calls: Option<&HashSet<String>>) -> io::Result<Vec<Value>> {
    let mut reader = BufReader::with_capacity(128 * 1024, File::open(path)?);
    let mut rows = Vec::new();
    let mut cost_state = Value::Null;
    let mut rewound_to = None;
    let mut line = Vec::new();
    let mut incomplete = false;
    let mut review_budget = 16 * 1024 * 1024usize;
    loop {
        line.clear();
        let n = Read::by_ref(&mut reader)
            .take(MAX_LINE)
            .read_until(b'\n', &mut line)?;
        if n == 0 {
            break;
        }
        if n as u64 == MAX_LINE && !line.ends_with(b"\n") {
            reader.skip_until(b'\n')?;
            incomplete = true;
            continue;
        }
        let Ok(mut v) = serde_json::from_slice::<Value>(&line) else {
            if !line.iter().all(u8::is_ascii_whitespace) {
                incomplete = true;
            }
            continue;
        };
        if v["isSidechain"] == true {
            continue;
        }
        // API request snapshots can contain sensitive configuration, system prompts
        // and redundant tool payloads. They are never part of the rendered replay.
        match v["type"].as_str().unwrap_or_default() {
            // Native rewind appends a cursor without removing the old messages.
            // An ordinary last-prompt can follow it on exit. Only a later turn
            // supersedes that cursor, and may refer to earlier attachment rows.
            "last-prompt" if v["rewound"] == true => {
                rewound_to = v.get("leafUuid").cloned();
                rows.push(v);
                continue;
            }
            "cost-state" => {
                cost_state = v;
                continue;
            }
            "user" | "assistant" => {
                rewound_to = None;
                let selected = calls.is_some_and(|ids| {
                    v["message"]["content"].as_array().is_some_and(|parts| {
                        parts
                            .iter()
                            .any(|b| b["tool_use_id"].as_str().is_some_and(|s| ids.contains(s)))
                    })
                });
                if let Some(obj) = v.as_object_mut() {
                    obj.remove("ccg_receipt");
                    if let Some(result) = obj.remove("toolUseResult") {
                        if let Some(agent) = result["agentId"].as_str() {
                            obj.insert("agentId".into(), Value::String(agent.to_owned()));
                        }
                        if obj["type"] == "user" {
                            if let Some(receipt) = workflow::receipt(&result) {
                                obj.insert("tool_use_result".into(), receipt);
                            }
                            if selected
                                && result["filePath"].is_string()
                                && line.len() <= review_budget
                            {
                                review_budget -= line.len();
                                obj.insert("ccg_receipt".into(), result);
                            }
                        }
                    }
                    obj.remove("requestRef");
                }
                if let Some(blocks) = v
                    .pointer_mut("/message/content")
                    .and_then(Value::as_array_mut)
                {
                    for b in blocks {
                        match b["type"].as_str() {
                            Some("tool_result" | "tool_use") => limit_tool(b),
                            Some("thinking" | "redacted_thinking") => {
                                *b = json!({"type":"thinking"})
                            }
                            _ => {}
                        }
                    }
                }
            }
            // A goal check can be the last entry after the final answer.
            // Project only its public state, never the hook's evaluation.
            "attachment" if v["attachment"]["type"] == "goal_status" => {
                let goal = &v["attachment"];
                // Unknown status formats still link later messages to their
                // parents. Keep the link even when there is nothing to show.
                let mut row = json!({
                    "type": "attachment", "uuid": v["uuid"],
                    "parentUuid": v["parentUuid"], "logicalParentUuid": v["logicalParentUuid"]
                });
                let value = match (goal["met"].as_bool(), goal["condition"].as_str()) {
                    (Some(true), _) => Some(Value::Null),
                    (Some(false), Some(condition)) if !condition.trim().is_empty() => {
                        Some(json!({"condition": condition}))
                    }
                    _ => None,
                };
                if let Some(value) = value {
                    row["type"] = json!("active_goal");
                    row["value"] = value;
                    if goal["sentinel"] == true {
                        row["sentinel"] = Value::Bool(true);
                    }
                }
                v = row;
            }
            "system" | "progress" | "attachment" => {
                if v["attachment"]["type"] != "queued_command" && v["subtype"] != "compact_boundary"
                {
                    let output = command_output(&v);
                    if let Some(obj) = v.as_object_mut() {
                        obj.retain(|key, _| {
                            matches!(
                                key.as_str(),
                                "type"
                                    | "subtype"
                                    | "uuid"
                                    | "parentUuid"
                                    | "logicalParentUuid"
                                    | "timestamp"
                            ) || (output && key == "content")
                        });
                    }
                }
            }
            _ => continue,
        }
        rows.push(v);
    }
    if let Some(leaf) = rewound_to {
        if leaf.is_null() {
            rows.clear();
        } else if let Some(i) = rows.iter().rposition(|v| v["uuid"] == leaf) {
            rows.truncate(i + 1);
        }
    }
    let selected = active_branch(&rows);
    let mut output = Vec::new();
    if incomplete {
        output.push(json!({"type":"ccg_notice","text":"History preview · skipped incomplete or oversized records"}));
    }
    for (i, row) in rows.into_iter().enumerate() {
        if selected.contains(&i)
            && (row["type"] == "user"
                || row["type"] == "assistant"
                || row["type"] == "active_goal"
                || command_output(&row)
                || row["subtype"] == "compact_boundary"
                || row["attachment"]["type"] == "queued_command")
        {
            output.push(row);
        }
    }
    // Cost totals cover the whole session, including subagents. Use only a
    // matching model's capacity as a hint until the running CLI reports it.
    if let Some(row) = output.iter_mut().rev().find(|row| {
        row["type"] == "assistant"
            && row["sessionId"] == cost_state["sessionId"]
            && row["message"]["usage"].is_object()
            && row["message"]["model"] != "<synthetic>"
    }) {
        let model = row["requestedModel"]
            .as_str()
            .or_else(|| row["message"]["model"].as_str())
            .unwrap_or_default();
        let models = &cost_state["modelUsage"];
        let capacity = models[model]["contextWindow"].as_u64().or_else(|| {
            (row["requestedModel"].is_null()
                && models[model].is_null()
                && models[format!("{model}[1m]")].is_object())
            .then_some(1_000_000)
        });
        if let Some(max) = capacity {
            row["estimatedContextWindow"] = max.into();
        }
    }
    workflow::restore(path, &mut output);
    Ok(output)
}

#[tauri::command]
pub async fn read_session(id: String) -> Result<Vec<Value>, String> {
    let root = projects()?;
    blocking(move || transcript(&locate(&root, &id)?)).await
}

// Link the actual transcript, never a path supplied in a session's metadata.
// A drag should not read or copy the contents of a potentially large log.
fn reference_path(root: &Path, id: &str) -> io::Result<PathBuf> {
    let path = locate(root, id)?;
    let project = path
        .parent()
        .and_then(Path::file_name)
        .and_then(|s| s.to_str())
        .ok_or_else(|| io::Error::other("Invalid Claude project"))?;
    let dir = checked_child(&root.canonicalize()?, project, true)?;
    checked_child(&dir, &format!("{id}.jsonl"), false)?;
    std::path::absolute(path)
}

#[tauri::command]
pub async fn session_reference(id: String) -> Result<PathBuf, String> {
    let root = projects()?;
    blocking(move || reference_path(&root, &id)).await
}

#[tauri::command]
pub async fn recycle_session(id: String, cwd: String) -> Result<(), String> {
    let root = projects()?;
    blocking(move || recycle::sessions(&root, &cwd, recycle::Selection::Session(id))).await
}

#[tauri::command]
pub async fn recycle_project(cwd: String, ids: Vec<String>) -> Result<(), String> {
    let root = projects()?;
    blocking(move || recycle::sessions(&root, &cwd, recycle::Selection::Project(ids))).await
}

// A trailing slash explicitly browses a folder, even for directories normally
// pruned from recursive suggestions. Never walk parent paths or symlinks.
fn candidates(cwd: &Path, query: &str) -> io::Result<Vec<String>> {
    const LIMIT: usize = 80;
    let query = query.trim_start_matches('@').replace('\\', "/");
    let (folder, needle) = query
        .rsplit_once('/')
        .map(|(d, s)| (format!("{d}/"), s))
        .unwrap_or_else(|| (String::new(), query.as_str()));
    if Path::new(&query)
        .components()
        .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir))
        || query.contains(':')
    {
        return Ok(Vec::new());
    }
    let base = cwd.canonicalize()?;
    let start = base.join(folder.trim_end_matches('/'));
    let Ok(start) = start.canonicalize() else {
        return Ok(Vec::new());
    };
    if !start.starts_with(&base) {
        return Ok(Vec::new());
    }
    let needle = needle.to_lowercase();
    let mut dirs = VecDeque::from([(start, folder, 0)]);
    let mut choices = Vec::new();
    let started = Instant::now();
    let mut inspected = 0;
    'scan: while let Some((dir, parent, depth)) = dirs.pop_front() {
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        for e in entries.flatten() {
            inspected += 1;
            if inspected > 12000 || (inspected % 64 == 0 && started.elapsed().as_millis() > 120) {
                break 'scan;
            }
            let Ok(t) = e.file_type() else {
                continue;
            };
            if !t.is_file() && !t.is_dir() {
                continue;
            }
            let name = e.file_name().to_string_lossy().into_owned();
            let lower = name.to_lowercase();
            if lower == ".git" {
                continue;
            }
            let full = format!("{parent}{name}{}", if t.is_dir() { "/" } else { "" });
            if t.is_dir()
                && depth < 12
                && !needle.is_empty()
                && !matches!(
                    lower.as_str(),
                    "node_modules"
                        | "target"
                        | ".venv"
                        | ".next"
                        | "__pycache__"
                        | "dist"
                        | "build"
                        | ".cache"
                )
            {
                dirs.push_back((e.path(), full.clone(), depth + 1));
            }
            if let Some(at) = lower.find(&needle) {
                let rank = if lower == needle {
                    0
                } else if at == 0 {
                    1
                } else {
                    2
                };
                choices.push((rank, depth, !t.is_dir(), lower, full));
            }
        }
    }
    choices.sort_unstable();
    Ok(choices
        .into_iter()
        .take(LIMIT)
        .map(|(_, _, _, _, s)| s)
        .collect())
}

#[tauri::command]
pub async fn project_files(cwd: String, query: String) -> Result<Vec<String>, String> {
    blocking(move || candidates(Path::new(&cwd), &query)).await
}

#[cfg(test)]
mod tests;
