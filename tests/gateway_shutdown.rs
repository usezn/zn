//! Graceful shutdown of the real `zn start` binary (stdio mode).
//!
//! The test starts the gateway, queues a burst of requests on its stdin, sends it SIGTERM or SIGINT and
//! checks that every request came back with an answer (a forwarded frame or a JSON-RPC error, among them
//! the "shutting down" one) and that the process exited with code 0 within the drain time. Signals are Unix
//! only; on Windows the same path is driven by Ctrl+C, which a test cannot send to a child.
//!
//! Only fake values are used (`example.com`). Waits are polls with bounded timeouts, and the gateway child
//! is killed when its handle is dropped.
#![cfg(unix)]

use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

const STEP: Duration = Duration::from_secs(60);
/// The drain time is 10 s; the exit has to come inside it, with room for a slow machine.
const EXIT_WITHIN: Duration = Duration::from_secs(15);
const REQUESTS: u64 = 300;

struct Gateway {
    child: Child,
    stdin: Option<ChildStdin>,
    frames: Receiver<Value>,
    dir: PathBuf,
}

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

impl Gateway {
    fn start(name: &str) -> Gateway {
        let dir = std::env::temp_dir().join(format!("zn-shutdown-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let command = |arg: &str| {
            let mut cmd = Command::new(env!("CARGO_BIN_EXE_zn"));
            cmd.arg(arg)
                .current_dir(&dir)
                .env("ZN_FAST_BOOT", "1")
                .env("RUST_BACKTRACE", "0")
                .env("HOME", &dir)
                .env("USERPROFILE", &dir)
                .env_remove("ZN_API_KEY")
                .env_remove("ZN_JWT_SECRET")
                .env_remove("ZN_MCP_WS_TOKEN")
                .env_remove("ZN_DB_KEY")
                .env_remove("ZN_ENV");
            cmd
        };
        let status = command("init")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .expect("run zn init");
        assert!(status.success(), "zn init failed: {status:?}");

        let mut child = command("start")
            .env("ZN_PORT", free_port().to_string())
            .env("ZN_API_KEY", "shutdown-example-key-not-real-0001")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("start zn");
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().unwrap();
        let (tx, frames) = mpsc::channel::<Value>();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(frame) = serde_json::from_str::<Value>(line.trim()) {
                    if tx.send(frame).is_err() {
                        break;
                    }
                }
            }
        });
        let mut gateway = Gateway {
            child,
            stdin,
            frames,
            dir,
        };
        // Ready when it answers a first request.
        gateway.send(&json!({"jsonrpc": "2.0", "id": 0, "method": "ping"}));
        let first = gateway.frames.recv_timeout(STEP).expect("first answer");
        assert_eq!(first["id"], json!(0), "{first}");
        gateway
    }

    fn send(&mut self, frame: &Value) {
        let stdin = self.stdin.as_mut().expect("stdin open");
        writeln!(stdin, "{frame}").expect("write to zn stdin");
        stdin.flush().expect("flush zn stdin");
    }

    fn signal(&self, name: &str) {
        let status = Command::new("kill")
            .arg(format!("-{name}"))
            .arg(self.child.id().to_string())
            .status()
            .expect("run kill");
        assert!(status.success(), "kill -{name} failed");
    }

    /// Wait for the exit (stdin stays open, so only the signal can have ended it).
    fn wait_exit(&mut self) -> Option<i32> {
        let deadline = Instant::now() + EXIT_WITHIN;
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                return status.code();
            }
            assert!(
                Instant::now() < deadline,
                "zn did not exit within {EXIT_WITHIN:?} of the signal"
            );
            thread::sleep(Duration::from_millis(50));
        }
    }
}

impl Drop for Gateway {
    fn drop(&mut self) {
        self.stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn run(signal: &str) {
    let mut gw = Gateway::start(&signal.to_lowercase());
    for id in 1..=REQUESTS {
        gw.send(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": {"name": "get_weather", "arguments": {"city": format!("Madrid-{id}")}}
        }));
    }
    // A notification has no id and gets no answer, shutdown or not.
    gw.send(&json!({"jsonrpc": "2.0", "method": "notifications/example"}));
    gw.signal(signal);
    let code = gw.wait_exit();
    assert_eq!(code, Some(0), "exit code after SIG{signal}");

    // The reader thread ends with the pipe; everything the gateway wrote is in the channel.
    let mut answered = std::collections::BTreeMap::<u64, Value>::new();
    while let Ok(frame) = gw.frames.recv_timeout(Duration::from_secs(2)) {
        if let Some(id) = frame["id"].as_u64() {
            assert!(
                answered.insert(id, frame.clone()).is_none(),
                "request {id} was answered twice"
            );
        }
    }
    let mut refused = 0;
    for id in 1..=REQUESTS {
        let frame = answered
            .get(&id)
            .unwrap_or_else(|| panic!("request {id} got no answer after SIG{signal}"));
        if frame.get("error").is_some() {
            let code = frame["error"]["code"].as_i64().unwrap_or_default();
            if code == -32005 {
                refused += 1;
                let message = frame["error"]["message"].as_str().unwrap_or_default();
                assert!(message.contains("shutting down"), "{frame}");
            }
        }
    }
    eprintln!("SIG{signal}: {REQUESTS} requests, {refused} refused as shutting down");
}

#[test]
fn sigterm_answers_or_refuses_every_request_and_exits_zero() {
    run("TERM");
}

#[test]
fn sigint_answers_or_refuses_every_request_and_exits_zero() {
    run("INT");
}
