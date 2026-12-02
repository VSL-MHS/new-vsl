"""
Validates SQL that Gemini generated before it's ever executed.

A read-only database role (see db_client.py's docstring) is the primary
defense - it can't write no matter what runs. This module is the second,
independent layer: even a manipulated prompt or a compromised role
grant shouldn't be enough on its own, so generated SQL is parsed and
checked structurally rather than trusted as text. The executed string is
always the re-rendered, validated AST - never Gemini's raw output.
"""

import sqlglot
from sqlglot import exp

# Node types that mean this isn't a plain read: writes, DDL, permission
# changes, or anything that isn't a single SELECT.
_FORBIDDEN_NODE_TYPES = (
    exp.Insert, exp.Update, exp.Delete, exp.Drop, exp.Alter, exp.Create,
    exp.Grant, exp.Command, exp.Into, exp.Copy, exp.TruncateTable,
)

# Server-side functions with no business being called from a chat answer,
# even inside an otherwise-plain SELECT.
_FORBIDDEN_FUNCTIONS = {
    "pg_terminate_backend", "pg_cancel_backend", "pg_read_file",
    "pg_read_binary_file", "pg_ls_dir", "lo_import", "lo_export",
    "pg_sleep", "dblink", "dblink_exec",
}


class SqlValidationError(Exception):
    """Raised with a reason suitable for both logging and a corrective retry prompt."""


def _check_single_select(parsed):
    if len(parsed) != 1:
        raise SqlValidationError("Only a single SQL statement is allowed.")

    statement = parsed[0]
    if statement is None or not isinstance(statement, exp.Select):
        raise SqlValidationError("Only a single read-only SELECT statement is allowed.")

    return statement


def _check_no_forbidden_nodes(statement):
    for node in statement.walk():
        node = node[0] if isinstance(node, tuple) else node
        if isinstance(node, _FORBIDDEN_NODE_TYPES):
            raise SqlValidationError(f"'{type(node).__name__}' is not allowed in a read-only query.")

        if isinstance(node, exp.Anonymous) and node.name and node.name.lower() in _FORBIDDEN_FUNCTIONS:
            raise SqlValidationError(f"Calling '{node.name}' is not allowed.")

        if isinstance(node, exp.Func):
            func_name = node.sql_name().lower() if hasattr(node, "sql_name") else ""
            if func_name in _FORBIDDEN_FUNCTIONS:
                raise SqlValidationError(f"Calling '{func_name}' is not allowed.")


def _check_tables_allowed(statement, allowed_tables):
    if allowed_tables is None:
        return

    # A WITH clause's CTE names (e.g. "WITH revenue AS (...) SELECT ...")
    # parse as exp.Table nodes too where they're referenced in the outer
    # query's FROM/JOIN - sqlglot doesn't distinguish "real table" from
    # "name defined earlier in this same query" at the syntax level, so
    # without this exclusion every derived-metric query using a CTE
    # (needed to compute something like profit, which spans several
    # tables) would be incorrectly rejected as touching a disallowed
    # "table" that's actually just its own subquery's alias.
    cte_names = {cte.alias_or_name.lower() for cte in statement.find_all(exp.CTE)}

    for table in statement.find_all(exp.Table):
        # A set-returning function in FROM (jsonb_array_elements(...) AS a) parses as a nameless "table"; it reads
        # nothing of its own, so it is not a table to check.
        if isinstance(table.this, (exp.Func, exp.Anonymous)):
            continue
        # Compare bare table names - schema-qualification handled by the
        # allowlist itself already only containing intended tables.
        name = table.name.lower()
        if name in cte_names:
            continue
        if name not in allowed_tables:
            raise SqlValidationError(
                f"Table '{name}' is not part of the tables this assistant is allowed to read."
            )


# Tables the assistant may read only through ONE row of their key column. adfarmer_docs is Ad Farmer's document store: its
# 'library' row is the ad register (editor, agency, format ...) the assistant needs, but the same table also holds other
# documents (settings, saved chats) that must never be reachable from a chat question.
RESTRICTED_TABLE_KEYS = {"adfarmer_docs": ("key", "library")}


def _check_restricted_tables(statement):
    for table in statement.find_all(exp.Table):
        rule = RESTRICTED_TABLE_KEYS.get(table.name.lower())
        if rule is None:
            continue
        column, wanted = rule
        scope = table.find_ancestor(exp.Select)
        # The key must be pinned by a condition that is ANDed into the WHERE - one under an OR / NOT would not restrict.
        where = scope.args.get("where") if scope is not None else None
        pending = [where.this] if where is not None else []
        found = False
        while pending:
            node = pending.pop()
            if isinstance(node, exp.Paren):
                pending.append(node.this)
            elif isinstance(node, exp.And):
                pending.extend([node.left, node.right])
            elif isinstance(node, exp.EQ):
                for col, lit in ((node.left, node.right), (node.right, node.left)):
                    if (isinstance(col, exp.Column) and col.name.lower() == column
                            and isinstance(lit, exp.Literal) and lit.is_string and lit.this == wanted):
                        found = True
        if not found:
            raise SqlValidationError(
                f"Table '{table.name}' can only be read with {column} = '{wanted}' in the WHERE clause."
            )


def _check_no_blocked_columns(statement, blocked_columns):
    """Reject SQL referencing a column services/pii_guard.py flagged as
    sensitive (password/secret/token/SSN/card number/... by name - see
    its own docstring) - defense in depth alongside that module already
    excluding such columns from the schema description Gemini is shown.
    An omitted column can still be guessed/hallucinated into generated
    SQL; this is the independent, structural re-check (same "narrow at
    the source, then verify independently" shape _check_tables_allowed
    above already uses for the table allowlist) that catches it even
    then.

    blocked_columns: lowercase column-name set, or None/empty to skip
    (e.g. a database with nothing pii_guard flagged)."""

    if not blocked_columns:
        return

    for column in statement.find_all(exp.Column):
        name = column.name.lower()
        if name in blocked_columns:
            raise SqlValidationError(
                f"Column '{name}' is not allowed - it was excluded as a sensitive column."
            )


def _check_no_wildcard_once_columns_are_blocked(statement, blocked_columns):
    """A `SELECT *` / `SELECT table.*` (in the outer query, a subquery, or
    a CTE) can return every column of a table - including one just
    blocked by name in _check_no_blocked_columns above - WITHOUT ever
    producing a literal exp.Column node with that name for that check to
    catch, since a wildcard has no column identifier of its own for it to
    match against. sql_guard has no column-list of its own to resolve a
    wildcard against (see this module's own docstring: deliberately
    decoupled from db_client.py's schema introspection), so once ANY
    column anywhere in the connected schema has been blocked, the only
    safe response to a wildcard is to fail closed and reject it outright
    - this project's own "an incomplete guard is as dangerous as none"
    principle (see pii_guard.py's docstring) applies here too.

    Deliberately does NOT flag `COUNT(*)` (or SUM(*)/etc.) - sqlglot
    parses that Star as the ARGUMENT of an aggregate function
    (exp.Count(this=exp.Star())), never as a member of a Select node's
    own `expressions` list the way a real "give me every column"
    wildcard is. Blocking COUNT(*) too would reject nearly every query
    this app generates, which this fix must not do (see this project's
    own "Do NOT change SQL generation logic" constraint on the audit that
    added this check).
    """

    if not blocked_columns:
        return

    for select_node in statement.find_all(exp.Select):
        for item in select_node.expressions:
            is_wildcard = isinstance(item, exp.Star) or (
                isinstance(item, exp.Column) and isinstance(item.this, exp.Star)
            )
            if is_wildcard:
                raise SqlValidationError(
                    "SELECT * is not allowed once sensitive columns have been excluded from this "
                    "schema - name the specific columns you need instead."
                )


def _apply_row_limit(statement, row_limit, applied_limit):
    """Cap/inject the query's LIMIT. `applied_limit` is what actually gets
    written into the SQL; `row_limit` is the threshold that decides
    whether an existing explicit LIMIT needs touching at all - kept
    separate so a caller can request a probe row above the real cap (see
    validate_and_limit's `probe_extra_row`) without changing what counts
    as "already small enough to leave alone"."""

    existing_limit = statement.args.get("limit")

    if existing_limit is not None:
        try:
            current_value = int(existing_limit.expression.this)
        except (AttributeError, TypeError, ValueError):
            current_value = row_limit + 1  # malformed/non-literal limit - clamp defensively

        if current_value > row_limit:
            statement.set("limit", exp.Limit(expression=exp.Literal.number(applied_limit)))
    else:
        statement.set("limit", exp.Limit(expression=exp.Literal.number(applied_limit)))

    return statement


def validate_and_limit(sql, allowed_tables, row_limit, probe_extra_row=False, blocked_columns=None):
    """Validate Gemini-generated SQL and return a safe, re-rendered query string.

    allowed_tables: lowercase set of table names this query is permitted to
    touch (pass None to skip the table check, e.g. if relying solely on DB
    grants - not recommended, kept only as an escape hatch).

    probe_extra_row: when True, the LIMIT actually written into the SQL is
    row_limit + 1 instead of row_limit (only when the limit would be
    injected/clamped in the first place - a smaller explicit LIMIT the
    model already wrote is still left alone, same as when this is False).
    Lets a caller (db_query_service.py's truncation handling) tell a
    genuinely-complete result (fewer than row_limit rows exist) apart
    from a result that got capped: fetch with probe_extra_row=True, then
    if execution returns row_limit + 1 rows, the caller knows to trim the
    extra one and tell the user the breakdown is incomplete - the SQL
    itself still only ever returns AT MOST row_limit + 1 rows either way,
    so this never weakens the row-count safety limit, it only shifts it
    by exactly one row to make truncation detectable. Defaults to False
    so every existing caller's behavior (and this module's own pre-
    existing test suite, which asserts an exact "LIMIT 100" for
    row_limit=100) is completely unchanged.

    blocked_columns: optional lowercase set of column names to reject if
    referenced anywhere in the query (see pii_guard.py) - independent of
    and in addition to the table allowlist check.

    Raises SqlValidationError with a human-readable reason on any violation,
    including from Gemini producing unparseable SQL.
    """

    try:
        parsed = sqlglot.parse(sql, dialect="postgres")
    except Exception as error:
        raise SqlValidationError(f"Generated SQL could not be parsed: {error}") from error

    statement = _check_single_select(parsed)
    _check_no_forbidden_nodes(statement)
    _check_tables_allowed(statement, allowed_tables)
    _check_restricted_tables(statement)
    _check_no_blocked_columns(statement, blocked_columns)
    _check_no_wildcard_once_columns_are_blocked(statement, blocked_columns)
    applied_limit = row_limit + 1 if probe_extra_row else row_limit
    statement = _apply_row_limit(statement, row_limit, applied_limit)

    return statement.sql(dialect="postgres")
