//! Provider keys cut in two pieces: by a line break (LF or CRLF), an escaped line break
//! (backslash-n or backslash-r backslash-n), two strings joined with the same quote (a line
//! break, a `+` or both between them), a tab, an escaped tab, a no-break space (U+00A0), a line
//! or paragraph separator (U+2028, U+2029), or a zero-width character. Only two of these cuts
//! are read by all three scrubbers (this one, Node.js and Python): the plain line break (LF or
//! CRLF; `splitKeyBreak` in rules.js, `_split_key_breaks` in rules.py) and the zero-width
//! character (`invisibleView`). The others are read only here: the escaped line break, the tab,
//! the escaped tab, the no-break space, the line and paragraph separators, and the quote joins.
//! A plain space or a lone quote is no cut in any of the three.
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

use super::{
    aws_key_spans, entropy_of, github_token_spans, shannon_bits, stripe_key_spans, token_re,
};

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

/// A byte that starts the value of an assignment written `NAME==value`: an ASCII letter or digit,
/// or one of `_ ( [ { $ - + / = %`. Any other byte is not one of them.
fn starts_value(c: u8) -> bool {
    c.is_ascii_alphanumeric()
        || matches!(
            c,
            b'_' | b'(' | b'[' | b'{' | b'$' | b'-' | b'+' | b'/' | b'=' | b'%'
        )
}

/// The text at `p` starts a `NAME=` or `NAME:` assignment (not base64 padding such as `ab==`
/// at the end of a line).
///
/// `==` written right after a name (`ab==`, no space before it) is an assignment only when the
/// byte after it starts a value: an ASCII letter or digit, or one of `_ ( [ { $ - + / = %`
/// (`NAME==value`, `NAME==(1)`). After any other byte (the end of the text, white space,
/// punctuation, and every byte of a non-ASCII character such as U+00A0, U+2028 or U+3000) it is
/// base64 padding that ends the token, as an Azure `AccountKey=` value ends in prose, in a
/// connection string or in a JSON string: `...ab== to`, `...ab==;`, `"...ab=="`, `...ab==:`.
/// Only `=` can be padding: `x:=compute()` is always an assignment. The bytes are read one by
/// one, never as text, so no character is cut.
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
    let name_end = i;
    while i < n && matches!(b[i], b' ' | b'\t') {
        i += 1;
    }
    if i >= n || !matches!(b[i], b'=' | b':') {
        return false;
    }
    let op = b[i];
    i += 1;
    if b.get(i) == Some(&b'=') {
        // `ab==` and then the end of the token: padding, not an assignment.
        if op == b'=' && name_end + 1 == i && !b.get(i + 1).is_some_and(|&c| starts_value(c)) {
            return false;
        }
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

/// Line breaks inside a wrapped token: ten token characters before and after the break, and
/// the next line does not start an assignment (WRAP_BREAK_RE in rules.js). `(start, end)`
/// covers the spaces, tabs and CR around the LF.
fn wrap_breaks(b: &[u8]) -> Vec<(usize, usize)> {
    let n = b.len();
    let mut out = Vec::new();
    for i in (0..n).filter(|&i| b[i] == b'\n') {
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
        let mut end = i + 1;
        while end < n && matches!(b[end], b' ' | b'\t') {
            end += 1;
        }
        if end + 10 > n || !b[end..end + 10].iter().all(|&c| is_wrap(c)) {
            continue;
        }
        if starts_assignment(b, end) {
            continue;
        }
        out.push((start, end));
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
    for (start, end, first) in near {
        if b[end - 1] == b'\n' && wrap_lf.contains(&(end - 1)) {
            continue;
        }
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
    out.extend(view_token_spans(&view, &map));
    for j in &joins {
        let key = &text[j.key_start..j.key_end];
        let prefix_len = prefixes_in(key).first().map_or(0, |&(_, e)| e);
        if joined_key_random(key, prefix_len) {
            out.push((j.key_start, j.key_end));
        }
    }
    merge(out)
}

/// The tokens of the view that start with a table prefix, as spans of the original text (`map`
/// gives the index there of each byte of the view).
///
/// One run of token characters can hold very many prefixes. Their tokens all end where the run
/// ends, so the first prefix that passes covers every later one, and the run is read only once:
/// the counts behind the randomness test of `joined_key_random` are reduced from one prefix to
/// the next instead of being taken again.
fn view_token_spans(view: &str, map: &[usize]) -> Vec<(usize, usize)> {
    let vb = view.as_bytes();
    let prefixes = prefixes_in(view);
    let mut out = Vec::new();
    let mut i = 0;
    while i < prefixes.len() {
        let (run_start, first_body) = prefixes[i];
        let mut run_end = first_body;
        while run_end < vb.len() && is_piece(vb[run_end]) {
            run_end += 1;
        }
        // Dots that end the run end a sentence.
        let mut end = run_end;
        while end > run_start && vb[end - 1] == b'.' {
            end -= 1;
        }
        // The letters and digits of vb[counted..end], by value.
        let mut counts = [0usize; 256];
        let mut total = 0;
        let mut counted = first_body.min(end);
        for &c in vb[counted..end]
            .iter()
            .filter(|c| c.is_ascii_alphanumeric())
        {
            counts[c as usize] += 1;
            total += 1;
        }
        let mut found = false;
        while i < prefixes.len() && prefixes[i].1 <= run_end {
            let (ps, pe) = prefixes[i];
            i += 1;
            if found || pe >= end {
                continue;
            }
            for &c in vb[counted..pe].iter().filter(|c| c.is_ascii_alphanumeric()) {
                counts[c as usize] -= 1;
                total -= 1;
            }
            counted = pe;
            let len = end - ps;
            let (lo, hi) = lengths(&view[ps..pe]);
            if len < lo || (hi != 0 && len > hi) {
                continue;
            }
            let (s, oe) = (map[ps], map[end - 1] + 1);
            if oe - s == len {
                continue;
            }
            let has = |from: u8, to: u8| counts[from as usize..=to as usize].iter().any(|&n| n > 0);
            let classes = usize::from(has(b'a', b'z'))
                + usize::from(has(b'A', b'Z'))
                + usize::from(has(b'0', b'9'));
            if classes >= 2 && entropy_of(&counts, total) >= 3.0 {
                out.push((s, oe));
                found = true;
            }
        }
    }
    out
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

    /// Every prefix read on its own, to its own end: the plain form of `view_token_spans`.
    fn token_spans_one_by_one(view: &str, map: &[usize]) -> Vec<(usize, usize)> {
        let vb = view.as_bytes();
        let mut out = Vec::new();
        for (ps, pe) in super::prefixes_in(view) {
            let mut e = pe;
            while e < vb.len() && super::is_piece(vb[e]) {
                e += 1;
            }
            while e > pe && vb[e - 1] == b'.' {
                e -= 1;
            }
            let len = e - ps;
            let (lo, hi) = super::lengths(&view[ps..pe]);
            if e == pe || len < lo || (hi != 0 && len > hi) {
                continue;
            }
            let (s, oe) = (map[ps], map[e - 1] + 1);
            if oe - s != len && super::joined_key_random(&view[ps..e], pe - ps) {
                out.push((s, oe));
            }
        }
        out
    }

    #[test]
    fn a_run_read_once_gives_the_spans_of_reading_every_prefix() {
        // Fictitious pieces: prefixes, low and high variety text, dots and run ends.
        let pieces = [
            "sk-",
            "sk-ant-",
            "ghp_",
            "AKIA",
            "SG.",
            "hvs.",
            "dapi",
            "AccountKey=",
            "-",
            "/",
            ".",
            "...",
            " ",
            "aaaaaaaaaaaa",
            "Zq9xW2mK7pLd",
            "FAKEFAKE1234",
            "0123456789abcdef0123456789abcdef",
        ];
        let mut seed = 0x2545_f491_4f6c_dd1d_u64;
        let mut next = |n: usize| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed % n as u64) as usize
        };
        let mut hits = 0;
        for _ in 0..4000 {
            let view: String = (0..1 + next(14))
                .map(|_| pieces[next(pieces.len())])
                .collect();
            // The text had one to three characters that the view does not have.
            let mut removed: Vec<usize> = (0..1 + next(3)).map(|_| next(view.len())).collect();
            removed.sort_unstable();
            let map: Vec<usize> = (0..view.len())
                .map(|i| i + removed.iter().filter(|&&r| r <= i).count())
                .collect();
            let plain = super::merge(token_spans_one_by_one(&view, &map));
            let once = super::merge(super::view_token_spans(&view, &map));
            assert_eq!(once, plain, "{view:?} without {removed:?}");
            hits += usize::from(!plain.is_empty());
        }
        assert!(hits > 200, "too few cases with a key: {hits}");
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

    #[test]
    fn keys_in_json_strings_cut_by_a_unicode_space_or_zero_width_character_are_redacted_in_logs() {
        let whsec = format!("whsec_FAKE{}", body(32, ALNUM));
        let pat = format!("github_pat_FAKE{}", body(78, ALNUM));
        let seps = [
            "\u{a0}", "\u{2028}", "\u{2029}", "\u{200b}", "\u{200c}", "\u{200d}", "\u{feff}",
            "\u{2060}", "\\u00a0", "\\u2028", "\\u2029", "\\u200b", "\\u200c", "\\u200d",
            "\\ufeff", "\\u2060",
        ];
        for (name, key, prefix) in [("whsec", &whsec, 6), ("github_pat", &pat, 11)] {
            let n = key.len();
            for sep in seps {
                for at in [prefix + 1, prefix + 3, 20, 30, n / 2, n - 10, n - 3] {
                    let text = format!("{}{sep}{}", &key[..at], &key[at..]);
                    for ctx in [
                        format!("{{\"event\": \"call\", \"value\": \"{text}\", \"n\": 1}}"),
                        format!("[\"{text}\"]"),
                    ] {
                        let out = Scrubber::redact_for_log(&ctx);
                        assert!(
                            leftover(key, prefix, &out).is_none(),
                            "{name} cut at {at} by {sep:?}: {out:?}"
                        );
                        assert!(out.contains("[SECRET_REDACTED]"), "{out:?}");
                        if ctx.starts_with('{') {
                            assert!(out.contains("\"event\": \"call\""), "{out:?}");
                            assert!(out.ends_with(", \"n\": 1}"), "{out:?}");
                        }
                    }
                }
            }
        }
        // A JSON line without a key is written back as it is.
        let line = "{\"note\": \"caf\\u00e9\\u00a0menu\", \"tab\": \"a\\tb\"}";
        assert_eq!(Scrubber::redact_for_log(line), line);
    }

    #[test]
    fn azure_account_key_cut_by_a_line_break_in_prose_is_redacted() {
        let key = format!("AccountKey=FAKE{}==", body(82, ALNUM));
        assert_eq!(key.len(), 99);
        let n = key.len();
        for at in [12, 15, 30, 50, n - 10, n - 3] {
            let (a, b) = (&key[..at], &key[at..]);
            for ctx in [
                format!("The storage {a}\n{b} works."),
                format!("Set {a}\n{b} and restart."),
                format!("Endpoint=https://fake.example.com;AccountName=fake;{a}\n{b};Suffix=x"),
            ] {
                for (api, out) in [
                    ("scrub", Scrubber::scrub(&ctx)),
                    ("redact_for_log", Scrubber::redact_for_log(&ctx)),
                ] {
                    assert!(
                        leftover(&key, 11, &out).is_none(),
                        "cut at {at}, {api}: {out:?}"
                    );
                }
            }
        }
        // Comparisons and assignments after a wrapped line are still read as code.
        let code = "result = compute_the_total\nif a == b and c==d:\n    total_value == other\n";
        assert_eq!(Scrubber::scrub(code), code);
        assert_eq!(Scrubber::redact_for_log(code), code);
    }

    #[test]
    fn padding_after_a_name_ends_the_token_but_a_value_after_it_is_an_assignment() {
        for ended in [
            "ab==",
            "ab== to",
            "ab==\tto",
            "ab==\n",
            "ab==\r\nnext",
            "ab==;",
            "ab==,",
            "ab==.",
            "ab==)",
            "ab==]",
            "ab==}",
            "ab==\"",
            "ab=='",
            "ab==<",
            "ab==|",
            "ab==&",
            "ab==:",
            "ab==\u{2028}x",
            "ab==\u{2029}x",
            "ab==\u{a0}x",
            "ab==\u{3000}x",
            "ab==\u{200b}x",
            "ab==\u{feff}x",
            "ab==\u{e9}x",
            "ab==\u{e9}",
            "ab==\u{2028}",
            "ab==: x",
            "ab==:x",
            "ab==@host",
            "ab==?",
            "ab==!",
            "ab==\\n",
        ] {
            assert!(!super::starts_assignment(ended.as_bytes(), 0), "{ended:?}");
        }
        for assign in [
            "NAME==value",
            "NAME==%41",
            "NAME==1",
            "NAME==_v",
            "NAME==(1)",
            "NAME==[1]",
            "NAME=={1}",
            "NAME==$v",
            "x:=compute()",
            "x:= compute()",
            "x := compute()",
            "a == b",
            "NAME=value",
            "NAME: value",
        ] {
            assert!(super::starts_assignment(assign.as_bytes(), 0), "{assign:?}");
        }
    }

    #[test]
    fn azure_account_key_cut_by_a_line_break_is_redacted_whatever_follows_the_padding() {
        let key = format!("AccountKey=FAKE{}==", body(82, ALNUM));
        let n = key.len();
        for at in [12, 30, 50, n - 10, n - 3] {
            let (a, b) = (&key[..at], &key[at..]);
            for tail in [
                "",
                " to connect.",
                "\tto connect",
                ";Suffix=x",
                ", next",
                ".",
                ")",
                "\"",
                "\n",
                "\nmore prose here",
            ] {
                let ctx = format!("Use \"{a}\n{b}{tail}");
                for (api, out) in [
                    ("scrub", Scrubber::scrub(&ctx)),
                    ("redact_for_log", Scrubber::redact_for_log(&ctx)),
                ] {
                    assert!(
                        leftover(&key, 11, &out).is_none(),
                        "cut at {at}, tail {tail:?}, {api}: {out:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn code_after_a_wrapped_line_is_not_joined_onto_the_key_before_it() {
        let key = format!("AccountKey=FAKE{}==", body(82, ALNUM));
        let (a, b) = (&key[..40], &key[40..]);
        for next in [
            "x:=compute_the_total()",
            "total_value==other_value_here",
            "NAME==value_of_the_name",
            "result:=compute_everything(a, b)",
        ] {
            let ctx = format!("Set {a}\n{b}\n{next}\n");
            for (api, out) in [
                ("scrub", Scrubber::scrub(&ctx)),
                ("redact_for_log", Scrubber::redact_for_log(&ctx)),
            ] {
                assert!(out.ends_with(&format!("\n{next}\n")), "{api}: {out:?}");
                assert!(leftover(&key, 11, &out).is_none(), "{api}: {out:?}");
            }
        }
    }

    #[test]
    fn azure_account_key_cut_by_a_line_break_is_redacted_before_a_colon_or_an_at_sign() {
        let key = format!("AccountKey=FAKE{}==", body(82, ALNUM));
        let n = key.len();
        for at in [12, 30, 50, n - 10, n - 3] {
            let (a, b) = (&key[..at], &key[at..]);
            for tail in [":", ": ", ":x", ": next", "@host", "?", "!", "\\n"] {
                for ctx in [
                    format!("Use {a}\n{b}{tail}"),
                    format!("Use \"{a}\n{b}{tail}\""),
                ] {
                    for (api, out) in [
                        ("scrub", Scrubber::scrub(&ctx)),
                        ("redact_for_log", Scrubber::redact_for_log(&ctx)),
                    ] {
                        assert!(
                            leftover(&key, 11, &out).is_none(),
                            "cut at {at}, tail {tail:?}, {api}: {out:?}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn azure_account_key_cut_by_a_line_break_is_redacted_before_a_non_ascii_character() {
        let key = format!("AccountKey=FAKE{}==", body(82, ALNUM));
        let n = key.len();
        for at in [12, 30, 50, n - 10, n - 3] {
            let (a, b) = (&key[..at], &key[at..]);
            for tail in [
                "\u{2028}",
                "\u{2029}",
                "\u{a0}",
                "\u{3000}",
                "\u{200b}",
                "\u{feff}",
                "\u{e9}",
                "\u{2028}x",
                "\u{e9}t\u{e9}",
            ] {
                for ctx in [
                    format!("Use {a}\n{b}{tail}"),
                    format!("Use \"{a}\n{b}{tail} end\""),
                ] {
                    for (api, out) in [
                        ("scrub", Scrubber::scrub(&ctx)),
                        ("redact_for_log", Scrubber::redact_for_log(&ctx)),
                    ] {
                        assert!(
                            leftover(&key, 11, &out).is_none(),
                            "cut at {at}, tail {tail:?}, {api}: {out:?}"
                        );
                    }
                }
            }
        }
    }
}
