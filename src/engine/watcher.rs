//! Policy Watcher Module
//!
//! Monitors the policy directory for changes and triggers reloads
//! in the ZnEngine automatically.

use crate::engine::ZnEngine;
use notify::{Config, Event, RecursiveMode, Watcher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver};
use tracing::{error, info, warn};

/// What the OS watcher reports to the handler loop.
enum WatchMsg {
    Event(Event),
    /// The watcher itself failed (for example its watch was lost).
    Error(String),
}

pub struct PolicyWatcher {
    watcher: Arc<Mutex<notify::RecommendedWatcher>>,
    engine: Arc<ZnEngine>,
    policy_dir: PathBuf,
    errors: Arc<AtomicU64>,
    rearms: Arc<AtomicU64>,
}

impl PolicyWatcher {
    /// Create a new PolicyWatcher.
    ///
    /// The policy folder is watched, and so is its parent: if the folder is removed and recreated,
    /// swapped by a rename, or is a symlink that is re-pointed, the watch on the old folder is gone,
    /// so the watcher is armed again on the new folder and every policy in it is loaded again.
    pub fn new(engine: Arc<ZnEngine>, policy_dir: impl Into<PathBuf>) -> anyhow::Result<Self> {
        let policy_dir = policy_dir.into();
        let (tx, rx) = unbounded_channel();

        let mut watcher = notify::RecommendedWatcher::new(
            move |res: notify::Result<Event>| {
                let _ = match res {
                    Ok(event) => tx.send(WatchMsg::Event(event)),
                    Err(e) => tx.send(WatchMsg::Error(e.to_string())),
                };
            },
            Config::default(),
        )?;

        watcher.watch(&policy_dir, RecursiveMode::NonRecursive)?;
        // The parent watch only serves the re-arm; the policy folder watch is the one that matters.
        if let Some(parent) = parent_of(&policy_dir) {
            if let Err(e) = watcher.watch(&parent, RecursiveMode::NonRecursive) {
                warn!(
                    "Cannot watch {:?}: replacing the policy folder will not be noticed: {}",
                    parent, e
                );
            }
        }

        let watcher_instance = Self {
            watcher: Arc::new(Mutex::new(watcher)),
            engine,
            policy_dir,
            errors: Arc::new(AtomicU64::new(0)),
            rearms: Arc::new(AtomicU64::new(0)),
        };

        // Spawn the event handler loop
        watcher_instance.spawn_handler(rx);

        Ok(watcher_instance)
    }

    /// How many errors the OS watcher reported.
    #[allow(dead_code)]
    pub fn error_count(&self) -> u64 {
        self.errors.load(Ordering::SeqCst)
    }

    /// How many times the watch was armed again on the policy folder.
    #[allow(dead_code)]
    pub fn rearm_count(&self) -> u64 {
        self.rearms.load(Ordering::SeqCst)
    }

    fn spawn_handler(&self, rx: UnboundedReceiver<WatchMsg>) {
        let engine = Arc::clone(&self.engine);
        let watcher = Arc::clone(&self.watcher);
        let policy_dir = self.policy_dir.clone();
        let errors = Arc::clone(&self.errors);
        let rearms = Arc::clone(&self.rearms);

        tokio::spawn(async move {
            // The channel is async: a blocking `recv()` here would hold a runtime worker for the life
            // of the process, and on a one-worker runtime (1 CPU) nothing else would ever run.
            let mut rx = rx;
            info!("Policy watcher started. Monitoring for changes...");

            while let Some(msg) = rx.recv().await {
                let event = match msg {
                    WatchMsg::Event(event) => event,
                    WatchMsg::Error(e) => {
                        errors.fetch_add(1, Ordering::SeqCst);
                        error!("Policy watcher error: {}", e);
                        rearm(&watcher, &engine, &policy_dir, &rearms);
                        continue;
                    }
                };
                if !(event.kind.is_modify() || event.kind.is_create() || event.kind.is_remove()) {
                    continue;
                }
                // The folder itself was removed, created or renamed (seen on the folder watch or on
                // the parent watch): the old watch is stale, arm it again.
                if event.paths.iter().any(|p| p == &policy_dir) {
                    rearm(&watcher, &engine, &policy_dir, &rearms);
                    continue;
                }
                for path in event.paths {
                    // The parent watch also reports its other children: only files directly inside
                    // the policy folder are policies.
                    if parent_of(&path).as_deref() != Some(policy_dir.as_path()) {
                        continue;
                    }
                    match classify(&path) {
                        // A directory that happens to be named x.wasm is not a policy.
                        PolicyFile::Policy if path.is_dir() => {}
                        // Created or changed, or the target of a rename: load it.
                        PolicyFile::Policy if path.exists() => {
                            reload(&engine, &path, false).await;
                        }
                        // Deleted, or renamed away (the old path is gone): unload it unless it is
                        // the last policy and enforcement is configured.
                        PolicyFile::Policy => {
                            if let Some(name) = path.file_stem().and_then(|s| s.to_str()) {
                                engine.unregister_policy_unless_last(name);
                            }
                        }
                        // A signature file is not the policy. The policy is verified again against
                        // the signature as it is now. The loaded policy stays while the pair does
                        // not verify; if it still does not verify after a grace period (the other
                        // half of a signed update may be on its way) and enforcement is configured,
                        // it is unloaded (fail closed), unless it is the last one: then it stays
                        // loaded and the error names the reason.
                        PolicyFile::Signature(policy) => {
                            if policy.is_file() {
                                reload(&engine, &policy, true).await;
                            }
                        }
                        PolicyFile::Other => {}
                    }
                }
            }
        });
    }
}

fn parent_of(path: &Path) -> Option<PathBuf> {
    match path.parent() {
        Some(p) if p.as_os_str().is_empty() => Some(PathBuf::from(".")),
        Some(p) => Some(p.to_path_buf()),
        None => None,
    }
}

/// Watch the policy folder again (it may be a new folder or a new target of a symlink) and load
/// every policy in it; policies that are no longer there are unloaded (unless it is the last one and
/// enforcement is configured). If the folder does not exist yet, the parent watch reports its creation.
fn rearm(
    watcher: &Mutex<notify::RecommendedWatcher>,
    engine: &ZnEngine,
    policy_dir: &Path,
    rearms: &AtomicU64,
) {
    {
        let mut w = watcher.lock().unwrap_or_else(|p| p.into_inner());
        let _ = w.unwatch(policy_dir);
        if !policy_dir.is_dir() {
            warn!(
                "Policy folder {:?} is missing; waiting for it to be created",
                policy_dir
            );
            return;
        }
        if let Err(e) = w.watch(policy_dir, RecursiveMode::NonRecursive) {
            error!(
                "Cannot watch the policy folder {:?} again: {}",
                policy_dir, e
            );
            return;
        }
    }
    rearms.fetch_add(1, Ordering::SeqCst);
    warn!(
        "Policy folder {:?} was replaced: watching it again and reloading its policies",
        policy_dir
    );
    resync(engine, policy_dir);
}

/// A listed entry of the policy folder and whether it is a regular file (symlinks followed).
type ListedEntry = (PathBuf, bool);

/// Gather directory entries; one failing entry fails the whole listing, so a partial view of the
/// folder is never mistaken for its real contents.
fn collect_entries(
    entries: impl Iterator<Item = std::io::Result<ListedEntry>>,
) -> std::io::Result<Vec<ListedEntry>> {
    entries.collect()
}

/// Whether `path` is a regular file. Any inspection error, NotFound included, is reported: the
/// folder may have been renamed or replaced after it was opened, so the listing is incomplete.
/// (A file that was really deleted no longer shows up in the next listing and is pruned then.)
fn inspect_is_file(path: &Path) -> std::io::Result<bool> {
    Ok(std::fs::metadata(path)?.is_file())
}

/// List every entry of the policy folder with its file-ness, or fail if the folder, any entry or
/// any entry's metadata cannot be read.
fn list_policy_dir(dir: &Path) -> std::io::Result<Vec<ListedEntry>> {
    list_opened_dir(std::fs::read_dir(dir)?)
}

/// Inspect every entry of an already opened folder listing.
fn list_opened_dir(read_dir: std::fs::ReadDir) -> std::io::Result<Vec<ListedEntry>> {
    collect_entries(read_dir.map(|entry| {
        let path = entry?.path();
        let is_file = inspect_is_file(&path)?;
        Ok((path, is_file))
    }))
}

fn resync(engine: &ZnEngine, dir: &Path) {
    resync_with(engine, dir, list_policy_dir);
}

/// Load every policy found by `list` and unload the ones that are gone. If the folder cannot be
/// listed and inspected completely, nothing is unloaded: its contents were never observed, so the loaded policies
/// stay as they are.
fn resync_with(
    engine: &ZnEngine,
    dir: &Path,
    list: impl FnOnce(&Path) -> std::io::Result<Vec<ListedEntry>>,
) {
    let paths = match list(dir) {
        Ok(paths) => paths,
        Err(e) => {
            error!(
                "Cannot list or inspect the policy folder {:?}: {}. Keeping the loaded policies",
                dir, e
            );
            return;
        }
    };
    let mut present = std::collections::HashSet::new();
    for (path, is_file) in paths {
        if is_file && matches!(classify(&path), PolicyFile::Policy) {
            if let Some(name) = path.file_stem().and_then(|s| s.to_str()) {
                present.insert(name.to_string());
            }
            if let Err(e) = engine.register_policy_from_file(&path) {
                error!(
                    "Failed to reload policy {:?}: {}. Keeping the loaded policy",
                    path, e
                );
            }
        }
    }
    for name in engine.list_policies() {
        if !present.contains(&name) {
            engine.unregister_policy_unless_last_because(&name, "it is not in the policy folder");
        }
    }
}

/// What a path in the policy folder is.
enum PolicyFile {
    /// A `.wasm` policy.
    Policy,
    /// A `.wasm.sig` or `.wasm.pqs` signature, with the path of the policy it belongs to.
    Signature(PathBuf),
    Other,
}

fn classify(path: &std::path::Path) -> PolicyFile {
    let ext = path.extension().and_then(|e| e.to_str());
    match ext {
        Some("wasm") => PolicyFile::Policy,
        Some("sig") | Some("pqs") => {
            let policy = path.with_extension("");
            if policy.extension().is_some_and(|e| e == "wasm") {
                PolicyFile::Signature(policy)
            } else {
                PolicyFile::Other
            }
        }
        _ => PolicyFile::Other,
    }
}

/// How long a loaded policy is kept after its signature stopped verifying. A signed update is two
/// files (`.wasm` and `.wasm.sig`) written one after the other; whichever lands first makes the pair
/// mismatch for a moment, and unloading the policy in that gap would allow tool calls.
#[cfg(not(test))]
const SIGNATURE_GRACE: std::time::Duration = std::time::Duration::from_secs(3);
#[cfg(test)]
const SIGNATURE_GRACE: std::time::Duration = std::time::Duration::from_millis(1500);

async fn reload(engine: &Arc<ZnEngine>, path: &std::path::Path, signature_event: bool) {
    info!("Policy change detected: {:?}", path);
    // Give some time for the file to be fully written
    tokio::time::sleep(tokio::time::Duration::from_millis(100)).await;

    if let Err(e) = engine.register_policy_from_file(path) {
        // The previously verified policy stays loaded: a new module replaces it only when it verifies.
        error!(
            "Failed to reload policy {:?}: {}. Keeping the loaded policy",
            path, e
        );
        if signature_event && engine.policy_enforcement_configured() {
            // Do not unload at once: the matching `.wasm` may still be on its way. Re-verify after a
            // grace period and unload only if the pair still does not verify.
            let engine = Arc::clone(engine);
            let path = path.to_path_buf();
            tokio::spawn(async move {
                tokio::time::sleep(SIGNATURE_GRACE).await;
                recheck_after_grace(&engine, &path);
            });
        }
    } else {
        info!("Policy successfully reloaded: {:?}", path);
    }
}

fn recheck_after_grace(engine: &ZnEngine, path: &std::path::Path) {
    if !path.is_file() {
        // Removed in the meantime: the remove event handles it.
        return;
    }
    match engine.register_policy_from_file(path) {
        Ok(()) => info!("Policy {:?} verifies again after the grace period", path),
        Err(e) => {
            error!(
                "Policy {:?} still does not verify after the grace period: {}",
                path, e
            );
            if let Some(name) = path.file_stem().and_then(|s| s.to_str()) {
                engine.unregister_policy_unless_last_because(
                    name,
                    "its signature was removed or no longer verifies",
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::ZnEngineConfig;

    fn test_engine() -> Arc<ZnEngine> {
        Arc::new(
            ZnEngine::new(ZnEngineConfig {
                gas_limit: 10_000_000,
                memory_limit: 10 * 1024 * 1024,
                timeout_ms: 50,
                allowed_hashes: vec![],
                signing_public_key: None,
            })
            .expect("engine init"),
        )
    }

    fn engine_with_three_policies(dir: &std::path::Path) -> Arc<ZnEngine> {
        for n in ["a", "b", "c"] {
            std::fs::write(dir.join(format!("{n}.wasm")), EMPTY_WASM).unwrap();
        }
        let engine = test_engine();
        engine.load_all_policies(dir).expect("load");
        assert_eq!(engine.policy_count(), 3);
        engine
    }

    #[test]
    fn resync_keeps_every_policy_when_the_folder_cannot_be_listed() {
        let dir = tempfile::tempdir().expect("tempdir");
        let engine = engine_with_three_policies(dir.path());
        std::fs::remove_file(dir.path().join("b.wasm")).unwrap();
        resync_with(&engine, dir.path(), |_| {
            Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied))
        });
        assert_eq!(engine.policy_count(), 3);
    }

    #[test]
    fn resync_keeps_every_policy_when_one_entry_cannot_be_read() {
        let dir = tempfile::tempdir().expect("tempdir");
        let engine = engine_with_three_policies(dir.path());
        std::fs::remove_file(dir.path().join("b.wasm")).unwrap();
        // The listing yields one entry and then an error: nothing may be pruned.
        resync_with(&engine, dir.path(), |d| {
            collect_entries(
                vec![
                    Ok((d.join("a.wasm"), true)),
                    Err(std::io::Error::from(std::io::ErrorKind::Other)),
                ]
                .into_iter(),
            )
        });
        assert_eq!(engine.policy_count(), 3);
    }

    #[test]
    fn resync_keeps_every_policy_when_an_entry_cannot_be_inspected() {
        let dir = tempfile::tempdir().expect("tempdir");
        let engine = engine_with_three_policies(dir.path());
        // The listing succeeds, but the metadata of a loaded policy fails: nothing may be pruned.
        resync_with(&engine, dir.path(), |d| {
            collect_entries(
                vec![
                    Ok((d.join("a.wasm"), true)),
                    Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied)),
                ]
                .into_iter(),
            )
        });
        assert_eq!(engine.policy_count(), 3);
    }

    #[test]
    fn inspect_is_file_reports_every_error_including_missing_entries() {
        let dir = tempfile::tempdir().expect("tempdir");
        let err = inspect_is_file(&dir.path().join("gone.wasm")).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::NotFound);
        std::fs::write(dir.path().join("x.wasm"), EMPTY_WASM).unwrap();
        assert!(inspect_is_file(&dir.path().join("x.wasm")).unwrap());
        assert!(!inspect_is_file(dir.path()).unwrap());
    }

    #[test]
    fn resync_keeps_every_policy_when_the_folder_is_renamed_after_it_was_opened() {
        let base = tempfile::tempdir().expect("tempdir");
        let dir = base.path().join("policies");
        std::fs::create_dir(&dir).unwrap();
        let engine = engine_with_three_policies(&dir);
        // Open the listing, then move the folder away and put a new empty one in its place.
        let opened = std::fs::read_dir(&dir).unwrap();
        std::fs::rename(&dir, base.path().join("policies-old")).unwrap();
        std::fs::create_dir(&dir).unwrap();
        resync_with(&engine, &dir, |_| list_opened_dir(opened));
        assert_eq!(engine.policy_count(), 3);
    }

    #[test]
    fn list_policy_dir_fails_for_a_missing_folder() {
        let dir = tempfile::tempdir().expect("tempdir");
        assert!(list_policy_dir(&dir.path().join("missing")).is_err());
    }

    #[test]
    fn resync_unloads_only_the_policies_that_are_really_gone() {
        let dir = tempfile::tempdir().expect("tempdir");
        let engine = engine_with_three_policies(dir.path());
        std::fs::remove_file(dir.path().join("b.wasm")).unwrap();
        resync(&engine, dir.path());
        assert!(engine._has_policy("a"));
        assert!(!engine._has_policy("b"));
        assert!(engine._has_policy("c"));
        assert_eq!(engine.policy_count(), 2);
    }

    #[test]
    fn watching_a_missing_directory_fails() {
        let dir = tempfile::tempdir().expect("tempdir");
        let missing = dir.path().join("does-not-exist");
        assert!(PolicyWatcher::new(test_engine(), missing).is_err());
    }

    #[tokio::test]
    async fn watching_an_existing_directory_starts() {
        let dir = tempfile::tempdir().expect("tempdir");
        let watcher = PolicyWatcher::new(test_engine(), dir.path());
        assert!(watcher.is_ok());
    }

    // ----- reload behavior ---------------------------------------------------
    //
    // These tests use a multi-thread runtime and poll with std sleeps, because the
    // test body blocks its own thread while it waits. Waits are bounded
    // polling loops, never fixed sleeps, except
    // for the negative checks, which always end with a positive control event:
    // events are handled in order, so once the control is seen every earlier
    // event has been handled too.

    /// Smallest valid WebAssembly module.
    const EMPTY_WASM: &[u8] = b"\0asm\x01\0\0\0";
    /// Same module plus a custom section, so its bytes (and hash) differ.
    const OTHER_WASM: &[u8] = b"\0asm\x01\0\0\0\0\x03\x02ab";

    const WAIT: std::time::Duration = std::time::Duration::from_secs(5);

    fn wait_until(what: &str, mut cond: impl FnMut() -> bool) {
        let deadline = std::time::Instant::now() + WAIT;
        while !cond() {
            assert!(
                std::time::Instant::now() < deadline,
                "timed out after {WAIT:?} waiting for: {what}"
            );
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
    }

    fn sha256_hex(data: &[u8]) -> String {
        use sha2::{Digest, Sha256};
        hex::encode(Sha256::digest(data))
    }

    fn engine_allowing_only(data: &[u8]) -> Arc<ZnEngine> {
        Arc::new(
            ZnEngine::new(ZnEngineConfig {
                gas_limit: 10_000_000,
                memory_limit: 10 * 1024 * 1024,
                timeout_ms: 50,
                allowed_hashes: vec![sha256_hex(data)],
                signing_public_key: None,
            })
            .expect("engine init"),
        )
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn creating_a_wasm_file_registers_the_policy() {
        let dir = tempfile::tempdir().expect("tempdir");
        let engine = test_engine();
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), dir.path()).expect("watcher");

        std::fs::write(dir.path().join("alpha.wasm"), EMPTY_WASM).unwrap();

        wait_until("alpha registered", || engine._has_policy("alpha"));
        assert_eq!(engine.list_policies(), vec!["alpha".to_string()]);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn modifying_a_wasm_file_reloads_it() {
        let dir = tempfile::tempdir().expect("tempdir");
        // Only OTHER_WASM passes the integrity check, so the initial write is
        // rejected and only the modification can register the policy.
        let engine = engine_allowing_only(OTHER_WASM);
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), dir.path()).expect("watcher");
        let path = dir.path().join("beta.wasm");

        std::fs::write(&path, EMPTY_WASM).unwrap();
        // Positive control for the rejected write: a second file that is allowed.
        std::fs::write(dir.path().join("control.wasm"), OTHER_WASM).unwrap();
        wait_until("control registered", || engine._has_policy("control"));
        assert!(
            !engine._has_policy("beta"),
            "a policy with a disallowed hash must not load"
        );

        std::fs::write(&path, OTHER_WASM).unwrap();
        wait_until("beta registered after modification", || {
            engine._has_policy("beta")
        });
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn deleting_a_wasm_file_unregisters_the_policy() {
        let dir = tempfile::tempdir().expect("tempdir");
        let engine = test_engine();
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), dir.path()).expect("watcher");
        let path = dir.path().join("gamma.wasm");

        std::fs::write(&path, EMPTY_WASM).unwrap();
        wait_until("gamma registered", || engine._has_policy("gamma"));

        std::fs::remove_file(&path).unwrap();
        wait_until("gamma unregistered", || !engine._has_policy("gamma"));
        assert_eq!(engine.policy_count(), 0);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn deleting_the_last_wasm_file_keeps_it_when_enforcement_is_configured() {
        let dir = tempfile::tempdir().expect("tempdir");
        let first = dir.path().join("delta.wasm");
        let last = dir.path().join("epsilon.wasm");
        std::fs::write(&first, EMPTY_WASM).unwrap();
        std::fs::write(&last, EMPTY_WASM).unwrap();
        let engine = Arc::new(
            ZnEngine::new(ZnEngineConfig {
                gas_limit: 10_000_000,
                memory_limit: 10 * 1024 * 1024,
                timeout_ms: 50,
                allowed_hashes: vec![sha256_hex(EMPTY_WASM)],
                signing_public_key: None,
            })
            .expect("engine init"),
        );
        engine.load_all_policies(dir.path()).expect("load");
        assert_eq!(engine.policy_count(), 2);
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), dir.path()).expect("watcher");
        let refusals = || {
            engine
                .kept_last_refusals
                .load(std::sync::atomic::Ordering::SeqCst)
        };

        // Positive signal that remove events are handled: deleting one of two policies removes it.
        std::fs::remove_file(&first).unwrap();
        wait_until("delta unregistered", || !engine._has_policy("delta"));
        assert_eq!(refusals(), 0);

        // Deleting the last one is observed (the removal is refused) and the policy stays registered.
        std::fs::remove_file(&last).unwrap();
        wait_until("removal of the last policy refused", || refusals() >= 1);
        assert!(engine._has_policy("epsilon"));
        assert_eq!(engine.policy_count(), 1);
    }

    fn signed_engine(sk: &ed25519_dalek::SigningKey) -> Arc<ZnEngine> {
        Arc::new(
            ZnEngine::new(ZnEngineConfig {
                gas_limit: 10_000_000,
                memory_limit: 10 * 1024 * 1024,
                timeout_ms: 50,
                allowed_hashes: vec![],
                signing_public_key: Some(hex::encode(sk.verifying_key().to_bytes())),
            })
            .expect("engine init"),
        )
    }

    fn write_signed(dir: &std::path::Path, sk: &ed25519_dalek::SigningKey, name: &str) {
        use ed25519_dalek::Signer;
        let sig = sk.sign(EMPTY_WASM);
        let b64 =
            base64::Engine::encode(&base64::engine::general_purpose::STANDARD, sig.to_bytes());
        std::fs::write(dir.join(format!("{name}.wasm.sig")), b64).unwrap();
        std::fs::write(dir.join(format!("{name}.wasm")), EMPTY_WASM).unwrap();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn deleting_a_file_that_only_shares_the_name_does_not_unregister_the_policy() {
        let dir = tempfile::tempdir().expect("tempdir");
        let engine = test_engine();
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), dir.path()).expect("watcher");

        std::fs::write(dir.path().join("p.wasm"), EMPTY_WASM).unwrap();
        wait_until("p registered", || engine._has_policy("p"));
        std::fs::write(dir.path().join("p.sig"), b"x").unwrap();
        std::fs::write(dir.path().join("p.txt"), b"x").unwrap();
        std::fs::write(dir.path().join("p.wasm.sig"), b"x").unwrap();
        std::fs::remove_file(dir.path().join("p.sig")).unwrap();
        std::fs::remove_file(dir.path().join("p.txt")).unwrap();
        std::fs::remove_file(dir.path().join("p.wasm.sig")).unwrap();
        // Positive control: events are handled in order, so once it is seen the removals were handled.
        std::fs::write(dir.path().join("control.wasm"), EMPTY_WASM).unwrap();
        wait_until("control registered", || engine._has_policy("control"));
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(
            engine._has_policy("p"),
            "removing a non-policy file must not unregister p"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn deleting_or_breaking_a_signature_unloads_the_policy_unless_it_is_the_last() {
        let dir = tempfile::tempdir().expect("tempdir");
        let sk = ed25519_dalek::SigningKey::from_bytes(&[9u8; 32]);
        let engine = signed_engine(&sk);
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), dir.path()).expect("watcher");
        let refusals = || {
            engine
                .kept_last_refusals
                .load(std::sync::atomic::Ordering::SeqCst)
        };

        for name in ["p", "q", "r"] {
            write_signed(dir.path(), &sk, name);
            wait_until("registered", || engine._has_policy(name));
        }

        // The signature is removed: p no longer verifies and is unloaded; the others stay.
        std::fs::remove_file(dir.path().join("p.wasm.sig")).unwrap();
        wait_until("p unloaded", || !engine._has_policy("p"));
        assert!(engine._has_policy("q") && engine._has_policy("r"));
        assert!(
            dir.path().join("p.wasm").exists(),
            "the policy file is not touched"
        );

        // The signature is changed to an invalid value: q is unloaded.
        std::fs::write(dir.path().join("q.wasm.sig"), "AAAA").unwrap();
        wait_until("q unloaded", || !engine._has_policy("q"));
        assert!(engine._has_policy("r"));

        // A .wasm.pqs event (no PQ key configured, so it changes nothing for r) keeps r loaded.
        std::fs::write(dir.path().join("r.wasm.pqs"), b"x").unwrap();
        // r is the last one: breaking its signature keeps it and says why.
        std::fs::remove_file(dir.path().join("r.wasm.sig")).unwrap();
        wait_until("removal for the last policy refused", || refusals() >= 1);
        assert!(engine._has_policy("r"));
        assert_eq!(engine.policy_count(), 1);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_broken_signature_only_logs_without_enforcement() {
        // A file named p.sig or p.wasm.pqs is ignored, and without enforcement a reload failure keeps the policy.
        let dir = tempfile::tempdir().expect("tempdir");
        let engine = test_engine();
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), dir.path()).expect("watcher");
        std::fs::write(dir.path().join("p.wasm"), EMPTY_WASM).unwrap();
        wait_until("p registered", || engine._has_policy("p"));
        std::fs::write(dir.path().join("p.wasm.pqs"), b"x").unwrap();
        std::fs::write(dir.path().join("p.wasm.sig"), b"x").unwrap();
        std::fs::remove_file(dir.path().join("p.wasm.sig")).unwrap();
        std::fs::write(dir.path().join("control.wasm"), EMPTY_WASM).unwrap();
        wait_until("control registered", || engine._has_policy("control"));
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(engine._has_policy("p"));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn renaming_a_wasm_file_away_unloads_it() {
        let dir = tempfile::tempdir().expect("tempdir");
        let engine = test_engine();
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), dir.path()).expect("watcher");
        std::fs::write(dir.path().join("a.wasm"), EMPTY_WASM).unwrap();
        std::fs::write(dir.path().join("b.wasm"), EMPTY_WASM).unwrap();
        wait_until("both registered", || {
            engine._has_policy("a") && engine._has_policy("b")
        });
        std::fs::rename(dir.path().join("a.wasm"), dir.path().join("a.wasm.bak")).unwrap();
        wait_until("a unloaded", || !engine._has_policy("a"));
        assert!(engine._has_policy("b"));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn renaming_the_last_wasm_file_away_keeps_it_under_enforcement() {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(dir.path().join("only.wasm"), EMPTY_WASM).unwrap();
        let engine = engine_allowing_only(EMPTY_WASM);
        engine.load_all_policies(dir.path()).expect("load");
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), dir.path()).expect("watcher");
        std::fs::rename(
            dir.path().join("only.wasm"),
            dir.path().join("only.wasm.bak"),
        )
        .unwrap();
        wait_until("rename refused", || {
            engine
                .kept_last_refusals
                .load(std::sync::atomic::Ordering::SeqCst)
                >= 1
        });
        assert!(engine._has_policy("only"));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_directory_named_like_a_policy_is_ignored() {
        let dir = tempfile::tempdir().expect("tempdir");
        let engine = test_engine();
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), dir.path()).expect("watcher");
        std::fs::create_dir(dir.path().join("x.wasm")).unwrap();
        std::fs::write(dir.path().join("control.wasm"), EMPTY_WASM).unwrap();
        wait_until("control registered", || engine._has_policy("control"));
        assert!(!engine._has_policy("x"));
        assert_eq!(engine.policy_count(), 1);
    }

    #[test]
    fn classify_uses_the_full_extension() {
        use std::path::Path;
        assert!(matches!(
            classify(Path::new("d/p.wasm")),
            PolicyFile::Policy
        ));
        assert!(matches!(
            classify(Path::new("d/p.wasm.sig")),
            PolicyFile::Signature(p) if p == Path::new("d/p.wasm")
        ));
        assert!(matches!(
            classify(Path::new("d/p.wasm.pqs")),
            PolicyFile::Signature(_)
        ));
        assert!(matches!(classify(Path::new("d/p.sig")), PolicyFile::Other));
        assert!(matches!(classify(Path::new("d/p.txt")), PolicyFile::Other));
        assert!(matches!(classify(Path::new("d/p")), PolicyFile::Other));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn an_invalid_wasm_file_is_not_registered_and_does_not_stop_the_watcher() {
        let dir = tempfile::tempdir().expect("tempdir");
        let engine = test_engine();
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), dir.path()).expect("watcher");

        std::fs::write(dir.path().join("broken.wasm"), b"not wasm").unwrap();
        std::fs::write(dir.path().join("good.wasm"), EMPTY_WASM).unwrap();

        wait_until("good registered", || engine._has_policy("good"));
        assert!(!engine._has_policy("broken"));
        assert_eq!(engine.policy_count(), 1);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn files_without_the_wasm_extension_do_not_trigger_a_reload() {
        let dir = tempfile::tempdir().expect("tempdir");
        let engine = test_engine();
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), dir.path()).expect("watcher");

        // Valid module bytes under other names/extensions must be ignored.
        std::fs::write(dir.path().join("notes.txt"), EMPTY_WASM).unwrap();
        std::fs::write(dir.path().join("policy.wasm.bak"), EMPTY_WASM).unwrap();
        std::fs::write(dir.path().join("noext"), EMPTY_WASM).unwrap();
        // Positive control.
        std::fs::write(dir.path().join("control.wasm"), EMPTY_WASM).unwrap();

        wait_until("control registered", || engine._has_policy("control"));
        assert_eq!(engine.list_policies(), vec!["control".to_string()]);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn events_in_another_directory_do_not_trigger_a_reload() {
        let watched = tempfile::tempdir().expect("tempdir");
        let other = tempfile::tempdir().expect("tempdir");
        let engine = test_engine();
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), watched.path()).expect("watcher");

        std::fs::write(other.path().join("foreign.wasm"), EMPTY_WASM).unwrap();
        // Positive control in the watched directory.
        std::fs::write(watched.path().join("control.wasm"), EMPTY_WASM).unwrap();

        wait_until("control registered", || engine._has_policy("control"));
        assert!(!engine._has_policy("foreign"));
        assert_eq!(engine.policy_count(), 1);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn files_in_subdirectories_are_not_watched() {
        // The watch is NonRecursive: a policy in a nested directory is ignored.
        let dir = tempfile::tempdir().expect("tempdir");
        let nested = dir.path().join("nested");
        std::fs::create_dir(&nested).unwrap();
        let engine = test_engine();
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), dir.path()).expect("watcher");

        std::fs::write(nested.join("deep.wasm"), EMPTY_WASM).unwrap();
        std::fs::write(dir.path().join("control.wasm"), EMPTY_WASM).unwrap();

        wait_until("control registered", || engine._has_policy("control"));
        assert!(!engine._has_policy("deep"));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_file_path_instead_of_a_directory_is_handled() {
        // Watching a regular file is accepted by the OS; the constructor must
        // not panic, and nothing is registered for it.
        let dir = tempfile::tempdir().expect("tempdir");
        let file = dir.path().join("plain.txt");
        std::fs::write(&file, b"x").unwrap();
        let engine = test_engine();
        let _ = PolicyWatcher::new(Arc::clone(&engine), &file);
        assert_eq!(engine.policy_count(), 0);
    }

    fn write_sig(dir: &std::path::Path, sk: &ed25519_dalek::SigningKey, name: &str, data: &[u8]) {
        use ed25519_dalek::Signer;
        let sig = sk.sign(data);
        let b64 =
            base64::Engine::encode(&base64::engine::general_purpose::STANDARD, sig.to_bytes());
        std::fs::write(dir.join(format!("{name}.wasm.sig")), b64).unwrap();
    }

    /// Holds for `ms` milliseconds and fails if `name` is ever not loaded.
    fn assert_stays_loaded(engine: &ZnEngine, name: &str, ms: u64) {
        let end = std::time::Instant::now() + std::time::Duration::from_millis(ms);
        while std::time::Instant::now() < end {
            assert!(engine._has_policy(name), "{name} was unloaded");
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn signature_first_update_keeps_the_loaded_policy_until_the_module_lands() {
        let dir = tempfile::tempdir().expect("tempdir");
        let sk = ed25519_dalek::SigningKey::from_bytes(&[9u8; 32]);
        let engine = signed_engine(&sk);
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), dir.path()).expect("watcher");
        for name in ["p", "q"] {
            write_signed(dir.path(), &sk, name);
            wait_until("registered", || engine._has_policy(name));
        }
        let before = engine._get_policy("p").expect("p loaded");

        // New signature first: the old module no longer matches it, but p must stay loaded.
        write_sig(dir.path(), &sk, "p", OTHER_WASM);
        assert_stays_loaded(&engine, "p", 600);
        // Now the matching module lands: it replaces the old one.
        std::fs::write(dir.path().join("p.wasm"), OTHER_WASM).unwrap();
        wait_until("p swapped to the new module", || {
            engine
                ._get_policy("p")
                .is_some_and(|m| !Arc::ptr_eq(&m, &before))
        });
        // The grace period check finds the pair valid and does not unload it.
        assert_stays_loaded(&engine, "p", SIGNATURE_GRACE.as_millis() as u64 + 500);
        assert!(engine._has_policy("q"));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn module_first_update_keeps_the_loaded_policy_until_the_signature_lands() {
        let dir = tempfile::tempdir().expect("tempdir");
        let sk = ed25519_dalek::SigningKey::from_bytes(&[9u8; 32]);
        let engine = signed_engine(&sk);
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), dir.path()).expect("watcher");
        for name in ["p", "q"] {
            write_signed(dir.path(), &sk, name);
            wait_until("registered", || engine._has_policy(name));
        }
        let before = engine._get_policy("p").expect("p loaded");

        // New module first: it does not verify against the old signature, the old policy stays.
        std::fs::write(dir.path().join("p.wasm"), OTHER_WASM).unwrap();
        assert_stays_loaded(&engine, "p", 600);
        assert!(Arc::ptr_eq(&engine._get_policy("p").unwrap(), &before));
        write_sig(dir.path(), &sk, "p", OTHER_WASM);
        wait_until("p swapped to the new module", || {
            engine
                ._get_policy("p")
                .is_some_and(|m| !Arc::ptr_eq(&m, &before))
        });
        assert!(engine._has_policy("q"));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn replacing_the_policy_folder_keeps_hot_reload_working() {
        let parent = tempfile::tempdir().expect("tempdir");
        let dir = parent.path().join("policies");
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("a.wasm"), EMPTY_WASM).unwrap();
        std::fs::write(dir.join("b.wasm"), EMPTY_WASM).unwrap();
        let engine = test_engine();
        engine.load_all_policies(&dir).expect("load");
        let watcher = PolicyWatcher::new(Arc::clone(&engine), &dir).expect("watcher");

        // Swap the folder by rename: the new one has b and c, not a.
        let fresh = parent.path().join("fresh");
        std::fs::create_dir(&fresh).unwrap();
        std::fs::write(fresh.join("b.wasm"), EMPTY_WASM).unwrap();
        std::fs::write(fresh.join("c.wasm"), EMPTY_WASM).unwrap();
        std::fs::rename(&dir, parent.path().join("policies.old")).unwrap();
        std::fs::rename(&fresh, &dir).unwrap();
        wait_until("c loaded from the new folder", || engine._has_policy("c"));
        wait_until("a revoked by the new folder", || !engine._has_policy("a"));
        assert!(watcher.rearm_count() >= 1);

        // A policy added to the new folder is picked up and one removed is revoked.
        std::fs::write(dir.join("d.wasm"), EMPTY_WASM).unwrap();
        wait_until("d added", || engine._has_policy("d"));
        std::fs::remove_file(dir.join("b.wasm")).unwrap();
        wait_until("b revoked", || !engine._has_policy("b"));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn removing_and_recreating_the_policy_folder_keeps_hot_reload_working() {
        let parent = tempfile::tempdir().expect("tempdir");
        let dir = parent.path().join("policies");
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("a.wasm"), EMPTY_WASM).unwrap();
        let engine = test_engine();
        engine.load_all_policies(&dir).expect("load");
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), &dir).expect("watcher");

        std::fs::remove_dir_all(&dir).unwrap();
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("e.wasm"), EMPTY_WASM).unwrap();
        wait_until("e loaded", || engine._has_policy("e"));
        std::fs::write(dir.join("f.wasm"), EMPTY_WASM).unwrap();
        wait_until("f loaded", || engine._has_policy("f"));
        std::fs::remove_file(dir.join("f.wasm")).unwrap();
        wait_until("f revoked", || !engine._has_policy("f"));
    }

    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn repointing_a_policy_folder_symlink_keeps_hot_reload_working() {
        let parent = tempfile::tempdir().expect("tempdir");
        let one = parent.path().join("one");
        let two = parent.path().join("two");
        std::fs::create_dir(&one).unwrap();
        std::fs::create_dir(&two).unwrap();
        std::fs::write(one.join("a.wasm"), EMPTY_WASM).unwrap();
        std::fs::write(two.join("b.wasm"), EMPTY_WASM).unwrap();
        let link = parent.path().join("current");
        std::os::unix::fs::symlink(&one, &link).unwrap();
        let engine = test_engine();
        engine.load_all_policies(&link).expect("load");
        let _watcher = PolicyWatcher::new(Arc::clone(&engine), &link).expect("watcher");

        let tmp = parent.path().join("current.tmp");
        std::os::unix::fs::symlink(&two, &tmp).unwrap();
        std::fs::rename(&tmp, &link).unwrap();
        wait_until("b loaded after the symlink moved", || {
            engine._has_policy("b")
        });
        wait_until("a revoked", || !engine._has_policy("a"));
        std::fs::write(two.join("c.wasm"), EMPTY_WASM).unwrap();
        wait_until("c loaded", || engine._has_policy("c"));
    }

    // ----- start path coverage ----------------------------------------------------------------

    #[test]
    fn the_parent_of_a_relative_path_is_the_current_folder_and_a_root_has_none() {
        assert_eq!(parent_of(Path::new("policies")), Some(PathBuf::from(".")));
        assert_eq!(parent_of(Path::new("a/b")), Some(PathBuf::from("a")));
        assert_eq!(parent_of(Path::new("/")), None);
    }

    #[tokio::test]
    async fn a_new_watcher_has_counted_no_errors_and_no_rearms() {
        let dir = tempfile::tempdir().expect("tempdir");
        let watcher = PolicyWatcher::new(test_engine(), dir.path()).expect("watcher");
        assert_eq!(watcher.error_count(), 0);
        assert_eq!(watcher.rearm_count(), 0);
    }

    #[test]
    fn rearming_on_a_missing_folder_waits_and_keeps_every_policy() {
        let dir = tempfile::tempdir().expect("tempdir");
        let engine = engine_with_three_policies(dir.path());
        let missing = dir.path().join("gone");
        let notify_watcher =
            notify::RecommendedWatcher::new(|_: notify::Result<Event>| {}, Config::default())
                .expect("watcher");
        let watcher = Mutex::new(notify_watcher);
        let rearms = AtomicU64::new(0);
        rearm(&watcher, &engine, &missing, &rearms);
        assert_eq!(rearms.load(Ordering::SeqCst), 0, "nothing was armed again");
        assert_eq!(engine.policy_count(), 3);
    }

    #[test]
    fn the_recheck_after_the_grace_leaves_policies_alone_when_the_file_is_gone() {
        let dir = tempfile::tempdir().expect("tempdir");
        let engine = engine_with_three_policies(dir.path());
        recheck_after_grace(&engine, &dir.path().join("never-existed.wasm"));
        assert_eq!(engine.policy_count(), 3);
    }

    #[test]
    fn the_recheck_after_the_grace_keeps_a_policy_that_verifies() {
        let dir = tempfile::tempdir().expect("tempdir");
        let engine = engine_with_three_policies(dir.path());
        recheck_after_grace(&engine, &dir.path().join("a.wasm"));
        assert!(engine._has_policy("a"));
        assert_eq!(engine.policy_count(), 3);
    }
}
