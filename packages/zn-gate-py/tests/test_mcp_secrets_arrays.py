"""Masking of values in arrays under a secret-named key, and of secret names in
the plural. Every value is invented and assembled at run time. The same cases
are in packages/zn-gate/test/mcp_secrets_arrays.test.js."""

import pytest

from zn_gate.mcp_secrets import find_mcp_config_secret_spans, find_mcp_config_secrets, mask_mcp_values

MASK = "[REDACTED_MCP]"


def v(n: int) -> str:
    return "ZNTESTFAKE" + "q8v3Lm9x2W" + str(n)


def mask(text: str, file: str = "") -> str:
    return mask_mcp_values(text, find_mcp_config_secret_spans(text, file))


def assert_masked(text: str, values) -> str:
    out = mask(text)
    for x in values:
        assert x not in out, "still present: %s in %s" % (x, out)
    assert MASK in out
    return out


def test_every_string_of_an_array_on_one_line_is_masked() -> None:
    out = assert_masked('{"API_TOKEN": ["%s", "%s", "%s"]}' % (v(1), v(2), v(3)), [v(1), v(2), v(3)])
    assert out == '{"API_TOKEN": ["%s", "%s", "%s"]}' % (MASK, MASK, MASK)


def test_arrays_inside_arrays_under_a_secret_key_are_masked() -> None:
    assert_masked('{"API_TOKEN": [["%s"], ["%s", ["%s"]]]}' % (v(1), v(2), v(3)), [v(1), v(2), v(3)])
    text = "\n".join(['{"API_TOKEN": [', '  ["%s"],' % v(1), "  [", '    "%s"' % v(2), "  ]", "]}"])
    assert_masked(text, [v(1), v(2)])


def test_objects_inside_an_array_under_a_secret_key_are_masked_under_value_like_keys() -> None:
    assert_masked('{"API_TOKEN": [{"label": "one", "value": "%s"}, {"value": "%s"}]}' % (v(1), v(2)), [v(1), v(2)])
    text = "\n".join(['{"API_TOKEN": [', '  {"name": "one", "value": "%s"},' % v(1),
                      '  {"name": "two", "default": "%s"}' % v(2), "]}"])
    assert_masked(text, [v(1), v(2)])


def test_an_array_of_arrays_of_objects_is_masked() -> None:
    assert_masked('{"API_TOKEN": [[{"value": "%s"}]]}' % v(1), [v(1)])


@pytest.mark.parametrize("name", ["TOKENS", "API_KEYS", "apiKeys", "client_secrets", "PASSWORDS", "secrets", "access_tokens", "credentials"])
def test_plural_secret_names_are_secret_names(name: str) -> None:
    assert len(find_mcp_config_secrets('{"%s": "%s"}' % (name, v(1)))) == 1
    assert_masked('{"%s": ["%s", "%s"]}' % (name, v(1), v(2)), [v(1), v(2)])
    assert_masked('{"%s": [["%s"]]}' % (name, v(1)), [v(1)])


def test_plural_names_in_toml_are_masked() -> None:
    assert_masked('TOKENS = ["%s", "%s"]' % (v(1), v(2)), [v(1), v(2)])
    assert_masked('api_keys = [\n  "%s",\n  "%s",\n]' % (v(1), v(2)), [v(1), v(2)])


def test_the_array_ends_where_the_brackets_end() -> None:
    out = mask('{"TOKENS": ["%s"], "names": ["%s"], "other": "%s"}' % (v(1), v(2), v(3)))
    assert v(1) not in out
    assert v(2) in out
    assert v(3) in out


@pytest.mark.parametrize("name", ["tokenizer", "keys_count", "max_tokens", "total_tokens", "prompt_tokens", "ssh_keys",
                                  "public_keys", "sort_keys", "primary_keys", "keys", "hotkeys_enabled"])
def test_names_that_are_not_credentials_stay_as_they_were(name: str) -> None:
    for text in ('{"%s": "%s"}' % (name, v(1)), '{"%s": ["%s", ["%s"]]}' % (name, v(1), v(2))):
        assert mask(text) == text
        assert find_mcp_config_secrets(text) == []


def test_the_report_of_a_plural_name_and_of_an_array_keeps_its_shape() -> None:
    text = '{"API_KEYS": ["%s", "%s"]}' % (v(1), v(2))
    assert find_mcp_config_secrets(text) == [{"line": 1, "kind": "environment variable", "name": "API_KEYS"}]
