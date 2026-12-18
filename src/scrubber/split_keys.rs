//! Provider keys cut in two pieces: by a line break (LF or CRLF), an escaped line break
//! (backslash-n or backslash-r backslash-n), two strings joined with the same quote (a line
//! break, a `+` or both between them), a tab, an escaped tab, a no-break space (U+00A0), a line
//! or paragraph separator (U+2028, U+2029), or a zero-width character. Only two of these cuts
//! are read by all three scrubbers (this one, Node.js and Python): the plain line break (LF or
//! CRLF; `splitKeyBreak` in rules.js, `_split_key_breaks` in rules.py) and the zero-width
//! character (`invisibleView`). The others are read only here: the escaped line break, the tab,
//! the escaped tab, the no-break space, the line and paragraph separators, and the quote joins.
//! A plain space or a lone quote is no cut in any of the three. A line break on a diff line
//! that goes on with the next one (both lines start with the same `+` or `-` marker) takes the
//! marker of the next line with it, in all three, so a key wrapped over two added or two
//! removed lines is read whole.
//!
//! The breaks are read in a view of the text without them. A key shape found in the view that
//! crosses a removed break is redacted in the original text, from its first to its last
//! character, the break included. So is a token of the view that starts with a prefix of the
//! provider table below, has a valid length for that format and looks random, even for a
//! format the other rules of this scrubber do not know; and a break that the table joins (the
//! piece before it is too short for the format and the next piece brings it to a valid
//! length) is redacted from the prefix to the end of the next piece when the key looks random.

use regex::Regex;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use super::{aws_key_spans, github_token_spans, shannon_bits, stripe_key_spans, token_re};

/// `(prefix, shortest key, longest key or 0 when open-ended)`; lengths include the prefix.
/// Same table as SPLIT_KEY_PREFIXES in rules.js and rules.py.
const PREFIXES: &[(&str, usize, usize)] = &[
    ("AKIA", 20, 20),
    ("ASIA", 20, 20),
    ("ABIA", 20, 20),
    ("ACCA", 20, 20),
    ("glpat-", 26, 0),
    ("gldt-", 25, 0),
    ("glrt-", 25, 0),
    ("glptt-", 26, 0),
    ("glcbt-", 26, 0),
    ("glft-", 25, 0),
    ("glsoat-", 27, 0),
    ("sk_live_", 28, 255),
    ("sk_test_", 28, 255),
    ("sk_prod_", 28, 255),
    ("rk_live_", 28, 255),
    ("rk_test_", 28, 255),
    ("rk_prod_", 28, 255),
    ("whsec_", 38, 0),
    ("AIza", 39, 39),
    ("GOCSPX-", 35, 35),
    ("hf_", 37, 43),
    ("npm_", 40, 40),
    ("pypi-AgE", 58, 0),
    ("SG.", 69, 69),
    ("SK", 34, 34),
    ("key-", 36, 36),
    ("shpat_", 38, 38),
    ("shpca_", 38, 38),
    ("shppa_", 38, 38),
    ("shpss_", 38, 38),
    ("dop_v1_", 71, 71),
    ("doo_v1_", 71, 71),
    ("dor_v1_", 71, 71),
    ("lin_api_", 48, 48),
    ("dapi", 36, 38),
    ("hvs.", 28, 0),
    ("hvb.", 28, 0),
    ("NRAK-", 32, 32),
    ("NRII-", 32, 32),
    ("gsk_", 56, 56),
    ("xai-", 84, 84),
    ("dckr_pat_", 29, 0),
    ("dckr_oat_", 29, 0),
    ("tvly-", 25, 0),
    ("fc-", 23, 0),
    ("polar_oat_", 30, 0),
    ("polar_pat_", 30, 0),
    ("polar_ci_", 29, 0),
    ("polar_cs_", 29, 0),
    ("polar_at_u_", 31, 0),
    ("polar_at_o_", 31, 0),
    ("polar_rt_u_", 31, 0),
    ("polar_rt_o_", 31, 0),
    ("r8_", 40, 40),
    ("sbp_", 34, 0),
    ("EAAA", 64, 64),
    ("sq0atp-", 29, 29),
    ("sq0csp-", 50, 50),
    ("zn_", 51, 51),
    ("ghp_", 40, 44),
    ("gho_", 40, 44),
    ("ghu_", 40, 44),
    ("ghs_", 40, 44),
    ("ghr_", 40, 44),
    ("github_pat_", 93, 93),
    ("sk-ant-", 37, 0),
    ("sk-proj-", 36, 0),
    ("sk-svcacct-", 39, 0),
    ("sk-admin-", 37, 0),
    ("sk-", 31, 0),
    ("AccountKey=", 99, 99),
    ("LTAI", 24, 24),
    ("AKCp", 73, 73),
    ("EZAK", 58, 58),
    ("EZTK", 58, 58),
    ("HRKU-AA", 65, 65),
    ("pplx-", 53, 53),
    ("pnu_", 40, 40),
    ("pul-", 44, 44),
    ("rdme_", 75, 75),
    ("rubygems_", 57, 57),
    ("sntryu_", 71, 71),
    ("shippo_live_", 52, 52),
    ("shippo_test_", 52, 52),
    ("glsa_", 46, 46),
    ("ntn_", 50, 50),
    ("PMAK-", 64, 64),
    ("dt0c01.", 96, 96),
    ("xkeysib-", 89, 89),
    ("fo1_", 47, 47),
    ("AGE-SECRET-KEY-1", 74, 74),
    ("AGE-SECRET-KEY-PQ-1", 77, 77),
];

/// The shortest key of the table.
const SHORTEST: usize = 20;

/// How far a key piece is read on each side of a break.
const REACH: usize = 128;

/// Breaks are joined in views of at most this size. A longer text is read in windows of this size,
/// so the cost stays linear in the size of the text and no text is left unread.
const MAX_VIEW_BYTES: usize = 1 << 20;

/// How far two consecutive windows overlap. A key and the break that cuts it are far shorter, so
/// every cut lies whole inside at least one window (only whitespace around a cut longer than this
/// could escape).
const WINDOW_OVERLAP: usize = 1 << 16;

/// The breaks that may cut a key. The regex crate has no backreferences, so the quote join has
/// one alternative per quote. Of these breaks, Node.js and Python read only the plain line break
/// (LF or CRLF); the zero-width characters are handled apart, in `spans`. Everything else is read
/// by the Rust gateway only: the escaped `\r\n` and `\n`, the tab and the escaped `\t`, U+00A0,
/// U+2028, U+2029 and the quote joins (with `+`, a line break or both).
const BREAK_SRC: &str = concat!(
    r#""[ \t]*(?:\+[ \t]*(?:\r?\n[ \t]*)?|\r?\n[ \t]*(?:\+[ \t]*)?)""#,
    r#"|'[ \t]*(?:\+[ \t]*(?:\r?\n[ \t]*)?|\r?\n[ \t]*(?:\+[ \t]*)?)'"#,
    r"|\r?\n|\\r\\n|\\n|\\t|[\t\x{A0}\x{2028}\x{2029}]",
);

fn break_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(BREAK_SRC).unwrap())
}

/// BREAK_SRC anchored at the start of the haystack.
fn break_at_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(&format!(r"\A(?:{BREAK_SRC})")).unwrap())
}

/// The prefixes of the table, longest first, so `sk-ant-` is read before `sk-`.
fn prefix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        let mut ps: Vec<&str> = PREFIXES.iter().map(|p| p.0).collect();
        ps.sort_by_key(|p| std::cmp::Reverse(p.len()));
        let alts: Vec<String> = ps.iter().map(|p| regex::escape(p)).collect();
        Regex::new(&alts.join("|")).unwrap()
    })
}

fn lengths(prefix: &str) -> (usize, usize) {
    PREFIXES
        .iter()
        .find(|p| p.0 == prefix)
        .map_or((usize::MAX, 0), |p| (p.1, p.2))
}

fn is_wrap(c: u8) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'+' | b'/' | b'=')
}

fn is_piece(c: u8) -> bool {
    c == b'.' || is_wrap(c)
}

fn is_zero_width(c: char) -> bool {
    matches!(
        c,
        '\u{200B}' | '\u{200C}' | '\u{200D}' | '\u{2060}' | '\u{FEFF}'
    )
}

/// `(start, end)` of each table prefix in `text` that does not follow an ASCII letter or digit.
fn prefixes_in(text: &str) -> Vec<(usize, usize)> {
    let b = text.as_bytes();
    let mut out = Vec::new();
    let mut pos = 0;
    while let Some(m) = prefix_re().find_at(text, pos) {
        if m.start() > 0 && b[m.start() - 1].is_ascii_alphanumeric() {
            pos = m.start() + 1;
            continue;
        }
        out.push((m.start(), m.end()));
        pos = m.end();
    }
    out
}

/// The text at `p` starts a `NAME=` or `NAME:` assignment (not base64 padding such as `ab==`
/// at the end of a line).
fn starts_assignment(b: &[u8], p: usize) -> bool {
    let n = b.len();
    let mut i = p;
    if i >= n || !(b[i].is_ascii_alphabetic() || b[i] == b'_') {
        return false;
    }
    i += 1;
    while i < n && (b[i].is_ascii_alphanumeric() || b[i] == b'_') {
        i += 1;
    }
    while i < n && matches!(b[i], b' ' | b'\t') {
        i += 1;
    }
    if i >= n || !matches!(b[i], b'=' | b':') {
        return false;
    }
    i += 1;
    if b.get(i) == Some(&b'=') {
        let mut j = i + 1;
        while j < n && matches!(b[j], b' ' | b'\t') {
            j += 1;
        }
        if j == n || b[j] == b'\n' || (b[j] == b'\r' && b.get(j + 1) == Some(&b'\n')) {
            return false;
        }
    }
    true
}

/// A diff line that goes on with the next one: the line that starts at `line_start` and the
/// line that starts at `next` begin with the same diff marker (`+` added or `-` removed, not
/// doubled as in `+++` or `---`). Returns where the content of the next line begins, after its
/// marker and the spaces and tabs that follow it, so a key wrapped over two added or two
/// removed lines is read as one token (diffMarkerEnd in rules.js, _diff_marker_end in
/// rules.py).
fn diff_marker_end(b: &[u8], line_start: usize, next: usize) -> Option<usize> {
    let m = *b.get(next)?;
    if !matches!(m, b'+' | b'-')
        || b.get(next + 1) == Some(&m)
        || b.get(line_start) != Some(&m)
        || b.get(line_start + 1) == Some(&m)
    {
        return None;
    }
    let mut j = next + 1;
    while j < b.len() && matches!(b[j], b' ' | b'\t') {
        j += 1;
    }
    Some(j)
}

/// How far back a break inside a string looks for the start of its line (a raw LF or an
/// escaped `\n`), to read a diff marker there.
const LINE_START_REACH: usize = 4096;

/// The start of the line that holds `at`: after the last raw LF or escaped `\n` before it, or
/// `None` when there is none within LINE_START_REACH bytes (and `at` is not near the start).
fn line_start_before(b: &[u8], at: usize) -> Option<usize> {
    let lo = at.saturating_sub(LINE_START_REACH);
    let mut i = at;
    while i > lo {
        if b[i - 1] == b'\n' {
            return Some(i);
        }
        if b[i - 1] == b'n' && i >= 2 && b[i - 2] == b'\\' {
            return Some(i);
        }
        i -= 1;
    }
    (lo == 0).then_some(0)
}

/// Line breaks inside a wrapped token: ten token characters before and after the break, and
/// the next line does not start an assignment (WRAP_BREAK_RE in rules.js). `(start, end)`
/// covers the spaces, tabs and CR around the LF, and on a diff line that goes on with the
/// next one (`diff_marker_end`) also the marker of the next line.
fn wrap_breaks(b: &[u8]) -> Vec<(usize, usize)> {
    let n = b.len();
    let mut out = Vec::new();
    let mut line_start = 0;
    for i in (0..n).filter(|&i| b[i] == b'\n') {
        let ls = line_start;
        line_start = i + 1;
        let mut start = i;
        if start > 0 && b[start - 1] == b'\r' {
            start -= 1;
        }
        while start > 0 && matches!(b[start - 1], b' ' | b'\t') {
            start -= 1;
        }
        if start < 10 || !b[start - 10..start].iter().all(|&c| is_wrap(c)) {
            continue;
        }
        let joins = |end: usize| {
            end + 10 <= n
                && b[end..end + 10].iter().all(|&c| is_wrap(c))
                && !starts_assignment(b, end)
        };
        if let Some(end) = diff_marker_end(b, ls, i + 1) {
            if joins(end) {
                out.push((start, end));
                continue;
            }
        }
        let mut end = i + 1;
        while end < n && matches!(b[end], b' ' | b'\t') {
            end += 1;
        }
        if joins(end) {
            out.push((start, end));
        }
    }
    out
}

/// One break joined by the prefix table: the break, and the key it cuts.
struct Join {
    start: usize,
    end: usize,
    key_start: usize,
    key_end: usize,
}

/// Breaks of BREAK_SRC that cut a provider key where a wrap break does not join it: the
/// token before the break, read back over the breaks already joined, holds a table prefix
/// from which it is shorter than the shortest key of that format, and the token after it
/// brings the length to a valid one. Port of `splitKeyBreaks` in rules.js.
fn split_key_breaks(text: &str, wraps: &[(usize, usize)]) -> Vec<Join> {
    let mut out = Vec::new();
    let prefixes = prefixes_in(text);
    let Some(&(first_prefix, _)) = prefixes.first() else {
        return out;
    };
    let b = text.as_bytes();
    let n = b.len();
    let mut joined: HashMap<usize, usize> = wraps.iter().map(|&(s, e)| (e, s)).collect();
    let wrap_lf: HashSet<usize> = wraps
        .iter()
        .filter_map(|&(s, e)| b[s..e].iter().position(|&c| c == b'\n').map(|k| s + k))
        .collect();
    // The breaks that start after a prefix start p, at p < start <= p + REACH, with the
    // earliest such p.
    let mut near = Vec::new();
    let mut k = 0;
    let mut pos = first_prefix + 1;
    while let Some(m) = break_re().find_at(text, pos) {
        let at = m.start();
        while k < prefixes.len() && prefixes[k].0 + REACH < at {
            k += 1;
        }
        if k == prefixes.len() {
            break;
        }
        if prefixes[k].0 < at {
            near.push((at, m.end(), prefixes[k].0));
        }
        pos = m.end();
    }
    for (start, brk_end, first) in near {
        if b[brk_end - 1] == b'\n' && wrap_lf.contains(&(brk_end - 1)) {
            continue;
        }
        // A line break (raw or escaped) on a diff line that goes on with the next one: the
        // marker of the next line is part of the break.
        let line_break = b[brk_end - 1] == b'\n'
            || (b[brk_end - 1] == b'n' && brk_end >= 2 && b[brk_end - 2] == b'\\');
        let end = line_break
            .then(|| line_start_before(b, start))
            .flatten()
            .and_then(|ls| diff_marker_end(b, ls, brk_end))
            .unwrap_or(brk_end);
        if start == 0 || end >= n || !is_wrap(b[start - 1]) || !is_wrap(b[end]) {
            continue;
        }
        if starts_assignment(b, end) {
            continue;
        }
        let mut right = end;
        while right < n && right - end <= REACH && is_piece(b[right]) {
            right += 1;
        }
        // A dot that ends the token ends a sentence.
        while right > end && b[right - 1] == b'.' {
            right -= 1;
        }
        let tail = right - end;
        // Even from the earliest prefix in reach the pieces are too short for any key.
        if start - first + tail < SHORTEST {
            continue;
        }
        // Another break right after the next piece: the key may go on past it, so the pieces
        // are only joined here when they already make the longest key of the format.
        let goes_on = break_at_re().find(&text[right..]).is_some_and(|m| {
            let after = right + m.end();
            after < n && is_wrap(b[after])
        });
        // The token before the break, over the breaks already joined, as (start, end) pieces.
        let mut segs: Vec<(usize, usize)> = Vec::new();
        let mut p = start;
        let mut budget = REACH;
        let cut;
        loop {
            let mut q = p;
            while q > 0 && p - q < budget && !joined.contains_key(&q) && is_piece(b[q - 1]) {
                q -= 1;
            }
            segs.push((q, p));
            budget -= p - q;
            if q > 0 && budget > 0 {
                if let Some(&back) = joined.get(&q) {
                    p = back;
                    continue;
                }
            }
            cut = budget == 0 || (q > 0 && !joined.contains_key(&q) && is_piece(b[q - 1]));
            break;
        }
        segs.reverse();
        let left: String = segs.iter().map(|&(s, e)| &text[s..e]).collect();
        if left.len() + tail < SHORTEST {
            continue;
        }
        for (ms, me) in prefixes_in(&left) {
            if cut && ms == 0 {
                continue;
            }
            let have = left.len() - ms;
            let (lo, hi) = lengths(&left[ms..me]);
            if have < lo
                && lo <= have + tail
                && (hi == 0 || have + tail <= hi)
                && (!goes_on || have + tail == hi)
            {
                // Where the prefix is in the text.
                let mut off = ms;
                let mut key_start = start;
                for &(s, e) in &segs {
                    if off < e - s {
                        key_start = s + off;
                        break;
                    }
                    off -= e - s;
                }
                out.push(Join {
                    start,
                    end,
                    key_start,
                    key_end: right,
                });
                joined.insert(end, start);
                break;
            }
        }
    }
    out
}

/// A joined key looks random: two or more character classes and some entropy after the
/// prefix. Keeps words and identifiers that happen to start with a prefix out.
fn joined_key_random(key: &str, prefix_len: usize) -> bool {
    let body: String = key
        .chars()
        .skip(prefix_len)
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    let b = body.as_bytes();
    let classes = usize::from(b.iter().any(|c| c.is_ascii_lowercase()))
        + usize::from(b.iter().any(|c| c.is_ascii_uppercase()))
        + usize::from(b.iter().any(|c| c.is_ascii_digit()));
    classes >= 2 && shannon_bits(&body) >= 3.0
}

/// Spans of `text` (sorted, never overlapping) that hold a key cut by one of the breaks
/// above. `log` also reads the token shapes `redact_for_log` masks.
pub(super) fn spans(text: &str, log: bool) -> Vec<(usize, usize)> {
    if text.len() <= MAX_VIEW_BYTES {
        return view_spans(text, log);
    }
    // A long text is read in overlapping windows (cut on character boundaries).
    let mut out = Vec::new();
    let mut start = 0;
    while start < text.len() {
        let mut end = (start + MAX_VIEW_BYTES).min(text.len());
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        out.extend(
            view_spans(&text[start..end], log)
                .into_iter()
                .map(|(s, e)| (s + start, e + start)),
        );
        if end == text.len() {
            break;
        }
        let mut next = end - WINDOW_OVERLAP;
        while !text.is_char_boundary(next) {
            next += 1;
        }
        start = next;
    }
    merge(out)
}

/// `spans` on a text small enough to be read as one view.
fn view_spans(text: &str, log: bool) -> Vec<(usize, usize)> {
    let b = text.as_bytes();
    let mut runs: Vec<(usize, usize)> = text
        .char_indices()
        .filter(|&(_, c)| is_zero_width(c))
        .map(|(i, c)| (i, i + c.len_utf8()))
        .collect();
    let wraps = if b.contains(&b'\n') {
        wrap_breaks(b)
    } else {
        Vec::new()
    };
    let joins = split_key_breaks(text, &wraps);
    runs.extend(wraps);
    runs.extend(joins.iter().map(|j| (j.start, j.end)));
    if runs.is_empty() {
        return Vec::new();
    }
    runs.sort_unstable();
    // The view: the text without the runs, and the index in `text` of each byte of the view.
    let mut view = String::with_capacity(text.len());
    let mut map: Vec<usize> = Vec::with_capacity(text.len());
    let mut last = 0;
    for &(s, e) in &runs {
        if s > last {
            view.push_str(&text[last..s]);
            map.extend(last..s);
        }
        last = last.max(e);
    }
    view.push_str(&text[last..]);
    map.extend(last..text.len());

    let mut found = aws_key_spans(&view);
    found.extend(github_token_spans(&view));
    found.extend(stripe_key_spans(&view));
    if log {
        found.extend(token_re().find_iter(&view).map(|m| (m.start(), m.end())));
    }
    let mut out: Vec<(usize, usize)> = found
        .into_iter()
        .filter(|&(s, e)| e > s)
        .map(|(s, e)| (map[s], map[e - 1] + 1, e - s))
        // Only a key that crosses a removed break: the rest is for the other rules.
        .filter(|&(s, e, len)| e - s != len)
        .map(|(s, e, _)| (s, e))
        .collect();
    // A token of the view that starts with a table prefix, has a valid length for it, crosses
    // a removed break and looks random, also for formats the rules above do not know.
    let vb = view.as_bytes();
    for (ps, pe) in prefixes_in(&view) {
        let mut e = pe;
        while e < vb.len() && is_piece(vb[e]) {
            e += 1;
        }
        while e > pe && vb[e - 1] == b'.' {
            e -= 1;
        }
        let len = e - ps;
        let (lo, hi) = lengths(&view[ps..pe]);
        if e == pe || len < lo || (hi != 0 && len > hi) {
            continue;
        }
        let (s, oe) = (map[ps], map[e - 1] + 1);
        if oe - s != len && joined_key_random(&view[ps..e], pe - ps) {
            out.push((s, oe));
        }
    }
    for j in &joins {
        let key = &text[j.key_start..j.key_end];
        let prefix_len = prefixes_in(key).first().map_or(0, |&(_, e)| e);
        if joined_key_random(key, prefix_len) {
            out.push((j.key_start, j.key_end));
        }
    }
    merge(out)
}

/// Sorted spans with the overlapping ones merged, so `replace_spans` never sees an overlap.
fn merge(mut spans: Vec<(usize, usize)>) -> Vec<(usize, usize)> {
    spans.sort_unstable();
    let mut out: Vec<(usize, usize)> = Vec::with_capacity(spans.len());
    for (s, e) in spans {
        match out.last_mut() {
            Some(last) if s < last.1 => last.1 = last.1.max(e),
            _ => out.push((s, e)),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::super::Scrubber;
    use super::spans;

    const ALNUM: &str = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const UPPER: &str = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const HEX: &str = "0123456789abcdef";

    /// A deterministic fictitious key body.
    fn body(n: usize, alphabet: &str) -> String {
        let a = alphabet.as_bytes();
        (0..n).map(|i| a[(i * 7 + 3) % a.len()] as char).collect()
    }

    /// (name, fictitious key, length of its prefix). Every body holds FAKE.
    fn keys() -> Vec<(&'static str, String, usize)> {
        vec![
            ("aws", format!("AKIAFAKE{}", body(12, UPPER)), 4),
            ("github", format!("ghp_FAKE{}", body(32, ALNUM)), 4),
            ("stripe", format!("sk_test_FAKE{}", body(20, ALNUM)), 8),
            ("gitlab", format!("glpat-FAKE{}", body(16, ALNUM)), 6),
            ("google", format!("AIzaFAKE{}", body(31, ALNUM)), 4),
            ("huggingface", format!("hf_FAKE{}", body(30, ALNUM)), 3),
            ("digitalocean", format!("dop_v1_fa{}", body(62, HEX)), 7),
            ("databricks", format!("dapifa{}", body(30, HEX)), 4),
            ("openai", format!("sk-FAKE{}", body(24, ALNUM)), 3),
        ]
    }

    /// Eight characters of the key body still readable in `out` (separators removed).
    fn leftover(key: &str, prefix: usize, out: &str) -> Option<String> {
        let flat: String = out
            .chars()
            .filter(|c| {
                !c.is_whitespace()
                    && !"\"'+\u{2028}\u{2029}\u{a0}\u{200b}\u{200c}\u{200d}\u{2060}\u{feff}"
                        .contains(*c)
            })
            .collect::<String>()
            .replace("\\n", "")
            .replace("\\r", "");
        let secret = &key[prefix..];
        (0..=secret.len().saturating_sub(8))
            .map(|i| &secret[i..i + 8])
            .find(|w| flat.contains(*w))
            .map(str::to_string)
    }

    /// Splits each key one to three characters after its prefix or before its end, with `sep`,
    /// and checks the three APIs and three contexts.
    fn assert_split(sep: &str) {
        for (name, key, prefix) in keys() {
            let n = key.len();
            let mut ats: Vec<usize> = vec![prefix + 1, prefix + 2, prefix + 3];
            ats.extend([n - 1, n - 2, n - 3]);
            for at in ats {
                let text = format!("{}{sep}{}", &key[..at], &key[at..]);
                for (api, out) in [
                    ("scrub", Scrubber::scrub(&text)),
                    ("redact_for_log", Scrubber::redact_for_log(&text)),
                ] {
                    assert!(
                        leftover(&key, prefix, &out).is_none(),
                        "{name} cut at {at} by {sep:?}, {api}: {out:?}"
                    );
                }
                // A short first piece is always a joined break (detect_pii_types does not
                // report a whole key that the shape rules alone redact).
                if at < n - 3 {
                    assert!(
                        Scrubber::detect_pii_types(&text).contains(&"api_key_or_secret"),
                        "{name} cut at {at} by {sep:?}: {text:?}"
                    );
                }
                for ctx in [
                    format!("key {text} end"),
                    format!("{{\"value\": \"{text}\"}}"),
                    format!("export SERVICE_VALUE={text}\n# done\n"),
                ] {
                    let out = Scrubber::scrub(&ctx);
                    assert!(
                        leftover(&key, prefix, &out).is_none(),
                        "{name} cut at {at} by {sep:?} in {ctx:?}: {out:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn keys_split_by_a_line_break_are_redacted() {
        assert_split("\n");
        assert_split("\r\n");
    }

    #[test]
    fn keys_split_by_an_escaped_line_break_are_redacted() {
        assert_split("\\n");
        assert_split("\\r\\n");
    }

    #[test]
    fn keys_split_by_a_quote_join_are_redacted() {
        assert_split("\"\n\"");
        assert_split("'\n'");
        assert_split("\" + \"");
        assert_split("\"+\"");
        assert_split("' +\n  '");
    }

    #[test]
    fn keys_split_by_a_tab_or_a_unicode_space_are_redacted() {
        for sep in ["\t", "\u{a0}", "\u{2028}", "\u{2029}"] {
            assert_split(sep);
        }
    }

    #[test]
    fn keys_wrapped_over_lines_are_redacted() {
        // Long pieces on both sides: a key printed in two halves.
        let key = format!("ghp_FAKE{}", body(32, ALNUM));
        let text = format!("{}\n{}", &key[..20], &key[20..]);
        assert!(leftover(&key, 4, &Scrubber::scrub(&text)).is_none());
        let key = format!("AKIAFAKE{}", body(12, UPPER));
        let text = format!("x = \"{}\"\n\"{}\"", &key[..17], &key[17..]);
        assert!(leftover(&key, 4, &Scrubber::redact_for_log(&text)).is_none());
    }

    #[test]
    fn keys_wrapped_over_diff_lines_are_redacted() {
        // The second piece is on the next added or removed line, behind its diff marker,
        // with or without an indent after the marker, raw or inside a JSON string.
        for (name, key, prefix) in keys() {
            let n = key.len();
            for at in [prefix + 3, n / 2, n - 4] {
                let (a, b) = (&key[..at], &key[at..]);
                let texts = [
                    format!("--- a/x\n+++ b/x\n@@ -1 +1,2 @@\n+TOKEN={a}\n+{b}\n"),
                    format!("@@ -1,2 +0,0 @@\n-TOKEN={a}\n-{b}\n"),
                    format!("@@ -1 +1,2 @@\n+  token = {a}\n+  {b}\n"),
                    format!("@@ -1 +1,2 @@\r\n+TOKEN={a}\r\n+{b}\r\n"),
                    format!("@@ -1 +1,2 @@\n+x = '{a}\n+{b}'\n"),
                    format!(
                        "{{\"diff\": \"--- a/x\\n+++ b/x\\n@@ -1 +1,2 @@\\n+TOKEN={a}\\n+{b}\\n\"}}"
                    ),
                ];
                for text in texts {
                    for (api, out) in [
                        ("scrub", Scrubber::scrub(&text)),
                        ("redact_for_log", Scrubber::redact_for_log(&text)),
                    ] {
                        assert!(
                            leftover(&key, prefix, &out).is_none(),
                            "{name} cut at {at}, {api}: {text:?} -> {out:?}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn diff_lines_that_are_not_one_token_are_left_alone() {
        let texts = [
            // A removed line followed by an added one: two different values.
            "@@ -1 +1 @@\n-release_candidate_build_one\n+release_candidate_build_two\n",
            // Diff headers and a doubled marker are not a continuation.
            "--- a/configuration_file_name\n+++ b/configuration_file_name\n",
            // Two added assignments.
            "@@ -0,0 +1,2 @@\n+DATABASE_HOST=db.internal.example.com\n+DATABASE_PORT=5432\n",
            // Markdown list items with words.
            "- install the dependencies\n- run the test suite again\n",
        ];
        for text in texts {
            assert_eq!(Scrubber::scrub(text), text);
            assert_eq!(Scrubber::redact_for_log(text), text);
            assert!(spans(text, false).is_empty(), "{text:?}");
        }
    }

    #[test]
    fn dotenv_value_split_by_a_zero_width_character_is_redacted() {
        let value = format!("dor_v1_fa{}", body(62, HEX));
        for at in [3, 8, 40, value.len() - 8, value.len() - 2] {
            for zw in ['\u{200b}', '\u{200c}', '\u{200d}', '\u{2060}', '\u{feff}'] {
                let text = format!(
                    "DEBUG=1\nSERVICE_TOKEN={}{zw}{}\nREGION=eu-west-1\n",
                    &value[..at],
                    &value[at..]
                );
                for out in [Scrubber::scrub(&text), Scrubber::redact_for_log(&text)] {
                    assert!(leftover(&value, 7, &out).is_none(), "{at}: {out:?}");
                    assert!(out.contains("REGION=eu-west-1"), "{out:?}");
                    assert!(out.starts_with("DEBUG=1\n"), "{out:?}");
                }
            }
        }
    }

    #[test]
    fn code_prose_and_concatenation_are_left_alone() {
        let texts = [
            "fn main() {\n    let total = items\n        .iter()\n        .map(|x| x.price)\n        .sum::<u64>();\n}\n",
            "const message = \"Hello, \" +\n  \"world\";\nconsole.log(message);\n",
            "let s = \"sk-\" + \"learn\";\nlet t = 'AKIA' + 'prefix';\n",
            "She said \"the key-\nholder\" was late, and 'the SK'\n'U list' was wrong.\n",
            "pip install scikit-learn\nsk-learn\nscikit_learn_preprocessing_pipeline_module_name\n",
            "query = \"SELECT name, email_address_of_the_customer \" +\n        \"FROM customers WHERE id = ?\"\n",
            "AKIA\tis the prefix of an access key id.\u{2028}ghp_\u{a0}starts a GitHub token.\n",
            "path = 'shpat_' + 'documentation_for_the_shop_admin'\n",
            "DATABASE_HOST=db.internal.example.com\nDATABASE_PORT=5432\nLOG_LEVEL=info\n",
            "SKIP_THE_REMAINING_STEPS_OF_THIS_JOB\nAND_EXIT_WITH_CODE_ZERO_RIGHT_NOW_PLEASE\n",
            "Line one has words.\\nLine two has more words.\\nkey-value pairs follow\\nhere.\n",
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\nbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n",
        ];
        for text in texts {
            assert_eq!(Scrubber::scrub(text), text);
            assert_eq!(Scrubber::redact_for_log(text), text);
            assert!(spans(text, true).is_empty(), "{text:?}");
        }
    }

    #[test]
    fn spans_never_overlap_and_nothing_panics() {
        let seps = [
            "\n", "\r\n", "\\n", "\\r\\n", "\"\n\"", "'\n'", "\" + \"", "\t", "\u{a0}", "\u{2028}",
            "\u{2029}", "\u{200b}", "",
        ];
        let all = keys();
        for (i, (_, key, prefix)) in all.iter().enumerate() {
            let (_, other, _) = &all[(i + 1) % all.len()];
            for s1 in seps {
                for s2 in seps {
                    for at in [prefix + 1, key.len() / 2, key.len() - 1] {
                        // Two cuts in one key, a second key right after it, and the whole thing
                        // twice: chained, adjacent and repeated joins.
                        let one = format!(
                            "{}{s1}{}{s2}{}{s1}{}",
                            &key[..at],
                            &key[at..at.max(key.len() - 2)],
                            &key[at.max(key.len() - 2)..],
                            other
                        );
                        let text = format!("x={one}{s2}{one}\n\"{one}\"");
                        for log in [false, true] {
                            let found = spans(&text, log);
                            for w in found.windows(2) {
                                assert!(w[0].1 <= w[1].0, "{found:?} in {text:?}");
                            }
                            for &(s, e) in &found {
                                assert!(
                                    s < e && text.is_char_boundary(s) && text.is_char_boundary(e)
                                );
                            }
                        }
                        let _ = Scrubber::scrub(&text);
                        let _ = Scrubber::redact_for_log(&text);
                        let _ = Scrubber::detect_pii_types(&text);
                    }
                }
            }
        }
    }

    #[test]
    fn keys_cut_far_into_a_long_text_are_redacted() {
        // A fictitious AWS key cut by each break, at offsets past the 1 MiB view, around the
        // window joints and near 15 MiB.
        let key = ["AKIA", "Z7Q4M2X9B5K3R8TN"].concat();
        let seps = ["\n", "\t", "\"\n\"", "\" + \"", "\\n"];
        let total = 15 * (1 << 20) + 4096;
        let filler = "lorem ipsum dolor sit amet ".repeat(total / 27 + 1);
        let step = super::MAX_VIEW_BYTES - super::WINDOW_OVERLAP;
        let offsets = [
            1000,
            3 * (1 << 19),
            super::MAX_VIEW_BYTES - 5,
            super::MAX_VIEW_BYTES + 200,
            step - 40,
            step + 40,
            2 * step - 3,
            15 * (1 << 20),
        ];
        let start = std::time::Instant::now();
        for sep in seps {
            // All the cuts in one text (they are far apart), one read per break.
            let mut text = filler[..total].to_string();
            let cut = format!(" {}{sep}{} ", &key[..10], &key[10..]);
            for &off in &offsets {
                text.replace_range(off..off + cut.len(), &cut);
            }
            let found = spans(&text, false);
            for &off in &offsets {
                assert!(
                    found
                        .iter()
                        .any(|&(s, e)| s <= off + 11 && e >= off + cut.len() - 1),
                    "key cut by {sep:?} at {off} not found"
                );
            }
        }
        // 5 reads of a 15 MiB text: linear work per read.
        assert!(start.elapsed().as_secs() < 120, "{:?}", start.elapsed());
    }

    #[test]
    fn a_key_cut_in_a_text_over_1_mib_is_redacted_whole() {
        let key = ["AKIA", "Z7Q4M2X9B5K3R8TN"].concat();
        let mut text = "lorem ipsum dolor sit amet ".repeat(60_000);
        text.push_str(&format!("{}\n{}", &key[..10], &key[10..]));
        text.push_str(&" tail".repeat(10));
        assert!(text.len() > super::MAX_VIEW_BYTES);
        let out = Scrubber::scrub(&text);
        assert!(
            !out.contains(&key[..10]) && !out.contains(&key[10..]),
            "key left"
        );
    }
}
