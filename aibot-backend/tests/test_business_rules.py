# Regression tests for services/business_rules.py - the curated,
# source-cited business predicates that fill the gap schema introspection
# can never close (see the module's own docstring for why this exists:
# admin-backend excludes TEST-batch rows from every real metric, but that
# rule lives only in JS, nowhere in the database itself).

from services import business_rules


def test_exclude_test_data_rule_is_present_and_matches_admin_backend():
    rule = next(r for r in business_rules.BUSINESS_RULES if r.name == "exclude_test_data")
    assert "leads" in rule.tables
    assert "batch_code" in rule.sql_hint and "'TEST'" in rule.sql_hint
    assert "source" in rule.sql_hint and "'test'" in rule.sql_hint


def test_converted_rule_matches_admin_backend_definition():
    rule = next(r for r in business_rules.BUSINESS_RULES if r.name == "converted")
    assert "hc_status = 'done'" in rule.sql_hint
    assert "hc_data->>'status' = 'paid'" in rule.sql_hint


def test_relevant_rules_filters_by_table():
    rules = business_rules.relevant_rules({"leads"})
    # Every rule is leads-scoped except payment_collected and
    # possessive_scope_stays_with_the_established_subset (also tagged
    # "payments" - see below) and
    # ad_performance_ranking_needs_status_and_sample_size_context (tagged
    # "meta_ad_daily"/"af_spend_ads" instead, added 2026-09-30 - it has
    # nothing to do with leads at all) - so {"leads"} alone pulls in every
    # rule EXCEPT those tagged only for ad/af_* tables. Two more such rules
    # were added 2026-09-30 by the af_* review (ad_and_campaign_lead_attribution,
    # tagged meta_ad_daily/af_ads/af_spend_ads/af_campaigns, and
    # af_tables_canonical_source_guidance, tagged af_spend_rows/af_ad_leads/
    # af_conversion_rows) - deliberately NOT tagged "leads", so a plain
    # "how many leads today" question's SQL prompt does not grow by two long
    # ad-attribution rules that have nothing to do with it.
    ad_only_rules = {
        "ad_performance_ranking_needs_status_and_sample_size_context",
        "ad_and_campaign_lead_attribution",
        "af_tables_canonical_source_guidance",
        # 2026-10-23: tagged for the tables they need (submissions / call_notes / meta_ad_daily) and pulled in by
        # retrieval bundles, so a plain "how many leads today" prompt does not carry them.
        "online_orders_payments_and_cpl",
        "funnel_stage_counts_in_a_period",
        "ads_by_ad_code",
        "age_and_sugar_level_demographics",
        # 2026-10-29: ad scorecard / ad naming / creative register rules, tagged for the ad tables only
        "roas_and_ad_scorecard",
        "ad_name_anatomy_and_category",
        "creative_register_editor_agency",
    }
    assert len(rules) == len(business_rules.BUSINESS_RULES) - len(ad_only_rules)
    assert not ad_only_rules & {r.name for r in rules}

    rules = business_rules.relevant_rules({"payments"})
    names = {r.name for r in rules}
    # The rules declared for payments (sale_count_needs_a_stated_definition
    # joined them 2026-09-30 - it is tagged leads + payments).
    assert names == {
        "payment_collected", "possessive_scope_stays_with_the_established_subset",
        "sale_count_needs_a_stated_definition",
    }


def test_relevant_rules_is_case_insensitive():
    assert business_rules.relevant_rules({"LEADS"}) == business_rules.relevant_rules({"leads"})


def test_rules_text_with_no_matching_tables_says_so_explicitly():
    # "payments" no longer qualifies for this (payment_collected is now
    # declared for it - see test_relevant_rules_filters_by_table) - "users"
    # has no business rule declared for it at all.
    text = business_rules.rules_text({"users"})
    assert "none apply" in text.lower()


def test_rules_text_with_none_returns_every_rule():
    text = business_rules.rules_text(None)
    for rule in business_rules.BUSINESS_RULES:
        assert rule.name in text


def test_every_rule_cites_a_source():
    # A rule without a traceable source is exactly the "invented business
    # rule" this module's docstring says never to add. Every rule cites
    # admin-backend's own code, EXCEPT converted_this_period - that one is
    # honestly documented as a data-completeness convention rather than an
    # app-code citation (see its own "rule" text and "source" field for
    # why), so it's the one explicit, named exception here rather than a
    # loophole that would let a future rule skip citing anything.
    NOT_ADMIN_BACKEND_CITED = {"converted_this_period"}
    for rule in business_rules.BUSINESS_RULES:
        assert rule.source, f"{rule.name} has no source citation"
        if rule.name in NOT_ADMIN_BACKEND_CITED:
            continue
        assert "admin-backend" in rule.source, f"{rule.name} does not cite admin-backend"


def test_converted_this_period_rule_is_explicit_about_not_being_admin_backend_sourced():
    # Guards against someone "fixing" the exception above by quietly
    # rewording the source instead of actually re-deriving this from real
    # admin-backend code.
    rule = next(r for r in business_rules.BUSINESS_RULES if r.name == "converted_this_period")
    assert "not" in rule.source.lower() and "admin-backend" in rule.source.lower()


# ---------------------------------------------------------------------
# Regression tests for the three business-definition issues the live
# staging 6-question /chat test surfaced (see this session's QA report /
# LIVE_DB_VALIDATION_REPORT.md):
#   Q3 "total payment collected this month" answered ~23x too high because
#       SQL summed leads.hc_data->>'paid_amount' (a deal/package value)
#       instead of the payments table (real per-transaction records).
#   Q2 "converted this month" correctly used hc_data->>'payment_date', but
#       that convention was never documented, and hc_data->>'converted_date'
#       (which looks like the more obvious field) is unreliable.
#   Q6 "leads in each status" has no literal status column; the profile
#       must document which interpretation is the validated one.
# ---------------------------------------------------------------------

def test_payment_collected_rule_points_to_payments_table_not_hc_data_paid_amount():
    rule = next(r for r in business_rules.BUSINESS_RULES if r.name == "payment_collected")
    assert "payments" in rule.tables
    assert "SUM(amount)" in rule.sql_hint
    assert "FROM payments" in rule.sql_hint
    # The bug this rule fixes must be named explicitly, not just avoided -
    # a future edit that quietly drops this caveat would reopen the exact
    # live-validated failure (see the module docstring: an incomplete
    # rule can be as misleading as an invented one).
    assert "hc_data->>'paid_amount'" in rule.rule
    assert "not" in rule.rule.lower()


def test_payment_collected_rule_does_not_redefine_other_amount_concepts():
    # Must not silently expand into "revenue"/"deal value"/"package
    # value"/submissions - those are explicitly out of scope per the task
    # that added this rule.
    rule = next(r for r in business_rules.BUSINESS_RULES if r.name == "payment_collected")
    assert "does not redefine" in rule.rule.lower() or "does not" in rule.rule.lower()


def test_payment_collected_rule_is_included_in_sql_generation_context_for_leads_and_payments():
    # This is the exact mechanism services/schema_retrieval.py's
    # build_focused_schema() and services/db_client.py's
    # get_schema_description() both use to build the "BUSINESS RULES"
    # section of the live SQL-generation prompt (see their own
    # `business_rules.rules_text(<narrowed table set>)` calls) - so
    # asserting on rules_text()'s own output IS asserting on what Gemini's
    # SQL prompt actually receives, without needing a live DB/Gemini call.
    for table_set in ({"leads"}, {"payments"}, {"leads", "payments"}):
        text = business_rules.rules_text(table_set)
        assert "payment_collected" in text, f"missing for {table_set}"
        assert "FROM payments" in text


def test_payment_collected_rule_is_absent_when_neither_table_is_selected():
    text = business_rules.rules_text({"users"})
    assert "payment_collected" not in text


# ---------------------------------------------------------------------
# Regression tests for the ROAS extension of payment_collected (2026-09-29):
# a live validation found the SAME leads.hc_data->>'paid_amount' mistake
# recurring for "which campaign has the best ROAS?" - overstating one
# campaign's real ROAS (0.0219, from payments.amount) by ~167x (3.65,
# from paid_amount) - because `payments` was never retrieved for that
# question (see test_roas_question_now_also_selects_payments_not_just_
# meta_ad_daily in test_schema_retrieval_acronym_and_plural_fixes.py for
# the retrieval-side half of this fix). This rule was tagged for
# meta_ad_daily too as a safety net, so it still reaches the prompt even
# in a phrasing where payments itself doesn't end up selected.
# ---------------------------------------------------------------------


def test_roas_questions_get_the_apps_roas_rule_not_the_payments_one():
    # 2026-10-29: the app's ROAS is (spend - tripwire) / coach-typed programme revenue, so a question that only reaches
    # meta_ad_daily is steered by roas_and_ad_scorecard; payment_collected no longer needs to ride along for ROAS.
    rule = next(r for r in business_rules.BUSINESS_RULES if r.name == "payment_collected")
    assert "meta_ad_daily" not in rule.tables
    text = business_rules.rules_text({"meta_ad_daily"})
    assert "roas_and_ad_scorecard" in text and "payment_collected" not in text


def test_payment_collected_rule_names_the_roas_incident_it_was_extended_for():
    rule = next(r for r in business_rules.BUSINESS_RULES if r.name == "payment_collected")
    rule_lower = rule.rule.lower()
    # the old payments-based ROAS example is gone; the rule now points ROAS at the app's own formula
    assert "roas" in rule_lower
    assert "exception" in rule_lower and "roas_and_ad_scorecard" in rule.rule
    assert "payments.amount is never the roas revenue" in rule_lower


def test_ad_performance_ranking_rule_is_present_and_tagged():
    rule = next(
        r for r in business_rules.BUSINESS_RULES
        if r.name == "ad_performance_ranking_needs_status_and_sample_size_context"
    )
    assert "meta_ad_daily" in rule.tables
    assert "af_spend_ads" in rule.tables


def test_ad_performance_ranking_rule_names_the_live_incident():
    rule = next(
        r for r in business_rules.BUSINESS_RULES
        if r.name == "ad_performance_ranking_needs_status_and_sample_size_context"
    )
    assert "AD094" in rule.rule
    assert "PAUSED" in rule.rule
    assert "3 total impressions" in rule.rule or "3 " in rule.rule


def test_ad_performance_ranking_rule_covers_both_status_and_sample_size():
    # Must document BOTH real gaps this rule fixes - status (is the ad
    # even running) and sample size (is the rate statistically
    # meaningful) - not just one of them, since either alone still
    # leaves a way to get a misleading "best ad" answer.
    rule = next(
        r for r in business_rules.BUSINESS_RULES
        if r.name == "ad_performance_ranking_needs_status_and_sample_size_context"
    )
    rule_lower = rule.rule.lower()
    assert "status" in rule_lower
    assert "impressions" in rule_lower
    assert "small" in rule_lower or "sample" in rule_lower


def test_ad_performance_ranking_rule_is_included_in_sql_generation_context():
    for table_set in ({"meta_ad_daily"}, {"af_spend_ads"}, {"meta_ad_daily", "af_spend_ads"}):
        text_out = business_rules.rules_text(table_set)
        assert "ad_performance_ranking_needs_status_and_sample_size_context" in text_out, f"missing for {table_set}"


def test_ad_performance_ranking_rule_is_absent_when_neither_table_is_selected():
    text_out = business_rules.rules_text({"users"})
    assert "ad_performance_ranking_needs_status_and_sample_size_context" not in text_out


def test_payment_collected_rule_flags_af_ad_leads_and_unmatched_payments_as_unreviewed():
    # Must not silently let Gemini treat either of these "amount"-bearing
    # tables as an equally-valid substitute for payments.amount, now that
    # broader schema retrieval (the af_* allowlist addition, and the
    # roas/roi "amount" acronym expansion) makes both of them more likely
    # to show up alongside payments in the SAME prompt.
    rule = next(r for r in business_rules.BUSINESS_RULES if r.name == "payment_collected")
    rule_lower = rule.rule.lower()
    assert "af_ad_leads.amount" in rule_lower
    assert "unmatched_payments.amount" in rule_lower


def test_converted_this_period_rule_documents_payment_date_as_the_conversion_date_field():
    rule = next(r for r in business_rules.BUSINESS_RULES if r.name == "converted_this_period")
    assert "leads" in rule.tables
    assert "hc_data->>'payment_date'" in rule.sql_hint
    # The rejected alternative must be named, with the reason it's
    # rejected (sparse data) - not just silently preferred over.
    assert "converted_date" in rule.rule
    assert "registered_at" in rule.rule  # the other wrong candidate (lead creation date)


def test_converted_this_period_rule_is_included_in_sql_generation_context():
    text = business_rules.rules_text({"leads"})
    assert "converted_this_period" in text
    assert "payment_date" in text


def test_converted_this_period_rule_also_covers_conversion_rate_questions():
    # A live Gemini-latency diagnosis (2026-09-28) found the generated SQL
    # for "conversion rate by source, this month vs last month" used
    # leads.registered_at to date-scope the NUMERATOR too - the same
    # mistake this rule already forbids for a plain count question, just
    # not explicit enough to stop it from creeping into a rate's
    # numerator once the surrounding query also needed a registered_at-
    # scoped denominator. This rule must now say so explicitly, without
    # inventing a NEW rule (see this file's own "no rule count changed"
    # test below) or silently dropping the plain-count guidance already
    # asserted in test_converted_this_period_rule_documents_payment_date_
    # as_the_conversion_date_field above.
    rule = next(r for r in business_rules.BUSINESS_RULES if r.name == "converted_this_period")
    rule_lower = rule.rule.lower()
    assert "rate" in rule_lower
    assert "numerator" in rule_lower
    assert "denominator" in rule_lower
    # Must not just say "use payment_date for the numerator" in
    # isolation - that alone re-introduces a DIFFERENT bug (a rate that
    # can exceed 100%, found and rejected during this same diagnosis
    # before this fix was written) unless the numerator is ALSO bounded
    # to the same registered_at cohort as the denominator.
    assert "above 100%" in rule_lower or "exceed 100%" in rule_lower or "100%" in rule_lower
    assert "subset" in rule_lower or "same" in rule_lower


def test_business_rule_count_is_unchanged_by_the_rate_scoping_fix():
    # The rate-scoping fix itself extended the EXISTING converted_this_
    # period rule's own text, never adding a new rule - 14 total at that
    # point, same set as test_all_eleven_original_rules_are_still_present_
    # and_unchanged_in_number already established after the security audit.
    # A 15th rule (possessive_scope_stays_with_the_established_subset) was
    # added afterward, 2026-09-29, after a live validation found "their
    # leads" in a compound question silently widening from a just-
    # established subset (converted leads) to every lead an entity has -
    # see that rule's own docstring/source for the full finding. A 16th rule
    # (meta_ad_daily_leads_chasm_trap_prevention) was added the same day
    # after a live validation found two different CPL values (2,136.70 vs
    # 750.73) for the "which ad has the high CPL" question, root-caused to
    # a chasm-trap join fan-out rather than genuine non-determinism - see
    # that rule's own docstring/source. A 17th rule
    # (ad_performance_ranking_needs_status_and_sample_size_context) was
    # added 2026-09-30 after a live validation found a correct-arithmetic
    # but misleading answer: a 3-impression, currently-PAUSED/Inactive ad
    # presented as simply "the best ad" for hook rate/hold rate - see that
    # rule's own docstring/source. CURRENT total is 17.
    # An 18th and 19th (ad_and_campaign_lead_attribution and
    # af_tables_canonical_source_guidance) were added 2026-09-30 by the
    # af_* review - see those rules' own source fields. CURRENT total is 19.
    # A 20th (sale_count_needs_a_stated_definition) was added later the same
    # day after a chat-UI check found "Sale Count: 0" shown next to non-zero
    # revenue - see that rule's own source field. CURRENT total is 20.
    # A 21st (source_wording_defaults_to_the_leads_source_column) was added
    # after a chat-UI check found "conversion by source" grouping by
    # leads.source in one run and leads.utm_source in the next - see that
    # rule's own source field. CURRENT total is 21.
    # Four more on 2026-10-20 (calendar_days_are_india_days, leads_that_came_in_and_duplicates,
    # setter_leads_on_a_day, listing_a_setters_leads) after a live chat found the assistant counting a UTC day
    # (22 leads instead of 28), ignoring duplicates, and attributing leads to a setter by assigned_at.
    # Three more on 2026-10-23 (online_orders_payments_and_cpl, funnel_stage_counts_in_a_period, ads_by_ad_code) so the
    # assistant's lead / order / CPL / funnel-stage / per-ad numbers match the admin dashboards.
    # A 29th on 2026-10-24 (age_and_sugar_level_demographics): banded age / sugar answered, not refused.
    # Three more on 2026-10-29 (roas_and_ad_scorecard, ad_name_anatomy_and_category, creative_register_editor_agency):
    # the app's ROAS / sales / per-ad figures, an ad name's structure, and the editor / agency register.
    # Two more on 2026-10-29 (funnel_names_199_50_free_pennovate_incoming, staff_performance_and_comparisons): the app's
    # funnel names and light-weight per-person comparison recipes.
    # CURRENT total is 34.
    assert len(business_rules.BUSINESS_RULES) == 34


def test_possessive_scope_rule_is_present_and_tagged_leads_and_payments():
    rule = next(
        r for r in business_rules.BUSINESS_RULES
        if r.name == "possessive_scope_stays_with_the_established_subset"
    )
    assert "leads" in rule.tables
    assert "payments" in rule.tables
    rule_lower = rule.rule.lower()
    assert "converted" in rule_lower
    assert "subset" in rule_lower or "same" in rule_lower


def test_lead_status_breakdown_rule_documents_the_validated_three_way_interpretation():
    rule = next(r for r in business_rules.BUSINESS_RULES if r.name == "lead_status_breakdown")
    assert "leads" in rule.tables
    assert "Payment Success" in rule.sql_hint
    assert "Payment Failed" in rule.sql_hint
    assert "Order Created" in rule.sql_hint
    # Must say plainly that there's no single canonical status column -
    # that's the actual ambiguity being documented, not resolved away.
    assert "no" in rule.rule.lower() and "status" in rule.rule.lower()


def test_lead_status_breakdown_rule_reuses_the_existing_three_rules_not_new_ones():
    # It must compose payment_success/payment_failed/order_created_only
    # (already-cited, existing rules) rather than invent a fourth
    # definition of status - see this rule's own sql_hint placeholders.
    rule = next(r for r in business_rules.BUSINESS_RULES if r.name == "lead_status_breakdown")
    assert "<payment_success>" in rule.sql_hint
    assert "<payment_failed>" in rule.sql_hint


def test_lead_status_breakdown_rule_is_included_in_sql_generation_context():
    text = business_rules.rules_text({"leads"})
    assert "lead_status_breakdown" in text


def test_all_eleven_original_rules_are_still_present_and_unchanged_in_number():
    # The three new rules (payment_collected, converted_this_period,
    # lead_status_breakdown) must be ADDITIVE - every rule the live test
    # already validated as correct (converted, exclude_test_data,
    # payment_success, payment_failed, order_created_only,
    # appointment_fixed, showed_up, consult_done, untouched_lead,
    # interested, call_back_pending) must remain, unmodified.
    original_names = {
        "exclude_test_data", "payment_success", "payment_failed", "order_created_only",
        "appointment_fixed", "showed_up", "consult_done", "converted",
        "untouched_lead", "interested", "call_back_pending",
    }
    current_names = {r.name for r in business_rules.BUSINESS_RULES}
    assert original_names <= current_names
    new_names = {
        "payment_collected", "converted_this_period", "lead_status_breakdown",
        "possessive_scope_stays_with_the_established_subset",
        "meta_ad_daily_leads_chasm_trap_prevention",
        "ad_performance_ranking_needs_status_and_sample_size_context",
        "ad_and_campaign_lead_attribution",
        "af_tables_canonical_source_guidance",
        "sale_count_needs_a_stated_definition",
        "source_wording_defaults_to_the_leads_source_column",
        "calendar_days_are_india_days",
        "leads_that_came_in_and_duplicates",
        "setter_leads_on_a_day",
        "listing_a_setters_leads",
        "online_orders_payments_and_cpl",
        "funnel_stage_counts_in_a_period",
        "ads_by_ad_code",
        "age_and_sugar_level_demographics",
        "roas_and_ad_scorecard",
        "ad_name_anatomy_and_category",
        "creative_register_editor_agency",
        "funnel_names_199_50_free_pennovate_incoming",
        "staff_performance_and_comparisons",
    }
    assert current_names == original_names | new_names
