"""
Blocks high-risk-sensitive columns from ever reaching Gemini's prompt or
being queryable at all - a gap this project has today: whatever tables
are in DB_QUERY_ALLOWED_TABLES gets every one of its columns' names,
types, and sampled distinct values sent to Gemini (an external API) as
part of the SQL-generation prompt (see db_client._load_schema). That's a
deliberate, reasonable choice for THIS project's own schema (leads,
payments, etc. are exactly the business data this assistant exists to
answer questions about) - but "point this app at a different database"
means you can't assume what's in that database. A column that's
obviously a credential/secret/financial-identifier by NAME should never
be introspected, sampled, or exposed, regardless of which database is
connected - not because this app might misuse it, but because there is
no legitimate business-question reason for an LLM prompt to ever see a
password hash or a raw card number, and the blast radius of a mistake
(prompt injection, a misrouted log line, a provider-side incident) is
categorically worse for those columns than for an ordinary business
column.

This is a NAME-based heuristic, not a data-classification system - it
cannot catch a sensitive column named something unexpected, and a
generic module like this never can (see this module's own
SENSITIVE_COLUMN_PATTERNS for the trade-off: conservative enough to
avoid blocking legitimate business columns like `phone`/`email`, which
this project's own connected CRM depends on exposing). Configurable via
PII_GUARD_EXTRA_PATTERNS (extra regex fragments, comma-separated) so an
operator connecting a database with its own naming convention for
something sensitive (e.g. `national_id`, `tax_file_number`) can extend
this without a code change.
"""

import os
import re

# Deliberately narrow: patterns chosen because a column matching one has
# NO legitimate reason to inform a natural-language business answer,
# ever, on any schema - unlike phone/email/name/address, which this
# project's own connected CRM (and most CRMs generally) legitimately
# needs to expose for real business questions ("which lead's phone number
# is X", "email this customer"). A pattern here should only ever be
# something whose presence in an SQL-generation prompt or a query result
# would itself be a security incident, not just "personal data in
# general" - see this module's own docstring.
SENSITIVE_COLUMN_PATTERNS = [
    r"password", r"passwd", r"pwd_hash", r"secret", r"api[_-]?key",
    r"private[_-]?key", r"access[_-]?token", r"refresh[_-]?token",
    r"auth[_-]?token", r"session[_-]?token", r"\bssn\b", r"social[_-]?security",
    r"credit[_-]?card", r"card[_-]?number", r"\bcvv\b", r"\bcvc\b",
    r"bank[_-]?account", r"account[_-]?number", r"routing[_-]?number",
    r"\biban\b", r"\bswift\b",
    # Added by a DB security audit after a live check found this
    # project's own connected schema (services/schema_profiles.py's
    # vsl_staging profile) has users.pass_hash/users.pass_salt - real
    # per-account password hash/salt columns that none of the patterns
    # above actually match ("password"/"pwd_hash" don't cover this
    # project's own "pass_hash"/"pass_salt" spelling). credential_hash/
    # credential_salt are the same audit's generalization for a
    # differently-named but equally sensitive column on another schema.
    r"pass[_-]?hash", r"pass[_-]?salt", r"credential[_-]?hash", r"credential[_-]?salt",
    # Same audit: raw/undocumented blob or payload columns - no business
    # question ever legitimately needs the literal bytes of an uploaded
    # file (media.data, a bytea column) or an unparsed external payload
    # (unmatched_payments.raw_payload, a JSONB column of whatever a
    # payment gateway's webhook happened to send, never reviewed for what
    # PII/financial detail it contains) sent to Gemini or returned in a
    # query result. `\bdata\b` matches only a column literally named
    # "data" (word-boundary on both sides) - it does NOT match a
    # compound identifier like "hc_data" or "data_source", since "_" is a
    # regex word character with no boundary on either side of it.
    r"raw[_-]?payload", r"\bdata\b",
]


def _compiled_patterns():
    patterns = list(SENSITIVE_COLUMN_PATTERNS)
    extra = os.getenv("PII_GUARD_EXTRA_PATTERNS", "")
    patterns += [p.strip() for p in extra.split(",") if p.strip()]
    return re.compile("|".join(patterns), re.IGNORECASE)


_PATTERN = _compiled_patterns()


def is_sensitive_column(column_name):
    """True if this column name matches a known sensitive pattern (see
    SENSITIVE_COLUMN_PATTERNS) - callers should exclude it from both the
    schema description sent to Gemini AND from what generated SQL is
    allowed to reference (defense in depth, same "narrow at the source,
    then re-check independently" idea sql_guard.py's own table allowlist
    already uses)."""

    return bool(_PATTERN.search(column_name))


def _is_binary_column(col):
    """True for a raw-bytes column (Postgres bytea) - the literal contents
    of an uploaded file (e.g. lead_uploads.content) never inform a business
    answer, whatever the column happens to be named. Checked by TYPE rather
    than name so it still holds once DB_QUERY_ALLOWED_TABLES=* exposes
    tables nobody reviewed column by column."""

    return str(col.get("type", "")).upper().startswith(("BYTEA", "BLOB", "BINARY", "VARBINARY"))


def filter_sensitive_columns(table_name, columns):
    """Return (kept_columns, blocked_names) - `columns` is a list of
    dicts with at least a "name" key (the shape SQLAlchemy's
    inspector.get_multi_columns() already returns, and what
    db_client._load_schema iterates). `blocked_names` (lowercase) is
    returned so a caller can also add them to a query-time blocklist
    (see sql_guard.py's own table-allowlist pattern) rather than relying
    solely on omission from the prompt - an omitted column can still be
    guessed and referenced in generated SQL if nothing enforces the
    exclusion at execution time too."""

    kept = []
    blocked = []
    for col in columns:
        if is_sensitive_column(col["name"]) or _is_binary_column(col):
            blocked.append(col["name"].lower())
        else:
            kept.append(col)
    return kept, blocked
