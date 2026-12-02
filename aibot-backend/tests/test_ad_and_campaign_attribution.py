# Regression tests for the 2026-09-30 review of the af_* tables and of the
# claim that "leads only record campaign-level attribution".
#
# What that review found (all measured with read-only queries against live
# vsl_staging; see the profile's ad_and_campaign_lead_attribution and
# af_tables_canonical_source_guidance rules for the full numbers):
#
#   * The claim was WRONG. It was inferred from the schema without ever
#     looking at the data. leads.utm_content carries per-ad attribution:
#     it matches af_ads.utm_content (a UNIQUE key) for 79% of leads that
#     have one, and 4,592 of 6,795 non-test leads resolve to exactly one
#     ad with no duplicated rows.
#   * The campaign-level text join (meta_ad_daily.campaign_name =
#     leads.utm_campaign) - documented as "the only link" and used by every
#     earlier CPL/ROAS-by-campaign answer AND by the "ground truth" those
#     answers were checked against - connected only 18.7% of spend and 7.4%
#     of campaign-tagged leads. Meta and the funnel name campaigns
#     differently ('C004 | 199 MAIN VSL FUNNEL | ...' vs 'C004_ABO_MHS_Jul30'),
#     so C004 (about 71% of spend, 3,866 leads) was silently dropped; a
#     "best ROAS" answer named C002 (0.083) when the real leader is C005
#     (0.284), and AD021's CPL was 750.73 when its per-ad CPL is 345.06.
#   * A second, numeric route exists: 129 C003 leads carry Meta's numeric
#     campaign id in utm_campaign (and 129 carry the literal ad id in
#     utm_content).
#
# The disposable-database tests below run the SQL recipes EXACTLY AS
# SHIPPED in the profile's sql_hint (extracted from the rule, not a
# parallel copy that could drift) against a throwaway database whose data
# reproduces each of those phenomena. Zero Gemini calls.

import os
from pathlib import Path

import psycopg2
import pytest
from sqlalchemy import create_engine, text

from services import business_rules, schema_relationships
from services.schema_retrieval import build_focused_schema

DB_NAME = "attribution_recipe_regression_test"
TEST_EXCLUSION = "COALESCE(l.batch_code, '') <> 'TEST' AND COALESCE(l.source, '') <> 'test'"


def _rule(name):
    return next(r for r in business_rules.BUSINESS_RULES if r.name == name)


def _rule_is_rendered(name, table_names):
    # A rule's own entry renders as "- <name>: ..." (BusinessRule.as_text).
    # Checking for the bare name would be wrong: other rules legitimately
    # cross-reference it in their prose ("see ad_and_campaign_lead_attribution")
    # without the rule itself being included in that prompt.
    return f"- {name}:" in business_rules.rules_text(table_names)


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


needs_db = pytest.mark.skipif(
    not _db_reachable(),
    reason="disposable Postgres server unreachable in this environment - see this file's own header",
)


# ---------------------------------------------------------------------
# 1. The profile content itself
# ---------------------------------------------------------------------

_NEW_RELATIONSHIPS = [
    ("leads", "utm_content", "af_ads", "utm_content"),
    ("af_spend_ads", "ad_number", "af_ads", "number"),
    ("af_ads", "campaign_id", "af_campaigns", "id"),
    ("af_ads", "adset_id", "af_adsets", "id"),
    ("af_adsets", "campaign_id", "af_campaigns", "id"),
    ("af_spend_adsets", "adset_number", "af_adsets", "number"),
    ("af_spend_adsets", "meta_adset_id", "meta_ad_daily", "adset_id"),
    ("leads", "utm_campaign", "af_campaigns", "name"),
    ("leads", "utm_campaign", "meta_ad_daily", "campaign_id"),
    ("leads", "utm_content", "meta_ad_daily", "ad_id"),
    ("af_ad_leads", "phone", "leads", "phone"),
    ("af_conversion_rows", "phone", "leads", "phone"),
]


@pytest.mark.parametrize("from_table,from_column,to_table,to_column", _NEW_RELATIONSHIPS)
def test_each_verified_relationship_is_in_the_curated_list(from_table, from_column, to_table, to_column):
    matches = [
        r for r in schema_relationships.CURATED_RELATIONSHIPS
        if (r.from_table, r.from_column, r.to_table, r.to_column) == (from_table, from_column, to_table, to_column)
    ]
    assert len(matches) == 1
    # Honest provenance: no admin-backend/funnel code existed to cite, and
    # the entry must SAY it is empirically verified rather than imply a
    # source citation it does not have.
    assert "2026-09-30" in matches[0].source
    assert "no admin-backend/funnel source code" in matches[0].source


def test_the_old_text_match_relationship_now_says_it_is_incomplete():
    rel = next(
        r for r in schema_relationships.CURATED_RELATIONSHIPS
        if r.from_table == "meta_ad_daily" and r.from_column == "campaign_name" and r.to_table == "leads"
    )
    assert "INCOMPLETE" in rel.note
    assert "18.7%" in rel.note and "7.4%" in rel.note
    assert "C004" in rel.note
    assert "CORRECTED 2026-09-30" in rel.source
    # the retracted claim must not survive in the note
    assert "the only link" not in rel.note


def test_attribution_rule_is_tagged_for_ad_tables_but_never_for_plain_leads_questions():
    rule = _rule("ad_and_campaign_lead_attribution")
    assert rule.tables == frozenset({"meta_ad_daily", "af_ads", "af_spend_ads", "af_campaigns"})
    # Deliberately NOT tagged "leads": that would add a very long rule to
    # every "how many leads today" SQL prompt.
    assert not _rule_is_rendered("ad_and_campaign_lead_attribution", {"leads"})
    assert not _rule_is_rendered("ad_and_campaign_lead_attribution", {"leads", "payments"})
    assert _rule_is_rendered("ad_and_campaign_lead_attribution", {"meta_ad_daily"})
    assert _rule_is_rendered("ad_and_campaign_lead_attribution", {"af_campaigns"})


def test_attribution_rule_records_the_corrected_findings_and_the_retraction():
    rule = _rule("ad_and_campaign_lead_attribution").rule
    # 2026-10-23: the PER-AD recipe (345.06, 67.6%) moved to ads_by_ad_code; this rule points to it.
    for expected in ("18.7%", "97.0%", "377.91", "C005", "campaign_map", "ads_by_ad_code"):
        assert expected in rule, expected
    assert "never tell the user per-ad lead counts are impossible" in rule


def test_attribution_hint_ships_both_recipes_with_the_pre_aggregated_ctes():
    hint = _rule("ad_and_campaign_lead_attribution").sql_hint
    assert "PER-AD:" in hint and "|| PER-CAMPAIGN:" in hint
    for cte in ("campaign_map AS", "campaign_spend AS", "lead_campaign AS", "campaign_leads AS"):
        assert cte in hint, cte
    assert hint.count("<exclude_test_data>") == 1
    # per-ad recipe: the ADnnn-code attribution the admin Ads pages use
    per_ad = _rule("ads_by_ad_code").sql_hint
    for cte in ("lead_code AS", "ad_spend AS"):
        assert cte in per_ad, cte


def test_af_guidance_rule_is_tagged_only_for_the_copy_tables_and_names_the_canonical_sources():
    rule = _rule("af_tables_canonical_source_guidance")
    assert rule.tables == frozenset({"af_spend_rows", "af_ad_leads", "af_conversion_rows"})
    text_ = rule.rule
    assert "meta_ad_daily is canonical" in text_
    assert "leads is canonical" in text_
    for measured in ("88,367.13", "65,250.42", "1,408", "99.1%", "5,537", "4,343"):
        assert measured in text_, measured
    assert _rule_is_rendered("af_tables_canonical_source_guidance", {"af_ad_leads"})
    assert not _rule_is_rendered("af_tables_canonical_source_guidance", {"leads"})


def test_payment_collected_now_reports_the_af_ad_leads_review_instead_of_calling_it_unreviewed():
    text_ = _rule("payment_collected").rule
    assert "af_ad_leads.amount was reviewed 2026-09-30" in text_
    assert "98.5%" in text_
    # unmatched_payments genuinely has NOT been reviewed - that must stay honest.
    assert "unmatched_payments.amount has NOT been reviewed" in text_


@pytest.mark.parametrize(
    "question,required",
    [
        ("which ad has the high CPL?", {"leads", "meta_ad_daily", "af_ads", "af_spend_ads"}),
        ("show me CPL for each ad, ranked from worst to best", {"leads", "meta_ad_daily", "af_ads", "af_spend_ads"}),
        ("what is the cost per lead by campaign?", {"leads", "meta_ad_daily", "af_ads", "af_spend_ads", "af_campaigns"}),
        ("compare CPL and ROAS across our top 5 campaigns", {"leads", "meta_ad_daily", "af_ads", "af_spend_ads", "af_campaigns", "payments"}),
        ("which campaign has the best ROAS?", {"leads", "meta_ad_daily", "af_ads", "af_spend_ads", "af_campaigns", "payments"}),
    ],
)
def test_retrieval_hands_gemini_the_whole_attribution_chain(question, required):
    # Against the repo's own sanitized (structure-only, no sampled values)
    # snapshot of the real schema. The recipe needs every table in the
    # chain; a missing one would make the correct SQL impossible to write.
    snapshot = (Path(__file__).resolve().parent.parent / "eval" / "schema_snapshots" / "vsl_staging.txt").read_text(encoding="utf-8")
    _focused, selected, _narrowed = build_focused_schema(question, snapshot)
    assert required <= set(selected), f"missing {sorted(required - set(selected))}"


# ---------------------------------------------------------------------
# 2. The shipped recipes, executed against a disposable database
# ---------------------------------------------------------------------


@pytest.fixture(scope="module")
def attribution_db():
    admin = _admin_connect()
    admin.autocommit = True
    cur = admin.cursor()
    cur.execute(f"DROP DATABASE IF EXISTS {DB_NAME}")
    cur.execute(f"CREATE DATABASE {DB_NAME}")
    cur.close()
    admin.close()

    url = (
        f"postgresql+psycopg2://{os.getenv('PGUSER')}:{os.getenv('PGPASSWORD')}"
        f"@{os.getenv('PGHOST')}:{os.getenv('PGPORT')}/{DB_NAME}"
    )
    engine = create_engine(url)
    try:
        with engine.connect() as conn:
            conn.execute(text("""
                CREATE TABLE meta_ad_daily(ad_id TEXT, day DATE, ad_name TEXT, adset_id TEXT,
                                           campaign_id TEXT, campaign_name TEXT, spend NUMERIC);
                CREATE TABLE leads(phone TEXT PRIMARY KEY, utm_campaign TEXT, utm_content TEXT,
                                   batch_code TEXT, source TEXT);
                CREATE TABLE af_campaigns(id TEXT PRIMARY KEY, number TEXT, name TEXT);
                CREATE TABLE af_ads(id TEXT PRIMARY KEY, number TEXT UNIQUE, utm_content TEXT UNIQUE, campaign_id TEXT);
                CREATE TABLE af_spend_ads(ad_number TEXT PRIMARY KEY, meta_ad_id TEXT UNIQUE);
            """))

            # Campaign X: Meta and the funnel NAME IT DIFFERENTLY (the C004 situation).
            #   Meta name 'C004 | MAIN | 2026' (id 111)  <->  funnel name 'C004_FUNNEL'
            #   m1, m2 are registered in af_*; m3 is NOT (an ad never registered) but its
            #   spend must still count for the campaign.
            conn.execute(text("""
                INSERT INTO af_campaigns VALUES ('c_x','C004','C004_FUNNEL'), ('c_z','C003','C003_NAME');
                INSERT INTO af_ads VALUES ('a1','AD001','AD001_hook','c_x'), ('a2','AD002','AD002_story','c_x'),
                                          ('a10','AD010','AD010_x','c_z');
                INSERT INTO af_spend_ads VALUES ('AD001','m1'), ('AD002','m2'), ('AD010','m10');
            """))
            for ad, name, n_days, per_day, camp_id, camp_name in [
                ("m1", "AD001|X", 3, 100, "111", "C004 | MAIN | 2026"),    # spend 300
                ("m2", "AD002|X", 2, 200, "111", "C004 | MAIN | 2026"),    # spend 400
                ("m3", "AD003|untracked", 1, 300, "111", "C004 | MAIN | 2026"),  # spend 300, not in af_*
                ("o1", "OLD AD", 5, 100, "222", "TFS Old"),                # spend 500, older campaign
                ("m10", "AD010|Z", 2, 200, "333", "C003_NAME"),            # spend 400
            ]:
                for day in range(n_days):
                    conn.execute(text(
                        "INSERT INTO meta_ad_daily VALUES (:a, CURRENT_DATE - :d, :n, 'as', :ci, :cn, :s)"
                    ), {"a": ad, "d": day, "n": name, "ci": camp_id, "cn": camp_name, "s": per_day})

            def lead(phone, campaign, content, batch=None, source="meta"):
                conn.execute(text("INSERT INTO leads VALUES (:p,:c,:u,:b,:s)"),
                             {"p": phone, "c": campaign, "u": content, "b": batch, "s": source})

            for i in range(6): lead(f"x_a1_{i}", "C004_FUNNEL", "AD001_hook")      # 6 leads -> ad m1
            for i in range(3): lead(f"x_a2_{i}", "C004_FUNNEL", "AD002_story")     # 3 leads -> ad m2
            lead("x_label_0", "C004_FUNNEL", "Interest Based")                     # ad-set label: campaign yes, ad no
            for i in range(2): lead(f"x_test_{i}", "C004_FUNNEL", "AD001_hook", batch="TEST")   # must be excluded
            lead("x_src_test", "C004_FUNNEL", "AD001_hook", source="test")                       # must be excluded
            for i in range(5): lead(f"y_{i}", "TFS Old", "Interest Based")          # older campaign: names coincide, no per-ad
            for i in range(4): lead(f"z_named_{i}", "C003_NAME", "AD010_x")         # C003 by name + via af_ads
            for i in range(3): lead(f"z_numeric_{i}", "333", "m10")                 # C003 by NUMERIC campaign id + literal ad id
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


def _shipped_recipes():
    hint = _rule("ad_and_campaign_lead_attribution").sql_hint
    per_ad, per_campaign = hint.split("|| PER-CAMPAIGN:")
    per_ad = per_ad.replace("PER-AD:", "", 1).strip().replace("<exclude_test_data>", TEST_EXCLUSION)
    per_campaign = per_campaign.strip().replace("<exclude_test_data>", TEST_EXCLUSION)
    return per_ad, per_campaign


def _run(engine, sql):
    with engine.connect() as conn:
        return [dict(r) for r in conn.execute(text(sql)).mappings().all()]


@needs_db
def test_per_ad_recipe_attributes_each_lead_to_exactly_one_ad_without_fanout(attribution_db):
    per_ad, _ = _shipped_recipes()
    rows = {r["ad_id"]: r for r in _run(attribution_db, per_ad)}

    assert int(rows["m1"]["lead_count"]) == 6           # TEST-batch and source='test' rows excluded
    assert int(rows["m2"]["lead_count"]) == 3
    assert int(rows["m10"]["lead_count"]) == 7          # 4 via the af_ads chain + 3 via the literal-ad-id route
    # ads whose leads carry no ad-identifying utm_content have spend but no CPL - never a made-up one
    assert "o1" not in rows and "m3" not in rows
    # every attributable lead counted once: 6 + 3 + 7, and the ad-set-label lead / older-campaign leads are not
    assert sum(int(r["lead_count"]) for r in rows.values()) == 16


@needs_db
def test_per_ad_recipe_computes_cpl_from_that_ads_own_spend_and_leads(attribution_db):
    per_ad, _ = _shipped_recipes()
    rows = {r["ad_id"]: r for r in _run(attribution_db, per_ad)}
    assert float(rows["m1"]["total_spend"]) == 300 and round(float(rows["m1"]["cpl"]), 2) == 50.00
    assert float(rows["m2"]["total_spend"]) == 400 and round(float(rows["m2"]["cpl"]), 2) == 133.33
    assert float(rows["m10"]["total_spend"]) == 400 and round(float(rows["m10"]["cpl"]), 2) == 57.14


@needs_db
def test_per_campaign_recipe_reconciles_meta_and_funnel_naming(attribution_db):
    _, per_campaign = _shipped_recipes()
    rows = {r["campaign"]: r for r in _run(attribution_db, per_campaign)}

    x = rows["C004_FUNNEL"]
    # spend counts ALL of Meta campaign 111, including m3 which af_* never registered
    assert float(x["total_spend"]) == 1000
    assert int(x["lead_count"]) == 10  # 6 + 3 + the ad-set-label lead; TEST rows excluded
    assert round(float(x["cpl"]), 2) == 100.00

    # an older campaign whose Meta name equals the utm_campaign text still works, via the fallback
    assert float(rows["TFS Old"]["total_spend"]) == 500 and int(rows["TFS Old"]["lead_count"]) == 5

    # the numeric-campaign-id leads are folded into the campaign they belong to
    z = rows["C003_NAME"]
    assert int(z["lead_count"]) == 7 and float(z["total_spend"]) == 400
    assert round(float(z["cpl"]), 2) == 57.14


@needs_db
def test_the_old_text_match_join_silently_drops_the_biggest_campaign(attribution_db):
    # The behaviour this whole review exists to retire: proven on data
    # shaped like the real incident, so the recipe's improvement is
    # demonstrated rather than merely asserted.
    naive = _run(attribution_db, f"""
        SELECT d.campaign_name AS campaign, SUM(d.spend) AS total_spend,
               (SELECT COUNT(*) FROM leads l WHERE l.utm_campaign = d.campaign_name AND {TEST_EXCLUSION}) AS lead_count
        FROM meta_ad_daily d GROUP BY d.campaign_name""")
    by_name = {r["campaign"]: r for r in naive}

    # Campaign X (the C004 situation): real spend, ZERO leads found
    assert float(by_name["C004 | MAIN | 2026"]["total_spend"]) == 1000
    assert int(by_name["C004 | MAIN | 2026"]["lead_count"]) == 0
    # C003: the 3 numeric-campaign-id leads are missed -> 4 instead of 7
    assert int(by_name["C003_NAME"]["lead_count"]) == 4

    _, per_campaign = _shipped_recipes()
    fixed = {r["campaign"]: r for r in _run(attribution_db, per_campaign)}
    assert int(fixed["C004_FUNNEL"]["lead_count"]) == 10
    assert int(fixed["C003_NAME"]["lead_count"]) == 7


@needs_db
def test_the_chain_would_double_count_if_af_ads_utm_content_were_not_unique(attribution_db):
    # WHY the uniqueness of af_ads.utm_content was verified on the real
    # data before this recipe was trusted (168 rows, 168 distinct): the
    # per-ad chain is only fan-out-free BECAUSE that key is unique. This
    # test keeps that dependency explicit - if the real table ever gains
    # duplicate utm_content values, the profile's "no fan-out" claim is
    # void and must be re-verified.
    with attribution_db.connect() as conn:
        conn.execute(text("CREATE TEMP TABLE af_ads_dup (number TEXT, utm_content TEXT)"))
        conn.execute(text("INSERT INTO af_ads_dup VALUES ('AD001','AD001_hook'), ('AD001b','AD001_hook')"))
        joined = conn.execute(text(
            "SELECT COUNT(*) FROM leads l JOIN af_ads_dup a ON a.utm_content = l.utm_content WHERE l.phone LIKE 'x_a1_%'"
        )).scalar()
        conn.rollback()
    assert joined == 12  # 6 leads x 2 duplicate ad rows - the exact fan-out a unique key prevents
