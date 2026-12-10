//! Host header check for the management API and the MCP WebSocket.
//!
//! A web page can make a browser send requests to `127.0.0.1` under a name the
//! attacker controls (DNS rebinding). Those requests carry that name in the
//! `Host` header, so refusing every `Host` that is not one of the gateway's own
//! names is a second layer next to the API key. The check runs before
//! authentication and costs one header read.

use axum::{
    extract::{Request, State},
    http::{header::HOST, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
};
use std::net::IpAddr;
use std::sync::Arc;

/// The `Host` names the management API answers to.
#[derive(Debug, Clone)]
pub struct HostGuard {
    allowed: Vec<String>,
}

impl HostGuard {
    /// Build the list from `server.bind_address` and `server.allowed_hosts`.
    ///
    /// - Bound to loopback (`127.0.0.1`, `::1`, `localhost`) or to every
    ///   address (`0.0.0.0`, `::`, which is what a container uses): `localhost`,
    ///   `127.0.0.1` and `::1` are accepted.
    /// - Bound to any other address: that address.
    /// - `allowed_hosts` adds names on top, for a gateway reached by name.
    ///
    /// The port in the header is not compared: a published or forwarded port
    /// can differ from the bound one, and the name is what a rebinding page
    /// cannot forge.
    pub fn new(bind_address: &str, allowed_hosts: &[String]) -> Self {
        let mut allowed: Vec<String> = Vec::new();
        let bind = normalize_host(bind_address.trim());
        let bind_is_open = bind.parse::<IpAddr>().is_ok_and(|ip| ip.is_unspecified());
        let bind_is_loopback =
            bind == "localhost" || bind.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback());
        if bind_is_loopback || bind_is_open {
            for name in ["localhost", "127.0.0.1", "::1"] {
                allowed.push(name.to_string());
            }
        }
        if !bind.is_empty() && !bind_is_open {
            allowed.push(bind);
        }
        for h in allowed_hosts {
            let h = normalize_host(h.trim());
            if !h.is_empty() {
                allowed.push(h);
            }
        }
        allowed.sort();
        allowed.dedup();
        Self { allowed }
    }

    /// True when a `Host` header value names this gateway.
    pub fn allows(&self, host_header: &str) -> bool {
        match split_host_port(host_header) {
            Some(host) => self.allowed.contains(&host),
            None => false,
        }
    }
}

/// Lower-case a host and drop the brackets around an IPv6 literal.
fn normalize_host(h: &str) -> String {
    let h = h
        .strip_prefix('[')
        .and_then(|x| x.strip_suffix(']'))
        .unwrap_or(h);
    h.to_ascii_lowercase()
}

/// The host of a `Host` header value (`name`, `name:port`, `[v6]`, `[v6]:port`),
/// lower-cased and without brackets. `None` for anything malformed: empty
/// values, userinfo, a path, a port that is not a number, characters a host
/// name cannot hold.
fn split_host_port(value: &str) -> Option<String> {
    let value = value.trim();
    let (host, port) = if let Some(rest) = value.strip_prefix('[') {
        let (h, tail) = rest.split_once(']')?;
        let port = match tail {
            "" => None,
            t => Some(t.strip_prefix(':')?),
        };
        h.parse::<std::net::Ipv6Addr>().ok()?;
        (h, port)
    } else {
        match value.split_once(':') {
            Some((h, p)) => (h, Some(p)),
            None => (value, None),
        }
    };
    if host.is_empty()
        || !host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':'))
    {
        return None;
    }
    if let Some(p) = port {
        if p.is_empty() || p.len() > 5 || !p.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
    }
    Some(host.to_ascii_lowercase())
}

/// Middleware: answer 421 when the `Host` header is missing, repeated or not
/// one of the gateway's own names.
pub async fn host_guard(
    State(guard): State<Arc<HostGuard>>,
    request: Request,
    next: Next,
) -> Response {
    let mut values = request.headers().get_all(HOST).iter();
    let first = values.next();
    let ok = match (first, values.next()) {
        (Some(v), None) => v.to_str().is_ok_and(|s| guard.allows(s)),
        // No Host header (HTTP/2 carries the name in the URI) or more than one.
        (None, _) => request
            .uri()
            .authority()
            .is_some_and(|a| guard.allows(a.as_str())),
        _ => false,
    };
    if ok {
        next.run(request).await
    } else {
        (
            StatusCode::MISDIRECTED_REQUEST,
            "Host header not allowed for this gateway\n",
        )
            .into_response()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{middleware, routing::get, Router};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    fn guard(bind: &str, extra: &[&str]) -> HostGuard {
        let extra: Vec<String> = extra.iter().map(|s| s.to_string()).collect();
        HostGuard::new(bind, &extra)
    }

    #[test]
    fn loopback_bind_accepts_loopback_names_with_or_without_a_port() {
        let g = guard("127.0.0.1", &[]);
        for h in [
            "localhost",
            "localhost:9090",
            "LOCALHOST:9090",
            "127.0.0.1",
            "127.0.0.1:9090",
            "[::1]",
            "[::1]:9090",
        ] {
            assert!(g.allows(h), "{h}");
        }
    }

    #[test]
    fn loopback_bind_refuses_other_names() {
        let g = guard("127.0.0.1", &[]);
        for h in [
            "evil.example",
            "attacker.invalid:9090",
            "localhost.evil.example",
            "127.0.0.1.evil.example",
            "user@localhost",
            "localhost/path",
            "localhost:",
            "localhost:99x",
            "localhost.",
            "",
            "[::1",
            "::1",
            "192.0.2.10",
        ] {
            assert!(!g.allows(h), "{h}");
        }
    }

    #[test]
    fn open_bind_keeps_loopback_names_and_adds_listed_ones() {
        let g = guard("0.0.0.0", &["gw.example.test"]);
        assert!(g.allows("localhost:9091"));
        assert!(g.allows("GW.example.test:9090"));
        assert!(!g.allows("0.0.0.0"));
        assert!(!g.allows("evil.example"));
    }

    #[test]
    fn non_loopback_bind_allows_only_its_address_and_listed_names() {
        let g = guard("192.0.2.10", &["gw.example.test"]);
        assert!(g.allows("192.0.2.10:9090"));
        assert!(g.allows("gw.example.test"));
        assert!(!g.allows("localhost"));
        assert!(!g.allows("127.0.0.1"));
        let v6 = guard("2001:db8::1", &[]);
        assert!(v6.allows("[2001:db8::1]:9090"));
        assert!(!v6.allows("[::1]"));
    }

    /// Serve a router with the real layer on a loopback port and send raw requests.
    async fn serve(bind: &str) -> std::net::SocketAddr {
        let guard = Arc::new(HostGuard::new(bind, &[]));
        let app = Router::new()
            .route("/api/v1/health", get(|| async { "OK" }))
            .route("/mcp/ws", get(|| async { "ws" }))
            .layer(middleware::from_fn_with_state(guard, host_guard));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        addr
    }

    async fn status_for(addr: std::net::SocketAddr, path: &str, extra: &str, host: &str) -> u16 {
        let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
        let fake_key = ["fictitious", "value"].join("-");
        let req = format!(
            "GET {path} HTTP/1.1\r\n{host}X-API-Key: {fake_key}\r\n{extra}Connection: close\r\n\r\n"
        );
        s.write_all(req.as_bytes()).await.unwrap();
        let mut out = Vec::new();
        s.read_to_end(&mut out).await.unwrap();
        let text = String::from_utf8_lossy(&out);
        text.split_whitespace().nth(1).unwrap().parse().unwrap()
    }

    #[tokio::test]
    async fn requests_with_a_foreign_host_are_refused_even_with_a_key() {
        let addr = serve("127.0.0.1").await;
        let port = addr.port();
        for bad in ["evil.example", "attacker.invalid"] {
            let host = format!("Host: {bad}:{port}\r\n");
            assert_eq!(status_for(addr, "/api/v1/health", "", &host).await, 421);
        }
        // No Host header at all, and two of them.
        assert_eq!(status_for(addr, "/api/v1/health", "", "").await, 421);
        let two = format!("Host: localhost:{port}\r\nHost: evil.example\r\n");
        assert_eq!(status_for(addr, "/api/v1/health", "", &two).await, 421);
    }

    #[tokio::test]
    async fn loopback_hosts_with_the_bound_port_work() {
        let addr = serve("127.0.0.1").await;
        let port = addr.port();
        for good in ["localhost", "127.0.0.1", "[::1]"] {
            let host = format!("Host: {good}:{port}\r\n");
            assert_eq!(status_for(addr, "/api/v1/health", "", &host).await, 200);
        }
        let host = "Host: localhost\r\n";
        assert_eq!(status_for(addr, "/api/v1/health", "", host).await, 200);
    }

    #[tokio::test]
    async fn websocket_upgrade_with_a_foreign_host_is_refused() {
        let addr = serve("127.0.0.1").await;
        let port = addr.port();
        let nonce = ["dGhl", "IHNh", "bXBs", "ZSBu", "b25j", "ZQ=="].concat();
        let ws = format!(
            "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {nonce}\r\nOrigin: http://localhost:5173\r\n"
        );
        let bad = format!("Host: evil.example:{port}\r\n");
        assert_eq!(status_for(addr, "/mcp/ws", &ws, &bad).await, 421);
        let good = format!("Host: localhost:{port}\r\n");
        assert_ne!(status_for(addr, "/mcp/ws", &ws, &good).await, 421);
    }
}
