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

/// Patterns that only count at a word boundary: (needle, the character before must not be a word
/// character, the character after must not be a word character, skip when `.pub` follows).
/// ".git" is not ".github" or "repo.git"; ".env" is not ".environment"; "/var/log" is not "/var/login";
/// a bare private-key name is not its ".pub" file.
const BOUNDED: &[(&str, bool, bool, bool)] = &[
    (".git", true, true, false),
    (".env", false, true, false),
    ("/var/log", false, true, false),
    (".npmrc", true, true, false),
    (".netrc", true, true, false),
    ("id_rsa", true, true, true),
    ("id_dsa", true, true, true),
    ("id_ed25519", true, true, true),
    ("id_ecdsa", true, true, true),
];

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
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
    for (idx, _) in lower.match_indices("/proc/") {
        if b.get(idx + 6).is_some_and(|c| c.is_ascii_digit()) {
            return Some("/proc/<pid>".to_string());
        }
    }
    if has_zn_folder(b) {
        return Some(".zn".to_string());
    }
    None
}

/// The zn state folder as a whole name: ".zn" that is not glued to a name before it ("my.zn") or after it
/// (".znrc", ".zn-notes.md", ".zn.bak"). Any file under it, or the folder itself, is zn's own state (config,
/// vault, keys, logs), so the Node hook refuses all of it, not only the vault file.
fn has_zn_folder(b: &[u8]) -> bool {
    let needle = b".zn";
    let mut i = 0;
    while i + needle.len() <= b.len() {
        if &b[i..i + needle.len()] == needle {
            let end = i + needle.len();
            let glued = |c: u8| is_word(c) || c == b'-' || c == b'.';
            let prev_ok = i == 0 || !glued(b[i - 1]);
            let next_ok = end >= b.len() || !glued(b[end]);
            if prev_ok && next_ok {
                return true;
            }
        }
        i += 1;
    }
    false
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

    LfiDetectionResult {
        is_attack: false,
        matched_pattern: None,
    }
}

/// Quick check if input contains LFI patterns
#[inline]
pub fn contains_lfi(input: &str) -> bool {
    get_automaton().is_match(input) || find_bounded(input).is_some()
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
    fn test_whole_zn_state_folder() {
        // Fictitious paths; the guard only looks at the text.
        for p in [
            "/home/user/.zn/config.json",
            "/home/user/.zn/vault.json",
            "/home/user/.zn/keys/signing.key",
            "/home/user/.zn/evidence.jsonl",
            "/home/user/.zn",
            "~/.zn/config.json",
            "~/.zn",
            "'/home/user/.zn/config.json'",
            "\"/home/user/.zn/config.json\"",
            "$HOME/.zn/config.json",
            "${HOME}/.zn/config.json",
            "%USERPROFILE%\\.zn\\config.json",
            "C:\\Users\\user\\.zn\\config.json",
            "C:/Users/user/.zn/config.json",
            "cat ~/.zn/audit.log",
            "/home/user/.zn/audit.log.txt",
            "ls ~/.zn",
            "/HOME/USER/.ZN/CONFIG.JSON",
            ".zn/config.json",
        ] {
            assert!(contains_lfi(p), "{p}");
        }
        // Other names that merely contain the letters.
        for p in [
            ".znrc",
            "~/.znrc",
            "project/.zn-notes.md",
            "my.zn/x",
            "/home/user/my.zn/config.json",
            "docs/foo.zn",
            "/home/user/.zn.bak/x",
            "/home/user/.znx/config.json",
            "the.zn file",
        ] {
            assert!(!contains_lfi(p), "{p}");
        }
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
        ] {
            assert!(!contains_lfi(p), "{p}");
        }
    }
}
