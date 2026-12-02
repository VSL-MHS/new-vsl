# Regression tests for services/jsonb_schema.py - documents leads.hc_data's
# keys (copied from the actual write in admin-backend/src/routes/admin.js,
# not invented) since db_client.py's schema introspection can't see into a
# JSONB column's structure on its own.

from services import jsonb_schema


def test_hc_data_is_documented():
    assert jsonb_schema.is_documented("leads", "hc_data")
    assert jsonb_schema.is_documented("LEADS", "HC_DATA")  # case-insensitive


def test_undocumented_column_is_not_documented():
    assert not jsonb_schema.is_documented("leads", "appt_history")


def test_jsonb_annotation_for_known_column_lists_real_keys():
    text = jsonb_schema.jsonb_annotation("leads", "hc_data")
    for key in ("showup", "status", "payment_mode", "paid_amount", "emi_mode",
                "payment_date", "partial_followup", "access_date", "hc_remarks"):
        assert f"'{key}'" in text


def test_jsonb_annotation_for_unknown_column_warns_instead_of_guessing():
    text = jsonb_schema.jsonb_annotation("leads", "appt_history")
    assert "not documented" in text
    assert "do not assume" in text.lower() or "do NOT assume" in text
