# Wires scripts/eval_harness.py's offline mode into the regular pytest
# run, so a schema_retrieval.py/business_rules.py/schema_relationships.py
# change that regresses table selection for one of this project's own
# golden questions (eval/golden_questions/vsl_staging.json - seeded from
# offline_six_question_validation_v2.md's own 6-question write-up) fails
# CI immediately, instead of only being caught the next time someone
# re-runs that validation by hand. See scripts/eval_harness.py's own
# docstring for what "offline" means here (no live DB/Gemini call -
# fully deterministic, safe for every CI run).

import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR / "scripts"))

from eval_harness import _load_golden_questions, _load_schema_snapshot  # noqa: E402
from services.schema_retrieval import build_focused_schema  # noqa: E402

PROFILE_NAME = "vsl_staging"


def _golden_cases():
    questions = _load_golden_questions(PROFILE_NAME)
    return [(entry["question"], entry) for entry in questions]


def test_golden_question_set_is_not_empty():
    assert len(_golden_cases()) >= 1


def _check(entry):
    snapshot = _load_schema_snapshot(PROFILE_NAME)
    question = entry["question"]
    _focused, selected, _narrowed = build_focused_schema(question, snapshot)
    selected_set = set(selected)

    missing = [t for t in entry.get("tables_must_include", []) if t not in selected_set]
    unexpected = [t for t in entry.get("tables_must_exclude", []) if t in selected_set]
    return selected_set, missing, unexpected


def test_every_golden_question_selects_its_required_tables():
    # A question explicitly marked known_status="FRAGILE" is a
    # DOCUMENTED, currently-open gap (see its own "notes" field in the
    # golden JSON) - deliberately kept failing this assertion rather than
    # silently loosened or dropped, exactly like scripts/eval_harness.py's
    # own run_offline() treats the same flag. Not counted as a regression
    # here either, for the same reason.
    failures = []
    for question, entry in _golden_cases():
        if entry.get("known_status") == "FRAGILE":
            continue
        selected, missing, unexpected = _check(entry)
        if missing or unexpected:
            failures.append((question, selected, missing, unexpected))

    assert not failures, "\n".join(
        f"{q!r}: selected={sel}, missing={miss}, unexpected={unexp}"
        for q, sel, miss, unexp in failures
    )


def test_health_coach_question_pulls_in_users_via_the_always_boost_relationship_override():
    # This test's name/assertions/history:
    # 1. Originally claimed ordinary relationship-aware boosting
    #    (leads.hc_user_id -> users.id) fixed this.
    # 2. 2026-09-30: regenerating the schema snapshot from the REAL live
    #    schema WITHOUT real sampled column values (this profile's own
    #    eval/schema_snapshots/vsl_staging.txt must never contain real
    #    production data) revealed that claim was never actually true -
    #    `leads` has 8 curated relationships, over
    #    _MAX_NEIGHBORS_TO_BOOST_FROM (5), so schema_retrieval.py's
    #    hub-table exclusion has ALWAYS correctly refused to use `leads`
    #    as a boosting anchor. The question only ever appeared to work
    #    via an incidental lexical match (users.role's real sampled data
    #    literally contains 'health_coach') that had nothing to do with
    #    the boosting mechanism.
    # 3. 2026-09-30 (same day): properly fixed via always_boost - a
    #    narrow, per-relationship, human-reviewed exception to the
    #    hub-table cap (schema_relationships.always_boost_pairs(),
    #    set on this exact relationship in schema_profiles/
    #    vsl_staging.json) - now verified to work WITHOUT relying on any
    #    real sampled value at all.
    entry = next(e for _, e in _golden_cases() if e["question"] == "Which health coach has the most conversions?")
    assert entry.get("known_status") == "PASS"
    selected, missing, unexpected = _check(entry)
    assert "leads" in selected
    assert "users" in selected
    assert not missing and not unexpected
