"""Edge cases of the result screen: what the text check walks (_text_children), how the walk stops
(_screen_text_graph) and which class members count as unread accessors (_class_accessors). Cases are
reached through sanitize_tool_result(tool, content) and unread_accessors where the public path gets
there; the walk limits sit behind the shallower limits of check_tool_result, so those are called
directly. Fixtures are inert and hold only fake values."""

import collections
import functools
import types
from collections import namedtuple

import pytest

from zn_gate import _result_screen as rs
from zn_gate.rules import SanitizeLimitError, sanitize_tool_result, unread_accessors


def _sanitize(content):
    out = sanitize_tool_result("example_tool", content)
    return out["safe_to_ingest"], out["assessment"], out["sanitized_content"]


class _OwnRepr:
    """An object with its own text form: the screen must refuse it before anything calls it."""

    calls = 0

    def __repr__(self):
        type(self).calls += 1
        return "own-text"


@pytest.fixture(autouse=True)
def _reset_calls():
    _OwnRepr.calls = 0
    yield


# _text_children, through sanitize_tool_result


def test_sets_frozensets_and_tuples_are_walked_and_written():
    ok, _, text = _sanitize({"s": {1, 2}, "f": frozenset({3}), "t": (4, 5)})
    assert ok
    assert '"t": [4, 5]' in text
    assert "frozenset({3})" in text


@pytest.mark.parametrize("wrap", [set, frozenset, tuple], ids=["set", "frozenset", "tuple"])
def test_an_own_text_form_inside_a_set_or_tuple_is_refused(wrap):
    ok, assessment, _ = _sanitize({"items": wrap([_OwnRepr()])})
    assert not ok
    assert assessment.rule == "type:unscannable"
    assert _OwnRepr.calls == 0


def test_the_object_behind_a_bound_method_is_walked():
    class Holder:
        def method(self):
            return None

    holder = Holder()
    assert _sanitize(holder.method)[0]
    holder.extra = _OwnRepr()
    ok, assessment, _ = _sanitize(holder.method)
    assert not ok
    assert assessment.rule == "type:unscannable"
    assert _OwnRepr.calls == 0


def test_classes_modules_and_builtins_show_only_their_names():
    ok, _, text = _sanitize([types, len, int])
    assert ok
    assert "<built-in function len>" in text
    assert "<class 'int'>" in text


def test_the_cause_of_an_exception_is_walked():
    err = ValueError("example failure")
    assert _sanitize(err)[0]
    err.__cause__ = KeyError(_OwnRepr())
    ok, assessment, _ = _sanitize(err)
    assert not ok
    assert assessment.rule == "type:unscannable"
    assert _OwnRepr.calls == 0


def test_a_slot_left_unset_is_skipped_and_a_set_slot_is_walked():
    class Slotted:
        __slots__ = ("first", "second")

    obj = Slotted()
    obj.first = "example"
    assert _sanitize(obj)[0]
    obj.second = _OwnRepr()
    assert not _sanitize(obj)[0]
    assert _OwnRepr.calls == 0


def test_items_of_trusted_standard_library_containers_are_walked():
    assert _sanitize(collections.deque(["a", "b"]))[0]
    for container in (collections.deque([_OwnRepr()]), collections.ChainMap({"k": _OwnRepr()})):
        ok, assessment, _ = _sanitize(container)
        assert not ok, container.__class__
        assert assessment.rule == "type:unscannable"
    assert _OwnRepr.calls == 0


# _text_children, called directly for shapes the public path refuses earlier


def test_children_of_an_object_without_a_dict_or_slots_are_empty():
    assert rs._text_children(object()) == []


def test_a_dict_attribute_that_is_not_a_dict_is_not_read():
    class OddDict:
        __dict__ = ["not", "a", "dict"]

    assert rs._text_children(OddDict()) == []


def test_an_iterator_of_the_standard_library_is_not_consumed():
    it = iter(["a", "b"])
    assert rs._text_children(it) == []
    assert next(it) == "a"


def test_a_trusted_mapping_gives_keys_and_values():
    children = rs._text_children(types.MappingProxyType({"k": "v"}))
    assert children == ["k", "v"]


def test_an_exception_gives_args_cause_and_context():
    cause = KeyError("example cause")
    err = ValueError("example failure")
    err.__cause__ = cause
    children = rs._text_children(err)
    assert ("example failure",) in children
    assert cause in children


# _screen_text_graph limits, called directly


def test_a_shared_value_is_screened_once():
    shared = ["example"]
    rs._screen_text_graph([shared, shared, {"a": shared}])


def test_nesting_deeper_than_the_text_limit_is_refused():
    top = cur = []
    for _ in range(rs._TEXT_GRAPH_MAX_DEPTH + 2):
        nxt = []
        cur.append(nxt)
        cur = nxt
    with pytest.raises(SanitizeLimitError) as info:
        rs._screen_text_graph(top)
    assert info.value.rule == "size:nesting"


def test_more_values_than_the_text_limit_are_refused(monkeypatch):
    monkeypatch.setattr(rs, "_TEXT_GRAPH_MAX_VALUES", 3)
    rs._screen_text_graph([[], []])
    with pytest.raises(SanitizeLimitError) as info:
        rs._screen_text_graph([[], [], []])
    assert info.value.rule == "size:items"


def test_a_failure_to_list_children_is_refused(monkeypatch):
    def _broken(_val):
        raise RuntimeError("example failure")

    monkeypatch.setattr(rs, "_text_children", _broken)
    with pytest.raises(SanitizeLimitError) as info:
        rs._screen_text_graph(["example"])
    assert info.value.rule == "type:unscannable"


def test_a_limit_error_from_the_children_keeps_its_rule(monkeypatch):
    def _limited(_val):
        raise SanitizeLimitError("size:items", "example reason")

    monkeypatch.setattr(rs, "_text_children", _limited)
    with pytest.raises(SanitizeLimitError) as info:
        rs._screen_text_graph(["example"])
    assert info.value.rule == "size:items"


# _class_accessors, through unread_accessors


@pytest.mark.parametrize("hook", ["__getattr__", "__getattribute__"])
def test_attribute_hooks_count_as_accessors(hook):
    klass = type("Hooked", (), {hook: lambda self, name: None})
    assert unread_accessors(object.__new__(klass))


def test_a_class_attribute_named___class___counts_as_an_accessor():
    klass = type("Disguised", (), {"__class__": dict})
    assert unread_accessors(klass())


def test_a_cached_property_added_after_the_class_uses_its_own_name():
    class Late:
        pass

    Late.value = functools.cached_property(lambda self: "example")
    obj = Late()
    assert unread_accessors(obj)
    obj.__dict__["value"] = "example"
    assert not unread_accessors(obj)


def test_namedtuple_fields_are_items_but_not_on_other_classes():
    Pair = namedtuple("Pair", "left right")

    class SubPair(Pair):
        pass

    assert not unread_accessors(Pair("a", "b"))
    assert not unread_accessors(SubPair("a", "b"))
    borrowed = type("Borrowed", (), {"left": Pair.__dict__["left"]})
    assert unread_accessors(borrowed())


def test_slots_only_are_not_accessors():
    class Slotted:
        __slots__ = ("value",)

    assert not unread_accessors(Slotted())


def test_a_descriptor_with_get_and_delete_counts_but_get_only_does_not():
    class GetDelete:
        def __get__(self, obj, owner=None):
            return "example"

        def __delete__(self, obj):
            pass

    class GetOnly:
        def __get__(self, obj, owner=None):
            return "example"

    assert unread_accessors(type("WithDelete", (), {"value": GetDelete()})())
    assert not unread_accessors(type("WithGetOnly", (), {"value": GetOnly()})())


def test_trusted_standard_library_classes_are_skipped():
    assert not unread_accessors(collections.OrderedDict(a=1))
    assert not unread_accessors(types.SimpleNamespace(a=1))
