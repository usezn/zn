"""The checks that tell a credential from an ordinary value, each at its limits. Every value is made up, and the ones shaped like
a token are put together here from pieces."""
import base64

import pytest

from zn_gate import _rules_credentials as rc

NOT, YES, MADE = rc._NOT_SECRET, rc._SECRET, rc._GENERATED_SECRET
LETTERS = "qZxKvWjRtBnHlPdMsGcF"  # reads as random: no words in it


def test_entropy_and_length():
    assert rc._entropy("aabb", 4) == 1.0
    assert rc._entropy("abcdefgh", 8) == 3.0
    assert rc._entropy("", 1) == 0.0
    assert rc._pv_shannon("") == 0.0
    assert rc._pv_shannon("aabb") == 1.0
    assert (rc._utf16_len("ab"), rc._utf16_len("\u00e9"), rc._utf16_len("\U0001f600")) == (2, 1, 2)


@pytest.mark.parametrize("v,made", [
    # Three kinds of characters, one of them a digit, and 3 bits: eight different characters are exactly 3.
    ("aB1cD2eF", True), ("ab1-cd2_", True), ("AB1-CD2_", True),
    ("aB1cD2ea", False), ("aB1aB1aB1aB1", False),
    # Two kinds are not enough, whichever they are.
    ("abcdefg123", False), ("ABCDEFG123", False), ("abcdeFGHIJ", False), ("1234567-_+", False), ("abcdefg-_+", False),
    # Without a digit: 16 characters, 3.5 bits and no words.
    ("qZ-KvW_RtB-HlP_M", True), ("qZxKvWjRtBnHlPdM", False), ("qZ-KvW_RtB-HlP_", False), ("Blue-Green_Yellow-Orange", False), ("qZ-qZ-qZ-qZ-qZ-qZ-", False),
])
def test_made_by_a_machine(v, made):
    assert rc._looks_machine_generated(v, rc._utf16_len(v)) is made


def test_three_and_a_half_bits_without_a_digit():
    # Four letters twice and eight once are exactly 3.5 bits; one more repeated goes under.
    at = "qZ-KqZ-KvWRtBnHl"
    assert rc._entropy(at, 16) == 3.5
    assert rc._looks_machine_generated(at, 16) is True
    under = "qZ-KqZ-KvWRtvWRt"
    assert 2.5 < rc._entropy(under, 16) < 3.5
    assert rc._looks_machine_generated(under, 16) is False


@pytest.mark.parametrize("s,random", [
    ("qZxKvWjRtB", True), ("qZxKvWjRt", False),  # ten characters
    ("qZxKvWjRt-", False),  # ten, nine of them letters or digits
    ("Abcdefghi1Abcdefghi1", True), ("Abcdefghi1Abcdefghi", False),  # twenty with a digit and both cases
    ("abcdefghi1abcdefghi1", False), ("ABCDEFGHI1ABCDEFGHI1", False), ("AbcdefghijAbcdefghij", False),
    # Fewer than two and a half letters a word is random; exactly that many is not.
    ("abc1abcd12", False), ("abc1abc1ab", True), ("abc1ab1ab1", True), ("Abcdefghij", False),
])
def test_part_that_reads_as_random(s, random):
    assert rc._machine_like_part(s) is random


@pytest.mark.parametrize("v,code", [
    ("load(name)", True), ("app.load(name)", True), ("load(" + LETTERS[:12] + ")", True), ("my_" + "a1b2c3d4e5", False), (LETTERS[:12] + "(name)", False), ("app." + LETTERS[:12] + "(name)", False),
    ("app->Token", True), ("app->" + LETTERS[:12], False), ("one.two.three", False), ("my_token_name", True), ("my_" + LETTERS[:12].lower() + "1", True),
    ("MY_TOKEN", True), ("plain", False),
])
def test_code(v, code):
    assert rc._looks_like_code(v) is code


@pytest.mark.parametrize("v,path", [
    ("/etc/app/token", True), ("./token", True), ("C:\\app\\token", True), ("conf/app.json", True), ("conf/app", False), ("token", False),
    ("/etc/" + LETTERS[:12], False), ("conf/" + LETTERS[:12] + ".json", False),
])
def test_path(v, path):
    assert rc._looks_like_path(v) is path


@pytest.mark.parametrize("v,mark", [
    ("<token>", True), ("a<b>c", True), ("$(cmd)", True), ("abcdefzz", True), ("zaaaaaaaaz", True), ("zaaaaaaaz", False),
    ("aa***bb", True), ("aa...bb", True), ("plain", False),
])
def test_placeholder_mark(v, mark):
    assert rc._placeholder_mark(v, v.lower()) is mark


@pytest.mark.parametrize("v,ref", [
    ("$TOKEN", True), ("%TOKEN%", True), ("@token@", True), ("[token]", True), ("TOKEN", False),
    ("$my-token", False), ("[two words]", False), ("[Not_A-name]", False),
    ("[ab1-cd2_ef]", False),  # three kinds of characters: made by a machine
    ("@" + "q1z2x3k4v5w6" + "@", False),  # the name itself reads as random
])
def test_reference(v, ref):
    assert rc._is_reference(v) is ref


@pytest.mark.parametrize("v", ["<token>", "$TOKEN", "aa***bb", "changeme", "%(name)s"])
def test_each_kind_of_placeholder(v):
    assert rc._is_placeholder_value(v) is True


def test_a_plain_value_is_no_placeholder():
    assert rc._is_placeholder_value("plainvalue") is False


@pytest.mark.parametrize("v,name", [
    ("app.json", True), ("db.example.com", True), ("db-1.internal", True), ("app.bin", False), (LETTERS[:14] + ".json", False),
])
def test_name(v, name):
    assert rc._looks_like_name(v) is name


@pytest.mark.parametrize("v,prefix,slug", [
    ("blue-green", "", True), ("bluegreen", "", False),
    ("blue-db1-green", "", True), ("blue-green-yellow", "", False), ("blue-green-yellow", "APP_SECRET=", True), ("blue.green.yellow", "APP_SECRET=", False),
    ("blue-green-yellow-orange", "APP_SECRET=", False), ("blue-db1-green-orange", "APP_SECRET=", True), ("blue-db1-green-orange", "", False),
])
def test_slug(v, prefix, slug):
    assert rc._looks_like_slug(v, prefix) is slug


@pytest.mark.parametrize("v,describes", [
    ("your-api-key", True), ("yourApiKey", True), ("your-api-key-1", False), ("blue-green", False), ("monkeybusiness", False),
])
def test_words_that_describe(v, describes):
    assert rc._describes_itself(v, v.lower()) is describes


HEX = "0123456789"[::-1] + "abcdef"[::-1]


@pytest.mark.parametrize("v,prefix,kind", [
    ("a" * 513, "", MADE), ("plain" * 102 + "zz", "", YES),  # 512 characters are still checked
    ("", "", NOT), (";,", "", NOT), ("x[REDACTED_KEY]x", "", NOT), ("aB1cD2eF[REDACTED_KEY]", "", NOT),
    ("https://example.com/x", "", NOT), ("https://u:@example.com", "", NOT), ("https://u:$PASS@example.com", "", NOT), ("https://u:$blue-whale@example.com", "", NOT), ("https://u:changeme@example.com", "", NOT),
    ("https://u:" + "bluewhale" + "@example.com", "", MADE),
    ("arn:aws:thing", "", NOT), ("process.env.TOKEN", "", NOT), ("settings.Blue_1-x", "", NOT), ("<token>", "", NOT), ("$TOKEN", "", NOT),
    ("app.json", "", NOT), ("load(name)", "", NOT), ("/etc/app/token", "", NOT),
    # A placeholder mark in the value: only a value made by a machine counts.
    ("blue...whale", "", NOT), ("aB1cD2eF...gH3", "", MADE),
    # A placeholder word: made by a machine, 24 characters and no words.
    ("changeme", "", NOT), ("example-" + "q1Z2x3K4v5W6j7R8", "", MADE), ("example-" + "q1Z2x3K4v5W6j7R", "", NOT), ("example" + "1a2b3c4d5e6f7g8h9", "", NOT), ("Example--Blue---Whale---1", "", NOT),
    ("aB1cD2eF", "", MADE), ("your-api-key", "", NOT), ("blue-green", "", NOT), ("bluewhale", "", YES),
    (HEX * 2, "", MADE), ("9876543210" * 4, "", YES), ("fedcba" * 6, "", YES), ("blue-green-yellow", "APP_SECRET=", NOT), ("blue-green-yellow", "", YES),
])
def test_kind_of_value(v, prefix, kind):
    assert rc._credential_value_kind(v, prefix) == kind


def test_a_default_counts_only_when_made_by_a_machine():
    assert [rc._is_non_secret_value(v) for v in ("changeme", "bluewhale", "aB1cD2eF")] == [True, False, False]
    assert [rc._is_non_secret_default(v) for v in ("changeme", "bluewhale", "aB1cD2eF")] == [True, True, False]


@pytest.mark.parametrize("s,classes,bits,random", [
    ("abcd1234", 2, 3.0, True), ("abcd1233", 2, 3.0, False), ("abcdefgh", 2, 3.0, False), ("ABCDEFGH", 2, 3.0, False), ("12345678", 2, 3.0, False),
    ("-_+=.,;:", 2, 3.0, False), ("abcdEFGH", 2, 3.0, True), ("1234-_+=", 2, 3.0, True), ("ABCD-_+=", 2, 3.0, True), ("abcd1234", 3, 3.0, False), ("abCD1234", 3, 3.0, True),
    ("aB1-cD2_", 4, 3.0, True), ("abc-123_", 4, 3.0, False),
])
def test_random_text(s, classes, bits, random):
    assert rc._pv_random(s, classes, bits) is random


def test_random_text_asks_for_two_kinds_and_three_bits_by_itself():
    assert [rc._pv_random(s) for s in ("abcd1234", "abcd1233", "abcdefgh", "abcdefghijkl")] == [True, False, False, False]


@pytest.mark.parametrize("s,placeholder", [
    ("", True), ("xxxx", True), ("<token>", True), ("my-changeme-1", True), ("zzzz", True), ("0123456789zz", True), ("z0123456789", False), ("bluewhale", False),
])
def test_provider_placeholder(s, placeholder):
    assert rc._pv_placeholder(s) is placeholder


def test_body_after_a_prefix():
    assert rc._pv_prefixed("zz_abcd1234", "zz_") is True
    assert rc._pv_prefixed("zz_abcd1233", "zz_") is False  # under 3 bits without the prefix
    assert rc._pv_prefixed("zz_abcdefgh", "zz_") is False  # one kind of character
    assert rc._pv_prefixed("zz_hgfedcba", "zz_") is False
    assert rc._pv_prefixed("zz_" * 4 + "abcd1234", "zz_") is False  # the prefixes left bring it under 3 bits
    assert rc._pv_prefixed("zz_zz_abcd1234", "zz_") is True  # taken off once
    assert rc._pv_prefixed("zz_changeme-12", "zz_") is False


@pytest.mark.parametrize("pw,prefix,not_secret", [
    ("whale", "db://u:", True), ("wh4le", "db://u:", True), ("whales1", "db://u:", False), ("whale1", "db://u:", False), ("whales77", "db://whales77:", True), ("Whales77", "whales77://u:", True),
    ("whales77", "db://whales7:", False), ("changeme", "db://u:", True), ("x-oauth-basic", "db://u:", True),
    ("$PASS_WORD", "db://u:", True), ("%DB_PWORD%", "db://u:", True),
    ("bluwhale", "db://u:", True), ("bluewhale", "db://u:", False), ("%41%42", "db://u:", True), ("%41%42%43", "db://u:", False),
])
def test_password_in_a_url(pw, prefix, not_secret):
    assert rc._pv_url_password_not_secret(pw, prefix) is not_secret


def test_bearer():
    assert rc._pv_bearer_not_secret("__ZN_" + "TOKEN__", "") is True
    assert rc._pv_bearer_not_secret("changeme", "") is True
    assert rc._pv_bearer_not_secret("bluewhale77", "") is False


def check(rule, value):
    return bool(rc.PROVIDER_MATCH_CHECKS["secret:" + rule](value))


# Bodies with a known number of bits: n different characters of equal count have log2(n).
EIGHT, TEN, ELEVEN, TWELVE = "abcd1234", "abcde12345", "abcdef12345", "abcdef123456"  # 3.0, 3.32, 3.46, 3.58


@pytest.mark.parametrize("rule,value,ok", [
    ("aws_key_id", "ZZZZ" + "AAAAAAAA", False), ("aws_key_id", "ZZZZ" + "BAAAAAAA", True), ("aws_key_id", "ZZZZ" + "AAAAAAAB", True),
    ("stripe_key", "zz_test_" + TWELVE, True), ("stripe_key", "zz_test_" + ELEVEN, False), ("stripe_key", "zz_test_" + "abcdefghijkl", False),
    ("stripe_key", "zzYtest1" + "bcdefghijklm", False), ("stripe_key", "zz_test_" + "1bcdefghijkl", True),
    ("gitlab_token", "zz-" + TEN, True), ("gitlab_token", "zz-" + EIGHT, False), ("gitlab_token", "zz-" + "abcdefghij", False), ("gitlab_token", "zz-1bcdefghij", True),
    ("npm_token", "npm_" + "abcdeFGHIJ12345", True), ("npm_token", "npm_" + "abcdeFGHIJ1234", True), ("npm_token", "npm_" + "abcdeFGHIJ12", False),
    ("npm_token", "npm_" + "abcdefghij12345", False), ("npm_token", "npm1" + "abcdeFGHIJklmno", False), ("npm_token", "npm_" + "1bcdeFGHIJklmno", True),
    ("twilio_key", "S1" + "22222222", False), ("twilio_key", "ab" + "22222222", False), ("twilio_key", "SK" + "abcabcab", False), ("twilio_key", "S1" + "abcabcab", False), ("twilio_key", "SK" + "2bbbbbbb", True),
    ("twilio_key", "SK" + "b2222222", True), ("twilio_key", "SK" + "B2222222", True),
    ("mailgun_key", "key1" + "aaaa", False), ("mailgun_key", "keya" + "1111", False), ("mailgun_key", "key-" + "1aaa", True), ("mailgun_key", "key-" + "a111", True),
    ("databricks_token", "dap1" + "aaaa", False), ("databricks_token", "dapa" + "1111", False), ("databricks_token", "dapi" + "1aaa", True), ("databricks_token", "dapi" + "a111", True),
    ("dockerhub_pat", "zz_pat_" + TEN, True), ("dockerhub_pat", "zz_pat_" + EIGHT, False), ("dockerhub_pat", "zz_pat_" + "abcdefghij", False), ("dockerhub_pat", "zz_pat_abcd_12345", True),
    ("tavily_key", "tvly1" + "abcdeFGHIJ", False), ("tavily_key", "tvly-" + "1bcdefghij", True), ("tavily_key", "tvly-" + EIGHT, False), ("tavily_key", "tvlyZ" + "1bcdefghi", False),
    ("firecrawl_key", "fc1" + "abcdeFGHIJ", False), ("firecrawl_key", "fc-" + "1bcdefghij", True), ("firecrawl_key", "fc-" + EIGHT, False),
    ("replicate_token", "r8_" + "1bcdefghij", True), ("replicate_token", "r81" + "abcdefghij", False), ("replicate_token", "r8_" + EIGHT, False),
    ("supabase_pat", "sbp1" + "abcdeFGHIJ", False), ("supabase_pat", "sbp_" + "1bcdefghij", True), ("supabase_pat", "sbp_" + EIGHT, False),
    ("polar_token", "polar_oat_" + TEN, True), ("polar_token", "polar_oat_" + EIGHT, False), ("polar_token", "polar_oat_" + "abcdefghij", False),
])
def test_check_of_each_provider(rule, value, ok):
    assert check(rule, value) is ok


def test_hugging_face():
    mixed = ("qZxKvWjRtBnHlPdMsGcF" * 2)[:34]
    assert rc._pv_hf_check("hf_" + mixed) is True
    assert rc._pv_hf_check("hf_" + "BlueWhaleSwimsAndTheColdNorthernSe") is False  # 34 letters that are words
    assert rc._pv_hf_check("hf_" + mixed[:33]) is False
    assert rc._pv_hf_check("hf_" + "abcdeFGHIJ12345") is True  # 3.9 bits
    assert rc._pv_hf_check("hf_" + "abcdeFGHIJ12") is False  # 3.6


def test_discord_needs_the_number_of_the_bot_and_a_random_end():
    def token(number, end):
        return base64.urlsafe_b64encode(number.encode()).decode().rstrip("=") + ".Gabcde." + end
    number = "1" * 18
    assert check("discord_bot_token", token(number, EIGHT)) is True
    assert check("discord_bot_token", token(number, "abcd1233")) is False
    assert check("discord_bot_token", token(number, "abcdefgh")) is False
    assert check("discord_bot_token", token("1" * 16, EIGHT)) is False
    assert check("discord_bot_token", token("a" * 18, EIGHT)) is False
