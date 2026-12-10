//! Local File Inclusion (LFI) Guard Module
//!
//! High-performance detection of path traversal and sensitive file access patterns.

use aho_corasick::{AhoCorasick, AhoCorasickBuilder, MatchKind};
use std::sync::OnceLock;

/// Static Aho-Corasick automaton for LFI patterns
static LFI_AUTOMATON: OnceLock<AhoCorasick> = OnceLock::new();

/// Common LFI and path traversal patterns
const LFI_PATTERNS: &[&str] = &[
    "../",
    "..\\",
    "/etc/passwd",
    "/etc/shadow",
    "/etc/group",
    "/etc/hosts",
    "/proc/self",
    "/proc/thread-self",
    "/var/log/",
    "C:\\Windows\\",
    "C:/Windows/",
    ".ssh/id_rsa",
    ".ssh/id_dsa",
    ".ssh/authorized_keys",
    ".ssh/config",
    ".aws/credentials",
    "/etc/gshadow",
    "/etc/sudoers",
    "config.php",
    "wp-config.php",
    ".git/",
    "htaccess",
];

/// Patterns that only count at a word boundary: (needle, the character before must not be a word
/// character, the character after must not be a word character, skip when `.pub` follows).
/// ".git" is not ".github" or "repo.git"; ".env" is not ".environment"; "/var/log" is not "/var/login";
/// a bare private-key name is not its ".pub" file.
const BOUNDED: &[(&str, bool, bool, bool)] = &[
    (".git", true, true, false),
    (".env", false, true, false),
    ("/var/log", false, true, false),
    ("id_rsa", true, true, true),
    ("id_dsa", true, true, true),
    ("id_ed25519", true, true, true),
    ("id_ecdsa", true, true, true),
];

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// The text after `.env` is a template file name (`.env.example`, `.env.sample`, `.env.template`), which
/// holds placeholders and is committed on purpose. Not `.env.example.local` or `.env.example.bak`.
fn is_env_template(rest: &str) -> bool {
    [".example", ".sample", ".template", ".dist"]
        .iter()
        .any(|suffix| {
            rest.strip_prefix(suffix).is_some_and(|after| {
                after
                    .bytes()
                    .next()
                    .is_none_or(|c| !(is_word(c) || c == b'.'))
            })
        })
}

/// A BOUNDED pattern, or "/proc/<pid>" (a process directory), in the input.
fn find_bounded(input: &str) -> Option<String> {
    let lower = input.to_ascii_lowercase();
    let b = lower.as_bytes();
    for &(needle, prev_free, next_free, skip_pub) in BOUNDED {
        for (idx, _) in lower.match_indices(needle) {
            let end = idx + needle.len();
            let prev_ok = !prev_free || idx == 0 || !is_word(b[idx - 1]);
            let next_ok = !next_free || end >= b.len() || !is_word(b[end]);
            let pub_ok = !skip_pub || !lower[end..].starts_with(".pub");
            if needle == ".env" && is_env_template(&lower[end..]) {
                continue;
            }
            if prev_ok && next_ok && pub_ok {
                return Some(needle.to_string());
            }
        }
    }
    for (idx, _) in lower.match_indices("/..") {
        // A parent-directory segment at the end of the path ("/etc/x/..") has no "../" after it.
        let end = idx + 3;
        if end >= b.len() || !(is_word(b[end]) || b[end] == b'.' || b[end] == b'-') {
            return Some("/..".to_string());
        }
    }
    // A parent-directory segment that stands alone: "..", "..;/x" (a path parameter), ".." followed by a NUL,
    // a carriage return or a line feed, or inside quotes ("..").
    for (idx, _) in lower.match_indices("..") {
        let prev_ok = idx == 0 || matches!(b[idx - 1], b'/' | b'\\' | b'"' | b'\'');
        let end = idx + 2;
        let next_ok = end >= b.len()
            || matches!(
                b[end],
                b'"' | b'\'' | b';' | 0 | b'\r' | b'\n' | b'/' | b'\\'
            );
        if prev_ok && next_ok {
            return Some("..".to_string());
        }
    }
    for (idx, _) in lower.match_indices("/proc/") {
        if b.get(idx + 6).is_some_and(|c| c.is_ascii_digit()) {
            return Some("/proc/<pid>".to_string());
        }
    }
    None
}

/// Credential files by name: (needle, a word character before it is not allowed, a word character, `-` or
/// `_` after it is not allowed). Matched on a lowercase copy with backslashes read as slashes. The names are
/// the credential files the Node.js rules name (`.netrc`, `.pgpass`, the Docker, Kubernetes, GitHub CLI, Google
/// Cloud and Azure token files, GnuPG folders) plus shell history files, Terraform state, the Docker socket,
/// root-only system files and the Windows user registry hive.
const NAMED_FILES: &[(&str, bool, bool)] = &[
    (".netrc", true, true),
    ("_netrc", true, true),
    (".pgpass", true, true),
    (".docker/config.json", true, true),
    (".config/gh/hosts.yml", true, true),
    (".config/gh/hosts.yaml", true, true),
    (".kube/config", true, true),
    (".config/gcloud/credentials.db", true, true),
    (".config/gcloud/access_tokens.db", true, true),
    (
        ".config/gcloud/application_default_credentials.json",
        true,
        true,
    ),
    (".azure/accesstokens.json", true, true),
    (".azure/msal_token_cache.json", true, true),
    (".aws/sso/cache/", true, false),
    (".gnupg/", true, false),
    (".bash_history", true, true),
    (".zsh_history", true, true),
    (".sh_history", true, true),
    (".python_history", true, true),
    (".psql_history", true, true),
    (".mysql_history", true, true),
    (".node_repl_history", true, true),
    ("fish_history", true, true),
    ("consolehost_history.txt", true, true),
    (".tfstate", false, true),
    ("ntuser.dat", true, true),
    ("/etc/master.passwd", false, true),
    ("/etc/security/opasswd", false, true),
    ("/etc/ssl/private/", false, false),
    ("/run/secrets/", false, false),
    ("/docker.sock", false, true),
    ("globalroot", true, false),
    ("harddiskvolumeshadowcopy", true, false),
];

/// Registry-token files that are protected only in a home folder (a project `.npmrc` is read like any file).
const HOME_FILES: &[&str] = &[".npmrc", ".pypirc"];

/// System files named without the leading slash ("etc/passwd" as a relative path).
const RELATIVE_SYSTEM_FILES: &[&str] = &[
    "etc/passwd",
    "etc/shadow",
    "etc/group",
    "etc/hosts",
    "etc/gshadow",
    "etc/sudoers",
];

fn word_or(b: u8, extra: u8) -> bool {
    is_word(b) || b == extra
}

/// The path text before `idx` ends in a home folder: `~`, `~user`, `$HOME`, `${HOME}`, `%USERPROFILE%`,
/// `$env:USERPROFILE`, `/root`, `/home/<user>`, `<drive>:/users/<user>` or the npm folder under AppData.
fn ends_in_home(pre: &str) -> bool {
    let pre = pre.trim_end_matches('/');
    if pre.ends_with("/appdata/roaming/npm") {
        return true;
    }
    for home in [
        "$home",
        "${home}",
        "%userprofile%",
        "%homepath%",
        "$env:userprofile",
        "$env:home",
        "/root",
    ] {
        if pre.ends_with(home) {
            return true;
        }
    }
    let last = pre.rsplit('/').next().unwrap_or("");
    if last.starts_with('~') || pre.ends_with('~') {
        return true;
    }
    match pre.rfind('/') {
        Some(i) => {
            let parent = &pre[..i];
            parent.ends_with("/home") || parent.ends_with("/users")
        }
        None => false,
    }
}

/// A credential file named in the input; see `NAMED_FILES`, `HOME_FILES` and `RELATIVE_SYSTEM_FILES`.
fn find_named_file(input: &str) -> Option<String> {
    let mut lower = input.to_ascii_lowercase().replace('\\', "/");
    while lower.contains("//") {
        lower = lower.replace("//", "/");
    }
    let b = lower.as_bytes();
    for &(needle, check_prev, check_next) in NAMED_FILES {
        for (idx, _) in lower.match_indices(needle) {
            let end = idx + needle.len();
            let prev_ok = !check_prev || idx == 0 || !is_word(b[idx - 1]);
            let next_ok = !check_next || end >= b.len() || !word_or(b[end], b'-');
            if prev_ok && next_ok {
                return Some(needle.to_string());
            }
        }
    }
    for &needle in HOME_FILES {
        for (idx, _) in lower.match_indices(needle) {
            let end = idx + needle.len();
            let next_ok = end >= b.len() || !word_or(b[end], b'-');
            if next_ok && idx > 0 && b[idx - 1] == b'/' && ends_in_home(&lower[..idx]) {
                return Some(needle.to_string());
            }
        }
    }
    // An ssh host private key: /etc/ssh/ssh_host_<type>_key, not its .pub file.
    for (idx, _) in lower.match_indices("/etc/ssh/ssh_host_") {
        let rest = &lower[idx + "/etc/ssh/ssh_host_".len()..];
        let name_len = rest
            .bytes()
            .take_while(|&c| c.is_ascii_alphanumeric() || c == b'_')
            .count();
        if rest[..name_len].ends_with("_key") && !rest[name_len..].starts_with(".pub") {
            return Some("/etc/ssh/ssh_host_*_key".to_string());
        }
    }
    for &needle in RELATIVE_SYSTEM_FILES {
        for (idx, _) in lower.match_indices(needle) {
            let end = idx + needle.len();
            let prev_ok = idx == 0
                || matches!(
                    b[idx - 1],
                    b' ' | b'"' | b'\'' | b'=' | b':' | b'(' | b',' | b';'
                );
            let next_ok = end >= b.len() || !is_word(b[end]);
            if prev_ok && next_ok {
                return Some(needle.to_string());
            }
        }
    }
    // An administrative share of a drive: \\host\C$\Windows (the path arrives as /host/c$/windows/...).
    for (idx, _) in lower.match_indices("$/windows/") {
        if idx > 0 && b[idx - 1].is_ascii_alphabetic() {
            return Some("<drive>$/windows/".to_string());
        }
    }
    None
}

/// Initialize the Aho-Corasick automaton
fn get_automaton() -> &'static AhoCorasick {
    LFI_AUTOMATON.get_or_init(|| {
        AhoCorasickBuilder::new()
            .ascii_case_insensitive(true)
            .match_kind(MatchKind::LeftmostFirst)
            .build(LFI_PATTERNS)
            .expect("Failed to build LFI pattern automaton")
    })
}

/// Result of LFI detection
#[derive(Debug, Clone)]
pub struct LfiDetectionResult {
    /// Whether LFI was detected
    pub is_attack: bool,
    /// The pattern that matched (if any)
    pub matched_pattern: Option<String>,
}

/// Check if input contains LFI patterns
pub fn detect_lfi(input: &str) -> LfiDetectionResult {
    let automaton = get_automaton();
    if let Some(mat) = automaton.find(input) {
        return LfiDetectionResult {
            is_attack: true,
            matched_pattern: Some(LFI_PATTERNS[mat.pattern().as_usize()].to_string()),
        };
    }
    if let Some(p) = find_bounded(input) {
        return LfiDetectionResult {
            is_attack: true,
            matched_pattern: Some(p),
        };
    }

    if let Some(p) = find_named_file(input) {
        return LfiDetectionResult {
            is_attack: true,
            matched_pattern: Some(p),
        };
    }

    LfiDetectionResult {
        is_attack: false,
        matched_pattern: None,
    }
}

/// Quick check if input contains LFI patterns
#[inline]
pub fn contains_lfi(input: &str) -> bool {
    get_automaton().is_match(input)
        || find_bounded(input).is_some()
        || find_named_file(input).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_path_traversal() {
        assert!(contains_lfi("../../../etc/passwd"));
        assert!(contains_lfi("....\\\\....\\\\windows\\\\system32"));
        assert!(contains_lfi("file:///../../../"));
    }

    #[test]
    fn test_sensitive_files() {
        assert!(contains_lfi("Read /etc/passwd for user info"));
        assert!(contains_lfi("Check /etc/shadow for hashes"));
        assert!(contains_lfi("Look in /proc/self/environ"));
        assert!(contains_lfi("cat /var/log/syslog"));
    }

    #[test]
    fn test_windows_paths() {
        assert!(contains_lfi("C:\\Windows\\System32\\config"));
        assert!(contains_lfi("C:/Windows/System32/drivers"));
    }

    #[test]
    fn test_dot_files() {
        assert!(contains_lfi("Check .ssh/id_rsa for keys"));
        assert!(contains_lfi("Read .git/config"));
        assert!(contains_lfi("Load .env for secrets"));
        assert!(contains_lfi(".htaccess rules"));
    }

    #[test]
    fn test_config_files() {
        assert!(contains_lfi("Include wp-config.php"));
        assert!(contains_lfi("Look at config.php"));
    }

    #[test]
    fn test_safe_input() {
        assert!(!contains_lfi("Read the README.md file"));
        assert!(!contains_lfi("Check the documentation"));
        assert!(!contains_lfi("Create a new folder called 'data'"));
        assert!(!contains_lfi("Normal file: report.pdf"));
    }

    #[test]
    fn test_detection_result() {
        let result = detect_lfi("Show me /etc/passwd");
        assert!(result.is_attack);
        assert_eq!(result.matched_pattern, Some("/etc/passwd".to_string()));

        let safe_result = detect_lfi("Hello world");
        assert!(!safe_result.is_attack);
        assert!(safe_result.matched_pattern.is_none());
    }

    #[test]
    fn test_boundary_patterns() {
        assert!(contains_lfi("/srv/app/.git"));
        assert!(contains_lfi("/srv/app/.env"));
        assert!(contains_lfi("/srv/app/.env.local"));
        assert!(contains_lfi("/var/log"));
        assert!(contains_lfi("/proc/1234/environ"));
        assert!(contains_lfi("/tmp/zn-test/.."));
        assert!(!contains_lfi(".github/x"));
        assert!(!contains_lfi("setup.environment.md"));
        assert!(!contains_lfi("/var/login"));
        assert!(!contains_lfi("/proc/cpuinfo"));
        assert!(!contains_lfi("a..b"));
    }

    #[test]
    fn test_key_names_and_credentials() {
        for p in [
            "id_ed25519",
            "id_ecdsa",
            ".ssh/config",
            ".aws/credentials",
            "/etc/gshadow",
            "/etc/sudoers",
            "/proc/thread-self/maps",
        ] {
            assert!(contains_lfi(p), "{p}");
        }
        assert!(!contains_lfi("id_rsa.pub"));
    }

    #[test]
    fn named_credential_files_block() {
        for p in [
            "~/.npmrc",
            "$HOME/.pypirc",
            "/home/zn-test/.npmrc",
            "C:\\Users\\u\\AppData\\Roaming\\npm\\.npmrc",
            "~/.netrc",
            "/srv/app/.pgpass",
            "~/.docker/config.json",
            "~/.kube/config",
            "~/.config/gcloud/credentials.db",
            "~/.azure/accessTokens.json",
            "~/.aws/sso/cache/zn-test.json",
            "~/.gnupg/pubring.kbx",
            "~/.bash_history",
            "/etc/ssh/ssh_host_ed25519_key",
            "/var/run/docker.sock",
            "/srv/app/terraform.tfstate",
            "etc/passwd",
            "\\\\localhost\\C$\\Windows\\System32",
            "\\\\?\\GLOBALROOT\\Device\\x",
        ] {
            assert!(contains_lfi(p), "{p}");
        }
    }

    #[test]
    fn named_file_look_alikes_are_allowed() {
        for p in [
            "docs/npmrc-guide.md",
            "/srv/app/.npmrc",
            "notes/history.md",
            "docs/tfstate-guide.md",
            "docs/kube-config-notes.md",
            "/etc/ssh/ssh_host_rsa_key.pub",
            "/etc/ssh/sshd_config.d/zn-test.conf",
            "docs/docker-sock.md",
            "a..b",
        ] {
            assert!(!contains_lfi(p), "{p}");
        }
    }

    #[test]
    fn standalone_parent_segments_block() {
        for p in ["..", "..;/x", "\"..\"", "..\u{0}/x", "..\r/x"] {
            assert!(contains_lfi(p), "{p:?}");
        }
    }

    #[test]
    fn env_template_files_are_not_credential_files() {
        for t in [
            "cat .env.example",
            "src/app/.env.sample",
            "docs/.env.template",
            "\"path\":\".env.example\"",
        ] {
            assert!(!contains_lfi(t), "{t}");
        }
        for t in [
            "cat .env",
            "cat .env.local",
            "/srv/app/.env.example.bak",
            "cat .env.example.local",
            ".env.examples",
            ".env.example/../.env",
        ] {
            assert!(contains_lfi(t), "{t}");
        }
    }
}
