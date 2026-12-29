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
const PREVIEW_LIMIT: usize = 3;

fn tool_hit(block: &Value, term: &str) -> Option<Hit> {
    match block["type"].as_str()? {
        "tool_use" => ["file_path", "path", "notebook_path", "command"]
            .into_iter()
            .find_map(|key| excerpt(block["input"][key].as_str()?, term, block["id"].as_str())),
        "tool_result" if block["is_error"] == true => {
            let tool = block["tool_use_id"].as_str();
            let body = &block["content"];
            if let Some(text) = body.as_str() {
                return excerpt(text, term, tool);
            }
            body.as_array()?
                .iter()
                .find_map(|part| excerpt(part["text"].as_str()?, term, tool))
        }
        _ => None,
    }
}

fn user_text(body: &Value) -> Option<String> {
    let text = match body.as_str() {
        Some(s) => s.trim().to_owned(),
        None => body
            .as_array()?
            .iter()
            .filter(|b| b["type"] == "text")
            .filter_map(|b| b["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_owned(),
    };
    if text.is_empty()
        || [
            "<local-command-",
            "<task-notification>",
            "<system-reminder>",
            "<ide_",
            "[Request interrupted by user",
            "This session is being continued from a previous conversation",
        ]
        .iter()
        .any(|prefix| text.starts_with(prefix))
    {
        return None;
    }
    // Match the slash command shown in the bubble, not the CLI envelope.
    if text.starts_with("<command-name>") || text.starts_with("<command-message>") {
        let name = text
            .split_once("<command-name>")?
            .1
            .split_once("</command-name>")?
            .0;
        let args = text
            .split_once("<command-args>")
            .and_then(|(_, a)| a.split_once("</command-args>"))
            .map_or("", |(a, _)| a);
        return Some(format!("{name} {args}").trim().to_owned());
    }
    Some(text)
}

// Keep only a few previews per chat. Until the next real prompt, a later
// tool can still turn assistant prose into an intermediate progress update.
fn previews(rows: &[Value], term: &str, include_process: bool) -> Vec<Hit> {
    let mut hits = Vec::<Hit>::new();
    let mut confirmed = 0;
    let mut seen = HashSet::new();
    for row in rows {
        if confirmed == PREVIEW_LIMIT || (include_process && hits.len() == PREVIEW_LIMIT) {
            break;
        }
        if row["isMeta"] == true
            || row["isSynthetic"] == true
            || row["isCompactSummary"] == true
            || row["isSidechain"] == true
            || row["parent_tool_use_id"]
                .as_str()
                .is_some_and(|s| !s.is_empty())
        {
            continue;
        }
        let (user, body, id) = match row["type"].as_str() {
            Some("user") => (true, &row["message"]["content"], row["uuid"].as_str()),
            Some("assistant") => (false, &row["message"]["content"], row["uuid"].as_str()),
            Some("attachment")
                if row["attachment"]["type"] == "queued_command"
                    && row["attachment"]["commandMode"] == "prompt" =>
            {
                (
                    true,
                    &row["attachment"]["prompt"],
                    row["attachment"]["source_uuid"]
                        .as_str()
                        .or(row["uuid"].as_str()),
                )
            }
            _ => continue,
        };
        if id.is_some_and(|id| !seen.insert(id)) {
            continue;
        }
        let blocks = body.as_array().map_or(&[][..], Vec::as_slice);
        if !include_process {
            if row["message"]["stop_reason"] == "tool_use"
                || row["ccgPendingWork"].is_string()
                || blocks.iter().any(|b| {
                    matches!(
                        b["type"].as_str(),
                        Some("tool_use" | "tool_result" | "server_tool_use")
                    )
                })
            {
                hits.truncate(confirmed);
                if !user {
                    continue;
                }
            }
            if row["isApiErrorMessage"] == true
                || row["error"] == true
                || row["message"]["model"] == "<synthetic>"
            {
                continue;
            }
        }
        if user {
            if let Some(text) = user_text(body) {
                if hits.len() < PREVIEW_LIMIT {
                    if let Some(hit) = excerpt(&text, term, None) {
                        hits.push(hit);
                    }
                }
                confirmed = hits.len();
            }
        } else if hits.len() < PREVIEW_LIMIT {
            if let Some(hit) = body.as_str().and_then(|s| excerpt(s, term, None)) {
                hits.push(hit);
            }
        }
        for block in blocks {
            if hits.len() == PREVIEW_LIMIT {
                break;
            }
            let hit = if !user && block["type"] == "text" {
                block["text"].as_str().and_then(|s| excerpt(s, term, None))
            } else if include_process {
                tool_hit(block, term)
            } else {
                None
            };
            if let Some(hit) = hit {
                if hit.tool.is_none() || !hits.iter().any(|h| h.tool == hit.tool) {
                    hits.push(hit);
                }
            }
        }
    }
    hits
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
fn search(
    root: &Path,
    ids: Vec<String>,
    term: &str,
    include_process: bool,
) -> io::Result<HashMap<String, Vec<Hit>>> {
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
            let matches = previews(&rows, term, include_process);
            if !matches.is_empty() {
                hits.insert(id, matches);
            }
        }
    }
    Ok(hits)
}
#[tauri::command]
pub async fn search_messages(
    ids: Vec<String>,
    query: String,
    include_process: Option<bool>,
) -> Result<HashMap<String, Vec<Hit>>, String> {
    let term = query.trim().to_lowercase();
    if term.is_empty() || term.chars().count() > 512 || ids.len() > 128 {
        return Err("invalid_search".into());
    }
    let root = projects()?;
    blocking(move || search(&root, ids, &term, include_process.unwrap_or(false))).await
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
        for term in ["青柠报表", "export.ts", "missing column", "never-index"] {
            assert!(previews(&rows, term, false).is_empty());
        }
        assert!(previews(&rows, "青柠报表", true)[0]
            .snippet
            .contains("青柠报表"));
        assert_eq!(
            previews(&rows, "export.ts", true)[0].tool.as_deref(),
            Some("e")
        );
        assert_eq!(
            previews(&rows, "missing column", true)[0].tool.as_deref(),
            Some("e")
        );
        assert!(previews(&rows, "never-index", true).is_empty());
    }

    #[test]
    fn default_previews_follow_real_prompts_and_reports() {
        let rows = vec![
            json!({"type":"user","message":{"content":"关键词 用户"}}),
            json!({"type":"assistant","message":{"content":"关键词 进行中"}}),
            json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":"x","input":{"command":"关键词 命令"}}]}}),
            json!({"type":"user","message":{"content":[{"type":"tool_result","content":"关键词 工具输出"}]}}),
            json!({"type":"user","isCompactSummary":true,"message":{"content":"关键词 压缩"}}),
            json!({"type":"assistant","parent_tool_use_id":"x","message":{"content":"关键词 子线程"}}),
            json!({"type":"assistant","message":{"content":[{"type":"text","text":"关键词 答复"}]}}),
            json!({"type":"user","message":{"content":"<local-command-stdout>关键词 输出</local-command-stdout>"}}),
            json!({"type":"attachment","attachment":{"type":"queued_command","commandMode":"prompt","source_uuid":"u","prompt":"关键词 补充"}}),
            json!({"type":"user","uuid":"u","message":{"content":"关键词 补充"}}),
            json!({"type":"assistant","message":{"content":"关键词 再答"}}),
        ];
        let found = previews(&rows, "关键词", false);
        let snippets: Vec<_> = found.iter().map(|h| h.snippet.as_str()).collect();
        assert_eq!(snippets, ["关键词 用户", "关键词 答复", "关键词 补充"]);
        assert_eq!(previews(&rows, "补充", false).len(), 1);
        assert!(previews(&rows, "工具输出", true).is_empty());
        assert!(previews(&rows, "再答", false).len() == 1);
    }
}
