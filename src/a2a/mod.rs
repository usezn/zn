use serde::{Deserialize, Serialize};
use serde_json::Value;
use unicode_normalization::UnicodeNormalization;

/// Protocol Constants
pub const METHOD_SEND: &str = "tasks/send";
pub const METHOD_GET: &str = "tasks/get";
pub const METHOD_LIST: &str = "tasks/list";
pub const METHOD_CANCEL: &str = "tasks/cancel";

/// A2A JSON-RPC Request Params
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct A2AParams {
    /// Target Agent ID or Topic
    pub recipient: String,
    /// The actual task payload
    pub task: Value,
    /// Optional urgency level (low, normal, high, critical)
    pub priority: Option<String>,
    /// Optional correlation ID for threads
    pub thread_id: Option<String>,
}

/// Helper to validate if a string is a known A2A method
pub fn is_a2a_method(method: &str) -> bool {
    matches!(
        method,
        METHOD_SEND | METHOD_GET | METHOD_LIST | METHOD_CANCEL
    )
}

/// Characters that are invisible but not control characters (zero-width, bidi marks, soft hyphen, BOM).
fn is_invisible_format(c: char) -> bool {
    matches!(
        c,
        '\u{00AD}'
            | '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{2069}'
            | '\u{FEFF}'
    )
}

/// Decodes `%XX` escapes once. A `%` that is not followed by two hex digits stays as it is. Bytes that
/// do not form valid UTF-8 are refused.
fn percent_decode_once(s: &str) -> Result<String, String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = std::str::from_utf8(&b[i + 1..i + 3]).ok();
            if let Some(v) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8(out)
        .map_err(|_| "recipient is not valid UTF-8 after percent-decoding".to_string())
}

/// Canonical spelling of an A2A recipient, the one a policy is written against: percent-decoded once,
/// NFKC, blanks trimmed and collapsed to one space, ASCII lowercase, no trailing dots.
/// Err (with the reason) if the recipient holds a control or invisible format character, or is empty
/// once normalised.
pub fn normalise_recipient(raw: &str) -> Result<String, String> {
    let decoded = percent_decode_once(raw)?;
    let folded: String = decoded.nfkc().collect();
    if folded
        .chars()
        .any(|c| c.is_control() || is_invisible_format(c))
    {
        return Err("recipient contains a control or invisible character".to_string());
    }
    let mut out = folded
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase();
    loop {
        let t = out.trim_end_matches('.').trim_end().len();
        if t == out.len() {
            break;
        }
        out.truncate(t);
    }
    if out.is_empty() {
        return Err("recipient is empty after normalisation".to_string());
    }
    Ok(out)
}

/// Resolves the "virtual tool name" for policy checking
///
/// Strategies:
/// - Exact Route: a2a:send:finance-agent
/// - Action Only: a2a:send
/// - Wildcard Recipient: a2a:send:*
///
/// The recipient is normalised (see `normalise_recipient`) so every spelling of one recipient gets the
/// same name; write policies with the canonical (lowercase) name. A recipient that cannot be normalised
/// is refused with Err(reason).
pub fn resolve_policy_context(method: &str, params: &Value) -> Result<String, String> {
    let action = method.trim_start_matches("tasks/");

    // Extract recipient safely
    let recipient = params
        .get("recipient")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty());

    match recipient {
        Some(target) => Ok(format!("a2a:{}:{}", action, normalise_recipient(target)?)),
        None => Ok(format!("a2a:{}", action)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn recognises_all_known_methods() {
        for m in [METHOD_SEND, METHOD_GET, METHOD_LIST, METHOD_CANCEL] {
            assert!(is_a2a_method(m), "{m} should be an A2A method");
        }
    }

    #[test]
    fn rejects_unknown_or_malformed_methods() {
        for m in [
            "",
            "tasks",
            "tasks/",
            "tasks/SEND",
            "tools/call",
            " tasks/send",
        ] {
            assert!(!is_a2a_method(m), "{m:?} should not be an A2A method");
        }
    }

    #[test]
    fn policy_context_with_recipient() {
        let ctx = resolve_policy_context(METHOD_SEND, &json!({"recipient": "finance-agent"}));
        assert_eq!(ctx.as_deref(), Ok("a2a:send:finance-agent"));
    }

    #[test]
    fn policy_context_without_recipient() {
        assert_eq!(
            resolve_policy_context(METHOD_GET, &json!({})).as_deref(),
            Ok("a2a:get")
        );
        assert_eq!(
            resolve_policy_context(METHOD_LIST, &Value::Null).as_deref(),
            Ok("a2a:list")
        );
    }

    #[test]
    fn policy_context_ignores_empty_or_non_string_recipient() {
        assert_eq!(
            resolve_policy_context(METHOD_CANCEL, &json!({"recipient": ""})).as_deref(),
            Ok("a2a:cancel")
        );
        assert_eq!(
            resolve_policy_context(METHOD_SEND, &json!({"recipient": 42})).as_deref(),
            Ok("a2a:send")
        );
    }

    #[test]
    fn policy_context_handles_method_without_prefix() {
        assert_eq!(
            resolve_policy_context("send", &json!({"recipient": "bot"})).as_deref(),
            Ok("a2a:send:bot")
        );
    }

    fn name(recipient: &str) -> Result<String, String> {
        resolve_policy_context(METHOD_SEND, &json!({ "recipient": recipient }))
    }

    #[test]
    fn denied_recipient_keeps_one_name_in_every_spelling() {
        let canonical = "a2a:send:finance-agent";
        for spelling in [
            "finance-agent",
            "Finance-Agent",
            "FINANCE-AGENT",
            "  finance-agent  ",
            "finance-agent.",
            "finance-agent...",
            "finance-agent. .",
            "\u{FF26}\u{FF29}\u{FF2E}ANCE-agent",
            "finance\u{FF0D}agent",
            "finance-agent\u{3000}",
            "\u{00A0}finance-agent\u{2003}",
            "finance-agent\u{FF0E}",
            "finance%2Dagent",
            "Finance%2dAgent%2E",
            "%46inance-agent",
            "%20finance-agent%20",
            "%EF%BC%A6inance-agent",
        ] {
            assert_eq!(name(spelling).as_deref(), Ok(canonical), "{spelling:?}");
        }
    }

    #[test]
    fn blanks_inside_a_recipient_collapse_to_one_space() {
        for spelling in ["team  a", "team \u{00A0} a", "Team%20%20A", "team\u{3000}a"] {
            assert_eq!(
                name(spelling).as_deref(),
                Ok("a2a:send:team a"),
                "{spelling:?}"
            );
        }
    }

    #[test]
    fn percent_is_decoded_only_once() {
        // %2541 -> %41 (not A): the second layer is left alone.
        assert_eq!(name("x%2541").as_deref(), Ok("a2a:send:x%41"));
        // A lone or malformed % stays as it is.
        assert_eq!(name("100%").as_deref(), Ok("a2a:send:100%"));
        assert_eq!(name("a%zzb").as_deref(), Ok("a2a:send:a%zzb"));
    }

    #[test]
    fn benign_recipient_stays_distinct_and_allowed() {
        assert_eq!(
            name("Support-Agent").as_deref(),
            Ok("a2a:send:support-agent")
        );
        assert_ne!(name("support-agent"), name("finance-agent"));
    }

    #[test]
    fn control_and_invisible_characters_are_refused() {
        for bad in [
            "fin\u{0}ance",
            "finance\n",
            "fin\tance",
            "fin%00ance",
            "finance%0A",
            "fin%09ance",
            "fin\u{7F}ance",
            "fin\u{85}ance",
            "fin\u{200B}ance",
            "\u{FEFF}finance",
            "fin\u{202E}ance",
            "fin\u{00AD}ance",
        ] {
            let e = name(bad).expect_err(bad);
            assert!(e.contains("control or invisible"), "{bad:?}: {e}");
        }
    }

    #[test]
    fn recipient_empty_after_normalisation_is_refused() {
        for bad in [
            " ", "   ", ".", "...", " . ", "%20", "%2E", "\u{3000}", "\u{FF0E}",
        ] {
            let e = name(bad).expect_err(bad);
            assert!(e.contains("empty after normalisation"), "{bad:?}: {e}");
        }
    }

    #[test]
    fn invalid_utf8_after_percent_decoding_is_refused() {
        assert!(name("a%FFb").is_err());
        assert!(name("%C3").is_err());
    }

    #[test]
    fn params_roundtrip_with_optional_fields() {
        let params = A2AParams {
            recipient: "agent-a".to_string(),
            task: json!({"op": "ping"}),
            priority: Some("high".to_string()),
            thread_id: None,
        };
        let text = serde_json::to_string(&params).unwrap();
        let back: A2AParams = serde_json::from_str(&text).unwrap();
        assert_eq!(back.recipient, "agent-a");
        assert_eq!(back.task, json!({"op": "ping"}));
        assert_eq!(back.priority.as_deref(), Some("high"));
        assert!(back.thread_id.is_none());
    }

    #[test]
    fn params_deserialize_without_optional_fields() {
        let p: A2AParams = serde_json::from_value(json!({"recipient": "x", "task": {}})).unwrap();
        assert!(p.priority.is_none() && p.thread_id.is_none());
    }

    #[test]
    fn params_require_recipient_and_task() {
        assert!(serde_json::from_value::<A2AParams>(json!({"task": {}})).is_err());
        assert!(serde_json::from_value::<A2AParams>(json!({"recipient": "x"})).is_err());
    }
}
