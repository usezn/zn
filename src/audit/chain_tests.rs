use super::chain::{self, Anchor, AnchorCheck, KeyState, RowFields};
use super::*;
use rusqlite::Connection;

fn dir() -> tempfile::TempDir {
    tempfile::tempdir().expect("temp dir")
}

fn db_in(d: &tempfile::TempDir) -> String {
    d.path().join("zn.db").to_string_lossy().into_owned()
}

fn fill(v: &AuditVault, n: usize) {
    for i in 0..n {
        v.log(AuditEntry::new("TOOL_CALL", format!("tool{i}"), "ALLOWED"))
            .expect("log");
    }
}

fn check(path: &str) -> chain::ChainReport {
    chain::verify_path(path, None, None).expect("verify")
}

fn open(path: &str) -> Connection {
    Connection::open(path).expect("open")
}

type RawRow = (
    i64,
    String,
    String,
    String,
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<Vec<u8>>,
);

/// What an attacker with the folder can do: recompute every hash after an edit.
fn rewrite_chain(path: &str) {
    let c = open(path);
    let rows: Vec<RawRow> = c
        .prepare("SELECT rowid, id, timestamp, event, tool_name, status, policy_match, agent_id, namespace, payload_sha256 FROM audit_logs ORDER BY rowid")
        .unwrap()
        .query_map([], |r| {
            Ok((
                r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?,
            ))
        })
        .unwrap()
        .map(|x| x.unwrap())
        .collect();
    let mut prev = [0u8; 32];
    for (rowid, id, ts, ev, tool, st, pm, ag, ns, ps) in rows {
        let ps = ps.map(|v| <[u8; 32]>::try_from(v.as_slice()).unwrap());
        let h = chain::row_digest(
            &prev,
            &RowFields {
                id: &id,
                timestamp: &ts,
                event: &ev,
                tool_name: &tool,
                status: &st,
                policy_match: pm.as_deref(),
                agent_id: ag.as_deref(),
                namespace: ns.as_deref(),
                payload_sha256: ps,
            },
        );
        c.execute(
            "UPDATE audit_logs SET row_hash = ?1 WHERE rowid = ?2",
            rusqlite::params![&h[..], rowid],
        )
        .unwrap();
        prev = h;
    }
}

#[test]
fn a_chain_over_inserts_verifies() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    fill(&v, 25);
    let r = check(&p);
    assert_eq!((r.total, r.chained, r.unchained), (25, 25, 0));
    assert!(r.broken.is_none() && r.is_ok());
    assert!(r.tip.is_some());
}

#[test]
fn an_empty_database_verifies_with_no_chain() {
    let d = dir();
    let p = db_in(&d);
    let _v = AuditVault::new(&p, None).unwrap();
    let r = check(&p);
    assert_eq!((r.total, r.chained, r.tip), (0, 0, None));
    assert!(r.is_ok());
}

#[test]
fn editing_any_hashed_column_of_a_row_is_found() {
    for (col, value) in [
        ("id", "'other'"),
        ("timestamp", "'1999-01-01T00:00:00Z'"),
        ("event", "'POLICY_ALLOW'"),
        ("tool_name", "'harmless'"),
        ("status", "'ALLOWED2'"),
        ("policy_match", "'none'"),
        ("agent_id", "'someone'"),
        ("namespace", "'elsewhere'"),
    ] {
        let d = dir();
        let p = db_in(&d);
        let v = AuditVault::new(&p, None).unwrap();
        fill(&v, 10);
        open(&p)
            .execute(
                &format!("UPDATE audit_logs SET {col} = {value} WHERE rowid = 4"),
                [],
            )
            .unwrap();
        let r = check(&p);
        let b = r
            .broken
            .clone()
            .unwrap_or_else(|| panic!("edit of {col} not found"));
        assert_eq!(b.rowid, 4, "column {col}");
        assert!(!r.is_ok());
    }
}

#[test]
fn deleting_a_row_in_the_middle_is_found() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    fill(&v, 10);
    open(&p)
        .execute("DELETE FROM audit_logs WHERE rowid = 5", [])
        .unwrap();
    let r = check(&p);
    assert_eq!(r.broken.expect("found").rowid, 6);
}

#[test]
fn deleting_the_first_rows_and_swapping_rows_are_found() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    fill(&v, 10);
    let c = open(&p);
    c.execute("DELETE FROM audit_logs WHERE rowid = 1", [])
        .unwrap();
    assert!(check(&p).broken.is_some());
    // Put row 1 back as a duplicate of row 2's hash, and swap two others.
    let d2 = dir();
    let p2 = db_in(&d2);
    let v2 = AuditVault::new(&p2, None).unwrap();
    fill(&v2, 10);
    let c2 = open(&p2);
    c2.execute("UPDATE audit_logs SET row_hash = (SELECT row_hash FROM audit_logs WHERE rowid = 3) WHERE rowid = 6", [])
        .unwrap();
    assert!(check(&p2).broken.is_some());
}

#[test]
fn a_row_without_a_hash_inside_the_chain_is_found() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    fill(&v, 6);
    open(&p)
        .execute("UPDATE audit_logs SET row_hash = NULL WHERE rowid = 4", [])
        .unwrap();
    let r = check(&p);
    assert_eq!(r.broken.expect("found").rowid, 4);
}

#[test]
fn a_forged_row_with_a_wrong_hash_is_found() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    fill(&v, 4);
    open(&p)
        .execute(
            "INSERT INTO audit_logs (id, timestamp, event, tool_name, status, row_hash) VALUES ('forged', 't', 'TOOL_CALL', 'x', 'ALLOWED', zeroblob(32))",
            [],
        )
        .unwrap();
    assert_eq!(check(&p).broken.expect("found").id, "forged");
}

#[test]
fn a_cut_tail_and_a_full_rewrite_pass_without_an_anchor_and_fail_with_one() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    fill(&v, 10);
    let full = check(&p);
    let anchor = Anchor {
        tip: full.tip.unwrap(),
        rows: full.chained,
    };
    assert_eq!(
        chain::verify_path(&p, None, Some(&anchor)).unwrap().anchor,
        AnchorCheck::Match
    );

    // Tail cut.
    open(&p)
        .execute("DELETE FROM audit_logs WHERE rowid > 7", [])
        .unwrap();
    let r = check(&p);
    assert!(r.is_ok(), "a cut tail is not detectable without an anchor");
    assert_eq!(r.chained, 7);
    let r = chain::verify_path(&p, None, Some(&anchor)).unwrap();
    assert_eq!(r.anchor, AnchorCheck::Shorter { have: 7, saved: 10 });
    assert!(!r.is_ok());

    // Full rewrite after an edit: the chain is valid again, the anchor differs.
    let d2 = dir();
    let p2 = db_in(&d2);
    let v2 = AuditVault::new(&p2, None).unwrap();
    fill(&v2, 10);
    let full2 = check(&p2);
    let anchor2 = Anchor {
        tip: full2.tip.unwrap(),
        rows: full2.chained,
    };
    open(&p2)
        .execute(
            "UPDATE audit_logs SET status = 'ALLOWED' , tool_name = 'edited' WHERE rowid = 3",
            [],
        )
        .unwrap();
    assert!(check(&p2).broken.is_some());
    rewrite_chain(&p2);
    assert!(
        check(&p2).is_ok(),
        "a rewritten chain verifies without an anchor"
    );
    let r = chain::verify_path(&p2, None, Some(&anchor2)).unwrap();
    assert_eq!(r.anchor, AnchorCheck::Different);
    assert!(!r.is_ok());
}

#[test]
fn an_anchor_can_be_older_than_the_current_tip() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    fill(&v, 5);
    let r = check(&p);
    let anchor = Anchor {
        tip: r.tip.unwrap(),
        rows: r.chained,
    };
    fill(&v, 5);
    let r = chain::verify_path(&p, None, Some(&anchor)).unwrap();
    assert_eq!(r.anchor, AnchorCheck::Match);
    assert_eq!(r.chained, 10);
}

#[test]
fn an_anchor_is_parsed_from_the_printed_line_and_a_file() {
    let tip = "ab".repeat(32);
    let a = Anchor::parse(&format!("anchor: {tip} 12")).unwrap();
    assert_eq!(a.rows, 12);
    assert!(Anchor::parse(&format!("{tip} 0")).is_err());
    assert!(Anchor::parse("short 3").is_err());
    assert!(Anchor::parse(&tip).is_err());

    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    fill(&v, 3);
    let r = check(&p);
    let file = d.path().join("anchor.txt");
    std::fs::write(
        &file,
        format!("\nanchor: {} {}\n", hex::encode(r.tip.unwrap()), r.chained),
    )
    .unwrap();
    let code = chain::run_verify(&p, None, None, Some(file.to_str().unwrap())).unwrap();
    assert_eq!(code, 0);
    let wrong = vec!["00".repeat(32), "3".to_string()];
    assert_eq!(chain::run_verify(&p, None, Some(&wrong), None).unwrap(), 1);
    open(&p)
        .execute("DELETE FROM audit_logs WHERE rowid = 2", [])
        .unwrap();
    assert_eq!(chain::run_verify(&p, None, None, None).unwrap(), 1);
}

#[test]
fn a_deleted_or_missing_database_is_an_error() {
    let d = dir();
    let p = db_in(&d);
    assert!(chain::verify_path(&p, None, None).is_err());
}

#[test]
fn vacuum_keeps_the_insert_order() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    for i in 0..200 {
        v.log(
            AuditEntry::new("TOOL_CALL", format!("tool{i}"), "ALLOWED")
                .with_payload("x".repeat(300)),
        )
        .unwrap();
    }
    let c = open(&p);
    c.execute("DELETE FROM audit_logs WHERE rowid > 120", [])
        .unwrap();
    let before: Vec<i64> = c
        .prepare("SELECT rowid FROM audit_logs ORDER BY rowid")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(|x| x.unwrap())
        .collect();
    c.execute_batch("VACUUM;").unwrap();
    let after: Vec<i64> = c
        .prepare("SELECT rowid FROM audit_logs ORDER BY rowid")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(|x| x.unwrap())
        .collect();
    assert_eq!(before, after, "VACUUM renumbered the rows");
    assert!(check(&p).is_ok());
    drop(c);
    fill(&v, 5);
    let r = check(&p);
    assert!(r.is_ok());
    assert_eq!(r.chained, 125);
}

#[test]
fn two_writers_on_one_database_keep_one_chain() {
    let d = dir();
    let p = db_in(&d);
    let a = AuditVault::new(&p, None).unwrap();
    let b = AuditVault::new(&p, None).unwrap();
    // On a loaded machine one writer can wait longer than the 5 s busy timeout; the test is about
    // the chain, so a refused write (nothing written) is tried again.
    fn fill_retrying(v: &AuditVault, n: usize) {
        for i in 0..n {
            let mut tries = 0;
            while let Err(e) = v.log(AuditEntry::new("TOOL_CALL", format!("tool{i}"), "ALLOWED")) {
                tries += 1;
                assert!(tries < 20 && e.to_string().contains("locked"), "{e}");
            }
        }
    }
    let t1 = std::thread::spawn(move || fill_retrying(&a, 100));
    let t2 = std::thread::spawn(move || fill_retrying(&b, 100));
    t1.join().unwrap();
    t2.join().unwrap();
    let r = check(&p);
    assert_eq!((r.total, r.chained), (200, 200));
    assert!(r.is_ok());
}

#[test]
fn a_failed_insert_leaves_no_row_and_no_open_transaction() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    let mut e = AuditEntry::new("TOOL_CALL", "a", "ALLOWED");
    e.id = "same".into();
    v.log(e.clone()).unwrap();
    assert!(v.log(e).is_err(), "a duplicate id is refused");
    fill(&v, 3);
    let r = check(&p);
    assert_eq!((r.total, r.chained), (4, 4));
    assert!(r.is_ok());
}

/// A database written before the chain existed.
fn old_database(path: &str, n: usize) {
    let c = open(path);
    c.execute_batch(
        "CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         CREATE TABLE audit_logs (
            id TEXT PRIMARY KEY, timestamp TEXT NOT NULL, event TEXT NOT NULL, tool_name TEXT NOT NULL,
            status TEXT NOT NULL, policy_match TEXT, payload TEXT, agent_id TEXT, namespace TEXT,
            anomaly_score REAL, nearest_neighbor TEXT, fusion TEXT);",
    )
    .unwrap();
    for i in 0..n {
        c.execute(
            "INSERT INTO audit_logs (id, timestamp, event, tool_name, status) VALUES (?1, 't', 'TOOL_CALL', 'old', 'ALLOWED')",
            [format!("old{i}")],
        )
        .unwrap();
    }
}

#[test]
fn an_existing_database_is_migrated_and_its_old_rows_are_counted() {
    let d = dir();
    let p = db_in(&d);
    old_database(&p, 3);
    // Before the upgrade: every row is unprotected.
    let r = check(&p);
    assert_eq!((r.total, r.unchained, r.chained), (3, 3, 0));
    assert!(r.is_ok());

    let v = AuditVault::new(&p, None).unwrap();
    // Opening alone writes nothing.
    assert_eq!(v.count().unwrap(), 3);
    fill(&v, 4);
    let r = check(&p);
    // 3 old rows, then CHAIN_START and 4 new rows.
    assert_eq!((r.total, r.unchained, r.chained), (8, 3, 5));
    assert!(r.is_ok());
    let start: String = open(&p)
        .query_row(
            "SELECT policy_match FROM audit_logs WHERE event = 'CHAIN_START'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(start, "unchained_rows=3");

    // Opening again changes nothing.
    drop(v);
    let v = AuditVault::new(&p, None).unwrap();
    assert_eq!(v.count().unwrap(), 8);
    assert!(check(&p).is_ok());

    // Removing an old row afterwards is found through the chain start.
    open(&p)
        .execute("DELETE FROM audit_logs WHERE id = 'old1'", [])
        .unwrap();
    let b = check(&p).broken.expect("found");
    assert!(b.reason.contains("earlier rows"), "{}", b.reason);
}

#[test]
fn a_fresh_database_has_no_chain_start_row() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    fill(&v, 2);
    let n: i64 = open(&p)
        .query_row(
            "SELECT COUNT(*) FROM audit_logs WHERE event = 'CHAIN_START'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(n, 0);
}

#[test]
fn a_plain_payload_is_covered_by_a_sha256() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    v.log(AuditEntry::new("TOOL_CALL", "t", "ALLOWED").with_payload("ls ./example"))
        .unwrap();
    let c = open(&p);
    let stored: Vec<u8> = c
        .query_row("SELECT payload_sha256 FROM audit_logs", [], |r| r.get(0))
        .unwrap();
    assert_eq!(stored, Sha256Of::hash("ls ./example"));
    let r = check(&p);
    assert_eq!((r.payloads_checked, r.payload_mismatches), (1, 0));

    c.execute("UPDATE audit_logs SET payload = 'rm -rf ./example'", [])
        .unwrap();
    let r = check(&p);
    assert!(
        r.broken.is_none(),
        "the chain itself does not cover the payload column"
    );
    assert_eq!(r.payload_mismatches, 1);
    assert!(!r.is_ok());
}

struct Sha256Of;
impl Sha256Of {
    fn hash(s: &str) -> Vec<u8> {
        use sha2::{Digest, Sha256};
        Sha256::digest(s.as_bytes()).to_vec()
    }
}

#[test]
fn an_encrypted_payload_is_covered_by_an_hmac_and_checked_with_the_key() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, Some("example-passphrase")).unwrap();
    v.log(AuditEntry::new("TOOL_CALL", "t", "ALLOWED").with_payload("ls ./example"))
        .unwrap();
    v.log(AuditEntry::new("TOOL_CALL", "u", "ALLOWED").with_payload("cat ./example.txt"))
        .unwrap();
    let c = open(&p);
    let stored: Vec<u8> = c
        .query_row(
            "SELECT payload_sha256 FROM audit_logs ORDER BY rowid LIMIT 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_ne!(
        stored,
        Sha256Of::hash("ls ./example"),
        "an encrypted database must not store a plain hash"
    );
    assert_eq!(stored.len(), 32);

    // Without the key the chain still verifies and the payloads are reported as not checked.
    let r = check(&p);
    assert!(r.is_ok());
    assert_eq!((r.payloads_checked, r.payloads_unchecked), (0, 2));

    // With the key they are compared.
    let r = chain::verify_path(&p, Some("example-passphrase"), None).unwrap();
    assert_eq!(
        (
            r.payloads_checked,
            r.payloads_unchecked,
            r.payload_mismatches
        ),
        (2, 0, 0)
    );
    assert_eq!(r.key, KeyState::Used);

    // A wrong key is reported, not trusted.
    let r = chain::verify_path(&p, Some("another-passphrase"), None).unwrap();
    assert_eq!(r.key, KeyState::Wrong);
    assert_eq!(r.payloads_checked, 0);

    // Swapping the two stored payloads is found with the key.
    c.execute_batch(
        "UPDATE audit_logs SET payload = (SELECT payload FROM audit_logs WHERE rowid = 2) WHERE rowid = 1",
    )
    .unwrap();
    let r = chain::verify_path(&p, Some("example-passphrase"), None).unwrap();
    assert_eq!(r.payload_mismatches, 1);
    assert!(!r.is_ok());
}

#[test]
fn the_neighbour_cleanup_is_recorded_in_the_chain() {
    let d = dir();
    let p = db_in(&d);
    let key = Some("example-passphrase");
    let v = AuditVault::new(&p, key).unwrap();
    v.log(AuditEntry::new("TOOL_CALL", "t", "ALLOWED").with_payload("ls ./example"))
        .unwrap();
    v.log(AuditEntry::new("NEAREST_NEIGHBOR", "t", "AUDIT").with_payload("close text one"))
        .unwrap();
    v.log(AuditEntry::new("NEAREST_NEIGHBOR", "t", "AUDIT").with_payload("close text two"))
        .unwrap();
    drop(v);
    // The next start clears the payloads of neighbour rows and writes a PAYLOAD_CLEANUP row.
    let _v = AuditVault::new(&p, key).unwrap();
    let c = open(&p);
    let left: i64 = c
        .query_row(
            "SELECT COUNT(*) FROM audit_logs WHERE event = 'NEAREST_NEIGHBOR' AND payload IS NOT NULL",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(left, 0);
    let note: String = c
        .query_row(
            "SELECT policy_match FROM audit_logs WHERE event = 'PAYLOAD_CLEANUP'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(note.starts_with("cleared=2;"), "{note}");
    let r = chain::verify_path(&p, key, None).unwrap();
    assert!(r.is_ok(), "{r:?}");
    assert_eq!(r.payload_mismatches, 0);
}

#[test]
fn a_neighbour_payload_removed_without_a_cleanup_row_is_found() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    v.log(AuditEntry::new("NEAREST_NEIGHBOR", "t", "AUDIT").with_payload("close text"))
        .unwrap();
    fill(&v, 2);
    open(&p)
        .execute(
            "UPDATE audit_logs SET payload = NULL WHERE event = 'NEAREST_NEIGHBOR'",
            [],
        )
        .unwrap();
    let r = check(&p);
    assert!(r.broken.is_none(), "the chain itself is intact");
    assert_eq!(r.payload_mismatches, 1);
    assert!(!r.is_ok());
}

#[test]
fn an_extra_payload_removed_before_a_cleanup_is_found() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    v.log(AuditEntry::new("NEAREST_NEIGHBOR", "t", "AUDIT").with_payload("close one"))
        .unwrap();
    v.log(AuditEntry::new("NEAREST_NEIGHBOR", "t", "AUDIT").with_payload("close two"))
        .unwrap();
    drop(v);
    // Someone clears the first row, then the start-up cleanup records only the second one.
    open(&p)
        .execute(
            "UPDATE audit_logs SET payload = NULL WHERE rowid = (SELECT MIN(rowid) FROM audit_logs)",
            [],
        )
        .unwrap();
    let _v = AuditVault::new(&p, None).unwrap();
    let r = check(&p);
    assert!(r.payload_mismatches >= 1, "{r:?}");
    assert!(!r.is_ok());
}

#[test]
fn a_payload_cleared_on_any_other_event_is_found() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, Some("example-passphrase")).unwrap();
    v.log(AuditEntry::new("TOOL_CALL", "t", "ALLOWED").with_payload("ls ./example"))
        .unwrap();
    open(&p)
        .execute(
            "UPDATE audit_logs SET payload = NULL WHERE event = 'TOOL_CALL'",
            [],
        )
        .unwrap();
    let r = chain::verify_path(&p, Some("example-passphrase"), None).unwrap();
    assert_eq!(r.payload_mismatches, 1);
}

#[test]
fn a_damaged_tail_does_not_stop_logging_and_is_reported() {
    for damage in [
        "UPDATE audit_logs SET row_hash = 'not a hash' WHERE rowid = 5",
        "UPDATE audit_logs SET row_hash = zeroblob(7) WHERE rowid = 5",
    ] {
        let d = dir();
        let p = db_in(&d);
        let v = AuditVault::new(&p, None).unwrap();
        fill(&v, 5);
        open(&p).execute(damage, []).unwrap();
        // Logging keeps working: a new segment starts with a CHAIN_BREAK row.
        fill(&v, 3);
        let r = check(&p);
        let b = r.broken.clone().expect("the damaged row is reported");
        assert_eq!(b.rowid, 5, "{damage}");
        assert!(!r.is_ok());
        assert_eq!(r.breaks, 1);
        // The row after the break is the CHAIN_BREAK row and the 3 new rows verify.
        assert_eq!(r.chained, 4 + 1 + 3, "{r:?}");
        assert_eq!(r.unverified, 1);
        let n: i64 = open(&p)
            .query_row(
                "SELECT COUNT(*) FROM audit_logs WHERE event = 'CHAIN_BREAK'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, 1);
        // Another write adds no second marker.
        fill(&v, 1);
        assert_eq!(check(&p).breaks, 1);
    }
}

#[test]
fn a_removed_hash_on_the_last_chained_row_starts_a_new_segment() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    fill(&v, 4);
    open(&p)
        .execute("UPDATE audit_logs SET row_hash = NULL WHERE rowid = 4", [])
        .unwrap();
    fill(&v, 2);
    let n: i64 = open(&p)
        .query_row(
            "SELECT COUNT(*) FROM audit_logs WHERE event = 'CHAIN_BREAK'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(n, 1, "a CHAIN_BREAK row is written");
    let r = check(&p);
    assert_eq!(r.broken.clone().expect("reported").rowid, 4);
    assert!(!r.is_ok());
    assert_eq!(r.breaks, 1);
    // Rows 1-3, then the segment that starts at the CHAIN_BREAK row (1 + 2 new rows) verifies.
    assert_eq!(r.chained, 3 + 1 + 2, "{r:?}");
    assert_eq!(r.unverified, 1);
    // A later write adds no second marker.
    fill(&v, 1);
    assert_eq!(check(&p).breaks, 1);
}

#[test]
fn old_unchained_rows_still_get_a_chain_start_not_a_break() {
    let d = dir();
    let p = db_in(&d);
    old_database(&p, 2);
    let v = AuditVault::new(&p, None).unwrap();
    fill(&v, 2);
    let r = check(&p);
    assert!(r.is_ok(), "{r:?}");
    let n: i64 = open(&p)
        .query_row(
            "SELECT COUNT(*) FROM audit_logs WHERE event = 'CHAIN_BREAK'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(n, 0);
}

#[test]
fn the_payload_hash_covers_the_redacted_text_that_is_stored() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    let raw = "config key AKIAIOSFODNN7EXAMPLE";
    v.log(AuditEntry::new("TOOL_CALL", "t", "ALLOWED").with_payload(raw))
        .unwrap();
    let (stored, hash): (String, Vec<u8>) = open(&p)
        .query_row("SELECT payload, payload_sha256 FROM audit_logs", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert!(!stored.contains("AKIAIOSFODNN7EXAMPLE"), "{stored}");
    assert_eq!(hash, Sha256Of::hash(&stored));
    assert_ne!(
        hash,
        Sha256Of::hash(raw),
        "the hash of the unredacted text must not be kept"
    );
    let r = check(&p);
    assert!(r.is_ok(), "{r:?}");
    assert_eq!(r.payloads_checked, 1);
}

#[test]
fn a_wrong_key_is_not_a_clean_exit() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, Some("example-passphrase")).unwrap();
    v.log(AuditEntry::new("TOOL_CALL", "t", "ALLOWED").with_payload("ls ./example"))
        .unwrap();
    let r = chain::verify_path(&p, Some("another-passphrase"), None).unwrap();
    assert_eq!(r.key, KeyState::Wrong);
    assert!(!r.is_ok());
    assert_eq!(r.exit_code(), 3);
    assert_eq!(
        chain::run_verify(&p, Some("another-passphrase"), None, None).unwrap(),
        3
    );
    // A real finding still wins over the key message.
    open(&p)
        .execute("UPDATE audit_logs SET tool_name = 'edited'", [])
        .unwrap();
    assert_eq!(
        chain::run_verify(&p, Some("another-passphrase"), None, None).unwrap(),
        1
    );
}

#[test]
fn an_edited_unencrypted_payload_that_starts_with_v2_is_found() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    v.log(AuditEntry::new("TOOL_CALL", "t", "ALLOWED").with_payload("v2:looks:encrypted"))
        .unwrap();
    assert!(check(&p).is_ok());
    open(&p)
        .execute("UPDATE audit_logs SET payload = 'v2:something:else'", [])
        .unwrap();
    let r = check(&p);
    assert_eq!(r.payload_mismatches, 1);
    assert_eq!(r.payloads_unchecked, 0);
    assert!(!r.is_ok());
}

#[test]
fn start_up_never_refuses_a_broken_chain() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    fill(&v, 6);
    drop(v);
    open(&p)
        .execute(
            "UPDATE audit_logs SET tool_name = 'edited' WHERE rowid = 2",
            [],
        )
        .unwrap();
    // The vault still opens and still writes.
    let v = AuditVault::new(&p, None).expect("opens with a broken chain");
    chain::warn_if_broken(&p, None);
    v.log(AuditEntry::new("TOOL_CALL", "after", "ALLOWED"))
        .unwrap();
    assert!(check(&p).broken.is_some());
    // And a missing file is a warning, not a panic.
    chain::warn_if_broken("does-not-exist.db", None);
}

#[test]
fn the_report_says_what_the_check_does_not_detect() {
    let d = dir();
    let p = db_in(&d);
    let v = AuditVault::new(&p, None).unwrap();
    fill(&v, 3);
    let text = chain::render(&p, &check(&p));
    assert!(text.contains("Chain: intact"));
    assert!(text.contains("anchor: "));
    assert!(text.contains("does not detect removed newest rows"));
}
