//! Concurrency and rate limits for MCP WebSocket message processing.
//!
//! The upgrade is rate limited like any HTTP request, but once a socket is open
//! one client could send messages without bound, and many clients could each
//! hold a large message in flight at once. Two limits close that gap:
//!
//! * a gateway-wide cap on messages being processed at the same time (the
//!   others wait their turn, so memory stays bounded), and
//! * a per-connection message rate (a token bucket); a client over it is
//!   closed with a policy-violation close code.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

/// Close code sent when a client exceeds its message rate (RFC 6455 "policy violation").
pub const CLOSE_RATE_LIMITED: u16 = 1008;
/// Close code sent when the gateway is too busy to process a message in time.
pub const CLOSE_TRY_AGAIN_LATER: u16 = 1013;
/// Reason text sent with [`CLOSE_RATE_LIMITED`].
pub const RATE_LIMITED_REASON: &str = "message rate limit exceeded";
/// Reason text sent with [`CLOSE_TRY_AGAIN_LATER`].
pub const BUSY_REASON: &str = "gateway busy, try again later";

/// How long a message waits for a processing slot before the connection is closed.
const SLOT_WAIT: Duration = Duration::from_secs(30);

/// Gateway-wide limits, shared by every WebSocket connection.
#[derive(Clone)]
pub struct WsLimits {
    inflight: Arc<Semaphore>,
    per_second: u32,
}

impl WsLimits {
    /// `max_inflight` messages are processed at once; each connection may send
    /// `per_second` messages per second (a burst of the same size is allowed).
    /// A value of 0 means the default; a value above what a semaphore can hold is lowered to
    /// that (config validation refuses such values earlier, so this only keeps a direct caller
    /// from panicking).
    pub fn new(max_inflight: usize, per_second: u32) -> Self {
        let max_inflight = if max_inflight == 0 {
            crate::config::DEFAULT_WS_MAX_INFLIGHT_MESSAGES
        } else {
            max_inflight.min(Semaphore::MAX_PERMITS)
        };
        let per_second = if per_second == 0 {
            crate::config::DEFAULT_WS_MAX_MESSAGES_PER_SECOND
        } else {
            per_second
        };
        Self {
            inflight: Arc::new(Semaphore::new(max_inflight)),
            per_second,
        }
    }

    pub fn from_server(server: &crate::config::ServerConfig) -> Self {
        Self::new(
            server.ws_max_inflight_messages,
            server.ws_max_messages_per_second,
        )
    }

    /// A fresh rate bucket for one connection.
    pub fn connection_rate(&self) -> MessageRate {
        MessageRate::new(self.per_second)
    }

    /// Wait for a processing slot. `None` when none frees up in time.
    pub async fn acquire(&self) -> Option<OwnedSemaphorePermit> {
        tokio::time::timeout(SLOT_WAIT, self.inflight.clone().acquire_owned())
            .await
            .ok()
            .and_then(Result::ok)
    }

    /// Slots currently free (for tests and diagnostics).
    pub fn available(&self) -> usize {
        self.inflight.available_permits()
    }
}

/// Token bucket for one connection: refills `per_second` tokens a second, holds at most
/// `per_second`.
pub struct MessageRate {
    per_second: f64,
    state: Mutex<(f64, Instant)>,
}

impl MessageRate {
    pub fn new(per_second: u32) -> Self {
        let cap = per_second.max(1) as f64;
        Self {
            per_second: cap,
            state: Mutex::new((cap, Instant::now())),
        }
    }

    /// Take one token; false when the connection is over its rate.
    pub fn allow(&self) -> bool {
        self.allow_at(Instant::now())
    }

    fn allow_at(&self, now: Instant) -> bool {
        let mut s = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let elapsed = now.saturating_duration_since(s.1).as_secs_f64();
        s.0 = (s.0 + elapsed * self.per_second).min(self.per_second);
        s.1 = now;
        if s.0 >= 1.0 {
            s.0 -= 1.0;
            true
        } else {
            false
        }
    }
}

/// Serve one WebSocket connection under the limits. Each text message goes to `process`
/// while it holds a processing slot; a reply, when there is one, is sent back. A client over
/// its message rate (every frame but close counts), or a message that gets no slot in time, ends the connection with a close
/// frame carrying one of the codes above.
pub async fn serve<F, Fut>(socket: axum::extract::ws::WebSocket, limits: WsLimits, mut process: F)
where
    F: FnMut(String) -> Fut,
    Fut: std::future::Future<Output = Option<String>>,
{
    use axum::extract::ws::{CloseFrame, Message};
    use futures::{SinkExt, StreamExt};

    let (mut sender, mut receiver) = socket.split();
    let rate = limits.connection_rate();

    while let Some(Ok(msg)) = receiver.next().await {
        // Only close frames are not charged. Every other message (text, binary, ping and pong)
        // takes a token before anything else, so frames the gateway discards still count.
        let charged = !matches!(msg, Message::Close(_));
        let over_rate = charged && !rate.allow();
        let text = match msg {
            Message::Text(text) => Some(text),
            _ => None,
        };
        let close = if over_rate {
            Some((CLOSE_RATE_LIMITED, RATE_LIMITED_REASON))
        } else {
            None
        };
        // Only text messages are processed; other frames end here once the rate check passed.
        if close.is_none() && text.is_none() {
            continue;
        }
        let permit = if close.is_none() {
            limits.acquire().await
        } else {
            None
        };
        if close.is_some() || permit.is_none() {
            let (code, reason) = close.unwrap_or((CLOSE_TRY_AGAIN_LATER, BUSY_REASON));
            tracing::warn!("WS connection closed: {}", reason);
            let _ = sender
                .send(Message::Close(Some(CloseFrame {
                    code,
                    reason: reason.into(),
                })))
                .await;
            break;
        }
        let Some(text) = text else { break };
        let reply = process(text.to_string()).await;
        drop(permit);
        if let Some(response) = reply {
            if let Err(e) = sender.send(Message::Text(response.into())).await {
                tracing::error!("WS send error: {}", e);
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rate_allows_a_burst_then_refuses_then_refills() {
        let r = MessageRate::new(5);
        let t0 = Instant::now();
        for _ in 0..5 {
            assert!(r.allow_at(t0));
        }
        assert!(!r.allow_at(t0));
        assert!(!r.allow_at(t0 + Duration::from_millis(100)));
        assert!(r.allow_at(t0 + Duration::from_millis(250)));
        // A long pause never banks more than one second of tokens.
        let later = t0 + Duration::from_secs(600);
        for _ in 0..5 {
            assert!(r.allow_at(later));
        }
        assert!(!r.allow_at(later));
    }

    #[test]
    fn zero_means_the_default() {
        let l = WsLimits::new(0, 0);
        assert_eq!(
            l.available(),
            crate::config::DEFAULT_WS_MAX_INFLIGHT_MESSAGES
        );
        assert_eq!(
            l.per_second,
            crate::config::DEFAULT_WS_MAX_MESSAGES_PER_SECOND
        );
    }

    #[tokio::test]
    async fn slots_are_bounded_and_released() {
        let l = WsLimits::new(2, 10);
        let a = l.acquire().await.unwrap();
        let _b = l.acquire().await.unwrap();
        assert_eq!(l.available(), 0);
        let waiter = {
            let l = l.clone();
            tokio::spawn(async move { l.acquire().await.is_some() })
        };
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!waiter.is_finished(), "a third message must wait");
        drop(a);
        assert!(waiter.await.unwrap());
    }

    use axum::{extract::ws::WebSocketUpgrade, response::IntoResponse, routing::get, Router};
    use futures::{SinkExt, StreamExt};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio_tungstenite::tungstenite::Message as ClientMessage;

    /// A server whose processing step sleeps and records how many run at once.
    async fn spawn(limits: WsLimits, now: Arc<AtomicUsize>, peak: Arc<AtomicUsize>) -> String {
        let app = Router::new().route(
            "/ws",
            get(move |ws: WebSocketUpgrade| {
                let (limits, now, peak) = (limits.clone(), now.clone(), peak.clone());
                async move {
                    ws.on_upgrade(move |socket| {
                        serve(socket, limits, move |text| {
                            let (now, peak) = (now.clone(), peak.clone());
                            async move {
                                let n = now.fetch_add(1, Ordering::SeqCst) + 1;
                                peak.fetch_max(n, Ordering::SeqCst);
                                tokio::time::sleep(Duration::from_millis(100)).await;
                                now.fetch_sub(1, Ordering::SeqCst);
                                Some(text)
                            }
                        })
                    })
                    .into_response()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        format!("ws://{addr}/ws")
    }

    #[tokio::test]
    async fn a_connection_over_its_rate_is_closed_with_1008() {
        let (now, peak) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let url = spawn(WsLimits::new(8, 3), now, peak).await;
        let (mut ws, _) = tokio_tungstenite::connect_async(url).await.unwrap();
        for i in 0..10 {
            if ws.send(ClientMessage::text(format!("m{i}"))).await.is_err() {
                break;
            }
        }
        let mut replies = 0;
        let mut code = None;
        let _ = tokio::time::timeout(Duration::from_secs(5), async {
            while let Some(Ok(m)) = ws.next().await {
                match m {
                    ClientMessage::Text(_) => replies += 1,
                    ClientMessage::Close(Some(f)) => {
                        code = Some((u16::from(f.code), f.reason.to_string()));
                        break;
                    }
                    _ => {}
                }
            }
        })
        .await;
        assert_eq!(replies, 3, "only the burst is answered");
        assert_eq!(code, Some((1008, RATE_LIMITED_REASON.to_string())));
    }

    #[tokio::test]
    async fn binary_frames_count_against_the_rate() {
        let (now, peak) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let url = spawn(WsLimits::new(8, 3), now, peak).await;
        let (mut ws, _) = tokio_tungstenite::connect_async(url).await.unwrap();
        for _ in 0..10 {
            if ws.send(ClientMessage::binary(vec![0u8; 16])).await.is_err() {
                break;
            }
        }
        let mut code = None;
        let mut replies = 0;
        let _ = tokio::time::timeout(Duration::from_secs(5), async {
            while let Some(Ok(m)) = ws.next().await {
                match m {
                    ClientMessage::Text(_) => replies += 1,
                    ClientMessage::Close(Some(f)) => {
                        code = Some((u16::from(f.code), f.reason.to_string()));
                        break;
                    }
                    _ => {}
                }
            }
        })
        .await;
        assert_eq!(replies, 0, "binary frames are never processed");
        assert_eq!(code, Some((1008, RATE_LIMITED_REASON.to_string())));
    }

    #[tokio::test]
    async fn a_ping_flood_is_closed_but_normal_keep_alive_is_not() {
        let (now, peak) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let url = spawn(WsLimits::new(8, 3), now, peak).await;
        let (mut ws, _) = tokio_tungstenite::connect_async(url).await.unwrap();
        // A couple of pings within the burst keep the connection open and still get text through.
        ws.send(ClientMessage::Ping(vec![1].into())).await.unwrap();
        ws.send(ClientMessage::text("hi")).await.unwrap();
        let reply = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                match ws.next().await {
                    Some(Ok(ClientMessage::Text(t))) => break Some(t.to_string()),
                    Some(Ok(_)) => {}
                    _ => break None,
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(reply.as_deref(), Some("hi"));
        for _ in 0..10 {
            if ws.send(ClientMessage::Ping(vec![0].into())).await.is_err() {
                break;
            }
        }
        let mut code = None;
        let _ = tokio::time::timeout(Duration::from_secs(5), async {
            while let Some(Ok(m)) = ws.next().await {
                if let ClientMessage::Close(Some(f)) = m {
                    code = Some(u16::from(f.code));
                    break;
                }
            }
        })
        .await;
        assert_eq!(code, Some(1008));
    }

    #[tokio::test]
    async fn an_unsolicited_pong_flood_is_closed_with_1008() {
        let (now, peak) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let url = spawn(WsLimits::new(8, 3), now, peak).await;
        let (mut ws, _) = tokio_tungstenite::connect_async(url).await.unwrap();
        for _ in 0..10 {
            if ws.send(ClientMessage::Pong(vec![0].into())).await.is_err() {
                break;
            }
        }
        let mut code = None;
        let _ = tokio::time::timeout(Duration::from_secs(5), async {
            while let Some(Ok(m)) = ws.next().await {
                if let ClientMessage::Close(Some(f)) = m {
                    code = Some(u16::from(f.code));
                    break;
                }
            }
        })
        .await;
        assert_eq!(code, Some(1008));
    }

    #[tokio::test]
    async fn messages_in_flight_never_exceed_the_cap() {
        let (now, peak) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let url = spawn(WsLimits::new(2, 50), now, peak.clone()).await;
        let mut tasks = Vec::new();
        for c in 0..8 {
            let url = url.clone();
            tasks.push(tokio::spawn(async move {
                let (mut ws, _) = tokio_tungstenite::connect_async(url).await.unwrap();
                ws.send(ClientMessage::text(format!("c{c}"))).await.unwrap();
                let reply = tokio::time::timeout(Duration::from_secs(10), ws.next())
                    .await
                    .unwrap();
                matches!(reply, Some(Ok(ClientMessage::Text(_))))
            }));
        }
        for t in tasks {
            assert!(t.await.unwrap(), "every message is still answered");
        }
        let peak = peak.load(Ordering::SeqCst);
        assert!((1..=2).contains(&peak), "peak concurrency was {peak}");
    }

    #[test]
    fn a_rate_of_zero_is_a_rate_of_one() {
        let r = MessageRate::new(0);
        let t0 = Instant::now();
        assert!(r.allow_at(t0));
        assert!(!r.allow_at(t0));
        assert!(r.allow_at(t0 + Duration::from_secs(1)));
    }

    #[test]
    fn a_burst_of_exactly_the_rate_passes_and_one_more_is_refused() {
        for per_second in [1u32, 2, 50, 1000] {
            let r = MessageRate::new(per_second);
            let t0 = Instant::now();
            for i in 0..per_second {
                assert!(r.allow_at(t0), "rate {per_second}, message {i}");
            }
            assert!(!r.allow_at(t0), "rate {per_second}, one over the burst");
        }
    }

    #[test]
    fn the_largest_rate_does_not_overflow() {
        let r = MessageRate::new(u32::MAX);
        let t0 = Instant::now();
        for _ in 0..1000 {
            assert!(r.allow_at(t0));
        }
        assert!(r.allow_at(t0 + Duration::from_secs(3600)));
    }

    #[test]
    fn a_token_comes_back_after_one_period_and_not_before() {
        // 4 a second: one token every 250 ms (exact in binary floating point).
        let drained = || {
            let r = MessageRate::new(4);
            let t0 = Instant::now();
            for _ in 0..4 {
                assert!(r.allow_at(t0));
            }
            (r, t0)
        };
        let (r, t0) = drained();
        assert!(!r.allow_at(t0 + Duration::from_millis(249)));
        let (r, t0) = drained();
        assert!(r.allow_at(t0 + Duration::from_millis(250)));
        // That one token is spent; a second needs another period.
        assert!(!r.allow_at(t0 + Duration::from_millis(250)));
    }

    #[test]
    fn a_time_that_goes_backwards_does_not_panic_or_refill() {
        let r = MessageRate::new(1);
        let t0 = Instant::now() + Duration::from_secs(10);
        assert!(r.allow_at(t0));
        assert!(!r.allow_at(t0 - Duration::from_secs(5)));
        assert!(!r.allow_at(t0 - Duration::from_secs(5)));
    }

    #[test]
    fn each_connection_gets_its_own_bucket() {
        let l = WsLimits::new(1, 2);
        let (a, b) = (l.connection_rate(), l.connection_rate());
        let t0 = Instant::now();
        assert!(a.allow_at(t0));
        assert!(a.allow_at(t0));
        assert!(!a.allow_at(t0));
        assert!(b.allow_at(t0), "another connection is not charged");
    }

    #[test]
    fn only_the_zero_value_falls_back_to_its_default() {
        let l = WsLimits::new(0, 7);
        assert_eq!(
            l.available(),
            crate::config::DEFAULT_WS_MAX_INFLIGHT_MESSAGES
        );
        assert_eq!(l.per_second, 7);
        let l = WsLimits::new(3, 0);
        assert_eq!(l.available(), 3);
        assert_eq!(
            l.per_second,
            crate::config::DEFAULT_WS_MAX_MESSAGES_PER_SECOND
        );
        let l = WsLimits::new(1, 1);
        assert_eq!(l.available(), 1);
        assert_eq!(l.per_second, 1);
    }

    #[tokio::test]
    async fn a_limit_of_one_slot_allows_exactly_one_and_gives_it_back() {
        let l = WsLimits::new(1, 10);
        let p = l.acquire().await.unwrap();
        assert_eq!(l.available(), 0);
        drop(p);
        assert_eq!(l.available(), 1);
        let _again = l.acquire().await.unwrap();
        assert_eq!(l.available(), 0);
    }

    /// Releasing every slot restores the exact count: nothing leaks and nothing is created.
    #[tokio::test]
    async fn releasing_every_slot_restores_the_count() {
        let l = WsLimits::new(3, 10);
        let permits = [
            l.acquire().await.unwrap(),
            l.acquire().await.unwrap(),
            l.acquire().await.unwrap(),
        ];
        assert_eq!(l.available(), 0);
        drop(permits);
        assert_eq!(l.available(), 3);
    }

    #[test]
    fn the_largest_slot_count_the_semaphore_allows_is_accepted() {
        let l = WsLimits::new(Semaphore::MAX_PERMITS, 1);
        assert_eq!(l.available(), Semaphore::MAX_PERMITS);
    }

    /// A configured cap above what a semaphore can hold must not bring the gateway down.
    #[test]
    fn a_slot_count_above_the_semaphore_maximum_does_not_panic() {
        let result = std::panic::catch_unwind(|| WsLimits::new(Semaphore::MAX_PERMITS + 1, 1));
        assert!(result.is_ok(), "WsLimits::new panicked");
        let result = std::panic::catch_unwind(|| WsLimits::new(usize::MAX, 1));
        assert!(result.is_ok(), "WsLimits::new panicked");
    }
}
