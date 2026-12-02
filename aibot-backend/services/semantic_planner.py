"""
Semantic Query Planner - one bounded Gemini call, BEFORE SQL generation,
that turns a hard question into a strict, structured plan (metrics,
dimensions, filters, time range, required tables/columns/relationships,
business definitions used, risks, ambiguities).

What this layer is and is NOT:

  * It PROPOSES. It never executes anything and never replaces a security
    layer. Whatever SQL Gemini later writes still goes through
    sql_guard.validate_and_limit (allowlist, blocked columns, read-only,
    row limit, timeout) exactly as before - nothing here touches those.
  * It cannot invent schema. Every table, column, relationship, metric
    source, filter field and business-rule name the plan mentions is
    checked against the real schema / active profile; anything that does
    not exist is dropped and recorded under plan["validation"], blocked
    (PII) columns are dropped, and a table the plan needs that exists in
    the allowlist but was not in the initial retrieval is fed BACK through
    the existing retrieval (schema_retrieval.build_focused_schema(
    force_tables=...)) - which can only add tables already in the
    allowlisted schema text.
  * It never invents a business definition. The prompt tells the planner
    to use ONLY definitions present in the supplied BUSINESS RULES /
    RELATIONSHIPS, to record a documented default as an `assumption`, and
    to report anything else as an `ambiguity`. An ambiguity that an
    applied business rule DOES settle is resolved deterministically
    (apply_documented_definitions); one that stays unresolved at low
    confidence becomes a clarification question, never a guess (decide()).
  * It is cost-bounded. complexity_reasons() is local and free; simple
    questions (counts, lists, lookups, a single plain metric) never call
    Gemini here. Plans are cached per (question, schema fingerprint,
    profile digest), so a repeat ask costs nothing and a schema change
    invalidates the plan. Nothing in this module adds a Gemini call.
  * It fails open. A Gemini error, unparseable output or an unusable plan
    degrades to the pre-planner pipeline (no plan section) - a planning
    problem can cost accuracy on a hard question, never availability.

Nothing in this module names a table, column or business concept from any
particular database. It works from the schema text, relationships and
business rules it is handed; database-specific meaning lives in the
schema profile (schema_profiles/<db>.json).
"""

import copy
import hashlib
import json
import logging
import os
import re
import time
from collections import defaultdict

from services import business_rules, schema_profiles, schema_relationships

logger = logging.getLogger("uvicorn")

# auto (default): plan only questions complexity_reasons() flags.
# always: plan every SQL-backed question. off: never plan (pre-planner behaviour).
SEMANTIC_PLANNER_MODE = os.getenv("SEMANTIC_PLANNER_MODE", "auto").strip().lower()

# A plan depends on the question and the schema STRUCTURE, not on the data,
# so it can live much longer than the 45s question-result cache.
SEMANTIC_PLAN_CACHE_TTL = int(os.getenv("SEMANTIC_PLAN_CACHE_TTL", "3600"))
_PLAN_CACHE_MAX_ENTRIES = 200

# Bound on tables the plan may pull in beyond the initial retrieval.
MAX_PLAN_EXTRA_TABLES = 6

# A business rule that spans MORE tables than this is a broad, cross-cutting
# rule (e.g. "exclude test data" applies to nearly every table). Naming it in
# a plan must not drag all of its tables into the prompt; only narrow,
# concept-specific rules pull their missing tables in.
MAX_RULE_TABLES_TO_PULL = 4

INTENTS = ("lookup", "count", "aggregate", "ranking", "comparison", "ratio", "trend", "explanation", "other")
CONFIDENCES = ("high", "medium", "low")
RISK_TYPES = (
    "fan_out", "many_to_many", "ambiguous_metric", "ambiguous_definition", "ratio", "small_sample",
    "attribution", "aggregation_grain", "multiple_date_columns", "multiple_monetary_columns", "other",
)
MISSING_KINDS = ("table", "column", "definition", "attribution", "other")
VALID_AGGREGATIONS = ("SUM", "COUNT", "COUNT_DISTINCT", "AVG", "MIN", "MAX", "MEDIAN", "RATIO", "NONE")
_NUMERIC_ONLY_AGGREGATIONS = ("SUM", "AVG")
_FANOUT_RISK_TYPES = ("fan_out", "many_to_many")

# validation keys that mean "the planner named something that does not exist"
INVENTED_KEYS = (
    "unknown_tables", "unknown_columns", "unknown_relationships", "invalid_metric_sources",
    "unknown_filter_fields", "unknown_rules",
)

_MAX_LIST = 20


# --------------------------------------------------------------------------
# Complexity (local, free)
# --------------------------------------------------------------------------
#
# Strong signals: a question that asks for a ranking, a comparison, a ratio,
# a change over time, an explanation, a derived marketing/finance metric, or
# a grouped breakdown. These are the shapes where a wrong table, join grain
# or business definition silently changes the number.
#
# Weak signals: a plain money/spend/conversion word. "Show total revenue" or
# "how much revenue was collected today?" is a single aggregate the existing
# pipeline already answers safely; one weak signal alone is NOT complex.
# Two DIFFERENT weak concepts in one question ("payment collected and ad
# spend", "revenue from customers that converted") imply combining data from
# different places, which is complex.

_STRONG_PATTERNS = {
    "ranking": re.compile(
        r"\b(?:rank(?:s|ed|ing)?|top(?:\s+\d+)?|best|worst|highest|lowest|biggest|smallest|largest|"
        r"most(?!\s+recent)|least|fewest)\b", re.IGNORECASE),
    "comparison": re.compile(r"\b(?:compare[sd]?|comparison|versus|vs\.?|difference|differences|differ(?:s|ent)?)\b", re.IGNORECASE),
    "ratio": re.compile(
        r"\b(?:ratio|percent(?:age)?|proportion|share\s+of|"
        r"(?:conversion|close|success|completion|show[- ]?up|attendance|churn|retention|bounce|response|hook|hold)\s+rates?)\b",
        re.IGNORECASE),
    "derived_metric": re.compile(
        r"\b(?:roas|roi|cpl|cpa|cpc|cpm|ctr|cac|ltv|arpu|aov|margin|profit(?:ability)?|"
        r"(?:cost|spend|revenue|sales|income)\s+per\s+\w+)\b", re.IGNORECASE),
    "trend": re.compile(
        r"\b(?:trend(?:s|ing)?|growth|grew|grow(?:ing)?|changes?|changed|increase[sd]?|decrease[sd]?|declin(?:e|ed|ing)|"
        r"dropp?(?:ed)?|over\s+time|(?:month|week|year|quarter)[- ]over[- ](?:month|week|year|quarter))\b", re.IGNORECASE),
    "average": re.compile(r"\b(?:average|avg|mean|median)\b", re.IGNORECASE),
    "explanation": re.compile(r"\b(?:why|how\s+come|what\s+caused|reasons?\s+for|explain)\b", re.IGNORECASE),
    "analysis": re.compile(r"\b(?:perform\w*|efficien(?:t|cy)|attribut\w*)\b", re.IGNORECASE),
}

# "by X" / "per X" / "for each X" - a grouped breakdown, but only when X is
# a recognisable grouping dimension. A bare "by" is far too noisy ("shipped
# by carrier X", "written by the team"). These are generic analytics
# dimensions, not any database's own names.
_GROUPING_RE = re.compile(
    r"\b(?:by|per|for\s+each|for\s+every|across|each|grouped\s+by|split\s+by|breakdown\s+(?:by|of))\s+(?:the\s+|our\s+)?(\w+)",
    re.IGNORECASE,
)
_GROUPING_DIMENSIONS = frozenset({
    "source", "sources", "campaign", "campaigns", "ad", "ads", "adset", "adsets", "channel", "channels",
    "month", "months", "monthly", "week", "weeks", "weekly", "day", "days", "daily", "year", "years", "quarter",
    "quarters", "region", "regions", "category", "categories", "status", "statuses", "coach", "coaches", "agent",
    "agents", "rep", "reps", "product", "products", "customer", "customers", "country", "countries", "city",
    "cities", "type", "types", "team", "teams", "user", "users", "segment", "segments", "cohort", "cohorts",
    "funnel", "funnels", "medium", "platform", "platforms", "creative", "creatives", "owner", "owners",
})

_WEAK_CONCEPTS = {
    "money": re.compile(
        r"\b(?:revenue|sales|income|earnings?|turnover|collections?)\b"
        r"|\bpayments?\s+(?:collected|received|made)\b|\b(?:collected|received)\s+payments?\b"
        r"|\bamount\s+(?:collected|received|paid)\b|\b(?:collected|received)\s+amount\b|\bpayments?\b[^.?!]*\bcollected\b",
        re.IGNORECASE),
    "spend": re.compile(r"\b(?:spend|spent|cost|costs|budget|expenses?)\b", re.IGNORECASE),
    "conversion": re.compile(r"\b(?:conversions?|converted|converts?)\b", re.IGNORECASE),
}


def metric_concepts(question):
    """Which weak metric concepts (money / spend / conversion) the question
    mentions. Exposed so the routing decision is testable."""

    return sorted(name for name, pattern in _WEAK_CONCEPTS.items() if pattern.search(question or ""))


def complexity_reasons(question):
    """Why (if at all) the question needs semantic planning - a list of short
    reason strings, empty for a simple question. Deterministic, no Gemini,
    no DB. See the block comment above for what is strong vs weak."""

    if not question:
        return []
    reasons = [name for name, pattern in _STRONG_PATTERNS.items() if pattern.search(question)]
    for match in _GROUPING_RE.finditer(question):
        if match.group(1).lower() in _GROUPING_DIMENSIONS:
            reasons.append(f"grouping:{match.group(1).lower()}")
            break
    concepts = metric_concepts(question)
    if len(concepts) >= 2:
        reasons.append("multi_concept:" + "+".join(concepts))
    return reasons


def is_complex_question(question):
    return bool(complexity_reasons(question))


def should_plan(question):
    if SEMANTIC_PLANNER_MODE == "off":
        return False
    if SEMANTIC_PLANNER_MODE == "always":
        return True
    return is_complex_question(question)


# --------------------------------------------------------------------------
# Prompt
# --------------------------------------------------------------------------

PLAN_PROMPT = """You are a query analyst for a PostgreSQL database. You do NOT write SQL. Your job is to read the question and the schema below and produce a STRICT JSON plan that a SQL writer will follow.

Use ONLY what is in the SCHEMA, RELATIONSHIPS and BUSINESS RULES below. Never invent a table, a column, a relationship, a business rule or a business definition. The schema and rules determine the domain - do not assume one.

Work out, from the question's actual meaning:
- what is being asked (intent), the entities, the metric(s) and how each is aggregated, the dimension(s) to group by, filters, the time range (which date column, relative or absolute), sorting and limit;
- which business concepts the question uses and how the BUSINESS RULES / RELATIONSHIPS define them. If a rule defines a concept, use exactly that definition and list the rule's exact name in "applied_business_rules" - and include every table that rule needs in "required_tables". If a rule documents a DEFAULT for an ambiguous term, use it and record it in "assumptions".
- the aggregation grain: what one row of the final result represents;
- which tables, columns ("table.column") and relationships ("table.column -> table.column", copied from RELATIONSHIPS) the query needs - only ones that appear below.

Then look for RISKS and record each with a concrete mitigation drawn from the rules/relationships when one exists (name the rule):
fan_out / many_to_many - whenever the query combines two or more tables that are each "one-to-many" against a shared key (for example a parent table with several child tables, or a daily/line-level table joined to an entity-level table), joining raw rows multiplies rows and inflates sums and counts; the mitigation is to pre-aggregate each side per key first, using the matching rule if one exists. Also: ambiguous_metric / ambiguous_definition, ratio (numerator, denominator and what happens at zero), small_sample, attribution (linking one entity to another through an indirect key), aggregation_grain, multiple_date_columns, multiple_monetary_columns.

AMBIGUITY: if the question could mean two different things AND the rules/relationships do not settle it, do NOT choose silently - list it in "ambiguities" (one plain sentence each, naming the candidate "table.column"s) and set "confidence" to "low". If the rules settle it, it is not an ambiguity.
UNANSWERABLE: if the data cannot reliably answer the question (a needed table/column is not in the schema, the business definition is not documented, the attribution is not supported by the data model), set "answerable" to false, explain in "unanswerable_reason", and list each gap in "missing_data" as {{"kind": "table|column|definition|attribution|other", "name": "...", "reason": "..."}}. Only do this when the schema truly lacks it - a metric that can be DERIVED from existing columns is answerable.

Output ONLY one compact JSON object on a single line (no markdown, no indentation). Always include "answerable", "intent" and "confidence". OMIT every other key whose value would be empty (null, "", [] or {{}}).
Keys: answerable (bool), unanswerable_reason, intent (lookup|count|aggregate|ranking|comparison|ratio|trend|explanation|other), business_concepts[], entities[], metrics[{{name, aggregation (SUM|COUNT|COUNT_DISTINCT|AVG|MIN|MAX|MEDIAN|RATIO|NONE), source ("table.column"), definition}}], dimensions[], filters[{{field, operator, value}}], time_range{{type (none|current_month|last_month|last_n_days|between|single_day|all_time|other), column ("table.column"), start, end}}, required_tables[], required_columns[] ("table.column"), required_relationships[], aggregation_grain, sorting, limit (integer), applied_business_rules[], assumptions[], risks[{{type (fan_out|many_to_many|ambiguous_metric|ambiguous_definition|ratio|small_sample|attribution|aggregation_grain|multiple_date_columns|multiple_monetary_columns|other), note, mitigation}}], ambiguities[], missing_data[], confidence (high|medium|low).

SCHEMA:
{schema}

QUESTION: {question}

JSON:"""


def build_plan_prompt(question, focused_schema):
    return PLAN_PROMPT.format(schema=focused_schema, question=question)


# --------------------------------------------------------------------------
# Parsing
# --------------------------------------------------------------------------

_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE | re.MULTILINE)


class PlanParseError(ValueError):
    """The planner's output was not a usable JSON object."""


_MISSING_OPEN_QUOTE_RE = re.compile(r'([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)"\s*:')
_TRAILING_COMMA_RE = re.compile(r",\s*([}\]])")


def _repair_json(text):
    """Fix a missing opening quote on an object key and trailing commas - nothing else."""

    text = _MISSING_OPEN_QUOTE_RE.sub(r'\1"\2":', text)
    return _TRAILING_COMMA_RE.sub(r"\1", text)


def parse_plan_json(raw_text):
    """Extract the JSON object from the model's reply (tolerating a code
    fence or stray prose around it). Raises PlanParseError."""

    if not raw_text or not raw_text.strip():
        raise PlanParseError("empty planner output")
    text = _FENCE_RE.sub("", raw_text.strip()).strip()
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end <= start:
        raise PlanParseError("no JSON object in planner output")
    candidate = text[start:end + 1]
    try:
        obj = json.loads(candidate)
    except json.JSONDecodeError as error:
        # The prompt asks for compact one-line JSON (shorter output = lower
        # latency); in that mode the model occasionally drops the opening
        # quote of a key (`],risks":[...`) or leaves a trailing comma.
        # Repair ONLY those two structural glitches and retry once,
        # locally - never by asking Gemini again (cost).
        try:
            obj = json.loads(_repair_json(candidate))
        except json.JSONDecodeError:
            raise PlanParseError(f"planner output is not valid JSON: {error}") from error
    if not isinstance(obj, dict):
        raise PlanParseError("planner output is not a JSON object")
    return obj


# --------------------------------------------------------------------------
# Relationship index (declared FKs + curated profile + naming convention)
# --------------------------------------------------------------------------

_REL_RE = re.compile(
    r"([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\s*(?:->|=>|→|<->|=|==)\s*([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)",
    re.IGNORECASE,
)


class RelationshipIndex:
    """Every join the system already knows about, from all three trusted-ness
    tiers schema_relationships uses, plus which side of each is the "one"
    side. `edges` holds (many_table, one_table) ONLY where the target column
    is a single-column primary key (so the cardinality is certain); a
    curated/declared/inferred relationship onto a non-unique column is
    recorded in `pairs` (the join is real) but never claimed to be one-to-
    many."""

    def __init__(self, pairs, edges):
        self.pairs = pairs      # {frozenset({(table, col), (table, col)}): tier}
        self.edges = edges      # [(many_table, one_table)]

    def knows(self, a, b):
        return frozenset({a, b}) in self.pairs


_EMPTY_INDEX = RelationshipIndex({}, [])


def build_relationship_index(declared_fks=None, table_columns=None, primary_keys=None):
    pairs, edges = {}, []
    primary_keys = primary_keys or {}

    def add(rel, tier):
        left = (rel.from_table.lower(), rel.from_column.lower())
        right = (rel.to_table.lower(), rel.to_column.lower())
        pairs.setdefault(frozenset({left, right}), tier)
        pk = [c.lower() for c in (primary_keys.get(right[0]) or [])]
        if pk == [right[1]] and right[0] != left[0] and (left[0], right[0]) not in edges:
            edges.append((left[0], right[0]))

    for rel in schema_relationships.CURATED_RELATIONSHIPS:
        add(rel, "curated")
    for rel in schema_relationships.relationships_from_declared_fks(declared_fks):
        add(rel, "declared")
    if table_columns and primary_keys:
        for rel in schema_relationships.infer_naming_convention_relationships(table_columns, primary_keys):
            add(rel, "inferred")
    return RelationshipIndex(pairs, edges)


# --------------------------------------------------------------------------
# Normalisation / validation against the REAL schema
# --------------------------------------------------------------------------

def _str(value, limit=300):
    return value.strip()[:limit] if isinstance(value, str) else ""


def _str_list(value, limit=_MAX_LIST):
    if not isinstance(value, list):
        return []
    return [_str(v) for v in value if isinstance(v, (str, int, float)) and _str(str(v))][:limit]


def _dict_list(value, allowed_keys, limit=_MAX_LIST):
    if not isinstance(value, list):
        return []
    out = []
    for item in value:
        if isinstance(item, dict):
            out.append({k: (_str(str(item[k])) if item.get(k) is not None else None) for k in allowed_keys if k in item})
    return out[:limit]


def _split_column_ref(ref):
    ref = ref.strip().strip('"').lower()
    if "." in ref:
        table, _, column = ref.rpartition(".")
        return table.strip('"'), column.strip('"')
    return None, ref


_QUALIFIED_REF_IN_TEXT_RE = re.compile(r"\b([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\b")
_IDENT_RE = re.compile(r"^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$")

# `name TYPE` pairs in the schema description ("amount NUMERIC, paid BOOLEAN")
_NON_NUMERIC_TYPE_RE = re.compile(
    r"(?<![\w.])([a-z_][a-z0-9_]*)\s+(TEXT|VARCHAR(?:\(\d+\))?|CHAR(?:\(\d+\))?|CHARACTER VARYING|BOOLEAN|DATE|TIMESTAMP(?:TZ)?|UUID|JSONB?)\b(?!\s*\()",
    re.IGNORECASE,
)


def non_numeric_columns(schema_text):
    """{"table.column"} for every column the schema text declares with a
    clearly non-numeric type (text, boolean, date/time, uuid, json). Empty
    for a description it cannot parse - the check that uses it only ever
    flags a column it POSITIVELY knows is non-numeric."""

    found = set()
    if not schema_text:
        return found
    for line in schema_text.splitlines():
        match = re.match(r"^Table (\w+)\((.*)$", line)
        if not match:
            continue
        table = match.group(1).lower()
        for name, _type in _NON_NUMERIC_TYPE_RE.findall(match.group(2)):
            found.add(f"{table}.{name.lower()}")
    return found


class _SchemaView:
    """The real schema, normalised once per plan, with the reference-checking
    helpers normalize_plan needs."""

    def __init__(self, allowed_tables, table_columns, blocked_columns, schema_text):
        self.allowed = {t.lower() for t in (allowed_tables or [])}
        self.columns = {t.lower(): {c.lower() for c in cols} for t, cols in (table_columns or {}).items()}
        self.blocked = {c.lower() for c in (blocked_columns or [])}
        self.non_numeric = non_numeric_columns(schema_text)
        self.all_columns = set().union(*self.columns.values()) if self.columns else set()
        self.vocabulary = self.all_columns | self.allowed | set(self.columns)

    def check_column_ref(self, ref):
        """-> (status, canonical). status in ok | blocked | unknown_table | unknown_column."""

        table, column = _split_column_ref(ref)
        if column in self.blocked:
            return "blocked", None
        if table is not None and self.allowed and table not in self.allowed:
            return "unknown_table", None
        if self.columns:
            if table is not None:
                known = self.columns.get(table)
                if known is not None and column not in known:
                    return "unknown_column", None
            elif column not in self.all_columns:
                return "unknown_column", None
        return "ok", (f"{table}.{column}" if table else column)

    def matches_dimension(self, dimension):
        word = dimension.strip().lower().replace(" ", "_")
        if not word:
            return True
        if not self.vocabulary:
            return True
        candidates = {word, word.rstrip("s"), word + "s"}
        if candidates & self.vocabulary:
            return True
        return len(word) >= 3 and any(word in name or (len(name) >= 3 and name in word) for name in self.vocabulary)


def normalize_plan(raw, allowed_tables=None, table_columns=None, blocked_columns=None, *,
                   relationships=None, rule_names=None, schema_text=None):
    """Coerce a parsed plan into the fixed shape and cross-check every schema
    reference against the REAL schema. Returns a new dict.

    Checked and cleaned (each removal recorded under plan["validation"]):
      * required_tables / required_columns / metric sources / filter fields /
        time-range column / qualified dimensions - must exist, be allowlisted
        and not be a blocked (PII) column;
      * required_relationships - both ends must exist; the pair must be a
        join the system already knows (curated profile, declared FK, or
        naming-convention inference). A pair whose ends exist but that no
        tier lists is kept OUT of the plan as `unverified_relationships`;
      * metric aggregation - must be a real aggregate, and SUM/AVG is
        rejected on a column the schema positively types as non-numeric;
      * applied_business_rules - must be real rule names in the active profile;
      * dimensions - a bare grouping word that matches no column/table name
        is recorded as `unmatched_dimensions` (kept: it may be derived).

    Nothing is raised for a hallucinated name: the SQL Guard is still the
    enforcement point, this keeps the plan (and the SQL prompt built from
    it) honest."""

    view = _SchemaView(allowed_tables, table_columns, blocked_columns, schema_text)
    relationships = relationships or _EMPTY_INDEX
    known_rules = {n.lower() for n in rule_names} if rule_names is not None else None

    v = {key: [] for key in (
        "unknown_tables", "unknown_columns", "blocked_columns_dropped", "unknown_relationships",
        "unverified_relationships", "invalid_metric_sources", "invalid_aggregations", "metrics_without_source",
        "unknown_filter_fields", "unmatched_filter_fields", "unmatched_dimensions", "unknown_rules",
    )}

    intent = _str(raw.get("intent")).lower()
    confidence = _str(raw.get("confidence")).lower()

    # ---- required tables / columns
    required_tables = []
    for name in _str_list(raw.get("required_tables")):
        table = name.lower().strip('"')
        if view.allowed and table not in view.allowed:
            v["unknown_tables"].append(table)
        elif table not in required_tables:
            required_tables.append(table)

    def note_bad_ref(ref, status, unknown_bucket):
        if status == "blocked":
            v["blocked_columns_dropped"].append(ref)
        elif status == "unknown_table":
            v["unknown_tables"].append(_split_column_ref(ref)[0])
        else:
            v[unknown_bucket].append(ref)

    required_columns = []
    for ref in _str_list(raw.get("required_columns")):
        status, canonical = view.check_column_ref(ref)
        if status != "ok":
            note_bad_ref(ref, status, "unknown_columns")
            continue
        if canonical not in required_columns:
            required_columns.append(canonical)
        table = _split_column_ref(canonical)[0]
        if table and table not in required_tables and (not view.allowed or table in view.allowed):
            required_tables.append(table)

    # ---- metrics
    metrics = []
    for item in raw.get("metrics") if isinstance(raw.get("metrics"), list) else []:
        if not (isinstance(item, dict) and _str(item.get("name") or "")):
            continue
        name = _str(item.get("name"))
        aggregation = _str(item.get("aggregation")).upper().replace(" ", "_").replace("-", "_") or "NONE"
        source = _str(item.get("source")) or None
        definition = _str(item.get("definition"), 500) or None

        if aggregation not in VALID_AGGREGATIONS:
            v["invalid_aggregations"].append(f"{name}: {aggregation}")
            aggregation = "NONE"
        if source:
            # A source may be one column ("orders.total"), several
            # ("orders.status, orders.total") or an expression
            # ("a.x / a.y"). Every table.column reference inside it must
            # exist; free text with no reference at all is left alone.
            refs = _QUALIFIED_REF_IN_TEXT_RE.findall(source.lower())
            bad = False
            for table, column in refs:
                status, _canonical = view.check_column_ref(f"{table}.{column}")
                if status != "ok":
                    bad = True
                    note_bad_ref(f"{table}.{column}", status, "invalid_metric_sources")
                    if status != "blocked":
                        v["invalid_metric_sources"].append(f"{table}.{column}")
            if bad:
                source = None
            elif (len(refs) == 1 and aggregation in _NUMERIC_ONLY_AGGREGATIONS
                    and f"{refs[0][0]}.{refs[0][1]}" in view.non_numeric):
                v["invalid_aggregations"].append(f"{name}: {aggregation}({refs[0][0]}.{refs[0][1]}) - column is not numeric")
                aggregation = "NONE"
        if aggregation in ("SUM", "AVG", "MIN", "MAX", "MEDIAN") and not source and not definition:
            v["metrics_without_source"].append(name)
        metrics.append({"name": name, "aggregation": aggregation, "source": source, "definition": definition})

    # ---- filters / time range / dimensions
    filters = []
    for f in _dict_list(raw.get("filters"), ("field", "operator", "value")):
        field = (f.get("field") or "").strip()
        if field and _IDENT_RE.match(field.lower()):
            status, _canonical = view.check_column_ref(field)
            if status == "blocked":
                v["blocked_columns_dropped"].append(field)
                continue
            if status != "ok":
                if "." in field:
                    # a qualified table.column that does not exist is an invented object
                    note_bad_ref(field, status, "unknown_filter_fields")
                    v["unknown_filter_fields"].append(field)
                    continue
                # A BARE name that matches no column is usually a label for a
                # business condition ("conversion_condition"), not a column
                # reference. Kept (it describes the filter), reported to the
                # SQL step as unverified, and NOT counted as invented schema.
                v["unmatched_filter_fields"].append(field)
        filters.append(f)

    time_range = raw.get("time_range")
    if isinstance(time_range, dict):
        time_range = {k: (_str(str(time_range[k])) if time_range.get(k) is not None else None)
                      for k in ("type", "column", "start", "end") if k in time_range}
        column = time_range.get("column")
        if column:
            status, canonical = view.check_column_ref(column)
            if status != "ok":
                note_bad_ref(column, status, "unknown_columns")
                time_range["column"] = None
            else:
                time_range["column"] = canonical
    else:
        time_range = None

    dimensions = []
    for dim in _str_list(raw.get("dimensions")):
        if "." in dim and _IDENT_RE.match(dim.lower()):
            status, canonical = view.check_column_ref(dim)
            if status != "ok":
                note_bad_ref(dim, status, "unknown_columns")
                continue
            dimensions.append(canonical)
            continue
        if not view.matches_dimension(dim):
            v["unmatched_dimensions"].append(dim)
        dimensions.append(dim)

    # ---- relationships
    required_relationships = []
    for text in _str_list(raw.get("required_relationships")):
        match = _REL_RE.search(text)
        if not match:
            v["unverified_relationships"].append(text)
            continue
        left = (match.group(1).lower(), match.group(2).lower())
        right = (match.group(3).lower(), match.group(4).lower())
        ends_real = True
        for table, column in (left, right):
            status, _c = view.check_column_ref(f"{table}.{column}")
            if status != "ok":
                ends_real = False
        if not ends_real:
            v["unknown_relationships"].append(text)
        elif relationships.pairs and not relationships.knows(left, right):
            v["unverified_relationships"].append(text)
        else:
            required_relationships.append(text)

    # ---- business rules named by the plan
    applied = []
    for name in _str_list(raw.get("applied_business_rules")):
        if known_rules is not None and name.lower() not in known_rules:
            v["unknown_rules"].append(name)
        elif name not in applied:
            applied.append(name)

    plan = {
        "answerable": raw.get("answerable") is not False,
        "unanswerable_reason": _str(raw.get("unanswerable_reason"), 500) or None,
        "intent": intent if intent in INTENTS else "other",
        "business_concepts": _str_list(raw.get("business_concepts")),
        "entities": _str_list(raw.get("entities")),
        "metrics": metrics[:_MAX_LIST],
        "dimensions": dimensions,
        "filters": filters,
        "time_range": time_range,
        "required_tables": required_tables[:_MAX_LIST],
        "required_columns": required_columns[:_MAX_LIST * 2],
        "required_relationships": required_relationships,
        "aggregation_grain": _str(raw.get("aggregation_grain"), 300),
        "sorting": _str(raw.get("sorting")) or None,
        "limit": raw.get("limit") if isinstance(raw.get("limit"), int) and not isinstance(raw.get("limit"), bool) and raw.get("limit") > 0 else None,
        "applied_business_rules": applied,
        "assumptions": _str_list(raw.get("assumptions")),
        "risks": [
            {"type": (r.get("type") or "other").lower() if (r.get("type") or "").lower() in RISK_TYPES else "other",
             "note": r.get("note") or "", "mitigation": r.get("mitigation") or ""}
            for r in _dict_list(raw.get("risks"), ("type", "note", "mitigation"))
        ],
        "ambiguities": _str_list(raw.get("ambiguities")),
        "missing_data": [
            {"kind": (m.get("kind") or "other").lower() if (m.get("kind") or "").lower() in MISSING_KINDS else "other",
             "name": m.get("name") or "", "reason": m.get("reason") or ""}
            for m in _dict_list(raw.get("missing_data"), ("kind", "name", "reason"))
        ],
        "confidence": confidence if confidence in CONFIDENCES else "medium",
        "validation": {key: sorted(set(values)) for key, values in v.items()},
    }
    return plan


def invented_schema_objects(plan):
    """Everything in the plan's validation record that names something which
    does not exist (tables, columns, relationships, metric sources, filter
    fields, business rules) - what the golden harness's
    `plan_no_invented_schema` check asserts is empty."""

    validation = (plan or {}).get("validation", {})
    found = []
    for key in INVENTED_KEYS:
        found.extend(validation.get(key, []))
    return found


def validation_warnings(plan):
    """Human-readable lines for the parts of the plan that were discarded or
    could not be verified - shown to the SQL step so it does not build on
    them. Empty for a fully clean plan.

    Names of INVENTED or inaccessible objects (tables, columns, joins onto
    nonexistent columns, rules) are deliberately reported only as counts:
    repeating a hallucinated or non-allowlisted table name into the SQL
    prompt would just invite the model to use it. The names stay in
    plan["validation"] for diagnostics. Only things that DO exist (an
    unverified join between two real columns, a metric or grouping the
    schema could not confirm) are echoed by name."""

    v = plan.get("validation", {})
    lines = []
    tables = len(v.get("unknown_tables", []))
    columns = len(v.get("unknown_columns", [])) + len(v.get("invalid_metric_sources", [])) + len(v.get("unknown_filter_fields", []))
    joins = len(v.get("unknown_relationships", []))
    rules = len(v.get("unknown_rules", []))
    if tables or columns or joins or rules:
        parts = [f"{n} {label}" for n, label in ((tables, "table(s)"), (columns, "column(s)"), (joins, "join(s)"), (rules, "business rule(s)")) if n]
        lines.append("the analysis referenced " + ", ".join(parts) + " that do not exist or are not accessible. Use only what the "
                     "SCHEMA above shows; if the question genuinely needs data that is not in it, output NO_QUERY")
    if v.get("unverified_relationships"):
        lines.append("joins not listed in RELATIONSHIPS (unverified - use only if the schema clearly supports them): "
                     + "; ".join(v["unverified_relationships"]))
    if v.get("invalid_aggregations"):
        lines.append("invalid aggregations: " + "; ".join(v["invalid_aggregations"]))
    if v.get("metrics_without_source"):
        lines.append("metric(s) with no verified source column (find the column in the schema; if none exists, output NO_QUERY): "
                     + ", ".join(v["metrics_without_source"]))
    if v.get("unmatched_dimensions"):
        lines.append("grouping(s) that match no column or table name (derive from the schema or output NO_QUERY): "
                     + ", ".join(v["unmatched_dimensions"]))
    if v.get("unmatched_filter_fields"):
        lines.append("filter label(s) that are not columns (a description of a condition - express it with the real columns and "
                     "BUSINESS RULES, or output NO_QUERY if the schema cannot): " + ", ".join(v["unmatched_filter_fields"]))
    return lines


# --------------------------------------------------------------------------
# Join-grain (fan-out) protection
# --------------------------------------------------------------------------

# Rules whose own text is about join fan-out / pre-aggregation. Matched on
# the rule's wording, not its name, so any database's profile that documents
# such a recipe is picked up.
_FANOUT_RULE_RE = re.compile(r"fan[- ]?out|chasm|pre-?aggregat|multipl(?:y|ies|ied) (?:the )?rows|double[- ]?count", re.IGNORECASE)


def _fanout_rules(required_tables, applied_rule_names, rules):
    required = {t.lower() for t in required_tables}
    applied = {n.lower() for n in applied_rule_names}
    picked = []
    for rule in rules:
        if not _FANOUT_RULE_RE.search(f"{rule.rule} {rule.sql_hint}"):
            continue
        # Relevant when the plan named it, or when the rule governs a join
        # between two or more of the tables this query needs.
        if rule.name.lower() in applied or len(rule.tables & required) >= 2:
            picked.append(rule)
    return picked


def detect_schema_fanout(plan, index):
    """Deterministic fan-out detection from CERTAIN cardinalities only (an
    edge onto a single-column primary key). Returns risk dicts:

      * sibling children - two required tables are each a "many" side of the
        same required parent table: joining both to the parent multiplies
        rows (orders <- order_items and orders <- payments);
      * repeated parent metric - a SUM/AVG metric sourced from a parent
        table while one of its required child tables is also joined: each
        parent row repeats once per child row.

    Not a universal SQL fan-out detector: a join whose cardinality is not
    certain from a primary key is deliberately not judged here."""

    required = set(plan.get("required_tables", []))
    children = defaultdict(set)
    for many, one in index.edges:
        if many in required and one in required:
            children[one].add(many)

    risks = []
    for parent, kids in sorted(children.items()):
        if len(kids) >= 2:
            risks.append({
                "type": "fan_out",
                "note": f"{', '.join(sorted(kids))} are each one-to-many children of {parent}; joining them "
                        f"to {parent} together multiplies rows and inflates sums and counts",
                "source": "schema",
            })
    for metric in plan.get("metrics", []):
        if metric.get("aggregation") not in _NUMERIC_ONLY_AGGREGATIONS or not metric.get("source"):
            continue
        source_table = metric["source"].split(".")[0]
        kids = sorted(c for c in children.get(source_table, ()) if c != source_table)
        if kids:
            risks.append({
                "type": "fan_out",
                "note": f"{metric['aggregation']}({metric['source']}) is taken from {source_table}, which is "
                        f"also joined to its child table(s) {', '.join(kids)}; each {source_table} row repeats "
                        f"once per child row",
                "source": "schema",
            })
    return risks


_GENERIC_FANOUT_MITIGATION = (
    "pre-aggregate each child table to one row per join key in its own CTE/subquery, then join the aggregates"
)


def enrich_risks(plan, index, rules):
    """Add schema-detected fan-out risks (unless the planner already flagged
    fan-out) and attach a mitigation to every fan-out risk: the matching
    business rule / join recipe when the profile has one (its name is also
    recorded in applied_business_rules so it reaches SQL generation),
    otherwise the concrete pre-aggregation instruction. Mutates and returns
    `plan` - only ever called on a freshly normalised plan."""

    risks = plan["risks"]
    planner_flagged = any(r["type"] in _FANOUT_RISK_TYPES for r in risks)
    if not planner_flagged:
        risks.extend({"mitigation": "", **r} for r in detect_schema_fanout(plan, index))

    if any(r["type"] in _FANOUT_RISK_TYPES for r in risks):
        matching = _fanout_rules(plan["required_tables"], plan["applied_business_rules"], rules)
        for name in (r.name for r in matching):
            if name not in plan["applied_business_rules"]:
                plan["applied_business_rules"].append(name)
        for risk in risks:
            if risk["type"] in _FANOUT_RISK_TYPES and not risk["mitigation"]:
                risk["mitigation"] = (
                    "apply business rule(s) " + ", ".join(r.name for r in matching) + " (recipe in the join-grain rules below)"
                    if matching else _GENERIC_FANOUT_MITIGATION
                )
    return plan


# --------------------------------------------------------------------------
# Ambiguity: documented definitions first, clarification only if unresolved
# --------------------------------------------------------------------------

_QUALIFIED_REF_RE = re.compile(r"\b([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\b")

# Risk types that describe a CHOICE between candidate columns/definitions. A
# planner that writes one of these with two named candidates and then simply
# picks one (in `assumptions`, at high confidence) has resolved an ambiguity
# on its own - see apply_documented_definitions.
_AMBIGUITY_RISK_TYPES = ("ambiguous_metric", "ambiguous_definition", "multiple_date_columns", "multiple_monetary_columns")
_MAX_CANDIDATES = 6


def _real_candidates(text, table_columns):
    """Distinct qualified `table.column` references in `text` that exist in
    the schema (every reference is accepted when no schema is given, which is
    only the case in unit tests). A reference to something that does not
    exist is not a candidate: an ambiguity between a real column and an
    invented one is not a real ambiguity."""

    known = {t.lower(): {c.lower() for c in cols} for t, cols in (table_columns or {}).items()}
    found = []
    for table, column in _QUALIFIED_REF_RE.findall((text or "").lower()):
        ref = f"{table}.{column}"
        if ref in found:
            continue
        if known and column not in known.get(table, ()):
            continue
        found.append(ref)
    return found[:_MAX_CANDIDATES]


def _mentions(ref, text):
    return re.search(r"(?<![a-z0-9_.])" + re.escape(ref) + r"(?![a-z0-9_])", text) is not None


def _documented_candidates(candidates, applied_rules):
    """(named_in_a_sql_fragment, named_anywhere): which candidates the applied
    business rules mention BY THEIR QUALIFIED NAME. Deliberately qualified-
    only: a bare word proves nothing - the rule that excludes test data says
    "source = 'test'" without defining what "source" means."""

    hint_text = " ".join(r.sql_hint for r in applied_rules).lower()
    prose_text = " ".join(r.rule for r in applied_rules).lower()
    in_hint = [c for c in candidates if _mentions(c, hint_text)]
    anywhere = [c for c in candidates if c in in_hint or _mentions(c, prose_text)]
    return in_hint, anywhere


def _settled_candidate(candidates, applied_rules):
    """The one candidate the applied rules document as THE definition, or None.
    A candidate in a rule's SQL fragment is the choice the rule makes (its
    prose may discuss the alternative); failing that, exactly one named in the
    prose. Two or more equally documented candidates stay ambiguous."""

    in_hint, anywhere = _documented_candidates(candidates, applied_rules)
    if len(in_hint) == 1:
        return in_hint[0]
    if not in_hint and len(anywhere) == 1:
        return anywhere[0]
    return None


def apply_documented_definitions(plan, rules, table_columns=None):
    """Settle what the profile documents; surface what it does not.

    1. An ambiguity the planner LISTED that names two or more real candidate
       "table.column"s is settled by an applied business rule when exactly one
       candidate is documented as the definition (_settled_candidate). The
       resolution is recorded under `assumptions`.
    2. An ambiguity the planner did NOT list but described in a risk note
       (a risk of an ambiguity type naming two or more real candidates) is
       left alone when ANY business rule that applies to the candidates'
       tables documents at least one of them - the profile has a definition,
       and the SQL step sees that rule whether or not the planner listed it.
       Otherwise the planner chose a column on its own - seen live: a bare
       word ("source") that could be either of two columns (say
       orders.channel or orders.referrer); the planner picked one in
       `assumptions` at high confidence, and the bot answered without telling
       the user, grouping differently from one run to the next. That note
       becomes an ambiguity.
    3. Any unresolved ambiguity that is a CHOICE BETWEEN COLUMNS (case 1 or 2)
       forces confidence to "low", so decide() asks the user instead of
       running SQL. A listed ambiguity without named columns ("'top' could
       mean revenue or units") keeps the planner's own stated confidence.

    Returns a NEW plan (the input may be the shared cached object); the input
    is returned unchanged when nothing needs doing. `table_columns` lets
    candidates be checked against the real schema."""

    ambiguities = plan.get("ambiguities", [])
    risk_notes = [
        (r, _real_candidates(r.get("note", ""), table_columns))
        for r in plan.get("risks", []) if r.get("type") in _AMBIGUITY_RISK_TYPES
    ]
    risk_notes = [(r, c) for r, c in risk_notes if len(c) >= 2]
    if not ambiguities and not risk_notes:
        return plan

    by_name = {r.name.lower(): r for r in (rules or [])}
    applied_rules = [by_name[n.lower()] for n in plan.get("applied_business_rules", []) if n.lower() in by_name]

    def relevant_rules_for(candidates):
        tables = {ref.split(".")[0] for ref in candidates} | set(plan.get("required_tables", []))
        return [r for r in (rules or []) if r.tables & tables]

    updated = copy.deepcopy(plan)
    remaining, choice_unresolved, seen_sets, undocumented = [], False, set(), []

    for ambiguity in ambiguities:
        candidates = _real_candidates(ambiguity, table_columns)
        if len(candidates) >= 2:
            chosen = _settled_candidate(candidates, applied_rules)
            if chosen:
                rule_name = next(r.name for r in applied_rules if _mentions(chosen, f"{r.sql_hint} {r.rule}".lower()))
                updated["assumptions"].append(f"{chosen} is the documented definition (business rule {rule_name})")
                continue
            choice_unresolved = True
            seen_sets.add(frozenset(candidates))
        remaining.append(ambiguity)

    for risk, candidates in risk_notes:
        if frozenset(candidates) in seen_sets:
            continue
        if _documented_candidates(candidates, relevant_rules_for(candidates))[1]:
            continue  # the profile documents this concept - not a self-made choice
        seen_sets.add(frozenset(candidates))
        note = (risk.get("note") or "").strip().rstrip(".")[:300]
        remaining.append(f"{note} (no documented definition settles which one to use)")
        undocumented.append(note)
        choice_unresolved = True

    if remaining == ambiguities and not undocumented and not (choice_unresolved and updated["confidence"] != "low"):
        return plan

    updated["ambiguities"] = remaining
    if choice_unresolved:
        updated["confidence"] = "low"
    elif not remaining and updated["confidence"] == "low":
        updated["confidence"] = "medium"
    if undocumented:
        updated["validation"] = {**updated.get("validation", {}), "undocumented_column_choices": undocumented}
    return updated


# --------------------------------------------------------------------------
# Decision: proceed / clarify / unsupported
# --------------------------------------------------------------------------

DECISION_PROCEED = "proceed"
DECISION_CLARIFY = "clarify"
DECISION_UNSUPPORTED = "unsupported"


def _missing_item_is_contradicted(item, allowed_tables, table_columns):
    """The planner says something is missing; is that CONTRADICTED by the
    real schema? A claimed-missing table that is in the allowlist, or a
    claimed-missing column that exists on some allowed table, means the
    planner is wrong - the refusal must not stand on its word alone."""

    name = (item.get("name") or "").strip().lower().strip('"')
    if not name:
        return False
    kind = item.get("kind")
    if kind == "table":
        return name in {t.lower() for t in allowed_tables}
    if kind == "column":
        column = name.rpartition(".")[2]
        return any(column in {c.lower() for c in cols} for cols in table_columns.values())
    return False


def _missing_item_is_documented(item, rules):
    """The planner says something is missing, but a business rule of the active profile DEFINES it - e.g. "average
    sugar level" on a banded column, which the age_and_sugar_level_demographics rule answers with band midpoints. The
    planner is not always shown (or does not always weigh) every rule, so the same question was answered one time and
    refused the next. A rule documents the item when its SQL fragment names the item's column (on a table the rule is
    for), or when its text contains the item's own words (two or more of them)."""

    if not rules:
        return False
    name = (item.get("name") or "").strip().lower().strip('"')
    reason = (item.get("reason") or "").lower()
    table, _, column = name.rpartition(".")
    column = column or name
    words = [w for w in re.findall(r"[a-z]{3,}", name) if w not in {"data", "value", "column", "table", "the", "and", "per"}]
    for rule in rules:
        hint = (rule.sql_hint or "").lower()
        text = f"{rule.rule} {hint}".lower()
        if re.fullmatch(r"[a-z_][a-z0-9_]*", column) and column in hint and (not table or table in rule.tables):
            return True
        # every word of the missing item is in the rule's own text (a single word needs 4+ letters: "city", not "age")
        if words and (len(set(words)) >= 2 or len(words[0]) >= 4) and all(re.search(r"" + re.escape(w), text) for w in set(words)):
            return True
    return False


def decide(plan, allowed_tables=None, table_columns=None, rules=None):
    """Return (decision, message_or_None).

    - unsupported: the planner says the question is not answerable AND that
      claim is not contradicted by the schema (see
      _missing_item_is_contradicted). The message states plainly what the
      data cannot support - no answer is fabricated.
    - clarify: confidence is "low" and there are ambiguities the profile did
      not resolve. The message asks the user to pick a meaning.
    - proceed: everything else. Ambiguities at medium/high confidence are
      still handed to the SQL step (as stated assumptions), not dropped."""

    allowed_tables = allowed_tables or []
    table_columns = table_columns or {}

    if not plan.get("answerable", True):
        items = plan.get("missing_data") or []
        live_items = [
            m for m in items
            if not _missing_item_is_contradicted(m, allowed_tables, table_columns) and not _missing_item_is_documented(m, rules)
        ]
        if items and not live_items:
            logger.info("[semantic-plan] planner claimed missing data that the schema or a business rule covers - ignoring the refusal")
        else:
            reason = plan.get("unanswerable_reason") or "the connected data does not contain what is needed"
            detail = "; ".join(
                f"{m['name']}: {m['reason']}" if m.get("name") and m.get("reason") else (m.get("name") or m.get("reason") or "")
                for m in live_items
            ).strip("; ")
            text = f"I can't answer that reliably from the connected data - {reason.rstrip('.')}."
            if detail:
                text += f" Missing: {detail}."
            return DECISION_UNSUPPORTED, text

    if plan.get("confidence") == "low" and plan.get("ambiguities"):
        options = "\n".join(f"- {a}" for a in plan["ambiguities"])
        return DECISION_CLARIFY, (
            "Before I run this I need to be sure what you mean, because the data supports more than one reading:\n"
            f"{options}\n"
            "Tell me which one you want and I'll answer it."
        )

    return DECISION_PROCEED, None


# --------------------------------------------------------------------------
# Retrieval interaction
# --------------------------------------------------------------------------

def _tables_mentioned(plan, allowed):
    """Allowlisted table names that appear as whole words anywhere in the
    plan's own text (everything except the validation record)."""

    text = json.dumps({k: v for k, v in plan.items() if k != "validation"}, default=str).lower()
    return {t for t in allowed if re.search(r"(?<![a-z0-9_])" + re.escape(t) + r"(?![a-z0-9_])", text)}


def tables_to_add(plan, selected_tables, allowed_tables, rules=None):
    """Allowlisted tables the plan needs that the initial retrieval did not
    pick, bounded by MAX_PLAN_EXTRA_TABLES. Two sources, in this order:

      1. the plan's own required_tables;
      2. (when `rules` is given) tables of a business rule the plan APPLIED
         that is concept-specific (at most MAX_RULE_TABLES_TO_PULL tables),
         but ONLY those the plan itself mentions somewhere (a metric
         definition, a column, the grain, a note) without listing them in
         required_tables. A rule's `tables` are where it APPLIES, not what a
         given question needs - pulling all of them would add unrelated
         tables to the prompt (seen live: a 3-table payment rule dragged an
         ad-spend table into a health-coach question). Mention is the signal
         that the planner knows it needs the table and just forgot to list it.

    The caller feeds these back to schema_retrieval.build_focused_schema(
    force_tables=...), which itself only adds tables present in the
    allowlisted schema text - nothing here can reach outside the allowlist."""

    selected = {t.lower() for t in selected_tables}
    allowed = {t.lower() for t in allowed_tables}
    extra = [t for t in plan.get("required_tables", []) if t in allowed and t not in selected]
    if rules:
        mentioned = _tables_mentioned(plan, allowed)
        by_name = {r.name.lower(): r for r in rules}
        for name in plan.get("applied_business_rules", []):
            rule = by_name.get(name.lower())
            if rule is None or len(rule.tables) > MAX_RULE_TABLES_TO_PULL:
                continue
            for table in sorted(rule.tables):
                if table in allowed and table not in selected and table not in extra and table in mentioned:
                    extra.append(table)
    return extra[:MAX_PLAN_EXTRA_TABLES]


# --------------------------------------------------------------------------
# SQL-prompt section
# --------------------------------------------------------------------------

_PLAN_SECTION_HEADER = (
    "\n\nSEMANTIC PLAN - an analysis of this question made before SQL was written. It is a PROPOSAL, not ground "
    "truth: the SCHEMA, RELATIONSHIPS and BUSINESS RULES above always take precedence, and you must still use only "
    "tables and columns that appear in the schema. Follow the plan's metrics, grain, filters, time range and "
    "sorting unless they conflict with the schema or a business rule:\n"
)


def plan_to_sql_prompt_section(plan, tables_in_scope=None):
    """Render the plan as the SQL_PROMPT `{plan_section}` text ("" for no
    plan, which leaves the prompt byte-identical to the pre-planner one)."""

    if not plan:
        return ""

    lines = [f"intent: {plan['intent']}"]
    if plan["metrics"]:
        lines.append("metrics: " + "; ".join(
            f"{m['name']} ({m['aggregation']}"
            + (f", from {m['source']}" if m.get("source") else "")
            + (f", definition: {m['definition']}" if m.get("definition") else "") + ")"
            for m in plan["metrics"]
        ))
    if plan["dimensions"]:
        lines.append("group by / dimensions: " + ", ".join(plan["dimensions"]))
    if plan["filters"]:
        lines.append("filters: " + "; ".join(
            f"{f.get('field', '')} {f.get('operator', '')} {f.get('value', '')}".strip() for f in plan["filters"]))
    if plan["time_range"] and plan["time_range"].get("type") not in (None, "", "none"):
        tr = plan["time_range"]
        lines.append("time range: " + ", ".join(f"{k}={v}" for k, v in tr.items() if v))
    if plan["aggregation_grain"]:
        lines.append(f"one result row represents: {plan['aggregation_grain']}")
    if plan["sorting"]:
        lines.append(f"sorting: {plan['sorting']}")
    if plan["limit"]:
        lines.append(f"limit: {plan['limit']}")
    if plan["required_tables"]:
        lines.append("tables needed: " + ", ".join(plan["required_tables"]))
    if plan["required_columns"]:
        lines.append("columns needed: " + ", ".join(plan["required_columns"]))
    if plan["required_relationships"]:
        lines.append("joins needed: " + "; ".join(plan["required_relationships"]))
    if plan["applied_business_rules"]:
        lines.append("apply these BUSINESS RULES from the section above: " + ", ".join(plan["applied_business_rules"]))
    if plan["assumptions"]:
        lines.append("documented defaults used: " + "; ".join(plan["assumptions"]))
    if plan["ambiguities"]:
        lines.append("unresolved ambiguity (proceed with the most defensible reading and keep the alternative visible in the result): "
                     + "; ".join(plan["ambiguities"]))
    for risk in plan["risks"]:
        lines.append(f"RISK {risk['type']}: {risk['note']}" + (f" -> {risk['mitigation']}" if risk["mitigation"] else ""))
    warnings = validation_warnings(plan)
    if warnings:
        lines.append("PLAN WARNINGS - these parts of the analysis did not match the real schema and were DISCARDED; do not use them:\n"
                     + "\n".join(f"  * {w}" for w in warnings))

    fanout = _fanout_rules(plan["required_tables"], plan["applied_business_rules"], business_rules.relevant_rules(tables_in_scope or plan["required_tables"]))
    if fanout:
        lines.append(
            "JOIN-GRAIN RULES THAT APPLY TO THIS QUERY (follow the recipe exactly; do not join raw rows of these tables to each other):\n"
            + "\n".join(r.as_text() for r in fanout)
        )

    return _PLAN_SECTION_HEADER + "\n".join(
        f"- {line}" if not line.startswith(("JOIN-GRAIN", "PLAN WARNINGS")) else line for line in lines
    )


# --------------------------------------------------------------------------
# Cache
# --------------------------------------------------------------------------

_plan_cache = {}  # {key: {"plan": dict, "cached_at": float}}


def _normalize_question(question):
    return " ".join(question.lower().split())


_digest_memo = {"profile": None, "digest": None}


def context_version():
    """Digest of the curated business context a plan depends on (the active
    profile's rules/relationships/bundles). A profile edit changes it, so a
    plan made under the old rules is never reused.

    schema_profiles.get_active_profile() returns the SAME object until the
    profile file changes, so the (comparatively large) JSON digest is
    computed once per profile object instead of on every request."""

    try:
        profile = schema_profiles.get_active_profile()
    except Exception:  # noqa: BLE001 - a digest failure must not break a request
        return hashlib.sha256(b"unavailable").hexdigest()[:16]
    if _digest_memo["profile"] is profile:
        return _digest_memo["digest"]
    digest = hashlib.sha256(json.dumps(profile, sort_keys=True, default=str).encode("utf-8")).hexdigest()[:16]
    _digest_memo["profile"], _digest_memo["digest"] = profile, digest
    return digest


def _cache_key(question, schema_fingerprint):
    return (_normalize_question(question), schema_fingerprint, context_version())


def get_cached_plan(question, schema_fingerprint):
    """A not-yet-expired cached plan, or None. No fingerprint (cold cache or
    a failed fingerprint check) means no caching at all - a plan that cannot
    be tied to a schema version is never reused."""

    if not schema_fingerprint:
        return None
    entry = _plan_cache.get(_cache_key(question, schema_fingerprint))
    if entry is None or time.time() - entry["cached_at"] > SEMANTIC_PLAN_CACHE_TTL:
        return None
    return entry["plan"]


def cache_plan(question, schema_fingerprint, plan):
    if not schema_fingerprint:
        return
    key = _cache_key(question, schema_fingerprint)
    if key not in _plan_cache and len(_plan_cache) >= _PLAN_CACHE_MAX_ENTRIES:
        oldest = min(_plan_cache, key=lambda k: _plan_cache[k]["cached_at"])
        del _plan_cache[oldest]
    _plan_cache[key] = {"plan": plan, "cached_at": time.time()}


def clear_plan_cache():
    _plan_cache.clear()
    _index_memo.clear()


# The relationship index depends only on the schema structure and the
# profile, so it is built once per (fingerprint, profile digest) instead of
# on every planned question.
_index_memo = {}


def _relationship_index(schema_fingerprint, declared_fks, table_columns, primary_keys):
    if not schema_fingerprint:
        return build_relationship_index(declared_fks, table_columns, primary_keys)
    key = (schema_fingerprint, context_version())
    if key not in _index_memo:
        if len(_index_memo) >= 8:
            _index_memo.clear()
        _index_memo[key] = build_relationship_index(declared_fks, table_columns, primary_keys)
    return _index_memo[key]


# --------------------------------------------------------------------------
# Orchestration
# --------------------------------------------------------------------------

async def create_plan(question, focused_schema, generate_fn, schema_fingerprint=None,
                      allowed_tables=None, table_columns=None, blocked_columns=None, *,
                      declared_fks=None, primary_keys=None, rules=None):
    """Return (plan_or_None, source) where source is "cache", "gemini" or
    "failed". At most ONE Gemini call (none on a cache hit). Never raises:
    any failure returns (None, "failed") so the caller falls back to the
    pre-planner pipeline.

    `rules`: the BusinessRule objects to validate rule names against and to
    draw fan-out mitigations from (defaults to the active profile's rules).
    The finished plan - validated, with schema-detected risks and rule
    mitigations attached - is what gets cached."""

    cached = get_cached_plan(question, schema_fingerprint)
    if cached is not None:
        return cached, "cache"

    try:
        rules = business_rules.BUSINESS_RULES if rules is None else rules
        index = _relationship_index(schema_fingerprint, declared_fks, table_columns, primary_keys)
        raw_text = await generate_fn(build_plan_prompt(question, focused_schema), thinking_budget=0)
        plan = normalize_plan(
            parse_plan_json(raw_text), allowed_tables, table_columns, blocked_columns,
            relationships=index, rule_names=[r.name for r in rules], schema_text=focused_schema,
        )
        enrich_risks(plan, index, rules)
    except Exception as error:  # noqa: BLE001 - fail open by design, see module docstring
        logger.warning(f"[semantic-plan] planning failed, continuing without a plan: {error}")
        return None, "failed"

    cache_plan(question, schema_fingerprint, plan)
    return plan, "gemini"
