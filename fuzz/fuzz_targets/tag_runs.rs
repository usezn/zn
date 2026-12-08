//! The Unicode tag character reader (`decode_tag_runs`): arbitrary text must never panic it, and what it
//! returns must stay within the size of its input and carry no tag character except inside a subdivision flag.
#![no_main]

use libfuzzer_sys::fuzz_target;
use zn::engine::rules::{decode_tag_runs, fold_system1, fold_system1_spaced};

fn is_tag(c: char) -> bool {
    (0xE0000..=0xE007F).contains(&(c as u32))
}

fuzz_target!(|data: &[u8]| {
    let Ok(text) = std::str::from_utf8(data) else {
        return;
    };
    if let Some(out) = decode_tag_runs(text) {
        // A tag character takes 4 bytes and spells at most 1, and a run adds two spaces: never longer.
        assert!(out.len() <= text.len(), "decoded text longer than its input");
        if !text.contains('\u{1F3F4}') {
            assert!(!out.chars().any(is_tag), "a tag character survived outside a flag");
        }
    } else if !text.chars().any(is_tag) {
        // Nothing to read when there is no tag character.
    }
    let _ = fold_system1(text);
    let _ = fold_system1_spaced(text);
});
