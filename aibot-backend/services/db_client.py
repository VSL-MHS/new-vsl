"""
Talks to the Supabase Postgres database - connection, schema introspection,
and query execution only. No Gemini calls and no SQL safety validation live
here; sql_guard.py owns that, kept separate so this module stays a plain,
independently-testable "talk to Postgres" layer, and db_query_service.py
owns the orchestration between the two.

Connecting here should be a dedicated READ-ONLY Postgres role, not the
default Supabase "postgres" superuser - see the read-only role setup in
the project plan. This module can't enforce that (a connection string is
just a connection string), so it logs a startup warning if the configured
user looks like the superuser, but the real enforcement is sql_guard.py's
structural validation plus whatever the DB role actually grants.
"""

import hashlib
import logging
import os
import threading
import time
from urllib.parse import quote_plus

from sqlalchemy import create_engine, inspect, text

from services import business_rules, jsonb_schema, pii_guard, schema_profiles, schema_relationships

logger = logging.getLogger("uvicorn")

DB_SCHEMA_NAME = os.getenv("DB_SCHEMA_NAME", "public")
DB_QUERY_ROW_LIMIT = int(os.getenv("DB_QUERY_ROW_LIMIT", "100"))
DB_QUERY_TIMEOUT_MS = int(os.getenv("DB_QUERY_TIMEOUT_MS", "5000"))
DB_SCHEMA_CACHE_TTL = int(os.getenv("DB_SCHEMA_CACHE_TTL", "600"))

# RUNTIME SCHEMA ADAPTATION - see this module's own module docstring
# addendum below _load_schema() for the full design. In short: waiting
# the full DB_SCHEMA_CACHE_TTL (10 minutes by default) to notice a DBA
# added a table/column is too slow for "ask about it right after it
# appears" to feel like it actually works, but re-running the FULL
# _load_schema() (per-table distinct-value sampling, date-range queries,
# PK/FK introspection) on every request would be real, unnecessary DB
# load - especially at 100+ tables. DB_SCHEMA_FINGERPRINT_TTL is the
# compromise: a CHEAP check (one query against information_schema.
# columns, scoped to only the already-allowed tables - no per-table
# extra queries) runs at most this often; a full reload only actually
# happens when that cheap check finds the fingerprint changed, or the
# outer DB_SCHEMA_CACHE_TTL elapses as an unconditional safety net
# regardless of the cheap check. Deliberately much shorter than
# DB_SCHEMA_CACHE_TTL - configurable for a deployment that wants schema
# changes noticed faster/slower, or effectively disabled (0) to fall back
# to the exact original TTL-only behavior.
DB_SCHEMA_FINGERPRINT_TTL = int(os.getenv("DB_SCHEMA_FINGERPRINT_TTL", "20"))

# The session timezone every read-only query below runs under - governs
# how a timestamptz column is interpreted by CURRENT_DATE/CURRENT_
# TIMESTAMP/EXTRACT/DATE_TRUNC/casts-to-date in GENERATED SQL (Postgres
# always stores a timestamptz as a UTC instant regardless of this
# setting - this only changes how that instant is DISPLAYED/bucketed for
# a query that doesn't pin its own explicit `AT TIME ZONE`). Defaults to
# this business's own timezone (this connection's default session
# timezone was found to be plain UTC, which silently answered an "hour
# of day"/"today"/"this month" question in UTC rather than the actual
# business's own calendar day - e.g. a question asked at 11pm IST landed
# on the WRONG calendar date under UTC) - configurable
# (DB_QUERY_TIMEZONE) for a deployment in a different region.
DB_QUERY_TIMEZONE = os.getenv("DB_QUERY_TIMEZONE", "Asia/Kolkata")


def _resolve_allowed_tables():
    """The tables the Gemini SQL-generation path is permitted to even see,
    re-resolved on every schema reload (see _load_schema's own caller,
    _ensure_schema_loaded - this is cheap: env var parsing plus
    schema_profiles.get_active_profile()'s own already-mtime-cached read,
    not a second live DB call).

    Resolution order, first non-empty result wins - a DB SECURITY AUDIT
    finding fixed this function's previous behavior (a bare module-level
    constant that silently meant "no restriction, expose every table"
    whenever DB_QUERY_ALLOWED_TABLES was unset or commented out in
    backend/.env, which is exactly the state a real deployment was found
    running in - see [[db_security_audit_2026-09-28]]):

      1. DB_QUERY_ALLOWED_TABLES env var - an explicit operator override,
         same syntax/behavior as before this audit.
      2. The active schema profile's own curated "allowed_tables" list
         (schema_profiles/<profile>.json - see schema_profiles.py) - the
         SAME per-database, source-grounded config file business_rules.py
         and schema_relationships.py already read from, rather than a
         second config surface to keep in sync.
      3. Nothing. An unconfigured database (no env var, no profile, or a
         profile with an empty/missing allowed_tables list) exposes ZERO
         tables to Gemini's SQL-generation prompt, not every table it
         happens to contain - _load_schema() below always applies this
         result as a filter now (never skips filtering just because it
         came back empty), so a missing config fails closed (no
         DATABASE_QUERY answers until someone configures it) instead of
         silently exposing an unreviewed table.
    """

    from_env = {
        name.strip().lower()
        for name in os.getenv("DB_QUERY_ALLOWED_TABLES", "").split(",")
        if name.strip()
    }
    if from_env == {"*"}:
        # ALL-TABLES mode: an explicit operator opt-in (never the default -
        # the fail-closed rule above still holds when nothing is set) to
        # expose every table in DB_SCHEMA_NAME, re-listed live on every
        # call, so a table created later is picked up by the next
        # fingerprint check (DB_SCHEMA_FINGERPRINT_TTL) with no config
        # change. pii_guard still strips sensitive columns from each one.
        return _list_live_tables() - _excluded_tables()
    if from_env:
        return from_env

    profile_tables = schema_profiles.get_active_profile().get("allowed_tables") or []
    return {name.strip().lower() for name in profile_tables if name.strip()}


def _excluded_tables():
    """DB_QUERY_EXCLUDED_TABLES - tables kept hidden even in ALL-TABLES
    mode (comma-separated, case-insensitive)."""

    return {
        name.strip().lower()
        for name in os.getenv("DB_QUERY_EXCLUDED_TABLES", "").split(",")
        if name.strip()
    }


def _list_live_tables():
    """Every ordinary/partitioned table currently in DB_SCHEMA_NAME, lowercase.
    One cheap catalog query - views are left out, same as
    inspector.get_table_names() in _load_schema."""

    with get_engine().connect() as conn:
        result = conn.execute(
            text(
                "SELECT table_name FROM information_schema.tables "
                "WHERE table_schema = :schema AND table_type = 'BASE TABLE'"
            ),
            {"schema": DB_SCHEMA_NAME},
        )
        return {row.table_name.lower() for row in result}


class DatabaseError(Exception):
    """Base class for problems raised by this module."""


class DatabaseConnectionError(DatabaseError):
    """Raised when the database connection isn't configured or can't be reached."""


class DatabaseQueryError(DatabaseError):
    """Raised when an already-validated query fails to execute."""


class DatabaseQuerySqlError(DatabaseQueryError):
    """Raised specifically when execution failed because the GENERATED SQL
    ITSELF was invalid against the real database - an unknown column/
    table/function, a type mismatch, an ambiguous reference - identified
    by Postgres' own SQLSTATE error class '42' (syntax_error_or_access_
    rule_violation), never by matching on the error message's text.

    This is the class of failure a corrective retry (same mechanism
    sql_guard.SqlValidationError already triggers - see db_query_service.
    _resolve_sql_and_rows) can plausibly FIX by regenerating the SQL with
    the real error fed back, unlike a connection failure or resource
    exhaustion, which retrying with different SQL text cannot fix. Before
    this distinction existed, EVERY execution failure (a hallucinated
    column name exactly as much as a dropped connection) fell straight to
    FALLBACK_ANSWER with zero retry - increasingly likely to matter as a
    connected schema grows large enough that Gemini occasionally
    references a plausible-sounding but nonexistent column."""


class DatabaseQueryTimeoutError(DatabaseQueryError):
    """Raised specifically when the query hit statement_timeout
    (DB_QUERY_TIMEOUT_MS), not some other execution failure - kept as
    its own subclass (not just a differently-worded DatabaseQueryError)
    so db_query_service can tell a caller "that took too long, try a
    narrower question" apart from a generic "something went wrong" and
    log the two outcomes under different [db-timing] kinds instead of
    lumping every failure into one undifferentiated `db_query_failed`."""


# Same module-level cache + lock shape as rag_service.py's FAISS index -
# built once per process and reused, protected against concurrent access.
# RLock (not Lock): _ensure_schema_loaded() holds this while calling
# _load_schema(), which calls get_engine(), which also acquires this same
# lock - a plain Lock would deadlock on that nested acquisition.
_lock = threading.RLock()
_engine = None
_schema_cache = None  # {"description", "tables", "routing_terms", "cached_at"}


def _build_connection_url():
    """Prefer a single SUPABASE_DB_URL; fall back to discrete PG* vars
    (the standard libpq environment variable names) if that isn't set."""

    url = os.getenv("SUPABASE_DB_URL")
    if url:
        return url

    host = os.getenv("PGHOST")
    user = os.getenv("PGUSER")

    if not host or not user:
        return None

    port = os.getenv("PGPORT", "5432")
    password = os.getenv("PGPASSWORD", "")
    database = os.getenv("PGDATABASE", "postgres")
    sslmode = os.getenv("PGSSLMODE", "require")

    return (
        f"postgresql+psycopg2://{quote_plus(user)}:{quote_plus(password)}"
        f"@{host}:{port}/{database}?sslmode={sslmode}"
    )


def _warn_if_privileged_role(user):
    """Best-effort nudge, not a security control: Supabase's pooler prefixes
    the username with the role name (e.g. "postgres.<project-ref>" for the
    default superuser, "readonly_chat_role.<project-ref>" for a dedicated
    role) - if it still looks like the superuser, say so loudly."""

    role_name = user.split(".")[0] if user else ""
    if role_name == "postgres":
        logger.warning(
            "SUPABASE/PG connection is using the 'postgres' superuser, not a dedicated "
            "read-only role. sql_guard.py still blocks writes at the app layer, but the "
            "database itself is not enforcing read-only - see the plan's read-only role "
            "setup SQL to close this gap."
        )


def get_engine():
    """Build (once) and return the cached SQLAlchemy engine.

    Raises DatabaseConnectionError with a user-facing message if no
    connection is configured - mirrors gemini_client._require_api_key()'s
    "clear message, don't crash startup" style.
    """

    global _engine

    if _engine is not None:
        return _engine

    with _lock:
        if _engine is None:
            url = _build_connection_url()
            if not url:
                raise DatabaseConnectionError(
                    "No database connection configured. Set SUPABASE_DB_URL, or "
                    "PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE, in backend/.env"
                )

            user = os.getenv("PGUSER") or ""
            if user:
                _warn_if_privileged_role(user)

            _engine = create_engine(
                url,
                pool_pre_ping=True,
                pool_size=5,
                max_overflow=2,
                connect_args={"connect_timeout": 10},
            )

    return _engine


def ping():
    """Run a trivial query to confirm the database is actually reachable
    right now. Deliberately not get_table_allowlist()/get_schema_terms()
    - those are TTL-cached (DB_SCHEMA_CACHE_TTL), so a health check built
    on them could report "healthy" from stale cached data even if the
    database just went down. Raises DatabaseError (via get_engine() or
    the query itself) on any failure - callers decide what to do with
    that, this only proves or disproves connectivity."""

    engine = get_engine()

    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
    except Exception as error:
        raise DatabaseQueryError(f"Database ping failed: {error}") from error


def _schema_cache_expired():
    if _schema_cache is None:
        return True
    return (time.time() - _schema_cache["cached_at"]) > DB_SCHEMA_CACHE_TTL


def _hash_columns(rows):
    """rows: iterable of (table_name, column_name, data_type) lowercase
    triples. Returns a short, stable digest - the "schema fingerprint"
    both _load_schema() (computed for free from data it already fetched)
    and _fingerprint_changed() (computed via its own cheap, separate
    query) hash the SAME way, so the two are directly comparable."""

    normalized = sorted(f"{t}|{c}|{d}" for t, c, d in rows)
    return hashlib.sha256("\n".join(normalized).encode("utf-8")).hexdigest()


def _compute_schema_fingerprint():
    """Cheap, ad-hoc reload-worthiness check: ONE query against
    information_schema.columns, scoped to ONLY the currently-allowed
    tables (re-resolved fresh, in case the allowlist config itself
    changed) - no per-table extra queries (distinct values, date ranges,
    PK/FK introspection), unlike the real _load_schema(). A table not in
    the allowlist is invisible to this fingerprint too, same as it's
    invisible everywhere else - a schema change to a table this app was
    never going to expose anyway is correctly not a reason to reload.

    Returns None (never raises) on any failure - this is a best-effort
    freshness signal, not a correctness mechanism; a transient hiccup
    here degrades to "assume unchanged, rely on the outer TTL eventually"
    rather than breaking the request in flight."""

    try:
        # Inside the try: in ALL-TABLES mode resolving the allowlist is
        # itself a live query, and that failing must degrade the same way.
        allowed_tables = _resolve_allowed_tables()
        if not allowed_tables:
            return _hash_columns([])

        engine = get_engine()
        with engine.connect() as conn:
            result = conn.execute(
                text(
                    "SELECT table_name, column_name, data_type FROM information_schema.columns "
                    "WHERE table_schema = :schema AND table_name = ANY(:tables)"
                ),
                {"schema": DB_SCHEMA_NAME, "tables": list(allowed_tables)},
            )
            rows = [
                (row.table_name.lower(), row.column_name.lower(), row.data_type.lower())
                for row in result
            ]
    except Exception as error:
        logger.warning(f"Schema fingerprint check failed, assuming unchanged: {error}")
        return None

    return _hash_columns(rows)


def _fingerprint_check_due():
    checked_at = _schema_cache.get("fingerprint_checked_at", 0) if _schema_cache else 0
    return (time.time() - checked_at) > DB_SCHEMA_FINGERPRINT_TTL


def invalidate_schema_cache():
    """Force the NEXT get_schema_description()/get_table_allowlist()/etc.
    call to do a full, fresh _load_schema() - regardless of either TTL.

    Two callers:
      - db_query_service._resolve_sql_and_rows, when the database itself
        rejects generated SQL for referencing an unknown column/table
        (DatabaseQuerySqlError) - a real signal the CACHED schema might
        be stale (a DBA just added/renamed something), not just a model
        hallucination, so the corrective retry that already happens next
        gets a guaranteed-fresh schema to work from instead of repeating
        the same stale one.
      - tests, to deterministically force a reload without waiting on
        either TTL.
    """

    global _schema_cache
    with _lock:
        _schema_cache = None


def _find_date_column(columns):
    """Return the first date/timestamp-typed column name, or None.

    Best-effort heuristic (first match by column type, not by name) - a
    table with several date columns (e.g. bill_date and due_date) only
    gets one checked. Good enough for surfacing "this table doesn't cover
    the period you're asking about" without hardcoding any table's actual
    column name.
    """

    for col in columns:
        type_name = str(col["type"]).lower()
        if "date" in type_name or "timestamp" in type_name:
            return col["name"]
    return None


# Small, bounded set of the actual distinct values a low-cardinality
# character column holds (e.g. a status/category column) - shown inline
# in the schema description below so the SQL-generation prompt can filter
# on the REAL stored spelling/casing (e.g. "overdue") instead of guessing
# one (e.g. "Overdue") and silently matching nothing. A genuinely
# free-text column (name, email, description) will have far more than
# this many distinct values and is silently skipped - no per-column-name
# guessing needed, same "show a fact about the live data instead of
# leaving the model to invent one" idea the date-range annotation below
# already uses for date columns.
MAX_DISTINCT_VALUES = 12


def _is_character_type(sqlalchemy_type):
    type_name = str(sqlalchemy_type).lower()
    return any(marker in type_name for marker in ("char", "text"))


def _is_jsonb_type(sqlalchemy_type):
    return "json" in str(sqlalchemy_type).lower()


def _table_extra_facts(conn, table_name, columns):
    """One combined query per table computing BOTH the date-range
    annotation and every character column's low-cardinality distinct-
    value set, in a single round trip.

    This exists because round-trip COUNT, not per-query complexity, is
    what actually dominates schema-load latency against a remote/hosted
    DB - confirmed live against this project's own Supabase instance,
    where a trivial `SELECT 1` and a real `SELECT DISTINCT ...` both cost
    ~130ms. An earlier version of this annotation issued one query per
    date column PLUS one query per character column, which pushed a full
    schema reload (DB_SCHEMA_CACHE_TTL) past 25 seconds on this project's
    real 22-table schema (43 character columns alone) - a real regression
    introduced while adding the distinct-value annotation, caught and
    fixed the same session via live timing, not just by review. This
    brings a full reload back down to roughly one round trip per table.

    Built as a single SELECT with no FROM clause at the top level - every
    value is instead its own self-contained scalar subquery (each with
    its own FROM/WHERE/LIMIT) - so it always returns exactly one row
    regardless of whether the underlying table is empty, with no
    aggregate-vs-non-aggregate row-count ambiguity to handle.

    Returns (date_range_note: str, column_values: {col_name: [values]}).
    Both come back empty on any failure or if the table has neither a
    date column nor a character column - non-fatal, matching this
    function's own two predecessors' behavior.
    """

    date_column = _find_date_column(columns)
    char_columns = [col for col in columns if _is_character_type(col["type"])]

    select_parts = []
    if date_column is not None:
        select_parts.append(f'(SELECT MIN("{date_column}") FROM "{table_name}") AS date_min')
        select_parts.append(f'(SELECT MAX("{date_column}") FROM "{table_name}") AS date_max')
    for col in char_columns:
        select_parts.append(
            f'(SELECT array_agg(v) FROM (SELECT DISTINCT "{col["name"]}" AS v FROM "{table_name}" '
            f'WHERE "{col["name"]}" IS NOT NULL LIMIT {MAX_DISTINCT_VALUES + 1}) sub) AS "vals__{col["name"]}"'
        )

    if not select_parts:
        return "", {}

    try:
        row = conn.execute(text("SELECT " + ", ".join(select_parts))).mappings().first()
    except Exception:
        return "", {}  # non-fatal - schema description just won't have these facts for this table

    if row is None:
        return "", {}

    date_range_note = ""
    if date_column is not None:
        min_date, max_date = row["date_min"], row["date_max"]
        if min_date is None or max_date is None:
            date_range_note = f" -- {date_column}: no rows"
        else:
            date_range_note = f" -- {date_column} data available from {min_date} to {max_date}"

    column_values = {}
    for col in char_columns:
        values = row.get(f"vals__{col['name']}")
        if values and len(values) <= MAX_DISTINCT_VALUES:
            column_values[col["name"]] = list(values)

    return date_range_note, column_values


# Snake_case column names split into fragments for routing (see below),
# but a lot of columns carry ordinary English stopwords as fragments -
# "is_active"/"is_paid" -> "is", "created_at"/"updated_at" -> "at",
# "paid_by" -> "by". On their own those fragments are pure noise: "is"
# appears in nearly every English question, so paired with a shape phrase
# ("who is the...", "what is the...") it used to drag general-knowledge
# questions ("who is the prime minister of india?") into the database
# route on a bare "is" match. Dropping them from the routing vocabulary
# (the FULL column name is still kept - see column_terms.add(col_name)
# below) makes those questions route to GENERAL_KNOWLEDGE correctly. This
# only affects intent ROUTING, never SQL generation or the schema the
# model sees.
_COLUMN_FRAGMENT_STOPWORDS = frozenset({
    "is", "are", "was", "were", "be", "been", "has", "have", "had",
    "at", "by", "of", "on", "to", "in", "or", "and", "the", "a", "an",
    "as", "for", "with", "from", "no", "not", "id",
})


def _table_pk_and_fks(inspector, table_name):
    """Read this table's real PRIMARY KEY and FOREIGN KEY constraints via
    SQLAlchemy's inspector (read-only catalog metadata, no data touched).

    Non-fatal on any failure - same "a table this can't introspect just
    doesn't get the annotation" tolerance _table_extra_facts already
    uses, since a metadata hiccup on one table shouldn't fail the whole
    schema load. Returns (pk_columns: list[str], fks: list[dict]) where
    each fk dict is {"constrained_columns", "referred_table",
    "referred_columns"} - this database declares almost no real FKs (see
    schema_relationships.py's docstring), so `fks` is empty for most
    tables in practice; schema_relationships.py's curated list is what
    actually fills the gap.
    """

    try:
        pk = inspector.get_pk_constraint(table_name, schema=DB_SCHEMA_NAME)
        pk_columns = list(pk.get("constrained_columns") or [])
    except Exception:
        pk_columns = []

    try:
        fks = inspector.get_foreign_keys(table_name, schema=DB_SCHEMA_NAME)
    except Exception:
        fks = []

    return pk_columns, fks


def _load_schema():
    """Introspect live tables/columns. Not cached forever like the FAISS
    index - unlike documents (which only change via this app's own
    /upload), the Supabase schema can change externally (Studio,
    migrations), so it's re-read after DB_SCHEMA_CACHE_TTL seconds."""

    engine = get_engine()

    try:
        inspector = inspect(engine)
        table_names = inspector.get_table_names(schema=DB_SCHEMA_NAME)

        # ALWAYS filtered now, even when the resolved set is empty (see
        # _resolve_allowed_tables's own docstring) - the previous
        # `if allowed_tables:` guard here is exactly what let an
        # unconfigured deployment silently expose every table, since an
        # empty set used to mean "skip filtering" instead of "nothing is
        # allowed."
        allowed_tables = _resolve_allowed_tables()
        table_names = [name for name in table_names if name.lower() in allowed_tables]

        # get_multi_columns() reflects every table's columns in ONE round
        # trip instead of one per table via get_columns() in a loop -
        # confirmed live against this project's real 22-table schema:
        # get_columns() x22 cost ~13s (each call itself issuing several
        # catalog queries), get_multi_columns() for the same 22 tables
        # cost ~1.5s. This was the single largest contributor to a slow
        # cold schema load, bigger than the per-table _table_extra_facts
        # calls below - fixed the same session those were added in, once
        # live timing showed it was the actual bottleneck.
        all_columns = inspector.get_multi_columns(schema=DB_SCHEMA_NAME)

        lines = []
        table_terms = set()
        column_terms = set()
        declared_fks = []  # (from_table, from_col, to_table, to_col) actually found live
        # Fed to schema_relationships.infer_naming_convention_relationships()
        # as a last-resort fallback, only if this database has NO curated
        # profile entries at all for its loaded tables - see this
        # function's own use of them below the loop.
        table_columns_by_name = {}
        primary_keys_by_table = {}

        blocked_columns = set()  # lowercase names, across every table - see pii_guard.py

        with engine.connect() as conn:
            for table_name in table_names:
                raw_columns = all_columns[(DB_SCHEMA_NAME, table_name)]
                # Sensitive-by-name columns (password/secret/token/SSN/card
                # number/... - see pii_guard.py's own docstring for why
                # this exists and why it's deliberately narrow) never even
                # reach the schema description Gemini sees, and are also
                # collected into blocked_columns for sql_guard.py's own
                # independent, structural re-check at query-validation
                # time (get_blocked_columns() below).
                columns, newly_blocked = pii_guard.filter_sensitive_columns(table_name, raw_columns)
                blocked_columns.update(newly_blocked)
                date_range_note, column_values = _table_extra_facts(conn, table_name, columns)
                pk_columns, fks = _table_pk_and_fks(inspector, table_name)
                lower_col_names = [col["name"].lower() for col in columns]
                table_columns_by_name[table_name.lower()] = lower_col_names
                primary_keys_by_table[table_name.lower()] = [c.lower() for c in pk_columns]
                for fk in fks:
                    referred_table = fk.get("referred_table")
                    constrained = fk.get("constrained_columns") or []
                    referred = fk.get("referred_columns") or []
                    for from_col, to_col in zip(constrained, referred):
                        declared_fks.append((table_name, from_col, referred_table, to_col))

                column_parts = []
                for col in columns:
                    part = f"{col['name']} {col['type']}"
                    if _is_jsonb_type(col["type"]):
                        # A JSONB column's real structure is invisible to
                        # plain introspection - either show the documented
                        # keys (jsonb_schema.py, copied from the one place
                        # this column is actually written) or an explicit
                        # "don't guess" caveat, never silence.
                        part += f" {jsonb_schema.jsonb_annotation(table_name, col['name'])}"
                    else:
                        distinct_values = column_values.get(col["name"])
                        if distinct_values:
                            # Doubled single quotes, same escaping SQL itself
                            # uses for a literal - keeps a value like "Owner's
                            # Equity" from breaking out of its own quoting in
                            # the displayed schema, and shows the value in
                            # exactly the form a WHERE clause would need to
                            # write it.
                            escaped_values = (value.replace("'", "''") for value in distinct_values)
                            values_text = ", ".join(f"'{value}'" for value in escaped_values)
                            part += f" [values: {values_text}]"
                        elif _is_character_type(col["type"]):
                            # Excluded from column_values either because this
                            # table has no rows yet, or (far more likely on a
                            # real production table - see db_query_service's
                            # own diagnostic notes) because it has MORE than
                            # MAX_DISTINCT_VALUES distinct values. Either way,
                            # silently showing nothing here is exactly what
                            # previously let Gemini guess a spelling/casing
                            # variant that silently matches zero rows - so
                            # every excluded character column gets an
                            # explicit "don't guess" flag instead of nothing.
                            part += (
                                " [values not listed - either free text, or more than "
                                f"{MAX_DISTINCT_VALUES} distinct values; do NOT guess an exact "
                                "spelling/casing - prefer a case-insensitive ILIKE match, or say "
                                "the exact value is uncertain]"
                            )
                    column_parts.append(part)
                column_descriptions = ", ".join(column_parts)
                pk_note = f" [PRIMARY KEY: {', '.join(pk_columns)}]" if pk_columns else ""
                lines.append(f"Table {table_name}({column_descriptions}){date_range_note}{pk_note}")

                lower_name = table_name.lower()
                table_terms.add(lower_name)
                # Naive singular (strip a trailing "s") so a question about
                # "student 3" or "the student" still matches a "students"
                # table - doesn't handle irregular plurals (e.g. "children"),
                # but covers ordinary table-naming conventions.
                if lower_name.endswith("s") and len(lower_name) > 1:
                    table_terms.add(lower_name[:-1])

                for col in columns:
                    col_name = col["name"].lower()
                    column_terms.add(col_name)
                    # Also add each snake_case part on its own ("cost_price"
                    # -> "cost", "price") - a real question says "cost" or
                    # "price", never the literal column identifier, so
                    # without this a column can exist in the schema and still
                    # never match a natural-language question about it. Pure
                    # string splitting, not tied to any specific column name.
                    if "_" in col_name:
                        column_terms.update(
                            part for part in col_name.split("_")
                            if part and part not in _COLUMN_FRAGMENT_STOPWORDS
                        )

    except Exception as error:
        raise DatabaseConnectionError(f"Could not read the database schema: {error}") from error

    lower_table_names = {name.lower() for name in table_names}
    # Relationships/business rules are appended here, for the FULL set of
    # loaded tables, so get_schema_description() stays the one call every
    # existing caller (and every test that monkeypatches it) already
    # relies on - schema_retrieval.py narrows this same combined text
    # per-question rather than requiring a second, separately-cached
    # live DB call (see its own module docstring for why that matters:
    # a second live call here wouldn't be covered by the same
    # get_schema_description()/get_table_allowlist() monkeypatches this
    # project's test suite already uses everywhere else).
    # If this database's active profile (see schema_profiles.py) has no
    # curated relationship at all touching any of its loaded tables - the
    # profile is missing, or it exists for a different database's schema
    # shape - fall back to a clearly-labeled naming-convention GUESS
    # instead of silently telling Gemini there are no joins to use at all.
    # Never runs when even one curated relationship matches: a database
    # this project HAS been tuned for keeps using only its real, sourced
    # curated data, never a mix of curated and guessed.
    relationships_block = schema_relationships.relationships_block_for_prompt(
        lower_table_names,
        declared_fks=declared_fks,
        table_columns=table_columns_by_name,
        primary_keys=primary_keys_by_table,
    )
    business_rules_block = business_rules.rules_text(lower_table_names)
    description = "\n".join(lines) if lines else "(no tables found)"
    description += f"\n\nRELATIONSHIPS:\n{relationships_block}"
    description += f"\n\nBUSINESS RULES (apply these when relevant - they encode logic the schema itself cannot show):\n{business_rules_block}"

    return {
        "description": description,
        "tables": lower_table_names,
        # Vocabulary intent_router.py uses to recognize a database
        "routing_terms": {"tables": table_terms, "columns": column_terms},
        "blocked_columns": blocked_columns,
        # Real, live-declared FK constraints (inspector.get_foreign_keys())
        # collected above - exposed via get_declared_foreign_keys() so
        # schema_retrieval.py's build_focused_schema can ALSO trust them
        # for relationship-aware table-selection boosting on a narrowed
        # schema, not just for the full-schema RELATIONSHIPS text this
        # module already builds above (relationships_block_for_prompt).
        "declared_fks": declared_fks,
        # Same table_columns_by_name/primary_keys_by_table this function
        # already built above for its own full-schema relationships_block_
        # for_prompt() call - exposed via get_table_columns_and_primary_
        # keys() so schema_retrieval.py's bounded local expansion can reuse
        # them too, with zero extra computation or DB round trips.
        "table_columns": table_columns_by_name,
        "primary_keys": primary_keys_by_table,
        "cached_at": time.time(),
        # Computed via the SAME cheap information_schema.columns query
        # _compute_schema_fingerprint() uses for its own periodic check -
        # one extra lightweight query here (negligible next to the many
        # per-table extra-facts queries this function already just did),
        # so a fresh full load and a later cheap check are guaranteed
        # directly comparable (never computed two different ways that
        # could drift out of sync and false-positive "changed" forever).
        "fingerprint": _compute_schema_fingerprint(),
        "fingerprint_checked_at": time.time(),
    }


def _ensure_schema_loaded():
    """RUNTIME SCHEMA ADAPTATION - three tiers, cheapest first:

    1. No cache yet, or DB_SCHEMA_CACHE_TTL elapsed: full reload
       unconditionally (original behavior, unchanged - the ultimate
       safety net that guarantees eventual consistency even if the cheap
       check below were ever wrong).
    2. Cache still fresh, but DB_SCHEMA_FINGERPRINT_TTL has elapsed since
       the last cheap check: run the cheap fingerprint query. If it
       matches the cached one, just record that we checked (no full
       reload) - this is the common case, keeping ordinary request
       latency unaffected. If it DIFFERS, a table/column genuinely
       changed - do the full reload right away instead of waiting for
       the outer TTL, so "add a table, ask about it" works within
       DB_SCHEMA_FINGERPRINT_TTL seconds, not DB_SCHEMA_CACHE_TTL.
    3. Neither TTL elapsed: reuse the cached schema as-is, zero DB round
       trips - identical to the original TTL-only behavior for every
       request that lands inside the fingerprint-check window.
    """

    global _schema_cache

    with _lock:
        if _schema_cache_expired():
            _schema_cache = _load_schema()
        elif _fingerprint_check_due():
            new_fingerprint = _compute_schema_fingerprint()
            _schema_cache["fingerprint_checked_at"] = time.time()
            if new_fingerprint is not None and new_fingerprint != _schema_cache.get("fingerprint"):
                logger.info("Schema fingerprint changed - reloading schema now instead of waiting for the full TTL.")
                _schema_cache = _load_schema()

    return _schema_cache


def get_schema_description():
    """Return a text block describing every table/column - what goes into
    the Gemini SQL-generation prompt."""

    return _ensure_schema_loaded()["description"]


def get_table_allowlist():
    """Return the cached set of lowercase table names sql_guard.py checks
    generated SQL against."""

    return _ensure_schema_loaded()["tables"]


def get_schema_terms():
    """Return {"tables": set[str], "columns": set[str]} derived from the
    live schema - the vocabulary intent_router.py uses to recognize a
    database-shaped question without any table/column name being
    hardcoded in Python. Updates automatically as tables/columns change,
    same TTL cache as get_schema_description()."""

    return _ensure_schema_loaded()["routing_terms"]


def get_blocked_columns():
    """Return the lowercase set of column names pii_guard.py excluded
    from the schema description (across every loaded table) - sql_guard.
    validate_and_limit's own independent re-check (see its
    blocked_columns parameter) uses this so an omitted column can't
    still be queried if generated SQL somehow references it anyway.

    Deliberately does NOT trigger its own fresh schema load the way
    get_schema_description()/get_table_allowlist() do (no
    _ensure_schema_loaded() call here) - this is always called
    immediately after one of those two in the real request path, which
    already guarantees a fresh cache by the time this runs, so a second,
    independent round trip here would be pure waste. Returns an empty set
    on a cold/expired cache instead of loading one itself - a caller that
    genuinely needs this populated should call get_schema_description()
    or get_table_allowlist() first (as db_query_service.py's own caller
    already does)."""

    if _schema_cache_expired():
        return set()
    return _schema_cache.get("blocked_columns", set())


def get_schema_fingerprint():
    """Return the cached schema fingerprint (the same digest the runtime
    schema adaptation compares - see _compute_schema_fingerprint), or None
    on a cold/expired cache or when the last fingerprint check failed.

    Same lazy, no-fresh-load contract as get_blocked_columns() - call
    get_schema_description()/get_table_allowlist() first, as the real
    request path always does. Consumed by services/semantic_planner.py so a
    cached semantic plan is keyed to the schema it was planned against and
    is never reused after a table/column change."""

    if _schema_cache_expired():
        return None
    return _schema_cache.get("fingerprint")


def get_declared_foreign_keys():
    """Return the list of (from_table, from_col, to_table, to_col) tuples
    for every real, live-declared FK constraint found across every loaded
    table (inspector.get_foreign_keys()) - same lazy, no-fresh-load
    contract as get_blocked_columns() above (call get_schema_description()/
    get_table_allowlist() first to guarantee a warm cache).

    Consumed by schema_retrieval.py's build_focused_schema so a narrowed
    schema's own relationship-aware table-selection boosting can also
    trust real declared FKs, not only the curated schema_profiles.py
    relationship list - see schema_relationships.relationships_from_
    declared_fks's own docstring for the live genericity-test bug this
    closes."""

    if _schema_cache_expired():
        return []
    return _schema_cache.get("declared_fks", [])


def get_table_columns_and_primary_keys():
    """Return (table_columns, primary_keys): dict[lowercase table name ->
    list[lowercase column name]] and dict[lowercase table name ->
    list[lowercase PK column name]], for every loaded table - the exact
    same data _load_schema() already computes for its own full-schema
    relationships_block_for_prompt() call, just also exposed here. Same
    lazy, no-fresh-load contract as get_declared_foreign_keys() above.

    Consumed by schema_retrieval.py's bounded local expansion (see
    select_relevant_tables' own docstring) as the LOWEST-confidence,
    last-resort source for its naming-convention-inferred fallback tier -
    only used to fill remaining room once a stronger signal (real
    lexical relevance, or a curated/declared-FK relationship) has already
    triggered expansion, never as a reason to expand on its own."""

    if _schema_cache_expired():
        return {}, {}
    return _schema_cache.get("table_columns", {}), _schema_cache.get("primary_keys", {})


# Postgres' SQLSTATE for "canceled due to statement timeout" - the one
# outcome execute_readonly_query needs to tell apart from every other
# execution failure. Checked via the DBAPI exception's own `pgcode`
# (psycopg2 sets this from the server's real SQLSTATE), not by matching
# on error message text, which varies by locale/driver and is not a
# contract this code should depend on.
_PG_QUERY_CANCELED_SQLSTATE = "57014"


def _sqlstate(error):
    """The Postgres SQLSTATE of a driver error. psycopg 3 (what this service runs on) exposes it as `.sqlstate`;
    psycopg2 called it `.pgcode`. Reading only the old name meant NO database error was ever recognised - not a
    timeout, and not an invalid-SQL error - so the corrective retry for SQL the database rejected (a wrong GROUP BY,
    an unknown column) never ran and the person just got "I couldn't answer that"."""
    orig = getattr(error, "orig", None)
    return getattr(orig, "sqlstate", None) or getattr(orig, "pgcode", None)


def _is_statement_timeout(error):
    return _sqlstate(error) == _PG_QUERY_CANCELED_SQLSTATE


# Postgres SQLSTATE error CLASS (first two digits) for "syntax error or
# access rule violation" - covers undefined_column (42703),
# undefined_table (42P01), undefined_function (42883),
# ambiguous_column (42702), datatype_mismatch (42804), and every other
# code in that class. This is the one class of failure that means "the
# SQL ITSELF was wrong", as opposed to a connection/resource/server-side
# problem regenerating the SQL cannot fix - see DatabaseQuerySqlError's
# own docstring for why that distinction is what decides whether a
# corrective retry is worth attempting.
_PG_SQL_ERROR_CLASS = "42"


def _is_sql_error_class(error):
    code = _sqlstate(error)
    return bool(code) and str(code).startswith(_PG_SQL_ERROR_CLASS)


# Opt-in query-cost guard: unset (default) skips it entirely, so every
# existing deployment's behavior/latency is completely unchanged unless
# an operator explicitly turns this on for their own database. Runs
# `EXPLAIN` (not EXPLAIN ANALYZE - never actually executes the query,
# only asks the planner what it WOULD do) before the real query, and
# rejects anything the planner estimates above this many total rows -
# meant to catch a syntactically-valid-but-wildly-broad generated query
# (e.g. an accidental cross join, or a filter that doesn't narrow a
# genuinely huge table) BEFORE it consumes real database resources for
# the DB_QUERY_TIMEOUT_MS/statement_timeout guard to eventually cancel
# anyway - one extra fast planning round trip instead of one slow (and
# resource-consuming, even if ultimately canceled) real one.
DB_QUERY_MAX_PLAN_ROWS = os.getenv("DB_QUERY_MAX_PLAN_ROWS")


class DatabaseQueryTooExpensiveError(DatabaseQueryError):
    """Raised when DB_QUERY_MAX_PLAN_ROWS is set and the query planner's
    own row estimate for the generated SQL exceeds it - see
    DB_QUERY_MAX_PLAN_ROWS's own comment. Not a class a corrective retry
    should fire on (the SQL may be perfectly correct, just too broad for
    this database's size) - callers should treat this the same way they
    already treat DatabaseQueryTimeoutError: a "try narrowing your
    question" answer, not a generic failure."""


def estimate_query_plan_rows(sql):
    """Return the query planner's own top-level row estimate for `sql`,
    via `EXPLAIN (FORMAT JSON)` - without ever executing it. Returns None
    (never raises) if the plan can't be read for any reason - this is a
    best-effort guard, not a correctness mechanism, so a planner hiccup
    degrades to "skip the check" rather than failing the request."""

    engine = get_engine()
    try:
        with engine.connect() as conn:
            conn.execute(text(f"SET statement_timeout = {DB_QUERY_TIMEOUT_MS}"))
            conn.execute(text("SET TRANSACTION READ ONLY"))
            conn.execute(text(f"SET TIME ZONE '{DB_QUERY_TIMEZONE}'"))
            result = conn.execute(text(f"EXPLAIN (FORMAT JSON) {sql}"))
            plan_json = result.scalar()
        return plan_json[0]["Plan"]["Plan Rows"]
    except Exception:
        return None


def execute_readonly_query(sql):
    """Run already-validated SQL (see sql_guard.validate_and_limit) and
    return the rows as a list of dicts. Blocking/sync - call this via
    run_in_threadpool, the same pattern rag_service.retrieve() uses for
    FAISS search.

    Raises DatabaseQueryTimeoutError (not the plain DatabaseQueryError
    every other failure raises) specifically when DB_QUERY_TIMEOUT_MS was
    hit, so callers can give a "that query was too broad, try narrowing
    it" answer instead of a generic failure message - see this module's
    own DatabaseQueryTimeoutError docstring. Raises DatabaseQueryTooExpensiveError
    if DB_QUERY_MAX_PLAN_ROWS is set and the planner's own estimate for
    this SQL exceeds it (checked BEFORE running the real query - see
    estimate_query_plan_rows). Raises DatabaseQuerySqlError (rather than
    the plain DatabaseQueryError every other execution failure raises)
    specifically when the failure's SQLSTATE says the SQL ITSELF was
    invalid - see that exception's own docstring for why callers may want
    to treat that one as retry-worthy."""

    if DB_QUERY_MAX_PLAN_ROWS:
        estimated_rows = estimate_query_plan_rows(sql)
        if estimated_rows is not None and estimated_rows > int(DB_QUERY_MAX_PLAN_ROWS):
            raise DatabaseQueryTooExpensiveError(
                f"Query planner estimated {estimated_rows:.0f} rows, above the "
                f"DB_QUERY_MAX_PLAN_ROWS={DB_QUERY_MAX_PLAN_ROWS} limit"
            )

    engine = get_engine()

    try:
        with engine.connect() as conn:
            # Belt-and-suspenders alongside the DB role and sql_guard's
            # validation: this session can neither write nor run long.
            conn.execute(text(f"SET statement_timeout = {DB_QUERY_TIMEOUT_MS}"))
            conn.execute(text("SET TRANSACTION READ ONLY"))
            # See DB_QUERY_TIMEZONE's own comment - every generated SQL's
            # CURRENT_DATE/EXTRACT/DATE_TRUNC now resolves against this
            # business's own calendar day/hour, not the connection's
            # plain-UTC default.
            conn.execute(text(f"SET TIME ZONE '{DB_QUERY_TIMEZONE}'"))
            result = conn.execute(text(sql))
            rows = [dict(row) for row in result.mappings().all()]
    except Exception as error:
        if _is_statement_timeout(error):
            raise DatabaseQueryTimeoutError(
                f"Query exceeded the {DB_QUERY_TIMEOUT_MS}ms statement timeout: {error}"
            ) from error
        if _is_sql_error_class(error):
            raise DatabaseQuerySqlError(f"Database query failed: {error}") from error
        raise DatabaseQueryError(f"Database query failed: {error}") from error

    return rows
