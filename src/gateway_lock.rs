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

/// The database a path names once SQLite URIs are resolved: `None` for an in-memory
/// database (the empty name, `:memory:`, `file::memory:` or any `mode=memory` URI),
/// otherwise the real file path. A `file:` URI loses its scheme, authority, query and
/// fragment and is percent-decoded as SQLite does; any other name is a plain path, so
/// a file whose name merely starts with a colon is a real file.
fn database_path(db_path: &str) -> Option<String> {
    if db_path.is_empty() || db_path == ":memory:" {
        return None;
    }
    let Some(rest) = db_path.strip_prefix("file:") else {
        return Some(db_path.to_string());
    };
    let rest = rest.split('#').next().unwrap_or("");
    let (name, query) = rest.split_once('?').unwrap_or((rest, ""));
    if query.split('&').any(|kv| kv == "mode=memory") {
        return None;
    }
    // file:///abs and file://localhost/abs carry an authority; file:rel and file:/abs do not
    let name = match name.strip_prefix("//") {
        Some(after) => after.find('/').map_or("", |i| &after[i..]),
        None => name,
    };
    let name = percent_decode(name);
    if name.is_empty() || name == ":memory:" {
        return None;
    }
    Some(name)
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if let Some(v) = s
                .get(i + 1..i + 3)
                .and_then(|h| u8::from_str_radix(h, 16).ok())
            {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The lock file for `db_path` and whether the database is in memory. An in-memory
/// database has no file, but the token and seed files still land where the same path
/// would put them (the current folder for `:memory:`), so that folder is locked instead.
/// `None` when that folder does not exist: nothing is written there either.
fn lock_path_for(db_path: &str) -> Option<(PathBuf, bool)> {
    match database_path(db_path) {
        Some(real_path) => Some((lock_file_for(&real_path), false)),
        None => {
            let file_path = lock_file_for(db_path);
            match file_path.parent().filter(|d| !d.as_os_str().is_empty()) {
                Some(dir) if !dir.is_dir() => None,
                _ => Some((file_path, true)),
            }
        }
    }
}

/// Takes the lock for the data folder of `db_path`. Fails with a message that
/// says what is wrong and what to do when another gateway holds it.
pub fn acquire(db_path: &str) -> Result<Option<GatewayLock>> {
    let Some((file_path, in_memory)) = lock_path_for(db_path) else {
        return Ok(None);
    };
    if !in_memory {
        if let Some(dir) = file_path.parent().filter(|d| !d.as_os_str().is_empty()) {
            std::fs::create_dir_all(dir)
                .map_err(|e| anyhow!(crate::user_errors::data_folder_problem(dir, &e)))?;
        }
    }
    lock_at(&file_path).map(Some)
}

fn lock_at(file_path: &Path) -> Result<GatewayLock> {
    let file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(file_path)
        .map_err(|e| {
            anyhow!(
                "zn could not open its lock file {}: {}. Run zn from a folder you own, or fix the permissions of that folder.",
                crate::user_errors::display_path(file_path),
                crate::user_errors::plain_text(&e.to_string())
            )
        })?;
    match file.try_lock() {
        Ok(()) => Ok(GatewayLock { _file: file }),
        Err(TryLockError::WouldBlock) => Err(anyhow!(crate::user_errors::gateway_already_running(
            file_path
        ))),
        Err(TryLockError::Error(e)) => Err(anyhow!(
            "zn could not lock {}: {}. Run zn from a folder you own, or fix the permissions of that folder.",
            crate::user_errors::display_path(file_path),
            crate::user_errors::plain_text(&e.to_string())
        )),
    }
}

/// Child processes are forked while other tests hold locks; until the child calls exec it
/// shares those open files, so a lock would look held for a moment. Tests that hold a lock
/// take this for reading, tests that spawn children take it for writing.
#[cfg(test)]
static FORK_GUARD: std::sync::RwLock<()> = std::sync::RwLock::new(());

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_gateway_on_the_same_folder_is_refused() {
        let _guard = FORK_GUARD.read().unwrap_or_else(|e| e.into_inner());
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
        let _guard = FORK_GUARD.read().unwrap_or_else(|e| e.into_inner());
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let _la = acquire(&a.path().join("zn.db").to_string_lossy()).unwrap();
        assert!(acquire(&b.path().join("zn.db").to_string_lossy())
            .unwrap()
            .is_some());
    }

    #[test]
    fn a_refused_start_leaves_the_token_file_alone() {
        let _guard = FORK_GUARD.read().unwrap_or_else(|e| e.into_inner());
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
    fn a_second_in_memory_start_in_the_same_folder_is_refused() {
        let _guard = FORK_GUARD.read().unwrap_or_else(|e| e.into_inner());
        // the lock sits in the folder where the token file lands for in-memory paths
        for form in [":memory:", "file::memory:", "file:x?mode=memory"] {
            let (lock, in_memory) = lock_path_for(form).expect(form);
            assert!(in_memory, "{form}");
            assert_eq!(
                lock.parent(),
                crate::tenants::ws_token_file_for(form).parent(),
                "{form}"
            );
        }
        // a second start on that folder is refused and leaves the first token file alone
        let dir = tempfile::tempdir().unwrap();
        let token = dir.path().join("zn-mcp-ws-token.txt");
        std::fs::write(&token, "fake-ws-token-0000").unwrap();
        let lock = dir.path().join(LOCK_FILE_NAME);
        let first = lock_at(&lock).unwrap();
        assert!(lock_at(&lock).is_err());
        assert_eq!(
            std::fs::read_to_string(&token).unwrap(),
            "fake-ws-token-0000"
        );
        drop(first);
        // a folder that does not exist holds no token file, so nothing is locked or created
        assert!(lock_path_for("file:no-such-folder-zn/x?mode=memory").is_none());
        assert!(!Path::new("no-such-folder-zn").exists());
    }

    #[test]
    fn a_file_name_that_starts_with_a_colon_is_locked() {
        let _guard = FORK_GUARD.read().unwrap_or_else(|e| e.into_inner());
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
            assert!(database_path(form).is_none(), "{form}");
        }
        assert_eq!(database_path(":audit.db").as_deref(), Some(":audit.db"));
    }

    #[test]
    fn file_uris_lock_the_real_data_folder() {
        let _guard = FORK_GUARD.read().unwrap_or_else(|e| e.into_inner());
        assert_eq!(
            database_path("file:data/zn.db?cache=shared").as_deref(),
            Some("data/zn.db")
        );
        assert_eq!(
            database_path("file:///abs/zn.db").as_deref(),
            Some("/abs/zn.db")
        );
        assert_eq!(
            database_path("file://localhost/abs/z%20n.db#x").as_deref(),
            Some("/abs/z n.db")
        );
        assert_eq!(
            database_path("file:/abs/zn.db").as_deref(),
            Some("/abs/zn.db")
        );
        assert!(database_path("file::memory:?cache=shared").is_none());
        assert!(database_path("file:x?mode=memory").is_none());
        // the URI form and the plain path of one folder block each other, with no stray folder
        let dir = tempfile::tempdir().unwrap();
        let plain = dir.path().join("zn.db").to_string_lossy().to_string();
        let uri = format!("file:{}?cache=shared", plain.replace('\\', "/"));
        let _first = acquire(&plain).unwrap().expect("lock");
        assert!(acquire(&uri).is_err());
        assert!(!std::path::Path::new("file:data").exists());
    }
}

/// A lock that cannot be opened or taken is an error, never "lock acquired".
/// The non-`WouldBlock` lock error cannot be provoked on Linux without
/// changing the source (flock works on every file we can open), so only the
/// open-error paths and the held-lock path are pinned here.
#[cfg(all(test, unix))]
mod fail_closed_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn running_as_root() -> bool {
        // SAFETY: geteuid has no preconditions and cannot fail.
        unsafe { libc::geteuid() == 0 }
    }

    #[test]
    fn a_lock_path_that_is_a_directory_is_an_error() {
        let _guard = FORK_GUARD.read().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let lock = tmp.path().join(LOCK_FILE_NAME);
        std::fs::create_dir(&lock).unwrap();
        let err = lock_at(&lock).expect_err("a directory cannot be locked");
        assert!(
            err.to_string().contains("could not open its lock file"),
            "{err}"
        );
        let db = tmp.path().join("zn.db").to_string_lossy().to_string();
        assert!(acquire(&db).is_err(), "acquire must not report a lock");
    }

    #[test]
    fn a_data_folder_that_is_a_file_is_an_error() {
        let _guard = FORK_GUARD.read().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let blocker = tmp.path().join("not-a-folder");
        std::fs::write(&blocker, b"x").unwrap();
        let db = blocker.join("zn.db").to_string_lossy().to_string();
        assert!(acquire(&db).is_err());
    }

    #[test]
    fn a_read_only_folder_is_an_error_and_creates_no_lock_file() {
        let _guard = FORK_GUARD.read().unwrap_or_else(|e| e.into_inner());
        if running_as_root() {
            eprintln!("skipped: running as root, which ignores directory permissions");
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        std::fs::set_permissions(tmp.path(), std::fs::Permissions::from_mode(0o500)).unwrap();
        let db = tmp.path().join("zn.db").to_string_lossy().to_string();
        let result = acquire(&db);
        std::fs::set_permissions(tmp.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let err = result.expect_err("must not report a lock");
        assert!(
            err.to_string().contains("could not open its lock file"),
            "{err}"
        );
        assert!(!tmp.path().join(LOCK_FILE_NAME).exists());
    }

    #[test]
    fn a_read_only_lock_file_is_an_error() {
        let _guard = FORK_GUARD.read().unwrap_or_else(|e| e.into_inner());
        if running_as_root() {
            eprintln!("skipped: running as root, which ignores file permissions");
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let lock = tmp.path().join(LOCK_FILE_NAME);
        std::fs::write(&lock, b"").unwrap();
        std::fs::set_permissions(&lock, std::fs::Permissions::from_mode(0o400)).unwrap();
        let err = lock_at(&lock).expect_err("a file we cannot open for writing is not a lock");
        assert!(
            err.to_string().contains("could not open its lock file"),
            "{err}"
        );
    }

    #[test]
    fn a_held_lock_is_reported_as_an_error_with_the_file_untouched() {
        let _guard = FORK_GUARD.read().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let lock = tmp.path().join(LOCK_FILE_NAME);
        let first = lock_at(&lock).unwrap();
        let err = lock_at(&lock).expect_err("the second taker must be refused");
        assert!(err.to_string().contains("another zn gateway"), "{err}");
        drop(first);
        assert!(lock_at(&lock).is_ok());
    }
}

/// Lock behaviour across real processes: a holder that is killed, and several
/// processes starting at once. The children are this test binary re-run on one
/// hidden test (`child_holder`), so no external tool is needed.
#[cfg(all(test, unix))]
mod process_tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::process::{Child, Command, Stdio};

    const DIR_VAR: &str = "ZN_LOCK_TEST_CHILD_DIR";

    /// Not a real test: it does nothing unless a parent test starts it as a child.
    /// The child tries the lock, reports LOCKED or REFUSED, and a holder then waits
    /// until the parent kills it.
    #[test]
    fn child_holder() {
        let Ok(dir) = std::env::var(DIR_VAR) else {
            return;
        };
        let lock = Path::new(&dir).join(LOCK_FILE_NAME);
        match lock_at(&lock) {
            Ok(_held) => {
                println!("ZN-CHILD-LOCKED");
                std::thread::sleep(std::time::Duration::from_secs(120));
            }
            Err(_) => println!("ZN-CHILD-REFUSED"),
        }
    }

    fn spawn_child(dir: &Path) -> Child {
        let name = format!(
            "{}::child_holder",
            module_path!().split_once("::").expect("module path").1
        );
        Command::new(std::env::current_exe().unwrap())
            .args(["--exact", &name, "--nocapture", "--test-threads=1"])
            .env(DIR_VAR, dir)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn child test process")
    }

    /// The child's verdict line: LOCKED or REFUSED.
    fn verdict(child: &mut Child) -> String {
        let out = child.stdout.take().expect("child stdout");
        for line in BufReader::new(out).lines() {
            let line = line.unwrap_or_default();
            if let Some(i) = line.find("ZN-CHILD-") {
                return line[i..].to_string();
            }
        }
        panic!("child ended without a verdict");
    }

    #[test]
    fn a_lock_left_by_a_killed_process_is_free_again() {
        let _guard = FORK_GUARD.write().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let mut child = spawn_child(tmp.path());
        assert_eq!(verdict(&mut child), "ZN-CHILD-LOCKED");
        // while the holder lives, this process is refused
        let lock = tmp.path().join(LOCK_FILE_NAME);
        let err = lock_at(&lock).expect_err("the live holder keeps the lock");
        assert!(err.to_string().contains("another zn gateway"), "{err}");
        // kill the holder the hard way: no destructor, no cleanup
        child.kill().unwrap();
        child.wait().unwrap();
        // the lock file is still on disk, but the lock died with the process
        assert!(lock.exists(), "a killed holder leaves its lock file behind");
        let db = tmp.path().join("zn.db").to_string_lossy().to_string();
        assert!(acquire(&db).unwrap().is_some(), "stale lock must recover");
    }

    #[test]
    fn a_leftover_lock_file_with_content_does_not_block_a_start() {
        let _guard = FORK_GUARD.write().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let lock = tmp.path().join(LOCK_FILE_NAME);
        std::fs::write(&lock, "pid 999999 fake leftover").unwrap();
        let held = lock_at(&lock).expect("an unlocked leftover file is not a lock");
        assert!(lock_at(&lock).is_err());
        drop(held);
    }

    #[test]
    fn processes_starting_at_once_leave_exactly_one_holder() {
        let _guard = FORK_GUARD.write().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let mut children: Vec<Child> = (0..4).map(|_| spawn_child(tmp.path())).collect();
        let verdicts: Vec<String> = children.iter_mut().map(verdict).collect();
        for c in children.iter_mut() {
            let _ = c.kill();
            let _ = c.wait();
        }
        let locked = verdicts.iter().filter(|v| *v == "ZN-CHILD-LOCKED").count();
        let refused = verdicts.iter().filter(|v| *v == "ZN-CHILD-REFUSED").count();
        assert_eq!(locked, 1, "{verdicts:?}");
        assert_eq!(refused, 3, "{verdicts:?}");
    }
}
