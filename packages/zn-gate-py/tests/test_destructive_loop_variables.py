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


# The distinct words one loop list may hold (one less than the values a loop variable may hold: it may also keep the
# value it had before the loop). Written out so the same file runs on older trees as a control.
LOOP_WORDS_MAX = 255


def words(n, p="w"):
    return " ".join(f"{p}{i}" for i in range(n))


def paths(n):
    return " ".join(f"/tmp/zn-example/d{i}" for i in range(n))


def test_the_loop_caps_are_the_ones_these_tests_are_written_for():
    from zn_gate import destructive

    assert getattr(destructive, "_MAX_LOOP_ALTERNATIVES", None) == LOOP_WORDS_MAX + 1
    assert getattr(destructive, "_MAX_LOOP_READINGS", None) == 256


def test_long_list_of_harmless_words_with_harmless_body_is_allowed_up_to_the_cap():
    for n in (15, 16, 17, 40, 100, LOOP_WORDS_MAX):
        for body in ('echo "$d"', 'rm -rf "build/$d"', 'cat "$d" | wc -l', 'rm -rf "$d"'):
            c = f"for d in {words(n)}; do {body}; done"
            assert verdict(c) == "allow", f"{n} words: {body}"
        assert verdict(f'for d in {paths(n)}; do rm -rf "$d"; done') == "allow", f"{n} example paths"
    # Repeated words count once.
    rep = " ".join("w" + str(i % 10) for i in range(600))
    assert verdict(f'for d in {rep}; do echo "$d"; done') == "allow"


def test_two_nested_loops_of_harmless_words_are_allowed_up_to_the_readings_cap():
    for n in (8, 15):
        for body in ('echo "$a/$b"', 'rm -rf "build/$a/$b"', 'echo "$a"; echo "$b"'):
            c = f"for a in {words(n, 'a')}; do for b in {words(n, 'b')}; do {body}; done; done"
            assert verdict(c) == "allow", f"{n}x{n}: {body}"
    # Each variable in a command of its own never combines: 40 x 40 stays allowed.
    c = f'for a in {words(40, "a")}; do for b in {words(40, "b")}; do echo "$a"; echo "$b"; done; done'
    assert verdict(c) == "allow"


def test_every_word_of_a_long_list_is_still_checked():
    many = words(200)
    for c in (
        f'for d in /etc {many}; do rm -rf "$d"; done',
        f'for d in {words(100)} /etc {words(99, "v")}; do rm -rf "$d"; done',
        f'for d in {many} /etc; do rm -rf "$d"; done',
        f'for d in {words(LOOP_WORDS_MAX - 1)} /etc; do rm -rf "$d"; done',
        f'for d in {many} ~; do rm -rf "$d"; done',
        f"for d in {many} etc; do rm -rf /$d; done",
        f'for d in {paths(100)} /etc; do rm -rf "$d"; done',
        f'for a in {words(8, "a")}; do for b in {words(7, "b")} /etc; do rm -rf "$b"; done; done',
        f'for a in {words(15, "a")} /; do for b in {words(14, "b")} etc; do rm -rf "$a$b"; done; done',
    ):
        assert verdict(c) == "block", c[:80]


def test_past_the_caps_the_line_is_refused_not_guessed_at():
    for c in (
        f'for d in {words(LOOP_WORDS_MAX + 1)}; do echo "$d"; done',
        f'for d in {words(LOOP_WORDS_MAX + 1)}; do rm -rf "$d"; done',
        f'for d in {words(300)} /etc; do rm -rf "$d"; done',
        f'for a in {words(16, "a")}; do for b in {words(16, "b")}; do echo "$a/$b"; done; done',
    ):
        assert str(check_command(c).rule) == "destructive:too_many_commands", c[:80]
