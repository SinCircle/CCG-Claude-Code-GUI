//! Local activity for the settings page. No transcript text, IDs or paths leave Rust.
use super::{
    blocking, checked_child, is_id, project_dirs, projects, title_line, valid_workflow_run,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

const DAYS: usize = 90;
const MAX_FILES: usize = 16_384;
const MAX_READ: u64 = 4 * 1024 * 1024 * 1024;
const MAX_RECORDS: usize = 100_000;
const MAX_MODELS: usize = 128;
const MAX_CACHE_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Default, Serialize)]
pub struct Usage {
    partial: bool,
    days: Vec<Day>,
}

#[derive(Default, Deserialize, Serialize)]
struct Day {
    #[serde(skip_deserializing)]
    sessions: Vec<usize>,
    // Sparse counts per quarter hour. The WebView maps each interval to a
    // local hour, including fractional offsets and daylight saving changes.
    messages: HashMap<i64, usize>,
    tools: usize,
    #[serde(rename = "durationMs")]
    duration_ms: u64,
    // Forks copy the prefix of the original log, including prompt UUIDs.
    // Keep only anonymous elapsed times in the cache and merge before IPC.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    turn_ms: HashMap<u64, u64>,
    models: Vec<Model>,
}

#[derive(Default, Deserialize, Serialize)]
struct Model {
    model: String,
    #[serde(flatten)]
    tokens: Tokens,
}

impl Day {
    fn model(&mut self, name: &str) -> Result<&mut Tokens, ()> {
        if let Some(i) = self.models.iter().position(|m| m.model == name) {
            return Ok(&mut self.models[i].tokens);
        }
        if self.models.len() >= MAX_MODELS {
            return Err(());
        }
        self.models.push(Model {
            model: name.into(),
            ..Default::default()
        });
        Ok(&mut self.models.last_mut().unwrap().tokens)
    }
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct Tokens {
    #[serde(rename(deserialize = "input_tokens"), alias = "input")]
    input: u64,
    #[serde(rename(deserialize = "output_tokens"), alias = "output")]
    output: u64,
    #[serde(
        rename(deserialize = "cache_read_input_tokens", serialize = "cacheRead"),
        alias = "cacheRead"
    )]
    cache_read: u64,
    #[serde(
        rename(deserialize = "cache_creation_input_tokens", serialize = "cacheWrite"),
        alias = "cacheWrite"
    )]
    cache_write: u64,
}

impl Tokens {
    // Claude can write one assistant row per content block, with cumulative
    // usage repeated or increased. Only the additional tokens belong to this row.
    fn add(&mut self, current: &Self, previous: &mut Self) {
        let update = |total: &mut u64, value: u64, prior: &mut u64| {
            *total = total.saturating_add(value.saturating_sub(*prior));
            *prior = value.max(*prior);
        };
        update(&mut self.input, current.input, &mut previous.input);
        update(&mut self.output, current.output, &mut previous.output);
        update(
            &mut self.cache_read,
            current.cache_read,
            &mut previous.cache_read,
        );
        update(
            &mut self.cache_write,
            current.cache_write,
            &mut previous.cache_write,
        );
    }
}

// Decode only the relevant fields. In particular, tool outputs, request
// snapshots and embedded attachments can be several MiB each.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Row<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    subtype: Option<&'a str>,
    #[serde(alias = "duration_ms")]
    duration_ms: Option<i64>,
    timestamp: Option<&'a RawValue>,
    session_id: Option<&'a str>,
    agent_id: Option<&'a str>,
    uuid: Option<&'a str>,
    request_id: Option<&'a str>,
    is_sidechain: bool,
    is_meta: bool,
    is_synthetic: bool,
    is_compact_summary: bool,
    message: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct Message<'a> {
    id: Option<&'a str>,
    model: Option<&'a str>,
    usage: Option<Tokens>,
    #[serde(borrow)]
    content: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct Block<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    id: Option<&'a str>,
    #[serde(borrow)]
    text: Option<&'a RawValue>,
}

fn user_text(raw: &RawValue) -> bool {
    serde_json::from_str::<String>(raw.get()).is_ok_and(|s| !title_line(&s).is_empty())
}

fn valid_key(id: &&str) -> bool {
    !id.is_empty() && id.len() <= 256
}

#[derive(Default)]
struct Tally {
    days: HashMap<usize, Day>,
    future: bool,
    usage: HashMap<String, Tokens>,
    prompts: HashSet<String>,
    tools: HashSet<String>,
    // Only the main transcript owns elapsed time. Parallel tool blocks and
    // child transcripts still contribute tokens, never a second clock.
    turn: Option<(i64, i64)>,
    turn_key: Option<u64>,
    counted_until: i64,
}

impl Tally {
    fn finish_turn(&mut self, days: &[i64], reported: Option<(i64, i64)>) {
        let key = self.turn_key.take();
        let Some((start, end)) = reported.or(self.turn.take()) else {
            return;
        };
        let mut start = start.max(days[0]).max(self.counted_until);
        if end <= start || end > days[DAYS] {
            return;
        }
        // Use the WebView's actual local midnights, including DST changes.
        let mut index = days.partition_point(|d| *d <= start) - 1;
        while start < end {
            let next = days[index + 1].min(end);
            let day = self.days.entry(index).or_default();
            let elapsed = (next - start) as u64;
            if let Some(key) = key {
                day.turn_ms.insert(key, elapsed);
            } else {
                day.duration_ms += elapsed;
            }
            start = next;
            index += 1;
        }
        self.counted_until = end;
    }

    fn record(&mut self, line: &[u8], file: &Log, days: &[i64]) -> Result<(), ()> {
        let row: Row = serde_json::from_slice(line).map_err(|_| ())?;
        let user = row.kind == "user";
        let receipt =
            row.kind == "result" || (row.kind == "system" && row.subtype == Some("turn_duration"));
        if !(user || row.kind == "assistant" || receipt)
            || row.is_synthetic
            || row.is_meta
            || row.is_compact_summary
            || row.session_id.is_some_and(|id| id != file.session)
            || row
                .agent_id
                .is_some_and(|id| Some(id) != file.agent.as_deref())
            || (file.agent.is_none() && row.is_sidechain)
            || (file.agent.is_some() && (user || receipt))
        {
            return Ok(());
        }
        let timestamp = row.timestamp.ok_or(())?.get();
        let ms = match serde_json::from_str::<&str>(timestamp) {
            Ok(s) => {
                (OffsetDateTime::parse(s, &Rfc3339)
                    .map_err(|_| ())?
                    .unix_timestamp_nanos()
                    / 1_000_000) as i64
            }
            Err(_) => timestamp.parse::<i64>().map_err(|_| ())?,
        };
        if ms >= days[DAYS] {
            self.future = true;
            return Ok(());
        }
        if receipt {
            let reported = row
                .duration_ms
                .filter(|d| *d > 0 && *d <= ms)
                .map(|d| (ms - d, ms));
            self.finish_turn(days, reported);
            return Ok(());
        }
        if ms < days[0] && !user {
            return Ok(());
        }
        let index = days.partition_point(|d| *d <= ms).saturating_sub(1);
        let msg: Message = serde_json::from_str(row.message.ok_or(())?.get()).map_err(|_| ())?;
        if msg.model == Some("<synthetic>") {
            return Ok(());
        }
        let blocks = match msg.content.map(RawValue::get) {
            Some(s) if s.starts_with('[') => {
                serde_json::from_str::<Vec<Block>>(s).map_err(|_| ())?
            }
            _ => Vec::new(),
        };
        let result = user && blocks.iter().any(|b| b.kind == "tool_result");
        if file.agent.is_none() && (!user || result) {
            if let Some((_, end)) = &mut self.turn {
                *end = (*end).max(ms);
            }
        }
        if result {
            return Ok(());
        }
        if user {
            let prompt = if blocks.is_empty() {
                msg.content.is_some_and(user_text)
            } else {
                blocks.iter().any(|b| {
                    matches!(b.kind, "image" | "document")
                        || b.kind == "text" && b.text.is_some_and(user_text)
                })
            };
            if prompt
                && row
                    .uuid
                    .filter(valid_key)
                    .is_none_or(|id| ms < days[0] || self.prompts.insert(id.into()))
            {
                // A new prompt ends the previous estimate at its last observed
                // response, not at the next prompt or the current wall clock.
                self.finish_turn(days, None);
                self.turn = Some((ms, ms));
                self.turn_key = row.uuid.filter(valid_key).map(|id| {
                    let digest = Sha256::new()
                        .chain_update(ms.to_le_bytes())
                        .chain_update(id)
                        .finalize();
                    u64::from_le_bytes(digest[..8].try_into().unwrap())
                });
                if ms < days[0] {
                    return Ok(());
                }
                const INTERVAL: i64 = 15 * 60 * 1000;
                let day = self.days.entry(index).or_default();
                *day.messages.entry(ms - ms % INTERVAL).or_default() += 1;
            }
        } else {
            let day = self.days.entry(index).or_default();
            for b in blocks.iter().filter(|b| b.kind == "tool_use") {
                if b.id
                    .filter(valid_key)
                    .is_none_or(|id| self.tools.insert(id.into()))
                {
                    day.tools += 1;
                }
            }
            if let Some(tokens) = msg.usage {
                let model = msg
                    .model
                    .filter(|s| s.len() <= 160 && !s.chars().any(char::is_control))
                    .unwrap_or("");
                let mut empty = Tokens::default();
                let previous = match [msg.id, row.request_id, row.uuid]
                    .into_iter()
                    .flatten()
                    .find(valid_key)
                {
                    Some(id) => self.usage.entry(id.into()).or_default(),
                    None => &mut empty,
                };
                day.model(model)?.add(&tokens, previous);
            }
        }
        Ok(())
    }
}

struct Log {
    path: PathBuf,
    session: String,
    agent: Option<String>,
    modified: SystemTime,
    bytes: u64,
}

#[derive(Default)]
struct Catalog {
    logs: Vec<Log>,
    partial: bool,
}

impl Catalog {
    // Only follow the same checked project/session/subagent layout used by
    // history and the agent viewer. Never interpret paths supplied by a row.
    fn visit(&mut self, dir: &Path, parent: Option<&str>, since: SystemTime) -> io::Result<()> {
        use std::os::windows::fs::MetadataExt;
        // Windows already supplies type, size and timestamps with directory
        // entries. Avoid opening every unchanged file and probing a missing
        // subagent folder for each session.
        let mut session_dirs = HashSet::new();
        let mut sessions = Vec::new();
        for entry in fs::read_dir(dir)? {
            if self.logs.len() >= MAX_FILES {
                self.partial = true;
                break;
            }
            let entry = entry?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            if parent.is_none() && is_id(name) && entry.file_type()?.is_dir() {
                session_dirs.insert(name.to_ascii_lowercase());
                continue;
            }
            let Some(stem) = name.strip_suffix(".jsonl") else {
                continue;
            };
            let (session, agent) = match parent {
                Some(session) => {
                    let Some(id) = stem.strip_prefix("agent-").filter(valid_key) else {
                        continue;
                    };
                    (session, Some(id.to_owned()))
                }
                None if is_id(stem) => (stem, None),
                _ => continue,
            };
            let meta = entry.metadata()?;
            if !meta.is_file()
                || meta.file_attributes() & 0x400 != 0
                || name.contains(['/', '\\', ':'])
            {
                self.partial = true;
                continue;
            }
            let modified = meta.modified()?;
            if modified >= since && meta.len() > 0 {
                self.logs.push(Log {
                    path: dir.join(name),
                    session: session.into(),
                    agent,
                    modified,
                    bytes: meta.len(),
                });
            }
            if parent.is_none() {
                sessions.push(session.to_owned());
            }
        }
        for session in sessions {
            if session_dirs.contains(&session.to_ascii_lowercase()) {
                if let Err(e) = self.subagents(dir, &session, since) {
                    self.partial |= e.kind() != io::ErrorKind::NotFound;
                }
            }
        }
        Ok(())
    }

    fn subagents(&mut self, project: &Path, session: &str, since: SystemTime) -> io::Result<()> {
        let dir = checked_child(&checked_child(project, session, true)?, "subagents", true)?;
        self.visit(&dir, Some(session), since)?;
        let workflows = checked_child(&dir, "workflows", true)?;
        for entry in fs::read_dir(&workflows)? {
            let name = entry?.file_name();
            if let Some(run) = name.to_str().filter(|id| valid_workflow_run(id)) {
                let dir = checked_child(&workflows, run, true)?;
                self.visit(&dir, Some(session), since)?;
            }
        }
        Ok(())
    }
}

#[derive(Deserialize, Serialize)]
struct Cached {
    modified: SystemTime,
    bytes: u64,
    days: HashMap<usize, Day>,
    partial: bool,
    future: bool,
}

fn scan(log: &Log, days: &[i64], size: u64) -> io::Result<Cached> {
    // All parent directories were canonicalized while walking the catalog.
    // Validate each changed leaf immediately before opening it.
    let name = log
        .path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or(io::ErrorKind::InvalidInput)?;
    let dir = log.path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let mut file = File::open(checked_child(dir, name, false)?)?;
    let mut partial = size < log.bytes;
    file.seek(SeekFrom::Start(log.bytes - size))?;
    let mut reader = BufReader::with_capacity(128 * 1024, file.take(size));
    if partial {
        reader.skip_until(b'\n')?;
    }
    let mut tally = Tally::default();
    let mut line = Vec::new();
    loop {
        line.clear();
        let n = Read::by_ref(&mut reader)
            .take(super::MAX_LINE)
            .read_until(b'\n', &mut line)?;
        if n == 0 {
            break;
        }
        if n as u64 == super::MAX_LINE && !line.ends_with(b"\n") {
            partial = true;
            reader.skip_until(b'\n')?;
            continue;
        }
        if !line.trim_ascii().is_empty() && tally.record(&line, log, days).is_err() {
            partial = true;
        }
        if tally.usage.len() + tally.tools.len() + tally.prompts.len() >= MAX_RECORDS {
            partial = true;
            break;
        }
    }
    tally.finish_turn(days, None);
    Ok(Cached {
        modified: log.modified,
        bytes: log.bytes,
        days: tally.days,
        partial,
        future: tally.future,
    })
}

// Persist only per-file aggregates. A digest of the canonical path keeps
// project names, session IDs and unrelated Claude profiles out of the index.
fn cache_key(path: &Path) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(path.as_os_str().as_encoded_bytes()))
}

#[derive(Default, Deserialize, Serialize)]
struct Cache {
    boundaries: Vec<i64>,
    files: HashMap<String, Cached>,
    #[serde(skip)]
    path: Option<PathBuf>,
}

impl Cache {
    fn open(path: Option<PathBuf>) -> Self {
        let mut cache = path
            .as_deref()
            .and_then(|path| {
                let meta = path.symlink_metadata().ok()?;
                if !meta.is_file() || meta.len() > MAX_CACHE_BYTES {
                    return None;
                }
                let mut bytes = Vec::with_capacity(meta.len() as usize);
                File::open(path)
                    .ok()?
                    .take(MAX_CACHE_BYTES + 1)
                    .read_to_end(&mut bytes)
                    .ok()?;
                let cache: Self = serde_json::from_slice(&bytes).ok()?;
                (cache.boundaries.len() == DAYS + 1
                    && cache.files.len() <= MAX_FILES
                    && cache
                        .files
                        .values()
                        .all(|f| f.days.keys().all(|i| *i < DAYS)))
                .then_some(cache)
            })
            .unwrap_or_default();
        cache.path = path;
        cache
    }

    fn persist(&self, path: &Path) -> io::Result<()> {
        let dir = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
        fs::create_dir_all(dir)?;
        let mut file = tempfile::NamedTempFile::new_in(dir)?;
        let mut writer = BufWriter::new(&mut file);
        serde_json::to_writer(&mut writer, self)?;
        writer.flush()?;
        drop(writer);
        if file.as_file().metadata()?.len() <= MAX_CACHE_BYTES {
            file.persist(path)?;
        }
        Ok(())
    }

    // Reuse the overlapping local days. Re-read logs when dropping earlier
    // rows could affect ID deduplication, or future rows might now count.
    fn align(&mut self, days: &[i64]) {
        if self.boundaries == days {
            return;
        }
        let Some(shift) = self
            .boundaries
            .iter()
            .position(|d| *d == days[0])
            .filter(|&n| n < DAYS && self.boundaries[n..] == days[..=DAYS - n])
        else {
            self.files.clear();
            return;
        };
        self.files.retain(|_, entry| {
            if entry.future || entry.days.keys().any(|&index| index < shift) {
                return false;
            }
            entry.days = entry
                .days
                .drain()
                .map(|(i, day)| (i - shift, day))
                .collect();
            true
        });
    }

    fn collect(&mut self, root: &Path, days: &[i64]) -> io::Result<Usage> {
        let mut result = Usage {
            days: (0..DAYS).map(|_| Day::default()).collect(),
            partial: false,
        };
        let root = match root.canonicalize() {
            Ok(root) => root,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                self.files.clear();
                if let Some(path) = &self.path {
                    let _ = fs::remove_file(path);
                }
                return Ok(result);
            }
            Err(e) => return Err(e),
        };
        let mut catalog = Catalog::default();
        let since = UNIX_EPOCH + std::time::Duration::from_millis(days[0] as u64);
        for project in project_dirs(&root)? {
            let Some(name) = project.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if checked_child(&root, name, true)
                .and_then(|dir| catalog.visit(&dir, None, since))
                .is_err()
            {
                catalog.partial = true;
            }
        }
        catalog
            .logs
            .sort_unstable_by_key(|log| std::cmp::Reverse(log.modified));
        result.partial = catalog.partial;
        let mut budget = MAX_READ;
        let mut sessions = HashMap::new();
        let mut seen = HashSet::new();
        let mut next = HashMap::new();
        // Rebuild membership on every scan so deleted transcripts disappear.
        catalog
            .logs
            .retain(|log| seen.insert((log.session.clone(), log.agent.clone())));
        let mut dirty = self.boundaries != days || self.files.len() != catalog.logs.len();
        self.align(days);
        let mut entries = Vec::with_capacity(catalog.logs.len());
        let mut pending = Vec::new();
        // Reserve the budget in date order before dispatching any reads.
        for (index, log) in catalog.logs.iter().enumerate() {
            let key = cache_key(&log.path);
            let cached = self
                .files
                .remove(&key)
                .filter(|entry| entry.modified == log.modified && entry.bytes == log.bytes);
            dirty |= cached.is_none();
            let size = if cached.is_some() {
                log.bytes
            } else {
                log.bytes.min(budget)
            };
            if cached.is_none() && size > 0 {
                pending.push((index, size));
                budget -= size;
            }
            entries.push((cached, size == log.bytes, key));
        }
        let read =
            |&(index, size): &(usize, u64)| (index, scan(&catalog.logs[index], days, size).ok());
        let workers = std::thread::available_parallelism()
            .map_or(1, usize::from)
            .min(if MAX_READ - budget >= 128 * 1024 * 1024 {
                6
            } else {
                3
            })
            .min(pending.len());
        if workers < 2 || MAX_READ - budget < 4 * 1024 * 1024 {
            for (index, entry) in pending.iter().map(read) {
                entries[index].0 = entry;
            }
        } else {
            pending.sort_unstable_by_key(|item| std::cmp::Reverse(item.1));
            std::thread::scope(|scope| {
                let jobs: Vec<_> = (0..workers)
                    .map(|worker| {
                        let slice = pending.iter().skip(worker).step_by(workers);
                        scope.spawn(move || slice.map(read).collect::<Vec<_>>())
                    })
                    .collect();
                for job in jobs {
                    for (index, entry) in job.join().map_err(|_| io::ErrorKind::Other)? {
                        entries[index].0 = entry;
                    }
                }
                Ok::<_, io::Error>(())
            })?;
        }
        for (log, (entry, complete, key)) in catalog.logs.into_iter().zip(entries) {
            let Some(entry) = entry else {
                result.partial = true;
                continue;
            };
            result.partial |= entry.partial;
            let number = sessions.len();
            let session = *sessions.entry(log.session).or_insert(number);
            for (&index, row) in &entry.days {
                let dst = &mut result.days[index];
                dst.sessions.push(session);
                for (&time, &count) in &row.messages {
                    let total = dst.messages.entry(time).or_default();
                    *total = total.saturating_add(count);
                }
                dst.tools = dst.tools.saturating_add(row.tools);
                dst.duration_ms = dst.duration_ms.saturating_add(row.duration_ms);
                for (&key, &elapsed) in &row.turn_ms {
                    let duration = dst.turn_ms.entry(key).or_default();
                    *duration = (*duration).max(elapsed);
                }
                for m in &row.models {
                    match dst.model(&m.model) {
                        Ok(tokens) => tokens.add(&m.tokens, &mut Tokens::default()),
                        Err(()) => result.partial = true,
                    }
                }
            }
            if complete {
                next.insert(key, entry);
            }
        }
        for day in &mut result.days {
            for elapsed in std::mem::take(&mut day.turn_ms).into_values() {
                day.duration_ms = day.duration_ms.saturating_add(elapsed);
            }
            day.sessions.sort_unstable();
            day.sessions.dedup();
            day.models.sort_by(|a, b| a.model.cmp(&b.model));
        }
        self.files = next;
        self.boundaries = days.to_vec();
        if dirty {
            if let Some(path) = &self.path {
                // An unwritable cache must never prevent viewing usage.
                let _ = self.persist(path);
            }
        }
        Ok(result)
    }
}

#[tauri::command]
pub async fn claude_usage(app: tauri::AppHandle, days: Vec<i64>) -> Result<Usage, String> {
    use tauri::Manager;
    // Bounds are local midnights supplied by the WebView, including DST changes.
    if days.len() != DAYS + 1
        || days[0] < 0
        || days[DAYS] > 253402300799999
        || !days
            .windows(2)
            .all(|w| (72_000_000..=100_800_000).contains(&w[1].saturating_sub(w[0])))
    {
        return Err("invalid_usage_range".into());
    }
    let root = projects()?;
    let path = app
        .path()
        .app_cache_dir()
        .ok()
        .map(|dir| dir.join(format!("usage-v2-{}.json", cache_key(&root))));
    blocking(move || {
        static CACHE: Mutex<Option<Cache>> = Mutex::new(None);
        CACHE
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_or_insert_with(|| Cache::open(path))
            .collect(&root, &days)
    })
    .await
    .map_err(|_| "usage_unavailable".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const SESSION: &str = "01234567-89ab-4cde-a012-abcdef012345";
    const DAY: i64 = 86_400_000;

    #[test]
    #[ignore = "synthetic disk and parsing benchmark"]
    fn usage_profile() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("fixture");
        fs::create_dir(&project).unwrap();
        let days = days();
        let day = days[DAYS - 1];
        let row = json!({"type":"user","timestamp":day,"message":{"content":[{"type":"tool_result","content":"x".repeat(12_000)}]}}).to_string();
        let answer = json!({"type":"assistant","timestamp":day,"message":{"model":"demo","content":[{"type":"text","text":"a".repeat(2048)}],"usage":{"output_tokens":5}}}).to_string();
        let prompt =
            json!({"type":"user","timestamp":day,"message":{"content":"test"}}).to_string();
        let content = format!("{prompt}\n{answer}\n{row}\n").repeat(24);
        let count = 512;
        for n in 0..count {
            fs::write(
                project.join(format!("{n:08x}-89ab-4cde-a012-abcdef012345.jsonl")),
                &content,
            )
            .unwrap();
        }
        for run in 0..3 {
            let mut cache = Cache::default();
            for mode in ["cold", "warm"] {
                let start = std::time::Instant::now();
                let report = cache.collect(dir.path(), &days).unwrap();
                println!(
                    "usage {run} {mode}: {:?}, {} bytes",
                    start.elapsed(),
                    content.len() * count
                );
                assert!(!report.partial);
                assert_eq!(report.days[DAYS - 1].sessions.len(), count);
                assert_eq!(
                    report.days[DAYS - 1].messages.values().sum::<usize>(),
                    count * 24
                );
                assert_eq!(
                    report.days[DAYS - 1].models[0].tokens.output,
                    (count * 24 * 5) as u64
                );
            }
        }
    }
    fn days() -> Vec<i64> {
        // 2025-01-01 at UTC+08:00.
        (0..=DAYS)
            .map(|i| 1_735_660_800_000 + i as i64 * DAY)
            .collect()
    }
    fn fixture(file: &Path, rows: &[Value]) {
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(
            file,
            rows.iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();
    }

    #[test]
    fn cumulative_blocks_deduplicate_and_ignore_metadata_without_exposing_content() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir
            .path()
            .join("sensitive-project")
            .join(format!("{SESSION}.jsonl"));
        let before = "2024-12-31T15:59:59.999Z";
        let now = "2024-12-31T16:00:00Z";
        let user = json!({"type":"user","timestamp":now,"uuid":"abc","message":{"content":"sensitive prompt"}});
        let mut reply = json!({"type":"assistant","timestamp":now,"message":{
            "id":"private-id","model":"model-A","content":[{"type":"tool_use","id":"foo","input":{"text":"sensitive data"}}],
            "usage":{"input_tokens":30,"output_tokens":10,"cache_creation_input_tokens":6,"cache_read_input_tokens":64}}});
        let first = reply.clone();
        reply["message"]["usage"]["output_tokens"] = json!(15);
        reply["message"]["content"][0]["id"] = json!("bar");
        fixture(
            &file,
            &[
                json!({"type":"user","timestamp":before,"message":{"content":"yesterday"}}),
                user.clone(),
                user,
                first.clone(),
                first,
                reply,
                json!({"type":"user","timestamp":now,"isMeta":true,"message":{"content":"interrupted"}}),
                json!({"type":"user","timestamp":now,"message":{"content":[{"type":"text","text":"payload"},{"type":"tool_result","content":"sensitive output"}]}}),
                json!({"type":"user","timestamp":now,"message":{"content":"<task-notification>done"}}),
                json!({"type":"assistant","timestamp":now,"message":{"model":"<synthetic>","usage":{"output_tokens":120}}}),
                json!({"type":"assistant","timestamp":now,"isSidechain":true,"message":{"model":"child"}}),
                json!({"type":"cost-state","modelUsage":{"sensitive":"private"}}),
                json!({"type":"user","timestamp":days()[DAYS],"message":{"content":"tomorrow"}}),
            ],
        );
        let report = Cache::default().collect(dir.path(), &days()).unwrap();
        assert!(!report.partial);
        assert_eq!(report.days.len(), DAYS);
        assert_eq!(
            serde_json::to_value(&report.days[0]).unwrap(),
            json!({
                "sessions":[0],"messages":{"1735660800000":1},"tools":2,"durationMs":0,"models":[{"model":"model-A","input":30,"output":15,"cacheRead":64,"cacheWrite":6}]
            })
        );
        assert!(report.days[1..].iter().all(|d| d.sessions.is_empty()));
        let serialized = serde_json::to_string(&report).unwrap();
        for secret in ["sensitive", "private", SESSION, "abc"] {
            assert!(!serialized.contains(secret));
        }
    }

    #[test]
    fn elapsed_time_prefers_turn_receipts_splits_midnights_and_excludes_idle_and_children() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("project");
        let midnight = days()[2];
        let prompt = |ms| json!({"type":"user","timestamp":ms,"message":{"content":"test"}});
        let answer = |ms| json!({"type":"assistant","timestamp":ms,"message":{"content":"reply"}});
        let receipt = json!({"type":"system","subtype":"turn_duration","timestamp":midnight+3000,"durationMs":5000});
        fixture(
            &project.join(format!("{SESSION}.jsonl")),
            &[
                prompt(midnight - 10000),
                answer(midnight + 2500),
                receipt.clone(),
                receipt,
                prompt(midnight + 120000),
                answer(midnight + 122000),
                json!({"type":"user","timestamp":midnight+128000,"message":{"content":[{"type":"tool_result"}]}}),
                answer(midnight + 130000),
                answer(midnight + 130000),
                prompt(midnight + 200000),
                answer(midnight + 201000),
            ],
        );
        fixture(
            &project.join(SESSION).join("subagents/agent-child.jsonl"),
            &[prompt(midnight), answer(midnight + 42000)],
        );
        let mut cache = Cache::default();
        for _ in 0..2 {
            let usage = cache.collect(dir.path(), &days()).unwrap();
            assert_eq!(usage.days[1].duration_ms, 2000);
            assert_eq!(usage.days[2].duration_ms, 14000);
        }
    }

    #[test]
    fn forked_history_counts_shared_time_once_and_keeps_concurrent_turns() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("project");
        let start = days()[3] + 1000;
        let prompt =
            |ms, id| json!({"type":"user","uuid":id,"timestamp":ms,"message":{"content":"test"}});
        let answer = |ms| json!({"type":"assistant","timestamp":ms,"message":{"content":"reply"}});
        for (name, id, extra) in [
            (SESSION, "parent-prompt", 2000),
            ("12345678-89ab-4cde-a012-abcdef012345", "fork-prompt", 3000),
        ] {
            fixture(
                &project.join(format!("{name}.jsonl")),
                &[
                    prompt(start, "shared-prompt"),
                    answer(start + 5000),
                    prompt(start + 10000, id),
                    answer(start + 10000 + extra),
                ],
            );
        }
        let path = dir.path().join("cached.json");
        for _ in 0..2 {
            let usage = Cache::open(Some(path.clone()))
                .collect(dir.path(), &days())
                .unwrap();
            assert_eq!(usage.days[3].duration_ms, 10000);
            assert!(!serde_json::to_string(&usage).unwrap().contains("turn_ms"));
            assert!(!fs::read_to_string(&path).unwrap().contains("shared-prompt"));
        }
    }

    #[test]
    fn subagents_and_workflows_share_the_main_session_and_do_not_add_prompts() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("project");
        let child = project.join(SESSION).join("subagents");
        let tomorrow = days()[1];
        fixture(
            &project.join(format!("{SESSION}.jsonl")),
            &[
                json!({"type":"user","timestamp":tomorrow-1,"message":{"content":[{"type":"image","source":{"data":"base64"}}]}}),
                json!({"type":"user","timestamp":tomorrow,"message":{"content":[{"type":"text","text":"prompt"}]}}),
            ],
        );
        for (path, id) in [
            (child.clone(), "abc"),
            (child.join("workflows").join("wf_1"), "def"),
        ] {
            fixture(
                &path.join(format!("agent-{id}.jsonl")),
                &[
                    json!({"type":"user","timestamp":tomorrow,"agentId":id,"message":{"content":"not a user"}}),
                    json!({"type":"assistant","timestamp":tomorrow,"isSidechain":true,"agentId":id,"sessionId":SESSION,"message":{"id":id,"model":"child","content":[{"type":"tool_use","id":"call"}],"usage":{"output_tokens":100}}}),
                    json!({"type":"assistant","timestamp":tomorrow,"agentId":"different","message":{"model":"unrelated","usage":{"output_tokens":1}}}),
                ],
            );
        }
        let report = Cache::default().collect(dir.path(), &days()).unwrap();
        assert!(!report.partial);
        let second = &report.days[1];
        assert_eq!(report.days[0].sessions, second.sessions);
        assert_eq!(report.days[0].messages[&(tomorrow - 900_000)], 1);
        assert_eq!(second.sessions.len(), 1);
        assert_eq!(second.messages[&tomorrow], 1);
        assert_eq!(second.tools, 2);
        assert_eq!(second.models.len(), 1);
        assert_eq!(second.models[0].tokens.output, 200);
    }

    #[test]
    fn persisted_statistics_reopen_roll_forward_and_validate_the_current_catalog() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir
            .path()
            .join("private-project")
            .join(format!("{SESSION}.jsonl"));
        let path = dir.path().join("usage.json");
        let save = || Cache::open(Some(path.clone()));
        let dates = days();
        let row = json!({"type":"user","timestamp":dates[4],"uuid":"private-uuid","message":{"content":"private prompt"}});
        let answer = json!({"type":"assistant","timestamp":dates[4],"message":{
            "id":"private-id","model":"test","content":[{"type":"tool_use","id":"private-tool"}],
            "usage":{"input_tokens":30,"output_tokens":10,"cache_creation_input_tokens":6,"cache_read_input_tokens":64}}});
        fixture(&file, &[row.clone(), answer]);
        let first = save().collect(dir.path(), &dates).unwrap();
        let bytes = fs::read_to_string(&path).unwrap();
        for secret in ["private", SESSION, "jsonl"] {
            assert!(!bytes.contains(secret));
        }
        let mut reopened = save();
        assert_eq!(reopened.files.len(), 1);
        let restored = reopened.collect(dir.path(), &dates).unwrap();
        assert_eq!(
            serde_json::to_value(first).unwrap(),
            serde_json::to_value(restored).unwrap()
        );
        let shifted = dates.iter().map(|ms| ms + DAY).collect::<Vec<_>>();
        reopened.align(&shifted);
        assert!(reopened
            .files
            .values()
            .next()
            .unwrap()
            .days
            .contains_key(&3));
        let moved = save().collect(dir.path(), &shifted).unwrap();
        assert_eq!(moved.days[3].models[0].tokens.cache_read, 64);
        assert_eq!(moved.days[3].tools, 1);
        assert_eq!(save().boundaries, shifted);
        fixture(&file, &[row]);
        assert_eq!(
            save().collect(dir.path(), &shifted).unwrap().days[3].tools,
            0
        );
        fs::remove_file(file).unwrap();
        let deleted = save().collect(dir.path(), &shifted).unwrap();
        assert!(deleted.days.iter().all(|day| day.sessions.is_empty()));
        assert!(save().files.is_empty());
    }

    #[test]
    fn unusable_cache_and_newly_in_range_rows_recover_from_source() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("p").join(format!("{SESSION}.jsonl"));
        let path = dir.path().join("usage.json");
        fs::write(&path, b"{ broken").unwrap();
        let dates = days();
        fixture(
            &file,
            &[json!({"type":"user","timestamp":dates[DAYS],"message":{"content":"future"}})],
        );
        let mut cache = Cache::open(Some(path.clone()));
        assert!(cache
            .collect(dir.path(), &dates)
            .unwrap()
            .days
            .iter()
            .all(|day| day.sessions.is_empty()));
        let mut cache = Cache::open(Some(path));
        assert_eq!(cache.files.len(), 1);
        let shifted = dates.iter().map(|ms| ms + DAY).collect::<Vec<_>>();
        let moved = cache.collect(dir.path(), &shifted).unwrap();
        assert_eq!(moved.days[DAYS - 1].messages[&dates[DAYS]], 1);
        let mut unwritable = Cache::open(Some(file.join("invalid")));
        assert_eq!(
            unwritable.collect(dir.path(), &shifted).unwrap().days[DAYS - 1]
                .sessions
                .len(),
            1
        );
    }

    #[test]
    fn cached_statistics_follow_file_edits_deletion_and_new_day_boundaries() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("p").join(format!("{SESSION}.jsonl"));
        let row = json!({"type":"user","timestamp":days()[2],"message":{"content":"Hello"}});
        let mut cache = Cache::default();
        assert!(cache
            .collect(&dir.path().join("missing"), &days())
            .unwrap()
            .days[0]
            .sessions
            .is_empty());
        fixture(&file, std::slice::from_ref(&row));
        for _ in 0..2 {
            assert_eq!(
                cache.collect(dir.path(), &days()).unwrap().days[2].messages[&days()[2]],
                1
            );
        }
        fs::write(&file, format!("{row}\nmalformed\n{row}\n")).unwrap();
        let modified = cache.collect(dir.path(), &days()).unwrap();
        assert!(modified.partial);
        assert_eq!(modified.days[2].messages[&days()[2]], 2);
        let shifted = days().iter().map(|ms| ms + DAY).collect::<Vec<_>>();
        let next = cache.collect(dir.path(), &shifted).unwrap();
        assert_eq!(next.days[1].messages[&days()[2]], 2);
        assert!(next.days[2].messages.is_empty());
        fs::remove_file(&file).unwrap();
        let deleted = cache.collect(dir.path(), &shifted).unwrap();
        assert!(!deleted.partial);
        assert!(cache.files.is_empty());
        assert!(deleted.days[1].sessions.is_empty());
    }
}
