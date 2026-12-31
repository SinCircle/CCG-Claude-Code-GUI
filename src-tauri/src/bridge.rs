//! Local Claude Code transport. Keep the NDJSON envelope intact: new tool
//! names, capabilities and event types must not require a Rust update.

mod compat;
mod job;
pub mod plugins;
pub mod update;

use job::Job;
use serde_json::{json, Value};
use std::{
    collections::{hash_map::Entry, HashMap},
    env,
    io::{self, BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        mpsc::{self, SyncSender},
        Arc, Mutex,
    },
    thread,
};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Default)]
pub struct Bridge(Arc<Mutex<HashMap<u32, Session>>>);

#[derive(Clone, serde::Serialize)]
struct CliEvent {
    generation: u32,
    message: Value,
}

struct Session {
    tx: SyncSender<Value>,
    job: Job,
    // An old worker may still be draining its pipes after an explicit stop.
    // Never deliver those messages to, or reap, a later process with this ID.
    identity: Arc<()>,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.job.close();
    }
}

impl Bridge {
    fn start(
        &self,
        generation: u32,
        command: Command,
        prompt: Option<String>,
        emit: impl Fn(CliEvent) + Clone + Send + 'static,
    ) -> Result<(), String> {
        let mut sessions = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let Entry::Vacant(slot) = sessions.entry(generation) else {
            return Err("Claude Code generation already in use".into());
        };
        let registry = Arc::downgrade(&self.0);
        let identity = Arc::new(());
        // Register before any worker can route its first message, including
        // an immediate startup failure. Do not own the registry from a worker.
        let session = launch(command, identity.clone(), prompt, move |message| {
            let Some(registry) = registry.upgrade() else {
                return;
            };
            {
                let mut active = registry.lock().unwrap_or_else(|e| e.into_inner());
                if !active
                    .get(&generation)
                    .is_some_and(|s| Arc::ptr_eq(&s.identity, &identity))
                {
                    return;
                }
                if message["type"] == "ccg_exit" {
                    // Dropping the last sender unblocks the stdin worker even
                    // if the process exited while this tab was in background.
                    active.remove(&generation);
                }
            }
            // WebView dispatch never holds the lock shared with other tabs.
            emit(CliEvent {
                generation,
                message,
            });
        })
        .map_err(|e| e.to_string())?;
        slot.insert(session);
        Ok(())
    }

    fn send(&self, generation: u32, message: Value) -> Result<(), String> {
        let active = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let session = active
            .get(&generation)
            .ok_or("Claude Code is not running")?;
        session.tx.try_send(message).map_err(|e| match e {
            mpsc::TrySendError::Disconnected(_) => "Claude Code disconnected".to_owned(),
            mpsc::TrySendError::Full(_) => "Claude Code input is busy".to_owned(),
        })
    }

    fn stop_one(&self, generation: u32) {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&generation);
    }

    // Only the application shutdown path should close all jobs.
    pub fn stop(&self) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

/// Never look for executables in the selected project or use cmd.exe.
pub(crate) fn claude_path() -> Result<PathBuf, String> {
    let native = env::var_os("USERPROFILE").map(|home| {
        PathBuf::from(home)
            .join(".local")
            .join("bin")
            .join("claude.exe")
    });
    let path = env::var_os("PATH").unwrap_or_default();
    native
        .into_iter()
        .chain(env::split_paths(&path).map(|dir| dir.join("claude.exe")))
        .find(|p| p.is_absolute() && p.is_file())
        .ok_or_else(|| "missing".into())
}

#[tauri::command(async)]
pub fn cli_info() -> Result<Value, String> {
    let path = claude_path()?;
    let version = update::version(&path)?;
    Ok(json!({
        "path": path,
        "version": version,
        "channel": update::channel(),
    }))
}

fn stream_command(cwd: &Path) -> Result<Command, String> {
    if !cwd.is_absolute() || !cwd.is_dir() {
        return Err("Working directory does not exist".into());
    }
    let mut cmd = Command::new(claude_path()?);
    cmd.current_dir(cwd).env_remove("CLAUDECODE").args([
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
    ]);
    Ok(cmd)
}

// The history picker has no project. Don't give an arbitrary launch directory
// (or the most recent project) permission to run hooks, plugins or MCP servers.
fn landing_command(cwd: &Path) -> Result<Command, String> {
    let mut cmd = stream_command(cwd)?;
    cmd.args([
        compat::SAFE_MODE,
        "--setting-sources",
        "user",
        "--no-session-persistence",
        "--tools",
        "",
    ]);
    Ok(cmd)
}

fn cli_command(
    cwd: &Path,
    resume: Option<&str>,
    model: Option<&str>,
    permission: Option<&str>,
    effort: Option<&str>,
) -> Result<Command, String> {
    let mut cmd = stream_command(cwd)?;
    if compat::can_forward(cmd.get_program()) {
        cmd.arg(compat::FORWARD);
    }
    cmd.env("CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING", "1")
        .args([
            "--include-partial-messages",
            "--permission-prompt-tool",
            "stdio",
            // Makes switching available after confirmation, without selecting it.
            "--allow-dangerously-skip-permissions",
        ]);
    for (flag, value) in [
        ("--resume", resume),
        ("--model", model),
        ("--permission-mode", permission),
        ("--effort", effort),
    ] {
        if let Some(value) = value {
            if value.trim().is_empty()
                || value.trim_start().starts_with('-')
                || value.contains(char::is_control)
            {
                return Err(format!("Invalid value for {flag}"));
            }
            cmd.arg(flag).arg(value);
        }
    }
    Ok(cmd)
}

fn apply_fork(
    command: &mut Command,
    resume: Option<&str>,
    resume_at: Option<&str>,
    fork: bool,
    subtask: bool,
) -> Result<(), String> {
    if subtask && (resume_at.is_some() || resume.is_some_and(|id| !fork || !crate::valid_id(id))) {
        return Err("A resumed subtask requires a fork of an existing session".into());
    }
    // A partial resume must never replace the active branch of the source
    // session. Claude includes the anchor itself in the new conversation.
    if let Some(anchor) = resume_at {
        if !fork || !resume.is_some_and(crate::valid_id) || !crate::valid_id(anchor) {
            return Err("Rewind requires a session ID, a message ID and a new branch".into());
        }
        command.arg("--resume-session-at").arg(anchor);
    }
    if fork {
        if resume.is_none() {
            return Err("Fork requires an existing session".into());
        }
        command.arg("--fork-session");
    }
    if subtask {
        // The child has a separate process and history cursor. Only the parent
        // should appear in the session picker after a manual delegation.
        command.arg("--no-session-persistence");
    }
    Ok(())
}

#[tauri::command]
pub fn start_landing_cli(
    app: AppHandle,
    state: State<'_, Bridge>,
    generation: u32,
) -> Result<PathBuf, String> {
    let cwd = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&cwd).map_err(|e| e.to_string())?;
    let command = landing_command(&cwd)?;
    let path = PathBuf::from(command.get_program());
    state.start(generation, command, None, move |event| {
        let _ = app.emit("cli-event", event);
    })?;
    Ok(path)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn start_cli(
    app: AppHandle,
    state: State<'_, Bridge>,
    cwd: String,
    resume: Option<String>,
    resume_at: Option<String>,
    fork: Option<bool>,
    subtask: Option<bool>,
    model: Option<String>,
    permission: Option<String>,
    effort: Option<String>,
    prompt_keys: Option<Vec<String>>,
    generation: u32,
) -> Result<(), String> {
    let mut command = cli_command(
        Path::new(&cwd),
        resume.as_deref(),
        model.as_deref(),
        permission.as_deref(),
        effort.as_deref(),
    )?;
    apply_fork(
        &mut command,
        resume.as_deref(),
        resume_at.as_deref(),
        fork.unwrap_or(false),
        subtask.unwrap_or(false),
    )?;
    let prompt = crate::settings::system_prompt(prompt_keys.as_deref().unwrap_or_default())?;
    state.start(generation, command, prompt, move |event| {
        let _ = app.emit("cli-event", event);
    })
}

#[tauri::command]
pub fn send_cli(state: State<'_, Bridge>, generation: u32, message: Value) -> Result<(), String> {
    state.send(generation, message)
}

#[tauri::command]
pub fn stop_cli(state: State<'_, Bridge>, generation: u32) {
    state.stop_one(generation);
}

fn launch(
    mut command: Command,
    identity: Arc<()>,
    prompt: Option<String>,
    emit: impl Fn(Value) + Clone + Send + 'static,
) -> io::Result<Session> {
    let startup = compat::Startup::capture(&command);
    let (job, mut child) = Job::spawn(
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped()),
    )?;
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let (tx, rx) = mpsc::sync_channel(32);
    let session = Session {
        tx,
        job: job.clone(),
        identity,
    };
    let mut init = json!({
        "type": "control_request",
        "request_id": "ccg-init",
        "request": {"subtype": "initialize"}
    });
    if let Some(text) = prompt {
        // A resumed session's cached system prompt can hide the new instructions.
        init["request"]["systemPromptSnapshot"] = Value::Bool(false);
        init["request"]["appendSystemPrompt"] = Value::String(text);
    }
    session.tx.send(init).expect("the receiver is still local");

    // A long image or a blocked CLI must not block Tauri's UI thread.
    let send_error = emit.clone();
    thread::spawn(move || {
        for (index, message) in rx.into_iter().enumerate() {
            let line = serde_json::to_vec(&message).expect("serializing a JSON value");
            if let Err(error) = stdin.write_all(&line).and_then(|_| stdin.write_all(b"\n")) {
                // A CLI that rejects argv can close stdin before ccg-init.
                // Let the exit event deliver its actual diagnostic in that case.
                if index != 0
                    || !matches!(
                        error.kind(),
                        io::ErrorKind::BrokenPipe | io::ErrorKind::NotConnected
                    )
                {
                    send_error(json!({"type":"ccg_error","error":error.to_string()}));
                }
                break;
            }
        }
    });
    let relay = emit.clone();
    let reader = thread::spawn(move || {
        let mut stream = BufReader::new(stdout);
        let silent = matches!(stream.fill_buf(), Ok([]));
        if let Err(error) = read_stream(stream, &relay) {
            relay(json!({"type":"ccg_error","error":error.to_string()}));
            return false;
        }
        silent
    });
    let diagnostics = thread::spawn(move || stderr_tail(stderr));
    thread::spawn(move || {
        let status = child.wait();
        // A child tool might still have inherited the writer ends of our
        // pipes. Close the job first, then drain through the final result.
        job.close();
        let silent = reader.join().unwrap_or(false);
        let stderr = diagnostics.join().unwrap_or_default();
        let mut exit = json!({"type":"ccg_exit", "error":null});
        if silent && matches!(&status, Ok(code) if !code.success()) {
            if let Some(action) = startup.rejected(&stderr) {
                exit["compat"] = json!(action);
            }
        }
        let error = match status {
            Ok(status) if status.success() => None,
            Ok(status) if stderr.is_empty() => Some(format!("Claude Code exited ({status})")),
            Ok(_) => Some(stderr),
            Err(error) => Some(error.to_string()),
        };
        exit["error"] = json!(error);
        emit(exit);
    });
    Ok(session)
}

fn read_stream(mut reader: impl BufRead, emit: &impl Fn(Value)) -> io::Result<()> {
    let mut line = Vec::new();
    let mut warned = false;
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line)? == 0 {
            return Ok(());
        }
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        match serde_json::from_slice::<Value>(&line) {
            Ok(mut message) if message.is_object() => {
                // get_settings contains arbitrary env and hook definitions. Only
                // send the resolved selection to the WebView, never credentials.
                if message["type"] == "control_response" {
                    if let Some(data) = message.pointer_mut("/response/response") {
                        if data.get("effective").is_some()
                            || data.get("sources").is_some() && data.get("applied").is_some()
                        {
                            let levels: serde_json::Map<String, Value> = data["effective"]
                                ["modelSettings"]
                                .as_object()
                                .into_iter()
                                .flatten()
                                .filter_map(|(id, settings)| {
                                    Some((
                                        id.clone(),
                                        Value::String(settings["effortLevel"].as_str()?.into()),
                                    ))
                                })
                                .collect();
                            // Forward policy flags and declarative event names only. Never
                            // forward command text, HTTP headers or other settings secrets.
                            let policy = data["sources"]
                                .as_array()
                                .into_iter()
                                .flatten()
                                .find(|s| {
                                    matches!(
                                        s["source"].as_str(),
                                        Some("policySettings" | "managedSettings")
                                    )
                                })
                                .map(|s| &s["settings"]);
                            let managed = policy.map(|p| json!({
                                "only":p["allowManagedHooksOnly"].as_bool(),
                                "disabled":p["disableAllHooks"].as_bool(),
                                "events":p["hooks"].as_object().map(|v|v.keys().collect::<Vec<_>>())
                            }));
                            *data = json!({
                                "managedHooks":managed,
                                "applied": {
                                    "model":data["applied"]["model"],
                                    "effort":data["applied"]["effort"],
                                    "ultracode":data["applied"]["ultracode"]
                                },
                                "levels":levels,
                                "disableBypass":data["effective"]["permissions"]["disableBypassPermissionsMode"],
                                "configuredModel":data["effective"]["model"].as_str()
                            });
                        }
                    }
                }
                emit(message)
            }
            _ if !warned => {
                warned = true;
                emit(
                    json!({"type":"ccg_warning", "error":"Unexpected non-JSON output from Claude Code"}),
                );
            }
            _ => {}
        }
    }
}

fn stderr_tail(mut reader: impl Read) -> String {
    const LIMIT: usize = 8192;
    let mut tail = Vec::new();
    let mut buf = [0; LIMIT];
    while let Ok(n) = reader.read(&mut buf) {
        if n == 0 {
            break;
        }
        tail.extend_from_slice(&buf[..n]);
        if tail.len() > LIMIT {
            tail.drain(..tail.len() - LIMIT);
        }
    }
    String::from_utf8_lossy(&tail).trim().to_owned()
}

#[cfg(test)]
mod tests;
