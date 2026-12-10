//! `zn start` must bind its listen address before it writes anything to disk,
//! and must refuse a bad `ZN_PORT` the same way it refuses a bad on/off value.
//! Scratch folders and made-up values only.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

fn workdir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("zn-{}-{}", name, std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn zn(dir: &Path, args: &[&str], envs: &[(&str, &str)]) -> (Option<i32>, String) {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_zn"));
    cmd.args(args)
        .current_dir(dir)
        .env("HOME", dir)
        .env("USERPROFILE", dir)
        .env("ZN_FAST_BOOT", "1")
        .env("RUST_BACKTRACE", "0")
        .env_remove("ZN_PORT")
        .env_remove("ZN_ENV")
        .stdin(Stdio::null());
    for (k, v) in envs {
        cmd.env(k, v);
    }
    let out = cmd.output().expect("run zn");
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    (out.status.code(), text)
}

/// Names in the scratch folder, ignoring the fake HOME's own files.
fn leftovers(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn a_port_that_is_taken_leaves_no_files_behind() {
    let dir = workdir("bind-first-busy");
    let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = taken.local_addr().unwrap().port().to_string();
    let before = leftovers(&dir);

    let (code, text) = zn(&dir, &["start", "--port", &port], &[]);
    let after = leftovers(&dir);
    let _ = std::fs::remove_dir_all(&dir);

    assert_eq!(code, Some(1), "{text}");
    assert!(text.contains("is already in use"), "{text}");
    assert_eq!(before, after, "a failed start left files behind: {after:?}");
}

#[test]
fn an_address_that_is_not_ours_leaves_no_files_behind() {
    let dir = workdir("bind-first-address");
    let config = r#"{"server": {"bind_address": "192.0.2.1", "port": 39871}}"#;
    std::fs::write(dir.join("zn.json"), config).unwrap();
    let before = leftovers(&dir);

    let (code, text) = zn(&dir, &["start"], &[]);
    let after = leftovers(&dir);
    let _ = std::fs::remove_dir_all(&dir);

    assert_eq!(code, Some(1), "{text}");
    assert!(text.contains("cannot listen on"), "{text}");
    assert_eq!(before, after, "a failed start left files behind: {after:?}");
}

#[test]
fn a_bad_port_and_a_bad_on_off_value_both_stop_zn_with_one_line() {
    let dir = workdir("bad-env-same-rule");
    let before = leftovers(&dir);

    let (port_code, port_text) = zn(&dir, &["start"], &[("ZN_PORT", "eighty")]);
    let (flag_code, flag_text) = zn(&dir, &["start"], &[("ZN_NEURAL_BLOCKING", "maybe")]);
    let after = leftovers(&dir);
    let _ = std::fs::remove_dir_all(&dir);

    assert_eq!(port_code, Some(1), "{port_text}");
    assert_eq!(flag_code, Some(1), "{flag_text}");
    assert!(port_text.contains("ZN_PORT=\"eighty\"") && port_text.contains("did not start"));
    assert!(
        flag_text.contains("ZN_NEURAL_BLOCKING=\"maybe\"") && flag_text.contains("did not start")
    );
    assert!(!port_text.contains("panicked") && !flag_text.contains("panicked"));
    assert_eq!(
        before, after,
        "a refused start left files behind: {after:?}"
    );
}

#[test]
fn a_file_where_the_vector_folder_belongs_is_named_plainly() {
    let dir = workdir("wrong-kind-vectors");
    std::fs::create_dir_all(dir.join("data")).unwrap();
    std::fs::write(dir.join("data").join("vectors"), "x").unwrap();
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
        .to_string();

    let (code, text) = zn(&dir, &["start", "--port", &port], &[]);
    let _ = std::fs::remove_dir_all(&dir);

    assert_eq!(code, Some(1), "{text}");
    assert!(
        text.contains("it is a file, but zn needs a folder there"),
        "{text}"
    );
    assert!(!text.contains("permissions"), "{text}");
}

#[test]
fn a_folder_where_the_model_registry_belongs_is_named_plainly() {
    let dir = workdir("wrong-kind-models");
    std::fs::create_dir_all(dir.join("data").join("models.db")).unwrap();
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
        .to_string();

    let (code, text) = zn(&dir, &["start", "--port", &port], &[]);
    let _ = std::fs::remove_dir_all(&dir);

    assert_eq!(code, Some(1), "{text}");
    assert!(
        text.contains("it is a folder, but zn needs a file there"),
        "{text}"
    );
    assert!(!text.contains("permissions"), "{text}");
}
