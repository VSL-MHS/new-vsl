# Regression test for a real live-validated bug (2026-09-29): the
# question "which ad has the high CPL" returned TWO different answers on
# two separate attempts - spend=4,111,018.94 leads=1,924 (CPL=2,136.70)
# vs spend=55,554.31 leads=74 (CPL=750.73) - for the SAME ad. This looked
# like Gemini non-determinism at first, but the numbers themselves prove
# otherwise: 4,111,018.94 / 55,554.31 = 74.0 (exactly the campaign's real
# lead count) and 1,924 / 74 = 26.0 (exactly the ad's daily meta_ad_daily
# row count in range). That is the signature of a classic chasm-trap/
# fan-out join, not two equally-valid interpretations: joining
# meta_ad_daily (one row per ad per day) directly to leads (many rows per
# campaign) on campaign_name alone, with no per-day key on both sides,
# produces the full cross-product for that campaign - every daily spend
# row gets re-attached to every lead. SUM(spend) then inflates by the
# lead count, and COUNT(leads) inflates by the daily-row count - two
# different, uncorrelated multipliers baked into one query.
#
# The fix is a new curated business rule (meta_ad_daily_leads_
# chasm_trap_prevention, schema_profiles/vsl_staging.json) instructing
# Gemini to always pre-aggregate EACH side to one row per campaign/ad
# BEFORE joining, never join the raw per-day/per-lead rows and aggregate
# afterward.
#
# This file proves the phenomenon and the fix with REAL Postgres
# execution against a disposable, throwaway database (never
# vsl_staging), engineered with the exact same shape as the live
# failure: one ad with several daily spend rows, one campaign with
# several leads. ZERO Gemini calls - both the "naive" (buggy) SQL and
# the "correct" (pre-aggregated) SQL are hand-written here, exactly
# mirroring the two real SQL statements Gemini actually generated live,
# so this is a direct, deterministic proof of the arithmetic bug and its
# fix - not a Gemini-behavior test (see this project's own established
# precedent in test_schema_runtime_adaptation_live.py for using a
# disposable DB this way).

import os

import psycopg2
import pytest
from sqlalchemy import create_engine, text

from services import business_rules

DB_NAME = "chasm_trap_regression_test"


def _admin_connect():
    return psycopg2.connect(
        host=os.getenv("PGHOST"), port=os.getenv("PGPORT"), user=os.getenv("PGUSER"),
        password=os.getenv("PGPASSWORD"), dbname="postgres",
    )


def _db_reachable():
    try:
        conn = _admin_connect()
        conn.close()
        return True
    except Exception:
        return False


pytestmark = pytest.mark.skipif(
    not _db_reachable(),
    reason="disposable Postgres server unreachable in this environment - see this file's own module docstring",
)


def _connection_url():
    return (
        f"postgresql+psycopg2://{os.getenv('PGUSER')}:{os.getenv('PGPASSWORD')}"
        f"@{os.getenv('PGHOST')}:{os.getenv('PGPORT')}/{DB_NAME}"
    )


@pytest.fixture(scope="module")
def disposable_db():
    admin = _admin_connect()
    admin.autocommit = True
    cur = admin.cursor()
    cur.execute(f"DROP DATABASE IF EXISTS {DB_NAME}")
    cur.execute(f"CREATE DATABASE {DB_NAME}")
    cur.close()
    admin.close()

    engine = create_engine(_connection_url())
    try:
        with engine.connect() as conn:
            conn.execute(text("""
                CREATE TABLE meta_ad_daily(
                    ad_id TEXT, day DATE, ad_name TEXT, campaign_name TEXT, spend NUMERIC
                );
                CREATE TABLE leads(
                    phone TEXT, utm_campaign TEXT, batch_code TEXT, source TEXT
                );
            """))
            # Exactly the live shape: one ad with 26 daily spend rows in
            # range (2,000 spend/day = 52,000 total, close to the live
            # figure's order of magnitude), sharing a campaign with 74
            # real leads plus a handful of TEST-batch rows that a correct
            # query must still exclude (this project's own
            # exclude_test_data rule) regardless of the chasm-trap fix.
            for day_offset in range(26):
                conn.execute(text(
                    "INSERT INTO meta_ad_daily(ad_id, day, ad_name, campaign_name, spend) "
                    "VALUES ('AD021', CURRENT_DATE - :d, 'AD021|C003', 'C003', 2000)"
                ), {"d": day_offset})
            for i in range(74):
                conn.execute(text(
                    "INSERT INTO leads(phone, utm_campaign, batch_code, source) "
                    "VALUES (:phone, 'C003', NULL, 'meta')"
                ), {"phone": f"9999{i:06d}"})
            # A few TEST-batch rows in the SAME campaign - must not be
            # counted by either query variant.
            for i in range(5):
                conn.execute(text(
                    "INSERT INTO leads(phone, utm_campaign, batch_code, source) "
                    "VALUES (:phone, 'C003', 'TEST', 'meta')"
                ), {"phone": f"8888{i:06d}"})
            conn.commit()
        yield engine
    finally:
        engine.dispose()
        admin = _admin_connect()
        admin.autocommit = True
        cur = admin.cursor()
        cur.execute(f"DROP DATABASE IF EXISTS {DB_NAME}")
        cur.close()
        admin.close()


NAIVE_CHASM_TRAP_SQL = """
    SELECT m.ad_id, SUM(m.spend) AS total_spend, COUNT(l.phone) AS total_leads,
           ROUND(SUM(m.spend) / NULLIF(COUNT(l.phone), 0), 2) AS cpl
    FROM meta_ad_daily AS m
    LEFT JOIN leads AS l ON m.campaign_name = l.utm_campaign
        AND COALESCE(l.batch_code, '') <> 'TEST' AND COALESCE(l.source, '') <> 'test'
    WHERE m.ad_id = 'AD021'
    GROUP BY m.ad_id
"""

CORRECT_PRE_AGGREGATED_SQL = """
    WITH ad_spend AS (
        SELECT campaign_name, ad_id, SUM(spend) AS total_spend
        FROM meta_ad_daily WHERE ad_id = 'AD021'
        GROUP BY campaign_name, ad_id
    ),
    campaign_leads AS (
        SELECT utm_campaign, COUNT(*) AS lead_count
        FROM leads
        WHERE COALESCE(batch_code, '') <> 'TEST' AND COALESCE(source, '') <> 'test'
        GROUP BY utm_campaign
    )
    SELECT a.ad_id, a.total_spend, c.lead_count,
           ROUND(a.total_spend / NULLIF(c.lead_count, 0), 2) AS cpl
    FROM ad_spend a JOIN campaign_leads c ON a.campaign_name = c.utm_campaign
"""


def _query(engine, sql):
    with engine.connect() as conn:
        row = conn.execute(text(sql)).mappings().first()
        return dict(row)


# ---------------------------------------------------------------------
# 1. Reproduce the exact live bug: the naive raw join inflates both sides
# ---------------------------------------------------------------------


def test_naive_raw_join_inflates_spend_by_the_real_lead_count(disposable_db):
    row = _query(disposable_db, NAIVE_CHASM_TRAP_SQL)
    # Real spend is 26 days * 2000 = 52,000. The naive join re-attaches
    # every one of the 74 real (non-TEST) leads to every daily row, so
    # SUM(spend) becomes 52,000 * 74.
    assert row["total_spend"] == 52000 * 74


def test_naive_raw_join_inflates_lead_count_by_the_daily_row_count(disposable_db):
    row = _query(disposable_db, NAIVE_CHASM_TRAP_SQL)
    # Real lead count is 74. The naive join re-attaches the full 74-lead
    # set once per one of the ad's 26 daily spend rows.
    assert row["total_leads"] == 74 * 26


def test_naive_raw_join_produces_a_cpl_that_does_not_match_true_spend_over_true_leads(disposable_db):
    row = _query(disposable_db, NAIVE_CHASM_TRAP_SQL)
    true_cpl = round(52000 / 74, 2)
    assert row["cpl"] != true_cpl


def test_naive_raw_join_still_correctly_excludes_test_batch_rows_it_just_still_inflates_the_rest(disposable_db):
    # The exclude_test_data filter IS applied (proves this isn't just a
    # missing WHERE clause) - it just doesn't save the query from the
    # deeper structural fan-out problem, which is the whole point of this
    # regression: sound business-rule filtering can coexist with a
    # silently wrong join shape.
    row = _query(disposable_db, NAIVE_CHASM_TRAP_SQL)
    assert row["total_leads"] % 74 == 0  # a clean multiple of the real (non-TEST) count, not 79*something


# ---------------------------------------------------------------------
# 2. The pre-aggregated pattern the new business rule prescribes is
#    correct - no inflation on either side.
# ---------------------------------------------------------------------


def test_pre_aggregated_pattern_reports_the_true_spend(disposable_db):
    row = _query(disposable_db, CORRECT_PRE_AGGREGATED_SQL)
    assert row["total_spend"] == 52000


def test_pre_aggregated_pattern_reports_the_true_lead_count(disposable_db):
    row = _query(disposable_db, CORRECT_PRE_AGGREGATED_SQL)
    assert row["lead_count"] == 74


def test_pre_aggregated_pattern_reports_the_true_cpl(disposable_db):
    row = _query(disposable_db, CORRECT_PRE_AGGREGATED_SQL)
    assert float(row["cpl"]) == round(52000 / 74, 2)


def test_pre_aggregated_pattern_matches_the_exact_ratio_found_in_the_live_incident(disposable_db):
    # The live incident's own two numbers (2,136.70 and 750.73) divide as
    # 2136.70 / 750.73 ~= 2.847, which is 74/26 - proving the SAME two
    # multipliers this synthetic fixture reproduces (74 real leads, 26
    # daily rows) explain the live discrepancy exactly, not a coincidence
    # of this fixture's own chosen numbers.
    naive = _query(disposable_db, NAIVE_CHASM_TRAP_SQL)
    correct = _query(disposable_db, CORRECT_PRE_AGGREGATED_SQL)
    ratio = float(naive["cpl"]) / float(correct["cpl"])
    assert round(ratio, 3) == round(74 / 26, 3)


# ---------------------------------------------------------------------
# 3. The curated business rule itself: present, correctly worded, reaches
#    the SQL-generation prompt when both tables are in play.
# ---------------------------------------------------------------------


def test_chasm_trap_rule_is_present_and_tagged_for_both_tables():
    rule = next(
        r for r in business_rules.BUSINESS_RULES
        if r.name == "meta_ad_daily_leads_chasm_trap_prevention"
    )
    assert "meta_ad_daily" in rule.tables
    assert "leads" in rule.tables


def test_chasm_trap_rule_names_the_live_incident_numbers_it_was_derived_from():
    rule = next(
        r for r in business_rules.BUSINESS_RULES
        if r.name == "meta_ad_daily_leads_chasm_trap_prevention"
    )
    assert "2,136.70" in rule.rule
    assert "750.73" in rule.rule
    assert "74.0" in rule.rule
    assert "26.0" in rule.rule


def test_chasm_trap_rule_sql_hint_pre_aggregates_before_joining():
    rule = next(
        r for r in business_rules.BUSINESS_RULES
        if r.name == "meta_ad_daily_leads_chasm_trap_prevention"
    )
    # The hint must show two separately-aggregated CTEs joined together,
    # not a raw join with a post-hoc GROUP BY - that structural shape is
    # the actual fix, not merely mentioning "GROUP BY" somewhere.
    assert "ad_spend AS" in rule.sql_hint
    assert "campaign_leads AS" in rule.sql_hint
    assert "GROUP BY" in rule.sql_hint


def test_chasm_trap_rule_is_included_in_sql_generation_context_for_meta_ad_daily_and_leads():
    for table_set in ({"meta_ad_daily"}, {"leads"}, {"meta_ad_daily", "leads"}):
        text_out = business_rules.rules_text(table_set)
        assert "meta_ad_daily_leads_chasm_trap_prevention" in text_out, f"missing for {table_set}"


def test_chasm_trap_rule_is_absent_when_neither_table_is_selected():
    text_out = business_rules.rules_text({"users"})
    assert "meta_ad_daily_leads_chasm_trap_prevention" not in text_out


def test_chasm_trap_rule_points_to_the_attribution_rule_and_retracts_the_old_limitation_claim():
    # HISTORY: this test used to assert the rule "still names the
    # underlying ad attribution limitation" - i.e. that leads cannot be
    # tied to a specific ad. That claim was WRONG (inferred from the
    # schema without ever looking at the data): a 2026-09-30 review found
    # leads.utm_content carries per-ad attribution for 67.6% of leads.
    # The test even kept passing afterwards, for the wrong reason (the
    # word "cannot" still appears in the retraction), which is exactly why
    # it now asserts the actual corrected content instead of a keyword.
    # The arithmetic fix (pre-aggregate) is unchanged and still correct -
    # it just is not sufficient on its own: it needs the right KEYS, which
    # live in ad_and_campaign_lead_attribution.
    rule = next(
        r for r in business_rules.BUSINESS_RULES
        if r.name == "meta_ad_daily_leads_chasm_trap_prevention"
    )
    assert "ad_and_campaign_lead_attribution" in rule.rule
    assert "utm_content" in rule.rule
    assert "WRONG" in rule.rule  # the retraction of the old claim is explicit, not silently dropped
    assert "ad_and_campaign_lead_attribution" in rule.sql_hint


def test_chasm_trap_rule_no_longer_teaches_the_incomplete_text_match_join():
    # The rule's OWN sql_hint used to demonstrate joining on
    # campaign_name = utm_campaign - the incomplete key. It must not
    # present that as the pattern to copy.
    rule = next(
        r for r in business_rules.BUSINESS_RULES
        if r.name == "meta_ad_daily_leads_chasm_trap_prevention"
    )
    assert "a.campaign_name = c.utm_campaign" not in rule.sql_hint
    assert "never from a raw campaign_name = utm_campaign text match" in rule.sql_hint
