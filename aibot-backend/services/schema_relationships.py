"""
Join relationships between tables, for the SQL-generation prompt.

Many databases (this project's own bundled example included - see
schema_profiles/vsl_staging.json's own note) declare almost no real
FOREIGN KEY constraints: every table only declares its own PRIMARY KEY,
and cross-table references like call_notes.lead_phone or calls.caller_id
are plain TEXT/INTEGER columns with no REFERENCES clause. db_client.py's
live inspector.get_foreign_keys() therefore comes back empty for most or
all tables on a database shaped this way - that alone was never going to
give Gemini anything to join on, which is exactly why joins were being
guessed from column-name similarity before curated relationships existed.

CURATED_RELATIONSHIPS below is loaded from schema_profiles/<active
profile>.json (see services/schema_profiles.py) - the CONVENTION the
CONNECTED database's application code actually uses for joins, written
down once instead of re-guessed by an LLM on every question. Each entry
must cite the schema/migration file it was confirmed against - do not add
one without that kind of evidence; an invented join is worse than none,
since it looks exactly as authoritative to Gemini as a real one. To
support a different database, add a schema_profiles/<db_name>.json file
(see schema_profiles.py's own docstring) rather than editing this module.

db_client.py merges this list with whatever inspector.get_foreign_keys()
/ get_pk_constraint() actually find live in the database (a real,
declared FK always takes precedence in the "declared" vs "convention"
label), so a future migration that finally adds real FK constraints
starts being reported as "declared" with zero code changes needed here.

infer_naming_convention_relationships() below is the fallback for a
database with NO matching profile file at all (see
schema_profiles.get_active_profile's own "zero curated relationships is
not an error" behavior) - a database this project has never been tuned
for. It's a best-effort, clearly-labeled GUESS from column naming
convention alone (never mixed into, or allowed to look as trustworthy
as, a real curated/declared relationship), meant to give Gemini
SOMETHING to join on instead of nothing, not to replace curating real
relationships once a human has time to write a real profile for that
database.
"""

import re
from dataclasses import dataclass

from services import schema_profiles


@dataclass(frozen=True)
class Relationship:
    from_table: str
    from_column: str
    to_table: str
    to_column: str
    note: str
    source: str
    # Defaults to False for every existing entry (the JSON key is
    # optional) - see always_boost_pairs()'s own docstring for what
    # setting this to True actually changes and why it must stay a rare,
    # deliberately-reviewed exception rather than a general knob.
    always_boost: bool = False

    def as_text(self, declared=False):
        kind = "declared FOREIGN KEY" if declared else "convention (no FK constraint declared in the DB)"
        return (
            f"- {self.from_table}.{self.from_column} -> {self.to_table}.{self.to_column} [{kind}]"
            f" - {self.note} (source: {self.source})"
        )


def _load_relationships():
    return [
        Relationship(
            from_table=entry["from_table"].lower(),
            from_column=entry["from_column"],
            to_table=entry["to_table"].lower(),
            to_column=entry["to_column"],
            note=entry["note"],
            source=entry["source"],
            always_boost=entry.get("always_boost", False),
        )
        for entry in schema_profiles.get_active_profile()["relationships"]
    ]


# Computed once at import time - see business_rules.py's BUSINESS_RULES
# for why (same reasoning, same bundled-default-profile guarantee for
# every existing caller/test).
CURATED_RELATIONSHIPS = _load_relationships()


def always_boost_pairs():
    """(from_table, to_table) lowercase pairs whose curated relationship
    entry sets "always_boost": true - a deliberate, per-relationship,
    reviewed exception to schema_retrieval.py's ordinary hub-table
    boosting cap (_MAX_NEIGHBORS_TO_BOOST_FROM).

    Why this exists: a live check (2026-09-30) found "which health coach
    has the most conversions?" was never actually fixed by ordinary
    relationship-aware boosting, despite this project's own prior
    documentation claiming it was (see schema_retrieval.py's
    _boost_via_relationships docstring history). `leads` has 8 curated
    relationships - over the hub-table cap - so it has ALWAYS been
    excluded from acting as a boosting anchor, for this question exactly
    as much as any other leads-anchored question. The question only ever
    appeared to work because users.role's real sampled data happens to
    literally contain the string 'health_coach', an incidental lexical
    match on the word "coach" that has nothing to do with the boosting
    mechanism at all - confirmed by regenerating this profile's schema
    snapshot WITHOUT real sampled values (see that file's own generation
    history) and watching `users` disappear from retrieval entirely.

    A blanket increase to _MAX_NEIGHBORS_TO_BOOST_FROM was rejected: that
    cap exists specifically so an ordinary leads-anchored question does
    NOT drag in all 8 of leads' relationships every time - raising it
    would undo that. Instead, this is a narrow, per-relationship
    allowlist: only a relationship a human has explicitly reviewed and
    marked always_boost=true in its own JSON entry bypasses the cap, and
    only for that one specific (from_table, to_table) pair - every other
    neighbor of a hub table (leads) remains excluded exactly as before.
    Set on leads.hc_user_id -> users.id and leads.assigned_user_id ->
    users.id (schema_profiles/vsl_staging.json) - both are real,
    heavily-used, admin-backend-cited joins (health-coach and telecaller
    assignment) that a plain "which coach/telecaller has the most X"
    question has no other reliable way to reach, since `users`' own
    columns share no vocabulary with "coach"/"telecaller" beyond that one
    incidental sampled value.
    """

    return {(r.from_table, r.to_table) for r in CURATED_RELATIONSHIPS if r.always_boost}


def relevant_relationships(table_names):
    """Relationships where BOTH endpoints are in the given (lowercase)
    table set - so a narrowed/retrieved schema only shows joins that are
    actually usable with the tables currently in context."""

    names = {t.lower() for t in table_names}
    return [
        r for r in CURATED_RELATIONSHIPS
        if r.from_table in names and r.to_table in names
    ]


def relationships_text(table_names=None, declared_fks=None):
    """Render relevant relationships as a text block for the SQL prompt.

    declared_fks: optional iterable of (from_table, from_col, to_table,
    to_column) tuples actually found live via inspector.get_foreign_keys()
    - entries matching one of these render as "declared FOREIGN KEY"
    instead of "convention". Curated entries never override or duplicate
    a live-declared FK; they only fill the gap where none exists.
    """

    rels = CURATED_RELATIONSHIPS if table_names is None else relevant_relationships(table_names)
    if not rels:
        return "(no known join relationships among the tables above)"

    declared = {(d[0].lower(), d[1].lower(), d[2].lower(), d[3].lower()) for d in (declared_fks or [])}
    lines = []
    for r in rels:
        key = (r.from_table, r.from_column, r.to_table, r.to_column)
        lines.append(r.as_text(declared=key in declared))
    return "\n".join(lines)


# ---------------------------------------------------------------------
# Naming-convention inference fallback - for a database with NO curated
# profile at all (see this module's own docstring). Never used when
# CURATED_RELATIONSHIPS already has real entries for the tables in
# question; see db_client.py's own call site for where that gating
# happens.
# ---------------------------------------------------------------------

# "<singular>_id" is the overwhelmingly common Rails/Django/plain-SQL
# convention for a foreign key column name (customer_id -> customers,
# order_id -> orders). Deliberately just this one pattern, not an
# exhaustive stemmer - a guess this module gets wrong is only ever shown
# labeled "unverified", never mixed in as if it were curated/declared, so
# staying conservative (fewer, higher-confidence guesses) matters more
# here than recall.
_FK_COLUMN_RE = re.compile(r"^([a-z][a-z0-9]*)_id$")


def _table_name_variants(table_name):
    """A table's own name, plus the plural<->singular counterpart a
    "<singular>_id" column would be expected to reference (orders <->
    order, category <-> categories) - same two common-English-pattern
    idea schema_retrieval._plural_variants-equivalent logic elsewhere in
    this project already uses, kept local here rather than imported since
    intent_router._plural_variants lives in a module this one doesn't
    otherwise depend on."""

    variants = {table_name}
    if table_name.endswith("ies") and len(table_name) > 4:
        variants.add(table_name[:-3] + "y")
    elif table_name.endswith("y") and len(table_name) > 2:
        variants.add(table_name[:-1] + "ies")
    if table_name.endswith("s") and not table_name.endswith("ss") and len(table_name) > 1:
        variants.add(table_name[:-1])
    else:
        variants.add(table_name + "s")
    return variants


def relationships_from_declared_fks(declared_fks, table_names=None):
    """Build TRUSTED Relationship objects directly from real, live-
    declared PostgreSQL FK constraints (inspector.get_foreign_keys()) -
    the SECOND priority tier (after a curated profile, before naming-
    convention guessing) in relationships_block_for_prompt below.

    Added after a live genericity test (a completely different,
    disposable e-commerce schema, 2026-09-28) found a real bug: a
    database with NO curated schema_profiles/*.json entry had its real,
    Postgres-declared FK constraints silently ignored in favor of
    naming-convention GUESSING, even though a declared FK is strictly
    more trustworthy (Postgres itself enforces it) than any guess.

    declared_fks: iterable of (from_table, from_col, to_table, to_col)
    tuples - exactly the shape db_client._load_schema already collects
    from inspector.get_foreign_keys() for every table it loads.

    table_names: optional (lowercase-insensitive) set to filter to - both
    endpoints must be in the set, same "only show joins usable with the
    tables currently in context" narrowing relevant_relationships()
    already does for curated entries.
    """

    names = {t.lower() for t in table_names} if table_names is not None else None
    seen = set()
    relationships = []
    for from_table, from_col, to_table, to_col in declared_fks or []:
        from_table_l, to_table_l = from_table.lower(), to_table.lower()
        if names is not None and (from_table_l not in names or to_table_l not in names):
            continue
        key = (from_table_l, from_col.lower(), to_table_l, to_col.lower())
        if key in seen:
            continue
        seen.add(key)
        relationships.append(Relationship(
            from_table=from_table_l,
            from_column=from_col,
            to_table=to_table_l,
            to_column=to_col,
            note="a real FOREIGN KEY constraint declared directly in this database's own schema - "
                 "the most trustworthy join available, confirmed by Postgres itself rather than "
                 "guessed or curated.",
            source="live inspector.get_foreign_keys() against the connected database (no curated "
                   "schema_profiles/*.json relationship exists for this table pair yet - see "
                   "schema_profiles.py)",
        ))
    return relationships


def relationships_block_for_prompt(table_names, declared_fks=None, table_columns=None, primary_keys=None):
    """The single, shared 3-tier relationship-text builder for the SQL-
    generation prompt - used by BOTH db_client.py (the full, live schema)
    and schema_retrieval.py's build_focused_schema (a narrowed subset),
    so the SAME priority order applies everywhere the RELATIONSHIPS
    section is built, not just at one call site.

    Priority order, first non-empty tier wins - never mixes tiers for the
    SAME table pair, and never removes a lower tier's own existing
    behavior (relationships_text()/infer_naming_convention_relationships()
    are both called here completely unchanged - see each's own
    docstring):

      1. CURATED (schema_profiles/<db>.json) - a human already confirmed
         these against real application source code. Highest priority,
         unconditionally - unchanged from this project's original design.
      2. Real DECLARED FK constraints (relationships_from_declared_fks) -
         trusted because Postgres itself enforces them, used whenever
         tier 1 has nothing for this table set. This tier is NEW (see
         relationships_from_declared_fks's own docstring for the bug it
         fixes).
      3. Naming-convention INFERENCE (infer_naming_convention_relationships) -
         unchanged fallback, only reached for table pairs tier 2 doesn't
         already cover. Needs table_columns/primary_keys (the live-
         introspected maps only db_client.py's full-schema path has);
         omit both (the default) to skip this tier entirely - e.g. from
         schema_retrieval.py's narrowed-schema path, which never had
         this data available either before this fix.
      4. "(no known join relationships among the tables above)" if none
         of the above found anything at all.
    """

    curated = relevant_relationships(table_names)
    if curated:
        return relationships_text(table_names, declared_fks=declared_fks)

    declared_relevant = relationships_from_declared_fks(declared_fks, table_names)

    inferred = []
    if table_columns is not None and primary_keys is not None:
        inferred = infer_naming_convention_relationships(table_columns, primary_keys)
        if table_names is not None:
            names = {t.lower() for t in table_names}
            inferred = [r for r in inferred if r.from_table in names and r.to_table in names]

    # Never duplicate a table pair already covered by a trusted declared FK.
    declared_pairs = {(r.from_table, r.to_table) for r in declared_relevant}
    declared_pairs |= {(to_t, from_t) for from_t, to_t in declared_pairs}
    inferred_extra = [r for r in inferred if (r.from_table, r.to_table) not in declared_pairs]

    if not declared_relevant and not inferred_extra:
        return "(no known join relationships among the tables above)"

    lines = ["(no curated relationships configured for this database - see schema_profiles.py to add some)"]
    lines.extend(r.as_text(declared=True) for r in declared_relevant)
    if inferred_extra:
        lines.append(
            "(the relationships below have NO declared FK constraint - UNVERIFIED guesses, "
            "inferred only from column naming convention)"
        )
        lines.extend(r.as_text(declared=False) for r in inferred_extra)
    return "\n".join(lines)


def infer_naming_convention_relationships(table_columns, primary_keys):
    """Best-effort join guesses from column naming convention alone, for
    a database this project has no curated profile for.

    table_columns: {lowercase table_name: [lowercase column_name, ...]}
    primary_keys: {lowercase table_name: [lowercase pk column_name, ...]}
    (a "<x>_id" column matching another table's OWN primary key column
    name, not just any column named "id", is required for a guess - see
    below).

    Returns a list of Relationship objects, each tagged with a source
    string that says plainly this is a guess, not a confirmed fact -
    relationships_text()/as_text() render it with the same "convention"
    label real curated conventions get (there is no live-declared FK to
    upgrade it to "declared" either way), but the source line itself is
    what tells a human (or a careful reading of the prompt) this one
    hasn't been verified against real application code the way every
    CURATED_RELATIONSHIPS entry has.

    A column named exactly "id" is never treated as a FROM side (every
    table's own primary key is usually named "id", which would otherwise
    make every table look like it has a self-referencing foreign key to
    itself); "<name>_id" is required.
    """

    table_names = set(table_columns.keys())
    guesses = []

    for table_name, columns in table_columns.items():
        for column in columns:
            if column in (primary_keys.get(table_name) or []):
                continue  # this table's own PK, not a foreign key
            match = _FK_COLUMN_RE.match(column)
            if not match:
                continue
            prefix = match.group(1)

            for candidate_table in table_names:
                if candidate_table == table_name:
                    continue
                if prefix not in _table_name_variants(candidate_table):
                    continue
                candidate_pk = primary_keys.get(candidate_table) or []
                if len(candidate_pk) != 1:
                    continue  # only a single-column PK is safe to guess against
                to_column = candidate_pk[0]
                guesses.append(Relationship(
                    from_table=table_name,
                    from_column=column,
                    to_table=candidate_table,
                    to_column=to_column,
                    note="inferred from naming convention only - unverified, confirm against the "
                         "connected application's own source before trusting this for a precise answer",
                    source="naming-convention inference (no curated schema_profiles/*.json entry exists "
                           "for this database yet - see schema_profiles.py)",
                ))

    return guesses
