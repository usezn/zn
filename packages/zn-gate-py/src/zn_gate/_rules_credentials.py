"""Credential checks and token formats used by the redaction rules.

Which values of credential assignments are not secrets, the provider token formats,
and the patterns that only the scrubber and the scan use. All of it is imported by,
and public through, zn_gate.rules. Change RULES_VERSION in rules.py when a rule here
changes.

This module takes the lazy regex helper from zn_gate.rules, so rules.py imports it
after that helper is defined.
"""

from __future__ import annotations

import base64
import binascii
import math
import re
from collections import Counter
from typing import Any, Dict, List, Tuple

from .rules import _rc

# ---------------------------------------------------------------------------
# Values of credential assignments that are not secrets. Same as
# isNonSecretValue in packages/zn-gate/lib/rules.js (see the comment there for
# the order of the checks). Lengths are counted in UTF-16 units, as in Node.js.
# ---------------------------------------------------------------------------
MAX_FILTERED_VALUE = 512
# Characters of values checked per redact_secrets call (UTF-16 units). Past
# that, credential matches are redacted without the checks, which bounds
# their cost on crafted input.
MAX_FILTERED_CHARS = 32 * 1024
CREDENTIAL_URL_RE = _rc(r"""^[A-Za-z][A-Za-z0-9+.-]*:\/\/(?:[^\/@:\s]*:([^\/@\s]*)@)?""")
CREDENTIAL_STORE_RE = _rc(r"""^(?:arn:|vault:|secretref:|@Microsoft\.KeyVault\(|projects\/[^\/]+\/secrets\/)""")
CREDENTIAL_CODE_ROOT_RE = _rc(r"""^(?:process\.env[.\[]|import\.meta\.env[.\[]|os\.environ|os\.getenv\(|getenv\(|settings\.|config\.|secrets\.|std::env::|env::var|ENV(?:\[|\.fetch\()|\$ENV\{|System\.getenv\(|Deno\.env\.|Bun\.env\.|\[Environment\]::|\([A-Z][a-z]+-[A-Z])""")
CREDENTIAL_PLACEHOLDER_RE = _rc(r"""^(?:%\([A-Za-z_]*\)s|<[^<>]*>|\{\{[^{}]*\}\}|\$\{[^{}]*\}|#\{[^{}]*\}|\*+|!(?:Ref|Sub|GetAtt|ImportValue|Join|Select|Split|FindInMap|If|Base64|Cidr|GetAZs|Equals|And|Or|Not|Condition|Transform)|([A-Za-z0-9])(?:\1|[-_.:])*)$""")
CREDENTIAL_REFERENCE_NAME_RE = _rc(r"""^(?:[A-Z][A-Z0-9_]*|[a-z][a-z0-9_.-]*|[A-Za-z][a-z]+(?:[A-Z][a-z]+)*[0-9]*)$""")
CREDENTIAL_REFERENCE_RE = _rc(r"""^(?:\$\$?([A-Za-z_][A-Za-z0-9_]*)|\$env:([A-Za-z_][A-Za-z0-9_]*)|%([A-Za-z_][A-Za-z0-9_]*)%|@([A-Za-z0-9_.-]+)@|\[([^\[\]]*)\])$""")
CREDENTIAL_PLACEHOLDER_MARK_RE = _rc(r"""<[^<>]*>|^[<{\[]|^\$\(|^(?:0123456789|1234567890|[Aa][Bb][Cc][Dd][Ee][Ff]|[Qq][Ww][Ee][Rr][Tt][Yy])|([A-Za-z0-9])\1{7,}""")
CREDENTIAL_PLACEHOLDER_MARKS = ('xxxx', '***', '...', '${', '#{', '{{', 'deadbeef')
# re.ASCII keeps case folding to ASCII letters, as in JavaScript.
CREDENTIAL_PLACEHOLDER_WORDS = _rc(r"""(?<![A-Za-z])(?:password|passwd|passw0rd|secret|changeme|change_me|example|placeholder|your[_-]?|redacted|dummy|sample|foobar|hunter2|todo|insert|replace|mypass|pass(?:word)?123|fake|mock|tests?|testing|demo|stub|fixme|not[_-]?set|unset|set[_-]me|change[_-]this)(?![A-Za-z])""", re.IGNORECASE | re.ASCII)
# The same pattern without IGNORECASE, applied to the value with ASCII letters
# lower-cased: same result, several times faster in Python's re.
_PLACEHOLDER_WORDS_LOWER = _rc(CREDENTIAL_PLACEHOLDER_WORDS.pattern)
_ASCII_LOWER = str.maketrans('ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')
CREDENTIAL_CODE_RE = _rc(r"""^[(!&*@:]*([A-Za-z_$][A-Za-z0-9_$]*(?:(?:\?\.|\.|::|->)[A-Za-z_$][A-Za-z0-9_$]*)*)(?:((?:->[(\[{]|!?[(\[])(?:[A-Za-z0-9_$.:=(\[{!?&|,]|[)\]}](?![A-Za-z0-9_$]))*)|!|[)\]]*)$""")
CREDENTIAL_DOTTED_WORDS_RE = _rc(r"""^[a-z]+(?:\.[a-z]+){2,}$""")
CREDENTIAL_IDENTIFIER_RE = _rc(r"""^(?:_*[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+_*|[a-z][a-z0-9]*(?:_[a-z0-9]+)+|[A-Z]+)$""")
CREDENTIAL_PATH_RE = _rc(r"""^(?:(?:~|\.{1,2})?\/|[A-Za-z]:[\\\/]|\\\\)[^+=]*$|^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$""")
CREDENTIAL_FILE_EXT_RE = _rc(r"""\.[A-Za-z][A-Za-z0-9]{0,4}$""")
CREDENTIAL_FILE_NAME_RE = _rc(r"""^[A-Za-z0-9_][A-Za-z0-9_.-]*\.(?:json|ya?ml|pem|p8|p12|pfx|key|keystore|jks|crt|cer|der|txt|ini|toml|conf|cfg|xml|properties|env|gpg|asc|ppk|pub|kdbx)$""")
CREDENTIAL_HOST_NAME_RE = _rc(r"""^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)*\.(?:com|net|org|io|dev|app|cloud|internal|local|svc|co|ai|sh)$""")
CREDENTIAL_SLUG_RE = _rc(r"""^[a-z0-9]+(?:[-.][a-z0-9]+)+$""")
CREDENTIAL_SLUG_SHORT_WORD_RE = _rc(r"""(?:^|[-.])(?:[a-z0-9]{1,3}|[a-z]*[0-9][a-z0-9]*)(?:[-.]|$)""")
CREDENTIAL_OBJECT_NAME_RE = _rc(r"""_(?:SECRET|CREDENTIALS)(?![A-Za-z0-9_])""")
CREDENTIAL_LETTERS_RE = _rc(r"""^[A-Za-z]+(?:[-_.][A-Za-z]+)*$""")
CREDENTIAL_DESCRIPTIVE_WORDS = _rc(r"""(?:^|-)(?:keys?|tokens?|secrets?|pass|passwords?|passwd|pwd|api|apikey|auth|credentials?|access|private|here|value|string|my|your|default|dev|development|local|prod|production|staging|none|null|empty|required|some|generated|random|change|replace|set|use|put|enter|fill|ask|get|see|from|the|not|check|contact|generate|read|find|fake|mock|tests?|dummy|example|sample|placeholder|todo)(?:-|$)|secret|passw|token|apikey|changeme|example|placeholder|dummy""")
CREDENTIAL_HEX_RE = _rc(r"""^[0-9A-Fa-f]{32,}$""")
WORD_TOKEN_RE = _rc(r"""[A-Z]?[a-z]+|[A-Z]+(?![a-z])|[0-9]+""")
_DIGIT_RE = _rc(r'[0-9]')
_LOWER_RE = _rc(r'[a-z]')
_UPPER_RE = _rc(r'[A-Z]')
_SYMBOL_RE = _rc(r'[^A-Za-z0-9]')
_CHAIN_SPLIT_RE = _rc(r'\?\.|\.|::|->')
_CHAIN_SEP_RE = _rc(r'\.|::|->')
_PATH_SPLIT_RE = _rc(r'[\\\/]')
_PATH_ROOT_RE = _rc(r'^[~.\/\\]|^[A-Za-z]:')
_URL_PASSWORD_REF_RE = _rc(r'^[$%<{]')
_HEX_LETTER_RE = _rc(r'[A-Fa-f]')
_SLUG_SPLIT_RE = _rc(r'[-.]')
_REF_SPLIT_RE = _rc(r'[-_.]')
_DESCRIPTIVE_HINTS = ('key', 'token', 'secret', 'pass', 'pwd', 'api', 'auth', 'credential', 'access', 'private',
                      'here', 'value', 'string', 'my', 'your', 'default', 'dev', 'local', 'prod', 'staging', 'none',
                      'null', 'empty', 'required', 'some', 'generated', 'random', 'change', 'replace', 'set', 'use',
                      'put', 'enter', 'fill', 'ask', 'get', 'see', 'from', 'the', 'not', 'check', 'contact',
                      'generate', 'read', 'find', 'fake', 'mock', 'test', 'dummy', 'example', 'sample', 'placeholder', 'todo')


def _utf16_len(s: str) -> int:
    return len(s) if s.isascii() else len(s.encode("utf-16-le", "surrogatepass")) // 2


def _entropy(s: str, n: int) -> float:
    """Shannon entropy per character; n is the length of s in UTF-16 units.
    Characters are summed in order of first appearance, as in Node.js."""
    h = 0.0
    for c in Counter(s).values():
        p = c / n
        h -= p * math.log2(p)
    return h


def _looks_machine_generated(v: str, n: int) -> bool:
    """Three character classes and at least 3 bits per character with a digit;
    without one, see looksMachineGenerated in rules.js."""
    digit = _DIGIT_RE.search(v) is not None
    classes = (1 if _LOWER_RE.search(v) else 0) + (1 if _UPPER_RE.search(v) else 0) + (1 if digit else 0) + (1 if _SYMBOL_RE.search(v) else 0)
    if classes < 3:
        return False
    if digit:
        return _entropy(v, n) >= 3.0
    return n >= 16 and _entropy(v, n) >= 3.5 and _machine_like_part(v)


def _machine_like_part(s: str) -> bool:
    """Text that reads as random rather than as words (see machineLikePart)."""
    if len(s) < 10:
        return False
    alnum = len(_SYMBOL_RE.sub('', s))
    if alnum < 10:
        return False
    if alnum >= 20 and _DIGIT_RE.search(s) and _LOWER_RE.search(s) and _UPPER_RE.search(s):
        return True
    return alnum * 2 < len(WORD_TOKEN_RE.findall(s)) * 5


def _looks_like_code(v: str) -> bool:
    m = CREDENTIAL_CODE_RE.search(v)
    if m and m.group(2) is not None:
        return not any(_machine_like_part(p) for p in _CHAIN_SPLIT_RE.split(m.group(1)))
    if CREDENTIAL_DOTTED_WORDS_RE.search(v):
        return False
    if m and _CHAIN_SEP_RE.search(m.group(1)):
        return not any(_machine_like_part(p) for p in _CHAIN_SPLIT_RE.split(m.group(1)))
    return bool(CREDENTIAL_IDENTIFIER_RE.search(v)) and not any(_machine_like_part(p) for p in v.split('_'))


def _looks_like_path(v: str) -> bool:
    if not CREDENTIAL_PATH_RE.search(v):
        return False
    if not _PATH_ROOT_RE.search(v) and not CREDENTIAL_FILE_EXT_RE.search(v):
        return False
    return not any(_machine_like_part(p) for p in _PATH_SPLIT_RE.split(v))


def _placeholder_mark(v: str, lv: str) -> bool:
    """A placeholder mark inside the value; lv is v with ASCII letters lower-cased."""
    if CREDENTIAL_PLACEHOLDER_MARK_RE.search(v):
        return True
    return any(m in lv for m in CREDENTIAL_PLACEHOLDER_MARKS)


def _is_reference(v: str) -> bool:
    """A whole-value reference whose inner part does not look random (see isReference)."""
    m = CREDENTIAL_REFERENCE_RE.search(v)
    if not m:
        return False
    inner = next(g for g in m.groups() if g is not None)
    if not CREDENTIAL_REFERENCE_NAME_RE.search(inner):
        return False
    return not (_looks_machine_generated(inner, _utf16_len(inner)) or any(_machine_like_part(p) for p in _REF_SPLIT_RE.split(inner)))


def _is_placeholder_value(v: str) -> bool:
    lv = v.translate(_ASCII_LOWER)
    if CREDENTIAL_PLACEHOLDER_RE.search(v) or _is_reference(v) or _placeholder_mark(v, lv):
        return True
    return _PLACEHOLDER_WORDS_LOWER.search(lv) is not None


def _looks_like_name(v: str) -> bool:
    """A file name with a known extension, or a host name."""
    if CREDENTIAL_FILE_NAME_RE.search(v) and not _machine_like_part(v):
        return True
    return CREDENTIAL_HOST_NAME_RE.search(v) is not None


def _looks_like_slug(v: str, prefix: str) -> bool:
    """Lower-case words joined by "-" that name an object (see looksLikeSlug)."""
    if not CREDENTIAL_SLUG_RE.search(v):
        return False
    words = len(_SLUG_SPLIT_RE.split(v))
    if words <= 2:
        return True
    short_word = CREDENTIAL_SLUG_SHORT_WORD_RE.search(v) is not None
    object_name = CREDENTIAL_OBJECT_NAME_RE.search(prefix) is not None
    return (words == 3 and (short_word or (object_name and '.' not in v))) or (object_name and short_word)


def _describes_itself(v: str, lv: str) -> bool:
    if not CREDENTIAL_LETTERS_RE.search(v):
        return False
    # Every descriptive word contains one of these: skip the split when none occurs.
    if not any(h in lv for h in _DESCRIPTIVE_HINTS):
        return False
    return bool(CREDENTIAL_DESCRIPTIVE_WORDS.search('-'.join(WORD_TOKEN_RE.findall(v)).lower()))


_NOT_SECRET, _SECRET, _GENERATED_SECRET = 0, 1, 2


def _credential_value_kind(value: str, prefix: str = '') -> int:
    if _utf16_len(value) > MAX_FILTERED_VALUE:
        return _GENERATED_SECRET
    v = value.rstrip(';,')
    if not v or '[REDACTED_' in v:
        return _NOT_SECRET
    url = CREDENTIAL_URL_RE.search(v)
    if url:
        pwd = url.group(1)
        if not pwd or _URL_PASSWORD_REF_RE.search(pwd) or _is_placeholder_value(pwd):
            return _NOT_SECRET
        return _GENERATED_SECRET
    if CREDENTIAL_STORE_RE.search(v) or CREDENTIAL_CODE_ROOT_RE.search(v) or CREDENTIAL_PLACEHOLDER_RE.search(v) or _is_reference(v):
        return _NOT_SECRET
    if _looks_like_name(v) or _looks_like_code(v) or _looks_like_path(v):
        return _NOT_SECRET
    n = _utf16_len(v)
    generated = _looks_machine_generated(v, n)
    lv = v.translate(_ASCII_LOWER)
    if not CREDENTIAL_REFERENCE_RE.search(v) and _placeholder_mark(v, lv):
        return _GENERATED_SECRET if generated else _NOT_SECRET
    if _PLACEHOLDER_WORDS_LOWER.search(lv):
        return _GENERATED_SECRET if generated and n >= 24 and _machine_like_part(v) else _NOT_SECRET
    if generated:
        return _GENERATED_SECRET
    if _describes_itself(v, lv) or _looks_like_slug(v, prefix):
        return _NOT_SECRET
    if CREDENTIAL_HEX_RE.search(v) and _DIGIT_RE.search(v) and _HEX_LETTER_RE.search(v):
        return _GENERATED_SECRET
    return _SECRET


def _is_non_secret_value(value: str, prefix: str = '') -> bool:
    return _credential_value_kind(value, prefix) == _NOT_SECRET


def _is_non_secret_default(value: str, prefix: str = '') -> bool:
    """Defaults are only redacted when they look machine-generated."""
    return _credential_value_kind(value, prefix) != _GENERATED_SECRET


# Rules whose match is only redacted when the value (group 2) is a secret.
SECRET_VALUE_FILTERS = {
    "secret:env_credential": _is_non_secret_value,
    "secret:prefixed_credential": _is_non_secret_value,
    "secret:credential_default": _is_non_secret_default,
}

# ---------------------------------------------------------------------------
# Provider token formats. The bodies, boundaries and checks follow the token
# table in packages/zn-gate/lib/scrub/patterns.js (the Node.js scrubber), so
# both engines redact the same credential formats. They are kept apart from
# SECRET_PATTERNS, which mirrors the rules.js secret:* list one for one
# (tests/test_rules_parity.py). Each entry is (rule id, regex, replacement).
#   PROVIDER_MATCH_CHECKS: a check on the whole match (patterns.js `check`).
#   PROVIDER_VALUE_FILTERS: group 2 with group 1 as the prefix; True means
#     "not a secret", as in SECRET_VALUE_FILTERS.
# Every regex is linear: bounded repeats and token boundaries, no nesting.
# ---------------------------------------------------------------------------
_TB = r'(?<![A-Za-z0-9_-])'    # start of a token
_TA = r'(?![A-Za-z0-9_-])'     # end of a token
_ALNUM_B = r'(?<![A-Za-z0-9])'
_ALNUM_A = r'(?![A-Za-z0-9])'
_TOKEN_ALPHA_RE = _rc(r'[A-Za-z]')


def _pv_shannon(s: str) -> float:
    """Shannon entropy in bits per character (patterns.js shannon)."""
    if not s:
        return 0.0
    n = len(s)
    h = 0.0
    for count in Counter(s).values():
        p = count / n
        h -= p * math.log2(p)
    return h


def _pv_random(s: str, classes: int = 2, bits: float = 3.0) -> bool:
    """patterns.js looksRandom: enough character classes and entropy."""
    found = ((1 if _LOWER_RE.search(s) else 0) + (1 if _UPPER_RE.search(s) else 0)
             + (1 if _DIGIT_RE.search(s) else 0) + (1 if _SYMBOL_RE.search(s) else 0))
    return found >= classes and _pv_shannon(s) >= bits


_PV_PLACEHOLDER_RE = _rc(
    r'x{3,}|\*{3,}|\.{3,}|-+|_+|<[^>]*>|\$\{?[^}]*\}?|\{\{?[^}]*\}?\}|%\(?[a-z_]*\)?s|:[a-z_]+|\[[^\]]*\]',
    re.IGNORECASE | re.ASCII)
_PV_PLACEHOLDER_WORDS = _rc(
    r'(?:^|[^a-z])(?:password|passwd|passw0rd|secret|changeme|change_me|example|placeholder|your[_-]?|'
    r'redacted|dummy|sample|foobar|hunter2|xxxx|todo|insert|replace|mypass|pass(?:word)?123)(?:[^a-z]|$)',
    re.IGNORECASE | re.ASCII)
_PV_PLACEHOLDER_SEQ = _rc(r'0123456789|1234567890|abcdef|qwerty', re.IGNORECASE | re.ASCII)
_PV_POLAR_PREFIX = _rc(r'polar_(?:oat|pat|(?:at|rt)_[uo]|ci|cs)_')


def _pv_placeholder(s: str) -> bool:
    """patterns.js isPlaceholder."""
    if not s or _PV_PLACEHOLDER_RE.fullmatch(s) or _PV_PLACEHOLDER_WORDS.search(s):
        return True
    return bool(re.fullmatch(r'(.)\1+', s) or _PV_PLACEHOLDER_SEQ.match(s))


def _pv_prefixed(v: str, prefix: str) -> bool:
    """patterns.js prefixedRandom: the body after the prefix looks random and is not a placeholder."""
    body = re.sub(prefix, '', v, count=1)
    return not _pv_placeholder(body) and _pv_random(body, 2, 3.0)


def _pv_hf_check(v: str) -> bool:
    # Letters-only bodies are exactly 34 characters; CamelCase identifiers do not count.
    body = v[3:]
    if re.fullmatch(r'[A-Za-z]{34}', body) and not re.fullmatch(r'[a-z]*(?:[A-Z][a-z]{2,})*[A-Z]{0,3}[a-z]{0,2}', body):
        return True
    return _pv_random(body, 3, 3.8)


def _pv_url_password_not_secret(pw: str, prefix: str) -> bool:
    # prefix is "scheme://user:"; the same exclusions as patterns.js DB_PASSWORD.
    cut = prefix.find('://')
    scheme = prefix[:cut].lower()
    user = prefix[cut + 3:-1]
    if len(pw) < 6 or _pv_placeholder(pw) or pw == user or pw.lower() == scheme:
        return True
    # A password that is only a reference ($NAME, ${NAME}, %NAME%, <name>, {{name}}) is not a
    # literal secret; one that merely starts with one of those characters still is. GitHub's
    # fixed "x-oauth-basic" password is not one either (the token is then the user, found by
    # its own pattern). A reference as the user does not make a literal password safe.
    if pw.lower() == "x-oauth-basic":
        return True
    if re.fullmatch(r'\$\{?\w+\}?|%\w+%|<[^<>\s]+>|\{\{?\s*[\w.]+\s*\}?\}', pw):
        return True
    if re.fullmatch(r'[A-Za-z]{1,8}', pw) or re.fullmatch(r'(?:%[0-9A-Fa-f]{2}){1,2}', pw):
        return True
    return False


def _pv_bearer_not_secret(token: str, prefix: str) -> bool:
    # zn's own __ZN_<NAME>__ markers are not secrets.
    return _pv_placeholder(token) or re.fullmatch(r'__ZN_[A-Z0-9_]+__', token) is not None


PROVIDER_SECRET_PATTERNS: List[Tuple[str, re.Pattern[str], str]] = [
    ("secret:aws_key_id", _rc(_ALNUM_B + r'(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}' + _ALNUM_A), "[REDACTED_AWS_KEY]"),
    ("secret:gitlab_token", _rc(_TB + r'gl(?:pat|dt|rt|ptt|cbt|ft|soat)-[A-Za-z0-9_-]{20,}' + _TA), "[REDACTED_GITLAB_TOKEN]"),
    ("secret:slack_token", _rc(_TB + r'(?:xox[abeprs]-[0-9]{6,}-[A-Za-z0-9-]{8,}|xapp-[0-9]-[A-Z0-9]{6,}-[0-9]{6,}-[a-f0-9]{32,})' + _TA), "[REDACTED_SLACK_TOKEN]"),
    ("secret:slack_webhook", _rc(r'https://hooks\.slack\.com/(?:services|workflows|triggers)/[A-Za-z0-9/_-]{20,}'), "[REDACTED_SLACK_WEBHOOK]"),
    ("secret:discord_webhook", _rc(r'https://(?:ptb\.|canary\.)?discord(?:app)?\.com/api/webhooks/[0-9]{15,20}/[A-Za-z0-9_-]{60,}'), "[REDACTED_DISCORD_WEBHOOK]"),
    ("secret:stripe_key", _rc(_TB + r'(?:sk|rk)_(?:live|test|prod)_[A-Za-z0-9]{20,247}' + _TA), "[REDACTED_STRIPE_KEY]"),
    ("secret:stripe_webhook_secret", _rc(_TB + r'whsec_[A-Za-z0-9+/]{32,}' + _TA), "[REDACTED_STRIPE_WEBHOOK_SECRET]"),
    ("secret:google_api_key", _rc(_TB + r'AIza[0-9A-Za-z_-]{35}' + _TA), "[REDACTED_GOOGLE_API_KEY]"),
    ("secret:google_oauth_secret", _rc(_TB + r'GOCSPX-[A-Za-z0-9_-]{28}' + _TA), "[REDACTED_GOOGLE_OAUTH_SECRET]"),
    ("secret:hf_token", _rc(_TB + r'hf_[A-Za-z0-9]{34,40}' + _TA), "[REDACTED_HF_TOKEN]"),
    ("secret:npm_token", _rc(_TB + r'npm_[A-Za-z0-9]{36}' + _TA), "[REDACTED_NPM_TOKEN]"),
    ("secret:pypi_token", _rc(_TB + r'pypi-AgE[A-Za-z0-9_-]{50,}' + _TA), "[REDACTED_PYPI_TOKEN]"),
    ("secret:sendgrid_key", _rc(_TB + r'SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}' + _TA), "[REDACTED_SENDGRID_KEY]"),
    ("secret:twilio_key", _rc(_ALNUM_B + r'SK(?:[0-9a-f]{32}|[0-9A-F]{32})' + _ALNUM_A), "[REDACTED_TWILIO_KEY]"),
    ("secret:mailgun_key", _rc(_TB + r'key-[0-9a-f]{32}' + _TA), "[REDACTED_MAILGUN_KEY]"),
    ("secret:shopify_token", _rc(_TB + r'shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}' + _TA), "[REDACTED_SHOPIFY_TOKEN]"),
    ("secret:digitalocean_token", _rc(_TB + r'do[opr]_v1_[a-f0-9]{64}' + _TA), "[REDACTED_DIGITALOCEAN_TOKEN]"),
    ("secret:linear_key", _rc(_TB + r'lin_api_[A-Za-z0-9]{40}' + _TA), "[REDACTED_LINEAR_KEY]"),
    ("secret:telegram_bot_token", _rc(_ALNUM_B + r'[0-9]{8,10}:AA[A-Za-z0-9_-]{33}' + _TA), "[REDACTED_TELEGRAM_BOT_TOKEN]"),
    ("secret:azure_storage_key", _rc(r'(AccountKey=)([A-Za-z0-9+/]{86}==)'), r'\1[REDACTED_AZURE_STORAGE_KEY]'),
    ("secret:databricks_token", _rc(_TB + r'dapi[a-f0-9]{32}(?:-[0-9])?' + _TA), "[REDACTED_DATABRICKS_TOKEN]"),
    ("secret:vault_token", _rc(_TB + r'hv[sb]\.[A-Za-z0-9_-]{24,}' + _TA), "[REDACTED_VAULT_TOKEN]"),
    ("secret:doppler_token", _rc(_TB + r'dp\.(?:st|pt|sa|scim|audit|ct)\.[A-Za-z0-9_.-]{40,}' + _TA), "[REDACTED_DOPPLER_TOKEN]"),
    ("secret:newrelic_key", _rc(_TB + r'NR(?:AK|II)-[A-Z0-9]{27}' + _TA), "[REDACTED_NEWRELIC_KEY]"),
    ("secret:groq_key", _rc(_TB + r'gsk_[A-Za-z0-9]{52}' + _TA), "[REDACTED_GROQ_KEY]"),
    ("secret:xai_key", _rc(_TB + r'xai-[A-Za-z0-9]{80}' + _TA), "[REDACTED_XAI_KEY]"),
    ("secret:dockerhub_pat", _rc(_TB + r'dckr_(?:pat|oat)_[A-Za-z0-9_-]{20,}' + _TA), "[REDACTED_DOCKERHUB_PAT]"),
    ("secret:tavily_key", _rc(_TB + r'tvly-[A-Za-z0-9_-]{20,}' + _TA), "[REDACTED_TAVILY_KEY]"),
    ("secret:firecrawl_key", _rc(_TB + r'fc-[A-Za-z0-9]{20,}' + _TA), "[REDACTED_FIRECRAWL_KEY]"),
    ("secret:polar_token", _rc(_TB + r'polar_(?:oat|pat|(?:at|rt)_[uo]|ci|cs)_[A-Za-z0-9_-]{20,}' + _TA), "[REDACTED_POLAR_TOKEN]"),
    ("secret:replicate_token", _rc(_TB + r'r8_[A-Za-z0-9]{37}' + _TA), "[REDACTED_REPLICATE_TOKEN]"),
    ("secret:supabase_pat", _rc(_TB + r'sbp_[A-Za-z0-9_-]{30,}' + _TA), "[REDACTED_SUPABASE_PAT]"),
    ("secret:square_token", _rc(_TB + r'(?:EAAA[A-Za-z0-9_-]{60}|sq0atp-[A-Za-z0-9_-]{22}|sq0csp-[A-Za-z0-9_-]{43})' + _TA),
     "[REDACTED_SQUARE_TOKEN]"),
    ("secret:discord_bot_token", _rc(_TB + r'[MNO][A-Za-z0-9_-]{22,26}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,38}' + _TA),
     "[REDACTED_DISCORD_BOT_TOKEN]"),
    # Provider formats from gitleaks v8.30.1 (MIT License, Copyright (c) 2019 Zachary Rice; notice at the end of this file).
    ("secret:onepassword_sa_token", _rc(_TB + r'ops_eyJ[A-Za-z0-9+/]{250,}={0,3}' + _TA), "[REDACTED_ONEPASSWORD_SA_TOKEN]"),
    ("secret:age_secret_key", _rc(_TB + r'AGE-SECRET-KEY-(?:PQ-)?1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}' + _TA), "[REDACTED_AGE_SECRET_KEY]"),
    ("secret:alibaba_key_id", _rc(_TB + r'LTAI[A-Za-z0-9]{20}' + _TA), "[REDACTED_ALIBABA_KEY_ID]"),
    ("secret:artifactory_key", _rc(_TB + r'AKCp[A-Za-z0-9]{69}' + _TA), "[REDACTED_ARTIFACTORY_KEY]"),
    ("secret:cloudflare_origin_ca_key", _rc(_TB + r'v1\.0-[a-f0-9]{24}-[a-f0-9]{146}' + _TA), "[REDACTED_CLOUDFLARE_ORIGIN_CA_KEY]"),
    ("secret:dynatrace_token", _rc(_TB + r'dt0c01\.[A-Za-z0-9]{24}\.[A-Za-z0-9]{64}' + _TA), "[REDACTED_DYNATRACE_TOKEN]"),
    ("secret:easypost_key", _rc(_TB + r'EZ(?:AK|TK)[A-Za-z0-9]{54}' + _TA), "[REDACTED_EASYPOST_KEY]"),
    ("secret:flyio_token", _rc(_TB + r'(?:fo1_[A-Za-z0-9_-]{43}|fm1[ar]_[A-Za-z0-9+/]{100,}={0,3}|fm2_[A-Za-z0-9+/]{100,}={0,3})' + _TA), "[REDACTED_FLYIO_TOKEN]"),
    ("secret:grafana_token", _rc(_TB + r'(?:glc_[A-Za-z0-9+/]{32,400}={0,3}|glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8})' + _TA), "[REDACTED_GRAFANA_TOKEN]"),
    ("secret:terraform_cloud_token", _rc(_TB + r'[a-z0-9]{14}\.atlasv1\.[A-Za-z0-9_=-]{60,70}' + _TA), "[REDACTED_TERRAFORM_CLOUD_TOKEN]"),
    ("secret:heroku_key_v2", _rc(_TB + r'HRKU-AA[A-Za-z0-9_-]{58}' + _TA), "[REDACTED_HEROKU_KEY_V2]"),
    ("secret:notion_token", _rc(_TB + r'ntn_[0-9]{11}[A-Za-z0-9]{35}' + _TA), "[REDACTED_NOTION_TOKEN]"),
    ("secret:perplexity_key", _rc(_TB + r'pplx-[A-Za-z0-9]{48}' + _TA), "[REDACTED_PERPLEXITY_KEY]"),
    ("secret:planetscale_token", _rc(_TB + r'pscale_(?:tkn|oauth|pw)_[A-Za-z0-9_=.-]{32,64}' + _TA), "[REDACTED_PLANETSCALE_TOKEN]"),
    ("secret:postman_key", _rc(_TB + r'PMAK-[A-Fa-f0-9]{24}-[A-Fa-f0-9]{34}' + _TA), "[REDACTED_POSTMAN_KEY]"),
    ("secret:prefect_key", _rc(_TB + r'pnu_[A-Za-z0-9]{36}' + _TA), "[REDACTED_PREFECT_KEY]"),
    ("secret:pulumi_token", _rc(_TB + r'pul-[a-f0-9]{40}' + _TA), "[REDACTED_PULUMI_TOKEN]"),
    ("secret:readme_key", _rc(_TB + r'rdme_[a-z0-9]{70}' + _TA), "[REDACTED_README_KEY]"),
    ("secret:rubygems_key", _rc(_TB + r'rubygems_[a-f0-9]{48}' + _TA), "[REDACTED_RUBYGEMS_KEY]"),
    ("secret:brevo_key", _rc(_TB + r'xkeysib-[a-f0-9]{64}-[A-Za-z0-9]{16}' + _TA), "[REDACTED_BREVO_KEY]"),
    ("secret:sentry_user_token", _rc(_TB + r'sntryu_[a-f0-9]{64}' + _TA), "[REDACTED_SENTRY_USER_TOKEN]"),
    ("secret:shippo_key", _rc(_TB + r'shippo_(?:live|test)_[a-fA-F0-9]{40}' + _TA), "[REDACTED_SHIPPO_KEY]"),
    ("secret:openshift_token", _rc(_TB + r'sha256~[A-Za-z0-9_-]{43}' + _TA), "[REDACTED_OPENSHIFT_TOKEN]"),
    ("secret:teams_webhook", _rc(_TB + r'https://[a-z0-9]+\.webhook\.office\.com/webhookb2/[a-z0-9]{8}-(?:[a-z0-9]{4}-){3}[a-z0-9]{12}@[a-z0-9]{8}-(?:[a-z0-9]{4}-){3}[a-z0-9]{12}/IncomingWebhook/[a-z0-9]{32}/[a-z0-9]{8}-(?:[a-z0-9]{4}-){3}[a-z0-9]{12}' + _TA), "[REDACTED_TEAMS_WEBHOOK]"),
    ("secret:azure_ad_client_secret", _rc(r'(?<![A-Za-z0-9_~.-])[A-Za-z0-9_~.]{3}[0-9]Q~[A-Za-z0-9_~.-]{30,33}[A-Za-z0-9_~-](?![A-Za-z0-9_~-])(?!\.[A-Za-z0-9_~-])'), "[REDACTED_AZURE_AD_CLIENT_SECRET]"),
    # Password segment of scheme://user:password@host (any scheme, as DB_PASSWORD in patterns.js).
    # ASCII word boundary like the scrubber: a scheme after CJK or accented letters is still a URL.
    ("secret:url_password", _rc(r"((?<![A-Za-z0-9_])[a-zA-Z][a-zA-Z0-9+._-]{1,40}://[^\s:@/?#'\"`<>]{0,128}:)([^\s@/?#'\"`<>]{1,256})(@(?:[A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\]))"), r'\1[REDACTED_URL_PASSWORD]\3'),
    # Authorization header with a bearer token (BEARER_TOKEN in patterns.js). zn's
    # own __ZN_<NAME>__ markers are not secrets (_pv_bearer_not_secret).
    ("secret:bearer_token", _rc(r'(Authorization[ \t]*:[ \t]*Bearer[ \t]+)([A-Za-z0-9._~+/=-]{20,})', re.IGNORECASE | re.ASCII), r'\1[REDACTED_BEARER_TOKEN]'),
]

# Whole-match checks (patterns.js `check`), keyed by rule id.
def _pv_discord_check(v: str) -> bool:
    """A Discord bot token's first part is the base64url of the bot's numeric id (17-20 digits)."""
    ident, _, rest = v.partition('.')
    mac = rest.partition('.')[2]
    try:
        digits = base64.urlsafe_b64decode(ident + '=' * (-len(ident) % 4)).decode('latin-1')
    except (ValueError, binascii.Error):
        return False
    return re.fullmatch(r'[0-9]{17,20}', digits) is not None and _pv_random(mac, 2, 3.0)


PROVIDER_MATCH_CHECKS: Dict[str, Any] = {
    "secret:aws_key_id": lambda v: re.fullmatch(r'(.)\1+', v[4:]) is None,
    "secret:stripe_key": lambda v: _pv_random(v[8:], 2, 3.5),
    "secret:gitlab_token": lambda v: _pv_random(v[v.index('-') + 1:], 2, 3.3),
    "secret:hf_token": _pv_hf_check,
    "secret:npm_token": lambda v: _pv_random(v[4:], 3, 3.8),
    "secret:twilio_key": lambda v: bool(_DIGIT_RE.search(v[2:])) and bool(re.search(r'[a-fA-F]', v[2:])),
    "secret:mailgun_key": lambda v: bool(_DIGIT_RE.search(v[4:])) and bool(re.search(r'[a-f]', v[4:])),
    "secret:databricks_token": lambda v: bool(_DIGIT_RE.search(v[4:])) and bool(re.search(r'[a-f]', v[4:])),
    "secret:dockerhub_pat": lambda v: _pv_random(v.split('_', 2)[2], 2, 3.3),
    "secret:tavily_key": lambda v: bool(_DIGIT_RE.search(v[5:])) and _pv_random(v[5:], 2, 3.3),
    "secret:firecrawl_key": lambda v: bool(_DIGIT_RE.search(v[3:])) and _pv_random(v[3:], 2, 3.3),
    "secret:polar_token": lambda v: _pv_random(_PV_POLAR_PREFIX.sub('', v, count=1), 2, 3.3),
    "secret:replicate_token": lambda v: _pv_random(v[3:], 2, 3.3),
    "secret:supabase_pat": lambda v: bool(_DIGIT_RE.search(v[4:])) and _pv_random(v[4:], 2, 3.3),
    "secret:square_token": lambda v: _pv_random(re.sub(r'^(?:EAAA|sq0atp-|sq0csp-)', '', v), 2, 3.3),
    "secret:discord_bot_token": lambda v: _pv_discord_check(v),
    "secret:onepassword_sa_token": lambda v: _pv_prefixed(v, r'^ops_eyJ'),
    "secret:age_secret_key": lambda v: _pv_prefixed(v, r'^AGE-SECRET-KEY-(?:PQ-)?1'),
    "secret:alibaba_key_id": lambda v: _pv_prefixed(v, r'^LTAI'),
    "secret:artifactory_key": lambda v: _pv_prefixed(v, r'^AKCp'),
    "secret:cloudflare_origin_ca_key": lambda v: _pv_prefixed(v, r'^v1\.0-'),
    "secret:dynatrace_token": lambda v: _pv_prefixed(v, r'^dt0c01\.'),
    "secret:easypost_key": lambda v: _pv_prefixed(v, r'^EZ(?:AK|TK)'),
    "secret:flyio_token": lambda v: _pv_prefixed(v, r'^(?:fo1|fm1[ar]|fm2)_'),
    "secret:grafana_token": lambda v: _pv_prefixed(v, r'^gl(?:c|sa)_'),
    "secret:terraform_cloud_token": lambda v: _pv_prefixed(v, r'^[a-z0-9]{14}\.atlasv1\.'),
    "secret:heroku_key_v2": lambda v: _pv_prefixed(v, r'^HRKU-AA'),
    "secret:notion_token": lambda v: _pv_prefixed(v, r'^ntn_[0-9]{11}'),
    "secret:perplexity_key": lambda v: _pv_prefixed(v, r'^pplx-'),
    "secret:planetscale_token": lambda v: _pv_prefixed(v, r'^pscale_(?:tkn|oauth|pw)_'),
    "secret:postman_key": lambda v: _pv_prefixed(v, r'^PMAK-'),
    "secret:prefect_key": lambda v: _pv_prefixed(v, r'^pnu_'),
    "secret:pulumi_token": lambda v: _pv_prefixed(v, r'^pul-'),
    "secret:readme_key": lambda v: _pv_prefixed(v, r'^rdme_'),
    "secret:rubygems_key": lambda v: _pv_prefixed(v, r'^rubygems_'),
    "secret:brevo_key": lambda v: _pv_prefixed(v, r'^xkeysib-'),
    "secret:sentry_user_token": lambda v: _pv_prefixed(v, r'^sntryu_'),
    "secret:shippo_key": lambda v: _pv_prefixed(v, r'^shippo_(?:live|test)_'),
    "secret:openshift_token": lambda v: _pv_prefixed(v, r'^sha256~'),
    "secret:teams_webhook": lambda v: _pv_prefixed(v, r'^https://[a-z0-9]+\.webhook\.office\.com/webhookb2/'),
    "secret:azure_ad_client_secret": lambda v: _pv_random(v, 3, 3.5),
}

# Value filters (group 2, prefix group 1); True means the value is not a secret.
PROVIDER_VALUE_FILTERS: Dict[str, Any] = {
    "secret:twilio_auth_token": lambda v, prefix: not (_DIGIT_RE.search(v) and re.search(r'[a-fA-F]', v)) or re.fullmatch(r'(.)\1+', v) is not None,
    "secret:url_password": _pv_url_password_not_secret,
    "secret:bearer_token": _pv_bearer_not_secret,
}

# Literal hints, as in patterns.js: the rule runs only when the text holds one of
# them (a substring search, much cheaper than a regex pass on every line).
# A rule without an entry always runs (the bearer rule: its header name is
# matched without case rules).
PROVIDER_HINTS: Dict[str, Tuple[str, ...]] = {
    "secret:aws_key_id": ("AKIA", "ASIA", "ABIA", "ACCA"),
    "secret:gitlab_token": ("glpat-", "gldt-", "glrt-", "glptt-", "glcbt-", "glft-", "glsoat-"),
    "secret:slack_token": ("xox", "xapp-"),
    "secret:slack_webhook": ("hooks.slack.com",),
    "secret:discord_webhook": ("/api/webhooks/",),
    "secret:stripe_key": ("_live_", "_test_", "_prod_"),
    "secret:stripe_webhook_secret": ("whsec_",),
    "secret:google_api_key": ("AIza",),
    "secret:google_oauth_secret": ("GOCSPX-",),
    "secret:hf_token": ("hf_",),
    "secret:npm_token": ("npm_",),
    "secret:pypi_token": ("pypi-",),
    "secret:sendgrid_key": ("SG.",),
    "secret:twilio_key": ("SK",),
    "secret:mailgun_key": ("key-",),
    "secret:shopify_token": ("shpat_", "shpca_", "shppa_", "shpss_"),
    "secret:digitalocean_token": ("_v1_",),
    "secret:linear_key": ("lin_api_",),
    "secret:telegram_bot_token": (":AA",),
    "secret:azure_storage_key": ("AccountKey=",),
    "secret:databricks_token": ("dapi",),
    "secret:vault_token": ("hvs.", "hvb."),
    "secret:doppler_token": ("dp.",),
    "secret:newrelic_key": ("NRAK-", "NRII-"),
    "secret:groq_key": ("gsk_",),
    "secret:xai_key": ("xai-",),
    "secret:dockerhub_pat": ("dckr_pat_", "dckr_oat_"),
    "secret:tavily_key": ("tvly-",),
    "secret:firecrawl_key": ("fc-",),
    "secret:polar_token": ("polar_",),
    "secret:replicate_token": ("r8_",),
    "secret:supabase_pat": ("sbp_",),
    "secret:square_token": ("EAAA", "sq0atp-", "sq0csp-"),
    "secret:discord_bot_token": (".",),
    "secret:onepassword_sa_token": ('ops_eyJ',),
    "secret:age_secret_key": ('AGE-SECRET-KEY-1', 'AGE-SECRET-KEY-PQ-1'),
    "secret:alibaba_key_id": ('LTAI',),
    "secret:artifactory_key": ('AKCp',),
    "secret:cloudflare_origin_ca_key": ('v1.0-',),
    "secret:dynatrace_token": ('dt0c01.',),
    "secret:easypost_key": ('EZAK', 'EZTK',),
    "secret:flyio_token": ('fo1_', 'fm1a_', 'fm1r_', 'fm2_',),
    "secret:grafana_token": ('glc_', 'glsa_',),
    "secret:terraform_cloud_token": ('.atlasv1.',),
    "secret:heroku_key_v2": ('HRKU-AA',),
    "secret:notion_token": ('ntn_',),
    "secret:perplexity_key": ('pplx-',),
    "secret:planetscale_token": ('pscale_',),
    "secret:postman_key": ('PMAK-',),
    "secret:prefect_key": ('pnu_',),
    "secret:pulumi_token": ('pul-',),
    "secret:readme_key": ('rdme_',),
    "secret:rubygems_key": ('rubygems_',),
    "secret:brevo_key": ('xkeysib-',),
    "secret:sentry_user_token": ('sntryu_',),
    "secret:shippo_key": ('shippo_',),
    "secret:openshift_token": ('sha256~',),
    "secret:teams_webhook": ('webhook.office.com',),
    "secret:azure_ad_client_secret": ("Q~",),
    "secret:url_password": ("://",),
}

# ---------------------------------------------------------------------------
# Forms of the Node.js scrubber's token table (patterns.js) that the rules above do not read: a longer
# key of a provider they already know, a key with no rule yet, an AWS secret
# read from the words before it, and a private key whose END line was cut off. The shared secret
# table keeps the rules.js forms; these entries are Python-only additions, so the two packages
# redact the same fake secrets (tests/test_secret_scrub_parity.py lists the shapes that still differ
# on purpose). Ids end in "#scrub" so that a check or a hint belongs to one entry; the suffix is
# dropped from the detections. SCRUB_FIRST_PATTERNS run before the shared table, so a longer key is
# redacted whole; SCRUB_LAST_PATTERNS run after it.
# ---------------------------------------------------------------------------
_B64_B = r'(?<![A-Za-z0-9+/_-])'
_B64_A = r'(?![A-Za-z0-9+/=_-])'
_OPENAI_PREFIX_RE = _rc(r'sk-(?:proj-|svcacct-|admin-|or-v1-)?')


def _openai_scrub_body(v: str) -> bool:
    body = _OPENAI_PREFIX_RE.sub('', v, count=1)
    return _pv_random(body, 2, 3.5) and _DIGIT_RE.search(body) is not None


_AWS_WORDS_RE = _rc(r'aws|secret[_ -]?access[_ -]?key|SecretAccessKey', re.IGNORECASE | re.ASCII)
_SECRET_WORD_RE = _rc(r'secret', re.IGNORECASE | re.ASCII)

SCRUB_FIRST_PATTERNS: List[Tuple[str, re.Pattern[str], str]] = [
    # Twilio auth token: 32 hex digits under a TWILIO_AUTH_TOKEN or auth_token label (any case). The label is
    # the prefix (group 1); the account SID next to it is not a secret. It runs first, so the shared
    # credential rules do not take the value under a generic name.
    ("secret:twilio_auth_token", _rc(r'((?<![A-Za-z0-9])(?:twilio_)?auth_token["\']?[ \t]*[=:][ \t]*["\']?)([0-9a-f]{32})' + _ALNUM_A, re.IGNORECASE | re.ASCII), r'\1[REDACTED_TWILIO_AUTH_TOKEN]'),
    # A key with hyphens or underscores in the body (sk-test-..., sk-<name>_<id>): 40 to 200 characters. Same
    # check as the scrubber (see _openai_scrub_body): the body must look random and hold a digit, in any case,
    # and the Helicone, sp-, cp- and similar forms stay with the shared rule above.
    ("secret:openai_key#scrub", _rc(_TB + r'sk-(?!ant-|helicone-|(?:eu|cp|gov|rl|sp|lf|[Nn]one)-|(?!svcacct-)[a-z0-9]{7}-)(?:proj-|svcacct-|admin-|or-v1-)?[A-Za-z0-9_-]{40,200}' + _TA), "[REDACTED_OPENAI_KEY]"),
    # GitHub tokens of up to 255 characters, and fine-grained tokens longer than 82.
    ("secret:github_token#scrub", _rc(_TB + r'gh[pousr]_[A-Za-z0-9]{36,255}' + _TA), "[REDACTED_GITHUB_TOKEN]"),
    ("secret:github_token#scrub_pat", _rc(_TB + r'github_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59,}' + _TA), "[REDACTED_GITHUB_TOKEN]"),
]

SCRUB_LAST_PATTERNS: List[Tuple[str, re.Pattern[str], str]] = [
    ("secret:zn_api_key", _rc(_TB + r'zn_[0-9a-f]{48}' + _TA), "[REDACTED_ZN_API_KEY]"),
    # A JWT whose parts are shorter than the shared rule asks for (8 characters after eyJ, a 16-character signature).
    ("secret:jwt_token#scrub", _rc(_TB + r'eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}' + _TA), "[REDACTED_JWT]"),
    # A JWT whose signature an earlier rule already redacted in part (an sk- key in it): the rest of the JWT goes
    # too, so header and payload never stay readable, and the output is the one of the Node.js package.
    ("secret:jwt_token#scrub_signature", _rc(_TB + r'eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*\[REDACTED_[A-Z_]+\][A-Za-z0-9_-]*' + _TA), "[REDACTED_JWT]"),
    # 40 base64 characters after the words "aws" and "secret" (the CLI's SecretAccessKey, prose, a config file).
    ("secret:aws_secret_key#scrub", _rc(_B64_B + r'[A-Za-z0-9+/]{40}' + _B64_A), "[REDACTED_AWS_SECRET]"),
    # A private key whose END line was cut off: the header and the base64 lines after it.
    ("secret:private_key#scrub", _rc(r'-----BEGIN (?:(?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?)-----(?:[ \t]*\r?\n[ \t>#*/"' + "'" + r'-]*[A-Za-z0-9+/=:,-]+)*'), "[REDACTED_PRIVATE_KEY]"),
]


def _aws_secret_context(text: str, start: int, end: int) -> bool:
    """patterns.js AWS_SECRET: a random-looking value with "aws" or "secret access key", and "secret", in the 160 characters before it."""
    if not _pv_random(text[start:end], 3, 4.0):
        return False
    window = text[max(0, start - 160):start]
    return _AWS_WORDS_RE.search(window) is not None and _SECRET_WORD_RE.search(window) is not None


PROVIDER_CONTEXT_CHECKS: Dict[str, Any] = {
    "secret:aws_secret_key#scrub": _aws_secret_context,
}
PROVIDER_MATCH_CHECKS.update({
    "secret:openai_key#scrub": _openai_scrub_body,
    "secret:github_token#scrub": lambda v: _pv_random(v[4:], 2, 3.5),
    "secret:private_key#scrub": lambda v: len(v) >= 40,
})
PROVIDER_HINTS.update({
    "secret:openai_key#scrub": ("sk-",),
    "secret:github_token#scrub": ("ghp_", "gho_", "ghu_", "ghs_", "ghr_"),
    "secret:github_token#scrub_pat": ("github_pat_",),
    "secret:zn_api_key": ("zn_",),
    "secret:jwt_token#scrub": (".eyJ",),
    "secret:jwt_token#scrub_signature": (".eyJ",),
    "secret:aws_secret_key#scrub": ("ecret", "ECRET"),
    "secret:private_key#scrub": ("-----BEGIN ",),
})


# ---------------------------------------------------------------------------
# Extra credential forms that only `zn-gate scan` reports (files at rest, not
# agent traffic). Same table as SCAN_SECRET_PATTERNS in rules.js (see the
# comment there); they run after SECRET_PATTERNS and the provider formats, on
# the text those already redacted.
# ---------------------------------------------------------------------------
SCAN_SECRET_PATTERNS: List[Tuple[str, re.Pattern[str], str]] = [
    ("secret:cli_credential_flag", _rc(r"""(?<![A-Za-z0-9_-])(--(?:api[-_]?key|password|passwd|token|secret|access[-_]token|auth[-_]token|client[-_]secret)=["']?)([^\s'"]{8,512})[^\s'"]*(["']?)"""), r'\1[REDACTED_SECRET]\3'),
    # The name is at most 40 characters before the keyword, so each start costs a bounded amount.
    ("secret:credential_assignment", _rc(r"""(?<![A-Za-z0-9_$])(\$?[A-Za-z0-9_]{0,40}?(?:[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd]|[Pp][Aa][Ss][Ss][Ww][Dd]|[Ss][Ee][Cc][Rr][Ee][Tt]|[Tt][Oo][Kk][Ee][Nn]|[Aa][Pp][Ii][_-]?[Kk][Ee][Yy])["']?[ \t]*(?::=|=>|=|:)[ \t]*["'])([^\s'"]{8,512})(["'])"""), r'\1[REDACTED_SECRET]\3'),
]

SCAN_SECRET_VALUE_FILTERS = {
    "secret:cli_credential_flag": _is_non_secret_value,
    # Only values that look machine-generated: labels and messages are not secrets.
    "secret:credential_assignment": _is_non_secret_default,
}

SCAN_SECRET_PREFILTERS: Dict[str, re.Pattern[str]] = {
    "secret:cli_credential_flag": _rc(r"""--(?:api|pass|token|secret|access|auth|client)"""),
    "secret:credential_assignment": _rc(r"""[Pp][Aa][Ss][Ss][Ww]|[Ss][Ee][Cc][Rr][Ee][Tt]|[Tt][Oo][Kk][Ee][Nn]|[Kk][Ee][Yy]"""),
}
