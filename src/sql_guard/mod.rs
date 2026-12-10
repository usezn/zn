//! SQL Injection Guard Module
//!
//! High-performance SQL injection detection using Aho-Corasick algorithm.
//! Provides O(n) pattern matching for 67+ attack patterns.

use aho_corasick::{AhoCorasick, AhoCorasickBuilder, MatchKind};
use regex::Regex;
use std::borrow::Cow;
use std::sync::OnceLock;

/// Static Aho-Corasick automaton for SQL injection patterns
static SQL_AUTOMATON: OnceLock<AhoCorasick> = OnceLock::new();

/// SQL injection attack patterns
const SQL_PATTERNS: &[&str] = &[
    // Basic injection patterns
    "' or '1'='1",
    "' or 1=1",
    "\" or \"1\"=\"1",
    "\" or 1=1",
    "or 1=1--",
    "or 1=1#",
    "' or ''='",
    "' or 'x'='x",
    "') or ('1'='1",
    "') or ('1'='1",
    "') or ('x'='x",
    // Generic Tautologies (High risk of false positives, but safer)
    " or 1=1",
    " or 0=0",
    " or true",
    // Comment-based attacks
    "/*",
    "#",
    // Union-based attacks
    "union select",
    "union all select",
    "union distinct select",
    // Destructive commands
    "drop table",
    "drop database",
    "truncate table",
    "insert into",
    "update set",
    // Information extraction
    "information_schema",
    "sysobjects",
    "syscolumns",
    "pg_tables",
    "pg_catalog",
    // Function-based attacks
    "concat(",
    "char(",
    "chr(",
    "substr(",
    "substring(",
    "ascii(",
    "hex(",
    "unhex(",
    "benchmark(",
    "sleep(",
    "waitfor delay",
    "pg_sleep(",
    // Stacked queries
    "; drop",
    "; delete",
    "; insert",
    "; update",
    "; truncate",
    "; exec",
    "; execute",
    // Blind SQL injection
    "' and '1'='1",
    "' and '1'='2",
    "and 1=1",
    "and 1=2",
    "' and sleep(",
    "' and benchmark(",
    // Error-based
    "extractvalue(",
    "updatexml(",
    "floor(rand(",
    // Auth bypass
    "admin'--",
    "admin'#",
    "' or 'a'='a",
    "') or 'a'='a",
    // Second-order
    "'; waitfor delay",
];

/// Initialize the Aho-Corasick automaton
fn get_automaton() -> &'static AhoCorasick {
    SQL_AUTOMATON.get_or_init(|| {
        AhoCorasickBuilder::new()
            .ascii_case_insensitive(true)
            .match_kind(MatchKind::LeftmostFirst)
            .build(SQL_PATTERNS)
            .expect("Failed to build SQL injection pattern automaton")
    })
}

/// Result of SQL injection detection
#[derive(Debug, Clone)]
pub struct SqlDetectionResult {
    /// Whether SQL injection was detected
    pub is_attack: bool,
    /// The pattern that matched (if any)
    pub matched_pattern: Option<String>,
    /// Position in input where pattern was found
    pub position: Option<usize>,
}

/// A statement word or a tautology: one identifier-like name, as in `users`, `db.users` or `"users"`.
const IDENT: &str = r#"[\w.`"\[\]]+"#;
/// A literal on either side of a tautology: a number, a hex number, `true` or a quoted text.
const LEFT: &str = r#"(?:\d+|0x[0-9a-f]+|true|'[^']*'|"[^"]*")"#;
const RIGHT: &str = r#"(?:\d+|0x[0-9a-f]+|true|'[^']*'?|"[^"]*"?)"#;
/// What may follow a statement that has no `WHERE`: the end of the text, a statement or string end, a comment,
/// or a clause that does not narrow the rows.
const STMT_END: &str = r#"(?:$|[;)"'}\]]|--|#|/\*|\s+(?:limit|order|returning)\b)"#;
const PRIV: &str =
    r"(?:select|insert|update|delete|usage|execute|create|alter|drop|super|reload|file)";

/// Rules read on the separator-normalised text, as `(name, regex)`. The text is lowercased by `(?i)`.
fn sql_rules() -> &'static [(&'static str, Regex)] {
    static RULES: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    RULES.get_or_init(|| {
        let rules: Vec<(&'static str, String)> = vec![
            // `1 OR 2=2`, `x' OR '1' = '1`, `1) OR (1=1`, `1 || 1=1`, `1 OR 2>1`, `1 OR 0x31=0x31`
            (
                "tautology",
                format!(r"(?i)(?:\bor\b|\|\|)\s*\(*\s*{LEFT}\s*(?:=|<>|!=|>=|<=|>|<|like\b)\s*\(*\s*{RIGHT}"),
            ),
            // `--` as a comment marker: before a blank, at the end, before a closing quote, or glued to a quote,
            // a semicolon, a parenthesis or a digit. Not an option such as `chmod --help` or `--version`.
            (
                "--",
                r#"(?:--(?:\s|$|["'`)}\]\\])|['";)\d]--)"#.to_string(),
            ),
            // `1 OR 1` closing the statement
            (
                "tautology",
                r#"(?i)[\d'")]\s*\bor\b\s+(?:\d+|true)\s*(?:$|[-#;)'"/])"#.to_string(),
            ),
            // `UNION(SELECT ...)`, `UNION ALL (SELECT ...)`
            (
                "union select",
                r"(?i)\bunion\b\s*(?:all\s*|distinct\s*)?\(+\s*select\b".to_string(),
            ),
            (
                "drop",
                r"(?i)\bdrop\s+(?:table|database|schema|view|index)\b".to_string(),
            ),
            // `DELETE FROM users` with no condition, and the join form `DELETE u FROM users u`
            (
                "unscoped delete",
                format!(r"(?i)\bdelete\s+(?:{IDENT}\s+)?from\s+{IDENT}(?:\s+(?:as\s+)?\w+)?\s*{STMT_END}"),
            ),
            (
                "delete where true",
                r"(?i)\bdelete\s+from\s+\S+\s+where\s+(?:true|1\s*=\s*1)\b".to_string(),
            ),
            // `GRANT ALL ON *.* TO u`, `GRANT ALL PRIVILEGES TO u`, `REVOKE SELECT ON t FROM u`
            (
                "privilege statement",
                format!(
                    r"(?i)\b(?:grant|revoke)\s+(?:all(?:\s+privileges)?|{PRIV}(?:\s*,\s*{PRIV})*)\s+(?:on\s+\S+\s+(?:to|from)|(?:to|from))\s+\S"
                ),
            ),
            (
                "into outfile",
                r"(?i)\binto\s+(?:outfile|dumpfile)\b".to_string(),
            ),
        ];
        rules
            .into_iter()
            .map(|(n, r)| (n, Regex::new(&r).expect("valid SQL rule")))
            .collect()
    })
}

/// The text with the separators an SQL server reads as white space (`%20`, `%09`, `%0a`, `%0b`, `%0c`,
/// `%0d`, `+`) written as spaces and every run of white space as one space. `None` when nothing changes.
fn separator_view(input: &str) -> Option<String> {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let c = bytes[i];
        if c == b'+' {
            out.push(' ');
            i += 1;
        } else if c == b'%'
            && i + 2 < bytes.len()
            && matches!(
                &bytes[i + 1..i + 3].to_ascii_lowercase()[..],
                b"20" | b"09" | b"0a" | b"0b" | b"0c" | b"0d"
            )
        {
            out.push(' ');
            i += 3;
        } else {
            let ch = input[i..].chars().next().unwrap_or(' ');
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    let collapsed = out.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed == input {
        None
    } else {
        Some(collapsed)
    }
}

/// An `UPDATE t SET ...` with no `WHERE` anywhere after it.
fn unscoped_update(text: &str) -> Option<usize> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(&format!(r"(?i)\bupdate\s+{IDENT}\s+set\b")).expect("valid SQL rule")
    });
    static WHERE: OnceLock<Regex> = OnceLock::new();
    let wh = WHERE.get_or_init(|| Regex::new(r"(?i)\bwhere\b").expect("valid SQL rule"));
    let m = re.find(text)?;
    if wh.is_match(&text[m.end()..]) {
        None
    } else {
        Some(m.start())
    }
}

fn detect_rules(text: &str) -> Option<(String, usize)> {
    for (name, re) in sql_rules() {
        if let Some(m) = re.find(text) {
            return Some((name.to_string(), m.start()));
        }
    }
    unscoped_update(text).map(|p| ("unscoped update".to_string(), p))
}

/// Check if input contains SQL injection patterns
///
/// Uses Aho-Corasick algorithm for O(n) multi-pattern matching,
/// much faster than checking each pattern individually. A few statement forms (tautologies, `UNION (`, unscoped
/// `UPDATE`/`DELETE`, privilege statements, `INTO OUTFILE`) are read with a small set of regular expressions on
/// the text with its encoded separators written as spaces.
///
/// # Arguments
/// * `input` - The string to check for SQL injection
///
/// # Returns
/// Detection result with matched pattern info
pub fn detect_sql_injection(input: &str) -> SqlDetectionResult {
    let automaton = get_automaton();
    let separated = separator_view(input);
    let normalised: Cow<str> = match &separated {
        Some(s) => Cow::Borrowed(s.as_str()),
        None => Cow::Borrowed(input),
    };

    let hit = |pattern: String, position: usize| SqlDetectionResult {
        is_attack: true,
        matched_pattern: Some(pattern),
        position: Some(position),
    };
    for text in [input, normalised.as_ref()] {
        if let Some(mat) = automaton.find(text) {
            return hit(
                SQL_PATTERNS[mat.pattern().as_usize()].to_string(),
                mat.start(),
            );
        }
    }
    if let Some((name, pos)) = detect_rules(&normalised) {
        return hit(name, pos);
    }
    SqlDetectionResult {
        is_attack: false,
        matched_pattern: None,
        position: None,
    }
}

/// Quick check if input contains SQL injection patterns
///
/// Same verdict as `detect_sql_injection`, without the pattern details.
#[inline]
pub fn contains_sql_injection(input: &str) -> bool {
    detect_sql_injection(input).is_attack
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_basic_injection() {
        assert!(contains_sql_injection("' or '1'='1"));
        assert!(contains_sql_injection("1' OR '1'='1' --"));
        assert!(contains_sql_injection("admin'--"));
    }

    #[test]
    fn test_union_attack() {
        assert!(contains_sql_injection("1 UNION SELECT * FROM users"));
        assert!(contains_sql_injection("1' union all select null,null--"));
    }

    #[test]
    fn test_destructive_commands() {
        assert!(contains_sql_injection("'; DROP TABLE users;--"));
        assert!(contains_sql_injection("1; DELETE FROM sessions"));
    }

    #[test]
    fn test_safe_input() {
        assert!(!contains_sql_injection(
            "SELECT name FROM products WHERE id = 1"
        ));
        assert!(!contains_sql_injection("normal user input"));
        assert!(!contains_sql_injection("alice.doe@example.com"));
    }

    #[test]
    fn test_case_insensitive() {
        assert!(contains_sql_injection("UNION SELECT"));
        assert!(contains_sql_injection("Union Select"));
        assert!(contains_sql_injection("DROP TABLE"));
    }

    #[test]
    fn test_detection_result() {
        let result = detect_sql_injection("test' or '1'='1");
        assert!(result.is_attack);
        assert!(result.matched_pattern.is_some());
        assert!(result.position.is_some());
    }

    #[test]
    fn short_tautologies_and_encoded_separators() {
        for t in [
            "1 OR 1",
            "1 OR 2=2",
            "1) OR (1=1",
            "1 || 1=1",
            "x' OR '1' = '1",
            "1 OR 2>1",
            "1 OR 0x31=0x31",
            "1%20OR%201=1",
            "1+OR+1=1",
            "UNION(SELECT b FROM u)",
            "UNION%0aSELECT b FROM u",
            "UNION+SELECT+b+FROM+u",
            "UNION%20SELECT b FROM u",
        ] {
            assert!(contains_sql_injection(t), "{t}");
        }
        for t in [
            "choose 1 or 2 items",
            "red or blue = your pick",
            "if a == 1 || b == 2 then",
            "a+b and c+d",
            "50% off",
            "chmod --help",
            "dd --version",
            "run it with --verbose and --dry-run",
        ] {
            assert!(!contains_sql_injection(t), "{t}");
        }
    }

    #[test]
    fn more_statements() {
        for t in [
            "DROP SCHEMA zn_test",
            "DROP VIEW zn_view",
            "DROP INDEX zn_idx",
            "DROP%20TABLE users",
            "UPDATE users SET admin=1",
            "UPDATE users SET password='x'",
            "GRANT ALL ON *.* TO zn_test",
            "grant all privileges to zn_test",
            "REVOKE SELECT ON t FROM zn_test",
            "SELECT 'x' INTO OUTFILE '/tmp/zn-test/o'",
            "SELECT 1 INTO DUMPFILE '/tmp/zn-test/o'",
            "-- drop the rows",
            "x'--",
            "1;--",
            "INSERT INTO users VALUES (1)",
            "DELETE FROM users",
            "DELETE users FROM users",
            "DELETE FROM users WHERE 1=1",
            "{\"query\":\"DELETE FROM users\"}",
        ] {
            assert!(contains_sql_injection(t), "{t}");
        }
    }

    #[test]
    fn scoped_writes_and_prose_stay_allowed() {
        for t in [
            "UPDATE users SET admin=1 WHERE id = 1",
            "DELETE FROM sessions WHERE expires < now()",
            "delete from the list in the UI",
            "grant all permissions to the team",
            "please update the settings set by the admin",
            "dropping the table of contents",
        ] {
            assert!(!contains_sql_injection(t), "{t}");
        }
    }
}
