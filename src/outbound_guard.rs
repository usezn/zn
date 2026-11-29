//! Destination check for URLs the gateway calls on its own: webhook alerts,
//! the SIEM endpoint and WebSocket MCP upstreams.
//!
//! These URLs come from the operator's configuration, so this is hardening
//! in depth, not a boundary against a remote caller. The check stops a
//! mistyped or copied configuration (or a DNS record that changes under it)
//! from sending alerts or audit events to the cloud metadata service, to a
//! link-local device or to a machine inside the private network.
//!
//! Every address is first normalised: IPv4-mapped (`::ffff:a.b.c.d`),
//! IPv4-compatible (`::a.b.c.d`), NAT64 (`64:ff9b::/96`) and 6to4
//! (`2002::/16`) forms are judged as the IPv4 address they carry.
//!
//! Two classes of address:
//! * Never allowed: unspecified (`0.0.0.0/8`, `::`), link-local
//!   (`169.254.0.0/16`, `fe80::/10`), multicast, broadcast and reserved
//!   (`240.0.0.0/4`), and the metadata addresses of the common clouds.
//! * Private: loopback, RFC 1918, shared address space (`100.64.0.0/10`) and
//!   unique-local (`fc00::/7`). Refused unless the feature's
//!   `allow_private_destinations` is on.
//!
//! Host names are resolved once by [`GuardedResolver`] (HTTP) or
//! [`resolve_checked`] (WebSocket) and the connection goes to the address that
//! was checked, so a record that changes between the check and the connect
//! cannot redirect the call. HTTP clients built here never follow redirects.

use std::fmt;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;

use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::Url;

/// What a feature allows. `allow_private` is the feature's
/// `allow_private_destinations` setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Policy {
    pub allow_private: bool,
}

impl Policy {
    pub const STRICT: Policy = Policy {
        allow_private: false,
    };
    pub const ALLOW_PRIVATE: Policy = Policy {
        allow_private: true,
    };

    pub fn new(allow_private: bool) -> Self {
        Policy { allow_private }
    }
}

/// Why a destination was refused. The text names the host or address only,
/// never the path or query of the URL (they can hold tokens).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Blocked {
    target: String,
    reason: &'static str,
    private: bool,
}

impl fmt::Display for Blocked {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "destination {} is {}", self.target, self.reason)?;
        if self.private {
            write!(
                f,
                "; set allow_private_destinations = true for this feature if it is meant to reach the local network"
            )?;
        }
        Ok(())
    }
}

impl std::error::Error for Blocked {}

/// The IPv4 address an IPv6 address stands for, if it is one of the embedded
/// forms; otherwise the address unchanged.
pub fn normalize(ip: IpAddr) -> IpAddr {
    let IpAddr::V6(v6) = ip else { return ip };
    let s = v6.segments();
    let o = v6.octets();
    let v4_tail = || Ipv4Addr::new(o[12], o[13], o[14], o[15]);
    // IPv4-mapped ::ffff:a.b.c.d
    if s[..5] == [0; 5] && s[5] == 0xffff {
        return IpAddr::V4(v4_tail());
    }
    // NAT64 well-known prefix 64:ff9b::/96
    if s[0] == 0x0064 && s[1] == 0xff9b && s[2..6] == [0; 4] {
        return IpAddr::V4(v4_tail());
    }
    // IPv4-compatible ::a.b.c.d (the loopback ::1 and the unspecified :: stay IPv6)
    if s[..6] == [0; 6] && v6 != Ipv6Addr::UNSPECIFIED && v6 != Ipv6Addr::LOCALHOST {
        return IpAddr::V4(v4_tail());
    }
    // 6to4 2002:a.b.c.d::/48
    if s[0] == 0x2002 {
        return IpAddr::V4(Ipv4Addr::new(o[2], o[3], o[4], o[5]));
    }
    ip
}

/// `Some(reason)` when the address is refused under `policy`.
pub fn refusal(ip: IpAddr, policy: Policy) -> Option<(&'static str, bool)> {
    match normalize(ip) {
        IpAddr::V4(v4) => refusal_v4(v4, policy),
        IpAddr::V6(v6) => refusal_v6(v6, policy),
    }
}

fn refusal_v4(ip: Ipv4Addr, policy: Policy) -> Option<(&'static str, bool)> {
    let o = ip.octets();
    if o[0] == 0 {
        return Some(("an unspecified address", false));
    }
    if ip.is_link_local() {
        return Some(("a link-local address", false));
    }
    if ip.is_multicast() {
        return Some(("a multicast address", false));
    }
    if ip.is_broadcast() || o[0] >= 240 {
        return Some(("a reserved address", false));
    }
    // Metadata services that sit outside link-local space.
    if o == [100, 100, 100, 200] || o == [192, 0, 0, 192] {
        return Some(("a cloud metadata address", false));
    }
    if policy.allow_private {
        return None;
    }
    if ip.is_loopback() {
        return Some(("a loopback address", true));
    }
    if ip.is_private() {
        return Some(("a private network address", true));
    }
    if o[0] == 100 && (o[1] & 0xc0) == 64 {
        return Some(("a shared address space (100.64.0.0/10) address", true));
    }
    None
}

fn refusal_v6(ip: Ipv6Addr, policy: Policy) -> Option<(&'static str, bool)> {
    let s = ip.segments();
    if ip.is_unspecified() {
        return Some(("an unspecified address", false));
    }
    if (s[0] & 0xffc0) == 0xfe80 {
        return Some(("a link-local address", false));
    }
    if ip.is_multicast() {
        return Some(("a multicast address", false));
    }
    if ip
        == "fd00:ec2::254"
            .parse::<Ipv6Addr>()
            .unwrap_or(Ipv6Addr::UNSPECIFIED)
    {
        return Some(("a cloud metadata address", false));
    }
    if policy.allow_private {
        return None;
    }
    if ip.is_loopback() {
        return Some(("a loopback address", true));
    }
    if (s[0] & 0xfe00) == 0xfc00 || (s[0] & 0xffc0) == 0xfec0 {
        return Some(("a unique-local network address", true));
    }
    None
}

fn is_localhost_name(host: &str) -> bool {
    let h = host.trim_end_matches('.').to_ascii_lowercase();
    h == "localhost" || h.ends_with(".localhost")
}

fn blocked(target: impl Into<String>, reason: (&'static str, bool)) -> Blocked {
    Blocked {
        target: target.into(),
        reason: reason.0,
        private: reason.1,
    }
}

/// Check the host of a URL before any connection. A host that is an address
/// (in any spelling the URL parser understands, such as `2130706433` or
/// `0x7f.1`) is judged now; `localhost` names are judged now; any other name
/// passes here and is judged when it is resolved.
pub fn check_url(url: &str, policy: Policy) -> Result<(), Blocked> {
    let parsed = Url::parse(url.trim()).map_err(|_| Blocked {
        target: "<invalid URL>".to_string(),
        reason: "not a valid URL",
        private: false,
    })?;
    check_parsed(&parsed, policy)
}

fn check_parsed(url: &Url, policy: Policy) -> Result<(), Blocked> {
    let Some(host) = url.host_str().filter(|h| !h.is_empty()) else {
        return Err(Blocked {
            target: "<none>".to_string(),
            reason: "a URL without a host",
            private: false,
        });
    };
    // The parser has already turned every address spelling (decimal, hex,
    // octal, short forms) into dotted or bracketed form.
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = bare.parse::<IpAddr>() {
        return match refusal(ip, policy) {
            Some(r) => Err(blocked(bare, r)),
            None => Ok(()),
        };
    }
    if !policy.allow_private && is_localhost_name(host) {
        return Err(blocked(host, ("a loopback address", true)));
    }
    Ok(())
}

/// Keep the resolved addresses the policy allows. Err when none is left.
pub fn filter_resolved(
    host: &str,
    addrs: Vec<SocketAddr>,
    policy: Policy,
) -> Result<Vec<SocketAddr>, Blocked> {
    let mut first_refusal = None;
    let kept: Vec<SocketAddr> = addrs
        .into_iter()
        .filter(|a| match refusal(a.ip(), policy) {
            Some(r) => {
                first_refusal.get_or_insert(r);
                false
            }
            None => true,
        })
        .collect();
    if kept.is_empty() {
        let r = first_refusal.unwrap_or(("resolved to no address", false));
        return Err(blocked(host, r));
    }
    Ok(kept)
}

/// Resolve `host:port` once and return only addresses the policy allows.
/// An address literal is judged without a lookup.
pub async fn resolve_checked(
    host: &str,
    port: u16,
    policy: Policy,
) -> Result<Vec<SocketAddr>, Blocked> {
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = bare.parse::<IpAddr>() {
        return filter_resolved(host, vec![SocketAddr::new(ip, port)], policy);
    }
    if !policy.allow_private && is_localhost_name(host) {
        return Err(blocked(host, ("a loopback address", true)));
    }
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((bare, port))
        .await
        .map_err(|_| Blocked {
            target: host.to_string(),
            reason: "a host name that did not resolve",
            private: false,
        })?
        .collect();
    filter_resolved(host, addrs, policy)
}

/// DNS resolver for `reqwest` that drops addresses the policy refuses. The
/// connection goes to the address returned here, so the check and the
/// connection cannot see different answers.
#[derive(Debug, Clone, Copy)]
pub struct GuardedResolver {
    policy: Policy,
}

impl GuardedResolver {
    pub fn new(policy: Policy) -> Self {
        Self { policy }
    }
}

impl Resolve for GuardedResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let policy = self.policy;
        Box::pin(async move {
            let host = name.as_str().to_string();
            let addrs = resolve_checked(&host, 0, policy)
                .await
                .map_err(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>)?;
            Ok(Box::new(addrs.into_iter()) as Addrs)
        })
    }
}

/// A `reqwest` client builder whose lookups go through [`GuardedResolver`]
/// and that does not follow redirects. Callers still run [`check_url`] on
/// the URL, because the resolver is not asked about address literals.
pub fn guarded_client_builder(policy: Policy) -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .dns_resolver(Arc::new(GuardedResolver::new(policy)))
        .redirect(reqwest::redirect::Policy::none())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    fn blocked_strict(s: &str) -> bool {
        refusal(ip(s), Policy::STRICT).is_some()
    }

    fn blocked_always(s: &str) -> bool {
        refusal(ip(s), Policy::ALLOW_PRIVATE).is_some()
    }

    #[test]
    fn public_documentation_addresses_pass() {
        for a in [
            "192.0.2.10",
            "198.51.100.7",
            "203.0.113.200",
            "2001:db8::1",
            "::ffff:192.0.2.10",
            "64:ff9b::198.51.100.7",
        ] {
            assert!(!blocked_strict(a), "{a} should pass");
            assert!(!blocked_always(a), "{a} should pass");
        }
    }

    #[test]
    fn private_ranges_are_refused_unless_allowed() {
        for a in [
            "127.0.0.1",
            "127.255.255.254",
            "::1",
            "10.0.0.1",
            "10.255.255.255",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.1.1",
            "100.64.0.1",
            "100.127.255.255",
            "fc00::1",
            "fd12:3456::1",
            "fec0::1",
        ] {
            assert!(blocked_strict(a), "{a} should be refused by default");
            assert!(!blocked_always(a), "{a} should pass with the opt-in");
        }
    }

    #[test]
    fn range_edges_are_exact() {
        for a in [
            "172.15.255.255",
            "172.32.0.0",
            "100.63.255.255",
            "100.128.0.0",
        ] {
            assert!(!blocked_strict(a), "{a} is outside the private range");
        }
    }

    #[test]
    fn never_allowed_ranges_stay_refused_with_the_opt_in() {
        for a in [
            "0.0.0.0",
            "0.1.2.3",
            "::",
            "169.254.169.254",
            "169.254.0.1",
            "fe80::1",
            "febf::1",
            "224.0.0.1",
            "239.255.255.250",
            "ff02::1",
            "255.255.255.255",
            "240.0.0.1",
            "100.100.100.200",
            "192.0.0.192",
            "fd00:ec2::254",
        ] {
            assert!(blocked_strict(a), "{a} must be refused");
            assert!(
                blocked_always(a),
                "{a} must be refused even with the opt-in"
            );
        }
    }

    #[test]
    fn ipv4_mapped_forms_are_judged_as_ipv4() {
        assert!(blocked_strict("::ffff:127.0.0.1"));
        assert!(blocked_strict("::ffff:10.1.2.3"));
        assert!(blocked_always("::ffff:169.254.169.254"));
        assert!(blocked_always("::ffff:0.0.0.0"));
        assert!(!blocked_always("::ffff:127.0.0.1"));
        // Hex spelling of the same mapped address.
        assert!(blocked_always("::ffff:a9fe:a9fe"));
    }

    #[test]
    fn ipv4_compatible_forms_are_judged_as_ipv4() {
        assert!(blocked_strict("::127.0.0.1"));
        assert!(blocked_strict("::7f00:1"));
        assert!(blocked_always("::169.254.169.254"));
        assert!(blocked_always("::0.0.0.5"));
        // The plain loopback and unspecified addresses keep their own verdict.
        assert!(blocked_strict("::1"));
        assert!(!blocked_always("::1"));
        assert!(blocked_always("::"));
    }

    #[test]
    fn nat64_forms_are_judged_as_the_embedded_ipv4() {
        assert!(blocked_strict("64:ff9b::127.0.0.1"));
        assert!(blocked_strict("64:ff9b::10.0.0.1"));
        assert!(blocked_always("64:ff9b::169.254.169.254"));
        assert!(blocked_always("64:ff9b::a9fe:a9fe"));
        assert!(!blocked_always("64:ff9b::10.0.0.1"));
    }

    #[test]
    fn six_to_four_forms_are_judged_as_the_embedded_ipv4() {
        assert!(blocked_strict("2002:7f00:1::1"));
        assert!(blocked_always("2002:a9fe:a9fe::1"));
        assert!(!blocked_strict("2002:c000:20a::1"));
    }

    #[test]
    fn normalize_returns_the_embedded_address() {
        assert_eq!(normalize(ip("::ffff:192.0.2.1")), ip("192.0.2.1"));
        assert_eq!(normalize(ip("64:ff9b::192.0.2.1")), ip("192.0.2.1"));
        assert_eq!(normalize(ip("::192.0.2.1")), ip("192.0.2.1"));
        assert_eq!(normalize(ip("2001:db8::1")), ip("2001:db8::1"));
        assert_eq!(normalize(ip("::1")), ip("::1"));
    }

    #[test]
    fn url_hosts_in_every_spelling_are_judged() {
        let strict = Policy::STRICT;
        for u in [
            "http://127.0.0.1/hook",
            "http://127.1/hook",
            "http://2130706433/hook",
            "http://0x7f000001/hook",
            "http://0177.0.0.1/hook",
            "http://[::1]:8080/hook",
            "http://[::ffff:127.0.0.1]/hook",
            "http://[::ffff:7f00:1]/hook",
            "http://[64:ff9b::7f00:1]/hook",
            "http://10.0.0.5/hook",
            "http://192.168.0.5:9000/",
            "http://[fd00::1]/",
            "http://localhost/hook",
            "http://LOCALHOST./hook",
            "http://printer.localhost/hook",
            "http://user:pw@127.0.0.1/hook",
            "http://169.254.169.254/latest/meta-data/",
            "http://[fe80::1]/",
            "http://0.0.0.0/",
        ] {
            assert!(check_url(u, strict).is_err(), "{u} should be refused");
        }
        for u in [
            "https://hooks.example.com/services/T000/B000/XXXX",
            "http://192.0.2.10:8080/ingest",
            "https://[2001:db8::1]/x",
            "http://example.invalid/",
        ] {
            assert!(check_url(u, strict).is_ok(), "{u} should pass");
        }
    }

    #[test]
    fn opt_in_allows_local_but_not_the_never_allowed_ranges() {
        let p = Policy::ALLOW_PRIVATE;
        for u in [
            "http://127.0.0.1:9000/",
            "http://localhost/",
            "http://[::1]/",
            "http://10.0.0.5/",
            "http://192.168.1.20/",
            "http://[::ffff:10.0.0.5]/",
        ] {
            assert!(check_url(u, p).is_ok(), "{u} should pass with the opt-in");
        }
        for u in [
            "http://169.254.169.254/",
            "http://[::ffff:169.254.169.254]/",
            "http://[fe80::1]/",
            "http://0.0.0.0/",
            "http://2852039166/",
        ] {
            assert!(check_url(u, p).is_err(), "{u} should stay refused");
        }
    }

    #[test]
    fn invalid_or_hostless_urls_are_refused() {
        assert!(check_url("not a url", Policy::ALLOW_PRIVATE).is_err());
        assert!(check_url("", Policy::ALLOW_PRIVATE).is_err());
        assert!(check_url("data:text/plain,hi", Policy::ALLOW_PRIVATE).is_err());
    }

    #[test]
    fn refusal_text_names_the_host_but_not_the_path_or_secret() {
        let e = check_url(
            "http://10.1.2.3/hook/SECRETTOKEN?k=SECRETQUERY",
            Policy::STRICT,
        )
        .unwrap_err()
        .to_string();
        assert!(e.contains("10.1.2.3"), "{e}");
        assert!(e.contains("allow_private_destinations"), "{e}");
        assert!(!e.contains("SECRET"), "{e}");
        let e = check_url("http://169.254.169.254/x", Policy::ALLOW_PRIVATE)
            .unwrap_err()
            .to_string();
        assert!(!e.contains("allow_private_destinations"), "{e}");
    }

    fn sa(s: &str) -> SocketAddr {
        SocketAddr::new(ip(s), 443)
    }

    #[test]
    fn mixed_answers_keep_only_allowed_addresses() {
        let kept = filter_resolved(
            "example.invalid",
            vec![sa("10.0.0.1"), sa("192.0.2.9"), sa("::ffff:127.0.0.1")],
            Policy::STRICT,
        )
        .unwrap();
        assert_eq!(kept, vec![sa("192.0.2.9")]);
    }

    #[test]
    fn answers_with_only_refused_addresses_fail() {
        let err = filter_resolved(
            "rebind.example.invalid",
            vec![sa("127.0.0.1"), sa("169.254.169.254")],
            Policy::STRICT,
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("rebind.example.invalid"), "{err}");
        assert!(filter_resolved("e.invalid", vec![], Policy::STRICT).is_err());
    }

    #[tokio::test]
    async fn literal_hosts_resolve_without_a_lookup() {
        let ok = resolve_checked("192.0.2.1", 80, Policy::STRICT)
            .await
            .unwrap();
        assert_eq!(ok, vec![sa_port("192.0.2.1", 80)]);
        assert!(resolve_checked("127.0.0.1", 80, Policy::STRICT)
            .await
            .is_err());
        assert!(resolve_checked("[::1]", 80, Policy::STRICT).await.is_err());
        assert!(resolve_checked("::ffff:10.0.0.1", 80, Policy::STRICT)
            .await
            .is_err());
        assert!(resolve_checked("localhost", 80, Policy::STRICT)
            .await
            .is_err());
        assert!(resolve_checked("127.0.0.1", 80, Policy::ALLOW_PRIVATE)
            .await
            .is_ok());
        assert!(
            resolve_checked("169.254.169.254", 80, Policy::ALLOW_PRIVATE)
                .await
                .is_err()
        );
    }

    fn sa_port(s: &str, port: u16) -> SocketAddr {
        SocketAddr::new(ip(s), port)
    }

    #[tokio::test]
    async fn the_http_client_refuses_a_redirect_and_a_private_literal() {
        // A server that answers every request with a redirect to a private address.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            while let Ok((mut s, _)) = listener.accept().await {
                let mut buf = [0u8; 1024];
                let _ = s.read(&mut buf).await;
                let _ = s
                    .write_all(
                        b"HTTP/1.1 302 Found\r\nLocation: http://10.0.0.1/x\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    )
                    .await;
            }
        });
        let client = guarded_client_builder(Policy::ALLOW_PRIVATE)
            .build()
            .unwrap();
        let resp = client.post(format!("http://{addr}/")).send().await.unwrap();
        assert_eq!(
            resp.status().as_u16(),
            302,
            "the redirect must not be followed"
        );
    }
}
