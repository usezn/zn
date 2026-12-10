//! Plain-English wording for start-up problems: what happened, which folder or
//! file, and what to do. The functions only build text, so they are tested
//! without touching the file system.

use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

/// A path for people: relative paths are made absolute and `./` is dropped.
pub fn display_path(path: &Path) -> String {
    let full = if path.is_absolute() {
        path.to_path_buf()
    } else {
        match std::env::current_dir() {
            Ok(cwd) => cwd.join(path),
            Err(_) => path.to_path_buf(),
        }
    };
    let clean: PathBuf = full
        .components()
        .filter(|c| !matches!(c, Component::CurDir))
        .collect();
    clean.display().to_string()
}

/// The text of an error without the operating system code and without the
/// list of paths some libraries append, for example
/// `Permission denied (os error 13)` becomes `Permission denied`.
pub fn plain_text(raw: &str) -> String {
    let cut = raw.split(" about [").next().unwrap_or(raw);
    match cut.rfind(" (os error ") {
        Some(i) => cut[..i].to_string(),
        None => cut.to_string(),
    }
}

/// Short reason for the common kinds of file system error.
pub fn io_reason(kind: ErrorKind) -> Option<&'static str> {
    match kind {
        ErrorKind::PermissionDenied => {
            Some("permission denied, this user is not allowed to write there")
        }
        ErrorKind::NotFound => Some("a folder on the way to it does not exist"),
        ErrorKind::ReadOnlyFilesystem => Some("the disk is read-only"),
        _ => None,
    }
}

/// The first file system error kind found in an error and its causes.
pub fn io_kind(err: &anyhow::Error) -> Option<ErrorKind> {
    err.chain()
        .find_map(|e| e.downcast_ref::<std::io::Error>().map(|io| io.kind()))
}

fn reason_of(err: &anyhow::Error) -> String {
    match io_kind(err).and_then(io_reason) {
        Some(r) => r.to_string(),
        None => plain_text(&format!("{err:#}")),
    }
}

/// What is in the way when a path is the wrong kind: a file where zn needs a
/// folder (the path itself, or a folder on the way to it), or a folder where zn
/// needs a file. Returns the path in the way and what it is.
fn wrong_kind(path: &Path, want_folder: bool) -> Option<(PathBuf, &'static str)> {
    if let Ok(meta) = std::fs::metadata(path) {
        if want_folder && !meta.is_dir() {
            return Some((path.to_path_buf(), "a file"));
        }
        if !want_folder && meta.is_dir() {
            return Some((path.to_path_buf(), "a folder"));
        }
    }
    path.ancestors()
        .skip(1)
        .filter(|a| !a.as_os_str().is_empty())
        .find(|a| std::fs::metadata(a).map(|m| !m.is_dir()).unwrap_or(false))
        .map(|a| (a.to_path_buf(), "a file"))
}

/// The one wording for a path that is the wrong kind, or `None` when it is not.
pub fn wrong_kind_message(path: &Path, want_folder: bool) -> Option<String> {
    let (blocked, is) = wrong_kind(path, want_folder)?;
    let needs = if is == "a file" { "a folder" } else { "a file" };
    Some(format!(
        "zn cannot use {}: it is {is}, but zn needs {needs} there. Rename or move it, or run zn from another folder.",
        display_path(&blocked)
    ))
}

/// The policy folder could not be read or created.
pub fn policy_folder_problem(dir: &str, err: &anyhow::Error) -> String {
    if let Some(m) = wrong_kind_message(Path::new(dir), true) {
        return m;
    }
    format!(
        "zn could not prepare its policy folder {}: {}. zn keeps its security policy files there. Run zn from a folder you own, or set \"engine.policy_dir\" in zn.json to a folder you can write to.",
        display_path(Path::new(dir)),
        reason_of(err)
    )
}

/// The policy folder cannot be watched for changes. `load_err` is the earlier
/// failure to read or create it, if there was one.
pub fn policy_watch_problem(
    dir: &str,
    exists: bool,
    load_err: Option<&anyhow::Error>,
    watch_err: &anyhow::Error,
) -> String {
    let shown = display_path(Path::new(dir));
    if exists {
        format!(
            "zn could not watch its policy folder {shown} for changes: {}. Check that this user can read the folder, or set \"engine.policy_dir\" in zn.json to a different folder.",
            reason_of(watch_err)
        )
    } else {
        let why = match load_err {
            Some(e) => reason_of(e),
            None => "the folder does not exist".to_string(),
        };
        format!(
            "zn cannot start: its policy folder {shown} does not exist and could not be created ({why}). Run zn from a folder you own, or set \"engine.policy_dir\" in zn.json to a folder you can write to."
        )
    }
}

/// The data folder (where zn keeps its private reference key) is not usable.
pub fn data_folder_problem(dir: &Path, err: &std::io::Error) -> String {
    if let Some(m) = wrong_kind_message(dir, true) {
        return m;
    }
    let reason = match io_reason(err.kind()) {
        Some(r) => r.to_string(),
        None => plain_text(&err.to_string()),
    };
    format!(
        "zn cannot write to its data folder {}: {}. zn keeps a private key file (ref.key) there. Run zn from a folder you own, or fix the permissions of that folder.",
        display_path(dir),
        reason
    )
}

fn io_error_reason(err: &std::io::Error) -> String {
    match io_reason(err.kind()) {
        Some(r) => r.to_string(),
        None => plain_text(&err.to_string()),
    }
}

/// A folder where zn keeps its own state cannot be created or used.
pub fn state_folder_problem(dir: &Path, what: &str, err: &std::io::Error) -> String {
    if let Some(m) = wrong_kind_message(dir, true) {
        return m;
    }
    format!(
        "zn cannot create the folder {}, where it keeps {}: {}. Run zn from a folder you own, or fix the permissions of that folder.",
        display_path(dir),
        what,
        io_error_reason(err)
    )
}

/// A file where zn keeps its own state cannot be opened or prepared. `reason`
/// is the message of the database library or the file system.
pub fn state_file_problem(path: &Path, what: &str, reason: &str) -> String {
    if let Some(m) = wrong_kind_message(path, false) {
        return m;
    }
    format!(
        "zn cannot open {} {}: {}. Run zn from a folder you own, fix the permissions of the file and its folder, and check that the disk is not full.",
        what,
        display_path(path),
        plain_text(reason)
    )
}

/// A small private file (a key or token) could not be written. `step` is a
/// verb phrase such as "create the folder for".
pub fn private_file_problem(step: &str, path: &Path, err: &std::io::Error) -> String {
    if let Some(m) = wrong_kind_message(path, step.starts_with("create the folder")) {
        return m;
    }
    format!(
        "zn could not {step} {}: {}. Run zn from a folder you own, fix the permissions of that folder, or keep the database in another folder with --db-path (this file is saved next to it).",
        display_path(path),
        io_error_reason(err)
    )
}

/// A lock inside zn was left broken by a thread that crashed earlier in the same run.
pub fn lock_poisoned(what: &str) -> String {
    format!(
        "zn cannot read {what}: a part of zn crashed earlier in this run and left it locked. Restart zn; if it happens again, report it with the log lines before this message."
    )
}

/// The tenants table cannot be created in the audit database.
pub fn tenants_table_problem(raw: &str) -> String {
    format!(
        "zn cannot prepare the tenants table in its database: {}. Check that the database file (--db-path) is writable and that the disk is not full.",
        plain_text(raw)
    )
}

/// The audit encryption key is missing in production.
pub fn production_needs_key(environment_source: &str) -> String {
    format!(
        "zn did not start: audit log encryption is required in production, and no key is set. zn treats this run as production because {environment_source}. Set ZN_DB_KEY to a key made with `openssl rand -hex 32`, or switch to a test setup by setting ZN_ENV=development."
    )
}

/// The JWT secret is too short.
pub fn jwt_secret_too_short(min: usize, actual: usize) -> String {
    format!(
        "zn did not start: the JWT secret (ZN_JWT_SECRET, or security.jwt_secret in zn.json) has {actual} characters and needs at least {min}. Make a longer one with `openssl rand -hex 32` and set it as ZN_JWT_SECRET."
    )
}

/// The vault key (ZN_DB_KEY, used with a KMS key id) is not 64 hex characters.
pub fn vault_key_problem(not_hex: bool, chars: usize) -> String {
    let what = if not_hex {
        "contains characters that are not 0-9 or a-f".to_string()
    } else {
        format!("is {chars} characters long")
    };
    format!(
        "zn did not start: the encryption key (ZN_DB_KEY) {what}, but a key used with kms.key_id must be exactly 64 characters made of 0-9 and a-f. Make one with `openssl rand -hex 32` and set it as ZN_DB_KEY."
    )
}

/// The encryption key could not be fetched from AWS KMS.
pub fn kms_fetch_problem(raw: &str) -> String {
    format!(
        "zn did not start: it could not fetch the encryption key from AWS KMS ({}). zn refuses to start with a different key. Check the AWS credentials, the region (ZN_KMS_REGION) and that kms.key_id names a key this user can use, or set kms.allow_config_fallback = true to use the key from the settings instead.",
        plain_text(raw)
    )
}

/// The Management API cannot listen on its address, for a reason other than a busy port.
pub fn bind_problem(addr: &str, port: u16, kind: ErrorKind, raw: &str) -> String {
    match kind {
        ErrorKind::PermissionDenied => format!(
            "zn cannot listen on {addr}: this user is not allowed to use port {port} (ports below 1024 need extra rights). Pick a higher port with --port <number>, or set ZN_PORT."
        ),
        ErrorKind::AddrNotAvailable | ErrorKind::InvalidInput => format!(
            "zn cannot listen on {addr}: that address does not belong to this computer. Set server.bind_address in zn.json to 127.0.0.1 (this computer only) or to an address the computer has."
        ),
        _ if raw.contains("lookup address") || raw.contains("name resolution") || raw.contains("not known") => format!(
            "zn cannot listen on {addr}: that is not an address (such as 127.0.0.1) or a computer name that this computer knows. Set server.bind_address in zn.json to 127.0.0.1 (this computer only) or to an address the computer has."
        ),
        _ => format!(
            "zn cannot listen on {addr}: {}. Check server.bind_address in zn.json and --port, then start zn again.",
            plain_text(raw)
        ),
    }
}

/// The OpenTelemetry exporter cannot be set up. The endpoints are the configured
/// endpoint values: the library error can repeat one of them, and a URL may carry
/// a user name and password, so each is replaced by its safe form (scheme and
/// host only) and any other URL left in the text is hidden.
pub fn otlp_problem(raw: &str, endpoints: &[String]) -> String {
    let mut text = plain_text(raw);
    for e in endpoints {
        let base = e.trim_end_matches('/');
        for form in [format!("{base}/v1/traces"), base.to_string(), e.clone()] {
            if !form.is_empty() {
                text = text.replace(&form, &crate::webhooks::redact_url(&form));
            }
        }
    }
    let text = text
        .split(' ')
        .map(|w| {
            if w.contains("://") && !w.contains("<redacted>") {
                "<hidden>"
            } else {
                w
            }
        })
        .collect::<Vec<_>>()
        .join(" ");
    format!(
        "zn did not start: the trace exporter could not be set up ({text}). Check ZN_OTLP_ENDPOINT (it must be a URL such as https://otel.example.com:4318), or unset ZN_OTLP_ENDPOINT and the OTEL_EXPORTER_OTLP_* variables to turn trace export off."
    )
}

/// The audit database could not be opened or written. `raw` is the message of
/// the database library and `probe` is what the file system says about the file.
pub fn audit_db_problem(db_path: &str, raw: &str, probe: Option<ErrorKind>) -> String {
    if let Some(m) = wrong_kind_message(Path::new(db_path), false) {
        return m;
    }
    let shown = display_path(Path::new(db_path));
    let parent = Path::new(&shown)
        .parent()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|| shown.clone());
    if raw.contains("readonly database") {
        return format!(
            "zn cannot write to its audit database {shown}: the file is read-only. Make the file writable, or choose another file with --db-path (or \"audit.db_path\" in zn.json)."
        );
    }
    if raw.contains("database is locked") || raw.contains("database table is locked") {
        return format!(
            "zn cannot start: its audit database {shown} is locked by another process. Another zn start or zn process is most likely using this file. Stop that process, or use a different file with --db-path (or \"audit.db_path\" in zn.json)."
        );
    }
    match probe {
        Some(ErrorKind::PermissionDenied) | Some(ErrorKind::ReadOnlyFilesystem) => format!(
            "zn cannot open its audit database {shown}: permission denied. Neither the folder {parent} nor the file can be written by this user. Make them writable, or choose another place with --db-path (or \"audit.db_path\" in zn.json)."
        ),
        Some(ErrorKind::NotFound) => format!(
            "zn cannot create its audit database {shown}: the folder {parent} does not exist. Create the folder, or choose another place with --db-path (or \"audit.db_path\" in zn.json)."
        ),
        _ => format!(
            "zn could not open its audit database {shown}: {}. Choose another place with --db-path (or \"audit.db_path\" in zn.json), and check that no other program has the file open.",
            plain_text(raw)
        ),
    }
}

/// An explicit `--config` file that is not there.
pub fn config_missing(file: &str) -> String {
    format!(
        "the settings file {file} does not exist. Check the path, or create a settings file with: zn init"
    )
}

/// An explicit `--config` file that is not JSON.
pub fn config_not_json(file: &str) -> String {
    format!(
        "the settings file {file} is not a JSON file. zn reads JSON only, so the name must end in .json (for example zn.json). Create one with: zn init"
    )
}

/// A setting in the settings file that zn does not know and ignored.
pub fn unknown_setting(file: &str, setting: &str, suggestion: Option<&str>) -> String {
    match suggestion {
        Some(s) => format!(
            "{file}: unknown setting \"{setting}\" was ignored, did you mean \"{s}\"?"
        ),
        None => format!(
            "{file}: unknown setting \"{setting}\" was ignored. The settings file that `zn init` writes lists every setting zn knows."
        ),
    }
}

/// A misspelt key under `security` or `audit`: zn stops instead of running with a weaker setting.
pub fn unknown_security_setting(file: &str, setting: &str, suggestion: Option<&str>) -> String {
    let hint = match suggestion {
        Some(s) => format!("did you mean \"{s}\"?"),
        None => "the settings file that `zn init` writes lists every setting zn knows.".to_string(),
    };
    format!(
        "{file}: unknown setting \"{setting}\". Settings in the sections that turn protections on (security, audit, engine, kms, neural, fusion, managed_rules, loop_breaker, consensus and guardrails) are not ignored, because a typo would silently weaken them, so zn did not start; {hint}"
    )
}

/// A yes/no environment setting holds something else: zn stops instead of guessing.
pub fn invalid_bool_env(var: &str, value: &str) -> String {
    format!(
        "{var}=\"{value}\" is not a valid on/off value, so zn did not start: a mistyped value could silently leave a security setting off. Use one of 1, 0, true, false, yes, no, on or off (any capitalisation), or leave {var} unset or empty to keep the default."
    )
}

/// `ZN_PORT` is not a port number: zn stops instead of listening on another port.
pub fn invalid_port_env(value: &str) -> String {
    format!(
        "ZN_PORT=\"{value}\" is not a valid port number, so zn did not start: it would listen on a port you did not ask for. Use a whole number from 0 to 65535, or leave ZN_PORT unset or empty to keep the port from the settings (9090 by default)."
    )
}

/// An upstream MCP server whose command is not on the allowed list.
pub fn mcp_command_not_allowed(
    server: &str,
    command: &str,
    allowed: &[&str],
    file: Option<&str>,
) -> String {
    let place = file
        .map(|f| format!(" in {f}"))
        .unwrap_or_else(|| " in your MCP servers file".to_string());
    format!(
        "MCP server \"{server}\" was skipped: \"{command}\" is not an allowed command. zn only starts: {}. Point the server at one of those{place} (for example \"command\": \"npx\").",
        allowed.join(", ")
    )
}

/// An upstream MCP server with neither a command nor a URL.
pub fn mcp_server_incomplete(server: &str, file: Option<&str>) -> String {
    let place = file.map(|f| format!(" in {f}")).unwrap_or_default();
    format!(
        "MCP server \"{server}\" was skipped: it has neither a \"command\" nor a \"url\"{place}."
    )
}

/// The MCP servers file exists but cannot be used.
pub fn mcp_file_unreadable(file: &str, reason: &str) -> String {
    format!(
        "zn could not read the MCP servers file {file}: {reason}. No MCP servers are loaded from it until it is fixed."
    )
}

/// A WebSocket MCP server did not answer.
pub fn mcp_not_reached(server: &str, url: &str, attempts: u32, reason: &str) -> String {
    format!(
        "zn could not reach MCP server \"{server}\" at {url} after {attempts} attempts ({reason}). Check that the server is running and that the url in your MCP servers file is right."
    )
}

/// A stdio MCP server could not be started.
pub fn mcp_not_started(server: &str, command: &str, reason: &str) -> String {
    format!(
        "zn could not start MCP server \"{server}\" (command \"{command}\"): {}. Check that the command is installed and on your PATH.",
        plain_text(reason)
    )
}

/// What `zn start` does with the upstream servers it found.
pub fn mcp_not_forwarded(count: usize) -> String {
    format!(
        "{count} upstream MCP server(s) found in your MCP servers file, but `zn start` does not forward calls to them. It checks each tool call it reads on stdin and writes the checked message to stdout."
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::anyhow;

    fn io(kind: ErrorKind) -> anyhow::Error {
        anyhow::Error::new(std::io::Error::from(kind))
    }

    #[test]
    fn os_codes_and_watcher_paths_are_removed() {
        assert_eq!(
            plain_text("Permission denied (os error 13)"),
            "Permission denied"
        );
        assert_eq!(
            plain_text("No such file or directory (os error 2) about [\"/x/policies_bin\"]"),
            "No such file or directory"
        );
    }

    #[test]
    fn relative_paths_lose_the_dot() {
        let shown = display_path(Path::new("./policies_bin"));
        assert!(
            !shown.contains("/./") && !shown.contains("\\.\\"),
            "{shown}"
        );
        assert!(shown.ends_with("policies_bin"));
    }

    #[test]
    fn policy_folder_message_names_the_folder_and_the_fix() {
        let msg = policy_folder_problem("/srv/zn/policies_bin", &io(ErrorKind::PermissionDenied));
        assert!(msg.contains("/srv/zn/policies_bin"));
        assert!(msg.contains("permission denied"));
        assert!(msg.contains("engine.policy_dir"));
        assert!(!msg.contains("os error"));
    }

    #[test]
    fn missing_folder_is_not_blamed_on_a_missing_file() {
        let load = io(ErrorKind::PermissionDenied);
        let watch =
            anyhow!("No such file or directory (os error 2) about [\"/srv/zn/policies_bin\"]");
        let msg = policy_watch_problem("/srv/zn/policies_bin", false, Some(&load), &watch);
        assert!(msg.contains("could not be created"));
        assert!(msg.contains("permission denied"));
        assert!(!msg.contains("No such file"));
        assert!(!msg.contains("about ["));
    }

    #[test]
    fn watch_failure_on_an_existing_folder_has_no_debug_list() {
        let watch = anyhow!("Too many open files (os error 24) about [\"/srv/zn/policies_bin\"]");
        let msg = policy_watch_problem("/srv/zn/policies_bin", true, None, &watch);
        assert!(msg.contains("Too many open files"));
        assert!(!msg.contains('['));
    }

    #[test]
    fn data_folder_message_says_what_is_kept_there() {
        let e = std::io::Error::from(ErrorKind::PermissionDenied);
        let msg = data_folder_problem(Path::new("/srv/zn/data"), &e);
        assert!(msg.contains("/srv/zn/data"));
        assert!(msg.contains("ref.key"));
        assert!(msg.contains("permission denied"));
    }

    #[test]
    fn audit_database_messages() {
        let ro = audit_db_problem("/d/zn.db", "attempt to write a readonly database", None);
        assert!(ro.contains("/d/zn.db") && ro.contains("read-only") && ro.contains("--db-path"));
        let denied = audit_db_problem(
            "/d/zn.db",
            "unable to open database file",
            Some(ErrorKind::PermissionDenied),
        );
        assert!(denied.contains("permission denied") && denied.contains("/d"));
        let missing = audit_db_problem(
            "/d/zn.db",
            "unable to open database file",
            Some(ErrorKind::NotFound),
        );
        assert!(missing.contains("does not exist"));
        let locked = audit_db_problem("/d/zn.db", "database is locked", None);
        assert!(locked.contains("/d/zn.db"), "{locked}");
        assert!(locked.contains("locked by another process"), "{locked}");
        assert!(locked.contains("zn start"), "{locked}");
        assert!(locked.contains("Stop that process"), "{locked}");
        assert!(locked.contains("--db-path"), "{locked}");
        assert!(!locked.to_lowercase().contains("key"), "{locked}");
    }

    #[test]
    fn a_path_of_the_wrong_kind_has_one_wording_everywhere() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a-file");
        std::fs::write(&file, "x").unwrap();
        let folder = dir.path().join("a-folder");
        std::fs::create_dir(&folder).unwrap();
        let io_err = std::io::Error::from(ErrorKind::AlreadyExists);

        // A file where a folder is needed, and a folder where a file is needed.
        let want_folder = state_folder_problem(&file, "its vector memory", &io_err);
        let under_file = state_file_problem(&file.join("models.db"), "its model registry", "x");
        let want_file = state_file_problem(
            &folder,
            "its model registry",
            "unable to open database file",
        );
        let data = data_folder_problem(&file, &io_err);
        let policy = policy_folder_problem(file.to_str().unwrap(), &anyhow!("x"));
        let key_dir = private_file_problem("create the folder", &file, &io_err);
        let key_file = private_file_problem("create the file", &folder, &io_err);
        let audit = audit_db_problem(
            folder.to_str().unwrap(),
            "unable to open database file",
            None,
        );

        for (msg, name, is, needs) in [
            (&want_folder, "a-file", "a file", "a folder"),
            (&under_file, "a-file", "a file", "a folder"),
            (&want_file, "a-folder", "a folder", "a file"),
            (&data, "a-file", "a file", "a folder"),
            (&policy, "a-file", "a file", "a folder"),
            (&key_dir, "a-file", "a file", "a folder"),
            (&key_file, "a-folder", "a folder", "a file"),
            (&audit, "a-folder", "a folder", "a file"),
        ] {
            assert!(
                msg.contains(&format!("it is {is}, but zn needs {needs} there")),
                "{msg}"
            );
            assert!(
                msg.starts_with("zn cannot use ") && msg.contains(name),
                "{msg}"
            );
            assert!(
                !msg.contains("permissions") && !msg.contains("os error"),
                "{msg}"
            );
        }
        // The same words, not a different sentence per caller.
        assert_eq!(
            want_folder.replace(file.to_str().unwrap(), "P"),
            data.replace(file.to_str().unwrap(), "P")
        );
        // A path that is the right kind keeps the old message.
        let ok = state_folder_problem(&folder, "its vector memory", &io_err);
        assert!(ok.starts_with("zn cannot create the folder"), "{ok}");
    }

    #[test]
    fn settings_file_messages_say_what_to_do() {
        assert!(config_missing("/w/nope.json").contains("does not exist"));
        assert!(config_missing("/w/nope.json").contains("zn init"));
        assert!(config_not_json("/w/zn.toml").contains("not a JSON file"));
        let u = unknown_setting("zn.json", "server.prot", Some("server.port"));
        assert!(u.contains("\"server.prot\" was ignored") && u.contains("\"server.port\""));
        let p = invalid_port_env("abc");
        assert!(p.contains("\"abc\"") && p.contains("did not start") && p.contains("65535"));
    }

    #[test]
    fn mcp_messages_name_the_server_the_command_and_the_list() {
        let m = mcp_command_not_allowed(
            "demo",
            "/x/srv",
            &["node", "npx"],
            Some("/h/mcp_servers.json"),
        );
        assert!(m.contains("\"demo\"") && m.contains("/x/srv") && m.contains("node, npx"));
        assert!(m.contains("/h/mcp_servers.json"));
        assert!(!m.contains('['));
        assert!(mcp_file_unreadable("/h/m.json", "the file ends too early").contains("/h/m.json"));
        assert!(mcp_not_reached("a", "ws://192.0.2.1:1", 5, "refused").contains("ws://192.0.2.1:1"));
        assert!(
            mcp_not_started("a", "node", "No such file or directory (os error 2)")
                .contains("No such file or directory.")
        );
        assert!(mcp_not_forwarded(2).contains("does not forward"));
    }

    #[test]
    fn startup_messages_name_the_cause_and_one_step() {
        let m = production_needs_key("ZN_ENV is \"production\"");
        assert!(
            m.contains("ZN_DB_KEY")
                && m.contains("ZN_ENV is \"production\"")
                && m.contains("openssl rand -hex 32"),
            "{m}"
        );
        let m = jwt_secret_too_short(32, 5);
        assert!(
            m.contains("5 characters") && m.contains("32") && m.contains("ZN_JWT_SECRET"),
            "{m}"
        );
        assert!(vault_key_problem(true, 0).contains("not 0-9 or a-f"));
        let m = vault_key_problem(false, 32);
        assert!(
            m.contains("32 characters long")
                && m.contains("64 characters")
                && m.contains("ZN_DB_KEY"),
            "{m}"
        );
        let m = kms_fetch_problem("service error (os error 5)");
        assert!(m.contains("AWS KMS") && !m.contains("os error"), "{m}");
        let m = bind_problem("0.0.0.0:80", 80, ErrorKind::PermissionDenied, "x");
        assert!(m.contains("below 1024") && m.contains("--port"), "{m}");
        let m = bind_problem("1.2.3.4:80", 80, ErrorKind::AddrNotAvailable, "x");
        assert!(m.contains("server.bind_address"), "{m}");
        let m = bind_problem("a:80", 80, ErrorKind::Other, "boom (os error 99)");
        assert!(m.contains("boom") && !m.contains("os error"), "{m}");
        let m = otlp_problem("bad url", &[]);
        assert!(m.contains("ZN_OTLP_ENDPOINT") && m.contains("unset"), "{m}");
        let url = "http://user:example-password@otlp.example.com:4318".to_string();
        let raw = format!("invalid endpoint '{url}/v1/traces': invalid format");
        let m = otlp_problem(&raw, &[url]);
        assert!(
            !m.contains("example-password") && !m.contains("user:"),
            "{m}"
        );
        let m = otlp_problem("bad 'ht!tp://u:example-password@x y/v1/traces': no", &[]);
        assert!(!m.contains("example-password"), "{m}");
        let m = bind_problem(
            "not-an-address:80",
            80,
            ErrorKind::Other,
            "failed to lookup address information: Temporary failure in name resolution",
        );
        assert!(m.contains("not an address") && !m.contains("lookup"), "{m}");
    }

    #[test]
    fn state_messages_have_absolute_paths_and_a_step() {
        let e = std::io::Error::from(ErrorKind::PermissionDenied);
        let m = state_folder_problem(Path::new("/srv/data/vectors"), "its vector memory", &e);
        assert!(
            m.contains("/srv/data/vectors")
                && m.contains("permission denied")
                && m.contains("Run zn from a folder you own"),
            "{m}"
        );
        let m = state_file_problem(
            Path::new("/srv/data/models.db"),
            "its model registry",
            "unable to open database file (os error 14)",
        );
        assert!(
            m.contains("/srv/data/models.db") && !m.contains("os error"),
            "{m}"
        );
        let m = private_file_problem("create", Path::new("/srv/data/k.txt"), &e);
        assert!(
            m.contains("/srv/data/k.txt")
                && m.contains("--db-path")
                && !m.contains("PermissionDenied"),
            "{m}"
        );
        assert!(lock_poisoned("the tenant list").contains("Restart zn"));
        assert!(tenants_table_problem("disk I/O error").contains("--db-path"));
    }
}
