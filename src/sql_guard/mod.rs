//! SQL Injection Guard Module
//!
//! High-performance SQL injection detection using Aho-Corasick algorithm.
//! Provides O(n) pattern matching for 67+ attack patterns.

use aho_corasick::{AhoCorasick, AhoCorasickBuilder, MatchKind};
use std::sync::OnceLock;

mod canon;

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
    "--",
    "/*",
    "*/",
    "#",
    // Union-based attacks
    "union select",
    "union all select",
    "union distinct select",
    // Destructive commands
    "drop table",
    "drop database",
    "truncate table",
    "delete from",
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

/// Check if input contains SQL injection patterns
///
/// Uses Aho-Corasick algorithm for O(n) multi-pattern matching,
/// much faster than checking each pattern individually.
///
/// # Arguments
/// * `input` - The string to check for SQL injection
///
/// # Returns
/// Detection result with matched pattern info
pub fn detect_sql_injection(input: &str) -> SqlDetectionResult {
    let canon = canon::canonicalise(input);
    let text: &str = &canon.text;

    let fixed = get_automaton().find(text).map(|mat| {
        (
            SQL_PATTERNS[mat.pattern().as_usize()].to_string(),
            mat.start(),
        )
    });
    let tautology = canon::find_tautology(text).map(|at| ("tautology".to_string(), at));
    let first = match (fixed, tautology) {
        (Some(a), Some(b)) => Some(if b.1 < a.1 { b } else { a }),
        (a, b) => a.or(b),
    };
    match first {
        Some((pattern, at)) => SqlDetectionResult {
            is_attack: true,
            matched_pattern: Some(pattern),
            position: Some(canon.original_offset(at)),
        },
        None => SqlDetectionResult {
            is_attack: false,
            matched_pattern: None,
            position: None,
        },
    }
}

/// Quick check if input contains SQL injection patterns
///
/// Faster than `detect_sql_injection` when you don't need pattern details.
#[inline]
pub fn contains_sql_injection(input: &str) -> bool {
    let canon = canon::canonicalise(input);
    get_automaton().is_match(&*canon.text) || canon::find_tautology(&canon.text).is_some()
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
    fn blank_variants_between_words_are_caught() {
        for text in [
            "1 union  select 2",
            "1 union\tselect 2",
            "1 union\nselect 2",
            "1 union\r\n select 2",
            "1+union+select+2",
            "1%20union%20%20select 2",
            "1 UNION%09SELECT 2",
            "1 union%0aselect 2",
            "1 union\u{00A0}select 2",
            "1 union\\nselect 2",
            "x; drop   table t",
            "x;\tdrop\ttable t",
            "drop+table+t",
            "waitfor%20delay 5",
            "union  all  select 1",
        ] {
            assert!(contains_sql_injection(text), "{text:?}");
            assert!(detect_sql_injection(text).is_attack, "{text:?}");
        }
    }

    #[test]
    fn quote_variants_are_caught() {
        for text in [
            "x\u{2019} or \u{2019}1\u{2019}=\u{2019}1",
            "x\u{201C} or \u{201C}k\u{201D}=\u{201D}k",
            "x\u{FF07} or \u{FF07}k\u{FF07}=\u{FF07}k",
            "x\\\" or \\\"1\\\"=\\\"1",
            "x\\\" or \\\"k\\\"=\\\"k\\\"",
            "x' or 'zed'='zed",
            "1 or 7=7",
        ] {
            assert!(contains_sql_injection(text), "{text:?}");
        }
    }

    #[test]
    fn tool_call_arguments_with_escaped_quotes_are_caught() {
        let args = serde_json::json!({"q": "x\" or \"k\"=\"k"}).to_string();
        assert!(args.contains("\\\""));
        assert!(contains_sql_injection(&args));
        let args = serde_json::json!({"q": "1 union\nselect 2"}).to_string();
        assert!(contains_sql_injection(&args));
    }

    #[test]
    fn position_maps_back_through_collapsed_blanks() {
        let input = "ok   1 union   select 2";
        let r = detect_sql_injection(input);
        assert_eq!(r.position, Some(input.find("union").unwrap()));
    }

    #[test]
    fn benign_text_with_blanks_and_quotes_stays_allowed() {
        for text in [
            "Please select   a shipping option",
            "Use the union\tof the two sets",
            "drop  by the store",
            "tea+coffee+milk",
            "Meet at 5%20pm",
            "Choose red or 'blue'",
            "He said \u{201C}yes\u{201D} or \u{201C}no\u{201D}.",
            "Say \\\"hello\\\" or \\\"bye\\\"",
            "Is 7 or 8 greater?",
            "x or y=y",
            "price 5+6 = 11",
        ] {
            assert!(!contains_sql_injection(text), "{text:?}");
        }
    }
}
