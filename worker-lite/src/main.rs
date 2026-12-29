//! `anyagent-worker-lite` — Lightweight Native Rust Edge Worker for AnyAgent Protocol v3.

mod client;
mod config;
mod drivers;
mod protocol;
mod sandbox;
mod worktree;

use client::{run_worker_loop, RuntimeOptions};
use config::{load_dotenv, parse_worker_yaml, write_join_env};
use protocol::parse_join_uri;
use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::ExitCode;

fn print_help() {
    println!(
        "anyagent-worker-lite {} — Native Rust edge worker for AnyAgent Protocol v3 (<10 MB RSS)

USAGE:
  anyagent-worker-lite [--config anyagent.yaml] [--env .env]
  anyagent-worker-lite join <anyagent://join/...> [--config anyagent.yaml] [--env .env] [--no-start]
  anyagent-worker-lite --version",
        env!("CARGO_PKG_VERSION")
    );
}

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.iter().any(|a| a == "-h" || a == "--help") {
        print_help();
        return ExitCode::SUCCESS;
    }
    if args.iter().any(|a| a == "-V" || a == "--version") {
        println!("anyagent-worker-lite {}", env!("CARGO_PKG_VERSION"));
        return ExitCode::SUCCESS;
    }

    let mut config_path = PathBuf::from("anyagent.yaml");
    let mut env_path = PathBuf::from(".env");
    let mut join_uri: Option<String> = None;
    let mut no_start = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "join" if i + 1 < args.len() => {
                join_uri = Some(args[i + 1].clone());
                i += 2;
            }
            "--config" if i + 1 < args.len() => {
                config_path = PathBuf::from(&args[i + 1]);
                i += 2;
            }
            "--env" if i + 1 < args.len() => {
                env_path = PathBuf::from(&args[i + 1]);
                i += 2;
            }
            "--no-start" => {
                no_start = true;
                i += 1;
            }
            other => {
                eprintln!("[worker-lite] Unknown argument: {other}");
                return ExitCode::FAILURE;
            }
        }
    }

    if let Some(uri) = &join_uri {
        match parse_join_uri(uri).and_then(|p| write_join_env(&env_path, &p).map(|_| p)) {
            Ok(parsed) => {
                eprintln!(
                    "[worker-lite] Saved join credentials for {} (fp {}…) to {}",
                    parsed.url,
                    &parsed.hub_fingerprint[..12],
                    env_path.display()
                );
                if no_start {
                    return ExitCode::SUCCESS;
                }
            }
            Err(err) => {
                eprintln!("[worker-lite] Join failed: {err}");
                return ExitCode::FAILURE;
            }
        }
    }

    let yaml_text = match fs::read_to_string(&config_path) {
        Ok(t) => t,
        Err(e) => {
            eprintln!(
                "[worker-lite] Failed to read {}: {e}",
                config_path.display()
            );
            return ExitCode::FAILURE;
        }
    };
    let settings = match parse_worker_yaml(&yaml_text) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[worker-lite] {e}");
            return ExitCode::FAILURE;
        }
    };

    let dotenv = load_dotenv(&env_path);
    let get_opt = |k: &str| -> Option<String> {
        env::var(k)
            .ok()
            .or_else(|| dotenv.get(k).cloned())
            .filter(|v| !v.trim().is_empty())
    };

    let hub_url = match get_opt("HUB_URL").or_else(|| settings.hub_url.clone()) {
        Some(u) => u,
        None => {
            eprintln!("[worker-lite] Missing HUB_URL (pass `join <uri>`, set HUB_URL, or set hub.url in anyagent.yaml)");
            return ExitCode::FAILURE;
        }
    };

    let opts = RuntimeOptions {
        hub_url,
        ws_secret: get_opt("WS_SECRET").or_else(|| settings.ws_secret.clone()),
        pair_code: get_opt("PAIR_CODE"),
        node_id: get_opt("NODE_ID"),
        private_key_hex: get_opt("PRIVATE_KEY_HEX"),
        hub_fingerprint: get_opt("HUB_FINGERPRINT").or_else(|| settings.hub_fingerprint.clone()),
        env_path,
        settings,
    };

    if let Err(err) = run_worker_loop(opts).await {
        eprintln!("[worker-lite] Fatal: {err}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}
