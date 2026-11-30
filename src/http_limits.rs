//! Limits for the management API's HTTP server: how long a client may take to send its headers and body,
//! how many connections are served at once, and how long a connection may sit idle or stuck.
//!
//! `axum::serve` sets none of these, so a client that sends half a request and goes silent (or opens a few
//! hundred idle sockets) held a connection, and a file descriptor, for as long as it liked. This module
//! runs the same router on hyper directly, with the limits applied:
//!
//! - **Header and body timeouts**: a slow request is cut. The body has an idle limit (a stalled upload) and
//!   a total limit (a client that sends one byte at a time cannot hold a slot for long).
//! - **Per-address cap**: one client IP cannot take every slot; at its own limit it replaces its oldest
//!   idle connection or is refused.
//! - **Connection cap, with room for real clients**: at the cap, a new connection takes the place of the
//!   oldest idle connection, preferring one that has not yet had a request answered successfully (a socket
//!   that only connected, or whose requests were all refused). A connection that is answering a request is
//!   never evicted; a served connection that is merely idle (keep-alive) can be, so idle sockets cannot
//!   keep the dashboard out, however they got their first 200.
//! - **Streams do not pin slots**: a response stream (SSE) counts as in flight for as long as it is open, up to
//!   `session_idle_timeout`. Each API key (or, without a key, each address) may hold `max_streams_per_key`
//!   streams; one more closes that key's oldest stream. And when every slot is taken and the only busy
//!   connections are streams, the oldest stream is closed to make room, so a few clients cannot hold the
//!   whole server with open streams. The client reconnects on its own.
//! - **Write timeout and idle time**: a peer that stops reading is cut after `write_timeout`, and a
//!   connection that has sent nothing for `session_idle_timeout` is closed. The second one is what ends an
//!   SSE stream or a WebSocket session nobody uses; the browser reconnects on its own.

use axum::{
    body::Body,
    extract::{ConnectInfo, Request, State},
    http::StatusCode,
    middleware::{self, Next},
    response::Response,
    Extension, Router,
};
use hyper::server::conn::http1;
use hyper_util::{
    rt::{TokioIo, TokioTimer},
    service::TowerToHyperService,
};
use std::{
    collections::BTreeMap,
    future::Future,
    io,
    net::{IpAddr, SocketAddr},
    pin::Pin,
    sync::{Arc, Mutex},
    task::{Context, Poll},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncWrite, ReadBuf},
    net::TcpListener,
    sync::{Notify, Semaphore},
    time::{sleep, Instant, Sleep},
};
use tower_http::timeout::TimeoutBody;

/// How long a client may take to send the request line and headers.
pub const HEADER_READ_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a request body may go without a new chunk before the request is failed.
pub const BODY_IDLE_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a client may take to send a whole request body, however steadily it sends. Together with
/// `HEADER_READ_TIMEOUT` it bounds the time a request can take to arrive.
pub const BODY_TOTAL_TIMEOUT: Duration = Duration::from_secs(60);
/// How many connections are served at once; more wait in the kernel's accept queue.
pub const MAX_CONNECTIONS: usize = 256;
/// How many of those one client IP address may hold.
pub const MAX_CONNECTIONS_PER_IP: usize = 32;
/// How long a write may stay blocked (a client that does not read) before the connection is closed.
pub const WRITE_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a connection may go without receiving a byte from the client before it is closed. It ends an
/// unused SSE stream or WebSocket session (15 minutes).
pub const SESSION_IDLE_TIMEOUT: Duration = Duration::from_secs(900);
/// How many response streams (SSE) one API key may hold open at once; one more closes its oldest.
pub const MAX_STREAMS_PER_KEY: usize = 8;

/// The limits. `Default` is what the gateway runs with; tests pass short values.
#[derive(Debug, Clone, Copy)]
pub struct ServeLimits {
    pub header_read_timeout: Duration,
    pub body_idle_timeout: Duration,
    pub body_total_timeout: Duration,
    pub max_connections: usize,
    pub max_connections_per_ip: usize,
    pub write_timeout: Duration,
    pub session_idle_timeout: Duration,
    pub max_streams_per_key: usize,
}

impl ServeLimits {
    pub const DEFAULT: ServeLimits = ServeLimits {
        header_read_timeout: HEADER_READ_TIMEOUT,
        body_idle_timeout: BODY_IDLE_TIMEOUT,
        body_total_timeout: BODY_TOTAL_TIMEOUT,
        max_connections: MAX_CONNECTIONS,
        max_connections_per_ip: MAX_CONNECTIONS_PER_IP,
        write_timeout: WRITE_TIMEOUT,
        session_idle_timeout: SESSION_IDLE_TIMEOUT,
        max_streams_per_key: MAX_STREAMS_PER_KEY,
    };

    /// The defaults, with the write timeout and idle time from the `server` settings (0 keeps the default).
    pub fn from_server(server: &crate::config::ServerConfig) -> Self {
        let secs = |v: u64, default: Duration| {
            if v == 0 {
                default
            } else {
                Duration::from_secs(v)
            }
        };
        Self {
            write_timeout: secs(server.write_timeout_secs, WRITE_TIMEOUT),
            session_idle_timeout: secs(server.session_idle_timeout_secs, SESSION_IDLE_TIMEOUT),
            body_total_timeout: secs(server.request_body_timeout_secs, BODY_TOTAL_TIMEOUT),
            max_connections_per_ip: if server.max_connections_per_ip == 0 {
                MAX_CONNECTIONS_PER_IP
            } else {
                server.max_connections_per_ip
            },
            ..Self::DEFAULT
        }
    }
}

impl Default for ServeLimits {
    fn default() -> Self {
        Self::DEFAULT
    }
}

/// Fail a request whose body stalls. The timer restarts on every chunk, so a large upload that keeps
/// moving is fine. It only wraps the request body: an upgraded WebSocket is not a body and is not cut.
async fn body_idle_timeout(State(idle): State<Duration>, req: Request, next: Next) -> Response {
    let (parts, body) = req.into_parts();
    let req = Request::from_parts(parts, Body::new(TimeoutBody::new(idle, body)));
    next.run(req).await
}

/// A request body with a deadline for the whole body. The idle timer restarts on every chunk and so
/// cannot stop a client that sends one byte every few seconds; this one does not restart.
struct TotalDeadlineBody {
    inner: Body,
    deadline: Pin<Box<Sleep>>,
}

impl hyper::body::Body for TotalDeadlineBody {
    type Data = axum::body::Bytes;
    type Error = axum::Error;

    fn poll_frame(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<hyper::body::Frame<Self::Data>, Self::Error>>> {
        let this = self.get_mut();
        // The deadline goes first: a client that keeps frames queued must not be able to skip it.
        if this.deadline.as_mut().poll(cx).is_ready() {
            return Poll::Ready(Some(Err(axum::Error::new(timed_out(
                "request body took too long to arrive",
            )))));
        }
        Pin::new(&mut this.inner).poll_frame(cx)
    }

    fn is_end_stream(&self) -> bool {
        self.inner.is_end_stream()
    }

    fn size_hint(&self) -> hyper::body::SizeHint {
        self.inner.size_hint()
    }
}

async fn body_total_timeout(State(total): State<Duration>, req: Request, next: Next) -> Response {
    let (parts, body) = req.into_parts();
    let body = Body::new(TotalDeadlineBody {
        inner: body,
        deadline: Box::pin(sleep(total)),
    });
    next.run(Request::from_parts(parts, body)).await
}

/// One open connection, as the cap sees it.
struct Entry {
    /// The client address, canonical (an IPv4-mapped IPv6 address counts as the IPv4 one).
    ip: IpAddr,
    notify: Arc<Notify>,
    /// Requests being answered right now, response body included. While it is above zero the connection
    /// is never evicted.
    in_flight: u32,
    /// A request of this connection has ended in a success.
    served: bool,
    /// Set while the connection is answering with a response stream: its start order and its owner (a
    /// hash of the API key, or of the address when no key was sent).
    stream: Option<StreamInfo>,
}

#[derive(Clone, Copy)]
struct StreamInfo {
    seq: u64,
    owner: u64,
}

/// The open connections, oldest first. When the cap is reached, a new connection takes the place of one
/// of the idle ones.
#[derive(Default)]
struct Registry {
    next_id: u64,
    next_stream: u64,
    conns: BTreeMap<u64, Entry>,
}

type SharedRegistry = Arc<Mutex<Registry>>;

fn lock(reg: &SharedRegistry) -> std::sync::MutexGuard<'_, Registry> {
    reg.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Tell the oldest idle connection to close: the oldest one never served if there is one, else the oldest
/// served one, else (so streams cannot hold every slot) the connection with the oldest open response
/// stream. A connection with any other request in flight is never picked. Returns false when none can go.
fn evict_oldest(reg: &SharedRegistry) -> bool {
    evict_oldest_matching(reg, None)
}

/// Like `evict_oldest`, but only among the connections of `ip` when it is given.
fn evict_oldest_matching(reg: &SharedRegistry, ip: Option<IpAddr>) -> bool {
    let mut g = lock(reg);
    let pick = |served: bool| {
        g.conns
            .iter()
            .find(|(_, e)| e.in_flight == 0 && e.served == served && ip.is_none_or(|ip| e.ip == ip))
            .map(|(id, _)| *id)
    };
    let oldest_stream = || {
        g.conns
            .iter()
            .filter(|(_, e)| e.in_flight == 1 && ip.is_none_or(|ip| e.ip == ip))
            .filter_map(|(id, e)| e.stream.map(|st| (st.seq, *id)))
            .min()
            .map(|(_, id)| id)
    };
    let Some(id) = pick(false).or_else(|| pick(true)).or_else(oldest_stream) else {
        return false;
    };
    if let Some(e) = g.conns.remove(&id) {
        e.notify.notify_one();
    }
    true
}

fn count_for(reg: &SharedRegistry, ip: IpAddr) -> usize {
    lock(reg).conns.values().filter(|e| e.ip == ip).count()
}

/// A connection's entry in the registry; it leaves the registry when dropped.
#[derive(Clone)]
struct ConnTag {
    id: u64,
    registry: SharedRegistry,
}

struct Unregister(ConnTag);

impl Drop for Unregister {
    fn drop(&mut self) {
        lock(&self.0.registry).conns.remove(&self.0.id);
    }
}

fn register(reg: &SharedRegistry, ip: IpAddr) -> (ConnTag, Arc<Notify>, Unregister) {
    let notify = Arc::new(Notify::new());
    let mut g = lock(reg);
    let id = g.next_id;
    g.next_id += 1;
    g.conns.insert(
        id,
        Entry {
            ip,
            notify: Arc::clone(&notify),
            in_flight: 0,
            served: false,
            stream: None,
        },
    );
    let tag = ConnTag {
        id,
        registry: Arc::clone(reg),
    };
    (tag.clone(), notify, Unregister(tag))
}

/// Marks a request as in flight until dropped (the response body is dropped with it).
struct InFlight(ConnTag);

impl InFlight {
    fn start(tag: &ConnTag) -> Self {
        if let Some(e) = lock(&tag.registry).conns.get_mut(&tag.id) {
            e.in_flight += 1;
        }
        Self(tag.clone())
    }
}

impl Drop for InFlight {
    fn drop(&mut self) {
        if let Some(e) = lock(&self.0.registry).conns.get_mut(&self.0.id) {
            e.in_flight = e.in_flight.saturating_sub(1);
            e.stream = None;
        }
    }
}

/// Who owns a stream: a hash of the credential the client sent (`X-API-Key`, `Authorization`, or the
/// `api_key` / `token` query parameter, the same places the authentication reads), or of the address when
/// there is none. The credential itself is not kept.
fn stream_owner(req: &Request, ip: Option<IpAddr>) -> u64 {
    use std::hash::{Hash, Hasher};
    let headers = req.headers();
    let credential = headers
        .get("x-api-key")
        .or_else(|| headers.get(axum::http::header::AUTHORIZATION))
        .and_then(|v| v.to_str().ok())
        .map(|v| v.trim().trim_start_matches("Bearer ").trim().to_string())
        .filter(|v| !v.is_empty())
        .or_else(|| {
            req.uri().query().and_then(|q| {
                q.split('&').find_map(|kv| {
                    let (k, v) = kv.split_once('=')?;
                    (k == "api_key" || k == "token").then(|| v.to_string())
                })
            })
        });
    let mut h = std::collections::hash_map::DefaultHasher::new();
    match credential {
        Some(c) => ("key", c).hash(&mut h),
        None => ("ip", ip).hash(&mut h),
    }
    h.finish()
}

/// A response stream has started on this connection. Records it, and closes the owner's oldest streams
/// while the owner holds more than `max` (this one stays).
fn begin_stream(tag: &ConnTag, owner: u64, max: usize) {
    let mut g = lock(&tag.registry);
    let seq = g.next_stream;
    g.next_stream += 1;
    match g.conns.get_mut(&tag.id) {
        Some(e) => e.stream = Some(StreamInfo { seq, owner }),
        None => return,
    }
    let max = max.max(1);
    loop {
        let mine: Vec<(u64, u64)> = g
            .conns
            .iter()
            .filter_map(|(id, e)| match e.stream {
                Some(st) if st.owner == owner => Some((st.seq, *id)),
                _ => None,
            })
            .collect();
        if mine.len() <= max {
            return;
        }
        let Some(&(_, oldest)) = mine.iter().min() else {
            return;
        };
        if oldest == tag.id {
            return;
        }
        if let Some(e) = g.conns.remove(&oldest) {
            e.notify.notify_one();
        }
    }
}

/// Keeps a connection safe from eviction while one of its requests is being answered, and notes when a
/// request ends in a 2xx, 3xx or 101 (a served connection is evicted only after the ones never served).
/// Authentication runs inside this layer, so a refused (401, 403), rate-limited (429) or malformed
/// request does not count as served.
async fn mark_served(
    State(max_streams): State<usize>,
    tag: Option<Extension<ConnTag>>,
    req: Request,
    next: Next,
) -> Response {
    let Some(Extension(tag)) = tag else {
        return next.run(req).await;
    };
    let guard = InFlight::start(&tag);
    let ip = lock(&tag.registry).conns.get(&tag.id).map(|e| e.ip);
    let owner = stream_owner(&req, ip);
    let response = next.run(req).await;
    let is_stream = response.status().is_success()
        && response
            .headers()
            .get(axum::http::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.starts_with("text/event-stream"));
    if is_stream {
        begin_stream(&tag, owner, max_streams);
    }
    let s = response.status();
    if s.is_success() || s.is_redirection() || s == StatusCode::SWITCHING_PROTOCOLS {
        if let Some(e) = lock(&tag.registry).conns.get_mut(&tag.id) {
            e.served = true;
        }
    }
    // The guard moves into the body, so a streamed response (SSE) counts as in flight until it ends.
    let (parts, body) = response.into_parts();
    Response::from_parts(
        parts,
        Body::new(GuardedBody {
            inner: body,
            _guard: guard,
        }),
    )
}

/// A response body that holds the in-flight guard until it is dropped. It forwards the size hint, so a
/// fixed-length response keeps its Content-Length instead of turning into a chunked one.
struct GuardedBody {
    inner: Body,
    _guard: InFlight,
}

impl hyper::body::Body for GuardedBody {
    type Data = axum::body::Bytes;
    type Error = axum::Error;

    fn poll_frame(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<hyper::body::Frame<Self::Data>, Self::Error>>> {
        Pin::new(&mut self.get_mut().inner).poll_frame(cx)
    }

    fn is_end_stream(&self) -> bool {
        self.inner.is_end_stream()
    }

    fn size_hint(&self) -> hyper::body::SizeHint {
        self.inner.size_hint()
    }
}

fn timed_out(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::TimedOut, what.to_string())
}

/// A socket with two timers. The idle timer restarts whenever a read returns; once it runs out, reads
/// and writes fail. The write timer starts when a write cannot make progress and fails the write if it
/// is still blocked after `write_for`.
struct LimitedIo<S> {
    inner: S,
    idle_for: Duration,
    write_for: Duration,
    idle: Pin<Box<Sleep>>,
    write: Option<Pin<Box<Sleep>>>,
}

impl<S> LimitedIo<S> {
    fn new(inner: S, idle_for: Duration, write_for: Duration) -> Self {
        Self {
            inner,
            idle_for,
            write_for,
            idle: Box::pin(sleep(idle_for)),
            write: None,
        }
    }

    fn idle_expired(&mut self, cx: &mut Context<'_>) -> bool {
        self.idle.as_mut().poll(cx).is_ready()
    }

    fn guard_write<T>(
        &mut self,
        cx: &mut Context<'_>,
        r: Poll<io::Result<T>>,
    ) -> Poll<io::Result<T>> {
        match r {
            Poll::Ready(v) => {
                self.write = None;
                Poll::Ready(v)
            }
            Poll::Pending => {
                let write_for = self.write_for;
                let timer = self.write.get_or_insert_with(|| Box::pin(sleep(write_for)));
                if timer.as_mut().poll(cx).is_ready() {
                    Poll::Ready(Err(timed_out("write timed out")))
                } else {
                    Poll::Pending
                }
            }
        }
    }
}

impl<S: AsyncRead + Unpin> AsyncRead for LimitedIo<S> {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        match Pin::new(&mut this.inner).poll_read(cx, buf) {
            Poll::Ready(r) => {
                this.idle.as_mut().reset(Instant::now() + this.idle_for);
                Poll::Ready(r)
            }
            Poll::Pending => {
                if this.idle_expired(cx) {
                    Poll::Ready(Err(timed_out("connection idle too long")))
                } else {
                    Poll::Pending
                }
            }
        }
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for LimitedIo<S> {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let this = self.get_mut();
        // A stream that only writes (SSE keep-alives) still reaches the idle check here.
        if this.idle_expired(cx) {
            return Poll::Ready(Err(timed_out("connection idle too long")));
        }
        let r = Pin::new(&mut this.inner).poll_write(cx, buf);
        this.guard_write(cx, r)
    }

    fn poll_write_vectored(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bufs: &[io::IoSlice<'_>],
    ) -> Poll<io::Result<usize>> {
        let this = self.get_mut();
        if this.idle_expired(cx) {
            return Poll::Ready(Err(timed_out("connection idle too long")));
        }
        let r = Pin::new(&mut this.inner).poll_write_vectored(cx, bufs);
        this.guard_write(cx, r)
    }

    fn is_write_vectored(&self) -> bool {
        self.inner.is_write_vectored()
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        let r = Pin::new(&mut this.inner).poll_flush(cx);
        this.guard_write(cx, r)
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        let r = Pin::new(&mut this.inner).poll_shutdown(cx);
        this.guard_write(cx, r)
    }
}

/// Serve `app` on `listener` until the task is dropped. Handlers still see `ConnectInfo<SocketAddr>`.
pub async fn serve_limited(listener: TcpListener, app: Router, limits: ServeLimits) {
    let app = app
        .layer(middleware::from_fn_with_state(
            limits.body_idle_timeout,
            body_idle_timeout,
        ))
        .layer(middleware::from_fn_with_state(
            limits.body_total_timeout,
            body_total_timeout,
        ))
        .layer(middleware::from_fn_with_state(
            limits.max_streams_per_key,
            mark_served,
        ));
    let slots = Arc::new(Semaphore::new(limits.max_connections.max(1)));
    let registry: SharedRegistry = Arc::new(Mutex::new(Registry::default()));
    loop {
        let (stream, remote) = match listener.accept().await {
            Ok(accepted) => accepted,
            Err(e) => {
                // Usually out of file descriptors: back off instead of spinning.
                tracing::warn!("Management API accept failed: {}", e);
                sleep(Duration::from_millis(500)).await;
                continue;
            }
        };
        // One address cannot hold more than its share: it replaces its own oldest idle connection, and if
        // all of them are busy the new one is refused (the socket is dropped).
        let ip = remote.ip().to_canonical();
        let per_ip = limits.max_connections_per_ip.max(1);
        if count_for(&registry, ip) >= per_ip && !evict_oldest_matching(&registry, Some(ip)) {
            tracing::debug!("Management API connection refused: too many from one address");
            continue;
        }
        // At the cap, make room by closing the oldest idle connection (never one answering a request). If
        // every connection is busy, wait and try again. The new socket is held here meanwhile.
        let permit = match Arc::clone(&slots).try_acquire_owned() {
            Ok(p) => p,
            Err(_) => loop {
                evict_oldest(&registry);
                let wait = Arc::clone(&slots).acquire_owned();
                match tokio::time::timeout(Duration::from_millis(200), wait).await {
                    Ok(Ok(p)) => break p,
                    Ok(Err(_)) => return,
                    Err(_) => continue,
                }
            },
        };
        let (tag, evicted, unregister) = register(&registry, ip);
        let service = TowerToHyperService::new(
            app.clone()
                .layer(Extension(ConnectInfo::<SocketAddr>(remote)))
                .layer(Extension(tag)),
        );
        tokio::spawn(async move {
            // The slot is held until the connection ends, a WebSocket session included.
            let _permit = permit;
            let _unregister = unregister;
            let io = LimitedIo::new(stream, limits.session_idle_timeout, limits.write_timeout);
            let conn = http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(limits.header_read_timeout)
                .serve_connection(TokioIo::new(io), service)
                .with_upgrades();
            tokio::pin!(conn);
            tokio::select! {
                r = &mut conn => {
                    if let Err(e) = r {
                        tracing::debug!("Management API connection ended: {}", e);
                    }
                }
                _ = evicted.notified() => {
                    tracing::debug!("Management API connection closed to make room");
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Bytes, extract::ws::WebSocketUpgrade, response::IntoResponse, routing::get};
    use futures::{SinkExt, StreamExt};
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::time::Instant as StdInstant;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;
    use tokio_tungstenite::tungstenite::Message as ClientMessage;

    const BOUND: Duration = Duration::from_secs(3);
    const GET_HEALTH: &[u8] = b"GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n";
    const GET_SLOW: &[u8] = b"GET /slow HTTP/1.1\r\nHost: localhost\r\n\r\n";
    /// How often the readiness polls look again, and how long they may take before the test fails.
    const POLL: Duration = Duration::from_millis(10);
    const GET_DENIED: &[u8] = b"GET /denied HTTP/1.1\r\nHost: localhost\r\n\r\n";

    async fn ws_echo(ws: WebSocketUpgrade) -> impl IntoResponse {
        ws.on_upgrade(|mut socket| async move {
            while let Some(Ok(msg)) = socket.recv().await {
                if socket.send(msg).await.is_err() {
                    break;
                }
            }
        })
    }

    /// An endless response body, like an SSE stream whose client stopped reading.
    async fn flood(chunks: Arc<AtomicUsize>) -> Body {
        Body::from_stream(futures::stream::repeat_with(move || {
            chunks.fetch_add(1, Ordering::SeqCst);
            Ok::<_, std::convert::Infallible>(Bytes::from(vec![b'x'; 65536]))
        }))
    }

    /// An event stream that sends one event and then stays open, like the audit stream of the dashboard.
    async fn sse_stream() -> impl IntoResponse {
        let body = Body::from_stream(
            futures::stream::once(async {
                Ok::<_, std::convert::Infallible>(Bytes::from_static(b"data: hi\n\n"))
            })
            .chain(futures::stream::pending()),
        );
        (
            [(axum::http::header::CONTENT_TYPE, "text/event-stream")],
            body,
        )
    }

    /// Probes the handlers set, so a test can wait for a state instead of sleeping.
    #[derive(Clone, Default)]
    struct Probes {
        /// The slow handler started (the request is in flight).
        slow_started: Arc<AtomicBool>,
        /// Chunks of the flood body produced so far; stops growing once the socket buffers are full.
        flood_chunks: Arc<AtomicUsize>,
    }

    /// Poll `cond` every `POLL` until it holds; fail the test at `BOUND`.
    async fn wait_until(what: &str, cond: impl Fn() -> bool) {
        let deadline = StdInstant::now() + BOUND;
        while !cond() {
            assert!(StdInstant::now() < deadline, "timed out waiting for {what}");
            tokio::time::sleep(POLL).await;
        }
    }

    /// Wait until `counter` has not changed for `hold`.
    async fn wait_until_stalled(what: &str, counter: &AtomicUsize, hold: Duration) {
        let deadline = StdInstant::now() + BOUND;
        let mut last = counter.load(Ordering::SeqCst);
        let mut since = StdInstant::now();
        while since.elapsed() < hold {
            assert!(StdInstant::now() < deadline, "timed out waiting for {what}");
            tokio::time::sleep(POLL).await;
            let now = counter.load(Ordering::SeqCst);
            if now != last {
                last = now;
                since = StdInstant::now();
            }
        }
    }

    async fn spawn(limits: ServeLimits) -> SocketAddr {
        spawn_with(limits, Probes::default()).await
    }

    async fn spawn_with(limits: ServeLimits, probes: Probes) -> SocketAddr {
        let slow_started = probes.slow_started;
        let flood_chunks = probes.flood_chunks;
        let app = Router::new()
            .route("/health", get(|| async { "OK" }))
            .route(
                "/slow",
                get(move || async move {
                    slow_started.store(true, Ordering::SeqCst);
                    // The handler's own work, not a test wait: the request must stay in flight a while.
                    tokio::time::sleep(Duration::from_millis(600)).await;
                    "slow-done"
                }),
            )
            .route("/denied", get(|| async { StatusCode::UNAUTHORIZED }))
            .route(
                "/upload",
                axum::routing::post(|body: Bytes| async move { format!("got {}", body.len()) }),
            )
            .route("/ws", get(ws_echo))
            .route("/sse", get(sse_stream))
            .route(
                "/flood",
                get(move || async move { flood(flood_chunks).await }),
            );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { serve_limited(listener, app, limits).await });
        addr
    }

    /// Send one request on `c` and return the status line.
    async fn request(c: &mut TcpStream, raw: &[u8]) -> String {
        c.write_all(raw).await.unwrap();
        let mut buf = [0u8; 1024];
        let n = tokio::time::timeout(BOUND, c.read(&mut buf))
            .await
            .expect("no answer")
            .unwrap();
        String::from_utf8_lossy(&buf[..n])
            .lines()
            .next()
            .unwrap_or("")
            .to_string()
    }

    /// True when the server closed `c` (end of stream or reset) within the bound.
    async fn closed_by_server(c: &mut TcpStream) -> bool {
        let mut buf = [0u8; 64];
        let read = tokio::time::timeout(BOUND, c.read(&mut buf)).await;
        matches!(read, Ok(Ok(0)) | Ok(Err(_)))
    }

    #[tokio::test]
    async fn idle_sockets_cannot_starve_a_real_client() {
        let addr = spawn(ServeLimits {
            header_read_timeout: Duration::from_secs(60),
            max_connections: 4,
            ..ServeLimits::DEFAULT
        })
        .await;
        // Four sockets that connect and send nothing take every slot. The listener accepts in connect
        // order, so by the time it accepts `real` all four are registered and the oldest goes first.
        let mut idle = Vec::new();
        for _ in 0..4 {
            idle.push(TcpStream::connect(addr).await.unwrap());
        }
        let mut real = TcpStream::connect(addr).await.unwrap();
        assert_eq!(request(&mut real, GET_HEALTH).await, "HTTP/1.1 200 OK");
        // The oldest idle socket is the one that was closed to make room.
        assert!(closed_by_server(&mut idle[0]).await);
    }

    #[tokio::test]
    async fn refused_connections_are_evicted_before_served_ones() {
        let addr = spawn(ServeLimits {
            header_read_timeout: Duration::from_secs(60),
            max_connections: 3,
            ..ServeLimits::DEFAULT
        })
        .await;
        let mut served = TcpStream::connect(addr).await.unwrap();
        assert_eq!(request(&mut served, GET_HEALTH).await, "HTTP/1.1 200 OK");
        // Two connections whose only request is refused still count as unproven.
        let mut refused_a = TcpStream::connect(addr).await.unwrap();
        assert_eq!(
            request(&mut refused_a, GET_DENIED).await,
            "HTTP/1.1 401 Unauthorized"
        );
        let mut refused_b = TcpStream::connect(addr).await.unwrap();
        assert_eq!(
            request(&mut refused_b, GET_DENIED).await,
            "HTTP/1.1 401 Unauthorized"
        );
        let mut real = TcpStream::connect(addr).await.unwrap();
        assert_eq!(request(&mut real, GET_HEALTH).await, "HTTP/1.1 200 OK");
        assert!(closed_by_server(&mut refused_a).await);
        // The served connection is still open and answers.
        assert_eq!(request(&mut served, GET_HEALTH).await, "HTTP/1.1 200 OK");
    }

    #[tokio::test]
    async fn idle_keepalive_connections_that_were_served_cannot_fill_the_cap() {
        let addr = spawn(ServeLimits {
            header_read_timeout: Duration::from_secs(60),
            max_connections: 3,
            ..ServeLimits::DEFAULT
        })
        .await;
        // Every slot is taken by a connection that already got a 200 and now sits idle (keep-alive).
        let mut served = Vec::new();
        for _ in 0..3 {
            let mut c = TcpStream::connect(addr).await.unwrap();
            assert_eq!(request(&mut c, GET_HEALTH).await, "HTTP/1.1 200 OK");
            served.push(c);
        }
        let mut real = TcpStream::connect(addr).await.unwrap();
        assert_eq!(request(&mut real, GET_HEALTH).await, "HTTP/1.1 200 OK");
        // The oldest idle connection is the one that made room.
        assert!(closed_by_server(&mut served[0]).await);
    }

    #[tokio::test]
    async fn a_request_in_flight_is_never_evicted() {
        let probes = Probes::default();
        let addr = spawn_with(
            ServeLimits {
                header_read_timeout: Duration::from_secs(60),
                max_connections: 1,
                ..ServeLimits::DEFAULT
            },
            probes.clone(),
        )
        .await;
        let mut busy = TcpStream::connect(addr).await.unwrap();
        busy.write_all(GET_SLOW).await.unwrap();
        wait_until("the slow request to be in flight", || {
            probes.slow_started.load(Ordering::SeqCst)
        })
        .await;
        // A second client arrives while the slow request is still being handled.
        let second = tokio::spawn(async move {
            let mut c = TcpStream::connect(addr).await.unwrap();
            request(&mut c, GET_HEALTH).await
        });
        let mut buf = [0u8; 1024];
        let n = tokio::time::timeout(BOUND, busy.read(&mut buf))
            .await
            .expect("the in-flight request was cut")
            .unwrap();
        let text = String::from_utf8_lossy(&buf[..n]).to_string();
        assert!(text.starts_with("HTTP/1.1 200 OK"), "got: {text}");
        assert!(text.contains("slow-done"), "the response was cut: {text}");
        // Once the slow request ended, the newcomer takes the slot.
        assert_eq!(second.await.unwrap(), "HTTP/1.1 200 OK");
    }

    /// Note: a WebSocket session counts as served once its upgrade ends in a 101 and has no request in
    /// flight afterwards, so at the connection cap an idle WebSocket session can be evicted like any
    /// other idle served connection. This test only covers the idle timeout, not eviction.
    #[tokio::test]
    async fn an_idle_websocket_session_is_closed_after_the_idle_time() {
        let addr = spawn(ServeLimits {
            session_idle_timeout: Duration::from_millis(400),
            ..ServeLimits::DEFAULT
        })
        .await;
        let (mut ws, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/ws"))
            .await
            .unwrap();
        // A session that keeps sending stays open well past the idle time (each echo is the proof).
        let active_since = StdInstant::now();
        let mut i = 0;
        while active_since.elapsed() < Duration::from_millis(800) {
            ws.send(ClientMessage::Text(format!("ping {i}").into()))
                .await
                .unwrap();
            let echoed = tokio::time::timeout(BOUND, ws.next()).await.unwrap();
            assert!(matches!(echoed, Some(Ok(ClientMessage::Text(_)))));
            i += 1;
        }
        // Then it goes quiet and the server closes it.
        let start = StdInstant::now();
        let end = tokio::time::timeout(BOUND, async {
            loop {
                match ws.next().await {
                    None | Some(Err(_)) | Some(Ok(ClientMessage::Close(_))) => break,
                    Some(Ok(_)) => continue,
                }
            }
        })
        .await;
        assert!(end.is_ok(), "the idle session was not closed");
        assert!(start.elapsed() < BOUND * 2);
    }

    #[tokio::test]
    async fn a_client_that_stops_reading_is_cut_after_the_write_timeout() {
        let probes = Probes::default();
        let addr = spawn_with(
            ServeLimits {
                write_timeout: Duration::from_millis(300),
                ..ServeLimits::DEFAULT
            },
            probes.clone(),
        )
        .await;
        let mut c = TcpStream::connect(addr).await.unwrap();
        c.write_all(b"GET /flood HTTP/1.1\r\nHost: localhost\r\n\r\n")
            .await
            .unwrap();
        // Do not read: the server's writes block once the socket buffers are full. Wait until the body
        // stopped growing for longer than the write timeout, so the cut has had its time.
        wait_until_stalled(
            "the flood body to stall",
            &probes.flood_chunks,
            Duration::from_millis(600),
        )
        .await;
        // Drain what was buffered: with the cut it ends; an endless stream would not.
        let mut buf = vec![0u8; 65536];
        let drained = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                match c.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
            }
        })
        .await;
        assert!(drained.is_ok(), "the stalled connection was not closed");
    }

    #[test]
    fn server_settings_map_to_limits_and_zero_keeps_the_default() {
        let cfg = crate::config::ServerConfig {
            write_timeout_secs: 5,
            session_idle_timeout_secs: 0,
            ..crate::config::ServerConfig::default()
        };
        let l = ServeLimits::from_server(&cfg);
        assert_eq!(l.write_timeout, Duration::from_secs(5));
        assert_eq!(l.session_idle_timeout, SESSION_IDLE_TIMEOUT);
        let d = ServeLimits::from_server(&crate::config::ServerConfig::default());
        assert_eq!(d.write_timeout, WRITE_TIMEOUT);
        assert_eq!(d.session_idle_timeout, SESSION_IDLE_TIMEOUT);
    }

    /// Start a POST /upload with a 6-byte body and send the first two bytes.
    async fn start_upload(addr: SocketAddr) -> TcpStream {
        let mut c = TcpStream::connect(addr).await.unwrap();
        c.write_all(b"POST /upload HTTP/1.1\r\nHost: localhost\r\nContent-Length: 6\r\n\r\nab")
            .await
            .unwrap();
        c
    }

    async fn status_line(c: &mut TcpStream) -> String {
        let mut buf = [0u8; 1024];
        let n = tokio::time::timeout(BOUND, c.read(&mut buf))
            .await
            .expect("no answer")
            .unwrap();
        String::from_utf8_lossy(&buf[..n])
            .lines()
            .next()
            .unwrap_or("")
            .to_string()
    }

    #[tokio::test]
    async fn a_request_body_that_stalls_is_failed_after_the_idle_time() {
        let limits = ServeLimits {
            body_idle_timeout: Duration::from_millis(300),
            ..ServeLimits::DEFAULT
        };
        let addr = spawn(limits).await;
        let mut c = start_upload(addr).await;
        // The rest of the body never arrives.
        let line = status_line(&mut c).await;
        assert!(line.starts_with("HTTP/1.1 4"), "{line}");
    }

    #[tokio::test]
    async fn a_request_body_sent_one_byte_at_a_time_is_cut_at_the_total_deadline() {
        let limits = ServeLimits {
            body_idle_timeout: Duration::from_millis(400),
            body_total_timeout: Duration::from_millis(500),
            ..ServeLimits::DEFAULT
        };
        let addr = spawn(limits).await;
        let mut c = start_upload(addr).await;
        // One byte every 150 ms never goes idle for 400 ms, but the body is not complete after 500 ms.
        let started = StdInstant::now();
        for chunk in [b"c", b"d", b"e"] {
            tokio::time::sleep(Duration::from_millis(150)).await;
            let _ = c.write_all(chunk).await;
        }
        let line = status_line(&mut c).await;
        assert!(line.starts_with("HTTP/1.1 4"), "{line}");
        assert!(started.elapsed() < BOUND);
    }

    #[test]
    fn new_server_settings_map_to_limits_and_zero_keeps_the_default() {
        let cfg = crate::config::ServerConfig {
            request_body_timeout_secs: 7,
            max_connections_per_ip: 3,
            ..crate::config::ServerConfig::default()
        };
        let l = ServeLimits::from_server(&cfg);
        assert_eq!(l.body_total_timeout, Duration::from_secs(7));
        assert_eq!(l.max_connections_per_ip, 3);
        let zero = crate::config::ServerConfig {
            request_body_timeout_secs: 0,
            max_connections_per_ip: 0,
            ..crate::config::ServerConfig::default()
        };
        let d = ServeLimits::from_server(&zero);
        assert_eq!(d.body_total_timeout, BODY_TOTAL_TIMEOUT);
        assert_eq!(d.max_connections_per_ip, MAX_CONNECTIONS_PER_IP);
    }

    #[tokio::test]
    async fn one_address_cannot_take_every_slot() {
        let limits = ServeLimits {
            max_connections: 8,
            max_connections_per_ip: 3,
            ..ServeLimits::DEFAULT
        };
        let addr = spawn(limits).await;
        // Three connections, each with a request in flight (not evictable).
        let mut busy = Vec::new();
        for _ in 0..3 {
            let mut c = TcpStream::connect(addr).await.unwrap();
            c.write_all(GET_SLOW).await.unwrap();
            busy.push(c);
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        // A fourth from the same address is refused, although 5 of the 8 slots are free.
        let mut fourth = TcpStream::connect(addr).await.unwrap();
        let _ = fourth.write_all(GET_HEALTH).await;
        assert!(
            closed_by_server(&mut fourth).await,
            "the fourth connection was served"
        );
        // The three in-flight requests still finish.
        for c in busy.iter_mut() {
            assert_eq!(status_line(c).await, "HTTP/1.1 200 OK");
        }
    }

    #[tokio::test]
    async fn an_address_at_its_limit_replaces_its_own_idle_connection() {
        let limits = ServeLimits {
            max_connections: 8,
            max_connections_per_ip: 2,
            ..ServeLimits::DEFAULT
        };
        let addr = spawn(limits).await;
        let mut idle1 = TcpStream::connect(addr).await.unwrap();
        let mut idle2 = TcpStream::connect(addr).await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let mut fresh = TcpStream::connect(addr).await.unwrap();
        assert_eq!(request(&mut fresh, GET_HEALTH).await, "HTTP/1.1 200 OK");
        assert!(
            closed_by_server(&mut idle1).await,
            "the oldest idle connection stayed open"
        );
        let _ = &mut idle2;
    }

    #[tokio::test]
    async fn a_request_body_that_keeps_moving_is_not_cut() {
        let limits = ServeLimits {
            body_idle_timeout: Duration::from_millis(400),
            ..ServeLimits::DEFAULT
        };
        let addr = spawn(limits).await;
        let mut c = start_upload(addr).await;
        // One byte every 150 ms: 600 ms in total, more than the 400 ms idle limit, but never idle that long.
        // A total-body deadline of 400 ms would cut this upload; the idle timer lets it finish.
        for chunk in [b"c", b"d", b"e", b"f"] {
            tokio::time::sleep(Duration::from_millis(150)).await;
            c.write_all(chunk).await.unwrap();
        }
        let line = status_line(&mut c).await;
        assert_eq!(line, "HTTP/1.1 200 OK");
    }

    #[tokio::test]
    async fn the_total_deadline_applies_even_when_frames_are_always_ready() {
        use hyper::body::Body as _;
        let inner = Body::from_stream(futures::stream::repeat_with(|| {
            Ok::<_, std::io::Error>(Bytes::from_static(b"x"))
        }));
        let mut body = Box::pin(TotalDeadlineBody {
            inner,
            deadline: Box::pin(sleep(Duration::from_millis(50))),
        });
        let first = std::future::poll_fn(|cx| body.as_mut().poll_frame(cx)).await;
        assert!(matches!(first, Some(Ok(_))));
        tokio::time::sleep(Duration::from_millis(120)).await;
        let late = std::future::poll_fn(|cx| body.as_mut().poll_frame(cx)).await;
        assert!(
            matches!(late, Some(Err(_))),
            "an expired deadline must win over a ready frame"
        );
    }

    /// Open an event stream with `key` and read until its first event has arrived.
    async fn open_stream(addr: SocketAddr, key: &str) -> TcpStream {
        let mut c = TcpStream::connect(addr).await.unwrap();
        let raw = format!("GET /sse HTTP/1.1\r\nHost: localhost\r\nX-API-Key: {key}\r\n\r\n");
        c.write_all(raw.as_bytes()).await.unwrap();
        let mut seen = Vec::new();
        let mut buf = [0u8; 512];
        while !String::from_utf8_lossy(&seen).contains("data: hi") {
            let n = tokio::time::timeout(BOUND, c.read(&mut buf))
                .await
                .expect("the stream did not start")
                .unwrap();
            assert!(n > 0, "the stream was closed at once");
            seen.extend_from_slice(&buf[..n]);
        }
        c
    }

    /// True when `c` is still open: nothing arrives and it is not closed within a short time.
    async fn still_open(c: &mut TcpStream) -> bool {
        let mut buf = [0u8; 64];
        tokio::time::timeout(Duration::from_millis(300), c.read(&mut buf))
            .await
            .is_err()
    }

    #[tokio::test]
    async fn one_key_cannot_hold_more_streams_than_its_cap() {
        let addr = spawn(ServeLimits {
            max_connections: 16,
            max_streams_per_key: 2,
            ..ServeLimits::DEFAULT
        })
        .await;
        let mut first = open_stream(addr, "example-key-a").await;
        let mut second = open_stream(addr, "example-key-a").await;
        let mut other = open_stream(addr, "example-key-b").await;
        let mut third = open_stream(addr, "example-key-a").await;
        // The third stream of the key closed the key's oldest one; nobody else was touched.
        assert!(closed_by_server(&mut first).await);
        assert!(still_open(&mut second).await);
        assert!(still_open(&mut third).await);
        assert!(still_open(&mut other).await);
    }

    #[tokio::test]
    async fn streams_cannot_hold_every_connection_slot() {
        let addr = spawn(ServeLimits {
            max_connections: 2,
            max_streams_per_key: 8,
            ..ServeLimits::DEFAULT
        })
        .await;
        let mut a = open_stream(addr, "example-key-a").await;
        let mut b = open_stream(addr, "example-key-b").await;
        // Every slot is an open stream. A new request still gets served; the oldest stream makes room.
        let mut real = TcpStream::connect(addr).await.unwrap();
        assert_eq!(request(&mut real, GET_HEALTH).await, "HTTP/1.1 200 OK");
        assert!(closed_by_server(&mut a).await);
        assert!(still_open(&mut b).await);
    }

    #[tokio::test]
    async fn a_closed_stream_no_longer_counts_against_its_key() {
        let addr = spawn(ServeLimits {
            max_connections: 16,
            max_streams_per_key: 1,
            ..ServeLimits::DEFAULT
        })
        .await;
        let first = open_stream(addr, "example-key-a").await;
        drop(first);
        let mut second = open_stream(addr, "example-key-a").await;
        let mut third = open_stream(addr, "example-key-b").await;
        assert!(still_open(&mut second).await);
        assert!(still_open(&mut third).await);
    }
}
