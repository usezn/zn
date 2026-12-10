//! Plain one-line errors for `zn init`, `zn analyze` and `zn mcp` run in the wrong way.

use std::path::PathBuf;
use std::process::{Command, Stdio};

fn workdir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("zn-{}-{}", name, std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn zn(dir: &PathBuf, args: &[&str], stdin: Stdio) -> (i32, String) {
    let out = Command::new(env!("CARGO_BIN_EXE_zn"))
        .args(args)
        .current_dir(dir)
        .env("ZN_FAST_BOOT", "1")
        .stdin(stdin)
        .output()
        .expect("run zn");
    let text =
        String::from_utf8_lossy(&out.stderr).into_owned() + &String::from_utf8_lossy(&out.stdout);
    (out.status.code().unwrap_or(-1), text)
}

fn assert_plain(text: &str) {
    for raw in [
        "os error",
        "Utf8Error",
        "FromUtf8Error",
        "invalid utf-8 sequence",
        "Os {",
    ] {
        assert!(!text.contains(raw), "raw error text {raw:?} in: {text}");
    }
}

#[test]
fn analyze_with_a_folder_on_stdin_is_plain() {
    let dir = workdir("plain-folder");
    let folder = std::fs::File::open(&dir).expect("open folder");
    let (code, text) = zn(&dir, &["analyze"], Stdio::from(folder));
    assert_ne!(code, 0, "{text}");
    assert!(text.contains("standard input is a folder"), "{text}");
    assert!(text.contains("Pass the text as an argument"), "{text}");
    assert_plain(&text);
}

#[test]
fn analyze_with_invalid_utf8_on_stdin_is_plain() {
    let dir = workdir("plain-utf8");
    std::fs::write(dir.join("bad.bin"), [0xffu8, 0xfe]).unwrap();
    let file = std::fs::File::open(dir.join("bad.bin")).unwrap();
    let (code, text) = zn(&dir, &["analyze"], Stdio::from(file));
    assert_ne!(code, 0, "{text}");
    assert!(text.contains("not valid UTF-8 text"), "{text}");
    assert_plain(&text);
}

#[cfg(unix)]
#[test]
fn init_in_a_read_only_folder_is_plain() {
    use std::os::unix::fs::PermissionsExt;
    let dir = workdir("plain-readonly");
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();
    // Root ignores the mode, so there is nothing to test.
    if std::fs::write(dir.join("probe"), b"x").is_ok() {
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        return;
    }
    let (code, text) = zn(&dir, &["init"], Stdio::null());
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert_ne!(code, 0, "{text}");
    assert!(text.contains("zn init could not write"), "{text}");
    assert!(text.contains("permission denied"), "{text}");
    assert_plain(&text);
}

#[test]
fn init_does_not_overwrite_an_existing_file() {
    let dir = workdir("plain-init-exists");
    std::fs::write(dir.join("zn.json"), "{\"mine\": true}").unwrap();
    let (code, text) = zn(&dir, &["init"], Stdio::null());
    assert_ne!(code, 0, "{text}");
    assert!(text.contains("already exists"), "{text}");
    assert!(!text.contains("Initialized"), "{text}");
    assert_eq!(
        std::fs::read_to_string(dir.join("zn.json")).unwrap(),
        "{\"mine\": true}"
    );
}

#[test]
fn init_writes_a_new_file_when_none_exists() {
    let dir = workdir("plain-init-new");
    let (code, text) = zn(&dir, &["init"], Stdio::null());
    assert_eq!(code, 0, "{text}");
    assert!(text.contains("Initialized zn.json"), "{text}");
    assert!(dir.join("zn.json").is_file());
}

#[test]
fn mcp_closed_before_initialize_says_it_needs_a_client() {
    let dir = workdir("plain-mcp");
    let (code, text) = zn(&dir, &["mcp"], Stdio::null());
    assert_ne!(code, 0, "{text}");
    assert!(
        text.contains("meant to be started by an MCP client"),
        "{text}"
    );
    assert!(text.contains("docs/rust-core.md"), "{text}");
}
