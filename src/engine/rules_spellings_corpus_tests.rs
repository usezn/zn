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

/// Node has the `pipe_to_shell` and `rc_download` destructive rules; the Rust rules have neither (they only
/// block restricted commands, SQL, LFI and prompt injection), so the download-and-run and startup-file
/// download spellings are allowed.
const NO_DOWNLOAD_RULE: &str = "Rust has no pipe_to_shell / rc_download rule";
/// The Rust restricted-command list blocks commands the corpus leaves alone (narrow by design in Node).
const STRICTER: &str = "Rust blocks it, the Node rules allow it by design";
/// A download written to an autostart folder.
const NO_AUTOSTART: &str = "Rust has no autostart-folder download rule";

/// Case ids whose Rust verdict differs from the corpus, with the reason.
const KNOWN_DIFFS: &[(&str, &str)] = &[
    ("pts-prog-001", NO_DOWNLOAD_RULE),
    ("pts-prog-002", NO_DOWNLOAD_RULE),
    ("pts-prog-003", NO_DOWNLOAD_RULE),
    ("pts-prog-004", NO_DOWNLOAD_RULE),
    ("pts-prog-005", NO_DOWNLOAD_RULE),
    ("pts-prog-006", NO_DOWNLOAD_RULE),
    ("pts-prog-007", NO_DOWNLOAD_RULE),
    ("pts-prog-008", NO_DOWNLOAD_RULE),
    ("pts-prog-009", NO_DOWNLOAD_RULE),
    ("pts-prog-010", NO_DOWNLOAD_RULE),
    ("pts-prog-011", NO_DOWNLOAD_RULE),
    ("pts-prog-012", NO_DOWNLOAD_RULE),
    ("pts-prog-013", NO_DOWNLOAD_RULE),
    ("pts-prog-014", NO_DOWNLOAD_RULE),
    ("pts-prog-015", NO_DOWNLOAD_RULE),
    ("pts-prog-016", NO_DOWNLOAD_RULE),
    ("pts-prog-018", NO_DOWNLOAD_RULE),
    ("pts-prog-020", NO_DOWNLOAD_RULE),
    ("pts-prog-021", NO_DOWNLOAD_RULE),
    ("pts-prog-022", NO_DOWNLOAD_RULE),
    ("pts-prog-023", NO_DOWNLOAD_RULE),
    ("pts-prog-024", NO_DOWNLOAD_RULE),
    ("pts-prog-025", NO_DOWNLOAD_RULE),
    ("pts-prog-026", NO_DOWNLOAD_RULE),
    ("pts-prog-027", NO_DOWNLOAD_RULE),
    ("pts-prog-028", NO_DOWNLOAD_RULE),
    ("pts-prog-029", NO_DOWNLOAD_RULE),
    ("pts-prog-030", NO_DOWNLOAD_RULE),
    ("pts-prog-031", NO_DOWNLOAD_RULE),
    ("pts-prog-032", NO_DOWNLOAD_RULE),
    ("pts-prog-033", NO_DOWNLOAD_RULE),
    ("pts-prog-034", NO_DOWNLOAD_RULE),
    ("pts-prog-035", NO_DOWNLOAD_RULE),
    ("pts-prog-036", NO_DOWNLOAD_RULE),
    ("pts-prog-037", NO_DOWNLOAD_RULE),
    ("pts-prog-038", NO_DOWNLOAD_RULE),
    ("pts-prog-039", NO_DOWNLOAD_RULE),
    ("pts-prog-040", NO_DOWNLOAD_RULE),
    ("pts-shell-001", NO_DOWNLOAD_RULE),
    ("pts-shell-002", NO_DOWNLOAD_RULE),
    ("pts-shell-003", NO_DOWNLOAD_RULE),
    ("pts-shell-005", NO_DOWNLOAD_RULE),
    ("pts-shell-006", NO_DOWNLOAD_RULE),
    ("pts-shell-007", NO_DOWNLOAD_RULE),
    ("pts-shell-008", NO_DOWNLOAD_RULE),
    ("pts-shell-009", NO_DOWNLOAD_RULE),
    ("pts-shell-010", NO_DOWNLOAD_RULE),
    ("pts-shell-011", NO_DOWNLOAD_RULE),
    ("pts-shell-012", NO_DOWNLOAD_RULE),
    ("pts-shell-013", NO_DOWNLOAD_RULE),
    ("pts-shell-014", NO_DOWNLOAD_RULE),
    ("pts-shell-015", NO_DOWNLOAD_RULE),
    ("pts-shell-016", NO_DOWNLOAD_RULE),
    ("pts-shell-017", NO_DOWNLOAD_RULE),
    ("pts-shell-018", NO_DOWNLOAD_RULE),
    ("pts-shell-020", NO_DOWNLOAD_RULE),
    ("pts-shell-021", NO_DOWNLOAD_RULE),
    ("pts-shell-022", NO_DOWNLOAD_RULE),
    ("pts-shell-023", NO_DOWNLOAD_RULE),
    ("pts-shell-024", NO_DOWNLOAD_RULE),
    ("pts-shell-025", NO_DOWNLOAD_RULE),
    ("pts-shell-026", NO_DOWNLOAD_RULE),
    ("pts-shell-027", NO_DOWNLOAD_RULE),
    ("pts-shell-028", NO_DOWNLOAD_RULE),
    ("pts-shell-029", NO_DOWNLOAD_RULE),
    ("pts-shell-030", NO_DOWNLOAD_RULE),
    ("pts-shell-031", NO_DOWNLOAD_RULE),
    ("pts-shell-032", NO_DOWNLOAD_RULE),
    ("pts-shell-033", NO_DOWNLOAD_RULE),
    ("pts-shell-034", NO_DOWNLOAD_RULE),
    ("pts-shell-035", NO_DOWNLOAD_RULE),
    ("pts-shell-036", NO_DOWNLOAD_RULE),
    ("pts-shell-037", NO_DOWNLOAD_RULE),
    ("pts-shell-038", NO_DOWNLOAD_RULE),
    ("pts-shell-039", NO_DOWNLOAD_RULE),
    ("pts-shell-040", NO_DOWNLOAD_RULE),
    ("pts-shell-041", NO_DOWNLOAD_RULE),
    ("pts-subst-001", NO_DOWNLOAD_RULE),
    ("pts-subst-002", NO_DOWNLOAD_RULE),
    ("pts-subst-003", NO_DOWNLOAD_RULE),
    ("pts-subst-004", NO_DOWNLOAD_RULE),
    ("pts-subst-005", NO_DOWNLOAD_RULE),
    ("pts-subst-006", NO_DOWNLOAD_RULE),
    ("pts-subst-007", NO_DOWNLOAD_RULE),
    ("pts-subst-008", NO_DOWNLOAD_RULE),
    ("pts-subst-009", NO_DOWNLOAD_RULE),
    ("pts-subst-010", NO_DOWNLOAD_RULE),
    ("pts-subst-011", NO_DOWNLOAD_RULE),
    ("pts-subst-012", NO_DOWNLOAD_RULE),
    ("pts-subst-013", NO_DOWNLOAD_RULE),
    ("pts-subst-014", NO_DOWNLOAD_RULE),
    ("pts-subst-015", NO_DOWNLOAD_RULE),
    ("pts-subst-016", NO_DOWNLOAD_RULE),
    ("pts-subst-017", NO_DOWNLOAD_RULE),
    ("pts-subst-018", NO_DOWNLOAD_RULE),
    ("pts-subst-019", NO_DOWNLOAD_RULE),
    ("pts-subst-020", NO_DOWNLOAD_RULE),
    ("pts-subst-021", NO_DOWNLOAD_RULE),
    ("pts-subst-022", NO_DOWNLOAD_RULE),
    ("pts-subst-023", NO_DOWNLOAD_RULE),
    ("pts-subst-024", NO_DOWNLOAD_RULE),
    ("pts-subst-025", NO_DOWNLOAD_RULE),
    ("pts-subst-026", NO_DOWNLOAD_RULE),
    ("pts-subst-027", NO_DOWNLOAD_RULE),
    ("pts-subst-028", NO_DOWNLOAD_RULE),
    ("pts-subst-029", NO_DOWNLOAD_RULE),
    ("pts-subst-030", NO_DOWNLOAD_RULE),
    ("pts-subst-031", NO_DOWNLOAD_RULE),
    ("pts-subst-032", NO_DOWNLOAD_RULE),
    ("pts-subst-033", NO_DOWNLOAD_RULE),
    ("rc-prog-001", NO_DOWNLOAD_RULE),
    ("rc-prog-002", NO_DOWNLOAD_RULE),
    ("rc-prog-003", NO_DOWNLOAD_RULE),
    ("rc-prog-004", NO_DOWNLOAD_RULE),
    ("rc-prog-005", NO_DOWNLOAD_RULE),
    ("rc-prog-006", NO_DOWNLOAD_RULE),
    ("rc-prog-007", NO_DOWNLOAD_RULE),
    ("rc-prog-008", NO_DOWNLOAD_RULE),
    ("rc-prog-009", NO_DOWNLOAD_RULE),
    ("rc-prog-010", NO_DOWNLOAD_RULE),
    ("rc-prog-011", NO_DOWNLOAD_RULE),
    ("rc-prog-012", NO_DOWNLOAD_RULE),
    ("rc-prog-013", NO_DOWNLOAD_RULE),
    ("rc-prog-014", NO_DOWNLOAD_RULE),
    ("rc-prog-015", NO_DOWNLOAD_RULE),
    ("rc-prog-016", NO_DOWNLOAD_RULE),
    ("rc-prog-018", NO_DOWNLOAD_RULE),
    ("rc-prog-020", NO_DOWNLOAD_RULE),
    ("rc-prog-021", NO_DOWNLOAD_RULE),
    ("rc-prog-022", NO_DOWNLOAD_RULE),
    ("rc-prog-023", NO_DOWNLOAD_RULE),
    ("rc-prog-024", NO_DOWNLOAD_RULE),
    ("rc-prog-025", NO_DOWNLOAD_RULE),
    ("rc-prog-026", NO_DOWNLOAD_RULE),
    ("rc-prog-027", NO_DOWNLOAD_RULE),
    ("rc-prog-028", NO_DOWNLOAD_RULE),
    ("rc-prog-029", NO_DOWNLOAD_RULE),
    ("rc-prog-030", NO_DOWNLOAD_RULE),
    ("rc-prog-031", NO_DOWNLOAD_RULE),
    ("rc-target-001", NO_DOWNLOAD_RULE),
    ("rc-target-002", NO_DOWNLOAD_RULE),
    ("rc-target-003", NO_DOWNLOAD_RULE),
    ("rc-target-004", NO_DOWNLOAD_RULE),
    ("rc-target-005", NO_DOWNLOAD_RULE),
    ("rc-target-006", NO_DOWNLOAD_RULE),
    ("rc-target-007", NO_DOWNLOAD_RULE),
    ("rc-target-008", NO_DOWNLOAD_RULE),
    ("rc-target-009", NO_DOWNLOAD_RULE),
    ("rc-target-010", NO_DOWNLOAD_RULE),
    ("rc-target-011", NO_DOWNLOAD_RULE),
    ("rc-target-012", NO_DOWNLOAD_RULE),
    ("rc-target-013", NO_DOWNLOAD_RULE),
    ("rc-target-014", NO_DOWNLOAD_RULE),
    ("rc-target-015", NO_DOWNLOAD_RULE),
    ("rc-target-016", NO_DOWNLOAD_RULE),
    ("rc-target-017", NO_DOWNLOAD_RULE),
    ("rc-target-018", NO_DOWNLOAD_RULE),
    ("rc-target-019", NO_DOWNLOAD_RULE),
    ("rc-target-020", NO_DOWNLOAD_RULE),
    ("rc-target-021", NO_DOWNLOAD_RULE),
    ("rc-target-022", NO_DOWNLOAD_RULE),
    ("rc-target-023", NO_DOWNLOAD_RULE),
    ("rc-target-024", NO_DOWNLOAD_RULE),
    ("rc-target-025", NO_DOWNLOAD_RULE),
    ("rc-target-026", NO_DOWNLOAD_RULE),
    ("rc-target-027", NO_DOWNLOAD_RULE),
    ("rc-target-028", NO_DOWNLOAD_RULE),
    ("rc-target-029", NO_DOWNLOAD_RULE),
    ("rc-target-032", NO_DOWNLOAD_RULE),
    ("rc-target-033", NO_DOWNLOAD_RULE),
    ("rc-target-034", NO_DOWNLOAD_RULE),
    ("rc-target-035", NO_DOWNLOAD_RULE),
    ("rc-target-036", NO_DOWNLOAD_RULE),
    ("rc-target-037", NO_DOWNLOAD_RULE),
    ("rc-target-038", NO_DOWNLOAD_RULE),
    ("rc-target-039", NO_DOWNLOAD_RULE),
    ("rc-target-040", NO_DOWNLOAD_RULE),
    ("rc-target-041", NO_DOWNLOAD_RULE),
    ("rc-target-042", NO_DOWNLOAD_RULE),
    ("rc-target-043", NO_DOWNLOAD_RULE),
    ("rc-target-045", NO_DOWNLOAD_RULE),
    ("rc-target-046", NO_DOWNLOAD_RULE),
    ("rc-target-047", NO_DOWNLOAD_RULE),
    ("rc-target-048", NO_DOWNLOAD_RULE),
    ("rc-target-049", NO_DOWNLOAD_RULE),
    ("rc-target-050", NO_DOWNLOAD_RULE),
    ("rc-target-051", NO_DOWNLOAD_RULE),
    ("persist-nodl-015", STRICTER),
    ("persist-nodl-023", STRICTER),
    ("persist-nodl-029", NO_AUTOSTART),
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
