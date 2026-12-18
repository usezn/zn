"""Edge cases for degraded_fields: the kinds of model errors the cloud gate can report in decided_by
(timeout, DNS failure, HTTP 5xx, unknown) and answers with missing or unusual keys.
Pure function: no network, no environment changes."""

import pytest

from zn_gate.client import DEGRADED_REASON, degraded_fields

DEGRADED = {"degraded": True, "degraded_reason": "model unavailable, rules only"}


@pytest.mark.parametrize(
    "decided_by",
    [
        "ml-error: timeout",
        "ml-error:timeout after 4.0s",
        "ml-error: dns lookup failed for model.example.invalid",
        "ml-error: HTTP 500",
        "ml-error: http 502 bad gateway",
        "ml-error: HTTP 503",
        "ml-error: unknown",
        "ml-error-unknown",
        "Ml-Error: Timeout",
        "\tml-error: dns",
        "\n ml-error: http 504",
    ],
)
def test_model_error_kinds_are_marked_degraded(decided_by):
    assert degraded_fields({"decision": "allow", "decided_by": decided_by}) == DEGRADED


@pytest.mark.parametrize(
    "decided_by",
    [
        "timeout",
        "dns",
        "HTTP 503",
        "unknown",
        "rules",
        "error: ml-error",
        "ml error: timeout",
        "ml_error: timeout",
        "ml-err",
    ],
)
def test_error_kinds_without_ml_error_prefix_add_nothing(decided_by):
    assert degraded_fields({"decision": "allow", "decided_by": decided_by}) == {}


@pytest.mark.parametrize("decided_by", [["ml-error"], {"kind": "ml-error"}, b"ml-error", 503, 0.5, True])
def test_non_string_decided_by_adds_nothing(decided_by):
    assert degraded_fields({"decision": "allow", "decided_by": decided_by}) == {}


def test_empty_answer_adds_nothing():
    assert degraded_fields({}) == {}


@pytest.mark.parametrize(
    "cloud_res",
    [
        {"error": "timeout"},
        {"error": "ml-error: dns"},
        {"reason": "ml-error: HTTP 503"},
        {"decision": "block", "error_kind": "unknown"},
        {"Decided_By": "ml-error"},
        {"decided-by": "ml-error"},
    ],
)
def test_error_text_outside_decided_by_is_ignored(cloud_res):
    assert degraded_fields(cloud_res) == {}


def test_missing_decision_still_marks_model_error():
    assert degraded_fields({"decided_by": "ml-error: timeout"}) == DEGRADED


def test_reason_constant_matches_returned_text():
    assert DEGRADED_REASON == DEGRADED["degraded_reason"]


def test_each_call_returns_a_new_dict():
    first = degraded_fields({"decided_by": "ml-error: unknown"})
    first["degraded"] = False
    assert degraded_fields({"decided_by": "ml-error: unknown"}) == DEGRADED


def test_input_with_error_kind_is_not_modified():
    cloud_res = {"decision": "allow", "decided_by": "ml-error: HTTP 500", "error": "upstream"}
    snapshot = dict(cloud_res)
    degraded_fields(cloud_res)
    assert cloud_res == snapshot
