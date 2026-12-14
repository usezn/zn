//! Tamper evidence for the audit database.
//!
//! Every row of `audit_logs` carries a hash that covers the row's fixed columns and the hash of the
//! row before it (in `rowid`, that is insert, order). Editing a row, or removing or inserting a row
//! in the middle, breaks the chain from that point on, and `zn audit verify` reports where.
//!
//! What the chain does NOT detect, because anyone who can write the data folder can redo it:
//! removing the newest rows, rewriting the whole chain, or deleting the file. A tip hash and row
//! count saved somewhere the agent cannot write (`zn audit verify` prints them, `--expect` and
//! `--anchor-file` check them later) turns those three into detectable changes.
//!
//! Rows written before the chain existed have no hash. They stay unprotected and are counted
//! separately; the first chained row after an upgrade is a `CHAIN_START` row that records how many
//! of them there were.
//!
//! A damaged hash at the end of the chain (an edited or removed row) never stops the gateway from
//! logging: the next write starts a new segment with a `CHAIN_BREAK` row, and `zn audit verify`
//! reports the break and then checks the new segment.
//!
//! The columns `payload`, `nearest_neighbor`, `fusion` and `anomaly_score` are not hashed, because
//! upgrades and cleanups legitimately rewrite them. The stored payload is covered by
//! `payload_sha256`, the hash of the redacted plain text that is stored (before encryption): a plain
//! SHA-256 when the database has no key, and an HMAC under a key derived from the audit key when it
//! has one (so a short, guessable command cannot be confirmed from the hash alone). The one
//! legitimate payload removal, the clearing of `NEAREST_NEIGHBOR` payloads at start, is written to
//! the chain as a `PAYLOAD_CLEANUP` row that names the rows it cleared.

use anyhow::{anyhow, Result};
use rusqlite::{types::ValueRef, Connection, OpenFlags};
use sha2::{Digest, Sha256};
use tracing::{info, warn};

const TAG: &[u8] = b"zn-audit-chain-v1";
const PAYLOAD_KEY_LABEL: &[u8] = b"zn-audit-payload-hash-v1";
const GENESIS: [u8; 32] = [0u8; 32];
/// Event of the row that starts a chain on a database that already held rows.
pub const CHAIN_START_EVENT: &str = "CHAIN_START";
/// Event of the row that starts a new segment after a damaged tail.
pub const CHAIN_BREAK_EVENT: &str = "CHAIN_BREAK";
/// Event of the row that records the clearing of `NEAREST_NEIGHBOR` payloads.
pub const PAYLOAD_CLEANUP_EVENT: &str = "PAYLOAD_CLEANUP";
const CHAIN_START_KEY: &str = "unchained_rows=";
const NEIGHBOUR_EVENT: &str = "NEAREST_NEIGHBOR";
/// Most payload findings listed; the count is always complete.
const MAX_LISTED: usize = 20;

/// The columns a row hash covers.
pub(super) struct RowFields<'a> {
    pub id: &'a str,
    pub timestamp: &'a str,
    pub event: &'a str,
    pub tool_name: &'a str,
    pub status: &'a str,
    pub policy_match: Option<&'a str>,
    pub agent_id: Option<&'a str>,
    pub namespace: Option<&'a str>,
    pub payload_sha256: Option<[u8; 32]>,
}

/// HMAC-SHA256 (RFC 2104), written out so that no extra crate is needed.
fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    const BLOCK: usize = 64;
    let mut k = [0u8; BLOCK];
    if key.len() > BLOCK {
        let d = Sha256::digest(key);
        k[..32].copy_from_slice(&d[..]);
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let mut inner = Sha256::new();
    inner.update(k.map(|b| b ^ 0x36));
    inner.update(msg);
    let inner = inner.finalize();
    let mut outer = Sha256::new();
    outer.update(k.map(|b| b ^ 0x5c));
    outer.update(&inner[..]);
    let mut out = [0u8; 32];
    out.copy_from_slice(&outer.finalize()[..]);
    out
}

/// Hash of the stored payload text: SHA-256 without a key, HMAC with a key derived from the audit
/// key when there is one.
pub(super) fn payload_digest(key: Option<&[u8; 32]>, plaintext: &str) -> [u8; 32] {
    match key {
        None => {
            let mut out = [0u8; 32];
            out.copy_from_slice(&Sha256::digest(plaintext.as_bytes())[..]);
            out
        }
        Some(k) => {
            let sub = hmac_sha256(k, PAYLOAD_KEY_LABEL);
            hmac_sha256(&sub, plaintext.as_bytes())
        }
    }
}

fn put(buf: &mut Vec<u8>, field: Option<&[u8]>) {
    match field {
        Some(f) => {
            buf.push(1);
            buf.extend_from_slice(&(f.len() as u64).to_be_bytes());
            buf.extend_from_slice(f);
        }
        None => buf.push(0),
    }
}

/// `SHA-256(tag, previous hash, fields)`; every field has a presence flag and a length prefix, so no
/// two different rows give the same bytes.
pub(super) fn row_digest(prev: &[u8; 32], f: &RowFields) -> [u8; 32] {
    let mut buf = Vec::with_capacity(256);
    buf.extend_from_slice(TAG);
    buf.extend_from_slice(prev);
    put(&mut buf, Some(f.id.as_bytes()));
    put(&mut buf, Some(f.timestamp.as_bytes()));
    put(&mut buf, Some(f.event.as_bytes()));
    put(&mut buf, Some(f.tool_name.as_bytes()));
    put(&mut buf, Some(f.status.as_bytes()));
    put(&mut buf, f.policy_match.map(str::as_bytes));
    put(&mut buf, f.agent_id.map(str::as_bytes));
    put(&mut buf, f.namespace.map(str::as_bytes));
    put(&mut buf, f.payload_sha256.as_ref().map(|d| &d[..]));
    let mut out = [0u8; 32];
    out.copy_from_slice(&Sha256::digest(&buf)[..]);
    out
}

fn has_column(conn: &Connection, name: &str) -> Result<bool> {
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('audit_logs') WHERE name = ?1",
        [name],
        |r| r.get(0),
    )?;
    Ok(n > 0)
}

/// Add the two chain columns to a database that does not have them yet (idempotent).
pub(super) fn ensure_columns(conn: &Connection) -> Result<()> {
    for col in ["payload_sha256", "row_hash"] {
        if has_column(conn, col)? {
            continue;
        }
        if let Err(e) = conn.execute(&format!("ALTER TABLE audit_logs ADD COLUMN {col} BLOB"), []) {
            // Another process may have added it between the check and the ALTER.
            if !has_column(conn, col)? {
                return Err(anyhow!("Failed to add the {col} column: {e}"));
            }
        }
    }
    Ok(())
}

/// Take the write lock before the last hash is read, so two processes cannot both chain onto the
/// same row.
pub(super) fn begin(conn: &Connection) -> Result<()> {
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| anyhow!("{e}"))
}

pub(super) fn commit(conn: &Connection) -> Result<()> {
    conn.execute_batch("COMMIT").map_err(|e| anyhow!("{e}"))
}

pub(super) fn rollback(conn: &Connection) {
    let _ = conn.execute_batch("ROLLBACK");
}

/// Write a marker row (no payload) onto `prev` and return its hash.
fn insert_marker(conn: &Connection, prev: &[u8; 32], event: &str, note: &str) -> Result<[u8; 32]> {
    let id = uuid::Uuid::new_v4().to_string();
    let timestamp = chrono::Utc::now().to_rfc3339();
    let fields = RowFields {
        id: &id,
        timestamp: &timestamp,
        event,
        tool_name: "audit",
        status: "INFO",
        policy_match: Some(note),
        agent_id: None,
        namespace: None,
        payload_sha256: None,
    };
    let hash = row_digest(prev, &fields);
    conn.execute(
        "INSERT INTO audit_logs (id, timestamp, event, tool_name, status, policy_match, row_hash)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        rusqlite::params![id, timestamp, event, "audit", "INFO", note, &hash[..]],
    )?;
    Ok(hash)
}

/// The hash the next row chains onto.
///
/// - On a database that holds rows but no chain yet, this writes the `CHAIN_START` row first.
/// - When the last hash is damaged (the wrong size or type, so a row at the end was edited or its
///   hash removed), this writes a `CHAIN_BREAK` row that starts a new segment, so one damaged row
///   never stops the gateway from logging. `zn audit verify` reports the break.
///
/// Both run inside the caller's transaction.
pub(super) fn tail(conn: &Connection) -> Result<[u8; 32]> {
    // The actual final row decides, not the newest row that has a hash: a hash that was removed
    // from the last chained row must not let the next write chain onto an earlier row.
    let last: Option<rusqlite::types::Value> = match conn.query_row(
        "SELECT row_hash FROM audit_logs ORDER BY rowid DESC LIMIT 1",
        [],
        |r| r.get(0),
    ) {
        Ok(v) => Some(v),
        Err(rusqlite::Error::QueryReturnedNoRows) => return Ok(GENESIS),
        Err(e) => return Err(e.into()),
    };
    match last {
        Some(rusqlite::types::Value::Blob(b)) => {
            if let Ok(h) = <[u8; 32]>::try_from(b.as_slice()) {
                return Ok(h);
            }
        }
        Some(rusqlite::types::Value::Null) | None => {
            // No hash on the final row. Without any chained row this is a database from before
            // the chain existed; with one, a hash was removed (or an older version wrote a row).
            let chained: i64 = conn.query_row(
                "SELECT COUNT(*) FROM audit_logs WHERE row_hash IS NOT NULL",
                [],
                |r| r.get(0),
            )?;
            if chained == 0 {
                let unchained: i64 =
                    conn.query_row("SELECT COUNT(*) FROM audit_logs", [], |r| r.get(0))?;
                return insert_marker(
                    conn,
                    &GENESIS,
                    CHAIN_START_EVENT,
                    &format!("{CHAIN_START_KEY}{unchained}"),
                );
            }
        }
        Some(_) => {}
    }
    warn!("The last audit hash is missing or damaged; a new chain segment is started.");
    insert_marker(conn, &GENESIS, CHAIN_BREAK_EVENT, "damaged_tail")
}

/// Ids of the chained `NEAREST_NEIGHBOR` rows that still hold a payload, sorted. The start-up
/// cleanup clears these payloads, and records it with `record_cleanup`.
pub(super) fn chained_neighbour_payload_ids(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT id FROM audit_logs WHERE event = 'NEAREST_NEIGHBOR' AND payload IS NOT NULL
         AND payload_sha256 IS NOT NULL AND row_hash IS NOT NULL ORDER BY id",
    )?;
    let ids = stmt
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(ids)
}

fn ids_digest(sorted_ids: &[String]) -> String {
    let mut h = Sha256::new();
    for id in sorted_ids {
        h.update((id.len() as u64).to_be_bytes());
        h.update(id.as_bytes());
    }
    hex::encode(h.finalize())
}

/// Write the `PAYLOAD_CLEANUP` row for the payloads just cleared (inside the caller's transaction).
pub(super) fn record_cleanup(conn: &Connection, sorted_ids: &[String]) -> Result<()> {
    let prev = tail(conn)?;
    let note = format!(
        "cleared={};ids_sha256={}",
        sorted_ids.len(),
        ids_digest(sorted_ids)
    );
    insert_marker(conn, &prev, PAYLOAD_CLEANUP_EVENT, &note)?;
    Ok(())
}

/// A tip hash and a chained-row count saved earlier.
#[derive(Debug, Clone, PartialEq)]
pub struct Anchor {
    pub tip: [u8; 32],
    pub rows: u64,
}

impl Anchor {
    /// Parse `<64 hex characters> <rows>`, with an optional leading `anchor:`.
    pub fn parse(text: &str) -> Result<Anchor> {
        let text = text.trim();
        let text = text.strip_prefix("anchor:").unwrap_or(text);
        let mut parts = text.split_whitespace();
        let (Some(tip), Some(rows), None) = (parts.next(), parts.next(), parts.next()) else {
            return Err(anyhow!("an anchor is a tip hash and a row count"));
        };
        Self::from_parts(tip, rows)
    }

    pub fn from_parts(tip: &str, rows: &str) -> Result<Anchor> {
        let bytes = hex::decode(tip).map_err(|_| anyhow!("the tip hash is not hexadecimal"))?;
        let tip = <[u8; 32]>::try_from(bytes.as_slice())
            .map_err(|_| anyhow!("the tip hash must be 64 hexadecimal characters"))?;
        let rows: u64 = rows
            .parse()
            .map_err(|_| anyhow!("the row count is not a number"))?;
        if rows == 0 {
            return Err(anyhow!("the row count must be at least 1"));
        }
        Ok(Anchor { tip, rows })
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Break {
    /// The SQLite rowid of the row where the chain stops verifying.
    pub rowid: i64,
    pub id: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum AnchorCheck {
    NotGiven,
    Match,
    /// The chain has fewer chained rows than the saved count: newer rows were removed.
    Shorter {
        have: u64,
        saved: u64,
    },
    /// The saved row is not the one that was saved: the chain was rewritten.
    Different,
    /// The chain broke before the saved position, so the saved pair could not be compared.
    Unchecked,
}

#[derive(Debug, Clone, PartialEq)]
pub enum KeyState {
    /// No passphrase was given.
    NotGiven,
    /// A passphrase was given but the database holds no encrypted data.
    NotNeeded,
    Used,
    /// The passphrase does not match this database.
    Wrong,
}

#[derive(Debug, Clone)]
pub struct ChainReport {
    pub total: u64,
    /// Rows written before the chain existed (not covered).
    pub unchained: u64,
    pub chained: u64,
    pub tip: Option<[u8; 32]>,
    /// The first place the chain stops verifying.
    pub broken: Option<Break>,
    /// How many places the chain stops verifying (a new segment starts after each damaged tail).
    pub breaks: u64,
    /// Rows from a break up to the start of the next segment, which could not be checked.
    pub unverified: u64,
    pub payloads_checked: u64,
    /// Encrypted payloads that could not be compared (no usable key).
    pub payloads_unchecked: u64,
    pub payload_mismatches: u64,
    /// Ids of the first mismatching rows.
    pub payload_mismatch_ids: Vec<String>,
    pub anchor: AnchorCheck,
    pub key: KeyState,
}

impl ChainReport {
    /// `0` intact, `1` a finding (a break, a changed payload, a saved tip that does not match),
    /// `3` the chain is intact but the key did not match, so encrypted payloads were not checked.
    pub fn exit_code(&self) -> i32 {
        if self.broken.is_some()
            || self.payload_mismatches > 0
            || !matches!(self.anchor, AnchorCheck::NotGiven | AnchorCheck::Match)
        {
            1
        } else if self.key == KeyState::Wrong {
            3
        } else {
            0
        }
    }

    pub fn is_ok(&self) -> bool {
        self.exit_code() == 0
    }

    fn mismatch(&mut self, id: &str) {
        self.payload_mismatches += 1;
        if self.payload_mismatch_ids.len() < MAX_LISTED {
            self.payload_mismatch_ids.push(id.to_string());
        }
    }

    fn note_break(&mut self, b: Break) {
        self.breaks += 1;
        if self.broken.is_none() {
            self.broken = Some(b);
        }
    }
}

struct RowData {
    rowid: i64,
    id: String,
    timestamp: String,
    event: String,
    tool_name: String,
    status: String,
    policy_match: Option<String>,
    agent_id: Option<String>,
    namespace: Option<String>,
    payload: Option<String>,
    payload_sha256: Option<Vec<u8>>,
    row_hash: Option<Vec<u8>>,
}

fn blob(row: &rusqlite::Row, idx: usize) -> rusqlite::Result<Option<Vec<u8>>> {
    Ok(match row.get_ref(idx)? {
        ValueRef::Null => None,
        ValueRef::Blob(b) => Some(b.to_vec()),
        // Text or a number where a hash belongs: keep it as bytes that can never match.
        _ => Some(Vec::new()),
    })
}

fn read_row(row: &rusqlite::Row) -> rusqlite::Result<RowData> {
    Ok(RowData {
        rowid: row.get(0)?,
        id: row.get(1)?,
        timestamp: row.get(2)?,
        event: row.get(3)?,
        tool_name: row.get(4)?,
        status: row.get(5)?,
        policy_match: row.get(6)?,
        agent_id: row.get(7)?,
        namespace: row.get(8)?,
        payload: row.get(9)?,
        payload_sha256: blob(row, 10)?,
        row_hash: blob(row, 11)?,
    })
}

fn as_digest(b: &Option<Vec<u8>>) -> Result<Option<[u8; 32]>, ()> {
    match b {
        None => Ok(None),
        Some(v) => <[u8; 32]>::try_from(v.as_slice()).map(Some).map_err(|_| ()),
    }
}

/// Whether the database was set up with an encryption key (the vault refuses to open such a
/// database without it).
fn is_encrypted(conn: &Connection) -> bool {
    conn.query_row(
        "SELECT COUNT(*) FROM metadata WHERE key IN ('key_check', 'derivation_salt')",
        [],
        |r| r.get::<_, i64>(0),
    )
    .map(|n| n > 0)
    .unwrap_or(false)
}

/// Check the chain of an open database, in `rowid` order. `key` is the derived audit key, used only
/// to compare encrypted payloads with their hashes.
pub fn verify_connection(
    conn: &Connection,
    key: Option<&[u8; 32]>,
    anchor: Option<&Anchor>,
) -> Result<ChainReport> {
    let total: u64 = conn.query_row("SELECT COUNT(*) FROM audit_logs", [], |r| r.get(0))?;
    let mut rep = ChainReport {
        total,
        unchained: 0,
        chained: 0,
        tip: None,
        broken: None,
        breaks: 0,
        unverified: 0,
        payloads_checked: 0,
        payloads_unchecked: 0,
        payload_mismatches: 0,
        payload_mismatch_ids: Vec::new(),
        anchor: if anchor.is_some() {
            AnchorCheck::Unchecked
        } else {
            AnchorCheck::NotGiven
        },
        key: if key.is_some() {
            KeyState::Used
        } else {
            KeyState::NotGiven
        },
    };
    if !has_column(conn, "row_hash")? || !has_column(conn, "payload_sha256")? {
        // Never opened by a version that chains: every row is unprotected.
        rep.unchained = total;
        if let Some(a) = anchor {
            rep.anchor = AnchorCheck::Shorter {
                have: 0,
                saved: a.rows,
            };
        }
        return Ok(rep);
    }
    let encrypted = is_encrypted(conn);

    let mut stmt = conn.prepare(
        "SELECT rowid, id, timestamp, event, tool_name, status, policy_match, agent_id, namespace,
                payload, payload_sha256, row_hash
         FROM audit_logs ORDER BY rowid",
    )?;
    let mut rows = stmt.query([])?;
    let mut prev = GENESIS;
    let mut started = false;
    let mut in_break = false;
    let mut anchor_hash: Option<[u8; 32]> = None;
    let mut reached_anchor = false;
    // Chained NEAREST_NEIGHBOR rows seen without a payload, until a PAYLOAD_CLEANUP row accounts
    // for them.
    let mut cleared: Vec<String> = Vec::new();

    while let Some(raw) = rows.next()? {
        let r = match read_row(raw) {
            Ok(r) => r,
            Err(e) => {
                if !in_break {
                    rep.note_break(Break {
                        rowid: raw.get::<_, i64>(0).unwrap_or(0),
                        id: String::new(),
                        reason: format!("a row cannot be read ({e})"),
                    });
                    in_break = true;
                }
                rep.unverified += 1;
                continue;
            }
        };
        let broke = |reason: &str| Break {
            rowid: r.rowid,
            id: r.id.clone(),
            reason: reason.to_string(),
        };
        let Some(stored_bytes) = &r.row_hash else {
            if in_break {
                rep.unverified += 1;
            } else if started {
                rep.note_break(broke(
                    "this row has no hash inside the chain (written by an older version, or its hash was removed)",
                ));
                in_break = true;
                rep.unverified += 1;
            } else {
                rep.unchained += 1;
            }
            continue;
        };
        let (Ok(stored), Ok(psha)) = (
            <[u8; 32]>::try_from(stored_bytes.as_slice()),
            as_digest(&r.payload_sha256),
        ) else {
            if !in_break {
                rep.note_break(broke("a stored hash is damaged"));
                in_break = true;
            }
            rep.unverified += 1;
            continue;
        };
        let fields = RowFields {
            id: &r.id,
            timestamp: &r.timestamp,
            event: &r.event,
            tool_name: &r.tool_name,
            status: &r.status,
            policy_match: r.policy_match.as_deref(),
            agent_id: r.agent_id.as_deref(),
            namespace: r.namespace.as_deref(),
            payload_sha256: psha,
        };
        // After a break only a CHAIN_BREAK row that starts from the genesis resumes the check.
        let good = if in_break {
            r.event == CHAIN_BREAK_EVENT && row_digest(&GENESIS, &fields) == stored
        } else {
            row_digest(&prev, &fields) == stored
        };
        if !good {
            if !in_break {
                rep.note_break(broke(
                    "this row was changed, or a row before it was removed, inserted or changed",
                ));
                in_break = true;
            }
            rep.unverified += 1;
            continue;
        }
        in_break = false;
        if !started {
            started = true;
            if r.event == CHAIN_START_EVENT {
                let recorded = r
                    .policy_match
                    .as_deref()
                    .and_then(|p| p.strip_prefix(CHAIN_START_KEY))
                    .and_then(|n| n.parse::<u64>().ok());
                if recorded != Some(rep.unchained) {
                    rep.note_break(broke(&format!(
                        "the chain start records {} earlier rows but {} are present",
                        recorded.map_or("an unreadable number of".to_string(), |n| n.to_string()),
                        rep.unchained
                    )));
                }
            }
        }
        prev = stored;
        rep.chained += 1;
        rep.tip = Some(stored);
        if let Some(a) = anchor {
            if rep.chained == a.rows {
                anchor_hash = Some(stored);
                reached_anchor = true;
            }
        }
        if r.event == PAYLOAD_CLEANUP_EVENT {
            check_cleanup(&r, &mut cleared, &mut rep);
        }
        check_payload(&r, psha, key, encrypted, &mut cleared, &mut rep);
    }

    // Payloads removed from neighbour rows that no cleanup row accounts for.
    for id in std::mem::take(&mut cleared) {
        rep.mismatch(&id);
    }

    if let Some(a) = anchor {
        rep.anchor = if reached_anchor {
            if anchor_hash == Some(a.tip) {
                AnchorCheck::Match
            } else {
                AnchorCheck::Different
            }
        } else if rep.broken.is_none() {
            AnchorCheck::Shorter {
                have: rep.chained,
                saved: a.rows,
            }
        } else {
            AnchorCheck::Unchecked
        };
    }
    Ok(rep)
}

/// A `PAYLOAD_CLEANUP` row must name exactly the neighbour rows seen without a payload before it.
fn check_cleanup(r: &RowData, cleared: &mut Vec<String>, rep: &mut ChainReport) {
    let mut ids = std::mem::take(cleared);
    ids.sort();
    let expected = format!("cleared={};ids_sha256={}", ids.len(), ids_digest(&ids));
    if r.policy_match.as_deref() != Some(expected.as_str()) {
        if ids.is_empty() {
            rep.mismatch(&r.id);
        }
        for id in ids {
            rep.mismatch(&id);
        }
    }
}

/// Compare a row's stored payload with `payload_sha256` (which the row hash already vouches for).
fn check_payload(
    r: &RowData,
    psha: Option<[u8; 32]>,
    key: Option<&[u8; 32]>,
    encrypted: bool,
    cleared: &mut Vec<String>,
    rep: &mut ChainReport,
) {
    match (r.payload.as_deref(), psha) {
        (None, None) => {}
        (None, Some(_)) => {
            if r.event == NEIGHBOUR_EVENT {
                // The start-up cleanup clears these; a PAYLOAD_CLEANUP row must account for it.
                cleared.push(r.id.clone());
            } else {
                rep.mismatch(&r.id);
            }
        }
        (Some(_), None) => rep.mismatch(&r.id),
        (Some(stored), Some(want)) => {
            let matches_plain = payload_digest(None, stored) == want
                || key.is_some_and(|k| payload_digest(Some(k), stored) == want);
            if matches_plain {
                rep.payloads_checked += 1;
            } else if encrypted && stored.starts_with(super::V2_PREFIX) {
                // A record of an encrypted database: compare its plain text, which needs the key.
                match key {
                    None => rep.payloads_unchecked += 1,
                    Some(k) => {
                        match super::decrypt_payload(k, &r.id, r.namespace.as_deref(), stored) {
                            Some(plain)
                                if payload_digest(Some(k), &plain) == want
                                    || payload_digest(None, &plain) == want =>
                            {
                                rep.payloads_checked += 1;
                            }
                            _ => rep.mismatch(&r.id),
                        }
                    }
                }
            } else {
                // A database without a key stores plain text: it must match its hash, whatever
                // the text starts with.
                rep.mismatch(&r.id);
            }
        }
    }
}

/// Derive the audit key of a database from its passphrase. `None` when the database holds no
/// encrypted data, or the passphrase does not match.
fn key_for(conn: &Connection, passphrase: &str) -> (Option<[u8; 32]>, KeyState) {
    let salt_hex: Option<String> = conn
        .query_row(
            "SELECT value FROM metadata WHERE key = 'derivation_salt'",
            [],
            |r| r.get(0),
        )
        .ok();
    let Some(salt) = salt_hex.and_then(|h| hex::decode(h).ok()) else {
        return (None, KeyState::NotNeeded);
    };
    let Ok(key) = super::derive_key(passphrase, &salt) else {
        return (None, KeyState::Wrong);
    };
    match super::verify_key_check(conn, &key) {
        Ok(_) => (Some(key), KeyState::Used),
        Err(_) => (None, KeyState::Wrong),
    }
}

/// Open the database read-only at `path` and check its chain.
pub fn verify_path(
    path: &str,
    passphrase: Option<&str>,
    anchor: Option<&Anchor>,
) -> Result<ChainReport> {
    if !std::path::Path::new(path).is_file() {
        return Err(anyhow!(
            "the audit database '{path}' does not exist. If it was there before, it was deleted or moved."
        ));
    }
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| anyhow!("the audit database '{path}' cannot be opened: {e}"))?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    let (key, state) = match passphrase {
        Some(p) => key_for(&conn, p),
        None => (None, KeyState::NotGiven),
    };
    let mut rep = verify_connection(&conn, key.as_ref(), anchor)?;
    rep.key = state;
    Ok(rep)
}

fn short(h: &[u8; 32]) -> String {
    hex::encode(h)
}

/// Text of the `zn audit verify` report.
pub fn render(path: &str, rep: &ChainReport) -> String {
    let mut out = String::new();
    out.push_str(&format!("Audit database: {path}\n"));
    out.push_str(&format!(
        "Rows: {} ({} in the hash chain, {} written before the chain existed and not covered by it)\n",
        rep.total, rep.chained, rep.unchained
    ));
    match &rep.broken {
        None if rep.chained > 0 => out.push_str("Chain: intact\n"),
        None => {
            out.push_str("Chain: none yet (no row has been written by a version that chains)\n")
        }
        Some(b) => {
            out.push_str(&format!(
                "Chain: BROKEN at database row {} (id {}): {}\n",
                b.rowid, b.id, b.reason
            ));
            if rep.breaks > 1 {
                out.push_str(&format!("Places where the chain breaks: {}\n", rep.breaks));
            }
            if rep.unverified > 0 {
                out.push_str(&format!(
                    "Rows that could not be checked because of the break: {}\n",
                    rep.unverified
                ));
            }
        }
    }
    if rep.payloads_checked + rep.payloads_unchecked + rep.payload_mismatches > 0 {
        out.push_str(&format!(
            "Payloads: {} match their hash, {} do not, {} not checked",
            rep.payloads_checked, rep.payload_mismatches, rep.payloads_unchecked
        ));
        if rep.payloads_unchecked > 0 {
            out.push_str(
                " (encrypted; they can be checked with the key in ZN_DB_KEY, not with a key from a KMS)",
            );
        }
        out.push('\n');
        if !rep.payload_mismatch_ids.is_empty() {
            out.push_str(&format!(
                "Payload changed or removed in rows with id: {}\n",
                rep.payload_mismatch_ids.join(", ")
            ));
        }
    }
    if rep.key == KeyState::Wrong {
        out.push_str(
            "The key does not match this database: encrypted payloads were not checked (exit code 3 when nothing else is wrong).\n",
        );
    }
    match &rep.anchor {
        AnchorCheck::NotGiven => {}
        AnchorCheck::Match => out.push_str("Saved tip: found at the saved position\n"),
        AnchorCheck::Shorter { have, saved } => out.push_str(&format!(
            "Saved tip: NOT FOUND. The chain has {have} rows and you saved {saved}: newer rows were removed, or the file was replaced.\n"
        )),
        AnchorCheck::Different => out.push_str(
            "Saved tip: DIFFERENT. The row at the saved position is not the one you saved: the chain was rewritten.\n",
        ),
        AnchorCheck::Unchecked => out.push_str(
            "Saved tip: not compared, because the chain is broken before the saved position.\n",
        ),
    }
    if let Some(tip) = &rep.tip {
        out.push_str(&format!(
            "Tip: {} after {} chained rows\n",
            short(tip),
            rep.chained
        ));
        out.push_str(&format!(
            "Save this line somewhere the agent cannot write (another machine, a note, a git commit): anchor: {} {}\n",
            short(tip),
            rep.chained
        ));
        out.push_str(
            "Check it later with: zn audit verify --expect <tip> <rows>, or --anchor-file <file>\n",
        );
    }
    out.push_str(
        "Without a saved tip this check does not detect removed newest rows, a rewritten chain or a deleted file.\n",
    );
    out
}

/// Run `zn audit verify`: print the report, return the exit code (`0` intact, `1` a finding or an
/// error that stops the check, `3` intact but the key did not match).
pub fn run_verify(
    path: &str,
    passphrase: Option<&str>,
    expect: Option<&[String]>,
    anchor_file: Option<&str>,
) -> Result<i32> {
    let anchor = match (expect, anchor_file) {
        (Some(e), _) if e.len() == 2 => Some(Anchor::from_parts(&e[0], &e[1])?),
        (Some(_), _) => return Err(anyhow!("--expect takes a tip hash and a row count")),
        (None, Some(f)) => {
            let text = std::fs::read_to_string(f)
                .map_err(|e| anyhow!("the anchor file '{f}' cannot be read: {e}"))?;
            let line = text
                .lines()
                .find(|l| !l.trim().is_empty())
                .ok_or_else(|| anyhow!("the anchor file '{f}' is empty"))?;
            Some(Anchor::parse(line).map_err(|e| anyhow!("the anchor file '{f}': {e}"))?)
        }
        (None, None) => None,
    };
    let rep = verify_path(path, passphrase, anchor.as_ref())?;
    print!("{}", render(path, &rep));
    Ok(rep.exit_code())
}

/// At gateway start: check the chain and log a warning when it is broken. Never an error and never
/// a reason to stop: refusing to start would let one edited row take the gateway down.
pub fn warn_if_broken(path: &str, passphrase: Option<&str>) {
    match verify_path(path, passphrase, None) {
        Ok(rep) if rep.is_ok() => {
            info!(
                "Audit chain checked: {} chained rows, {} earlier rows not covered",
                rep.chained, rep.unchained
            );
        }
        Ok(rep) if rep.exit_code() == 3 => {
            warn!("The audit chain verifies, but the key does not match the database, so encrypted payloads were not checked.");
        }
        Ok(rep) => {
            let place = rep
                .broken
                .as_ref()
                .map(|b| format!("at database row {} ({})", b.rowid, b.reason))
                .unwrap_or_else(|| {
                    format!(
                        "{} payloads do not match their hash",
                        rep.payload_mismatches
                    )
                });
            warn!(
                "The audit database may have been tampered with: the hash chain does not verify {place}. Run `zn audit verify` for the details."
            );
        }
        Err(e) => warn!("The audit chain could not be checked: {e}"),
    }
}
