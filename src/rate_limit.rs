//! Request rate limiter for the management API.
//!
//! The limiter keeps one bucket per peer IP address and runs before authentication, so it is a
//! coarse guard against a single noisy address, not a per-user quota: clients that share an
//! address (local processes on 127.0.0.1, users behind one proxy) share a bucket.
//! `security.rate_limit_per_minute` sets both the bucket size (the burst) and the refill rate:
//! one request slot comes back every `60 s / rate_limit_per_minute` (rounded up to the next
//! nanosecond, never below 1 ms), so a client that keeps sending is held to at most that many
//! requests per minute on average.
//! `security.rate_limit_enabled = false` turns the limiter off.

use std::time::Duration;

use anyhow::{anyhow, Result};
use tower_governor::governor::{GovernorConfig, GovernorConfigBuilder};
use tower_governor::key_extractor::PeerIpKeyExtractor;

use governor::middleware::NoOpMiddleware;

pub type ApiRateLimitConfig = GovernorConfig<PeerIpKeyExtractor, NoOpMiddleware>;

/// Time between two refilled request slots for a limit per minute. The period is computed in
/// nanoseconds and rounded up, so the effective rate never exceeds the configured limit. It is
/// never below 1 ms, so limits above 60000 per minute are capped at 1000 requests per second.
pub fn refill_period(per_minute: u32) -> Duration {
    let per_minute = u64::from(per_minute.max(1));
    let nanos = 60_000_000_000u64.div_ceil(per_minute);
    Duration::from_nanos(nanos).max(Duration::from_millis(1))
}

/// Builds the limiter from the security settings; `None` when rate limiting is disabled.
pub fn build(enabled: bool, per_minute: u32) -> Result<Option<ApiRateLimitConfig>> {
    if !enabled {
        return Ok(None);
    }
    GovernorConfigBuilder::default()
        .const_period(refill_period(per_minute))
        .burst_size(per_minute)
        .finish()
        .map(Some)
        .ok_or_else(|| {
            anyhow!(
                "security.rate_limit_per_minute is {per_minute}, but the rate limiter needs a value of at least 1"
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refill_period_follows_the_configured_limit() {
        assert_eq!(refill_period(60), Duration::from_secs(1));
        assert_eq!(refill_period(1), Duration::from_secs(60));
        assert_eq!(refill_period(120), Duration::from_millis(500));
        assert_eq!(refill_period(600), Duration::from_millis(100));
        assert_eq!(refill_period(u32::MAX), Duration::from_millis(1));
    }

    #[test]
    fn refill_never_exceeds_the_configured_rate() {
        for per_minute in [1u32, 7, 60, 70, 999, 40_000, 59_999, 60_000] {
            let period = refill_period(per_minute);
            let effective = 60_000_000_000f64 / period.as_nanos() as f64;
            assert!(
                effective <= f64::from(per_minute),
                "{per_minute}: {effective}"
            );
            // Close to the limit: one nanosecond of rounding at most.
            assert!(
                effective > f64::from(per_minute) * 0.999_999,
                "{per_minute}: {effective}"
            );
        }
        // 40000 per minute is 1.5 ms per slot, not the floored 1 ms (60000 per minute).
        assert_eq!(refill_period(40_000), Duration::from_micros(1500));
        // 70 per minute is 857142857.14 ns, rounded up.
        assert_eq!(refill_period(70), Duration::from_nanos(857_142_858));
        // Above 60000 per minute the 1 ms floor still holds the rate at or below the limit.
        assert!(60_000_000_000f64 / refill_period(100_000).as_nanos() as f64 <= 100_000.0);
    }

    #[test]
    fn disabled_limiter_is_not_built() {
        assert!(build(false, 60).unwrap().is_none());
        // Disabled wins even over a value that would otherwise be refused.
        assert!(build(false, 0).unwrap().is_none());
    }

    #[test]
    fn zero_limit_is_refused_when_enabled() {
        assert!(build(true, 0).is_err());
    }

    #[test]
    fn burst_equals_the_limit_and_the_next_request_is_refused() {
        let config = build(true, 5).unwrap().unwrap();
        let ip = "192.0.2.1".parse::<std::net::IpAddr>().unwrap();
        for i in 0..5 {
            assert!(config.limiter().check_key(&ip).is_ok(), "request {i}");
        }
        assert!(config.limiter().check_key(&ip).is_err());
        // Another address has its own bucket.
        let other = "192.0.2.2".parse::<std::net::IpAddr>().unwrap();
        assert!(config.limiter().check_key(&other).is_ok());
    }

    #[test]
    fn a_slot_refills_after_the_derived_period() {
        // 600 per minute = one slot every 100 ms; the old fixed 1 per second would still refuse.
        let config = build(true, 600).unwrap().unwrap();
        let ip = "192.0.2.3".parse::<std::net::IpAddr>().unwrap();
        for _ in 0..600 {
            assert!(config.limiter().check_key(&ip).is_ok());
        }
        assert!(config.limiter().check_key(&ip).is_err());
        std::thread::sleep(std::time::Duration::from_millis(250));
        assert!(config.limiter().check_key(&ip).is_ok());
    }
}

/// Edge cases of the limiter. The clock cannot be replaced: `build` returns a limiter on
/// governor's default monotonic clock and takes no clock argument, so "the wall clock goes
/// backwards" has no input here. That clock never moves back, which is what makes the
/// limiter safe against it; testing a backwards step would need a source change that lets
/// `build` take a clock.
#[cfg(test)]
mod edge_tests {
    use super::*;
    use std::net::IpAddr;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn a_limit_of_one_allows_one_request_and_then_refuses() {
        let config = build(true, 1).unwrap().unwrap();
        let ip: IpAddr = "198.51.100.1".parse().unwrap();
        assert!(config.limiter().check_key(&ip).is_ok());
        for _ in 0..3 {
            assert!(config.limiter().check_key(&ip).is_err());
        }
    }

    #[test]
    fn the_largest_limit_builds_without_panicking() {
        let config = build(true, u32::MAX).unwrap().unwrap();
        let ip: IpAddr = "198.51.100.2".parse().unwrap();
        assert!(config.limiter().check_key(&ip).is_ok());
    }

    #[test]
    fn a_burst_from_many_threads_never_passes_more_than_the_limit() {
        // 50 per minute refills one slot every 1.2 s, so a burst this short may gain
        // at most one or two slots on a slow machine.
        let config = build(true, 50).unwrap().unwrap();
        let ip: IpAddr = "198.51.100.3".parse().unwrap();
        let allowed = AtomicUsize::new(0);
        std::thread::scope(|s| {
            for _ in 0..8 {
                s.spawn(|| {
                    for _ in 0..20 {
                        if config.limiter().check_key(&ip).is_ok() {
                            allowed.fetch_add(1, Ordering::SeqCst);
                        }
                    }
                });
            }
        });
        let n = allowed.load(Ordering::SeqCst);
        assert!((50..=52).contains(&n), "allowed {n} of 160");
    }

    #[test]
    fn ipv4_and_ipv6_peers_have_separate_buckets() {
        let config = build(true, 1).unwrap().unwrap();
        let v4: IpAddr = "203.0.113.1".parse().unwrap();
        let v6: IpAddr = "2001:db8::1".parse().unwrap();
        assert!(config.limiter().check_key(&v4).is_ok());
        assert!(config.limiter().check_key(&v4).is_err());
        assert!(config.limiter().check_key(&v6).is_ok());
    }
}
