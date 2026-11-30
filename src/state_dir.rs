//! Where `zn start` keeps the files it generates.
//!
//! The audit database, the generated API key and WebSocket token, the reference
//! key (`data/`) and the policy folder (`policies_bin/`) used to land in whatever
//! folder the gateway was started from. They now go to a folder of their own under
//! the user's home (`~/.zn/gateway/<project hash>/`), one per project folder, so a
//! first run never litters a source tree.
//!
//! Nothing is moved and nothing is lost: a file or folder that already exists in the
//! project folder keeps being used there. A path set on purpose (`--db-path`,
//! `ZN_DB_PATH`, `audit.db_path`, `engine.policy_dir`) is always honoured. A path
//! counts as set on purpose when it differs from the built-in default text
//! (`zn.db`, `./policies_bin`): to keep the database in the project folder on
//! purpose, write it as `./zn.db`.

use crate::config::ZnConfig;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// Built-in default of `audit.db_path`.
pub const DEFAULT_DB_PATH: &str = "zn.db";
/// Built-in default of `engine.policy_dir`.
pub const DEFAULT_POLICY_DIR: &str = "./policies_bin";

/// Hash of a project folder: names its marker and its state folder.
pub fn project_hash(project_dir: &Path) -> String {
    let canonical = project_dir
        .canonicalize()
        .unwrap_or_else(|_| project_dir.to_path_buf());
    let digest = Sha256::digest(canonical.to_string_lossy().as_bytes());
    hex::encode(&digest[..16])
}

/// `~/.zn/gateway`, or `None` when the home folder is unknown.
pub fn gateway_root() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
    if home.is_empty() {
        return None;
    }
    Some(PathBuf::from(home).join(".zn").join("gateway"))
}

/// Folder for the reference key, the model registry and the vector memory. A `data/`
/// folder in the project that already holds one of them keeps being used; a folder of
/// that name without them belongs to the project, not to zn.
pub fn data_dir_for(project_dir: &Path, state: Option<&Path>) -> PathBuf {
    let legacy = project_dir.join("data");
    let ours = ["ref.key", "models.db", "vectors"]
        .iter()
        .any(|name| legacy.join(name).exists());
    match state {
        Some(state) if !ours => state.join("data"),
        _ => legacy,
    }
}

/// The data folder for the current working folder and the user's home.
pub fn current_data_dir() -> PathBuf {
    let project = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let state = gateway_root().map(|r| r.join(project_hash(&project)));
    data_dir_for(&project, state.as_deref())
}

/// The folders and files the gateway uses once the defaults are resolved.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StateLocations {
    /// The per-project state folder, when at least one default moved into it.
    pub state_dir: Option<PathBuf>,
    /// Folder of the reference key.
    pub data_dir: PathBuf,
}

/// Points the default locations of `config` at the per-project state folder, and
/// returns where the reference key goes. `root` is `~/.zn/gateway` (`None` keeps
/// everything in the project folder, as before).
pub fn resolve(config: &mut ZnConfig, project_dir: &Path, root: Option<&Path>) -> StateLocations {
    let state = root.map(|r| r.join(project_hash(project_dir)));
    let mut used_state = false;

    if let Some(state) = &state {
        if config.audit.db_path == DEFAULT_DB_PATH && !project_dir.join("zn.db").exists() {
            config.audit.db_path = state.join("zn.db").to_string_lossy().into_owned();
            used_state = true;
        }
        if config.engine.policy_dir == DEFAULT_POLICY_DIR
            && !project_dir.join("policies_bin").exists()
        {
            config.engine.policy_dir = state.join("policies_bin").to_string_lossy().into_owned();
            used_state = true;
        }
    }
    let data_dir = data_dir_for(project_dir, state.as_deref());
    if state.as_deref().is_some_and(|s| data_dir.starts_with(s)) {
        used_state = true;
    }
    StateLocations {
        state_dir: if used_state { state } else { None },
        data_dir,
    }
}

/// Removes what a start that fails created, so a failed first run leaves no key
/// file behind. Created before the gateway opens its files; `disarm` once it is
/// listening. Only paths that did not exist before are ever removed.
pub struct FreshStateGuard {
    created: Vec<PathBuf>,
    armed: bool,
}

impl FreshStateGuard {
    /// Remembers which of `candidates` (files or folders) do not exist yet. A folder in
    /// `candidates` that is missing is removed with everything in it.
    pub fn new(candidates: &[PathBuf]) -> Self {
        let created = candidates
            .iter()
            .filter(|p| !p.as_os_str().is_empty() && std::fs::symlink_metadata(p).is_err())
            .cloned()
            .collect();
        Self {
            created,
            armed: true,
        }
    }

    /// The start succeeded: keep everything.
    pub fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for FreshStateGuard {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        for p in &self.created {
            match std::fs::symlink_metadata(p) {
                Ok(m) if m.is_dir() => {
                    let _ = std::fs::remove_dir_all(p);
                }
                Ok(_) => {
                    let _ = std::fs::remove_file(p);
                }
                Err(_) => {}
            }
        }
    }
}

/// Creates `dir` (and its parents), readable only by the current user on Unix.
pub fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> ZnConfig {
        ZnConfig::default()
    }

    #[test]
    fn a_new_project_folder_gets_its_state_in_the_home_folder() {
        let project = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let mut c = cfg();
        let loc = resolve(&mut c, project.path(), Some(root.path()));
        let state = root.path().join(project_hash(project.path()));
        assert_eq!(loc.state_dir.as_deref(), Some(state.as_path()));
        assert_eq!(Path::new(&c.audit.db_path), state.join("zn.db"));
        assert_eq!(Path::new(&c.engine.policy_dir), state.join("policies_bin"));
        assert_eq!(loc.data_dir, state.join("data"));
    }

    #[test]
    fn two_project_folders_get_two_state_folders() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        assert_ne!(project_hash(a.path()), project_hash(b.path()));
    }

    #[test]
    fn existing_files_in_the_project_folder_keep_being_used() {
        let project = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        std::fs::write(project.path().join("zn.db"), b"old").unwrap();
        std::fs::create_dir(project.path().join("policies_bin")).unwrap();
        std::fs::create_dir(project.path().join("data")).unwrap();
        std::fs::write(project.path().join("data").join("ref.key"), [0u8; 32]).unwrap();
        let mut c = cfg();
        let loc = resolve(&mut c, project.path(), Some(root.path()));
        assert_eq!(c.audit.db_path, "zn.db");
        assert_eq!(c.engine.policy_dir, "./policies_bin");
        assert_eq!(loc.data_dir, project.path().join("data"));
        assert_eq!(loc.state_dir, None);
    }

    #[test]
    fn a_data_folder_without_the_reference_key_is_not_ours() {
        let project = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(project.path().join("data")).unwrap();
        let mut c = cfg();
        let loc = resolve(&mut c, project.path(), Some(root.path()));
        assert_ne!(loc.data_dir, project.path().join("data"));
    }

    #[test]
    fn explicit_paths_are_honoured() {
        let project = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let mut c = cfg();
        c.audit.db_path = "/srv/example/audit.db".to_string();
        c.engine.policy_dir = "./my-policies".to_string();
        resolve(&mut c, project.path(), Some(root.path()));
        assert_eq!(c.audit.db_path, "/srv/example/audit.db");
        assert_eq!(c.engine.policy_dir, "./my-policies");
        // `./zn.db` is a choice to stay in the project folder.
        let mut c = cfg();
        c.audit.db_path = "./zn.db".to_string();
        resolve(&mut c, project.path(), Some(root.path()));
        assert_eq!(c.audit.db_path, "./zn.db");
    }

    #[test]
    fn without_a_home_folder_nothing_moves() {
        let project = tempfile::tempdir().unwrap();
        let mut c = cfg();
        let loc = resolve(&mut c, project.path(), None);
        assert_eq!(c.audit.db_path, "zn.db");
        assert_eq!(loc.state_dir, None);
        assert_eq!(loc.data_dir, project.path().join("data"));
    }

    #[test]
    fn a_failed_start_removes_what_it_created_and_nothing_else() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state");
        let old = dir.path().join("keep.txt");
        std::fs::write(&old, b"mine").unwrap();
        let key = state.join("zn-superadmin-key.txt");
        {
            let _guard = FreshStateGuard::new(&[state.clone(), old.clone()]);
            std::fs::create_dir_all(&state).unwrap();
            std::fs::write(&key, b"fake-key").unwrap();
        }
        assert!(!state.exists(), "the folder this start created is gone");
        assert!(old.exists(), "a file that was there before stays");
    }

    #[test]
    fn a_successful_start_keeps_its_files() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state");
        let mut guard = FreshStateGuard::new(std::slice::from_ref(&state));
        std::fs::create_dir_all(&state).unwrap();
        std::fs::write(state.join("zn-superadmin-key.txt"), b"fake-key").unwrap();
        guard.disarm();
        drop(guard);
        assert!(state.join("zn-superadmin-key.txt").exists());
    }
}
