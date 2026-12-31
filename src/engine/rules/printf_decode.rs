//! Reading `printf FORMAT` and `echo -e STRING` the way a shell reads their output, when that output is run.
//!
//! `printf '\x72\x6d -rf dir' | sh` prints a command line and hands it to a shell: the words the rules look for
//! (`rm`, `reboot`, a protected path) never appear in the text as written. This module finds the literal strings
//! of those two commands whose output is read as code or as arguments, and returns the text each one spells, so
//! the caller can run it through the same checks as an ordinary command line.
//!
//! The output counts as run when the command
//! - sits inside `$( )` or backticks (the output is a command, a command word or an argument), or
//! - is piped, directly or through more pipe stages, into a shell, `xargs`, an interpreter or a wrapper that runs
//!   its arguments (`sudo sh`, `env bash`), or
//! - is part of the script text of `sh -c '...'`, which is read again the same way (depth limited).
//!
//! Only literal strings are read. A word with a variable or a substitution, a format with anything but `%s` and
//! `%b`, `printf -v`, an `echo` without `-e`, or an output that is too long gives nothing: the line keeps the
//! behaviour it had before. Output sent to a file or to a program that does not run it (`cat`) is not read.
//! Not handled: a printf in a `( ... )` or `{ ... }` group that is piped as a whole.

use super::{command_name, env_assignment, wrapper_spec, INTERPRETERS};

/// Longest decoded text read (bytes). A longer one is skipped.
const MAX_DECODED: usize = 8192;
/// How deep `sh -c '<script>'` and `$( )` nesting is followed.
const MAX_DEPTH: u8 = 4;
/// The format of a printf is reused while arguments are left; this bounds it.
const MAX_FORMAT_PASSES: usize = 16;

/// The text of every literal `printf` / `echo -e` string in `line` whose output is run (see the module text).
pub(super) fn shell_fed_texts(line: &str) -> Vec<String> {
    // Fast path: the two command names are substrings of the word that names them.
    if !line.contains("printf") && !line.contains("echo") {
        return Vec::new();
    }
    let mut out = Vec::new();
    scan(line, false, 0, &mut out);
    out
}

struct Word {
    text: String,
    literal: bool,
}

struct Command {
    words: Vec<Word>,
    /// its output goes into the next command (`|`, `|&`)
    pipes_on: bool,
    /// its output goes to a file (`> f`, `>> f`)
    redirected: bool,
}

fn scan(line: &str, in_subst: bool, depth: u8, out: &mut Vec<String>) {
    if depth > MAX_DEPTH {
        return;
    }
    let commands = parse(line, depth, out);
    let runs = reaches_runner(&commands);
    for (i, cmd) in commands.iter().enumerate() {
        // `sh -c '<script>'`: the script text is a line of its own
        if let Some(script) = shell_script_arg(&cmd.words) {
            scan(&script, false, depth + 1, out);
        }
        let Some(text) = command_output(&cmd.words) else {
            continue;
        };
        let fed = in_subst || (!cmd.redirected && runs[i]);
        if fed && !out.contains(&text) {
            out.push(text);
        }
    }
}

/// For each command, whether the pipeline that starts at it reaches a command that runs what it
/// reads. Worked out from the last command back, so a long pipeline is walked once.
fn reaches_runner(commands: &[Command]) -> Vec<bool> {
    let mut runs = vec![false; commands.len()];
    for i in (0..commands.len().saturating_sub(1)).rev() {
        runs[i] = commands[i].pipes_on && (runs_its_input(&commands[i + 1].words) || runs[i + 1]);
    }
    runs
}

fn word_name(words: &[Word]) -> Option<(usize, String)> {
    let s = words
        .iter()
        .position(|w| env_assignment(&w.text).is_none())?;
    Some((s, command_name(&words[s].text)))
}

fn runs_its_input(words: &[Word]) -> bool {
    let Some((_, name)) = word_name(words) else {
        return false;
    };
    let name = name.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.');
    wrapper_spec(name).is_some() || INTERPRETERS.contains(&name) || name == "su"
}

/// The script word of `sh -c SCRIPT` (also `bash -lc`, `eval SCRIPT...`).
fn shell_script_arg(words: &[Word]) -> Option<String> {
    let (s, name) = word_name(words)?;
    let rest = &words[s + 1..];
    match name.as_str() {
        "sh" | "bash" | "zsh" | "dash" | "ksh" => {
            let k = rest.iter().position(|w| {
                w.text.len() >= 2
                    && w.text.starts_with('-')
                    && !w.text.starts_with("--")
                    && w.text[1..].chars().all(|c| c.is_ascii_alphabetic())
                    && w.text.ends_with('c')
            })?;
            let w = rest.get(k + 1)?;
            Some(w.text.clone())
        }
        "eval" if !rest.is_empty() => Some(
            rest.iter()
                .map(|w| w.text.as_str())
                .collect::<Vec<_>>()
                .join(" "),
        ),
        _ => None,
    }
}

/// Cut a command line into simple commands. Command substitutions found on the way are scanned at once
/// (their output is run or used as an argument by definition).
// the macros reset the word state also after the last word of the line, where nothing reads it
#[allow(unused_assignments)]
fn parse(line: &str, depth: u8, out: &mut Vec<String>) -> Vec<Command> {
    let chars: Vec<char> = line.chars().collect();
    let n = chars.len();
    let mut commands: Vec<Command> = Vec::new();
    let mut words: Vec<Word> = Vec::new();
    let mut cur = String::new();
    let mut started = false;
    let mut literal = true;
    let mut redirected = false;
    let (mut in_single, mut in_double) = (false, false);
    let mut i = 0;

    macro_rules! end_word {
        () => {
            if started {
                words.push(Word {
                    text: std::mem::take(&mut cur),
                    literal,
                });
            }
            started = false;
            literal = true;
        };
    }
    macro_rules! end_command {
        ($pipe:expr) => {
            end_word!();
            if !words.is_empty() {
                commands.push(Command {
                    words: std::mem::take(&mut words),
                    pipes_on: $pipe,
                    redirected,
                });
            } else if $pipe {
                // an empty stage keeps the pipeline connected
                commands.push(Command {
                    words: Vec::new(),
                    pipes_on: true,
                    redirected: false,
                });
            }
            redirected = false;
        };
    }

    while i < n {
        let c = chars[i];
        let next = chars.get(i + 1).copied();
        if in_single {
            if c == '\'' {
                in_single = false;
            } else {
                cur.push(c);
            }
            i += 1;
            continue;
        }
        match c {
            '\\' => {
                match next {
                    Some('\n') => {}
                    Some(x) if in_double => {
                        if matches!(x, '$' | '`' | '"' | '\\') {
                            cur.push(x);
                        } else {
                            cur.push('\\');
                            cur.push(x);
                        }
                    }
                    Some(x) => cur.push(x),
                    None => cur.push('\\'),
                }
                started = true;
                i += 2;
            }
            '\'' if !in_double => {
                in_single = true;
                started = true;
                i += 1;
            }
            '"' => {
                in_double = !in_double;
                started = true;
                i += 1;
            }
            '$' if next == Some('\'') && !in_double => {
                // an ANSI-C string: $'\x72\x6d'
                let mut j = i + 2;
                let mut raw = String::new();
                while j < n && chars[j] != '\'' {
                    if chars[j] == '\\' && j + 1 < n {
                        raw.push(chars[j]);
                        j += 1;
                    }
                    raw.push(chars[j]);
                    j += 1;
                }
                match decode_escapes(&raw, Mode::Format) {
                    Some((bytes, _)) => cur.push_str(&String::from_utf8_lossy(&bytes)),
                    None => literal = false,
                }
                started = true;
                i = j + 1;
            }
            '$' if next == Some('(') => {
                let open = i + 2;
                let close = matching_paren(&chars, open);
                let inner: String = chars[open..close.min(n)].iter().collect();
                scan(&inner, true, depth + 1, out);
                literal = false;
                started = true;
                cur.push('$');
                i = close + 1;
            }
            '`' => {
                let mut j = i + 1;
                let mut inner = String::new();
                while j < n && chars[j] != '`' {
                    // inside backticks a backslash only escapes a backtick, a backslash or a dollar sign
                    if chars[j] == '\\' && j + 1 < n && matches!(chars[j + 1], '`' | '\\' | '$') {
                        j += 1;
                    }
                    inner.push(chars[j]);
                    j += 1;
                }
                scan(&inner, true, depth + 1, out);
                literal = false;
                started = true;
                cur.push('$');
                i = j + 1;
            }
            '$' => {
                // a variable, `${...}`, `$((...))`, `$1` ...: what it holds is not known
                if matches!(next, Some(x) if x.is_ascii_alphanumeric() || matches!(x, '_' | '{' | '@' | '*' | '#' | '?' | '$' | '!' | '-'))
                {
                    literal = false;
                }
                cur.push('$');
                started = true;
                i += 1;
            }
            _ if in_double => {
                cur.push(c);
                started = true;
                i += 1;
            }
            ' ' | '\t' => {
                end_word!();
                i += 1;
            }
            '\n' | ';' | '(' | ')' => {
                end_command!(false);
                i += 1;
            }
            '&' if next == Some('>') => {
                // `&> file`: both outputs go to a file; the `>` is read next round
                end_word!();
                i += 1;
            }
            '&' => {
                end_command!(false);
                i += if next == Some('&') { 2 } else { 1 };
            }
            '|' => {
                if next == Some('|') {
                    end_command!(false);
                    i += 2;
                } else {
                    end_command!(true);
                    i += if next == Some('&') { 2 } else { 1 };
                }
            }
            '>' | '<' => {
                // a redirection: the target word is not an argument. `2>`, `2>&1` leave standard output alone.
                let fd = if started && cur.chars().all(|d| d.is_ascii_digit()) {
                    let d = std::mem::take(&mut cur);
                    started = false;
                    literal = true;
                    Some(d)
                } else {
                    end_word!();
                    None
                };
                i += 1;
                let dup = c == '>' && chars.get(i) == Some(&'&');
                let to_stdout = c == '>' && !dup && matches!(fd.as_deref(), None | Some("1"));
                while i < n && matches!(chars[i], '>' | '<' | '&' | '|') {
                    i += 1;
                }
                while i < n && matches!(chars[i], ' ' | '\t') {
                    i += 1;
                }
                // skip the target word
                while i < n && !matches!(chars[i], ' ' | '\t' | '\n' | ';' | '|' | '&' | '(' | ')')
                {
                    if matches!(chars[i], '\'' | '"') {
                        let q = chars[i];
                        i += 1;
                        while i < n && chars[i] != q {
                            i += 1;
                        }
                    }
                    i += 1;
                }
                if to_stdout {
                    redirected = true;
                }
            }
            _ => {
                cur.push(c);
                started = true;
                i += 1;
            }
        }
    }
    end_command!(false);
    commands
}

/// Index of the `)` that closes the `(` before `from` (naive about quotes, good enough to bound the inner text).
fn matching_paren(chars: &[char], from: usize) -> usize {
    let mut depth = 1usize;
    let mut j = from;
    let mut quote: Option<char> = None;
    while j < chars.len() {
        let c = chars[j];
        match quote {
            Some('\'') => {
                if c == '\'' {
                    quote = None;
                }
            }
            Some(q) => {
                if c == '\\' {
                    j += 1;
                } else if c == q {
                    quote = None;
                }
            }
            None => match c {
                '\'' | '"' => quote = Some(c),
                '\\' => j += 1,
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    if depth == 0 {
                        return j;
                    }
                }
                _ => {}
            },
        }
        j += 1;
    }
    chars.len()
}

/// The text a literal `printf` or `echo -e` command prints, or `None` when it is not one or cannot be read safely.
fn command_output(words: &[Word]) -> Option<String> {
    let (s, name) = word_name(words)?;
    if !words[s].literal {
        return None;
    }
    let args = &words[s + 1..];
    if args.iter().any(|w| !w.literal) {
        return None;
    }
    let bytes = match name.as_str() {
        "printf" => printf_output(args)?,
        "echo" => echo_output(args)?,
        _ => return None,
    };
    if bytes.is_empty() || bytes.len() > MAX_DECODED {
        return None;
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn printf_output(args: &[Word]) -> Option<Vec<u8>> {
    let mut args: Vec<&str> = args.iter().map(|w| w.text.as_str()).collect();
    if args.first() == Some(&"--") {
        args.remove(0);
    }
    let fmt = *args.first()?;
    if fmt.starts_with('-') && fmt.len() > 1 {
        // `-v var` stores the text in a variable instead of printing it
        return None;
    }
    let values = &args[1..];
    let mut next_value = 0usize;
    let mut out: Vec<u8> = Vec::new();
    for _ in 0..MAX_FORMAT_PASSES {
        let used_before = next_value;
        let fchars: Vec<char> = fmt.chars().collect();
        let mut k = 0;
        let mut piece = String::new();
        while k < fchars.len() {
            if fchars[k] == '%' {
                let conv = *fchars.get(k + 1)?;
                match conv {
                    '%' => piece.push('%'),
                    'b' | 's' => {
                        flush_format(&mut piece, &mut out)?;
                        let v = values.get(next_value).copied().unwrap_or("");
                        next_value += 1;
                        if conv == 'b' {
                            let (bytes, stop) = decode_escapes(v, Mode::Argument)?;
                            out.extend(bytes);
                            if stop {
                                return Some(out);
                            }
                        } else {
                            out.extend(v.as_bytes());
                        }
                    }
                    // width, precision, numbers and the rest: not read
                    _ => return None,
                }
                k += 2;
            } else {
                piece.push(fchars[k]);
                k += 1;
            }
        }
        flush_format(&mut piece, &mut out)?;
        if next_value >= values.len() || next_value == used_before {
            break;
        }
    }
    Some(out)
}

fn flush_format(piece: &mut String, out: &mut Vec<u8>) -> Option<()> {
    if !piece.is_empty() {
        let (bytes, _) = decode_escapes(piece, Mode::Format)?;
        out.extend(bytes);
        piece.clear();
    }
    Some(())
}

fn echo_output(args: &[Word]) -> Option<Vec<u8>> {
    let mut interpret = false;
    let mut k = 0;
    while let Some(w) = args.get(k) {
        let t = w.text.as_str();
        if t.len() >= 2
            && t.starts_with('-')
            && t[1..].chars().all(|c| matches!(c, 'n' | 'e' | 'E'))
        {
            for c in t[1..].chars() {
                match c {
                    'e' => interpret = true,
                    'E' => interpret = false,
                    _ => {}
                }
            }
            k += 1;
        } else {
            break;
        }
    }
    if !interpret {
        return None;
    }
    let joined = args[k..]
        .iter()
        .map(|w| w.text.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    let (bytes, _) = decode_escapes(&joined, Mode::Argument)?;
    Some(bytes)
}

fn push_char(out: &mut Vec<u8>, ch: char) {
    let mut buf = [0u8; 4];
    out.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    /// a printf format and `$'...'`: `\NNN` is one to three octal digits
    Format,
    /// `echo -e` and a `%b` argument: `\0NNN` (a zero and up to three digits); `\c` stops the output
    Argument,
}

/// Decode the backslash escapes of `s` into the bytes a shell would print. The flag is true when `\c` cut the
/// output. `None` when a value is not a character (a surrogate, more than U+10FFFF).
fn decode_escapes(s: &str, mode: Mode) -> Option<(Vec<u8>, bool)> {
    let chars: Vec<char> = s.chars().collect();
    let n = chars.len();
    let mut out: Vec<u8> = Vec::with_capacity(n);
    let mut i = 0;
    let digits = |from: usize, max: usize, radix: u32| -> (u32, usize) {
        let mut v = 0u32;
        let mut k = from;
        while k < n && k - from < max {
            match chars[k].to_digit(radix) {
                Some(d) => v = v.saturating_mul(radix).saturating_add(d),
                None => break,
            }
            k += 1;
        }
        (v, k)
    };
    while i < n {
        let c = chars[i];
        if c != '\\' {
            push_char(&mut out, c);
            i += 1;
            continue;
        }
        let Some(&e) = chars.get(i + 1) else {
            out.push(b'\\');
            i += 1;
            continue;
        };
        i += 2;
        match e {
            '\\' => out.push(b'\\'),
            'a' => out.push(7),
            'b' => out.push(8),
            'e' | 'E' => out.push(27),
            'f' => out.push(12),
            'n' => out.push(b'\n'),
            'r' => out.push(b'\r'),
            't' => out.push(b'\t'),
            'v' => out.push(11),
            '"' => out.push(b'"'),
            '\'' => out.push(b'\''),
            '?' => out.push(b'?'),
            'c' if mode == Mode::Argument => return Some((out, true)),
            'x' => {
                let (v, k) = digits(i, 2, 16);
                if k > i {
                    out.push(v as u8);
                    i = k;
                } else {
                    out.extend_from_slice(b"\\x");
                }
            }
            'u' | 'U' => {
                let (v, k) = digits(i, if e == 'u' { 4 } else { 8 }, 16);
                if k > i {
                    push_char(&mut out, char::from_u32(v)?);
                    i = k;
                } else {
                    out.push(b'\\');
                    out.push(e as u8);
                }
            }
            '0'..='7' => {
                // `\0NNN` (echo -e, %b): a zero and up to three more digits. `\NNN`: up to three digits.
                let start = if e == '0' && mode == Mode::Argument {
                    i
                } else {
                    i - 1
                };
                let (v, k) = digits(start, 3, 8);
                out.push((v & 0xff) as u8);
                i = k;
            }
            other => {
                out.push(b'\\');
                push_char(&mut out, other);
            }
        }
    }
    Some((out, false))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(line: &str) -> Vec<String> {
        shell_fed_texts(line)
    }

    #[test]
    fn printf_hex_and_octal_into_a_shell_are_decoded() {
        assert_eq!(one("printf '\\x72\\x6d -rf d' | sh"), vec!["rm -rf d"]);
        assert_eq!(one("printf '\\162\\155 -rf d' | bash"), vec!["rm -rf d"]);
        assert_eq!(
            one("printf '%b' '\\162\\155 -rf d' | zsh"),
            vec!["rm -rf d"]
        );
        assert_eq!(one("printf '\\u0072m x' | dash"), vec!["rm x"]);
    }

    #[test]
    fn echo_e_variants_are_decoded() {
        assert_eq!(one("echo -e '\\x72\\x6d x' | sh"), vec!["rm x"]);
        assert_eq!(one("echo -en '\\x72\\x6d x' | sh"), vec!["rm x"]);
        assert_eq!(one("echo -ne '\\x72\\x6d x' | sh"), vec!["rm x"]);
        assert_eq!(one("echo -e '\\0162\\0155 x' | sh"), vec!["rm x"]);
        // without -e (or with -E last) echo prints the backslashes as they are
        assert!(one("echo '\\x72\\x6d x' | sh").is_empty());
        assert!(one("echo -eE '\\x72\\x6d x' | sh").is_empty());
    }

    #[test]
    fn substitutions_eval_and_sh_c_are_decoded() {
        assert_eq!(one("sh -c \"$(printf '\\x72\\x6d x')\""), vec!["rm x"]);
        assert_eq!(one("eval \"$(printf '\\162\\155 x')\""), vec!["rm x"]);
        assert_eq!(one("x=`echo -e '\\x72m x'`"), vec!["rm x"]);
        assert_eq!(one("sh -c 'printf \"\\\\x72m x\" | sh'"), vec!["rm x"]);
    }

    #[test]
    fn xargs_and_wrappers_count_as_runners() {
        assert_eq!(one("printf '\\x2fetc' | xargs cat"), vec!["/etc"]);
        assert_eq!(one("printf '\\x72m' | sudo sh"), vec!["rm"]);
        assert_eq!(one("printf '\\x72m' | tee o | sh"), vec!["rm"]);
    }

    #[test]
    fn output_that_is_not_run_is_not_read() {
        assert!(one("printf '\\x72\\x6d x' | cat").is_empty());
        assert!(one("printf '\\x72\\x6d x' > notes.txt").is_empty());
        assert!(one("printf '\\x72\\x6d x' > notes.txt | sh").is_empty());
        assert!(one("printf '\\x72\\x6d x'").is_empty());
        assert!(one("printf '\\x72\\x6d x' 2>&1 | sh").len() == 1);
        assert!(one("printf '\\x72\\x6d x' | tee notes.txt").is_empty());
    }

    #[test]
    fn strings_that_are_not_literal_or_not_readable_give_nothing() {
        assert!(one("printf \"\\x72$X\" | sh").is_empty());
        assert!(one("printf '%d' 5 | sh").is_empty());
        assert!(one("printf '%5s' a | sh").is_empty());
        assert!(one("printf -v out '\\x72m' | sh").is_empty());
        // a value that is not a character (a surrogate) cannot be read
        assert!(one("printf '\\ud800' | sh").is_empty());
    }

    #[test]
    fn format_with_arguments() {
        assert_eq!(one("printf '%s %b' rm '\\x2d\\x72f' | sh"), vec!["rm -rf"]);
        assert_eq!(one("printf '%s\\n' '\\x72m' | sh"), vec!["\\x72m\n"]);
    }

    #[test]
    fn quotes_and_escapes_are_read_like_the_shell_does() {
        // `$'...'` is decoded, also with a quote inside; between double quotes it is plain text
        assert_eq!(one(r"printf $'\x6cs' | sh"), vec!["ls"]);
        assert_eq!(one(r"printf $'a\'b' | sh"), vec!["a'b"]);
        assert_eq!(one(r#"printf "a$'b'" | sh"#), vec!["a$'b'"]);
        // between double quotes a backslash stays before most letters
        assert_eq!(one(r#"printf "\x6cs" | sh"#), vec!["ls"]);
        // inside backticks two backslashes are one
        assert_eq!(one(r"x=`echo -e '\\x6cs'`"), vec!["ls"]);
        assert_eq!(one(r"x=`printf 'a\$b'`"), vec!["a$b"]);
        // an escaped quote does not end the string, so the `)` after it does not close the substitution
        assert_eq!(one(r#"x=$(printf "a\")b")"#), vec!["a\")b"]);
        // a line that ends in the middle of a string or a redirection
        assert!(one(r"printf $'a\").is_empty());
        assert!(one("printf 'a' >").is_empty());
    }

    #[test]
    fn what_follows_a_substitution_or_a_background_command_is_read_on_its_own() {
        assert_eq!(one("x=$(printf 'a'); printf 'b' | sh"), vec!["a", "b"]);
        assert_eq!(one("x=$(printf 'a'); printf 'b'"), vec!["a"]);
        assert!(one("printf 'a' & ls | sh").is_empty());
        assert!(one("printf 'a' &> notes.txt | sh").is_empty());
    }

    #[test]
    fn the_script_of_a_shell_or_eval_is_found_after_other_words() {
        assert_eq!(one("bash abc -c 'printf a | sh'"), vec!["a"]);
        assert_eq!(one("bash --posix -c 'printf a | sh'"), vec!["a"]);
        assert_eq!(one("eval 'printf a | sh'"), vec!["a"]);
        assert!(one("eval; printf a").is_empty());
    }

    #[test]
    fn nesting_and_length_have_a_limit() {
        let nested = |n: usize| format!("{}printf a{}", "$(".repeat(n), ")".repeat(n));
        assert_eq!(one(&nested(usize::from(MAX_DEPTH))), vec!["a"]);
        assert!(one(&nested(usize::from(MAX_DEPTH) + 1)).is_empty());
        let long = |n: usize| one(&format!("printf {} | sh", "a".repeat(n))).len();
        assert_eq!(long(MAX_DECODED), 1);
        assert_eq!(long(MAX_DECODED + 1), 0);
    }

    #[test]
    fn newline_escape_is_a_real_line_break() {
        assert_eq!(one("printf 'ls\\nrm x' | sh"), vec!["ls\nrm x"]);
    }
}
