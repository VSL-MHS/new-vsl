# Unit tests for scripts/eval_harness.py's _evaluate_regression_checks - the
# pure function that decides pass/fail for a live golden question's
# `regression_checks`. It only ever runs in `--live` mode (real Gemini + DB),
# so nothing in the ordinary suite exercised it: a bug here would silently
# turn every live regression check into a false pass, defeating the whole
# point of the harness. No Gemini, no database - it takes a plain dict.

import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR / "scripts"))

from eval_harness import _evaluate_regression_checks  # noqa: E402


def _result(sql="SELECT 1", answer="an answer", rows=None):
    return {"sql": sql, "answer": answer, "rows": [{"a": 1}] if rows is None else rows}


def test_no_declared_checks_means_no_failures():
    assert _evaluate_regression_checks({}, _result()) == []


def test_sql_must_contain_passes_and_fails_case_insensitively():
    checks = {"sql_must_contain": ["UTM_Content"]}
    assert _evaluate_regression_checks(checks, _result(sql="select utm_content from leads")) == []
    failures = _evaluate_regression_checks(checks, _result(sql="select phone from leads"))
    assert len(failures) == 1 and "utm_content" in failures[0].lower()


def test_sql_must_contain_requires_all_patterns_not_just_one():
    checks = {"sql_must_contain": ["af_ads", "utm_content"]}
    failures = _evaluate_regression_checks(checks, _result(sql="select utm_content from leads"))
    assert len(failures) == 1 and "af_ads" in failures[0]


def test_sql_must_not_contain_flags_a_forbidden_pattern():
    checks = {"sql_must_not_contain": ["paid_amount"]}
    assert _evaluate_regression_checks(checks, _result(sql="select sum(amount) from payments")) == []
    failures = _evaluate_regression_checks(checks, _result(sql="select hc_data->>'paid_amount' from leads"))
    assert len(failures) == 1 and "forbidden" in failures[0]


def test_answer_must_mention_passes_and_fails():
    checks = {"answer_must_mention": ["C005"]}
    assert _evaluate_regression_checks(checks, _result(answer="The best is c005_abo")) == []
    assert len(_evaluate_regression_checks(checks, _result(answer="The best is C002"))) == 1


def test_answer_must_not_mention_flags_a_known_wrong_number():
    # The check added 2026-09-30 so a golden question can pin an OBSOLETE
    # figure as gone (e.g. the 750.73 a since-corrected join produced).
    checks = {"answer_must_not_mention": ["750.73"]}
    assert _evaluate_regression_checks(checks, _result(answer="CPL is 345.06")) == []
    failures = _evaluate_regression_checks(checks, _result(answer="CPL is 750.73"))
    assert len(failures) == 1 and "750.73" in failures[0] and "known-wrong" in failures[0]


def test_min_rows_checks_the_row_count_and_treats_none_as_zero():
    checks = {"min_rows": 2}
    assert _evaluate_regression_checks(checks, _result(rows=[{"a": 1}, {"a": 2}])) == []
    assert len(_evaluate_regression_checks(checks, _result(rows=[{"a": 1}]))) == 1
    none_rows = {"sql": "x", "answer": "y", "rows": None}
    assert len(_evaluate_regression_checks(checks, none_rows)) == 1


def test_a_declined_answer_with_no_sql_fails_sql_checks_instead_of_crashing():
    # When Gemini declines (NO_QUERY) sql/answer can be None/empty - the
    # evaluator must report failures, never raise or silently pass.
    checks = {"sql_must_contain": ["utm_content"], "min_rows": 1}
    failures = _evaluate_regression_checks(checks, {"sql": None, "answer": None, "rows": None})
    assert len(failures) == 2


def test_every_failing_check_is_reported_together():
    checks = {
        "sql_must_contain": ["af_ads"],
        "sql_must_not_contain": ["paid_amount"],
        "answer_must_mention": ["c005"],
        "answer_must_not_mention": ["750.73"],
        "min_rows": 5,
    }
    failures = _evaluate_regression_checks(
        checks, _result(sql="select paid_amount", answer="750.73", rows=[{"a": 1}])
    )
    assert len(failures) == 5


def test_answer_must_mention_any_passes_when_one_acceptable_wording_appears():
    # For a caveat Gemini can word several legitimate ways ("small sample",
    # "only 2 paying leads", "thin base") - all-of would be the wrong shape.
    checks = {"answer_must_mention_any": ["small sample", "paying leads", "thin"]}
    assert _evaluate_regression_checks(checks, _result(answer="based on spend of 245 and just 2 paying leads")) == []
    assert _evaluate_regression_checks(checks, _result(answer="a Small Sample")) == []


def test_answer_must_mention_any_fails_when_none_appear_and_names_the_options():
    checks = {"answer_must_mention_any": ["small sample", "thin"]}
    failures = _evaluate_regression_checks(checks, _result(answer="AD002 is the best ad, ROAS 1.63"))
    assert len(failures) == 1
    assert "small sample" in failures[0] and "thin" in failures[0]


def test_an_empty_answer_must_mention_any_list_is_not_a_check():
    assert _evaluate_regression_checks({"answer_must_mention_any": []}, _result(answer="anything")) == []


# --- semantic-plan checks (services/semantic_planner.py) -----------------

def _plan(tables=("leads", "meta_ad_daily"), rules=("exclude_test_data",), unknown_tables=(), unknown_columns=()):
    return {
        "required_tables": list(tables), "applied_business_rules": list(rules),
        "validation": {"unknown_tables": list(unknown_tables), "unknown_columns": list(unknown_columns)},
    }


def _with_plan(plan):
    # the harness renders the plan the way SQL generation sees it, which needs a
    # complete plan - fill any key a test's shorthand plan leaves out
    from services import semantic_planner

    return {**_result(), "plan": {**semantic_planner.normalize_plan({}), **plan}}


def test_plan_required_tables_include_passes_and_fails():
    checks = {"plan_required_tables_include": ["leads", "meta_ad_daily"]}
    assert _evaluate_regression_checks(checks, _with_plan(_plan())) == []
    failures = _evaluate_regression_checks(checks, _with_plan(_plan(tables=("leads",))))
    assert len(failures) == 1 and "meta_ad_daily" in failures[0]


def test_plan_applied_rules_include_passes_and_fails():
    checks = {"plan_applied_rules_include": ["exclude_test_data"]}
    assert _evaluate_regression_checks(checks, _with_plan(_plan())) == []
    assert len(_evaluate_regression_checks(checks, _with_plan(_plan(rules=())))) == 1


def test_plan_no_invented_schema_passes_when_hallucinations_were_dropped_before_sql_generation():
    # Gemini inventing a name is expected noise; the validator drops it. Not a regression.
    checks = {"plan_no_invented_schema": True}
    assert _evaluate_regression_checks(checks, _with_plan(_plan())) == []
    dropped = _plan(unknown_tables=("ghost",), unknown_columns=("t.c",))
    assert _evaluate_regression_checks(checks, _with_plan(dropped)) == []


def test_plan_no_invented_schema_fails_when_an_invented_name_reaches_the_sql_plan():
    checks = {"plan_no_invented_schema": True}
    leaked = _plan(tables=("leads", "ghost"), unknown_tables=("ghost",))
    failures = _evaluate_regression_checks(checks, _with_plan(leaked))
    assert len(failures) == 1 and "ghost" in failures[0] and "leaked" in failures[0]


def test_a_plan_check_without_any_plan_fails_instead_of_silently_passing():
    # planning failing open (or not running) must not turn a plan check into a false pass
    failures = _evaluate_regression_checks({"plan_required_tables_include": ["leads"]}, _result())
    assert len(failures) == 1 and "semantic plan" in failures[0]


def test_declaring_no_plan_checks_never_requires_a_plan():
    assert _evaluate_regression_checks({"min_rows": 1}, _result()) == []


def test_every_regression_check_key_in_the_committed_golden_file_is_one_the_evaluator_understands():
    # A typo'd key (e.g. "plan_required_table_include") would otherwise be
    # ignored by _evaluate_regression_checks and the check would silently
    # never run - a false pass, the exact failure this harness exists to stop.
    import json

    known = {
        "sql_must_contain", "sql_must_not_contain", "answer_must_mention", "answer_must_mention_any",
        "answer_must_not_mention", "min_rows",
        "plan_required_tables_include", "plan_applied_rules_include", "plan_no_invented_schema",
        "plan_metric_sources_include", "plan_relationships_include", "plan_risks_include", "plan_grain_mentions_any",
    }
    golden = json.loads((BACKEND_DIR / "eval" / "golden_questions" / "vsl_staging.json").read_text(encoding="utf-8"))
    for entry in golden["questions"]:
        unknown = set(entry.get("regression_checks", {})) - known
        assert not unknown, f"{entry['question']!r} declares check(s) the evaluator ignores: {unknown}"


# --- structural plan checks (metric source, relationship, risk, grain) ----

def _rich_plan():
    return {
        "required_tables": ["payments", "leads"], "applied_business_rules": [],
        "metrics": [{"name": "revenue", "aggregation": "SUM", "source": "payments.amount"}],
        "required_relationships": ["payments.phone -> leads.phone"],
        "risks": [{"type": "fan_out", "note": "", "mitigation": ""}],
        "aggregation_grain": "one row per campaign",
        "validation": {},
    }


def test_plan_metric_sources_include():
    checks = {"plan_metric_sources_include": ["payments.amount"]}
    assert _evaluate_regression_checks(checks, _with_plan(_rich_plan())) == []
    wrong = {**_rich_plan(), "metrics": [{"name": "revenue", "aggregation": "SUM", "source": "leads.paid_amount"}]}
    failures = _evaluate_regression_checks(checks, _with_plan(wrong))
    assert len(failures) == 1 and "payments.amount" in failures[0]


def test_plan_relationships_include():
    checks = {"plan_relationships_include": ["payments.phone -> leads.phone"]}
    assert _evaluate_regression_checks(checks, _with_plan(_rich_plan())) == []
    assert len(_evaluate_regression_checks(checks, _with_plan({**_rich_plan(), "required_relationships": []}))) == 1


def test_plan_risks_include():
    checks = {"plan_risks_include": ["fan_out"]}
    assert _evaluate_regression_checks(checks, _with_plan(_rich_plan())) == []
    failures = _evaluate_regression_checks(checks, _with_plan({**_rich_plan(), "risks": []}))
    assert len(failures) == 1 and "fan_out" in failures[0]


def test_plan_grain_mentions_any():
    checks = {"plan_grain_mentions_any": ["campaign", "ad"]}
    assert _evaluate_regression_checks(checks, _with_plan(_rich_plan())) == []
    assert len(_evaluate_regression_checks(checks, _with_plan({**_rich_plan(), "aggregation_grain": "one row per coach"}))) == 1


def test_no_invented_schema_covers_relationships_metric_sources_filters_and_rules_when_they_leak():
    checks = {"plan_no_invented_schema": True}
    for key in ("unknown_relationships", "invalid_metric_sources", "unknown_filter_fields", "unknown_rules"):
        # recorded but dropped -> fine
        assert _evaluate_regression_checks(checks, _with_plan({**_rich_plan(), "validation": {key: ["ghost"]}})) == [], key
        # ...but the same name surviving in the plan SQL generation sees -> failure
        leaking = {**_rich_plan(), "validation": {key: ["ghost"]}, "required_relationships": ["ghost.x -> ghost.y"], "assumptions": ["ghost"]}
        failures = _evaluate_regression_checks(checks, _with_plan(leaking))
        assert len(failures) == 1 and "ghost" in failures[0], key


def test_every_golden_question_with_plan_checks_is_actually_routed_to_the_planner():
    # A plan check on a question the local detector treats as simple could
    # never run (no plan exists) - a dead check that looks like coverage.
    import json

    from services import semantic_planner

    golden = json.loads((BACKEND_DIR / "eval" / "golden_questions" / "vsl_staging.json").read_text(encoding="utf-8"))
    for entry in golden["questions"]:
        if any(k.startswith("plan_") for k in entry.get("regression_checks", {})):
            assert semantic_planner.complexity_reasons(entry["question"]), f"{entry['question']!r} has plan checks but is never planned"
