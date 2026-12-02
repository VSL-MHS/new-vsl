"""
Conservative, deterministic sanity checks on query RESULTS, run after SQL
executes and before the answer is written. No Gemini, no database.

Purpose: catch results that are impossible on their face, so they are not
narrated as fact. NOT purpose: second-guessing legitimate business data -
every check below flags only a value that cannot be right for the column
it appears in, judged from the column's own name.

  block  - the result cannot be a true answer (a count below zero, a
           percentage above 100, NaN/Infinity). The answer step is skipped
           and the user is told the figure looks wrong; the SQL and rows are
           still returned for inspection.
  warn   - the result is possible but suspicious (fully duplicated rows in a
           grouped result, a plan/result mismatch). The answer is still
           written, with an instruction to say so plainly.

Already handled elsewhere, deliberately not repeated here: an empty result
(db_query_service._NO_ROWS_ANSWER), an all-zero/NULL result
(_INSUFFICIENT_DATA_ANSWER), and division by zero (Postgres raises, which
the corrective-retry path in _resolve_sql_and_rows already handles).
"""

import math
import re
from dataclasses import dataclass
from decimal import Decimal

BLOCK = "block"
WARN = "warn"


@dataclass(frozen=True)
class ResultIssue:
    code: str
    severity: str
    message: str


# A column named like a COUNT cannot be negative. Deliberately narrow:
# revenue/quantity/balance columns can be legitimately negative (refunds,
# adjustments), so they are not listed.
_COUNT_COLUMN_RE = re.compile(r"(^|_)(count|cnt|number_of|num|impressions|clicks)(_|$)|^n_", re.IGNORECASE)

# A column named like a share/rate PERCENTAGE cannot exceed 100. Deliberately
# narrow: a plain "conversions" is a COUNT, "percent_change"/"growth" can
# legitimately exceed 100, and "rate" alone can be any size (exchange rate,
# per-hour rate) - none of those match. Only names that state a bounded
# share ("conversion_rate", "completion_pct", "percent_of_total", a bare
# "percentage") do.
_PERCENT_COLUMN_RE = re.compile(
    r"(conversion|share|completion|success|attendance)_?(rate|pct|percent|percentage)(_|$)"
    r"|(percent|pct)_?(of|share)"
    r"|^(percent|percentage|pct)$",
    re.IGNORECASE,
)

_SHARE_OF_TOTAL_RE = re.compile(r"(percent|pct)_?(of|share)|share_?(pct|percent|percentage)|^(percent|percentage|pct)$", re.IGNORECASE)

_GROUPED_INTENTS = {"ranking", "aggregate", "comparison", "ratio", "trend"}


def _as_number(value):
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float, Decimal)):
        return value
    return None


def _is_identifying(value):
    """A value that identifies a row (text, date) rather than measuring it."""

    return value is not None and not isinstance(value, (bool, int, float, Decimal))


def _is_nonfinite(number):
    if isinstance(number, float):
        return math.isnan(number) or math.isinf(number)
    if isinstance(number, Decimal):
        return number.is_nan() or number.is_infinite()
    return False


def validate_result(rows, plan=None):
    """Return a list of ResultIssue (empty when nothing is wrong). `plan` is
    the optional semantic plan - used only to know whether the result is
    expected to be grouped."""

    issues = []
    if not rows:
        return issues

    seen_codes = set()

    def add(code, severity, message):
        # One issue per code - a 100-row result must not produce 100 messages.
        if code not in seen_codes:
            seen_codes.add(code)
            issues.append(ResultIssue(code, severity, message))

    for row in rows:
        for column, value in row.items():
            number = _as_number(value)
            if number is None:
                continue
            if _is_nonfinite(number):
                add("non_finite", BLOCK, f"'{column}' is not a real number (NaN/Infinity), which points to a broken calculation")
                continue
            if _COUNT_COLUMN_RE.search(str(column)) and number < 0:
                add("negative_count", BLOCK, f"'{column}' is negative ({number}), which is impossible for a count")
            if _PERCENT_COLUMN_RE.search(str(column)):
                if number > 100:
                    add("percent_over_100", BLOCK, f"'{column}' is {number}, which is above 100% and impossible for a percentage/conversion figure")
                elif number < 0:
                    add("negative_percent", BLOCK, f"'{column}' is {number}, which is below 0% and impossible for a share/rate figure")

    intent = (plan or {}).get("intent")
    grouped = intent in _GROUPED_INTENTS or bool((plan or {}).get("dimensions"))
    if grouped and len(rows) > 1:
        # Identical rows only mean anything when each row carries an
        # identifying (non-numeric) value: two groups that merely share the
        # same numbers ({"n": 5}, {"n": 5}) are ordinary.
        if any(_is_identifying(v) for row in rows for v in row.values()):
            fingerprints = [tuple(sorted((k, str(v)) for k, v in row.items())) for row in rows]
            if len(set(fingerprints)) < len(fingerprints):
                add(
                    "duplicate_rows", WARN,
                    "the grouped result contains fully identical rows, which can mean rows were duplicated by a join (double counting)",
                )

    # The plan asked for exactly one result (e.g. "the top campaign") but the
    # query returned several - the answer must not present row 1 as the only
    # candidate without saying so.
    if (plan or {}).get("limit") == 1 and len(rows) > 1:
        add("more_rows_than_requested", WARN,
            f"a single result was requested but the query returned {len(rows)} rows, so the ranking is not a single answer")

    # A column that is a share OF A TOTAL should not add up past 100% across a
    # partition. Only warned (never blocked): a record that can belong to
    # several groups legitimately overlaps.
    if len(rows) > 1:
        for column in rows[0]:
            if _SHARE_OF_TOTAL_RE.search(str(column)):
                values = [_as_number(row.get(column)) for row in rows]
                if all(v is not None and not _is_nonfinite(v) for v in values) and sum(values) > 100.5:
                    add("shares_over_100", WARN, f"the '{column}' values add up to {sum(values)}, more than 100% of the total")

    return issues


def blocking_issues(issues):
    return [i for i in issues if i.severity == BLOCK]


def warning_issues(issues):
    return [i for i in issues if i.severity == WARN]


IMPLAUSIBLE_RESULT_ANSWER = (
    "The query ran, but the result doesn't look valid, so I'm not going to present it as an answer: {problems}. "
    "This usually means the question needs a differently-defined query - try rephrasing it or narrowing what you ask for."
)


def implausible_result_text(issues):
    return IMPLAUSIBLE_RESULT_ANSWER.format(problems="; ".join(i.message for i in issues))


def warnings_prompt_text(issues):
    """Text for the answer prompt's caveat slot (see db_query_service.
    _build_answer_caveats) - "" when there are no warnings."""

    warnings = warning_issues(issues)
    if not warnings:
        return ""
    return "\n".join(f"- DATA-QUALITY WARNING: {w.message}. State this plainly and do not present the figures as certain." for w in warnings)
