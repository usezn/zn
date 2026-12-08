//! The scrubber on text with keys cut in pieces (`Scrubber::scrub` and `redact_for_log`, the split key reader
//! and the JSON string reader): any text, raw and as a JSON string value, must come back without panic, in
//! bounded time and within a bounded size.
#![no_main]

use libfuzzer_sys::fuzz_target;
use std::time::{Duration, Instant};
use zn::scrubber::Scrubber;

fuzz_target!(|data: &[u8]| {
    let Ok(text) = std::str::from_utf8(data) else {
        return;
    };
    let start = Instant::now();
    let wrapped = serde_json::json!({ "arguments": { "text": text } }).to_string();
    for input in [text, wrapped.as_str()] {
        let out = Scrubber::scrub(input);
        assert!(out.len() <= 8 * input.len() + 4096, "scrub grew {} to {} bytes", input.len(), out.len());
        let logged = Scrubber::redact_for_log(input);
        assert!(logged.len() <= 8 * input.len() + 4096, "redact_for_log grew {} to {} bytes", input.len(), logged.len());
        let _ = Scrubber::contains_pii(input);
    }
    assert!(
        start.elapsed() < Duration::from_secs(5),
        "scrubbing took {:?} for {} bytes",
        start.elapsed(),
        data.len()
    );
});
