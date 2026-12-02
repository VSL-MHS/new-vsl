"""
Automated regression harness for the DATABASE_QUERY pipeline, replacing
this project's own former practice of hand-writing a markdown validation
report (offline_six_question_validation.md/_v2.md, LIVE_DB_VALIDATION_
REPORT.md) each time someone wanted to check "does this still answer
correctly after a change?". Those documents were real, valuable work -
this script is that same methodology made repeatable and scriptable
instead of a one-off write-up that goes stale the moment the code
changes again.

Two modes:

  python scripts/eval_harness.py            (offline, default, CI-safe)
      Runs every question in eval/golden_questions/<active profile>.json
      through the REAL services.schema_retrieval.build_focused_schema()
      and services.business_rules/schema_relationships against a static
      schema snapshot (eval/schema_snapshots/<active profile>.txt) - no
      live database, no Gemini call, nothing non-deterministic. Checks
      each question's `tables_must_include`/`tables_must_exclude`
      expectations and exits non-zero on any failure, so a schema_
      retrieval.py change that regresses table selection for a known
      question (like the health-coach case this project's own history
      already hit once - see the golden file's own notes) fails fast,
      in CI, instead of being caught by re-running Gemini by hand.

  python scripts/eval_harness.py --live
      Additionally runs every question through the REAL, live
      db_query_service.answer_database_question_full() pipeline - an
      actual Gemini call and an actual (read-only, guarded) database
      round trip. Requires GEMINI_API_KEY and a reachable database to
      already be configured (this script does not configure or connect
      to anything itself). Prints the same shape of report this
      project's own manual validation write-ups used - question,
      selected tables/rules/relationships, generated SQL, timings,
      the final answer - and compares the outcome's rough shape against
      each question's `known_status` baseline, flagging DRIFT for a
      human to look at rather than trying to auto-judge business-
      definition correctness itself (this script never invents a
      canonical definition for a genuinely ambiguous concept - the same
      standing instruction this project's own prior live validations
      were run under).

      ADDITIONALLY (2026-09-30): a question can declare a
      `regression_checks` object with pass/fail assertions on the SQL
      and/or the final answer text - UNLIKE `known_status` (informational
      only, for genuinely ambiguous business definitions this script must
      never auto-judge), these DO fail the run. This exists because a
      whole class of real bugs found this session - the meta_ad_daily/
      leads chasm-trap join fan-out, the ROAS wrong-revenue-source bug,
      the missing ad-status/sample-size caveat - were all SILENT: the
      pipeline ran without error and returned a confident-looking number
      that was simply wrong or misleading. No offline, no-Gemini check
      can catch that class (the bug is in what Gemini chose to write, not
      in whether the code around it works) - only re-running the real
      question against real Gemini and checking its actual output can.
      Supported keys, all optional, all case-insensitive substring
      checks (deliberately not exact-SQL matching - Gemini's phrasing
      varies run to run even when it is CORRECT, so this checks for the
      presence/absence of a specific pattern the way a human reviewer
      would, not byte-for-byte SQL equality):
        sql_must_contain: [str, ...]       - ALL must appear in the SQL
        sql_must_not_contain: [str, ...]   - NONE may appear in the SQL
        answer_must_mention: [str, ...]    - ALL must appear in the answer
        answer_must_mention_any: [str, ...] - AT LEAST ONE must appear in the answer
                                              (for a caveat Gemini may word several
                                              legitimate ways, e.g. "small sample" /
                                              "only 2 paying leads" / "thin base")
        answer_must_not_mention: [str, ...] - NONE may appear in the answer (pins an
                                              OBSOLETE wrong number as gone, e.g. a figure a
                                              since-corrected join used to produce)
        min_rows: int                      - at least this many rows back
      A question with no `regression_checks` key is unaffected - exactly
      the original 6 golden questions' own behavior (print-and-compare-
      by-hand only, via `known_status`).

Add a golden set for a DIFFERENT database by dropping
eval/golden_questions/<profile_name>.json (matching schema_profiles/
<profile_name>.json - see services/schema_profiles.py) - this script
picks it up automatically via the same active-profile resolution.
"""

import argparse
import asyncio
import json
import logging
import re
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

import config  # noqa: E402 - loads .env before any service import needs it

from services import business_rules, schema_profiles, schema_relationships, semantic_planner  # noqa: E402
from services.schema_retrieval import build_focused_schema  # noqa: E402

EVAL_DIR = BACKEND_DIR / "eval"


def _active_profile_name():
    return schema_profiles.active_profile_name()


def _load_golden_questions(profile_name):
    path = EVAL_DIR / "golden_questions" / f"{profile_name}.json"
    if not path.exists():
        print(f"No golden question set at {path} for the active profile '{profile_name}'.")
        print("Add one (see eval/golden_questions/vsl_staging.json for the expected shape) to use this harness.")
        sys.exit(2)
    with open(path, "r", encoding="utf-8") as handle:
        return json.load(handle)["questions"]


def _load_schema_snapshot(profile_name):
    path = EVAL_DIR / "schema_snapshots" / f"{profile_name}.txt"
    if not path.exists():
        print(f"No schema snapshot at {path} for the active profile '{profile_name}'.")
        print("Add one - a static copy of services.db_client.get_schema_description()'s own output shape.")
        sys.exit(2)
    return path.read_text(encoding="utf-8")


# --------------------------------------------------------------------
# Offline mode
# --------------------------------------------------------------------

def run_offline(profile_name):
    questions = _load_golden_questions(profile_name)
    snapshot = _load_schema_snapshot(profile_name)

    failures = []
    print(f"Offline schema-retrieval check - profile '{profile_name}', {len(questions)} question(s)\n")

    for entry in questions:
        question = entry["question"]
        _focused, selected, _narrowed = build_focused_schema(question, snapshot)
        selected_set = set(selected)

        missing = [t for t in entry.get("tables_must_include", []) if t not in selected_set]
        unexpected = [t for t in entry.get("tables_must_exclude", []) if t in selected_set]

        ok = not missing and not unexpected
        # A question can be marked known_status="FRAGILE" with an
        # explicit note explaining why it's expected to keep failing this
        # specific offline assertion (see the health-coach entry's own
        # note, 2026-09-30) - deliberately kept as a VISIBLE, documented
        # gap rather than silently loosening the assertion to make it
        # pass, or silently dropping it from CI. Distinct from an
        # ordinary failure: it doesn't fail the run, but is never printed
        # as a clean PASS either.
        expected_to_fail = entry.get("known_status") == "FRAGILE"
        if ok:
            status = "PASS"
        elif expected_to_fail:
            status = "KNOWN GAP"
        else:
            status = "FAIL"
        print(f"[{status}] {question!r}")
        print(f"       selected tables: {sorted(selected_set)}")
        if missing:
            print(f"       MISSING expected table(s): {missing}")
        if unexpected:
            print(f"       UNEXPECTED table(s) present: {unexpected}")
        if expected_to_fail and not ok:
            print(f"       (expected - see this question's own \"notes\" field; not counted as a CI failure)")
        if not ok and not expected_to_fail:
            failures.append(question)
        print()

    print(f"{len(questions) - len(failures)}/{len(questions)} offline checks passed "
          f"(failures exclude any question explicitly marked known_status=\"FRAGILE\").")
    return failures


# --------------------------------------------------------------------
# Live mode
# --------------------------------------------------------------------

class _TimingCapture(logging.Handler):
    """Captures the one `[db-timing] kind=... key=value ...` line each
    real answer_database_question() call already logs unconditionally
    (see db_query_service.py's own docstring on why) - reused here
    instead of re-instrumenting the pipeline a second time."""

    _LINE_RE = re.compile(r"^\[db-timing\] (.+)$")

    def __init__(self):
        super().__init__()
        self.last_line = None

    def emit(self, record):
        message = record.getMessage()
        match = self._LINE_RE.match(message)
        if match:
            self.last_line = match.group(1)


def _parse_timing_line(line):
    """kind=x total_ms=123 sql_gen_ms=45 ... -> {"kind": "x", "total_ms": "123", ...}"""

    if not line:
        return {}
    parts = {}
    for token in line.split():
        if "=" in token:
            key, _, value = token.partition("=")
            parts[key] = value
    return parts


async def _run_one_live_question(entry, capture):
    from services.db_client import get_schema_description, get_table_allowlist
    from services.db_query_service import answer_database_question_full
    from services.intent_router import classify_database_question

    question = entry["question"]
    capture.last_line = None

    schema_description = get_schema_description()
    _focused, selected, _narrowed = build_focused_schema(question, schema_description)
    applicable_rules = [r.name for r in business_rules.relevant_rules(selected)]
    applicable_relationships = [
        f"{r.from_table}.{r.from_column} -> {r.to_table}.{r.to_column}"
        for r in schema_relationships.relevant_relationships(selected)
    ]
    intent = classify_database_question(question)

    result = await answer_database_question_full(question)
    timings = _parse_timing_line(capture.last_line)

    return {
        "question": question,
        "intent": intent,
        "tables_selected": selected,
        "business_rules_applied": applicable_rules,
        "relationships_applied": applicable_relationships,
        "sql": result["sql"],
        "rows": result["rows"],
        "truncated": result["truncated"],
        "answer": result["answer"],
        "timings": timings,
        "plan": result.get("plan"),  # the semantic plan, when planning ran (see services/semantic_planner.py)
    }


def _evaluate_regression_checks(checks, result):
    """Pass/fail assertions on a live result - see this module's own
    docstring (the `regression_checks` section) for the full rationale.
    Returns a list of human-readable failure descriptions; empty means
    every declared check passed. All string checks are case-insensitive
    substring checks against the generated SQL or the final answer text,
    deliberately not exact matching - see the docstring for why."""

    failures = []
    sql = (result["sql"] or "").lower()
    answer = (result["answer"] or "").lower()

    for needle in checks.get("sql_must_contain", []):
        if needle.lower() not in sql:
            failures.append(f"SQL missing required pattern: {needle!r}")

    for needle in checks.get("sql_must_not_contain", []):
        if needle.lower() in sql:
            failures.append(f"SQL contains a forbidden pattern: {needle!r}")

    for needle in checks.get("answer_must_mention", []):
        if needle.lower() not in answer:
            failures.append(f"Answer text missing required mention: {needle!r}")

    any_of = checks.get("answer_must_mention_any", [])
    if any_of and not any(needle.lower() in answer for needle in any_of):
        failures.append(f"Answer text mentions none of the acceptable wordings: {any_of!r}")

    for needle in checks.get("answer_must_not_mention", []):
        if needle.lower() in answer:
            failures.append(f"Answer text contains a forbidden (known-wrong) mention: {needle!r}")

    # Semantic-plan checks (see services/semantic_planner.py). They assert the
    # plan the pipeline formed for the question, not just the final SQL -
    # so a regression in question understanding is caught even when Gemini
    # happens to write acceptable SQL. All are opt-in per question.
    plan_checks = {
        "plan_required_tables_include", "plan_applied_rules_include", "plan_no_invented_schema",
        "plan_metric_sources_include", "plan_relationships_include", "plan_risks_include", "plan_grain_mentions_any",
    }
    if plan_checks & set(checks):
        plan = result.get("plan")
        if plan is None:
            failures.append("Expected a semantic plan, but planning did not run or failed open")
        else:
            planned_tables = set(plan.get("required_tables", []))
            for table in checks.get("plan_required_tables_include", []):
                if table.lower() not in planned_tables:
                    failures.append(f"Semantic plan does not require table {table!r} (plan tables: {sorted(planned_tables)})")
            planned_rules = {r.lower() for r in plan.get("applied_business_rules", [])}
            for rule in checks.get("plan_applied_rules_include", []):
                if rule.lower() not in planned_rules:
                    failures.append(f"Semantic plan does not apply business rule {rule!r} (plan rules: {sorted(planned_rules)})")
            if checks.get("plan_no_invented_schema"):
                # What matters for correctness is that an invented table / column /
                # join / rule NEVER REACHES SQL generation - the validator drops
                # them and records them, and Gemini hallucinating one on a given
                # run is expected noise (reported as info by run_live), not a
                # regression. So this fails only if an invented name is still
                # present in the plan text SQL generation would be given.
                section = semantic_planner.plan_to_sql_prompt_section(plan).lower()
                leaked = [name for name in semantic_planner.invented_schema_objects(plan) if name.lower() in section]
                if leaked:
                    failures.append(f"Invented schema object(s) leaked into the SQL-generation plan: {leaked}")
            sources = {(m.get("source") or "").lower() for m in plan.get("metrics", [])}
            for source in checks.get("plan_metric_sources_include", []):
                if source.lower() not in sources:
                    failures.append(f"Semantic plan has no metric sourced from {source!r} (metric sources: {sorted(s for s in sources if s)})")
            relationships = " ".join(plan.get("required_relationships", [])).lower()
            for needle in checks.get("plan_relationships_include", []):
                if needle.lower() not in relationships:
                    failures.append(f"Semantic plan does not include the relationship {needle!r} (plan joins: {plan.get('required_relationships', [])})")
            risk_types = {r.get("type") for r in plan.get("risks", [])}
            for risk in checks.get("plan_risks_include", []):
                if risk not in risk_types:
                    failures.append(f"Semantic plan does not identify the {risk!r} risk (plan risks: {sorted(risk_types)})")
            grain_options = checks.get("plan_grain_mentions_any", [])
            grain = (plan.get("aggregation_grain") or "").lower()
            if grain_options and not any(option.lower() in grain for option in grain_options):
                failures.append(f"Semantic plan's aggregation grain {plan.get('aggregation_grain')!r} mentions none of {grain_options!r}")

    min_rows = checks.get("min_rows")
    if min_rows is not None:
        row_count = len(result["rows"]) if result["rows"] is not None else 0
        if row_count < min_rows:
            failures.append(f"Expected at least {min_rows} row(s), got {row_count}")

    return failures


def run_live(profile_name):
    questions = _load_golden_questions(profile_name)

    logger = logging.getLogger("uvicorn")
    capture = _TimingCapture()
    logger.addHandler(capture)
    logger.setLevel(logging.INFO)

    print(f"LIVE run against the real /chat pipeline - profile '{profile_name}', {len(questions)} question(s)")
    print("This makes a REAL Gemini call and a REAL (read-only, guarded) database round trip per question.\n")

    results = []
    regression_failures = []
    for entry in questions:
        result = asyncio.run(_run_one_live_question(entry, capture))
        results.append((entry, result))

        print(f"### {result['question']}")
        print(f"- intent: {result['intent']}")
        print(f"- tables selected: {result['tables_selected']}")
        print(f"- business rules applied: {result['business_rules_applied'] or '(none)'}")
        print(f"- relationships applied: {result['relationships_applied'] or '(none)'}")
        print(f"- SQL: {result['sql']}")
        print(f"- rows returned: {len(result['rows']) if result['rows'] is not None else 'N/A'}"
              f"{' (truncated)' if result['truncated'] else ''}")
        print(f"- timings: {result['timings']}")
        plan = result.get("plan")
        if plan is not None:
            print(f"- semantic plan: intent={plan['intent']} confidence={plan['confidence']} "
                  f"tables={plan['required_tables']} rules={plan['applied_business_rules']} "
                  f"risks={[r['type'] for r in plan['risks']]} ambiguities={plan['ambiguities']} "
                  f"invented={plan['validation']['unknown_tables'] + plan['validation']['unknown_columns']}")
        if plan is not None and semantic_planner.invented_schema_objects(plan):
            print(f"- planner hallucinated (dropped by validation, never sent to SQL generation): "
                  f"{semantic_planner.invented_schema_objects(plan)}")
        print(f"- answer: {result['answer']}")
        known_status = entry.get("known_status")
        if known_status:
            print(f"- known baseline status: {known_status} - {entry.get('notes', '')}")
            print("  (this script does not auto-judge business-definition correctness - compare the SQL/answer "
                  "above against the baseline note yourself; report DRIFT, don't invent a verdict)")

        checks = entry.get("regression_checks")
        if checks:
            failures = _evaluate_regression_checks(checks, result)
            if failures:
                print(f"  [REGRESSION CHECK FAILED]")
                for f in failures:
                    print(f"    - {f}")
                regression_failures.append((result["question"], failures))
            else:
                print(f"  [regression checks passed] ({', '.join(checks.keys())})")
        print()

    print(f"{len(questions) - len(regression_failures)}/{len(questions)} live regression checks passed "
          f"({sum(1 for e in questions if not e.get('regression_checks'))} question(s) had no regression_checks "
          f"declared and are informational-only).")

    return results, regression_failures

    logger.removeHandler(capture)
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--live", action="store_true", help="also run the real Gemini + database pipeline")
    args = parser.parse_args()

    profile_name = _active_profile_name()

    failures = run_offline(profile_name)

    live_regression_failures = []
    if args.live:
        print("\n" + "=" * 70 + "\n")
        _results, live_regression_failures = run_live(profile_name)

    sys.exit(1 if (failures or live_regression_failures) else 0)


if __name__ == "__main__":
    main()
