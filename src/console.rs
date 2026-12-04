//! The interactive status lines (`cliclack`) and the final error, through the
//! same redactor as the log lines.
//!
//! The tracing logs go to stderr through `scrubber::RedactingStderr`. The
//! status lines and the error that ends the program are written to stderr by
//! other code, so every one of them goes through `user_text` here first. The
//! binary imports `log`, `note` and `intro` from this module instead of from
//! `cliclack`, so a new message is covered without anyone having to remember.

use crate::scrubber::Scrubber;
use std::fmt::Display;
use std::io;

/// `text` as it may be shown on the terminal: credentials of every shape the
/// log redactor knows are masked. Line breaks are kept (notes span lines).
pub fn user_text(text: impl Display) -> String {
    Scrubber::redact_for_log(&text.to_string())
}

/// The error that ends the program, as printed on stderr: the whole cause
/// chain (`{:?}` of an `anyhow::Error`), redacted.
pub fn fatal_error_text(err: &anyhow::Error) -> String {
    format!("Error: {}", user_text(format!("{err:?}")))
}

/// `cliclack::intro`, redacted.
pub fn intro(title: impl Display) -> io::Result<()> {
    cliclack::intro(user_text(title))
}

/// `cliclack::note`, redacted.
pub fn note(prompt: impl Display, message: impl Display) -> io::Result<()> {
    cliclack::note(user_text(prompt), user_text(message))
}

/// `cliclack::log`, redacted.
pub mod log {
    use super::user_text;
    use std::fmt::Display;
    use std::io;

    pub fn info(text: impl Display) -> io::Result<()> {
        cliclack::log::info(user_text(text))
    }

    pub fn success(text: impl Display) -> io::Result<()> {
        cliclack::log::success(user_text(text))
    }

    pub fn warning(text: impl Display) -> io::Result<()> {
        cliclack::log::warning(user_text(text))
    }

    pub fn error(text: impl Display) -> io::Result<()> {
        cliclack::log::error(user_text(text))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Split so the source holds no token-shaped literal.
    const GITHUB: &str = concat!("gh", "p_FAKE0000000000000041abcdefghijklmnop");
    const AWS: &str = concat!("AK", "IAFAKEKEY0000042AB");

    #[test]
    fn status_lines_mask_known_credentials_and_keep_the_rest() {
        let text = user_text(format!(
            "server \"demo\" uses AWS_ACCESS_KEY_ID={AWS} and Bearer {GITHUB}\nsecond line"
        ));
        assert!(!text.contains(AWS), "{text}");
        assert!(!text.contains(GITHUB), "{text}");
        assert!(text.contains("server \"demo\""), "{text}");
        assert!(text.contains("\nsecond line"), "{text}");
    }

    #[test]
    fn the_fatal_error_is_redacted_through_its_whole_chain() {
        let err = anyhow::anyhow!("inner cause with {GITHUB}").context(format!("outer with {AWS}"));
        let text = fatal_error_text(&err);
        assert!(text.starts_with("Error: outer with"), "{text}");
        assert!(text.contains("inner cause with"), "{text}");
        assert!(!text.contains(AWS) && !text.contains(GITHUB), "{text}");
    }
}
