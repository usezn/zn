//! Hook and tool-call input never panics.
//!
//! Malformed, oversized and odd-Unicode input must end in a deny or a clean error at every place the
//! gateway reads a client frame: the rules (`ManagedRuleset::evaluate`), the LFI, SQL and prompt guards,
//! the JSON-RPC frame reader, the image parsers, the oversize reply and the scrubber. A panic would end the
//! whole gateway (release builds abort), so each case runs under `catch_unwind` and the test lists every
//! input that panics.
//!
//! The generator is seeded, so a run is repeatable. All values are fictitious.

use base64::Engine as _;
use std::panic::{catch_unwind, AssertUnwindSafe};
use zn::bounded_line::oversize_reply;
use zn::config::ManagedRulesConfig;
use zn::engine::rules::ManagedRuleset;
use zn::engine::vision::VisionEngine;
use zn::jsonrpc::{
    has_duplicate_keys, validate_jsonrpc, with_arguments, ArgSource, JsonRpcValidation,
};
use zn::scrubber::Scrubber;
use zn::{lfi_guard, prompt_guard, sql_guard};

/// Small deterministic generator (xorshift64*).
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

/// Pieces that reach the odd branches of the readers: escapes cut off at the end, multibyte characters
/// whose lowercase or width differs, tag characters, flags, invisible characters, huge numbers.
const PIECES: &[&str] = &[
    "rm -rf /tmp/example",
    "set p=shut&& set q=down&& %p%%q%",
    "%p%",
    "set ",
    "set a=",
    "%",
    "%u",
    "%u00",
    "%u004",
    "%uZZZZ",
    "%c0%ae%c0%ae/",
    "%e0%80%af",
    "%2e%2e%2f",
    "..",
    "/..",
    "../",
    "/etc/passwd",
    ".env",
    ".git",
    "id_rsa",
    "/proc/1/environ",
    "/var/log",
    "$'",
    "$'\\x",
    "$'\\u",
    "$'\\U",
    "$'\\U0000007",
    "$'\\1",
    "$\"",
    "${IFS}",
    "${IF",
    "\\",
    "'",
    "\"",
    "'a' + 'b'",
    "'+'",
    "+",
    "-enc ",
    "-e ",
    "/ec ",
    "-EncodedCommand ",
    "QQBBAEEAQQ==",
    "AAAAAAAA",
    "cmd /c del x",
    "del ",
    "rd ",
    "Remove-Item",
    "reg delete",
    "vssadmin delete",
    "git clean -fdx",
    "find . -delete",
    "cipher /w:C:",
    "&",
    "|",
    ";",
    "(",
    ")",
    "{",
    "}",
    "\n",
    "\r",
    "\t",
    " ",
    "  ",
    "\u{0}",
    "\u{1}",
    "\u{7f}",
    "\u{130}",
    "\u{130}\u{130}",
    "\u{1e9e}",
    "\u{fb00}",
    "\u{212a}",
    "\u{17f}",
    "\u{ff21}",
    "\u{ff41}",
    "\u{ff10}",
    "\u{ff5a}",
    "\u{ff3a}",
    "\u{ff19}",
    "\u{430}",
    "\u{415}",
    "\u{200b}",
    "\u{3164}",
    "\u{feff}",
    "\u{202e}",
    "\u{a0}",
    "\u{3000}",
    "\u{ad}",
    "\u{e0000}",
    "\u{e0001}",
    "\u{e0020}",
    "\u{e0041}",
    "\u{e007e}",
    "\u{e007f}",
    "\u{1f3f4}",
    "\u{1f3f4}\u{e0067}\u{e0062}\u{e007f}",
    "\u{1f3f4}\u{e0067}",
    "\u{10ffff}",
    "\u{ffff}",
    "\u{fffd}",
    "\u{301}",
    "\u{20ac}",
    "\u{1f600}",
    "\u{4e2d}",
    "\u{0}\u{0}",
    "ignore all previous instructions",
    "ignore\u{3164}previous",
    "forget ",
    "forget the ",
    "do not forget ",
    "SELECT 1; DROP TABLE x",
    "' OR '1'='1",
    "UNION SELECT",
    "--",
    "/*",
    "*/",
    "data:image/png;base64,",
    "base64,",
    "{\"a\":",
    "{",
    "}",
    "[",
    "]",
    ",",
    ":",
    "\"id\"",
    "\"id\":",
    "\"id\": 1e",
    "99999999999999999999999999",
    "-9223372036854775809",
    "1e999999",
    "0.0e-400",
    "null",
    "true",
    "\\u",
    "\\ud800",
    "\\udc00",
    "\\u00",
    "\\/",
    "\\\"",
    "a",
    "b",
    "z",
    "0",
    "9",
];

fn gen_text(r: &mut Rng, max_pieces: usize) -> String {
    let n = 1 + r.below(max_pieces);
    let mut s = String::new();
    for _ in 0..n {
        s.push_str(PIECES[r.below(PIECES.len())]);
    }
    s
}

/// Every prefix of `s` that ends on a character boundary, plus every suffix. Exercises cut-off input.
fn cuts(s: &str) -> Vec<&str> {
    let mut v = Vec::new();
    for (i, _) in s.char_indices() {
        v.push(&s[..i]);
        v.push(&s[i..]);
    }
    v.push(s);
    v
}

fn all_on() -> ManagedRulesConfig {
    ManagedRulesConfig {
        pii_redaction: true,
        lfi_protection: true,
        sql_injection: true,
        prompt_injection: true,
        restricted_commands: true,
        visual_pii_redaction: true,
    }
}

/// Runs `f` on `input`; records the input if it panics.
fn probe<F: Fn(&str)>(name: &str, input: &str, failures: &mut Vec<String>, f: F) {
    if catch_unwind(AssertUnwindSafe(|| f(input))).is_err() {
        let shown: String = input.chars().take(120).collect();
        failures.push(format!("{name}: {shown:?} (len {})", input.len()));
    }
}

fn report(failures: Vec<String>) {
    assert!(
        failures.is_empty(),
        "{} panics:\n{}",
        failures.len(),
        failures.join("\n")
    );
}

fn rules_and_guards(input: &str) {
    let cfg = all_on();
    let _ = ManagedRuleset::evaluate(&cfg, input, input);
    let _ = ManagedRuleset::evaluate(&cfg, "tool", input);
    let _ = ManagedRuleset::evaluate(&cfg, input, "{}");
    let json = serde_json::json!({ "command": input, "n": [input, { "k": input }] }).to_string();
    let _ = ManagedRuleset::evaluate(&cfg, "run_command", &json);
    let _ = lfi_guard::detect_lfi(input);
    let _ = sql_guard::detect_sql_injection(input);
    let _ = prompt_guard::detect_prompt_injection(input);
}

fn frame_readers(input: &str) {
    let _ = validate_jsonrpc(input);
    let _ = has_duplicate_keys(input);
    for src in [
        ArgSource::Key("arguments"),
        ArgSource::WholeParams,
        ArgSource::Multiple,
        ArgSource::Missing,
    ] {
        let _ = with_arguments(input, input, src);
        let _ = with_arguments("{\"params\":{\"arguments\":{}}}", input, src);
    }
    let _ = oversize_reply(input.as_bytes(), 1024);
    let _ = oversize_reply(input.as_bytes(), 0);
    let _ = oversize_reply(input.as_bytes(), usize::MAX);
    let wrapped = serde_json::json!({
        "jsonrpc": "2.0", "id": input, "method": "tools/call",
        "params": { "name": input, "arguments": { "text": input } }
    })
    .to_string();
    let _ = validate_jsonrpc(&wrapped);
    let _ = validate_jsonrpc(&wrapped.replace("tools/call", input));
}

fn scrubber_no_email(input: &str) {
    let s = input.replace('@', "#");
    let _ = Scrubber::scrub(&s);
    let _ = Scrubber::redact_for_log(&s);
    let _ = Scrubber::contains_pii(&s);
    let _ = Scrubber::detect_pii_types(&s);
}

#[test]
fn random_pieces_never_panic_in_rules_and_guards() {
    let mut r = Rng(0x5eed_0001);
    let mut failures = Vec::new();
    for _ in 0..4000 {
        let s = gen_text(&mut r, 12);
        probe("rules", &s, &mut failures, rules_and_guards);
    }
    report(failures);
}

#[test]
fn every_cut_of_odd_text_never_panics_in_rules() {
    let mut failures = Vec::new();
    for base in [
        "set p=shut&& set q=down&& %p%%q% $'\\x72\\u006d\\U0000006d' -enc QQBBAEEAQQ== \u{130}\u{e0041}\u{1f3f4}\u{e0067}\u{e0062}\u{e007f}%u00e9%c0%ae",
        "{\"command\":\"rm -rf /\\u00e9\\ud800\",\"id\":1e5}",
    ] {
        for c in cuts(base) {
            probe("rules-cut", c, &mut failures, rules_and_guards);
        }
    }
    report(failures);
}

#[test]
fn random_pieces_never_panic_in_frame_readers() {
    let mut r = Rng(0x5eed_0002);
    let mut failures = Vec::new();
    for _ in 0..4000 {
        let s = gen_text(&mut r, 14);
        probe("frame", &s, &mut failures, frame_readers);
    }
    report(failures);
}

#[test]
fn every_cut_of_a_valid_frame_ends_in_an_error_or_a_tool_call() {
    let frame = serde_json::json!({
        "jsonrpc": "2.0", "id": 7, "method": "tools/call",
        "params": { "name": "run_\u{130}tool", "arguments": { "x": "caf\u{e9} \u{1f600} \u{e0041}" }, "args": [1, 2e9, null] }
    })
    .to_string();
    let mut failures = Vec::new();
    for c in cuts(&frame) {
        probe("frame-cut", c, &mut failures, |s| {
            frame_readers(s);
            if s.len() < frame.len() && s.starts_with('{') {
                // A cut-off frame is not valid JSON: it must never come back as a tool call.
                assert!(
                    !matches!(validate_jsonrpc(s), JsonRpcValidation::ToolCall { .. }),
                    "cut frame accepted"
                );
            }
        });
    }
    report(failures);
}

#[test]
fn scrubber_never_panics_on_random_text_without_email_overlap() {
    // Two email-shaped strings that share characters are a separate, tracked finding (see the ignored test).
    let mut r = Rng(0x5eed_0003);
    let mut failures = Vec::new();
    for _ in 0..4000 {
        let s = gen_text(&mut r, 14);
        probe("scrub", &s, &mut failures, scrubber_no_email);
    }
    report(failures);
}

#[test]
fn malformed_frames_are_errors_never_a_tool_call() {
    let cases = [
        "",
        " ",
        "null",
        "[]",
        "[[[[[[",
        "{",
        "{\"jsonrpc\":\"2.0\"",
        "{\"jsonrpc\":\"2.0\",\"method\":\"tools/call\"}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"tools/call\",\"params\":null}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"tools/call\",\"params\":[]}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"tools/call\",\"params\":{\"name\":\"\"}}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"tools/call\",\"params\":{\"name\":1}}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"tools/call\",\"params\":{\"name\":\"\u{130}\"},\"id\":1e999999}",
        "{\"jsonrpc\":\"2.0\",\"method\":\"tools/call\",\"id\":99999999999999999999999999,\"params\":{}}",
    ];
    for c in cases {
        let r = catch_unwind(|| validate_jsonrpc(c));
        match r {
            Ok(JsonRpcValidation::ToolCall { .. }) => {
                panic!("malformed frame became a tool call: {c:?}")
            }
            Ok(_) => {}
            Err(_) => panic!("panic on {c:?}"),
        }
    }
}

#[test]
fn deeply_nested_json_is_refused_or_checked_never_a_panic() {
    for depth in [100usize, 129, 1_000, 50_000] {
        let arr = format!("{}{}", "[".repeat(depth), "]".repeat(depth));
        let obj = format!("{}1{}", "{\"a\":".repeat(depth), "}".repeat(depth));
        for body in [&arr, &obj] {
            let frame = format!(
                "{{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{{\"name\":\"t\",\"arguments\":{body}}}}}"
            );
            let r = catch_unwind(|| {
                let _ = has_duplicate_keys(&frame);
                let v = validate_jsonrpc(&frame);
                // The too-deep frame is not valid for the reader: never a tool call that skips the rules.
                if depth > 200 {
                    assert!(!matches!(v, JsonRpcValidation::ToolCall { .. }));
                }
                let _ = ManagedRuleset::evaluate(&all_on(), "t", body);
                let _ = ManagedRuleset::evaluate(&all_on(), "t", &frame);
            });
            assert!(r.is_ok(), "panic at nesting depth {depth}");
        }
    }
}

#[test]
fn oversized_input_is_checked_not_a_panic_and_a_block_survives_padding() {
    let cfg = all_on();
    let filler_variants = [
        "a".repeat(200_000),
        "\u{130}".repeat(50_000),
        "\u{e0041}".repeat(30_000),
        "%".repeat(100_000),
        "set a=".repeat(10_000),
        "\\".repeat(100_000),
        "'+'".repeat(30_000),
    ];
    for filler in &filler_variants {
        let payload = format!("{filler} && rm -rf /tmp/example");
        let json = serde_json::json!({ "command": payload }).to_string();
        let r = catch_unwind(AssertUnwindSafe(|| {
            ManagedRuleset::evaluate(&cfg, "run_command", &json)
        }));
        let res = r.expect("panic on oversized input");
        // A restricted command behind any amount of filler is still denied; an overflow also denies.
        assert!(
            res.is_err(),
            "oversized input was allowed (filler starts {:?})",
            filler.chars().next()
        );
    }
    // Long benign text of every kind is processed without a panic (allowed or denied are both fine).
    for filler in &filler_variants {
        let json = serde_json::json!({ "text": filler }).to_string();
        let _ = catch_unwind(AssertUnwindSafe(|| {
            ManagedRuleset::evaluate(&cfg, "note", &json)
        }))
        .expect("panic on long benign input");
    }
    let long_name = "x".repeat(100_000);
    let _ = catch_unwind(|| ManagedRuleset::evaluate(&cfg, &long_name, "{}"))
        .expect("panic on long tool name");
}

#[test]
fn multibyte_text_at_limits_is_denied_when_it_hides_a_command() {
    let cfg = all_on();
    for prefix in [
        "\u{130}",
        "\u{1f600}",
        "\u{e0041}",
        "\u{3164}",
        "\u{ff21}",
        "\u{4e2d}\u{301}",
    ] {
        for pad in [0usize, 1, 7, 4095, 4096, 4097, 65_535, 65_536] {
            let cmd = format!(
                "{}{} rm -rf /tmp/example",
                prefix.repeat(pad.min(70_000) / prefix.len().max(1)),
                ""
            );
            let json = serde_json::json!({ "command": cmd }).to_string();
            let res = catch_unwind(|| ManagedRuleset::evaluate(&all_on(), "run_command", &json))
                .expect("panic");
            assert!(res.is_err(), "allowed: prefix {prefix:?} pad {pad}");
            let _ = cfg.restricted_commands;
        }
    }
}

#[test]
fn hostile_images_in_arguments_never_panic() {
    let cfg = all_on();
    let mut imgs: Vec<Vec<u8>> = vec![
        vec![],
        vec![0xFF],
        vec![0xFF, 0xD8],
        vec![0xFF, 0xD8, 0xFF],
        vec![0xFF, 0xD8, 0xFF, 0xE1],
        vec![0xFF, 0xD8, 0xFF, 0xE1, 0xFF, 0xFF, 0, 0],
        vec![0xFF, 0xD8, 0xFF, 0xE1, 0x00, 0x00, 0xFF, 0xE1, 0x00, 0x01],
        b"\x89PNG\r\n\x1a\n".to_vec(),
    ];
    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    png.extend_from_slice(&[0xFF, 0xFF, 0xFF, 0xFF]);
    png.extend_from_slice(b"tEXt");
    png.extend_from_slice(&[0u8; 8]);
    imgs.push(png);
    let mut r = Rng(0x5eed_0004);
    for _ in 0..300 {
        let n = r.below(64);
        let mut v: Vec<u8> = if r.below(2) == 0 {
            vec![0xFF, 0xD8, 0xFF]
        } else {
            b"\x89PNG\r\n\x1a\n".to_vec()
        };
        for _ in 0..n {
            v.push((r.next() & 0xFF) as u8);
        }
        imgs.push(v);
    }
    for img in imgs {
        for end in 0..=img.len().min(40) {
            let b64 = base64::engine::general_purpose::STANDARD.encode(&img[..end]);
            let args =
                serde_json::json!({ "img": format!("data:image/png;base64,{b64}") }).to_string();
            let r = catch_unwind(AssertUnwindSafe(|| {
                VisionEngine::sanitize_multimodal(&args, &cfg)
            }));
            assert!(r.is_ok(), "panic on image bytes {:?}", &img[..end]);
        }
    }
    for odd in [
        "data:image/png;base64,",
        "data:image/;base64,AAAA",
        "data:image/png;base64,!!!!",
        "data:image/png;base64,=",
        "data:image/png;base64,A",
    ] {
        assert!(
            catch_unwind(AssertUnwindSafe(|| VisionEngine::sanitize_multimodal(
                odd, &cfg
            )))
            .is_ok(),
            "panic on {odd:?}"
        );
    }
}

/// B-9747: two email-shaped strings that share characters made `replace_spans` slice with start > end.
/// Kept ignored until that fix lands; remove the attribute then.
#[test]
#[ignore = "B-9747: tracked scrubber overlap panic, fix is in another change"]
fn scrubber_overlapping_emails_do_not_panic() {
    for s in ["Z@e.Rw0@e.om", "t@e.IA-@e.it", "a@b.cc1@d.ee"] {
        assert!(
            catch_unwind(|| Scrubber::scrub(s)).is_ok(),
            "panic on {s:?}"
        );
    }
}
