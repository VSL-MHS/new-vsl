# Tests for scripts/regenerate_schema_snapshot.py, and - more importantly -
# a guard on the COMMITTED eval/schema_snapshots/vsl_staging.txt itself.
#
# Background: services.db_client.get_schema_description() embeds real sampled
# column values (payment-gateway order ids, phone numbers, free-text
# testimonials). The snapshot is committed to the repo, so it must contain
# structure only. A raw dump of the live description almost got written on
# 2026-09-30; these tests make that mistake fail CI instead of relying on
# someone remembering. No database, no Gemini.

import sys
from pathlib import Path

import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR / "scripts"))

from regenerate_schema_snapshot import PLACEHOLDER, assert_no_leaks, find_leaks, sanitize  # noqa: E402

SNAPSHOT_PATH = BACKEND_DIR / "eval" / "schema_snapshots" / "vsl_staging.txt"

_RAW = (
    "Table payments(id INTEGER, order_id TEXT [values: 'order_T4fccXzQVbk6EO', 'order_T4j8mcfGZqt3pr'], "
    "phone TEXT [values not listed - either free text, or more than 12 distinct values; do NOT guess], "
    "amount NUMERIC, created_at TIMESTAMP) -- created_at data available from 2026-06-22 12:04:43+00:00 to 2026-09-29 05:41:25+00:00 [PRIMARY KEY: id]\n"
    "Table testimonials(id INTEGER, body TEXT [values: 'Profession: Pharmacist\nAge: 54\nlost 12 kg', 'second quote']) [PRIMARY KEY: id]\n"
    "Table slots(id INTEGER, held_by_phone TEXT [values: '9952187881', '9566163006']) [PRIMARY KEY: id]\n"
)


def test_sanitize_strips_every_sampled_value_including_multiline_ones():
    out = sanitize(_RAW)
    for real in ("order_T4fccXzQVbk6EO", "Pharmacist", "lost 12 kg", "9952187881", "second quote"):
        assert real not in out, real
    assert "[values:" not in out


def test_sanitize_keeps_the_structure_retrieval_needs():
    out = sanitize(_RAW)
    assert "Table payments(id INTEGER" in out
    assert "amount NUMERIC" in out
    assert "[PRIMARY KEY: id]" in out
    assert out.count(PLACEHOLDER) >= 4


def test_sanitize_drops_the_data_range_annotations_with_real_timestamps():
    out = sanitize(_RAW)
    assert "data available from" not in out
    assert "2026-06-22" not in out


def test_sanitize_keeps_each_table_on_its_own_line():
    # schema_retrieval splits tables per line; a multi-line sampled value
    # must not leave a fragment that looks like the start of another block.
    lines = [line for line in sanitize(_RAW).splitlines() if line.strip()]
    assert len(lines) == 3
    assert all(line.startswith("Table ") for line in lines)


def test_sanitize_keeps_jsonb_documentation_which_is_structure_not_data():
    raw = "Table leads(hc_data JSONB [JSONB documented keys: 'showup' (boolean), 'paid_amount' (text)]) [PRIMARY KEY: phone]"
    assert "'paid_amount' (text)" in sanitize(raw)


@pytest.mark.parametrize(
    "dirty,label",
    [
        ("held_by_phone TEXT '9952187881'", "phone"),
        ("owner 'someone@example.com'", "email"),
        ("order_id 'order_T4fccXzQVbk6EO'", "order"),
        ("x TEXT [values: 'a']", "[values:"),
    ],
)
def test_the_leak_check_catches_each_kind_of_real_data(dirty, label):
    assert find_leaks(dirty), label
    with pytest.raises(SystemExit):
        assert_no_leaks(dirty)


def test_the_leak_check_passes_clean_structure():
    assert_no_leaks(sanitize(_RAW))


def test_the_committed_snapshot_contains_no_real_data():
    # THE guard: whatever is in the repo right now must be structure-only.
    assert SNAPSHOT_PATH.exists()
    text = SNAPSHOT_PATH.read_text(encoding="utf-8")
    assert find_leaks(text) == {}
    assert text.count("Table ") >= 10  # and it is a real schema, not an empty file
