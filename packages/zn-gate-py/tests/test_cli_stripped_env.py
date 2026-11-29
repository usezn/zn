"""The CLI in a stripped environment: no variables at all, HOME unset, HOME naming a folder that does not exist, a file,
or a read-only folder, and no controlling terminal. Each run exits with a documented code and never prints a traceback.
Fake values only; every run happens in a throwaway folder."""

import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SRC = str(Path(__file__).resolve().parents[1] / "src")


def _run(env, *argv, cwd):
    kwargs = {}
    if os.name == "posix":
        kwargs["start_new_session"] = True  # no controlling terminal
    return subprocess.run(
        [sys.executable, "-m", "zn_gate", *argv],
        env=env, cwd=cwd, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=120, **kwargs,
    )


class TestStrippedEnvironment(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._cleanup)
        self.root = Path(os.path.realpath(self.tmp.name))
        self.work = self.root / "work"
        self.work.mkdir()

    def _cleanup(self):
        ro = self.root / "readonly"
        if ro.exists():
            ro.chmod(stat.S_IRWXU)
        self.tmp.cleanup()

    def _envs(self):
        base = {"PYTHONPATH": SRC, "PATH": os.path.dirname(sys.executable)}
        file_home = self.root / "home-is-a-file"
        file_home.write_text("x", encoding="utf-8")
        envs = {
            "no variables": dict(base),
            "HOME unset": dict(base),
            "HOME missing": dict(base, HOME=str(self.root / "missing" / "deeper")),
            "HOME is a file": dict(base, HOME=str(file_home)),
        }
        if os.name == "posix" and os.geteuid() != 0:
            ro = self.root / "readonly"
            ro.mkdir()
            ro.chmod(0o555)
            envs["HOME read-only"] = dict(base, HOME=str(ro))
        return envs

    def test_commands_exit_with_documented_codes_and_no_traceback(self):
        for label, env in self._envs().items():
            with self.subTest(label):
                res = _run(env, "analyze", "ls -la", cwd=self.work)
                self.assertEqual(res.returncode, 0, res.stderr)
                self.assertEqual(json.loads(res.stdout)["verdict"], "allow")
                self.assertNotIn("Traceback", res.stderr)
                res = _run(env, "analyze", "rm -rf /", cwd=self.work)
                self.assertNotIn("Traceback", res.stderr)
                self.assertIn(res.returncode, (0, 1), res.stderr)
                res = _run(env, "scan", str(self.work), cwd=self.work)
                self.assertIn(res.returncode, (0, 1, 3), res.stderr)
                self.assertNotIn("Traceback", res.stderr)
                res = _run(env, "status", cwd=self.work)
                self.assertEqual(res.returncode, 0, res.stderr)
                self.assertNotIn("Traceback", res.stderr)
                res = _run(env, "vault", "status", cwd=self.work)
                self.assertEqual(res.returncode, 2)
                self.assertNotIn("Traceback", res.stderr)
                self.assertTrue(res.stderr.startswith("zn-gate vault is in the npm package"), res.stderr)

    def test_nothing_is_written_outside_the_work_folder(self):
        env = self._envs()["HOME missing"]
        _run(env, "analyze", "ls -la", cwd=self.work)
        _run(env, "scan", str(self.work), cwd=self.work)
        self.assertFalse((self.root / "missing").exists(), "a run must not create the HOME it was given")


if __name__ == "__main__":
    unittest.main()
