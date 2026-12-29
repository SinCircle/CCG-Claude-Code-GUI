use super::*;
use std::time::SystemTime;

const ID: &str = "01234567-89ab-4cde-a012-abcdef012345";

#[test]
fn first_run_update_preserves_the_unopened_destination() {
    for args in [
        vec!["--global"],
        vec!["--new", "first project"],
        vec!["--cwd", "测试", "--continue"],
        vec!["--resume", ID],
        vec!["--resume", "session title"],
        vec!["--resume"],
    ] {
        let original = parse_at(args.into_iter().map(String::from), Path::new(r"D:\start"));
        let expected = (original.mode, original.cwd.clone(), original.id.clone());
        let next = parse_at(original.into_args().into_iter(), Path::new(r"C:\other"));
        assert_eq!((next.mode, next.id), (expected.0, expected.2));
        if next.mode != "global" {
            assert_eq!(next.cwd, expected.1);
        }
    }
}

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = env::temp_dir().join(format!("ccg-history-{}-{nonce}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn references_only_use_existing_history_files() {
    let temp = Temp::new();
    let project = temp.0.join("项目 A");
    fs::create_dir(&project).unwrap();
    let file = project.join(format!("{ID}.jsonl"));
    assert!(reference_path(&temp.0, ID).is_err());
    fs::write(&file, "not parsed during a drag").unwrap();
    assert_eq!(reference_path(&temp.0, ID).unwrap(), file);
    assert!(reference_path(&temp.0, &format!("../{ID}")).is_err());
}

#[test]
fn skill_history_titles_use_the_command_and_skip_injected_text() {
    let mut meta = Meta::default();
    meta.accept(
        &json!({"type":"user","isSynthetic":true,"message":{"content":"Skill instructions"}}),
    );
    assert!(!meta.has_user);
    assert_eq!(
        title_line(
            "<command-message>sample</command-message>\n<command-name>/sample</command-name>"
        ),
        "/sample"
    );
}

#[test]
fn launch_modes() {
    let parse = |args: &[&str]| parse_args(args.iter().map(|&s| s.to_string()));
    assert_eq!(parse(&[]).mode, "global");
    assert_eq!(parse(&["--cwd", "D:/repo"]).mode, "new");
    assert_eq!(parse(&["D:/repo"]).mode, "new");
    assert_eq!(parse(&["--new"]).mode, "new");
    assert_eq!(parse(&["-c", "--cwd", "D:/repo"]).mode, "continue");
    assert_eq!(parse(&["--cwd", "D:/repo", "-r"]).mode, "resume");
    assert_eq!(
        parse(&["--cwd", "D:/repo", "-r", ID]).id.as_deref(),
        Some(ID)
    );
    assert_eq!(parse(&["--cwd", "D:/repo", "--global"]).mode, "global");
    #[cfg(windows)]
    {
        assert_eq!(parse(&["--cwd", r"D:\\."]).cwd, r"D:\");
        assert_eq!(parse(&["--cwd", r"D:\Work space\."]).cwd, r"D:\Work space");
    }
}

#[test]
fn forwarded_launch_uses_callers_directory_and_ignores_focus_only() {
    let cwd = r"D:\Work space\当前";
    let send = |args: &[&str]| {
        let argv = std::iter::once(r"C:\Apps\ccg.exe")
            .chain(args.iter().copied())
            .map(str::to_owned)
            .collect();
        forwarded(argv, cwd)
    };
    assert!(send(&[]).is_none());
    let request = send(&["--cwd", r"..\other project", "-r", ID]).unwrap();
    assert_eq!(request.mode, "resume");
    assert_eq!(request.id.as_deref(), Some(ID));
    assert_eq!(request.cwd, r"D:\Work space\other project");
    assert_eq!(send(&["-c"]).unwrap().cwd, cwd);
    assert_eq!(send(&["-r"]).unwrap().cwd, cwd);
    assert_eq!(send(&["--new"]).unwrap().cwd, cwd);
    assert_eq!(send(&["child"]).unwrap().cwd, format!(r"{cwd}\child"));
    assert_eq!(send(&["--cwd", r"E:\."]).unwrap().cwd, r"E:\");
    assert_eq!(send(&["--global"]).unwrap().mode, "global");
    assert!(forwarded(vec!["ccg".into(), "-r".into()], "").is_none());
}

#[test]
fn valid_ids_only() {
    assert!(is_id(ID));
    assert!(!is_id("123456781111111111111111111111111111"));
    assert!(!is_id("..\\..\\..\\test"));
    assert!(!is_id(&format!("{ID}.jsonl")));
    assert!(locate(Path::new("not-a-directory"), "../../secret").is_err());
}

#[test]
fn resume_metadata_does_not_advance_history_or_reorder_chats() {
    let temp = Temp::new();
    let dir = temp.0.join("project");
    fs::create_dir(&dir).unwrap();
    let other = "12345678-0000-0000-0000-000000000000";
    let prompt = |at: &str| json!({"type":"user","cwd":"D:/demo","timestamp":at,"message":{"content":"hello"}});
    fs::write(
        dir.join(format!("{other}.jsonl")),
        prompt("2025-01-02T00:00:00Z").to_string(),
    )
    .unwrap();
    let path = dir.join(format!("{ID}.jsonl"));
    let mut rows = vec![
        prompt("2024-12-31T21:22:33Z"),
        json!({"type":"assistant","message":{"content":"done"},"timestamp":"2025-01-01T08:00:00.123+08:00"}),
    ];
    let save = |rows: &[Value]| {
        fs::write(
            &path,
            rows.iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap()
    };
    save(&rows);
    assert_eq!(
        sessions(&temp.0, None).unwrap()[1].updated,
        1_735_689_600_123
    );
    let later = "2025-01-03T00:00:00Z";
    rows.extend([
        json!({"type":"system","subtype":"turn_duration","timestamp":later}),
        json!({"type":"assistant","isSidechain":true,"timestamp":later}),
        json!({"type":"user","isMeta":true,"timestamp":later}),
        json!({"type":"user","isSynthetic":true,"timestamp":later}),
        json!({"type":"user","isCompactSummary":true,"timestamp":later}),
        json!({"type":"user","timestamp":"not a date"}),
        json!({"type":"custom-title","customTitle":"new title"}),
        json!({"type":"tools-used","timestamp":later}),
        json!({"type":"api-request-route","timestamp":later}),
    ]);
    save(&rows);
    let result = sessions(&temp.0, None).unwrap();
    assert_eq!(result[0].id, other);
    assert_eq!(result[1].title, "new title");
    assert_eq!(result[1].updated, 1_735_689_600_123);
    rows.push(prompt(later));
    save(&rows);
    let result = sessions(&temp.0, None).unwrap();
    assert_eq!(result[0].id, ID);
    assert_eq!(result[0].updated, 1_735_862_400_000);
}

#[test]
fn oversized_messages_and_metadata_do_not_hide_last_activity() {
    let temp = Temp::new();
    let file = temp.0.join("history.jsonl");
    let first = json!({"type":"user","cwd":"D:/demo","timestamp":"2024-12-31T00:00:00Z","message":{"content":"hello"}});
    let response = json!({"type":"assistant","message":{"content":"x".repeat(TAIL*2)},"timestamp":"2025-01-01T00:00:00.456Z"});
    let metadata = json!({"type":"api-request-blob","request":"x".repeat(TAIL+150),"timestamp":"2025-01-02T00:00:00Z"});
    let mut buf = Vec::new();
    for suffix in [String::new(), format!("{metadata}\n{{\"type\":\"user\"")] {
        fs::write(&file, format!("{first}\n{response}\n{suffix}")).unwrap();
        assert_eq!(
            summary(&file, ID, &mut buf).unwrap().unwrap().updated,
            1_735_689_600_456
        );
    }
}

#[test]
fn legacy_history_without_message_times_uses_file_time() {
    let temp = Temp::new();
    let file = temp.0.join("history.jsonl");
    fs::write(
        &file,
        json!({"type":"user","cwd":"D:/demo","message":{"content":"hello"}}).to_string(),
    )
    .unwrap();
    let at = file
        .metadata()
        .unwrap()
        .modified()
        .unwrap()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    assert_eq!(
        summary(&file, ID, &mut Vec::new())
            .unwrap()
            .unwrap()
            .updated,
        at
    );
}

#[test]
fn list_filters_nested_files_and_reads_large_first_prompt() {
    let temp = Temp::new();
    let dir = temp.0.join("project");
    let subagent = dir.join(ID).join("subagents");
    fs::create_dir_all(&subagent).unwrap();
    let path = dir.join(format!("{ID}.jsonl"));
    let row = json!({"type":"user","entrypoint":"sdk-cli","sessionId":ID,"cwd":"D:/中文 项目","message":{"content":[{"type":"image","source":{"data":"c".repeat(2*HEAD)}},{"type":"text","text":"补全 @ 文件\n内容"}]}});
    fs::write(&path, format!("{row}\n")).unwrap();
    fs::write(
        subagent.join("12345678-0000-0000-0000-000000000000.jsonl"),
        format!("{row}\n"),
    )
    .unwrap();
    let all = sessions(&temp.0, None).unwrap();
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].title, "补全 @ 文件");
    assert_eq!(all[0].entrypoint, "sdk-cli");
    assert!(sessions(&temp.0, Some("d:/another")).unwrap().is_empty());
    let payload = [
        row,
        json!({"type":"api-request-blob","message":"s".repeat(TAIL+1)}),
        json!({"type":"custom-title","customTitle":"指定标题","sessionId":ID}),
        json!({"type":"ai-title","aiTitle":"Generated title","sessionId":ID}),
    ]
    .iter()
    .map(Value::to_string)
    .collect::<Vec<_>>()
    .join("\n");
    fs::write(&path, payload).unwrap();
    assert_eq!(
        sessions(&temp.0, Some("d:\\中文 项目\\")).unwrap()[0].title,
        "指定标题"
    );
    assert_eq!(locate(&temp.0, ID).unwrap(), path);
}

#[test]
fn branch_skips_abandoned_turn_and_keeps_parallel_tools_across_compaction() {
    let rows = [
        json!({"type":"user","uuid":"root","parentUuid":null}),
        json!({"type":"assistant","uuid":"old","parentUuid":"root","message":{"id":"discarded"}}),
        json!({"type":"user","uuid":"abandoned","parentUuid":"old"}),
        json!({"type":"assistant","uuid":"a","parentUuid":"root","message":{"id":"m","content":[{"type":"tool_use","id":"ta"}]}}),
        json!({"type":"assistant","uuid":"b","parentUuid":"a","message":{"id":"m","content":[{"type":"tool_use","id":"tb"}]}}),
        json!({"type":"user","uuid":"first","parentUuid":"a","message":{"content":[{"type":"tool_result","tool_use_id":"ta"}]}}),
        json!({"type":"user","uuid":"second","parentUuid":"b","message":{"content":[{"type":"tool_result","tool_use_id":"tb"}]}}),
        json!({"type":"system","uuid":"compact","parentUuid":null,"logicalParentUuid":"second","subtype":"compact_boundary"}),
        json!({"type":"user","uuid":"summary","parentUuid":"compact","isCompactSummary":true}),
        json!({"type":"assistant","uuid":"final","parentUuid":"summary"}),
    ];
    let selected = active_branch(&rows);
    assert_eq!(selected, HashSet::from([0, 3, 4, 5, 6, 7, 8, 9]));
}

#[test]
fn manual_compact_recovers_the_kept_tail_without_reviving_other_branches() {
    let mut rows = [
        json!({"type":"user","uuid":"u","parentUuid":null}),
        json!({"type":"assistant","uuid":"a","parentUuid":"u"}),
        json!({"type":"system","subtype":"stop_hook_summary","uuid":"hook","parentUuid":"a"}),
        json!({"type":"assistant","uuid":"discarded","parentUuid":"u"}),
        json!({"type":"system","uuid":"cut","subtype":"compact_boundary","parentUuid":null,
               "logicalParentUuid":"missing-command","compactMetadata":{"trigger":"manual",
                "preservedMessages":{"anchorUuid":"summary","uuids":["a","hook"]},
                "preservedSegment":{"tailUuid":"discarded"}}}),
        json!({"type":"user","uuid":"summary","isCompactSummary":true,"parentUuid":"cut"}),
        json!({"type":"user","uuid":"next","parentUuid":"summary"}),
        json!({"type":"assistant","uuid":"answer","parentUuid":"next"}),
    ];
    let expected = HashSet::from([0, 1, 2, 4, 5, 6, 7]);
    assert_eq!(active_branch(&rows), expected);
    rows[4]["compactMetadata"] = json!({"preservedSegment":{"tailUuid":"hook"}});
    assert_eq!(active_branch(&rows), expected);
    rows[4]["parentUuid"] = json!("not-saved");
    rows[4]["logicalParentUuid"] = json!("hook");
    rows[4]["compactMetadata"] = json!({"preservedSegment":{"tailUuid":"discarded"}});
    assert_eq!(active_branch(&rows), expected);
}

#[test]
fn repeated_compaction_only_resolves_older_copies_of_the_same_id() {
    let rows = [
        json!({"type":"user","uuid":"u"}),
        json!({"type":"assistant","uuid":"a","parentUuid":"u"}),
        json!({"type":"system","uuid":"cut","subtype":"compact_boundary","logicalParentUuid":"a"}),
        json!({"type":"user","uuid":"s","parentUuid":"cut","isCompactSummary":true}),
        json!({"type":"assistant","uuid":"a","parentUuid":"s"}),
        json!({"type":"user","uuid":"next","parentUuid":"a"}),
        json!({"type":"system","uuid":"second","subtype":"compact_boundary",
               "compact_metadata":{"preserved_messages":{"uuids":["next","missing"]}}}),
        json!({"type":"user","uuid":"s2","parentUuid":"second","isCompactSummary":true}),
    ];
    assert_eq!(active_branch(&rows), (0..rows.len()).collect());
}

#[test]
fn full_compaction_falls_back_to_the_active_cursor_only() {
    let temp = Temp::new();
    let path = temp.0.join("log");
    for (rewind, expected) in [
        (Value::Null, vec!["q", "a", "next", "cut", "s"]),
        (
            json!({"type":"last-prompt","rewound":true,"leafUuid":"a"}),
            vec!["q", "a", "cut", "s"],
        ),
        (
            json!({"type":"last-prompt","rewound":true,"leafUuid":null}),
            vec!["cut", "s"],
        ),
    ] {
        let rows = [
            json!({"type":"user","uuid":"q"}),
            json!({"type":"assistant","uuid":"a","parentUuid":"q"}),
            json!({"type":"user","uuid":"next","parentUuid":"a"}),
            rewind,
            json!({"type":"system","uuid":"cut","subtype":"compact_boundary","logicalParentUuid":"missing"}),
            json!({"type":"user","uuid":"s","isCompactSummary":true,"parentUuid":"cut"}),
        ];
        fs::write(
            &path,
            rows.iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();
        let output = transcript(&path).unwrap();
        let actual: Vec<_> = output.iter().map(|v| v["uuid"].as_str().unwrap()).collect();
        assert_eq!(actual, expected);
    }
}

#[test]
fn rewind_replay_honors_the_cursor_until_a_new_turn() {
    let temp = Temp::new();
    let path = temp.0.join("log");
    let mut log = String::new();
    let mut append = |lines: &[Value]| {
        for line in lines {
            log.push_str(&line.to_string());
            log.push('\n');
        }
        fs::write(&path, &log).unwrap();
        transcript(&path)
            .unwrap()
            .into_iter()
            .map(|row| row["uuid"].clone())
            .collect::<Vec<_>>()
    };
    let before_send = append(&[
        json!({"type":"user","uuid":"first","parentUuid":null}),
        json!({"type":"assistant","uuid":"reply","parentUuid":"first"}),
        json!({"type":"attachment","uuid":"context","parentUuid":"reply"}),
        json!({"type":"user","uuid":"old","parentUuid":"context"}),
        json!({"type":"assistant","uuid":"discarded","parentUuid":"old"}),
        json!({"type":"last-prompt","leafUuid":"reply","rewound":true,"cutUuid":"old"}),
        json!({"type":"last-prompt","leafUuid":"reply","lastPrompt":"old"}),
        json!({"type":"user","uuid":"side","isSidechain":true}),
    ]);
    assert_eq!(before_send, ["first", "reply"]);
    let after_send = append(&[
        json!({"type":"user","uuid":"revised","parentUuid":"context"}),
        json!({"type":"assistant","uuid":"answer","parentUuid":"revised"}),
    ]);
    assert_eq!(after_send, ["first", "reply", "revised", "answer"]);
    assert!(append(&[
        json!({"type":"last-prompt","leafUuid":"reply","rewound":true,"cutUuid":"revised"}),
        json!({"type":"last-prompt","leafUuid":null,"rewound":true,"cutUuid":"first"}),
        json!({"type":"last-prompt","lastPrompt":"first"}),
    ])
    .is_empty());
}

#[test]
fn no_sidechain_or_request_payloads_on_replay() {
    let temp = Temp::new();
    let path = temp.0.join("log");
    let jsonl=[
        json!({"type":"user","uuid":"1","message":{"content":"Hello"}}),
        json!({"type":"api-request","params":"hidden"}),
        json!({"type":"assistant","isSidechain":true,"uuid":"side","parentUuid":"1"}),
        json!({"type":"assistant","parentUuid":"1","uuid":"2","message":{"content":[{"type":"thinking","signature":"hidden"},{"type":"text","text":"Hi!"}]}}),
        json!({"type":"user","uuid":"3","parentUuid":"2","toolUseResult":"hidden","message":{"content":[{"type":"tool_result","content":"a".repeat(300000)}]}}),
    ].iter().map(Value::to_string).collect::<Vec<_>>().join("\n");
    fs::write(&path, format!("{jsonl}\n{{")).unwrap();
    let rows = transcript(&path).unwrap();
    assert_eq!(rows.len(), 4);
    assert_eq!(rows[0]["type"], "ccg_notice");
    assert_eq!(
        rows[0]["text"],
        "History preview · skipped incomplete or oversized records"
    );
    assert_eq!(rows[1]["uuid"], "1");
    assert_eq!(rows[2]["message"]["content"][1]["text"], "Hi!");
    assert!(!serde_json::to_string(&rows).unwrap().contains("hidden"));
    assert!(
        rows[3]["message"]["content"][0]["content"]
            .as_str()
            .unwrap()
            .len()
            < 300000
    );
}

#[test]
fn replay_keeps_only_public_command_output_on_the_selected_branch() {
    let temp = Temp::new();
    let path = temp.0.join("log");
    let rows = [
        json!({"type":"user","uuid":"root","message":{"content":"question"}}),
        json!({"type":"assistant","uuid":"answer","parentUuid":"root","message":{"content":"answer"}}),
        json!({"type":"user","uuid":"cmd","parentUuid":"answer","message":{"content":"/autocompact 300k"}}),
        json!({"type":"system","subtype":"local_command","uuid":"out","parentUuid":"cmd","content":"<local-command-stdout>Updated</local-command-stdout>","commandRun":{"args":"private"}}),
        json!({"type":"system","subtype":"local_command","uuid":"stale","parentUuid":"root","content":"<local-command-stdout>private</local-command-stdout>"}),
    ];
    let log = rows
        .iter()
        .map(Value::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&path, &log).unwrap();
    let replay = transcript(&path).unwrap();
    assert_eq!(replay.len(), 4);
    assert_eq!(replay[3]["content"], rows[3]["content"]);
    assert!(!serde_json::to_string(&replay).unwrap().contains("private"));

    let mut log = log;
    for row in [
        json!({"type":"system","subtype":"local_command","uuid":"raw","parentUuid":"out","content":"private"}),
        json!({"type":"system","subtype":"local_command","uuid":"meta","parentUuid":"raw","isMeta":true,"content":"<local-command-stdout>private</local-command-stdout>"}),
        json!({"type":"user","uuid":"retry","parentUuid":"meta","message":{"content":"/model"}}),
        json!({"type":"system","subtype":"local_command","uuid":"err","parentUuid":"retry","content":"<local-command-stderr>Oops</local-command-stderr>"}),
    ] {
        log.push('\n');
        log.push_str(&row.to_string());
    }
    fs::write(&path, log).unwrap();
    let replay = transcript(&path).unwrap();
    assert_eq!(replay.len(), 6);
    assert_eq!(replay[5]["uuid"], "err");
    assert!(!serde_json::to_string(&replay).unwrap().contains("private"));
}

#[test]
fn goal_replay_follows_the_branch_and_keeps_the_last_check_without_hook_details() {
    let temp = Temp::new();
    let path = temp.0.join("log");
    let rows = [
        json!({"type":"user","uuid":"root","message":{"content":"start"}}),
        json!({"type":"attachment","uuid":"old","parentUuid":"root","attachment":{"type":"goal_status","condition":"abandoned","met":false}}),
        json!({"type":"attachment","uuid":"set","parentUuid":"root","attachment":{"type":"goal_status","condition":"完善世界观","met":false,"sentinel":true}}),
        json!({"type":"user","uuid":"cmd","parentUuid":"set","message":{"content":"/goal 完善世界观"}}),
        json!({"type":"assistant","uuid":"done","parentUuid":"cmd","message":{"content":"完成"}}),
        json!({"type":"system","uuid":"hook","parentUuid":"done","subtype":"stop_hook_summary"}),
        json!({"type":"attachment","uuid":"met","parentUuid":"hook","attachment":{"type":"goal_status","condition":"完善世界观","met":true,"reason":"private","sentinel":false}}),
    ];
    let log = rows
        .iter()
        .map(Value::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&path, log).unwrap();
    let replay = transcript(&path).unwrap();
    assert_eq!(replay.len(), 5);
    assert_eq!(replay[1]["type"], "active_goal");
    assert_eq!(replay[1]["value"], json!({"condition":"完善世界观"}));
    assert_eq!(replay[1]["sentinel"], true);
    assert_eq!(replay[4]["type"], "active_goal");
    assert_eq!(replay[4].get("value"), Some(&Value::Null));
    assert!(replay[4].get("sentinel").is_none());
    assert!(!serde_json::to_string(&replay).unwrap().contains("private"));
}

#[test]
fn unknown_and_detached_goal_checks_preserve_the_conversation() {
    let temp = Temp::new();
    let path = temp.0.join("log");
    let rows = [
        json!({"type":"user","uuid":"root","message":{"content":"start"}}),
        json!({"type":"attachment","uuid":"unknown","parentUuid":"root","attachment":{"type":"goal_status","met":false,"reason":"private"}}),
        json!({"type":"assistant","uuid":"reply","parentUuid":"unknown","message":{"content":"answer"}}),
        json!({"type":"attachment","uuid":"old","parentUuid":"root","attachment":{"type":"goal_status","met":true}}),
        json!({"type":"attachment","uuid":"orphan","parentUuid":"missing","attachment":{"type":"goal_status","met":true}}),
        json!({"type":"attachment","uuid":"detached","attachment":{"type":"goal_status","met":true}}),
    ];
    fs::write(
        &path,
        rows.iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n"),
    )
    .unwrap();
    assert_eq!(
        transcript(&path).unwrap(),
        [rows[0].clone(), rows[2].clone()]
    );
}

#[test]
fn large_tool_fields_are_shortened_inline_only_and_leave_the_log_untouched() {
    let temp = Temp::new();
    let path = temp.0.join("log");
    let prefix = "a".repeat(256 * 1024 - 1);
    let long = format!("{prefix}中文");
    let exact = format!("{prefix}b");
    let call = json!({"type":"assistant","uuid":"call","message":{"content":[
        {"type":"tool_use","id":"read","input":{"long":long,"exact":exact}}
    ]}});
    let result = json!({"type":"user","uuid":"reply","parentUuid":"call","message":{"content":[
        {"type":"tool_result","tool_use_id":"read","content":[{"type":"text","text":long}]}
    ]}});
    let log = format!("{call}\n{result}\n");
    fs::write(&path, &log).unwrap();
    let rows = transcript(&path).unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|row| row["type"] != "ccg_notice"));
    let shortened = format!("{prefix} […]");
    let input = &rows[0]["message"]["content"][0]["input"];
    assert_eq!(input["long"], shortened);
    assert_eq!(input["exact"], exact);
    assert_eq!(
        rows[1]["message"]["content"][0]["content"][0]["text"],
        shortened
    );
    assert_eq!(fs::read(&path).unwrap(), log.as_bytes());
}

#[test]
fn monitor_replay_links_only_the_active_branch_and_whitelists_the_task_id() {
    let temp = Temp::new();
    let path = temp.0.join("log");
    let event = "<task-notification>\n<task-id>b123</task-id>\n<summary>Monitor event: \"Build\"</summary>\n<event>Compiled</event>\n</task-notification>";
    let rows = [
        json!({"type":"user","uuid":"root","message":{"content":"Watch build"}}),
        json!({"type":"assistant","uuid":"monitor","parentUuid":"root","message":{"content":[{"type":"tool_use","name":"Monitor","id":"tool-1"}]}}),
        json!({"type":"user","uuid":"launch","parentUuid":"monitor","toolUseResult":{"taskId":"b123","persistent":false,"output":"hidden"},"message":{"content":[{"type":"tool_result","tool_use_id":"tool-1"}]}}),
        json!({"type":"user","uuid":"old","parentUuid":"launch","message":{"content":"<task-notification><event>hidden</event></task-notification>"}}),
        json!({"type":"user","uuid":"event","parentUuid":"launch","origin":{"kind":"task-notification"},"message":{"content":event}}),
        json!({"type":"assistant","uuid":"last","parentUuid":"event","toolUseResult":{"taskId":"hidden"}}),
        json!({"type":"user","uuid":"blank","parentUuid":"last","toolUseResult":{"taskId":"  ","agentId":"agent-1"}}),
        json!({"type":"user","uuid":"invalid","parentUuid":"blank","toolUseResult":{"taskId":42}}),
    ];
    fs::write(
        &path,
        rows.iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n"),
    )
    .unwrap();
    let replay = transcript(&path).unwrap();
    assert_eq!(replay.len(), 7);
    assert_eq!(replay[2]["tool_use_result"], json!({"taskId":"b123"}));
    assert_eq!(replay[2]["message"]["content"][0]["tool_use_id"], "tool-1");
    assert_eq!(replay[3]["message"]["content"], event);
    assert_eq!(replay[5]["agentId"], "agent-1");
    assert!(replay[4..]
        .iter()
        .all(|row| row.get("tool_use_result").is_none()));
    assert!(replay.iter().all(|row| row.get("toolUseResult").is_none()));
    assert!(!serde_json::to_string(&replay).unwrap().contains("hidden"));
}

#[test]
fn replay_keeps_only_the_detached_shell_task_link() {
    let temp = Temp::new();
    let path = temp.0.join("log");
    let row = json!({
        "type":"user", "uuid":"launch",
        "message":{"content":[{"type":"tool_result","tool_use_id":"cmd"}]},
        "toolUseResult":{
            "backgroundTaskId":" b_123-4 ", "stdout":"hidden", "stderr":"hidden",
            "outputFile":"hidden", "command":"hidden", "status":"running"
        }
    });
    fs::write(&path, row.to_string()).unwrap();
    let replay = transcript(&path).unwrap();
    assert_eq!(
        replay[0]["tool_use_result"],
        json!({"backgroundTaskId":"b_123-4"})
    );
    assert_eq!(replay[0]["message"]["content"][0]["tool_use_id"], "cmd");
    assert!(replay[0].get("toolUseResult").is_none());
    for id in [
        json!(" "),
        json!(42),
        json!("../hidden"),
        json!("a".repeat(129)),
    ] {
        assert_eq!(workflow::receipt(&json!({"backgroundTaskId":id})), None);
    }
    let both = json!({"taskId":"task", "backgroundTaskId":"shell"});
    assert_eq!(workflow::receipt(&both), Some(both));
}

#[test]
fn replay_keeps_status_without_the_agent_payload() {
    let failed = json!({"agentId":"a","status":"failed","error":"private details","output":"private output"});
    assert_eq!(
        workflow::receipt(&failed),
        Some(json!({"status":"failed","is_error":true}))
    );
    let stopped = json!({"taskId":"t","stoppedByUser":true,"status":"private message"});
    assert_eq!(
        workflow::receipt(&stopped),
        Some(json!({"taskId":"t","stoppedByUser":true,"status":"unknown"}))
    );
    assert_eq!(
        workflow::receipt(&json!({"agentId":"a","output":"private"})),
        None
    );
}

#[test]
fn workflow_replay_joins_only_matching_archives_and_keeps_the_notification() {
    let temp = Temp::new();
    let project = temp.0.join("project");
    let runs = project.join(ID).join("workflows");
    fs::create_dir_all(&runs).unwrap();
    let path = project.join(format!("{ID}.jsonl"));
    let run = "wf_00000001-001";
    let archive = runs.join(format!("{run}.json"));
    let event = "<task-notification>\n<task-id>w1</task-id>\n<tool-use-id>call</tool-use-id>\n<status>completed</status>\n<usage><agent_count>1</agent_count></usage>\n</task-notification>";
    let launch = json!({"taskType":"local_workflow","status":"async_launched","taskId":"w1","runId":run,"workflowName":"demo","summary":"Launch","scriptPath":"hidden","transcriptDir":"hidden","extra":"hidden"});
    let rows = [
        json!({"type":"user","uuid":"u","message":{"content":"demo"}}),
        json!({"type":"assistant","uuid":"a","parentUuid":"u","message":{"content":[{"type":"tool_use","id":"call","name":"Workflow","input":{"script":"original call"}}]}}),
        json!({"type":"user","uuid":"b","parentUuid":"a","sessionId":ID,"toolUseResult":launch,"message":{"content":[{"type":"tool_result","tool_use_id":"call","content":"launched"}]}}),
        json!({"type":"user","uuid":"old","parentUuid":"b","message":{"content":"hidden"}}),
        json!({"type":"user","uuid":"n","parentUuid":"b","origin":{"kind":"task-notification","runId":"other-id"},"message":{"content":event}}),
        json!({"type":"assistant","uuid":"end","parentUuid":"n","message":{"content":"done"}}),
    ];
    let log = rows
        .iter()
        .map(Value::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&path, &log).unwrap();
    let initial = transcript(&path).unwrap();
    let receipt = &initial[2]["tool_use_result"];
    assert_eq!(
        receipt,
        &json!({"taskType":"local_workflow","status":"async_launched","taskId":"w1","runId":run,"workflowName":"demo","summary":"Launch"})
    );
    let state = json!({
        "taskId":"w1","runId":run,"status":"completed","workflowName":"demo","summary":"Demo",
        "durationMs":16000,"startTime":1000,"agentCount":1,"totalToolCalls":2,"totalTokens":300,
        "script":"hidden","logs":["hidden"],"result":{"output":"hidden"},"error":"hidden",
        "phases":[{"title":"One","detail":"Details","prompt":"hidden"}],
        "workflowProgress":[
            {"type":"workflow_phase","index":1,"title":"One","other":"hidden"},
            {"type":"workflow_agent","index":1,"phaseIndex":1,"phaseTitle":"One","agentId":"agent1","state":"done","tokens":300,"cached":true,"promptPreview":"hidden","resultPreview":"hidden","lastToolSummary":"hidden","label":"Example","error":"hidden"},
            {"type":"irrelevant","index":2,"prompt":"hidden"}
        ]
    });
    fs::write(&archive, state.to_string()).unwrap();
    let output = transcript(&path).unwrap();
    assert_eq!(output.len(), 5);
    assert_eq!(
        output[1]["message"]["content"][0]["input"]["script"],
        "original call"
    );
    assert_eq!(output[3]["message"]["content"], event);
    assert!(!serde_json::to_string(&output).unwrap().contains("hidden"));
    let info = &output[2]["tool_use_result"];
    assert_eq!(info["isAsync"], true);
    for field in [
        "status",
        "summary",
        "totalTokens",
        "durationMs",
        "startTime",
        "agentCount",
        "totalToolCalls",
    ] {
        assert_eq!(info[field], state[field]);
    }
    assert_eq!(info["phases"], json!([{"title":"One","detail":"Details"}]));
    assert_eq!(info["workflowProgress"].as_array().unwrap().len(), 2);
    assert_eq!(info["workflowProgress"][1]["agentId"], "agent1");
    assert_eq!(info["workflowProgress"][1]["phaseIndex"], 1);
    assert_eq!(info["workflowProgress"][1]["cached"], true);
    assert_eq!(fs::read_to_string(&archive).unwrap(), state.to_string());
    assert_eq!(fs::read_to_string(&path).unwrap(), log);

    for field in ["taskId", "runId", "sessionId"] {
        let mut foreign = state.clone();
        foreign[field] = "different".into();
        fs::write(&archive, foreign.to_string()).unwrap();
        assert_eq!(transcript(&path).unwrap(), initial);
    }
    fs::write(&archive, b"{").unwrap();
    assert_eq!(transcript(&path).unwrap(), initial);
    fs::write(
        &archive,
        format!("{}{}", state, " ".repeat(2 * 1024 * 1024)),
    )
    .unwrap();
    assert_eq!(transcript(&path).unwrap(), initial);
}

#[test]
fn workflow_archives_require_safe_ids_and_bound_phase_and_step_sizes() {
    let temp = Temp::new();
    let project = temp.0.join("project");
    let runs = project.join(ID).join("workflows");
    fs::create_dir_all(&runs).unwrap();
    let path = project.join(format!("{ID}.jsonl"));
    for id in [
        "",
        "wf_",
        "wf_../other",
        "wf_\\server",
        "wf_path:stream",
        "other",
        "wf_file.json",
    ] {
        assert!(!valid_workflow_run(id));
    }
    let run = "wf_00000001-001";
    let launch = json!({"type":"user","toolUseResult":{"taskId":"w1","runId":run,"taskType":"local_workflow"}});
    fs::write(&path, launch.to_string()).unwrap();
    let state = json!({
        "taskId":"w1","runId":run,"status":"killed",
        "phases":vec![json!({"title":"文".repeat(300)});180],
        "workflowProgress":vec![json!({"type":"workflow_agent","index":1,"state":"progress"});700],
    });
    fs::write(runs.join(format!("{run}.json")), state.to_string()).unwrap();
    let output = transcript(&path).unwrap();
    let receipt = &output[0]["tool_use_result"];
    assert_eq!(receipt["status"], "killed");
    assert_eq!(receipt["phases"].as_array().unwrap().len(), 128);
    assert_eq!(
        receipt["phases"][0]["title"]
            .as_str()
            .unwrap()
            .chars()
            .count(),
        160
    );
    assert_eq!(receipt["workflowProgress"].as_array().unwrap().len(), 512);
    let mut foreign = launch;
    foreign["sessionId"] = "other-session".into();
    fs::write(&path, foreign.to_string()).unwrap();
    assert!(transcript(&path).unwrap()[0]["tool_use_result"]
        .get("phases")
        .is_none());
}

#[test]
fn history_hints_only_at_matching_model_capacity() {
    let temp = Temp::new();
    let path = temp.0.join("log");
    let msg = json!({"type":"assistant", "sessionId":ID, "message":{"model":"custom", "usage":{"input_tokens":42}}});
    for (sid, models, expected) in [
        (
            ID,
            json!({"custom":{"contextWindow":321000,"inputTokens":990000},"other":{"contextWindow":200000}}),
            json!(321000),
        ),
        (
            ID,
            json!({"custom[1m]":{"inputTokens":990000}}),
            json!(1000000),
        ),
        (ID, json!({"other":{"contextWindow":200000}}), Value::Null),
        (
            "another",
            json!({"custom":{"contextWindow":120000}}),
            Value::Null,
        ),
    ] {
        let costs = json!({"type":"cost-state","sessionId":sid,"modelUsage":models});
        fs::write(&path, format!("{msg}\n{costs}\n")).unwrap();
        let rows = transcript(&path).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["estimatedContextWindow"], expected);
        assert_eq!(rows[0]["message"]["usage"]["input_tokens"], 42);
        assert!(rows[0].get("modelUsage").is_none());
    }
}

#[test]
fn mentions_are_bounded_to_workspace() {
    let temp = Temp::new();
    let dir = temp.0.join("src");
    fs::create_dir(&dir).unwrap();
    fs::write(dir.join("main.rs"), "").unwrap();
    assert_eq!(candidates(&temp.0, "").unwrap(), ["src/"]);
    assert_eq!(candidates(&temp.0, "@src/").unwrap(), ["src/main.rs"]);
    assert_eq!(candidates(&temp.0, "MAIN").unwrap(), ["src/main.rs"]);
    assert!(candidates(&temp.0, "../").unwrap().is_empty());
    assert!(candidates(&temp.0, "D:/").unwrap().is_empty());
}

// Explicit opt-in. Reports aggregate counts & timings only, never user data.
#[test]
#[ignore]
fn bench_local_read_only() {
    let root = projects().unwrap();
    let start = Instant::now();
    let sessions = sessions(&root, None).unwrap();
    println!("list: {} sessions in {:?}", sessions.len(), start.elapsed());
    let largest = project_dirs(&root)
        .unwrap()
        .iter()
        .flat_map(|p| fs::read_dir(p).unwrap().flatten())
        .filter_map(|e| {
            if e.path().extension()?.to_str()? != "jsonl" {
                return None;
            }
            Some((e.metadata().ok()?.len(), e.path()))
        })
        .max_by_key(|p| p.0);
    if let Some((size, path)) = largest {
        let start = Instant::now();
        let rows = transcript(&path).unwrap();
        let read = start.elapsed();
        let bytes = serde_json::to_vec(&rows).unwrap().len();
        println!(
            "largest: {size} bytes, {} replay rows in {:?}, {bytes} bytes IPC in {:?} total",
            rows.len(),
            read,
            start.elapsed()
        );
    }
}
