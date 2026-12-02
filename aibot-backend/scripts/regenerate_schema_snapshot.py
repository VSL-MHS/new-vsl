"""
Regenerates eval/schema_snapshots/<active profile>.txt - the static schema
text scripts/eval_harness.py's OFFLINE mode (and tests/test_eval_harness_
offline.py) feed to schema retrieval - from the REAL live schema, with every
sampled data value stripped out first.

Why this is a script and not a one-liner: services.db_client.
get_schema_description() deliberately embeds real sampled column values
("[values: 'order_T4fcc...', ...]") so Gemini can spell filters exactly. A
raw dump of it therefore contains real production data - payment-gateway
order ids, phone numbers, free-text testimonials - and this file is
committed to the repo. That nearly happened on 2026-09-30 (caught before
saving). sanitize() removes every value list, and assert_no_leaks() then
REFUSES to write the file if anything that still looks like personal or
transactional data survives, so a future regeneration cannot quietly leak.

Only structure is kept (table / column / type / key / JSONB documentation),
which is all schema retrieval's lexical scoring needs. Note the consequence:
retrieval measured against this snapshot can differ slightly from retrieval
against the live text, because sampled values also contribute words. That is
intentional - it makes the offline check depend on structure, not on whatever
values happen to be in the data today (an incidental match on the value
'health_coach' once hid a real retrieval gap for months).

    python scripts/regenerate_schema_snapshot.py

Needs a reachable database (read-only); does not write anything to it.
"""

import re
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

PLACEHOLDER = "[values omitted from this sanitized snapshot]"

# Shapes that must never survive into a committed file.
_LEAK_PATTERNS = {
    "a [values: ...] list": re.compile(r"\[values:"),
    "a 10-digit phone-like number": re.compile(r"(?<!\d)[6-9]\d{9}(?!\d)"),
    "an email address": re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"),
    "a payment-gateway order/payment id": re.compile(r"\b(?:order|pay)_[A-Za-z0-9]{10,}\b"),
}


def sanitize(description):
    """Strip sampled values and per-column data-range annotations, keep structure."""

    # DOTALL: a sampled value can itself contain a newline (real free text).
    text = re.sub(r"\[values:.*?\]", PLACEHOLDER, description, flags=re.DOTALL)
    text = re.sub(r"\[values not listed.*?\]", PLACEHOLDER, text, flags=re.DOTALL)
    # "-- created_at data available from <ts> to <ts>" annotations carry real timestamps.
    text = re.sub(r"-- .*?data available from.*?(?=\[PRIMARY KEY|\n|$)", "", text)
    text = re.sub(r"[ \t]{2,}", " ", text)
    return "\n".join(line.rstrip() for line in text.splitlines())


def find_leaks(text):
    return {label: pattern.search(text).group(0) for label, pattern in _LEAK_PATTERNS.items() if pattern.search(text)}


def assert_no_leaks(text):
    leaks = find_leaks(text)
    if leaks:
        raise SystemExit(
            "Refusing to write the snapshot - it still contains data that looks real: "
            + "; ".join(f"{label} (e.g. {sample!r})" for label, sample in leaks.items())
        )


def main():
    import config  # noqa: F401 - loads .env before any service import needs it
    from services import db_client, schema_profiles

    name = schema_profiles.active_profile_name()
    sanitized = sanitize(db_client.get_schema_description())
    assert_no_leaks(sanitized)

    path = BACKEND_DIR / "eval" / "schema_snapshots" / f"{name}.txt"
    path.write_text(sanitized, encoding="utf-8")
    tables = len([line for line in sanitized.splitlines() if line.startswith("Table ")])
    print(f"Wrote {path} - {tables} tables, {len(sanitized):,} chars, no leak patterns found.")


if __name__ == "__main__":
    main()
