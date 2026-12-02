"""
Business rules the SQL-generation prompt needs but the database schema
itself can never expose - predicates that live only in admin-backend's
hand-written JS, not as a CHECK constraint, a view, or a column comment
anywhere in Postgres. Schema introspection (db_client.py) has no way to
discover these; without this module Gemini writes SQL that is valid but
answers a DIFFERENT question than the one the business actually means
("how many leads" vs "how many REAL leads, excluding dial-testing rows").

The rules themselves live in schema_profiles/<profile>.json (see
services/schema_profiles.py), not here - this module is the stable
dataclass/query API every caller (schema_retrieval.py, db_client.py,
tests) already imports; only the data's storage moved. Do NOT add a rule
that isn't traceable to an actual line in the connected business's own
codebase; a wrong or invented business rule is worse than none, because
it would look just as authoritative to Gemini as a real one - the JSON
profile file is exactly as subject to that requirement as this module's
old hardcoded Python list was.

To support a business whose database ISN'T the one this project shipped
tuned for, add schema_profiles/<your_db_name>.json (matching PGDATABASE)
instead of editing this file - see schema_profiles.py's own docstring.
"""

import re
from dataclasses import dataclass

from services import schema_profiles


@dataclass(frozen=True)
class BusinessRule:
    name: str
    tables: frozenset  # lowercase table names this rule applies to
    rule: str          # plain-English statement of the rule
    sql_hint: str       # the actual SQL fragment admin-backend uses
    source: str          # file:line this was copied from, for auditing
    # True only for a rule whose whole point is what the final
    # NATURAL-LANGUAGE ANSWER must say, not just what SQL gets written -
    # see answer_caveats_text()'s own docstring. Defaults to False for
    # every existing rule (the JSON key is optional).
    answer_caveat: bool = False
    # Optional wording gate for an answer_caveat rule: lowercase words, at
    # least one of which must appear in the QUESTION for the caveat to reach
    # the answer prompt. Empty (the default) means "whenever the rule's
    # tables apply" - exactly the behavior every answer_caveat rule had
    # before this field existed. Needed for a caveat about a specific WORD
    # ("sales") attached to tables (leads/payments) that almost every
    # question touches - ungated, it would be added to every lead-count
    # answer.
    answer_caveat_trigger_words: frozenset = frozenset()
    # The wording that reaches the ANSWER-writing prompt, when it should
    # differ from `rule`. `rule` is written for the SQL-generating model
    # (tables, columns, joins, SELECT lists) - the answer-writing prompt is
    # told never to discuss SQL or column names, and does not need the
    # recipe at all, only what the final prose must SAY. Empty (the
    # default) falls back to `rule`, the behavior before this field existed.
    answer_caveat_text: str = ""

    def as_text(self):
        return f"- {self.name}: {self.rule}\n    SQL fragment: {self.sql_hint}\n    (source: {self.source})"


def _load_rules():
    """BusinessRule objects for the currently-active schema profile (see
    schema_profiles.get_active_profile) - re-derived fresh each call
    (cheap: schema_profiles.py itself caches the parsed JSON, keyed on the
    file's mtime) rather than cached again here, so BUSINESS_RULES below
    only needs to be computed once at import time for every existing
    caller that imports the module-level list directly, while
    relevant_rules()/rules_text() (used from the live request path, where
    the active profile could in principle change if PGDATABASE/
    SCHEMA_PROFILE is ever changed without a process restart) always
    reflect whatever is currently active.
    """

    return [
        BusinessRule(
            name=entry["name"],
            tables=frozenset(t.lower() for t in entry["tables"]),
            rule=entry["rule"],
            sql_hint=entry["sql_hint"],
            source=entry["source"],
            answer_caveat=entry.get("answer_caveat", False),
            answer_caveat_trigger_words=frozenset(w.lower() for w in entry.get("answer_caveat_trigger_words", [])),
            answer_caveat_text=entry.get("answer_caveat_text", ""),
        )
        for entry in schema_profiles.get_active_profile()["business_rules"]
    ]


# Computed once at import time - the common case (one profile active for
# the whole process's lifetime) needs no re-derivation on every call, and
# every existing caller that does `from services.business_rules import
# BUSINESS_RULES` (or iterates it directly, as this project's own test
# suite does) keeps working exactly as before with the bundled default
# profile (schema_profiles/vsl_staging.json), which holds byte-for-byte
# the same 11 rules this list used to define directly as Python.
BUSINESS_RULES = _load_rules()


def relevant_rules(table_names):
    """Rules whose declared tables intersect the given set of (lowercase)
    table names - so a question scoped to a subset of the schema (see
    schema_retrieval.py) only gets the rules that actually apply,
    keeping the prompt focused rather than dumping every rule regardless
    of relevance."""

    names = {t.lower() for t in table_names}
    return [r for r in BUSINESS_RULES if r.tables & names]


def rules_text(table_names=None):
    """Render applicable rules as a text block for SQL_PROMPT/SQL_RETRY_PROMPT.
    table_names=None returns every rule (used when the caller hasn't narrowed
    the schema to specific tables yet)."""

    rules = BUSINESS_RULES if table_names is None else relevant_rules(table_names)
    if not rules:
        return "(none apply to the tables above)"
    return "\n".join(r.as_text() for r in rules)


def answer_caveats_text(table_names, question=None):
    """Plain-English text of ONLY the applicable rules flagged
    answer_caveat=True, for db_query_service.ANSWER_PROMPT - "" when none
    apply (so an ordinary question's answer prompt is byte-for-byte
    unchanged, no added tokens).

    Why a separate, opt-in channel instead of reusing rules_text(): the
    natural-language ANSWER prompt never saw business rules at all -
    only the SQL-generation prompt did. A live check (2026-09-30, the
    eval harness's own first real catch) found "which ad has the best
    hook rate and hold rate?" reliably fetched af_spend_ads.status in its
    SQL (the SQL prompt saw ad_performance_ranking_needs_status_and_
    sample_size_context) but the answer-writing step, seeing only raw
    JSON rows, sometimes never verbalized it - a required caveat left to
    the LLM's unguided judgment of "what's relevant." Passing EVERY
    applicable rule would be wrong (exclude_test_data, converted, etc.
    are SQL-definition rules whose effect is already baked into the
    number - restating them would just bloat and confuse every plain
    count answer), so only a rule that explicitly says "the answer text
    itself must state this" opts in. What is passed is the rule's
    `answer_caveat_text` when it has one, else its `rule` - never the SQL
    fragment (ANSWER_PROMPT tells the model not to discuss SQL/columns).
    A rule whose `rule` is written for the SQL-generating model should
    supply its own short, SQL-free answer_caveat_text: passing the whole
    SQL-facing recipe to the answer step both bloats its prompt and leaks
    table/column/SELECT talk into prose that is told to avoid it (caught
    2026-09-30 when an extended rule's "SELECT the denominators" instruction
    showed up in the answer prompt).

    question: only needed for a rule that also declares
    answer_caveat_trigger_words - such a rule is included only when the
    question contains one of its words, and is EXCLUDED when no question
    is supplied (a wording gate cannot be evaluated without the wording).
    A rule with no trigger words ignores `question` entirely."""

    question_words = set(re.findall(r"[a-z]+", question.lower())) if question else None
    caveats = []
    for r in relevant_rules(table_names):
        if not r.answer_caveat:
            continue
        if r.answer_caveat_trigger_words and (question_words is None or not (r.answer_caveat_trigger_words & question_words)):
            continue
        caveats.append(r)
    if not caveats:
        return ""
    return "\n".join(f"- {r.answer_caveat_text or r.rule}" for r in caveats)
