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
    ".kube/config",
    ".docker/config.json",
    ".zn/vault.json",
    "/etc/gshadow",
    "/etc/sudoers",
    "config.php",
    "wp-config.php",
    ".git/",
    "htaccess",
];

/// Patterns with limits on what surrounds them: (needle, the character before must not be a word
/// character, the character after must not be a word character, text that must not follow).
/// ".git" is not ".github" or "repo.git"; "/var/log" is not "/var/login"; a bare private-key name is
/// not its ".pub" file. ".env" counts with any ending (".envrc", ".env_local", ".env2") except
/// ".environment".
const BOUNDED: &[(&str, bool, bool, Option<&str>)] = &[
    (".git", true, true, None),
    (".env", false, false, Some("ironment")),
    ("/var/log", false, true, None),
    (".npmrc", true, true, None),
    (".netrc", true, true, None),
    ("id_rsa", true, true, Some(".pub")),
    ("id_dsa", true, true, Some(".pub")),
    ("id_ed25519", true, true, Some(".pub")),
    ("id_ecdsa", true, true, Some(".pub")),
];

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// A BOUNDED pattern, or "/proc/<pid>" (a process directory), in the input.
fn find_bounded(input: &str) -> Option<String> {
    let lower = input.to_ascii_lowercase();
    let b = lower.as_bytes();
    for &(needle, prev_free, next_free, not_before) in BOUNDED {
        for (idx, _) in lower.match_indices(needle) {
            let end = idx + needle.len();
            let prev_ok = !prev_free || idx == 0 || !is_word(b[idx - 1]);
            let next_ok = !next_free || end >= b.len() || !is_word(b[end]);
            let tail_ok = not_before.is_none_or(|tail| !lower[end..].starts_with(tail));
            if prev_ok && next_ok && tail_ok {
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
    for (idx, _) in lower.match_indices("/proc/") {
        if b.get(idx + 6).is_some_and(|c| c.is_ascii_digit()) {
            return Some("/proc/<pid>".to_string());
        }
    }
    None
}

/// Protected folder with the file names inside it that count when the folder or the file is written in a
/// Windows form: a trailing dot or space on the folder, or an 8.3 short name (`AWS~1`, `CREDEN~1`).
const WINDOWS_NAMED: &[(&str, &[&str])] = &[
    (".aws", &["credentials"]),
    (
        ".ssh",
        &[
            "id_rsa",
            "id_dsa",
            "id_ecdsa",
            "id_ed25519",
            "authorized_keys",
            "config",
        ],
    ),
    (".kube", &["config"]),
    (".docker", &["config.json"]),
    (".zn", &["vault.json"]),
];

fn is_token_break(c: char) -> bool {
    c.is_whitespace() || "\"'`=(),;|&<>".contains(c)
}

/// Whether `tok` (lower case) names `name`: the name itself or an 8.3 short name that can stand for it
/// (`AWS~1` for `.aws`, `CREDEN~1` for `credentials`, `CONFIG~1.JSO` for `config.json`). The long name cannot
/// be read from the text, so a short name matches when its letters are the start of the protected name, the
/// way the Node hook reads it as a pattern. A leading dot is not part of a short name.
fn matches_windows_name(tok: &str, name: &str) -> bool {
    if tok == name {
        return true;
    }
    let Some((prefix, rest)) = tok.split_once('~') else {
        return false;
    };
    let stem_full = name.trim_start_matches('.');
    let (stem, ext) = match stem_full.split_once('.') {
        Some((a, b)) => (a, Some(b)),
        None => (stem_full, None),
    };
    if prefix.is_empty() || prefix.len() > 6 || prefix.contains(['.', ':', '*', '?', '<', '>']) {
        return false;
    }
    let (digits, tok_ext) = match rest.split_once('.') {
        Some((d, e)) => (d, Some(e)),
        None => (rest, None),
    };
    if digits.is_empty() || digits.len() > 6 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let ext_ok = match (tok_ext, ext) {
        (None, _) => true,
        (Some(e), Some(full)) => {
            !e.is_empty() && e.len() <= 3 && !e.contains('.') && full.starts_with(e)
        }
        (Some(_), None) => false,
    };
    ext_ok && stem.starts_with(prefix)
}

/// A protected file reached through Windows name forms that the plain patterns do not see: a trailing dot or
/// space on a folder (`.aws./credentials`, `.aws /credentials`) or an 8.3 short name for the folder or the file
/// (`AWS~1\CREDEN~1`). Windows ignores trailing dots and spaces on every name. Lexical only: nothing is resolved.
fn find_windows_name_form(input: &str) -> Option<String> {
    if !input.contains(['/', '\\']) {
        return None;
    }
    let lower = input.to_ascii_lowercase();
    let segs: Vec<&str> = lower.split(['/', '\\']).collect();
    for pair in segs.windows(2) {
        let dir_tok = pair[0]
            .trim_end_matches(['.', ' '])
            .rsplit(is_token_break)
            .next()
            .unwrap_or("");
        let file_tok = pair[1]
            .split(is_token_break)
            .next()
            .unwrap_or("")
            .trim_end_matches('.');
        if dir_tok.is_empty() || file_tok.is_empty() {
            continue;
        }
        for &(dir, files) in WINDOWS_NAMED {
            if !matches_windows_name(dir_tok, dir) {
                continue;
            }
            for f in files {
                if matches_windows_name(file_tok, f) {
                    return Some(format!("{dir}/{f}"));
                }
            }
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
    if let Some(p) = find_bounded(input).or_else(|| find_windows_name_form(input)) {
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
        || find_windows_name_form(input).is_some()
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
    fn test_env_files_with_glued_names() {
        for p in [
            "/srv/app/.envrc",
            "cat .env_local",
            "/srv/app/.env_production",
            "/srv/app/.env2",
            "/srv/app/.ENVRC",
            "/srv/app/.env-staging",
            "cat notes.environment .envrc",
        ] {
            assert!(contains_lfi(p), "{p}");
            assert!(detect_lfi(p).is_attack, "{p}");
        }
        for p in [
            "setup.environment.md",
            "/srv/app/.environment",
            "x.ENVIRONMENT",
        ] {
            assert!(!contains_lfi(p), "{p}");
        }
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
    fn test_package_cloud_and_vault_credential_files() {
        // Fictitious paths; the guard only looks at the text.
        for p in [
            "~/.npmrc",
            "$HOME/.npmrc",
            "${HOME}/.npmrc",
            "/home/user/.npmrc",
            "cat '/home/user/.npmrc'",
            "~/.netrc",
            "$HOME/.netrc",
            "/home/user/.netrc",
            "~/.kube/config",
            "$HOME/.kube/config",
            "/home/user/.kube/config",
            "~/.docker/config.json",
            "${HOME}/.docker/config.json",
            "/home/user/.docker/config.json",
            "~/.zn/vault.json",
            "$HOME/.zn/vault.json",
            "/home/user/.zn/vault.json",
        ] {
            assert!(contains_lfi(p), "{p}");
            assert!(detect_lfi(p).is_attack, "{p}");
        }
    }

    #[test]
    fn test_credential_file_look_alikes_are_allowed() {
        for p in [
            "my.npmrc.md",
            "docs/npmrc-guide.md",
            "notes/netrc_format.txt",
            "/home/user/.kube/cache/notes.txt",
            "/home/user/.docker/daemon.json",
            "/home/user/.zn/audit.log.txt",
        ] {
            assert!(!contains_lfi(p), "{p}");
        }
    }

    #[test]
    fn test_windows_name_forms_of_protected_files() {
        for p in [
            r"C:\Users\x\.aws.\credentials",
            r"C:\Users\x\.aws \credentials",
            "C:/Users/x/.aws../credentials",
            r"C:\Users\x\.aws\CREDEN~1",
            r"C:\Users\x\AWS~1\credentials",
            r"C:\Users\x\AWS~1\CREDEN~1",
            r"type C:\Users\x\.aws. \credentials",
            r"cat ~/.AWS./Credentials",
            r"C:\Users\x\SSH~1\ID_RSA~1",
            r"C:\Users\x\.ssh.\id_ed25519",
            r"C:\Users\x\.ssh \authorized_keys.",
            r"C:\Users\x\KUBE~1\config",
            r"C:\Users\x\DOCKER~1\CONFIG~1.JSO",
            r"C:\Users\x\.zn.\vault.json",
        ] {
            assert!(contains_lfi(p), "{p}");
            assert!(detect_lfi(p).is_attack, "{p}");
        }
    }

    #[test]
    fn test_windows_name_look_alikes_are_allowed() {
        for p in [
            r"C:\Users\x\.aws.bak\credentials",
            r"C:\Users\x\AWS~1\notes.txt",
            r"C:\Users\x\docs~1\credentials",
            r"C:\Users\x\PROJEC~1\CREDEN~1",
            r"C:\Users\x\.ssh\id_rsa.pub",
            r"C:\Users\x\.aws.\config-notes",
            r"C:\Users\x\KUBE~1\cache",
            "C:/Users/x/v1.2./readme",
            "see item~1 and notes~2 in the list",
            "a/b~1/c",
        ] {
            assert!(!contains_lfi(p), "{p}");
        }
    }
}
