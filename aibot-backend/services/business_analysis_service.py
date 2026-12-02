"""
BUSINESS_ANALYSIS: answers open-ended, multi-metric business questions -
"How did we do this month compared to last month, and what should we do
to improve?", "What are the biggest problems we should focus on right
now?" - that a single generated SQL query cannot answer.

Why this needs its own path: a live staging test of exactly these two
questions found (1) the first one never even reached the database -
services/intent_router.py's classify_intent had no signal recognizing it
as a database question at all, so it was declined as GENERAL_KNOWLEDGE
under this app's DB-only mode, and (2) the second one WAS correctly
routed to the database, but Gemini legitimately returned NO_QUERY for it
- "biggest problems" isn't a value or comparison one SQL query can
produce, unlike every other DATABASE_QUERY this app answers.

Deliberately NOT an agent framework. This is a FIXED, small set of
standard business-metric sub-questions (leads/sources, conversions,
payments collected, conversion rate by source - see _SUB_QUESTIONS)
covering exactly the metrics this feature was asked to support. Each one
goes through db_query_service._resolve_sql_and_rows() - the EXACT SAME
schema retrieval (schema_retrieval.build_focused_schema), SQL generation
(SQL_PROMPT, including business_rules/relationships), SQL Guard
validation, read-only execution, and (sql, rows) cache a normal
DATABASE_QUERY question already uses. Nothing here generates SQL itself,
touches the database directly, or adds a new validation/security layer -
every safety property already proven for a plain database question
(TEST-data exclusion, the `converted`/`payment_collected` business
rules, sql_guard's table/column allowlists) applies identically to each
sub-question here, with zero new code path for any of that.

Exactly ONE additional Gemini call (BUSINESS_ANALYSIS_PROMPT) then
synthesizes the verified sub-question results into one answer - the
prompt explicitly requires every claim to trace back to a retrieved
result and requires saying so plainly when a sub-question's data was
insufficient or unavailable, rather than guessing. If EVERY sub-question
comes back with nothing usable, no synthesis call is made at all (same
"don't spend a Gemini call on a prompt with nothing real to work from"
principle db_query_service.py's own pre-generation guards already use) -
a fixed, honest message is returned instead.

Latency note: the 4 sub-questions below have no data dependency on each
other, so they run CONCURRENTLY (asyncio.gather), not sequentially - a
live performance audit found SQL-generation alone accounts for ~90% of
this path's total latency, and running the 4 independent calls
concurrently bounds that phase by the SLOWEST single sub-question
instead of their sum (measured ~43% total-latency reduction on a real
staging run - see this project's own audit notes). This is purely a
SCHEDULING change: _run_one_sub_question/_resolve_sql_and_rows/SQL_PROMPT/
sql_guard/the (sql, rows) cache/business_rules are all completely
unchanged - each sub-question still goes through the exact same verified
pipeline, just started together instead of one after another. The final
synthesis prompt still only builds and runs AFTER every sub-question has
finished (await asyncio.gather(...) blocks until all of them are done),
so it never sees partial/still-running results.
"""

import asyncio
import logging
import time

from starlette.concurrency import run_in_threadpool

from services import db_query_service as dqs

logger = logging.getLogger("uvicorn")

# ---------------------------------------------------------------------
# Fixed sub-question set - covers "leads, conversions, conversion rate,
# payments, and sources" (the multi-metric comparisons this feature was
# asked to support) via natural-language questions already proven, live,
# to produce correct SQL through the existing pipeline (see this
# project's own live staging QA report - these are close paraphrases of
# the exact questions that passed independent verification there).
# Deliberately fixed/static, not dynamically planned - see this module's
# own docstring on why that keeps this simple rather than an agent loop.
# ---------------------------------------------------------------------

_SUB_QUESTIONS = [
    ("leads_by_source", "Which lead sources are doing better this month than last month, and which ones are dropping?"),
    ("conversions", "How many leads converted this month compared to last month?"),
    ("payments_collected", "What is the total payment collected this month compared to last month?"),
    ("conversion_rate_by_source", "What is the conversion rate by source this month compared to last month?"),
]

# User-facing progress line streamed as a normal "chunk" event right
# before each sub-question starts - a real live check found this path
# can legitimately take 2-3+ minutes (4 sequential Gemini SQL-generation
# calls), and with nothing streamed until the very end, the UI shows a
# bare spinner that whole time and looks frozen/broken. Reuses the
# EXISTING "chunk" event type rather than adding a new one - the frontend
# (frontend/src/services/api.js) already appends every chunk to the
# visible message in order with no changes needed, and these lines become
# a natural, honest preamble to the synthesized answer (an audit trail of
# what was actually checked), rather than a separate transient status
# that would need its own wire-protocol event type and frontend handling.
_PROGRESS_LABELS = {
    "leads_by_source": "Checking leads by source...",
    "conversions": "Checking conversions...",
    "payments_collected": "Checking payments collected...",
    "conversion_rate_by_source": "Checking conversion rate by source...",
}

BUSINESS_ANALYSIS_PROMPT = """You are a business analyst answering a question using ONLY the verified database results below. Each block was produced by a real, already-executed, read-only SQL query against the connected database - never invented, never assumed.

{conversation_context}USER QUESTION: {question}

VERIFIED METRICS:
{metrics_block}

Rules:
- Base every number, comparison, and claim ONLY on the VERIFIED METRICS above - never invent a figure, a cause, or a metric that isn't shown here.
- If a metric below is marked "insufficient data" or "unavailable", say so PLAINLY for that part of your answer instead of guessing, estimating, or silently skipping it.
- Explicitly call out what improved and what declined, citing the real numbers.
- Every recommendation must be directly traceable to one of the retrieved metrics above (e.g. "source X's lead volume/conversion rate dropped, so investigate X") - never a generic suggestion that isn't grounded in this specific data.
- If NONE of the metrics above actually support a confident recommendation, say that plainly rather than filling the gap with generic advice.
- Clearly separate two different kinds of statement, and never blend them into one unlabeled sentence: (1) FACTS - a number or comparison that is directly present in the VERIFIED METRICS above, stated plainly; (2) POSSIBLE CAUSES/HYPOTHESES - a plausible explanation for a fact, or a next step to investigate it, which the data itself does NOT prove. Label section (2) content explicitly as a hypothesis/possible explanation to investigate (e.g. "Possible cause (not confirmed by this data): ..." or "Worth investigating: ...") - never present a guessed cause with the same certainty as a verified number.
- Format numbers clearly (thousands separators for large values). Do not invent a currency/unit the data doesn't indicate.
- Be concise: no restated question, no lengthy preamble - short bullet points for FACTS and for HYPOTHESES/recommendations, straight to the numbers. Concise means fewer words, never fewer facts, never a dropped hypothesis label, never a skipped "insufficient/unavailable" disclosure - every rule above still applies in full.
{language_instruction}

ANSWER:"""

_NO_USABLE_DATA_ANSWER = (
    "I don't have enough recorded data to compare this month against last month reliably - none of the "
    "standard metrics (leads by source, conversions, payments collected, conversion rate) returned usable "
    "results. I'd rather say so than guess at a comparison or recommendation."
)


def _ms_since(start):
    return round((time.monotonic() - start) * 1000)


def _render_metric_block(result):
    label, question = result["label"], result["question"]
    if result["status"] == "ok":
        return f"### {label} ({question})\nStatus: ok\nResults: {result['rows']}"
    if result["status"] == "insufficient":
        return f"### {label} ({question})\nStatus: insufficient data - the query ran but returned no usable rows/values."
    return f"### {label} ({question})\nStatus: unavailable - {result['reason']}"


async def _run_one_sub_question(
    label, question, schema_description, allowed_tables, blocked_columns,
    declared_fks=None, table_columns=None, primary_keys=None, get_fresh_full_schema=None,
):
    """Runs `question` through the EXACT SAME verified pipeline a normal
    DATABASE_QUERY question uses (schema narrowing, SQL generation,
    sql_guard, read-only execution, the (sql, rows) cache - see
    db_query_service._resolve_sql_and_rows) and classifies the outcome
    into ok/insufficient/unavailable for the synthesis step above.
    Never raises for a per-sub-question failure - one bad sub-question
    degrades to "unavailable" for that metric alone, it doesn't fail the
    whole analysis (see this function's own caller).

    table_columns/primary_keys (both optional, default None - reproduces
    prior behavior exactly): passed straight through to build_focused_
    schema's own bounded local expansion, same as declared_fks - see
    schema_retrieval.select_relevant_tables' own docstring.

    get_fresh_full_schema: optional async callable, no arguments,
    returning a fresh (full_description, allowed_tables, declared_fks,
    table_columns, primary_keys) tuple - RUNTIME SCHEMA ADAPTATION (see
    db_query_service.answer_database_question's own refresh_schema
    closure, which this mirrors). Wrapped below into a per-sub-question
    refresh_schema closure that rebuilds THIS sub-question's own focused
    view from the shared fresh data, since each of the 4 concurrent sub-
    questions needs its own build_focused_schema(question, ...) call but
    the underlying full-schema reload only needs to happen once, shared
    across whichever of them hit the trigger first (see
    get_fresh_full_schema's own caller for how that sharing works)."""

    timings = {}
    focused_schema, selected_tables, _ = dqs.build_focused_schema(
        question, schema_description, declared_fks=declared_fks,
        table_columns=table_columns, primary_keys=primary_keys,
    )

    refresh_schema = None
    if get_fresh_full_schema is not None:
        async def refresh_schema():
            fresh_description, fresh_allowed_tables, fresh_fks, fresh_columns, fresh_pks = await get_fresh_full_schema()
            fresh_focused, fresh_selected, _ = dqs.build_focused_schema(
                question, fresh_description, declared_fks=fresh_fks,
                table_columns=fresh_columns, primary_keys=fresh_pks,
            )
            logger.info(f"[business-analysis] sub-question={label} schema re-narrowed after refresh to: {fresh_selected}")
            return fresh_focused, fresh_allowed_tables

    start = time.monotonic()
    try:
        outcome = await dqs._resolve_sql_and_rows(
            question, focused_schema, allowed_tables, timings, blocked_columns, refresh_schema=refresh_schema,
        )
    except Exception as error:  # a sub-question's own DatabaseError/SqlValidationError already
        # degrades inside _resolve_sql_and_rows - this is a genuinely
        # unexpected failure (e.g. GeminiError), which must not take down
        # every OTHER sub-question with it.
        logger.warning(f"[business-analysis] sub-question '{label}' failed unexpectedly: {error}")
        return {"label": label, "question": question, "status": "unavailable", "reason": str(error), "sql": None, "rows": None}
    elapsed_ms = _ms_since(start)

    logger.info(f"[business-analysis] sub-question={label} tables={selected_tables} elapsed_ms={elapsed_ms} outcome={outcome[0]}")

    if outcome[0] == "fallback":
        _, kind, sql = outcome
        return {"label": label, "question": question, "status": "unavailable", "reason": f"could not be answered ({kind})", "sql": sql, "rows": None}

    _, safe_sql, rows, _truncated = outcome

    if not rows or dqs._all_values_zero_or_null(rows):
        return {"label": label, "question": question, "status": "insufficient", "reason": None, "sql": safe_sql, "rows": rows}

    return {"label": label, "question": question, "status": "ok", "reason": None, "sql": safe_sql, "rows": rows}


async def answer_business_analysis_question(question, schema_description, allowed_tables, blocked_columns,
                                             language_instruction="", conversation_context="", declared_fks=None,
                                             table_columns=None, primary_keys=None):
    """Async generator - same {"type": "chunk"/"done", ...} event shape as
    db_query_service.answer_database_question, so routes/chat.py and
    chat_service.py need no changes to consume this (see db_query_service.
    answer_database_question's own new DATABASE_QUESTION_BUSINESS_ANALYSIS
    branch, the only caller of this function).

    schema_description/allowed_tables/blocked_columns/declared_fks are
    passed in by the caller (already fetched once for the whole /chat
    request) rather than re-fetched here - one schema/allowlist/blocked-
    columns/declared-FK load per request, shared across every sub-
    question, same as a plain DATA question's own single schema load.
    declared_fks (optional, default None - reproduces prior behavior
    exactly) lets each sub-question's own schema retrieval also trust
    real declared FK constraints, same as db_query_service.py's plain
    DATA/WHY path - see schema_retrieval.build_focused_schema's own
    docstring for the genericity-test bug this closes.
    """

    request_start = time.monotonic()

    # All 4 progress lines are shown up front now, since the sub-
    # questions genuinely start together rather than one after another -
    # this is the honest reflection of what's actually happening
    # (previously each line preceded its own sequential run; that
    # ordering no longer applies once they run concurrently below).
    for label, _sub_question in _SUB_QUESTIONS:
        yield {"type": "chunk", "text": _PROGRESS_LABELS.get(label, f"Checking {label}...") + "\n"}

    # The 4 sub-questions are fully independent (no sub-question's SQL
    # depends on another's result) - asyncio.gather runs them
    # concurrently instead of the previous sequential for-loop. Order is
    # preserved regardless of which finishes first (gather returns
    # results in the same order as the input awaitables), so
    # metrics_block below is built deterministically, same as before.
    # return_exceptions=True is a pure safety net for this SCHEDULING
    # layer only - _run_one_sub_question already catches every exception
    # itself and never raises (see its own docstring); this just also
    # tolerates the extremely unlikely case of one escaping anyway,
    # without one bad sub-question cancelling the other 3 concurrent
    # tasks the way a plain (non-return_exceptions) gather() would.
    #
    # RUNTIME SCHEMA ADAPTATION, shared across all 4 concurrent sub-
    # questions (see db_query_service.answer_database_question's own
    # refresh_schema closure, which this mirrors): if two sub-questions
    # both hit an unknown-column/table error around the same time, the
    # actual invalidate-and-reload only happens ONCE - the lock below
    # makes the second caller simply await and reuse the first's result
    # instead of redundantly reloading a second time.
    refresh_lock = asyncio.Lock()
    refresh_state = {"done": False, "result": None}

    async def get_fresh_full_schema():
        async with refresh_lock:
            if refresh_state["done"]:
                return refresh_state["result"]
            dqs.invalidate_schema_cache()
            fresh_description = await run_in_threadpool(dqs.get_schema_description)
            fresh_allowed_tables = await run_in_threadpool(dqs.get_table_allowlist)
            fresh_declared_fks = await run_in_threadpool(dqs.get_declared_foreign_keys)
            fresh_table_columns, fresh_primary_keys = await run_in_threadpool(dqs.get_table_columns_and_primary_keys)
            refresh_state["result"] = (
                fresh_description, fresh_allowed_tables, fresh_declared_fks, fresh_table_columns, fresh_primary_keys,
            )
            refresh_state["done"] = True
            return refresh_state["result"]

    raw_results = await asyncio.gather(
        *(
            _run_one_sub_question(
                label, sub_question, schema_description, allowed_tables, blocked_columns,
                declared_fks, table_columns, primary_keys, get_fresh_full_schema=get_fresh_full_schema,
            )
            for label, sub_question in _SUB_QUESTIONS
        ),
        return_exceptions=True,
    )

    results = []
    for (label, sub_question), raw in zip(_SUB_QUESTIONS, raw_results):
        if isinstance(raw, BaseException):
            logger.warning(f"[business-analysis] sub-question '{label}' failed unexpectedly: {raw}")
            results.append({
                "label": label, "question": sub_question, "status": "unavailable",
                "reason": str(raw), "sql": None, "rows": None,
            })
        else:
            results.append(raw)

    usable = [r for r in results if r["status"] == "ok"]

    if not usable:
        logger.info(f"[business-analysis] total_ms={_ms_since(request_start)} outcome=no_usable_data")
        yield {"type": "chunk", "text": "\n" + _NO_USABLE_DATA_ANSWER}
        yield {"type": "done", "sources": [], "sql": None, "rows": None, "truncated": False}
        return

    metrics_block = "\n\n".join(_render_metric_block(r) for r in results)
    prompt = BUSINESS_ANALYSIS_PROMPT.format(
        question=question,
        metrics_block=metrics_block,
        conversation_context=conversation_context,
        language_instruction=language_instruction,
    )

    yield {"type": "chunk", "text": "\n"}

    answer_gen_start = time.monotonic()
    try:
        async for chunk in dqs.generate_stream(prompt):
            yield {"type": "chunk", "text": chunk}
    except dqs.GeminiError as error:
        logger.info(f"[business-analysis] total_ms={_ms_since(request_start)} outcome=answer_gen_failed")
        raise error  # matches every other answer_* path's GeminiError -> chat.py's error event

    logger.info(
        f"[business-analysis] total_ms={_ms_since(request_start)} "
        f"answer_gen_ms={_ms_since(answer_gen_start)} usable_metrics={len(usable)}/{len(results)}"
    )
    yield {"type": "done", "sources": dqs._DATABASE_SOURCE, "sql": None, "rows": None, "truncated": False}
