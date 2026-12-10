"""A delete whose path comes from a for-loop variable over a literal list is checked once for each word of the list.
Mirrors packages/zn-gate/test/destructive_loop_variables.test.js. Only example paths; nothing is run."""

from zn_gate.destructive import check_command


def verdict(cmd):
    return check_command(cmd).verdict


BLOCK = [
    'for d in /etc other; do rm -rf "$d"; done',
    'for d in /etc other; do rm -rf $d; done',
    'for d in /etc other; do rm -rf ${d}; done',
    'for d in other /etc; do rm -rf "${d}"; done',
    'for d in /etc; do rm -r -f $d; done',
    'for d in /etc other\ndo\n  rm -rf "$d"\ndone',
    'for d in /etc other; do echo $d; rm -rf "$d"; done',
    'for d in /etc other; do rm -rf -- "$d"; done',
    'for d in "/etc" other; do rm -rf "$d"; done',
    'for d in /etc other; do rm -rf "$d/"; done',
    'for d in /etc; do rm -rf "$d"/*; done',
    'for d in /etc; do (rm -rf "$d"); done',
    'for d in /etc; do sh -c "rm -rf $d"; done',
    'for d in ~ x; do rm -rf "$d"; done',
    'for d in etc usr; do rm -rf /$d; done',
    'for d in /etc other; do rm -rf "$d"; done; echo done',
    'for a in x y; do for b in /etc z; do rm -rf $b; done; done',
    'for a in x y; do for b in /etc z; do rm -rf "$a" "$b"; done; done',
    'for d in /etc other; do if true; then rm -rf "$d"; fi; done',
    'for d in x /etc; do while true; do rm -rf "$d"; done; done',
    'for d in /etc $(ls); do rm -rf "$d"; done',
    'for d in x; do for d in /etc; do rm -rf "$d"; done; done',
    'select d in /etc other; do rm -rf "$d"; done',
]

ALLOW = [
    'for d in a b; do rm -rf $d; done',
    'for d in other more; do rm -rf "$d"; done',
    'for d in /tmp/zn-example/a /tmp/zn-example/b; do rm -rf "$d"; done',
    'for d in /etc other; do echo "$d"; done',
    'for d in /etc other; do rm -rf "${d}x"; done',
    'for d in /etc other; do rm -rf "x$d"; done',
    'for d in /etc other; do rm -rf "$dd"; done',
    'for d in $(ls); do rm -rf "$d"; done',
    'for d in /home/*; do rm -rf "$d"; done',
    'for d in a b; do for e in c d; do rm -rf "$d/$e"; done; done',
    'for d in a b; do rm -rf build/$d; done',
]


def test_protected_folder_in_literal_loop_list_is_blocked():
    for c in BLOCK:
        assert verdict(c) == "block", repr(c)


def test_harmless_loops_and_look_alikes_stay_allowed():
    for c in ALLOW:
        assert verdict(c) == "allow", repr(c)


def test_long_literal_list_is_refused_not_guessed_at():
    names = " ".join(f"/tmp/zn-example/d{i}" for i in range(40))
    assert verdict(f'for d in {names}; do rm -rf "$d"; done') == "block"
    assert verdict(f'for d in {names} /etc; do rm -rf "$d"; done') == "block"
