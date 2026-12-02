# ALL-TABLES mode (DB_QUERY_ALLOWED_TABLES=*), added 2026-10-06 on request:
# the assistant must see every table in the schema, including tables created
# after it started, while pii_guard keeps stripping sensitive columns. These
# tests cover the resolution logic with a fake live table list - no real
# table is created or dropped.

from services import db_client, pii_guard


def test_star_exposes_every_live_table(monkeypatch):
    monkeypatch.setenv("DB_QUERY_ALLOWED_TABLES", "*")
    monkeypatch.delenv("DB_QUERY_EXCLUDED_TABLES", raising=False)
    monkeypatch.setattr(db_client, "_list_live_tables", lambda: {"leads", "calls", "settings"})

    assert db_client._resolve_allowed_tables() == {"leads", "calls", "settings"}


def test_star_picks_up_a_table_created_later_without_config_change(monkeypatch):
    monkeypatch.setenv("DB_QUERY_ALLOWED_TABLES", "*")
    monkeypatch.delenv("DB_QUERY_EXCLUDED_TABLES", raising=False)
    live = {"leads"}
    monkeypatch.setattr(db_client, "_list_live_tables", lambda: set(live))

    assert db_client._resolve_allowed_tables() == {"leads"}
    live.add("brand_new_table")
    assert "brand_new_table" in db_client._resolve_allowed_tables()


def test_excluded_tables_stay_hidden_in_star_mode(monkeypatch):
    monkeypatch.setenv("DB_QUERY_ALLOWED_TABLES", "*")
    monkeypatch.setenv("DB_QUERY_EXCLUDED_TABLES", " Settings , webhook_events")
    monkeypatch.setattr(db_client, "_list_live_tables", lambda: {"leads", "settings", "webhook_events"})

    assert db_client._resolve_allowed_tables() == {"leads"}


def test_star_mixed_with_names_is_not_all_tables_mode(monkeypatch):
    # Only a bare "*" opts in - "*,leads" is treated as a literal list, never
    # silently widened to every table.
    monkeypatch.setenv("DB_QUERY_ALLOWED_TABLES", "*,leads")
    monkeypatch.setattr(db_client, "_list_live_tables", lambda: (_ for _ in ()).throw(AssertionError("must not list")))

    assert db_client._resolve_allowed_tables() == {"*", "leads"}


def test_fingerprint_degrades_to_none_when_listing_tables_fails(monkeypatch):
    monkeypatch.setenv("DB_QUERY_ALLOWED_TABLES", "*")

    def boom():
        raise RuntimeError("db down")

    monkeypatch.setattr(db_client, "_list_live_tables", boom)
    assert db_client._compute_schema_fingerprint() is None


def test_binary_columns_are_blocked_whatever_their_name():
    columns = [
        {"name": "content", "type": "BYTEA"},
        {"name": "file_name", "type": "TEXT"},
        {"name": "note", "type": "TEXT"},
    ]
    kept, blocked = pii_guard.filter_sensitive_columns("lead_uploads", columns)

    assert blocked == ["content"]
    assert [c["name"] for c in kept] == ["file_name", "note"]
