use super::*;
use std::os::windows::process::CommandExt;
use std::{cell::RefCell, process::Child, sync::mpsc::Receiver, time::Duration};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

#[test]
fn project_start_still_requires_an_existing_absolute_directory() {
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("file.txt");
    std::fs::write(&file, "").unwrap();
    for path in [Path::new("."), &file, &root.path().join("missing")] {
        assert_eq!(
            stream_command(path).unwrap_err(),
            "Working directory does not exist"
        );
    }
}

#[test]
fn only_applied_preferences_cross_the_bridge() {
    let data = json!({"type":"control_response","response":{"response":{
    "applied":{"model":"example","effort":"high"},"effective":{"env":{"TOKEN":"secret"}},
    "sources":[{"foo":"secret"},{"source":"policySettings","settings":{
       "allowManagedHooksOnly":true, "hooks":{"Stop":[{"hooks":[{"type":"command","command":"secret"}]}]}
    }}]}}});
    read_stream(data.to_string().as_bytes(), &|m| {
        assert_eq!(m["response"]["response"]["applied"]["effort"], "high");
        assert_eq!(
            m["response"]["response"]["managedHooks"]["events"],
            json!(["Stop"])
        );
        assert!(!m.to_string().contains("secret"));
    })
    .unwrap();
}

#[test]
fn unknown_event_survives_invalid_line_and_crlf() {
    let received = RefCell::new(Vec::new());
    let bytes = b"not-json\n\n\r\n{\"type\":\"future\",\"other\":7}\r\n{\"type\":\"result\"}";
    read_stream(bytes.as_slice(), &|v| received.borrow_mut().push(v)).unwrap();
    let events = received.into_inner();
    assert_eq!(events.len(), 3);
    assert_eq!(events[0]["type"], "ccg_warning");
    assert_eq!(events[1], json!({"type":"future", "other":7}));
    assert_eq!(events[2]["type"], "result");
}

#[test]
fn stderr_is_drained_but_only_a_tail_is_kept() {
    let mut bytes = vec![b'a'; 24000];
    bytes.extend_from_slice(b" last error");
    let tail = stderr_tail(&bytes[..]);
    assert!(tail.ends_with("last error"));
    assert_eq!(tail.len(), 8192);
}

#[test]
fn rewind_rejects_partial_resumes_without_a_valid_branch() {
    let sid = "887cfed7-0288-475b-923f-40cb78d5c6bf";
    let anchor = "403db593-650f-4739-888f-db4fb3122956";
    let mut cmd = Command::new("claude");
    for (resume, at, fork) in [
        (None, None, true),
        (Some(sid), Some(anchor), false),
        (None, Some(anchor), true),
        (Some("bad"), Some(anchor), true),
        (Some(sid), Some("--help"), true),
    ] {
        assert!(apply_fork(&mut cmd, resume, at, fork, false).is_err());
    }
    assert_eq!(cmd.get_args().len(), 0);
    apply_fork(&mut cmd, Some(sid), Some(anchor), true, false).unwrap();
    assert_eq!(
        cmd.get_args().collect::<Vec<_>>(),
        ["--resume-session-at", anchor, "--fork-session"]
    );
}

#[test]
fn a_manual_subtask_is_ephemeral_and_never_reuses_a_session() {
    let sid = "887cfed7-0288-475b-923f-40cb78d5c6bf";
    let mut cmd = Command::new("claude");
    assert!(apply_fork(&mut cmd, None, None, true, true).is_err());
    assert!(apply_fork(&mut cmd, Some("bad"), None, true, true).is_err());
    assert!(apply_fork(&mut cmd, Some(sid), None, false, true).is_err());
    assert!(apply_fork(&mut cmd, Some(sid), Some(sid), true, true).is_err());
    apply_fork(&mut cmd, Some(sid), None, true, true).unwrap();
    assert_eq!(
        cmd.get_args().collect::<Vec<_>>(),
        ["--fork-session", "--no-session-persistence"]
    );
    let mut fresh = Command::new("claude");
    apply_fork(&mut fresh, None, None, false, true).unwrap();
    assert_eq!(
        fresh.get_args().collect::<Vec<_>>(),
        ["--no-session-persistence"]
    );
}

struct Mock {
    node: Child,
    cwd: PathBuf,
    endpoint: String,
}

impl Mock {
    fn start() -> Self {
        let mut node = Command::new("node")
            .args(["src/bridge/mock-api.mjs", "--server"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .unwrap();
        let mut line = String::new();
        BufReader::new(node.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        let info: Value = serde_json::from_str(&line).unwrap();
        let cwd = PathBuf::from(info["cwd"].as_str().unwrap());
        let endpoint = info["endpoint"].as_str().unwrap().to_owned();
        assert!(endpoint.starts_with("http://127.0.0.1:"));
        Self {
            node,
            cwd,
            endpoint,
        }
    }

    fn command(&self, resume: Option<&str>) -> Command {
        self.isolate(cli_command(&self.cwd, resume, None, None, None).unwrap())
    }

    fn isolate(&self, mut cmd: Command) -> Command {
        let overrides: Vec<_> = cmd
            .get_envs()
            .filter_map(|(k, v)| v.map(|v| (k.to_owned(), v.to_owned())))
            .collect();
        let home = self.cwd.parent().unwrap();
        cmd.env_clear().envs(overrides);
        for key in [
            "PATH",
            "PATHEXT",
            "SystemRoot",
            "ProgramFiles",
            "ProgramFiles(x86)",
            "COMSPEC",
            "WINDIR",
            "USERDOMAIN",
            "USERNAME",
            "ProgramData",
            "OS",
            "PROCESSOR_ARCHITECTURE",
            "SYSTEMDRIVE",
        ] {
            if let Some(value) = env::var_os(key) {
                cmd.env(key, value);
            }
        }
        for key in [
            "HOME",
            "USERPROFILE",
            "APPDATA",
            "LOCALAPPDATA",
            "TEMP",
            "TMP",
        ] {
            cmd.env(key, home);
        }
        cmd.env("CLAUDE_CONFIG_DIR", home.join(".claude"))
            .env("ANTHROPIC_API_KEY", "ccg-isolated-test")
            .env("ANTHROPIC_BASE_URL", &self.endpoint)
            .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
        cmd
    }
}

impl Drop for Mock {
    fn drop(&mut self) {
        self.node.stdin.take();
        let _ = self.node.wait();
    }
}

fn next(events: &Receiver<Value>, kind: &str) -> Value {
    loop {
        let msg = events.recv_timeout(Duration::from_secs(30)).unwrap();
        if msg["type"] == kind {
            return msg;
        }
        if matches!(
            msg["type"].as_str(),
            Some("ccg_error" | "ccg_exit" | "control_request" | "result")
        ) {
            panic!(
                "While waiting for {kind}, got {} ({})",
                msg["type"], msg["error"]
            );
        }
    }
}

fn control(session: &Session, events: &Receiver<Value>, request: Value) -> Value {
    session
        .tx
        .send(json!({"type":"control_request","request_id":"test","request":request}))
        .unwrap();
    let response = next(events, "control_response");
    assert_eq!(
        response["response"]["subtype"], "success",
        "{}",
        response["response"]["error"]
    );
    response["response"]["response"].clone()
}

fn start(command: Command) -> (Session, Receiver<Value>) {
    let (tx, events) = mpsc::channel();
    let session = launch(command, Arc::new(()), None, move |msg| {
        let _ = tx.send(msg);
    })
    .unwrap();
    let init = next(&events, "control_response");
    assert_eq!(init["response"]["request_id"], "ccg-init");
    assert!(init["response"]["response"]["commands"].is_array());
    (session, events)
}

// Requires a real, locally installed Windows Claude Code plus Node.js.
// The only model endpoint is a loopback server with a throwaway API key.
#[test]
#[ignore = "real CLI with mock-api.mjs"]
fn local_landing_handshake() {
    let mock = Mock::start();
    let cmd = mock.isolate(landing_command(&mock.cwd).unwrap());
    let (session, events) = start(cmd);
    let settings = control(&session, &events, json!({"subtype":"get_settings"}));
    assert!(settings["applied"]["model"]
        .as_str()
        .is_some_and(|s| !s.is_empty()));
}

#[test]
#[ignore = "real CLI with mock-api.mjs"]
fn local_cli_smoke() {
    let mock = Mock::start();
    let (session, events) = start(mock.command(None));
    let uuid = "72475233-991f-4d68-826b-769a02ac9659";
    for mode in ["bypassPermissions", "default"] {
        let data = control(
            &session,
            &events,
            json!({"subtype":"set_permission_mode","mode":mode}),
        );
        assert_eq!(data["mode"], mode);
    }
    let answer = control(
        &session,
        &events,
        json!({"subtype":"side_question","question":"2+3?","history":[]}),
    );
    assert!(answer["response"].is_string());
    assert_eq!(answer["synthetic"], false);
    control(
        &session,
        &events,
        json!({"subtype":"set_model","model":"sonnet"}),
    );
    control(
        &session,
        &events,
        json!({"subtype":"set_permission_mode","mode":"default"}),
    );
    control(
        &session,
        &events,
        json!({"subtype":"apply_flag_settings","settings":{"effortLevel":"medium"}}),
    );
    session.tx.send(json!({
        "type":"user","uuid":uuid,"message":{"role":"user","content":"CCG_TEST"},"session_id":"","parent_tool_use_id":null
    })).unwrap();
    let mut file = PathBuf::new();
    for tool in ["Write", "AskUserQuestion"] {
        let msg = next(&events, "control_request");
        let req = &msg["request"];
        assert_eq!(req["subtype"], "can_use_tool");
        assert_eq!(req["tool_name"], tool);
        let mut input = req["input"].clone();
        if tool == "Write" {
            file = PathBuf::from(input["file_path"].as_str().unwrap());
            assert_eq!(file.parent(), Some(mock.cwd.as_path()));
            assert!(!file.exists());
        } else {
            input["answers"] = json!({"Which language?":"中文"});
        }
        session.tx.send(json!({
            "type":"control_response","response":{"subtype":"success","request_id":msg["request_id"],
            "response":{"behavior":"allow", "updatedInput":input}}
        })).unwrap();
    }
    let result = next(&events, "result");
    assert!(result["result"].as_str().unwrap().contains("本地测试完成"));
    assert!(file.is_file());
    let sid = result["session_id"].as_str().unwrap();
    for preview in [true, false] {
        let response = control(
            &session,
            &events,
            json!({"subtype":"rewind_files","user_message_id":uuid,"dry_run":preview}),
        );
        assert_eq!(response["canRewind"], true);
        assert_eq!(file.exists(), preview);
    }
    session
        .tx
        .send(json!({"type":"user","message":{"role":"user","content":"/compact"},"session_id":""}))
        .unwrap();
    let compacted = next(&events, "result");
    assert_eq!(compacted["is_error"], false);
    session
        .tx
        .send(json!({"type":"user","message":{"role":"user","content":"CCG_TEST"},"session_id":""}))
        .unwrap();
    let pending = next(&events, "control_request");
    let unapproved = PathBuf::from(pending["request"]["input"]["file_path"].as_str().unwrap());
    control(&session, &events, json!({"subtype":"interrupt"}));
    assert_eq!(next(&events, "result")["is_error"], true);
    assert!(!unapproved.exists());
    drop(session);
    next(&events, "ccg_exit");
    // Reopening the GUI must still show the original request and its
    // tool receipt even though the CLI has compacted its model context.
    let projects = mock.cwd.parent().unwrap().join(".claude").join("projects");
    let path = crate::history::locate(&projects, sid).unwrap();
    let history = crate::history::transcript(&path).unwrap();
    let cut = history
        .iter()
        .position(|row| row["subtype"] == "compact_boundary")
        .expect("the CLI did not write a compaction boundary");
    assert!(history[..cut].iter().any(|row| row["uuid"] == uuid));
    assert!(history[..cut].iter().any(|row| {
        row["message"]["content"]
            .as_array()
            .is_some_and(|blocks| blocks.iter().any(|block| block["type"] == "tool_result"))
    }));
    for fork in [false, true] {
        let mut command = mock.command(Some(sid));
        apply_fork(&mut command, Some(sid), None, fork, false).unwrap();
        let (session, events) = start(command);
        session
            .tx
            .send(
                json!({"type":"user","message":{"role":"user","content":"Hello"},"session_id":""}),
            )
            .unwrap();
        let resumed = next(&events, "result");
        assert_eq!(resumed["is_error"], false);
        assert_eq!(resumed["session_id"] != sid, fork);
        drop(session);
        next(&events, "ccg_exit");
    }
}

#[test]
#[ignore = "real CLI with mock-api.mjs"]
fn local_cli_rewind_and_branch() {
    let mock = Mock::start();
    let root = mock.cwd.parent().unwrap().join(".claude").join("projects");
    let verify = |sid: &str, expected: &[&str]| {
        // JSONL appends (including the rewind cursor) can finish after stdio.
        let timeout = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let path = crate::history::locate(&root, sid).unwrap();
            let ids = crate::history::transcript(&path)
                .unwrap()
                .into_iter()
                .filter(|row| row["type"] == "user" || row["type"] == "assistant")
                .map(|row| row["uuid"].clone())
                .collect::<Vec<_>>();
            if ids == expected || std::time::Instant::now() >= timeout {
                assert_eq!(ids, expected);
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
    };
    let turn = |session: &Session, events: &Receiver<Value>, uuid: &str, prompt: &str| {
        session
            .tx
            .send(json!({"type":"user","uuid":uuid,"session_id":"",
                "message":{"role":"user","content":prompt},"parent_tool_use_id":null}))
            .unwrap();
        let answer = next(events, "assistant");
        let result = next(events, "result");
        assert_eq!(result["is_error"], false);
        (
            result["session_id"].as_str().unwrap().to_owned(),
            answer["uuid"].as_str().unwrap().to_owned(),
        )
    };
    let first = "b638eafc-9000-425d-860d-463f92c6646d";
    let second = "6ffbde9b-a0e6-4b8c-a28d-6f22b09b2976";
    let third = "8ded48da-a61f-4fec-aec4-69a8b9ad81b3";
    let revised = "854c0e67-e546-400e-bb83-b7be18863eb4";
    let (session, events) = start(mock.command(None));
    let (sid, anchor) = turn(&session, &events, first, "Keep this");
    let (_, answer) = turn(&session, &events, second, "Replace this");
    let (_, last) = turn(&session, &events, third, "Later turn");
    let original = [first, &anchor, second, &answer, third, &last];
    verify(&sid, &original);

    // An earlier turn branches directly at the preceding assistant message.
    let mut command = mock.command(Some(&sid));
    apply_fork(&mut command, Some(&sid), Some(&anchor), true, false).unwrap();
    let (branch, replies) = start(command);
    let (new_sid, new_answer) = turn(&branch, &replies, revised, "Replacement");
    assert_ne!(new_sid, sid);
    verify(&new_sid, &[first, &anchor, revised, &new_answer]);
    verify(&sid, &original);
    drop(branch);
    next(&replies, "ccg_exit");

    // The native control rewinds the latest turn in place, even before resend.
    for (uuid, prompt, previous, keep) in [
        (third, "Later turn", Some(answer.as_str()), 4),
        (second, "Replace this", Some(anchor.as_str()), 2),
        (first, "Keep this", None, 0),
    ] {
        let response = control(
            &session,
            &events,
            json!({"subtype":"rewind_conversation","target_message_uuid":uuid}),
        );
        assert_eq!(response["rewound"], true);
        assert_eq!(response["targetMessageUuid"], uuid);
        assert_eq!(response["prefillText"], prompt);
        assert_eq!(response["precedingAssistantUuid"], json!(previous));
        verify(&sid, &original[..keep]);
    }
    drop(session);
    next(&events, "ccg_exit");
}

#[test]
#[ignore = "requires Node.js"]
fn local_cli_job_kills_descendants() {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::WAIT_OBJECT_0,
        System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
    };

    let mut command = Command::new("node");
    command
        .args(["-e", r#"
            const child = require("child_process").spawn(process.execPath, ["-e","setTimeout(()=>{}, 30000)"], {stdio:"ignore"});
            console.log(child.pid);
        "#])
        .stdout(Stdio::piped());
    let (job, mut parent) = Job::spawn(&mut command).unwrap();
    let mut pid = String::new();
    BufReader::new(parent.stdout.take().unwrap())
        .read_line(&mut pid)
        .unwrap();
    // SAFETY: OpenProcess returns a fresh handle or null. Keep the process
    // object alive until we have observed termination of both processes.
    let child = unsafe {
        let h = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid.trim().parse().unwrap());
        assert!(!h.is_null());
        OwnedHandle::from_raw_handle(h)
    };
    job.close();
    for process in [parent.as_raw_handle(), child.as_raw_handle()] {
        // SAFETY: The owning wrappers above outlive the wait.
        assert_eq!(unsafe { WaitForSingleObject(process, 3000) }, WAIT_OBJECT_0);
    }
    parent.wait().unwrap();
}

#[test]
fn concurrent_generations_are_isolated_and_reaped() {
    // Reuse the test binary as a tiny line-based CLI. Each child has a unique
    // label, so even correctly tagged events from the wrong process fail.
    const LABEL: &str = "CCG_TEST_GENERATION_WORKER";
    if let Ok(label) = env::var(LABEL) {
        for line in io::stdin().lock().lines() {
            let input: Value = serde_json::from_str(&line.unwrap()).unwrap();
            if input == "quit" {
                break;
            }
            let event = json!({"type":"echo", "worker":label, "input":input});
            println!("\n{event}");
            io::stdout().flush().unwrap();
        }
        return;
    }

    let bridge = Bridge::default();
    let (tx, events) = mpsc::channel::<CliEvent>();
    let spawn = |generation, label: &str, prompt: Option<&str>| {
        let mut command = Command::new(env::current_exe().unwrap());
        command
            .args([
                "--exact",
                "bridge::tests::concurrent_generations_are_isolated_and_reaped",
                "--nocapture",
            ])
            .env(LABEL, label);
        let tx = tx.clone();
        bridge.start(
            generation,
            command,
            prompt.map(str::to_owned),
            move |event| {
                let _ = tx.send(event);
            },
        )
    };
    let receive = |generation, kind: &str| loop {
        let event = events.recv_timeout(Duration::from_secs(5)).unwrap();
        if event.message["type"] == "ccg_warning" {
            continue; // cargo test's own non-JSON output
        }
        assert_eq!(event.generation, generation);
        assert_eq!(event.message["type"], kind);
        break event.message;
    };
    let start_worker = |generation, label: &str, prompt: Option<&str>| {
        spawn(generation, label, prompt).unwrap();
        let init = receive(generation, "echo");
        assert_eq!(init["worker"], label);
        assert_eq!(init["input"]["request_id"], "ccg-init");
        let request = match prompt {
            Some(text) => {
                json!({"subtype": "initialize", "appendSystemPrompt": text, "systemPromptSnapshot": false})
            }
            None => json!({"subtype": "initialize"}),
        };
        assert_eq!(init["input"]["request"], request);
    };
    let echo = |generation, label: &str, input: &str| {
        bridge.send(generation, json!(input)).unwrap();
        let event = receive(generation, "echo");
        assert_eq!(event["worker"], label);
        assert_eq!(event["input"], input);
    };

    start_worker(1, "first", Some("一\n\n二"));
    start_worker(2, "second", None);
    assert!(spawn(1, "duplicate", None).is_err());
    assert!(bridge.send(999, Value::Null).is_err());
    bridge.stop_one(999);
    echo(2, "second", "background");
    echo(1, "first", "foreground");

    bridge.stop_one(1);
    bridge.stop_one(1);
    assert!(bridge.send(1, Value::Null).is_err());
    start_worker(1, "new", None);
    echo(2, "second", "still active");
    bridge.send(2, json!("quit")).unwrap();
    assert!(receive(2, "ccg_exit")["error"].is_null());
    assert!(bridge.send(2, Value::Null).is_err());
    echo(1, "new", "survived");
    start_worker(3, "third", Some("third only"));
    bridge.stop();
    assert!(bridge.0.lock().unwrap().is_empty());
    assert!(bridge.send(1, Value::Null).is_err());
    assert!(bridge.send(3, Value::Null).is_err());
}
