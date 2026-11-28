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
    "/var/log/",
    "C:\\Windows\\",
    "C:/Windows/",
    "C:Windows/",
    "/windows/system32",
    "/windows/syswow64",
    ".ssh/id_",
    ".ssh/authorized_keys",
    ".aws/credentials",
    ".netrc",
    "_netrc",
    ".docker/config.json",
    ".kube/config",
    ".git-credentials",
    ".pgpass",
    ".config/gh/hosts.y",
    ".config/gcloud/credentials.db",
    ".config/gcloud/access_tokens.db",
    ".config/gcloud/application_default_credentials.json",
    ".azure/accesstokens.json",
    ".azure/msal_token_cache.json",
    "config.php",
    "wp-config.php",
    ".env",
    ".git/",
    "htaccess",
    "/etc/sudoers",
    "/etc/master.passwd",
    ".bash_history",
    ".zsh_history",
];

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

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn has_pct_escape(input: &str) -> bool {
    input
        .as_bytes()
        .windows(3)
        .any(|w| w[0] == b'%' && hex_val(w[1]).is_some() && hex_val(w[2]).is_some())
}

/// One round of percent-decoding (`%2e` -> `.`); invalid escapes stay as they are.
fn percent_decode_once(input: &str) -> String {
    let b = input.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex_val(b[i + 1]), hex_val(b[i + 2])) {
                out.push(h * 16 + l);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Windows spells the same folder with these variables; they read as `C:/Windows`.
const WINDOWS_DIR_VARS: &[&str] = &["%systemroot%", "%windir%", "$env:systemroot", "$env:windir"];

/// Replace `needle` (lower case) in `text`, ignoring ASCII case.
fn replace_ci(text: &str, needle: &str, with: &str) -> String {
    let lower = text.to_ascii_lowercase();
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    while let Some(i) = lower[last..].find(needle) {
        out.push_str(&text[last..last + i]);
        out.push_str(with);
        last += i + needle.len();
    }
    out.push_str(&text[last..]);
    out
}

/// Path normalization run before matching, on any text (with or without a
/// backslash): percent-decode (at most 2 rounds), read the Windows folder
/// variables as `C:/Windows`, backslash to `/`, collapse runs of `/`, drop
/// `/./` segments, strip trailing dots and spaces from each segment (Windows
/// ignores them) and cut an alternate data stream suffix (`name::$DATA`).
/// Case is handled by the case-insensitive matcher. Returns None when nothing
/// changes.
fn normalize_path_text(input: &str) -> Option<String> {
    let mut text = input.to_string();
    for _ in 0..2 {
        if !has_pct_escape(&text) {
            break;
        }
        text = percent_decode_once(&text);
    }
    for var in WINDOWS_DIR_VARS {
        text = replace_ci(&text, var, "C:/Windows");
    }
    let unified: String = text
        .chars()
        .map(|c| if c == '\\' { '/' } else { c })
        .collect();
    let mut kept: Vec<&str> = Vec::new();
    for seg in unified.split('/') {
        let seg = match seg.find("::$") {
            Some(i) => &seg[..i],
            None => seg,
        };
        // `..` and `.` keep their dots so the traversal patterns still see them.
        let seg = if seg.chars().all(|c| c == '.') {
            seg
        } else {
            seg.trim_end_matches(['.', ' '])
        };
        if !seg.is_empty() && seg != "." {
            kept.push(seg);
        }
    }
    let mut out = kept.join("/");
    if unified.starts_with('/') {
        out.insert(0, '/');
    }
    if unified.ends_with('/') && !out.ends_with('/') {
        out.push('/');
    }
    if out == input {
        None
    } else {
        Some(out)
    }
}

/// Long names that a Windows 8.3 short name can stand for when its stem is cut
/// to six characters (`WINDOW~1` is `windows`, `AUTHOR~1` is `authorized_keys`).
const LONG_NAMES: &[&str] = &[
    "windows",
    "authorized_keys",
    "credentials",
    ".git-credentials",
    ".bash_history",
    ".zsh_history",
    "wp-config.php",
    "msal_token_cache.json",
    "accesstokens.json",
    "access_tokens.db",
    "application_default_credentials.json",
];

fn is_name_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '_' | '$' | '-' | '~' | '.')
}

/// The long-name spellings a short name token (`SSH~1`, `ENV~1`, `WINDOW~1`,
/// `CONFIG~1.PHP`) can stand for: its stem and extension as shown, with and
/// without the leading dot a short name drops, and any listed long name whose
/// first six characters it carries. Empty when the token is not a short name.
fn short_name_spellings(tok: &str) -> Vec<String> {
    let Some((stem, rest)) = tok.split_once('~') else {
        return Vec::new();
    };
    let (num, ext) = rest.split_once('.').unwrap_or((rest, ""));
    let stem_ok = (1..=6).contains(&stem.len())
        && stem
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '$' | '-'));
    if !stem_ok
        || num.is_empty()
        || !num.bytes().all(|b| b.is_ascii_digit())
        || ext.len() > 3
        || !ext.bytes().all(|b| b.is_ascii_alphanumeric())
    {
        return Vec::new();
    }
    let (stem, ext) = (stem.to_ascii_lowercase(), ext.to_ascii_lowercase());
    let dot_ext = if ext.is_empty() {
        String::new()
    } else {
        format!(".{ext}")
    };
    let mut out = vec![format!("{stem}{dot_ext}"), format!(".{stem}{dot_ext}")];
    if stem.len() == 6 {
        for long in LONG_NAMES {
            let bare = long.trim_start_matches('.');
            let (lstem, lext) = bare.rsplit_once('.').unwrap_or((bare, ""));
            if lstem.len() > 6
                && lstem.starts_with(stem.as_str())
                && lext.starts_with(ext.as_str())
                && (ext.is_empty() == lext.is_empty())
            {
                out.push((*long).to_string());
            }
        }
    }
    out
}

/// Spellings of `text` with its 8.3 short names read as long names (at most 64
/// of them; none when a path has too many short names to try them all).
fn short_name_variants(text: &str) -> Vec<String> {
    if !text.contains('~') {
        return Vec::new();
    }
    // Split into name tokens and the text between them.
    let mut parts: Vec<(String, Vec<String>)> = Vec::new();
    let mut cur = String::new();
    let mut in_tok = false;
    let flush = |cur: &mut String, in_tok: bool, parts: &mut Vec<(String, Vec<String>)>| {
        if cur.is_empty() {
            return;
        }
        let opts = if in_tok {
            short_name_spellings(cur)
        } else {
            Vec::new()
        };
        parts.push((std::mem::take(cur), opts));
    };
    for c in text.chars() {
        let t = is_name_char(c);
        if t != in_tok {
            flush(&mut cur, in_tok, &mut parts);
            in_tok = t;
        }
        cur.push(c);
    }
    flush(&mut cur, in_tok, &mut parts);
    let total = parts
        .iter()
        .map(|(_, o)| o.len().max(1))
        .try_fold(1usize, |n, k| n.checked_mul(k))
        .unwrap_or(usize::MAX);
    if total == 1 || total > 64 {
        return Vec::new();
    }
    let mut out = vec![String::new()];
    for (orig, opts) in &parts {
        let mut next = Vec::with_capacity(out.len() * opts.len().max(1));
        for prefix in &out {
            if opts.is_empty() {
                next.push(format!("{prefix}{orig}"));
            } else {
                for o in opts {
                    next.push(format!("{prefix}{o}"));
                }
            }
        }
        out = next;
    }
    out
}

/// `/proc/<pid>/environ` (any pid or `self`).
fn has_proc_environ(lower: &str) -> bool {
    let mut rest = lower;
    while let Some(i) = rest.find("/proc/") {
        rest = &rest[i + 6..];
        let seg: &str = rest.split('/').next().unwrap_or("");
        let tail = &rest[seg.len()..];
        if (seg == "self" || (!seg.is_empty() && seg.bytes().all(|b| b.is_ascii_digit())))
            && tail.starts_with("/environ")
        {
            return true;
        }
    }
    false
}

/// `/etc/ssh/ssh_host_<type>_key`: private host key (the `.pub` file is public).
fn has_ssh_host_key(lower: &str) -> bool {
    let mut rest = lower;
    while let Some(i) = rest.find("/etc/ssh/ssh_host_") {
        rest = &rest[i + 18..];
        let seg: String = rest
            .chars()
            .take_while(|c| {
                !matches!(
                    c,
                    '/' | '"' | '\'' | ' ' | '\t' | '\n' | '\r' | ';' | '|' | '&'
                )
            })
            .collect();
        if seg.ends_with("_key") {
            return true;
        }
    }
    false
}

/// `.ssh/<name>_key`: a private key named by suffix (the Node policy blocks it too).
fn has_ssh_key_suffix(input: &str) -> bool {
    let lower = input.to_ascii_lowercase();
    let mut rest = lower.as_str();
    while let Some(i) = rest.find(".ssh/") {
        rest = &rest[i + 5..];
        let seg: String = rest
            .chars()
            .take_while(|c| {
                !matches!(
                    c,
                    '/' | '"' | '\'' | ' ' | '\t' | '\n' | '\r' | ';' | '|' | '&'
                )
            })
            .collect();
        if seg.len() > 4 && seg.ends_with("_key") {
            return true;
        }
    }
    false
}

fn first_match(input: &str) -> Option<String> {
    get_automaton()
        .find(input)
        .map(|m| LFI_PATTERNS[m.pattern().as_usize()].to_string())
}

fn extra_checks(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    if has_proc_environ(&lower) {
        return Some("/proc/<pid>/environ".to_string());
    }
    if has_ssh_host_key(&lower) {
        return Some("/etc/ssh/ssh_host_*_key".to_string());
    }
    if has_ssh_key_suffix(&lower) {
        return Some(".ssh/*_key".to_string());
    }
    None
}

/// Check if input contains LFI patterns. The original text is always checked,
/// then its normalized form (see `normalize_path_text`) and, when it names 8.3
/// short names, the long-name spellings they can stand for.
pub fn detect_lfi(input: &str) -> LfiDetectionResult {
    let mut hit = first_match(input).or_else(|| extra_checks(input));
    let norm = normalize_path_text(input);
    if hit.is_none() {
        if let Some(norm) = &norm {
            hit = first_match(norm).or_else(|| extra_checks(norm));
        }
    }
    if hit.is_none() {
        hit = short_name_variants(norm.as_deref().unwrap_or(input))
            .iter()
            .find_map(|v| first_match(v).or_else(|| extra_checks(v)));
    }
    LfiDetectionResult {
        is_attack: hit.is_some(),
        matched_pattern: hit,
    }
}

/// Quick check if input contains LFI patterns
#[inline]
pub fn contains_lfi(input: &str) -> bool {
    detect_lfi(input).is_attack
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
    fn test_credential_files_both_separators() {
        for p in [
            "/home/demo/.aws/credentials",
            "/home/demo/.ssh/id_ed25519",
            "/home/demo/.ssh/id_ecdsa",
            "/home/demo/.ssh/deploy_key",
            "/home/demo/.netrc",
            "/home/demo/.docker/config.json",
            "/home/demo/.kube/config",
            "/home/demo/.git-credentials",
            "/home/demo/.pgpass",
            "/home/demo/.config/gcloud/credentials.db",
            "/home/demo/.azure/accessTokens.json",
        ] {
            assert!(contains_lfi(p), "{p}");
            assert!(contains_lfi(&p.replace('/', "\\")), "{p} backslash");
            assert!(contains_lfi(&p.to_uppercase()), "{p} upper");
        }
        assert!(!contains_lfi("src/main.rs"));
        assert!(!contains_lfi("/home/demo/.ssh/known_hosts"));
    }

    #[test]
    fn test_normalization_bypasses() {
        for p in [
            "/home/demo/./.aws/./credentials",
            "/home/demo//.aws//credentials",
            "/etc//./passwd",
            "/home/demo/.aws./credentials",
            r"C:\Users\demo\.aws \credentials",
            "/etc/pass%77d",
            "%2e%2e%2f%2e%2e%2fsecret",
            "%2fetc%2fpasswd",
            "%252fetc%252fpasswd",
            "/home/demo/.ssh%2fid_rsa",
        ] {
            assert!(contains_lfi(p), "{p}");
        }
    }

    #[test]
    fn test_missing_protected_files() {
        for p in [
            "/proc/1234/environ",
            "/proc/self/environ",
            "/etc/sudoers",
            "/etc/sudoers.d/90-demo",
            "/etc/ssh/ssh_host_ed25519_key",
            "/etc/ssh/ssh_host_rsa_key",
            "/home/demo/.bash_history",
            "/home/demo/.zsh_history",
            "/etc/master.passwd",
            "/proc/42/./environ",
        ] {
            assert!(contains_lfi(p), "{p}");
        }
        assert!(!contains_lfi("/etc/ssh/ssh_host_ed25519_key.pub"));
        assert!(!contains_lfi("/proc/cpuinfo"));
    }

    #[test]
    fn test_benign_normalization() {
        for p in [
            "src/./main.rs",
            "docs/100%25.md",
            "docs/100%.md",
            "https://example.com/a%20b?q=caf%C3%A9",
            "src//lib.rs",
            "notes/end.   ",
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

    // --- Windows spellings. File names only; nothing is read or run. ---
    // The gap_* tests are spellings Windows resolves to a protected target; the path normalisation catches them.

    #[test]
    fn windows_spellings_that_keep_the_pattern_are_caught() {
        for s in [
            "C:\\WINDOWS\\System32\\config",
            "\\\\?\\C:\\Windows\\System32",
            "\\\\.\\C:\\Windows\\System32",
            "c:/windows/system32/drivers",
            "type .env::$DATA",
            "type .env.",
            "type .ENV",
            "type C:\\Users\\alice\\proj\\.env",
            "..\\..\\x",
        ] {
            assert!(contains_lfi(s), "{s}");
        }
    }

    #[test]
    fn device_names_and_plain_files_are_not_caught() {
        for s in [
            "type NUL",
            "type CON",
            "copy x COM1",
            "type notes.txt",
            "C:\\Users\\alice\\proj\\build",
        ] {
            assert!(!contains_lfi(s), "{s}");
        }
    }

    #[test]
    fn gap_wr1_backslash_separator_in_dot_folders() {
        for s in [
            "type C:\\Users\\alice\\.ssh\\id_rsa",
            "type .ssh\\authorized_keys",
            "type .ssh\\id_dsa",
            "type C:\\Users\\alice\\proj\\.git\\config",
        ] {
            assert!(contains_lfi(s), "{s}");
        }
    }

    #[test]
    fn gap_wr2_separator_and_trailing_dot_forms_of_the_windows_folder() {
        for s in [
            "dir C:\\\\Windows\\System32",
            "dir C:/\\Windows/System32",
            "dir C:\\Windows.\\System32",
            "dir \"C:\\Windows \\System32\"",
            "dir C:\\.\\Windows\\System32",
            "dir C:\\Windows::$INDEX_ALLOCATION\\System32",
        ] {
            assert!(contains_lfi(s), "{s}");
        }
    }

    #[test]
    fn gap_wr3_short_names() {
        for s in [
            "type C:\\Users\\alice\\proj\\ENV~1",
            "dir C:\\WINDOW~1\\System32",
            "type SSH~1\\id_rsa",
        ] {
            assert!(contains_lfi(s), "{s}");
        }
    }

    #[test]
    fn gap_wr4_drive_less_share_and_variable_forms() {
        for s in [
            "dir \\Windows\\System32",
            "dir \\\\localhost\\C$\\Windows\\System32",
            "dir \\\\?\\UNC\\localhost\\C$\\Windows\\System32",
            "dir %SystemRoot%\\System32",
            "dir C:Windows\\System32",
        ] {
            assert!(contains_lfi(s), "{s}");
        }
    }

    #[test]
    fn short_name_forms_that_are_not_protected_stay_allowed() {
        for s in [
            "type C:\\Users\\alice\\proj\\README~1.TXT",
            "dir C:\\PROGRA~1\\tool",
            "type SSHD~1.TXT",
            "echo a~1 b~2",
            "dir C:\\Users\\alice\\proj\\build~1",
        ] {
            assert!(!contains_lfi(s), "{s}");
        }
    }

    #[test]
    fn short_name_of_a_cut_long_name_is_caught() {
        for s in [
            "type SSH~1\\AUTHOR~1",
            "type C:\\Users\\alice\\.aws\\CREDEN~1",
            "type C:\\Users\\alice\\WP-CON~1.PHP",
        ] {
            assert!(contains_lfi(s), "{s}");
        }
    }
}
