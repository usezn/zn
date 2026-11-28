"""reach --history measures its time limit on a monotonic clock: a wall clock set back does not stretch it."""

import time

from zn_gate import reach_history


def test_now_ms_does_not_follow_a_wall_clock_set_back(monkeypatch):
    monkeypatch.setattr(time, "time", lambda: 0.0)
    now = reach_history._now_ms()
    assert abs(now - time.monotonic() * 1000) < 5000


def test_elapsed_ms_is_not_negative_when_the_wall_clock_is_set_back(tmp_path, monkeypatch):
    monkeypatch.setattr(time, "time", lambda: 0.0)
    r = reach_history.history(home=str(tmp_path), env={}, max_seconds=5)
    assert 0 <= r["elapsed_ms"] < 5000
