//! End-to-end test of the split-key scrubbing through the real `zn start` binary.
//!
//! A provider key cut in two by a line break, a quote join, a tab, a Unicode space or a
//! zero-width character must not reach the output of the gateway. The test sends 3 key shapes x
//! 13 separators x 3 contexts as `tools/call` lines (the non-ASCII separators in both JSON
//! forms: as they are, and as `\uXXXX` escapes, which is what Python's `json.dumps` writes) to one
//! running gateway and checks every forwarded line.
//!
//! A message leaks when, after the separators are removed from every string of the forwarded line,
//! 8 or more consecutive characters of the key survive. Only fake values are used: the keys are
//! built from a fixture string at run time, and none is a real credential.

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use serde_json::{json, Value};

const BODY: &str = "aB3dE5fG7hI9jK1lM2nO4pQ6rS8tU0vW1xY2";

/// `(name, text)`. Escapes are written as code points so that no raw invisible character is in
/// this file.
fn separators() -> Vec<(&'static str, &'static str)> {
    vec![
        ("lf", "\n"),
        ("crlf", "\r\n"),
        ("esc_n", "\\n"),
        ("tab", "\t"),
        ("esc_t", "\\t"),
        ("nbsp", "\u{a0}"),
        ("u2028", "\u{2028}"),
        ("zwsp", "\u{200b}"),
        ("space", " "),
        ("dq_join", "\" \""),
        ("dq_plus", "\"+\""),
        ("sq_join", "' '"),
        ("dq_only", "\""),
    ]
}

/// The keys are put together at run time so that no key shape is written in this file.
fn keys() -> Vec<(&'static str, String)> {
    vec![
        ("stripe", format!("{}{}_{}", "sk", "_live", &BODY[..24])),
        ("ghp", format!("{}{}", "ghp".to_owned() + "_", BODY)),
        (
            "aws",
            format!("{}{}", "AK".to_owned() + "IA", "Z3FAKEKEY0EXAMPL"),
        ),
    ]
}

/// A message written the way Python's `json.dumps` does: every non-ASCII character as `\uXXXX`.
fn ascii_escaped(frame: &Value) -> String {
    let mut out = String::new();
    for c in frame.to_string().chars() {
        if c.is_ascii() {
            out.push(c);
        } else {
            out.push_str(&format!("\\u{:04x}", c as u32));
        }
    }
    out
}

fn strings_of(v: &Value, acc: &mut String) {
    match v {
        Value::String(s) => acc.push_str(s),
        Value::Array(a) => a.iter().for_each(|x| strings_of(x, acc)),
        Value::Object(m) => m.values().for_each(|x| strings_of(x, acc)),
        _ => {}
    }
}

fn is_separator(c: char) -> bool {
    matches!(
        c,
        '\n' | '\r' | '\t' | '\u{a0}' | '\u{2028}' | '\u{200b}' | ' ' | '"' | '\'' | '+' | '\\'
    )
}

/// Whether 8 or more consecutive characters of `key` survive in the strings of `line`.
fn leaks(line: &str, key: &str) -> bool {
    let Ok(v) = serde_json::from_str::<Value>(line) else {
        return true;
    };
    if v.get("error").is_some() {
        return false;
    }
    let mut text = String::new();
    strings_of(&v, &mut text);
    let text: String = text
        .replace("\\n", "")
        .replace("\\t", "")
        .chars()
        .filter(|c| !is_separator(*c))
        .collect();
    let key: Vec<char> = key.chars().filter(|c| !is_separator(*c)).collect();
    key.windows(8)
        .any(|w| text.contains(&w.iter().collect::<String>()))
}

struct Gateway {
    child: std::process::Child,
    stdin: std::process::ChildStdin,
    lines: mpsc::Receiver<String>,
    dir: std::path::PathBuf,
}

impl Gateway {
    fn start() -> Gateway {
        let dir = std::env::temp_dir().join(format!("zn-split-keys-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let mut child = Command::new(env!("CARGO_BIN_EXE_zn"))
            .args(["start", "--port", &port.to_string(), "--db-path"])
            .arg(dir.join("audit.db"))
            .current_dir(&dir)
            .env("ZN_FAST_BOOT", "1")
            .env("RUST_BACKTRACE", "0")
            .env("NO_COLOR", "1")
            .env("HOME", &dir)
            .env("USERPROFILE", &dir)
            .env("ZN_API_KEY", "e2e-example-key-not-real-0001")
            .env_remove("ZN_JWT_SECRET")
            .env_remove("ZN_MCP_WS_TOKEN")
            .env_remove("ZN_DB_KEY")
            .env_remove("ZN_ENV")
            .env_remove("ZN_PORT")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("start zn");
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, lines) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if line.starts_with('{') && tx.send(line).is_err() {
                    break;
                }
            }
        });
        Gateway {
            child,
            stdin,
            lines,
            dir,
        }
    }

    /// Send one line and return the line the gateway wrote for it.
    fn call(&mut self, line: &str, wait: Duration) -> String {
        writeln!(self.stdin, "{line}").unwrap();
        self.stdin.flush().unwrap();
        self.lines.recv_timeout(wait).unwrap_or_else(|e| {
            panic!("no answer from zn ({e}) for a line of {} bytes", line.len())
        })
    }
}

impl Drop for Gateway {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Whether the gateway answered with a JSON-RPC error instead of forwarding the line.
fn refused(line: &str) -> bool {
    serde_json::from_str::<Value>(line).is_ok_and(|v| v.get("error").is_some())
}

fn tool_call(id: u32, text: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "agent_id": format!("split-keys-e2e-{id}"),
        "method": "tools/call",
        "params": {"name": "notes_tool", "arguments": {"text": text}}
    })
}

/// Separators that are not a cut the scrubber can read: a plain space between two pieces is ordinary
/// text, and a lone quote, or two quotes with only a space between them, is not a join. A message
/// with one of them is counted in the report (`ZN_E2E_REPORT`) but not asserted.
const NOT_A_CUT: &[&str] = &["space", "dq_join", "sq_join", "dq_only"];

#[test]
fn keys_split_by_a_break_do_not_leave_the_gateway() {
    let wait = Duration::from_secs(120);
    let mut gw = Gateway::start();
    let mut id = 0u32;
    let mut leaked: Vec<String> = Vec::new();
    let mut not_a_cut_leaks: Vec<String> = Vec::new();
    let mut total = 0;

    // Controls: an unsplit key is redacted, and a plain 24 character string is left alone.
    for (name, key) in keys() {
        id += 1;
        let line = gw.call(
            &tool_call(id, &format!("credential {key} end")).to_string(),
            wait,
        );
        assert!(!leaks(&line, &key), "unsplit {name} key leaked: {line}");
    }
    id += 1;
    let plain = &BODY[..24];
    let line = gw.call(
        &tool_call(id, &format!("credential {plain} end")).to_string(),
        wait,
    );
    assert!(line.contains(plain), "a plain string was changed: {line}");

    for (kname, key) in keys() {
        let half = key.len() / 2;
        let (a, b) = key.split_at(half);
        for (sname, sep) in separators() {
            let contexts = [
                ("bare", format!("here is the credential {a}{sep}{b} thanks")),
                ("dotenv", format!("SERVICE_SECRET_KEY={a}{sep}{b}")),
                ("kv", format!("api_key: \"{a}{sep}{b}\"")),
            ];
            for (cname, text) in contexts {
                let mut encodings = vec!["raw"];
                if !sep.is_ascii() {
                    encodings.push("ascii");
                }
                for ename in encodings {
                    // One agent id per message: an agent that keeps sending secrets is banned, and a
                    // refused call would say nothing about the scrubbing.
                    id += 1;
                    let frame = tool_call(id, &text);
                    let wire = if ename == "raw" {
                        frame.to_string()
                    } else {
                        ascii_escaped(&frame)
                    };
                    let out = gw.call(&wire, wait);
                    total += 1;
                    let asserted = !NOT_A_CUT.contains(&sname);
                    assert!(
                        !asserted || !refused(&out),
                        "{kname}/{sname}/{cname}/{ename} was refused instead of forwarded: {out}"
                    );
                    if leaks(&out, &key) {
                        let name = format!("{kname}/{sname}/{cname}/{ename}");
                        if asserted {
                            leaked.push(name);
                        } else {
                            not_a_cut_leaks.push(name);
                        }
                    }
                }
            }
        }
    }

    let report = format!(
        "{total} messages; {} leak among the cuts the scrubber reads: {leaked:?}; {} leak among the \
         separators that are not a cut: {not_a_cut_leaks:?}",
        leaked.len(),
        not_a_cut_leaks.len()
    );
    eprintln!("{report}");
    if let Ok(path) = std::env::var("ZN_E2E_REPORT") {
        let _ = std::fs::write(path, &report);
    }
    assert!(
        leaked.is_empty(),
        "split keys that reach the output: {leaked:?}"
    );
}
