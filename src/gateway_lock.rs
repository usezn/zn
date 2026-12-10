//! One running gateway per data folder.
//!
//! zn keeps its audit database, the first admin key file and the MCP WebSocket
//! token file in one folder (the folder of `audit.db_path`). A second `zn start`
//! on that folder would rewrite the token file while the first gateway keeps
//! running, so a client reading the file would get a token the first gateway
//! does not accept. A gateway therefore takes a lock on `zn-gateway.lock` in
//! that folder before it touches anything else, and a second one stops with a
//! plain message. The operating system drops the lock when the process ends,
//! even after a crash, so there is never a stale lock to clean up.

use std::fs::{File, OpenOptions, TryLockError};
use std::path::{Path, PathBuf};

use anyhow::{anyhow, Result};

/// Name of the lock file inside the data folder.
pub const LOCK_FILE_NAME: &str = "zn-gateway.lock";

/// The lock file for the data folder of the audit database at `db_path`.
pub fn lock_file_for(db_path: impl AsRef<Path>) -> PathBuf {
    db_path.as_ref().with_file_name(LOCK_FILE_NAME)
}

/// Held for as long as the gateway runs; dropping it frees the data folder.
#[derive(Debug)]
pub struct GatewayLock {
    _file: File,
}

/// True only for the forms SQLite opens as an in-memory database: the exact name
/// `:memory:`, an empty name, and a `file:` URI with `mode=memory` or the
/// `file::memory:` name. A file whose name merely starts with a colon is a real file.
fn is_in_memory(db_path: &str) -> bool {
    if db_path.is_empty() || db_path == ":memory:" {
        return true;
    }
    match db_path.strip_prefix("file:") {
        Some(rest) => {
            let (name, query) = rest.split_once('?').unwrap_or((rest, ""));
            name == ":memory:" || query.split('&').any(|kv| kv == "mode=memory")
        }
        None => false,
    }
}

/// Takes the lock for the data folder of `db_path`. Fails with a message that
/// says what is wrong and what to do when another gateway holds it.
pub fn acquire(db_path: &str) -> Result<Option<GatewayLock>> {
    // An in-memory database has no folder to protect.
    if is_in_memory(db_path) {
        return Ok(None);
    }
    let file_path = lock_file_for(db_path);
    if let Some(dir) = file_path.parent().filter(|d| !d.as_os_str().is_empty()) {
        std::fs::create_dir_all(dir)
            .map_err(|e| anyhow!(crate::user_errors::data_folder_problem(dir, &e)))?;
    }
    let file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(&file_path)
        .map_err(|e| {
            anyhow!(
                "zn could not open its lock file {}: {}. Run zn from a folder you own, or fix the permissions of that folder.",
                crate::user_errors::display_path(&file_path),
                crate::user_errors::plain_text(&e.to_string())
            )
        })?;
    match file.try_lock() {
        Ok(()) => Ok(Some(GatewayLock { _file: file })),
        Err(TryLockError::WouldBlock) => Err(anyhow!(crate::user_errors::gateway_already_running(
            &file_path
        ))),
        Err(TryLockError::Error(e)) => Err(anyhow!(
            "zn could not lock {}: {}. Run zn from a folder you own, or fix the permissions of that folder.",
            crate::user_errors::display_path(&file_path),
            crate::user_errors::plain_text(&e.to_string())
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_gateway_on_the_same_folder_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("zn.db").to_string_lossy().to_string();
        let first = acquire(&db).unwrap().expect("first gateway gets the lock");
        let err = acquire(&db).expect_err("second gateway must be refused");
        let msg = err.to_string();
        assert!(
            msg.contains("another zn gateway") && msg.contains(LOCK_FILE_NAME),
            "{msg}"
        );
        // another database file in the same folder shares the token files, so it is refused too
        let other = dir.path().join("other.db").to_string_lossy().to_string();
        assert!(acquire(&other).is_err());
        drop(first);
        assert!(acquire(&db).unwrap().is_some(), "the lock is free again");
    }

    #[test]
    fn different_folders_do_not_block_each_other() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let _la = acquire(&a.path().join("zn.db").to_string_lossy()).unwrap();
        assert!(acquire(&b.path().join("zn.db").to_string_lossy())
            .unwrap()
            .is_some());
    }

    #[test]
    fn a_refused_start_leaves_the_token_file_alone() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("zn.db").to_string_lossy().to_string();
        let token = crate::tenants::ws_token_file_for(&db);
        std::fs::write(&token, "fake-ws-token-0000").unwrap();
        let _first = acquire(&db).unwrap();
        assert!(acquire(&db).is_err());
        assert_eq!(
            std::fs::read_to_string(&token).unwrap(),
            "fake-ws-token-0000"
        );
    }

    #[test]
    fn an_in_memory_database_takes_no_lock() {
        assert!(acquire(":memory:").unwrap().is_none());
    }

    #[test]
    fn a_file_name_that_starts_with_a_colon_is_locked() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join(":audit.db").to_string_lossy().to_string();
        let first = acquire(&db).unwrap().expect("a real file takes the lock");
        assert!(acquire(&db).is_err());
        drop(first);
        for form in [
            ":memory:",
            "file::memory:",
            "file:x?mode=memory&cache=shared",
        ] {
            assert!(acquire(form).unwrap().is_none(), "{form}");
        }
        assert!(!is_in_memory(":audit.db") && !is_in_memory("file:zn.db"));
    }
}
