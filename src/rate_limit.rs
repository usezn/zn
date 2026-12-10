//! Request rate limiter for the management API.
//!
//! There are two budgets, so that callers without a valid key cannot use up the budget of
//! callers with one:
//!
//! * Requests that pass authentication are limited per authenticated principal (the tenant id
//!   of the API key or JWT), after authentication. Clients that share an address (local
//!   processes on 127.0.0.1, users behind one proxy) do not share a bucket, and a flood of
//!   unauthenticated requests never spends it.
//! * Requests that fail authentication (401) are limited per peer IP address, in a separate and
//!   small bucket: a client that keeps sending bad or missing keys gets 429 once it has used it
//!   up. A request with a valid key is never counted here, so a failed-key flood from the same
//!   address cannot lock out a keyed client.
//!
//! `security.rate_limit_per_minute` sets the size (the burst) and the refill rate of the keyed
//! bucket: one request slot comes back every `60 s / rate_limit_per_minute` (rounded up to the
//! next nanosecond, never below 1 ms), so a client that keeps sending is held to at most that
//! many requests per minute on average. The failed-authentication bucket uses the same limit,
//! capped at [`FAILED_AUTH_PER_MINUTE`].
//! `security.rate_limit_enabled = false` turns both limiters off.

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, Result};
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use tower_governor::errors::GovernorError;
use tower_governor::governor::{GovernorConfig, GovernorConfigBuilder};
use tower_governor::key_extractor::{KeyExtractor, PeerIpKeyExtractor};

use governor::middleware::NoOpMiddleware;

use crate::tenants::TenantContext;

/// Most failed-authentication requests per minute (and burst) one address is allowed.
pub const FAILED_AUTH_PER_MINUTE: u32 = 10;

/// Key of the post-authentication limiter: the authenticated principal, or the peer address
/// when no principal is attached (authentication is not required).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PrincipalKeyExtractor;

impl KeyExtractor for PrincipalKeyExtractor {
    type Key = String;

    fn extract<T>(&self, req: &axum::http::Request<T>) -> Result<Self::Key, GovernorError> {
        if let Some(ctx) = req.extensions().get::<TenantContext>() {
            return Ok(format!("principal:{}", ctx.id));
        }
        PeerIpKeyExtractor.extract(req).map(|ip| format!("ip:{ip}"))
    }
}

pub type KeyedLimitConfig = GovernorConfig<PrincipalKeyExtractor, NoOpMiddleware>;
pub type FailedAuthLimitConfig = GovernorConfig<PeerIpKeyExtractor, NoOpMiddleware>;

/// Both limiters of the management API.
pub struct ApiRateLimitConfig {
    keyed: Arc<KeyedLimitConfig>,
    failed_auth: FailedAuthLimitConfig,
    failed_period: Duration,
}

impl ApiRateLimitConfig {
    /// The per-principal limiter that runs after authentication (the layer's config).
    pub fn keyed(&self) -> &Arc<KeyedLimitConfig> {
        &self.keyed
    }

    /// The per-address limiter that only counts requests that failed authentication.
    pub fn failed_auth(&self) -> &FailedAuthLimitConfig {
        &self.failed_auth
    }
}

/// Time between two refilled request slots for a limit per minute. The period is computed in
/// nanoseconds and rounded up, so the effective rate never exceeds the configured limit. It is
/// never below 1 ms, so limits above 60000 per minute are capped at 1000 requests per second.
pub fn refill_period(per_minute: u32) -> Duration {
    let per_minute = u64::from(per_minute.max(1));
    let nanos = 60_000_000_000u64.div_ceil(per_minute);
    Duration::from_nanos(nanos).max(Duration::from_millis(1))
}

/// Builds the limiters from the security settings; `None` when rate limiting is disabled.
pub fn build(enabled: bool, per_minute: u32) -> Result<Option<ApiRateLimitConfig>> {
    if !enabled {
        return Ok(None);
    }
    let refused = || {
        anyhow!(
            "security.rate_limit_per_minute is {per_minute}, but the rate limiter needs a value of at least 1"
        )
    };
    let keyed = GovernorConfigBuilder::default()
        .const_period(refill_period(per_minute))
        .burst_size(per_minute)
        .key_extractor(PrincipalKeyExtractor)
        .finish()
        .map(Arc::new)
        .ok_or_else(refused)?;
    let failed_per_minute = per_minute.min(FAILED_AUTH_PER_MINUTE);
    let failed_period = refill_period(failed_per_minute);
    let failed_auth = GovernorConfigBuilder::default()
        .const_period(failed_period)
        .burst_size(failed_per_minute)
        .finish()
        .ok_or_else(refused)?;
    Ok(Some(ApiRateLimitConfig {
        keyed,
        failed_auth,
        failed_period,
    }))
}

/// Middleware placed before authentication: lets the request through and, when authentication
/// answers 401, charges the failed-authentication bucket of the peer address. Once that is
/// used up, the 401 becomes a 429 (same shape as the other limiter: `Retry-After` and a
/// plain-text body). Requests that authenticate never touch this bucket.
pub async fn failed_auth_limit(
    State(config): State<Arc<ApiRateLimitConfig>>,
    request: Request,
    next: Next,
) -> Response {
    let ip: Option<IpAddr> = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|c| c.0.ip());
    let response = next.run(request).await;
    if response.status() != StatusCode::UNAUTHORIZED {
        return response;
    }
    let Some(ip) = ip else {
        return response;
    };
    if config.failed_auth.limiter().check_key(&ip).is_ok() {
        return response;
    }
    let wait = config.failed_period.as_secs().max(1);
    let mut headers = HeaderMap::new();
    if let Ok(v) = HeaderValue::from_str(&wait.to_string()) {
        headers.insert(header::RETRY_AFTER, v.clone());
        headers.insert("x-ratelimit-after", v);
    }
    GovernorError::TooManyRequests {
        wait_time: wait,
        headers: Some(headers),
    }
    .into_response()
    .map(axum::body::Body::from)
    .into_response()
}

/// How often keys of idle principals and addresses are dropped from the limiters.
pub const CLEANUP_INTERVAL: Duration = Duration::from_secs(60);

/// Drops the buckets of principals and addresses that have been idle long enough to be full
/// again, so the tables do not grow with every key ever seen. Returns how many remain.
pub fn cleanup(config: &ApiRateLimitConfig) -> usize {
    let keyed = config.keyed.limiter();
    keyed.retain_recent();
    keyed.shrink_to_fit();
    let failed = config.failed_auth.limiter();
    failed.retain_recent();
    failed.shrink_to_fit();
    keyed.len() + failed.len()
}

/// Runs [`cleanup`] on a timer for the life of the process. Needs a Tokio runtime.
pub fn spawn_cleanup(config: &ApiRateLimitConfig) {
    let keyed = config.keyed.limiter().clone();
    let failed = config.failed_auth.limiter().clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(CLEANUP_INTERVAL);
        tick.tick().await;
        loop {
            tick.tick().await;
            keyed.retain_recent();
            keyed.shrink_to_fit();
            failed.retain_recent();
            failed.shrink_to_fit();
        }
    });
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
        let key = "principal:tenant-a".to_string();
        for i in 0..5 {
            assert!(
                config.keyed().limiter().check_key(&key).is_ok(),
                "request {i}"
            );
        }
        assert!(config.keyed().limiter().check_key(&key).is_err());
        // Another principal has its own bucket.
        let other = "principal:tenant-b".to_string();
        assert!(config.keyed().limiter().check_key(&other).is_ok());
    }

    #[test]
    fn failed_auth_bucket_is_small_and_separate() {
        let config = build(true, 600).unwrap().unwrap();
        let ip = "192.0.2.1".parse::<IpAddr>().unwrap();
        for i in 0..FAILED_AUTH_PER_MINUTE {
            assert!(config.failed_auth().limiter().check_key(&ip).is_ok(), "{i}");
        }
        assert!(config.failed_auth().limiter().check_key(&ip).is_err());
        // The keyed bucket of the same address is untouched.
        assert!(config
            .keyed()
            .limiter()
            .check_key(&format!("ip:{ip}"))
            .is_ok());
    }

    #[test]
    fn cleanup_drops_idle_keys_and_keeps_active_ones() {
        // One slot every 100 ms.
        let config = build(true, 600).unwrap().unwrap();
        for i in 0..50u8 {
            let key = format!("ip:192.0.2.{i}");
            assert!(config.keyed().limiter().check_key(&key).is_ok());
        }
        assert_eq!(config.keyed().limiter().len(), 50);
        std::thread::sleep(std::time::Duration::from_millis(300));
        let busy = "ip:198.51.100.1".to_string();
        for _ in 0..600 {
            assert!(config.keyed().limiter().check_key(&busy).is_ok());
        }
        assert_eq!(cleanup(&config), 1);
        // The busy key keeps its used-up bucket.
        assert!(config.keyed().limiter().check_key(&busy).is_err());
    }

    #[test]
    fn a_slot_refills_after_the_derived_period() {
        // 600 per minute = one slot every 100 ms; the old fixed 1 per second would still refuse.
        let config = build(true, 600).unwrap().unwrap();
        let key = "ip:192.0.2.3".to_string();
        for _ in 0..600 {
            assert!(config.keyed().limiter().check_key(&key).is_ok());
        }
        assert!(config.keyed().limiter().check_key(&key).is_err());
        std::thread::sleep(std::time::Duration::from_millis(250));
        assert!(config.keyed().limiter().check_key(&key).is_ok());
    }
}
