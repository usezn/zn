//! The managed rules on a tool call (`ManagedRuleset::evaluate`), including the Windows `set` expansion, the
//! tag character reader and the JSON string views: any tool name and any arguments, as raw text and as a
//! JSON string value, must return Ok or Err and nothing else, without panic, in bounded time.
#![no_main]

use libfuzzer_sys::fuzz_target;
use std::time::{Duration, Instant};
use zn::config::ManagedRulesConfig;
use zn::engine::rules::ManagedRuleset;

fuzz_target!(|data: &[u8]| {
    let Ok(text) = std::str::from_utf8(data) else {
        return;
    };
    let config = ManagedRulesConfig::default();
    let start = Instant::now();
    let (tool, args) = text.split_once('\n').unwrap_or(("tool", text));
    let _ = ManagedRuleset::evaluate(&config, tool, args);
    let wrapped = serde_json::json!({ "command": text }).to_string();
    let _ = ManagedRuleset::evaluate(&config, "bash", &wrapped);
    assert!(
        start.elapsed() < Duration::from_secs(5),
        "evaluate took {:?} for {} bytes",
        start.elapsed(),
        data.len()
    );
});
