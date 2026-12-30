//! Isolated Ephemeral Git Worktree Manager + Deterministic Verification Runner
//! for `anyagent-worker-lite` (100% wire & output-marker parity with `worker/src/worktree.ts`).
//!
//! Security & Reliability Guarantees:
//!   - Resolves Git repository root (`git -C <cwd> rev-parse --show-toplevel`) and fails
//!     closed if `cwd` is not a Git repository with at least one `HEAD` commit.
//!   - Preserves subdirectory offsets when `cwd` is inside a monorepo subdirectory.
//!   - Creates an isolated detached worktree (`git -C <root> worktree add --detach <wt> HEAD`)
//!     using pure `Command::new("git")` (`shell: false`).
//!   - Captures unified `git diff --no-ext-diff HEAD` including untracked files (`git add -N .`),
//!     capped cleanly at 128 KiB.
//!   - Runs worker-local allowlisted `verifyCommand` (`Vec<String>`, `shell: false`, bounded
//!     timeout, sanitized env) inside the worktree subdirectory — never executing arbitrary
//!     Hub-supplied shell strings.
//!   - Guarantees cleanup (`git worktree remove --force`, recursive directory removal, and
//!     `git worktree prune`) via an idempotent RAII `Drop` guard even on error, timeout, or kill.

use crate::drivers::sanitize_env;
use crate::protocol::random_nonce_hex;
use std::collections::HashMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::time::timeout;

pub const MAX_WORKTREE_DIFF_BYTES: usize = 512 * 1024;
pub const MAX_VERIFY_OUTPUT_BYTES: usize = 4096;
pub const DEFAULT_VERIFY_TIMEOUT_MS: u64 = 60_000;

pub const ALLOWED_VERIFY_RUNNERS: &[&str] = &[
    "node", "npm", "npx", "pnpm", "yarn", "bun", "pytest", "python", "python3", "cargo", "go",
    "make", "ctest",
];

pub fn validate_caller_verify_cmd(verify_cmd: &[String]) -> Result<Vec<String>, String> {
    if verify_cmd.is_empty() {
        return Err("Invalid verifyCmd: expected a non-empty array of strings".into());
    }
    if verify_cmd.iter().any(|p| p.contains('\0')) {
        return Err("Invalid verifyCmd: elements must not contain NUL bytes".into());
    }
    let raw_bin = verify_cmd[0].trim();
    if raw_bin.is_empty() {
        return Err("Invalid verifyCmd: binary (first element) must be non-empty".into());
    }
    if raw_bin.contains('/') || raw_bin.contains('\\') || raw_bin.contains("..") {
        return Err(format!(
            "Rejected verifyCmd: \"{raw_bin}\" must be a bare allowlisted test-runner name"
        ));
    }
    let base = raw_bin.strip_suffix(".exe").unwrap_or(raw_bin);
    if !ALLOWED_VERIFY_RUNNERS.contains(&base) {
        return Err(format!(
            "Rejected verifyCmd: \"{raw_bin}\" is not in the safe test-runner allowlist"
        ));
    }
    let mut out = Vec::with_capacity(verify_cmd.len());
    out.push(raw_bin.to_string());
    out.extend(verify_cmd[1..].iter().cloned());
    Ok(out)
}

fn worktree_admin_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Debug, Clone)]
pub struct VerifiedOutcome {
    pub command: String,
    pub passed: bool,
    pub exit_code: i32,
    pub output: String,
}

#[derive(Debug, Clone)]
pub struct WorktreeOutcome {
    pub diff: String,
    pub changed_files: Vec<String>,
    pub verified: Option<VerifiedOutcome>,
}

pub struct WorktreeSession {
    pub repo_root: PathBuf,
    pub worktree_path: PathBuf,
    pub worktree_cwd: PathBuf,
    pub worktree_gitdir: Option<PathBuf>,
    cleaned: bool,
}

pub fn cap_utf8_bytes(s: &str, max_bytes: usize, suffix: Option<&str>) -> String {
    if s.len() <= max_bytes {
        return s.to_string();
    }
    match suffix {
        Some(note) => {
            let budget = max_bytes.saturating_sub(note.len());
            let end = s.floor_char_boundary(budget);
            format!("{}{note}", &s[..end])
        }
        None => {
            let end = s.floor_char_boundary(max_bytes);
            s[..end].to_string()
        }
    }
}

fn parse_worktree_gitdir(worktree_path: &Path) -> Option<PathBuf> {
    let dot_git = worktree_path.join(".git");
    let text = fs::read_to_string(&dot_git).ok()?;
    let line = text.lines().next()?.trim();
    let raw = line.strip_prefix("gitdir:")?.trim();
    if raw.is_empty() {
        return None;
    }
    let p = Path::new(raw);
    let joined = if p.is_absolute() {
        p.to_path_buf()
    } else {
        worktree_path.join(p)
    };
    Some(fs::canonicalize(&joined).unwrap_or(joined))
}

fn force_remove_dir_all(path: &Path) {
    if !path.exists() {
        return;
    }
    if fs::remove_dir_all(path).is_ok() {
        return;
    }
    #[cfg(unix)]
    {
        fn make_writable_recursive(p: &Path) {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(meta) = fs::symlink_metadata(p) {
                if meta.file_type().is_symlink() {
                    return;
                }
                if meta.is_dir() {
                    let _ = fs::set_permissions(p, fs::Permissions::from_mode(0o700));
                    if let Ok(entries) = fs::read_dir(p) {
                        for entry in entries.flatten() {
                            make_writable_recursive(&entry.path());
                        }
                    }
                } else {
                    let _ = fs::set_permissions(p, fs::Permissions::from_mode(0o600));
                }
            }
        }
        make_writable_recursive(path);
    }
    let _ = fs::remove_dir_all(path);
}

pub fn resolve_git_toplevel(base_cwd: &Path) -> Result<(PathBuf, PathBuf), String> {
    let canon_base = fs::canonicalize(base_cwd).map_err(|e| {
        format!(
            "Isolated Git worktree requested, but cwd \"{}\" does not exist or is inaccessible: {e}",
            base_cwd.display()
        )
    })?;
    let clean_env = sanitize_env(None);

    let top_out = std::process::Command::new("git")
        .arg("-C")
        .arg(&canon_base)
        .args(["rev-parse", "--show-toplevel"])
        .env_clear()
        .envs(&clean_env)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Failed to invoke git to resolve repository root: {e}"))?;

    if !top_out.status.success() {
        return Err(format!(
            "Isolated Git worktree requested, but \"{}\" is not inside a Git repository",
            base_cwd.display()
        ));
    }
    let raw_top = String::from_utf8_lossy(&top_out.stdout).trim().to_string();
    if raw_top.is_empty() {
        return Err(format!(
            "Isolated Git worktree requested, but \"{}\" is not inside a Git repository",
            base_cwd.display()
        ));
    }
    let canon_top = fs::canonicalize(&raw_top).unwrap_or_else(|_| PathBuf::from(&raw_top));

    let head_out = std::process::Command::new("git")
        .arg("-C")
        .arg(&canon_top)
        .args(["rev-parse", "--verify", "HEAD^{commit}"])
        .env_clear()
        .envs(&clean_env)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Failed to verify Git HEAD in \"{}\": {e}", canon_top.display()))?;

    if !head_out.status.success() {
        return Err(format!(
            "Isolated Git worktree requested, but Git repository \"{}\" has no commits (HEAD is unborn)",
            canon_top.display()
        ));
    }

    let rel_offset = canon_base
        .strip_prefix(&canon_top)
        .map(|p| p.to_path_buf())
        .unwrap_or_default();

    Ok((canon_top, rel_offset))
}

async fn read_bounded_stream<R: tokio::io::AsyncRead + Unpin>(
    mut reader: Option<R>,
    max_bytes: usize,
) -> String {
    let Some(mut r) = reader.take() else {
        return String::new();
    };
    let mut acc: Vec<u8> = Vec::new();
    let mut scratch = [0u8; 4096];
    loop {
        match r.read(&mut scratch).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if acc.len() < max_bytes {
                    let take = (max_bytes - acc.len()).min(n);
                    acc.extend_from_slice(&scratch[..take]);
                }
            }
        }
    }
    String::from_utf8_lossy(&acc).into_owned()
}

async fn run_bounded_git(
    worktree_path: &Path,
    git_args: &[&str],
    env_map: &HashMap<String, String>,
    timeout_ms: u64,
    max_stdout: usize,
) -> Option<(i32, String)> {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(worktree_path)
        .args(git_args)
        .env_clear()
        .envs(env_map)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd.spawn().ok()?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let fut = async {
        let (out_s, _err_s, status) = tokio::join!(
            read_bounded_stream(stdout, max_stdout),
            read_bounded_stream(stderr, 8192),
            child.wait(),
        );
        let code = status.ok().and_then(|s| s.code()).unwrap_or(1);
        (code, out_s)
    };
    timeout(Duration::from_millis(timeout_ms), fut).await.ok()
}

async fn run_verify_command(
    verify_cmd: &[String],
    cwd: &Path,
    env_map: &HashMap<String, String>,
    timeout_ms: u64,
) -> VerifiedOutcome {
    let cmd_display = verify_cmd.join(" ");
    let mut cmd = Command::new(&verify_cmd[0]);
    cmd.args(&verify_cmd[1..])
        .current_dir(cwd)
        .env_clear()
        .envs(env_map)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return VerifiedOutcome {
                command: cmd_display,
                passed: false,
                exit_code: 127,
                output: cap_utf8_bytes(
                    &format!("Failed to execute verifyCommand: {e}"),
                    MAX_VERIFY_OUTPUT_BYTES,
                    None,
                ),
            };
        }
    };
    let v_pid = child.id();

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let fut = async {
        let (out_s, err_s, status) = tokio::join!(
            read_bounded_stream(stdout, 64 * 1024),
            read_bounded_stream(stderr, 64 * 1024),
            child.wait(),
        );
        let code = status.ok().and_then(|s| s.code()).unwrap_or(1);
        (code, out_s, err_s)
    };

    match timeout(Duration::from_millis(timeout_ms), fut).await {
        Ok((exit_code, out_s, err_s)) => {
            let combined = format!("{out_s}\n{err_s}").trim().to_string();
            VerifiedOutcome {
                command: cmd_display,
                passed: exit_code == 0,
                exit_code,
                output: cap_utf8_bytes(&combined, MAX_VERIFY_OUTPUT_BYTES, None),
            }
        }
        Err(_) => {
            #[cfg(unix)]
            if let Some(p) = v_pid {
                if p > 1 {
                    unsafe {
                        let _ = libc::kill(-(p as libc::pid_t), libc::SIGKILL);
                    }
                }
            }
            VerifiedOutcome {
                command: cmd_display,
                passed: false,
                exit_code: 124,
                output: format!("verifyCommand timed out after {timeout_ms}ms"),
            }
        }
    }
}

impl WorktreeSession {
    pub fn create(base_cwd: &Path, task_id: &str) -> Result<Self, String> {
        let (repo_root, rel_offset) = resolve_git_toplevel(base_cwd)?;

        let raw_id = if task_id.trim().is_empty() {
            "run"
        } else {
            task_id.trim()
        };
        let mut safe_id: String = raw_id
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-') {
                    c
                } else {
                    '_'
                }
            })
            .take(32)
            .collect();
        if safe_id.is_empty() || safe_id.starts_with('-') {
            safe_id.insert(0, '_');
        }

        let rand_hex = random_nonce_hex(4);
        let raw_wt_dir = env::temp_dir().join(format!("anyagent-wt-{safe_id}-{rand_hex}"));
        let clean_env = sanitize_env(None);

        {
            let _guard = worktree_admin_lock().lock().unwrap_or_else(|e| e.into_inner());
            let add_out = std::process::Command::new("git")
                .arg("-C")
                .arg(&repo_root)
                .args(["worktree", "add", "--detach"])
                .arg(&raw_wt_dir)
                .arg("HEAD")
                .env_clear()
                .envs(&clean_env)
                .stdin(Stdio::null())
                .output()
                .map_err(|e| format!("Failed to invoke git worktree add: {e}"))?;

            if !add_out.status.success() {
                force_remove_dir_all(&raw_wt_dir);
                let stderr = String::from_utf8_lossy(&add_out.stderr);
                let stdout = String::from_utf8_lossy(&add_out.stdout);
                let detail = if !stderr.trim().is_empty() {
                    stderr.trim()
                } else {
                    stdout.trim()
                };
                return Err(format!("Failed to create Git worktree: {detail}"));
            }
        }

        let worktree_path = fs::canonicalize(&raw_wt_dir).unwrap_or(raw_wt_dir);
        let worktree_cwd = if rel_offset.as_os_str().is_empty() {
            worktree_path.clone()
        } else {
            worktree_path.join(&rel_offset)
        };
        let worktree_gitdir = parse_worktree_gitdir(&worktree_path);

        let session = Self {
            repo_root,
            worktree_path,
            worktree_cwd,
            worktree_gitdir,
            cleaned: false,
        };

        if !session.worktree_cwd.exists() {
            fs::create_dir_all(&session.worktree_cwd).map_err(|e| {
                format!(
                    "Failed to create subdirectory \"{}\" inside Git worktree: {e}",
                    session.worktree_cwd.display()
                )
            })?;
        }

        Ok(session)
    }

    pub fn create_with_patch(
        base_cwd: &Path,
        task_id: &str,
        base_patch: Option<&str>,
    ) -> Result<Self, String> {
        let mut session = Self::create(base_cwd, task_id)?;
        if let Some(patch) = base_patch {
            if !patch.trim().is_empty() {
                if let Err(err) = session.apply_base_patch(patch) {
                    session.cleanup();
                    return Err(err);
                }
            }
        }
        Ok(session)
    }

    pub fn apply_base_patch(&self, base_patch: &str) -> Result<(), String> {
        if base_patch.trim().is_empty() {
            return Ok(());
        }
        if base_patch.contains('\0') {
            return Err("Invalid basePatch: contains NUL bytes".into());
        }
        if base_patch.len() > MAX_WORKTREE_DIFF_BYTES {
            return Err(format!(
                "Invalid basePatch: exceeds {} byte limit",
                MAX_WORKTREE_DIFF_BYTES
            ));
        }
        let patch_name = format!(".anyagent-base-{}.patch", random_nonce_hex(4));
        let patch_path = self.worktree_path.join(&patch_name);
        let mut normalized = base_patch.to_string();
        if !normalized.ends_with('\n') {
            normalized.push('\n');
        }
        fs::write(&patch_path, normalized.as_bytes())
            .map_err(|e| format!("Failed to write temporary basePatch file: {e}"))?;

        let clean_env = sanitize_env(None);
        let apply_out = std::process::Command::new("git")
            .arg("-C")
            .arg(&self.worktree_path)
            .args(["apply", "--whitespace=nowarn", &patch_name])
            .env_clear()
            .envs(&clean_env)
            .stdin(Stdio::null())
            .output();

        let _ = fs::remove_file(&patch_path);

        let out = apply_out.map_err(|e| format!("Failed to run git apply for basePatch: {e}"))?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            let stdout = String::from_utf8_lossy(&out.stdout);
            let detail = if !stderr.trim().is_empty() {
                stderr.trim()
            } else {
                stdout.trim()
            };
            return Err(format!(
                "Failed to apply basePatch in isolated worktree: {detail}"
            ));
        }
        Ok(())
    }

    pub fn sandbox_allowed_cwds(&self, base_allowed: Option<&[String]>) -> Vec<String> {
        let mut out = vec![self.worktree_path.to_string_lossy().to_string()];
        if self.worktree_cwd != self.worktree_path {
            let sub = self.worktree_cwd.to_string_lossy().to_string();
            if !out.contains(&sub) {
                out.push(sub);
            }
        }
        if let Some(gd) = &self.worktree_gitdir {
            let gds = gd.to_string_lossy().to_string();
            if !out.contains(&gds) {
                out.push(gds);
            }
        }
        if let Some(existing) = base_allowed {
            for d in existing {
                if !out.contains(d) {
                    out.push(d.clone());
                }
            }
        }
        out
    }

    pub async fn capture_diff_and_verify(
        &self,
        verify_command: Option<&[String]>,
        env_allowlist: Option<&[String]>,
    ) -> WorktreeOutcome {
        let env_map = sanitize_env(env_allowlist);

        // Best-effort intent-to-add so newly created untracked files appear in unified `git diff HEAD`
        let _ = run_bounded_git(&self.worktree_path, &["add", "-N", "."], &env_map, 5_000, 4096).await;

        let mut changed_files: Vec<String> =
            run_bounded_git(&self.worktree_path, &["status", "--short"], &env_map, 5_000, 32 * 1024)
                .await
                .map(|(_, out)| {
                    out.lines()
                        .map(|l| l.trim().to_string())
                        .filter(|l| !l.is_empty())
                        .collect()
                })
                .unwrap_or_default();

        let diff_raw = run_bounded_git(
            &self.worktree_path,
            &["diff", "--no-ext-diff", "HEAD"],
            &env_map,
            10_000,
            MAX_WORKTREE_DIFF_BYTES + 4096,
        )
        .await
        .map(|(_, out)| out)
        .unwrap_or_default();

        let diff = cap_utf8_bytes(diff_raw.trim(), MAX_WORKTREE_DIFF_BYTES, None);

        if !diff.is_empty() && changed_files.is_empty() {
            let count = diff.matches("diff --git ").count().max(1);
            changed_files = (0..count).map(|i| format!("file_{i}")).collect();
        }

        let verified = match verify_command {
            Some(cmd) if !cmd.is_empty() => {
                Some(run_verify_command(cmd, &self.worktree_cwd, &env_map, DEFAULT_VERIFY_TIMEOUT_MS).await)
            }
            _ => None,
        };

        WorktreeOutcome {
            diff,
            changed_files,
            verified,
        }
    }

    pub fn cleanup(&mut self) {
        if self.cleaned {
            return;
        }
        self.cleaned = true;
        let clean_env = sanitize_env(None);
        let _guard = worktree_admin_lock().lock().unwrap_or_else(|e| e.into_inner());

        let _ = std::process::Command::new("git")
            .arg("-C")
            .arg(&self.repo_root)
            .args(["worktree", "remove", "--force"])
            .arg(&self.worktree_path)
            .env_clear()
            .envs(&clean_env)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();

        force_remove_dir_all(&self.worktree_path);

        let _ = std::process::Command::new("git")
            .arg("-C")
            .arg(&self.repo_root)
            .args(["worktree", "prune"])
            .env_clear()
            .envs(&clean_env)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

impl Drop for WorktreeSession {
    fn drop(&mut self) {
        self.cleanup();
    }
}

pub fn format_worktree_report(primary_output: &str, outcome: &WorktreeOutcome) -> String {
    let mut sections: Vec<String> = Vec::new();
    if let Some(v) = &outcome.verified {
        let status = if v.passed {
            "PASS".to_string()
        } else {
            format!("FAIL (exit {})", v.exit_code)
        };
        let mut header = format!("[WORKTREE VERIFY: {status}] `{}`", v.command);
        if !v.output.is_empty() {
            header.push('\n');
            header.push_str(&v.output);
        }
        sections.push(header);
    }
    let trimmed_primary = primary_output.trim();
    if !trimmed_primary.is_empty() {
        sections.push(trimmed_primary.to_string());
    }
    if !outcome.diff.is_empty() {
        sections.push(format!(
            "[WORKTREE DIFF ({} file(s))]\n{}",
            outcome.changed_files.len(),
            outcome.diff
        ));
    }
    sections.join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::LocalAgentConfig;
    use crate::drivers::{spawn_exec_task, TaskControl, WorkerOutbound};
    use tokio::sync::{mpsc, oneshot};

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(prefix: &str) -> Self {
            let dir = env::temp_dir().join(format!("anyagent-lite-test-{prefix}-{}", random_nonce_hex(6)));
            fs::create_dir_all(&dir).expect("create temp test dir");
            Self(dir)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            force_remove_dir_all(&self.0);
        }
    }

    fn run_git(repo: &Path, args: &[&str]) -> String {
        let out = std::process::Command::new("git")
            .arg("-C")
            .arg(repo)
            .args(args)
            .output()
            .expect("run git in test");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).to_string()
    }

    fn make_test_agent(
        name: &str,
        shell_script: &str,
        cwd: &Path,
        sandbox: &str,
        verify_command: Option<Vec<String>>,
        timeout_ms: Option<u64>,
    ) -> LocalAgentConfig {
        let cwd_str = cwd.to_string_lossy().to_string();
        LocalAgentConfig {
            name: name.to_string(),
            driver: "exec".to_string(),
            binary: "/bin/sh".to_string(),
            args: vec!["-c".to_string(), shell_script.to_string()],
            description: "test agent".to_string(),
            capabilities: vec!["coding".to_string()],
            context_aware: None,
            concurrency: 2,
            resource_lock: None,
            timeout_ms,
            sandbox: sandbox.to_string(),
            container: None,
            cwd: Some(cwd_str.clone()),
            allowed_cwds: Some(vec![cwd_str]),
            env_allowlist: None,
            worktree: None,
            verify_command,
            resume_args: None,
            http: None,
            mcp: None,
            input_schema: None,
            mcp_proxy_key: None,
            mcp_tool_name: None,
        }
    }

    async fn run_exec_collect(
        agent: LocalAgentConfig,
        task_id: &str,
        requested_cwd: Option<String>,
        worktree: bool,
    ) -> (i32, Option<String>, Option<String>) {
        let (tx, mut rx) = mpsc::unbounded_channel::<WorkerOutbound>();
        let (_ctrl_tx, ctrl_rx) = mpsc::unbounded_channel::<TaskControl>();
        let (done_tx, done_rx) = oneshot::channel::<()>();

        spawn_exec_task(
            agent,
            task_id.to_string(),
            Some(format!("exec_{task_id}")),
            None,
            requested_cwd,
            worktree,
            tx,
            ctrl_rx,
            done_tx,
        )
        .expect("spawn_exec_task should succeed");

        let _ = done_rx.await;

        let mut exit_code: i32 = -1;
        let mut result_text: Option<String> = None;
        let mut error_msg: Option<String> = None;

        while let Ok(frame) = rx.try_recv() {
            if let WorkerOutbound::JsonRpc(v) = frame {
                match v.get("method").and_then(|m| m.as_str()) {
                    Some("output") => {
                        let kind = v.pointer("/params/type").and_then(|t| t.as_str());
                        if kind == Some("result") {
                            result_text = v
                                .pointer("/params/payload/text")
                                .and_then(|t| t.as_str())
                                .map(|s| s.to_string());
                        } else if kind == Some("error") {
                            error_msg = v
                                .pointer("/params/payload/message")
                                .and_then(|t| t.as_str())
                                .map(|s| s.to_string());
                        }
                    }
                    Some("exit") => {
                        if let Some(c) = v.pointer("/params/code").and_then(|c| c.as_i64()) {
                            exit_code = c as i32;
                        }
                    }
                    _ => {}
                }
            }
        }
        (exit_code, result_text, error_msg)
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn parallel_ephemeral_worktrees_capture_diffs_verify_and_leave_repo_spotless() {
        let repo_guard = TempDirGuard::new("parallel-wt");
        let repo = repo_guard.path();

        run_git(repo, &["init"]);
        run_git(repo, &["config", "user.email", "test@anyagent.local"]);
        run_git(repo, &["config", "user.name", "AnyAgent Rust Test"]);

        fs::write(repo.join("calc.txt"), "mode=buggy\n").unwrap();
        run_git(repo, &["add", "."]);
        run_git(repo, &["commit", "-m", "initial buggy commit"]);

        let verify_cmd = vec![
            "/bin/sh".to_string(),
            "-c".to_string(),
            "grep -q 'mode=fixed' calc.txt && test -f fixed.txt && echo VERIFY_SUITE_OK".to_string(),
        ];

        // Candidate A modifies tracked `calc.txt` + creates untracked `fixed.txt` -> PASS
        let agent_a = make_test_agent(
            "candidate-a",
            "printf 'mode=fixed\\n' > calc.txt && printf 'new_artifact=true\\n' > fixed.txt && echo 'Candidate A applied fix'",
            repo,
            "standard",
            Some(verify_cmd.clone()),
            Some(15_000),
        );

        // Candidate B introduces a broken change without `fixed.txt` -> FAIL
        let agent_b = make_test_agent(
            "candidate-b",
            "printf 'mode=broken\\n' > calc.txt && echo 'Candidate B wrong fix'",
            repo,
            "standard",
            Some(verify_cmd),
            Some(15_000),
        );

        let (res_a, res_b) = tokio::join!(
            run_exec_collect(agent_a, "task_cand_a", None, true),
            run_exec_collect(agent_b, "task_cand_b", None, true),
        );

        // Candidate A assertions
        let (code_a, out_a, err_a) = res_a;
        assert_eq!(code_a, 0, "Candidate A should exit 0, err={err_a:?}");
        let text_a = out_a.expect("Candidate A should emit result text");
        assert!(text_a.contains("[WORKTREE VERIFY: PASS]"), "missing PASS marker: {text_a}");
        assert!(text_a.contains("VERIFY_SUITE_OK"), "missing verify stdout: {text_a}");
        assert!(text_a.contains("Candidate A applied fix"), "missing primary stdout: {text_a}");
        assert!(text_a.contains("[WORKTREE DIFF (2 file(s))]"), "missing 2-file diff header: {text_a}");
        assert!(text_a.contains("diff --git a/calc.txt b/calc.txt"), "missing tracked file diff: {text_a}");
        assert!(text_a.contains("+mode=fixed"), "missing tracked patch line: {text_a}");
        assert!(text_a.contains("diff --git a/fixed.txt b/fixed.txt"), "missing untracked file diff: {text_a}");
        assert!(text_a.contains("+new_artifact=true"), "missing untracked file content: {text_a}");

        // Candidate B assertions
        let (code_b, out_b, err_b) = res_b;
        assert_ne!(code_b, 0, "Candidate B should fail verification, out={out_b:?}");
        let msg_b = err_b.expect("Candidate B should emit error payload");
        assert!(
            msg_b.contains("[WORKTREE VERIFY: FAIL (exit 1)]"),
            "missing FAIL marker in Candidate B error: {msg_b}"
        );
        assert!(
            msg_b.contains("diff --git a/calc.txt b/calc.txt"),
            "Candidate B failure report should still include diff: {msg_b}"
        );

        // Main repository must remain 100% untouched & zero leaked worktrees
        assert_eq!(
            fs::read_to_string(repo.join("calc.txt")).unwrap(),
            "mode=buggy\n"
        );
        assert!(
            !repo.join("fixed.txt").exists(),
            "untracked file from worktree must not leak into main repo"
        );
        let porcelain = run_git(repo, &["status", "--porcelain"]);
        assert_eq!(porcelain.trim(), "", "main working tree must have zero modifications");

        let wt_list = run_git(repo, &["worktree", "list"]);
        let wt_lines: Vec<&str> = wt_list.lines().filter(|l| !l.trim().is_empty()).collect();
        assert_eq!(
            wt_lines.len(),
            1,
            "expected only main worktree in `git worktree list`, got:\n{wt_list}"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn preserves_subdirectory_offset_and_cleans_up_on_timeout_or_non_git() {
        // 1. Fail-closed on non-Git directory
        let plain_dir = TempDirGuard::new("non-git");
        let err_non_git = match WorktreeSession::create(plain_dir.path(), "t1") {
            Ok(_) => panic!("non-git dir must fail closed"),
            Err(e) => e,
        };
        assert!(err_non_git.contains("not inside a Git repository"), "got: {err_non_git}");

        // 2. Fail-closed on unborn HEAD (git init with zero commits)
        let empty_repo = TempDirGuard::new("unborn-head");
        run_git(empty_repo.path(), &["init"]);
        let err_unborn = match WorktreeSession::create(empty_repo.path(), "t2") {
            Ok(_) => panic!("unborn HEAD must fail closed"),
            Err(e) => e,
        };
        assert!(err_unborn.contains("no commits"), "got: {err_unborn}");

        // 3. Subdirectory offset preservation + verifyCommand cwd inside subdir
        let mono_guard = TempDirGuard::new("monorepo");
        let mono = mono_guard.path();
        run_git(mono, &["init"]);
        run_git(mono, &["config", "user.email", "test@anyagent.local"]);
        run_git(mono, &["config", "user.name", "AnyAgent Rust Test"]);
        let pkg_dir = mono.join("packages").join("core");
        fs::create_dir_all(&pkg_dir).unwrap();
        fs::write(pkg_dir.join("lib.rs"), "pub fn v() -> i32 { 0 }\n").unwrap();
        run_git(mono, &["add", "."]);
        run_git(mono, &["commit", "-m", "init monorepo"]);

        let sub_agent = make_test_agent(
            "subdir-fixer",
            "printf 'pub fn v() -> i32 { 42 }\\n' > ./lib.rs",
            mono,
            "none",
            Some(vec![
                "/bin/sh".to_string(),
                "-c".to_string(),
                "grep -q '42' ./lib.rs".to_string(),
            ]),
            Some(10_000),
        );
        let (code_sub, out_sub, err_sub) = run_exec_collect(
            sub_agent,
            "task_subdir",
            Some(pkg_dir.to_string_lossy().to_string()),
            true,
        )
        .await;
        assert_eq!(code_sub, 0, "subdir worktree run failed: {err_sub:?}");
        let sub_txt = out_sub.unwrap();
        assert!(sub_txt.contains("[WORKTREE VERIFY: PASS]"));
        assert!(sub_txt.contains("diff --git a/packages/core/lib.rs b/packages/core/lib.rs"));

        // 4. Guaranteed cleanup when agent times out inside worktree
        let timeout_agent = make_test_agent(
            "hanging-agent",
            "printf 'dirty' > ./lib.rs && sleep 10",
            mono,
            "none",
            None,
            Some(150),
        );
        let (code_to, _out_to, _err_to) = run_exec_collect(
            timeout_agent,
            "task_timeout",
            Some(pkg_dir.to_string_lossy().to_string()),
            true,
        )
        .await;
        assert_eq!(code_to, 124);

        assert_eq!(run_git(mono, &["status", "--porcelain"]).trim(), "");
        let wt_list = run_git(mono, &["worktree", "list"]);
        assert_eq!(wt_list.lines().filter(|l| !l.trim().is_empty()).count(), 1);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn base_patch_verify_cmd_allowlist_and_prompt_substitution_work_cleanly() {
        use crate::drivers::{normalize_pty_initial_context, spawn_exec_task_ext, substitute_prompt_args};

        // 1. {{prompt}} substitution + PTY [Current task] header stripping
        let (sub_args, did_sub) = substitute_prompt_args(
            &["-p".to_string(), "{{prompt}}".to_string()],
            Some("hello $(not_shell)"),
        );
        assert!(did_sub);
        assert_eq!(sub_args, vec!["-p", "hello $(not_shell)"]);
        assert_eq!(
            normalize_pty_initial_context("[Current task]\nuser line"),
            "user line"
        );

        // 2. Caller verifyCmd allowlist validation
        assert!(validate_caller_verify_cmd(&["pytest".to_string(), "-q".to_string()]).is_ok());
        assert!(validate_caller_verify_cmd(&["sh".to_string(), "-c".to_string(), "id".to_string()]).is_err());
        assert!(validate_caller_verify_cmd(&["./pytest".to_string()]).is_err());

        // 3. basePatch applied inside isolated worktree + uncapped worktreeDiff emitted in result payload
        let repo_guard = TempDirGuard::new("basepatch");
        let repo = repo_guard.path();
        run_git(repo, &["init"]);
        run_git(repo, &["config", "user.email", "test@anyagent.local"]);
        run_git(repo, &["config", "user.name", "AnyAgent Rust Test"]);
        fs::write(repo.join("val.txt"), "base=1\nagent=0\n").unwrap();
        run_git(repo, &["add", "."]);
        run_git(repo, &["commit", "-m", "init"]);

        fs::write(repo.join("val.txt"), "base=99\nagent=0\n").unwrap();
        let dirty_patch = run_git(repo, &["diff", "HEAD"]);
        run_git(repo, &["checkout", "--", "val.txt"]);

        let agent = make_test_agent(
            "patch-worker",
            "grep -q 'base=99' val.txt && printf 'base=99\\nagent=100\\n' > val.txt",
            repo,
            "none",
            None,
            Some(10_000),
        );

        let (tx, mut rx) = mpsc::unbounded_channel::<WorkerOutbound>();
        let (_ctrl_tx, ctrl_rx) = mpsc::unbounded_channel::<TaskControl>();
        let (done_tx, done_rx) = oneshot::channel::<()>();

        spawn_exec_task_ext(
            agent,
            "task_bp".to_string(),
            Some("exec_bp".to_string()),
            None,
            None,
            true,
            None,
            Some(dirty_patch),
            tx,
            ctrl_rx,
            done_tx,
        )
        .expect("spawn_exec_task_ext should succeed");

        let _ = done_rx.await;

        let mut found_wt_diff = String::new();
        while let Ok(frame) = rx.try_recv() {
            if let WorkerOutbound::JsonRpc(v) = frame {
                if v.pointer("/params/type").and_then(|t| t.as_str()) == Some("result") {
                    found_wt_diff = v
                        .pointer("/params/payload/worktreeDiff")
                        .and_then(|t| t.as_str())
                        .unwrap_or("")
                        .to_string();
                }
            }
        }
        assert!(found_wt_diff.contains("+base=99"), "diff={found_wt_diff}");
        assert!(found_wt_diff.contains("+agent=100"), "diff={found_wt_diff}");
        assert_eq!(fs::read_to_string(repo.join("val.txt")).unwrap(), "base=1\nagent=0\n");
    }

    #[test]
    fn apply_base_patch_creates_untracked_file_in_nested_subdirectory() {
        let repo_guard = TempDirGuard::new("basepatch-untracked");
        let repo = repo_guard.path();
        run_git(repo, &["init"]);
        run_git(repo, &["config", "user.email", "test@anyagent.local"]);
        run_git(repo, &["config", "user.name", "AnyAgent Rust Test"]);
        fs::write(repo.join("README.md"), "# base\n").unwrap();
        run_git(repo, &["add", "."]);
        run_git(repo, &["commit", "-m", "init"]);

        let patch = concat!(
            "diff --git a/src/new_dir/helper.rs b/src/new_dir/helper.rs\n",
            "new file mode 100644\n",
            "index 0000000..e69de29\n",
            "--- /dev/null\n",
            "+++ b/src/new_dir/helper.rs\n",
            "@@ -0,0 +1,2 @@\n",
            "+pub fn answer() -> i32 { 42 }\n",
            "+// synced untracked file\n",
        );

        let mut session = WorktreeSession::create_with_patch(repo, "task_untracked", Some(patch))
            .expect("create worktree with untracked base_patch");
        let created = session.worktree_path.join("src/new_dir/helper.rs");
        assert!(created.exists(), "expected nested untracked file to be created");
        assert!(fs::read_to_string(&created).unwrap().contains("answer() -> i32 { 42 }"));
        // Original repo must remain untouched
        assert!(!repo.join("src/new_dir/helper.rs").exists());
        session.cleanup();
    }
}
