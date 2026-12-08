"""Command and subcommand parity between the Python CLI and the Node CLI.

The Node commands and subcommands come from `zn-gate --help` (the same parse as
packages/zn-gate/test/cli_command_parity.test.js). Every Python command or subcommand
must exist in the Node CLI, and every Node command must exist in Python or be listed
as npm-only. The npm-only lists are read from packages/zn-gate/test/fixtures/cli-parity.json,
which the Node test reads too; this file checks that the Python constants and the
Python parser match that fixture.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from zn_gate.cli import NPM_ONLY_COMMANDS, NPM_ONLY_SIMPLE_COMMANDS, build_parser, known_commands

NODE = shutil.which("node")
_ROOT = Path(__file__).resolve().parents[3]
NODE_CLI = _ROOT / "packages" / "zn-gate" / "bin" / "cli.js"
FIXTURE = _ROOT / "packages" / "zn-gate" / "test" / "fixtures" / "cli-parity.json"
SRC = Path(__file__).resolve().parents[1] / "src"

pytestmark = pytest.mark.skipif(
    NODE is None or not NODE_CLI.is_file(), reason="Node CLI not available"
)

_SECTION = re.compile(r"^[A-Z][^\n]*:$", re.M)
_WORD = re.compile(r"^[a-z][a-z0-9-]*$")


def _leading_words(entry):
    words = []
    for w in entry.strip().split(" "):
        if not _WORD.match(w):
            break
        words.append(w)
    return words


def parse_help(text):
    """Return (commands, subcommands) of a help text, as the Node test parses it."""
    section = None
    entries = []
    for line in text.split("\n"):
        if _SECTION.match(line):
            section = line
            continue
        if section is None or re.search(r"OPTIONS|EXAMPLES|USAGE", section):
            continue
        if not re.match(r"^  \S", line):
            continue
        column = re.split(r"\s{2,}", line[2:])[0]
        for part in column.split(", "):
            entries.append(_leading_words(part))
    commands = {w[0] for w in entries if w}
    commands |= set(re.findall(r"\(also: ([a-z][a-z-]*)\)", text))
    subcommands = {f"{w[0]} {w[1]}" for w in entries if len(w) > 1}
    for top, sub in re.findall(r'[("]([a-z][a-z-]*) ([a-z][a-z-]*)[ )"]', text):
        if top in commands:
            subcommands.add(f"{top} {sub}")
    return commands, subcommands


def _node_help():
    proc = subprocess.run(
        [NODE, str(NODE_CLI), "--help"],
        capture_output=True, text=True, timeout=60,
        env=dict(os.environ, NO_COLOR="1"),
    )
    assert proc.returncode == 0, proc.stderr
    return proc.stdout


def _python_commands_and_subcommands():
    parser = build_parser()
    commands = set(known_commands(parser)) | {"version"}  # version is handled before parsing
    subcommands = set()
    for name, sub in _subparsers(parser).choices.items():
        for nested in _subparsers_of(sub):
            subcommands.add(f"{name} {nested}")
    return commands, subcommands


def _subparsers(parser):
    return next(a for a in parser._actions if isinstance(a, argparse._SubParsersAction))


def _subparsers_of(parser):
    try:
        return list(_subparsers(parser).choices)
    except StopIteration:
        return []


@pytest.fixture(scope="module")
def fixture():
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def node():
    return parse_help(_node_help())


def test_npm_only_constants_match_the_shared_fixture(fixture):
    python_npm = set(NPM_ONLY_COMMANDS) | set(NPM_ONLY_SIMPLE_COMMANDS)
    assert python_npm == set(fixture["npm_only_commands"])


def test_python_parser_matches_the_shared_fixture(fixture):
    commands, subcommands = _python_commands_and_subcommands()
    assert commands == set(fixture["python_commands"])
    assert subcommands == set(fixture["python_subcommands"])


def test_every_python_command_exists_in_node(node):
    commands, _ = node
    python_commands, _ = _python_commands_and_subcommands()
    gaps = sorted(c for c in python_commands if c not in commands)
    assert gaps == []


def test_every_python_subcommand_exists_in_node(node):
    _, node_subs = node
    _, python_subs = _python_commands_and_subcommands()
    gaps = sorted(s for s in python_subs if s not in node_subs)
    assert gaps == []


def test_python_does_not_claim_npm_only_commands_or_subcommands(fixture):
    # Node-only gaps (a Node command or subcommand that is neither in Python nor npm-only)
    # are reported by packages/zn-gate/test/cli_command_parity.test.js, which owns the
    # known-gap list. This side checks that Python does not implement what is npm-only.
    commands, subcommands = _python_commands_and_subcommands()
    assert sorted(commands & set(fixture["npm_only_commands"])) == []
    assert sorted(subcommands & set(fixture["npm_only_subcommands"])) == []


if __name__ == "__main__":
    sys.exit(pytest.main([__file__]))
