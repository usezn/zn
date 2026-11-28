//! Graceful shutdown of `zn start`.
//!
//! `install` listens for SIGTERM and SIGINT (Ctrl+C and Ctrl+Break on Windows). The first signal starts a
//! drain of at most `DRAIN_TIMEOUT`: the gateway stops accepting new work, finishes the request it is
//! answering, refuses the requests that are still queued with a JSON-RPC error that says the gateway is
//! shutting down, closes HTTP connections and WebSocket sessions, flushes the audit database and exits with
//! code 0. A second signal during the drain exits at once with code 1.

use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::sync::watch;

/// How long a drain may take before the gateway exits anyway.
pub const DRAIN_TIMEOUT: Duration = Duration::from_secs(10);
/// While draining stdin, how long it may stay silent before the gateway stops reading.
pub const STDIN_IDLE: Duration = Duration::from_millis(300);
/// JSON-RPC error code of a request refused because the gateway is shutting down.
pub const SHUTDOWN_ERROR_CODE: i64 = -32005;
/// Message of that error.
pub const SHUTDOWN_MESSAGE: &str = "The gateway is shutting down and is not accepting new requests. Send the request again once it has restarted.";

static SENDER: OnceLock<watch::Sender<bool>> = OnceLock::new();
static STARTED: OnceLock<Instant> = OnceLock::new();

fn sender() -> &'static watch::Sender<bool> {
    SENDER.get_or_init(|| watch::channel(false).0)
}

/// A receiver that sees the shutdown flag change.
pub fn subscribe() -> watch::Receiver<bool> {
    sender().subscribe()
}

/// Whether a shutdown has started.
pub fn is_initiated() -> bool {
    *sender().borrow()
}

/// Start the shutdown. The drain deadline counts from the first call.
pub fn trigger() {
    let _ = STARTED.set(Instant::now());
    sender().send_replace(true);
}

/// When the drain ends (`None` before a shutdown starts).
pub fn deadline() -> Option<Instant> {
    STARTED.get().map(|t| *t + DRAIN_TIMEOUT)
}

/// Resolve once a shutdown has started.
pub async fn initiated(rx: &mut watch::Receiver<bool>) {
    let _ = rx.wait_for(|v| *v).await;
}

/// Resolve when the drain time is used up (never before a shutdown starts).
pub async fn drain_expired(rx: &mut watch::Receiver<bool>) {
    initiated(rx).await;
    if let Some(d) = deadline() {
        tokio::time::sleep_until(tokio::time::Instant::from_std(d)).await;
    }
}

/// The JSON-RPC error line for a request refused during shutdown.
pub fn error_response(id: Option<serde_json::Value>) -> String {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": id.unwrap_or(serde_json::Value::Null),
        "error": {"code": SHUTDOWN_ERROR_CODE, "message": SHUTDOWN_MESSAGE}
    })
    .to_string()
}

/// The id of a request line, and whether it is a request at all: a message without an id is a notification
/// and gets no answer. A line that is not JSON gets the error with a null id.
pub fn request_id(line: &str) -> (Option<serde_json::Value>, bool) {
    match serde_json::from_str::<serde_json::Value>(line) {
        Ok(v) if v.is_object() => match v.get("id") {
            Some(id) if !id.is_null() => (Some(id.clone()), true),
            _ => (None, false),
        },
        _ => (None, true),
    }
}

/// Answer for a line read while the gateway shuts down: the shutdown error, or nothing for a notification.
pub fn refusal_for(line: &str) -> Option<String> {
    let (id, answer) = request_id(line);
    answer.then(|| error_response(id))
}

/// Wait for the first termination signal and start the shutdown; a second one exits at once.
/// Must be called inside the runtime, before the gateway reads its first request.
pub fn install() -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut term = signal(SignalKind::terminate())?;
        let mut int = signal(SignalKind::interrupt())?;
        tokio::spawn(async move {
            tokio::select! { _ = term.recv() => {}, _ = int.recv() => {} }
            trigger();
            tokio::select! { _ = term.recv() => {}, _ = int.recv() => {} }
            eprintln!("Second signal: exiting without waiting for the drain.");
            std::process::exit(1);
        });
    }
    #[cfg(windows)]
    {
        let mut c = tokio::signal::windows::ctrl_c()?;
        let mut b = tokio::signal::windows::ctrl_break()?;
        tokio::spawn(async move {
            tokio::select! { _ = c.recv() => {}, _ = b.recv() => {} }
            trigger();
            tokio::select! { _ = c.recv() => {}, _ = b.recv() => {} }
            eprintln!("Second signal: exiting without waiting for the drain.");
            std::process::exit(1);
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_request_gets_the_shutdown_error_with_its_id() {
        let line = refusal_for(r#"{"jsonrpc":"2.0","id":"abc","method":"tools/call"}"#).unwrap();
        let v: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(v["id"], json!("abc"));
        assert_eq!(v["error"]["code"], json!(SHUTDOWN_ERROR_CODE));
        assert!(v["error"]["message"]
            .as_str()
            .unwrap()
            .contains("shutting down"));
    }

    #[test]
    fn a_notification_gets_no_answer_and_garbage_gets_a_null_id() {
        assert!(refusal_for(r#"{"jsonrpc":"2.0","method":"notifications/x"}"#).is_none());
        let line = refusal_for("not json").unwrap();
        let v: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert!(v["id"].is_null());
    }
}
