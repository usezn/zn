//! PII Scrubber Module
//!
//! Provides real-time scrubbing of Personally Identifiable Information (PII)
//! and sensitive data from JSON-RPC streams before logging and processing.
//!
//! ## Supported Patterns
//! - Email addresses → `[EMAIL_REDACTED]`
//! - API keys, secrets, passwords, tokens → `[SECRET_REDACTED]`
//! - AWS access key ids (`AKIA`, `ASIA`, `ABIA` or `ACCA` + 16 capitals/digits) → `[SECRET_REDACTED]`
//! - GitHub tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`) and Stripe secret keys (`sk_`/`rk_` + `live`/`test`/`prod`) → `[SECRET_REDACTED]`
//! - Provider keys cut in two by a line break, an escaped line break, a quote join, a tab, a
//!   Unicode space or a zero-width character (see `split_keys`) → `[SECRET_REDACTED]`
//! - Credit card numbers (known network prefix and length, Luhn checksum) → `[CARD_REDACTED]`
//! - Social Security Numbers (US, valid area/group/serial) → `[SSN_REDACTED]`
//! - Phone numbers (E.164 `+<digits>`, or formatted NANP numbers) → `[PHONE_REDACTED]`
//!
//! Card, SSN and phone candidates must stand on their own (not be part of a
//! longer number or word) and pass the same checks as the Node.js scrubber,
//! so IDs, timestamps and other long digit runs are left alone.
//!
//! ## Performance
//! Regex patterns are compiled once and cached using `OnceLock` for optimal performance.

use regex::Regex;
use std::sync::OnceLock;

mod split_keys;

/// Writer for the gateway's own log lines: redacts each line with
/// `Scrubber::redact_for_log` and writes it to stderr.
#[derive(Clone, Copy, Default)]
pub struct RedactingStderr;

/// One redacting writer over any sink (stderr in production).
pub struct RedactingWriter<W: std::io::Write>(pub W);

impl<W: std::io::Write> std::io::Write for RedactingWriter<W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let text = String::from_utf8_lossy(buf);
        self.0
            .write_all(Scrubber::redact_for_log(&text).as_bytes())?;
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.0.flush()
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for RedactingStderr {
    type Writer = RedactingWriter<std::io::Stderr>;
    fn make_writer(&'a self) -> Self::Writer {
        RedactingWriter(std::io::stderr())
    }
}

/// PII Scrubber for sanitizing sensitive data
pub struct Scrubber;

// Compiled regex patterns (initialized once)
static EMAIL_REGEX: OnceLock<Regex> = OnceLock::new();
static API_KEY_REGEX: OnceLock<Regex> = OnceLock::new();
static CREDIT_CARD_REGEX: OnceLock<Regex> = OnceLock::new();
static SSN_REGEX: OnceLock<Regex> = OnceLock::new();
static E164_REGEX: OnceLock<Regex> = OnceLock::new();
static NANP_REGEX: OnceLock<Regex> = OnceLock::new();
static JWT_REGEX: OnceLock<Regex> = OnceLock::new();
static AWS_KEY_REGEX: OnceLock<Regex> = OnceLock::new();
static GITHUB_TOKEN_REGEX: OnceLock<Regex> = OnceLock::new();
static GITHUB_PAT_REGEX: OnceLock<Regex> = OnceLock::new();
static STRIPE_KEY_REGEX: OnceLock<Regex> = OnceLock::new();
static AUTH_HEADER_REGEX: OnceLock<Regex> = OnceLock::new();
static AUTH_PLACEHOLDER_REGEX: OnceLock<Regex> = OnceLock::new();
static QUOTED_OPEN_REGEX: OnceLock<Regex> = OnceLock::new();

fn email_re() -> &'static Regex {
    EMAIL_REGEX
        .get_or_init(|| Regex::new(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}").unwrap())
}

/// The value of the complete JSON `\uXXXX` escape that starts at `b[i]` (the backslash is
/// unescaped: an odd run of backslashes ends at `i`), or `None`.
fn unicode_escape_at(b: &[u8], i: usize) -> Option<u32> {
    if i + 6 <= b.len()
        && b[i] == b'\\'
        && b[i + 1] == b'u'
        && b[i + 2..i + 6].iter().all(u8::is_ascii_hexdigit)
        && odd_backslashes(b, i + 1)
    {
        u32::from_str_radix(std::str::from_utf8(&b[i + 2..i + 6]).ok()?, 16).ok()
    } else {
        None
    }
}

/// A character the email regex accepts in a local part.
fn is_email_local_char(c: u32) -> bool {
    u8::try_from(c)
        .is_ok_and(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'%' | b'+' | b'-'))
}

/// Move the start of an address back over what is still its local part: raw local-part characters
/// and `\uXXXX` escapes that decode to one, in any mix. It stops at the first character that is
/// not one, and at an escape that decodes to something else (a boundary). A raw character that
/// ends a short escape (`\n`) is part of that escape, so the walk never splits one.
fn extend_email_start(b: &[u8], mut start: usize) -> usize {
    loop {
        if start >= 6 {
            if let Some(c) = unicode_escape_at(b, start - 6) {
                if is_email_local_char(c) {
                    start -= 6;
                    continue;
                }
                break;
            }
        }
        let ends_escape = start >= 2 && b[start - 2] == b'\\' && odd_backslashes(b, start - 1);
        if start > 0 && is_email_local_char(u32::from(b[start - 1])) && !ends_escape {
            start -= 1;
            continue;
        }
        break;
    }
    start
}

/// Email addresses. The local part may swallow the letters of a JSON escape right before
/// it (`éuser@example.com`, `\nuser@example.com`); those are left out of the span so
/// the backslash is never stranded and the output of valid JSON stays valid JSON. An escape
/// that decodes to a local-part character (`\u0061@example.com` is `a@example.com`) is part
/// of the address: the span starts at its backslash, with the whole escape, and takes in the
/// raw characters and escapes of that kind right before it. An escape that decodes to anything else (a space, a
/// surrogate half) or is a short escape (`\n`) is a boundary, so the span starts after it, and
/// when nothing is left between it and the `@` there is no address to mask.
fn email_spans(text: &str) -> Vec<(usize, usize)> {
    let b = text.as_bytes();
    let spans: Vec<(usize, usize)> = email_re()
        .find_iter(text)
        .filter_map(|m| {
            let (s, e) = (m.start(), m.end());
            let mut start = s;
            if s > 0 && b[s - 1] == b'\\' && odd_backslashes(b, s) {
                if b[s] == b'u' && s + 5 <= e && b[s + 1..s + 5].iter().all(u8::is_ascii_hexdigit) {
                    if unicode_escape_at(b, s - 1).is_some_and(is_email_local_char) {
                        start = s - 1;
                    } else {
                        start = s + 5;
                    }
                } else if matches!(b[s], b'n' | b't' | b'r' | b'b' | b'f') {
                    start = s + 1;
                }
            }
            let start = extend_email_start(b, start);
            let at = s + m.as_str().find('@')?;
            (at > start).then_some((start, e))
        })
        .collect();
    merge_spans(spans)
}

/// Sort spans and join the ones that overlap (touching ones stay apart), so the result is ordered and disjoint:
/// two addresses that share characters (the local part of the second walks back over the end of
/// the first) become one masked range instead of a reversed slice.
fn merge_spans(mut spans: Vec<(usize, usize)>) -> Vec<(usize, usize)> {
    spans.retain(|&(s, e)| s < e);
    spans.sort_unstable();
    let mut merged: Vec<(usize, usize)> = Vec::with_capacity(spans.len());
    for (s, e) in spans {
        match merged.last_mut() {
            Some(last) if s < last.1 => last.1 = last.1.max(e),
            _ => merged.push((s, e)),
        }
    }
    merged
}

fn api_re() -> &'static Regex {
    API_KEY_REGEX.get_or_init(|| {
        // Matches: api_key=xxx, secret: xxx, password=xxx, token: xxx, and the same as a JSON
        // member ("api_key": "xxx"), also inside a JSON string (\"api_key\":\"xxx\").
        // Group 1 is the name, group 2 the optional quote that closes it. A quoted value needs
        // its closing quote, of the same kind AND at the same escape level as the one that
        // opens it, like the Node scrubber (the regex crate has no backreferences, so there is
        // one alternative per level: `"v"`, `\"v\"`, `\\"v\\"`, and the same with `'`).
        // The value may have any character but that quote, a backslash or a space (`/`, `+`,
        // `=`, `@`, the other quote...); an unescaped double-quoted value may also have an
        // escaped quote or backslash (`"ab\"cd"`). Groups (quote, value): 3-4 `"`, 5-6 `\"`,
        // 7-8 `\\"`, 9-10 `'`, 11-12 `\'`, 13-14 `\\'`. A value that opens with an escaped
        // quote and has no closing quote of its own is inside a JSON string that ends right
        // after it: it is redacted up to there and what follows is kept (groups 15-16 and
        // 17-18). Without a closing quote an unescaped value is not redacted, so a JSON string
        // is never left half closed. An unquoted value (group 19) is a run of token characters,
        // with any zero-width characters inside it (a dotenv value split by one is redacted whole).
        // Requires at least 8 characters for the value (reduced from 16 for better detection).
        // A value split by shell quotes ('ab''cd', ab""cd) is one word: redact all of it. Each
        // extra piece needs a character after its quote, so the quote that closes a JSON string
        // (`?token=abc"}`, `["token=abc","x"]`) is never taken.
        Regex::new(r#"(?i)(api[_-]?key|secret[_-]?key|password|token|auth[_-]?token|access[_-]?token|bearer)(\\{0,2}['"])?[ \t]*[:=][ \t]*(?:(")((?:[^"\\\s]|\\["\\]){8,})"|(\\")([^"\\\s]{8,})\\"|(\\\\")([^"\\\s]{8,})\\\\"|(')([^'\\\s]{8,})'|(\\')([^'\\\s]{8,})\\'|(\\\\')([^'\\\s]{8,})\\\\'|(\\")([^"\\\s]{8,})|(\\\\")([^"\\\s]{8,})|((?:[a-zA-Z0-9_\-./+=][\x{200B}-\x{200D}\x{2060}\x{FEFF}]*){8,}))(?:['"]+[a-zA-Z0-9_\-.]+)*"#).unwrap()
    })
}

/// `Authorization: Bearer <token>` (also Basic and Token, quoted, escaped or in a JSON member).
/// Group 1 is the header up to the token, group 2 the token (8 characters or more, no upper
/// bound). It is not the same rule as the Node scrubber's: Rust also takes Basic, Token and
/// Proxy-Authorization, and a token of 8 to 19 characters if it has a digit.
fn auth_re() -> &'static Regex {
    AUTH_HEADER_REGEX.get_or_init(|| {
        Regex::new(r#"(?i)((?:proxy-)?authorization(?:\\{0,2}['"])?[ \t]*[:=][ \t]*(?:\\{0,2}['"])?(?:bearer|basic|token)[ \t]+)([A-Za-z0-9._~+/=-]{8,})"#).unwrap()
    })
}

/// Words that start a template or a prose example ("your_token_here", "token", "xxx").
fn auth_placeholder_re() -> &'static Regex {
    AUTH_PLACEHOLDER_REGEX.get_or_init(|| {
        Regex::new(r"(?i)^(?:your|my|an?|the|insert|put|paste|token|api|key|secret|access|auth|bearer|xxx|redacted)[-_a-z]*$|^[-_.=*x]+$|^(?:process\.env|os\.environ|os\.getenv|env\.|secrets\.|vars\.|config\.|settings\.|self\.|this\.|arn:)").unwrap()
    })
}

/// A credential in an Authorization header looks random: it is not a placeholder or a
/// reference and has a digit, or is long, or mixes cases (the Node scrubber's rule).
fn auth_token_ok(token: &str) -> bool {
    token.len() >= 8
        && !token.contains("__ZN_")
        && !auth_placeholder_re().is_match(token)
        && (token.bytes().any(|b| b.is_ascii_digit())
            || token.len() >= 20
            || (token.len() >= 16
                && token.bytes().any(|b| b.is_ascii_lowercase())
                && token.bytes().any(|b| b.is_ascii_uppercase())))
}

/// Replacement for one auth_re() match: keep the header, redact the token (not a final `.`).
fn redact_auth(caps: &regex::Captures) -> String {
    let token = &caps[2];
    let core = token.trim_end_matches('.');
    if auth_token_ok(core) {
        format!("{}[SECRET_REDACTED]{}", &caps[1], &token[core.len()..])
    } else {
        caps[0].to_string()
    }
}

/// The (quote, value) capture groups of the quoted alternatives of api_re(), and whether the
/// alternative has a closing quote of its own.
const QUOTED_VALUE_GROUPS: [(usize, usize, bool); 8] = [
    (3, 4, true),
    (5, 6, true),
    (7, 8, true),
    (9, 10, true),
    (11, 12, true),
    (13, 14, true),
    (15, 16, false),
    (17, 18, false),
];

/// The value of one api_re() match, without its quotes.
fn secret_value<'a>(caps: &regex::Captures<'a>) -> &'a str {
    QUOTED_VALUE_GROUPS
        .iter()
        .find_map(|&(_, v, _)| caps.get(v))
        .or_else(|| caps.get(19))
        .map_or("", |m| m.as_str())
}

/// A placeholder or a reference, not a credential: `${API_TOKEN}`, `$API_TOKEN`,
/// `<your-api-key>`, `********`, `xxxxxxxx`, `process.env.TOKEN`, `your_token_here`.
fn secret_placeholder(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    value.starts_with("${")
        || (value.starts_with('$')
            && value.len() > 1
            && value[1..]
                .bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_'))
        || (value.starts_with('<') && value.ends_with('>'))
        || value
            .bytes()
            .all(|b| matches!(b, b'*' | b'x' | b'X' | b'.' | b'-' | b'_' | b'='))
        || [
            "process.env",
            "os.environ",
            "os.getenv",
            "env.",
            "secrets.",
            "vars.",
            "config.",
            "settings.",
            "self.",
            "this.",
            "arn:",
        ]
        .iter()
        .any(|p| lower.starts_with(p))
        || [
            "your",
            "insert",
            "paste",
            "redacted",
            "changeme",
            "placeholder",
        ]
        .iter()
        .any(|p| {
            lower.starts_with(p)
                && lower
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || matches!(b, b'-' | b'_'))
        })
}

/// Longest quoted value (in bytes) the scanner of `redact_quoted_values` reads. A value with
/// no closing quote inside this window is left to api_re(), so the work per opening quote is
/// bounded and a long run of openers stays linear.
const MAX_QUOTED_VALUE: usize = 4096;

/// A secret name followed by `:` or `=` and an opening quote: groups 1 (name), 2 (the quote
/// that closes a quoted name) and 3 (the opening quote of the value, with the backslashes of a
/// JSON string inside a JSON string).
fn quoted_open_re() -> &'static Regex {
    QUOTED_OPEN_REGEX.get_or_init(|| {
        Regex::new(r#"(?i)(api[_-]?key|secret[_-]?key|password|token|auth[_-]?token|access[_-]?token|bearer)(\\{0,2}['"])?[ \t]*[:=][ \t]*(\\{0,2}["'])"#).unwrap()
    })
}

/// Redacts a quoted value of a secret name up to its closing quote, spaces included
/// (`"password":"abcdefgh ijk lmn"`). A double-quoted value ends at the first quote that is
/// not escaped (a backslash escapes the next character); a single-quoted one at the next `'`.
/// The closing quote is kept, so a JSON string stays valid. It only takes a value that has
/// whitespace in it (api_re() does the rest); a value shorter than 8 characters, a placeholder,
/// or one with no closing quote within MAX_QUOTED_VALUE bytes is left as it is (api_re() still
/// sees it afterwards).
fn quoted_value_edits(text: &str) -> Vec<Edit> {
    let bytes = text.as_bytes();
    let mut edits = Vec::new();
    let mut done = 0; // bytes of `text` already replaced
    let mut from = 0; // where to look for the next opening
    while let Some(caps) = quoted_open_re().captures_at(text, from) {
        let whole = caps.get(0).unwrap();
        let quote = bytes[whole.end() - 1];
        let level = caps[3].len() - 1; // backslashes before the opening quote
        let start = whole.end();
        let limit = (start + MAX_QUOTED_VALUE).min(bytes.len());
        let mut i = start;
        let mut close = None; // (end of the value, end of the closing quote)
        while i < limit {
            if bytes[i] == b'\\' {
                if level > 0 {
                    // Escaped level: the value ends at exactly `level` backslashes and the quote.
                    // Count the run only inside the scan window, so one opener followed by a
                    // very long run of backslashes stays linear.
                    let mut k = 0;
                    while i + k < limit && bytes[i + k] == b'\\' {
                        k += 1;
                    }
                    if k == level && bytes.get(i + k) == Some(&quote) {
                        close = Some((i, i + k + 1));
                        break;
                    }
                    i += k + 1;
                } else if quote == b'"' {
                    i += 2; // a backslash escapes the next character
                } else {
                    i += 1;
                }
            } else if level == 0 && bytes[i] == quote {
                close = Some((i, i + 1));
                break;
            } else {
                i += 1;
            }
        }
        let Some((end, after)) = close else {
            from = whole.end();
            continue;
        };
        let value = &text[start..end];
        if value.chars().count() < 8
            || !value.contains(char::is_whitespace)
            || secret_placeholder(value)
        {
            from = whole.end();
            continue;
        }
        // A value glued to more quoted pieces ('a b''c') is one shell word: take them too.
        let mut after = after;
        if level == 0 {
            while matches!(bytes.get(after), Some(b'"' | b'\''))
                && !text[after..].trim_start_matches(['"', '\'']).is_empty()
            {
                let rest = text[after..].trim_start_matches(['"', '\'']);
                let piece = rest
                    .bytes()
                    .take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
                    .count();
                if piece == 0 {
                    break;
                }
                after = text.len() - rest.len() + piece;
            }
        }
        let written = match caps.get(2) {
            None => format!("{}: [SECRET_REDACTED]", &caps[1]),
            Some(key_quote) => {
                let open = &caps[3];
                format!(
                    "{}{}: {open}[SECRET_REDACTED]{open}",
                    &caps[1],
                    key_quote.as_str()
                )
            }
        };
        edits.push((whole.start(), after, written));
        done = after;
        from = done;
    }
    let _ = done;
    edits
}

/// `quoted_value_edits` applied to the text.
fn redact_quoted_values(text: &str) -> String {
    Tracked::new(text).apply(quoted_value_edits(text)).text
}

/// Replacement for one api_re() match. A plain `name=value` becomes `name: [SECRET_REDACTED]`.
/// A quoted name (a JSON member) keeps its quotes, so the output is still valid JSON: an
/// unquoted value there (a number such as `12345678`) becomes a string, quoted like the name.
/// A placeholder or reference is left as it is.
fn redact_secret(caps: &regex::Captures) -> String {
    if secret_placeholder(secret_value(caps)) {
        return caps[0].to_string();
    }
    let name = &caps[1];
    match caps.get(2) {
        None => format!("{name}: [SECRET_REDACTED]"),
        Some(key_quote) => {
            let (open, close) = QUOTED_VALUE_GROUPS
                .iter()
                .find_map(|&(q, _, closed)| {
                    caps.get(q)
                        .map(|m| (m.as_str(), if closed { m.as_str() } else { "" }))
                })
                .unwrap_or_else(|| (key_quote.as_str(), key_quote.as_str()));
            format!(
                "{name}{}: {open}[SECRET_REDACTED]{close}",
                key_quote.as_str()
            )
        }
    }
}

fn card_re() -> &'static Regex {
    // 13-19 digits in groups of four, optionally separated by spaces or dashes.
    // ASCII digits only ([0-9]): `\d` in the regex crate also matches other scripts' digits.
    CREDIT_CARD_REGEX.get_or_init(|| {
        Regex::new(r"(?:[0-9]{4}[ -]?){2,3}[0-9]{1,4}(?:[ -]?[0-9]{1,3})?").unwrap()
    })
}

fn ssn_re() -> &'static Regex {
    // US Social Security Numbers (XXX-XX-XXXX)
    SSN_REGEX.get_or_init(|| Regex::new(r"[0-9]{3}-[0-9]{2}-[0-9]{4}").unwrap())
}

fn e164_re() -> &'static Regex {
    E164_REGEX.get_or_init(|| Regex::new(r"\+[1-9][0-9]{7,14}").unwrap())
}

fn nanp_re() -> &'static Regex {
    // (415) 555-2671, 415-555-2671, 415.555.2671, +1 415 555 2671.
    // A bare run of ten digits is not a phone number here: it is far more
    // often an ID or a timestamp.
    NANP_REGEX.get_or_init(|| {
        Regex::new(r"(?:\+?1[-. ])?(?:\([0-9]{3}\) ?|[0-9]{3}[-. ])[0-9]{3}[-. ][0-9]{4}").unwrap()
    })
}

fn jwt_re() -> &'static Regex {
    // Matches JWT tokens (header.payload.signature format)
    JWT_REGEX.get_or_init(|| {
        Regex::new(r"eyJ[a-zA-Z0-9_-]*\.eyJ[a-zA-Z0-9_-]*\.[a-zA-Z0-9_-]*").unwrap()
    })
}

/* ------------------------------------------------------------------ */
/* Checksums and validators (same rules as the Node.js scrubber)       */
/* ------------------------------------------------------------------ */

fn luhn_valid(digits: &str) -> bool {
    let mut sum = 0u32;
    let mut dbl = false;
    for c in digits.chars().rev() {
        let Some(mut d) = c.to_digit(10) else {
            return false;
        };
        if dbl {
            d *= 2;
            if d > 9 {
                d -= 9;
            }
        }
        sum += d;
        dbl = !dbl;
    }
    sum.is_multiple_of(10)
}

fn all_same(digits: &str) -> bool {
    let b = digits.as_bytes();
    b.len() > 1 && b.iter().all(|&c| c == b[0])
}

/// Card networks by IIN prefix and allowed lengths.
fn card_network_ok(d: &str) -> bool {
    let len = d.len();
    let prefix = |n: usize| d[..n].parse::<u32>().unwrap_or(0);
    let (p2, p3, p4, p6) = (prefix(2), prefix(3), prefix(4), prefix(6));
    if d.starts_with('4') {
        return len == 13 || len == 16 || len == 19; // Visa
    }
    if (51..=55).contains(&p2) || (222100..=272099).contains(&p6) {
        return len == 16; // Mastercard
    }
    if p2 == 34 || p2 == 37 {
        return len == 15; // Amex
    }
    if p4 == 6011 || p2 == 65 || (644..=649).contains(&p3) {
        return (16..=19).contains(&len); // Discover
    }
    if (3528..=3589).contains(&p4) {
        return (16..=19).contains(&len); // JCB
    }
    if p2 == 36 || p2 == 38 || p2 == 39 || (300..=305).contains(&p3) {
        return (14..=19).contains(&len); // Diners
    }
    if p2 == 62 {
        return (16..=19).contains(&len); // UnionPay
    }
    false
}

fn card_valid(raw: &str) -> bool {
    if raw.len() < 13 {
        return false;
    }
    // Spaces and dashes may be mixed ("4111 1111-1111 1111"), as in the Node.js scrubber.
    // At most 19 digits: collect them on the stack (this runs for every
    // candidate start in long inputs).
    let mut buf = [0u8; 19];
    let mut n = 0;
    for b in raw.bytes().filter(u8::is_ascii_digit) {
        if n == buf.len() {
            return false;
        }
        buf[n] = b;
        n += 1;
    }
    let Ok(d) = std::str::from_utf8(&buf[..n]) else {
        return false;
    };
    if n < 13 || all_same(d) {
        return false;
    }
    card_network_ok(d) && luhn_valid(d)
}

/// US SSN: area 001-899 except 666, group 01-99, serial 0001-9999.
fn ssn_valid(raw: &str) -> bool {
    let parts: Vec<&str> = raw.split('-').collect();
    if parts.len() != 3 || parts[2].len() != 4 {
        return false;
    }
    let area: u32 = parts[0].parse().unwrap_or(0);
    if area == 0 || area == 666 || area >= 900 {
        return false;
    }
    parts[1] != "00" && parts[2] != "0000"
}

fn sequential(digits: &str) -> bool {
    ["0123456789", "1234567890", "9876543210"]
        .iter()
        .any(|s| digits.contains(s))
}

/// NANP national number: area and exchange codes start with 2-9.
fn nanp_national_valid(nat: &str) -> bool {
    let b = nat.as_bytes();
    nat.len() == 10
        && nat.bytes().all(|c| c.is_ascii_digit())
        && (b'2'..=b'9').contains(&b[0])
        && (b'2'..=b'9').contains(&b[3])
}

/// E.164: + then 8..15 digits. NANP (+1) must be exactly 10 national digits
/// with valid area and exchange codes; a few large plans get their national
/// lengths checked.
fn e164_valid(raw: &str) -> bool {
    let Some(digits) = raw.strip_prefix('+') else {
        return false;
    };
    if !(8..=15).contains(&digits.len()) || !digits.bytes().all(|c| c.is_ascii_digit()) {
        return false;
    }
    if all_same(digits) || sequential(digits) || digits.starts_with('0') {
        return false;
    }
    if let Some(nat) = digits.strip_prefix('1') {
        return nanp_national_valid(nat);
    }
    const LENGTHS: &[(&str, &[usize])] = &[
        ("351", &[9]),
        ("44", &[10]),
        ("34", &[9]),
        ("33", &[9]),
        ("49", &[7, 8, 9, 10, 11]),
        ("39", &[9, 10]),
        ("31", &[9]),
        ("32", &[8, 9]),
        ("41", &[9]),
        ("43", &[7, 8, 9, 10, 11, 12, 13]),
        ("52", &[10]),
        ("55", &[10, 11]),
        ("61", &[9]),
        ("81", &[9, 10]),
        ("91", &[10]),
    ];
    for cc_len in [3, 2] {
        let cc = &digits[..cc_len];
        if let Some((_, lens)) = LENGTHS.iter().find(|(c, _)| *c == cc) {
            return lens.contains(&(digits.len() - cc_len));
        }
    }
    (10..=15).contains(&digits.len())
}

fn formatted_nanp_valid(raw: &str) -> bool {
    let d: String = raw.chars().filter(|c| c.is_ascii_digit()).collect();
    let nat = if d.len() == 11 { &d[1..] } else { &d[..] };
    nanp_national_valid(nat) && !all_same(nat) && !sequential(nat)
}

/* ------------------------------------------------------------------ */
/* Boundaries: a candidate must not be part of a longer token          */
/* (letters and digits of any script count as part of a token)        */
/* ------------------------------------------------------------------ */

/// `true` when an odd number of backslashes ends `bytes[..end]`, so the next byte after
/// them is escaped (in JSON, `\\` is a backslash on its own and escapes nothing).
fn odd_backslashes(bytes: &[u8], end: usize) -> bool {
    bytes[..end]
        .iter()
        .rev()
        .take_while(|&&b| b == b'\\')
        .count()
        % 2
        == 1
}

/// `true` when `text[..end]` ends with a complete JSON escape that holds letters or digits:
/// `\n`, `\t`, `\r`, `\b`, `\f` or `\uXXXX`. Those characters belong to the escape, not to
/// the word that follows it, so they never glue a key or a number to what comes next. JSON
/// text inside JSON text doubles the backslash at each level, so any number of them counts.
fn ends_with_json_escape(text: &str, end: usize) -> bool {
    let b = text.as_bytes();
    if end >= 2 && matches!(b[end - 1], b'n' | b't' | b'r' | b'b' | b'f') && b[end - 2] == b'\\' {
        return true;
    }
    end >= 6
        && b[end - 4..end].iter().all(u8::is_ascii_hexdigit)
        && b[end - 5] == b'u'
        && b[end - 6] == b'\\'
}

/// The character before `start`, or `None` (as at the start of the text) when it belongs to
/// a JSON escape such as `\n` or `é`, so a value right after one still starts on a boundary.
fn char_before(text: &str, start: usize) -> Option<char> {
    if ends_with_json_escape(text, start) {
        return None;
    }
    text[..start].chars().next_back()
}

fn char_after(text: &str, end: usize) -> Option<char> {
    text[end..].chars().next()
}

/// `true` when the match is followed by `.`/`,`/`-` and a digit
/// (a decimal number or a longer dashed number).
fn continues_number(text: &str, end: usize, seps: &[char]) -> bool {
    let mut rest = text[end..].chars();
    matches!(rest.next(), Some(c) if seps.contains(&c))
        && matches!(rest.next(), Some(c) if c.is_ascii_digit())
}

fn card_lead(text: &str, s: usize) -> bool {
    !matches!(char_before(text, s), Some(c) if c.is_alphanumeric() || ".,_-".contains(c))
}

fn card_trail(text: &str, e: usize) -> bool {
    !matches!(char_after(text, e), Some(c) if c.is_alphanumeric() || c == '_')
        && !continues_number(text, e, &['.', ','])
}

fn ssn_lead(text: &str, s: usize) -> bool {
    !matches!(char_before(text, s), Some(c) if c.is_alphanumeric() || ".-".contains(c))
}

fn ssn_trail(text: &str, e: usize) -> bool {
    !matches!(char_after(text, e), Some(c) if c.is_alphanumeric())
        && !continues_number(text, e, &['-'])
}

/// E.164: the Node.js scrubber's boundaries.
fn e164_lead(text: &str, s: usize) -> bool {
    !matches!(char_before(text, s), Some(c) if c.is_alphanumeric() || c == '+')
}

fn e164_trail(text: &str, e: usize) -> bool {
    !matches!(char_after(text, e), Some(c) if c.is_numeric())
}

/// Formatted NANP numbers have no `+`, so they need stricter boundaries
/// to stay out of version strings and longer dashed numbers.
fn nanp_lead(text: &str, s: usize) -> bool {
    !matches!(char_before(text, s), Some(c) if c.is_alphanumeric() || "+_-".contains(c))
}

fn nanp_trail(text: &str, e: usize) -> bool {
    !matches!(char_after(text, e), Some(c) if c.is_alphanumeric() || c == '_')
        && !continues_number(text, e, &['.', ',', '-'])
}

type Check = fn(&str) -> bool;
/// Leading boundary: depends only on the text before the start.
type Lead = fn(&str, usize) -> bool;
/// Trailing boundary: depends only on the text after the end.
type Trail = fn(&str, usize) -> bool;

/// Spans of `re` matches that stand on their own and pass `valid`.
///
/// The regex crate has no lookaround and does not backtrack into a match
/// that fails these checks, so when a candidate fails, shorter versions of
/// it (ending at an earlier digit) are tried, longest first. This keeps
/// "4111 1111 1111 1111 2025" or two cards separated by a space redacted.
///
/// When a candidate fails its leading boundary, a real match can still start
/// inside it (a card right after an IBAN-like token), so the search resumes at
/// the next start that passes the leading boundary, not at the candidate's
/// end. Starts that fail it are skipped without running the regex or the
/// validators, which keeps long runs of digits or letters linear.
fn checked_spans(
    re: &Regex,
    text: &str,
    lead: Lead,
    trail: Trail,
    valid: Check,
) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut pos = 0;
    let mut last_end = None;
    while pos < text.len() {
        let Some(m) = re.find_at(text, pos) else {
            break;
        };
        let (s, e) = (m.start(), m.end());
        // A `+` that starts right where a redacted number ended starts a new number
        // ("+14155552671+14155552671"): judge its leading boundary as if nothing came before
        // it, so one pass redacts both and a second pass finds nothing.
        let adjacent = last_end == Some(s) && text.as_bytes()[s] == b'+';
        let lead_ok = adjacent || lead(text, s);
        let found = if lead_ok {
            (s + 1..=e)
                .rev()
                .filter(|&end| text.as_bytes()[end - 1].is_ascii_digit())
                .find(|&end| trail(text, end) && valid(&text[s..end]))
        } else {
            None
        };
        match found {
            Some(end) => {
                spans.push((s, end));
                last_end = Some(end);
                pos = end;
            }
            None => {
                // Matches are ASCII, so every offset up to `e` is a char boundary.
                pos = s + 1;
                while pos < e && !lead(text, pos) {
                    pos += 1;
                }
            }
        }
    }
    spans
}

fn aws_key_re() -> &'static Regex {
    AWS_KEY_REGEX.get_or_init(|| Regex::new(r"(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}").unwrap())
}

/// AWS access key ids, same rule as the Node.js scrubber (`AWS_KEY`): a known
/// prefix and 16 capitals or digits, not touching another ASCII letter or digit,
/// and not 16 repeats of one character after the prefix.
fn aws_key_spans(text: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut pos = 0;
    while pos < text.len() {
        let Some(m) = aws_key_re().find_at(text, pos) else {
            break;
        };
        let (s, e) = (m.start(), m.end());
        let alnum = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric());
        let tail = &text.as_bytes()[s + 4..e];
        let repeated = tail.iter().all(|&b| b == tail[0]);
        if !alnum(char_before(text, s)) && !alnum(char_after(text, e)) && !repeated {
            spans.push((s, e));
            pos = e;
        } else {
            pos = s + 1;
        }
    }
    spans
}

fn github_token_re() -> &'static Regex {
    GITHUB_TOKEN_REGEX.get_or_init(|| Regex::new(r"gh[pousr]_[A-Za-z0-9]{36,255}").unwrap())
}

fn github_pat_re() -> &'static Regex {
    GITHUB_PAT_REGEX
        .get_or_init(|| Regex::new(r"github_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59,}").unwrap())
}

fn stripe_key_re() -> &'static Regex {
    STRIPE_KEY_REGEX
        .get_or_init(|| Regex::new(r"(?:sk|rk)_(?:live|test|prod)_[A-Za-z0-9]{20,247}").unwrap())
}

/// Shannon entropy in bits per character of an ASCII string.
fn shannon_bits(s: &str) -> f64 {
    let mut counts = [0usize; 256];
    for b in s.bytes() {
        counts[b as usize] += 1;
    }
    entropy_of(&counts, s.len())
}

/// Shannon entropy of `len` bytes counted by value.
fn entropy_of(counts: &[usize; 256], len: usize) -> f64 {
    let n = len as f64;
    counts
        .iter()
        .filter(|&&c| c > 0)
        .map(|&c| {
            let p = c as f64 / n;
            -p * p.log2()
        })
        .sum()
}

/// Same check as the Node.js scrubber (`looksRandom`): at least two character
/// classes (lower, upper, digit) and at least 3.5 bits of entropy per character.
fn looks_random(body: &str) -> bool {
    let b = body.as_bytes();
    let classes = usize::from(b.iter().any(|c| c.is_ascii_lowercase()))
        + usize::from(b.iter().any(|c| c.is_ascii_uppercase()))
        + usize::from(b.iter().any(|c| c.is_ascii_digit()));
    classes >= 2 && shannon_bits(body) >= 3.5
}

/// Spans of `re` matches that do not touch a token character (ASCII letter,
/// digit, `_` or `-`) on either side, as the Node.js `NB`/`NA` boundaries do,
/// and whose text passes `check`.
fn token_spans(re: &Regex, text: &str, check: fn(&str) -> bool) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut pos = 0;
    while pos < text.len() {
        let Some(m) = re.find_at(text, pos) else {
            break;
        };
        let (s, e) = (m.start(), m.end());
        let tok =
            |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
        if !tok(char_before(text, s)) && !tok(char_after(text, e)) && check(m.as_str()) {
            spans.push((s, e));
            pos = e;
        } else {
            pos = s + 1;
        }
    }
    spans
}

fn github_token_spans(text: &str) -> Vec<(usize, usize)> {
    let mut spans = token_spans(github_token_re(), text, |v| looks_random(&v[4..]));
    spans.extend(token_spans(github_pat_re(), text, |_| true));
    spans.sort_unstable();
    spans
}

fn stripe_key_spans(text: &str) -> Vec<(usize, usize)> {
    token_spans(stripe_key_re(), text, |v| looks_random(&v[8..]))
}

/// A character the rules read differently inside a JSON string than in the line: a Unicode space or
/// zero-width character (written as it is or as a `\uXXXX` escape in the line).
fn is_invisible_break(c: char) -> bool {
    matches!(
        c,
        '\u{a0}' | '\u{2028}' | '\u{2029}' | '\u{2060}' | '\u{feff}'
    ) || ('\u{200b}'..='\u{200d}').contains(&c)
}

/// Whether a line may hold a JSON string whose decoded text differs from what the rules read in
/// the line: an escape that stands for a break or a Unicode space (`\n`, `\r`, `\t`, `\uXXXX`), an
/// escaped quote or backslash, or one of those characters written as it is.
fn may_hide_a_break(line: &str) -> bool {
    line.contains('\\') || line.contains(is_invisible_break)
}

/// A JSON line (an object or an array) is also read string by string, as the text the strings hold.
/// A key cut by a line break, a tab or a quote join is one text there, while in the line it is cut
/// by an escape (`\n`, `\t`, `\uXXXX`, `\"`) that the rules do not read as a break. Returns what
/// `read` (one of the two readings below) replaces in the strings, as edits of the line. Only the
/// strings of the values are read, not the member names. A string that changes is written again (its
/// text, encoded as JSON), and the rest of the line (member order, numbers, spacing, the escapes of
/// the other strings) stays byte for byte as it was.
fn json_string_edits(line: &str, mut read: impl FnMut(&str) -> Option<Tracked>) -> Vec<Edit> {
    let mut edits = Vec::new();
    let trimmed = line.trim_start();
    if !(trimmed.starts_with('{') || trimmed.starts_with('[')) || !may_hide_a_break(line) {
        return edits;
    }
    // Only a well-formed JSON document is read this way.
    if serde_json::from_str::<serde_json::Value>(&json_shape(line)).is_err() {
        return edits;
    }
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'"' {
            i += 1;
            continue;
        }
        let start = i;
        let end = json_string_end(bytes, start);
        i = end;
        if line[end..].trim_start().starts_with(':') {
            // A member name.
            continue;
        }
        let Ok(text) = serde_json::from_str::<String>(&line[start..end]) else {
            continue;
        };
        if let Some(redacted) = read(&text) {
            push_literal_edits(&mut edits, line, (start, end), &text, &redacted);
        }
    }
    edits
}

/// The edits that turn the string literal `line[start..end]`, which holds `text`, into the literal of
/// `redacted`: one for each part a step wrote, and one for each other escape that is written in a
/// different way (`\/`, `\u0041`). Each edit covers only the characters it replaces, so the masked
/// ranges of the line are known exactly.
fn push_literal_edits(
    edits: &mut Vec<Edit>,
    line: &str,
    (start, end): (usize, usize),
    text: &str,
    redacted: &Tracked,
) {
    let literal = &line[start..end];
    let Some(map) = json_literal_map(literal, text) else {
        // Not expected (the walk follows the parser): the whole string is masked, never left as it is.
        edits.push((start, end, "\"[SECRET_REDACTED]\"".to_string()));
        return;
    };
    let kept = |edits: &mut Vec<Edit>, from: usize, to: usize| {
        for (i, c) in text[from..to].char_indices() {
            let (s, e) = (map[from + i], map[from + i + c.len_utf8()]);
            if literal.as_bytes()[s] == b'\\' {
                let written = json_encoded(c.encode_utf8(&mut [0; 4]));
                if written != literal[s..e] {
                    edits.push((start + s, start + e, written));
                }
            }
        }
    };
    let mut last = 0;
    for r in &redacted.runs {
        kept(edits, last, r.src_s);
        edits.push((
            start + map[r.src_s],
            start + map[r.src_e],
            json_encoded(&redacted.text[r.out_s..r.out_e]),
        ));
        last = r.src_e;
    }
    kept(edits, last, text.len());
}

/// Where each byte of `text`, the text of the JSON string `literal`, comes from: the start of its
/// character in the literal, and one more entry for the closing quote. `None` when the two do not
/// match.
fn json_literal_map(literal: &str, text: &str) -> Option<Vec<usize>> {
    let bytes = literal.as_bytes();
    let mut map = Vec::with_capacity(text.len() + 1);
    let mut i = 1;
    for c in text.chars() {
        map.extend(std::iter::repeat_n(i, c.len_utf8()));
        i += match (bytes.get(i)?, bytes.get(i + 1)?) {
            // A character outside the basic plane is written as two `\uXXXX` escapes.
            (b'\\', b'u') => 6 * c.len_utf16(),
            (b'\\', _) => 2,
            _ => c.len_utf8(),
        };
    }
    map.push(i);
    (i + 1 == literal.len()).then_some(map)
}

/// `text` as it is written inside a JSON string.
fn json_encoded(text: &str) -> String {
    let literal = serde_json::Value::from(text).to_string();
    literal[1..literal.len() - 1].to_string()
}

/// Where the string literal that starts at `start` (a quote) ends: just after the next quote that
/// no backslash escapes, or the end of the line.
fn json_string_end(bytes: &[u8], start: usize) -> usize {
    let mut i = start + 1;
    while i < bytes.len() && bytes[i] != b'"' {
        i += if bytes[i] == b'\\' { 2 } else { 1 };
    }
    (i + 1).min(bytes.len())
}

/// The line with every number written as `0`, to check its structure: the parser refuses a number
/// outside the range of a double (`1e400`), which is still well-formed JSON text.
fn json_shape(line: &str) -> String {
    let bytes = line.as_bytes();
    let mut out = String::with_capacity(line.len());
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            let end = json_string_end(bytes, i);
            out.push_str(&line[i..end]);
            i = end;
        } else if b.is_ascii_digit() || b == b'-' {
            while i < bytes.len()
                && matches!(bytes[i], b'0'..=b'9' | b'.' | b'e' | b'E' | b'+' | b'-')
            {
                i += 1;
            }
            out.push('0');
        } else {
            // Not a quote or a digit: ASCII structure, or the start of a multi-byte character
            // (invalid outside a string; the parser refuses it).
            let ch = line[i..].chars().next().unwrap_or(' ');
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

/// `json_string_edits` as a step of a chain. The strings are read with the choice of the line about keys cut
/// by a break, and a key joined in one of them counts as joined in the line.
fn json_string_step(mut t: Tracked, read: fn(&str, bool) -> Option<Tracked>) -> Tracked {
    let mut joined = false;
    let edits = json_string_edits(&t.text, |s| {
        let redacted = read(s, t.join)?;
        joined |= redacted.joined;
        Some(redacted)
    });
    t.joined |= joined;
    t.apply(edits)
}

/// The log token shapes on one string of a JSON value that holds a break, a quote, a Unicode
/// space or a zero-width character, or a backslash: written as an escape in the line (`\u00a0`,
/// `\u2028`, `\u200b`), such a character cuts a key there while the rules read the line, and
/// a token shape matched on the first piece alone would leave the rest of the key in the log.
/// `None` when it does not change.
fn log_json_string(s: &str, join: bool) -> Option<Tracked> {
    if !s.contains(|c: char| {
        matches!(c, '\n' | '\r' | '\t' | '"' | '\'' | '\\') || is_invisible_break(c)
    }) {
        return None;
    }
    let redacted = log_token_steps(Tracked::reading(s, join));
    (redacted.text != s).then_some(redacted)
}

/// Scrub one string of a JSON value that holds a break, a tab, a quote or a Unicode space (all the
/// rules), or only a backslash (the split-key rules, as an escaped break in the text is the only
/// thing a backslash can hide). `None` when it does not change.
fn scrub_json_string(s: &str, join: bool) -> Option<Tracked> {
    // A string with none of these characters reads the same in the line.
    let scrubbed = if s
        .contains(|c: char| matches!(c, '\n' | '\r' | '\t' | '"' | '\'') || is_invisible_break(c))
    {
        scrub_text_steps(Tracked::reading(s, join))
    } else if s.contains('\\') {
        split_key_step(Tracked::reading(s, join), false)
    } else {
        return None;
    };
    (scrubbed.text != s).then_some(scrubbed)
}

fn card_spans(text: &str) -> Vec<(usize, usize)> {
    checked_spans(card_re(), text, card_lead, card_trail, card_valid)
}

fn ssn_spans(text: &str) -> Vec<(usize, usize)> {
    checked_spans(ssn_re(), text, ssn_lead, ssn_trail, ssn_valid)
}

fn e164_spans(text: &str) -> Vec<(usize, usize)> {
    checked_spans(e164_re(), text, e164_lead, e164_trail, e164_valid)
}

fn nanp_spans(text: &str) -> Vec<(usize, usize)> {
    checked_spans(nanp_re(), text, nanp_lead, nanp_trail, formatted_nanp_valid)
}

/// Token shapes the gateway also keeps out of its own logs and audit rows:
/// cloud, code-host, payment, AI-provider and chat credentials, webhook URLs,
/// and private key blocks. Each match is replaced whole.
fn token_re() -> &'static Regex {
    static TOKEN_REGEX: OnceLock<Regex> = OnceLock::new();
    TOKEN_REGEX.get_or_init(|| {
        Regex::new(concat!(
            r"-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)",
            r"|(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}",
            r"|(?i:(?:aws_?)?secret_?access_?key)[\x22']?[ \t]*[:=][ \t]*[\x22']?[A-Za-z0-9/+=]{40}",
            r"|AIza[0-9A-Za-z_-]{35}",
            r"|glpat-[A-Za-z0-9_-]{20,}",
            r"|github_pat_[A-Za-z0-9_]{22,255}",
            r"|gh[pousr]_[A-Za-z0-9]{20,255}",
            r"|sk-(?:proj|ant)-[A-Za-z0-9_-]{20,}",
            r"|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}",
            r"|whsec_[A-Za-z0-9]{16,}",
            r"|xox[abprs]-[A-Za-z0-9-]{10,}",
            r"|xapp-[A-Za-z0-9-]{10,}",
            r"|hooks\.slack\.com/services/T[A-Za-z0-9]+/B[A-Za-z0-9]+/[A-Za-z0-9]+",
            r"|discord(?:app)?\.com/api(?:/v[0-9]+)?/webhooks/[0-9]+/[A-Za-z0-9_-]+",
        ))
        .unwrap()
    })
}

fn iban_re() -> &'static Regex {
    static IBAN_REGEX: OnceLock<Regex> = OnceLock::new();
    IBAN_REGEX.get_or_init(|| {
        Regex::new(r"(?i-u)[A-Z]{2}[0-9]{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?").unwrap()
    })
}

/// ISO 13616 mod-97 check on a candidate (spaces allowed).
fn iban_valid(raw: &str) -> bool {
    // Byte slicing below is only safe on ASCII; never trust the caller's input.
    if !raw.is_ascii() {
        return false;
    }
    let compact: String = raw
        .chars()
        .filter(|c| *c != ' ')
        .map(|c| c.to_ascii_uppercase())
        .collect();
    if !(15..=34).contains(&compact.len()) {
        return false;
    }
    let rotated = format!("{}{}", &compact[4..], &compact[..4]);
    let mut rem: u32 = 0;
    for c in rotated.chars() {
        let v = match c {
            '0'..='9' => c as u32 - '0' as u32,
            'A'..='Z' => c as u32 - 'A' as u32 + 10,
            _ => return false,
        };
        rem = if v >= 10 { rem * 100 + v } else { rem * 10 + v } % 97;
    }
    rem == 1
}

/// One replacement a redaction step makes: the byte range of the text it reads and what it writes there.
type Edit = (usize, usize, String);

/// The replacements of `re` over `text`, as `replace_all` with `f` makes them (a match `f` gives back
/// unchanged is not one).
fn regex_edits(re: &Regex, text: &str, f: impl Fn(&regex::Captures) -> String) -> Vec<Edit> {
    re.captures_iter(text)
        .filter_map(|c| {
            let m = c.get(0).unwrap();
            let r = f(&c);
            (r != m.as_str()).then(|| (m.start(), m.end(), r))
        })
        .collect()
}

/// `marker` over each span.
fn span_edits(spans: &[(usize, usize)], marker: &str) -> Vec<Edit> {
    // Whatever a detector returns, the edits come out ordered and disjoint: overlapping ranges are joined,
    // empty or reversed ones dropped, so no slice below can start after it ends.
    merge_spans(spans.to_vec())
        .into_iter()
        .map(|(s, e)| (s, e, marker.to_string()))
        .collect()
}

/// `edits` made sorted, disjoint and inside `text` on character boundaries, never covering less: a reversed
/// edit is turned around, one past the end is cut at the end, a bound inside a character widens to the whole
/// character, and an edit that starts before the end of the previous ones is joined with them (keeping the
/// earlier replacement).
fn join_bad_edits(text: &str, edits: Vec<Edit>) -> Vec<Edit> {
    let len = text.len();
    let mut out: Vec<Edit> = Vec::with_capacity(edits.len());
    for (a, b, rep) in edits {
        let (mut a, mut b) = (a.min(b).min(len), a.max(b).min(len));
        while !text.is_char_boundary(a) {
            a -= 1;
        }
        while !text.is_char_boundary(b) {
            b += 1;
        }
        let mut rep = rep;
        while let Some(&(pa, pb, _)) = out.last() {
            if a >= pb {
                break;
            }
            let (_, _, prep) = out.pop().expect("checked above");
            a = a.min(pa);
            b = b.max(pb);
            rep = prep;
        }
        out.push((a, b, rep));
    }
    out
}

/// Whether `edits` are sorted, disjoint, in order and inside a text of `len` bytes.
fn edits_are_valid(edits: &[Edit], len: usize) -> bool {
    let mut end = 0;
    edits.iter().all(|&(a, b, _)| {
        let ok = a >= end && a <= b && b <= len;
        end = b;
        ok
    })
}

/// A part of a redacted text that a redaction wrote: `[out_s, out_e)` in the redacted text, standing for
/// `[src_s, src_e)` of the text the redaction started from.
#[derive(Clone, Copy)]
struct Run {
    out_s: usize,
    out_e: usize,
    src_s: usize,
    src_e: usize,
}

/// The runs with every edit boundary that falls strictly inside one made a boundary between runs. The first piece
/// keeps the source range; the others stand for an empty range at its end. So every run is either inside an edit
/// or outside it, and no written text is ever left outside a run (an edit that rewrites only part of an earlier
/// replacement would otherwise shift every later position).
fn split_runs(runs: &[Run], edits: &[Edit]) -> Vec<Run> {
    let mut cuts = Vec::with_capacity(edits.len() * 2);
    for (a, b, _) in edits {
        cuts.push(*a);
        if b != a {
            cuts.push(*b);
        }
    }
    let mut out = Vec::with_capacity(runs.len());
    let mut j = 0;
    for r in runs {
        while j < cuts.len() && cuts[j] <= r.out_s {
            j += 1;
        }
        let mut from = r.out_s;
        let mut first = true;
        let mut jj = j;
        while jj < cuts.len() && cuts[jj] < r.out_e {
            let p = cuts[jj];
            jj += 1;
            if p <= from {
                continue;
            }
            out.push(if first {
                Run {
                    out_s: from,
                    out_e: p,
                    ..*r
                }
            } else {
                Run {
                    out_s: from,
                    out_e: p,
                    src_s: r.src_e,
                    src_e: r.src_e,
                }
            });
            first = false;
            from = p;
        }
        out.push(if first {
            *r
        } else {
            Run {
                out_s: from,
                out_e: r.out_e,
                src_s: r.src_e,
                src_e: r.src_e,
            }
        });
    }
    out
}

/// A text through a chain of redaction steps, with every part the steps wrote and the source range it
/// replaces. The bytes between two runs are the source bytes between their source ranges, in order, so
/// the masked spans of the source are known exactly, whatever the steps write (a marker, `name: ` before
/// it, a closing quote).
struct Tracked {
    text: String,
    runs: Vec<Run>,
    /// Whether this run joins the keys cut by a break (see `split_key_step`), and whether it found one.
    join: bool,
    joined: bool,
}

impl Tracked {
    fn new(text: &str) -> Tracked {
        Tracked::reading(text, true)
    }

    fn reading(text: &str, join: bool) -> Tracked {
        Tracked {
            text: text.to_string(),
            runs: Vec::new(),
            join,
            joined: false,
        }
    }

    /// The source offset of `p`, a position of `text`: the start (or, with `end`, the end) of the source
    /// range of a run that `p` falls in, else the copied byte it stands on.
    fn src_at(&self, p: usize, end: bool) -> usize {
        let k = self
            .runs
            .partition_point(|r| if end { r.out_s < p } else { r.out_s <= p });
        if k == 0 {
            return p;
        }
        let r = self.runs[k - 1];
        if end && p <= r.out_e {
            return r.src_e;
        }
        if !end && p < r.out_e {
            return r.src_s;
        }
        r.src_e + (p - r.out_e)
    }

    /// Applies one step: `edits` are sorted, do not overlap, and are byte ranges of `self.text`. A run the
    /// step rewrites again is absorbed by the new one, whose source range covers both.
    fn apply(mut self, edits: Vec<Edit>) -> Tracked {
        // Defensive: every step is expected to give sorted, disjoint edits inside the text. If one does not (a
        // bug in a detector), it is joined with the edits it overlaps instead of slicing backwards, which would
        // panic (and abort the process in release builds), or of being dropped, which would leave its text
        // readable.
        debug_assert!(
            edits_are_valid(&edits, self.text.len()),
            "a step returned overlapping or out of range edits"
        );
        let edits = join_bad_edits(&self.text, edits);
        if edits.is_empty() {
            return self;
        }
        self.runs = split_runs(&self.runs, &edits);
        let mut text = String::with_capacity(self.text.len());
        let mut runs = Vec::with_capacity(self.runs.len() + edits.len());
        let (mut last, mut k) = (0, 0);
        for (a, b, rep) in edits {
            let base = text.len();
            text.push_str(&self.text[last..a]);
            while k < self.runs.len() && self.runs[k].out_e <= a {
                let r = self.runs[k];
                if r.out_s >= last {
                    runs.push(Run {
                        out_s: r.out_s - last + base,
                        out_e: r.out_e - last + base,
                        ..r
                    });
                }
                k += 1;
            }
            let (src_s, src_e) = (self.src_at(a, false), self.src_at(b, true));
            while k < self.runs.len() && self.runs[k].out_s < b {
                k += 1;
            }
            runs.push(Run {
                out_s: text.len(),
                out_e: text.len() + rep.len(),
                src_s,
                src_e,
            });
            text.push_str(&rep);
            last = b;
        }
        let base = text.len();
        text.push_str(&self.text[last..]);
        for r in &self.runs[k..] {
            if r.out_s >= last {
                runs.push(Run {
                    out_s: r.out_s - last + base,
                    out_e: r.out_e - last + base,
                    ..*r
                });
            }
        }
        Tracked {
            text,
            runs,
            join: self.join,
            joined: self.joined,
        }
    }

    /// One step whose replacements are computed from the current text.
    fn step(self, edits: impl FnOnce(&str) -> Vec<Edit>) -> Tracked {
        let e = edits(&self.text);
        self.apply(e)
    }
}

/// Terminal escape sequences (ECMA-48): CSI, OSC ended by BEL or ST (bounded), two-byte escapes and the C1 forms,
/// each also as the text `\u001b`, `\x1b` or `\033` (the way a JSON-RPC line or a JSON string carries ESC). The
/// same shapes as SECRET_ANSI_RE in the Node.js and Python rules. Linear: the classes of a sequence never overlap,
/// and an OSC body stops at the next introducer (ESC, U+009C, U+009D or a backslash), so a run of introducers
/// costs one step each. An OSC with no terminator is read as a lone introducer.
fn ansi_re() -> &'static Regex {
    static ANSI_REGEX: OnceLock<Regex> = OnceLock::new();
    ANSI_REGEX.get_or_init(|| {
        Regex::new(concat!(
            r"(?:\x1b|\\u001[bB]|\\x1[bB]|\\033)\[[0-?]*[ -/]*[@-~]",
            r"|(?:\x{9b}|\\u009[bB])[0-?]*[ -/]*[@-~]",
            r"|(?:(?:\x1b|\\u001[bB]|\\x1[bB]|\\033)\]|\x{9d}|\\u009[dD])[^\x07\x1b\x{9c}\x{9d}\\]{0,4096}?",
            r"(?:\x07|\x{9c}|\\u0007|\\u009[cC]|(?:\x1b|\\u001[bB]|\\x1[bB]|\\033)\\{1,2})",
            // A CSI with no final byte (cut off by the next escape, a control character or the end).
            r"|(?:(?:\x1b|\\u001[bB]|\\x1[bB]|\\033)\[|\x{9b}|\\u009[bB])[0-?]*[ -/]*",
            r"|(?:\x1b|\\u001[bB]|\\x1[bB]|\\033)(?:[@\\^_]|[ -/]+[0-~]|[=>])",
            r"|\x1b|\\u001[bB]|\\x1[bB]|\\033|\x{9b}|\x{9d}|\\u009[bBdD]",
        ))
        .unwrap()
    })
}

/// A view of a text with each run of terminal escape sequences deleted, or replaced by one space.
struct EscapeView {
    text: String,
    /// (position in the view, bytes it takes there (0 or 1), source start, source end) of each escape run.
    segs: Vec<(usize, usize, usize, usize)>,
}

impl EscapeView {
    fn new(input: &str, escapes: &[(usize, usize)], spaced: bool) -> EscapeView {
        let mut text = String::with_capacity(input.len());
        let mut segs = Vec::with_capacity(escapes.len());
        let mut last = 0;
        for &(s, e) in escapes {
            text.push_str(&input[last..s]);
            segs.push((text.len(), usize::from(spaced), s, e));
            if spaced {
                text.push(' ');
            }
            last = e;
        }
        text.push_str(&input[last..]);
        EscapeView { text, segs }
    }

    /// The source range of byte `p` of the view.
    fn src_of(&self, p: usize) -> (usize, usize) {
        let k = self.segs.partition_point(|g| g.0 <= p);
        if k == 0 {
            return (p, p + 1);
        }
        let (at, len, s, e) = self.segs[k - 1];
        if p < at + len {
            return (s, e);
        }
        let q = e + (p - at - len);
        (q, q + 1)
    }
}

/// Runs the redaction `steps` on the text and on two views of it with the terminal escape sequences out of the
/// way, so a color code inside or right before a secret cannot hide it: one view deletes each sequence (it joins
/// a value split by one) and one replaces each by a space (an escape that is the only separator between two
/// words or keys). Every step records the source range of what it writes, so each run's masked spans are known
/// exactly in the original text; they are united, the result masks everything the plain run masks and more, and
/// every sequence outside a masked span stays where it was. A run that joined a key cut by a break is repeated
/// without the joins, and united too: a complete key right before a break can take the first characters of the
/// next line with it, and a secret that starts there is only read whole when nothing was joined. Linear in the
/// input. Known limits (as in the Node.js rules): `git diff --color-words=.` and two colourings stacked on one
/// line.
fn redact_with_ansi_view(input: &str, steps: impl Fn(Tracked) -> Tracked) -> String {
    let mut escapes: Vec<(usize, usize)> = Vec::new();
    for m in ansi_re().find_iter(input) {
        match escapes.last_mut() {
            Some(last) if last.1 == m.start() => last.1 = m.end(),
            _ => escapes.push((m.start(), m.end())),
        }
    }
    let direct = steps(Tracked::new(input));
    if escapes.is_empty() && !direct.joined {
        return direct.text;
    }
    let mut found: Vec<(usize, usize, String)> = Vec::new();
    let mut add = |t: &Tracked, view: Option<&EscapeView>| {
        for r in &t.runs {
            let (s, e) = match view {
                None => (r.src_s, r.src_e),
                Some(_) if r.src_e == r.src_s => continue,
                Some(v) => (v.src_of(r.src_s).0, v.src_of(r.src_e - 1).1),
            };
            found.push((s, e, t.text[r.out_s..r.out_e].to_string()));
        }
    };
    add(&direct, None);
    if direct.joined {
        add(&steps(Tracked::reading(input, false)), None);
    }
    if !escapes.is_empty() {
        for spaced in [false, true] {
            let view = EscapeView::new(input, &escapes, spaced);
            let t = steps(Tracked::new(&view.text));
            add(&t, Some(&view));
            if t.joined {
                add(&steps(Tracked::reading(&view.text, false)), Some(&view));
            }
        }
    }
    found.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)));
    let mut out = String::with_capacity(input.len());
    let mut last = 0;
    let mut k = 0;
    while k < found.len() {
        let (s, mut e) = (found[k].0, found[k].1);
        let rep = k;
        k += 1;
        while k < found.len() && found[k].0 < e {
            e = e.max(found[k].1);
            k += 1;
        }
        if s >= last {
            out.push_str(&input[last..s]);
            out.push_str(&found[rep].2);
            last = e;
        }
    }
    out.push_str(&input[last..]);
    out
}

/// The provider keys cut in two pieces by a break (see `split_keys`), in a run that joins them.
fn split_key_step(mut t: Tracked, log: bool) -> Tracked {
    if !t.join {
        return t;
    }
    let edits = span_edits(&split_keys::spans(&t.text, log), "[SECRET_REDACTED]");
    t.joined |= !edits.is_empty();
    t.apply(edits)
}

/// The steps of `Scrubber::scrub`: the strings of a JSON line first, then the line as the text it is.
fn scrub_steps(t: Tracked) -> Tracked {
    scrub_text_steps(json_string_step(t, scrub_json_string))
}

/// The scrubbing rules on a text, as they read it, in order of specificity.
fn scrub_text_steps(t: Tracked) -> Tracked {
    let t = t.step(|s| regex_edits(jwt_re(), s, |_| "[JWT_REDACTED]".to_string()));
    split_key_step(t, false)
        .step(|s| span_edits(&email_spans(s), "[EMAIL_REDACTED]"))
        .step(|s| span_edits(&aws_key_spans(s), "[SECRET_REDACTED]"))
        .step(|s| span_edits(&github_token_spans(s), "[SECRET_REDACTED]"))
        .step(|s| span_edits(&stripe_key_spans(s), "[SECRET_REDACTED]"))
        .step(|s| regex_edits(auth_re(), s, redact_auth))
        .step(quoted_value_edits)
        .step(|s| regex_edits(api_re(), s, redact_secret))
        .step(|s| span_edits(&card_spans(s), "[CARD_REDACTED]"))
        .step(|s| span_edits(&ssn_spans(s), "[SSN_REDACTED]"))
        .step(|s| span_edits(&e164_spans(s), "[PHONE_REDACTED]"))
        .step(|s| span_edits(&nanp_spans(s), "[PHONE_REDACTED]"))
}

/// The keys cut by a break and the token shapes `redact_for_log` masks on top of `scrub`.
fn log_token_steps(t: Tracked) -> Tracked {
    split_key_step(t, true)
        .step(|s| regex_edits(token_re(), s, |_| "[SECRET_REDACTED]".to_string()))
}

/// The steps of `Scrubber::redact_for_log`: the log-only token shapes and IBANs, then those of `scrub`.
/// A JSON line is first read string by string, as `scrub` reads it, so a key cut by an escaped break or
/// Unicode space is masked whole before the shapes are read in the line.
fn redact_for_log_steps(t: Tracked) -> Tracked {
    let t = log_token_steps(json_string_step(t, log_json_string)).step(|s| {
        regex_edits(iban_re(), s, |c| {
            if iban_valid(&c[0]) {
                "[IBAN_REDACTED]".to_string()
            } else {
                c[0].to_string()
            }
        })
    });
    scrub_steps(t)
}

impl Scrubber {
    /// Scrub all PII and sensitive data from the input string
    ///
    /// # Arguments
    /// * `input` - The string to scrub
    ///
    /// # Returns
    /// A new string with all sensitive data replaced with redaction markers
    ///
    /// # Example
    /// ```
    /// use zn::scrubber::Scrubber;
    ///
    /// let input = "Contact user@example.com with api_key=fakekeyfakekeyfakekey";
    /// let scrubbed = Scrubber::scrub(input);
    /// assert!(scrubbed.contains("[EMAIL_REDACTED]"));
    /// assert!(scrubbed.contains("[SECRET_REDACTED]"));
    /// ```
    pub fn scrub(input: &str) -> String {
        redact_with_ansi_view(input, scrub_steps)
    }

    /// Redact text before it is written to a log or to the audit database.
    ///
    /// Everything `scrub` masks, plus the credential shapes `scrub` leaves in
    /// place because the forwarded call must keep its arguments (cloud, code
    /// host, payment and chat tokens, private key blocks, IBANs). This is for
    /// what the gateway records about a call, never for what it forwards.
    pub fn redact_for_log(input: &str) -> String {
        // Fail closed: if the redactor ever panics, the log line is replaced, never written as is.
        std::panic::catch_unwind(|| redact_with_ansi_view(input, redact_for_log_steps))
            .unwrap_or_else(|_| "[LOG_REDACTION_FAILED]".to_string())
    }

    /// `scrub` that reports a panic instead of unwinding: `None` means the text could not be
    /// scrubbed, and the caller must withhold it rather than use it. (With `panic = "abort"` a
    /// panic still ends the process; this guard works in builds that unwind.)
    pub fn scrub_checked(input: &str) -> Option<String> {
        std::panic::catch_unwind(|| Self::scrub(input)).ok()
    }

    /// Check if a string contains any detectable PII
    ///
    /// # Arguments
    /// * `input` - The string to check
    ///
    /// # Returns
    /// `true` if any PII patterns are detected
    pub fn contains_pii(input: &str) -> bool {
        let scrubbed = Self::scrub(input);
        scrubbed != input
    }

    /// Get a list of PII types found in the input
    ///
    /// # Returns
    /// A vector of PII type names found in the input
    pub fn detect_pii_types(input: &str) -> Vec<&'static str> {
        let mut types = Vec::new();

        if email_re().is_match(input) {
            types.push("email");
        }
        if api_re()
            .captures_iter(input)
            .any(|c| !secret_placeholder(secret_value(&c)))
            || redact_quoted_values(input) != input
            || !split_keys::spans(input, false).is_empty()
        {
            types.push("api_key_or_secret");
        }
        if !card_spans(input).is_empty() {
            types.push("credit_card");
        }
        if !ssn_spans(input).is_empty() {
            types.push("ssn");
        }
        if !e164_spans(input).is_empty() || !nanp_spans(input).is_empty() {
            types.push("phone");
        }
        if jwt_re().is_match(input) {
            types.push("jwt");
        }

        types
    }
}

#[cfg(test)]
mod tests {

    // Invented, random-looking values assembled at runtime.
    fn fake_aws() -> String {
        format!("AKIA{}", "Z3X7K9P2M5N8B4C6")
    }
    fn fake_aws2() -> String {
        format!("AKIA{}", "H8T2R6V4W9Y3Q5N7")
    }
    fn fake_ghp() -> String {
        format!("ghp_{}", "aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW2xY4zA6")
    }
    fn fake_stripe() -> String {
        format!("sk_live_{}", "aB3dE5fG7hJ9kL2mN4pQ6rS8")
    }

    const SEQS: [&str; 12] = [
        "\x1b[31m",
        "\x1b[m",
        "\x1b[?25h",
        "\x1b[?2004l",
        "\x1b[38:5:196m",
        "\x1b[0 q",
        "\x1b(B",
        "\x1b=",
        "\x1b]0;title\x07",
        "\x1b]8;;http://example.com/\x1b\\",
        "\u{9b}31m",
        "\\u001b[31m",
    ];

    fn leaks(out: &str, core: &str) -> bool {
        let clean = ansi_re().replace_all(out, "").into_owned();
        (0..core.len().saturating_sub(7))
            .step_by(3)
            .any(|i| clean.contains(&core[i..i + 8]))
    }

    #[test]
    fn terminal_escapes_inside_before_after_or_between_secrets_do_not_hide_them() {
        for secret in [fake_aws(), fake_ghp(), fake_stripe()] {
            let mid = secret.len() / 2;
            for seq in SEQS {
                let cases = [
                    format!("key: {seq}{secret} end"),
                    format!("key: {}{seq}{} end", &secret[..mid], &secret[mid..]),
                    format!("key: {secret}{seq}next"),
                    format!("KEY={seq}{secret}{seq}next"),
                    format!("AWSKEY{seq}{secret} end"),
                ];
                for text in &cases {
                    for out in [Scrubber::redact_for_log(text), Scrubber::scrub(text)] {
                        assert!(!leaks(&out, &secret), "{text:?} -> {out:?}");
                    }
                }
            }
        }
    }

    #[test]
    fn a_colored_word_diff_masks_both_keys_on_both_paths() {
        let text = format!(
            "key: \x1b[31m{}\x1b[m\x1b[32m{}\x1b[m",
            fake_aws(),
            fake_aws2()
        );
        for out in [Scrubber::scrub(&text), Scrubber::redact_for_log(&text)] {
            assert!(
                !leaks(&out, &fake_aws()) && !leaks(&out, &fake_aws2()),
                "{out:?}"
            );
        }
    }

    #[test]
    fn the_json_rpc_line_with_a_json_escaped_escape_is_masked() {
        let key = fake_aws();
        let line = format!(
            r#"{{"jsonrpc":"2.0","result":{{"text":"k {}\u001b[31m{}"}}}}"#,
            &key[..8],
            &key[8..]
        );
        for out in [Scrubber::scrub(&line), Scrubber::redact_for_log(&line)] {
            assert!(!leaks(&out, &key), "{out:?}");
            serde_json::from_str::<serde_json::Value>(&out).expect("still valid JSON");
        }
        let before = format!(r#"{{"text":"k \u001b[31m{key}\u001b[0m"}}"#);
        assert!(!leaks(&Scrubber::scrub(&before), &key));
    }

    #[test]
    fn a_masked_value_next_to_an_escape_never_hides_what_the_plain_pass_masks() {
        // The view must add to the plain pass, never replace it.
        let esc = "\x1b[0m";
        let cases = [
            format!("pay 4111 1111 1111 1111{esc}7 end"),
            format!("pay 4111 1111 1111 1111{esc}7 mail dev@example.com"),
            format!("id 123-45-6789{esc}1 mail dev@example.com"),
        ];
        for text in &cases {
            let plain = Scrubber::scrub(text);
            let out = Scrubber::scrub(&format!("{text}{esc}"));
            assert!(
                !out.contains("4111 1111 1111 1111") && !out.contains("123-45-6789"),
                "{out:?}"
            );
            assert!(plain.contains("REDACTED"), "{plain:?}");
            assert!(out.contains("REDACTED"), "{out:?}");
            if text.contains("dev@example.com") {
                assert!(!out.contains("dev@example.com"), "{out:?}");
            }
        }
    }

    #[test]
    fn long_runs_of_escapes_stay_linear_and_the_key_is_masked() {
        for unit in ["\x1b[31ma ", "\x1b]0;a ", "\\u001b]0;a ", "\x1b[1;1;1;"] {
            escape_run_scales_linearly(unit);
        }
    }

    /// The key after a run of `unit` is masked on both paths, and the time grows linearly with the run.
    fn escape_run_scales_linearly(unit: &str) {
        let key = fake_aws();
        let work = |bytes: usize| {
            let text = format!("{} {key} end", unit.repeat(bytes / unit.len()));
            for out in [Scrubber::scrub(&text), Scrubber::redact_for_log(&text)] {
                assert!(!out.contains(&key), "{unit:?}");
            }
        };
        work(1 << 16);
        assert_scales_linearly(&work, 1 << 13);
    }

    #[test]
    fn an_escape_in_a_quoted_value_with_spaces_masks_the_whole_value() {
        let text = "{\"password\": \"my secret \x1b[31mphrase here\x1b[0m\", \"n\": 1}";
        let out = Scrubber::scrub(text);
        assert!(
            !out.contains("phrase") && !out.contains("my secret"),
            "{out:?}"
        );
        assert!(out.contains("\"n\": 1"), "{out:?}");
    }

    #[test]
    fn osc_ended_by_st_and_private_mode_csi_do_not_hide_a_token() {
        // Raw sequences, and the JSON-escaped forms the gateway reads on a JSON-RPC line (an ST is ESC and a
        // backslash, which JSON writes as \u001b\\).
        let raw = ["\x1b]0;title\x1b\\", "\x1b[?25l", "\x1b[?1049h"];
        let json = ["\\u001b]0;x\\u001b\\\\", "\\u001b[?25l", "\\u001b[?1049h"];
        for secret in [fake_aws(), fake_ghp(), fake_stripe()] {
            let mid = secret.len() / 2;
            for seq in raw.iter().chain(json.iter()) {
                let cases = [
                    format!("k {seq}{secret} e"),
                    format!("k {}{seq}{} e", &secret[..mid], &secret[mid..]),
                ];
                for text in &cases {
                    for out in [Scrubber::scrub(text), Scrubber::redact_for_log(text)] {
                        assert!(!leaks(&out, &secret), "{text:?} -> {out:?}");
                    }
                }
                let line = format!(
                    r#"{{"jsonrpc":"2.0","result":{{"text":"k {}{seq}{}"}}}}"#,
                    &secret[..mid],
                    &secret[mid..]
                );
                if seq.starts_with("\\u") {
                    let out = Scrubber::scrub(&line);
                    assert!(!leaks(&out, &secret), "{line:?} -> {out:?}");
                    serde_json::from_str::<serde_json::Value>(&out).expect("still valid JSON");
                }
            }
        }
    }

    #[test]
    fn a_lone_escape_or_an_incomplete_sequence_does_not_hide_a_token() {
        // ESC raw, then the text forms (JSON \u001b, \x1b, octal \033).
        let escs = ["\x1b", "\\u001b", "\\x1b", "\\033"];
        for secret in [fake_aws(), fake_ghp(), fake_stripe()] {
            let mut cases = Vec::new();
            for e in escs {
                cases.push(format!("k {e}{secret} e"));
                for off in [1, 4, 8, 9, 12, secret.len() - 1] {
                    cases.push(format!("k {}{e}{} e", &secret[..off], &secret[off..]));
                }
            }
            for tail in ["\x1b[", "\x1b]0;x", "\\u001b[", "\\u001b]0;x", "\x1b[1;"] {
                cases.push(format!("k {secret} e {tail}"));
            }
            for tail in ["\x1b[", "\x1b]0;x"] {
                cases.push(format!("k {}\x1b{}{tail}", &secret[..9], &secret[9..]));
            }
            for text in &cases {
                for out in [Scrubber::scrub(text), Scrubber::redact_for_log(text)] {
                    assert!(!leaks(&out, &secret), "{text:?} -> {out:?}");
                }
            }
        }
        let plain = "a \x1b b \x1b[ c";
        assert_eq!(Scrubber::scrub(plain), plain);
    }

    #[test]
    fn terminal_escapes_are_kept_when_nothing_is_masked() {
        let text = "build \x1b[31mok\x1b[0m in 3s \x1b]0;title\x07done \\u001b[0m";
        assert_eq!(Scrubber::scrub(text), text);
        assert_eq!(Scrubber::redact_for_log(text), text);
    }

    #[test]
    fn glued_assignments_with_one_escape_do_not_panic() {
        // Texts that made the chain lose its place (a later match ending inside an earlier replacement): every value
        // the plain text masks stays masked, and nothing panics.
        let rows = [
            "\x1b[0mpassword: DwZW7QVCJAJmzmPsVmAuthorization: Bearer j4v232pkjc383QDqZALWJ0jyXI9cRgZMV0jy3Wzc id 123-45-3070 end",
            "api_key=2hKpoTeTqv4RqxEnW5IbAuthorization: Bearer s7alOLGxCz2XMB6BoxyVeLM90zuhwFeFGV0NijkB id 123-45-6769\x1b[1m end",
            "\x1b[0m password: BAJQR8VG7mzuZixu1QAuthorization: Bearer 9K76bO5yheps1Mrw1Sv4hShsTMnQzG5iHyfarQF6 id 123-45-5058 end",
        ];
        for text in rows {
            let plain = ansi_re().replace_all(text, "").into_owned();
            for (p, e) in [
                (Scrubber::scrub(&plain), Scrubber::scrub(text)),
                (
                    Scrubber::redact_for_log(&plain),
                    Scrubber::redact_for_log(text),
                ),
            ] {
                let e = ansi_re().replace_all(&e, "").into_owned();
                for w in plain.split(|c: char| !c.is_ascii_alphanumeric() && c != '-') {
                    if w.len() >= 11 && !p.contains(w) {
                        assert!(!e.contains(w), "{text:?} -> {e:?}");
                    }
                }
                assert!(e.ends_with(" end"), "{text:?} -> {e:?}");
            }
        }
    }

    #[test]
    fn a_step_that_rewrites_part_of_an_earlier_mask_keeps_the_positions() {
        // A bearer value glued to the end of a password value: the bearer step matches inside the text the
        // password step already replaced. Without splitting the runs there, every later position shifts and the
        // chain slices the wrong range. No panic, every value the plain text masks stays masked, and the text
        // after the masks keeps its place.
        let rows = [
            "password: DwZW7QVCJAJmzmPsVmAuthorization: Bearer j4v232pkjc383QDqZALWJ0jyXI9cRgZMV0jy3Wzc id 123-45-3070",
            "api_key=2hKpoTeTqv4RqxEnW5IbAuthorization: Bearer s7alOLGxCz2XMB6BoxyVeLM90zuhwFeFGV0NijkB id 123-45-6769",
        ];
        for row in rows {
            for mail in ["dev@example.com", "dev\u{ff20}example.com"] {
                let body = format!("{row} mail {mail} end");
                let plain = Scrubber::scrub(&body);
                for text in [format!("{body}\x1b[0m"), format!("\x1b[1m{body}")] {
                    for out in [Scrubber::scrub(&text), Scrubber::redact_for_log(&text)] {
                        let out = ansi_re().replace_all(&out, "").into_owned();
                        assert!(out.ends_with(" end"), "{text:?} -> {out:?}");
                        for w in body.split(|c: char| !c.is_ascii_alphanumeric() && c != '-') {
                            if w.len() >= 11 && !plain.contains(w) {
                                assert!(!out.contains(w), "{text:?} -> {out:?}");
                            }
                        }
                    }
                }
            }
        }
    }

    const LOG_REDACTION_FAILED: &str = "[LOG_REDACTION_FAILED]";

    #[test]
    fn join_bad_edits_never_covers_less() {
        let e = |a: usize, b: usize| (a, b, "#".to_string());
        // overlapping: joined with the previous edit, keeping its replacement
        assert_eq!(
            join_bad_edits("abcdefgh", vec![e(0, 4), e(2, 6)]),
            vec![e(0, 6)]
        );
        // starts before every earlier edit: joined with all of them
        assert_eq!(
            join_bad_edits("abcdefgh", vec![e(2, 3), e(4, 5), e(1, 6)]),
            vec![e(1, 6)]
        );
        // reversed and past the end
        assert_eq!(join_bad_edits("abcdefgh", vec![e(5, 2)]), vec![e(2, 5)]);
        assert_eq!(join_bad_edits("abc", vec![e(1, 9)]), vec![e(1, 3)]);
        // a bound inside a character widens to the whole character
        assert_eq!(join_bad_edits("a\u{e9}b", vec![e(2, 2)]), vec![e(1, 3)]);
        // valid edits are kept as they are
        assert_eq!(
            join_bad_edits("abcdefgh", vec![e(0, 2), e(2, 4), e(6, 8)]),
            vec![e(0, 2), e(2, 4), e(6, 8)]
        );
    }

    #[test]
    fn seeded_fuzz_of_email_phone_and_escape_fragments_never_panics() {
        const FRAGMENTS: [&str; 24] = [
            "a",
            "b.co",
            "@",
            "\u{ff20}",
            "+14155552671",
            "d.co",
            "user",
            ".",
            "-",
            "_",
            "%",
            "\\n",
            "\\t",
            "\\u0061",
            "\\u0040",
            "\\",
            "\"",
            " ",
            "\u{e9}",
            "\u{1f600}",
            "x@example.com",
            "555-0100",
            "token=",
            "\n",
        ];
        // Small deterministic generator (xorshift), so a failure reproduces from the seed.
        let mut state: u64 = 0x9e37_79b9_7f4a_7c15;
        let mut next = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };
        for _ in 0..20_000 {
            let n = (next() % 12) as usize + 1;
            let text: String = (0..n)
                .map(|_| FRAGMENTS[(next() % FRAGMENTS.len() as u64) as usize])
                .collect();
            let scrubbed = std::panic::catch_unwind(|| Scrubber::scrub(&text));
            assert!(scrubbed.is_ok(), "scrub panicked on {text:?}");
            let logged = std::panic::catch_unwind(|| Scrubber::redact_for_log(&text));
            assert!(logged.is_ok(), "redact_for_log panicked on {text:?}");
            let spans = email_spans(&text);
            for w in spans.windows(2) {
                assert!(w[0].1 <= w[1].0, "{text:?} {spans:?}");
            }
        }
    }

    #[test]
    fn email_shaped_strings_sharing_characters_do_not_panic() {
        // The local part of the second address walks back over the end of the first one.
        for text in [
            "a@b.co+14155552671c@d.co",
            "a\u{ff20}b.co+14155552671c\u{ff20}d.co",
            "a@b.co+c@d.co",
            "x@y.zz.q@w.org",
        ] {
            let _ = Scrubber::scrub(text);
            let logged = Scrubber::redact_for_log(text);
            assert!(!logged.contains(LOG_REDACTION_FAILED), "{text:?}");
        }
        let out = Scrubber::scrub("a@b.co+c@d.co tail");
        assert!(!out.contains('@'), "{out}");
        assert!(out.ends_with(" tail"), "{out}");
    }

    #[test]
    fn email_spans_are_ordered_and_disjoint() {
        let spans = email_spans("a@b.co+14155552671c@d.co and e@f.org");
        for w in spans.windows(2) {
            assert!(w[0].1 <= w[1].0, "{spans:?}");
        }
        assert!(spans.iter().all(|&(s, e)| s < e), "{spans:?}");
    }

    #[test]
    fn span_edits_join_overlapping_or_reversed_ranges() {
        let ranges = |spans: &[(usize, usize)]| -> Vec<(usize, usize)> {
            span_edits(spans, "#")
                .iter()
                .map(|&(a, b, _)| (a, b))
                .collect()
        };
        assert_eq!(ranges(&[(0, 6), (2, 4)]), [(0, 6)]);
        assert_eq!(ranges(&[(2, 8), (0, 6)]), [(0, 8)]);
        assert_eq!(ranges(&[(5, 2)]), []);
        assert_eq!(ranges(&[(0, 3), (3, 5)]), [(0, 3), (3, 5)]);
        assert!(edits_are_valid(
            &span_edits(&[(4, 9), (0, 5), (7, 7), (12, 3)], "#"),
            20
        ));
    }

    #[test]
    fn scrub_checked_returns_the_scrubbed_text() {
        assert_eq!(
            Scrubber::scrub_checked("mail a@example.com"),
            Some("mail [EMAIL_REDACTED]".to_string())
        );
    }

    #[test]
    fn personal_data_kept_apart_by_an_escape_is_masked_and_never_panics() {
        // The view without escapes joins pieces that were apart; the spans found there can overlap.
        let esc = ["\x1b[0m", "\x1b[31m", "\x1b]0;t\x07"];
        for at in ["@", "\u{ff20}"] {
            let a = format!("dev{at}example.com");
            let b = format!("c{at}d.co");
            for e in esc {
                let rows = [
                    format!("{a}{e}+14155550100{a}"),
                    format!("mail a{at}b.co{e}+14155550100{b} end"),
                    format!("a{at}b.co{e}123-45-6789{e}a{at}b.co +{e}"),
                    format!("{a}{e}ops{at}example.org"),
                ];
                for text in &rows {
                    for out in [Scrubber::scrub(text), Scrubber::redact_for_log(text)] {
                        assert_ne!(out, "[LOG_REDACTION_FAILED]", "{text:?}");
                        if at == "@" {
                            assert!(
                                !out.contains("example.") && !out.contains("b.co"),
                                "{text:?} -> {out:?}"
                            );
                        }
                    }
                    assert!(Scrubber::scrub_checked(text).is_some(), "{text:?}");
                }
            }
        }
    }

    #[test]
    fn seeded_personal_data_joined_by_escapes_never_panics() {
        let pieces = [
            "dev@example.com",
            "a@b.co",
            "c@d.co",
            "ops@example.org",
            "dev\u{ff20}example.com",
            "a\u{ff20}b.co",
            "+14155550100",
            "(415) 555-0100",
            "415-555-0100",
            "4111111111111111",
            "4111 1111 1111 1111",
            "123-45-6789",
            "user.name",
            "x",
        ];
        let escapes = [
            "",
            "",
            "\x1b[0m",
            "\x1b[31m",
            "\x1b[1;32m",
            "\x1b]0;t\x07",
            "\x1b",
            "\x1b[m",
        ];
        let glue = ["", "", " ", "+", "-", "."];
        let mut g = Lcg(9747);
        let mut failures = Vec::new();
        for _ in 0..40_000 {
            let mut text = String::new();
            for _ in 0..2 + g.next(4) {
                text.push_str(pieces[g.next(pieces.len())]);
                text.push_str(escapes[g.next(escapes.len())]);
                text.push_str(glue[g.next(glue.len())]);
            }
            // redact_for_log catches its own panic and returns the marker, so check the marker too.
            let ok = std::panic::catch_unwind(|| {
                (Scrubber::scrub(&text), Scrubber::redact_for_log(&text))
            })
            .is_ok_and(|(_, logged)| !logged.contains(LOG_REDACTION_FAILED));
            if !ok {
                failures.push(text);
            }
        }
        assert!(
            failures.is_empty(),
            "{} panics, first {:?}",
            failures.len(),
            failures.first()
        );
    }

    /// A seeded generator for the glued-text test.
    struct Lcg(u64);
    impl Lcg {
        fn next(&mut self, n: usize) -> usize {
            self.0 = self
                .0
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((self.0 >> 33) as usize) % n
        }
        fn fake(&mut self, n: usize) -> String {
            const ALNUM: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
            (0..n)
                .map(|_| ALNUM[self.next(ALNUM.len())] as char)
                .collect()
        }
    }

    #[test]
    fn seeded_glued_texts_with_an_escape_never_panic_or_mask_less() {
        let mut g = Lcg(31337);
        let mut bad = Vec::new();
        for _ in 0..1500 {
            let mut parts: Vec<String> = Vec::new();
            let mut values: Vec<String> = Vec::new();
            for _ in 0..2 + g.next(4) {
                let (name, value, close) = match g.next(10) {
                    0 => ("api_key=", g.fake(20), ""),
                    1 => ("\"token\": \"", g.fake(22), "\""),
                    2 => ("password=", g.fake(18), ""),
                    3 => ("", format!("ghp_{}", g.fake(36)), ""),
                    4 => ("", format!("AKIA{}", g.fake(16).to_uppercase()), ""),
                    5 => ("Authorization: Bearer ", g.fake(40), ""),
                    6 => (" id ", "123-45-6789".to_string(), ""),
                    7 => (" mail ", "dev@example.com".to_string(), ""),
                    8 => (" card ", "4111 1111 1111 1111".to_string(), ""),
                    _ => ("secret: ", g.fake(24), ""),
                };
                parts.push(format!("{name}{value}{close}"));
                if value.len() >= 11 {
                    values.push(value);
                }
            }
            let plain = parts.concat();
            let at = g.next(parts.len() + 1);
            let esc = ["\x1b[0m", "\x1b[1m", "\x1b[31m"][g.next(3)];
            parts.insert(at, esc.to_string());
            let text = parts.concat();
            if Scrubber::redact_for_log(&text).contains(LOG_REDACTION_FAILED) {
                bad.push(format!("{text:?} -> log redaction failed"));
            }
            for (p, e) in [
                (Scrubber::scrub(&plain), Scrubber::scrub(&text)),
                (
                    Scrubber::redact_for_log(&plain),
                    Scrubber::redact_for_log(&text),
                ),
            ] {
                let e = ansi_re().replace_all(&e, "").into_owned();
                for v in &values {
                    if !p.contains(v.as_str()) && e.contains(v.as_str()) {
                        bad.push(format!("{text:?} -> {v}"));
                    }
                }
            }
        }
        assert!(
            bad.is_empty(),
            "{} values: {:?}",
            bad.len(),
            &bad[..bad.len().min(5)]
        );
    }

    #[test]
    fn a_csi_cut_off_by_the_next_escape_does_not_hide_a_key() {
        // A terminal drops a CSI that the next escape cuts off (`ESC[3` then `ESC[0m`), so the key reads whole.
        for secret in [fake_aws(), fake_ghp(), fake_stripe()] {
            for cut in ["\x1b[3", "\x1b[", "\x1b[1;", "\\u001b[3"] {
                let text = format!("k {}{cut}\x1b[0m{} end", &secret[..8], &secret[8..]);
                for out in [Scrubber::scrub(&text), Scrubber::redact_for_log(&text)] {
                    assert!(!leaks(&out, &secret), "{text:?} -> {out:?}");
                }
            }
        }
    }

    #[test]
    fn an_osc_opener_with_no_terminator_is_a_lone_introducer() {
        // A C1 OSC introducer with no terminator must not take the rest of the text as its body: a key split by it
        // is joined in the view without sequences.
        for secret in [fake_aws(), fake_ghp(), fake_stripe()] {
            for opener in ["\u{9d}", "\\u009d"] {
                let text = format!("k {}{opener}{} end", &secret[..8], &secret[8..]);
                for out in [Scrubber::scrub(&text), Scrubber::redact_for_log(&text)] {
                    assert!(!leaks(&out, &secret), "{text:?} -> {out:?}");
                }
            }
        }
    }

    // A named value the api pattern rewrites (`name=value` becomes `name: [SECRET_REDACTED]`), assembled at runtime.
    fn named(name: &str) -> String {
        format!("{name}={}", "Zk3x9Qp7Lm2Vt8Rw")
    }

    #[test]
    fn the_escape_views_never_mask_less_than_the_plain_pass() {
        // A value only the plain pass masks (the view without sequences glues a digit to it), next to a value the
        // api pattern rewrites, on both paths.
        let esc = "\x1b[0m";
        for name in ["api_key", "password"] {
            let cases = [
                format!("pay 4111 1111 1111 1111{esc}7 {}", named(name)),
                format!("id 123-45-6789{esc}1 {}", named(name)),
            ];
            for text in &cases {
                for out in [Scrubber::scrub(text), Scrubber::redact_for_log(text)] {
                    assert!(
                        !out.contains("4111 1111 1111 1111") && !out.contains("123-45-6789"),
                        "{text:?} -> {out:?}"
                    );
                    assert!(!out.contains("Zk3x9Qp7Lm2Vt8Rw"), "{text:?} -> {out:?}");
                }
            }
        }
        let diff = format!(
            "key: \x1b[31m{}\x1b[m\x1b[32m{}\x1b[m {}",
            fake_aws(),
            fake_aws2(),
            named("password")
        );
        for out in [Scrubber::scrub(&diff), Scrubber::redact_for_log(&diff)] {
            assert!(
                !leaks(&out, &fake_aws()) && !leaks(&out, &fake_aws2()),
                "{out:?}"
            );
        }
    }

    #[test]
    fn sequences_outside_a_masked_span_stay_in_place() {
        let text = format!(
            "\x1b[32mok\x1b[0m build {} \x1b[1mdone\x1b[0m",
            named("password")
        );
        let want = "\x1b[32mok\x1b[0m build password: [SECRET_REDACTED] \x1b[1mdone\x1b[0m";
        assert_eq!(Scrubber::scrub(&text), want);
        assert_eq!(Scrubber::redact_for_log(&text), want);
    }

    #[test]
    fn escapes_around_a_text_give_the_plain_result_around_them() {
        let plain = [
            format!("contact dev@example.com {}", named("api_key")),
            format!("pay 4111 1111 1111 1111 id 123-45-6789 {}", named("token")),
            format!(
                "{{\"password\": \"my secret phrase here\", \"k\": \"{}\"}}",
                fake_aws()
            ),
            format!("Authorization: Bearer {} and {}", fake_ghp(), fake_stripe()),
            "nothing to mask here".to_string(),
        ];
        for t in &plain {
            for (out, want) in [
                (
                    Scrubber::scrub(&format!("\x1b[1m {t} \x1b[0m")),
                    Scrubber::scrub(t),
                ),
                (
                    Scrubber::redact_for_log(&format!("\x1b[1m {t} \x1b[0m")),
                    Scrubber::redact_for_log(t),
                ),
            ] {
                assert_eq!(out, format!("\x1b[1m {want} \x1b[0m"), "{t:?}");
            }
        }
    }

    #[test]
    fn a_long_run_of_introducers_stays_linear() {
        // Each introducer alone (C1 OSC U+009D included), and openers with no end: every OSC body stops at the next
        // introducer, so a run of them costs one step each.
        for unit in [
            "\u{9d}", "\u{9b}", "\x1b", "\x1b]", "\x1b[", "\u{9d}a", "\\u009d", "\\u001b]",
        ] {
            escape_run_scales_linearly(unit);
        }
    }

    #[test]
    fn a_key_cut_by_a_break_and_a_color_code_is_masked() {
        // A key cut in two by a line break, with escape sequences in front of it, inside it or at the break: as
        // text, and in a JSON string, where the break and the escape are written as JSON escapes.
        for secret in [fake_aws(), fake_ghp(), fake_stripe()] {
            for at in [9, 14, secret.len() - 3] {
                let (a, b) = secret.split_at(at);
                let rows = [
                    format!("k \x1b[31m{a}\n{b} end"),
                    format!("k \x1b[31m{a}\x1b[0m\n\x1b[31m{b}\x1b[0m end"),
                    format!("k {}\x1b[1m{}\n{b} end", &a[..3], &a[3..]),
                    format!("k {a}\n\x1b]0;t\x07{b} end"),
                ];
                for text in &rows {
                    let line = serde_json::json!({"n": 1, "text": text, "z": [true]}).to_string();
                    for input in [text, &line] {
                        for out in [Scrubber::scrub(input), Scrubber::redact_for_log(input)] {
                            let joined = out.replace("\\n", "").replace('\n', "");
                            assert!(!leaks(&joined, &secret), "{input:?} -> {out:?}");
                            assert!(out.contains("[SECRET_REDACTED]"), "{out:?}");
                        }
                    }
                    let out = Scrubber::redact_for_log(&line);
                    let v: serde_json::Value =
                        serde_json::from_str(&out).expect("still valid JSON");
                    assert_eq!((&v["n"], &v["z"][0]), (&1.into(), &true.into()), "{out:?}");
                }
            }
        }
    }

    #[test]
    fn a_secret_on_the_line_after_a_complete_key_is_masked() {
        // Joining a cut key must not take the first characters of a secret that starts on the next line.
        let value = ["Zk3x9Qp7", "Lm2Vt8Rw"].concat();
        let next = [
            (fake_stripe(), fake_stripe()),
            (fake_ghp(), fake_ghp()),
            ("ab12@example.com".to_string(), "example.com".to_string()),
            (format!("password={value}"), value),
        ];
        for key in [fake_ghp(), fake_stripe()] {
            for (second, secret) in &next {
                for sep in ["\n", "\r\n", "\u{200d}\n", "\x1b[0m\n\x1b[31m"] {
                    let text = format!("k {key}{sep}{second} end");
                    let line = serde_json::json!({"n": 1, "text": text}).to_string();
                    for input in [&text, &line] {
                        for out in [Scrubber::scrub(input), Scrubber::redact_for_log(input)] {
                            assert!(!leaks(&out, &key), "{input:?} -> {out:?}");
                            assert!(!leaks(&out, secret), "{input:?} -> {out:?}");
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn a_json_string_with_color_codes_keeps_what_the_line_reading_masks() {
        // The strings of a JSON line are rewritten before the line is read: what each view finds in one string is
        // united with what the others find there, and the rest of the line stays as it was.
        let key = fake_ghp();
        let line = format!(
            r#"{{"a":"one\n\u001b[31m{key}\u001b[0m caf\u00e9 \/ {{}}","password":"\u001b[1mZk3x9Qp7Lm2Vt8Rw","mail":"x\ndev\u0040example.com"}}"#
        );
        for out in [Scrubber::scrub(&line), Scrubber::redact_for_log(&line)] {
            assert!(!leaks(&out, &key), "{out:?}");
            assert!(!out.contains("Zk3x9Qp7Lm2Vt8Rw"), "{out:?}");
            assert!(!out.contains("example.com"), "{out:?}");
            let v: serde_json::Value = serde_json::from_str(&out).expect("still valid JSON");
            assert!(
                v["a"].as_str().unwrap().ends_with(" caf\u{e9} / {}"),
                "{out:?}"
            );
        }
    }

    #[test]
    fn a_json_literal_maps_back_to_its_source() {
        for (literal, text) in [
            (r#""""#, ""),
            (r#""ab""#, "ab"),
            (r#""a\n\u00e9\ud83d\ude00\/z""#, "a\n\u{e9}\u{1f600}/z"),
            ("\"\u{e9}\u{1f600}\"", "\u{e9}\u{1f600}"),
        ] {
            assert_eq!(serde_json::from_str::<String>(literal).unwrap(), text);
            let map = json_literal_map(literal, text).expect("a map");
            assert_eq!(map.len(), text.len() + 1);
            assert_eq!(*map.last().unwrap(), literal.len() - 1);
            for (i, c) in text.char_indices() {
                let source = &literal[map[i]..map[i + c.len_utf8()]];
                let decoded: String = serde_json::from_str(&format!("\"{source}\"")).unwrap();
                assert_eq!(decoded, c.to_string());
            }
        }
        assert!(json_literal_map(r#""ab""#, "abc").is_none());
        assert!(json_literal_map(r#""abc""#, "ab").is_none());
    }

    #[test]
    fn rewriting_a_json_string_gives_the_literal_of_its_redacted_text() {
        // One edit per part, and the result is the string encoded again as a whole.
        let text = "caf\u{e9} / \u{1f600} \t dev@example.com\n\u{7f}\u{1} end";
        let literal =
            r#""caf\u00E9 \/ \ud83d\ude00 \t dev\u0040example.com\n\u007f\u0001 \u0065nd""#;
        assert_eq!(serde_json::from_str::<String>(literal).unwrap(), text);
        let line = format!("[{literal}, \"b\"]");
        let edits = json_string_edits(&line, |s| scrub_json_string(s, true));
        assert!(edits_are_valid(&edits, line.len()));
        let want = serde_json::Value::from(Scrubber::scrub(text)).to_string();
        assert_eq!(
            Tracked::new(&line).apply(edits).text,
            format!("[{want}, \"b\"]")
        );
    }

    use super::*;

    #[test]
    fn test_scrub_email() {
        let input = "Contact user@example.com for help";
        let scrubbed = Scrubber::scrub(input);
        assert!(scrubbed.contains("[EMAIL_REDACTED]"));
        assert!(!scrubbed.contains("user@example.com"));
    }

    #[test]
    fn test_scrub_api_key() {
        // Placeholder value chosen with deliberately low character variety:
        // secret scanners (gitleaks generic-api-key) skip it as a non-secret,
        // while the scrubber regex still matches any 8+ char assignment.
        let input = "api_key=fakekeyfakekeyfakekey";
        let scrubbed = Scrubber::scrub(input);
        assert!(scrubbed.contains("[SECRET_REDACTED]"));
        assert!(!scrubbed.contains("fakekeyfakekeyfakekey"));
    }

    #[test]
    fn test_scrub_json_member() {
        // Fake, random-looking values only.
        let v = "zn_FAKEabcdef0123456789abcdef";
        for input in [
            format!(r#"{{"api_key":"{v}"}}"#),
            format!(r#"{{"api_key" : "{v}"}}"#),
            format!(r#"{{"api_key": "{v}"}}"#),
            format!(r#"{{"password":"{v}","x":1}}"#),
            format!("{{'api_key': '{v}'}}"),
            format!(r#"{{"token": {v}}}"#),
            format!(r#"{{"body":"{{\"api_key\":\"{v}\"}}"}}"#),
        ] {
            let scrubbed = Scrubber::scrub(&input);
            assert!(
                scrubbed.contains("[SECRET_REDACTED]"),
                "{input} -> {scrubbed}"
            );
            assert!(!scrubbed.contains(v), "{input} -> {scrubbed}");
            assert!(Scrubber::contains_pii(&input), "{input}");
        }
        // The quotes stay, so a redacted JSON object is still JSON.
        assert_eq!(
            Scrubber::scrub(&format!(r#"{{"api_key":"{v}","n":1}}"#)),
            r#"{"api_key": "[SECRET_REDACTED]","n":1}"#
        );
        // Plain assignments keep their old output.
        assert_eq!(
            Scrubber::scrub(&format!("api_key=\"{v}\"")),
            "api_key: [SECRET_REDACTED]"
        );
    }

    #[test]
    fn test_json_member_negatives() {
        // A name that is not in the list, and a value under the 8-character minimum.
        for input in [
            r#"{"color":"zn_FAKEabcdef0123456789abcdef"}"#,
            r#"{"api_key":"abc123"}"#,
            r#"{"api_key": ""}"#,
            r#"{"api_key_count": 3}"#,
        ] {
            assert_eq!(Scrubber::scrub(input), input);
            assert!(!Scrubber::contains_pii(input), "{input}");
        }
    }

    #[test]
    fn test_scrub_escaped_quotes_in_json_string() {
        // A shell command inside a JSON string: the quotes around the value are escaped.
        let v = "zn_FAKEabcdef0123456789abcdef";
        let input = format!(r#"{{"command":"export api_key=\"{v}\" && run"}}"#);
        let out = Scrubber::scrub(&input);
        assert!(!out.contains(v), "{out}");
        assert_eq!(
            out,
            r#"{"command":"export api_key: [SECRET_REDACTED] && run"}"#
        );
        let input = format!(r#"{{"command":"curl -d password=\"{v}\""}}"#);
        assert!(!Scrubber::scrub(&input).contains(v));
    }

    #[test]
    fn test_scrub_authorization_header() {
        // Fake, random-looking tokens only.
        let t = "Zk8Qw3Lm9Xv2Rt7Yp4Nb";
        for input in [
            format!("Authorization: Bearer {t}"),
            format!("curl -H \"Authorization: Bearer {t}\" https://example.com/"),
            format!("authorization:bearer {t}"),
            format!(r#"{{"Authorization":"Bearer {t}"}}"#),
            format!(r#"{{"cmd":"curl -H \"Authorization: Bearer {t}\""}}"#),
            "Authorization: Basic dXNlcjpwYXNzd29yZDEyMw==".to_string(),
            format!("Proxy-Authorization: Bearer {t}"),
        ] {
            let out = Scrubber::scrub(&input);
            assert!(out.contains("[SECRET_REDACTED]"), "{input} -> {out}");
            assert!(
                !out.contains(t) && !out.contains("dXNlcjpwYXNzd29yZDEyMw"),
                "{input} -> {out}"
            );
        }
        assert_eq!(
            Scrubber::scrub(&format!("Authorization: Bearer {t}.")),
            "Authorization: Bearer [SECRET_REDACTED]."
        );
        // Stable on a second pass.
        let once = Scrubber::scrub(&format!("Authorization: Bearer {t}"));
        assert_eq!(Scrubber::scrub(&once), once);
    }

    #[test]
    fn test_authorization_header_negatives() {
        // Placeholders, references, short values and words are not credentials.
        for input in [
            "Authorization: Bearer token",
            "Authorization: Bearer your_token_here",
            "Authorization: Bearer ${API_TOKEN}",
            "Authorization: Bearer $TOKEN_VALUE",
            "Authorization: Bearer <token>",
            "Authorization: Bearer abcdefghijkl",
            "Authorization: Bearer xxxxxxxxxxxx",
            "Authorization: Bearer process.env.AUTH_TOKEN_X",
            "Bearer tokens expire after an hour",
        ] {
            assert_eq!(Scrubber::scrub(input), input);
        }
    }

    #[test]
    fn test_scrub_shell_split_value() {
        // The shell joins 'a''b' and a""b into one word, so no half may stay readable.
        for input in [
            "api_key='fakeSecret''Value1234'",
            "api_key=fakeSecret\"\"Value1234",
            "api_key=\"fakeSecret\"\"Value1234\"",
            "api_key='fakeSecret'\"Value1234\"'Tail5678'",
            "export api_key=fakeSecret''Value1234 && run",
        ] {
            let out = Scrubber::scrub(input);
            assert!(
                !out.contains("Value1234") && !out.contains("fakeSecret"),
                "{input} -> {out}"
            );
            assert!(!out.contains("Tail5678"), "{input} -> {out}");
            assert!(out.contains("[SECRET_REDACTED]"), "{input} -> {out}");
            assert_eq!(Scrubber::scrub(&out), out);
        }
        assert_eq!(
            Scrubber::scrub("export api_key=fakeSecret''Value1234 && run"),
            "export api_key: [SECRET_REDACTED] && run"
        );
        // A quoted value followed by other words or members is untouched.
        assert_eq!(
            Scrubber::scrub(r#"api_key="fakeSecret1" "other""#),
            r#"api_key: [SECRET_REDACTED] "other""#
        );
        assert_eq!(
            Scrubber::scrub(r#"{"api_key":"fakeSecret1","n":"v"}"#),
            r#"{"api_key": "[SECRET_REDACTED]","n":"v"}"#
        );
    }

    #[test]
    fn test_adjacent_phone_numbers_are_redacted_in_one_pass() {
        // Same case as the idempotence test of the scrubber fuzz target.
        let once = Scrubber::scrub("+14155552671+14155552671");
        assert_eq!(once, "[PHONE_REDACTED][PHONE_REDACTED]");
        assert_eq!(Scrubber::scrub(&once), once);
        assert_eq!(
            Scrubber::scrub("+14155552671+14155552671+14155552671"),
            "[PHONE_REDACTED][PHONE_REDACTED][PHONE_REDACTED]"
        );
        // Separated numbers were already stable; a number glued to letters stays alone.
        for input in ["+14155552671 +14155552671", "+14155552671,+14155552671"] {
            let once = Scrubber::scrub(input);
            assert_eq!(once, input.replace("+14155552671", "[PHONE_REDACTED]"));
            assert_eq!(Scrubber::scrub(&once), once);
        }
        assert_eq!(Scrubber::scrub("a+14155552671"), "a+14155552671");
    }

    #[test]
    fn test_quoted_value_is_redacted_whole_and_json_stays_valid() {
        // Fake values with characters outside a plain token class: the whole value goes and the
        // output still parses as JSON.
        for value in [
            "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
            "fakeSecret+Value+1234+abcdef",
            "fakeSecretValue1234abcdefgh==",
            "fake.Secret@example.invalid!Value1234",
        ] {
            for key in ["api_key", "password", "token", "secret_key"] {
                let input = format!(r#"{{"{key}":"{value}","n":"v"}}"#);
                let out = Scrubber::scrub(&input);
                assert!(!out.contains(&value[4..]), "{input} -> {out}");
                assert_eq!(
                    out,
                    format!(r#"{{"{key}": "[SECRET_REDACTED]","n":"v"}}"#),
                    "{input}"
                );
                serde_json::from_str::<serde_json::Value>(&out).expect("valid JSON");
                assert_eq!(Scrubber::scrub(&out), out);
            }
            // Single quotes and an escaped JSON string.
            let out = Scrubber::scrub(&format!("{{'password': '{value}'}}"));
            assert_eq!(out, "{'password': '[SECRET_REDACTED]'}");
            let out = Scrubber::scrub(&format!(r#"{{"cmd":"x \"api_key\":\"{value}\" y"}}"#));
            assert!(!out.contains(&value[4..]), "{out}");
            serde_json::from_str::<serde_json::Value>(&out).expect("valid JSON");
        }
        // A JSON-RPC line with such a password stays a valid request after scrubbing.
        let line = r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"arguments":{"password":"a/b+c=d@fakeValue1234"}}}"#;
        let out = Scrubber::scrub(line);
        assert!(!out.contains("fakeValue1234"), "{out}");
        let v: serde_json::Value = serde_json::from_str(&out).expect("valid JSON");
        assert_eq!(v["method"], "tools/call");
    }

    #[test]
    fn test_secret_at_end_of_json_string_keeps_json_valid() {
        // The quote that closes the JSON string must stay, even when the value has `/`, `+`, `=`.
        let v = "Zk8Qw3Lm9Xv2/Rt7Yp4Nb+==";
        let w = "fakeSecret+Value+1234+abcdef";
        for (input, secret) in [
            (
                format!(r#"{{"command":"curl https://example.com?token={v}"}}"#),
                v,
            ),
            (format!(r#"["token={w}","x"]"#), w),
            (format!(r#"{{"a":"x token={w}","b":"y"}}"#), w),
            (format!(r#"{{"cmd":"run api_key={v}","n":1}}"#), v),
            (format!(r#"{{"cmd":"run password={v}\n"}}"#), v),
        ] {
            let out = Scrubber::scrub(&input);
            assert!(!out.contains(secret), "{input} -> {out}");
            assert!(out.contains("[SECRET_REDACTED]"), "{input} -> {out}");
            serde_json::from_str::<serde_json::Value>(&out)
                .unwrap_or_else(|e| panic!("{input} -> {out}: {e}"));
            assert_eq!(Scrubber::scrub(&out), out);
        }
        // A benign JSON string with `token=` in it stays valid JSON too.
        let out = Scrubber::scrub(r#"{"path":"/v1/token=refresh/endpoint"}"#);
        serde_json::from_str::<serde_json::Value>(&out).expect("valid JSON");
        // Shell-split pieces still go.
        let out = Scrubber::scrub(r#"{"cmd":"export api_key='fakeSecret''Value1234' && run"}"#);
        assert!(
            !out.contains("Value1234") && !out.contains("fakeSecret"),
            "{out}"
        );
    }

    #[test]
    fn test_quoted_value_needs_its_closing_quote() {
        // An apostrophe inside a double-quoted value is part of the value.
        let input = r#"{"password":"abcdefgh'xyz123","n":1}"#;
        let out = Scrubber::scrub(input);
        assert_eq!(out, r#"{"password": "[SECRET_REDACTED]","n":1}"#);
        serde_json::from_str::<serde_json::Value>(&out).expect("valid JSON");
        let out = Scrubber::scrub(r#"{'password': 'abcdefg"hij123'}"#);
        assert_eq!(out, r#"{'password': '[SECRET_REDACTED]'}"#);
        // A quoted value with spaces is redacted whole, up to its closing quote.
        let input = r#"{"password":"abcdefgh ijk lmn","n":1}"#;
        let out = Scrubber::scrub(input);
        assert_eq!(out, r#"{"password": "[SECRET_REDACTED]","n":1}"#);
        serde_json::from_str::<serde_json::Value>(&out).expect("valid JSON");
    }

    #[test]
    fn test_quoted_value_with_spaces_goes_to_the_closing_quote() {
        for (input, gone) in [
            (r#"{"password":"abcdefgh ijk lmn","n":1}"#, "ijk"),
            (r#"{"token":"fake one two three four","n":1}"#, "three"),
            (
                r#"{"api_key":"fake key \"with\" quotes and spaces","n":1}"#,
                "spaces",
            ),
            (r#"{"secret_key":"tab\there and more words"}"#, "words"),
            ("{'password': 'fake pass phrase here'}", "phrase"),
        ] {
            let out = Scrubber::scrub(input);
            assert!(!out.contains(gone), "{input} -> {out}");
            assert!(out.contains("[SECRET_REDACTED]"), "{input} -> {out}");
            if input.starts_with("{\"") {
                let v: serde_json::Value = serde_json::from_str(&out).expect("valid JSON");
                assert!(v.as_object().is_some());
            }
            assert_eq!(Scrubber::scrub(&out), out, "not idempotent: {input}");
        }
        // Shell forms keep what follows the closing quote.
        assert_eq!(
            Scrubber::scrub(r#"export password="fake pass phrase here" && run"#),
            "export password: [SECRET_REDACTED] && run"
        );
        assert_eq!(
            Scrubber::scrub(r#"export password='fake pass phrase here''more' && run"#),
            "export password: [SECRET_REDACTED]' && run"
        );
        // Short values, placeholders and an unterminated quote are not taken whole.
        for input in [
            r#"{"password":"a b c","n":1}"#,
            r#"{"token":"${API TOKEN HERE}"}"#,
        ] {
            assert_eq!(Scrubber::scrub(input), input);
        }
        // Past the cap the closing quote is not searched for; the work stays bounded.
        let long = format!(r#"{{"password":"{}"}}"#, "ab cd ".repeat(2000));
        let out = Scrubber::scrub(&long);
        assert_eq!(out.len(), long.len());
        let many = r#"password=""#.repeat(50_000);
        let took = time_of(&|| {
            let _ = Scrubber::scrub(&many);
        });
        assert!(took < std::time::Duration::from_secs(5), "{took:?}");
        assert!(
            Scrubber::detect_pii_types(r#"{"password":"abcdefgh ijk lmn"}"#)
                .contains(&"api_key_or_secret")
        );
    }

    #[test]
    fn test_review_repro_cases_stay_valid_json() {
        // The cases of the independent review (F5 and F6).
        for input in [
            r#"{"max_token":100000000,"x":1}"#,
            r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"t","arguments":{"page_token":123456789}}}"#,
            r#"{"password":"abcdefgh12","n":1}"#,
        ] {
            let out = Scrubber::scrub(input);
            serde_json::from_str::<serde_json::Value>(&out)
                .unwrap_or_else(|e| panic!("{input} -> {out}: {e}"));
            assert_ne!(out, input);
            assert!(
                !out.contains("12345678") && !out.contains("100000000"),
                "{out}"
            );
        }
    }

    #[test]
    fn test_unquoted_json_value_becomes_a_string() {
        let out = Scrubber::scrub(r#"{"token":12345678}"#);
        assert_eq!(out, r#"{"token": "[SECRET_REDACTED]"}"#);
        let out = Scrubber::scrub(r#"{'token': 12345678}"#);
        assert_eq!(out, r#"{'token': '[SECRET_REDACTED]'}"#);
    }

    /// Every secret value must be gone and the output must still parse as JSON.
    fn assert_valid_and_clean(input: &str, secrets: &[&str]) {
        serde_json::from_str::<serde_json::Value>(input).expect("valid input");
        let out = Scrubber::scrub(input);
        let v = serde_json::from_str::<serde_json::Value>(&out)
            .unwrap_or_else(|e| panic!("{input} -> {out}: {e}"));
        for secret in secrets {
            assert!(!out.contains(secret), "{input} -> {out}");
        }
        assert!(out.contains("[SECRET_REDACTED]"), "{input} -> {out}");
        assert_eq!(Scrubber::scrub(&out), out, "not idempotent: {input}");
        drop(v);
    }

    #[test]
    fn test_parse_after_scrub_matrix() {
        let keys = ["password", "token", "api_key", "secret_key", "access_token"];
        for key in keys {
            // numbers, spaced strings, escaped quotes, backslashes, unicode
            for (value_json, secret) in [
                ("12345678", "12345678"),
                ("1234567890123456", "1234567890123456"),
                ("-12345678.5", "12345678"),
                ("1.2345678e10", "2345678"),
                (r#""abcdefgh ijk lmn""#, "ijk"),
                (r#""fake \"quoted\" phrase""#, "phrase"),
                (r#""back\\slash value 12""#, "value"),
                (r#""tab\tand newline\nvalue""#, "newline"),
                (r#""caf\u00e9 phrase fake""#, "phrase"),
                (r#""fakeSecret+Value/1234==""#, "Value/1234"),
            ] {
                // alone, with neighbours before and after, nested and in an array
                for template in [
                    format!(r#"{{"{key}":{value_json}}}"#),
                    format!(r#"{{"a":1,"{key}":{value_json},"b":"x"}}"#),
                    format!(r#"{{"a":{{"b":{{"{key}":{value_json},"c":[1,2]}}}}}}"#),
                    format!(r#"[{{"{key}":{value_json}}},{{"{key}":{value_json}}}]"#),
                    format!(r#"{{"list":[true,null,{{"{key}":{value_json}}},"z"]}}"#),
                    format!(r#"{{ "{key}" : {value_json} , "n" : null }}"#),
                ] {
                    assert_valid_and_clean(&template, &[secret]);
                }
            }
        }
    }

    #[test]
    fn test_parse_after_scrub_booleans_null_and_plain_values() {
        // Not secrets: left alone, and still valid.
        for input in [
            r#"{"token":true}"#,
            r#"{"token":false,"password":null}"#,
            r#"{"api_key":null,"n":[true,false,null]}"#,
            r#"{"token":[1,2,3],"password":{"a":1}}"#,
            r#"{"nested":{"token":{"password":null}},"list":[null,true]}"#,
            r#"{"password":"short"}"#,
        ] {
            let out = Scrubber::scrub(input);
            serde_json::from_str::<serde_json::Value>(&out)
                .unwrap_or_else(|e| panic!("{input} -> {out}: {e}"));
            assert_eq!(out, input);
        }
        // Long literal words are never produced by the JSON grammar, but a number longer than
        // the minimum is a secret and becomes a string.
        assert_valid_and_clean(r#"{"n":null,"token":99999999,"ok":true}"#, &["99999999"]);
        // A secret in a JSON string value (shell form inside) still parses.
        assert_valid_and_clean(
            r#"{"command":"export password=\"fake pass phrase\" && run","n":1}"#,
            &["phrase"],
        );
        assert_valid_and_clean(
            r#"{"cmd":"export password=\"fake pass phrase\" ok","n":[true,null]}"#,
            &["phrase"],
        );
    }

    #[test]
    fn test_closing_quote_has_the_opening_escape_level() {
        // Each input is valid JSON. The quote that closes the value must be at the level of the
        // one that opens it, so the output parses, the whole secret is gone, and a second pass
        // changes nothing.
        let cases: [(&str, &[&str]); 4] = [
            (r#"{"password":"Abc12345!\"x"}"#, &["Abc12345", "x\""]),
            (r#"{"token":"abcdefghijk\"lmn"}"#, &["abcdefghijk", "lmn"]),
            (r#"{"a":"x \"token\":\"abcdefghijk"}"#, &["abcdefghijk"]),
            (r#"{"args":["--token=\"abcdefghijkl"]}"#, &["abcdefghijkl"]),
        ];
        for (input, secrets) in cases {
            serde_json::from_str::<serde_json::Value>(input).expect("valid input");
            let out = Scrubber::scrub(input);
            serde_json::from_str::<serde_json::Value>(&out)
                .unwrap_or_else(|e| panic!("{input} -> {out}: {e}"));
            assert!(out.contains("[SECRET_REDACTED]"), "{input} -> {out}");
            for secret in secrets {
                assert!(!out.contains(secret), "{input} -> {out}");
            }
            assert_eq!(Scrubber::scrub(&out), out, "not idempotent: {input}");
        }
        // The same members inside a JSON string, at the matching level, keep their close.
        let input = r#"{"a":"x \"token\":\"abcdefghijk\" y"}"#;
        let out = Scrubber::scrub(input);
        serde_json::from_str::<serde_json::Value>(&out).expect("valid JSON");
        assert!(!out.contains("abcdefghijk"), "{out}");
        // Two levels of escape (a JSON string inside a JSON string): not JSON itself, but the
        // quotes still match.
        let input = r#"{\\"token\\":\\"abcdefghijk\\"}"#;
        let out = Scrubber::scrub(input);
        assert_eq!(out, r#"{\\"token\\": \\"[SECRET_REDACTED]\\"}"#);
    }

    #[test]
    fn test_placeholders_in_json_member_are_left_alone() {
        for input in [
            r#"{"token": "${API_TOKEN}"}"#,
            r#"{"token": "$API_TOKEN"}"#,
            r#"{"api_key": "<your-api-key>"}"#,
            r#"{"password": "********"}"#,
            r#"{"password": "xxxxxxxxxx"}"#,
            r#"{"token":"<|endoftext|>"}"#,
            r#"{"token": "process.env.API_TOKEN"}"#,
            r#"{"api_key": "your_api_key_here"}"#,
            "token=process.env.API_TOKEN",
        ] {
            assert_eq!(Scrubber::scrub(input), input);
            assert!(!Scrubber::contains_pii(input), "{input}");
            assert!(
                !Scrubber::detect_pii_types(input).contains(&"api_key_or_secret"),
                "{input}"
            );
        }
        // A real-looking value next to a placeholder is still redacted.
        let out = Scrubber::scrub(r#"{"token":"${API_TOKEN}","password":"zn_FAKEabcdef0123"}"#);
        assert_eq!(
            out,
            r#"{"token":"${API_TOKEN}","password": "[SECRET_REDACTED]"}"#
        );
    }

    #[test]
    fn test_long_authorization_token_is_redacted_whole() {
        let token: String = (0..600)
            .map(|i| {
                char::from(
                    b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"[i % 62],
                )
            })
            .collect();
        let out = Scrubber::scrub(&format!("Authorization: Bearer {token}"));
        assert_eq!(out, "Authorization: Bearer [SECRET_REDACTED]");
        assert_eq!(Scrubber::scrub(&out), out);
    }

    #[test]
    fn test_scrub_credit_card() {
        for input in [
            "Card: 4111-1111-1111-1111",
            "Card: 4111 1111 1111 1111.",
            "card=4111111111111111",
            "Amex 378282246310005",
            "exp 4111 1111 1111 1111 2025",
        ] {
            let scrubbed = Scrubber::scrub(input);
            assert!(scrubbed.contains("[CARD_REDACTED]"), "{input}");
        }
    }

    #[test]
    fn test_cards_next_to_other_digits() {
        let out = Scrubber::scrub("cards: 4111111111111111 5500000000000004");
        assert_eq!(out, "cards: [CARD_REDACTED] [CARD_REDACTED]");
        let out = Scrubber::scrub("card 4111 1111 1111 1111 2025");
        assert_eq!(out, "card [CARD_REDACTED] 2025");
        let out = Scrubber::scrub("card 4111 1111 1111 1111 12/25");
        assert!(out.starts_with("card [CARD_REDACTED]"), "{out}");
        // Digits from other scripts are not part of a card number.
        let out = Scrubber::scrub("card 4111111111111111\u{0663}");
        assert!(!out.contains("[CARD_REDACTED]"), "{out}");
    }

    #[test]
    fn test_card_after_failed_boundary_candidate() {
        // The first candidate starts inside the IBAN-like token and fails its
        // leading boundary; the card after the space must still be found.
        let out = Scrubber::scrub("GB82WEST12345698765432 4111111111111111");
        assert_eq!(out, "GB82WEST12345698765432 [CARD_REDACTED]");
        let out = Scrubber::scrub("A4111 1111 1111 1111 4111111111111111");
        assert_eq!(out, "A4111 1111 1111 1111 [CARD_REDACTED]");
        let out = Scrubber::scrub("ref x12345698765432 4111-1111-1111-1111 end");
        assert_eq!(out, "ref x12345698765432 [CARD_REDACTED] end");
    }

    #[test]
    fn test_phone_after_failed_boundary_candidate() {
        // "1 212-456-7890" is rejected (preceded by a dash); the number that
        // starts after the space is a separate, standalone match.
        let out = Scrubber::scrub("-1 212-456-7890 ok");
        assert_eq!(out, "-1 [PHONE_REDACTED] ok");
    }

    #[test]
    fn test_failed_boundary_retry_keeps_negatives() {
        for input in [
            "order-4111111111111111",
            "x4111111111111111",
            "GB82WEST123456987654324111111111111111",
            "amount 4111111111111111.50",
            "id 1234567812345670",
            "x4111 1111 1111 1111",
        ] {
            assert!(
                !Scrubber::scrub(input).contains("[CARD_REDACTED]"),
                "{input}"
            );
        }
        assert!(!Scrubber::scrub("A123-45-6789").contains("[SSN_REDACTED]"));
    }

    /// CPU time used by this thread. Tests run in parallel, so wall time also
    /// counts the time this thread waits for a CPU; its own CPU time does not.
    #[cfg(unix)]
    fn thread_cpu_time() -> std::time::Duration {
        let mut ts = libc::timespec {
            tv_sec: 0,
            tv_nsec: 0,
        };
        // SAFETY: clock_gettime only writes the timespec it is given.
        let rc = unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut ts) };
        assert_eq!(rc, 0, "clock_gettime(CLOCK_THREAD_CPUTIME_ID)");
        std::time::Duration::new(ts.tv_sec as u64, ts.tv_nsec as u32)
    }

    /// CPU time used by this thread (kernel plus user), from GetThreadTimes.
    #[cfg(windows)]
    fn thread_cpu_time() -> std::time::Duration {
        use windows_sys::Win32::Foundation::FILETIME;
        use windows_sys::Win32::System::Threading::{GetCurrentThread, GetThreadTimes};
        let zero = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let (mut created, mut exited, mut kernel, mut user) = (zero, zero, zero, zero);
        // SAFETY: GetThreadTimes only writes the four FILETIMEs it is given; the
        // pseudo-handle from GetCurrentThread needs no closing.
        let ok = unsafe {
            GetThreadTimes(
                GetCurrentThread(),
                &mut created,
                &mut exited,
                &mut kernel,
                &mut user,
            )
        };
        assert_ne!(ok, 0, "GetThreadTimes");
        let ticks = |t: FILETIME| (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime);
        // FILETIME counts 100 ns ticks.
        std::time::Duration::from_nanos((ticks(kernel) + ticks(user)) * 100)
    }

    /// How long `work` takes: this thread's CPU time on unix and Windows, wall
    /// time on any other platform.
    fn time_of(work: &dyn Fn()) -> std::time::Duration {
        #[cfg(any(unix, windows))]
        {
            let start = thread_cpu_time();
            work();
            let used = thread_cpu_time().saturating_sub(start);
            // GetThreadTimes only advances once per scheduler tick (about
            // 15.6 ms), so a short run can read as 0 and the 16x bound would
            // then fail on a linear algorithm. Adding one tick on Windows
            // keeps the reading at or above the real CPU time; unix keeps the
            // exact nanosecond clock and the check there is unchanged.
            #[cfg(windows)]
            let used = used + std::time::Duration::from_micros(15_625);
            used
        }
        #[cfg(not(any(unix, windows)))]
        {
            let start = std::time::Instant::now();
            work();
            start.elapsed()
        }
    }

    /// Best of five runs of `work(size)`, so a hiccup on a busy machine
    /// cannot inflate the measurement.
    fn best_of_five(work: &dyn Fn(usize), size: usize) -> std::time::Duration {
        (0..5)
            .map(|_| time_of(&|| work(size)))
            .min()
            .expect("five runs")
    }

    /// The rule: 8x the input may cost at most 16x the time (a quadratic
    /// algorithm costs 64x), plus 50 ms for noise on very short runs.
    fn scales_linearly(small: std::time::Duration, large: std::time::Duration) -> bool {
        large < small * 16 + std::time::Duration::from_millis(50)
    }

    /// Time must grow about linearly with the input. Relative, so the
    /// machine's speed does not matter. One untimed run comes first, so the
    /// first timing is not taken with cold caches.
    fn assert_scales_linearly(work: &dyn Fn(usize), size: usize) {
        work(size / 8);
        let small = best_of_five(work, size / 8);
        let large = best_of_five(work, size);
        assert!(
            scales_linearly(small, large),
            "8x the input took {large:?} against {small:?}"
        );
        // Only a hang guard; the ratio above is the real check.
        assert!(large < std::time::Duration::from_secs(30), "{large:?}");
    }

    #[test]
    fn test_failed_boundary_retry_stays_fast() {
        // Long runs where every candidate fails: time must stay linear.
        let patterns: [&str; 6] = [
            "1234567890",
            "ab12 ",
            "x1-1-1-",
            "1111 ",
            "1111-111-",
            "+1234567",
        ];
        let work = |bytes: usize| {
            for pattern in patterns {
                let input = pattern.repeat(bytes / pattern.len());
                let _ = Scrubber::scrub(&input);
            }
        };
        assert_scales_linearly(&work, 1 << 19);
    }

    /// Worst cases for the split-key join: a prefix and a short piece before every break, long
    /// pieces read back over many joined breaks, and quote joins, zero-width characters and
    /// escaped breaks packed together, up to the size where breaks are still joined.
    fn split_key_worst_cases(bytes: usize) -> Vec<String> {
        let patterns = [
            "AKIAAB\nCD ".to_string(),
            "ghp_x\n".to_string(),
            format!("sk-ant-{}\n", "Ab1".repeat(40)),
            format!("{}\n", "Zq9".repeat(4)),
            "\"sk-a\"+\"b\"\n'dapi1'\n'2' \\n\u{2028}\u{200b}".to_string(),
            "SK\t".to_string(),
        ];
        let mut cases: Vec<String> = patterns.iter().map(|p| p.repeat(bytes / p.len())).collect();
        // Many prefixes inside one long run of token characters that crosses one removed
        // character: a run that looks random and one that does not.
        for unit in ["sk-/", "sk-ant-Ab1/"] {
            cases.push(format!("{}\u{200b}Ab1", unit.repeat(bytes / unit.len())));
        }
        cases
    }

    #[test]
    fn test_split_key_join_stays_linear() {
        let work = |bytes: usize| {
            for input in split_key_worst_cases(bytes) {
                let _ = Scrubber::redact_for_log(&input);
            }
        };
        assert_scales_linearly(&work, 1 << 19);
    }

    #[test]
    fn test_scaling_check_rejects_quadratic_time() {
        // The rule above on fixed durations, so this cannot depend on load:
        // linear growth passes, quadratic growth fails, and the 50 ms floor
        // only matters for very short runs.
        let ms = std::time::Duration::from_millis;
        assert!(scales_linearly(ms(100), ms(800))); // 8x: linear
        assert!(scales_linearly(ms(100), ms(1_600))); // 16x: at the edge, still linear
        assert!(!scales_linearly(ms(100), ms(6_400))); // 64x: quadratic
        assert!(!scales_linearly(ms(100), ms(1_700))); // past 16x + 50 ms
        assert!(scales_linearly(ms(1), ms(60))); // tiny runs: within the floor
        assert!(!scales_linearly(ms(1), ms(70))); // 16 ms + 50 ms is the limit
        assert!(!scales_linearly(ms(0), ms(64))); // nothing measured for the small run
    }

    #[test]
    fn test_backslash_run_after_opener_stays_linear() {
        // One opener followed by a very long run of backslashes must cost about the same as the
        // same length of any other character: the run is counted only inside the scan window.
        let time = |input: &str| {
            (0..5)
                .map(|_| {
                    time_of(&|| {
                        let _ = Scrubber::scrub(input);
                    })
                })
                .min()
                .unwrap()
        };
        for opener in ["password=\"", "password='", "password=\\\""] {
            let slashes = format!("{opener}{}", "\\".repeat(1 << 20));
            let filler = format!("{opener}{}", "a".repeat(1 << 20));
            let t_slashes = time(&slashes);
            let t_filler = time(&filler);
            eprintln!("{opener}: backslashes {t_slashes:?} filler {t_filler:?}");
            // Relative bound, with a small floor against timer noise on a fast filler run.
            let bound = t_filler * 10 + std::time::Duration::from_millis(200);
            assert!(
                t_slashes < bound,
                "{opener}: backslashes {t_slashes:?} vs filler {t_filler:?}"
            );
            assert!(t_slashes < std::time::Duration::from_secs(60), "{opener}");
        }
    }

    #[test]
    fn test_aws_example_key_at_end_without_newline_is_masked() {
        // AWS documentation example key, not a credential. The text ends right after the key.
        let input = "config key AKIAIOSFODNN7EXAMPLE";
        let out = Scrubber::scrub(input);
        assert!(!out.contains("AKIAIOSFODNN7EXAMPLE"), "{out}");
        assert_eq!(out, "config key [SECRET_REDACTED]");
    }

    #[test]
    fn test_aws_key_mid_line_and_other_prefixes_are_masked() {
        // AWS documentation example key and prefix variants, not credentials.
        for input in [
            "id AKIAIOSFODNN7EXAMPLE and more",
            "id=ASIAIOSFODNN7EXAMPLE;",
            "(ABIAIOSFODNN7EXAMPLE)",
            "ACCAIOSFODNN7EXAMPLE\n",
        ] {
            let out = Scrubber::scrub(input);
            assert!(out.contains("[SECRET_REDACTED]"), "{input} -> {out}");
            assert!(!out.contains("IOSFODNN7EXAMPLE"), "{input} -> {out}");
        }
        assert_eq!(
            Scrubber::scrub("a AKIAIOSFODNN7EXAMPLE b ASIAIOSFODNN7EXAMPLE c"),
            "a [SECRET_REDACTED] b [SECRET_REDACTED] c"
        );
    }

    #[test]
    fn test_aws_key_look_alikes_are_unchanged() {
        for input in [
            "AKIA",
            "akiaiosfodnn7example",
            "AKIAIOSFODNN7EXAMPL",
            "AKIAIOSFODNN7EXAMPLES",
            "xAKIAIOSFODNN7EXAMPLE",
            "AKIAIOSFODNN7EXAMPLE9",
            "AKIAAAAAAAAAAAAAAAAA",
            "AKIAIOSFODNN7exampleX",
        ] {
            assert_eq!(Scrubber::scrub(input), input, "{input}");
        }
    }

    // Fictional tokens built at runtime from a made-up body, not credentials.
    const FAKE_BODY: &str = "aB3dE5fG7hI9jK1lM2nO4pQ6rS8tU0vW1xY2";

    fn fake_pat() -> String {
        format!(
            "github_pat_{}_{}",
            &FAKE_BODY[..22],
            &FAKE_BODY.repeat(2)[..59]
        )
    }

    #[test]
    fn test_github_tokens_mid_line_and_at_end_are_masked() {
        for prefix in ["ghp_", "gho_", "ghu_", "ghs_", "ghr_"] {
            let tok = format!("{prefix}{FAKE_BODY}");
            assert_eq!(
                Scrubber::scrub(&format!("use {tok} here")),
                "use [SECRET_REDACTED] here"
            );
            assert_eq!(
                Scrubber::scrub(&format!("use {tok}")),
                "use [SECRET_REDACTED]"
            );
        }
        let pat = fake_pat();
        assert_eq!(
            Scrubber::scrub(&format!("a {pat} b")),
            "a [SECRET_REDACTED] b"
        );
        assert_eq!(Scrubber::scrub(&format!("a {pat}")), "a [SECRET_REDACTED]");
    }

    #[test]
    fn test_github_and_stripe_keys_in_json_with_neutral_key_are_masked() {
        let gh = format!("ghp_{FAKE_BODY}");
        let st = format!("sk_live_{}", &FAKE_BODY[..24]);
        let input = format!("{{\"note\":\"{gh}\",\"ref\":\"{st}\"}}");
        let out = Scrubber::scrub(&input);
        assert!(!out.contains(FAKE_BODY), "{out}");
        assert!(!out.contains(&FAKE_BODY[..24]), "{out}");
        assert!(out.contains("[SECRET_REDACTED]"), "{out}");
    }

    #[test]
    fn test_stripe_keys_are_masked_including_in_minified_text() {
        for prefix in ["sk_live_", "sk_test_", "rk_live_", "rk_test_", "sk_prod_"] {
            let tok = format!("{prefix}{}", &FAKE_BODY[..24]);
            assert_eq!(
                Scrubber::scrub(&format!("k={tok};")),
                "k=[SECRET_REDACTED];",
                "{prefix}"
            );
            assert_eq!(
                Scrubber::scrub(&format!("x {tok}")),
                "x [SECRET_REDACTED]",
                "{prefix}"
            );
        }
        let tok = format!("sk_live_{}", &FAKE_BODY[..24]);
        let filler = "var a=function(b){return b+1};".repeat(400);
        let input = format!("{filler}const k=\"{tok}\";{filler}");
        let out = Scrubber::scrub(&input);
        assert!(!out.contains(&FAKE_BODY[..24]), "key left in minified text");
        assert!(out.contains("const k=\"[SECRET_REDACTED]\";"));
    }

    #[test]
    fn test_github_and_stripe_look_alikes_are_unchanged() {
        let short_gh = format!("ghp_{}", &FAKE_BODY[..35]);
        let glued_gh = format!("xghp_{FAKE_BODY}");
        let dash_gh = format!("a-ghp_{FAKE_BODY}");
        let short_st = format!("sk_live_{}", &FAKE_BODY[..19]);
        let glued_st = format!("Ask_live_{}", &FAKE_BODY[..24]);
        let bad_env = format!("sk_dev_{}", &FAKE_BODY[..24]);
        let repeated = format!("sk_live_{}", "a".repeat(24));
        let short_pat = format!("github_pat_{}_{}", &FAKE_BODY[..22], &FAKE_BODY[..30]);
        for input in [
            "ghp_",
            "github_pat_",
            "sk_live_",
            short_gh.as_str(),
            glued_gh.as_str(),
            dash_gh.as_str(),
            short_st.as_str(),
            glued_st.as_str(),
            bad_env.as_str(),
            repeated.as_str(),
            short_pat.as_str(),
        ] {
            assert_eq!(Scrubber::scrub(input), input, "{input}");
        }
    }

    #[test]
    fn test_fifteen_digit_non_luhn_number_is_unchanged() {
        // Fictional numbers. 123456789012345 has no card network prefix, so the
        // network check alone rejects it. 378282246310006 has an Amex prefix and is
        // the test number 378282246310005 with its last digit changed, so only the
        // Luhn check rejects it.
        for input in ["123456789012345", "378282246310006"] {
            assert!(!luhn_valid(input), "{input} must fail Luhn");
            assert_eq!(Scrubber::scrub(input), input);
        }
    }

    #[test]
    fn test_card_needs_luhn_network_and_boundaries() {
        for input in [
            "Card: 4111-1111-1111-1112",  // fails Luhn
            "id 1234567812345670",        // passes Luhn, no card network
            "order-4111111111111111",     // part of a longer token
            "x4111111111111111",          // part of a word
            "amount 4111111111111111.50", // decimal number
            "0000000000000000",           // repeated digit
        ] {
            assert!(
                !Scrubber::scrub(input).contains("[CARD_REDACTED]"),
                "{input}"
            );
        }
    }

    #[test]
    fn test_scrub_ssn() {
        let input = "SSN: 123-45-6789";
        let scrubbed = Scrubber::scrub(input);
        assert!(scrubbed.contains("[SSN_REDACTED]"));
    }

    #[test]
    fn test_ssn_needs_valid_parts_and_boundaries() {
        for input in [
            "SSN: 000-45-6789",
            "SSN: 666-45-6789",
            "SSN: 912-45-6789",
            "SSN: 123-00-6789",
            "SSN: 123-45-0000",
            "ref 1123-45-6789",
            "ref 123-45-6789-1",
            "v1.123-45-6789",
        ] {
            assert!(
                !Scrubber::scrub(input).contains("[SSN_REDACTED]"),
                "{input}"
            );
        }
    }

    #[test]
    fn test_scrub_phone() {
        for input in [
            "Call me at (415) 555-2671",
            "Call me at 415-555-2671.",
            "Call me at +1 415 555 2671",
            "Call +34612345678 tomorrow",
            "Ring +447911123456 today",
            "Tel.415-555-2671",
            "wa.me/+14155552671",
            "call +14155552671-2",
        ] {
            let scrubbed = Scrubber::scrub(input);
            assert!(scrubbed.contains("[PHONE_REDACTED]"), "{input}");
        }
    }

    #[test]
    fn test_phone_needs_valid_number_and_boundaries() {
        for input in [
            "ts 1728900000",             // bare ten digits: an ID or timestamp
            "order 98234155526710",      // ten digits inside a longer number
            "Call me at (555) 123-4567", // exchange code cannot start with 1
            "Call me at (155) 523-4567", // area code cannot start with 1
            "sku 415-555-2671-9",        // part of a longer dashed number
            "id A415-555-2671",          // part of a word
            "+34 has +3461234567",       // wrong length for +34
            "+11111111111",              // repeated digit
            "+441234567890",             // sequential digits
        ] {
            assert!(
                !Scrubber::scrub(input).contains("[PHONE_REDACTED]"),
                "{input}"
            );
        }
    }

    #[test]
    fn test_scrub_jwt() {
        // Token assembled at runtime from fragments so secret scanners do not
        // mistake this synthetic example for a real credential; the scrubber
        // still sees a well-formed header.payload.signature token.
        let input = format!(
            "Authorization: Bearer {}",
            [
                "eyJhbGciOiJIUzI1NiJ9",
                "eyJzdWIiOiJ1c2VyIn0",
                "signature123"
            ]
            .join(".")
        );
        let scrubbed = Scrubber::scrub(&input);
        assert!(scrubbed.contains("[JWT_REDACTED]"));
    }

    #[test]
    fn test_contains_pii() {
        assert!(Scrubber::contains_pii("email: test@example.com"));
        assert!(!Scrubber::contains_pii("This has no PII"));
        assert!(!Scrubber::contains_pii(
            "started at 1728900000, pid 4155552671"
        ));
    }

    #[test]
    fn test_detect_pii_types() {
        let input = "Email: user@test.com, SSN: 123-45-6789, phone (415) 555-2671";
        let types = Scrubber::detect_pii_types(input);
        assert!(types.contains(&"email"));
        assert!(types.contains(&"ssn"));
        assert!(types.contains(&"phone"));
        assert!(!Scrubber::detect_pii_types("Card: 4111-1111-1111-1112").contains(&"credit_card"));
    }

    #[test]
    fn test_preserves_safe_content() {
        let input = "This is a safe message with no PII";
        let scrubbed = Scrubber::scrub(input);
        assert_eq!(input, scrubbed);
    }

    #[test]
    fn test_validators_match_node() {
        assert!(luhn_valid("4111111111111111"));
        assert!(!luhn_valid("4111111111111112"));
        assert!(e164_valid("+14155552671"));
        assert!(!e164_valid("+11555552671"));
        assert!(!e164_valid("+0123456789"));
        assert!(ssn_valid("123-45-6789"));
        assert!(!ssn_valid("900-45-6789"));
    }
}

/// The card, SSN and phone checks are claimed to be the Node.js scrubber's
/// (packages/zn-gate/lib/scrub/patterns.js). The shared fixture holds the cases and the results of
/// the Node.js validators; packages/zn-gate/test/rust_table_parity.test.js checks the Node.js side.
#[cfg(test)]
mod table_parity_tests {
    use super::*;

    fn cases() -> Vec<(String, String, bool)> {
        let f: serde_json::Value = serde_json::from_str(include_str!(
            "../../packages/zn-gate/test/fixtures/scrub_validator_cases.json"
        ))
        .unwrap();
        f["cases"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| {
                (
                    c["fn"].as_str().unwrap().to_string(),
                    c["input"].as_str().unwrap().to_string(),
                    c["valid"].as_bool().unwrap(),
                )
            })
            .collect()
    }

    /// The cases of one validator that Rust answers differently from the fixture.
    fn mismatches(name: &str, f: fn(&str) -> bool) -> Vec<String> {
        let all = cases();
        assert!(
            all.iter().any(|c| c.0 == name),
            "no {name} cases in the fixture"
        );
        all.into_iter()
            .filter(|c| c.0 == name && f(&c.1) != c.2)
            .map(|c| format!("{} {:?}: Node.js says {}", c.0, c.1, c.2))
            .collect()
    }

    #[test]
    fn luhn_equals_node() {
        assert_eq!(mismatches("luhn", luhn_valid), Vec::<String>::new());
    }

    #[test]
    fn card_validator_equals_node() {
        assert_eq!(mismatches("card", card_valid), Vec::<String>::new());
    }

    #[test]
    fn ssn_validator_equals_node() {
        assert_eq!(mismatches("ssn", ssn_valid), Vec::<String>::new());
    }

    #[test]
    fn e164_validator_equals_node() {
        assert_eq!(mismatches("e164", e164_valid), Vec::<String>::new());
    }

    // ---- redact_for_log -------------------------------------------------

    // Built from pieces so no literal in the source looks like a real credential.
    fn log_values() -> Vec<String> {
        vec![
            ["AKIA", "IOSFODNN7EXAMPLE"].concat(),
            ["gh", "p_0123456789abcdefghijABCDEFGHIJ012345"].concat(),
            ["sk_", "live_EXAMPLEEXAMPLE0123456789"].concat(),
            ["xo", "xb-123456789012-example0123456789"].concat(),
            "GB82 WEST 1234 5698 7654 32".to_string(),
            "GB82WEST12345698765432".to_string(),
            "gb82 west 1234 5698 7654 32".to_string(),
            [
                "aws_secret_",
                "access_key=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
            ]
            .concat(),
            // The JSON form of temporary credentials, with no aws prefix on the key.
            [
                "\"SecretAccess",
                "Key\": \"wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY\"",
            ]
            .concat(),
            ["AI", "zaSyA-0123456789abcdefghijklmnopqrstuv"].concat(),
            ["gl", "pat-0123456789abcdefghij"].concat(),
            ["xa", "pp-1-A0123456789-0123456789-abcdef0123"].concat(),
            [
                "https://hooks.",
                "slack.com/services/T0EXAMPLE1/B0EXAMPLE1/abcdefghijklmnop0123",
            ]
            .concat(),
            [
                "https://disc",
                "ord.com/api/webhooks/123456789012345678/abcdefghij_EXAMPLE-0123",
            ]
            .concat(),
            ["sk-", "proj-EXAMPLEEXAMPLE0123456789"].concat(),
            ["sk-", "ant-api03-EXAMPLEEXAMPLE0123456789"].concat(),
            [
                "-----BEGIN PGP PRIV",
                "ATE KEY BLOCK-----\n",
                "lQdGBFexampleexample\n",
                "-----END PGP PRIV",
                "ATE KEY BLOCK-----",
            ]
            .concat(),
            [
                "eyJhbGciOiJIUzI1NiJ9",
                "eyJzdWIiOiJleGFtcGxlIn0",
                "c2lnbmF0dXJl",
            ]
            .join("."),
            "jane.doe@example.com".to_string(),
            "4111 1111 1111 1111".to_string(),
        ]
    }

    fn fake_ghp() -> String {
        ["gh", "p_0123456789abcdefghijABCDEFGHIJ012345"].concat()
    }

    #[test]
    fn redact_for_log_masks_every_known_secret_type() {
        for v in &log_values() {
            let out = Scrubber::redact_for_log(&format!("before {v} after"));
            assert!(!out.contains(v.as_str()), "{v} left in {out}");
            assert!(out.contains("before") && out.contains("after"), "{out}");
        }
        let out = Scrubber::redact_for_log("password = \"hunter2-example-not-real\"");
        assert!(!out.contains("hunter2"), "{out}");
        let key = "-----BEGIN PRIVATE KEY-----\nMIIEexampleexample\n-----END PRIVATE KEY-----";
        let out = Scrubber::redact_for_log(&format!("k={key}!"));
        assert!(!out.contains("MIIE"), "{out}");
    }

    #[test]
    fn redact_for_log_keeps_plain_text_and_non_iban_codes() {
        for text in [
            "list_files in ./src",
            "order GB12 ABCD 1234 5678 9012",
            "build 2026-11-01",
        ] {
            assert_eq!(Scrubber::redact_for_log(text), text);
        }
    }

    #[test]
    fn iban_with_non_ascii_lookalike_letters_does_not_panic() {
        // U+212A (Kelvin sign) and U+017F (long s) case-fold to ASCII letters.
        for bad in [
            "\u{212A}\u{212A}12ABCDABCDABCD",
            "\u{017F}\u{017F}12ABCDABCDABCD",
            "GB82WEST1234569876543\u{212A}",
        ] {
            assert!(!iban_valid(bad), "{bad}");
            assert_eq!(Scrubber::redact_for_log(bad), bad);
            let wrapped = format!("agent {bad} end");
            assert_eq!(Scrubber::redact_for_log(&wrapped), wrapped);
        }
        assert!(iban_valid("GB82WEST12345698765432"));
        assert_eq!(
            Scrubber::redact_for_log("iban GB82WEST12345698765432 ok"),
            "iban [IBAN_REDACTED] ok"
        );
    }

    #[test]
    fn scrub_itself_is_unchanged_so_forwarded_frames_do_not_change() {
        // `scrub` is what is forwarded; only the log redactor knows the extra shapes
        // (such as a spaced IBAN). Tokens that `scrub` already masks stay masked.
        let text = "iban GB82 WEST 1234 5698 7654 32";
        assert_eq!(Scrubber::scrub(text), text);
    }

    #[test]
    fn redacting_writer_masks_what_it_writes() {
        use std::io::Write;
        let mut sink: Vec<u8> = Vec::new();
        {
            let mut w = RedactingWriter(&mut sink);
            writeln!(w, "INFO Tool call detected: no_such_{}", fake_ghp()).unwrap();
            w.flush().unwrap();
        }
        let out = String::from_utf8(sink).unwrap();
        assert!(!out.contains(&fake_ghp()[..8]), "{out}");
        assert!(out.contains("Tool call detected"), "{out}");
    }

    #[test]
    fn test_github_token_in_json_string_is_masked_and_structure_kept() {
        // Fake value, built at runtime so secret scanners do not flag the literal.
        let token = format!("{}{}", "ghp_", "FAKE0123456789abcdefABCDEFghijklmnop");
        let input = format!(r#"{{"id":1,"token":"{token}","n":[1,2]}}"#);
        let out = Scrubber::scrub(&input);
        assert!(!out.contains(&token), "{out}");
        assert!(out.contains("[SECRET_REDACTED]"), "{out}");
        let v: serde_json::Value = serde_json::from_str(&out).expect("valid JSON");
        assert_eq!(v["id"], 1);
        assert_eq!(v["n"], serde_json::json!([1, 2]));
        assert_eq!(v["token"], "[SECRET_REDACTED]");
        assert_eq!(v.as_object().unwrap().len(), 3);
    }

    // JSON escapes: masking must not split an escape, and a key after one is still masked.

    fn parses(s: &str) -> bool {
        serde_json::from_str::<serde_json::Value>(s).is_ok()
    }

    #[test]
    fn email_after_json_unicode_escape_keeps_json_valid() {
        // Minimised fuzz reproducer: NUL, then an address-shaped tail.
        let json = serde_json::json!({ "v": "\u{0}@m.mm" }).to_string();
        assert!(json.contains(r"\u0000@m.mm"));
        assert!(parses(&Scrubber::scrub(&json)));
        let json = serde_json::json!({ "v": "é@example.com" }).to_string();
        assert!(parses(&Scrubber::scrub(&json)));
    }

    #[test]
    fn email_after_json_escape_is_masked_whole_and_json_stays_valid() {
        let user = ["user", "@", "example", ".com"].concat();
        for lead in ["\u{e9}", "\u{0}", "\n", "\t", "\r", "a\n"] {
            let json = serde_json::json!({ "v": format!("{lead}{user}") }).to_string();
            let out = Scrubber::scrub(&json);
            assert!(parses(&out), "invalid JSON for {json}: {out}");
            assert!(!out.contains(&user), "address survived in {out}");
            assert!(out.contains("[EMAIL_REDACTED]"), "no mask in {out}");
        }
    }

    #[test]
    fn email_made_of_json_unicode_escapes_is_masked_whole() {
        // A `a` escape decodes to `a`: `a@example.com` is `a@example.com`, so the
        // whole escape, backslash included, is in the mask and the JSON stays valid.
        let domain = ["example", ".com"].concat();
        for local in [r"a", r"auser", r"ab", r"abc", r".a", r"Auser"] {
            let json = format!(r#"{{"v":"{local}@{domain}"}}"#);
            assert!(parses(&json), "bad fixture {json}");
            let out = Scrubber::scrub(&json);
            assert_eq!(out, r#"{"v":"[EMAIL_REDACTED]"}"#, "for {json}");
            assert!(parses(&out));
        }
        // Text around the address is kept.
        let out = Scrubber::scrub(&format!(r#"{{"v":"to auser@{domain} now"}}"#));
        assert_eq!(out, r#"{"v":"to [EMAIL_REDACTED] now"}"#);
    }

    #[test]
    fn email_after_json_escape_that_is_not_a_local_character_starts_after_it() {
        let domain = ["example", ".com"].concat();
        // A space, a NUL and an accented letter are boundaries, not part of the address.
        for esc in [r" ", r"\u0000", r"é"] {
            let json = format!(r#"{{"v":"{esc}user@{domain}"}}"#);
            assert!(parses(&json), "bad fixture {json}");
            let out = Scrubber::scrub(&json);
            assert_eq!(
                out,
                format!(r#"{{"v":"{esc}[EMAIL_REDACTED]"}}"#),
                "for {json}"
            );
            // Nothing left between the escape and the `@`: no address.
            let bare = format!(r#"{{"v":"{esc}@{domain}"}}"#);
            assert_eq!(Scrubber::scrub(&bare), bare);
        }
        // A lone surrogate half is not valid JSON on its own, but it is a boundary too.
        let out = Scrubber::scrub(&format!(r"\ud83duser@{domain}"));
        assert_eq!(out, r"\ud83d[EMAIL_REDACTED]");
    }

    #[test]
    fn email_local_part_mixing_raw_characters_and_json_escapes_is_masked_whole() {
        let domain = ["example", ".com"].concat();
        for local in [
            r"aabc", r"aa", r"abcd", r"abcd", r"xaybz", r"abcd", r"a.b", r"abcd",
        ] {
            let json = format!(r#"{{"v":"{local}@{domain}"}}"#);
            assert!(parses(&json), "bad fixture {json}");
            let out = Scrubber::scrub(&json);
            assert_eq!(out, r#"{"v":"[EMAIL_REDACTED]"}"#, "for {json}");
            assert!(parses(&out));
        }
    }

    #[test]
    fn email_raw_prefix_after_a_boundary_escape_starts_after_the_escape() {
        let domain = ["example", ".com"].concat();
        for (before, expect_keep) in [
            (r" ", r" "),
            (r"\n", r"\n"),
            (r"a ", r"a "),
            (r"a\n", r"a\n"),
            (r"é", r"é"),
        ] {
            for local in ["abc", r"abc", r"abc"] {
                let json = format!(r#"{{"v":"{before}{local}@{domain}"}}"#);
                assert!(parses(&json), "bad fixture {json}");
                let out = Scrubber::scrub(&json);
                assert_eq!(
                    out,
                    format!(r#"{{"v":"{expect_keep}[EMAIL_REDACTED]"}}"#),
                    "for {json}"
                );
                assert!(parses(&out));
            }
        }
    }

    #[test]
    fn email_after_escaped_backslash_is_unchanged_in_behaviour() {
        // `\\n` is a backslash and a letter n: the n is part of the address.
        let out = Scrubber::scrub(r#"{"v":"\\nuser@example.com"}"#);
        assert_eq!(out, r#"{"v":"\\[EMAIL_REDACTED]"}"#);
        assert!(parses(&out));
    }

    #[test]
    fn aws_key_after_json_escaped_newline_or_tab_is_masked() {
        let key = ["AKIA", "IOSFODNN7", "EXAMPLE"].concat();
        for esc in ["\n", "\t", "\r", "\u{e9}", "\u{1}"] {
            let json = serde_json::json!({ "cmd": format!("x{esc}{key}{esc}y") }).to_string();
            let out = Scrubber::scrub(&json);
            assert!(!out.contains(&key), "key survived in {out}");
            assert!(parses(&out), "invalid JSON: {out}");
        }
    }

    #[test]
    fn letter_that_is_not_an_escape_still_glues_the_key() {
        let key = ["AKIA", "IOSFODNN7", "EXAMPLE"].concat();
        assert!(Scrubber::scrub(&format!("n{key}")).contains(&key));
        assert!(Scrubber::scrub(&format!("u000a{key}")).contains(&key));
    }

    #[test]
    fn a_secret_after_an_escape_of_json_inside_json_is_masked() {
        let keys = [
            ["AKIA", "IOSFODNN7", "EXAMPLE"].concat(),
            ["ghp_", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].concat(),
            ["sk_live_", "a1B2c3D4e5F6g7H8i9J0k1L2"].concat(),
            "4111111111111111".to_string(),
        ];
        for key in &keys {
            for sep in ["\n", "\r\n", "\t", "\u{c}", "\u{1}"] {
                // A tool result whose text is JSON text that holds JSON text, one to three levels deep.
                let mut text = serde_json::json!({ "t": format!("x{sep}{key}{sep}y") }).to_string();
                for depth in 1..=3 {
                    let line = serde_json::json!({ "result": { "content": [{ "text": text }] } })
                        .to_string();
                    for (path, out) in [
                        ("scrub", Scrubber::scrub(&line)),
                        ("log", Scrubber::redact_for_log(&line)),
                        (
                            "log text",
                            Scrubber::redact_for_log(&format!("INFO reply {text}")),
                        ),
                    ] {
                        assert!(!out.contains(key.as_str()), "{path}, {depth} levels: {out}");
                        assert!(out.contains("REDACTED"), "{path}, {depth} levels: {out}");
                        if path != "log text" {
                            // The JSON text at every level is still JSON.
                            let mut v: serde_json::Value = serde_json::from_str(&out).unwrap();
                            v = v["result"]["content"][0]["text"].take();
                            for _ in 0..depth {
                                v = serde_json::from_str(v.as_str().unwrap()).unwrap();
                                v = v["t"].take();
                            }
                            let inner = v.as_str().unwrap();
                            assert!(inner.starts_with(&format!("x{sep}")), "{inner:?}");
                            assert!(inner.ends_with(&format!("{sep}y")), "{inner:?}");
                        }
                    }
                    text = serde_json::json!({ "t": text }).to_string();
                }
            }
        }
    }

    mod json_escape_property {
        use super::*;
        use proptest::prelude::*;

        proptest! {
            #[test]
            fn scrubbed_json_stays_valid_and_planted_secrets_are_gone(
                parts in proptest::collection::vec(
                    prop_oneof![
                        Just("\n".to_string()),
                        Just("\t".to_string()),
                        Just("\"".to_string()),
                        Just("\\".to_string()),
                        Just("\u{0}".to_string()),
                        Just("\u{e9}".to_string()),
                        Just("\u{1f600}".to_string()),
                        Just(" ".to_string()),
                        "[a-f0-9@._-]{0,6}",
                    ],
                    0..8,
                ),
                which in 0usize..3,
                esc in prop_oneof![
                    Just("\n"), Just("\t"), Just("\u{0}"), Just("\u{e9}"), Just(" "),
                ],
            ) {
                let secrets = [
                    ["AKIA", "IOSFODNN7", "EXAMPLE"].concat(),
                    ["user", "@", "example", ".com"].concat(),
                    ["ghp", "_", "aB3dE5gH7jK9mN1pQ3sT", "5vW7yZ2bC4dF6hJ8"].concat(),
                ];
                let secret = &secrets[which];
                let head: String = parts.concat();
                let value = format!("{head}{esc}{secret}{esc}");
                let json = serde_json::json!({ "k": value }).to_string();
                let out = Scrubber::scrub(&json);
                prop_assert!(parses(&out), "invalid JSON: {}", out);
                prop_assert!(!out.contains(secret.as_str()), "secret survived: {}", out);
            }
        }
    }
}

#[cfg(test)]
mod json_literal_tests {
    use super::{json_string_edits, scrub_json_string, Tracked};

    /// The line with the redactions found in its strings, or `None` when there are none.
    fn scrub_json_strings(line: &str) -> Option<String> {
        let edits = json_string_edits(line, |s| scrub_json_string(s, true));
        (!edits.is_empty()).then(|| Tracked::new(line).apply(edits).text)
    }

    // A fake key written inside a value string behind escaped quotes: the string changes.
    const SPLIT: &str = r#"export api_key=\"zn_FAKEabcdef0123456789abcdef\" && run"#;

    #[test]
    fn keeps_member_order() {
        let line = format!(r#"{{"z":1,"a":"{SPLIT}","m":[true,null]}}"#);
        let out = scrub_json_strings(&line).expect("redacted");
        assert!(out.starts_with(r#"{"z":1,"a":""#), "{out}");
        assert!(out.ends_with(r#"","m":[true,null]}"#), "{out}");
        assert!(!out.contains("FAKEabcdef"), "{out}");
    }

    #[test]
    fn keeps_numbers_and_spacing_byte_for_byte() {
        let numbers = "18446744073709551616, 1e400, 0.1000000000000000055, -0.0, 1E+2";
        let line = format!(r#"{{ "n" :  [{numbers}] ,  "k"  :  "{SPLIT}" , "e" : "a\/b\u00e9" }}"#);
        let out = scrub_json_strings(&line).expect("redacted");
        assert!(
            out.contains(&format!(r#"[{numbers}] ,  "k"  :  ""#)),
            "{out}"
        );
        // An escape in a string that did not change is left as written.
        assert!(out.ends_with(r#""e" : "a\/b\u00e9" }"#), "{out}");
        assert!(!out.contains("FAKEabcdef"), "{out}");
    }

    #[test]
    fn member_names_are_not_read_or_changed() {
        let line = format!(r#"{{"na\nme":"x","v":"{SPLIT}"}}"#);
        let out = scrub_json_strings(&line).expect("redacted");
        assert!(out.starts_with(r#"{"na\nme":"x","v":""#), "{out}");
    }

    #[test]
    fn nothing_to_redact_or_bad_json_returns_none() {
        assert!(scrub_json_strings(r#"{"a":"plain\nline","n":1e400}"#).is_none());
        assert!(scrub_json_strings(r#"{"a":"x\ny" "#).is_none());
    }
}
