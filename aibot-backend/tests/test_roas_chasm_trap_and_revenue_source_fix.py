# Regression test for a real live-validated bug (2026-09-29), found while
# checking whether the meta_ad_daily/leads chasm-trap fix (see
# test_meta_ad_daily_chasm_trap_fix.py) also holds for ROAS questions.
# Two SEPARATE real bugs showed up for "which campaign has the best
# ROAS?":
#
#   1. The SAME chasm-trap/fan-out join as the CPL bug, just worse - ROAS
#      needs a THREE-way join (meta_ad_daily x leads x payments), so a
#      naive raw join inflates BOTH spend (by the number of matching
#      leads) AND revenue (by the number of matching payments), with two
#      different, uncorrelated multipliers. Already generalized-away by
#      the existing meta_ad_daily_leads_chasm_trap_prevention rule - a
#      live re-check found Gemini correctly pre-aggregated both sides on
#      3/3 real attempts without any ROAS-specific rule text at all.
#
#   2. A DIFFERENT, more severe bug: `payments` was never even RETRIEVED
#      as a relevant table for a ROAS question (leads is the only lexical
#      anchor, but leads has 8 curated relationship neighbors - over
#      _MAX_NEIGHBORS_TO_BOOST_FROM - so schema_retrieval.py's hub-table
#      exclusion correctly refuses to boost `payments` in through it).
#      Without `payments` in the prompt, business_rules.py's own
#      payment_collected rule (the ALREADY-fixed, already-correct
#      guidance to use payments.amount, not leads.hc_data->>'paid_amount',
#      for real collected revenue) never reached Gemini either - so it
#      fell back to paid_amount anyway. A live check found this overstated
#      one real campaign's ROAS (0.0219, from payments.amount) by ~167x
#      (3.65, from paid_amount) - far worse than the CPL bug's ~2.8x.
#
# Fixed by: adding "amount" to the roas/roi marketing-acronym expansion
# (services/schema_retrieval.py, so `payments` gets lexically retrieved)
# and tagging payment_collected for meta_ad_daily too (schema_profiles/
# vsl_staging.json, so the rule reaches the prompt even if some other
# ROAS phrasing still doesn't select payments).
#
# This file proves bug #2's arithmetic (the more severe, ROAS-specific
# one) with REAL Postgres execution against a disposable, throwaway
# database - never vsl_staging - using hand-written SQL (zero Gemini
# calls) that mirrors the two real revenue-source choices Gemini could
# make. Bug #1's generalization is proven live in this session (not
# re-proven here structurally - it already has full disposable-DB
# coverage in test_meta_ad_daily_chasm_trap_fix.py, and the fix for it
# was NOT ROAS-specific).

import os

import psycopg2
import pytest
from sqlalchemy import create_engine, text

DB_NAME = "roas_revenue_source_regression_test"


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
                    ad_id TEXT, day DATE, campaign_name TEXT, spend NUMERIC
                );
                CREATE TABLE leads(
                    phone TEXT, utm_campaign TEXT, batch_code TEXT, source TEXT,
                    hc_data JSONB
                );
                CREATE TABLE payments(
                    phone TEXT, amount NUMERIC, created_at TIMESTAMPTZ
                );
            """))
            # One campaign, 63,589.09 total spend (matching the real live
            # campaign's own figure, so this fixture's ratios line up with
            # the incident's own numbers).
            conn.execute(text(
                "INSERT INTO meta_ad_daily(ad_id, day, campaign_name, spend) "
                "VALUES ('AD001', CURRENT_DATE, 'C002', 63589.09)"
            ))
            # 5 real (non-TEST) converted leads in this campaign, each
            # with a package/deal price of 29000 in hc_data->>'paid_amount'
            # (the WRONG source) - that's 145,000 total, wildly more than
            # what was actually collected.
            for i in range(5):
                conn.execute(text(
                    "INSERT INTO leads(phone, utm_campaign, batch_code, source, hc_data) "
                    "VALUES (:phone, 'C002', NULL, 'meta', :hc_data)"
                ), {"phone": f"7777{i:06d}", "hc_data": '{"paid_amount": "29000"}'})
            # The REAL collected amounts for those same 5 leads (the
            # CORRECT source) - small partial/installment payments, same
            # shape as the live finding (leads.hc_data->>'paid_amount' =
            # 29000 while the real payments.amount rows were 199 or 1).
            real_payment_amounts = [199, 199, 199, 199, 199]
            for phone_i, amount in enumerate(real_payment_amounts):
                conn.execute(text(
                    "INSERT INTO payments(phone, amount, created_at) "
                    "VALUES (:phone, :amount, NOW())"
                ), {"phone": f"7777{phone_i:06d}", "amount": amount})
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


TEST_EXCL = "COALESCE(batch_code, '') <> 'TEST' AND COALESCE(source, '') <> 'test'"

# The WRONG pattern Gemini fell back to live: revenue from
# leads.hc_data->>'paid_amount', because `payments` was never retrieved.
WRONG_REVENUE_SOURCE_SQL = f"""
    WITH ad_spend AS (
        SELECT campaign_name, SUM(spend) AS total_spend FROM meta_ad_daily GROUP BY campaign_name
    ),
    campaign_revenue AS (
        SELECT utm_campaign, SUM(CAST(NULLIF(hc_data->>'paid_amount', '') AS DECIMAL)) AS total_revenue
        FROM leads WHERE {TEST_EXCL} GROUP BY utm_campaign
    )
    SELECT s.campaign_name, s.total_spend, r.total_revenue,
           ROUND(r.total_revenue / NULLIF(s.total_spend, 0), 4) AS roas
    FROM ad_spend s JOIN campaign_revenue r ON s.campaign_name = r.utm_campaign
"""

# The CORRECT pattern: revenue from payments.amount (the profile's own
# payment_collected rule), pre-aggregated to one row per campaign before
# joining (the profile's own meta_ad_daily_leads_chasm_trap_prevention
# rule) - both curated rules working together.
CORRECT_ROAS_SQL = f"""
    WITH ad_spend AS (
        SELECT campaign_name, SUM(spend) AS total_spend FROM meta_ad_daily GROUP BY campaign_name
    ),
    campaign_revenue AS (
        SELECT l.utm_campaign, COALESCE(SUM(p.amount), 0) AS total_revenue
        FROM leads l JOIN payments p ON p.phone = l.phone
        WHERE {TEST_EXCL.replace('batch_code', 'l.batch_code').replace('source', 'l.source')}
        GROUP BY l.utm_campaign
    )
    SELECT s.campaign_name, s.total_spend, r.total_revenue,
           ROUND(r.total_revenue / NULLIF(s.total_spend, 0), 4) AS roas
    FROM ad_spend s JOIN campaign_revenue r ON s.campaign_name = r.utm_campaign
"""


def _query(engine, sql):
    with engine.connect() as conn:
        row = conn.execute(text(sql)).mappings().first()
        return dict(row)


def test_wrong_revenue_source_massively_overstates_roas(disposable_db):
    row = _query(disposable_db, WRONG_REVENUE_SOURCE_SQL)
    # 5 * 29000 = 145,000 (package price), vs true collected 5 * 199 = 995
    assert row["total_revenue"] == 145000


def test_correct_revenue_source_reports_the_true_collected_amount(disposable_db):
    row = _query(disposable_db, CORRECT_ROAS_SQL)
    assert row["total_revenue"] == 995


def test_correct_roas_is_far_lower_than_the_wrong_paid_amount_based_roas(disposable_db):
    wrong = _query(disposable_db, WRONG_REVENUE_SOURCE_SQL)
    correct = _query(disposable_db, CORRECT_ROAS_SQL)
    # 145000 / 995 ~= 145.7x overstatement - same order of magnitude as
    # the live incident's own ~167x finding (different fixture numbers,
    # same real bug: package price vastly exceeds a real installment
    # payment for the same lead).
    ratio = float(wrong["roas"]) / float(correct["roas"])
    assert ratio > 100


def test_correct_roas_reflects_true_spend_over_true_collected_revenue(disposable_db):
    row = _query(disposable_db, CORRECT_ROAS_SQL)
    assert float(row["roas"]) == round(995 / 63589.09, 4)
