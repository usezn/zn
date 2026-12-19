"""The signing tests give openssl 30 s (a busy runner can take more than 1 s to make an ML-DSA-65 key),
while the package itself keeps its 1 s limit."""
import ast
from pathlib import Path

from zn_gate import evidence_checkpoints as ck


def test_tests_allow_openssl_more_time():
    assert ck.OPENSSL_TIMEOUT_S == 30.0


def test_package_keeps_its_one_second_limit():
    src = Path(ck.__file__).read_text(encoding="utf-8")
    values = [
        n.value.value
        for n in ast.walk(ast.parse(src))
        if isinstance(n, ast.Assign) and any(getattr(t, "id", None) == "OPENSSL_TIMEOUT_S" for t in n.targets)
    ]
    assert values == [1.0]
