"""
Documented structure of JSONB columns the schema introspector can't see
into on its own (db_client.py's _is_character_type() only recognizes
char/text types - a JSONB column shows up in the schema description as
just `hc_data jsonb`, with zero indication of what's actually inside it).

leads.hc_data holds the entire health-coach consult outcome - per the
project's own PRD, most "did this lead convert / how much did they pay /
did they show up" questions ultimately read a key out of this column, so
leaving it undocumented blocks a large share of real business questions
from ever being answerable correctly.

KNOWN_JSONB_KEYS below was copied from the ONE place leads.hc_data is
actually written, not guessed or inferred from a PRD's prose - see
`source`. Do NOT add a key here without finding it written in that same
object literal; an invented key would produce a plausible-looking
hc_data->>'key' query that always returns NULL, silently returning zero
rows or zero-valued aggregates for a question that should have real data
- an even harder failure to notice than one Gemini gets from a schema
that's simply missing the information.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class JsonbKey:
    key: str
    value_type: str
    note: str


# Copied from the exact object literal admin-backend writes on every
# consult save: admin-backend/src/routes/admin.js:8591-8606 (the `hc`
# object passed to `UPDATE leads SET hc_data = $2::jsonb ...`).
KNOWN_JSONB_KEYS = {
    ("leads", "hc_data"): [
        JsonbKey("showup", "boolean", "did the lead show up to their 1:1/consult"),
        JsonbKey("hc_remarks", "text", "the health coach's free-text remarks"),
        JsonbKey("status", "text", "consult outcome - 'follow up' or 'paid' (this, joined with hc_status='done', is "
                                    "what the `converted` business rule checks - see business_rules.py)"),
        JsonbKey("followup_date", "text (ISO date) or null", "next follow-up date, when status is not yet 'paid'"),
        JsonbKey("payment_mode", "text", "'full payment' | 'partial payment' | 'emi'"),
        JsonbKey("paid_amount", "text (numeric string)", "amount paid, in rupees - stored as TEXT, cast with "
                                                           "NULLIF(paid_amount,'')::numeric before any SUM/AVG"),
        JsonbKey("emi_mode", "text", "EMI provider when payment_mode='emi' - one of 'zavien' | 'zodo' | 'bajaj' | "
                                      "'razorpay' | 'n/a'"),
        JsonbKey("payment_date", "text (ISO date) or null", "THE conversion date for revenue/conversion-by-date "
                                                              "questions - there is no separate 'converted at' column"),
        JsonbKey("partial_followup", "text (ISO date) or null", "follow-up date for a partial-payment case"),
        JsonbKey("access_date", "text (ISO date) or null", "app-access grant date - drives L2-eligibility "
                                                             "(one month after this date)"),
        JsonbKey("saved_at", "text (ISO timestamp)", "when this hc_data record was last saved"),
    ],
}


def is_documented(table, column):
    return (table.lower(), column.lower()) in KNOWN_JSONB_KEYS


def jsonb_annotation(table, column):
    """Return a schema-description-ready annotation string for a JSONB
    column: the documented key list if known, or an explicit
    "undocumented, don't assume keys" caveat otherwise - either way,
    Gemini is never left silently guessing without a signal that it's
    guessing."""

    keys = KNOWN_JSONB_KEYS.get((table.lower(), column.lower()))
    if not keys:
        return (
            "[JSONB - structure not documented here; do NOT assume any key exists. "
            "If the question needs a field from this column, say the structure is unknown "
            "rather than guessing a key name.]"
        )

    parts = ", ".join(f"'{k.key}' ({k.value_type}: {k.note})" for k in keys)
    return f"[JSONB documented keys: {parts}]"
