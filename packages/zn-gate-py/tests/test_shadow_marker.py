"""The marker `zn env shadow` writes into a database URL is not a secret; a real password still is."""
from zn_gate.rules import redact_secrets


def _sanitized(text: str) -> str:
    return redact_secrets(text)[0]


def test_shadow_marker_in_a_database_url_is_clean():
    for text in (
        "DATABASE_URL=postgres://user:__ZN_DATABASE_URL_PASSWORD__@db.example.com/app",
        "mysql://app:__ZN_DB2_PASSWORD_1__@db.example.com",
        "redis://app:__ZN_R_PASSWORD__@cache.example.com",
    ):
        assert _sanitized(text) == text, text


def test_a_real_password_or_a_near_marker_is_still_found():
    fake = "ZnTestFakePw42x"
    for text in (
        f"postgres://app:{fake}@db.example.com/app",
        f"postgres://app:__ZN_DB_PASSWORD__{fake}@db.example.com/app",
        f"postgres://app:{fake}__ZN_DB_PASSWORD__@db.example.com/app",
        "postgres://app:__zn_db_password__@db.example.com/app",
        "postgres://app:__ZN_db_password__@db.example.com/app",
        "postgres://app:__ZN___PASSWORD@db.example.com/app",
        "postgres://app:__ZN_DB-PASSWORD__@db.example.com/app",
        "postgres://app:__ZN_DB_PASSWORD_@db.example.com/app",
        "postgres://app:_ZN_DB_PASSWORD__@db.example.com/app",
        f"postgres://app:__ZN_DB_PASSWORD__:{fake}@db.example.com/app",
    ):
        assert "REDACTED_DB_PASSWORD" in _sanitized(text), text
