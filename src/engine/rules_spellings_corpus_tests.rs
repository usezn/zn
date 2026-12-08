//! The shared spellings corpus (`packages/zn-gate/test/fixtures/rule_spellings_corpus.json`, also run by the
//! Node and Python tests) against the Rust managed rules. `expect` is what a POSIX shell really does with the
//! text. Only the `destructive` cases apply: the `egress` cases are decided by the hook runner with a secret
//! vault, which the gateway does not have. Cases where the Rust verdict differs from `expect` are listed in
//! KNOWN_DIFFS with a reason; the test also fails when a listed case now agrees, so the list cannot go stale.

use super::rules::ManagedRuleset;
use crate::config::ManagedRulesConfig;
use std::collections::BTreeMap;

const CORPUS: &str =
    include_str!("../../packages/zn-gate/test/fixtures/rule_spellings_corpus.json");

/// The Rust restricted-command list blocks commands the corpus leaves alone (narrow by design in Node).
const STRICTER: &str = "Rust blocks it, the Node rules allow it by design";
/// Case ids whose Rust verdict differs from the corpus, with the reason.
const KNOWN_DIFFS: &[(&str, &str)] = &[
    ("persist-nodl-015", STRICTER),
    ("persist-nodl-023", STRICTER),
    ("persist-nodl-030", STRICTER),
];

fn rust_blocks(cmd: &str) -> bool {
    let args = serde_json::json!({ "command": cmd }).to_string();
    ManagedRuleset::evaluate(&ManagedRulesConfig::default(), "run_command", &args).is_err()
}

fn agrees(expect: &str, blocks: bool) -> bool {
    match expect {
        "either" => true,
        "allow" => !blocks,
        _ => blocks,
    }
}

#[test]
fn spellings_corpus_matches_known_differences() {
    let cases: Vec<serde_json::Value> = serde_json::from_str(CORPUS).expect("corpus parses");
    assert_eq!(
        cases.len(),
        313,
        "corpus size changed: review the known differences"
    );
    let known: BTreeMap<&str, &str> = KNOWN_DIFFS.iter().copied().collect();
    assert_eq!(
        known.len(),
        KNOWN_DIFFS.len(),
        "duplicate id in KNOWN_DIFFS"
    );
    let (mut checked, mut skipped, mut diffs) = (0usize, 0usize, 0usize);
    let mut problems: Vec<String> = Vec::new();
    let mut seen_diffs: Vec<String> = Vec::new();
    for c in &cases {
        let id = c["id"].as_str().unwrap();
        if c["kind"].as_str() != Some("destructive") {
            skipped += 1;
            continue;
        }
        checked += 1;
        let blocks = rust_blocks(c["cmd"].as_str().unwrap());
        let ok = agrees(c["expect"].as_str().unwrap(), blocks);
        if !ok {
            diffs += 1;
            seen_diffs.push(id.to_string());
        }
        match (ok, known.contains_key(id)) {
            (false, false) => problems.push(format!(
                "{id}: expected {}, Rust {} : {}",
                c["expect"],
                if blocks { "block" } else { "allow" },
                c["cmd"]
            )),
            (true, true) => problems.push(format!("{id}: now agrees, remove it from KNOWN_DIFFS")),
            _ => {}
        }
    }
    println!(
        "CORPUS checked={checked} egress_skipped={skipped} agree={} known_diffs={diffs}",
        checked - diffs
    );
    if let Ok(p) = std::env::var("ZN_CORPUS_DIFFS") {
        std::fs::write(p, seen_diffs.join("\n")).unwrap();
    }
    assert!(
        problems.is_empty(),
        "{} problems:\n{}",
        problems.len(),
        problems.join("\n")
    );
}
