//! Canonical text for the SQL guard.
//!
//! The phrase patterns are fixed strings with one space between the words and
//! plain ASCII quotes. The text a tool call carries is not always in that
//! shape: arguments are re-serialised to JSON, so a double quote arrives with a
//! backslash in front and a line break arrives as a two-character escape; and
//! blanks can be written many ways. [`canonicalise`] puts the text in the
//! shape the patterns expect:
//!
//! * every run of blanks (Unicode white space, `+`, the percent-encoded blanks
//!   `%20 %09 %0a %0b %0c %0d`, and the JSON escapes `\n \t \r`) becomes one
//!   space;
//! * typographic and full-width quotes become `'` and `"`;
//! * a backslash in front of a double quote is dropped.
//!
//! [`find_tautology`] then looks for an `OR` comparison of a literal with
//! itself, whatever the literal is.

use std::borrow::Cow;

/// Canonical text and, when it differs from the input, the input byte offset
/// of each of its bytes.
pub(super) struct Canon<'a> {
    pub(super) text: Cow<'a, str>,
    map: Vec<usize>,
}

impl Canon<'_> {
    /// Offset in the input of byte `at` of the canonical text.
    pub(super) fn original_offset(&self, at: usize) -> usize {
        self.map.get(at).copied().unwrap_or(at)
    }
}

fn hex(b: u8) -> Option<u8> {
    (b as char).to_digit(16).map(|d| d as u8)
}

/// Length in bytes of the blank written at the start of `s` (0 if none).
fn blank_len(s: &str) -> usize {
    let b = s.as_bytes();
    match b[0] {
        b'+' => 1,
        b'%' if b.len() >= 3 => match (hex(b[1]), hex(b[2])) {
            (Some(2), Some(0)) | (Some(0), Some(9..=13)) => 3,
            _ => 0,
        },
        b'\\' if b.len() >= 2 && matches!(b[1], b'n' | b't' | b'r') => 2,
        _ => match s.chars().next() {
            Some(c) if c.is_whitespace() => c.len_utf8(),
            _ => 0,
        },
    }
}

fn fold_quote(c: char) -> char {
    match c {
        '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}' | '\u{2032}' | '\u{02BC}'
        | '\u{FF07}' => '\'',
        '\u{201C}' | '\u{201D}' | '\u{201E}' | '\u{201F}' | '\u{2033}' | '\u{FF02}' => '"',
        other => other,
    }
}

fn needs_work(input: &str) -> bool {
    !input.is_ascii()
        || input.contains("  ")
        || input
            .bytes()
            .any(|b| matches!(b, b'\\' | b'%' | b'+' | b'\t'..=b'\r'))
}

pub(super) fn canonicalise(input: &str) -> Canon<'_> {
    if !needs_work(input) {
        return Canon {
            text: Cow::Borrowed(input),
            map: Vec::new(),
        };
    }
    let mut text = String::with_capacity(input.len());
    let mut map: Vec<usize> = Vec::with_capacity(input.len());
    let mut push = |text: &mut String, c: char, at: usize| {
        let start = text.len();
        text.push(c);
        map.extend(std::iter::repeat_n(at, text.len() - start));
    };
    let mut i = 0;
    while i < input.len() {
        let rest = &input[i..];
        let n = blank_len(rest);
        if n > 0 {
            let at = i;
            i += n;
            while i < input.len() {
                let m = blank_len(&input[i..]);
                if m == 0 {
                    break;
                }
                i += m;
            }
            push(&mut text, ' ', at);
            continue;
        }
        if rest.starts_with("\\\"") {
            push(&mut text, '"', i + 1);
            i += 2;
            continue;
        }
        let c = rest.chars().next().unwrap_or(' ');
        push(&mut text, fold_quote(c), i);
        i += c.len_utf8();
    }
    Canon {
        text: Cow::Owned(text),
        map,
    }
}

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn skip_while(b: &[u8], mut i: usize, f: impl Fn(u8) -> bool) -> usize {
    while i < b.len() && f(b[i]) {
        i += 1;
    }
    i
}

/// One side of a comparison at `i`: a quoted literal (1 to 16 word characters
/// between matching quotes) or a run of digits. Returns the literal, its quote
/// (0 for digits) and the index after it (after the closing quote if present).
fn operand(b: &[u8], i: usize, need_close: bool) -> Option<(&[u8], u8, usize)> {
    let first = *b.get(i)?;
    if first == b'\'' || first == b'"' {
        let start = i + 1;
        let end = skip_while(b, start, is_word);
        if end == start || end - start > 16 {
            return None;
        }
        let closed = b.get(end) == Some(&first);
        if need_close && !closed {
            return None;
        }
        Some((&b[start..end], first, end + usize::from(closed)))
    } else if first.is_ascii_digit() {
        let end = skip_while(b, i, |c| c.is_ascii_digit());
        if end - i > 8 {
            return None;
        }
        Some((&b[i..end], 0, end))
    } else {
        None
    }
}

/// Offset of an `OR` followed by a comparison of a literal with itself
/// (`or 'k'='k`, `or "9"="9"`, `or 7=7`, with any literal and any blanks), or
/// `None`. Expects canonical text.
pub(super) fn find_tautology(text: &str) -> Option<usize> {
    let b = text.as_bytes();
    let mut at = 0;
    while at + 2 <= b.len() {
        let is_or = b[at].eq_ignore_ascii_case(&b'o') && b[at + 1].eq_ignore_ascii_case(&b'r');
        let starts_word = at == 0 || !is_word(b[at - 1]);
        let ends_word = b.get(at + 2).is_none_or(|&c| !is_word(c));
        if is_or && starts_word && ends_word && tautology_after(b, at + 2).is_some() {
            return Some(at);
        }
        at += 1;
    }
    None
}

fn tautology_after(b: &[u8], from: usize) -> Option<()> {
    let i = skip_while(b, from, |c| c == b' ' || c == b'(');
    let (left, quote, j) = operand(b, i, true)?;
    let j = skip_while(b, j, |c| c == b' ' || c == b')');
    if b.get(j) != Some(&b'=') {
        return None;
    }
    let j = skip_while(b, j + 1, |c| c == b' ');
    let (right, quote2, k) = operand(b, j, false)?;
    if quote != quote2 || !left.eq_ignore_ascii_case(right) {
        return None;
    }
    // A literal must not be the start of a longer word (`or 1=1x`).
    if b.get(k).is_some_and(|&c| is_word(c)) {
        return None;
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn canon(s: &str) -> String {
        canonicalise(s).text.into_owned()
    }

    #[test]
    fn blanks_collapse_to_one_space() {
        assert_eq!(canon("a  b"), "a b");
        assert_eq!(canon("a\t\n b"), "a b");
        assert_eq!(canon("a+b"), "a b");
        assert_eq!(canon("a%20%09B"), "a B");
        assert_eq!(canon("a%0a%0D+b"), "a b");
        assert_eq!(canon("a\\n\\tb"), "a b");
        assert_eq!(canon("a\u{00A0}\u{3000}b"), "a b");
        assert_eq!(canon("a%2xb"), "a%2xb");
        assert_eq!(canon("100%"), "100%");
    }

    #[test]
    fn quotes_fold_and_escape_drops() {
        assert_eq!(canon("\u{2019}x\u{2019}"), "'x'");
        assert_eq!(canon("\u{201C}x\u{201D}"), "\"x\"");
        assert_eq!(canon("\u{FF07}x\u{FF02}"), "'x\"");
        assert_eq!(canon("\\\"x\\\""), "\"x\"");
    }

    #[test]
    fn untouched_text_is_borrowed() {
        assert!(matches!(canonicalise("plain text").text, Cow::Borrowed(_)));
    }

    #[test]
    fn offsets_map_back() {
        let c = canonicalise("ab  cd");
        assert_eq!(&*c.text, "ab cd");
        assert_eq!(c.original_offset(3), 4);
    }

    #[test]
    fn tautology_any_literal() {
        assert!(find_tautology("x' or 'q'='q").is_some());
        assert!(find_tautology("x' or 'zed'='zed'").is_some());
        assert!(find_tautology("x\" or \"7\"=\"7\"").is_some());
        assert!(find_tautology("1 or 7=7").is_some());
        assert!(find_tautology("1 OR ( 42 = 42 )").is_some());
        assert!(find_tautology("1'or'k'='k").is_some());
    }

    #[test]
    fn tautology_needs_same_literal() {
        assert!(find_tautology("yes or 'a'='b'").is_none());
        assert!(find_tautology("1 or 7=8").is_none());
        assert!(find_tautology("x or y=y").is_none());
        assert!(find_tautology("color or colour").is_none());
        assert!(find_tautology("for 1=1").is_none());
        assert!(find_tautology("tea or 'a'='ab'").is_none());
    }
}
