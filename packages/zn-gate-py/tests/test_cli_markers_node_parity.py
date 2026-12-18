"""The Python CLI's plain ASCII markers match the Node package's table (lib/term.js).

The table is read from the JavaScript file itself, so a change to one side fails
this test until the other side follows. Also covers the markers that used to be
dropped silently: a symbol with no entry printed as an empty string.
"""

import io
import re
from pathlib import Path
from types import SimpleNamespace

import pytest

from zn_gate import cli

TERM_JS = Path(__file__).resolve().parents[2] / "zn-gate" / "lib" / "term.js"

_ESCAPE = re.compile(r"\\u\{([0-9A-Fa-f]+)\}|\\u([0-9A-Fa-f]{4})")
_ENTRY = re.compile(r"^\s*'((?:[^'\\]|\\.)*)':\s*'((?:[^'\\]|\\.)*)',?\s*$", re.M)


def _js_string(literal):
    """Decode the \\u{...} and \\uXXXX escapes of a single-quoted JS string body."""
    return _ESCAPE.sub(lambda m: chr(int(m.group(1) or m.group(2), 16)), literal)


def _node_markers():
    """The ASCII_MARKERS table of lib/term.js, in its order, as {symbol: marker}."""
    text = TERM_JS.read_text(encoding="utf-8")
    block = text.split("const ASCII_MARKERS = {", 1)[1].split("};", 1)[0]
    entries = _ENTRY.findall(block)
    return {_js_string(k): _js_string(v) for k, v in entries}


def _pipe():
    return SimpleNamespace(encoding="utf-8", isatty=lambda: False)


def _terminal(encoding):
    return SimpleNamespace(encoding=encoding, isatty=lambda: True)


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for name in ("NO_COLOR", "TERM", "CI"):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture(scope="module")
def node_table():
    if not TERM_JS.exists():
        pytest.skip("packages/zn-gate/lib/term.js is not in this checkout")
    table = _node_markers()
    # Guard against the parser matching nothing: the Node table has six entries.
    assert len(table) == 6, table
    return table


def test_node_table_parser_reads_every_entry(node_table):
    assert list(node_table.values()) == ["[+]", "[ok]", "[ok]", "[x]", "->", "[!]"]


def test_python_table_has_every_node_symbol_with_the_same_marker(node_table):
    for symbol, marker in node_table.items():
        assert symbol in cli._ASCII_MARKERS, f"no Python marker for {symbol!r}"
        assert cli._ASCII_MARKERS[symbol] == marker, symbol


def test_shared_symbols_keep_the_node_order(node_table):
    shared = [k for k in cli._ASCII_MARKERS if k in node_table]
    assert shared == list(node_table)


def test_python_only_symbols_are_the_known_ones(node_table):
    # ALERT (siren) and CHECK (white check mark) are the only Python-only symbols.
    assert set(cli._ASCII_MARKERS) - set(node_table) == {cli.ALERT, cli.CHECK}


@pytest.mark.parametrize(
    "symbol, marker",
    [(cli.CHECK_MARK, "[ok]"), (cli.CROSS, "[x]"), (cli.ARROW, "->"), (cli.BANG, "[!]")],
)
def test_formerly_dropped_markers_print_their_marker_off_a_terminal(symbol, marker):
    assert cli._icon(symbol, _pipe()) == marker


@pytest.mark.parametrize(
    "symbol", [cli.CHECK_MARK, cli.CROSS, cli.ARROW, cli.BANG]
)
def test_formerly_dropped_markers_keep_the_symbol_on_a_utf8_terminal(symbol):
    assert cli._icon(symbol, _terminal("utf-8")) == symbol


def test_formerly_dropped_markers_fall_back_on_a_cp1252_terminal():
    stream = _terminal("cp1252")
    assert cli._icon(cli.CROSS, stream) == "[x]"
    assert cli._icon(cli.ARROW, stream) == "->"
    assert cli._lead(cli.ARROW, stream) == "-> "


def test_formerly_dropped_markers_follow_no_color(monkeypatch):
    monkeypatch.setenv("NO_COLOR", "1")
    assert cli._lead(cli.CROSS, _terminal("utf-8")) == "[x] "


def test_every_node_symbol_renders_its_marker_on_a_pipe(node_table):
    stream = io.StringIO()
    stream.isatty = lambda: False
    for symbol, marker in node_table.items():
        assert cli._icon(symbol, stream) == marker, symbol


def test_symbol_without_a_marker_is_still_empty():
    # Same as Node's sym(): a symbol with no marker prints nothing off a terminal.
    assert cli._icon("\u2603", _pipe()) == ""
