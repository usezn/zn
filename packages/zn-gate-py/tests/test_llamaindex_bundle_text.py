"""Unit tests for _bundle_text in the LlamaIndex integration.

These tests do not need llama_index to be installed: the import of
llama_index is replaced with one that fails.
"""
import importlib

import pytest

from zn_gate.integrations import llamaindex
from zn_gate.integrations.llamaindex import _bundle_text


@pytest.fixture
def failing_import(monkeypatch):
    calls = []

    def fake_import_module(name, *args, **kwargs):
        calls.append(name)
        raise ImportError("No module named " + repr(name))

    monkeypatch.setattr(importlib, "import_module", fake_import_module)
    return calls


@pytest.mark.parametrize("value", ["What is the capital of France?", "", b"plain bytes", b""])
def test_text_and_bytes_come_back_as_same_object(value):
    assert _bundle_text(value) is value


@pytest.mark.parametrize("value", ["some text", b"some bytes"])
def test_text_and_bytes_skip_the_llama_index_import(failing_import, value):
    assert _bundle_text(value) is value
    assert failing_import == []


def test_plain_dict_comes_back_unchanged():
    value = {"query_str": "What is the capital of France?"}
    result = _bundle_text(value)
    assert result is value
    assert result == {"query_str": "What is the capital of France?"}


def test_value_comes_back_unchanged_when_llama_index_cannot_be_imported(failing_import):
    value = {"query_str": "What is the capital of France?"}
    result = _bundle_text(value)
    assert result is value
    assert result == {"query_str": "What is the capital of France?"}
    assert failing_import == ["llama_index.core.schema"]


@pytest.mark.parametrize("value", [None, 42, ["a", "b"], object()])
def test_other_values_come_back_unchanged_when_import_fails(failing_import, value):
    assert _bundle_text(value) is value


def test_module_uses_importlib_for_the_lookup():
    # The failing_import fixture patches importlib.import_module; this checks
    # the integration still reaches it through the importlib module.
    assert llamaindex.importlib is importlib
