//! Property tests for the scrubber on keys cut in pieces and on JSON lines (`Scrubber::scrub`,
//! `Scrubber::redact_for_log`): any text comes back without a panic and within a bounded size, and a fake
//! provider key cut by one of the breaks the scrubber reads does not survive in the output.
//!
//! Every value is fake: the key is the public example key of the AWS documentation. Failure persistence is off,
//! so a failing run leaves no file in the repository.

use proptest::prelude::*;
use zn::scrubber::Scrubber;

const KEY: &str = "AKIAIOSFODNN7EXAMPLE";

fn piece() -> impl Strategy<Value = String> {
    prop_oneof![
        "[a-zA-Z0-9]{0,12}",
        Just("\n".to_string()),
        Just("\r\n".to_string()),
        Just("\\n".to_string()),
        Just("\t".to_string()),
        Just("\\t".to_string()),
        Just("\u{a0}".to_string()),
        Just("\u{200b}".to_string()),
        Just("\u{2028}".to_string()),
        Just("\"".to_string()),
        Just("\" + \"".to_string()),
        Just("{\"k\":\"".to_string()),
        Just("\"}".to_string()),
        Just("[\"".to_string()),
        Just("\",\"".to_string()),
        Just("\\".to_string()),
        Just("\u{e9}\u{1F600}".to_string()),
        Just("sk_test_".to_string()),
        Just("ghp_".to_string()),
        Just("AKIA".to_string()),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig {
        cases: 256,
        failure_persistence: None,
        ..ProptestConfig::default()
    })]

    #[test]
    fn scrubbing_pieces_and_breaks_never_panics_and_stays_bounded(
        parts in proptest::collection::vec(piece(), 0..30),
    ) {
        let text: String = parts.concat();
        let out = Scrubber::scrub(&text);
        prop_assert!(out.len() <= 3 * text.len() + 16, "{} -> {}", text.len(), out.len());
        let logged = Scrubber::redact_for_log(&text);
        prop_assert!(logged.len() <= 3 * text.len() + 16, "{} -> {}", text.len(), logged.len());
        let _ = Scrubber::contains_pii(&text);
    }

    #[test]
    fn a_fake_key_cut_by_a_break_does_not_survive(
        cut in 4usize..19,
        brk in prop_oneof![
            Just("\n"), Just("\r\n"), Just("\\n"), Just("\t"), Just("\u{a0}"), Just("\u{200b}"),
        ],
        head in "[a-z ]{0,10}",
    ) {
        let (a, b) = KEY.split_at(cut);
        let text = format!("{head} {a}{brk}{b} end");
        let out = Scrubber::scrub(&text);
        prop_assert!(!out.contains(b) || b.len() < 6, "second piece survived: {out:?}");
        prop_assert!(out.contains("[SECRET_REDACTED]"), "{out:?}");
    }

    #[test]
    fn a_fake_key_cut_inside_json_strings_does_not_survive(
        cut in 4usize..19,
        brk in prop_oneof![Just("\n"), Just("\t"), Just("\r\n")],
    ) {
        let (a, b) = KEY.split_at(cut);
        let value = format!("{a}{brk}{b}");
        let json = serde_json::json!({ "text": value }).to_string();
        let out = Scrubber::scrub(&json);
        prop_assert!(serde_json::from_str::<serde_json::Value>(&out).is_ok(), "{out}");
        prop_assert!(!out.contains(b) || b.len() < 6, "second piece survived: {out}");
    }
}
