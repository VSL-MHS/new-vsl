# Tests for services/result_validation.py and its wiring into
# db_query_service. Zero Gemini calls (fakes only), no database.
#
# The point of the module is to stay CONSERVATIVE: most of the tests below pin
# what must NOT be flagged (legitimate business data), because a validator
# that rejects real answers is worse than no validator.

import asyncio
from decimal import Decimal

import pytest

from services import db_query_service as dqs, result_validation as rv


def codes(rows, plan=None):
    return [i.code for i in rv.validate_result(rows, plan)]


# --- blocking: impossible values -----------------------------------------

def test_negative_count_is_blocked():
    assert codes([{"lead_count": -3}]) == ["negative_count"]


@pytest.mark.parametrize("column", ["count", "cnt", "total_count", "number_of_orders", "impressions", "clicks", "n_leads"])
def test_count_like_columns_cannot_be_negative(column):
    assert "negative_count" in codes([{column: -1}])


def test_conversion_rate_above_100_is_blocked():
    assert codes([{"conversion_rate": 240.0}]) == ["percent_over_100"]
    assert codes([{"completion_pct": Decimal("100.5")}]) == ["percent_over_100"]


def test_non_finite_values_are_blocked():
    assert codes([{"ratio": float("nan")}]) == ["non_finite"]
    assert codes([{"ratio": float("inf")}]) == ["non_finite"]
    assert codes([{"ratio": Decimal("NaN")}]) == ["non_finite"]


# --- must NOT flag legitimate data ----------------------------------------

@pytest.mark.parametrize("row", [
    {"revenue": -450},                    # refunds can make revenue negative
    {"net_change": -12},
    {"balance": -100},
    {"conversions": 250},                 # a COUNT of conversions, not a percentage
    {"conversion_rate": 37.5},
    {"conversion_rate": 100},             # exactly 100% is possible
    {"percent_change": 350},              # growth can exceed 100%
    {"exchange_rate": 8300},              # "rate" alone is unbounded
    {"roas": 12.4},                       # a ratio, unbounded
    {"cpl": 339.86},
    {"lead_count": 0},
    {"note": "negative", "lead_count": 4},
    {"flag": True},
])
def test_legitimate_values_are_not_flagged(row):
    assert codes([row]) == []


def test_empty_result_is_not_this_modules_job():
    assert codes([]) == [] and codes(None) == []


def test_one_issue_per_code_even_across_many_rows():
    rows = [{"lead_count": -i} for i in range(1, 50)]
    assert codes(rows) == ["negative_count"]


# --- warn: duplicated rows in a grouped result ----------------------------

def test_identical_rows_in_a_grouped_result_warn_about_double_counting():
    rows = [{"campaign": "A", "spend": 10}, {"campaign": "A", "spend": 10}, {"campaign": "B", "spend": 5}]
    issues = rv.validate_result(rows, {"intent": "ranking", "dimensions": ["campaign"]})
    assert [i.code for i in issues] == ["duplicate_rows"] and issues[0].severity == rv.WARN


def test_duplicate_rows_without_a_grouped_plan_are_not_flagged():
    rows = [{"name": "A"}, {"name": "A"}]
    assert codes(rows, None) == [] and codes(rows, {"intent": "lookup", "dimensions": []}) == []


def test_distinct_rows_in_a_grouped_result_are_fine():
    rows = [{"campaign": "A", "spend": 10}, {"campaign": "B", "spend": 10}]
    assert codes(rows, {"intent": "ranking", "dimensions": ["campaign"]}) == []


def test_blocking_and_warning_helpers_and_texts():
    issues = rv.validate_result(
        [{"campaign": "A", "lead_count": -1}, {"campaign": "A", "lead_count": -1}], {"intent": "ranking", "dimensions": ["x"]}
    )
    assert [i.code for i in rv.blocking_issues(issues)] == ["negative_count"]
    assert [i.code for i in rv.warning_issues(issues)] == ["duplicate_rows"]
    assert "negative" in rv.implausible_result_text(rv.blocking_issues(issues))
    assert "DATA-QUALITY WARNING" in rv.warnings_prompt_text(issues)
    assert rv.warnings_prompt_text([]) == ""


# --- wiring into the pipeline --------------------------------------------

def _run(coro):
    return asyncio.run(coro)


@pytest.fixture(autouse=True)
def _clean():
    dqs._query_cache.clear()
    yield
    dqs._query_cache.clear()


def _pipeline(monkeypatch, rows):
    prompts = []

    async def gen(prompt, thinking_budget=None):
        if prompt.rstrip().endswith("SQL:"):
            return "SELECT 1 AS n FROM students"
        prompts.append(prompt)
        return "the answer"

    async def stream(prompt):
        yield await gen(prompt)

    monkeypatch.setattr(dqs, "get_schema_description", lambda: "Table students(id int)")
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: {"students"})
    monkeypatch.setattr(dqs, "generate", gen)
    monkeypatch.setattr(dqs, "generate_stream", stream)
    monkeypatch.setattr(dqs, "execute_readonly_query", lambda sql: rows)
    return prompts


def test_an_impossible_result_replaces_the_answer_and_still_returns_sql_and_rows(monkeypatch):
    prompts = _pipeline(monkeypatch, [{"conversion_rate": 312.0}])
    result = _run(dqs.answer_database_question_full("what is the conversion rate?"))
    assert prompts == []  # no answer was written from a value that cannot be true
    assert "doesn't look valid" in result["answer"] and "above 100%" in result["answer"]
    assert result["rows"] == [{"conversion_rate": 312.0}] and result["sql"]


def test_a_normal_result_is_answered_normally_and_its_prompt_is_unchanged(monkeypatch):
    prompts = _pipeline(monkeypatch, [{"student_count": 12}])
    result = _run(dqs.answer_database_question_full("how many students are there?"))
    assert result["answer"] == "the answer" and len(prompts) == 1
    assert "DATA-QUALITY WARNING" not in prompts[0]


def test_a_warning_reaches_the_answer_prompt_end_to_end(monkeypatch):
    import json
    from services import semantic_planner as sp

    monkeypatch.setattr(sp, "SEMANTIC_PLANNER_MODE", "auto")
    prompts = []
    plan = {"intent": "ranking", "dimensions": ["campaign"], "confidence": "high"}

    async def gen(prompt, thinking_budget=None):
        if prompt.startswith("You are a query analyst"):
            return json.dumps(plan)
        if prompt.rstrip().endswith("SQL:"):
            return "SELECT 1 AS n FROM students"
        prompts.append(prompt)
        return "the answer"

    async def stream(prompt):
        yield await gen(prompt)

    monkeypatch.setattr(dqs, "get_schema_description", lambda: "Table students(id int)")
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: {"students"})
    monkeypatch.setattr(dqs, "generate", gen)
    monkeypatch.setattr(dqs, "generate_stream", stream)
    monkeypatch.setattr(dqs, "execute_readonly_query", lambda sql: [{"campaign": "A", "spend": 9}, {"campaign": "A", "spend": 9}])
    result = _run(dqs.answer_database_question_full("which campaign has the highest spend?"))
    assert result["answer"] == "the answer" and len(prompts) == 1
    assert "DATA-QUALITY WARNING" in prompts[0] and "identical rows" in prompts[0]


def test_build_answer_caveats_without_extra_lines_is_unchanged():
    assert dqs._build_answer_caveats([], "anything") == ""
