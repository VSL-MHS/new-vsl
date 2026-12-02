# Regression tests for services/pii_guard.py - the name-based sensitive-
# column filter added so a database this project has never been tuned
# for doesn't get its passwords/tokens/card numbers sent to Gemini's
# prompt or exposed via generated SQL just because it happens to have a
# column with one of those names.

from services import pii_guard


def test_ordinary_business_columns_are_never_flagged():
    for name in ["phone", "email", "name", "address", "amount", "status", "created_at", "hc_data"]:
        assert not pii_guard.is_sensitive_column(name), f"{name} should not be flagged"


def test_password_and_secret_like_columns_are_flagged():
    for name in ["password", "password_hash", "api_key", "access_token", "secret_key"]:
        assert pii_guard.is_sensitive_column(name), f"{name} should be flagged"


def test_financial_identifier_columns_are_flagged():
    for name in ["credit_card_number", "card_number", "ssn", "bank_account_number", "cvv"]:
        assert pii_guard.is_sensitive_column(name), f"{name} should be flagged"


def test_matching_is_case_insensitive():
    assert pii_guard.is_sensitive_column("PASSWORD")
    assert pii_guard.is_sensitive_column("Api_Key")


def test_filter_sensitive_columns_splits_kept_and_blocked():
    columns = [{"name": "id"}, {"name": "password_hash"}, {"name": "phone"}, {"name": "api_key"}]
    kept, blocked = pii_guard.filter_sensitive_columns("users", columns)

    assert [c["name"] for c in kept] == ["id", "phone"]
    assert blocked == ["password_hash", "api_key"]


def test_filter_sensitive_columns_with_nothing_sensitive_blocks_nothing():
    columns = [{"name": "id"}, {"name": "phone"}, {"name": "email"}]
    kept, blocked = pii_guard.filter_sensitive_columns("leads", columns)

    assert kept == columns
    assert blocked == []
