"""
Names zn does not read: a misspelled ZN_ variable or analyze() option is said once in the log with the closest valid
name instead of being dropped in silence (same names, rule and wording as lib/config-keys.js in the npm package).
Anything far from every known name stays tolerated. Nothing here changes a verdict. No network is used.
"""

import logging
import os
import unittest
from unittest import mock

from zn_gate import _env_names, client, rules


class _Records(logging.Handler):
    def __init__(self):
        super().__init__(logging.WARNING)
        self.output = []

    def emit(self, record):
        self.output.append(record.getMessage())


class _capture:
    """The warnings the zn_gate logger gets inside the block, as texts in `.output`."""

    def __enter__(self):
        self.handler = _Records()
        self.logger = logging.getLogger("zn_gate")
        self.logger.addHandler(self.handler)
        return self.handler

    def __exit__(self, *exc):
        self.logger.removeHandler(self.handler)
        return False


class TestEnvNames(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.dict(os.environ, {}, clear=False)
        patcher.start()
        self.addCleanup(patcher.stop)
        for k in [k for k in os.environ if k.startswith("ZN_")]:
            os.environ.pop(k)
        _env_names._reset_for_tests()
        self.addCleanup(_env_names._reset_for_tests)

    def test_closest_matches_near_names_only(self):
        self.assertEqual(_env_names.closest("ZN_LOCALONLY", _env_names.KNOWN_ENV), "ZN_LOCAL_ONLY")
        self.assertEqual(_env_names.closest("zn_strcit", ["ZN_STRICT"]), "ZN_STRICT")
        self.assertIsNone(_env_names.closest("ZN_BANANA_SPLIT", _env_names.KNOWN_ENV))
        self.assertEqual(_env_names.closest("locl_only", _env_names.ANALYZE_OPTIONS), "local_only")

    def test_env_notes_name_the_typo_and_the_value_that_is_not_read(self):
        notes = _env_names.env_notes({
            "ZN_LOCALONLY": "1", "ZN_BLOCK_TRUNCATE": "1", "ZN_STRICT": "1", "ZN_CLOUD": "true",
            "ZN_OTHER_TOOL_SETTING": "x", "PATH": "/bin",
        })
        text = "\n".join(notes)
        self.assertIn("ZN_LOCALONLY is not a variable zn reads, so it has no effect. Did you mean ZN_LOCAL_ONLY?", text)
        self.assertIn("ZN_BLOCK_TRUNCATE is not a variable zn reads, so it has no effect. Did you mean ZN_BLOCK_TRUNCATED?", text)
        self.assertIn('ZN_CLOUD is set to "true", but only ZN_CLOUD=1 turns the optional cloud check on, so it is off.', text)
        self.assertNotIn("ZN_STRICT", text)
        self.assertNotIn("ZN_OTHER_TOOL_SETTING", text)
        self.assertEqual(_env_names.env_notes({"ZN_CLOUD": "1", "ZN_LOCAL_ONLY": "true", "ZN_STRICT": ""}), [])

    def test_a_misspelled_variable_is_logged_once_when_the_flags_are_read(self):
        os.environ["ZN_STRCT"] = "1"
        with _capture() as cm:
            rules.env_flag("ZN_STRICT")
            rules.env_flag("ZN_STRICT")
            client.local_only_env()
        mine = [m for m in cm.output if "ZN_STRCT" in m]
        self.assertEqual(len(mine), 1)
        self.assertIn("Did you mean ZN_STRICT?", mine[0])

    def test_a_correct_environment_logs_nothing(self):
        os.environ["ZN_STRICT"] = "1"
        os.environ["ZN_LOCAL_ONLY"] = "1"
        with _capture() as cm:
            self.assertTrue(rules.env_flag("ZN_STRICT"))
            self.assertTrue(client.local_only_env())
        self.assertEqual(cm.output, [])

    def test_the_typo_does_not_turn_the_flag_on(self):
        # The note is only a note: the misspelled variable still has no effect.
        os.environ["ZN_BLOCK_TRUNCATE"] = "1"
        with _capture() as cm:
            self.assertFalse(rules.env_flag("ZN_BLOCK_TRUNCATED"))
        self.assertEqual(len(cm.output), 1)


class TestAnalyzeOptions(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.dict(os.environ, {}, clear=False)
        patcher.start()
        self.addCleanup(patcher.stop)
        for k in [k for k in os.environ if k.startswith("ZN_")]:
            os.environ.pop(k)
        _env_names._reset_for_tests()
        self.addCleanup(_env_names._reset_for_tests)

    def test_a_misspelled_option_is_named_and_still_ignored(self):
        with _capture() as cm:
            res = client.analyze("hello there", local_onlyy=True, stagee="prod")
        text = "\n".join(cm.output)
        self.assertIn("the option local_onlyy is not one analyze() reads, so it is ignored. Did you mean local_only?", text)
        self.assertIn("the option stagee is not one analyze() reads, so it is ignored. Did you mean stage?", text)
        self.assertEqual(res["mode"], "oss-local")

    def test_a_far_unknown_option_and_known_options_stay_quiet(self):
        with _capture() as cm:
            client.analyze("hello there", colour="blue", retries=3, stage="prod", api_url="https://example.invalid/x")
        self.assertEqual(cm.output, [])


if __name__ == "__main__":
    unittest.main()
