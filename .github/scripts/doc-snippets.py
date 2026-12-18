#!/usr/bin/env python3
"""Run the code blocks of the docs that are marked as runnable, against the packages built from this commit.

  doc-snippets.py list                list every fenced block (marked and not) and why it would not run, and
                                      check every shell block for broken line continuations
  doc-snippets.py run [--netns]       build the packages, then run each marked block offline

A block runs only when the line above its opening fence (blank lines allowed in between) is the marker

    <!-- snippet-test -->

An HTML comment renders as nothing on GitHub and npm. Supported languages: javascript (js), python (py) and
bash (sh). Scanned files: every git-tracked Markdown file except CHANGELOG.md and changelog.d/ (release history,
which quotes old commands). Untracked and ignored files are never scanned. A marker with no fence after it, or
on a block of another language, is an error, so a marker cannot silently stop working.

How a block runs: in a fresh directory, with an empty environment (no API key, no cloud credential, a
throwaway HOME), and with the network blocked (with --netns the process runs in an empty network namespace
through sudo unshare, as the examples smoke job does). Python runs in a virtual environment with the
zn-gate package installed from packages/zn-gate-py; javascript and bash run in a project that has the zn-gate
tarball made by `npm pack` of packages/zn-gate installed, with its bin on PATH. Each block must exit 0 within
the time limit. Blocks do not share state. Stdlib only.
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MARKER = re.compile(r"^\s*<!--\s*snippet-test\s*-->\s*$")
FENCE = re.compile(r"^(\s*)(`{3,}|~{3,})\s*([\w+-]*)")
QUOTE = re.compile(r"^\s*(?:>\s?)+")
LANGS = {"javascript": "js", "js": "js", "python": "py", "py": "py", "bash": "sh", "sh": "sh", "shell": "sh"}
STEP_TIMEOUT = 900
RUN_TIMEOUT = 90
QUOTED = "inside a blockquote"
NOT_SCANNED = "file not scanned (CHANGELOG.md and changelog.d/: release history, quoted old commands)"
SKIP_DIRS = {".git", "node_modules", "build", "dist", "target", "__pycache__", ".venv", ".pytest_cache", ".ruff_cache", ".next"}


def is_release_history(rel):
    return rel == "CHANGELOG.md" or rel.startswith("changelog.d/")


def tracked_markdown():
    """Paths (relative to ROOT, POSIX) of the git-tracked Markdown files. Untracked and ignored files are not listed."""
    out = subprocess.run(["git", "-C", str(ROOT), "ls-files", "-z", "--", "*.md"], capture_output=True, text=True,
                         check=True).stdout
    paths = []
    for rel in out.split("\0"):
        if not rel or any(part in SKIP_DIRS for part in rel.split("/")[:-1]):
            continue
        if (ROOT / rel).is_file():
            paths.append(rel)
    return sorted(paths)


def doc_files():
    """Every tracked Markdown file except the release history (CHANGELOG.md and changelog.d/)."""
    return [ROOT / rel for rel in tracked_markdown() if not is_release_history(rel)]


def unscanned_blocks():
    """Fenced blocks of the release history files. They are listed as skipped, never run."""
    blocks = []
    for rel in tracked_markdown():
        if is_release_history(rel):
            found, _ = parse(ROOT / rel)
            blocks += found
    return blocks


def is_close(line, fence):
    stripped = line.strip()
    return len(stripped) >= len(fence) and set(stripped) == {fence[0]}


def unquote(line):
    m = QUOTE.match(line)
    return line[m.end():] if m else line


def parse(path):
    """Return the fenced blocks of a file (file, line, lang, code, marked) and the marker errors."""
    rel = path.relative_to(ROOT).as_posix()
    try:
        lines = path.read_text(encoding="utf-8").split("\n")
    except UnicodeDecodeError as exc:
        # A clear error for the file instead of a crash that would stop `list` and `run` for every file.
        return [], [f"{rel}: not valid UTF-8 ({exc.reason} at byte {exc.start}); save it as UTF-8"]
    blocks, errors = [], []
    pending = None  # line number of a marker waiting for its fence
    i = 0
    while i < len(lines):
        line = lines[i]
        quote = QUOTE.match(line)
        quoted = quote is not None
        fence = FENCE.match(line[quote.end():] if quoted else line)
        if fence:
            lang = fence.group(3).lower()
            body, j = [], i + 1
            while j < len(lines) and not is_close(unquote(lines[j]) if quoted else lines[j], fence.group(2)):
                body.append(unquote(lines[j]) if quoted else lines[j])
                j += 1
            if j >= len(lines):
                # The fence never closes: the rest of the file would be read as code, so say so instead.
                errors.append(f"{rel}:{i + 1}: code fence is never closed; the rest of the file would be read as code")
            indent = len(fence.group(1))
            code = "\n".join(b[indent:] if b[:indent].strip() == "" else b for b in body) + "\n"
            blocks.append({"file": rel, "line": i + 1, "lang": lang, "code": code,
                           "marked": pending is not None, "quoted": quoted})
            if pending is not None and quoted:
                errors.append(f"{rel}:{pending}: snippet-test marker on a block inside a blockquote; it cannot run")
            elif pending is not None and lang not in LANGS:
                errors.append(f"{rel}:{pending}: snippet-test marker on a '{lang}' block; only javascript, python and bash can run")
            pending = None
            i = j + 1
            continue
        if MARKER.match(line):
            if pending is not None:
                errors.append(f"{rel}:{pending}: snippet-test marker is not followed by a code block")
            pending = i + 1
        elif line.strip() and pending is not None:
            errors.append(f"{rel}:{pending}: snippet-test marker is not followed by a code block")
            pending = None
        i += 1
    if pending is not None:
        errors.append(f"{rel}:{pending}: snippet-test marker is not followed by a code block")
    return blocks, errors


def collect():
    blocks, errors = [], []
    for f in doc_files():
        b, e = parse(f)
        blocks += b
        errors += e
    return blocks, errors


SHELL_LANGS = {"bash", "sh", "shell", "zsh", "console"}
POWERSHELL_LANGS = {"powershell", "ps1", "pwsh"}
LOST_CONTINUATION = re.compile(r"\S {3,}--?[A-Za-z]")


def command_problems(block):
    """Broken line continuations in a shell block, as 'file:line: message' strings.

    A copied command must run as shown: a run of spaces before a flag usually means a lost backslash
    continuation, a backslash followed by a space does not continue the line, a backslash on the last line
    continues into nothing, and bash and PowerShell continue lines with different characters."""
    lang = block["lang"]
    if lang not in SHELL_LANGS | POWERSHELL_LANGS:
        return []
    out = []
    lines = block["code"].rstrip("\n").split("\n")
    for n, line in enumerate(lines):
        where = f"{block['file']}:{block['line'] + 1 + n}"
        code = line.split(" #", 1)[0].rstrip() if lang in SHELL_LANGS else line.rstrip()
        if not code.strip() or code.lstrip().startswith("#"):
            continue
        if LOST_CONTINUATION.search(code):
            out.append(f"{where}: three or more spaces before a flag; was a line continuation lost?")
        if code.endswith("\\") and line != line.rstrip():
            out.append(f"{where}: a backslash followed by a space does not continue the line")
        if code.endswith("\\") and n == len(lines) - 1:
            out.append(f"{where}: the last line ends with a backslash, so the command continues into nothing")
        if code.endswith("\\") and lang in POWERSHELL_LANGS:
            out.append(f"{where}: a backslash does not continue a line in PowerShell (use a backtick, or one line)")
        if code.endswith("`") and lang in SHELL_LANGS:
            out.append(f"{where}: a backtick does not continue a line in bash (use a backslash, or one line)")
    return out


def skip_reason(block):
    if block.get("quoted"):
        return QUOTED
    if block["lang"] not in LANGS:
        return f"not a runnable language ({block['lang'] or 'no language'})"
    if not block["marked"]:
        return "not marked"
    return None


def cmd_list():
    blocks, errors = collect()
    for b in blocks:
        errors += command_problems(b)
    for e in errors:
        print(f"::error::{e}")
    todo = [b for b in blocks if skip_reason(b) is None]
    print(f"{len(blocks)} blocks, {len(todo)} marked to run")
    for b in blocks:
        reason = skip_reason(b)
        print(f"  {b['file']}:{b['line']} {b['lang'] or '-'}: {'RUN' if reason is None else 'skip - ' + reason}")
    hidden = unscanned_blocks()
    counts = Counter(b['file'] for b in hidden)
    print(f"{len(hidden)} block(s) in {len(counts)} file(s) outside the scanned set")
    for f, n in sorted(counts.items()):
        print(f"  {f}: {n} block(s), skip - {NOT_SCANNED}")
    return 1 if errors else 0


def clean_env(home, extra_path):
    node = shutil.which("node")
    path = [*extra_path, *([str(Path(node).parent)] if node else []), "/usr/bin", "/bin"]
    # A whitelist: no API key or cloud credential from the runner reaches a block.
    return {
        "PATH": ":".join(dict.fromkeys(path)),
        "HOME": str(home),
        "LANG": "C.UTF-8",
        "PYTHONIOENCODING": "utf-8",
        "PYTHONDONTWRITEBYTECODE": "1",
        "NO_COLOR": "1",
        "npm_config_offline": "true",
        "npm_config_audit": "false",
        "npm_config_fund": "false",
        "npm_config_update_notifier": "false",
        "npm_config_cache": str(home / ".npm"),
    }


def build(work):
    """Install the zn-gate packages of this checkout. The network is allowed here and nowhere after."""
    npm_src = work / "zn-gate-src"
    shutil.copytree(ROOT / "packages" / "zn-gate", npm_src, ignore=shutil.ignore_patterns("node_modules"))
    subprocess.run(["npm", "ci", "--omit=dev", "--no-audit", "--no-fund"], cwd=npm_src, check=True, timeout=STEP_TIMEOUT)
    packed = subprocess.run(["npm", "pack", "--silent", "--ignore-scripts", "--pack-destination", str(work)], cwd=npm_src, check=True,
                            capture_output=True, text=True, timeout=STEP_TIMEOUT).stdout.strip().splitlines()[-1]
    project = work / "project"
    project.mkdir()
    (project / "package.json").write_text('{"name":"doc-snippets","version":"0.0.0","private":true}\n', encoding="utf-8")
    # The tarball bundles its one dependency, so this install needs no registry.
    subprocess.run(["npm", "install", "--offline", "--no-audit", "--no-fund", str(work / packed)], cwd=project,
                   check=True, timeout=STEP_TIMEOUT)
    py_src = work / "zn-gate-py"
    shutil.copytree(ROOT / "packages" / "zn-gate-py", py_src, ignore=shutil.ignore_patterns("build", "*.egg-info", "__pycache__"))
    venv = work / "venv"
    subprocess.run([sys.executable, "-m", "venv", str(venv)], check=True, timeout=STEP_TIMEOUT)
    subprocess.run([str(venv / "bin" / "python"), "-m", "pip", "install", "-q", str(py_src)], check=True, timeout=STEP_TIMEOUT)
    return project, venv


def run_block(block, index, work, project, venv, netns):
    lang = LANGS[block["lang"]]
    home = work / f"home-{index}"
    home.mkdir()
    # Node and bash run inside the project so require() and npx find the installed package.
    cwd = (work / f"cwd-{index}") if lang == "py" else (project / f"snippet-{index}")
    cwd.mkdir()
    script = cwd / {"js": "snippet.js", "py": "snippet.py", "sh": "snippet.sh"}[lang]
    script.write_text(block["code"], encoding="utf-8")
    env = clean_env(home, [str(venv / "bin"), str(project / "node_modules" / ".bin")])
    argv = {"js": ["node", str(script)],
            "py": [str(venv / "bin" / "python"), "-I", str(script)],
            "sh": ["bash", "-e", "-o", "pipefail", str(script)]}[lang]
    command = ["env", "-i", *[f"{k}={v}" for k, v in env.items()], *argv]
    if netns:
        # Empty network namespace, run as the current user rather than as root.
        command = ["sudo", "-n", "unshare", "-n", "setpriv", f"--reuid={os.getuid()}", f"--regid={os.getgid()}",
                   "--clear-groups", *command]
    start = time.time()
    try:
        proc = subprocess.run(command, cwd=cwd, capture_output=True, text=True, timeout=RUN_TIMEOUT)
        code, out, err = proc.returncode, proc.stdout, proc.stderr
    except subprocess.TimeoutExpired:
        code, out, err = 124, "", f"timed out after {RUN_TIMEOUT} s"
    return code, out, err, time.time() - start


def cmd_run(netns):
    blocks, errors = collect()
    for e in errors:
        print(f"::error::{e}")
    if errors:
        return 1
    todo = [b for b in blocks if skip_reason(b) is None]
    skipped = [b for b in blocks if skip_reason(b) is not None]
    hidden = unscanned_blocks()
    started = time.time()
    work = Path(tempfile.mkdtemp(prefix="doc-snippets-"))
    failures, rows = [], []
    try:
        print("::group::Build the packages")
        project, venv = build(work)
        print("::endgroup::")
        for n, b in enumerate(todo):
            where = f"{b['file']}:{b['line']}"
            code, out, err, secs = run_block(b, n, work, project, venv, netns)
            print(f"::group::{where} ({b['lang']}) exit {code} in {secs:.1f} s")
            print(b["code"], end="")
            print("--- output")
            print(out, end="")
            if err.strip():
                print(err, end="")
            print("::endgroup::")
            rows.append((where, b["lang"], "PASS" if code == 0 else f"FAIL (exit {code})", secs))
            if code != 0:
                failures.append(where)
                print(f"::error file={b['file']},line={b['line']}::this documented snippet failed (exit {code}); "
                      f"fix the snippet or the package")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    reasons = {}
    for b in skipped:
        reasons.setdefault(skip_reason(b), []).append(b)
    if hidden:
        reasons[NOT_SCANNED] = hidden
    lines = [f"Executed {len(rows)} block(s), {len(failures)} failed, skipped {len(skipped) + len(hidden)}, "
             f"total {time.time() - started:.0f} s", ""]
    lines += [f"- {w} {lang}: {res} ({s:.1f} s)" for w, lang, res, s in rows]
    lines += ["", "Skipped:"]
    for reason, items in sorted(reasons.items()):
        lines.append(f"- {reason}: {len(items)}")
        if reason == "not marked":
            lines += [f"    {b['file']}:{b['line']} ({b['lang']})" for b in items]
    summary = "\n".join(lines)
    print(summary)
    target = os.environ.get("GITHUB_STEP_SUMMARY")
    if target:
        with open(target, "a", encoding="utf-8") as fh:
            fh.write("### Doc snippets\n\n```\n" + summary + "\n```\n")
    if failures:
        print("FAILED: " + ", ".join(failures))
        return 1
    return 0


def main(argv):
    command = argv[1] if len(argv) > 1 else ""
    if command == "list":
        return cmd_list()
    if command == "run":
        return cmd_run("--netns" in argv)
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
