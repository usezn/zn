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
    "htaccess",
];

/// Patterns that only count at a word boundary: (needle, the character before must not be a word
/// character, the character after must not be a word character, skip when `.pub` follows).
/// ".git" is not ".github" or "repo.git"; ".env" is not ".environment"; "/var/log" is not "/var/login";
/// a bare private-key name is not its ".pub" file.
const BOUNDED: &[(&str, bool, bool, bool)] = &[
    (".git", true, true, false),
    (".env", true, true, false),
    ("/var/log", false, true, false),
    ("id_rsa", true, true, true),
    ("id_dsa", true, true, true),
    ("id_ed25519", true, true, true),
    ("id_ecdsa", true, true, true),
];

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// What follows ".env" is a template file name: ".env.example", ".env.local.sample", ".env.template".
fn is_env_template(rest: &str) -> bool {
    let mut r = rest;
    if let Some(tail) = r.strip_prefix('.') {
        // An optional ".<word>" before the template suffix (".env.local.example").
        let seg_end = tail
            .find(|c: char| !c.is_ascii_alphanumeric())
            .unwrap_or(tail.len());
        if seg_end > 0 && tail[seg_end..].starts_with('.') {
            r = &tail[seg_end..];
        }
    }
    for suffix in [".example", ".sample", ".template"] {
        if let Some(after) = r.strip_prefix(suffix) {
            return after.is_empty()
                || after.starts_with(|c: char| {
                    !(c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
                });
        }
    }
    false
}

/// Credential files of other tools, in any folder (the same list the Node rules use), matched with `/` for `\`.
/// A name is read only at the start of a path part, and only when no name character follows it.
const CREDENTIAL_FILES: &[&str] = &[
    ".netrc",
    "_netrc",
    ".git-credentials",
    ".pgpass",
    ".docker/config.json",
    ".config/gh/hosts.yml",
    ".config/gh/hosts.yaml",
    ".kube/config",
    ".config/gcloud/credentials.db",
    ".config/gcloud/access_tokens.db",
    ".config/gcloud/application_default_credentials.json",
    ".azure/accesstokens.json",
    ".azure/msal_token_cache.json",
    ".zcode/v2/provider_config.json",
    ".gnupg",
    "appdata/roaming/gnupg",
];

/// Registry token files: protected only in the home folder (a project `.npmrc` is read like any file).
const HOME_CREDENTIAL_FILES: &[&str] = &[".npmrc", ".pypirc"];

/// The characters that may stand before a path part (start of text, white space, quotes, separators).
fn is_path_start(c: u8) -> bool {
    c.is_ascii_whitespace() || b"\"'`([@,=/\\".contains(&c)
}

/// No name character follows (a longer file name is another file).
fn name_ends(b: &[u8], end: usize) -> bool {
    end >= b.len() || !(b[end].is_ascii_alphanumeric() || matches!(b[end], b'_' | b'.' | b'-'))
}

/// True when `pre` (the text before the slash of `~/.npmrc`) ends in a home folder.
fn ends_in_home(pre: &str) -> bool {
    let b = pre.as_bytes();
    let boundary = |at: usize| at == 0 || is_path_start(b[at - 1]);
    for root in [
        "~",
        "/root",
        "%userprofile%",
        "%homepath%",
        "$env:userprofile",
        "$env:home",
        "$home",
        "${home}",
        "$userprofile",
        "${userprofile}",
    ] {
        if pre.ends_with(root) && boundary(pre.len() - root.len()) {
            return true;
        }
    }
    // /home/<user>
    if let Some(i) = pre.rfind("/home/") {
        let user = &pre[i + 6..];
        if !user.is_empty()
            && !user.contains(|c: char| c.is_whitespace() || c == '/')
            && boundary(i)
        {
            return true;
        }
    }
    // <drive>:/users/<user>
    if let Some(i) = pre.rfind("/users/") {
        let user = &pre[i + 7..];
        if i >= 2
            && b[i - 1] == b':'
            && b[i - 2].is_ascii_alphabetic()
            && !user.is_empty()
            && !user.contains(['/', '"', '\''])
            && boundary(i - 2)
        {
            return true;
        }
    }
    false
}

/// A credential file named in the input.
fn find_credential_file(input: &str) -> Option<String> {
    let lower = input.to_ascii_lowercase().replace('\\', "/");
    let b = lower.as_bytes();
    for needle in CREDENTIAL_FILES {
        for (idx, _) in lower.match_indices(needle) {
            if (idx == 0 || is_path_start(b[idx - 1])) && name_ends(b, idx + needle.len()) {
                return Some((*needle).to_string());
            }
        }
    }
    for needle in HOME_CREDENTIAL_FILES {
        for (idx, _) in lower.match_indices(needle) {
            if idx >= 1
                && b[idx - 1] == b'/'
                && name_ends(b, idx + needle.len())
                && ends_in_home(&lower[..idx - 1])
            {
                return Some((*needle).to_string());
            }
        }
    }
    None
}

/// A BOUNDED pattern, a credential file, or "/proc/<pid>" (a process directory), in the input.
fn find_bounded(input: &str) -> Option<String> {
    if let Some(p) = find_credential_file(input) {
        return Some(p);
    }
    let lower = input.to_ascii_lowercase();
    let b = lower.as_bytes();
    for &(needle, prev_free, next_free, skip_pub) in BOUNDED {
        for (idx, _) in lower.match_indices(needle) {
            let end = idx + needle.len();
            let regex_caret = needle == ".env" && idx > 0 && b[idx - 1] == b'^';
            let prev_ok = !prev_free || idx == 0 || !(is_word(b[idx - 1]) || regex_caret);
            let next_ok = !next_free || end >= b.len() || !is_word(b[end]);
            let pub_ok = !skip_pub || !lower[end..].starts_with(".pub");
            let template = needle == ".env" && is_env_template(&lower[end..]);
            if prev_ok && next_ok && pub_ok && !template {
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
    fn test_credential_files() {
        for p in [
            "~/.netrc",
            "cat $HOME/.netrc",
            "/home/alice/.pgpass",
            "C:\\Users\\alice\\.docker\\config.json",
            "~/.docker/config.json",
            "/home/alice/.kube/config",
            "~/.config/gh/hosts.yml",
            "~/.config/gcloud/credentials.db",
            "~/.config/gcloud/application_default_credentials.json",
            "~/.azure/accessTokens.json",
            "~/.azure/msal_token_cache.json",
            "~/.gnupg/pubring.kbx",
            "/home/alice/.gnupg",
            "/home/alice/.git-credentials",
            "type _netrc",
            "~/.npmrc",
            "/root/.pypirc",
            "$HOME/.npmrc",
            "%USERPROFILE%\\.pypirc",
            "C:\\Users\\alice smith\\.npmrc",
        ] {
            assert!(contains_lfi(p), "{p}");
        }
        for p in [
            "project/.npmrc",
            "cat ./.pypirc",
            "my.netrc",
            "/etc/x.netrc.bak",
            ".netrc-example",
            ".gnupg-notes.md",
            "docs/.kube/config.md",
            "~/.docker/config.json.bak",
            "~/.npmrc.bak",
            "/home/alice/projects/app/.npmrc",
        ] {
            assert!(!contains_lfi(p), "{p}");
        }
    }

    #[test]
    fn test_false_positives_removed() {
        assert!(!contains_lfi("project/.env.example"));
        assert!(!contains_lfi("project/.env.sample"));
        assert!(!contains_lfi("project/.env.local.template"));
        assert!(!contains_lfi("cat .env.example"));
        assert!(!contains_lfi("https://example.com/org/repo.git/info/refs"));
        assert!(!contains_lfi("https://example.com/docs/process.env.md"));
        assert!(!contains_lfi("docs/process.env.md"));
        // the real files stay blocked
        assert!(contains_lfi("project/.env"));
        assert!(contains_lfi("project/.env.local"));
        assert!(contains_lfi("project/.env.production"));
        assert!(contains_lfi("cat .env.example.bak"));
        assert!(contains_lfi("cat .env.examples"));
        assert!(contains_lfi("repo/.git/config"));
        assert!(contains_lfi("cat .git/HEAD"));
        assert!(contains_lfi("/srv/app/.git"));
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
}
