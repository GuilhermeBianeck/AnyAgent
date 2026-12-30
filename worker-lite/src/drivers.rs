//! All 4 Worker Drivers in native Rust for `anyagent-worker-lite`:
//!   1. `exec`      — async child process + OS/OCI sandbox + separate stdout/stderr
//!   2. `pty`       — native Unix `openpty` interactive terminal + `stdin` + `TIOCSWINSZ` resize
//!   3. `http`      — Ollama / OpenAI / ComfyUI / raw HTTP with worker-local `headersEnv`
//!   4. `mcp-proxy` — local stdio MCP server discovery (`tools/list`) + `tools/call` federation

use crate::config::{LocalAgentConfig, McpProxyConfig, McpProxyEntry, resolve_validated_cwd};
use crate::sandbox::wrap_with_sandbox;
use crate::worktree::{format_worktree_report, validate_caller_verify_cmd, WorktreeSession};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::env;
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{mpsc, oneshot, Mutex};

const MAX_CAPTURED_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone)]
pub enum WorkerOutbound {
    JsonRpc(Value),
    Binary(Vec<u8>),
}

pub enum TaskControl {
    Kill,
    Stdin(Vec<u8>),
    Resize { cols: u16, rows: u16 },
}

pub fn sanitize_env(allowlist: Option<&[String]>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for key in ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TERM", "TMPDIR", "SHELL"] {
        if let Ok(val) = env::var(key) {
            out.insert(key.to_string(), val);
        }
    }
    if let Some(extra) = allowlist {
        for key in extra {
            if let Ok(val) = env::var(key) {
                out.insert(key.clone(), val);
            }
        }
    }
    out
}

fn send_chunk(tx: &mpsc::UnboundedSender<WorkerOutbound>, task_id: &str, execution_id: Option<&str>, stream: &str, text: &str) {
    let mut params = json!({
        "taskId": task_id,
        "stream": stream,
        "text": text,
    });
    if let Some(eid) = execution_id {
        params["executionId"] = json!(eid);
    }
    let _ = tx.send(WorkerOutbound::JsonRpc(json!({
        "jsonrpc": "2.0",
        "method": "chunk",
        "params": params,
    })));
}

fn send_output(
    tx: &mpsc::UnboundedSender<WorkerOutbound>,
    task_id: &str,
    execution_id: Option<&str>,
    kind: &str,
    payload: Value,
) {
    let mut params = json!({
        "taskId": task_id,
        "type": kind,
        "payload": payload,
    });
    if let Some(eid) = execution_id {
        params["executionId"] = json!(eid);
    }
    let _ = tx.send(WorkerOutbound::JsonRpc(json!({
        "jsonrpc": "2.0",
        "method": "output",
        "params": params,
    })));
}

fn send_exit(
    tx: &mpsc::UnboundedSender<WorkerOutbound>,
    task_id: Option<&str>,
    execution_id: Option<&str>,
    code: i32,
) {
    let mut params = json!({ "code": code });
    if let Some(tid) = task_id {
        params["taskId"] = json!(tid);
    }
    if let Some(eid) = execution_id {
        params["executionId"] = json!(eid);
    }
    let _ = tx.send(WorkerOutbound::JsonRpc(json!({
        "jsonrpc": "2.0",
        "method": "exit",
        "params": params,
    })));
}

fn cap_head_tail(s: &str) -> String {
    if s.len() <= MAX_CAPTURED_BYTES {
        return s.to_string();
    }
    let half = MAX_CAPTURED_BYTES / 2 - 48;
    let head = &s[..s.floor_char_boundary(half)];
    let tail = &s[s.ceil_char_boundary(s.len() - half)..];
    format!("{head}\n\n...[truncated {} bytes]...\n\n{tail}", s.len() - MAX_CAPTURED_BYTES)
}

// ---------------------------------------------------------------------------
// Driver 1: `exec`
// ---------------------------------------------------------------------------

async fn kill_child_tree(child: &mut Child, pid: Option<u32>) {
    #[cfg(unix)]
    if let Some(p) = pid {
        if p > 1 {
            unsafe {
                let _ = libc::kill(-(p as libc::pid_t), libc::SIGKILL);
            }
        }
    }
    let _ = child.kill().await;
    let _ = child.wait().await;
}

pub fn is_valid_session_id(s: &str) -> bool {
    let len = s.len();
    (4..=128).contains(&len)
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
}

pub fn apply_resume_args(
    agent: &LocalAgentConfig,
    base_args: &[String],
    resume_session_id: Option<&str>,
) -> Vec<String> {
    let Some(raw) = resume_session_id else {
        return base_args.to_vec();
    };
    let clean = raw.trim();
    if !is_valid_session_id(clean) {
        return base_args.to_vec();
    }
    if let Some(tpl) = &agent.resume_args {
        if !tpl.is_empty() {
            return tpl
                .iter()
                .map(|a| a.replace("{{session_id}}", clean))
                .collect();
        }
    }
    if base_args.iter().any(|a| a.contains("{{session_id}}")) {
        return base_args
            .iter()
            .map(|a| a.replace("{{session_id}}", clean))
            .collect();
    }
    let file_name = std::path::Path::new(&agent.binary)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&agent.binary);
    let bin_base = file_name
        .strip_suffix(".exe")
        .unwrap_or(file_name)
        .to_ascii_lowercase();
    if bin_base == "claude" && !base_args.iter().any(|a| a == "--resume" || a == "-r") {
        let mut out = vec!["--resume".to_string(), clean.to_string()];
        out.extend(base_args.iter().cloned());
        return out;
    }
    if bin_base == "codex"
        && base_args.first().map(|s| s.as_str()) == Some("exec")
        && base_args.get(1).map(|s| s.as_str()) != Some("resume")
    {
        let mut out = vec!["exec".to_string(), "resume".to_string(), clean.to_string()];
        out.extend(base_args[1..].iter().cloned());
        return out;
    }
    base_args.to_vec()
}

pub fn extract_session_id_from_jsonl(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
        return None;
    }
    let val: Value = serde_json::from_str(trimmed).ok()?;
    let candidate = val
        .get("session_id")
        .or_else(|| val.get("thread_id"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim())?;
    if is_valid_session_id(candidate) {
        Some(candidate.to_string())
    } else {
        None
    }
}

pub fn substitute_prompt_args(args: &[String], prompt: Option<&str>) -> (Vec<String>, bool) {
    let has_placeholder = args.iter().any(|a| a.contains("{{prompt}}"));
    if !has_placeholder {
        return (args.to_vec(), false);
    }
    let prompt_text = prompt.unwrap_or("");
    let replaced = args
        .iter()
        .map(|a| a.replace("{{prompt}}", prompt_text))
        .collect();
    (replaced, true)
}

pub fn normalize_pty_initial_context(ctx: &str) -> &str {
    let trimmed_start = ctx.trim_start_matches([' ', '\t']);
    if let Some(rest) = trimmed_start.strip_prefix("[Current task]\r\n") {
        rest
    } else if let Some(rest) = trimmed_start.strip_prefix("[Current task]\n") {
        rest
    } else {
        ctx
    }
}

#[allow(dead_code, clippy::too_many_arguments)]
pub fn spawn_exec_task(
    agent: LocalAgentConfig,
    task_id: String,
    execution_id: Option<String>,
    context: Option<String>,
    requested_cwd: Option<String>,
    requested_worktree: bool,
    tx: mpsc::UnboundedSender<WorkerOutbound>,
    ctrl_rx: mpsc::UnboundedReceiver<TaskControl>,
    on_done: oneshot::Sender<()>,
) -> Result<Option<u32>, String> {
    spawn_exec_task_ext(
        agent,
        task_id,
        execution_id,
        context,
        requested_cwd,
        requested_worktree,
        None,
        None,
        tx,
        ctrl_rx,
        on_done,
    )
}

#[allow(dead_code, clippy::too_many_arguments)]
pub fn spawn_exec_task_ext(
    agent: LocalAgentConfig,
    task_id: String,
    execution_id: Option<String>,
    context: Option<String>,
    requested_cwd: Option<String>,
    requested_worktree: bool,
    requested_verify_cmd: Option<Vec<String>>,
    base_patch: Option<String>,
    tx: mpsc::UnboundedSender<WorkerOutbound>,
    ctrl_rx: mpsc::UnboundedReceiver<TaskControl>,
    on_done: oneshot::Sender<()>,
) -> Result<Option<u32>, String> {
    spawn_exec_task_with_resume(
        agent,
        task_id,
        execution_id,
        context,
        requested_cwd,
        requested_worktree,
        requested_verify_cmd,
        base_patch,
        None,
        tx,
        ctrl_rx,
        on_done,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn spawn_exec_task_with_resume(
    agent: LocalAgentConfig,
    task_id: String,
    execution_id: Option<String>,
    context: Option<String>,
    requested_cwd: Option<String>,
    requested_worktree: bool,
    requested_verify_cmd: Option<Vec<String>>,
    base_patch: Option<String>,
    resume_session_id: Option<String>,
    tx: mpsc::UnboundedSender<WorkerOutbound>,
    mut ctrl_rx: mpsc::UnboundedReceiver<TaskControl>,
    on_done: oneshot::Sender<()>,
) -> Result<Option<u32>, String> {
    let base_cwd = resolve_validated_cwd(&agent, requested_cwd.as_deref())?;
    let effective_verify_command: Option<Vec<String>> = match &agent.verify_command {
        Some(cmd) if !cmd.is_empty() => Some(cmd.clone()),
        _ => match requested_verify_cmd {
            Some(ref caller_cmd) if !caller_cmd.is_empty() => {
                Some(validate_caller_verify_cmd(caller_cmd)?)
            }
            _ => None,
        },
    };

    let has_base_patch = base_patch
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let use_worktree = requested_worktree || agent.worktree.unwrap_or(false) || has_base_patch;
    let mut wt_session = if use_worktree {
        Some(WorktreeSession::create_with_patch(
            &base_cwd,
            &task_id,
            base_patch.as_deref(),
        )?)
    } else {
        None
    };

    let cwd = wt_session
        .as_ref()
        .map(|wt| wt.worktree_cwd.clone())
        .unwrap_or(base_cwd);

    let wt_allowed = wt_session
        .as_ref()
        .map(|wt| wt.sandbox_allowed_cwds(agent.allowed_cwds.as_deref()));
    let effective_allowed = wt_allowed.as_deref().or(agent.allowed_cwds.as_deref());

    let resumed_args = apply_resume_args(&agent, &agent.args, resume_session_id.as_deref());
    let (effective_args, has_prompt_placeholder) =
        substitute_prompt_args(&resumed_args, context.as_deref());

    let wrapped = match wrap_with_sandbox(
        &agent.binary,
        &effective_args,
        &agent.sandbox,
        &cwd,
        effective_allowed,
        agent.container.as_ref(),
    ) {
        Ok(w) => w,
        Err(e) => {
            if let Some(mut wt) = wt_session.take() {
                wt.cleanup();
            }
            return Err(e);
        }
    };

    let mut cmd = Command::new(&wrapped.command);
    cmd.args(&wrapped.args)
        .current_dir(&cwd)
        .env_clear()
        .envs(sanitize_env(agent.env_allowlist.as_deref()))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    cmd.process_group(0);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            if let Some(mut wt) = wt_session.take() {
                wt.cleanup();
            }
            return Err(format!("Failed to spawn {}: {e}", wrapped.command));
        }
    };
    let pid = child.id();

    if let Some(mut stdin) = child.stdin.take() {
        if has_prompt_placeholder {
            tokio::spawn(async move {
                let _ = stdin.shutdown().await;
            });
        } else if let Some(ctx) = context {
            tokio::spawn(async move {
                let mut payload = ctx;
                if !payload.ends_with('\n') {
                    payload.push('\n');
                }
                let _ = stdin.write_all(payload.as_bytes()).await;
                let _ = stdin.shutdown().await;
            });
        } else {
            tokio::spawn(async move {
                let _ = stdin.shutdown().await;
            });
        }
    }

    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let timeout_ms = agent.timeout_ms;

    tokio::spawn(async move {
        let _keep_sandbox = wrapped; // keeps Seatbelt temp profile alive until process finishes
        let stdout_buf = Arc::new(Mutex::new(String::new()));
        let stderr_buf = Arc::new(Mutex::new(String::new()));

        let tx_out = tx.clone();
        let tid_out = task_id.clone();
        let eid_out = execution_id.clone();
        let sbuf_out = stdout_buf.clone();
        let out_handle = tokio::spawn(async move {
            if let Some(mut reader) = stdout.take() {
                let mut buf = [0u8; 4096];
                while let Ok(n) = reader.read(&mut buf).await {
                    if n == 0 {
                        break;
                    }
                    let text = String::from_utf8_lossy(&buf[..n]).to_string();
                    send_chunk(&tx_out, &tid_out, eid_out.as_deref(), "stdout", &text);
                    let mut guard = sbuf_out.lock().await;
                    if guard.len() < MAX_CAPTURED_BYTES * 4 {
                        guard.push_str(&text);
                    }
                }
            }
        });

        let tx_err = tx.clone();
        let tid_err = task_id.clone();
        let eid_err = execution_id.clone();
        let ebuf_err = stderr_buf.clone();
        let err_handle = tokio::spawn(async move {
            if let Some(mut reader) = stderr.take() {
                let mut buf = [0u8; 4096];
                while let Ok(n) = reader.read(&mut buf).await {
                    if n == 0 {
                        break;
                    }
                    let text = String::from_utf8_lossy(&buf[..n]).to_string();
                    send_chunk(&tx_err, &tid_err, eid_err.as_deref(), "stderr", &text);
                    let mut guard = ebuf_err.lock().await;
                    if guard.len() < MAX_CAPTURED_BYTES * 2 {
                        guard.push_str(&text);
                    }
                }
            }
        });

        let mut killed = false;
        let mut timed_out = false;
        let exit_code: i32 = loop {
            tokio::select! {
                status = child.wait() => {
                    break status.ok().and_then(|s| s.code()).unwrap_or(if timed_out { 124 } else if killed { 137 } else { 1 });
                }
                ctrl = ctrl_rx.recv() => {
                    if let Some(TaskControl::Kill) = ctrl {
                        killed = true;
                        kill_child_tree(&mut child, pid).await;
                        break 137;
                    }
                }
                _ = async {
                    match timeout_ms {
                        Some(ms) => tokio::time::sleep(std::time::Duration::from_millis(ms)).await,
                        None => std::future::pending::<()>().await,
                    }
                } => {
                    killed = true;
                    timed_out = true;
                    kill_child_tree(&mut child, pid).await;
                    break 124;
                }
            }
        };

        let _ = out_handle.await;
        let _ = err_handle.await;

        let out_str = stdout_buf.lock().await.trim().to_string();
        let err_str = stderr_buf.lock().await.trim().to_string();
        let captured_session_id = out_str
            .lines()
            .filter_map(extract_session_id_from_jsonl)
            .last();

        let mut final_exit = exit_code;
        if let Some(mut wt) = wt_session.take() {
            if !killed && exit_code == 0 {
                let primary = if !out_str.is_empty() {
                    out_str.as_str()
                } else {
                    err_str.as_str()
                };
                let outcome = wt
                    .capture_diff_and_verify(
                        effective_verify_command.as_deref(),
                        agent.env_allowlist.as_deref(),
                    )
                    .await;
                let report = format_worktree_report(primary, &outcome);
                wt.cleanup();

                if let Some(ref v) = outcome.verified {
                    if !v.passed {
                        final_exit = if v.exit_code != 0 { v.exit_code } else { 1 };
                        let msg = format!("Exit {final_exit}: {}", cap_head_tail(&report));
                        send_output(
                            &tx,
                            &task_id,
                            execution_id.as_deref(),
                            "error",
                            json!({ "message": msg }),
                        );
                        send_exit(&tx, Some(&task_id), execution_id.as_deref(), final_exit);
                        let _ = on_done.send(());
                        return;
                    }
                }

                let mut result_payload = json!({
                    "text": cap_head_tail(&report),
                    "worktreeDiff": outcome.diff,
                });
                if let Some(ref v) = outcome.verified {
                    result_payload["verifyPassed"] = json!(v.passed);
                }
                if let Some(ref sid) = captured_session_id {
                    result_payload["workerSessionId"] = json!(sid);
                }
                send_output(
                    &tx,
                    &task_id,
                    execution_id.as_deref(),
                    "result",
                    result_payload,
                );
                send_exit(&tx, Some(&task_id), execution_id.as_deref(), 0);
                let _ = on_done.send(());
                return;
            }
            wt.cleanup();
        }

        if final_exit == 0 {
            let text = if !out_str.is_empty() {
                cap_head_tail(&out_str)
            } else {
                cap_head_tail(&err_str)
            };
            let mut result_payload = json!({ "text": text });
            if let Some(ref sid) = captured_session_id {
                result_payload["workerSessionId"] = json!(sid);
            }
            send_output(&tx, &task_id, execution_id.as_deref(), "result", result_payload);
        } else {
            let msg = if timed_out {
                format!(
                    "Process timed out after {}ms",
                    timeout_ms.unwrap_or_default()
                )
            } else if killed {
                "Task killed or timed out".to_string()
            } else if !err_str.is_empty() {
                cap_head_tail(&err_str)
            } else if !out_str.is_empty() {
                cap_head_tail(&out_str)
            } else {
                format!("Process exited with code {final_exit}")
            };
            send_output(&tx, &task_id, execution_id.as_deref(), "error", json!({ "message": msg }));
        }
        send_exit(&tx, Some(&task_id), execution_id.as_deref(), final_exit);
        let _ = on_done.send(());
    });

    Ok(pid)
}

// ---------------------------------------------------------------------------
// Driver 2: `pty` (Native Unix `openpty`)
// ---------------------------------------------------------------------------

#[cfg(unix)]
pub fn spawn_pty_task(
    agent: LocalAgentConfig,
    task_id: String,
    execution_id: Option<String>,
    context: Option<String>,
    requested_cwd: Option<String>,
    requested_worktree: bool,
    tx: mpsc::UnboundedSender<WorkerOutbound>,
    mut ctrl_rx: mpsc::UnboundedReceiver<TaskControl>,
    on_done: oneshot::Sender<()>,
) -> Result<Option<u32>, String> {
    use std::os::fd::FromRawFd;
    use std::os::unix::process::CommandExt;

    let base_cwd = resolve_validated_cwd(&agent, requested_cwd.as_deref())?;
    let use_worktree = requested_worktree || agent.worktree.unwrap_or(false);
    let mut wt_session = if use_worktree {
        Some(WorktreeSession::create(&base_cwd, &task_id)?)
    } else {
        None
    };
    let cwd = wt_session
        .as_ref()
        .map(|wt| wt.worktree_cwd.clone())
        .unwrap_or(base_cwd);
    let mut master_fd: libc::c_int = -1;
    let mut slave_fd: libc::c_int = -1;
    let mut ws = libc::winsize {
        ws_row: 24,
        ws_col: 80,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    let rc = unsafe {
        libc::openpty(
            &mut master_fd,
            &mut slave_fd,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut ws,
        )
    };
    if rc != 0 {
        return Err("openpty() failed".into());
    }

    let mut std_cmd = std::process::Command::new(&agent.binary);
    std_cmd
        .args(&agent.args)
        .current_dir(&cwd)
        .env_clear()
        .envs(sanitize_env(agent.env_allowlist.as_deref()))
        .env("TERM", "xterm-256color");

    let slave_for_child = slave_fd;
    let master_for_child = master_fd;
    unsafe {
        std_cmd.pre_exec(move || {
            libc::close(master_for_child);
            libc::setsid();
            #[cfg(target_os = "macos")]
            libc::ioctl(slave_for_child, libc::TIOCSCTTY as libc::c_ulong, 0);
            #[cfg(target_os = "linux")]
            libc::ioctl(slave_for_child, libc::TIOCSCTTY as libc::c_ulong, 0);
            libc::dup2(slave_for_child, 0);
            libc::dup2(slave_for_child, 1);
            libc::dup2(slave_for_child, 2);
            if slave_for_child > 2 {
                libc::close(slave_for_child);
            }
            Ok(())
        });
    }

    let mut child = Command::from(std_cmd)
        .spawn()
        .map_err(|e| {
            unsafe {
                libc::close(master_fd);
                libc::close(slave_fd);
            }
            format!("Failed to spawn PTY process {}: {e}", agent.binary)
        })?;
    unsafe { libc::close(slave_fd) };
    let pid = child.id();

    // Write initial context if provided (strip bare `[Current task]\n` header when no prior history exists)
    if let Some(ctx) = context {
        let cleaned = normalize_pty_initial_context(&ctx);
        if !cleaned.is_empty() {
            let mut payload = cleaned.to_string();
            if !payload.ends_with('\n') {
                payload.push('\n');
            }
            unsafe {
                libc::write(
                    master_fd,
                    payload.as_ptr() as *const libc::c_void,
                    payload.len(),
                );
            }
        }
    }

    let reader_fd = unsafe { libc::dup(master_fd) };
    let captured = Arc::new(Mutex::new(String::new()));
    let cap_clone = captured.clone();
    let tx_read = tx.clone();
    let tid_read = task_id.clone();
    let eid_read = execution_id.clone();

    let read_handle = tokio::task::spawn_blocking(move || {
        use std::io::Read;
        let mut file = unsafe { std::fs::File::from_raw_fd(reader_fd) };
        let mut buf = [0u8; 4096];
        let mut local_acc = String::new();
        loop {
            match file.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let bytes = buf[..n].to_vec();
                    let text = String::from_utf8_lossy(&bytes).to_string();
                    let _ = tx_read.send(WorkerOutbound::Binary(bytes));
                    send_chunk(&tx_read, &tid_read, eid_read.as_deref(), "tty", &text);
                    if local_acc.len() < MAX_CAPTURED_BYTES * 2 {
                        local_acc.push_str(&text);
                    }
                }
            }
        }
        local_acc
    });

    tokio::spawn(async move {
        let mut killed = false;
        let exit_code = loop {
            tokio::select! {
                status = child.wait() => {
                    break status.ok().and_then(|s| s.code()).unwrap_or(if killed { 137 } else { 1 });
                }
                ctrl = ctrl_rx.recv() => {
                    match ctrl {
                        Some(TaskControl::Kill) => {
                            killed = true;
                            kill_child_tree(&mut child, pid).await;
                            break 137;
                        }
                        Some(TaskControl::Stdin(data)) => {
                            unsafe {
                                libc::write(master_fd, data.as_ptr() as *const libc::c_void, data.len());
                            }
                        }
                        Some(TaskControl::Resize { cols, rows }) => {
                            let ws = libc::winsize {
                                ws_row: rows,
                                ws_col: cols,
                                ws_xpixel: 0,
                                ws_ypixel: 0,
                            };
                            unsafe {
                                libc::ioctl(master_fd, libc::TIOCSWINSZ as libc::c_ulong, &ws);
                            }
                        }
                        None => {}
                    }
                }
            }
        };
        unsafe { libc::close(master_fd) };
        let acc = read_handle.await.unwrap_or_default();
        *cap_clone.lock().await = acc.clone();

        let mut final_exit = exit_code;
        if let Some(mut wt) = wt_session.take() {
            if !killed && exit_code == 0 {
                let outcome = wt
                    .capture_diff_and_verify(
                        agent.verify_command.as_deref(),
                        agent.env_allowlist.as_deref(),
                    )
                    .await;
                let report = format_worktree_report(acc.trim(), &outcome);
                wt.cleanup();

                if let Some(ref v) = outcome.verified {
                    if !v.passed {
                        final_exit = if v.exit_code != 0 { v.exit_code } else { 1 };
                        send_output(
                            &tx,
                            &task_id,
                            execution_id.as_deref(),
                            "error",
                            json!({ "message": format!("Exit {final_exit}: {}", cap_head_tail(&report)) }),
                        );
                        send_exit(&tx, Some(&task_id), execution_id.as_deref(), final_exit);
                        let _ = on_done.send(());
                        return;
                    }
                }

                let mut result_payload = json!({
                    "text": cap_head_tail(&report),
                    "worktreeDiff": outcome.diff,
                });
                if let Some(ref v) = outcome.verified {
                    result_payload["verifyPassed"] = json!(v.passed);
                }
                send_output(
                    &tx,
                    &task_id,
                    execution_id.as_deref(),
                    "result",
                    result_payload,
                );
                send_exit(&tx, Some(&task_id), execution_id.as_deref(), 0);
                let _ = on_done.send(());
                return;
            }
            wt.cleanup();
        }

        if final_exit == 0 {
            send_output(&tx, &task_id, execution_id.as_deref(), "result", json!({ "text": cap_head_tail(acc.trim()) }));
        } else {
            send_output(&tx, &task_id, execution_id.as_deref(), "error", json!({ "message": format!("PTY exited with code {final_exit}") }));
        }
        send_exit(&tx, Some(&task_id), execution_id.as_deref(), final_exit);
        let _ = on_done.send(());
    });

    Ok(pid)
}

#[cfg(not(unix))]
pub fn spawn_pty_task(
    agent: LocalAgentConfig,
    task_id: String,
    execution_id: Option<String>,
    context: Option<String>,
    requested_cwd: Option<String>,
    requested_worktree: bool,
    tx: mpsc::UnboundedSender<WorkerOutbound>,
    ctrl_rx: mpsc::UnboundedReceiver<TaskControl>,
    on_done: oneshot::Sender<()>,
) -> Result<Option<u32>, String> {
    spawn_exec_task(agent, task_id, execution_id, context, requested_cwd, requested_worktree, tx, ctrl_rx, on_done)
}

// ---------------------------------------------------------------------------
// Driver 3: `http` (Ollama / OpenAI / ComfyUI / Raw REST)
// ---------------------------------------------------------------------------

pub fn spawn_http_task(
    agent: LocalAgentConfig,
    task_id: String,
    execution_id: Option<String>,
    context: Option<String>,
    tx: mpsc::UnboundedSender<WorkerOutbound>,
    mut ctrl_rx: mpsc::UnboundedReceiver<TaskControl>,
    on_done: oneshot::Sender<()>,
) -> Result<Option<u32>, String> {
    let http_cfg = agent
        .http
        .clone()
        .ok_or_else(|| format!("HTTP agent \"{}\" missing http config", agent.name))?;

    tokio::spawn(async move {
        let prompt = context.unwrap_or_default();
        let format = http_cfg.format.as_deref().unwrap_or("raw");
        let client = reqwest::Client::new();

        let method = http_cfg
            .method
            .as_deref()
            .unwrap_or("POST")
            .parse::<reqwest::Method>()
            .unwrap_or(reqwest::Method::POST);

        let mut req = client.request(method, &http_cfg.url);
        for (k, v) in &http_cfg.headers {
            req = req.header(k, v);
        }
        for (hdr, env_var) in &http_cfg.headers_env {
            if let Ok(secret) = env::var(env_var) {
                if !secret.is_empty() {
                    let val = if hdr.eq_ignore_ascii_case("authorization") && !secret.contains(' ') {
                        format!("Bearer {secret}")
                    } else {
                        secret
                    };
                    req = req.header(hdr, val);
                }
            }
        }

        let body = match format {
            "ollama" => json!({
                "model": http_cfg.model.as_deref().unwrap_or("llama3.2"),
                "prompt": prompt,
                "stream": false,
            }),
            "openai" => json!({
                "model": http_cfg.model.as_deref().unwrap_or("gpt-4o-mini"),
                "messages": [{ "role": "user", "content": prompt }],
                "stream": false,
            }),
            "comfyui" => json!({ "prompt": prompt }),
            _ => json!({ "prompt": prompt }),
        };

        let fut = async {
            let resp = req
                .json(&body)
                .send()
                .await
                .map_err(|e| format!("HTTP request failed: {e}"))?;
            let status = resp.status();
            let raw_text = resp
                .text()
                .await
                .map_err(|e| format!("HTTP read failed: {e}"))?;
            if !status.is_success() {
                return Err(format!("HTTP {status}: {}", cap_head_tail(&raw_text)));
            }
            let extracted = if let Ok(v) = serde_json::from_str::<Value>(&raw_text) {
                match format {
                    "ollama" => v
                        .get("response")
                        .and_then(|x| x.as_str())
                        .or_else(|| v.pointer("/message/content").and_then(|x| x.as_str()))
                        .map(|s| s.to_string())
                        .unwrap_or(raw_text),
                    "openai" => v
                        .pointer("/choices/0/message/content")
                        .and_then(|x| x.as_str())
                        .map(|s| s.to_string())
                        .unwrap_or(raw_text),
                    _ => raw_text,
                }
            } else {
                raw_text
            };
            Ok::<String, String>(extracted)
        };

        let res = tokio::select! {
            r = fut => r,
            ctrl = ctrl_rx.recv() => {
                if matches!(ctrl, Some(TaskControl::Kill)) {
                    Err("HTTP task cancelled".into())
                } else {
                    Err("HTTP task interrupted".into())
                }
            }
        };

        match res {
            Ok(text) => {
                send_chunk(&tx, &task_id, execution_id.as_deref(), "stdout", &text);
                send_output(&tx, &task_id, execution_id.as_deref(), "result", json!({ "text": cap_head_tail(&text) }));
                send_exit(&tx, Some(&task_id), execution_id.as_deref(), 0);
            }
            Err(err) => {
                send_output(&tx, &task_id, execution_id.as_deref(), "error", json!({ "message": err }));
                send_exit(&tx, Some(&task_id), execution_id.as_deref(), 1);
            }
        }
        let _ = on_done.send(());
    });

    Ok(None)
}

// ---------------------------------------------------------------------------
// Driver 4: `mcp-proxy` (Stdio & Localhost HTTP MCP Discovery + `tools/call`)
// ---------------------------------------------------------------------------

struct StdioMcpConn {
    _child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
}

impl StdioMcpConn {
    async fn start(cfg: &McpProxyConfig) -> Result<Self, String> {
        let bin = cfg
            .command
            .as_deref()
            .ok_or_else(|| "mcp-proxy requires mcp.command".to_string())?;
        let mut cmd = Command::new(bin);
        cmd.args(&cfg.args)
            .env_clear()
            .envs(sanitize_env(Some(&cfg.env_allowlist)))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(cwd) = &cfg.cwd {
            cmd.current_dir(cwd);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to start stdio MCP server \"{bin}\": {e}"))?;
        let stdin = child.stdin.take().ok_or("mcp-proxy missing stdin")?;
        let stdout = BufReader::new(child.stdout.take().ok_or("mcp-proxy missing stdout")?);
        let mut conn = Self {
            _child: child,
            stdin,
            stdout,
            next_id: 1,
        };
        let _ = conn
            .rpc(
                "initialize",
                json!({
                    "protocolVersion": "2025-11-25",
                    "capabilities": {},
                    "clientInfo": { "name": "anyagent-worker-lite", "version": "1.1.0" }
                }),
                None,
            )
            .await?;
        conn.notify("notifications/initialized", json!({})).await?;
        Ok(conn)
    }

    async fn notify(&mut self, method: &str, params: Value) -> Result<(), String> {
        let line = serde_json::to_string(&json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params
        }))
        .map_err(|e| e.to_string())?
            + "\n";
        self.stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| format!("mcp-proxy write error: {e}"))?;
        let _ = self.stdin.flush().await;
        Ok(())
    }

    async fn rpc(
        &mut self,
        method: &str,
        params: Value,
        progress_ctx: Option<(&mpsc::UnboundedSender<WorkerOutbound>, &str, Option<&str>)>,
    ) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id += 1;
        let line = serde_json::to_string(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        }))
        .map_err(|e| e.to_string())?
            + "\n";
        self.stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| format!("mcp-proxy write error: {e}"))?;
        let _ = self.stdin.flush().await;

        let mut resp_line = String::new();
        loop {
            resp_line.clear();
            let n = self
                .stdout
                .read_line(&mut resp_line)
                .await
                .map_err(|e| format!("mcp-proxy read error: {e}"))?;
            if n == 0 {
                return Err("mcp-proxy server closed stdout unexpectedly".into());
            }
            let trimmed = resp_line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let val: Value = match serde_json::from_str(trimmed) {
                Ok(v) => v,
                Err(_) => continue,
            };
            if val.get("method").and_then(|x| x.as_str()) == Some("notifications/progress") {
                if let (Some((tx, task_id, execution_id)), Some(p)) = (progress_ctx, val.get("params")) {
                    let current = p.get("progress").and_then(|x| x.as_f64()).unwrap_or(0.0);
                    let total = p.get("total").and_then(|x| x.as_f64()).unwrap_or(0.0);
                    let label = p.get("message").and_then(|x| x.as_str()).unwrap_or("");
                    send_output(
                        tx,
                        task_id,
                        execution_id,
                        "progress",
                        json!({ "current": current, "total": total, "label": label }),
                    );
                }
                continue;
            }
            if val.get("id").and_then(|x| x.as_u64()) == Some(id) {
                if let Some(err) = val.get("error") {
                    return Err(format!("MCP error: {err}"));
                }
                return Ok(val.get("result").cloned().unwrap_or(Value::Null));
            }
        }
    }
}

struct HttpMcpConn {
    url: String,
    headers_env: HashMap<String, String>,
    client: reqwest::Client,
    next_id: u64,
}

impl HttpMcpConn {
    async fn start(cfg: &McpProxyConfig) -> Result<Self, String> {
        let url = cfg
            .url
            .clone()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "mcp-proxy http mode requires mcp.url".to_string())?;
        let mut conn = Self {
            url,
            headers_env: cfg.headers_env.clone(),
            client: reqwest::Client::new(),
            next_id: 1,
        };
        let _ = conn
            .rpc(
                "initialize",
                json!({
                    "protocolVersion": "2025-11-25",
                    "capabilities": {},
                    "clientInfo": { "name": "anyagent-worker-lite", "version": "1.1.0" }
                }),
            )
            .await?;
        Ok(conn)
    }

    async fn rpc(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id += 1;
        let mut req = self
            .client
            .post(&self.url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream");
        for (hdr, env_var) in &self.headers_env {
            if let Ok(secret) = env::var(env_var) {
                if !secret.is_empty() {
                    let val = if hdr.eq_ignore_ascii_case("authorization") && !secret.contains(' ') {
                        format!("Bearer {secret}")
                    } else {
                        secret
                    };
                    req = req.header(hdr, val);
                }
            }
        }
        let resp = req
            .json(&json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": method,
                "params": params
            }))
            .send()
            .await
            .map_err(|e| format!("Local MCP HTTP request failed: {e}"))?;
        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| format!("Local MCP HTTP read failed: {e}"))?;
        if !status.is_success() {
            return Err(format!("Local MCP HTTP {status} for {method}"));
        }
        let json_line = if text.trim_start().starts_with("data:") {
            text.lines()
                .rev()
                .find(|l| l.starts_with("data:"))
                .map(|l| l[5..].trim())
                .unwrap_or("{}")
        } else {
            text.as_str()
        };
        let val: Value = serde_json::from_str(json_line)
            .map_err(|e| format!("Invalid local MCP HTTP JSON: {e}"))?;
        if let Some(err) = val.get("error") {
            return Err(format!("MCP error: {err}"));
        }
        Ok(val.get("result").cloned().unwrap_or(Value::Null))
    }
}

enum McpConn {
    Stdio(StdioMcpConn),
    Http(HttpMcpConn),
}

impl McpConn {
    async fn rpc(
        &mut self,
        method: &str,
        params: Value,
        progress_ctx: Option<(&mpsc::UnboundedSender<WorkerOutbound>, &str, Option<&str>)>,
    ) -> Result<Value, String> {
        match self {
            McpConn::Stdio(c) => c.rpc(method, params, progress_ctx).await,
            McpConn::Http(c) => c.rpc(method, params).await,
        }
    }
}

#[derive(Clone, Default)]
pub struct McpProxyManager {
    clients: Arc<HashMap<String, Arc<Mutex<McpConn>>>>,
}

impl McpProxyManager {
    pub async fn discover_all(entries: &[McpProxyEntry]) -> Result<(Self, Vec<LocalAgentConfig>), String> {
        let mut clients = HashMap::new();
        let mut discovered_agents = Vec::new();

        for entry in entries {
            let mut conn = if entry.config.url.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false) {
                McpConn::Http(HttpMcpConn::start(&entry.config).await?)
            } else {
                McpConn::Stdio(StdioMcpConn::start(&entry.config).await?)
            };
            let list_res = conn.rpc("tools/list", json!({}), None).await?;
            let tools = list_res
                .get("tools")
                .and_then(|t| t.as_array())
                .cloned()
                .unwrap_or_default();
            let prefix = entry.config.prefix.as_deref().unwrap_or(&entry.key);
            for t in tools {
                let Some(tool_name) = t.get("name").and_then(|x| x.as_str()) else {
                    continue;
                };
                let desc = t
                    .get("description")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let schema = t.get("inputSchema").cloned();
                let exposed_name = format!("{prefix}_{tool_name}");
                discovered_agents.push(LocalAgentConfig {
                    name: exposed_name,
                    driver: "mcp-proxy".into(),
                    binary: "mcp-proxy".into(),
                    args: vec![entry.key.clone(), tool_name.to_string()],
                    description: desc,
                    capabilities: vec!["mcp".into(), entry.key.clone(), tool_name.to_string()],
                    context_aware: Some(false),
                    concurrency: entry.concurrency,
                    resource_lock: None,
                    timeout_ms: entry.timeout_ms,
                    sandbox: entry.sandbox.clone(),
                    container: None,
                    cwd: None,
                    allowed_cwds: None,
                    env_allowlist: None,
                    worktree: None,
                    verify_command: None,
                    resume_args: None,
                    http: None,
                    mcp: Some(entry.config.clone()),
                    input_schema: schema,
                    mcp_proxy_key: Some(entry.key.clone()),
                    mcp_tool_name: Some(tool_name.to_string()),
                });
            }
            clients.insert(entry.key.clone(), Arc::new(Mutex::new(conn)));
        }

        Ok((
            Self {
                clients: Arc::new(clients),
            },
            discovered_agents,
        ))
    }

    pub fn spawn_proxy_task(
        &self,
        agent: LocalAgentConfig,
        task_id: String,
        execution_id: Option<String>,
        context: Option<String>,
        tool_args: Option<Value>,
        tx: mpsc::UnboundedSender<WorkerOutbound>,
        on_done: oneshot::Sender<()>,
    ) -> Result<Option<u32>, String> {
        let proxy_key = agent
            .mcp_proxy_key
            .clone()
            .ok_or_else(|| format!("Agent \"{}\" missing mcp_proxy_key", agent.name))?;
        let tool_name = agent
            .mcp_tool_name
            .clone()
            .ok_or_else(|| format!("Agent \"{}\" missing mcp_tool_name", agent.name))?;
        let client = self
            .clients
            .get(&proxy_key)
            .cloned()
            .ok_or_else(|| format!("Unknown mcp-proxy \"{proxy_key}\""))?;

        tokio::spawn(async move {
            let arguments = match tool_args {
                Some(Value::Object(map)) => Value::Object(map),
                _ => {
                    if let Some(ctx) = context {
                        serde_json::from_str::<Value>(&ctx)
                            .ok()
                            .filter(|v| v.is_object())
                            .unwrap_or_else(|| json!({ "intent": ctx }))
                    } else {
                        json!({})
                    }
                }
            };
            let call_params = json!({
                "name": tool_name,
                "arguments": arguments,
                "_meta": { "progressToken": execution_id.as_deref().unwrap_or(&task_id) }
            });
            let res = {
                let mut guard = client.lock().await;
                guard
                    .rpc(
                        "tools/call",
                        call_params,
                        Some((&tx, &task_id, execution_id.as_deref())),
                    )
                    .await
            };
            match res {
                Ok(val) => {
                    let is_err = val.get("isError").and_then(|x| x.as_bool()) == Some(true);
                    let text = val
                        .get("content")
                        .and_then(|c| c.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|item| item.get("text").and_then(|t| t.as_str()))
                                .collect::<Vec<_>>()
                                .join("\n")
                        })
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| val.to_string());
                    if is_err {
                        send_output(&tx, &task_id, execution_id.as_deref(), "error", json!({ "message": cap_head_tail(&text) }));
                        send_exit(&tx, Some(&task_id), execution_id.as_deref(), 1);
                    } else {
                        send_output(&tx, &task_id, execution_id.as_deref(), "result", json!({ "text": cap_head_tail(&text) }));
                        send_exit(&tx, Some(&task_id), execution_id.as_deref(), 0);
                    }
                }
                Err(err) => {
                    send_output(&tx, &task_id, execution_id.as_deref(), "error", json!({ "message": err }));
                    send_exit(&tx, Some(&task_id), execution_id.as_deref(), 1);
                }
            }
            let _ = on_done.send(());
        });

        Ok(None)
    }
}

#[cfg(test)]
mod wave6_tests {
    use super::*;

    fn mk_agent(binary: &str, resume_args: Option<Vec<&str>>) -> LocalAgentConfig {
        LocalAgentConfig {
            name: "test".into(),
            driver: "exec".into(),
            binary: binary.into(),
            args: vec![],
            description: String::new(),
            capabilities: vec![],
            context_aware: None,
            concurrency: 1,
            resource_lock: None,
            timeout_ms: None,
            sandbox: "none".into(),
            container: None,
            cwd: None,
            allowed_cwds: None,
            env_allowlist: None,
            worktree: None,
            verify_command: None,
            resume_args: resume_args.map(|v| v.into_iter().map(|s| s.to_string()).collect()),
            http: None,
            mcp: None,
            input_schema: None,
            mcp_proxy_key: None,
            mcp_tool_name: None,
        }
    }

    #[test]
    fn apply_resume_args_handles_claude_codex_custom_and_rejects_bad_ids() {
        let claude = mk_agent("/usr/local/bin/claude", None);
        let base_claude = vec!["-p".into(), "--permission-mode".into(), "acceptEdits".into()];
        assert_eq!(
            apply_resume_args(&claude, &base_claude, Some("sess_abc-123.45")),
            vec!["--resume", "sess_abc-123.45", "-p", "--permission-mode", "acceptEdits"]
        );
        // Reject injection characters fail-closed
        assert_eq!(
            apply_resume_args(&claude, &base_claude, Some("bad;rm -rf /")),
            base_claude
        );

        let codex = mk_agent("codex", None);
        let base_codex = vec!["exec".into(), "--full-auto".into(), "-".into()];
        assert_eq!(
            apply_resume_args(&codex, &base_codex, Some("thr_987654")),
            vec!["exec", "resume", "thr_987654", "--full-auto", "-"]
        );

        let custom = mk_agent("mycli", Some(vec!["chat", "--continue", "{{session_id}}"]));
        assert_eq!(
            apply_resume_args(&custom, &[], Some("sid_4242")),
            vec!["chat", "--continue", "sid_4242"]
        );
    }

    #[test]
    fn extract_session_id_from_claude_and_codex_jsonl() {
        assert_eq!(
            extract_session_id_from_jsonl(r#"{"type":"result","session_id":"claude_sess_101","result":"ok"}"#),
            Some("claude_sess_101".into())
        );
        assert_eq!(
            extract_session_id_from_jsonl(r#"{"type":"thread.started","thread_id":"codex_thr_202"}"#),
            Some("codex_thr_202".into())
        );
        assert_eq!(
            extract_session_id_from_jsonl(r#"{"type":"result","session_id":"bad id;whoami"}"#),
            None
        );
        assert_eq!(extract_session_id_from_jsonl("not json"), None);
    }
}
