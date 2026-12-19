"""
CLI entrypoint for zn-gate (Python SDK).
Pure Python stdlib. Zero external dependencies.
"""

from __future__ import annotations

import argparse
import bisect
import errno
import json
import os
import stat
import re
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

from . import __version__
from .rules import RULES_VERSION, evaluate, mask_pii_preview, mask_token_runs
from .rules import SECRET_PATTERNS as _DLP_PATTERNS, redact_secrets as _dlp_redact, redact_scan_secrets as _scan_redact
from . import mcp_secrets as _mcp
from .shell_names import npx_name, zn_gate_name
from .node_tools import node_available
from .evidence import verify_evidence_ledger, get_evidence_stats, export_evidence_ledger, recovery_hint, EVIDENCE_FILE
from .evidence_timesketch import manifest_text, sha256_file
from .evidence_pack import PackReadError, check_evidence_pack, pack_target_problem, validate_pack_options, write_evidence_pack
from .evidence_actions import (
    ExportOptionError,
    ExportSignError,
    export_agent_actions,
    sign_export_bytes,
    signature_envelope_text,
    verify_export_signature,
)
from .win_path import normalize_win32_spelling


# The cloud client loads urllib, http.client and ssl. These wrappers import it
# on first use, so the local commands never pay for it. The names stay in this
# module, so callers and tests that patch zn_gate.cli.analyze keep working.
def analyze(*args: Any, **kwargs: Any) -> Any:
    from .client import analyze as _analyze
    return _analyze(*args, **kwargs)


def is_cloud_enabled(*args: Any, **kwargs: Any) -> Any:
    from .client import is_cloud_enabled as _is_cloud_enabled
    return _is_cloud_enabled(*args, **kwargs)


def _local_only_env() -> bool:
    from .client import local_only_env
    return local_only_env()


def resolve_endpoint(*args: Any, **kwargs: Any) -> Any:
    from .client import resolve_endpoint as _resolve_endpoint
    return _resolve_endpoint(*args, **kwargs)

# Secrets that span several lines (a PEM private key block). The line-by-line
# scan never sees BEGIN and END together, so these run on the whole file.
# Each entry: (rule name, pattern, header pattern shown instead of the match).
_MULTILINE_RULES = [
    (name, rx, re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----"))
    for name, rx, _ in _DLP_PATTERNS if name == "secret:private_key"
]

# A BEGIN marker with no END (a key cut short when pasted or truncated): the
# lines after it that look like PEM headers or base64 are treated as key
# material, up to the first empty or other line (an encrypted key has one
# empty line after its Proc-Type / DEK-Info headers, which is kept).
_KEY_BEGIN = re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----")
_KEY_END = re.compile(r"-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----")
_KEY_BODY = re.compile(r"^(?:[A-Za-z0-9+/=]{16,}|[A-Za-z-]+: )")
_KEY_HEADER = re.compile(r"^[A-Za-z-]+: ")
_TRUNCATED_KEY_REASON = "Exposed credential detected by DLP filter (private key without an END marker)"

# Private key files that usually have no extension.
_KEY_FILE_NAMES = {"id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", "id_ecdsa_sk", "id_ed25519_sk", "id_xmss", "identity"}
# Files of this size or larger are not scanned, and neither are .key files
# with a NUL byte near the start (a Keynote document, not a key).
_MAX_SCAN_BYTES = 2 * 1024 * 1024
# The line pass of one file stops after this many seconds: a file of a million short lines would otherwise take
# minutes. What was not read is reported as a finding (type "limit"), never skipped silently.
_SCAN_FILE_SECONDS = 10.0
_BINARY_SNIFF = 8192
# A home MCP config this large (~/.claude.json grows with history) gets only the MCP credential check, not the other rules.
_MAX_HOME_MCP_BYTES = 64 * 1024 * 1024
_UTF16_BOMS = (b"\xff\xfe", b"\xfe\xff")


def _decode_scan_text(raw: bytes) -> str:
    """File contents as text. UTF-16 files with a byte order mark (common on
    Windows: PowerShell output, some editors) are decoded as UTF-16."""
    if raw[:2] == b"\xff\xfe":
        return raw[2:len(raw) - len(raw) % 2].decode("utf-16-le", errors="ignore")
    if raw[:2] == b"\xfe\xff":
        return raw[2:len(raw) - len(raw) % 2].decode("utf-16-be", errors="ignore")
    return raw.decode("utf-8", errors="ignore")


# A file name is put in a suggested command only when it is made of plain
# characters and does not start with "-" (see secretNextStep in cli.js).
_SAFE_FILE_ARG = re.compile(r"[A-Za-z0-9._/@+-]+")


def _relative_to_cwd(file: str) -> str:
    """The path relative to the current directory, with the links on both sides
    followed first. On macOS the temporary folder is /var/..., a link to
    /private/var/..., and the current directory is reported as /private/var/...,
    so comparing them as they are gives "../../private/var/..."."""
    try:
        cwd = os.path.realpath(os.getcwd())
    except OSError:
        cwd = os.getcwd()
    absolute = os.path.abspath(file)
    try:
        resolved = os.path.join(os.path.realpath(os.path.dirname(absolute)), os.path.basename(absolute))
    except OSError:
        resolved = absolute
    return os.path.relpath(resolved, cwd)


def _leak_next_step(file: str, rule: str) -> str:
    """What to do about a secret found by the scan, in plain words (never the
    value). The same text as secretNextStep in the Node.js package; the file
    is shown relative to the current directory, as there."""
    if rule == "secret:private_key":
        return ("Next: move the key out of this file (for example to ~/.ssh or a secret manager) "
                "and replace it if the file was ever committed or shared.")
    if not node_available():
        return ("Next: take the value out of this file and set it as an environment variable in your own shell or a secret manager "
                "(the Python package has no local vault; the vault commands need Node.js), and rotate it if it was ever committed or shared.")
    if re.match(r"\.env", os.path.basename(file), re.IGNORECASE):
        try:
            rel = _relative_to_cwd(file)
        except ValueError:  # another drive on Windows
            rel = file
        if os.sep != "/":  # Windows: npx takes forward slashes too
            rel = rel.replace(os.sep, "/")
        arg = rel if _SAFE_FILE_ARG.fullmatch(rel) and not rel.startswith("-") else "<file>"
        return (f"Next: run {npx_name()} -y zn-gate env shadow {arg} to move the values into the local vault, "
                "and rotate any value that was ever committed or shared.")
    return (f"Next: run {npx_name()} -y zn-gate secret set NAME to store the value in the local vault, use the "
            "__ZN_NAME__ marker in its place, and rotate it if it was ever committed or shared.")

SHIELD = "\U0001f6e1\ufe0f"
ALERT = "\U0001f6a8"
CHECK = "\u2705"
LOCK = "\U0001f512"

# Plain markers used wherever the symbols above are off: a pipe or file, plain-text
# requests (NO_COLOR, TERM=dumb), CI runs, and consoles that cannot encode them
# (for example a Windows console with a legacy code page such as cp1252).
# Same markers as the Node package (lib/term.js).
_ASCII_MARKERS = {SHIELD: "[+]", ALERT: "[!]", CHECK: "[ok]", LOCK: "[ok]"}


def _configure_output_streams() -> None:
    """Never crash on output encoding.

    Characters the console cannot encode (emoji, or non-ASCII text quoted from
    a scanned file) are replaced instead of raising UnicodeEncodeError. The
    stream encoding is kept, so UTF-8 terminals print exactly the same output.
    """
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is None or getattr(stream, "errors", None) != "strict":
            continue
        try:
            reconfigure(errors="replace")
        except Exception:
            pass


def _plain_text() -> bool:
    """True when the environment asks for plain text: NO_COLOR set to any non-empty
    value (no-color.org) or TERM=dumb."""
    return bool(os.environ.get("NO_COLOR")) or os.environ.get("TERM") == "dumb"


def _is_terminal(stream: Any) -> bool:
    isatty = getattr(stream, "isatty", None)
    try:
        return bool(isatty and isatty())
    except (OSError, ValueError):
        return False


def _icon(symbol: str, stream: Any = None) -> str:
    """Return `symbol` where symbols are on, else its plain ASCII marker ('' if it has none).

    Symbols are on only on a terminal that is not asked for plain text, not in CI
    (CI set to any non-empty value), and only when the stream can encode them.
    `stream` is the stream the line is written to: pass sys.stderr for stderr
    lines. It defaults to sys.stdout.
    """
    stream = stream if stream is not None else sys.stdout
    if _plain_text() or os.environ.get("CI") or not _is_terminal(stream):
        return _ASCII_MARKERS.get(symbol, "")
    encoding = getattr(stream, "encoding", None) or "utf-8"
    try:
        symbol.encode(encoding)
        return symbol
    except (UnicodeError, LookupError):
        return _ASCII_MARKERS.get(symbol, "")


def _lead(symbol: str, stream: Any = None) -> str:
    """The symbol and one space, or '' when there is no symbol to show."""
    icon = _icon(symbol, stream)
    return f"{icon} " if icon else ""


def _is_existing_path(text: str) -> bool:
    """True when the text names a file or folder that exists. zn-gate test never reads it."""
    try:
        return bool(text) and "\n" not in text and os.path.exists(text)
    except (OSError, ValueError):
        return False


def cmd_test(args: argparse.Namespace) -> int:
    text = args.text
    if _is_existing_path(text):
        print(f"Note: zn-gate test checks the text you typed, not the file at {text}. "
              f"To check a file, run: zn-gate scan {text}", file=sys.stderr)
    t0 = time.perf_counter()
    assessment = evaluate(text)
    clean_text, findings = _dlp_redact(text)
    clean_text = mask_pii_preview(mask_token_runs(clean_text))
    latency_us = (time.perf_counter() - t0) * 1_000_000

    if args.json:
        out = assessment.to_dict()
        out["latency_us"] = round(latency_us, 2)
        out["secrets_detected"] = len(findings)
        if findings:
            out["redacted_preview"] = clean_text
        print(json.dumps(out, indent=2))
    else:
        # The icon follows the injection verdict only. A secret found by the
        # DLP filter is reported on its own line and does not turn an ALLOW
        # into a BLOCK.
        status_icon = f"{_lead(SHIELD)}ALLOW" if assessment.allowed else f"{_lead(ALERT)}BLOCK"
        print(f"\n{status_icon} | Verdict: {assessment.verdict.upper()} (latency: {latency_us:.1f} us)")
        print(f"Rule:       {assessment.rule}")
        if assessment.reason:
            print(f"Reason:     {assessment.reason}")
        if assessment.advisory:
            print(f"Note:       not blocked, but worth a look: {assessment.advisory['reason']} "
                  f"({assessment.advisory['rule']}).")
        if findings:
            noun = "secret" if len(findings) == 1 else "secrets"
            print(f"DLP Alert:  {len(findings)} {noun} detected (verdict unchanged). Redacted: {clean_text}")
        print(f"Confidence: {assessment.confidence * 100:.1f}%")
        print(f"Engine:     {assessment.engine} (rules: {assessment.rules_version})\n")

    # Exit code: 0 only when nothing was flagged (no block and no secret), so
    # the command can be used as a check in scripts.
    return 0 if (assessment.allowed and not findings) else 1


def cmd_analyze(args: argparse.Namespace) -> int:
    text = args.text
    options: Dict[str, Any] = {
        "api_key": getattr(args, "key", None) or os.environ.get("ZN_API_KEY"),
        "stage": getattr(args, "stage", None) or os.environ.get("ZN_STAGE") or "v30",
        "api_url": getattr(args, "url", None) or os.environ.get("ZN_API_URL"),
        "local_only": getattr(args, "local_only", False),
        "long_input": getattr(args, "long_input", None),
    }

    t0 = time.perf_counter()
    res = analyze(text, **options)
    elapsed_ms = (time.perf_counter() - t0) * 1000
    res["latency_ms"] = round(elapsed_ms, 2)

    if res.get("degraded"):
        print("[zn-gate] Warning: the cloud model was unavailable, so this verdict comes from the cloud gate fallback rules, not from its model.",
              file=sys.stderr)
    print(json.dumps(res, indent=2))

    return 2 if res.get("verdict") == "block" else 0


def _skip_reason(file_path: Path, mcp_only: bool = False, follow: bool = False) -> Optional[str]:
    """Why a file that matches the scan is not read, or None."""
    try:
        st = os.stat(file_path) if follow else os.lstat(file_path)
        if not stat.S_ISREG(st.st_mode):
            return "not a regular file"
        if st.st_size >= (_MAX_HOME_MCP_BYTES if mcp_only else _MAX_SCAN_BYTES):
            return "64 MiB or larger" if mcp_only else "2 MiB or larger"
        with open(file_path, "rb") as f:
            head = f.read(_BINARY_SNIFF)
        if file_path.suffix.lower() == ".key" and head[:2] not in _UTF16_BOMS and b"\0" in head:
            return "binary .key file, not a key"
    except OSError:
        return "cannot be read"
    return None


def _gh_property(value: str) -> str:
    """A value for a GitHub workflow command property (file=, title=)."""
    return (str(value).replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
            .replace(":", "%3A").replace(",", "%2C"))


def _gh_message(value: str) -> str:
    """The message of a GitHub workflow command: one line, no command of its own."""
    return str(value).replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")


def _mcp_violations(shown: str, found: List[_mcp.McpSpan]) -> List[Dict[str, Any]]:
    """MCP servers: every credential the MCP check found is a finding of its own; the
    other rules ran on the text with those values masked (mcp_secrets.py). The value
    is never printed."""
    out: List[Dict[str, Any]] = []
    for m in found:
        if m.get("silent"):
            continue
        kind, name = str(m["kind"]), str(m["name"])
        out.append({
            "file": shown,
            "line": m["line"],
            "rule": _mcp.RULE_ID,
            "reason": _mcp.mcp_reason(kind),
            "type": "secret_leak",
            "content": _mcp.mcp_sample(kind, name),
            "next_step": _mcp.mcp_next_step(kind, name),
        })
    return out


def _scan_file(file_path: Path, shown: Optional[str] = None, mcp_only: bool = False) -> List[Dict[str, Any]]:
    violations: List[Dict[str, Any]] = []
    shown = str(file_path) if shown is None else shown
    try:
        if file_path.stat().st_size >= (_MAX_HOME_MCP_BYTES if mcp_only else _MAX_SCAN_BYTES):
            return []
        raw = file_path.read_bytes()
    except Exception:
        return []
    if file_path.suffix.lower() == ".key" and raw[:2] not in _UTF16_BOMS and b"\0" in raw[:_BINARY_SNIFF]:
        return []
    content = _decode_scan_text(raw)
    mcp_found: List[_mcp.McpSpan] = []
    if _mcp.is_mcp_config_path(str(file_path)):
        # The MCP check runs first and its values are masked, so no other rule prints one.
        mcp_found = _mcp.find_mcp_config_secret_spans(content, str(file_path))
        content = _mcp.mask_mcp_values(content, mcp_found)
    if mcp_only:
        return _mcp_violations(shown, mcp_found)

    # Line numbers as the line pass counts them (str.splitlines boundaries).
    starts = [0]
    for part in content.splitlines(keepends=True):
        starts.append(starts[-1] + len(part))
    # Private keys over several lines, found first: a line inside one is never
    # printed, even when another rule fires on it (the line on its own does
    # not look like a key, so it would not be redacted).
    blocks = []  # (rule, first line, last line, header)
    key_lines: Set[int] = set()
    for name, rx, header_rx in _MULTILINE_RULES:
        for m in rx.finditer(content):
            # A block on one line is redacted by the line pass.
            if len(m.group(0).splitlines()) < 2:
                continue
            first = bisect.bisect_right(starts, m.start())
            last = bisect.bisect_right(starts, m.end() - 1)
            h = header_rx.match(m.group(0))
            blocks.append((name, first, last, h.group(0)[:100] if h else "[REDACTED_PRIVATE_KEY]",
                           "Exposed credential detected by DLP filter"))
            key_lines.update(range(first, last + 1))

    lines = content.splitlines()
    # BEGIN markers outside any complete block: a truncated key.
    for i, line in enumerate(lines, 1):
        if i in key_lines:
            continue
        h = _KEY_BEGIN.search(line)
        if not h or _KEY_END.search(line, h.end()):
            continue  # no marker, or a whole key on one line (the line pass redacts it)
        last = i
        while last < len(lines) and not _KEY_BEGIN.search(lines[last]):
            body = lines[last].strip()
            if _KEY_BODY.match(body):
                last += 1
            elif (not body and _KEY_HEADER.match(lines[last - 1].strip())
                  and last + 1 < len(lines) and _KEY_BODY.match(lines[last + 1].strip())):
                last += 1  # the empty line after encrypted-key headers
            else:
                break
        key_lines.update(range(i, last + 1))
        blocks.append(("secret:private_key", i, last, h.group(0)[:100], _TRUNCATED_KEY_REASON))
    scan_deadline = time.monotonic() + _SCAN_FILE_SECONDS
    stopped_at = 0
    for i, line in enumerate(lines, 1):
        # Checked before the blank-line skip: blank lines must not be a way past the limit.
        if i % 256 == 0 and time.monotonic() > scan_deadline:
            stopped_at = i
            break
        if not line.strip():
            continue
        # Snippets are printed to the terminal and, with --format github, to CI
        # logs: always show the line with any detected secret redacted.
        redacted, findings = _scan_redact(line)
        snippet = "[REDACTED_PRIVATE_KEY]" if i in key_lines else mask_token_runs(redacted.strip())[:100]
        # A scan reports every match, including the rules that only warn by default.
        res = evaluate(line, strict=True)
        if not res.allowed:
            violations.append({
                "file": shown,
                "line": i,
                "rule": res.rule,
                "reason": res.reason or res.rule,
                "type": "injection",
                "content": snippet,
            })
        for finding in findings:
            violations.append({
                "file": shown,
                "line": i,
                "rule": finding["rule"],
                "reason": "Exposed credential detected by DLP filter",
                "type": "secret_leak",
                "content": snippet,
                "next_step": _leak_next_step(shown, finding["rule"]),
            })
    if stopped_at:
        violations.append({
            "file": shown,
            "line": stopped_at,
            "rule": "scan:time_limit",
            "reason": "Not fully checked: reading this file took longer than %d seconds, so line %d and the lines after it were not checked"
                      % (int(_SCAN_FILE_SECONDS), stopped_at),
            "type": "limit",
            "content": "",
        })
    seen = {(v["line"], v["rule"]) for v in violations}
    for name, first, _last, header, reason in blocks:
        if (first, name) in seen:
            continue
        seen.add((first, name))
        # Only the BEGIN marker, never the key material.
        violations.append({
            "file": shown,
            "line": first,
            "rule": name,
            "reason": reason,
            "type": "secret_leak",
            "content": header,
            "next_step": _leak_next_step(shown, name),
        })
    violations.extend(_mcp_violations(shown, mcp_found))
    return violations


def _home_mcp_files() -> List[Path]:
    """The user's own MCP configuration files that exist on this computer."""
    home = Path.home()
    xdg = Path(os.environ.get("XDG_CONFIG_HOME") or (home / ".config"))
    codex_home = Path(os.environ.get("CODEX_HOME") or (home / ".codex"))
    if sys.platform == "win32":
        claude_desktop = Path(os.environ.get("APPDATA") or (home / "AppData" / "Roaming")) / "Claude" / "claude_desktop_config.json"
    elif sys.platform == "darwin":
        claude_desktop = home / "Library" / "Application Support" / "Claude" / "claude_desktop_config.json"
    else:
        claude_desktop = xdg / "Claude" / "claude_desktop_config.json"
    candidates = [
        claude_desktop,
        home / ".claude.json",
        home / ".cursor" / "mcp.json",
        codex_home / "config.toml",
        home / ".gemini" / "settings.json",
        home / ".gemini" / "antigravity" / "mcp_config.json",
        home / ".gemini" / "config" / "mcp_config.json",
        xdg / "opencode" / "opencode.json",
        xdg / "opencode" / "opencode.jsonc",
        home / ".aws" / "amazonq" / "mcp.json",
    ]
    # A file is read only when its real path (every link followed) is inside the home folder.
    try:
        real_home = home.resolve()
    except OSError:
        real_home = home
    out = []
    for c in candidates:
        try:
            try:
                c.resolve().relative_to(real_home)
            except ValueError:
                continue
            if c.is_file():
                out.append(c)
        except OSError:
            continue
    return out


# Control characters (C0, DEL, C1) and bidirectional controls in a path from a
# repository must not reach the terminal: an ESC sequence could rewrite the
# lines above it. They are shown as \xNN or \u{NNNN}, like the Node.js package.
_UNSAFE_CHARS = re.compile("[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]")


def _safe_text(value: Any) -> str:
    def esc(m: "re.Match[str]") -> str:
        cp = ord(m.group(0))
        return "\\x%02x" % cp if cp <= 0xFF else "\\u{%x}" % cp
    return _UNSAFE_CHARS.sub(esc, "" if value is None else str(value))


def _home_display(file_path: Path) -> str:
    """A file of the user's home as ~/..., the way the Node.js package shows it."""
    try:
        return "~/" + file_path.relative_to(Path.home()).as_posix()
    except ValueError:
        return str(file_path)


# Directory names that scan does not enter. Caches and dependency stores are
# skipped quietly; the other names are skipped by name and reported, because a
# project can keep its own prompt or agent files there. `target` and `vendor`
# are build output or dependencies only next to a build file or manifest, so
# without one they are read. Test directories are read too: fixtures in them
# can hold real secrets. This list mirrors packages/zn-gate/lib/prune.js, and a
# parity test compares the two.
_SCAN_SKIP_DIRS = {
    "node_modules", ".git", ".next", ".turbo", ".idea", ".venv", "venv", "__pycache__", ".eggs",
    "dist", "build", "target", "vendor",
}
_SILENT_SKIP_DIRS = {
    "node_modules", ".git", ".next", ".turbo",
}
_SKIP_MARKERS = {
    "target": ("Cargo.toml", "pom.xml", "build.gradle", "build.gradle.kts", "build.sbt"),
    "vendor": ("go.mod", "composer.json", "Gemfile", "Cargo.toml"),
}


# What a reported name is, for the reason shown to the user. A name that is not
# listed is build output. Same words as packages/zn-gate/lib/prune.js.
_SKIP_KINDS = {
    "vendor": "dependencies",
    ".idea": "editor settings",
    ".venv": "virtual environment",
    "venv": "virtual environment",
    "__pycache__": "Python cache",
    ".eggs": "Python build files",
}


def _prune_info(name: str, parent: str) -> Optional[Dict[str, Any]]:
    """None when the directory must be read, else {"silent": bool, "reason": str}."""
    marker = None
    needed = _SKIP_MARKERS.get(name)
    if needed:
        marker = next((m for m in needed if os.path.exists(os.path.join(parent, m))), None)
        if marker is None:
            return None
    if name in _SILENT_SKIP_DIRS:
        return {"silent": True, "reason": "skipped by name"}
    reason = "skipped by name: " + _SKIP_KINDS.get(name, "build output")
    if marker:
        reason += " next to " + marker
    return {"silent": False, "reason": reason}


def scan_target_text(text: str) -> Optional[str]:
    """The path a scan argument names. On Windows an MSYS, Cygwin or WSL spelling (/c/x/.env, //c/x/.env) is mapped to the
    drive form first, so the file is found and its content scanned. A device path that names no drive is refused (None)."""
    if sys.platform != "win32":
        return text
    spelled, unresolved = normalize_win32_spelling(text)
    return None if unresolved else spelled


def cmd_scan(args: argparse.Namespace) -> int:
    spelled_target = scan_target_text(args.path)
    if spelled_target is None:
        print(f"Error: {args.path} is a Windows device or volume path that does not name a drive, so zn cannot scan it. "
              "Use the drive path (C:\\...) instead.", file=sys.stderr)
        return 1
    target_path = Path(spelled_target)
    if not target_path.exists():
        print(f"Error: target path not found: {target_path}. Check the spelling and the folder you run zn-gate from, then try again.", file=sys.stderr)
        return 1

    files_to_scan: List[Path] = []
    skip_dirs = _SCAN_SKIP_DIRS
    user_excluded = set()
    skipped_dirs: List[Dict[str, str]] = []
    linked_env: List[Dict[str, str]] = []

    if getattr(args, "exclude", None):
        for ed in args.exclude.split(","):
            ed = ed.strip()
            if ed:
                user_excluded.add(ed)

    # Prompts, docs and configs, plus .py, .ts and .js, which the Python scan has always read (the npm package reads
    # them only with --code). --code (or --all) adds the rest of the npm source set, so both read the same files then.
    valid_exts = {".md", ".txt", ".prompt", ".json", ".yaml", ".yml", ".toml", ".env", ".pem", ".key",
                  ".py", ".ts", ".js"}
    if getattr(args, "code", False):
        valid_exts |= {".js", ".ts", ".py", ".sh", ".html", ".go", ".rs"}
    if getattr(args, "include", None):
        for ie in args.include.split(","):
            ie = ie.strip().lower()
            if ie and not ie.startswith("."):
                ie = "." + ie
            if ie:
                valid_exts.add(ie)

    # The file the user named is read even when it is a link; links found while
    # walking a folder are not (os.walk lists them but does not enter them).
    root_file = str(target_path) if target_path.is_file() else None
    if root_file:
        files_to_scan.append(target_path)
    else:
        # A folder that cannot be listed is reported, not skipped in silence: its files were not scanned.
        def _unreadable(err: OSError) -> None:
            skipped_dirs.append({"dir": str(err.filename), "reason": "cannot be read"})

        for root, dirs, files in os.walk(target_path, onerror=_unreadable):
            kept = []
            for d in dirs:
                if d in user_excluded:
                    continue
                if d in skip_dirs:
                    pruned = _prune_info(d, root)
                    if pruned:
                        if not pruned["silent"]:
                            skipped_dirs.append({"dir": str(Path(root) / d), "reason": pruned["reason"]})
                        continue
                kept.append(d)
            dirs[:] = kept
            for f in files:
                p = Path(root) / f
                # A link found inside the folder is not followed. A linked .env is reported (its target may hold secrets and
                # was not read); any other link is not a skipped file.
                if p.is_symlink():
                    if p.name.lower().startswith(".env"):
                        linked_env.append({"file": str(p), "reason": "link not followed"})
                    continue
                if p.suffix.lower() in valid_exts or p.name.lower().startswith(".env") or p.name in _KEY_FILE_NAMES:
                    files_to_scan.append(p)

    home_files = set()
    mcp_only_files = set()
    if getattr(args, "include_home", False):
        queued = {str(f.resolve()) for f in files_to_scan}
        for hf in _home_mcp_files():
            home_files.add(str(hf))
            if str(hf.resolve()) in queued:
                continue
            files_to_scan.append(hf)
            try:
                if hf.stat().st_size >= _MAX_SCAN_BYTES:
                    mcp_only_files.add(str(hf))
            except OSError:
                pass

    all_violations: List[Dict[str, Any]] = []
    skipped: List[Dict[str, str]] = list(linked_env)
    scanned = 0
    for fp in files_to_scan:
        shown = _home_display(fp) if str(fp) in home_files else str(fp)
        reason = _skip_reason(fp, str(fp) in mcp_only_files, str(fp) in home_files or str(fp) == root_file)
        if reason:
            skipped.append({"file": shown, "reason": reason})
            continue
        found = _scan_file(fp, shown, str(fp) in mcp_only_files)
        # A file that hit the time limit was not fully read: it is listed as not fully scanned (exit 3 unless
        # --allow-partial accepts it), never counted as a clean file or reported as a threat.
        limits = [v for v in found if v.get("type") == "limit"]
        all_violations.extend(v for v in found if v.get("type") != "limit")
        if limits:
            skipped.append({"file": shown, "reason": limits[0]["reason"]})
        else:
            scanned += 1

    allow_partial = bool(getattr(args, "allow_partial", False))
    unread_dirs = sum(1 for d in skipped_dirs if d.get("reason") == "cannot be read")
    _print_report(getattr(args, "format", "text"), scanned, skipped, all_violations, skipped_dirs, str(args.path), allow_partial=allow_partial)
    if getattr(args, "no_fail", False):
        return 0
    if all_violations:
        return 1
    # No finding is not a clean result when no file was read, or a file or folder that
    # should have been read was not: exit 3, unless --allow-partial accepts the skipped ones.
    if scanned == 0 or ((skipped or unread_dirs) and not allow_partial):
        return 3
    return 0


def _print_report(fmt: str, scanned: int, skipped: List[Dict[str, str]], all_violations: List[Dict[str, Any]], skipped_dirs: Optional[List[Dict[str, str]]] = None, target: str = ".", allow_partial: bool = False) -> None:
    """Print the scan report: rule names, fixed text, counts and redacted snippets only."""
    skipped_dirs = skipped_dirs or []
    leak_count = sum(1 for v in all_violations if v.get("type") == "secret_leak")
    other_count = len(all_violations) - leak_count
    # An empty or partial result is not a clean one: say so (cmd_scan sets the exit code).
    nothing = f"No files were scanned in {target}" if scanned == 0 else ""
    unread_dirs = sum(1 for d in skipped_dirs if d.get("reason") == "cannot be read")
    incomplete = bool(skipped) or unread_dirs > 0
    incomplete_note = f"{len(skipped)} file(s) and {unread_dirs} folder(s) were not read"
    if fmt == "github":
        # CI logs are public: rule, reason and location only, never the snippet.
        for v in all_violations:
            if v.get("type") == "secret_leak":
                title = _gh_property("Secret found (" + str(v["rule"]) + ")")
                message = v["next_step"]
            else:
                title = _gh_property("Security Threat (" + str(v["rule"]) + ")")
                message = v["reason"]
            print(f"::error file={_gh_property(v['file'])},line={int(v['line'])},title={title}::{_gh_message(message)}")
        for s in skipped:
            print(f"::notice file={_gh_property(s['file'])},title=Not scanned::{_gh_message(s['reason'])}")
        for sd in skipped_dirs:
            print(f"::notice file={_gh_property(sd['dir'])},title=Directory not scanned::{_gh_message(sd['reason'])}")
        if nothing:
            print(f"::warning title=Nothing scanned::{_gh_message(nothing)}")
        if incomplete and not all_violations:
            suffix = " (accepted with --allow-partial)" if allow_partial else ": exit code 3, use --allow-partial to accept"
            print(f"::warning title=Incomplete scan::{_gh_message(incomplete_note + suffix)}")
        dir_note = f" and {len(skipped_dirs)} director{'y' if len(skipped_dirs) == 1 else 'ies'} skipped" if skipped_dirs else ""
        print(f"\n[zn-gate] Scanned {scanned} files ({len(skipped)} not scanned{dir_note}). Found {leak_count} secrets and {other_count} security threats.")
    elif fmt == "json":
        print(json.dumps({
            "total_files": scanned,
            "total_skipped": len(skipped),
            "total_skipped_dirs": len(skipped_dirs),
            # Every finding, secrets included (as before); total_secrets counts the secrets alone.
            "total_threats": len(all_violations),
            "total_secrets": leak_count,
            # True when a file or folder that should have been read was not (exit 3 unless --allow-partial).
            "incomplete": incomplete,
            "threats": all_violations,
            "skipped": skipped,
            "skipped_dirs": skipped_dirs,
            **({"warning": nothing} if nothing else {}),
        }, indent=2))
    else:
        print(f"\n{_lead(SHIELD)}zn-gate Security Scanner - Scanned {scanned} files")
        if nothing:
            print(f"{_lead(ALERT)}{_safe_text(nothing)}")
        if skipped:
            print(f"Not scanned ({len(skipped)}):")
            for s in skipped[:20]:
                print(f"  {_safe_text(s['file'])} ({_safe_text(s['reason'])})")
            if len(skipped) > 20:
                print(f"  ... and {len(skipped) - 20} more")
        if skipped_dirs:
            print(f"Directories not scanned ({len(skipped_dirs)}):")
            for sd in skipped_dirs[:20]:
                print(f"  {_safe_text(sd['dir'])} ({_safe_text(sd['reason'])})")
            if len(skipped_dirs) > 20:
                print(f"  ... and {len(skipped_dirs) - 20} more")
        if any(r.get("reason") == "cannot be read" for r in [*skipped, *skipped_dirs]):
            print("Next step: give your account read access to the items marked 'cannot be read' "
                  "(or leave them out of the scan), then scan again.")
        if not all_violations and nothing:
            print()
            return
        if not all_violations and incomplete:
            if allow_partial:
                print(f"{_lead(ALERT)}No threats found in the files that were read. Partial coverage accepted with --allow-partial ({incomplete_note}).\n")
            else:
                print(f"{_lead(ALERT)}No threats found in the files that were read, but the scan is incomplete ({incomplete_note}). Exit code 3; use --allow-partial to accept.\n")
            return
        if not all_violations:
            print(f"{_lead(CHECK)}All scanned prompts, tool definitions, and files are clean!\n")
            return
        print(f"{_lead(ALERT)}Found {leak_count} secrets and {other_count} threat vectors:\n")
        for v in all_violations:
            label = "Secret found" if v.get("type") == "secret_leak" else "Threat"
            print(f"  {_safe_text(v['file'])}:{v['line']} {label} [{v['rule']}] {_safe_text(v['reason'])}")
            print(f"    Snippet: {_safe_text(v['content'])}")
            if v.get("next_step"):
                print(f"    {v['next_step']}")
            print()


def _fs_error_text(err: OSError, path: object) -> str:
    """A file system error in plain words, with the next step (same wording as the Node CLI's fsErrorText)."""
    p = str(path)
    code = errno.errorcode.get(err.errno or 0, "")
    # On Windows, errno.EDQUOT, ELOOP and a few others are the Winsock codes, named WSAEDQUOT, WSAELOOP, ...
    if code.startswith("WSAE"):
        code = code[3:]
    if code in ("EACCES", "EPERM"):
        return (f"Your account is not allowed to read or change {p}. "
                "Check who owns it and its permissions, then try again.")
    if code == "ENOENT":
        return (f"{p} does not exist, or a folder on its path is missing. "
                "Create the folder first, or choose another --output path, then try again.")
    if code == "ENOTDIR":
        return (f"A part of the path {p} is a file where a folder should be. "
                "Move or remove that file, then try again.")
    if code == "EISDIR":
        return f"{p} is a folder where a file should be. Choose a file name, then try again."
    if code == "ENOSPC":
        return f"The disk that holds {p} is full. Free some space, then try again."
    if code == "EDQUOT":
        return f"Your disk quota is used up, so {p} cannot be written. Free some space, then try again."
    if code == "EROFS":
        return f"{p} is on a read-only disk. Choose a path on a writable disk, then try again."
    if code == "ENAMETOOLONG":
        return f"The path {p} is too long. Choose a shorter path, then try again."
    if code == "ELOOP":
        return f"The links in the path {p} lead in a circle. Choose another path, then try again."
    return f"{p} could not be written ({err.strerror or err}). Choose another path, then try again."


def _write_manifest(output: str, fmt: str, check: Dict[str, Any]) -> int:
    """Writes OUTPUT.manifest.json for the export just written. check is the result of the export's own
    chain check, so the manifest describes the log as the export saw it. Returns an exit code (0 = written)."""
    try:
        text = manifest_text(fmt=fmt, source=os.path.basename(EVIDENCE_FILE), check=check,
                             export_sha256=sha256_file(output), generator=f"zn-gate {__version__}")
        with open(output + ".manifest.json", "x", encoding="utf-8", newline="") as manifest_file:
            manifest_file.write(text)
    except FileExistsError:
        print(f"zn-gate: {output}.manifest.json already exists or is a link; --manifest does not overwrite it. Remove it or choose another --output.", file=sys.stderr)
        return 2
    except OSError as err:
        print(f"zn-gate: the manifest was not written. {_fs_error_text(err, output)}", file=sys.stderr)
        return 1
    return 0


_LINK_REFUSAL = ("zn-gate: {p} is a link to another file. zn-gate does not write through links, so nothing was written. "
                 "Remove the link or choose another --output.")
_WINDOWS_REPARSE_POINT = 0x400  # FILE_ATTRIBUTE_REPARSE_POINT: junctions and other links on Windows


class _LinkRefused(Exception):
    """The output path is a link. Raised instead of following it."""


def _is_link(path: str) -> bool:
    """True when path is a symbolic link, a junction or another Windows reparse point. The link is never followed."""
    try:
        st = os.lstat(path)
    except OSError:
        return False
    return stat.S_ISLNK(st.st_mode) or bool(getattr(st, "st_file_attributes", 0) & _WINDOWS_REPARSE_POINT)


def _write_export_output(path: str, content: bytes | str) -> None:
    """Writes content to the --output file without ever opening that path for writing. The export goes to a new
    temporary file in the same folder (created exclusively, owner-only), and the path is then replaced in one atomic
    step. Replacing swaps the directory entry itself: a link planted at the path after any check is replaced, never
    followed, so the file it points to is not touched. A link already at the path is refused first. On any error the
    temporary file is removed and the path is left as it was. Raises _LinkRefused for a link; other problems raise OSError."""
    if _is_link(path):
        raise _LinkRefused(path)
    if isinstance(content, str):
        # Same encoding and error handler as the signed bytes and the stdout output.
        content = content.encode("utf-8", errors="replace")
    folder = os.path.dirname(os.path.abspath(path))
    fd, tmp = tempfile.mkstemp(prefix=".zn-export-", suffix=".tmp", dir=folder)
    try:
        # Binary mode: the bytes on disk are exactly the bytes that were hashed and signed, and \n stays
        # \n on Windows too, as the Node package writes it.
        with os.fdopen(fd, "wb") as out_file:
            out_file.write(content)
            out_file.flush()
            os.fsync(out_file.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _is_evidence_log(output: str, ledger: str) -> bool:
    """True when output is the evidence log itself, or a link or hard link to it. Checked before anything is opened."""
    if os.path.normcase(os.path.realpath(output)) == os.path.normcase(os.path.realpath(ledger)):
        return True
    try:
        return os.path.samefile(output, ledger)
    except OSError:
        return False


def _run_evidence_pack_check(pack_dir: str, args: Optional[argparse.Namespace] = None) -> int:
    """`evidence pack --check DIR`: re-check a finished pack (see check_evidence_pack). Exit 1 when it does not match (3 if ML-DSA-65 verifier unavailable, 2 on invalid args)."""
    res = check_evidence_pack(
        pack_dir,
        key_dir=getattr(args, "key_dir", None) if args is not None else None,
        expect_key=getattr(args, "expect_key", None) if args is not None else None,
        require_signature=bool(getattr(args, "require_signature", False)) if args is not None else False,
    )
    if not res["ok"]:
        problems = "\n".join(f"  - {p}" for p in res["problems"])
        print(f"zn-gate: the pack in {pack_dir} does NOT check out:\n{problems}", file=sys.stderr)
        return int(res.get("exit_code") or 1)
    lines = [f"Pack files match manifest.json ({pack_dir})."]
    if res["recomputed"] > 0:
        lines.append(f"Record hashes recomputed from the pack: {res['recomputed']}.")
    lines.extend(f"Note: {n}." for n in res["notes"])
    lines.append(f"Records in the log when the pack was made: {'unknown' if res['log_records'] is None else res['log_records']}")
    lines.append(f"Tip hash when the pack was made: {'(none)' if res['tip_record_hash'] is None else res['tip_record_hash']}")
    lines.append(f"manifest.json sha256: {res['manifest_sha256']}")
    sig = res.get("signature")
    if sig and sig.get("present"):
        lines.append(f"Signature: {sig['status_text']}")
    else:
        lines.append("Signature: UNSIGNED (no checkpoint.sig.json in this pack).")
    lines.append('Compare the tip hash and the record count with "zn-gate evidence --verify" on the live log, and keep them (and the manifest sha256) somewhere else.')
    lines.append("This check does not show that the log was not cut short or rewritten as a whole, or that the whole folder was not replaced.")
    print("\n".join(lines))
    return 0


def _run_evidence_pack(args: argparse.Namespace) -> int:
    """`evidence pack --out DIR`: an evidence pack for auditors (see evidence_pack.py). Exit 2 for a
    refused request, 1 when the chain does not verify (the pack is still written) or the log cannot be read."""
    check_dir = getattr(args, "check", None)
    if check_dir:
        if getattr(args, "out", None):
            print("zn-gate: evidence pack --check DIR re-checks a finished pack and cannot be used with --out. Use one or the other.", file=sys.stderr)
            return 2
        return _run_evidence_pack_check(check_dir, args)
    options, problem = validate_pack_options(getattr(args, "since", None), getattr(args, "until", None), getattr(args, "format", None) or "jsonl")
    if problem is not None:
        print(problem, file=sys.stderr)
        return 2
    out = getattr(args, "out", None)
    if not out:
        print("zn-gate: evidence pack needs --out DIR (a new or empty folder).", file=sys.stderr)
        return 2
    problem = pack_target_problem(out)
    if problem is not None:
        print(problem, file=sys.stderr)
        return 2
    assert options is not None
    try:
        res = write_evidence_pack(EVIDENCE_FILE, out, since=options["since"], until=options["until"],
                                  fmt=options["format"], include_preview=bool(getattr(args, "include_preview", False)),
                                  generator=f"zn-gate {__version__}", key_dir=getattr(args, "key_dir", None))
    except PackReadError as err:
        # The log is read before anything is written, so the folder is not created.
        print(f"zn-gate: the pack stopped. {err}. {out} was not written.", file=sys.stderr)
        return 1
    except OSError as err:
        # Only an error after the folder was created leaves a partial pack behind.
        state = "was not written." if getattr(err, "pack_started", True) is False else "is incomplete: do not use it."
        print(f"zn-gate: the pack stopped. {_fs_error_text(err, out)}. {out} {state}", file=sys.stderr)
        return 1
    if res["valid"]:
        tail = (f"chain intact ({res['total']} records in the log, tip {res.get('tip_record_hash') or 'none'}). "
                "Intact means no record was changed or removed in the middle; it does not show the log was not cut short or rewritten as a whole.")
    else:
        tail = "chain NOT INTACT."
    print(f"Pack written to {out}: {res['records']} records in the period, {res['undated']} undated, {tail}")
    sig = res.get("signature")
    if sig and sig.get("signed"):
        print(f"Signed with hybrid Ed25519 + ML-DSA-65 key (fingerprint: {sig['key_fingerprint']}).")
    elif sig and sig.get("note"):
        print(sig["note"])
    if not res["valid"]:
        print(f"Tamper detected: {res['error']}\n{recovery_hint()}", file=sys.stderr)
        return 1
    return 0


def _write_sig_file(sig_path: str, text: str) -> None:
    """Write a detached .sig.json file exclusively (never overwrite, never follow symlinks, mode 0600)."""
    if _is_link(sig_path):
        raise _LinkRefused(sig_path)
    flags = (
        os.O_WRONLY
        | os.O_CREAT
        | os.O_EXCL
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_BINARY", 0)
    )
    fd = os.open(sig_path, flags, 0o600)
    try:
        if os.name == "posix":
            os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
    except BaseException:
        try:
            os.close(fd)
        except OSError:
            pass
        try:
            os.unlink(sig_path)
        except OSError:
            pass
        raise


EXIT_EXPORT_TRUNCATED = 3


def _positive_int(text: str) -> int:
    try:
        value = int(text)
    except (TypeError, ValueError):
        raise argparse.ArgumentTypeError(f"{text!r} is not a whole number") from None
    if value < 1:
        raise argparse.ArgumentTypeError("must be 1 or more")
    return value


def _run_evidence_actions(args: argparse.Namespace) -> int:
    """`evidence actions`: signed per-agent, per-action export (JSON or CSV) and offline verification."""
    verify_target = getattr(args, "verify_export", None)
    if verify_target:
        sig_path = getattr(args, "signature", None) or (verify_target + ".sig.json")
        res = verify_export_signature(
            verify_target,
            sig_path,
            key_path=getattr(args, "sign_key", None),
        )
        if res["valid"]:
            print(
                f"Export signature VALID ({res['alg']}, kid {res['kid']}): "
                f"{res['records']} records ({res['export_format']}), file hash and ledger chain verified."
            )
            if res.get("truncated"):
                print(
                    f"zn-gate: this export is INCOMPLETE: it lists {res['records']} of "
                    f"{res.get('matched_records')} matching records. Export again with a higher --max-rows.",
                    file=sys.stderr,
                )
                return EXIT_EXPORT_TRUNCATED
            return 0
        print(f"zn-gate: export verification FAILED: {res['error']}", file=sys.stderr)
        return 1

    fmt = getattr(args, "format", None) or "json"
    sign = bool(getattr(args, "sign", False))
    sign_alg = getattr(args, "sign_alg", None) or "hmac-sha256"
    sign_key = getattr(args, "sign_key", None)
    output = getattr(args, "output", None)
    since = getattr(args, "since", None)
    until = getattr(args, "until", None)
    agent = getattr(args, "agent", None)
    action = getattr(args, "action", None)
    include_preview = bool(getattr(args, "include_preview", False))
    max_rows = getattr(args, "max_rows", None)

    if sign and not output:
        print("zn-gate: --sign needs --output FILE (writes FILE.sig.json alongside the export).", file=sys.stderr)
        return 2
    if output and _is_evidence_log(output, EVIDENCE_FILE):
        print("Error: the output file is the evidence log itself; choose another path.", file=sys.stderr)
        return 2
    if output and _is_link(output):
        print(_LINK_REFUSAL.format(p=output), file=sys.stderr)
        return 2
    sig_path = (output + ".sig.json") if (sign and output) else None
    if sig_path and os.path.lexists(sig_path):
        print(
            f"zn-gate: {sig_path} already exists or is a link; --sign does not overwrite it. "
            "Remove it or choose another --output.",
            file=sys.stderr,
        )
        return 2

    try:
        res = export_agent_actions(
            EVIDENCE_FILE,
            format=fmt,
            agent=agent,
            action=action,
            since=since,
            until=until,
            include_preview=include_preview,
            generator=f"zn-gate-py {__version__}",
            **({"max_rows": max_rows} if max_rows is not None else {}),
        )
    except ExportOptionError as err:
        print(f"zn-gate: {err}", file=sys.stderr)
        return 2

    if res.get("read_error"):
        not_written = f" {output} was not written." if output else ""
        print(f"zn-gate: the export stopped. {res.get('error')}.{not_written}", file=sys.stderr)
        return 1

    out_content = res["content"]
    out_bytes = out_content.encode("utf-8", errors="replace")

    sig_envelope = None
    if sign:
        try:
            sig_envelope = sign_export_bytes(res, out_bytes, alg=sign_alg, key_path=sign_key)
        except (ExportOptionError, ExportSignError) as err:
            print(f"zn-gate: could not sign export: {err}", file=sys.stderr)
            return 2

    if not res.get("valid"):
        print(f"Tamper detected: {res.get('error')}", file=sys.stderr)
        print(recovery_hint(), file=sys.stderr)

    if output:
        try:
            _write_export_output(output, out_bytes)
        except _LinkRefused:
            print(_LINK_REFUSAL.format(p=output), file=sys.stderr)
            return 2
        except OSError as err:
            print(f"Error: the export was not saved. {_fs_error_text(err, output)}", file=sys.stderr)
            return 1
        if sig_envelope is not None and sig_path is not None:
            try:
                _write_sig_file(sig_path, signature_envelope_text(sig_envelope))
            except _LinkRefused:
                print(_LINK_REFUSAL.format(p=sig_path), file=sys.stderr)
                return 2
            except FileExistsError:
                print(
                    f"zn-gate: {sig_path} already exists or is a link; --sign does not overwrite it. "
                    "Remove it or choose another --output.",
                    file=sys.stderr,
                )
                return 2
            except OSError as err:
                print(f"zn-gate: the signature was not written. {_fs_error_text(err, sig_path)}", file=sys.stderr)
                return 1
            sig_info = sig_envelope["signature"]
            print(
                f"Exported {res['total']} agent actions to {output} "
                f"(Integrity: {'VALID' if res['valid'] else 'TAMPERED'}, "
                f"Signed: {sig_info['alg']} kid={sig_info['kid']} -> {sig_path})."
            )
        else:
            print(
                f"Exported {res['total']} agent actions to {output} "
                f"(Integrity: {'VALID' if res['valid'] else 'TAMPERED'})."
            )
    else:
        raw_stdout = getattr(sys.stdout, "buffer", None)
        if raw_stdout is None:
            sys.stdout.write(out_content)
        else:
            sys.stdout.flush()
            raw_stdout.write(out_bytes)
            raw_stdout.flush()

    if not res.get("valid"):
        return 1
    if res.get("truncated"):
        print(
            f"zn-gate: the export is INCOMPLETE. It lists {res['total']} of {res['matched_records']} matching "
            f"records because of the {res['max_rows']}-row cap. Narrow the period with --since/--until or "
            "raise the cap with --max-rows N, then export again.",
            file=sys.stderr,
        )
        return EXIT_EXPORT_TRUNCATED
    return 0


def cmd_evidence(args: argparse.Namespace) -> int:
    if getattr(args, "check", None) and getattr(args, "pack_action", None) != "pack":
        print("zn-gate: --check DIR works only with evidence pack: zn-gate evidence pack --check DIR.", file=sys.stderr)
        return 2
    if getattr(args, "verify_export", None) and getattr(args, "pack_action", None) != "actions":
        print("zn-gate: --verify-export FILE works only with evidence actions: zn-gate evidence actions --verify-export FILE.", file=sys.stderr)
        return 2
    if getattr(args, "max_rows", None) is not None and getattr(args, "pack_action", None) != "actions":
        print("zn-gate: --max-rows works only with evidence actions: zn-gate evidence actions --max-rows N.", file=sys.stderr)
        return 2
    if getattr(args, "pack_action", None) != "actions":
        # Flags that only mean something for evidence actions: refuse them elsewhere, only when passed.
        passed = [
            flag for flag, given in (
                ("--sign", bool(getattr(args, "sign", False))),
                ("--sign-alg", getattr(args, "sign_alg", None) not in (None, "hmac-sha256")),
                ("--sign-key", getattr(args, "sign_key", None) is not None),
                ("--signature", getattr(args, "signature", None) is not None),
                ("--agent", getattr(args, "agent", None) is not None),
                ("--action", getattr(args, "action", None) is not None),
            ) if given
        ]
        if passed:
            print(
                f"zn-gate: {passed[0]} works only with evidence actions: zn-gate evidence actions {passed[0]} ... "
                "Nothing was exported.",
                file=sys.stderr,
            )
            return 2
    if getattr(args, "pack_action", None) == "pack":
        return _run_evidence_pack(args)
    if getattr(args, "pack_action", None) == "actions":
        return _run_evidence_actions(args)
    if getattr(args, "pack_action", None) == "keygen":
        from . import evidence_checkpoints as _ck
        if getattr(args, "rotate", False):
            res = _ck.rotate_keys(
                ledger_path=EVIDENCE_FILE,
                verify_ledger_fn=verify_evidence_ledger,
                key_dir=getattr(args, "key_dir", None),
            )
            if res["exit_code"] != 0:
                print(f"zn-gate: {res['error']}", file=sys.stderr)
                return int(res["exit_code"])
            print("Rotated hybrid Ed25519 + ML-DSA-65 checkpoint keys.")
            print(f"  New Key Fingerprint : {res['key_fingerprint']}")
            print(f"  New Key ID          : {res['key_id']}")
            print("  Next Step           : Save this fingerprint off-host and update any --expect-key record.")
            return 0
        res = _ck.keygen(
            ledger_path=EVIDENCE_FILE,
            verify_ledger_fn=verify_evidence_ledger,
            key_dir=getattr(args, "key_dir", None),
        )
        if res["exit_code"] != 0:
            print(f"zn-gate: {res['error']}", file=sys.stderr)
            return int(res["exit_code"])
        print(f"Generated hybrid Ed25519 + ML-DSA-65 checkpoint keys in {res['key_dir']}.")
        print(f"  Key Fingerprint : {res['key_fingerprint']}")
        print(f"  Key ID          : {res['key_id']}")
        if res.get("initial_checkpoint"):
            ic = res["initial_checkpoint"]
            print(f"  Initial Checkpoint : record_count={ic['record_count']} hash={ic['checkpoint_hash']}")
        elif res.get("note"):
            print(f"  Note            : {res['note']}")
        print("  Save this 64-hex key fingerprint outside this machine to detect whole-log rewrite or truncation.")
        return 0
    if getattr(args, "pack_action", None) == "checkpoint":
        from . import evidence_checkpoints as _ck
        if getattr(args, "print_latest", False):
            res = _ck.verify_checkpoints(
                ledger_path=EVIDENCE_FILE,
                verify_ledger_fn=verify_evidence_ledger,
                key_dir=getattr(args, "key_dir", None),
                require_checkpoints=True,
            )
            if res["exit_code"] != 0:
                print(f"zn-gate: {res['error']}", file=sys.stderr)
                return int(res["exit_code"])
            print(res["latest_line"])
            print(
                f"key_fingerprint={res['key_fingerprint']} record_count={res['latest_record_count']} "
                f"checkpoint_hash={res['latest_checkpoint_hash']}",
                file=sys.stderr,
            )
            return 0
        res = _ck.create_checkpoint(
            ledger_path=EVIDENCE_FILE,
            verify_ledger_fn=verify_evidence_ledger,
            key_dir=getattr(args, "key_dir", None),
        )
        if res["exit_code"] != 0:
            print(f"zn-gate: {res['error']}", file=sys.stderr)
            return int(res["exit_code"])
        ck = res["checkpoint"]
        print("Signed hybrid Ed25519 + ML-DSA-65 checkpoint written.")
        print(f"  Record Count    : {ck['record_count']}")
        print(f"  Checkpoint Hash : {ck['checkpoint_hash']}")
        print(f"  Key Fingerprint : {ck['key_fingerprint']}")
        return 0
    if getattr(args, "verify", False):
        from . import evidence_checkpoints as _ck
        ck_res = _ck.verify_checkpoints(
            ledger_path=EVIDENCE_FILE,
            verify_ledger_fn=verify_evidence_ledger,
            key_dir=getattr(args, "key_dir", None),
            require_checkpoints=bool(getattr(args, "require_checkpoints", False)),
            anchor=getattr(args, "anchor", None),
            expect_key=getattr(args, "expect_key", None),
        )
        if ck_res["exit_code"] in (2, 3):
            print(f"zn-gate: {ck_res['error']}", file=sys.stderr)
            return int(ck_res["exit_code"])
        res = verify_evidence_ledger()
        if res.get("valid"):
            tip = res.get("tip_record_hash") or "(none: the log is empty)"
            print(f"\n{_lead(LOCK)}Cryptographic Evidence Ledger: CHAIN INTACT, {res.get('total', 0)} records (no record was changed or removed in the middle)")
            print(f"  Tip Hash : {tip}")
            print("  Note     : This does not prove the log was not cut short or rewritten as a whole. "
                  "Keep the record count and the tip hash somewhere else and compare them later.")
            if ck_res["exit_code"] != 0:
                print(f"zn-gate: checkpoint verification FAILED: {ck_res['error']}", file=sys.stderr)
                return int(ck_res["exit_code"])
            if ck_res.get("has_checkpoints"):
                print(f"  Checkpoints : {ck_res['verified_count']} verified (latest record_count={ck_res['latest_record_count']}, timestamp_utc={ck_res['latest_timestamp_utc']})")
                print(f"  Signer Key  : {ck_res['key_fingerprint']}")
                print("  Scope Note  : Hybrid Ed25519 + ML-DSA-65 (FIPS 204) signatures over the ledger chain head; timestamps are local clock (not a trusted TSA) and keys are local. Compare against an off-host anchor to detect whole-log rewrite or truncation.")
                if ck_res.get("rotation_notice"):
                    print(f"  Notice      : {ck_res['rotation_notice']}")
                if ck_res.get("tail_warning"):
                    print(f"  {ck_res['tail_warning']}", file=sys.stderr)
            else:
                print(f"  Checkpoints : {ck_res['message']}")
            print()
            return 0
        else:
            if res.get("truncated_tail"):
                print(f"\n{_lead(ALERT, sys.stderr)}Integrity: LAST RECORD INCOMPLETE: CUT OFF OR REMOVED (NOT VERIFIED)", file=sys.stderr)
                print(f"Details: {res.get('error')}", file=sys.stderr)
                print(f"The first {res.get('verified', 0)} records verified; the last line is incomplete (cut off by a crash, or removed by someone). {recovery_hint()}\n", file=sys.stderr)
                return 1
            print(f"\n{_lead(ALERT, sys.stderr)}Tamper detected: {res.get('error')}", file=sys.stderr)
            print(f"{recovery_hint()}\n", file=sys.stderr)
            return 1

    if getattr(args, "export", False):
        fmt = getattr(args, "format", None) or "jsonl"
        if fmt == "json":
            print("zn-gate: --format json works with evidence actions (zn-gate evidence actions --format json). For --export use jsonl, csv, timesketch, timesketch-csv or ocsf.", file=sys.stderr)
            return 2
        include_preview = bool(getattr(args, "include_preview", False))
        manifest = bool(getattr(args, "manifest", False))
        if include_preview and fmt not in ("timesketch", "timesketch-csv", "ocsf"):
            print("zn-gate: --include-preview works only with --format timesketch, timesketch-csv or ocsf.", file=sys.stderr)
            return 2
        if manifest and not getattr(args, "output", None):
            print("zn-gate: --manifest needs --output FILE.", file=sys.stderr)
            return 2
        # Checked before the export is read or the output is written: writing it would replace the log.
        if getattr(args, "output", None) and _is_evidence_log(args.output, EVIDENCE_FILE):
            print("Error: the output file is the evidence log itself; choose another path.", file=sys.stderr)
            return 2
        if getattr(args, "output", None) and _is_link(args.output):
            print(_LINK_REFUSAL.format(p=args.output), file=sys.stderr)
            return 2
        if manifest and (os.path.lexists(args.output + ".manifest.json")):
            print(f"zn-gate: {args.output}.manifest.json already exists or is a link; --manifest does not overwrite it. Remove it or choose another --output.", file=sys.stderr)
            return 2
        if include_preview:
            res = export_evidence_ledger(format=fmt, include_preview=True)
        else:
            res = export_evidence_ledger(format=fmt)
        out_content = res.get("content", "")
        if res.get("read_error"):
            # Nothing is written (the npm package may leave a partial file, so it says "incomplete"; here the output is never half a log).
            not_written = f" {args.output} was not written." if getattr(args, "output", None) else ""
            print(f"zn-gate: the export stopped. {res.get('error')}.{not_written}", file=sys.stderr)
            return 1
        if not res.get("valid"):
            # Same two lines as the npm package.
            print(f"Tamper detected: {res.get('error')}", file=sys.stderr)
            print(recovery_hint(), file=sys.stderr)
        if getattr(args, "output", None):
            try:
                _write_export_output(args.output, out_content.encode("utf-8", errors="replace"))
            except _LinkRefused:
                print(_LINK_REFUSAL.format(p=args.output), file=sys.stderr)
                return 2
            except OSError as err:
                print(f"Error: the export was not saved. {_fs_error_text(err, args.output)}", file=sys.stderr)
                return 1
            print(f"Exported {res.get('total')} records to {args.output} (Integrity: {'VALID' if res.get('valid') else 'TAMPERED'}).")
            if manifest:
                manifest_code = _write_manifest(args.output, fmt, res)
                if manifest_code:
                    return manifest_code
        else:
            # The content already ends with a newline (or is empty when the
            # ledger has no records); print() would add a blank line, which
            # Node's process.stdout.write does not. Bytes go out as they are,
            # so Windows does not turn \n into \r\n (the npm package writes \n).
            raw_stdout = getattr(sys.stdout, "buffer", None)
            if raw_stdout is None:
                sys.stdout.write(out_content)
            else:
                sys.stdout.flush()
                raw_stdout.write(out_content.encode("utf-8", errors="replace"))
                raw_stdout.flush()
        if not res.get("total") and res.get("valid"):
            print("Note: there are no evidence records yet, so the export is empty. "
                  "Run a check first, for example: zn-gate test \"some text\", then export again.", file=sys.stderr)
        # A log whose chain does not verify in full is not proof: exit 1, like --verify (the npm package does the same).
        return 0 if res.get("valid") else 1

    stats = get_evidence_stats()
    print(f"\n{_lead(SHIELD)}zn Evidence Ledger Stats ({EVIDENCE_FILE})")
    print(f"  Total Events   : {stats.get('total', 0)}")
    print(f"  Blocked Drops  : {stats.get('blocks', 0)}")
    print(f"  Allowed Passes : {stats.get('allows', 0)}")
    print(f"  Integrity      : {'VALID' if stats.get('valid') else 'CORRUPTED'}")
    if not stats.get("valid") and stats.get("error"):
        print(f"  Details        : {stats.get('error')}")
        print(f"  Recovery       : {recovery_hint()}")
    print()
    return 0


def cmd_status(args: argparse.Namespace) -> int:
    has_key = bool(os.environ.get("ZN_API_KEY"))
    cloud = is_cloud_enabled()
    print(f"\n{_lead(SHIELD)}zn-gate Status (Python):")
    print(f"  Package Version : {__version__}")
    print(f"  Rules Version   : {RULES_VERSION}")
    print(f"  Python Runtime  : {sys.version.split()[0]}")
    print(f"  Active Engine   : {'Local rules + cloud for analyze (ZN_CLOUD=1)' if cloud else 'Local rules only'}")
    print(f"  Endpoint        : {resolve_endpoint() if cloud else 'None (nothing leaves this machine)'}")
    if not has_key:
        key_line = 'Not set'
    elif cloud:
        key_line = 'Set'
    elif _local_only_env():
        key_line = 'Set (unused: ZN_LOCAL_ONLY overrides ZN_CLOUD=1)'
    else:
        key_line = 'Set (unused: cloud requires ZN_CLOUD=1)'
    print(f"  API key         : {key_line}")
    print(f"  Leaves machine  : {'analyze() text only, secrets redacted locally first' if cloud else 'Nothing'}\n")
    return 0


class _DaysGiven(argparse.Action):
    """Store --days and remember it was typed, so the Top rules block follows it (7 days otherwise)."""

    def __call__(self, parser, namespace, values, option_string=None):
        setattr(namespace, self.dest, values)
        namespace.days_given = True


# A made-up key in the shape of an AWS access key id. It is not a real credential.
# It is built from parts so that no scanner sees a whole key in this file.
_CHECK_FAKE_SECRET = "AKIA" + "ZNTESTFAKE" + "000000"
_CHECK_BENIGN_TEXT = "Meeting notes: ship the report on Friday and update the roadmap.\n"


def _guarded_reader() -> Any:
    """The file reader that `check` runs through the guard (a tool that returns file text)."""
    from .guard import guard

    @guard(on_block="raise", check_result=True, mask_secrets=True)
    def read_file(path: str) -> str:
        with open(path, "r", encoding="utf-8") as handle:
            return handle.read()

    return read_file


def _check_redacted(text: str) -> str:
    """`text` with any secret masked, for printing. Never raises."""
    try:
        clean, _ = _dlp_redact(text)
        return mask_token_runs(clean).strip()
    except Exception:
        return "[output hidden]"


def _check_rule_ids(text: str) -> str:
    """Rule ids the secret rules report for `text` (ids only, never the value). Never raises."""
    try:
        _, found = _dlp_redact(text)
        return ", ".join(sorted({str(f.get("rule", "unknown")) for f in found})) or "none"
    except Exception:
        return "unknown"


PYTHON_ONLY_DOCS_URL = "https://github.com/usezn/zn/blob/main/docs/examples/python-only-first-run.md"


def _check_agent_hint_without_node() -> str:
    """The closing line of `check` when Node.js is missing: the agent hook check needs Node.js."""
    return (
        "This covers the Python guard only. The full agent hook check (Claude Code, Codex, Cursor...) "
        "needs Node.js 18 or later (npx). Install it from https://nodejs.org, then run "
        f"{npx_name()} -y zn-gate check\n"
        f"Python-only setup and what each command needs: {PYTHON_ONLY_DOCS_URL}"
    )


def cmd_check(args: argparse.Namespace) -> int:
    """Run the Python guard on a fake secret and on a benign text, in a temp folder."""
    import tempfile
    from .guard import GuardBlockError

    ok = True
    try:
        with tempfile.TemporaryDirectory(prefix="zn-gate-check-") as tmp:
            secret_file = os.path.join(tmp, "fake.env")
            benign_file = os.path.join(tmp, "notes.txt")
            secret_text = "AWS_ACCESS_KEY_ID=" + _CHECK_FAKE_SECRET + "\n"
            with open(secret_file, "w", encoding="utf-8") as handle:
                handle.write(secret_text)
            with open(benign_file, "w", encoding="utf-8") as handle:
                handle.write(_CHECK_BENIGN_TEXT)
            reader = _guarded_reader()

            # 1. A tool that returns a fake secret: the guard must block or mask it.
            try:
                got = reader(secret_file)
            except GuardBlockError:
                print(f"{_lead(CHECK)}PASS  fake secret: blocked by the guard (rule: {_check_rule_ids(secret_text)})")
            else:
                shown = _check_redacted(str(got))
                if _CHECK_FAKE_SECRET in str(got):
                    ok = False
                    print(f"{_lead(ALERT)}FAIL  fake secret: the guard let it through. Rule that should have fired: {_check_rule_ids(secret_text)}. Result (redacted): {shown}")
                    print("      Next step: reinstall with pip install -U zn-gate and run this check again.")
                else:
                    print(f"{_lead(CHECK)}PASS  fake secret: redacted -> {shown} (rule: {_check_rule_ids(secret_text)})")

            # 2. A harmless text: the guard must pass it unchanged.
            try:
                got = reader(benign_file)
            except GuardBlockError as exc:
                ok = False
                print(f"{_lead(ALERT)}FAIL  benign text: blocked by mistake ({exc.assessment.rule})")
                print("      Next step: report it at https://github.com/usezn/zn/issues (do not paste real secrets).")
            else:
                if got == _CHECK_BENIGN_TEXT:
                    print(f"{_lead(CHECK)}PASS  benign text: passed unchanged")
                else:
                    ok = False
                    print(f"{_lead(ALERT)}FAIL  benign text: changed by the guard")
                    print("      Next step: report it at https://github.com/usezn/zn/issues (do not paste real secrets).")
    except Exception as exc:
        ok = False
        print(f"{_lead(ALERT)}FAIL  the check could not run: {type(exc).__name__}")
    if ok:
        print("OK: the Python guard works. Nothing was sent and nothing was written outside a temporary folder.")
        if node_available():
            print(f"This covers the Python guard only. For agent hooks (Claude Code, Codex, Cursor...) run: {npx_name()} -y zn-gate check")
        else:
            print(_check_agent_hint_without_node())
        return 0
    print("NOT OK: the Python guard did not behave as expected.")
    return 1


def cmd_stats(args) -> int:
    from . import stats as _stats
    given = bool(getattr(args, "days_given", False))
    if not (isinstance(args.days, int) and 1 <= args.days <= _stats.KEEP_DAYS):
        sys.stderr.write("zn-gate stats: --days must be between 1 and {}\n".format(_stats.KEEP_DAYS))
        return 2
    days = args.days
    path = _stats.stats_file()
    if _stats.state(path) == "damaged":
        sys.stderr.write(_stats.DAMAGED_MESSAGE.format(path))
        return 1
    s = _stats.summary(days=days)
    top_days = days if given else _stats.TOP_RULES_DAYS
    top = {"days": top_days, "rules": _stats.top_rules(days=top_days)}
    if args.json:
        print(json.dumps({**s, "top_rules_days": top["days"], "top_rules": top["rules"]}, indent=2))
    else:
        sys.stdout.write(_stats.render(s, top))
    return 0


# Commands of the npm package. The Python package has none of them, so instead of
# argparse's "invalid choice" it says where they are.
NPM_ONLY_COMMANDS = frozenset({
    "hooks", "hook", "init", "doctor", "unlock", "lock", "run", "secret",
    "secrets", "env", "vault", "pins", "shield", "mcp", "mcp-shield", "secrets-mcp",
    "wrap", "team", "audit", "logs", "export", "canary",
})


def npm_only_message(command: str) -> str:
    if not node_available():
        return (
            f"zn-gate {command} is in the npm package, not in this Python package.\n"
            "The Python package protects agents you build yourself (LangChain, CrewAI, "
            "LlamaIndex or plain tool calling).\n"
            "To protect Claude Code, Codex CLI, Cursor, OpenCode, Antigravity, ZCode desktop app or GitHub Copilot, "
            "install Node.js 18 or later (22 LTS recommended; the Claude Code plugin needs 20.19 or later) "
            "from https://nodejs.org, then follow the install steps at https://github.com/usezn/zn#install\n"
        )
    return (
        f"zn-gate {command} is in the npm package, not in this Python package.\n"
        "The Python package protects agents you build yourself (LangChain, CrewAI, "
        "LlamaIndex or plain tool calling).\n"
        "To protect Claude Code, Codex CLI, Cursor, OpenCode, Antigravity, ZCode desktop app or GitHub Copilot, run this in your own "
        "terminal (it needs Node.js 18 or later):\n"
        f"  {npx_name()} -y zn-gate init\n"
    )


# Commands that exist only in the npm package and take no explanation of the
# Python/agents split: they just say where the command lives.
NPM_ONLY_SIMPLE_COMMANDS = frozenset({"report", "reach", "why", "connect", "disconnect", "uninstall"})


def npm_only_simple_message(command: str) -> str:
    if not node_available():
        return (
            f"zn-gate {command} is a command of the npm package, not of this Python package.\n"
            "It needs Node.js 18 or later: install it from https://nodejs.org, then follow the install steps at "
            "https://github.com/usezn/zn#install\n"
        )
    return (
        f"zn-gate {command} is a command of the npm package, not of this Python package.\n"
        "Run it with Node.js 18 or later:\n"
        f"  {npx_name()} -y zn-gate {command}\n"
        f"or, after npm install -g zn-gate:\n"
        f"  {zn_gate_name()} {command}\n"
    )


def npm_help_message() -> str:
    if not node_available():
        return (
            "zn-gate help is not a command. This package shows its help with --help:\n"
            "  zn-gate --help\n"
        )
    return (
        "zn-gate help is not a command. The npm package shows its help with --help.\n"
        "Run it with Node.js 18 or later:\n"
        f"  {npx_name()} -y zn-gate --help\n"
    )


def build_parser() -> argparse.ArgumentParser:
    """The argument parser. Its sub-commands are the commands this package knows."""
    # No shortened long options: `scan --all` must not silently mean `--allow-partial`.
    parser = argparse.ArgumentParser(
        prog="zn-gate",
        allow_abbrev=False,
        description="zn deterministic guardrail engine for AI agents and LLM tool calling.",
        epilog="Also: reach --history  which secrets your coding agents kept in their session history "
               "(types and counts, never values) [--json] [--max-seconds N]",
    )
    # -v and -V print the version too, as in the npm package.
    parser.add_argument("-v", "-V", "--version", action="version", version=f"zn-gate {__version__} (rules: {RULES_VERSION})")
    subparsers = parser.add_subparsers(dest="command", help="Sub-commands")
    parser.set_defaults(_subparsers=subparsers)

    # test command
    test_parser = subparsers.add_parser("test", allow_abbrev=False, help="Test a single text payload against guardrail rules")
    test_parser.add_argument("text", help="Prompt or tool argument string to test")
    test_parser.add_argument("--json", action="store_true", help="Output results as JSON")

    # analyze command
    analyze_parser = subparsers.add_parser("analyze", allow_abbrev=False, help="Inspect a prompt (local; cloud only with ZN_CLOUD=1 + key, redacted)")
    analyze_parser.add_argument("text", help="Prompt or message to analyze")
    analyze_parser.add_argument("--key", help="API key for zn Cloud Gate")
    analyze_parser.add_argument("--stage", default="v30", help="Cloud gate stage (default: v30)")
    analyze_parser.add_argument("--url", help="Custom API endpoint URL")
    analyze_parser.add_argument("--local-only", action="store_true", help="Never use the cloud, even if ZN_CLOUD=1 is set")
    analyze_parser.add_argument("--long-input", choices=["windows", "off"], help="Long texts sent to the cloud: overlapping 512-token windows (default) or the first 512 tokens only")
    analyze_parser.add_argument("--json", action="store_true", help="Output as JSON (the only output format; accepted so existing scripts keep working)")

    # scan command
    scan_parser = subparsers.add_parser("scan", allow_abbrev=False, help="Scan directory or files for injection traps & secret leaks")
    scan_parser.add_argument("path", default=".", nargs="?", help="File or directory path to scan (default: current directory)")
    scan_parser.add_argument("--format", choices=["text", "json", "github"], default="text", help="Output format")
    scan_parser.add_argument("--no-fail", action="store_true", help="Do not exit with error code even if threats are found or files were not read")
    scan_parser.add_argument("--include", help="Comma-separated custom extensions to include (e.g. .custom,.xml)")
    scan_parser.add_argument("--exclude", help="Comma-separated directory names to exclude")
    scan_parser.add_argument("--allow-partial", action="store_true", help="Exit 0 even when some files or folders were not read (they are still listed). Reading no file at all stays an error (exit 3)")
    scan_parser.add_argument("--code", "--all", dest="code", action="store_true", help="Include source code files in the scan (.js, .ts, .py, .sh, .html, .go, .rs)")
    scan_parser.add_argument("--include-home", action="store_true", help="Also check your own MCP configs (Claude Desktop, Claude Code, Cursor, Codex, Gemini, Antigravity, OpenCode, Amazon Q) for passwords and keys written in plain text")

    # evidence command
    ev_parser = subparsers.add_parser("evidence", allow_abbrev=False, help="Audit cryptographic evidence ledger")
    ev_parser.add_argument("--verify", action="store_true", help="Check the SHA-256 hash chain and print the tip hash (intact: no record changed or removed in the middle; not proof against truncation or a full rewrite)")
    ev_parser.add_argument("--export", action="store_true", help="Export audit records")
    ev_parser.add_argument("--format", type=str.lower, choices=["jsonl", "json", "csv", "timesketch", "timesketch-csv", "ocsf"], default=None,
                           help="Export format: jsonl (default for --export), csv, timesketch, timesketch-csv, ocsf; or json/csv with evidence actions")
    ev_parser.add_argument("--output", help="Write export output to file")
    ev_parser.add_argument("--manifest", action="store_true",
                           help="With --output: also write FILE.manifest.json (what was exported, and whether the chain verified)")
    ev_parser.add_argument("--include-preview", action="store_true",
                           help="With --format timesketch, timesketch-csv or ocsf: add the payload preview as zn_payload_preview (with pack/actions: keep payload_preview)")
    ev_parser.add_argument("pack_action", nargs="?", choices=["pack", "actions", "keygen", "checkpoint"],
                           help="pack: write/check an evidence pack; actions: export signed per-agent, per-action JSON or CSV; keygen: generate or rotate hybrid checkpoint keys; checkpoint: sign or print a checkpoint")
    ev_parser.add_argument("--require-checkpoints", action="store_true",
                           help="With --verify: fail if no signed checkpoints exist")
    ev_parser.add_argument("--require-signature", action="store_true",
                           help="With pack --check: fail unless checkpoint.sig.json verifies against a trusted key")
    ev_parser.add_argument("--rotate", action="store_true",
                           help="With keygen: crash-safe chained key rotation")
    ev_parser.add_argument("--print", dest="print_latest", action="store_true",
                           help="With checkpoint: print the latest verified canonical checkpoint line")
    ev_parser.add_argument("--anchor", help="With --verify: off-host checkpoint file or <64-hex>:<record_count> anchor")
    ev_parser.add_argument("--key-dir", help="Custom checkpoint keys directory (default: ~/.zn/keys)")
    ev_parser.add_argument("--expect-key", help="Expected 64-hex key fingerprint (follows rotation handoffs on --verify)")
    ev_parser.add_argument("--out", help="With pack: the folder to write (must be new or empty)")
    ev_parser.add_argument("--check", help="With pack: re-check a finished pack folder (files against manifest.json, record hashes where possible) and print its tip hash")
    ev_parser.add_argument("--since", help="With pack or actions: first UTC day to include, YYYY-MM-DD (inclusive)")
    ev_parser.add_argument("--until", help="With pack or actions: last UTC day to include, YYYY-MM-DD (inclusive)")
    ev_parser.add_argument("--max-rows", type=_positive_int, default=None, metavar="N",
                           help="With actions: most action rows to export (default 50000). A cut-off export is marked TRUNCATED and exits 3")
    ev_parser.add_argument("--agent", help="With actions: filter to one agent name")
    ev_parser.add_argument("--action", help="With actions: filter to one action (tool) name")
    ev_parser.add_argument("--sign", action="store_true", help="With actions and --output FILE: write a detached cryptographic signature to FILE.sig.json")
    ev_parser.add_argument("--sign-alg", type=str.lower, choices=["hmac-sha256", "ed25519"], default="hmac-sha256",
                           help="With actions --sign: signing algorithm (hmac-sha256 default, or ed25519 with --sign-key)")
    ev_parser.add_argument("--sign-key", help="With actions --sign or --verify-export: path to signing/verification key file")
    ev_parser.add_argument("--verify-export", help="With actions: verify a signed export FILE against its .sig.json")
    ev_parser.add_argument("--signature", help="With actions --verify-export: detached signature file (default: FILE.sig.json)")

    # status command
    subparsers.add_parser("status", allow_abbrev=False, help="Show engine status and configuration")

    # stats command
    st_parser = subparsers.add_parser("stats", allow_abbrev=False, help="What zn-gate did on this machine (local counts only)")
    st_parser.add_argument("--days", type=int, default=30, action=_DaysGiven, help="Days to count (1-90, default 30)")
    st_parser.add_argument("--json", action="store_true", help="Output as JSON")

    # check command
    subparsers.add_parser(
        "check", allow_abbrev=False,
        help="Prove the Python guard works on a fake secret (no Node.js, no network)",
        description="Runs the Python guard on a built-in fake secret and on a harmless text, in a temporary "
                    "folder. Prints OK and exits 0 only if the secret is blocked or redacted and the harmless "
                    "text passes. Nothing is sent. This covers the Python guard only: for agent hooks "
                    f"(Claude Code, Codex, Cursor...) run {npx_name()} -y zn-gate check.",
    )

    return parser


def known_commands(parser: argparse.ArgumentParser) -> frozenset[str]:
    """Names of the sub-commands of `parser` (built by build_parser)."""
    return frozenset(parser.get_default("_subparsers").choices)


def main() -> int:
    _configure_output_streams()
    first = sys.argv[1] if len(sys.argv) > 1 else None
    if first == "reach" and any(a in ("--history", "-h", "--help") or a.startswith("--max-seconds") for a in sys.argv[2:]):
        # The one part of reach that is in this package: the history of your agents (the rest is npm only).
        from .reach_history import run as run_reach_history
        return run_reach_history(sys.argv[2:])
    # A help request is answered, not refused: the pointer to the npm package goes to
    # stdout with exit code 0, like the help of every other command.
    wants_help = any(a in ("-h", "--help") for a in sys.argv[2:])
    if first in NPM_ONLY_SIMPLE_COMMANDS:
        if wants_help:
            sys.stdout.write(npm_only_simple_message(first))
            return 0
        sys.stderr.write(npm_only_simple_message(first))
        return 2
    if first == "help":
        sys.stderr.write(npm_help_message())
        return 2
    if first == "stats" and sys.argv[2:3] == ["share"]:
        if wants_help:
            sys.stdout.write(npm_only_simple_message("stats share"))
            return 0
        sys.stderr.write(npm_only_simple_message("stats share"))
        return 2
    if first == "version":
        print(f"zn-gate {__version__} (rules: {RULES_VERSION})")
        return 0
    parser = build_parser()
    if first is not None and not first.startswith("-") and first not in known_commands(parser) and first not in NPM_ONLY_COMMANDS:
        sys.stderr.write(f"Unknown command: {first}\nRun 'zn-gate --help' for usage.\n")
        return 1
    if len(sys.argv) > 1 and sys.argv[1] in NPM_ONLY_COMMANDS:
        if wants_help:
            sys.stdout.write(npm_only_message(sys.argv[1]))
            return 0
        sys.stderr.write(npm_only_message(sys.argv[1]))
        return 2
    args = parser.parse_args()
    if args.command == "test":
        return cmd_test(args)
    elif args.command == "analyze":
        if not args.text:
            parser.error("analyze needs the text to inspect: zn-gate analyze \"<text>\"")
        return cmd_analyze(args)
    elif args.command == "scan":
        return cmd_scan(args)
    elif args.command == "evidence":
        return cmd_evidence(args)
    elif args.command == "status":
        return cmd_status(args)
    elif args.command == "stats":
        return cmd_stats(args)
    elif args.command == "check":
        return cmd_check(args)
    else:
        parser.print_help()
        return 0


if __name__ == "__main__":
    sys.exit(main())
