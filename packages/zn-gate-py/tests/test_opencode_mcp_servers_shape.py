"""OpenCode 2.x keeps MCP servers under "mcp.servers" (1.x: directly under "mcp"). The scan for credentials
written in plain text must find them in both shapes. The value is invented and built at run time."""

import json
import unittest

from zn_gate import mcp_secrets as mcp

FAKE = "ZNTESTFAKE" + "q8v3Lm9x2W"
SERVER = {"type": "local", "command": ["npx", "-y", "pkg@1.2.3"], "environment": {"BRAVE_API_KEY": FAKE}}


class TestOpenCodeServersShape(unittest.TestCase):
    def _names(self, config):
        text = json.dumps(config, indent=2)
        return [(f["kind"], f["name"]) for f in mcp.find_mcp_config_secrets(text, "opencode.json")]

    def test_both_shapes_give_the_same_finding(self):
        v1 = self._names({"mcp": {"search": SERVER}})
        v2 = self._names({"mcp": {"servers": {"search": SERVER}}})
        self.assertTrue(v1)
        self.assertEqual(v1, v2)

    def test_jsonc_file_name_counts_in_both_shapes(self):
        text = '{\n  // my servers\n  "mcp": { "servers": { "s": ' + json.dumps(SERVER) + ' } }\n}\n'
        found = mcp.find_mcp_config_secrets(text, "opencode.jsonc")
        self.assertEqual([f["name"] for f in found], ["BRAVE_API_KEY"])

    def test_no_value_in_the_result(self):
        for f in mcp.find_mcp_config_secrets(json.dumps({"mcp": {"servers": {"s": SERVER}}}), "opencode.json"):
            self.assertNotIn(FAKE, json.dumps(f))
            self.assertNotIn("q8v3Lm9x2W", mcp.mcp_sample(f["kind"], f["name"]))


if __name__ == "__main__":
    unittest.main()
