# Regression test for the missing meta_ad_daily -> leads relationship
# (services/schema_relationships.py's CURATED_RELATIONSHIPS, sourced from
# schema_profiles/vsl_staging.json) - found via a live validation
# (2026-09-29): "Which ad had the highest conversions?" and "which ad has
# the high CPL" both returned NO_QUERY because schema retrieval never
# pulled `leads` in alongside `meta_ad_daily` - there was no curated
# relationship AND no real declared FK linking them (the only join is
# meta_ad_daily.campaign_name <-> leads.utm_campaign, matched by text
# value, not a real FK constraint), so relationship-aware boosting had
# nothing to work with. The only reason a differently-worded question
# ("cost per lead by campaign") had worked before is that its wording
# happens to contain the literal word "lead", which lexically matches the
# `leads` table directly - coincidence, not the relationship being known.

from services import schema_relationships as sr
from services.schema_retrieval import build_focused_schema, select_relevant_tables, _split_table_blocks


def test_meta_ad_daily_to_leads_relationship_is_curated():
    rel = next(
        r for r in sr.CURATED_RELATIONSHIPS
        if r.from_table == "meta_ad_daily" and r.to_table == "leads"
    )
    assert rel.from_column == "campaign_name"
    assert rel.to_column == "utm_campaign"


def test_relationships_text_renders_it_as_a_convention_not_a_declared_fk():
    # No real FK exists for this join (it's a text-value match), so it
    # must render with the "convention" wording, not "declared FOREIGN
    # KEY" - matching every other text-matched relationship in this
    # profile (e.g. payments.phone -> leads.phone).
    text = sr.relationships_text({"meta_ad_daily", "leads"})
    assert "meta_ad_daily.campaign_name -> leads.utm_campaign" in text
    assert "convention (no FK constraint declared in the DB)" in text


_ADS_LEADS_SCHEMA = (
    "Table meta_ad_daily(ad_id TEXT, day DATE, ad_name TEXT, campaign_name TEXT, spend NUMERIC, "
    "impressions BIGINT, clicks BIGINT)\n"
    "Table leads(phone TEXT, source TEXT, converted BOOLEAN, hc_status TEXT, hc_data JSONB, "
    "utm_campaign TEXT, batch_code TEXT)\n"
    "Table testimonials(id INTEGER, lead_phone TEXT, quote TEXT)\n"
    "Table media(id INTEGER, testimonial_id INTEGER, url TEXT)\n"
    "Table slot_days(id INTEGER, day DATE, capacity INTEGER)\n"
    "Table unmatched_payments(id INTEGER, phone TEXT, amount NUMERIC)\n"
)


def test_which_ad_had_the_highest_conversions_now_pulls_in_leads():
    # The exact live-validation reproduction: a question naming only "ad"/
    # "conversions" (no literal "lead" substring) must still retrieve
    # `leads` alongside `meta_ad_daily`, via the curated relationship
    # above - not by coincidental lexical overlap.
    _focused, selected, narrowed = build_focused_schema(
        "Which ad had the highest conversions?", _ADS_LEADS_SCHEMA
    )
    assert narrowed is True
    assert "meta_ad_daily" in selected
    assert "leads" in selected


def test_which_ad_has_the_high_cpl_now_pulls_in_leads():
    _focused, selected, narrowed = build_focused_schema(
        "which ad has the high CPL", _ADS_LEADS_SCHEMA
    )
    assert narrowed is True
    assert "meta_ad_daily" in selected
    assert "leads" in selected


def test_boost_via_relationships_direct_reproduction():
    blocks, _ = _split_table_blocks(_ADS_LEADS_SCHEMA)
    from services.schema_retrieval import _boost_via_relationships
    boosted = _boost_via_relationships(["meta_ad_daily"], blocks)
    assert "leads" in boosted


def test_unrelated_ad_question_still_excludes_genuinely_irrelevant_tables():
    # The fix must not flood the prompt with every table just because
    # meta_ad_daily is mentioned - testimonials/media/slot_days/
    # unmatched_payments share no relationship or vocabulary with an ad
    # question and must still be excluded.
    _focused, selected, narrowed = build_focused_schema(
        "Which ad had the highest conversions?", _ADS_LEADS_SCHEMA
    )
    assert "testimonials" not in selected
    assert "media" not in selected
    assert "slot_days" not in selected
    assert "unmatched_payments" not in selected
