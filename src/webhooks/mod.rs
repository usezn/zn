//! Webhook Alerts Module
//!
//! Sends real-time alerts to external services when security events occur.
//! Supports Slack, Discord, and generic webhook endpoints.

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::sync::mpsc;
use tracing::{error, info, warn};

/// A URL as it is safe to print: scheme and host only. A webhook URL is a
/// secret (the path or query usually holds the token), and user info before
/// the host can hold a password. The URL is parsed with the same parser the
/// HTTP client uses, so what is printed as the host is the host that
/// receives the request (a backslash ends the authority just like a slash).
/// Anything that does not parse as a URL with a host prints as `<redacted>`.
pub fn redact_url(url: &str) -> String {
    let trimmed = url.trim();
    let Some((_, after_scheme)) = trimmed.split_once("://") else {
        return "<redacted>".to_string();
    };
    // No host before the first separator: the parser would take the next
    // path segment as the host, so print nothing rather than that segment.
    if after_scheme.starts_with(['/', '\\']) {
        return "<redacted>".to_string();
    }
    let Ok(parsed) = reqwest::Url::parse(trimmed) else {
        return "<redacted>".to_string();
    };
    let Some(host) = parsed.host_str().filter(|h| !h.is_empty()) else {
        return "<redacted>".to_string();
    };
    let authority = match parsed.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    };
    let has_rest = parsed.path() != "/"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || trimmed.ends_with(['/', '\\']);
    if has_rest {
        format!("{}://{authority}/<redacted>", parsed.scheme())
    } else {
        format!("{}://{authority}", parsed.scheme())
    }
}

/// `text` with the configured URL, written as is, replaced by its redacted
/// form. Used only for the error text of a failed send, which the HTTP client
/// already strips of the URL (`reqwest::Error::without_url`).
fn mask_url(text: &str, url: &str) -> String {
    if url.is_empty() {
        return text.to_string();
    }
    text.replace(url, &redact_url(url))
}

/// Text of a log line about a failed send. The error text has any copy of the
/// request URL removed (see `reqwest::Error::without_url`) and, as a second
/// guard, any remaining occurrence of the configured URL replaced by its
/// redacted form.
fn send_failure_message(url: &str, err: &dyn std::fmt::Display) -> String {
    let text = mask_url(&err.to_string(), url);
    format!("Failed to send webhook to {}: {}", redact_url(url), text)
}

/// Text of the log line for a delivered webhook.
fn send_success_message(url: &str) -> String {
    format!("Webhook sent successfully to {}", redact_url(url))
}

/// Most bytes read from the network from the reply of a failing webhook.
const LOG_BODY_READ_LIMIT: usize = 64 * 1024;

/// What is logged about the reply of a failing webhook: only how many bytes
/// were read, at most `LOG_BODY_READ_LIMIT`. Nothing derived from the content
/// is kept, not even a digest: the reply comes from a remote server and can
/// echo a configured secret in a predictable body, so a fingerprint of it
/// would let a log reader guess the secret.
struct BodySummary {
    len: usize,
    capped: bool,
}

impl BodySummary {
    fn new() -> Self {
        Self {
            len: 0,
            capped: false,
        }
    }

    /// Counts a chunk; returns true once the read limit is reached.
    fn update(&mut self, chunk: &[u8]) -> bool {
        let take = LOG_BODY_READ_LIMIT
            .saturating_sub(self.len)
            .min(chunk.len());
        self.len += take;
        if self.len >= LOG_BODY_READ_LIMIT {
            self.capped = true;
        }
        self.capped
    }

    /// `N bytes` (`at least N bytes` when the read stopped at the limit).
    fn describe(self) -> String {
        let at_least = if self.capped { "at least " } else { "" };
        format!("{at_least}{} bytes", self.len)
    }
}

/// Reads at most `LOG_BODY_READ_LIMIT` bytes of the reply and summarises them.
async fn summarize_body(mut response: reqwest::Response) -> String {
    let mut summary = BodySummary::new();
    while let Ok(Some(chunk)) = response.chunk().await {
        if summary.update(&chunk) {
            break;
        }
    }
    summary.describe()
}

/// Text of the log line for a webhook answered with a non-success status: the
/// host, the status and the summary of the reply, never its text.
fn non_success_message(url: &str, status: impl std::fmt::Display, reply: &str) -> String {
    format!(
        "Webhook to {} returned status {} (reply: {})",
        redact_url(url),
        status,
        reply
    )
}

/// Webhook configuration
#[derive(Clone, Deserialize, Serialize)]
pub struct WebhookConfig {
    /// Webhook URL to send alerts to
    pub url: String,
    /// Type of webhook (slack, discord, generic)
    #[serde(default = "default_webhook_type")]
    pub webhook_type: WebhookType,
    /// Only send alerts for these event types (empty = all)
    #[serde(default)]
    pub event_filter: Vec<String>,
    /// Only send alerts for these statuses (e.g., ["DENIED"])
    #[serde(default)]
    pub status_filter: Vec<String>,
    /// Whether this webhook is enabled
    #[serde(default = "default_true")]
    pub enabled: bool,
}

/// Debug output keeps the scheme and host of the URL and hides the rest, so a
/// `{:?}` of the configuration never prints the webhook token.
impl std::fmt::Debug for WebhookConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WebhookConfig")
            .field("url", &redact_url(&self.url))
            .field("webhook_type", &self.webhook_type)
            .field("event_filter", &self.event_filter)
            .field("status_filter", &self.status_filter)
            .field("enabled", &self.enabled)
            .finish()
    }
}

fn default_webhook_type() -> WebhookType {
    WebhookType::Generic
}

fn default_true() -> bool {
    true
}

/// Type of webhook endpoint
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum WebhookType {
    Slack,
    Discord,
    Generic,
}

/// Alert payload to send via webhook
#[derive(Debug, Clone, Serialize)]
pub struct AlertPayload {
    pub event: String,
    pub tool_name: String,
    pub status: String,
    pub timestamp: String,
    pub policy_match: Option<String>,
    pub details: Option<String>,
}

/// Webhook manager for sending alerts
pub struct WebhookManager {
    configs: Vec<WebhookConfig>,
    client: reqwest::Client,
    tx: mpsc::Sender<AlertPayload>,
}

impl WebhookManager {
    /// Create a new webhook manager
    pub fn new(configs: Vec<WebhookConfig>) -> (Self, mpsc::Receiver<AlertPayload>) {
        let (tx, rx) = mpsc::channel(100);
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        let enabled_count = configs.iter().filter(|c| c.enabled).count();
        info!(
            "Webhook manager initialized with {} enabled webhooks",
            enabled_count
        );

        (
            Self {
                configs,
                client,
                tx,
            },
            rx,
        )
    }

    /// Get a sender handle for queueing alerts
    pub fn sender(&self) -> mpsc::Sender<AlertPayload> {
        self.tx.clone()
    }

    /// Start the webhook dispatcher loop
    pub async fn run(self, mut rx: mpsc::Receiver<AlertPayload>) {
        info!("Starting webhook dispatcher");

        while let Some(alert) = rx.recv().await {
            for config in &self.configs {
                if !config.enabled {
                    continue;
                }

                // Check filters
                if !config.event_filter.is_empty() && !config.event_filter.contains(&alert.event) {
                    continue;
                }

                if !config.status_filter.is_empty() && !config.status_filter.contains(&alert.status)
                {
                    continue;
                }

                // Send webhook
                if let Err(e) = self.send_webhook(config, &alert).await {
                    error!("{}", send_failure_message(&config.url, &e));
                }
            }
        }
    }

    /// Send a webhook to a specific endpoint
    async fn send_webhook(
        &self,
        config: &WebhookConfig,
        alert: &AlertPayload,
    ) -> anyhow::Result<()> {
        let body = match config.webhook_type {
            WebhookType::Slack => self.format_slack(alert),
            WebhookType::Discord => self.format_discord(alert),
            WebhookType::Generic => serde_json::to_value(alert)?,
        };

        let response = self
            .client
            .post(&config.url)
            .json(&body)
            .send()
            .await
            .map_err(reqwest::Error::without_url)?;

        if response.status().is_success() {
            info!("{}", send_success_message(&config.url));
        } else {
            let status = response.status();
            let reply = summarize_body(response).await;
            warn!("{}", non_success_message(&config.url, status, &reply));
        }

        Ok(())
    }

    /// Format alert for Slack webhook
    fn format_slack(&self, alert: &AlertPayload) -> serde_json::Value {
        let color = if alert.status == "DENIED" {
            "danger"
        } else {
            "good"
        };
        let icon = if alert.status == "DENIED" {
            ":no_entry:"
        } else {
            ":white_check_mark:"
        };

        serde_json::json!({
            "attachments": [{
                "color": color,
                "title": format!("{} zn Security Alert", icon),
                "fields": [
                    { "title": "Event", "value": &alert.event, "short": true },
                    { "title": "Status", "value": &alert.status, "short": true },
                    { "title": "Tool", "value": &alert.tool_name, "short": true },
                    { "title": "Policy", "value": alert.policy_match.as_deref().unwrap_or("N/A"), "short": true },
                ],
                "footer": "zn Security Proxy",
                "ts": chrono::Utc::now().timestamp()
            }]
        })
    }

    /// Format alert for Discord webhook
    fn format_discord(&self, alert: &AlertPayload) -> serde_json::Value {
        let color = if alert.status == "DENIED" {
            0xFF0000
        } else {
            0x00FF00
        };
        let icon = if alert.status == "DENIED" {
            ":no_entry:"
        } else {
            ":white_check_mark:"
        };

        serde_json::json!({
            "embeds": [{
                "title": format!("{} zn Security Alert", icon),
                "color": color,
                "fields": [
                    { "name": "Event", "value": &alert.event, "inline": true },
                    { "name": "Status", "value": &alert.status, "inline": true },
                    { "name": "Tool", "value": &alert.tool_name, "inline": true },
                    { "name": "Policy", "value": alert.policy_match.as_deref().unwrap_or("N/A"), "inline": true },
                ],
                "footer": { "text": "zn Security Proxy" },
                "timestamp": &alert.timestamp
            }]
        })
    }
}

/// True while the queue is full and a warning for this burst has been logged.
static QUEUE_FULL_LOGGED: AtomicBool = AtomicBool::new(false);

/// Queue an alert without waiting and without spawning a task. When the queue
/// is full (a slow or down webhook) the alert is dropped and counted in
/// `zn_webhook_alerts_dropped_total`; one warning is logged per burst of drops
/// and it never contains the alert. Returns `true` when the alert was queued.
pub fn send_alert(tx: &mpsc::Sender<AlertPayload>, alert: AlertPayload) -> bool {
    match tx.try_send(alert) {
        Ok(()) => {
            QUEUE_FULL_LOGGED.store(false, Ordering::Relaxed);
            true
        }
        Err(mpsc::error::TrySendError::Full(_)) => {
            crate::metrics::record_webhook_alert_dropped();
            if !QUEUE_FULL_LOGGED.swap(true, Ordering::Relaxed) {
                warn!(
                    "Webhook alert queue is full: dropping alerts until it drains (see zn_webhook_alerts_dropped_total)"
                );
            }
            false
        }
        Err(mpsc::error::TrySendError::Closed(_)) => {
            warn!("Failed to queue webhook alert - dispatcher stopped");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webhook_debug_hides_the_path_and_the_query() {
        let url = "https://hooks.example.com/services/T0000/B0000/fake-webhook-token?key=fake-query-secret";
        let c = cfg(url, WebhookType::Slack);
        let out = format!("{:?} {:#?}", c, c);
        assert!(!out.contains("fake-webhook-token"), "{out}");
        assert!(!out.contains("fake-query-secret"), "{out}");
        assert!(!out.contains("T0000"), "{out}");
        assert!(
            out.contains("https://hooks.example.com/<redacted>"),
            "{out}"
        );
    }

    #[test]
    fn redact_url_keeps_scheme_and_host_only() {
        assert_eq!(redact_url("https://example.com"), "https://example.com");
        assert_eq!(
            redact_url("https://example.com/"),
            "https://example.com/<redacted>"
        );
        assert_eq!(
            redact_url("https://user:fake-pass@example.com:8443/a/b?c=d#e"),
            "https://example.com:8443/<redacted>"
        );
        assert_eq!(
            redact_url("https://example.com?token=fake"),
            "https://example.com/<redacted>"
        );
        assert_eq!(redact_url("fake-token-without-scheme"), "<redacted>");
        assert_eq!(redact_url(""), "<redacted>");
        assert_eq!(redact_url("https:///path-only"), "<redacted>");
    }

    #[test]
    fn redact_url_follows_the_client_parser_for_backslashes() {
        assert_eq!(
            redact_url("https://hooks.example.com\\@fake-token/path"),
            "https://hooks.example.com/<redacted>"
        );
        assert_eq!(
            redact_url("https://hooks.example.com\\fake-token"),
            "https://hooks.example.com/<redacted>"
        );
        assert_eq!(redact_url("https://\\fake-token/x"), "<redacted>");
        assert_eq!(
            redact_url("https://[::1]:8080/fake-token"),
            "https://[::1]:8080/<redacted>"
        );
    }

    #[test]
    fn dispatcher_log_messages_do_not_expose_url_secrets() {
        let url = "https://hooks.example.com/services/fake-webhook-token?key=fake-query-secret";
        let err = "error sending request for url (https://hooks.example.com/services/fake-webhook-token?key=fake-query-secret): connection refused";
        let msgs = [
            send_failure_message(url, &err),
            send_success_message(url),
            non_success_message(url, 500, "4 bytes"),
        ];
        for m in &msgs {
            assert!(
                !m.contains("fake-webhook-token"),
                "a log line exposes URL data"
            );
            assert!(
                !m.contains("fake-query-secret"),
                "a log line exposes URL data"
            );
            assert!(
                m.contains("hooks.example.com"),
                "the log line lost its host"
            );
        }
    }

    #[test]
    fn reqwest_errors_carry_no_url_once_stripped() {
        let url = "http://user:fake-pass@127.0.0.1:1/fake-webhook-token?key=fake-query-secret";
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let err = rt
            .block_on(reqwest::Client::new().post(url).send())
            .unwrap_err()
            .without_url();
        let m = send_failure_message(url, &err);
        assert!(
            !m.contains("fake-webhook-token"),
            "a log line exposes URL data"
        );
        assert!(
            !m.contains("fake-query-secret"),
            "a log line exposes URL data"
        );
        assert!(!m.contains("fake-pass"), "a log line exposes URL data");
    }

    #[test]
    fn test_webhook_config_defaults() {
        let json = r#"{"url": "https://example.com/webhook"}"#;
        let config: WebhookConfig = serde_json::from_str(json).unwrap();

        assert_eq!(config.webhook_type, WebhookType::Generic);
        assert!(config.enabled);
        assert!(config.event_filter.is_empty());
    }

    #[test]
    fn test_alert_payload_serialization() {
        let alert = AlertPayload {
            event: "TOOL_CALL".to_string(),
            tool_name: "dangerous_tool".to_string(),
            status: "DENIED".to_string(),
            timestamp: "2024-01-15T10:00:00Z".to_string(),
            policy_match: Some("default_security".to_string()),
            details: None,
        };

        let json = serde_json::to_string(&alert).unwrap();
        assert!(json.contains("DENIED"));
        assert!(json.contains("dangerous_tool"));
    }

    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn alert(status: &str) -> AlertPayload {
        AlertPayload {
            event: "TOOL_CALL".to_string(),
            tool_name: "fake_tool".to_string(),
            status: status.to_string(),
            timestamp: "2024-01-15T10:00:00Z".to_string(),
            policy_match: Some("fake_policy".to_string()),
            details: None,
        }
    }

    fn cfg(url: &str, kind: WebhookType) -> WebhookConfig {
        WebhookConfig {
            url: url.to_string(),
            webhook_type: kind,
            event_filter: vec![],
            status_filter: vec![],
            enabled: true,
        }
    }

    /// Minimal local HTTP server: answers every request with `status_line`
    /// and records each request body.
    async fn spawn_server(status_line: &'static str) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/hook", listener.local_addr().unwrap());
        let bodies = Arc::new(Mutex::new(Vec::new()));
        let seen = bodies.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    return;
                };
                let seen = seen.clone();
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 4096];
                    loop {
                        let n = sock.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                        let text = String::from_utf8_lossy(&buf).to_string();
                        if let Some(idx) = text.find("\r\n\r\n") {
                            let len = text[..idx]
                                .lines()
                                .find_map(|l| {
                                    let l = l.to_ascii_lowercase();
                                    l.strip_prefix("content-length:")
                                        .and_then(|v| v.trim().parse::<usize>().ok())
                                })
                                .unwrap_or(0);
                            if text.len() >= idx + 4 + len {
                                seen.lock()
                                    .unwrap()
                                    .push(text[idx + 4..idx + 4 + len].to_string());
                                break;
                            }
                        }
                    }
                    let resp = format!(
                        "{status_line}\r\ncontent-length: 4\r\nconnection: close\r\n\r\nnope"
                    );
                    let _ = sock.write_all(resp.as_bytes()).await;
                    let _ = sock.shutdown().await;
                });
            }
        });
        (url, bodies)
    }

    async fn wait_for(bodies: &Arc<Mutex<Vec<String>>>, n: usize) {
        for _ in 0..200 {
            if bodies.lock().unwrap().len() >= n {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        panic!(
            "expected {n} requests, got {}",
            bodies.lock().unwrap().len()
        );
    }

    #[test]
    fn test_format_slack_denied_and_allowed() {
        let (mgr, _rx) = WebhookManager::new(vec![]);
        let denied = mgr.format_slack(&alert("DENIED"));
        let att = &denied["attachments"][0];
        assert_eq!(att["color"], "danger");
        assert!(att["title"].as_str().unwrap().contains(":no_entry:"));
        assert_eq!(att["fields"][2]["value"], "fake_tool");
        assert_eq!(att["fields"][3]["value"], "fake_policy");
        assert!(att["ts"].as_i64().unwrap() > 0);

        let mut ok = alert("ALLOWED");
        ok.policy_match = None;
        let allowed = mgr.format_slack(&ok);
        assert_eq!(allowed["attachments"][0]["color"], "good");
        assert_eq!(allowed["attachments"][0]["fields"][3]["value"], "N/A");
    }

    #[test]
    fn test_format_discord_denied_and_allowed() {
        let (mgr, _rx) = WebhookManager::new(vec![]);
        let denied = mgr.format_discord(&alert("DENIED"));
        let embed = &denied["embeds"][0];
        assert_eq!(embed["color"], 0xFF0000);
        assert!(embed["title"].as_str().unwrap().contains(":no_entry:"));
        assert_eq!(embed["timestamp"], "2024-01-15T10:00:00Z");
        assert_eq!(embed["fields"][0]["value"], "TOOL_CALL");

        let mut ok = alert("ALLOWED");
        ok.policy_match = None;
        let allowed = mgr.format_discord(&ok);
        assert_eq!(allowed["embeds"][0]["color"], 0x00FF00);
        assert_eq!(allowed["embeds"][0]["fields"][3]["value"], "N/A");
    }

    #[test]
    fn test_manager_counts_and_sender() {
        let mut disabled = cfg("http://127.0.0.1:1/x", WebhookType::Generic);
        disabled.enabled = false;
        let (mgr, mut rx) = WebhookManager::new(vec![
            cfg("http://127.0.0.1:1/y", WebhookType::Slack),
            disabled,
        ]);
        mgr.sender().try_send(alert("DENIED")).unwrap();
        assert_eq!(rx.try_recv().unwrap().tool_name, "fake_tool");
    }

    #[tokio::test]
    async fn test_send_webhook_generic_success() {
        let (url, bodies) = spawn_server("HTTP/1.1 200 OK").await;
        let config = cfg(&url, WebhookType::Generic);
        let (mgr, _rx) = WebhookManager::new(vec![config.clone()]);
        mgr.send_webhook(&config, &alert("DENIED")).await.unwrap();
        let body: serde_json::Value = serde_json::from_str(&bodies.lock().unwrap()[0]).unwrap();
        assert_eq!(body["tool_name"], "fake_tool");
        assert_eq!(body["status"], "DENIED");
    }

    #[tokio::test]
    async fn test_send_webhook_slack_and_discord_bodies() {
        let (url, bodies) = spawn_server("HTTP/1.1 200 OK").await;
        let slack = cfg(&url, WebhookType::Slack);
        let discord = cfg(&url, WebhookType::Discord);
        let (mgr, _rx) = WebhookManager::new(vec![]);
        mgr.send_webhook(&slack, &alert("DENIED")).await.unwrap();
        mgr.send_webhook(&discord, &alert("DENIED")).await.unwrap();
        let all = bodies.lock().unwrap().clone();
        assert!(all.iter().any(|b| b.contains("attachments")));
        assert!(all.iter().any(|b| b.contains("embeds")));
    }

    #[tokio::test]
    async fn test_send_webhook_non_success_status_is_not_an_error() {
        let (url, bodies) = spawn_server("HTTP/1.1 500 Internal Server Error").await;
        let config = cfg(&url, WebhookType::Generic);
        let (mgr, _rx) = WebhookManager::new(vec![]);
        assert!(mgr.send_webhook(&config, &alert("DENIED")).await.is_ok());
        assert_eq!(bodies.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn test_send_webhook_connection_failure_is_an_error() {
        // Bind then drop to obtain a port nothing listens on.
        let port = {
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };
        let config = cfg(
            &format!("http://127.0.0.1:{port}/hook"),
            WebhookType::Generic,
        );
        let (mgr, _rx) = WebhookManager::new(vec![]);
        assert!(mgr.send_webhook(&config, &alert("DENIED")).await.is_err());
    }

    #[tokio::test]
    async fn test_run_dispatches_with_filters_and_survives_failures() {
        let (url_all, all_bodies) = spawn_server("HTTP/1.1 200 OK").await;
        let (url_denied, denied_bodies) = spawn_server("HTTP/1.1 200 OK").await;
        let (url_event, event_bodies) = spawn_server("HTTP/1.1 200 OK").await;
        let (url_off, off_bodies) = spawn_server("HTTP/1.1 200 OK").await;
        let dead_port = {
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };

        let mut denied_only = cfg(&url_denied, WebhookType::Generic);
        denied_only.status_filter = vec!["DENIED".to_string()];
        let mut other_event = cfg(&url_event, WebhookType::Generic);
        other_event.event_filter = vec!["OTHER_EVENT".to_string()];
        let mut off = cfg(&url_off, WebhookType::Generic);
        off.enabled = false;
        let configs = vec![
            cfg(
                &format!("http://127.0.0.1:{dead_port}/hook"),
                WebhookType::Generic,
            ),
            cfg(&url_all, WebhookType::Slack),
            denied_only,
            other_event,
            off,
        ];

        let (mgr, rx) = WebhookManager::new(configs);
        let tx = mgr.sender();
        let handle = tokio::spawn(mgr.run(rx));

        send_alert(&tx, alert("ALLOWED"));
        send_alert(&tx, alert("DENIED"));
        wait_for(&all_bodies, 2).await;
        wait_for(&denied_bodies, 1).await;

        // The manager keeps its own sender, so the loop only ends on abort.
        handle.abort();
        assert!(handle.await.unwrap_err().is_cancelled());

        assert_eq!(all_bodies.lock().unwrap().len(), 2);
        assert_eq!(denied_bodies.lock().unwrap().len(), 1);
        assert!(event_bodies.lock().unwrap().is_empty(), "event filter");
        assert!(off_bodies.lock().unwrap().is_empty(), "disabled webhook");
    }

    #[tokio::test]
    async fn test_send_alert_queues_on_open_channel() {
        let (tx, mut rx) = mpsc::channel(1);
        send_alert(&tx, alert("DENIED"));
        assert_eq!(rx.recv().await.unwrap().status, "DENIED");
    }

    #[tokio::test]
    async fn test_send_alert_with_closed_channel_does_not_panic() {
        let (tx, rx) = mpsc::channel(1);
        drop(rx);
        send_alert(&tx, alert("DENIED"));
    }

    #[tokio::test]
    async fn test_send_alert_drops_and_counts_when_channel_is_full() {
        let (tx, mut rx) = mpsc::channel(1);
        assert!(send_alert(&tx, alert("FIRST")));
        let before = crate::metrics::WEBHOOK_ALERTS_DROPPED.get();
        // Many more alerts than the queue holds: none waits, none is parked.
        for _ in 0..50 {
            assert!(!send_alert(&tx, alert("LATER")));
        }
        assert!(crate::metrics::WEBHOOK_ALERTS_DROPPED.get() >= before + 50);
        assert_eq!(tx.capacity(), 0, "the queue did not grow");
        assert_eq!(rx.recv().await.unwrap().status, "FIRST");
        assert!(rx.try_recv().is_err(), "dropped alerts are not queued");
        // Room again: queueing works.
        assert!(send_alert(&tx, alert("AFTER")));
        assert_eq!(rx.recv().await.unwrap().status, "AFTER");
    }

    #[test]
    fn body_summary_has_only_the_length() {
        let mut s = BodySummary::new();
        assert!(!s.update(b"nope"));
        assert_eq!(s.describe(), "4 bytes");
    }

    #[test]
    fn body_summary_stops_at_the_read_limit() {
        let mut s = BodySummary::new();
        let chunk = vec![b'z'; 40 * 1024];
        assert!(!s.update(&chunk));
        assert!(s.update(&chunk));
        assert_eq!(s.len, LOG_BODY_READ_LIMIT);
        assert_eq!(s.describe(), "at least 65536 bytes");
    }

    /// Two replies of the same length log the same line, whatever they contain.
    #[test]
    fn non_success_message_is_independent_of_the_body_content() {
        let url = "https://hooks.example.com/services/fake-webhook-token";
        let mut a = BodySummary::new();
        a.update(b"secret-echo-A");
        let mut b = BodySummary::new();
        b.update(b"other-body-B!");
        let msg_a = non_success_message(url, 500, &a.describe());
        let msg_b = non_success_message(url, 500, &b.describe());
        assert_eq!(msg_a, msg_b);
        assert!(!msg_a.contains("sha256"), "{msg_a}");
        assert!(!msg_a.contains("secret"), "{msg_a}");
    }

    #[tokio::test]
    async fn test_send_webhook_non_success_body_is_read_bounded() {
        let big = "z".repeat(300_000);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/hook", listener.local_addr().unwrap());
        tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let _ = sock.read(&mut buf).await;
            let head = format!(
                "HTTP/1.1 500 Internal Server Error\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                big.len()
            );
            let _ = sock.write_all(head.as_bytes()).await;
            let _ = sock.write_all(big.as_bytes()).await;
        });
        let (mgr, _rx) = WebhookManager::new(vec![]);
        let cfg = cfg(&url, WebhookType::Generic);
        assert!(mgr.send_webhook(&cfg, &alert("DENIED")).await.is_ok());
    }

    #[derive(Clone, Default)]
    struct LogBuf(Arc<Mutex<Vec<u8>>>);

    impl std::io::Write for LogBuf {
        fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(data);
            Ok(data.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    /// The log line of a failing webhook whose reply is 300 000 bytes and echoes
    /// the URL with a mixed encoding (raw colon, encoded slashes): one short
    /// line, the read stops at 64 KiB, and nothing of the reply or the URL
    /// path reaches the log.
    #[tokio::test]
    async fn non_success_log_line_is_capped_bounded_and_masked() {
        let buf = LogBuf::default();
        let writer = buf.clone();
        let subscriber = tracing_subscriber::fmt()
            .with_max_level(tracing::Level::WARN)
            .with_ansi(false)
            .with_writer(move || writer.clone())
            .finish();
        let _guard = tracing::subscriber::set_default(subscriber);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "http://{}/services/fake-webhook-token",
            listener.local_addr().unwrap()
        );
        let encoded = url.replace('/', "%2F");
        let mut reply = format!("{{\"error\":\"bad {encoded}\"}}").into_bytes();
        reply.resize(300_000, b'z');
        tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut req = [0u8; 4096];
            let _ = sock.read(&mut req).await;
            let head = format!(
                "HTTP/1.1 500 Internal Server Error\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                reply.len()
            );
            let _ = sock.write_all(head.as_bytes()).await;
            let _ = sock.write_all(&reply).await;
        });
        let (mgr, _rx) = WebhookManager::new(vec![]);
        let cfg = cfg(&url, WebhookType::Generic);
        assert!(mgr.send_webhook(&cfg, &alert("DENIED")).await.is_ok());

        let logs = String::from_utf8_lossy(&buf.0.lock().unwrap()).to_string();
        assert_eq!(logs.lines().count(), 1, "{logs}");
        assert!(logs.contains("returned status 500"), "{logs}");
        assert!(!logs.contains("fake-webhook-token"), "{logs}");
        assert!(!logs.contains("services"), "{logs}");
        assert!(!logs.contains("%2F"), "{logs}");
        assert!(!logs.contains("bad"), "{logs}");
        assert!(!logs.contains("sha256"), "{logs}");
        assert!(logs.len() < 300, "log line too long: {}", logs.len());
        // The read stopped at the 64 KiB bound.
        assert!(logs.contains("(reply: at least 65536 bytes)"), "{logs}");
    }

    /// The configured URL never reaches the log of a failing webhook, whatever
    /// the encoding of the copy that the reply echoes (mixed encodings included).
    #[test]
    fn non_success_message_hides_mixed_encodings_of_the_url() {
        let url = "https://hooks.example.com/services/fake-webhook-token";
        let echoes = [
            "https:%2F%2Fhooks.example.com%2Fservices%2Ffake-webhook-token",
            "https%3A//hooks.example.com/services/fake-webhook-token",
            "https%3A%2F%2Fhooks%2Eexample.com%2Fservices%2Ffake%2Dwebhook%2Dtoken",
            "https://hooks.example.com/services/fake-webhook-token",
        ];
        for echo in echoes {
            let mut s = BodySummary::new();
            s.update(format!("{{\"error\":\"bad {echo}\"}}").as_bytes());
            let msg = non_success_message(url, 400, &s.describe());
            assert!(!msg.contains("fake"), "{msg}");
            assert!(!msg.contains("services"), "{msg}");
            assert!(
                msg.contains("https://hooks.example.com/<redacted>"),
                "{msg}"
            );
        }
    }
}
