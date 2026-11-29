//! The launcher as a real subprocess: the answer of each agent when the hook is refused, and the environment the
//! hook program gets when it is started. Values are made up (example paths only).
//!
//! The test binary is dynamically linked, unlike the release build, so the variables that make the glibc loader itself
//! print and exit (LD_TRACE_LOADED_OBJECTS, LD_DEBUG=help) are covered by the unit tests, not here.

use std::io::Write;
use std::process::{Command, Output, Stdio};

const LAUNCHER: &str = env!("CARGO_BIN_EXE_zn-hook-launcher");

fn run(args: &[&str], env: &[(&str, &str)], stdin: &str) -> Output {
    let mut child = Command::new(LAUNCHER)
        .args(args)
        .env_clear()
        .envs(env.iter().copied())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("launcher starts");
    child.stdin.take().unwrap().write_all(stdin.as_bytes()).ok();
    child.wait_with_output().expect("launcher ends")
}

fn text(b: &[u8]) -> String {
    String::from_utf8_lossy(b).into_owned()
}

const PATH: (&str, &str) = ("PATH", "/usr/bin:/bin");

#[test]
fn a_loader_variable_blocks_claude_code_and_zcode_with_exit_2_and_the_reason_on_stderr() {
    for agent in ["claude-code", "zcode"] {
        let out = run(
            &[agent, "PreToolUse", "/bin/cat"],
            &[PATH, ("DYLD_INSERT_LIBRARIES", "/example/x.dylib")],
            "{}",
        );
        assert_eq!(out.status.code(), Some(2), "{agent}");
        assert!(out.stdout.is_empty(), "{agent}: the hook must not have run");
        assert!(
            text(&out.stderr).contains("a loader variable"),
            "{agent}: {}",
            text(&out.stderr)
        );
    }
}

#[test]
fn a_loader_variable_gives_antigravity_a_deny_on_stdout_with_exit_0() {
    let out = run(
        &["antigravity", "PreToolUse", "/bin/cat"],
        &[PATH, ("DYLD_IMAGE_SUFFIX", "_x")],
        "{}",
    );
    assert_eq!(out.status.code(), Some(0));
    let o = text(&out.stdout);
    assert!(o.starts_with("{\"decision\":\"deny\",\"reason\":\""), "{o}");
    assert!(out.stderr.is_empty());
}

#[test]
fn a_loader_variable_gives_copilot_a_deny_on_stdout_and_exit_2() {
    let out = run(
        &["copilot", "preToolUse", "/bin/cat"],
        &[PATH, ("DYLD_SHARED_REGION", "x")],
        "{}",
    );
    assert_eq!(out.status.code(), Some(2));
    assert!(text(&out.stdout).contains("\"permissionDecision\":\"deny\""));
    assert!(text(&out.stderr).contains("a loader variable"));
}

#[test]
fn an_event_that_cannot_block_gets_a_warning_and_exit_0() {
    let env = [PATH, ("DYLD_INSERT_LIBRARIES", "/example/x.dylib")];
    let out = run(&["claude-code", "PostToolUse", "/bin/cat"], &env, "{}");
    assert_eq!(out.status.code(), Some(0));
    assert!(text(&out.stdout).starts_with("{\"systemMessage\":\"zn is NOT protecting this session"));
    let out = run(&["copilot", "postToolUse", "/bin/cat"], &env, "{}");
    assert_eq!(out.status.code(), Some(0));
    assert!(text(&out.stderr).contains("NOT protecting"));
}

#[test]
fn a_missing_or_malformed_event_is_blocked_not_warned() {
    let env = [PATH, ("DYLD_INSERT_LIBRARIES", "/example/x.dylib")];
    assert_eq!(run(&["claude-code"], &env, "").status.code(), Some(2));
    assert_eq!(
        run(&["claude-code", "Pre-Tool Use", "/bin/cat"], &env, "")
            .status
            .code(),
        Some(2)
    );
}

#[test]
fn an_unknown_agent_is_blocked_with_exit_2() {
    let out = run(
        &["some-other-agent", "PreToolUse", "/bin/cat"],
        &[PATH],
        "{}",
    );
    assert_eq!(out.status.code(), Some(2));
    assert!(out.stdout.is_empty());
    assert!(text(&out.stderr).contains("its hook failed"));
}

#[test]
fn a_preload_with_a_value_is_refused_and_an_empty_one_is_not() {
    let out = run(
        &["claude-code", "PreToolUse", "/bin/cat"],
        &[PATH, ("LD_PRELOAD", "/example/missing.so")],
        "{}",
    );
    assert_eq!(out.status.code(), Some(2));
    assert!(out.stdout.is_empty());
    let out = run(
        &["claude-code", "PreToolUse", "/bin/cat"],
        &[PATH, ("LD_PRELOAD", "")],
        "{\"ok\":1}",
    );
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(text(&out.stdout), "{\"ok\":1}");
}

#[test]
fn a_hook_that_cannot_be_started_is_a_crash_block() {
    // Not an absolute path.
    let out = run(&["claude-code", "PreToolUse", "cat"], &[PATH], "{}");
    assert_eq!(out.status.code(), Some(2));
    assert!(text(&out.stderr).contains("its hook failed"));
    // No program at all.
    assert_eq!(
        run(&["claude-code", "PreToolUse"], &[PATH], "")
            .status
            .code(),
        Some(2)
    );
    // An absolute path that does not exist: exec fails, still a block.
    let out = run(
        &["zcode", "PreToolUse", "/example/missing/hook"],
        &[PATH],
        "{}",
    );
    assert_eq!(out.status.code(), Some(2));
    assert!(out.stdout.is_empty());
    assert!(text(&out.stderr).contains("its hook failed"));
    // The same failure on an event that cannot block is only a warning.
    let out = run(
        &["claude-code", "PostToolUse", "/example/missing/hook"],
        &[PATH],
        "{}",
    );
    assert_eq!(out.status.code(), Some(0));
    assert!(text(&out.stdout).contains("its hook failed"));
}

#[test]
fn the_hook_gets_its_arguments_stdin_and_an_environment_without_loader_variables() {
    let env = [
        PATH,
        ("HOME", "/example/home"),
        ("ZN_KEEP_ME", "yes"),
        ("LD_LIBRARY_PATH", "/example/lib"),
        ("ld_show_auxv", "1"),
        ("NODE_OPTIONS", "--require /example/x.js"),
        ("PYTHONPATH", "/example/py"),
        ("BASH_ENV", "/example/env"),
        ("DYLD_LIBRARY_PATH", "/example/lib"),
    ];
    let out = run(&["claude-code", "PreToolUse", "/usr/bin/env"], &env, "");
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    let seen = text(&out.stdout);
    for kept in ["PATH=/usr/bin:/bin", "HOME=/example/home", "ZN_KEEP_ME=yes"] {
        assert!(seen.lines().any(|l| l == kept), "missing {kept} in {seen}");
    }
    for gone in [
        "LD_LIBRARY_PATH",
        "ld_show_auxv",
        "NODE_OPTIONS",
        "PYTHONPATH",
        "BASH_ENV",
        "DYLD_LIBRARY_PATH",
    ] {
        assert!(!seen.contains(gone), "{gone} reached the hook: {seen}");
    }
    // Arguments after the program are passed on, and stdin is the same stream.
    let out = run(
        &[
            "claude-code",
            "PreToolUse",
            "/bin/sh",
            "-c",
            "cat; echo \"$1\"",
            "sh",
            "arg one",
        ],
        &[PATH],
        "{\"in\":true}\n",
    );
    assert_eq!(text(&out.stdout), "{\"in\":true}\narg one\n");
    // The exit code of the hook is the exit code of the launcher.
    let out = run(
        &["claude-code", "PreToolUse", "/bin/sh", "-c", "exit 7"],
        &[PATH],
        "",
    );
    assert_eq!(out.status.code(), Some(7));
}
