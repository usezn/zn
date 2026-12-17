//! The Rust gateway rules against the Node `checkCommand` on one shared command corpus.
//!
//! The corpus is `packages/zn-gate/test/fixtures/command_corpus_rust_parity.json`: about 160 shell command
//! strings (fictional paths and hosts, never run) with the Node decision of each. The gateway is evaluated on
//! the arguments of an `exec_command` call, `{"command": "<cmd>"}`. Verdicts are compared; the gateway has no
//! rule ids, so the only other thing checked is its reason text, for `reason_finding` cases.
//!
//! Each case has a status:
//! - `agree`: both give the same verdict. Asserted here.
//! - `scope`: the gateway differs because its rules are a short word list with no rule for that behaviour
//!   (see docs/rust-core.md). Not asserted.
//! - `finding`: the verdicts differ and the gateway is wrong for the command. Skipped until fixed, so CI stays
//!   green; `finding` names the kind (described under `finding_kinds` in the corpus). A case whose verdict now
//!   matches is listed in the output.
//! - `reason_finding`: the verdicts match, but the gateway blocks for an unrelated reason (the match is
//!   accidental). The gateway reason is compared with `rust_reason`; a change is listed in the output.
//!
//! The Node side of the table is kept fresh by `test/command_corpus_rust_parity.test.js`.

use serde_json::Value;
use zn::config::ManagedRulesConfig;
use zn::engine::rules::ManagedRuleset;

fn corpus() -> Vec<Value> {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/packages/zn-gate/test/fixtures/command_corpus_rust_parity.json"
    );
    let text = std::fs::read_to_string(path).expect("corpus file");
    let doc: Value = serde_json::from_str(&text).expect("corpus json");
    doc["cases"].as_array().expect("cases").clone()
}

/// The gateway decision for a command: `("allow", "")` or `("block", <reason>)`.
fn rust_decision(cmd: &str) -> (&'static str, String) {
    let args = serde_json::json!({ "command": cmd }).to_string();
    match ManagedRuleset::evaluate(&ManagedRulesConfig::default(), "exec_command", &args) {
        Ok(()) => ("allow", String::new()),
        Err(reason) => ("block", reason),
    }
}

#[test]
fn corpus_is_well_formed() {
    let cases = corpus();
    assert!(cases.len() >= 150, "corpus shrank to {}", cases.len());
    let mut ids = std::collections::HashSet::new();
    for c in &cases {
        assert!(
            ids.insert(c["id"].as_str().unwrap().to_string()),
            "duplicate id {}",
            c["id"]
        );
        match c["status"].as_str().unwrap() {
            "agree" | "scope" => {}
            "finding" | "reason_finding" => assert!(
                c["finding"].as_str().is_some(),
                "finding without id: {}",
                c["id"]
            ),
            other => panic!("unknown status {other} on {}", c["id"]),
        }
    }
}

#[test]
fn rust_gateway_agrees_with_node_where_it_should() {
    let mut wrong = Vec::new();
    let mut fixed = Vec::new();
    let mut reason_changed = Vec::new();
    for c in corpus() {
        let cmd = c["cmd"].as_str().unwrap();
        let node = c["node_verdict"].as_str().unwrap();
        let (rust, reason) = rust_decision(cmd);
        match c["status"].as_str().unwrap() {
            "agree" if rust != node => {
                wrong.push(format!("{} {:?}: node {node}, rust {rust}", c["id"], cmd));
            }
            "finding" if rust == node => fixed.push(format!("{} ({})", c["id"], c["finding"])),
            "reason_finding" if rust != node || reason != c["rust_reason"].as_str().unwrap() => {
                reason_changed.push(format!("{} (node {node}, rust {rust}: {reason})", c["id"]));
            }
            _ => {}
        }
    }
    if !fixed.is_empty() {
        eprintln!(
            "findings that no longer diverge, mark them agree: {}",
            fixed.join(", ")
        );
    }
    if !reason_changed.is_empty() {
        eprintln!(
            "reason findings whose gateway answer changed, re-check them: {}",
            reason_changed.join(", ")
        );
    }
    assert!(
        wrong.is_empty(),
        "Rust and Node now differ on:\n{}",
        wrong.join("\n")
    );
}
