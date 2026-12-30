//! Async Protocol v3 WebSocket client for `anyagent-worker-lite`.
//! Supports mutual Ed25519 authentication, MITM fingerprint rejection,
//! multi-slot concurrent execution across all 4 drivers, binary PTY stdin,
//! targeted `kill`, reconnect with active task reporting, and clean stop on 4403.

use crate::config::{upsert_dotenv_0600, LoadedWorkerSettings, LocalAgentConfig};
use crate::drivers::{
    spawn_exec_task_with_resume, spawn_http_task, spawn_pty_task, McpProxyManager, TaskControl,
    WorkerOutbound,
};
use crate::protocol::{
    random_nonce_hex, verify_hub_signature, AgentDeclaration, WorkerKeypair, PROTOCOL_VERSION,
    WS_CLOSE_REVOKED,
};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::{mpsc, oneshot, Mutex};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

pub struct RuntimeOptions {
    pub hub_url: String,
    pub ws_secret: Option<String>,
    pub pair_code: Option<String>,
    pub node_id: Option<String>,
    pub private_key_hex: Option<String>,
    pub hub_fingerprint: Option<String>,
    pub env_path: PathBuf,
    pub settings: LoadedWorkerSettings,
}

struct RunningTask {
    task_id: String,
    execution_id: Option<String>,
    ctrl_tx: mpsc::UnboundedSender<TaskControl>,
}

fn route_scoped_stdin(
    tasks: &HashMap<String, RunningTask>,
    data: &[u8],
    target_task_id: Option<&str>,
    target_exec_id: Option<&str>,
) -> usize {
    if let Some(eid) = target_exec_id.filter(|s| !s.is_empty()) {
        if let Some(t) = tasks.get(eid) {
            let _ = t.ctrl_tx.send(TaskControl::Stdin(data.to_vec()));
            return 1;
        }
        for t in tasks.values() {
            if t.execution_id.as_deref() == Some(eid) {
                let _ = t.ctrl_tx.send(TaskControl::Stdin(data.to_vec()));
                return 1;
            }
        }
        return 0;
    }
    if let Some(tid) = target_task_id.filter(|s| !s.is_empty()) {
        if let Some(t) = tasks.get(tid) {
            let _ = t.ctrl_tx.send(TaskControl::Stdin(data.to_vec()));
            return 1;
        }
        let mut count = 0;
        for t in tasks.values() {
            if t.task_id == tid {
                let _ = t.ctrl_tx.send(TaskControl::Stdin(data.to_vec()));
                count += 1;
            }
        }
        return count;
    }
    if let Some(t) = tasks.values().next() {
        let _ = t.ctrl_tx.send(TaskControl::Stdin(data.to_vec()));
        return 1;
    }
    0
}

fn to_declarations(agents: &[LocalAgentConfig]) -> Vec<AgentDeclaration> {
    agents
        .iter()
        .map(|a| AgentDeclaration {
            name: a.name.clone(),
            binary: a.binary.clone(),
            args: a.args.clone(),
            description: a.description.clone(),
            capabilities: a.capabilities.clone(),
            context_aware: a.context_aware,
            driver: Some(a.driver.clone()),
            concurrency: Some(a.concurrency),
            resource_lock: a.resource_lock.clone(),
            sandbox: Some(a.sandbox.clone()),
            input_schema: a.input_schema.clone(),
        })
        .collect()
}

pub async fn run_worker_loop(mut opts: RuntimeOptions) -> Result<(), String> {
    if opts.settings.require_tls {
        let parsed = url::Url::parse(&opts.hub_url).map_err(|e| format!("Invalid HUB_URL: {e}"))?;
        let host = parsed.host_str().unwrap_or("");
        let is_loopback = host == "127.0.0.1" || host == "localhost" || host == "::1";
        if parsed.scheme() != "wss" && !is_loopback {
            return Err("requireTls=true refuses plaintext ws:// to non-loopback Hub".into());
        }
    }

    let (proxy_mgr, proxy_agents) = McpProxyManager::discover_all(&opts.settings.mcp_proxies).await?;
    let mut all_agents = opts.settings.agents.clone();
    all_agents.extend(proxy_agents);

    let keypair = match &opts.private_key_hex {
        Some(hex_key) if !hex_key.trim().is_empty() => WorkerKeypair::from_pkcs8_hex(hex_key)?,
        _ => WorkerKeypair::generate(),
    };

    let active_tasks: Arc<Mutex<HashMap<String, RunningTask>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let mut backoff_ms: u64 = 500;

    loop {
        match connect_once(&mut opts, &keypair, &all_agents, &proxy_mgr, &active_tasks).await {
            Ok(DisconnectReason::Revoked) => {
                eprintln!("[worker-lite] Revoked by Hub (4403); exiting cleanly.");
                return Ok(());
            }
            Ok(DisconnectReason::Shutdown) => return Ok(()),
            Ok(DisconnectReason::Disconnected) => {
                backoff_ms = 500;
            }
            Err(err) => {
                if err.contains("MITM blocked") || err.contains("Hub Ed25519 signature") {
                    eprintln!("[worker-lite] SECURITY ERROR: {err}");
                    return Err(err);
                }
                eprintln!("[worker-lite] Connection error: {err}; reconnecting in {backoff_ms}ms");
            }
        }
        tokio::select! {
            _ = tokio::time::sleep(std::time::Duration::from_millis(backoff_ms)) => {}
            _ = tokio::signal::ctrl_c() => return Ok(()),
        }
        backoff_ms = (backoff_ms * 2).min(15_000);
    }
}

enum DisconnectReason {
    Disconnected,
    Revoked,
    Shutdown,
}

async fn connect_once(
    opts: &mut RuntimeOptions,
    keypair: &WorkerKeypair,
    agents: &[LocalAgentConfig],
    proxy_mgr: &McpProxyManager,
    active_tasks: &Arc<Mutex<HashMap<String, RunningTask>>>,
) -> Result<DisconnectReason, String> {
    let mut req = opts
        .hub_url
        .as_str()
        .into_client_request()
        .map_err(|e| format!("invalid WS URL: {e}"))?;
    if let Some(secret) = &opts.ws_secret {
        if !secret.is_empty() {
            req.headers_mut().insert(
                "Authorization",
                format!("Bearer {secret}")
                    .parse()
                    .map_err(|e| format!("invalid WS_SECRET header: {e}"))?,
            );
        }
    }

    let (ws_stream, _) = tokio_tungstenite::connect_async(req)
        .await
        .map_err(|e| format!("WebSocket connect failed: {e}"))?;
    let (mut ws_sink, mut ws_read) = ws_stream.split();

    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<WorkerOutbound>();
    let writer = tokio::spawn(async move {
        while let Some(msg) = out_rx.recv().await {
            let frame = match msg {
                WorkerOutbound::JsonRpc(v) => Message::Text(v.to_string().into()),
                WorkerOutbound::Binary(b) => Message::Binary(b.into()),
            };
            if ws_sink.send(frame).await.is_err() {
                break;
            }
        }
    });

    let client_nonce = random_nonce_hex(16);
    if let Some(node_id) = &opts.node_id {
        let _ = out_tx.send(WorkerOutbound::JsonRpc(json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "auth",
            "params": {
                "nodeId": node_id,
                "clientNonce": client_nonce,
            }
        })));
    } else if let Some(code) = &opts.pair_code {
        let _ = out_tx.send(WorkerOutbound::JsonRpc(json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "pair",
            "params": {
                "code": code,
                "publicKey": keypair.spki_der_hex(),
                "name": opts.settings.name,
                "description": opts.settings.description,
                "clientNonce": client_nonce,
            }
        })));
    } else {
        writer.abort();
        return Err("Neither NODE_ID nor PAIR_CODE is configured".into());
    }

    let mut authenticated = false;
    let send_declare = |tx: &mpsc::UnboundedSender<WorkerOutbound>| {
        let _ = tx.send(WorkerOutbound::JsonRpc(json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "declare",
            "params": {
                "name": opts.settings.name,
                "description": opts.settings.description,
                "protocolVersion": PROTOCOL_VERSION,
                "maxConcurrency": opts.settings.max_concurrency,
                "agents": to_declarations(agents),
            }
        })));
    };

    let reason = loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => break DisconnectReason::Shutdown,
            next = ws_read.next() => {
                let Some(frame) = next else { break DisconnectReason::Disconnected; };
                let msg = match frame {
                    Ok(m) => m,
                    Err(e) => {
                        writer.abort();
                        return Err(format!("WS read error: {e}"));
                    }
                };
                match msg {
                    Message::Close(cf) => {
                        if let Some(f) = cf {
                            if u16::from(f.code) == WS_CLOSE_REVOKED {
                                break DisconnectReason::Revoked;
                            }
                        }
                        break DisconnectReason::Disconnected;
                    }
                    Message::Binary(bin) => {
                        // Forward PTY stdin to active interactive task
                        let guard = active_tasks.lock().await;
                        if let Some(task) = guard.values().next() {
                            let _ = task.ctrl_tx.send(TaskControl::Stdin(bin.to_vec()));
                        }
                    }
                    Message::Text(txt) => {
                        let Ok(rpc) = serde_json::from_str::<Value>(&txt) else { continue; };
                        let method = rpc.get("method").and_then(|m| m.as_str()).unwrap_or("");
                        let params = rpc.get("params").cloned().unwrap_or(Value::Null);
                        let rpc_id = rpc.get("id").cloned();

                        if method == "pair_result" {
                            if params.get("success").and_then(|x| x.as_bool()) != Some(true) {
                                let err = params.get("error").and_then(|x| x.as_str()).unwrap_or("pairing rejected");
                                writer.abort();
                                return Err(format!("Pairing failed: {err}"));
                            }
                            if let Some(expected_fp) = &opts.hub_fingerprint {
                                let hub_pk = params.get("hubPublicKey").and_then(|x| x.as_str()).unwrap_or("");
                                let hub_sig = params.get("hubSignature").and_then(|x| x.as_str()).unwrap_or("");
                                verify_hub_signature(hub_pk, expected_fp, &client_nonce, hub_sig)?;
                            }
                            let new_node_id = params.get("nodeId").and_then(|x| x.as_str()).unwrap_or("").to_string();
                            let hub_fp = params.get("hubFingerprint").and_then(|x| x.as_str()).map(|s| s.to_string());
                            opts.node_id = Some(new_node_id.clone());
                            opts.pair_code = None;
                            if opts.hub_fingerprint.is_none() {
                                opts.hub_fingerprint = hub_fp.clone();
                            }
                            let priv_hex = keypair.pkcs8_der_hex();
                            let mut updates: Vec<(&str, &str)> = vec![
                                ("NODE_ID", &new_node_id),
                                ("PRIVATE_KEY_HEX", &priv_hex),
                            ];
                            let fp_owned = opts.hub_fingerprint.clone().unwrap_or_default();
                            if !fp_owned.is_empty() {
                                updates.push(("HUB_FINGERPRINT", &fp_owned));
                            }
                            let _ = upsert_dotenv_0600(&opts.env_path, &updates, &["PAIR_CODE"]);
                            authenticated = true;
                            eprintln!("[worker-lite] Paired as {new_node_id} (protocol v{PROTOCOL_VERSION})");
                            send_declare(&out_tx);
                        } else if method == "auth_challenge" {
                            if let Some(expected_fp) = &opts.hub_fingerprint {
                                let hub_pk = params.get("hubPublicKey").and_then(|x| x.as_str()).unwrap_or("");
                                let hub_sig = params.get("hubSignature").and_then(|x| x.as_str()).unwrap_or("");
                                verify_hub_signature(hub_pk, expected_fp, &client_nonce, hub_sig)?;
                            }
                            let challenge = params.get("challenge").and_then(|x| x.as_str()).unwrap_or("");
                            let sig = keypair.sign_challenge_hex(challenge);
                            let (active_ids, active_execs): (Vec<String>, Vec<String>) = {
                                let guard = active_tasks.lock().await;
                                (
                                    guard.values().map(|t| t.task_id.clone()).collect(),
                                    guard.values().filter_map(|t| t.execution_id.clone()).collect(),
                                )
                            };
                            let _ = out_tx.send(WorkerOutbound::JsonRpc(json!({
                                "jsonrpc": "2.0",
                                "id": 10,
                                "method": "auth_response",
                                "params": {
                                    "nodeId": opts.node_id.as_deref().unwrap_or(""),
                                    "challenge": challenge,
                                    "signature": sig,
                                    "activeTaskIds": active_ids,
                                    "activeExecutions": active_execs,
                                }
                            })));
                        } else if rpc.get("id").and_then(|x| x.as_u64()) == Some(10) && !authenticated {
                            let ok = rpc.pointer("/result/success").and_then(|x| x.as_bool()) == Some(true);
                            if !ok {
                                writer.abort();
                                return Err(format!("Auth rejected: {rpc}"));
                            }
                            authenticated = true;
                            eprintln!("[worker-lite] Authenticated as {}", opts.node_id.as_deref().unwrap_or(""));
                            send_declare(&out_tx);
                        } else if method == "spawn" {
                            let req_agent = params.get("agentName").and_then(|x| x.as_str());
                            let req_bin = params.get("binary").and_then(|x| x.as_str()).unwrap_or("");
                            let task_id = params.get("taskId").and_then(|x| x.as_str()).unwrap_or("").to_string();
                            let execution_id = params.get("executionId").and_then(|x| x.as_str()).map(|s| s.to_string());
                            let context = params.get("context").and_then(|x| x.as_str()).map(|s| s.to_string());
                            let cwd = params.get("cwd").and_then(|x| x.as_str()).map(|s| s.to_string());
                            let worktree = params.get("worktree").and_then(|x| x.as_bool()).unwrap_or(false);
                            let base_patch = params.get("basePatch").and_then(|x| x.as_str()).map(|s| s.to_string());
                            let resume_session_id = params.get("resumeSessionId").and_then(|x| x.as_str()).map(|s| s.to_string());
                            let verify_cmd: Option<Vec<String>> = match params.get("verifyCmd") {
                                Some(Value::Array(arr)) => {
                                    let v: Vec<String> = arr
                                        .iter()
                                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                                        .collect();
                                    if v.is_empty() { None } else { Some(v) }
                                }
                                Some(Value::String(s)) if !s.trim().is_empty() => {
                                    Some(s.split_whitespace().map(|p| p.to_string()).collect())
                                }
                                _ => None,
                            };
                            let tool_args = params.get("toolArgs").cloned();

                            // Fail-closed local agent resolution (SEC-03: never execute arbitrary Hub binary/args/verifyCommand)
                            let matched = agents.iter().find(|a| {
                                if let Some(aname) = req_agent {
                                    a.name == aname
                                } else {
                                    a.binary == req_bin
                                }
                            }).cloned();

                            let Some(agent) = matched else {
                                if let Some(id) = rpc_id {
                                    let _ = out_tx.send(WorkerOutbound::JsonRpc(json!({
                                        "jsonrpc": "2.0",
                                        "id": id,
                                        "result": { "success": false, "error": "Unknown local agent", "taskId": task_id, "executionId": execution_id }
                                    })));
                                }
                                continue;
                            };

                            let (ctrl_tx, ctrl_rx) = mpsc::unbounded_channel::<TaskControl>();
                            let (done_tx, done_rx) = oneshot::channel::<()>();
                            let key = execution_id.clone().unwrap_or_else(|| task_id.clone());

                            let spawn_res = match agent.driver.as_str() {
                                "http" => spawn_http_task(agent, task_id.clone(), execution_id.clone(), context, out_tx.clone(), ctrl_rx, done_tx),
                                "pty" => spawn_pty_task(agent, task_id.clone(), execution_id.clone(), context, cwd, worktree, out_tx.clone(), ctrl_rx, done_tx),
                                "mcp-proxy" => proxy_mgr.spawn_proxy_task(agent, task_id.clone(), execution_id.clone(), context, tool_args, out_tx.clone(), done_tx),
                                _ => spawn_exec_task_with_resume(agent, task_id.clone(), execution_id.clone(), context, cwd, worktree, verify_cmd, base_patch, resume_session_id, out_tx.clone(), ctrl_rx, done_tx),
                            };

                            match spawn_res {
                                Ok(pid) => {
                                    active_tasks.lock().await.insert(key.clone(), RunningTask {
                                        task_id: task_id.clone(),
                                        execution_id: execution_id.clone(),
                                        ctrl_tx,
                                    });
                                    let map_ref = active_tasks.clone();
                                    tokio::spawn(async move {
                                        let _ = done_rx.await;
                                        map_ref.lock().await.remove(&key);
                                    });
                                    if let Some(id) = rpc_id {
                                        let _ = out_tx.send(WorkerOutbound::JsonRpc(json!({
                                            "jsonrpc": "2.0",
                                            "id": id,
                                            "result": { "success": true, "pid": pid, "taskId": task_id, "executionId": execution_id }
                                        })));
                                    }
                                }
                                Err(err) => {
                                    if let Some(id) = rpc_id {
                                        let _ = out_tx.send(WorkerOutbound::JsonRpc(json!({
                                            "jsonrpc": "2.0",
                                            "id": id,
                                            "result": { "success": false, "error": err, "taskId": task_id, "executionId": execution_id }
                                        })));
                                    }
                                }
                            }
                        } else if method == "stdin" {
                            let data_str = params
                                .get("data")
                                .or_else(|| params.get("text"))
                                .and_then(|x| x.as_str())
                                .unwrap_or("");
                            if !data_str.is_empty() {
                                let target_task = params.get("taskId").and_then(|x| x.as_str());
                                let target_exec = params.get("executionId").and_then(|x| x.as_str());
                                let guard = active_tasks.lock().await;
                                route_scoped_stdin(&guard, data_str.as_bytes(), target_task, target_exec);
                            }
                        } else if method == "kill" {
                            let target_exec = params.get("executionId").and_then(|x| x.as_str());
                            let target_task = params.get("taskId").and_then(|x| x.as_str());
                            let guard = active_tasks.lock().await;
                            if let Some(eid) = target_exec {
                                if let Some(t) = guard.get(eid) {
                                    let _ = t.ctrl_tx.send(TaskControl::Kill);
                                }
                            } else if let Some(tid) = target_task {
                                for t in guard.values() {
                                    if t.task_id == tid {
                                        let _ = t.ctrl_tx.send(TaskControl::Kill);
                                    }
                                }
                            } else {
                                for t in guard.values() {
                                    let _ = t.ctrl_tx.send(TaskControl::Kill);
                                }
                            }
                        } else if method == "resize" {
                            let cols = params.get("cols").and_then(|x| x.as_u64()).unwrap_or(80) as u16;
                            let rows = params.get("rows").and_then(|x| x.as_u64()).unwrap_or(24) as u16;
                            let guard = active_tasks.lock().await;
                            for t in guard.values() {
                                let _ = t.ctrl_tx.send(TaskControl::Resize { cols, rows });
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    };

    writer.abort();
    Ok(reason)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scoped_stdin_routes_only_to_matching_task_and_never_broadcasts() {
        let (tx_a, mut rx_a) = mpsc::unbounded_channel::<TaskControl>();
        let (tx_b, mut rx_b) = mpsc::unbounded_channel::<TaskControl>();
        let mut map = HashMap::new();
        map.insert(
            "exec_a".to_string(),
            RunningTask {
                task_id: "task_a".to_string(),
                execution_id: Some("exec_a".to_string()),
                ctrl_tx: tx_a,
            },
        );
        map.insert(
            "exec_b".to_string(),
            RunningTask {
                task_id: "task_b".to_string(),
                execution_id: Some("exec_b".to_string()),
                ctrl_tx: tx_b,
            },
        );

        let sent = route_scoped_stdin(&map, b"hello_b\n", Some("task_b"), None);
        assert_eq!(sent, 1);
        assert!(rx_a.try_recv().is_err(), "task_a must not receive task_b stdin");
        match rx_b.try_recv().expect("task_b should receive stdin") {
            TaskControl::Stdin(bytes) => assert_eq!(bytes, b"hello_b\n"),
            _ => panic!("expected TaskControl::Stdin"),
        }

        // Unknown taskId must return 0 and never broadcast Ctrl+C
        let missed = route_scoped_stdin(&map, b"\x03", Some("task_gone"), None);
        assert_eq!(missed, 0);
        assert!(rx_a.try_recv().is_err());
        assert!(rx_b.try_recv().is_err());
    }
}
