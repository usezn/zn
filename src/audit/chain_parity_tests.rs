//! The Rust audit chain, held against the scenarios of the shared fixtures in
//! `tests/fixtures/audit-chain-parity/expected.json` (the Node and Python evidence verifiers read
//! the same file). The Rust chain lives in SQLite rows and has no `prev_hash` field, so file-format
//! cases do not apply and "chain link" and "tamper" are one class here: a row hash no longer
//! matches. Where the others report a 0-based line index, this reports the SQLite rowid, which is
//! that index plus one.

use super::chain::{self, Anchor, AnchorCheck, RowFields};
use super::*;
use rusqlite::Connection;

const EXPECTED: &str = include_str!("../../tests/fixtures/audit-chain-parity/expected.json");
const N: usize = 6;

fn expected() -> serde_json::Value {
    serde_json::from_str(EXPECTED).expect("expected.json")
}

fn fresh(rows: usize) -> (tempfile::TempDir, String) {
    let d = tempfile::tempdir().expect("temp dir");
    let p = d.path().join("zn.db").to_string_lossy().into_owned();
    let v = AuditVault::new(&p, None).unwrap();
    for i in 0..rows {
        v.log(AuditEntry::new("TOOL_CALL", format!("tool{i}"), "ALLOWED"))
            .unwrap();
    }
    (d, p)
}

fn check(p: &str) -> chain::ChainReport {
    chain::verify_path(p, None, None).expect("verify")
}

fn open(p: &str) -> Connection {
    Connection::open(p).expect("open")
}

fn break_row(p: &str) -> Option<i64> {
    check(p).broken.map(|b| b.rowid)
}

fn mutate(name: &str, p: &str) {
    let c = open(p);
    match name {
        "reordered" => {
            for sql in [
                "UPDATE audit_logs SET rowid = 100 WHERE rowid = 2",
                "UPDATE audit_logs SET rowid = 2 WHERE rowid = 3",
                "UPDATE audit_logs SET rowid = 3 WHERE rowid = 100",
            ] {
                c.execute(sql, []).unwrap();
            }
        }
        "duplicated_line" => {
            // A copy of row 3 (same hash) put at position 4. The id is the primary key, so the copy
            // needs its own id.
            c.execute(
                "UPDATE audit_logs SET rowid = rowid + 100 WHERE rowid >= 4",
                [],
            )
            .unwrap();
            c.execute(
                "UPDATE audit_logs SET rowid = rowid - 99 WHERE rowid >= 104",
                [],
            )
            .unwrap();
            c.execute(
                "INSERT INTO audit_logs (rowid, id, timestamp, event, tool_name, status, policy_match, agent_id, namespace, payload_sha256, row_hash)
                 SELECT 4, 'copy-of-row-3', timestamp, event, tool_name, status, policy_match, agent_id, namespace, payload_sha256, row_hash
                 FROM audit_logs WHERE rowid = 3",
                [],
            )
            .unwrap();
        }
        "wrong_prev_hash" => {
            c.execute(
                "UPDATE audit_logs SET row_hash = zeroblob(32) WHERE rowid = 4",
                [],
            )
            .unwrap();
        }
        "damaged_middle" => {
            c.execute(
                "UPDATE audit_logs SET tool_name = 'edited' WHERE rowid = 3",
                [],
            )
            .unwrap();
        }
        other => panic!("no mutation for {other}"),
    }
}

#[test]
fn valid_and_empty_chains_verify() {
    let (_d, p) = fresh(N);
    let r = check(&p);
    assert!(r.is_ok() && r.broken.is_none());
    assert_eq!((r.total, r.chained), (N as u64, N as u64));
    let (_d2, p2) = fresh(0);
    assert!(check(&p2).is_ok());
}

#[test]
fn truncation_at_a_row_boundary_passes_alone_and_fails_with_a_saved_tip() {
    assert_eq!(
        expected()["rust"]["truncated_at_line_boundary"]["anchor_detects"],
        true
    );
    let (_d, p) = fresh(N);
    let full = check(&p);
    let anchor = Anchor {
        tip: full.tip.unwrap(),
        rows: full.chained,
    };
    open(&p)
        .execute("DELETE FROM audit_logs WHERE rowid > 4", [])
        .unwrap();
    assert!(
        check(&p).is_ok(),
        "same verdict as the Node and Python verifiers: valid"
    );
    let r = chain::verify_path(&p, None, Some(&anchor)).unwrap();
    assert_eq!(
        r.anchor,
        AnchorCheck::Shorter {
            have: 4,
            saved: N as u64
        }
    );
}

#[test]
fn damaged_scenarios_break_at_the_expected_row() {
    let exp = expected();
    for name in [
        "reordered",
        "duplicated_line",
        "wrong_prev_hash",
        "damaged_middle",
    ] {
        let want = &exp["rust"][name];
        assert_eq!(want["ok"], false);
        let (_d, p) = fresh(N);
        mutate(name, &p);
        // The Node and Python index of the same scenario, plus one, is the rowid.
        let node_index = exp["scenarios"][name]["broken_index"].as_i64().unwrap();
        assert_eq!(break_row(&p), want["break_row"].as_i64(), "{name}");
        if name != "damaged_middle" {
            assert_eq!(
                want["break_row"].as_i64().unwrap(),
                node_index + 1,
                "{name}: same position as the other verifiers"
            );
        }
    }
}

#[test]
fn a_200000_row_chain_verifies_and_a_change_in_the_middle_is_found_at_its_row() {
    let (_d, p) = fresh(0);
    let n = expected()["large"]["records"].as_u64().unwrap();
    let c = open(&p);
    c.execute_batch("BEGIN").unwrap();
    {
        let mut ins = c
            .prepare("INSERT INTO audit_logs (id, timestamp, event, tool_name, status, payload_sha256, row_hash) VALUES (?1, ?2, 'TOOL_CALL', ?3, 'ALLOWED', NULL, ?4)")
            .unwrap();
        let mut prev = [0u8; 32];
        for i in 0..n {
            let (id, tool) = (format!("ev-{i}"), format!("tool{i}"));
            let h = chain::row_digest(
                &prev,
                &RowFields {
                    id: &id,
                    timestamp: "2026-01-01T00:00:00Z",
                    event: "TOOL_CALL",
                    tool_name: &tool,
                    status: "ALLOWED",
                    policy_match: None,
                    agent_id: None,
                    namespace: None,
                    payload_sha256: None,
                },
            );
            ins.execute(rusqlite::params![id, "2026-01-01T00:00:00Z", tool, &h[..]])
                .unwrap();
            prev = h;
        }
    }
    c.execute_batch("COMMIT").unwrap();
    let r = check(&p);
    assert!(r.is_ok(), "{:?}", r.broken);
    assert_eq!((r.total, r.chained), (n, n));
    let at = expected()["large"]["tamper_index"].as_i64().unwrap();
    c.execute(
        "UPDATE audit_logs SET tool_name = 'edited' WHERE id = ?1",
        [format!("ev-{at}")],
    )
    .unwrap();
    assert_eq!(break_row(&p), Some(at + 1));
}
