//! HTTP Handlers Module
//!
//! Contains all Axum HTTP handlers for the zn API.
//! Extracted from main.rs for better modularity.

pub mod api;
pub mod sse;
pub mod websocket;
pub mod ws_limits;

#[cfg(test)]
mod limits_tests;

#[cfg(test)]
mod framing_tests;
