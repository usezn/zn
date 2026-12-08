//! Property tests for the decoders of the managed rules that read hidden or rebuilt text: the Unicode tag
//! character reader and the `set` variable expansion. They check what must hold for any input (no panic, a
//! bounded size, a fail-closed marker past a limit) and not what the rules decide. Every value is made up.
//! The generator uses a fixed case count and no failure persistence, so a run leaves no file behind.

use super::*;
use proptest::prelude::*;

fn tags(s: &str) -> String {
    s.chars()
        .map(|c| char::from_u32(0xE0000 + c as u32).unwrap())
        .collect()
}

/// A piece of text: ASCII words, tag characters (letters, controls, the cancel tag), flag parts and
/// multibyte characters, so every branch of the reader is reachable.
fn piece() -> impl Strategy<Value = String> {
    prop_oneof![
        "[a-z ]{0,8}",
        "[a-z0-9]{1,8}".prop_map(|s| tags(&s)),
        Just("\u{E0000}".to_string()),
        Just("\u{E0001}".to_string()),
        Just("\u{E007F}".to_string()),
        Just("\u{1F3F4}".to_string()),
        Just("\u{E0100}".to_string()),
        Just("\u{e9}\u{4e2d}\u{1F600}".to_string()),
        Just("{\"a\":\"b\"}".to_string()),
    ]
}

fn has_tag(s: &str) -> bool {
    s.chars().any(is_tag_char)
}

proptest! {
    #![proptest_config(ProptestConfig {
        cases: 256,
        failure_persistence: None,
        ..ProptestConfig::default()
    })]

    #[test]
    fn tag_reader_never_panics_and_never_grows(parts in proptest::collection::vec(piece(), 0..24)) {
        let input: String = parts.concat();
        match decode_tag_runs(&input) {
            Some(out) => {
                prop_assert!(out.len() <= input.len(), "{} -> {}", input.len(), out.len());
                if !input.contains('\u{1F3F4}') {
                    prop_assert!(!has_tag(&out), "a tag character survived: {out:?}");
                }
            }
            None => {
                // Nothing spelled: either no tag character at all, or only controls and flags.
                let spelled = input.chars().any(|c| (0xE0020..=0xE007E).contains(&(c as u32)));
                if !has_tag(&input) {
                    prop_assert!(!spelled);
                }
            }
        }
    }

    #[test]
    fn a_hidden_sentence_reads_back_as_the_ascii_it_spells(
        head in "[a-z ]{0,10}",
        hidden in "[ -~]{1,40}",
        tail in "[a-z ]{0,10}",
    ) {
        let input = format!("{head}{}{tail}", tags(&hidden));
        let out = decode_tag_runs(&input).expect("a run of printable tag characters spells something");
        prop_assert_eq!(out, format!("{head} {hidden} {tail}"));
    }

    #[test]
    fn a_subdivision_flag_is_left_alone(code in "[a-z0-9]{2,7}") {
        let flag = format!("\u{1F3F4}{}\u{E007F}", tags(&code));
        prop_assert_eq!(decode_tag_runs(&flag), None);
        let with_text = format!("see {flag} here");
        prop_assert_eq!(decode_tag_runs(&with_text), None);
    }

    #[test]
    fn set_expansion_stays_within_its_cap(
        names in proptest::collection::vec("[a-z]{1,3}", 1..40),
        values in proptest::collection::vec(
            prop_oneof!["[a-z]{0,20}", Just("\u{e9}".repeat(40)), Just("\u{1F600}".repeat(30))],
            1..40,
        ),
        refs in 0usize..60,
    ) {
        let mut line = String::new();
        for (i, name) in names.iter().enumerate() {
            let value = &values[i % values.len()];
            line.push_str(&format!("set {name}={value}&& "));
        }
        for i in 0..refs {
            let name = &names[i % names.len()];
            line.push_str(&format!("%{name}%%{name}%"));
        }
        line.push_str(" %x%");
        let out = expand_cmd_set_vars(&line);
        let cap = line.len().max(MIN_SET_OUTPUT).saturating_mul(2);
        prop_assert!(out.len() <= cap + FOLD_OVERFLOW_MARKER.len(), "{} -> {}", line.len(), out.len());
    }

    #[test]
    fn set_expansion_past_a_limit_ends_with_the_fail_closed_marker(
        extra in 1usize..10,
        long in 0usize..2,
    ) {
        // More variables than the limit, or one value longer than the limit.
        let mut line = String::new();
        if long == 1 {
            line.push_str(&format!("set a={}&& echo %a%", "w".repeat(MAX_SET_VALUE + extra)));
        } else {
            for i in 0..MAX_SET_VARS + extra {
                line.push_str(&format!("set v{i}=w&& "));
            }
            line.push_str("echo %v0%");
        }
        let out = expand_cmd_set_vars(&line);
        prop_assert!(out.ends_with(FOLD_OVERFLOW_MARKER), "{out:?}");
    }

    #[test]
    fn text_without_a_percent_sign_is_not_changed_by_set_expansion(text in "[ -$&-~\n]{0,200}") {
        prop_assert_eq!(expand_cmd_set_vars(&text), text);
    }

    #[test]
    fn evaluating_set_chains_ends_with_a_verdict(
        depth in 1usize..30,
        seed in "[a-z]{1,4}",
    ) {
        // Each variable doubles the one before it: the verdict must come back in bounded time.
        let mut line = format!("set v0={seed}");
        for i in 1..depth {
            line.push_str(&format!("&& set v{i}=%v{}%%v{}%", i - 1, i - 1));
        }
        line.push_str(&format!("&& echo %v{}%", depth - 1));
        let args = serde_json::json!({ "command": line }).to_string();
        let start = std::time::Instant::now();
        let _ = ManagedRuleset::evaluate(&ManagedRulesConfig::default(), "bash", &args);
        prop_assert!(start.elapsed() < std::time::Duration::from_secs(10), "{:?}", start.elapsed());
    }
}
