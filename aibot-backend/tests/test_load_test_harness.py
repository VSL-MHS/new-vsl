# Unit tests for scripts/load_test_harness.py's own pure logic (requirement
# 9's own ask: "Add tests for the new harness itself where practical") -
# the percentile math and the PASS/FAIL/REVIEW verdict rule, WITHOUT
# actually running a concurrency load (that's an integration exercise, run
# deliberately via `python scripts/load_test_harness.py`, not part of the
# fast unit suite `pytest -q` runs on every change).

import sys
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"
sys.path.insert(0, str(SCRIPTS_DIR))

import load_test_harness as harness  # noqa: E402


def test_percentile_of_a_simple_sorted_list():
    values = [10, 20, 30, 40, 50]
    assert harness._percentile(values, 50) == 30
    assert harness._percentile(values, 0) == 10
    assert harness._percentile(values, 100) == 50


def test_percentile_of_an_empty_list_is_none():
    assert harness._percentile([], 95) is None


def test_percentile_of_a_single_value_list():
    assert harness._percentile([42], 50) == 42
    assert harness._percentile([42], 99) == 42


def _level(total, successful, error_pct, p95_ms):
    return {
        "total_requests": total,
        "successful_requests": successful,
        "error_percentage": error_pct,
        "p95_latency_ms": p95_ms,
    }


def test_verdict_is_pass_when_everything_is_within_thresholds():
    verdict, _ = harness._verdict_for_level(_level(50, 50, 0.0, 500), max_error_pct=20, max_p95_ms=15000)
    assert verdict == "PASS"


def test_verdict_is_fail_when_no_requests_were_sent_never_invents_a_pass():
    # This is the literal task requirement: "Do not invent a PASS if a
    # test could not actually be executed."
    verdict, reason = harness._verdict_for_level(_level(0, 0, None, None), max_error_pct=20, max_p95_ms=15000)
    assert verdict == "FAIL"
    assert "no requests" in reason.lower()


def test_verdict_is_fail_when_every_single_request_failed():
    verdict, reason = harness._verdict_for_level(_level(50, 0, 100.0, None), max_error_pct=20, max_p95_ms=15000)
    assert verdict == "FAIL"
    assert "every request failed" in reason.lower()


def test_verdict_is_fail_when_error_rate_exceeds_threshold():
    verdict, _ = harness._verdict_for_level(_level(50, 30, 40.0, 500), max_error_pct=20, max_p95_ms=15000)
    assert verdict == "FAIL"


def test_verdict_is_review_not_fail_when_only_latency_threshold_is_exceeded():
    # High latency under load is a real production concern worth
    # surfacing, but it's not the same severity as requests actually
    # failing - REVIEW, not FAIL, so a human decides whether it's
    # acceptable for this deployment's needs.
    verdict, _ = harness._verdict_for_level(_level(50, 50, 0.0, 20000), max_error_pct=20, max_p95_ms=15000)
    assert verdict == "REVIEW"


def test_mock_gemini_sql_generation_prompt_returns_canned_sql():
    import asyncio

    async def _check():
        from unittest.mock import patch
        from contextlib import ExitStack

        with ExitStack() as stack:
            harness._patch_gemini_mock(stack)
            from services import db_query_service
            sql = await db_query_service.generate("...\n\nQUESTION: x\n\nSQL:")
            answer = await db_query_service.generate("Answer this question in plain English...")
        return sql, answer

    sql, answer = asyncio.run(_check())
    assert sql == harness._MOCK_SQL
    assert answer == harness._MOCK_ANSWER
