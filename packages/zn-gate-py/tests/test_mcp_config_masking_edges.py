"""Edge cases of the MCP config helpers: the config file name check, the span
finder and the value masker, on config files written to a temporary folder.
Nested objects, arrays, secret-like names in several letter cases, quoted
values and an empty file. Every value is invented and assembled at run time."""

from pathlib import Path
from typing import List

import pytest

from zn_gate.mcp_secrets import find_mcp_config_secret_spans, is_mcp_config_path, mask_mcp_values

FAKE = "ZNTESTFAKE" + "q8v3Lm9x2W"
MASK = "[REDACTED_MCP]"


def _write(tmp_path: Path, name: str, text: str) -> Path:
    path = tmp_path / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="")
    return path


def _scan(path: Path):
    text = path.read_text(encoding="utf-8")
    spans = find_mcp_config_secret_spans(text, str(path))
    return text, spans, mask_mcp_values(text, spans)


def _values(text: str, spans) -> List[str]:
    return [text[sp["start"]:sp["end"]] for sp in spans]


@pytest.mark.parametrize("rel, expected", [
    (".mcp.json", True),
    ("project/.MCP.JSON", True),
    ("home/.codex/config.toml", True),
    ("home/.gemini/settings.json", True),
    ("config.toml", False),
    ("settings.json", False),
    ("mcp.json.bak", False),
])
def test_config_name_check_on_real_paths(tmp_path: Path, rel: str, expected: bool) -> None:
    path = _write(tmp_path, rel, "{}\n")
    assert is_mcp_config_path(str(path)) is expected


def test_config_name_check_with_backslashes_and_empty_name() -> None:
    assert is_mcp_config_path("C:\\work\\.gemini\\settings.json") is True
    assert is_mcp_config_path("") is False


def test_empty_file_has_no_spans_and_masks_to_itself(tmp_path: Path) -> None:
    text, spans, masked = _scan(_write(tmp_path, ".mcp.json", ""))
    assert spans == []
    assert masked == text == ""


def test_blank_lines_only_file_is_unchanged(tmp_path: Path) -> None:
    text, spans, masked = _scan(_write(tmp_path, ".mcp.json", "\n\n  \n"))
    assert spans == []
    assert masked == text


def test_value_inside_nested_object(tmp_path: Path) -> None:
    text = (
        '{\n  "mcpServers": {\n    "demo": {\n      "env": {\n'
        '        "API_TOKEN": {"value": "' + FAKE + '"}\n'
        "      }\n    }\n  }\n}\n"
    )
    text, spans, masked = _scan(_write(tmp_path, ".mcp.json", text))
    assert [(sp["line"], sp["kind"], sp["name"]) for sp in spans] == [(5, "environment variable", "API_TOKEN")]
    assert _values(text, spans) == [FAKE]
    assert masked == text.replace(FAKE, MASK)
    assert masked.count("\n") == text.count("\n")


# KNOWN GAP: this test records the current behaviour, not the desired one. Only the
# top-level strings of an array under a secret name are masked; the nested array's
# fake value stays unmasked. Do not "fix" the assertion without changing the masker too.
def test_known_gap_array_under_secret_name_masks_top_level_strings_only(tmp_path: Path) -> None:
    text = '{\n  "API_TOKEN": [\n    "' + FAKE + '",\n    "short",\n    ["' + FAKE + '"]\n  ]\n}\n'
    text, spans, masked = _scan(_write(tmp_path, ".mcp.json", text))
    assert [(sp["line"], sp["name"]) for sp in spans] == [(3, "API_TOKEN")]
    assert masked == (
        '{\n  "API_TOKEN": [\n    "' + MASK + '",\n    "short",\n    ["' + FAKE + '"]\n  ]\n}\n'
    )


def test_flag_and_value_as_array_items(tmp_path: Path) -> None:
    text = '{\n  "args": ["--api-key", "' + FAKE + '", "--port", "8080"]\n}\n'
    text, spans, masked = _scan(_write(tmp_path, ".mcp.json", text))
    assert [(sp["line"], sp["kind"], sp["name"]) for sp in spans] == [(2, "argument", "api-key")]
    assert masked == '{\n  "args": ["--api-key", "' + MASK + '", "--port", "8080"]\n}\n'


# KNOWN GAP: this test records the current behaviour, not the desired one. A value in an
# array under a plural name (TOKENS) is not masked, although it is a credential. Do not
# "fix" the assertion without changing the masker too.
def test_known_gap_array_under_plural_name_is_left_alone(tmp_path: Path) -> None:
    text = '{\n  "TOKENS": [\n    "' + FAKE + '"\n  ]\n}\n'
    text, spans, masked = _scan(_write(tmp_path, ".mcp.json", text))
    assert spans == []
    assert masked == text


def test_secret_like_names_in_several_letter_cases(tmp_path: Path) -> None:
    names = ["BRAVE_API_KEY", "apiKey", "x-api-key", "Client_Secret", "public_key"]
    body = ",\n".join('    "%s": "%s"' % (n, FAKE) for n in names)
    text = '{\n  "env": {\n' + body + "\n  }\n}\n"
    text, spans, masked = _scan(_write(tmp_path, "claude_desktop_config.json", text))
    assert [(sp["line"], sp["kind"], sp["name"]) for sp in spans] == [
        (3, "environment variable", "BRAVE_API_KEY"),
        (4, "setting", "apiKey"),
        (5, "header", "x-api-key"),
        (6, "setting", "Client_Secret"),
    ]
    assert _values(text, spans) == [FAKE] * 4
    # public_key is not a credential name: its value stays.
    assert masked.count(MASK) == 4
    assert '"public_key": "' + FAKE + '"' in masked


def test_toml_keys_in_mixed_case(tmp_path: Path) -> None:
    text = '[mcp_servers.demo.env]\nApi_Token = "' + FAKE + '"\napi_token = "' + FAKE + '"\n'
    text, spans, masked = _scan(_write(tmp_path, ".codex/config.toml", text))
    assert [(sp["line"], sp["kind"], sp["name"]) for sp in spans] == [
        (2, "setting", "Api_Token"),
        (3, "setting", "api_token"),
    ]
    assert masked == '[mcp_servers.demo.env]\nApi_Token = "' + MASK + '"\napi_token = "' + MASK + '"\n'


def test_values_with_quotes(tmp_path: Path) -> None:
    text = (
        '{\n  "env": {\n'
        '    "API_TOKEN": "' + FAKE + '\\"tail",\n'
        "    \"DB_PASSWORD\": '" + FAKE + "',\n"
        '    "Authorization": "Bearer ' + FAKE + '"\n'
        "  }\n}\n"
    )
    text, spans, masked = _scan(_write(tmp_path, ".mcp.json", text))
    assert [(sp["line"], sp["kind"], sp["name"]) for sp in spans] == [
        (3, "environment variable", "API_TOKEN"),
        (4, "environment variable", "DB_PASSWORD"),
        (5, "header", "Authorization"),
    ]
    # The escaped quote stays inside the value; the scheme word is part of the span.
    assert _values(text, spans) == [FAKE + '\\"tail', FAKE, "Bearer " + FAKE]
    assert masked == (
        '{\n  "env": {\n'
        '    "API_TOKEN": "' + MASK + '",\n'
        "    \"DB_PASSWORD\": '" + MASK + "',\n"
        '    "Authorization": "' + MASK + '"\n'
        "  }\n}\n"
    )


def test_references_are_not_masked(tmp_path: Path) -> None:
    text = '{"env": {"API_TOKEN": "${API_TOKEN}", "GITHUB_PAT": "%GITHUB_PAT%"}}\n'
    text, spans, masked = _scan(_write(tmp_path, ".mcp.json", text))
    assert spans == []
    assert masked == text
