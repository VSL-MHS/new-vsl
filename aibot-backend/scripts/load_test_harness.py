"""
Production-scale concurrency/stress harness for the /chat DATABASE_QUERY
pipeline (requirements 3, 8, 9 of this project's own production-scale
testing task).

Runs the REAL FastAPI app (main.app) in-process via httpx's ASGI
transport - no separate uvicorn process, no real network hop - so this
exercises the REAL request pipeline end to end: routes/chat.py's routing,
services/rate_limiter.py's per-client throttle, services/schema_
retrieval.py's narrowing, services/sql_guard.py's validation, and
services/db_client.py's REAL connection pool (pool_size=5, max_overflow=2
- see db_client.get_engine()) against whatever database backend/.env
actually points at.

SAFETY: this harness only ever sends questions through the same read-only
/chat pipeline every real user request already goes through - sql_guard.py
and the read-only DB role are exactly as active here as in production.
Nothing here writes to the database. Point backend/.env at STAGING only
before running this - the harness itself has no override for that.

Two Gemini modes (requirement 3's own explicit ask - "do not call Gemini
unnecessarily just to generate huge load"):

  --gemini-mode mock (default)
      Patches generate()/generate_stream() at every call site that would
      otherwise reach the network (see _patch_gemini_mock's own docstring
      for the full list) to return instantly. All latency measured is
      real app/DB/pool latency, not Gemini's - the right mode for the
      high-concurrency levels (25/50/100) this task asks for, since a
      real Gemini call at that concurrency would be slow, expensive, and
      would measure Gemini's OWN rate limiting instead of this app's.

  --gemini-mode real
      Makes real Gemini calls - meant only for a SMALL validation run
      (low concurrency, few requests) to confirm the pipeline still works
      end-to-end with the real model, not for generating load.

Usage:
    cd backend
    venv\\Scripts\\python.exe scripts\\load_test_harness.py --levels 5,10,25,50,100
    venv\\Scripts\\python.exe scripts\\load_test_harness.py --gemini-mode real --levels 5

Writes a timestamped JSON report + CSV summary to eval/load_test_results/,
and prints a human-readable summary with PASS/FAIL/REVIEW verdicts to
stdout. Never invents a PASS for a level that could not actually be run
(e.g. every request failing outright) - see _verdict_for_level.
"""

import argparse
import asyncio
import csv
import json
import statistics
import sys
import time
import uuid
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

import config  # noqa: E402 - loads .env before any service import needs it

import httpx  # noqa: E402

from main import app  # noqa: E402
from services import db_client  # noqa: E402

EVAL_DIR = BACKEND_DIR / "eval" / "load_test_results"

DEFAULT_LEVELS = [5, 10, 25, 50, 100]
DEFAULT_REAL_GEMINI_LEVELS = [5]

# A real, previously-verified-correct database question (see this
# project's own live staging QA report) - deliberately NOT "today"/
# "yesterday" (those can legitimately trigger the zero-row anti-
# fabrication guard depending on when this is run, which would read as a
# failure here when it's actually correct behavior).
DEFAULT_QUESTION = "How many leads converted this month?"


# ---------------------------------------------------------------------
# Gemini mocking - every call site that could otherwise reach the
# network for a plain DATABASE_QUERY question through /chat.
# ---------------------------------------------------------------------

_MOCK_SQL = "SELECT COUNT(*) AS n FROM leads"
_MOCK_ANSWER = "There are 42 matching leads. (mocked Gemini response - load test)"


def _patch_gemini_mock(stack: ExitStack):
    """Patches every generate()/generate_stream() binding a plain
    DATABASE_QUERY request through /chat can reach - see the grep this
    harness's own author ran across services/*.py before writing this
    list (db_query_service for SQL + answer generation, query_normalizer
    for non-English rewriting, chat_memory for session summarization) -
    NOT the multimodal/voice/PDF ones (image/audio/live), which a plain
    typed database question never calls."""

    async def fake_generate(prompt):
        # SQL_PROMPT always ends with "SQL:" (see db_query_service.py) -
        # anything else here is an ANSWER-generation or normalization/
        # summarization call, which just needs some non-empty text back.
        if prompt.rstrip().endswith("SQL:"):
            return _MOCK_SQL
        return _MOCK_ANSWER

    async def fake_generate_stream(prompt):
        text = await fake_generate(prompt)
        yield text

    for module_name in ("services.db_query_service", "services.query_normalizer", "services.chat_memory"):
        module = sys.modules.get(module_name) or __import__(module_name, fromlist=["_"])
        if hasattr(module, "generate"):
            stack.enter_context(patch.object(module, "generate", fake_generate))
        if hasattr(module, "generate_stream"):
            stack.enter_context(patch.object(module, "generate_stream", fake_generate_stream))


# ---------------------------------------------------------------------
# DB/Gemini latency instrumentation - aggregate, not per-request (see
# module docstring): every real DB call and every real/mocked Gemini call
# made during a run is timed and appended to a shared, lock-free list
# (GIL-protected list.append is safe enough for this aggregate-stats
# purpose - see this function's own note on why per-request attribution
# isn't attempted).
# ---------------------------------------------------------------------


def _instrument_db_and_gemini(stack: ExitStack, db_latencies_ms: list, gemini_latencies_ms: list):
    real_execute = db_client.execute_readonly_query

    def timed_execute(sql):
        start = time.monotonic()
        try:
            return real_execute(sql)
        finally:
            db_latencies_ms.append((time.monotonic() - start) * 1000)

    stack.enter_context(patch.object(db_client, "execute_readonly_query", timed_execute))
    # db_query_service imported execute_readonly_query by name - patch its
    # own binding too, same reason chat_memory/query_normalizer needed
    # their own generate() patched above.
    import services.db_query_service as dqs
    stack.enter_context(patch.object(dqs, "execute_readonly_query", timed_execute))

    real_generate = dqs.generate

    async def timed_generate(prompt):
        start = time.monotonic()
        try:
            return await real_generate(prompt)
        finally:
            gemini_latencies_ms.append((time.monotonic() - start) * 1000)

    stack.enter_context(patch.object(dqs, "generate", timed_generate))

    real_stream = dqs.generate_stream

    async def timed_generate_stream(prompt):
        start = time.monotonic()
        try:
            async for chunk in real_stream(prompt):
                yield chunk
        finally:
            gemini_latencies_ms.append((time.monotonic() - start) * 1000)

    stack.enter_context(patch.object(dqs, "generate_stream", timed_generate_stream))


# ---------------------------------------------------------------------
# One simulated request
# ---------------------------------------------------------------------


async def _one_request(client: httpx.AsyncClient, question: str, virtual_user_index: int, timeout_s: float,
                        unique_questions: bool = False):
    """POST /chat as one simulated, distinct client. Uses a distinct
    X-Forwarded-For per virtual user (services/rate_limiter.py's own
    _client_key() prefers this header - see its docstring) so N concurrent
    simulated users are genuinely treated as N distinct clients by the
    REAL rate limiter, instead of all sharing this one process's single
    loopback IP and tripping RATE_LIMIT_MAX_REQUESTS as a testing
    artifact rather than a real finding."""

    session_id = str(uuid.uuid4())
    fake_ip = f"10.{(virtual_user_index >> 16) & 255}.{(virtual_user_index >> 8) & 255}.{virtual_user_index & 255}"
    effective_question = question if not unique_questions else f"{question} (virtual user {virtual_user_index}, run {session_id[:8]})"

    start = time.monotonic()
    outcome = {"ok": False, "status": None, "error": None, "latency_ms": None}
    try:
        response = await client.post(
            "/chat",
            json={"question": effective_question, "session_id": session_id},
            headers={"X-Forwarded-For": fake_ip},
            timeout=timeout_s,
        )
        outcome["status"] = response.status_code
        if response.status_code == 429:
            outcome["error"] = "rate_limited"
        elif response.status_code != 200:
            outcome["error"] = f"http_{response.status_code}"
        else:
            saw_done = False
            saw_error_event = False
            for line in response.text.strip().splitlines():
                if not line:
                    continue
                event = json.loads(line)
                if event.get("type") == "done":
                    saw_done = True
                elif event.get("type") == "error":
                    saw_error_event = True
                    outcome["error"] = f"stream_error: {event.get('detail')}"
            if saw_error_event:
                pass  # error already recorded above
            elif not saw_done:
                outcome["error"] = "no_done_event"
            else:
                outcome["ok"] = True
    except httpx.TimeoutException:
        outcome["error"] = "client_timeout"
    except Exception as error:  # noqa: BLE001 - a load test must record ANY failure, not just expected ones
        message = str(error)
        if "QueuePool" in message or "connection timed out" in message.lower():
            outcome["error"] = "connection_pool_exhaustion"
        else:
            outcome["error"] = f"exception: {message[:200]}"

    outcome["latency_ms"] = (time.monotonic() - start) * 1000
    return outcome


# ---------------------------------------------------------------------
# One concurrency level
# ---------------------------------------------------------------------


def _percentile(sorted_values, pct):
    if not sorted_values:
        return None
    index = min(len(sorted_values) - 1, int(round((pct / 100) * (len(sorted_values) - 1))))
    return sorted_values[index]


async def _run_level(app, concurrency, question, timeout_s, db_latencies_ms, gemini_latencies_ms, unique_questions=False):
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://loadtest.local") as client:
        tasks = [_one_request(client, question, i, timeout_s, unique_questions) for i in range(concurrency)]
        results = await asyncio.gather(*tasks)

    latencies = sorted(r["latency_ms"] for r in results)
    successes = [r for r in results if r["ok"]]
    failures = [r for r in results if not r["ok"]]
    error_counts = {}
    for r in failures:
        error_counts[r["error"]] = error_counts.get(r["error"], 0) + 1

    return {
        "concurrency": concurrency,
        "total_requests": len(results),
        "successful_requests": len(successes),
        "failed_requests": len(failures),
        "error_percentage": round(100 * len(failures) / len(results), 2) if results else None,
        "error_breakdown": error_counts,
        "timeout_count": error_counts.get("client_timeout", 0),
        "connection_pool_exhaustion_count": error_counts.get("connection_pool_exhaustion", 0),
        "rate_limited_count": error_counts.get("rate_limited", 0),
        "avg_latency_ms": round(statistics.mean(latencies), 1) if latencies else None,
        "p50_latency_ms": round(_percentile(latencies, 50), 1) if latencies else None,
        "p95_latency_ms": round(_percentile(latencies, 95), 1) if latencies else None,
        "p99_latency_ms": round(_percentile(latencies, 99), 1) if latencies else None,
    }


def _verdict_for_level(level_result, max_error_pct, max_p95_ms):
    """Never invents a PASS - a level with zero successful requests (the
    harness itself couldn't exercise anything, e.g. every request errored
    before even reaching the app) is FAIL, not a lucky 0% "no errors seen"
    PASS."""

    if level_result["total_requests"] == 0:
        return "FAIL", "no requests were sent"
    if level_result["successful_requests"] == 0:
        return "FAIL", "every request failed - nothing was actually validated at this concurrency"
    if level_result["error_percentage"] > max_error_pct:
        return "FAIL", f"error rate {level_result['error_percentage']}% exceeds threshold {max_error_pct}%"
    if level_result["p95_latency_ms"] is not None and level_result["p95_latency_ms"] > max_p95_ms:
        return "REVIEW", f"P95 latency {level_result['p95_latency_ms']}ms exceeds threshold {max_p95_ms}ms"
    return "PASS", "within thresholds"


# ---------------------------------------------------------------------
# Companion pytest suites this harness folds into ONE combined report -
# see requirement 9's own ask for a single report covering security/
# failure-simulation/isolation findings alongside the concurrency numbers.
# ---------------------------------------------------------------------

_COMPANION_TEST_FILES = {
    "large_schema_retrieval": "tests/test_schema_retrieval_at_scale.py",
    "security_hardening": "tests/test_security_hardening.py",
    "gemini_and_db_failure_simulation": "tests/test_failure_simulation.py",
    "session_and_cache_isolation": "tests/test_session_cache_isolation.py",
}


def _run_companion_pytest_suites():
    import subprocess

    results = {}
    for label, rel_path in _COMPANION_TEST_FILES.items():
        proc = subprocess.run(
            [sys.executable, "-m", "pytest", "-q", rel_path],
            cwd=str(BACKEND_DIR),
            capture_output=True,
            text=True,
        )
        last_line = next((l for l in reversed(proc.stdout.strip().splitlines()) if l.strip()), "")
        results[label] = {
            "pass": proc.returncode == 0,
            "summary_line": last_line,
        }
    return results


# ---------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--levels", default=",".join(str(n) for n in DEFAULT_LEVELS),
                         help="Comma-separated concurrency levels to run in mock-Gemini mode.")
    parser.add_argument("--gemini-mode", choices=["mock", "real", "both"], default="mock")
    parser.add_argument("--real-levels", default=",".join(str(n) for n in DEFAULT_REAL_GEMINI_LEVELS),
                         help="Concurrency levels for the small real-Gemini validation run.")
    parser.add_argument("--question", default=DEFAULT_QUESTION)
    parser.add_argument("--timeout", type=float, default=60.0, help="Per-request client timeout, seconds.")
    parser.add_argument("--max-error-pct", type=float, default=20.0,
                         help="Stress-test threshold: error%% above this marks a level FAIL.")
    parser.add_argument("--max-p95-ms", type=float, default=15000.0,
                         help="Stress-test threshold: P95 latency above this marks a level REVIEW.")
    parser.add_argument("--skip-companion-tests", action="store_true",
                         help="Skip running the companion pytest suites (schema/security/failure/isolation).")
    parser.add_argument("--unique-questions", action="store_true",
                         help="Append a unique marker per virtual user so db_query_service's own "
                              "45s (sql, rows) cache cannot deduplicate requests - use this to measure "
                              "genuine per-request DB connection-pool contention instead of cache-hit "
                              "latency (the default run reuses one literal question, which is realistic "
                              "for 'many users ask the same thing' but under-counts real DB round trips).")
    parser.add_argument("--million-row-db-url", default=None,
                         help="Optional: a scratch/synthetic Postgres URL for the large-database "
                              "(millions of rows) check. Omitted by default - see this project's own "
                              "decision to NOT write synthetic data to the real staging database.")
    args = parser.parse_args()

    EVAL_DIR.mkdir(parents=True, exist_ok=True)
    run_id = time.strftime("%Y%m%d_%H%M%S")

    report = {
        "run_id": run_id,
        "config": {
            "levels": args.levels,
            "gemini_mode": args.gemini_mode,
            "real_levels": args.real_levels,
            "question": args.question,
            "timeout_s": args.timeout,
            "max_error_pct": args.max_error_pct,
            "max_p95_ms": args.max_p95_ms,
            "db_pool_size": 5,
            "db_pool_max_overflow": 2,
        },
        "large_database_millions_of_rows": {
            "status": "REVIEW",
            "reason": (
                "Not executed. The only reachable Postgres is the real staging database "
                "(vsl_staging, real business data, read-only access via SSH tunnel) - inserting "
                "millions of synthetic rows there was explicitly declined. No local/synthetic "
                "scratch Postgres was available in this environment. Pass --million-row-db-url "
                "pointing at a disposable Postgres instance to actually execute this check."
            ),
        } if not args.million_row_db_url else {"status": "NOT_IMPLEMENTED_YET", "url_provided": True},
        "concurrency_levels": [],
        "real_gemini_validation_levels": [],
        "companion_test_suites": {},
    }

    levels = [int(n) for n in args.levels.split(",") if n.strip()]
    real_levels = [int(n) for n in args.real_levels.split(",") if n.strip()]

    db_latencies_ms = []
    gemini_latencies_ms = []

    if args.gemini_mode in ("mock", "both"):
        print(f"\n=== Mock-Gemini concurrency run: levels {levels} ===")
        with ExitStack() as stack:
            _patch_gemini_mock(stack)
            _instrument_db_and_gemini(stack, db_latencies_ms, gemini_latencies_ms)
            for level in levels:
                print(f"  running concurrency={level} ...", end=" ", flush=True)
                result = asyncio.run(_run_level(app, level, args.question, args.timeout, db_latencies_ms, gemini_latencies_ms, args.unique_questions))
                verdict, reason = _verdict_for_level(result, args.max_error_pct, args.max_p95_ms)
                result["verdict"] = verdict
                result["verdict_reason"] = reason
                result["mode"] = "mock"
                report["concurrency_levels"].append(result)
                print(f"{verdict} ({result['successful_requests']}/{result['total_requests']} ok, "
                      f"P95={result['p95_latency_ms']}ms, errors={result['error_breakdown']})")
                if verdict == "FAIL":
                    print(f"  -> stress threshold breached at concurrency={level}: {reason}")
                    break

    if args.gemini_mode in ("real", "both"):
        if not config.GEMINI_API_KEY:
            print("\n=== Real-Gemini validation run SKIPPED: GEMINI_API_KEY not set ===")
            report["real_gemini_validation_levels"].append({"status": "REVIEW", "reason": "GEMINI_API_KEY not configured"})
        else:
            print(f"\n=== Real-Gemini validation run: levels {real_levels} (real API calls, kept small) ===")
            gemini_real_db_latencies_ms = []
            gemini_real_gemini_latencies_ms = []
            with ExitStack() as stack:
                _instrument_db_and_gemini(stack, gemini_real_db_latencies_ms, gemini_real_gemini_latencies_ms)
                for level in real_levels:
                    print(f"  running concurrency={level} (real Gemini) ...", end=" ", flush=True)
                    result = asyncio.run(_run_level(app, level, args.question, args.timeout,
                                                     gemini_real_db_latencies_ms, gemini_real_gemini_latencies_ms,
                                                     args.unique_questions))
                    verdict, reason = _verdict_for_level(result, args.max_error_pct, args.max_p95_ms)
                    result["verdict"] = verdict
                    result["verdict_reason"] = reason
                    result["mode"] = "real"
                    report["real_gemini_validation_levels"].append(result)
                    print(f"{verdict} ({result['successful_requests']}/{result['total_requests']} ok, "
                          f"P95={result['p95_latency_ms']}ms)")

    def _latency_summary(values):
        if not values:
            return None
        s = sorted(values)
        return {
            "count": len(s),
            "avg_ms": round(statistics.mean(s), 1),
            "p50_ms": round(_percentile(s, 50), 1),
            "p95_ms": round(_percentile(s, 95), 1),
            "p99_ms": round(_percentile(s, 99), 1),
        }

    report["db_latency_ms"] = _latency_summary(db_latencies_ms)
    report["gemini_latency_ms"] = _latency_summary(gemini_latencies_ms)

    if not args.skip_companion_tests:
        print("\n=== Companion pytest suites (schema-at-scale, security, failure simulation, isolation) ===")
        companion_results = _run_companion_pytest_suites()
        report["companion_test_suites"] = companion_results
        for label, result in companion_results.items():
            print(f"  {label}: {'PASS' if result['pass'] else 'FAIL'} - {result['summary_line']}")

    json_path = EVAL_DIR / f"{run_id}.json"
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)

    csv_path = EVAL_DIR / f"{run_id}_concurrency.csv"
    all_levels = report["concurrency_levels"] + report["real_gemini_validation_levels"]
    if all_levels:
        with open(csv_path, "w", newline="", encoding="utf-8") as f:
            fieldnames = [k for k in all_levels[0].keys() if k != "error_breakdown"]
            writer = csv.DictWriter(f, fieldnames=fieldnames)
            writer.writeheader()
            for row in all_levels:
                writer.writerow({k: v for k, v in row.items() if k != "error_breakdown"})

    print(f"\nReport written to:\n  {json_path}\n  {csv_path}")
    print("\n=== SUMMARY ===")
    print(f"Large database (millions of rows): {report['large_database_millions_of_rows']['status']}")
    for level_result in report["concurrency_levels"]:
        print(f"  concurrency={level_result['concurrency']:>4}: {level_result['verdict']:<6} "
              f"({level_result['successful_requests']}/{level_result['total_requests']} ok, "
              f"error%={level_result['error_percentage']}, P50={level_result['p50_latency_ms']}ms, "
              f"P95={level_result['p95_latency_ms']}ms, P99={level_result['p99_latency_ms']}ms, "
              f"pool_exhaustion={level_result['connection_pool_exhaustion_count']}, "
              f"timeouts={level_result['timeout_count']})")
    if report["db_latency_ms"]:
        print(f"DB latency (all requests, aggregate): {report['db_latency_ms']}")
    if report["gemini_latency_ms"]:
        print(f"Gemini latency (all requests, aggregate): {report['gemini_latency_ms']}")
    for label, result in report["companion_test_suites"].items():
        print(f"{label}: {'PASS' if result['pass'] else 'FAIL'}")


if __name__ == "__main__":
    main()
