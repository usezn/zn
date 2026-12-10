#!/usr/bin/env python3
"""Small tests for the licence expression check of gen-rust-notices.py."""
import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("gen", Path(__file__).resolve().parent / "gen-rust-notices.py")
gen = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gen)

OK = {"MIT", "Apache-2.0", "Apache-2.0 WITH LLVM-exception", "ISC", "BSD-3-Clause"}


class ExprTest(unittest.TestCase):
    def test_single(self):
        self.assertTrue(gen.expr_ok("MIT", OK))
        self.assertFalse(gen.expr_ok("GPL-3.0-only", OK))

    def test_or_needs_one(self):
        self.assertTrue(gen.expr_ok("GPL-2.0-only OR BSD-3-Clause", OK))
        self.assertTrue(gen.expr_ok("MIT/Apache-2.0", OK))

    def test_and_needs_all(self):
        self.assertFalse(gen.expr_ok("MIT AND Unicode-DFS-2016", OK))
        self.assertTrue(gen.expr_ok("(MIT OR Apache-2.0) AND ISC", OK))

    def test_with(self):
        self.assertTrue(gen.expr_ok("Apache-2.0 WITH LLVM-exception OR MIT", OK))

    def test_allowed_ids_reads_deny_toml(self):
        ids = gen.allowed_ids()
        self.assertIn("MIT", ids)
        self.assertIn("Apache-2.0 WITH LLVM-exception", ids)


if __name__ == "__main__":
    unittest.main()
