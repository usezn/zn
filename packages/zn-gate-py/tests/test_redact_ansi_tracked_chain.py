"""The tracked redaction chain keeps its place when a step rewrites only part of what an earlier step wrote. Same rows
and glued-assignment differential as packages/zn-gate/test/redact_ansi_tracked_chain.test.js. Invented values."""

import random
import unittest

from zn_gate import rules
from zn_gate.rules import redact_scan_secrets, redact_secrets

E = "\x1b"
DB = "Xq7Lw2ZpX9vRt4KdHs3Nb8YcTq5Wz1LpMn6Jk0Gf4Ds="
SK = "Ab3dE5fG7hJ9kL2mN4pQ6rS8tU0vW2"
STRIPE = "sk_" + "test_" + "Zy9Xw8Vu7Ts6Rq5Po4Nm3Lk2Ji1H"
ROWS = {
    "db_secret_stripe": ("DB_PASSWORD=" + DB + "secret_key = '" + SK + "'" + E + "[0m " + STRIPE + " end", [DB[:40], SK, STRIPE]),
    "db_secret_stripe_bold": (E + "[1mDB_PASSWORD=" + DB + "secret_key = '" + SK + "' " + STRIPE + " end", [DB[:40], SK, STRIPE]),
}
SURFACES = {
    "redact_secrets": lambda t: redact_secrets(t)[0],
    "redact_scan_secrets": lambda t: redact_scan_secrets(t)[0],
}


def shown(out, values):
    for v in values:
        for i in range(len(v) - 9):
            if v[i:i + 10] in out:
                return v[i:i + 10]
    return None


_RNG = random.Random(31337)
ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"


def fake(n, alphabet=ALNUM):
    return "".join(_RNG.choice(alphabet) for _ in range(n))


PIECES = [
    lambda: ("DB_PASSWORD=", fake(43) + "=", ""),
    lambda: ("secret_key = '", fake(30), "'"),
    lambda: ("api_key=", fake(20), ""),
    lambda: ('"token": "', fake(22), '"'),
    lambda: ("password: ", fake(18), ""),
    lambda: ("", "sk_" + "test_" + fake(26), ""),
    lambda: ("", "ghp_" + fake(36), ""),
    lambda: ("", "AKIA" + fake(16, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"), ""),
    lambda: ("Authorization: Bearer ", fake(40), ""),
    lambda: (" id ", "123-45-" + fake(4, "0123456789"), ""),
    lambda: (" mail ", "dev@example.com", ""),
]
ESCAPES = [E + "[0m", E + "[1m", E + "[31m", E + "[0m ", " " + E + "[0m"]


def glued(n):
    out = []
    for _ in range(n):
        parts = []
        values = []
        for _k in range(2 + _RNG.randrange(4)):
            name, value, close = _RNG.choice(PIECES)()
            parts.append(name + value + close)
            if len(value) >= 12:
                values.append(value)
        parts.insert(_RNG.randrange(len(parts) + 1), _RNG.choice(ESCAPES))
        out.append(("".join(parts) + " end", values))
    return out


class TrackedChain(unittest.TestCase):
    def test_rows(self):
        for name, (text, values) in ROWS.items():
            for surface, f in SURFACES.items():
                base = rules._without_escape_views(lambda f=f, text=text: f(text))
                out = f(text)
                self.assertIsNone(shown(out, [v for v in values if shown(base, [v]) is None]), "%s/%s: %r" % (name, surface, out))
                self.assertTrue(out.endswith(" end"), "%s/%s: %r" % (name, surface, out))

    def test_differential_on_glued_assignments(self):
        texts = glued(1500)
        for surface, f in SURFACES.items():
            bad = []
            for text, values in texts:
                base = rules._without_escape_views(lambda f=f, text=text: f(text))
                out = f(text)
                for v in values:
                    if shown(base, [v]) is None and shown(out, [v]) is not None:
                        bad.append("%r -> %s" % (text, v))
            self.assertEqual(bad[:5], [], "%s: %d values masked before and shown now" % (surface, len(bad)))


if __name__ == "__main__":
    unittest.main()
