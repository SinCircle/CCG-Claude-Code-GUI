//! Search the same active transcript branch used for replay. Never index raw JSONL.
use super::*;
#[derive(Serialize, Debug)]
pub struct Hit {
    snippet: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    tool: Option<String>,
}

fn excerpt(text: &str, term: &str, tool: Option<&str>) -> Option<Hit> {
    let lower = text.to_lowercase();
    let offset = lower.find(term)?;
    let at = lower[..offset].chars().count();
    let start = at.saturating_sub(18);
    let mut rest = text.chars().skip(start);
    let mut snippet = if start > 0 {
        "…".to_owned()
    } else {
        String::new()
    };
    snippet.extend(
        rest.by_ref()
            .take(at - start + term.chars().count() + 44)
            .map(|c| if c.is_whitespace() { ' ' } else { c }),
    );
    if rest.next().is_some() {
        snippet.push('…')
    }
    Some(Hit {
        snippet,
        tool: tool.map(str::to_owned),
    })
}
fn first(rows: &[Value], term: &str) -> Option<Hit> {
    for row in rows {
        if !matches!(row["type"].as_str(), Some("assistant" | "user"))
            || row["isMeta"] == true
            || row["isSidechain"] == true
        {
            continue;
        }
        let content = &row["message"]["content"];
        if let Some(s) = content.as_str() {
            if let Some(hit) = excerpt(s, term, None) {
                return Some(hit);
            }
        }
        for block in content.as_array().into_iter().flatten() {
            match block["type"].as_str() {
                Some("text") => {
                    if let Some(hit) = block["text"].as_str().and_then(|s| excerpt(s, term, None)) {
                        return Some(hit);
                    }
                }
                Some("tool_use") => {
                    for key in ["file_path", "path", "notebook_path", "command"] {
                        if let Some(hit) = block["input"][key]
                            .as_str()
                            .and_then(|s| excerpt(s, term, block["id"].as_str()))
                        {
                            return Some(hit);
                        }
                    }
                }
                Some("tool_result") if block["is_error"] == true => {
                    let tool = block["tool_use_id"].as_str();
                    let content = &block["content"];
                    if let Some(hit) = content.as_str().and_then(|s| excerpt(s, term, tool)) {
                        return Some(hit);
                    }
                    for part in content.as_array().into_iter().flatten() {
                        if let Some(hit) =
                            part["text"].as_str().and_then(|s| excerpt(s, term, tool))
                        {
                            return Some(hit);
                        }
                    }
                }
                _ => {}
            }
        }
    }
    None
}

// A fast negative check avoids deserializing every large conversation for a rare word.
// Escaped JSON and non-ASCII case folding always fall back to the authoritative reader.
pub(super) fn candidate(path: &Path, term: &str) -> io::Result<bool> {
    if term
        .chars()
        .any(|c| c.is_control() || matches!(c, '"' | '\\') || (!c.is_ascii() && c.is_lowercase()))
    {
        return Ok(true);
    }
    let mut reader = BufReader::with_capacity(128 * 1024, File::open(path)?);
    let mut line = Vec::new();
    while reader
        .by_ref()
        .take(MAX_LINE)
        .read_until(b'\n', &mut line)?
        != 0
    {
        if line.len() as u64 == MAX_LINE && !line.ends_with(b"\n") {
            reader.skip_until(b'\n')?;
        }
        if term.bytes().any(|b| b.is_ascii_lowercase()) {
            line.make_ascii_lowercase();
        }
        if let Ok(text) = std::str::from_utf8(&line) {
            if text.contains(term) || text.contains("\\u") {
                return Ok(true);
            }
        }
        line.clear();
    }
    Ok(false)
}
fn search(root: &Path, ids: Vec<String>, term: &str) -> io::Result<HashMap<String, Hit>> {
    let mut hits = HashMap::new();
    let wanted: HashSet<_> = ids.into_iter().filter(|s| is_id(s)).collect();
    let mut paths = HashMap::new();
    for dir in project_dirs(root)? {
        let Ok(files) = fs::read_dir(dir) else {
            continue;
        };
        for entry in files.flatten() {
            let name = entry.file_name();
            let Some(id) = name
                .to_str()
                .and_then(|n| n.strip_suffix(".jsonl"))
                .filter(|id| wanted.contains(*id))
            else {
                continue;
            };
            if !entry.file_type().is_ok_and(|t| t.is_file()) {
                continue;
            }
            let path = entry.path();
            let Ok(meta) = path.symlink_metadata() else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            let time = meta.modified().unwrap_or(UNIX_EPOCH);
            if paths.get(id).is_none_or(|(t, _)| time > *t) {
                paths.insert(id.to_string(), (time, path));
            }
        }
    }
    for (id, (_, path)) in paths {
        if !candidate(&path, term).unwrap_or(true) {
            continue;
        }
        if let Ok(rows) = transcript(&path) {
            if let Some(hit) = first(&rows, term) {
                hits.insert(id, hit);
            }
        }
    }
    Ok(hits)
}
#[tauri::command]
pub async fn search_messages(
    ids: Vec<String>,
    query: String,
) -> Result<HashMap<String, Hit>, String> {
    let term = query.trim().to_lowercase();
    if term.is_empty() || term.chars().count() > 512 || ids.len() > 128 {
        return Err("invalid_search".into());
    }
    let root = projects()?;
    blocking(move || search(&root, ids, &term)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_visible_fields_only() {
        let rows = vec![
            json!({"type":"assistant","message":{"content":[{"type":"thinking","thinking":"never-index"},{"type":"text","text":"准备青柠报表"},{"type":"tool_use","name":"Edit","id":"e","input":{"file_path":"src/Export.ts","new_string":"never-index"}}]}}),
            json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"e","is_error":true,"content":[{"type":"text","text":"Missing column"}]}]}}),
            json!({"type":"user","isMeta":true,"message":{"content":"never-index"}}),
        ];
        assert!(first(&rows, "青柠报表")
            .unwrap()
            .snippet
            .contains("青柠报表"));
        assert_eq!(
            first(&rows, "export.ts").unwrap().tool.as_deref(),
            Some("e")
        );
        assert!(first(&rows, "missing column").is_some());
        assert!(first(&rows, "never-index").is_none());
    }
}
