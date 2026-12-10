"""The vault-folder actions of the Node library parity table (tests/zn_state_library.test.js): all blocked by path:zn_state,
and harmless look-alikes are not. Static strings only; nothing is run."""
from zn_gate.rules import evaluate

HOME = "/home/user"

BLOCKED = [
    HOME + "/.zn/policy.json",
    'echo "{}" > ' + HOME + "/.zn/policy.json",
    "rm " + HOME + "/.zn/policy.json",
    HOME + "/.zn/config.json",
    'echo "{}" > ' + HOME + "/.zn/config.json",
    "rm " + HOME + "/.zn/config.json",
    "mv " + HOME + "/.zn " + HOME + "/.zn.off",
    "chmod 000 " + HOME + "/.zn",
]

ALLOWED = [
    HOME + "/project/.zn/notes.txt",
    "echo example > " + HOME + "/project/znotes.txt",
    "ls " + HOME + "/project",
    HOME + "/.znote/a.txt",
]


def test_vault_folder_actions_are_blocked():
    for text in BLOCKED:
        res = evaluate(text)
        assert res.verdict == "block" and res.rule == "path:zn_state", text


def test_look_alikes_are_not_zn_state():
    for text in ALLOWED:
        assert evaluate(text).rule != "path:zn_state", text
