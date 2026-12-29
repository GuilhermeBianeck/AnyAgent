//! Native OS Sandboxing (Linux `bwrap` + macOS `sandbox-exec`) and
//! hardened OCI / Apple Containerization (`docker`, `podman`, `container`)
//! wrapper for `anyagent-worker-lite`.

use crate::config::ContainerSandboxConfig;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

pub struct WrappedCommand {
    pub command: String,
    pub args: Vec<String>,
    pub cleanup_path: Option<PathBuf>,
}

impl Drop for WrappedCommand {
    fn drop(&mut self) {
        if let Some(p) = &self.cleanup_path {
            let _ = fs::remove_file(p);
        }
    }
}

fn find_on_path(bin: &str) -> Option<String> {
    let p = Path::new(bin);
    if p.is_absolute() && p.exists() {
        return Some(bin.to_string());
    }
    let path_var = env::var("PATH").ok()?;
    for dir in env::split_paths(&path_var) {
        let cand = dir.join(bin);
        if cand.is_file() {
            return Some(cand.to_string_lossy().to_string());
        }
    }
    None
}

#[allow(dead_code)]
pub fn build_bwrap_args(
    binary: &str,
    args: &[String],
    level: &str,
    cwd: &Path,
    allowed_cwds: Option<&[String]>,
) -> Vec<String> {
    let mut out = vec![
        "--die-with-parent".into(),
        "--unshare-pid".into(),
        "--ro-bind".into(),
        "/".into(),
        "/".into(),
        "--dev".into(),
        "/dev".into(),
        "--proc".into(),
        "/proc".into(),
        "--tmpfs".into(),
        "/tmp".into(),
    ];
    if let Ok(home) = env::var("HOME") {
        for secret in [".ssh", ".aws", ".gnupg", ".kube"] {
            let full = Path::new(&home).join(secret);
            if full.exists() {
                out.push("--tmpfs".into());
                out.push(full.to_string_lossy().to_string());
            }
        }
    }
    let mut rw_dirs = vec![cwd.to_path_buf()];
    if let Some(extra) = allowed_cwds {
        for d in extra {
            rw_dirs.push(PathBuf::from(d));
        }
    }
    rw_dirs.sort_by_key(|p| p.as_os_str().len());
    rw_dirs.dedup();
    for dir in rw_dirs {
        if dir.exists() {
            let s = dir.to_string_lossy().to_string();
            out.push("--bind".into());
            out.push(s.clone());
            out.push(s);
        }
    }
    if level == "strict" {
        out.push("--unshare-net".into());
    }
    out.push("--".into());
    out.push(binary.into());
    out.extend(args.iter().cloned());
    out
}

pub fn build_container_args(
    runtime_kind: &str,
    binary: &str,
    args: &[String],
    cwd: &Path,
    cfg: &ContainerSandboxConfig,
) -> Result<Vec<String>, String> {
    if cfg.image.trim().is_empty() || cfg.image.starts_with('-') {
        return Err(format!("Unsafe container image \"{}\"", cfg.image));
    }
    let memory = cfg.memory.as_deref().unwrap_or("512m");
    let cpus = cfg.cpus.as_deref().unwrap_or("1.0");
    let pids = cfg.pids_limit.unwrap_or(128).clamp(8, 4096).to_string();
    let network = cfg.network.as_deref().unwrap_or("none");
    let canon_cwd = fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
    let cwd_str = canon_cwd.to_string_lossy();

    let mut out = if runtime_kind == "container" {
        let mut v = vec![
            "run".into(),
            "--rm".into(),
            "-i".into(),
            "--memory".into(),
            memory.into(),
            "--cpus".into(),
            cpus.into(),
            "--network".into(),
            network.into(),
            "--volume".into(),
            format!("{cwd_str}:/workspace"),
            "--workdir".into(),
            "/workspace".into(),
        ];
        if cfg.read_only {
            v.push("--read-only".into());
        }
        for m in &cfg.extra_mounts {
            v.push("--volume".into());
            v.push(format!("{m}:ro"));
        }
        v
    } else {
        let mut v = vec![
            "run".into(),
            "--rm".into(),
            "-i".into(),
            "--cap-drop=ALL".into(),
            "--security-opt=no-new-privileges:true".into(),
            "--pids-limit".into(),
            pids,
            "--memory".into(),
            memory.into(),
            "--cpus".into(),
            cpus.into(),
            "--network".into(),
            network.into(),
            "--tmpfs".into(),
            "/tmp:rw,noexec,nosuid,size=64m".into(),
            "-v".into(),
            format!("{cwd_str}:/workspace:rw"),
            "-w".into(),
            "/workspace".into(),
        ];
        if cfg.read_only {
            v.push("--read-only".into());
        }
        for m in &cfg.extra_mounts {
            v.push("-v".into());
            v.push(format!("{m}:ro"));
        }
        v
    };
    out.push(cfg.image.clone());
    out.push(binary.into());
    out.extend(args.iter().cloned());
    Ok(out)
}

pub fn wrap_with_sandbox(
    binary: &str,
    args: &[String],
    level: &str,
    cwd: &Path,
    allowed_cwds: Option<&[String]>,
    container: Option<&ContainerSandboxConfig>,
) -> Result<WrappedCommand, String> {
    if level == "none" {
        return Ok(WrappedCommand {
            command: binary.into(),
            args: args.to_vec(),
            cleanup_path: None,
        });
    }

    if level == "container" {
        let cfg = container.ok_or_else(|| {
            format!("Container sandbox requested for \"{binary}\" without container config")
        })?;
        let env_rt = env::var("ANYAGENT_CONTAINER_RUNTIME").ok().filter(|s| !s.trim().is_empty());
        let (kind, rt_bin) = if let Some(ov) = env_rt {
            let resolved = find_on_path(&ov)
                .ok_or_else(|| format!("Configured OCI runtime \"{ov}\" not found"))?;
            let k = if ov.contains("podman") {
                "podman"
            } else if ov == "container" || ov.ends_with("/container") {
                "container"
            } else {
                "docker"
            };
            (k, resolved)
        } else {
            let candidates: &[&str] = match cfg.runtime.as_deref() {
                Some("docker") => &["docker"],
                Some("podman") => &["podman"],
                Some("container") => &["container"],
                _ => {
                    if cfg!(target_os = "macos") {
                        &["container", "podman", "docker"]
                    } else {
                        &["podman", "docker"]
                    }
                }
            };
            candidates
                .iter()
                .find_map(|c| find_on_path(c).map(|b| (*c, b)))
                .ok_or_else(|| {
                    format!("Container sandbox requested for \"{binary}\", but no OCI runtime found")
                })?
        };
        let oci_args = build_container_args(kind, binary, args, cwd, cfg)?;
        return Ok(WrappedCommand {
            command: rt_bin,
            args: oci_args,
            cleanup_path: None,
        });
    }

    #[cfg(target_os = "linux")]
    {
        if let Some(bwrap) = find_on_path("bwrap") {
            let bargs = build_bwrap_args(binary, args, level, cwd, allowed_cwds);
            return Ok(WrappedCommand {
                command: bwrap,
                args: bargs,
                cleanup_path: None,
            });
        }
    }

    #[cfg(target_os = "macos")]
    {
        if Path::new("/usr/bin/sandbox-exec").exists() {
            let home = env::var("HOME").unwrap_or_else(|_| "/tmp".into());
            let mut lines = vec![
                "(version 1)".to_string(),
                "(allow default)".to_string(),
            ];
            for rel in [".ssh", ".aws", ".gnupg", ".kube", "Library/Keychains"] {
                let p = Path::new(&home).join(rel);
                let canon = fs::canonicalize(&p).unwrap_or(p);
                lines.push(format!(
                    "(deny file-read* (subpath \"{}\"))",
                    canon.to_string_lossy().replace('"', "\\\"")
                ));
            }
            lines.push("(deny file-write*)".into());
            for p in [
                PathBuf::from("/tmp"),
                PathBuf::from("/private/tmp"),
                PathBuf::from("/private/var/folders"),
                fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf()),
            ] {
                lines.push(format!(
                    "(allow file-write* (subpath \"{}\"))",
                    p.to_string_lossy().replace('"', "\\\"")
                ));
            }
            if let Some(extra) = allowed_cwds {
                for d in extra {
                    let p = fs::canonicalize(d).unwrap_or_else(|_| PathBuf::from(d));
                    lines.push(format!(
                        "(allow file-write* (subpath \"{}\"))",
                        p.to_string_lossy().replace('"', "\\\"")
                    ));
                }
            }
            lines.push(
                "(allow file-write* (literal \"/dev/null\") (literal \"/dev/tty\") (literal \"/dev/dtracehelper\"))"
                    .into(),
            );
            if level == "strict" {
                lines.push("(deny network*)".into());
            }
            let profile_path = env::temp_dir().join(format!(
                "anyagent-lite-sb-{}-{}.sb",
                std::process::id(),
                crate::protocol::random_nonce_hex(6)
            ));
            fs::write(&profile_path, lines.join("\n") + "\n")
                .map_err(|e| format!("failed to write sandbox profile: {e}"))?;
            let mut full_args = vec![
                "-f".into(),
                profile_path.to_string_lossy().to_string(),
                binary.into(),
            ];
            full_args.extend(args.iter().cloned());
            return Ok(WrappedCommand {
                command: "/usr/bin/sandbox-exec".into(),
                args: full_args,
                cleanup_path: Some(profile_path),
            });
        }
    }

    if level == "strict" {
        return Err(format!(
            "Strict sandbox requested for \"{binary}\", but no OS sandbox binary is available"
        ));
    }
    Ok(WrappedCommand {
        command: binary.into(),
        args: args.to_vec(),
        cleanup_path: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bwrap_and_oci_args_enforce_isolation() {
        let tmp = env::temp_dir();
        let bwrap = build_bwrap_args("echo", &["hi".into()], "strict", &tmp, None);
        assert!(bwrap.contains(&"--unshare-pid".to_string()));
        assert!(bwrap.contains(&"--unshare-net".to_string()));

        let cfg = ContainerSandboxConfig {
            image: "alpine:3.20".into(),
            runtime: Some("docker".into()),
            network: Some("none".into()),
            memory: Some("256m".into()),
            cpus: Some("0.5".into()),
            pids_limit: Some(64),
            read_only: true,
            extra_mounts: vec![],
        };
        let oci = build_container_args("docker", "echo", &["hi".into()], &tmp, &cfg).unwrap();
        assert!(oci.contains(&"--cap-drop=ALL".to_string()));
        assert!(oci.contains(&"--read-only".to_string()));
        assert!(oci.contains(&"--security-opt=no-new-privileges:true".to_string()));
    }
}
