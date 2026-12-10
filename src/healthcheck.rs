//! `zn healthcheck`: a liveness probe for containers (Docker HEALTHCHECK, Kubernetes exec probe).
//!
//! The distroless image has no shell and no curl, and `/api/v1/health` needs the API key, so the
//! probe has to be the binary itself. It sends one plain `GET /api/v1/health` with no credentials
//! to the local listener and counts any HTTP answer as alive, a `401` and a `429` included: an
//! answer proves the server is accepting connections and speaking HTTP, which is all liveness
//! means. No key is read from the configuration into the request, and nothing is sent that the
//! listener does not already serve to an unauthenticated caller (no new route).

use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream, ToSocketAddrs};
use std::time::Duration;

/// Time allowed for the connect and, separately, for the answer.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(2);

/// Where to connect for a server bound to `bind_address:port`. An unspecified address
/// (`0.0.0.0`, `::`) and `localhost` become the loopback address; any other address is used as
/// configured, because that is the only address the server answers on.
pub fn probe_target(bind_address: &str, port: u16) -> String {
    let host = bind_address
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']');
    if let Ok(ip) = host.parse::<IpAddr>() {
        let ip = match ip {
            IpAddr::V4(v4) if v4.is_unspecified() => IpAddr::V4(Ipv4Addr::LOCALHOST),
            IpAddr::V6(v6) if v6.is_unspecified() => IpAddr::V6(Ipv6Addr::LOCALHOST),
            other => other,
        };
        return SocketAddr::new(ip, port).to_string();
    }
    if host.eq_ignore_ascii_case("localhost") {
        return format!("localhost:{port}");
    }
    format!("{host}:{port}")
}

/// True when the first bytes of an answer are an HTTP status line.
fn is_http_status_line(head: &[u8]) -> bool {
    head.len() >= 12
        && head.starts_with(b"HTTP/1.")
        && head[8] == b' '
        && head[9..12].iter().all(u8::is_ascii_digit)
}

/// Connect to `target`, send an unauthenticated `GET /api/v1/health` and report whether an HTTP
/// answer came back within the timeout.
pub fn probe(target: &str, timeout: Duration) -> bool {
    let Ok(addrs) = target.to_socket_addrs() else {
        return false;
    };
    for addr in addrs {
        let Ok(mut stream) = TcpStream::connect_timeout(&addr, timeout) else {
            continue;
        };
        let _ = stream.set_read_timeout(Some(timeout));
        let _ = stream.set_write_timeout(Some(timeout));
        let request = b"GET /api/v1/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nUser-Agent: zn-healthcheck\r\n\r\n";
        if stream.write_all(request).is_err() {
            continue;
        }
        let mut head = [0u8; 12];
        let mut got = 0;
        while got < head.len() {
            match stream.read(&mut head[got..]) {
                Ok(0) | Err(_) => break,
                Ok(n) => got += n,
            }
        }
        if is_http_status_line(&head[..got]) {
            return true;
        }
    }
    false
}

/// Process exit code for `zn healthcheck`: 0 alive, 1 otherwise.
pub fn run(bind_address: &str, port: u16) -> i32 {
    let target = probe_target(bind_address, port);
    if probe(&target, PROBE_TIMEOUT) {
        0
    } else {
        eprintln!("zn healthcheck: no HTTP answer from {target}");
        1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn target_maps_unspecified_addresses_to_loopback() {
        assert_eq!(probe_target("0.0.0.0", 9090), "127.0.0.1:9090");
        assert_eq!(probe_target("::", 9090), "[::1]:9090");
        assert_eq!(probe_target("[::]", 9090), "[::1]:9090");
        assert_eq!(probe_target("127.0.0.1", 9090), "127.0.0.1:9090");
        assert_eq!(probe_target("::1", 9090), "[::1]:9090");
        assert_eq!(probe_target(" localhost ", 9090), "localhost:9090");
        assert_eq!(probe_target("192.0.2.7", 9090), "192.0.2.7:9090");
    }

    fn serve_once(reply: &'static [u8]) -> (String, std::thread::JoinHandle<Vec<u8>>) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let target = l.local_addr().unwrap().to_string();
        let h = std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut buf = [0u8; 2048];
            let n = s.read(&mut buf).unwrap_or(0);
            let _ = s.write_all(reply);
            buf[..n].to_vec()
        });
        (target, h)
    }

    #[test]
    fn a_200_or_a_401_counts_as_alive_and_no_credentials_are_sent() {
        for reply in [
            &b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n"[..],
            &b"HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\n\r\n"[..],
        ] {
            let (target, h) = serve_once(Box::leak(reply.to_vec().into_boxed_slice()));
            assert!(probe(&target, Duration::from_secs(2)));
            let sent = String::from_utf8_lossy(&h.join().unwrap()).to_lowercase();
            assert!(sent.starts_with("get /api/v1/health http/1.1"));
            for secret in ["x-api-key", "authorization", "bearer", "?token", "cookie"] {
                assert!(!sent.contains(secret), "{secret} was sent");
            }
        }
    }

    #[test]
    fn a_listener_that_does_not_speak_http_is_not_alive() {
        let (target, h) = serve_once(b"SSH-2.0-OpenSSH_9.6\r\n");
        assert!(!probe(&target, Duration::from_secs(2)));
        let _ = h.join();
    }

    #[test]
    fn a_silent_listener_times_out_instead_of_hanging() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let target = l.local_addr().unwrap().to_string();
        let start = std::time::Instant::now();
        assert!(!probe(&target, Duration::from_millis(300)));
        assert!(start.elapsed() < Duration::from_secs(3));
        drop(l);
    }

    #[test]
    fn nothing_listening_is_not_alive() {
        let port = {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };
        assert!(!probe(&format!("127.0.0.1:{port}"), Duration::from_secs(2)));
    }
}
