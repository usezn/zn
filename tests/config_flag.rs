//! `--config` must be honoured by `analyze`, `mcp` and `shield scan`: a missing or broken
//! settings file given explicitly is a clear error, and a valid one is used.

use std::path::PathBuf;
use std::process::{Command, Stdio};

fn workdir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("zn-{}-{}", name, std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// Runs `zn --config <file> <args>`; returns (success, stderr).
fn run(dir: &PathBuf, config: &str, args: &[&str]) -> (bool, String) {
    let out = Command::new(env!("CARGO_BIN_EXE_zn"))
        .arg("--config")
        .arg(config)
        .args(args)
        .current_dir(dir)
        .env("ZN_FAST_BOOT", "1")
        .stdin(Stdio::null())
        .output()
        .expect("run zn");
    (
        out.status.success(),
        String::from_utf8_lossy(&out.stderr).into_owned() + &String::from_utf8_lossy(&out.stdout),
    )
}

const COMMANDS: [&[&str]; 3] = [&["analyze", "hello"], &["mcp"], &["shield", "scan"]];

#[test]
fn missing_config_file_is_a_clear_error() {
    let dir = workdir("cfg-missing");
    for cmd in COMMANDS {
        let (ok, text) = run(&dir, "absent.json", cmd);
        assert!(!ok, "{cmd:?} must fail: {text}");
        assert!(
            text.contains("settings file") && text.contains("does not exist"),
            "{cmd:?}: {text}"
        );
    }
}

#[test]
fn broken_config_file_is_a_clear_error() {
    let dir = workdir("cfg-broken");
    std::fs::write(dir.join("bad.json"), "{ not json").unwrap();
    for cmd in COMMANDS {
        let (ok, text) = run(&dir, "bad.json", cmd);
        assert!(!ok, "{cmd:?} must fail: {text}");
        assert!(text.contains("bad.json"), "{cmd:?}: {text}");
    }
}

#[test]
fn valid_config_file_is_used() {
    // Policy enforcement configured with an empty policy folder: analyze and mcp must refuse
    // to start, which proves the file was read. The scan reads no setting and still succeeds.
    let dir = workdir("cfg-valid");
    let policies = dir.join("policies");
    std::fs::create_dir_all(&policies).unwrap();
    let cfg = serde_json::json!({
        "engine": {
            "policy_dir": policies.to_string_lossy(),
            "allowed_policy_hashes": ["00".repeat(32)],
        }
    });
    std::fs::write(dir.join("ok.json"), cfg.to_string()).unwrap();
    for cmd in [&COMMANDS[0], &COMMANDS[1]] {
        let (ok, text) = run(&dir, "ok.json", cmd);
        assert!(!ok, "{cmd:?} must refuse: {text}");
        assert!(text.contains("zn did not start"), "{cmd:?}: {text}");
    }
    std::fs::write(dir.join("plain.json"), "{}").unwrap();
    let (ok, text) = run(&dir, "plain.json", &["shield", "scan"]);
    assert!(ok, "shield scan with a valid file: {text}");
}
