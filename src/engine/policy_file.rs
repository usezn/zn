//! Atomic writing of policy files.

use anyhow::{anyhow, Result};
use std::path::Path;

/// Writes a policy file without following symlinks and without exposing a
/// half-written file. A symlink at `path` (even a dangling one) is refused.
/// The bytes go to a new temporary file in the same directory, created
/// exclusively so that nothing already there is followed, and that file is
/// then renamed over `path`; a rename replaces a symlink instead of writing
/// through it. The temporary name does not end in `.wasm`, so the policy
/// watcher ignores it until the rename.
pub fn write_policy_file(path: &Path, data: &[u8]) -> Result<()> {
    use std::io::Write;

    if let Ok(meta) = std::fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err(anyhow!("Policy file {:?} is a symlink", path));
        }
    }
    let dir = path
        .parent()
        .ok_or_else(|| anyhow!("Policy file {:?} has no directory", path))?;
    let file_name = path
        .file_name()
        .ok_or_else(|| anyhow!("Policy file {:?} has no name", path))?;
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = dir.join(format!(
        ".{}.{}.{}.tmp",
        file_name.to_string_lossy(),
        std::process::id(),
        nonce
    ));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|e| anyhow!("Failed to create a temporary policy file: {}", e))?;
    if let Err(e) = file.write_all(data).and_then(|_| file.sync_all()) {
        drop(file);
        let _ = std::fs::remove_file(&tmp);
        return Err(anyhow!("Failed to write policy file: {}", e));
    }
    drop(file);
    if let Err(e) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(anyhow!("Failed to save policy file: {}", e));
    }
    Ok(())
}

#[cfg(all(test, unix))]
mod fail_closed_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn running_as_root() -> bool {
        // SAFETY: geteuid has no preconditions and cannot fail.
        unsafe { libc::geteuid() == 0 }
    }

    fn leftover_temp_files(dir: &Path) -> Vec<String> {
        std::fs::read_dir(dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.ends_with(".tmp"))
            .collect()
    }

    #[test]
    fn a_failed_rename_removes_the_temp_file_and_leaves_the_target_alone() {
        // The rename of a file over a directory fails on every user, root included.
        let tmp = tempfile::tempdir().unwrap();
        let target = tmp.path().join("demo.wasm");
        std::fs::create_dir(&target).unwrap();
        std::fs::write(target.join("keep.txt"), b"keep").unwrap();
        let err = write_policy_file(&target, b"new-policy").expect_err("rename must fail");
        assert!(
            err.to_string().contains("Failed to save policy file"),
            "{err}"
        );
        assert!(leftover_temp_files(tmp.path()).is_empty());
        assert_eq!(std::fs::read(target.join("keep.txt")).unwrap(), b"keep");
    }

    #[test]
    fn a_failed_temp_file_creation_keeps_the_old_policy() {
        if running_as_root() {
            eprintln!("skipped: running as root, which ignores directory permissions");
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let target = tmp.path().join("demo.wasm");
        std::fs::write(&target, b"old-policy").unwrap();
        std::fs::set_permissions(tmp.path(), std::fs::Permissions::from_mode(0o500)).unwrap();
        let result = write_policy_file(&target, b"new-policy");
        std::fs::set_permissions(tmp.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let err = result.expect_err("a read-only directory must refuse the write");
        assert!(err.to_string().contains("temporary policy file"), "{err}");
        assert_eq!(std::fs::read(&target).unwrap(), b"old-policy");
        assert!(leftover_temp_files(tmp.path()).is_empty());
    }

    #[test]
    fn a_missing_directory_is_an_error_and_is_not_created() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("no-such-dir");
        let err = write_policy_file(&dir.join("demo.wasm"), b"x").expect_err("must fail");
        assert!(err.to_string().contains("temporary policy file"), "{err}");
        assert!(!dir.exists());
    }

    #[test]
    fn a_path_without_a_directory_or_a_name_is_refused() {
        let err = write_policy_file(Path::new("/"), b"x").expect_err("root has no parent");
        assert!(err.to_string().contains("has no directory"), "{err}");
        let err = write_policy_file(Path::new(""), b"x").expect_err("empty path");
        assert!(!err.to_string().is_empty());
    }
}
