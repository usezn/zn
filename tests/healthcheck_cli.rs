//! `zn healthcheck` as the container runs it: the real binary, the address taken from the
//! configuration or ZN_PORT, exit code 0 or 1, and the API key never read or sent.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::process::{Command, Stdio};

fn healthcheck(port: u16, extra_env: &[(&str, &str)]) -> std::process::Output {
    let dir = std::env::temp_dir().join(format!("zn-hc-{}-{}", std::process::id(), port));
    std::fs::create_dir_all(&dir).unwrap();
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_zn"));
    cmd.arg("healthcheck")
        .current_dir(&dir)
        .env("ZN_PORT", port.to_string())
        .env("RUST_BACKTRACE", "0")
        .stdin(Stdio::null());
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    cmd.output().expect("run zn healthcheck")
}

#[test]
fn exits_0_against_a_running_server_and_sends_no_key() {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    let server = std::thread::spawn(move || {
        let (mut s, _) = l.accept().unwrap();
        let mut buf = [0u8; 2048];
        let n = s.read(&mut buf).unwrap_or(0);
        let _ = s.write_all(b"HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\n\r\n");
        String::from_utf8_lossy(&buf[..n]).to_lowercase()
    });
    let key = "zn-test-key-must-not-leak-0123456789";
    let out = healthcheck(port, &[("ZN_API_KEY", key)]);
    assert_eq!(out.status.code(), Some(0));
    let sent = server.join().unwrap();
    assert!(sent.starts_with("get /api/v1/health http/1.1"), "{sent}");
    assert!(!sent.contains(key) && !sent.contains("x-api-key") && !sent.contains("authorization"));
    let shown = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(!shown.contains(key), "the key reached the output");
}

#[test]
fn exits_1_when_nothing_listens() {
    let port = {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let key = "zn-test-key-must-not-leak-0123456789";
    let out = healthcheck(port, &[("ZN_API_KEY", key)]);
    assert_eq!(out.status.code(), Some(1));
    let shown = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(!shown.contains(key));
}
