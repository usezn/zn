//! The management API's limiters keep unauthenticated callers from using up the budget of
//! keyed ones: requests that fail authentication spend a small per-address budget of their own,
//! and requests with a valid key are limited per principal, after authentication.
//! Addresses are documentation or loopback values; the API key is a fake one.

use axum::{middleware, routing::get, Extension, Router};
use std::net::SocketAddr;
use std::sync::Arc;
use tokio::net::TcpListener;
use tower_governor::GovernorLayer;
use zn::auth::{api_key_auth, AuthConfig};
use zn::rate_limit::{self, FAILED_AUTH_PER_MINUTE};

const KEY: &str = "fake-key-for-rate-limit-tests-only";
const OTHER_KEY: &str = "fake-other-key-for-rate-limit-tests-only";

/// Serves the same layer order as `zn start`: failed-auth limiter, authentication, keyed limiter.
async fn serve(per_minute: u32) -> String {
    let limits = Arc::new(rate_limit::build(true, per_minute).unwrap().unwrap());
    let auth = Arc::new(AuthConfig::new(Some(KEY.to_string()), None));
    let keyed = limits.keyed().clone();
    let app = Router::new()
        .route("/api/v1/health", get(|| async { "ok" }))
        .layer(GovernorLayer::new(keyed))
        .layer(middleware::from_fn(api_key_auth))
        .layer(Extension(auth))
        .layer(middleware::from_fn_with_state(
            limits,
            rate_limit::failed_auth_limit,
        ));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap();
    });
    format!("http://{addr}/api/v1/health")
}

async fn status(url: &str, key: Option<&str>) -> (u16, bool) {
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let mut req = client.get(url);
    if let Some(k) = key {
        req = req.header("Authorization", format!("Bearer {k}"));
    }
    let resp = req.send().await.unwrap();
    let retry_after = resp.headers().contains_key("retry-after");
    (resp.status().as_u16(), retry_after)
}

#[tokio::test]
async fn unauthenticated_flood_does_not_lock_out_a_keyed_client() {
    let url = serve(60).await;
    let mut unauthorized = 0;
    let mut limited = 0;
    for _ in 0..70 {
        match status(&url, None).await.0 {
            401 => unauthorized += 1,
            429 => limited += 1,
            other => panic!("unexpected status {other}"),
        }
    }
    assert_eq!(unauthorized, FAILED_AUTH_PER_MINUTE);
    assert_eq!(limited, 70 - FAILED_AUTH_PER_MINUTE);
    // The same address, with the valid key, still gets through.
    assert_eq!(status(&url, Some(KEY)).await.0, 200);
}

#[tokio::test]
async fn wrong_keys_are_limited_on_their_own_bucket() {
    let url = serve(60).await;
    for _ in 0..FAILED_AUTH_PER_MINUTE {
        assert_eq!(status(&url, Some(OTHER_KEY)).await.0, 401);
    }
    let (code, retry_after) = status(&url, Some(OTHER_KEY)).await;
    assert_eq!(code, 429);
    assert!(retry_after);
}

#[tokio::test]
async fn keyed_clients_are_still_limited_by_their_own_budget() {
    let url = serve(5).await;
    for i in 0..5 {
        assert_eq!(status(&url, Some(KEY)).await.0, 200, "request {i}");
    }
    let (code, retry_after) = status(&url, Some(KEY)).await;
    assert_eq!(code, 429);
    assert!(retry_after);
}
