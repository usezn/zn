//! What `zn start` prints on stderr outside its log lines (the status lines
//! and the error that ends the program) never quotes a credential, even when
//! one is in the wrong place: a settings field of the wrong type, a malformed
//! endpoint, an environment variable or an MCP server command.
//!
//! Only fake values are used, and every server is on 127.0.0.1.

use std::io::Read;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

/// How long one run of `zn start` may take to exit on its own.
const RUN: Duration = Duration::from_secs(120);

// Split so the source holds no token-shaped literal.
const GITHUB: &str = concat!("gh", "p_FAKE0000000000000041abcdefghijklmnop");
const AWS: &str = concat!("AK", "IAFAKEKEY0000042AB");
const DIGITS: &str = "123456789012345678";

fn workdir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("zn-uferr-{}-{}", name, std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn free_port() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.local_addr().unwrap().port()
}

/// A `zn.json` that starts on a free loopback port with an empty policy folder.
fn write_config(dir: &Path) {
    let policies = dir.join("policies");
    std::fs::create_dir_all(&policies).unwrap();
    let config = serde_json::json!({
        "server": { "port": free_port(), "bind_address": "127.0.0.1" },
        "engine": { "policy_dir": policies.to_string_lossy() },
    });
    std::fs::write(dir.join("zn.json"), config.to_string()).unwrap();
}

/// Run `zn start` with stdin closed (so it stops after booting) and return
/// (exit code, stderr).
fn run_start(dir: &Path, env: &[(&str, &str)]) -> (Option<i32>, String) {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_zn"));
    cmd.arg("start")
        .current_dir(dir)
        .env("ZN_FAST_BOOT", "1")
        .env("RUST_BACKTRACE", "0")
        .env("HOME", dir)
        .env("USERPROFILE", dir)
        .env_remove("RUST_LOG")
        .env_remove("ZN_API_KEY")
        .env_remove("ZN_JWT_SECRET")
        .env_remove("ZN_MCP_WS_TOKEN")
        .env_remove("ZN_DB_KEY")
        .env_remove("ZN_ENV")
        .env_remove("ZN_PORT")
        .env_remove("ZN_KMS_TYPE")
        .env_remove("ZN_OTLP_ENDPOINT")
        .env_remove("OTEL_EXPORTER_OTLP_ENDPOINT")
        .env_remove("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    for (k, v) in env {
        cmd.env(k, v);
    }
    let mut child = cmd.spawn().expect("start zn");
    let mut err = child.stderr.take().unwrap();
    let reader = thread::spawn(move || {
        let mut s = String::new();
        let _ = err.read_to_string(&mut s);
        s
    });
    let deadline = Instant::now() + RUN;
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            panic!("zn did not exit on its own within {RUN:?}");
        }
        thread::sleep(Duration::from_millis(50));
    };
    (status.code(), reader.join().unwrap())
}

fn assert_no_secret(text: &str) {
    for secret in [GITHUB, AWS, DIGITS] {
        assert!(!text.contains(secret), "a fake secret was printed: {text}");
    }
}

#[test]
fn a_skipped_mcp_server_and_a_bad_port_never_print_the_key_in_them() {
    let dir = workdir("mcp");
    write_config(&dir);
    std::fs::create_dir_all(dir.join(".claude")).unwrap();
    let servers = serde_json::json!({
        "mcpServers": {
            "env-in-command": { "command": format!("AWS_ACCESS_KEY_ID={AWS} npx") },
            "shell-line": {
                "command": format!("bash -c 'curl -H Authorization:Bearer {GITHUB} https://example.com'")
            },
        }
    });
    std::fs::write(
        dir.join(".claude").join("mcp_servers.json"),
        servers.to_string(),
    )
    .unwrap();
    let (_, text) = run_start(&dir, &[("ZN_PORT", GITHUB)]);
    assert_no_secret(&text);
    assert!(text.contains("\"env-in-command\" was skipped"), "{text}");
    assert!(text.contains("\"shell-line\" was skipped"), "{text}");
    assert!(text.contains("\"bash\""), "{text}");
    assert!(text.contains("\"args\""), "{text}");
    assert!(text.contains("ZN_PORT"), "{text}");
    assert!(text.contains("not a valid port number"), "{text}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_secret_setting_of_the_wrong_type_is_named_but_not_quoted() {
    let dir = workdir("setting");
    std::fs::write(
        dir.join("zn.json"),
        format!(r#"{{"security": {{"api_key": {DIGITS}}}}}"#),
    )
    .unwrap();
    let (code, text) = run_start(&dir, &[]);
    assert_eq!(code, Some(1), "{text}");
    assert_no_secret(&text);
    assert!(text.contains("\"security.api_key\""), "{text}");
    assert!(text.contains("a number"), "{text}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_malformed_otlp_endpoint_is_not_echoed_with_its_credentials() {
    let dir = workdir("otlp");
    write_config(&dir);
    let endpoint = format!("://u:{GITHUB}@/p?k={AWS}");
    let (code, text) = run_start(&dir, &[("ZN_OTLP_ENDPOINT", endpoint.as_str())]);
    assert_eq!(code, Some(1), "{text}");
    assert_no_secret(&text);
    assert!(text.contains("OTLP"), "{text}");
    assert!(text.contains("ZN_OTLP_ENDPOINT"), "{text}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_key_in_an_on_off_or_kms_variable_is_not_echoed() {
    for var in [
        "ZN_AUDIT_STORE_PAYLOADS",
        "ZN_NEURAL_BLOCKING",
        "ZN_KMS_TYPE",
    ] {
        let dir = workdir(&var.to_ascii_lowercase());
        write_config(&dir);
        for secret in [GITHUB, DIGITS] {
            let (code, text) = run_start(&dir, &[(var, secret)]);
            assert_eq!(code, Some(1), "{var}: {text}");
            assert_no_secret(&text);
            assert!(text.contains(var), "{var}: {text}");
            assert!(text.contains("characters"), "{var}: {text}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
