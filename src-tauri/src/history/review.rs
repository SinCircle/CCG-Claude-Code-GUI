//! Reconstruct just the requested Claude tool calls. Never infer ownership from Git status.
use super::*;
use crate::settings::files;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use sha2::{Digest, Sha256};

#[derive(Serialize, Debug)]
pub struct Review {
    path: String,
    calls: Vec<String>,
    before: Option<String>,
    after: Option<String>,
    created: bool,
    status: &'static str,
    token: Option<String>,
}

const MAX_FILE: usize = 2 * 1024 * 1024;

// Only use edits recorded in a successful receipt. A MultiEdit can refer to
// text written by the preceding edit, so apply them in order and fail closed.
fn apply_edit(original: &str, edit: &Value) -> Option<String> {
    if edit["userModified"] == true {
        return None;
    }
    let field = |camel: &str, snake: &str| edit.get(camel).or_else(|| edit.get(snake));
    let from = field("oldString", "old_string")?.as_str()?;
    let to = field("newString", "new_string")?.as_str()?;
    if from.is_empty() {
        return None;
    }
    let all = match field("replaceAll", "replace_all") {
        None => false,
        Some(v) => v.as_bool()?,
    };
    let count = original.matches(from).count();
    if count == 0
        || (!all && count != 1)
        || (original.len() - from.len() * count).saturating_add(to.len().saturating_mul(count))
            > MAX_FILE
    {
        return None;
    }
    Some(original.replace(from, to))
}

fn rebuild(result: &Value, name: &str) -> Option<(Option<String>, String)> {
    let original = result["originalFile"].as_str();
    if result["userModified"] == true || original.is_some_and(|s| s.len() > MAX_FILE) {
        return None;
    }
    let after = match name {
        "Write" => {
            match result["type"].as_str()? {
                "create" if result.get("originalFile") == Some(&Value::Null) => {}
                "update" if original.is_some() => {}
                _ => return None,
            }
            result["content"].as_str()?.to_owned()
        }
        "Edit" => apply_edit(original?, result)?,
        "MultiEdit" => {
            let edits = result["edits"].as_array()?;
            if edits.is_empty() || edits.len() > 512 {
                return None;
            }
            let mut budget = 16 * 1024 * 1024usize;
            let mut text = original?.to_owned();
            for edit in edits {
                budget = budget.checked_sub(text.len())?;
                text = apply_edit(&text, edit)?;
            }
            text
        }
        _ => return None,
    };
    if after.len() > MAX_FILE {
        return None;
    }
    Some((original.map(str::to_owned), after))
}
fn inspect(rows: &[Value], cwd: &str, ids: &HashSet<String>) -> Vec<Review> {
    let mut files: Vec<Review> = vec![];
    let mut by_path = HashMap::new();
    let mut results = HashMap::new();
    let mut failed = HashSet::new();
    for row in rows {
        let Some(blocks) = row["message"]["content"].as_array() else {
            continue;
        };
        if row["type"] == "user" && blocks.len() == 1 {
            let block = &blocks[0];
            if block["type"] == "tool_result" {
                if let Some(call) = block["tool_use_id"].as_str() {
                    if block["is_error"] == true {
                        failed.insert(call);
                    } else {
                        results.insert(call, &row["ccg_receipt"]);
                    }
                }
            }
        }
    }
    for row in rows {
        if row["type"] != "assistant" {
            continue;
        }
        for block in row["message"]["content"].as_array().into_iter().flatten() {
            let name = block["name"].as_str().unwrap_or_default();
            if block["type"] != "tool_use"
                || !matches!(name, "Write" | "Edit" | "MultiEdit" | "NotebookEdit")
            {
                continue;
            }
            let Some(call) = block["id"].as_str() else {
                continue;
            };
            let input = &block["input"];
            let Some(raw) = input["file_path"]
                .as_str()
                .or_else(|| input["notebook_path"].as_str())
            else {
                continue;
            };
            let path = crate::documents::resolve(cwd, raw).ok();
            let label = path
                .as_ref()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_else(|| raw.to_owned());
            let key = cwd_key(&label);
            if !ids.contains(call) {
                if failed.contains(call) {
                    continue;
                }
                if let Some(&i) = by_path.get(&key) {
                    let entry: &mut Review = &mut files[i];
                    if entry.status == "ready" {
                        entry.status = "later";
                    }
                }
                continue;
            }
            let i = *by_path.entry(key.clone()).or_insert_with(|| {
                files.push(Review {
                    path: label,
                    calls: vec![],
                    before: None,
                    after: None,
                    created: false,
                    status: "ready",
                    token: None,
                });
                files.len() - 1
            });
            let entry = &mut files[i];
            entry.calls.push(call.to_owned());
            if entry.status == "later" {
                // A write outside this selection separates two requested edits.
                // Don't attribute the first partial diff to the entire file.
                entry.status = "interleaved";
                entry.before = None;
                entry.after = None;
            }
            if entry.status != "ready" {
                continue;
            }
            let change = results.get(call).and_then(|result| {
                let actual = crate::documents::resolve(cwd, result["filePath"].as_str()?).ok()?;
                if cwd_key(actual.to_str()?) != key {
                    return None;
                }
                rebuild(result, name)
            });
            let Some((old, new)) = change else {
                entry.status = "unknown";
                entry.before = None;
                entry.after = None;
                continue;
            };
            if entry.calls.len() == 1 {
                entry.created = old.is_none();
                entry.before = old;
            } else if old != entry.after || old.is_none() {
                entry.status = "interleaved";
                entry.before = None;
                entry.after = None;
                continue;
            }
            entry.after = Some(new);
        }
    }
    for f in &mut files {
        if f.status != "ready" {
            continue;
        }
        if f.before == f.after {
            f.status = "unchanged";
            continue;
        }
        let path = Path::new(&f.path);
        if !path.starts_with(cwd) || path == Path::new(cwd) || !path.is_absolute() {
            f.status = "outside";
            continue;
        }
        let Ok(current) = files::read(path) else {
            f.status = "unavailable";
            continue;
        };
        if current == f.before {
            f.status = "restored";
            continue;
        }
        if current != f.after {
            f.status = "conflict";
            continue;
        }
        // Bind confirmation to both versions, path and exact tool sequence.
        let bytes = serde_json::to_vec(&(&f.path, &f.calls, &f.before, &f.after)).unwrap();
        f.token = Some(URL_SAFE_NO_PAD.encode(Sha256::digest(bytes)));
    }
    files
}

fn when(row: &Value) -> Option<u64> {
    use time::{format_description::well_known::Rfc3339, OffsetDateTime};
    let stamp = OffsetDateTime::parse(row["timestamp"].as_str()?, &Rfc3339).ok()?;
    u64::try_from(stamp.unix_timestamp_nanos() / 1_000_000).ok()
}

// Only attribute a conflict to another chat if its own transcript confirms
// a successful write to the exact path after this turn. A filename hit alone
// (for example a Read or an approval request) is not evidence of an edit.
fn edited_later(rows: &[Value], file: &str, since: u64) -> bool {
    let mut writes = HashSet::new();
    for row in rows {
        for block in row["message"]["content"].as_array().into_iter().flatten() {
            if block["type"] == "tool_use"
                && matches!(
                    block["name"].as_str(),
                    Some("Edit" | "Write" | "MultiEdit" | "NotebookEdit")
                )
            {
                let input = &block["input"];
                let Some(path) = input["file_path"]
                    .as_str()
                    .or_else(|| input["notebook_path"].as_str())
                else {
                    continue;
                };
                let Some(id) = block["id"].as_str() else {
                    continue;
                };
                let cwd = row["cwd"].as_str().unwrap_or_default();
                if crate::documents::resolve(cwd, path)
                    .is_ok_and(|p| cwd_key(&p.to_string_lossy()) == file)
                {
                    writes.insert(id);
                }
            } else if block["type"] == "tool_result"
                && block["is_error"] != true
                && when(row).is_some_and(|t| t > since)
                && block["tool_use_id"]
                    .as_str()
                    .is_some_and(|id| writes.contains(id))
            {
                return true;
            }
        }
    }
    false
}
fn identify_conflicts(path: &Path, rows: &[Value], files: &mut [Review]) {
    if !files.iter().any(|f| f.status == "conflict") {
        return;
    }
    let Some(dir) = path.parent() else { return };
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut others = entries
        .flatten()
        .filter_map(|entry| {
            let file = entry.path();
            if file == path
                || file.extension()? != "jsonl"
                || !is_id(file.file_stem()?.to_str()?)
                || !entry.file_type().ok()?.is_file()
            {
                return None;
            }
            let at = entry
                .metadata()
                .ok()?
                .modified()
                .ok()?
                .duration_since(UNIX_EPOCH)
                .ok()?;
            Some((at.as_millis() as u64, file))
        })
        .collect::<Vec<_>>();
    others.sort_unstable_by(|a, b| b.0.cmp(&a.0));
    // Keep historical reviews bounded. If no attribution is available we
    // still reject the undo, with the generic external-change explanation.
    for f in files.iter_mut().filter(|f| f.status == "conflict").take(12) {
        let Some(last) = f.calls.last() else { continue };
        let Some(at) = rows.iter().rev().find_map(|r| {
            (r.pointer("/message/content/0/tool_use_id")?.as_str()? == last)
                .then(|| when(r))
                .flatten()
        }) else {
            continue;
        };
        let Some(name) = Path::new(&f.path).file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let term = name.to_lowercase();
        let key = cwd_key(&f.path);
        for (_, file) in others.iter().take(24).take_while(|(t, _)| *t >= at) {
            if super::search::candidate(file, &term).unwrap_or(false)
                && transcript(file).is_ok_and(|other| edited_later(&other, &key, at))
            {
                f.status = "other";
                break;
            }
        }
    }
}

fn review(root: &Path, id: &str, calls: Vec<String>) -> io::Result<Vec<Review>> {
    if calls.is_empty() || calls.len() > 512 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let path = locate(root, id)?;
    let session = summary(&path, id, &mut Vec::new())?.ok_or(io::ErrorKind::NotFound)?;
    let ids = calls.into_iter().collect::<HashSet<_>>();
    let rows = transcript_for(&path, Some(&ids))?;
    let mut files = inspect(&rows, &session.cwd, &ids);
    let mut seen = HashSet::new();
    if !files
        .iter()
        .flat_map(|f| &f.calls)
        .all(|call| seen.insert(call))
        || seen.len() != ids.len()
    {
        return Err(io::ErrorKind::InvalidData.into());
    }
    identify_conflicts(&path, &rows, &mut files);
    Ok(files)
}

#[tauri::command]
pub async fn review_changes(id: String, calls: Vec<String>) -> Result<Vec<Review>, String> {
    let root = projects()?;
    blocking(move || review(&root, &id, calls)).await
}

// No caller-supplied path or replacement text. Recheck both the active branch and
// the working file after the user confirms; the writer also compares before swap.
fn undo(files: Vec<Review>, token: &str) -> Result<(), String> {
    let f = files
        .into_iter()
        .find(|f| f.status == "ready" && f.token.as_deref() == Some(token))
        .ok_or("conflict")?;
    let path = Path::new(&f.path);
    let after = f.after.as_deref().ok_or("conflict")?;
    match f.before {
        Some(before) => files::write(path, Some(after), &before),
        None if f.created => files::recycle_checked(path, Some(after)),
        _ => Err("conflict".into()),
    }
}

#[tauri::command]
pub async fn undo_change(id: String, calls: Vec<String>, token: String) -> Result<(), String> {
    let root = projects()?;
    tauri::async_runtime::spawn_blocking(move || {
        let files = review(&root, &id, calls).map_err(|_| "conflict")?;
        undo(files, &token)
    })
    .await
    .map_err(|_| "conflict")?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn edit(call: &str, path: &Path, original: &str, old: &str, new: &str) -> [Value; 2] {
        [
            json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":call,"name":"Edit","input":{"file_path":path}}]}}),
            json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":call}]},"ccg_receipt":{"filePath":path,"originalFile":original,"oldString":old,"newString":new}}),
        ]
    }
    #[test]
    fn merged_changes_restore_only_original_file_and_recheck_disk() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_str().unwrap();
        let path = dir.path().join("source.ts");
        let ids = HashSet::from(["one".to_owned(), "two".to_owned()]);
        let mut rows = edit("one", &path, "user\r\nalpha", "alpha", "beta").to_vec();
        rows.extend(edit("two", &path, "user\r\nbeta", "beta", "gamma"));
        fs::write(&path, "user\r\ngamma").unwrap();
        let result = inspect(&rows, root, &ids);
        assert_eq!(result.len(), 1);
        assert_eq!(result[0].before.as_deref(), Some("user\r\nalpha"));
        assert_eq!(result[0].after.as_deref(), Some("user\r\ngamma"));
        let token = result[0].token.clone().unwrap();
        fs::write(&path, "different session").unwrap();
        assert!(undo(result, &token).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "different session");
        assert_eq!(inspect(&rows, root, &ids)[0].status, "conflict");
        fs::write(&path, "user\r\ngamma").unwrap();
        assert!(undo(inspect(&rows, root, &ids), "wrong").is_err());
        undo(inspect(&rows, root, &ids), &token).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "user\r\nalpha");
        assert_eq!(inspect(&rows, root, &ids)[0].status, "restored");
        rows.extend(edit("three", &path, "user\r\ngamma", "gamma", "later"));
        assert_eq!(inspect(&rows, root, &ids)[0].status, "later");
    }
    #[test]
    fn multi_edit_replays_receipts_in_order_and_never_guesses_missing_edits() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.txt");
        let root = dir.path().to_str().unwrap();
        let old = "alpha\nrepeat\nrepeat\nomega\n";
        let new = "first\nx\nx\nlast\n";
        let ids = HashSet::from(["batch".into(), "finish".into()]);
        let mut rows = edit("batch", &path, old, "alpha", "tmp").to_vec();
        rows[0]["message"]["content"][0]["name"] = json!("MultiEdit");
        rows[1]["ccg_receipt"] = json!({"filePath":path, "originalFile":old, "edits":[
            {"oldString":"alpha","newString":"tmp"},
            {"old_string":"repeat","new_string":"x","replace_all":true},
            {"oldString":"tmp","newString":"first"}
        ]});
        rows.extend(edit(
            "finish",
            &path,
            "first\nx\nx\nomega\n",
            "omega",
            "last",
        ));
        fs::write(&path, new).unwrap();
        let result = inspect(&rows, root, &ids);
        assert_eq!(result.len(), 1);
        assert_eq!(result[0].before.as_deref(), Some(old));
        assert_eq!(result[0].after.as_deref(), Some(new));
        let token = result[0].token.clone().unwrap();
        undo(result, &token).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), old);
        rows[1]["ccg_receipt"]["edits"][1]["replace_all"] = json!(false);
        assert_eq!(inspect(&rows, root, &ids)[0].status, "unknown");
        rows[1]["ccg_receipt"]["edits"] = Value::Null;
        assert_eq!(inspect(&rows, root, &ids)[0].status, "unknown");
    }
    #[test]
    fn a_failed_edit_does_not_hide_a_later_change_but_an_outside_write_does() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_str().unwrap();
        let path = dir.path().join("test.txt");
        let ids = HashSet::from(["first".into(), "last".into()]);
        let mut rows = edit("first", &path, "a\nb\nc", "a", "A").to_vec();
        rows.extend(edit("retry", &path, "A\nb\nc", "b", "B"));
        rows[3]["message"]["content"][0]["is_error"] = json!(true);
        rows.extend(edit("last", &path, "A\nb\nc", "c", "C"));
        fs::write(&path, "A\nb\nC").unwrap();
        let result = inspect(&rows, root, &ids);
        assert_eq!(result[0].status, "ready");
        assert_eq!(result[0].after.as_deref(), Some("A\nb\nC"));
        rows[3]["message"]["content"][0]["is_error"] = json!(false);
        let result = inspect(&rows, root, &ids);
        assert_eq!(result[0].status, "interleaved");
        assert!(result[0].after.is_none() && result[0].token.is_none());
    }
    #[test]
    fn interleaved_unverified_and_outside_files_are_read_only() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_str().unwrap();
        let path = dir.path().join("src.ts");
        let ids = HashSet::from(["one".to_owned(), "two".to_owned()]);
        let mut rows = edit("one", &path, "a", "a", "b").to_vec();
        rows.extend(edit("two", &path, "manual b", "b", "c"));
        let result = inspect(&rows, root, &ids);
        assert_eq!(result[0].status, "interleaved");
        assert!(result[0].token.is_none());
        assert_eq!(
            inspect(&rows[..2], dir.path().join("sub").to_str().unwrap(), &ids)[0].status,
            "outside"
        );
        rows[1]["ccg_receipt"] = Value::Null;
        assert_eq!(inspect(&rows, root, &ids)[0].status, "unknown");
        let repeated = edit("one", &path, "a a", "a", "b");
        assert_eq!(inspect(&repeated, root, &ids)[0].status, "unknown");
    }
    #[test]
    fn create_requires_an_explicit_empty_baseline() {
        let mut receipt = json!({"type":"create","content":"new"});
        assert!(rebuild(&receipt, "Write").is_none());
        receipt["originalFile"] = Value::Null;
        assert_eq!(rebuild(&receipt, "Write"), Some((None, "new".into())));
        receipt["userModified"] = Value::Bool(true);
        assert!(rebuild(&receipt, "Write").is_none());
    }
    #[test]
    fn other_chat_requires_later_successful_edit_at_same_path() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("export.ts");
        let mut rows = edit("one", &path, "old", "old", "new");
        let key = cwd_key(path.to_str().unwrap());
        rows[1]["timestamp"] = json!("2026-01-01T00:00:00Z");
        assert!(edited_later(&rows, &key, 0));
        assert!(!edited_later(&rows, &key, u64::MAX));
        assert!(!edited_later(&rows, "d:/another/export.ts", 0));
        rows[1]["message"]["content"][0]["is_error"] = json!(true);
        assert!(!edited_later(&rows, &key, 0));
    }
}
