//! Declarative `anyagent.yaml` loader, fail-closed `cwd` validation, and
//! `0600` `.env` credential persistence for `anyagent-worker-lite`.

use crate::protocol::ParsedJoinUri;
use serde::Deserialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Deserialize, Default)]
pub struct HttpDriverConfig {
    pub url: String,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default, rename = "headersEnv")]
    pub headers_env: HashMap<String, String>,
    #[allow(dead_code)]
    #[serde(default)]
    pub stream: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct McpProxyConfig {
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default, rename = "envAllowlist")]
    pub env_allowlist: Vec<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default, rename = "headersEnv")]
    pub headers_env: HashMap<String, String>,
    #[serde(default)]
    pub prefix: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ContainerSandboxConfig {
    pub image: String,
    #[serde(default)]
    pub runtime: Option<String>,
    #[serde(default)]
    pub network: Option<String>,
    #[serde(default)]
    pub memory: Option<String>,
    #[serde(default)]
    pub cpus: Option<String>,
    #[serde(default, rename = "pidsLimit")]
    pub pids_limit: Option<u32>,
    #[serde(default = "default_true", rename = "readOnly")]
    pub read_only: bool,
    #[serde(default, rename = "extraMounts")]
    pub extra_mounts: Vec<String>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone)]
pub struct LocalAgentConfig {
    pub name: String,
    pub driver: String,
    pub binary: String,
    pub args: Vec<String>,
    pub description: String,
    pub capabilities: Vec<String>,
    pub context_aware: Option<bool>,
    pub concurrency: u32,
    pub resource_lock: Option<String>,
    pub timeout_ms: Option<u64>,
    pub sandbox: String,
    pub container: Option<ContainerSandboxConfig>,
    pub cwd: Option<String>,
    pub allowed_cwds: Option<Vec<String>>,
    pub env_allowlist: Option<Vec<String>>,
    pub worktree: Option<bool>,
    pub verify_command: Option<Vec<String>>,
    pub resume_args: Option<Vec<String>>,
    pub http: Option<HttpDriverConfig>,
    #[allow(dead_code)]
    pub mcp: Option<McpProxyConfig>,
    pub input_schema: Option<serde_json::Value>,
    pub mcp_proxy_key: Option<String>,
    pub mcp_tool_name: Option<String>,
}

#[derive(Debug, Clone)]
pub struct McpProxyEntry {
    pub key: String,
    pub config: McpProxyConfig,
    pub concurrency: u32,
    pub timeout_ms: Option<u64>,
    pub sandbox: String,
}

#[derive(Debug, Clone)]
pub struct LoadedWorkerSettings {
    pub hub_url: Option<String>,
    pub hub_fingerprint: Option<String>,
    pub ws_secret: Option<String>,
    pub require_tls: bool,
    pub name: String,
    pub description: String,
    pub max_concurrency: u32,
    pub agents: Vec<LocalAgentConfig>,
    pub mcp_proxies: Vec<McpProxyEntry>,
}

#[derive(Deserialize, Default)]
struct RawHub {
    url: Option<String>,
    fingerprint: Option<String>,
    secret: Option<String>,
    #[serde(rename = "requireTls")]
    require_tls: Option<bool>,
}

#[derive(Deserialize, Default)]
struct RawWorker {
    name: Option<String>,
    description: Option<String>,
    #[serde(rename = "maxConcurrency")]
    max_concurrency: Option<u32>,
}

#[derive(Deserialize)]
struct RawAgent {
    name: String,
    #[serde(default = "default_exec")]
    driver: String,
    #[serde(default)]
    binary: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    description: String,
    #[serde(default)]
    capabilities: Vec<String>,
    #[serde(rename = "contextAware")]
    context_aware: Option<bool>,
    #[serde(default = "default_one")]
    concurrency: u32,
    #[serde(rename = "resourceLock")]
    resource_lock: Option<String>,
    #[serde(rename = "timeoutMs")]
    timeout_ms: Option<u64>,
    #[serde(default = "default_standard")]
    sandbox: String,
    container: Option<ContainerSandboxConfig>,
    cwd: Option<String>,
    #[serde(rename = "allowedCwds")]
    allowed_cwds: Option<Vec<String>>,
    #[serde(rename = "envAllowlist")]
    env_allowlist: Option<Vec<String>>,
    #[serde(default)]
    worktree: Option<bool>,
    #[serde(default, rename = "verifyCommand")]
    verify_command: Option<Vec<String>>,
    #[serde(default, rename = "resumeArgs")]
    resume_args: Option<Vec<String>>,
    http: Option<HttpDriverConfig>,
    mcp: Option<McpProxyConfig>,
    #[serde(rename = "inputSchema")]
    input_schema: Option<serde_json::Value>,
}

fn default_exec() -> String {
    "exec".into()
}
fn default_standard() -> String {
    "standard".into()
}
fn default_one() -> u32 {
    1
}

#[derive(Deserialize)]
struct RawDoc {
    #[serde(default)]
    hub: RawHub,
    #[serde(default)]
    worker: RawWorker,
    #[serde(default, rename = "maxConcurrency")]
    max_concurrency: Option<u32>,
    #[serde(default)]
    agents: Vec<RawAgent>,
}

pub fn parse_worker_yaml(yaml_text: &str) -> Result<LoadedWorkerSettings, String> {
    let doc: RawDoc =
        serde_norway::from_str(yaml_text).map_err(|e| format!("Failed to parse anyagent.yaml: {e}"))?;

    let mut agents = Vec::new();
    let mut mcp_proxies = Vec::new();

    for raw in doc.agents {
        let name = raw.name.trim().to_string();
        if name.is_empty() {
            return Err("Invalid agent: missing non-empty name".into());
        }
        if !matches!(
            raw.driver.as_str(),
            "exec" | "pty" | "http" | "mcp-proxy"
        ) {
            return Err(format!("Unsupported driver \"{}\" for agent \"{name}\"", raw.driver));
        }
        if !matches!(
            raw.sandbox.as_str(),
            "none" | "standard" | "strict" | "container"
        ) {
            return Err(format!("Invalid sandbox \"{}\" for agent \"{name}\"", raw.sandbox));
        }
        if raw.sandbox == "container" {
            let img = raw
                .container
                .as_ref()
                .map(|c| c.image.trim())
                .unwrap_or("");
            if img.is_empty() || img.starts_with('-') {
                return Err(format!(
                    "Invalid agent \"{name}\": sandbox=\"container\" requires a safe container.image"
                ));
            }
        }

        let mut binary = raw.binary.trim().to_string();
        if raw.driver == "exec" || raw.driver == "pty" {
            if binary.is_empty() {
                return Err(format!("Agent \"{name}\" requires non-empty binary"));
            }
        } else if raw.driver == "http" {
            if raw
                .http
                .as_ref()
                .map(|h| h.url.trim().is_empty())
                .unwrap_or(true)
            {
                return Err(format!("HTTP agent \"{name}\" requires http.url"));
            }
            if binary.is_empty() {
                binary = "http".into();
            }
        } else if raw.driver == "mcp-proxy" {
            let mut mcp = raw
                .mcp
                .clone()
                .ok_or_else(|| format!("mcp-proxy agent \"{name}\" requires mcp.command or mcp.url"))?;
            let has_cmd = !mcp.command.as_deref().unwrap_or("").trim().is_empty();
            let has_url = !mcp.url.as_deref().unwrap_or("").trim().is_empty();
            if !has_cmd && !has_url {
                return Err(format!("mcp-proxy agent \"{name}\" requires mcp.command or mcp.url"));
            }
            if mcp.prefix.is_none() {
                mcp.prefix = Some(name.clone());
            }
            mcp_proxies.push(McpProxyEntry {
                key: name,
                config: mcp,
                concurrency: raw.concurrency.clamp(1, 32),
                timeout_ms: raw.timeout_ms,
                sandbox: raw.sandbox,
            });
            continue;
        }

        let verify_command = match raw.verify_command {
            Some(cmd) => {
                if cmd.is_empty() {
                    return Err(format!(
                        "Invalid agent \"{name}\": \"verifyCommand\" must be a non-empty array of strings"
                    ));
                }
                if cmd[0].trim().is_empty() {
                    return Err(format!(
                        "Invalid agent \"{name}\": \"verifyCommand\" binary (first element) must be non-empty"
                    ));
                }
                if cmd.iter().any(|part| part.contains('\0')) {
                    return Err(format!(
                        "Invalid agent \"{name}\": \"verifyCommand\" must not contain NUL bytes"
                    ));
                }
                Some(cmd)
            }
            None => None,
        };

        agents.push(LocalAgentConfig {
            name,
            driver: raw.driver,
            binary,
            args: raw.args,
            description: raw.description,
            capabilities: raw.capabilities,
            context_aware: raw.context_aware,
            concurrency: raw.concurrency.clamp(1, 32),
            resource_lock: raw.resource_lock.filter(|s| !s.trim().is_empty()),
            timeout_ms: raw.timeout_ms,
            sandbox: raw.sandbox,
            container: raw.container,
            cwd: raw.cwd.filter(|s| !s.trim().is_empty()),
            allowed_cwds: raw.allowed_cwds,
            env_allowlist: raw.env_allowlist,
            worktree: raw.worktree,
            verify_command,
            resume_args: raw.resume_args,
            http: raw.http,
            mcp: raw.mcp,
            input_schema: raw.input_schema,
            mcp_proxy_key: None,
            mcp_tool_name: None,
        });
    }

    let hostname = std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "edge-worker".into());

    Ok(LoadedWorkerSettings {
        hub_url: doc.hub.url.filter(|s| !s.trim().is_empty()),
        hub_fingerprint: doc.hub.fingerprint.filter(|s| !s.trim().is_empty()),
        ws_secret: doc.hub.secret.filter(|s| !s.trim().is_empty()),
        require_tls: doc.hub.require_tls.unwrap_or(false),
        name: doc.worker.name.filter(|s| !s.trim().is_empty()).unwrap_or(hostname),
        description: doc.worker.description.unwrap_or_default(),
        max_concurrency: doc
            .worker
            .max_concurrency
            .or(doc.max_concurrency)
            .unwrap_or(4)
            .clamp(1, 64),
        agents,
        mcp_proxies,
    })
}

fn canonicalize_for_boundary(path: &Path) -> PathBuf {
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("/tmp"))
            .join(path)
    };
    let mut normalized = PathBuf::new();
    for comp in abs.components() {
        match comp {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                normalized.pop();
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    if let Ok(real) = fs::canonicalize(&normalized) {
        return real;
    }
    let mut trailing: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = normalized.as_path();
    while !cur.exists() {
        let Some(parent) = cur.parent() else {
            return normalized;
        };
        if parent == cur {
            return normalized;
        }
        if let Some(name) = cur.file_name() {
            trailing.push(name.to_os_string());
        }
        cur = parent;
    }
    let mut base = fs::canonicalize(cur).unwrap_or_else(|_| cur.to_path_buf());
    for seg in trailing.into_iter().rev() {
        base.push(seg);
    }
    base
}

pub fn resolve_validated_cwd(
    agent: &LocalAgentConfig,
    requested_cwd: Option<&str>,
) -> Result<PathBuf, String> {
    let default_cwd = agent
        .cwd
        .as_deref()
        .map(PathBuf::from)
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_else(|| PathBuf::from("/tmp"));

    let req = match requested_cwd {
        Some(r) if !r.trim().is_empty() => r.trim(),
        _ => return Ok(default_cwd),
    };
    if req.contains('\0') {
        return Err(format!("Invalid cwd for agent \"{}\"", agent.name));
    }

    let allowed: Vec<PathBuf> = if let Some(list) = &agent.allowed_cwds {
        list.iter().map(PathBuf::from).collect()
    } else if let Some(c) = &agent.cwd {
        vec![PathBuf::from(c)]
    } else {
        vec![]
    };
    if allowed.is_empty() {
        return Err(format!(
            "Requested cwd \"{req}\" denied: agent \"{}\" has no allowedCwds",
            agent.name
        ));
    }

    let candidate = if Path::new(req).is_absolute() {
        PathBuf::from(req)
    } else {
        default_cwd.join(req)
    };
    let canon_target = canonicalize_for_boundary(&candidate);
    for root in allowed {
        let canon_root = canonicalize_for_boundary(&root);
        if canon_target == canon_root || canon_target.starts_with(&canon_root) {
            return Ok(canon_target);
        }
    }
    Err(format!(
        "Requested cwd \"{req}\" is outside allowedCwds for agent \"{}\"",
        agent.name
    ))
}

pub fn load_dotenv(path: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(text) = fs::read_to_string(path) else {
        return map;
    };
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let val = v.trim().trim_matches('"').trim_matches('\'').to_string();
            map.insert(k.trim().to_string(), val);
        }
    }
    map
}

pub fn upsert_dotenv_0600(path: &Path, updates: &[(&str, &str)], remove: &[&str]) -> Result<(), String> {
    let mut lines: Vec<String> = fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .map(|s| s.to_string())
        .filter(|line| {
            let k = line.split('=').next().unwrap_or("").trim();
            !remove.contains(&k)
        })
        .collect();

    for (key, val) in updates {
        let prefix = format!("{key}=");
        if let Some(slot) = lines.iter_mut().find(|l| l.starts_with(&prefix)) {
            *slot = format!("{key}={val}");
        } else {
            lines.push(format!("{key}={val}"));
        }
    }

    let content = lines.join("\n") + "\n";
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            let _ = fs::create_dir_all(parent);
        }
    }
    fs::write(path, content).map_err(|e| format!("failed to write {}: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

pub fn write_join_env(path: &Path, parsed: &ParsedJoinUri) -> Result<(), String> {
    let mut updates: Vec<(&str, &str)> = vec![
        ("HUB_URL", &parsed.url),
        ("PAIR_CODE", &parsed.code),
        ("HUB_FINGERPRINT", &parsed.hub_fingerprint),
    ];
    if let Some(secret) = &parsed.ws_secret {
        updates.push(("WS_SECRET", secret));
    }
    upsert_dotenv_0600(path, &updates, &["NODE_ID", "PRIVATE_KEY_HEX"])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_verify_command_and_worktree_from_yaml() {
        let yaml = r#"
worker:
  name: edge-node-1
  maxConcurrency: 4
agents:
  - name: fixer-sh
    driver: exec
    binary: /bin/sh
    args: ["-c", "echo ok"]
    worktree: true
    verifyCommand: ["sh", "-c", "test -f fixed.txt"]
  - name: checker-git
    driver: exec
    binary: /usr/bin/git
    args: ["status"]
    verifyCommand: ["git", "status"]
"#;
        let parsed = parse_worker_yaml(yaml).expect("valid anyagent.yaml");
        assert_eq!(parsed.agents.len(), 2);

        let a0 = &parsed.agents[0];
        assert_eq!(a0.name, "fixer-sh");
        assert_eq!(a0.worktree, Some(true));
        assert_eq!(
            a0.verify_command.as_deref(),
            Some(&["sh".to_string(), "-c".to_string(), "test -f fixed.txt".to_string()][..])
        );

        let a1 = &parsed.agents[1];
        assert_eq!(a1.name, "checker-git");
        assert_eq!(a1.worktree, None);
        assert_eq!(
            a1.verify_command.as_deref(),
            Some(&["git".to_string(), "status".to_string()][..])
        );
    }

    #[test]
    fn rejects_empty_or_blank_verify_command_arrays() {
        let empty_arr_yaml = r#"
agents:
  - name: bad-empty
    binary: /bin/sh
    verifyCommand: []
"#;
        let err = parse_worker_yaml(empty_arr_yaml).expect_err("empty verifyCommand must fail");
        assert!(
            err.contains("verifyCommand"),
            "expected verifyCommand error, got: {err}"
        );

        let blank_bin_yaml = r#"
agents:
  - name: bad-bin
    binary: /bin/sh
    verifyCommand: ["   ", "status"]
"#;
        let err2 = parse_worker_yaml(blank_bin_yaml).expect_err("blank verifyCommand binary must fail");
        assert!(
            err2.contains("verifyCommand"),
            "expected verifyCommand binary error, got: {err2}"
        );
    }

    #[test]
    fn resolve_validated_cwd_blocks_traversal_outside_allowed_roots() {
        let yaml = r#"
agents:
  - name: scoped
    binary: /bin/sh
    cwd: /tmp
    allowedCwds: ["/tmp"]
"#;
        let settings = parse_worker_yaml(yaml).unwrap();
        let agent = &settings.agents[0];
        assert!(resolve_validated_cwd(agent, Some("/tmp/../../etc")).is_err());
    }
}
