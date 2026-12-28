use super::*;
use std::fs;

fn settings(file: &Path) -> Settings {
    let raw = files::read(file).unwrap();
    read(&Object::parse(raw.as_deref().unwrap_or("{}")).unwrap()).unwrap()
}
fn command(matcher: &str, idx: Option<Index>) -> Change {
    Change::Save {
        index: idx,
        event: "PreToolUse".into(),
        matcher: matcher.into(),
        handler: json!({"type":"command","command":"echo demo","timeout":20}),
    }
}
fn location(index: usize) -> Index {
    Index {
        event: "PreToolUse".into(),
        group: 0,
        handler: index,
    }
}
#[test]
fn edits_only_hooks_and_merges_concurrent_non_hook_changes() {
    let root = tempfile::tempdir().unwrap();
    let cwd = root.path().to_str().unwrap();
    assert!(file("", Scope::Project).is_err());
    let path = file(cwd, Scope::Local).unwrap();
    assert_eq!(path, root.path().join(".claude/settings.local.json"));
    let first = write(&path, &settings(&path).revision, command("Read", None)).unwrap();
    let other = r#""env": { "KEY": "hidden" }, "custom": 1.2300e1000"#;
    let raw = fs::read_to_string(&path)
        .unwrap()
        .replacen('{', &format!("{{{other},"), 1);
    fs::write(&path, raw).unwrap();
    let next = write(&path, &first.revision, command("Edit", Some(location(0)))).unwrap();
    assert_eq!(next.hooks["PreToolUse"][0]["matcher"], "Edit");
    assert!(fs::read_to_string(&path).unwrap().contains(other));
    assert!(!serde_json::to_string(&next).unwrap().contains("hidden"));
    assert!(
        matches!(write(&path,&first.revision,Change::Delete{index:location(0)}),Err(e) if e=="conflict")
    );
    let end = write(&path, &next.revision, Change::Delete { index: location(0) }).unwrap();
    assert_eq!(end.hooks, json!({}));
    assert!(!fs::read_to_string(&path).unwrap().contains("\"hooks\""));
    assert!(!file(cwd, Scope::Project).unwrap().exists());
}

#[test]
fn edits_one_handler_without_retargeting_siblings() {
    let mut hooks = json!({"PreToolUse":[{"matcher":"Bash","vendor":3,"hooks":[
        {"type":"command","command":"echo one"},{"type":"http","url":"https://example.org","headers":{"X-Mode":"unchanged"}}]}],
        "FutureEvent":[{"unknown":true}]});
    let original = hooks.clone();
    change_rules(&mut hooks, command("Bash", Some(location(0)))).unwrap();
    assert_eq!(hooks["PreToolUse"][0]["hooks"][0]["timeout"], 20);
    change_rules(&mut hooks, command("Write", Some(location(0)))).unwrap();
    assert_eq!(hooks["PreToolUse"][0]["matcher"], "Bash");
    assert_eq!(
        hooks["PreToolUse"][0]["hooks"][0],
        original["PreToolUse"][0]["hooks"][1]
    );
    assert_eq!(hooks["PreToolUse"][1]["matcher"], "Write");
    assert_eq!(hooks["PreToolUse"][1]["vendor"], 3);
    assert_eq!(hooks["FutureEvent"], original["FutureEvent"]);
    assert!(change_rules(
        &mut hooks,
        Change::Delete {
            index: location(22)
        }
    )
    .is_err());
}
#[test]
fn disable_enable_and_inherit_are_distinct_and_preserve_definitions() {
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("settings.json");
    let first = write(&file, &settings(&file).revision, command("", None)).unwrap();
    for (mode, expected) in [
        (Mode::Disable, Some(true)),
        (Mode::Enable, Some(false)),
        (Mode::Inherit, None),
    ] {
        let current = write(&file, &settings(&file).revision, Change::Policy { mode }).unwrap();
        assert_eq!(current.disabled, expected);
        assert_eq!(current.hooks, first.hooks);
    }
}
#[test]
fn rejects_malformed_settings_and_empty_handlers() {
    for s in [
        r#"{"hooks":[]}"#,
        r#"{"hooks":{"Stop":[],"Stop":[]}}"#,
        r#"{"disableAllHooks":"true"}"#,
    ] {
        assert!(read(&Object::parse(s).unwrap()).is_err());
    }
    for h in [
        json!({"type":"other"}),
        json!({"type":"command","command":""}),
        json!({"type":"http","url":"file:/tmp/demo"}),
        json!({"type":"mcp_tool","tool":"demo"}),
        json!({"type":"prompt","prompt":"x","timeout":0}),
    ] {
        assert!(!valid("Stop", "", &h));
    }
}
