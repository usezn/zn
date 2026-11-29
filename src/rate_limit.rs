//! Request rate limiter for the management API.
//!
//! The limiter keeps one bucket per peer IP address and runs before authentication, so it is a
//! coarse guard against a single noisy address, not a per-user quota: clients that share an
//! address (local processes on 127.0.0.1, users behind one proxy) share a bucket.
//! `security.rate_limit_per_minute` sets both the bucket size (the burst) and the refill rate:
//! one request slot comes back every `60000 / rate_limit_per_minute` milliseconds, so a client
//! that keeps sending is held to that many requests per minute on average.
//! `security.rate_limit_enabled = false` turns the limiter off.

use anyhow::{anyhow, Result};
use tower_governor::governor::{GovernorConfig, GovernorConfigBuilder};
use tower_governor::key_extractor::PeerIpKeyExtractor;

use governor::middleware::NoOpMiddleware;

pub type ApiRateLimitConfig = GovernorConfig<PeerIpKeyExtractor, NoOpMiddleware>;

/// Milliseconds between two refilled request slots for a limit per minute (at least 1 ms, so
/// limits above 60000 per minute are capped at 1000 requests per second).
pub fn refill_period_ms(per_minute: u32) -> u64 {
    (60_000u64 / u64::from(per_minute.max(1))).max(1)
}

/// Builds the limiter from the security settings; `None` when rate limiting is disabled.
pub fn build(enabled: bool, per_minute: u32) -> Result<Option<ApiRateLimitConfig>> {
    if !enabled {
        return Ok(None);
    }
    GovernorConfigBuilder::default()
        .per_millisecond(refill_period_ms(per_minute))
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
        assert_eq!(refill_period_ms(60), 1000);
        assert_eq!(refill_period_ms(1), 60_000);
        assert_eq!(refill_period_ms(120), 500);
        assert_eq!(refill_period_ms(600), 100);
        assert_eq!(refill_period_ms(u32::MAX), 1);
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
