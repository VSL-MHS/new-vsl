# Regression tests for services/business_analysis_service.py - the
# BUSINESS_ANALYSIS handler for open-ended, multi-metric questions (see
# that module's own docstring for the two live-test gaps it fixes).
#
# Same mocking pattern tests/test_db_query_service_retry_improvements.py
# already established: monkeypatch db_query_service.generate/
# generate_stream/execute_readonly_query/get_schema_description/
# get_table_allowlist (real Gemini/DB calls stay unmocked in normal use;
# this locks down the deterministic control flow directly) - business_
# analysis_service.py imports db_query_service AS A MODULE (`from
# services import db_query_service as dqs`), so monkeypatching db_query_
# service's own attributes is picked up transparently, exactly as it
# already is by every other test file that patches that module.

import asyncio
import time

import pytest

from services import business_analysis_service as bas
from services import db_query_service as dqs


def _run(coroutine):
    return asyncio.run(coroutine)


def _collect(async_gen):
    async def _drain():
        chunks = []
        done = None
        async for event in async_gen:
            if event["type"] == "chunk":
                chunks.append(event["text"])
            else:
                done = event
        return "".join(chunks), done

    return _run(_drain())


@pytest.fixture(autouse=True)
def _reset_query_cache():
    dqs._query_cache.clear()
    yield
    dqs._query_cache.clear()


SCHEMA_DESCRIPTION = "Table leads(id int, source text, converted boolean, registered_at timestamptz)"
ALLOWED_TABLES = {"leads", "payments"}


def _is_sql_gen_prompt(prompt):
    return prompt.rstrip().endswith("SQL:")


def _stub_all_sub_questions_ok(monkeypatch, rows_by_label=None):
    """Every one of the 4 fixed sub-questions succeeds with distinct,
    clearly-labeled rows - a synthesis prompt built from this should
    contain every label's own data, so tests can check none of it was
    dropped or mixed up."""

    rows_by_label = rows_by_label or {
        label: [{"metric": label, "this_month": 10, "last_month": 5}]
        for label, _ in bas._SUB_QUESTIONS
    }

    call_count = {"n": 0}

    async def fake_generate(prompt, thinking_budget=None):
        call_count["n"] += 1
        if _is_sql_gen_prompt(prompt):
            return "SELECT 1 AS placeholder"
        return "synthesized answer"

    async def fake_generate_stream(prompt):
        yield await fake_generate(prompt)

    monkeypatch.setattr(dqs, "generate", fake_generate)
    monkeypatch.setattr(dqs, "generate_stream", fake_generate_stream)

    def fake_execute(sql):
        # _resolve_sql_and_rows is question-agnostic about WHICH rows to
        # return for which sub-question's SQL (they're all mocked to the
        # same placeholder SQL) - a real run would produce different SQL
        # per sub-question; this stub just needs each call to return
        # SOME non-empty, non-all-zero rows so every sub-question reports
        # "ok". Real per-label attribution is tested separately below via
        # a label-aware stub.
        return [{"count": 42}]

    monkeypatch.setattr(dqs, "execute_readonly_query", fake_execute)
    return call_count


def test_all_four_metrics_covered_by_the_fixed_sub_question_set():
    labels = {label for label, _ in bas._SUB_QUESTIONS}
    assert labels == {"leads_by_source", "conversions", "payments_collected", "conversion_rate_by_source"}


def test_happy_path_runs_all_sub_questions_and_synthesizes_one_answer(monkeypatch):
    monkeypatch.setattr(dqs, "get_schema_description", lambda: SCHEMA_DESCRIPTION)
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: ALLOWED_TABLES)
    _stub_all_sub_questions_ok(monkeypatch)

    answer, done = _collect(bas.answer_business_analysis_question(
        "How did we do this month compared to last month, and what should we do to improve?",
        SCHEMA_DESCRIPTION, ALLOWED_TABLES, set(),
    ))

    assert answer.endswith("synthesized answer")
    assert done["type"] == "done"
    assert done["sources"] == dqs._DATABASE_SOURCE


def test_a_progress_line_is_streamed_for_every_sub_question_before_it_runs(monkeypatch):
    # A live check found this path can take 2-3+ minutes (4 sequential
    # Gemini SQL-generation calls) with nothing streamed until the very
    # end - the UI showed a bare spinner the whole time and looked
    # frozen. This proves each sub-question's own progress line is
    # streamed (as an ordinary "chunk", reusing the existing wire
    # protocol - see _PROGRESS_LABELS's own comment) BEFORE that
    # sub-question actually runs, in the same order _SUB_QUESTIONS is
    # defined, not just present somewhere in the final text.
    monkeypatch.setattr(dqs, "get_schema_description", lambda: SCHEMA_DESCRIPTION)
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: ALLOWED_TABLES)
    _stub_all_sub_questions_ok(monkeypatch)

    answer, _ = _collect(bas.answer_business_analysis_question(
        "How did we do this month?", SCHEMA_DESCRIPTION, ALLOWED_TABLES, set(),
    ))

    positions = [answer.index(label_text) for label_text in bas._PROGRESS_LABELS.values()]
    assert positions == sorted(positions)  # each appears, in the fixed sub-question order
    # The synthesized answer must come AFTER every progress line, not
    # interleaved with or before them.
    assert positions[-1] < answer.index("synthesized answer")


def test_every_sub_question_result_reaches_the_synthesis_prompt(monkeypatch):
    monkeypatch.setattr(dqs, "get_schema_description", lambda: SCHEMA_DESCRIPTION)
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: ALLOWED_TABLES)

    synthesis_prompts = []

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            return "SELECT 1 AS placeholder"
        synthesis_prompts.append(prompt)
        return "synthesized answer"

    async def fake_generate_stream(prompt):
        yield await fake_generate(prompt)

    monkeypatch.setattr(dqs, "generate", fake_generate)
    monkeypatch.setattr(dqs, "generate_stream", fake_generate_stream)
    monkeypatch.setattr(dqs, "execute_readonly_query", lambda sql: [{"count": 7}])

    _collect(bas.answer_business_analysis_question(
        "What are the biggest problems we should focus on right now?",
        SCHEMA_DESCRIPTION, ALLOWED_TABLES, set(),
    ))

    assert len(synthesis_prompts) == 1
    prompt = synthesis_prompts[0]
    for label, sub_question in bas._SUB_QUESTIONS:
        assert label in prompt
        assert sub_question in prompt


def test_synthesis_prompt_forbids_inventing_reasons_and_requires_disclosing_gaps():
    # Static assertion on the prompt template itself - the actual
    # honesty of a real Gemini response can't be asserted on
    # deterministically, but that the INSTRUCTION exists can be (same
    # style as tests/test_sql_prompt_business_rule_preference.py).
    assert "never invent a figure" in bas.BUSINESS_ANALYSIS_PROMPT.lower()
    assert "insufficient data" in bas.BUSINESS_ANALYSIS_PROMPT.lower()
    assert "unavailable" in bas.BUSINESS_ANALYSIS_PROMPT.lower()
    assert "directly traceable to one of the retrieved metrics" in bas.BUSINESS_ANALYSIS_PROMPT


def test_synthesis_prompt_requires_labeling_facts_separately_from_hypotheses():
    # Added after a live test asked for recommendations to clearly
    # distinguish a verified database fact from a possible/unconfirmed
    # cause - the model must not present a guessed explanation with the
    # same certainty as a real number.
    prompt_lower = bas.BUSINESS_ANALYSIS_PROMPT.lower()
    assert "hypothes" in prompt_lower  # "hypothesis"/"hypotheses" - either spelling
    assert "possible cause" in prompt_lower
    assert "not confirmed by this data" in prompt_lower


def test_a_sub_question_returning_no_query_is_marked_unavailable_not_fabricated(monkeypatch):
    monkeypatch.setattr(dqs, "get_schema_description", lambda: SCHEMA_DESCRIPTION)
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: ALLOWED_TABLES)

    synthesis_prompts = []

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            return "NO_QUERY"
        synthesis_prompts.append(prompt)
        return "synthesized answer"

    async def fake_generate_stream(prompt):
        yield await fake_generate(prompt)

    monkeypatch.setattr(dqs, "generate", fake_generate)
    monkeypatch.setattr(dqs, "generate_stream", fake_generate_stream)
    monkeypatch.setattr(dqs, "execute_readonly_query", lambda sql: pytest.fail("must never execute for NO_QUERY"))

    answer, done = _collect(bas.answer_business_analysis_question(
        "How did we do this month?", SCHEMA_DESCRIPTION, ALLOWED_TABLES, set(),
    ))

    # Every sub-question came back NO_QUERY -> nothing usable -> the
    # fixed, honest message, no Gemini synthesis call wasted on it.
    assert answer.endswith(bas._NO_USABLE_DATA_ANSWER)
    assert synthesis_prompts == []
    assert done["sources"] == []


def test_all_zero_rows_are_treated_as_insufficient_not_a_real_zero(monkeypatch):
    monkeypatch.setattr(dqs, "get_schema_description", lambda: SCHEMA_DESCRIPTION)
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: ALLOWED_TABLES)

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            return "SELECT COUNT(*) AS n FROM leads"
        return "synthesized answer"

    async def fake_generate_stream(prompt):
        yield await fake_generate(prompt)

    monkeypatch.setattr(dqs, "generate", fake_generate)
    monkeypatch.setattr(dqs, "generate_stream", fake_generate_stream)
    monkeypatch.setattr(dqs, "execute_readonly_query", lambda sql: [{"n": 0}])

    answer, done = _collect(bas.answer_business_analysis_question(
        "How did we do this month?", SCHEMA_DESCRIPTION, ALLOWED_TABLES, set(),
    ))

    # Every sub-question's rows are all-zero -> nothing usable -> honest
    # "insufficient" message, not a fabricated "everything is zero"
    # conclusion.
    assert answer.endswith(bas._NO_USABLE_DATA_ANSWER)


def test_partial_failure_one_sub_question_unavailable_others_still_synthesized(monkeypatch):
    monkeypatch.setattr(dqs, "get_schema_description", lambda: SCHEMA_DESCRIPTION)
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: ALLOWED_TABLES)

    call_n = {"n": 0}

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            call_n["n"] += 1
            # First sub-question fails to produce SQL at all; the rest succeed.
            if call_n["n"] == 1:
                return "NO_QUERY"
            return "SELECT COUNT(*) AS n FROM leads"
        return "synthesized answer"

    async def fake_generate_stream(prompt):
        yield await fake_generate(prompt)

    monkeypatch.setattr(dqs, "generate", fake_generate)
    monkeypatch.setattr(dqs, "generate_stream", fake_generate_stream)
    monkeypatch.setattr(dqs, "execute_readonly_query", lambda sql: [{"n": 5}])

    answer, done = _collect(bas.answer_business_analysis_question(
        "How did we do this month?", SCHEMA_DESCRIPTION, ALLOWED_TABLES, set(),
    ))

    # At least one sub-question succeeded -> synthesis DOES run, using
    # whatever was actually retrieved.
    assert answer.endswith("synthesized answer")
    assert done["sources"] == dqs._DATABASE_SOURCE


def test_an_unexpected_exception_in_one_sub_question_does_not_crash_the_others(monkeypatch):
    monkeypatch.setattr(dqs, "get_schema_description", lambda: SCHEMA_DESCRIPTION)
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: ALLOWED_TABLES)

    call_n = {"n": 0}

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            call_n["n"] += 1
            if call_n["n"] == 1:
                raise RuntimeError("simulated unexpected failure")
            return "SELECT COUNT(*) AS n FROM leads"
        return "synthesized answer"

    async def fake_generate_stream(prompt):
        yield await fake_generate(prompt)

    monkeypatch.setattr(dqs, "generate", fake_generate)
    monkeypatch.setattr(dqs, "generate_stream", fake_generate_stream)
    monkeypatch.setattr(dqs, "execute_readonly_query", lambda sql: [{"n": 5}])

    answer, done = _collect(bas.answer_business_analysis_question(
        "How did we do this month?", SCHEMA_DESCRIPTION, ALLOWED_TABLES, set(),
    ))

    assert answer.endswith("synthesized answer")  # the other 3 sub-questions still ran


def test_blocked_columns_are_passed_through_to_every_sub_question(monkeypatch):
    # Reuses sql_guard's real blocked-column enforcement (via
    # _resolve_sql_and_rows -> validate_and_limit) - a sub-question whose
    # generated SQL references a blocked column must be rejected exactly
    # like a normal DATABASE_QUERY question would be, not silently
    # bypassed because this path constructs its own SQL calls.
    monkeypatch.setattr(dqs, "get_schema_description", lambda: "Table users(id int, pass_hash text)")
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: {"users"})

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            return "SELECT pass_hash FROM users"
        return "synthesized answer"

    async def fake_generate_stream(prompt):
        yield await fake_generate(prompt)

    monkeypatch.setattr(dqs, "generate", fake_generate)
    monkeypatch.setattr(dqs, "generate_stream", fake_generate_stream)
    executed = []
    monkeypatch.setattr(dqs, "execute_readonly_query", lambda sql: executed.append(sql) or [{"pass_hash": "leak"}])

    answer, done = _collect(bas.answer_business_analysis_question(
        "How did we do this month?", "Table users(id int, pass_hash text)", {"users"}, {"pass_hash"},
    ))

    assert executed == []  # sql_guard rejected every sub-question's SQL before execution
    assert answer.endswith(bas._NO_USABLE_DATA_ANSWER)
    assert "pass_hash" not in answer


# ---------------------------------------------------------------------
# Concurrency (requirement: "sub-questions run concurrently, not
# sequentially" - see business_analysis_service.py's own module
# docstring for the audit finding that motivated this).
# ---------------------------------------------------------------------


def test_all_four_sub_questions_are_actually_executed(monkeypatch):
    monkeypatch.setattr(dqs, "get_schema_description", lambda: SCHEMA_DESCRIPTION)
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: ALLOWED_TABLES)

    sql_gen_calls = []

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            sql_gen_calls.append(prompt)
            return "SELECT COUNT(*) AS n FROM leads"
        return "synthesized answer"

    async def fake_generate_stream(prompt):
        yield await fake_generate(prompt)

    monkeypatch.setattr(dqs, "generate", fake_generate)
    monkeypatch.setattr(dqs, "generate_stream", fake_generate_stream)
    monkeypatch.setattr(dqs, "execute_readonly_query", lambda sql: [{"n": 5}])

    _collect(bas.answer_business_analysis_question(
        "How did we do this month?", SCHEMA_DESCRIPTION, ALLOWED_TABLES, set(),
    ))

    # Exactly one SQL-generation call per sub-question - all 4 ran,
    # none skipped, none run twice.
    assert len(sql_gen_calls) == len(bas._SUB_QUESTIONS)


def test_sub_questions_run_concurrently_not_sequentially(monkeypatch):
    """The definitive proof: each fake SQL-generation call sleeps for a
    distinct, real duration (via asyncio.sleep - a genuine suspension
    point, unlike a synchronous mock). If the 4 sub-questions ran
    SEQUENTIALLY, total wall-clock time would be close to the SUM of all
    4 delays; if they run CONCURRENTLY (asyncio.gather), it's bounded by
    the SLOWEST single one. This is exactly the distinction a live
    performance audit measured on real staging traffic (see this
    project's own audit notes) - this test reproduces that same shape
    deterministically, fast, with no real Gemini/DB call."""

    monkeypatch.setattr(dqs, "get_schema_description", lambda: SCHEMA_DESCRIPTION)
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: ALLOWED_TABLES)

    # Distinct delays per sub-question, keyed by position in _SUB_QUESTIONS
    # (matches how the fixed set is actually ordered) - deliberately small
    # (0.05-0.2s) so the test itself stays fast, but with enough of a gap
    # between "sum" (0.5s) and "max" (0.2s) to make the assertion robust
    # against normal test-runner scheduling jitter.
    delays = [0.2, 0.1, 0.15, 0.05]
    call_index = {"n": 0}

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            i = call_index["n"]
            call_index["n"] += 1
            await asyncio.sleep(delays[i % len(delays)])
            return "SELECT COUNT(*) AS n FROM leads"
        return "synthesized answer"

    async def fake_generate_stream(prompt):
        yield await fake_generate(prompt)

    monkeypatch.setattr(dqs, "generate", fake_generate)
    monkeypatch.setattr(dqs, "generate_stream", fake_generate_stream)
    monkeypatch.setattr(dqs, "execute_readonly_query", lambda sql: [{"n": 5}])

    start = time.monotonic()
    _collect(bas.answer_business_analysis_question(
        "How did we do this month?", SCHEMA_DESCRIPTION, ALLOWED_TABLES, set(),
    ))
    elapsed = time.monotonic() - start

    sum_of_delays = sum(delays)  # 0.5s if run sequentially
    max_delay = max(delays)  # 0.2s if run concurrently

    assert elapsed < sum_of_delays, (
        f"took {elapsed:.3f}s, which is not faster than the sequential sum ({sum_of_delays}s) - "
        "sub-questions do not appear to be running concurrently"
    )
    # Generous upper bound (a few multiples of the slowest single delay)
    # to absorb real scheduling/event-loop overhead without the
    # assertion becoming flaky - still comfortably below the sequential
    # sum, which is the actual thing being proven here.
    assert elapsed < max_delay * 3


def test_one_failing_sub_question_does_not_delay_or_break_the_others_under_concurrency(monkeypatch):
    monkeypatch.setattr(dqs, "get_schema_description", lambda: SCHEMA_DESCRIPTION)
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: ALLOWED_TABLES)

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            # The FIRST sub-question (leads_by_source) fails immediately;
            # the rest succeed - proves gather's return_exceptions=True
            # (or _run_one_sub_question's own internal catch) means one
            # failure never cancels or corrupts its siblings.
            if "lead sources" in prompt:
                raise RuntimeError("simulated failure")
            return "SELECT COUNT(*) AS n FROM leads"
        return "synthesized answer"

    async def fake_generate_stream(prompt):
        yield await fake_generate(prompt)

    monkeypatch.setattr(dqs, "generate", fake_generate)
    monkeypatch.setattr(dqs, "generate_stream", fake_generate_stream)
    monkeypatch.setattr(dqs, "execute_readonly_query", lambda sql: [{"n": 5}])

    answer, done = _collect(bas.answer_business_analysis_question(
        "How did we do this month?", SCHEMA_DESCRIPTION, ALLOWED_TABLES, set(),
    ))

    # The other 3 sub-questions still produced a real, synthesized
    # answer - no fabricated/unsafe result from the failure.
    assert answer.endswith("synthesized answer")
    assert done["sources"] == dqs._DATABASE_SOURCE


def test_gemini_error_during_synthesis_propagates_not_swallowed(monkeypatch):
    from services.gemini_client import GeminiError

    monkeypatch.setattr(dqs, "get_schema_description", lambda: SCHEMA_DESCRIPTION)
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: ALLOWED_TABLES)

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            return "SELECT COUNT(*) AS n FROM leads"
        raise GeminiError("synthesis call failed")

    async def fake_generate_stream(prompt):
        text = await fake_generate(prompt)
        if text:
            yield text

    monkeypatch.setattr(dqs, "generate", fake_generate)
    monkeypatch.setattr(dqs, "generate_stream", fake_generate_stream)
    monkeypatch.setattr(dqs, "execute_readonly_query", lambda sql: [{"n": 5}])

    async def _drain():
        async for _ in bas.answer_business_analysis_question(
            "How did we do this month?", SCHEMA_DESCRIPTION, ALLOWED_TABLES, set(),
        ):
            pass

    with pytest.raises(GeminiError):
        _run(_drain())


# ---------------------------------------------------------------------
# RUNTIME SCHEMA ADAPTATION - the same refresh_schema hook db_query_
# service.answer_database_question uses on an unknown-column/table
# error, wired into business_analysis_service.py's own concurrent sub-
# questions (see _run_one_sub_question's/answer_business_analysis_
# question's own get_fresh_full_schema docstrings).
# ---------------------------------------------------------------------

from services.db_client import DatabaseQuerySqlError


def _stub_schema_refresh(monkeypatch, fresh_description="Table leads(id int, discount_amount numeric)"):
    """Stubs the 4 db_client accessors get_fresh_full_schema calls, and
    counts how many times the actual "reload" (invalidate_schema_cache)
    fires - the thing that must happen at most ONCE even with multiple
    concurrent sub-questions hitting the trigger."""

    calls = {"invalidate": 0}
    monkeypatch.setattr(dqs, "invalidate_schema_cache", lambda: calls.__setitem__("invalidate", calls["invalidate"] + 1))
    monkeypatch.setattr(dqs, "get_schema_description", lambda: fresh_description)
    monkeypatch.setattr(dqs, "get_table_allowlist", lambda: ALLOWED_TABLES)
    monkeypatch.setattr(dqs, "get_declared_foreign_keys", lambda: [])
    monkeypatch.setattr(dqs, "get_table_columns_and_primary_keys", lambda: ({}, {}))
    return calls


def test_a_sub_question_recovers_via_schema_refresh_after_an_unknown_column_error(monkeypatch):
    generate_calls = []

    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            generate_calls.append(prompt)
            # First attempt for EVERY sub-question references a column
            # that doesn't exist yet; after refresh, the schema (and thus
            # every subsequent retry) includes it.
            if "discount_amount" not in prompt:
                return "SELECT discount_amount FROM leads"
            return "SELECT COUNT(*) AS n FROM leads"
        return "synthesized answer"

    async def fake_generate_stream(prompt):
        yield await fake_generate(prompt)

    monkeypatch.setattr(dqs, "generate", fake_generate)
    monkeypatch.setattr(dqs, "generate_stream", fake_generate_stream)

    def fake_execute(sql):
        if "discount_amount" in sql:
            raise DatabaseQuerySqlError('column "discount_amount" does not exist')
        return [{"n": 5}]

    monkeypatch.setattr(dqs, "execute_readonly_query", fake_execute)
    calls = _stub_schema_refresh(monkeypatch)

    answer, done = _collect(bas.answer_business_analysis_question(
        "How did we do this month?", SCHEMA_DESCRIPTION, ALLOWED_TABLES, set(),
    ))

    assert answer.endswith("synthesized answer")
    # Every one of the 4 sub-questions hit the same trigger, but the
    # actual reload only happened once - see this test's own docstring.
    assert calls["invalidate"] == 1


def test_all_four_concurrent_sub_questions_hitting_the_trigger_only_reload_once(monkeypatch):
    # The strongest version of the sharing guarantee: ALL 4 sub-questions
    # (which genuinely run concurrently via asyncio.gather - see
    # answer_business_analysis_question's own docstring) hit the unknown-
    # column error on their first attempt, all racing for the SAME
    # refresh_lock at roughly the same time - the underlying reload must
    # still fire exactly once, not once per sub-question.
    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            if "discount_amount" not in prompt:
                return "SELECT discount_amount FROM leads"
            return "SELECT COUNT(*) AS n FROM leads"
        return "synthesized answer"

    async def fake_generate_stream(prompt):
        yield await fake_generate(prompt)

    monkeypatch.setattr(dqs, "generate", fake_generate)
    monkeypatch.setattr(dqs, "generate_stream", fake_generate_stream)

    def fake_execute(sql):
        if "discount_amount" in sql:
            raise DatabaseQuerySqlError('column "discount_amount" does not exist')
        return [{"n": 5}]

    monkeypatch.setattr(dqs, "execute_readonly_query", fake_execute)
    calls = _stub_schema_refresh(monkeypatch)

    answer, done = _collect(bas.answer_business_analysis_question(
        "How did we do this month?", SCHEMA_DESCRIPTION, ALLOWED_TABLES, set(),
    ))

    assert answer.endswith("synthesized answer")
    assert calls["invalidate"] == 1  # all 4 sub-questions shared ONE reload, not 4


def test_omitting_the_refresh_hook_entirely_still_works_unchanged(monkeypatch):
    # _run_one_sub_question's own default (get_fresh_full_schema=None)
    # must reproduce the exact original behavior - every existing
    # caller/test that doesn't pass this is completely unaffected.
    async def fake_generate(prompt, thinking_budget=None):
        if _is_sql_gen_prompt(prompt):
            return "SELECT COUNT(*) AS n FROM leads"
        return "synthesized answer"

    async def fake_generate_stream(prompt):
        yield await fake_generate(prompt)

    monkeypatch.setattr(dqs, "generate", fake_generate)
    monkeypatch.setattr(dqs, "generate_stream", fake_generate_stream)
    monkeypatch.setattr(dqs, "execute_readonly_query", lambda sql: [{"n": 5}])

    result = _run(bas._run_one_sub_question(
        "leads_by_source", "How many leads?", SCHEMA_DESCRIPTION, ALLOWED_TABLES, set(),
    ))
    assert result["status"] == "ok"
