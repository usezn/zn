"""Masking a tool result that is not a string: objects, dataclasses, paths and odd containers.

_jsonlike turns such a value into plain JSON-like data so that a secret inside it can be
masked; a result whose secret cannot be masked is blocked with the rule secret:unmaskable.
Fictitious values only (the documented AWS example key).
"""

import dataclasses
import importlib
import pathlib
from collections.abc import Mapping
from typing import Any, Dict, Iterator

import pytest

from zn_gate import GuardBlockError, guard

guard_module: Any = importlib.import_module("zn_gate.guard")
KEY = "AKIA" + "IOSFODNN7EXAMPLE"
MASK = "[REDACTED_AWS_KEY]"


@dataclasses.dataclass
class Account:
    name: str
    token: str


class PlainObject:
    def __init__(self) -> None:
        self.name = "report"
        self.token = KEY


class SlotsObject:
    __slots__ = ("name", "token")

    def __init__(self) -> None:
        self.name = "report"
        self.token = KEY


class FakeModel:
    """Looks like a pydantic model: model_dump(mode="json") gives its fields."""

    def __init__(self) -> None:
        self.hidden = "not dumped"

    def model_dump(self, mode: str = "python") -> Dict[str, Any]:
        return {"name": "report", "token": KEY, "mode": mode}


class BrokenModel:
    """model_dump fails: the attributes of the object are used instead."""

    def __init__(self) -> None:
        self.token = KEY

    def model_dump(self, mode: str = "python") -> Dict[str, Any]:
        raise RuntimeError("cannot dump")


class ReadOnlyMapping(Mapping):  # type: ignore[type-arg]
    """A Mapping that is not a dict: the masker cannot rebuild it."""

    def __init__(self, data: Dict[str, Any]) -> None:
        self._data = data

    def __getitem__(self, key: str) -> Any:
        return self._data[key]

    def __iter__(self) -> Iterator[str]:
        return iter(self._data)

    def __len__(self) -> int:
        return len(self._data)


def _shown(value: Any) -> str:
    """Every string the value holds, through containers and the attributes of objects."""
    if isinstance(value, (str, bytes, int, float, bool, type(None))):
        return repr(value)
    if isinstance(value, dict):
        return " ".join(_shown(k) + " " + _shown(v) for k, v in value.items())
    if isinstance(value, (list, tuple, set, frozenset)):
        return " ".join(_shown(v) for v in value)
    names = list(getattr(value, "__dict__", {}))
    names += [n for klass in type(value).__mro__ for n in getattr(klass, "__slots__", ())]
    return " ".join(n + " " + _shown(getattr(value, n)) for n in names)


# _jsonlike: what each kind of value becomes

def test_scalars_pass_through_unchanged():
    for value in (None, True, 7, 1.5, "text"):
        assert guard_module._jsonlike(value) == value


def test_bytes_become_text_and_bad_bytes_are_replaced():
    assert guard_module._jsonlike(KEY.encode()) == KEY
    assert guard_module._jsonlike(bytearray(b"a\xffb")) == "a\ufffdb"


def test_mapping_keys_that_are_not_strings_become_text():
    assert guard_module._jsonlike({1: "a", (KEY,): "b"}) == {"1": "a", "['" + KEY + "']": "b"}


def test_a_mapping_that_is_not_a_dict_becomes_a_dict():
    assert guard_module._jsonlike(ReadOnlyMapping({"k": KEY})) == {"k": KEY}


def test_sequences_sets_and_views_become_lists():
    source = {"k": KEY}
    assert guard_module._jsonlike((KEY, 1)) == [KEY, 1]
    assert guard_module._jsonlike({KEY}) == [KEY]
    assert guard_module._jsonlike(frozenset({KEY})) == [KEY]
    assert guard_module._jsonlike(source.values()) == [KEY]
    assert guard_module._jsonlike(source.keys()) == ["k"]
    assert guard_module._jsonlike(source.items()) == [["k", KEY]]


def test_a_model_becomes_the_dict_of_its_json_dump():
    assert guard_module._jsonlike(FakeModel()) == {"name": "report", "token": KEY, "mode": "json"}


def test_a_model_whose_dump_fails_falls_back_to_its_attributes():
    assert guard_module._jsonlike(BrokenModel()) == {"token": KEY}


def test_a_dataclass_becomes_the_dict_of_its_fields():
    assert guard_module._jsonlike(Account("a", KEY)) == {"name": "a", "token": KEY}
    assert guard_module._jsonlike([Account("a", KEY)]) == [{"name": "a", "token": KEY}]


def test_objects_with_dict_or_slots_become_dicts_of_their_attributes():
    assert guard_module._jsonlike(PlainObject()) == {"name": "report", "token": KEY}
    assert guard_module._jsonlike(SlotsObject()) == {"name": "report", "token": KEY}


def test_an_object_with_no_attributes_becomes_its_text():
    assert guard_module._jsonlike(object()).startswith("<object object at ")


def test_nesting_past_fifty_levels_raises_the_unmaskable_rule():
    value: Any = KEY
    for _ in range(60):
        value = [value]
    with pytest.raises(guard_module._Unscannable) as ctx:
        guard_module._jsonlike(value)
    assert ctx.value.rule == "secret:unmaskable"


def test_an_object_that_reaches_a_cycle_through_its_members_raises_the_unmaskable_rule():
    class Holder:
        def __init__(self) -> None:
            self.token = KEY
            self.callback = lambda: None  # its function object leads to the module globals

    with pytest.raises(guard_module._Unscannable) as ctx:
        guard_module._jsonlike(Holder())
    assert ctx.value.rule == "secret:unmaskable"


# _mask_value: the values that need _jsonlike, and the ones that cannot be masked

def test_a_path_with_a_secret_is_masked_through_the_json_like_form(monkeypatch):
    seen = []
    real = guard_module._jsonlike
    monkeypatch.setattr(guard_module, "_jsonlike", lambda data, depth=0: seen.append(data) or real(data, depth))
    original = pathlib.PurePosixPath("/srv/" + KEY)
    masked, blocked = guard_module._mask_value(original)
    assert blocked is None
    assert seen and seen[0] is original
    assert isinstance(masked, dict)
    assert KEY not in _shown(masked)
    assert MASK in repr(masked)
    assert str(original) == "/srv/" + KEY


def test_a_dict_with_a_tuple_key_holding_a_secret_is_masked():
    original = {(KEY, 1): "value"}
    masked, blocked = guard_module._mask_value(original)
    assert blocked is None
    assert masked == {"['" + MASK + "', 1]": "value"}
    assert list(original) == [(KEY, 1)]


@pytest.mark.parametrize("make", [
    lambda: Account("a", KEY),
    PlainObject,
    SlotsObject,
    lambda: [Account("a", KEY)],
    lambda: {"inner": PlainObject()},
    lambda: (KEY, 1),
    lambda: {KEY},
    lambda: {"k": [KEY.encode()]},
])
def test_a_secret_in_a_non_string_result_is_masked_and_the_original_is_not_changed(make):
    original = make()
    before = _shown(original)
    masked, blocked = guard_module._mask_value(original)
    assert blocked is None
    assert KEY not in _shown(masked)
    assert MASK in _shown(masked)
    assert masked is not original
    assert _shown(original) == before
    assert KEY in before


def test_a_masked_dataclass_keeps_its_type_and_other_fields():
    masked, blocked = guard_module._mask_value(Account("alice", KEY))
    assert blocked is None
    assert masked == Account("alice", MASK)


def test_a_result_without_a_secret_comes_back_as_it_is():
    value = Account("alice", "plain")
    masked, blocked = guard_module._mask_value(value)
    assert blocked is None
    assert masked is value


def test_a_mapping_that_cannot_be_rebuilt_is_blocked_as_unmaskable():
    original = ReadOnlyMapping({"k": KEY})
    value, blocked = guard_module._mask_value(original)
    assert value is original
    assert blocked is not None
    assert blocked.verdict == "block"
    assert blocked.rule == "secret:unmaskable"
    assert blocked.confidence == 1.0
    assert blocked.reason == "The result holds a secret that could not be masked"


def test_a_one_shot_iterator_with_a_secret_is_blocked_as_unmaskable():
    value, blocked = guard_module._mask_value(x for x in [KEY])
    assert blocked is not None
    assert blocked.rule == "secret:unmaskable"


def test_a_secret_that_survives_the_second_mask_is_blocked_as_unmaskable(monkeypatch):
    # The scan still finds a secret in the masked JSON-like form: the result must not pass.
    monkeypatch.setattr(guard_module, "_has_secret", lambda data: True)
    original = pathlib.PurePosixPath("/srv/" + KEY)
    value, blocked = guard_module._mask_value(original)
    assert value is original
    assert blocked is not None
    assert blocked.rule == "secret:unmaskable"


def test_a_value_that_cannot_be_turned_into_json_like_data_is_blocked_as_unmaskable(monkeypatch):
    def refuse(data: Any, depth: int = 0) -> Any:
        raise guard_module._Unscannable("secret:unmaskable", "too deep")

    monkeypatch.setattr(guard_module, "_jsonlike", refuse)
    original = pathlib.PurePosixPath("/srv/" + KEY)
    value, blocked = guard_module._mask_value(original)
    assert value is original
    assert blocked is not None
    assert blocked.rule == "secret:unmaskable"


# the guard decorator end to end

def test_the_decorator_passes_on_the_masked_object_and_leaves_the_original():
    account = Account("alice", KEY)

    @guard(mask_secrets=True)
    def tool() -> Account:
        return account

    result = tool()
    assert result == Account("alice", MASK)
    assert account.token == KEY


def test_the_decorator_passes_on_a_masked_json_like_form_of_a_path():
    @guard(mask_secrets=True)
    def tool() -> Any:
        return pathlib.PurePosixPath("/srv/" + KEY)

    result = tool()
    assert KEY not in repr(result)
    assert MASK in repr(result)


def test_the_decorator_blocks_an_unmaskable_result():
    @guard(mask_secrets=True)
    def tool() -> Any:
        return ReadOnlyMapping({"k": KEY})

    with pytest.raises(GuardBlockError) as ctx:
        tool()
    assert ctx.value.assessment.rule == "secret:unmaskable"
    assert KEY not in str(ctx.value)
