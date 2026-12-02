# Regression tests for services/schema_relationships.py - the curated
# join-relationship list that fills in for this database's near-total
# absence of declared FOREIGN KEY constraints (confirmed by reading
# admin-backend/db/schema.sql - see the module's own docstring).

from services import schema_relationships as sr


def test_relevant_relationships_requires_both_endpoints_present():
    rels = sr.relevant_relationships({"leads", "call_notes"})
    assert any(r.from_table == "call_notes" and r.to_table == "leads" for r in rels)
    # users isn't in the given set, so a call_notes -> users relationship must not appear
    assert not any(r.to_table == "users" for r in rels)


def test_relevant_relationships_excludes_relationships_missing_a_table():
    rels = sr.relevant_relationships({"leads"})
    assert rels == []  # every curated relationship needs a second table


def test_relationships_text_labels_unconfirmed_ones_as_convention():
    text = sr.relationships_text({"leads", "call_notes"})
    assert "convention (no FK constraint declared" in text


def test_relationships_text_labels_a_live_declared_fk_correctly():
    text = sr.relationships_text(
        {"leads", "call_notes"},
        declared_fks=[("call_notes", "lead_phone", "leads", "phone")],
    )
    assert "declared FOREIGN KEY" in text


def test_relationships_text_with_no_matches_says_so_explicitly():
    text = sr.relationships_text({"testimonials"})
    assert "no known join relationships" in text.lower()


def test_every_relationship_cites_a_source():
    for rel in sr.CURATED_RELATIONSHIPS:
        assert rel.source
        assert "admin-backend" in rel.source


# --- leads.hc_user_id -> users.id: the health-coach assignment join -----
#
# Was missing from CURATED_RELATIONSHIPS even though the telecaller
# equivalent (leads.assigned_user_id -> users.id) was already present -
# without it, a question like "which health coach has the most
# conversions?" had no documented join to work from. Confirmed against
# admin-backend/migrate-hc-assign.mjs:7 (`... hc_user_id integer
# REFERENCES users(id)`) and admin-backend/src/routes/admin.js's own
# repeated `(SELECT name FROM users u WHERE u.id = leads.hc_user_id)` /
# `JOIN users hu ON hu.id = l.hc_user_id` usage.


def test_health_coach_relationship_is_present_in_curated_list():
    matches = [
        r for r in sr.CURATED_RELATIONSHIPS
        if r.from_table == "leads" and r.from_column == "hc_user_id"
        and r.to_table == "users" and r.to_column == "id"
    ]
    assert len(matches) == 1
    assert "admin-backend/migrate-hc-assign.mjs" in matches[0].source


def test_health_coach_relationship_is_retrievable_via_relevant_relationships():
    rels = sr.relevant_relationships({"leads", "users"})
    assert any(
        r.from_table == "leads" and r.from_column == "hc_user_id" and r.to_table == "users"
        for r in rels
    )


def test_health_coach_relationship_appears_in_relationships_text_for_leads_and_users():
    text = sr.relationships_text({"leads", "users"})
    assert "leads.hc_user_id -> users.id" in text


def test_health_coach_and_telecaller_relationships_are_both_present_and_distinct():
    # The two assignment columns mean different things (health coach vs
    # telecaller) - both must be documented, and as separate entries, not
    # one overwriting or merging with the other.
    rels = sr.relevant_relationships({"leads", "users"})
    hc = [r for r in rels if r.from_column == "hc_user_id"]
    telecaller = [r for r in rels if r.from_column == "assigned_user_id"]
    assert len(hc) == 1
    assert len(telecaller) == 1
    assert hc[0] is not telecaller[0]


# ---------------------------------------------------------------------
# meta_ad_daily -> af_spend_ads: an ad's current delivery status (added
# 2026-09-30 after a live validation found "which ad has the best hook
# rate and hold rate" returned a correct-arithmetic but misleading
# answer - a 3-impression, currently-PAUSED ad presented as simply "the
# best ad", with meta_ad_daily itself having no status column at all).
# ---------------------------------------------------------------------


def test_meta_ad_daily_to_af_spend_ads_relationship_is_present_in_curated_list():
    matches = [
        r for r in sr.CURATED_RELATIONSHIPS
        if r.from_table == "meta_ad_daily" and r.from_column == "ad_id"
        and r.to_table == "af_spend_ads" and r.to_column == "meta_ad_id"
    ]
    assert len(matches) == 1
    assert "PAUSED" in matches[0].note or "status" in matches[0].note.lower()


def test_meta_ad_daily_to_af_spend_ads_relationship_is_retrievable():
    rels = sr.relevant_relationships({"meta_ad_daily", "af_spend_ads"})
    assert any(
        r.from_table == "meta_ad_daily" and r.from_column == "ad_id" and r.to_table == "af_spend_ads"
        for r in rels
    )


def test_meta_ad_daily_to_af_spend_ads_relationship_appears_in_relationships_text():
    text = sr.relationships_text({"meta_ad_daily", "af_spend_ads"})
    assert "meta_ad_daily.ad_id -> af_spend_ads.meta_ad_id" in text
