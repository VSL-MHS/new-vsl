"""
Normalize a TYPED question into clear English before intent routing / SQL
generation.

The whole intent router (services/intent_router.py) and the SQL-generation
prompt reason in English keywords ("ad", "spend", "leads", "how many", real
table/column names). A question typed in Tamil - or mixed Tamil-English
("Tanglish") - shares none of that vocabulary as literal text, so it used to
fall straight through to GENERAL_KNOWLEDGE and (now that the assistant is database-
only) get refused, even when it was plainly a question about the data. The
voice path already solves this for SPEECH: services/transcription.py asks
Gemini to rewrite the spoken question as plain English in the same pass it
transcribes. This module is the typed-text counterpart - one small Gemini
call that rewrites the question as English, run ONLY when the text actually
contains a non-Latin (Indic) script, so a plain English question pays no
extra latency and takes the exact path it always did.

The rewritten English is used purely for ROUTING and SQL generation; the
final answer is still produced in the user's own language via
chat_service._language_instruction(language), so a Tamil question gets a
Tamil answer grounded in the database - not an English one.
"""

import logging
import re

from services.gemini_client import generate, GeminiError

logger = logging.getLogger("uvicorn")

# Indic script Unicode blocks - Tamil, Kannada, Bengali/Assamese, Devanagari
# (Hindi/Marathi), Telugu, Malayalam, Gujarati, Gurmukhi. If a typed question
# contains a character in any of these, it isn't plain English and is worth a
# translation pass. Plain ASCII/Latin questions (including "Tanglish" written
# in Latin letters) never match, so they skip the Gemini call entirely.
_INDIC_SCRIPT_RE = re.compile(
    "["
    "ऀ-ॿ"  # Devanagari
    "ঀ-৿"  # Bengali / Assamese
    "਀-੿"  # Gurmukhi
    "઀-૿"  # Gujarati
    "஀-௿"  # Tamil
    "ఀ-౿"  # Telugu
    "ಀ-೿"  # Kannada
    "ഀ-ൿ"  # Malayalam
    "]"
)

# Same business-domain steer the transcription prompt uses, narrowed to this
# app's marketing/CRM world so an ambiguous word is read as the business term
# ("aatu" -> "ad", not "goat"). The model must ONLY translate/rewrite - never
# answer - so the output is a question the rest of the pipeline can route.
_NORMALIZE_PROMPT = """You are normalizing a typed question for a marketing/CRM assistant that answers ONLY from a database of Meta ads, ad scripts, campaigns, ad sets, leads, payments, appointments, conversions, health coaches and setters.

The user may type in Tamil, or mix Tamil and English ("Tanglish"), or use informal Indian phrasing. Rewrite what they typed as a SINGLE, clear, well-formed ENGLISH question or instruction that preserves their exact intended meaning. Keep business/marketing terms as their standard English words (ad, ads, campaign, ad set, spend, impressions, clicks, CTR, CPM, CPL, ROAS, leads, conversions, payments, ad script, angle, hook). If a word is ambiguous but closely resembles one of those business terms, prefer that meaning. Do NOT answer the question. Do NOT add anything that was not asked. Output ONLY the rewritten English question and nothing else.

USER QUESTION: {question}

ENGLISH QUESTION:"""


def needs_english_normalization(text):
    """True if `text` contains any Indic-script character - i.e. it isn't
    plain Latin/English and should be rewritten to English before routing."""

    return bool(text) and bool(_INDIC_SCRIPT_RE.search(text))


async def to_english(text):
    """Return `text` rewritten as a clear English question, or the original
    unchanged when it's already Latin-script (no Gemini call) or the rewrite
    fails for any reason (best-effort, never blocks answering).

    Deliberately mirrors every other best-effort augmentation in this
    codebase (chat memory, follow-up rewrite): a failure degrades to the
    original text rather than surfacing an error, so the worst case is the
    pre-existing behaviour (a Tamil question routes as it did before), never
    a broken request."""

    if not needs_english_normalization(text):
        return text

    try:
        english = (await generate(_NORMALIZE_PROMPT.format(question=text))).strip()
    except GeminiError as error:
        logger.warning(f"Query normalization to English failed, routing original text: {error}")
        return text

    # A defensive guard against the model echoing an empty line or a refusal:
    # only accept a non-empty, single-question rewrite; otherwise keep the
    # original so routing still has real text to work with.
    if not english:
        return text

    # Gemini occasionally prefixes "ENGLISH QUESTION:" back or wraps the line
    # in quotes - strip that framing so the router sees only the question.
    english = english.splitlines()[0].strip().strip('"').strip()
    english = re.sub(r"^(?:english(?:\s+question)?|question)\s*[:\-]\s*", "", english, flags=re.IGNORECASE).strip()

    return english or text
