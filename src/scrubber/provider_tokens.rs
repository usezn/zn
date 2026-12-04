//! Provider token formats for the gateway log redactor.
//!
//! The same shapes and checks as the Node.js scrubber (`lib/scrub/patterns.js`)
//! and the Python preview: a known prefix, a bounded body, token boundaries on
//! both sides, and a random-body check where the Node pattern has one. Formats
//! without a prefix of their own (an Azure storage key) need their name.
//! Shapes that only look like a key in context in Node (a 32-hex `sk-` key, a
//! Twilio `SK` id, a Mailgun `key-`) have the same checks here, so hashes,
//! UUIDs and ordinary identifiers stay readable.
//!
//! These spans are for what the gateway logs and records, never for what it
//! forwards: `Scrubber::scrub` is unchanged.

use regex::Regex;
use std::sync::OnceLock;

use super::{char_after, char_before, shannon_bits};

/// Which characters may not touch a match on that side.
#[derive(Clone, Copy)]
enum Edge {
    /// No boundary check.
    Any,
    /// Not an ASCII letter or digit.
    Alnum,
    /// Not an ASCII letter, digit, `_` or `-` (the Node `NB`/`NA` boundaries).
    Token,
}

struct Format {
    /// Literal hints: the regex only runs when one of them is in the text.
    hints: &'static [&'static str],
    re: &'static str,
    before: Edge,
    after: Edge,
    /// Capture group that is the secret (0 = the whole match).
    group: usize,
    check: fn(&str) -> bool,
}

fn edge_ok(edge: Edge, c: Option<char>) -> bool {
    match (edge, c) {
        (Edge::Any, _) | (_, None) => true,
        (Edge::Alnum, Some(c)) => !c.is_ascii_alphanumeric(),
        (Edge::Token, Some(c)) => !(c.is_ascii_alphanumeric() || c == '_' || c == '-'),
    }
}

/// Character classes as the Node scrubber counts them: lower, upper, digit, other.
fn char_classes(s: &str) -> usize {
    let b = s.as_bytes();
    usize::from(b.iter().any(|c| c.is_ascii_lowercase()))
        + usize::from(b.iter().any(|c| c.is_ascii_uppercase()))
        + usize::from(b.iter().any(|c| c.is_ascii_digit()))
        + usize::from(b.iter().any(|c| !c.is_ascii_alphanumeric()))
}

/// Node `looksRandom(s, classes, bits)`.
fn random(s: &str, classes: usize, bits: f64) -> bool {
    !s.is_empty() && char_classes(s) >= classes && shannon_bits(s) >= bits
}

fn has_digit(s: &str) -> bool {
    s.bytes().any(|c| c.is_ascii_digit())
}

/// Node `hexSecret`: 32+ hex digits with a digit and a letter, some entropy, not a mask
/// or a counting run.
fn hex_secret(v: &str) -> bool {
    let b = v.as_bytes();
    let lower = v.to_ascii_lowercase();
    b.len() >= 32
        && b.iter().all(u8::is_ascii_hexdigit)
        && b.iter().any(u8::is_ascii_digit)
        && b.iter().any(u8::is_ascii_alphabetic)
        && shannon_bits(v) >= 3.0
        && !b.iter().all(|&c| c == b[0])
        && !["0123456789", "1234567890", "abcdef"]
            .iter()
            .any(|p| lower.starts_with(p))
}

/// Digit and hex letter in the body after `n` prefix bytes.
fn hex_mixed_after(v: &str, n: usize) -> bool {
    let body = &v[n..];
    has_digit(body) && body.bytes().any(|c| matches!(c, b'a'..=b'f' | b'A'..=b'F'))
}

/// A body of 34 letters that reads like a CamelCase identifier is a name, not a token.
fn identifier_like(s: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[a-z]*(?:[A-Z][a-z]{2,})*[A-Z]{0,3}[a-z]{0,2}$").unwrap())
        .is_match(s)
}

fn after_prefix<'a>(v: &'a str, prefixes: &[&str]) -> &'a str {
    prefixes.iter().find_map(|p| v.strip_prefix(p)).unwrap_or(v)
}

fn always(_: &str) -> bool {
    true
}

const FORMATS: &[Format] = &[
    // OpenAI-style key with a body of 40 to 200 characters (an Anthropic key has its own rule).
    Format {
        hints: &["sk-"],
        re: r"sk-[A-Za-z0-9_-]{40,200}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: |v| {
            if v.starts_with("sk-ant-") {
                return false;
            }
            let rest = &v[3..];
            let body = ["proj-", "svcacct-", "admin-", "or-v1-"]
                .iter()
                .find_map(|p| rest.strip_prefix(p).filter(|b| b.len() >= 40))
                .unwrap_or(rest);
            random(body, 2, 3.5) && has_digit(body)
        },
    },
    // Legacy `sk-` + 32 hex digits.
    Format {
        hints: &["sk-"],
        re: r"sk-[0-9a-f]{32}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: |v| hex_secret(&v[3..]),
    },
    Format {
        hints: &["GOCSPX-"],
        re: r"GOCSPX-[A-Za-z0-9_-]{28}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: always,
    },
    Format {
        hints: &["hf_"],
        re: r"hf_[A-Za-z0-9]{34,40}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: |v| {
            let b = &v[3..];
            (b.len() == 34 && b.bytes().all(|c| c.is_ascii_alphabetic()) && !identifier_like(b))
                || random(b, 3, 3.8)
        },
    },
    Format {
        hints: &["npm_"],
        re: r"npm_[A-Za-z0-9]{36}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: |v| random(&v[4..], 3, 3.8),
    },
    Format {
        hints: &["pypi-"],
        re: r"pypi-AgE[A-Za-z0-9_-]{50,}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: always,
    },
    Format {
        hints: &["SG."],
        re: r"SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: always,
    },
    // Twilio API key id: `SK` + 32 hex digits in one case.
    Format {
        hints: &["SK"],
        re: r"SK(?:[0-9a-f]{32}|[0-9A-F]{32})",
        before: Edge::Alnum,
        after: Edge::Alnum,
        group: 0,
        check: |v| hex_mixed_after(v, 2),
    },
    Format {
        hints: &["key-"],
        re: r"key-[0-9a-f]{32}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: |v| hex_mixed_after(v, 4),
    },
    Format {
        hints: &["shpat_", "shpca_", "shppa_", "shpss_"],
        re: r"shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: always,
    },
    Format {
        hints: &["_v1_"],
        re: r"do[opr]_v1_[a-f0-9]{64}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: always,
    },
    Format {
        hints: &["lin_api_"],
        re: r"lin_api_[A-Za-z0-9]{40}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: always,
    },
    Format {
        hints: &[":AA"],
        re: r"[0-9]{8,10}:AA[A-Za-z0-9_-]{33}",
        before: Edge::Alnum,
        after: Edge::Token,
        group: 0,
        check: always,
    },
    // Azure storage account key: only under its `AccountKey=` name.
    Format {
        hints: &["AccountKey="],
        re: r"AccountKey=([A-Za-z0-9+/]{86}==)",
        before: Edge::Any,
        after: Edge::Any,
        group: 1,
        check: always,
    },
    Format {
        hints: &["dapi"],
        re: r"dapi[a-f0-9]{32}(?:-[0-9])?",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: |v| hex_mixed_after(v, 4),
    },
    Format {
        hints: &["hvs.", "hvb."],
        re: r"hv[sb]\.[A-Za-z0-9_-]{24,}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: always,
    },
    Format {
        hints: &["NRAK-", "NRII-"],
        re: r"NR(?:AK|II)-[A-Z0-9]{27}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: always,
    },
    Format {
        hints: &["gsk_"],
        re: r"gsk_[A-Za-z0-9]{52}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: always,
    },
    Format {
        hints: &["xai-"],
        re: r"xai-[A-Za-z0-9]{80}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: always,
    },
    Format {
        hints: &["dckr_pat_", "dckr_oat_"],
        re: r"dckr_(?:pat|oat)_[A-Za-z0-9_-]{20,}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: |v| random(&v[9..], 2, 3.3),
    },
    Format {
        hints: &["zn_"],
        re: r"zn_[0-9a-f]{48}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: always,
    },
    Format {
        hints: &["tvly-"],
        re: r"tvly-[A-Za-z0-9_-]{20,}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: |v| has_digit(&v[5..]) && random(&v[5..], 2, 3.3),
    },
    // Firecrawl: the boundaries and the random body keep CSS classes such as `fc-icon-...` apart.
    Format {
        hints: &["fc-"],
        re: r"fc-[A-Za-z0-9]{20,}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: |v| has_digit(&v[3..]) && random(&v[3..], 2, 3.3),
    },
    Format {
        hints: &["polar_"],
        re: r"polar_(?:oat|pat|(?:at|rt)_[uo]|ci|cs)_[A-Za-z0-9_-]{20,}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: |v| {
            let body = after_prefix(
                v,
                &[
                    "polar_oat_",
                    "polar_pat_",
                    "polar_at_u_",
                    "polar_at_o_",
                    "polar_rt_u_",
                    "polar_rt_o_",
                    "polar_ci_",
                    "polar_cs_",
                ],
            );
            random(body, 2, 3.3)
        },
    },
    Format {
        hints: &["r8_"],
        re: r"r8_[A-Za-z0-9]{37}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: |v| random(&v[3..], 2, 3.3),
    },
    Format {
        hints: &["sbp_"],
        re: r"sbp_[A-Za-z0-9_-]{30,}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: |v| has_digit(&v[4..]) && random(&v[4..], 2, 3.3),
    },
    Format {
        hints: &["EAAA", "sq0atp-", "sq0csp-"],
        re: r"EAAA[A-Za-z0-9_-]{60}|sq0atp-[A-Za-z0-9_-]{22}|sq0csp-[A-Za-z0-9_-]{43}",
        before: Edge::Token,
        after: Edge::Token,
        group: 0,
        check: |v| random(after_prefix(v, &["EAAA", "sq0atp-", "sq0csp-"]), 2, 3.3),
    },
];

fn compiled() -> &'static [Regex] {
    static RES: OnceLock<Vec<Regex>> = OnceLock::new();
    RES.get_or_init(|| FORMATS.iter().map(|f| Regex::new(f.re).unwrap()).collect())
}

/// Byte spans of provider tokens in `text`, sorted, with overlapping or touching
/// spans merged, so they can be replaced in one pass.
pub(super) fn provider_token_spans(text: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    for (f, re) in FORMATS.iter().zip(compiled()) {
        if !f.hints.iter().any(|h| text.contains(h)) {
            continue;
        }
        let mut pos = 0;
        while pos < text.len() {
            let Some(caps) = re.captures_at(text, pos) else {
                break;
            };
            let whole = caps.get(0).expect("group 0 always matches");
            let next = text[whole.start()..]
                .chars()
                .next()
                .map_or(whole.start() + 1, |c| whole.start() + c.len_utf8());
            let ok = edge_ok(f.before, char_before(text, whole.start()))
                && edge_ok(f.after, char_after(text, whole.end()));
            match caps.get(f.group) {
                Some(m) if ok && (f.check)(m.as_str()) => {
                    spans.push((m.start(), m.end()));
                    pos = whole.end().max(next);
                }
                _ => pos = next,
            }
        }
    }
    spans.sort_unstable();
    let mut merged: Vec<(usize, usize)> = Vec::with_capacity(spans.len());
    for (s, e) in spans {
        match merged.last_mut() {
            Some(last) if s <= last.1 => last.1 = last.1.max(e),
            _ => merged.push((s, e)),
        }
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::super::Scrubber;
    use super::provider_token_spans;

    const ALNUM: &str = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const HEX: &str = "0123456789abcdef";
    const UPPER_NUM: &str = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

    /// A deterministic fictitious body: `n` characters of `alphabet`, never a real key.
    fn fake(alphabet: &str, n: usize, seed: u64) -> String {
        let a = alphabet.as_bytes();
        let mut x = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (0..n)
            .map(|_| {
                x = x
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                a[((x >> 33) % a.len() as u64) as usize] as char
            })
            .collect()
    }

    /// One fictitious key per provider: (name, key, secret part that must not survive).
    fn samples() -> Vec<(&'static str, String, String)> {
        let mut v = Vec::new();
        let mut add = |name: &'static str, prefix: &str, body: String| {
            v.push((name, format!("{prefix}{body}"), body));
        };
        add("openai_legacy", concat!("s", "k-"), fake(ALNUM, 48, 1));
        add("openai_hex", concat!("s", "k-"), fake(HEX, 32, 2));
        add(
            "google_oauth_secret",
            concat!("GOC", "SPX-"),
            fake(ALNUM, 28, 3),
        );
        add("huggingface", concat!("h", "f_"), fake(ALNUM, 34, 4));
        add("npm", concat!("np", "m_"), fake(ALNUM, 36, 5));
        add("pypi", concat!("py", "pi-AgE"), fake(ALNUM, 60, 6));
        add(
            "sendgrid",
            concat!("S", "G."),
            format!("{}.{}", fake(ALNUM, 22, 7), fake(ALNUM, 43, 8)),
        );
        add("twilio_key_sid", concat!("S", "K"), fake(HEX, 32, 9));
        add("mailgun", concat!("ke", "y-"), fake(HEX, 32, 10));
        add("shopify", concat!("shp", "ca_"), fake(HEX, 32, 11));
        add("digitalocean", concat!("do", "p_v1_"), fake(HEX, 64, 12));
        add("linear", concat!("lin_", "api_"), fake(ALNUM, 40, 13));
        add(
            "telegram_bot",
            "",
            format!("{}:AA{}", fake("0123456789", 10, 14), fake(ALNUM, 33, 15)),
        );
        add(
            "azure_storage",
            concat!(
                "DefaultEndpointsProtocol=https;AccountName=example;Account",
                "Key="
            ),
            format!("{}==", fake(ALNUM, 86, 16)),
        );
        add("databricks", concat!("da", "pi"), fake(HEX, 32, 17));
        add("vault", concat!("hv", "s."), fake(ALNUM, 30, 18));
        add("newrelic", concat!("NR", "II-"), fake(UPPER_NUM, 27, 19));
        add("groq", concat!("gs", "k_"), fake(ALNUM, 52, 20));
        add("xai", concat!("xa", "i-"), fake(ALNUM, 80, 21));
        add("dockerhub", concat!("dckr_", "pat_"), fake(ALNUM, 27, 22));
        add("zn_api", concat!("z", "n_"), fake(HEX, 48, 23));
        add("tavily", concat!("tv", "ly-"), fake(ALNUM, 32, 24));
        add("firecrawl", concat!("f", "c-"), fake(ALNUM, 32, 25));
        add("polar", concat!("polar_", "oat_"), fake(ALNUM, 32, 26));
        add("replicate", concat!("r", "8_"), fake(ALNUM, 37, 27));
        add("supabase", concat!("sb", "p_"), fake(ALNUM, 40, 28));
        add("square", concat!("EA", "AA"), fake(ALNUM, 60, 29));
        v
    }

    fn contexts(key: &str) -> Vec<String> {
        vec![
            key.to_string(),
            format!("export SERVICE_CRED={key}"),
            format!("DEBUG=1\nSERVICE_CRED={key}\n"),
            format!("{{\"cred\":\"{key}\",\"n\":1}}"),
            format!("calling tool with {key}, then stopping."),
        ]
    }

    #[test]
    fn test_redact_for_log_masks_each_provider_format_in_every_context() {
        for (name, key, body) in samples() {
            for text in contexts(&key) {
                let out = Scrubber::redact_for_log(&text);
                assert!(
                    !out.contains(&body),
                    "{name}: the secret survived in {out:?}"
                );
                assert!(out.contains("[SECRET_REDACTED]"), "{name}: {out:?}");
            }
        }
    }

    #[test]
    fn test_scrub_keeps_forwarded_provider_tokens() {
        // The forwarding path keeps a call's arguments; only the log copy is masked.
        let key = format!("{}{}", concat!("gs", "k_"), fake(ALNUM, 52, 40));
        let text = format!("calling tool with {key}");
        assert_eq!(Scrubber::scrub(&text), text);
    }

    #[test]
    fn test_context_bound_formats_need_their_shape() {
        // Twilio id: mixed case is not a SID, and a longer alphanumeric run is not one either.
        let mixed = format!("S{}{}", "K", "aB3dE5f7A9b1C3d5E7f9A1b3C5d7E9f1");
        assert!(provider_token_spans(&mixed).is_empty());
        let glued = format!("xS{}{}", "K", fake(HEX, 32, 41));
        assert!(provider_token_spans(&glued).is_empty());
        // 32 hex digits after `sk-` that are a mask or a counting run.
        for body in ["0".repeat(32), format!("0123456789{}", fake(HEX, 22, 42))] {
            let text = format!("{}{}", concat!("s", "k-"), body);
            assert!(provider_token_spans(&text).is_empty(), "{text}");
        }
        // An Azure-shaped value without its AccountKey name.
        let blob = format!("data={}==", fake(ALNUM, 86, 43));
        assert!(provider_token_spans(&blob).is_empty());
        // A Mailgun-shaped key needs a digit and a letter.
        let digits = format!("{}{}", concat!("ke", "y-"), "1".repeat(32));
        assert!(provider_token_spans(&digits).is_empty());
    }

    #[test]
    fn test_ordinary_text_is_not_redacted() {
        let keep = [
            // Identifiers, slugs and CSS classes that share a prefix.
            "fc-icon-button-primary-large-rounded",
            "sk-this-is-a-blog-post-title-about-api-keys-and-more",
            concat!("h", "f_", "HuggingFaceModelConfigLoaderClassX"),
            "the vault path hvs.short is fine",
            "npm_install_dependencies_for_the_project_now",
            "SG.config.value",
            "polar_oat_aaaaaaaaaaaaaaaaaaaaaaaa",
            "r8_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "dckr_pat_xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
            "AccountName=example;EndpointSuffix=core.windows.net",
            // Hashes in commit messages and build output.
            "commit 9fceb02d0ae598e95dc970b74767f19372d61af8 fixes the parser",
            "sha256: 2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae",
            "merge 1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d into main",
            // UUIDs.
            "request 123e4567-e89b-12d3-a456-426614174000 done",
            "SK-123e4567-e89b-12d3-a456-426614174000",
            "id=550e8400-e29b-41d4-a716-446655440000",
            // A 32-hex md5 next to words that are not prefixes.
            "cache-key d41d8cd98f00b204e9800998ecf8427e",
            "monkey-d41d8cd98f00b204e9800998ecf8427e",
            "rapidapi d41d8cd98f00b204e9800998ecf8427e",
            // Ordinary prose and code.
            "let task_count = tasks.iter().filter(|t| t.done).count();",
            "time 12345678:AA is not a bot token",
        ];
        for text in keep {
            assert!(provider_token_spans(text).is_empty(), "spans in {text:?}");
            assert_eq!(Scrubber::redact_for_log(text), text, "changed: {text:?}");
        }
    }

    #[test]
    fn test_overlapping_and_adjacent_tokens_do_not_panic() {
        let s = samples();
        let docker = &s.iter().find(|x| x.0 == "dockerhub").unwrap().1;
        // A vault token whose body holds a Docker token: two overlapping spans, one marker.
        let nested = format!("{}{}", concat!("hv", "s."), docker);
        assert_eq!(provider_token_spans(&nested).len(), 1);
        let out = Scrubber::redact_for_log(&nested);
        assert_eq!(out, "[SECRET_REDACTED]");
        // Every key glued to the next by separators, multibyte text and JSON escapes.
        let seps = ["", " ", "\n", "é", "\\n", ",", "\"", "→", "\u{200b}"];
        for (i, (_, a, _)) in s.iter().enumerate() {
            for (j, (_, b, _)) in s.iter().enumerate() {
                let sep = seps[(i + j) % seps.len()];
                let text = format!("ü{a}{sep}{b}ñ");
                let spans = provider_token_spans(&text);
                assert!(spans.windows(2).all(|w| w[0].1 < w[1].0), "{spans:?}");
                for &(st, en) in &spans {
                    assert!(text.is_char_boundary(st) && text.is_char_boundary(en));
                }
                let _ = Scrubber::redact_for_log(&text);
            }
        }
    }
}
