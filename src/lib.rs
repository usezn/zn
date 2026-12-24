pub mod batch;
pub mod cache;

pub use batch::{BatchBuffer, BatchBufferStats, BatchConfig, BatchItem, BatchPipeline};

pub mod a2a;
pub mod ai;
pub mod audit;
pub mod auth;
pub mod bounded_line;
pub mod config;
pub mod crypto;
pub mod engine;
pub mod gateway_lock;
pub mod handlers;
pub mod http_limits;
pub mod jsonrpc;
pub mod lfi_guard;
pub mod metrics;
pub mod private_file;
pub mod prompt_guard;
pub mod proxy;
pub mod rate_limit;
pub mod scrubber;
pub mod shield;
pub mod sql_guard;
pub mod tenants;
pub mod tls;
pub mod tui;
pub mod user_errors;
pub mod webhooks;

#[cfg(test)]
pub(crate) mod test_support;

#[cfg(test)]
mod fail_open_audit_tests;
