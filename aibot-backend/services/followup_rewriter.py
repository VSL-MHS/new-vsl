"""
Follow-ups that point back at the conversation ("that date", "those leads", "with duplicate leads",
"and the same for yesterday") become standalone questions BEFORE routing and SQL generation.

followup_context.py only handles the bare-time-word case ("yesterday"). Anything else used to reach the
SQL writer exactly as typed, which has no memory: "how many leads on that date" had no date, "with duplicate
leads" was not even recognised as a database question, and the person got "I couldn't answer that".

The rewrite is one cheap Gemini call, and ONLY when (a) the chat has earlier turns and (b) the message
looks like it leans on them. A message that already stands alone is returned unchanged, and any failure
falls back to the original text, so this can never make a question worse than it was.
"""

import logging
import re

from services.gemini_client import GeminiError, generate

logger = logging.getLogger("uvicorn")

# Words that point back at something said earlier - any length of message.
_STRONG_REFERENCE_RE = re.compile(
    r"\b(that|those|these|them|same|above|earlier|previous|previously|again|instead|its|their|his|her|"
    r"the\s+one|that\s+one|this\s+number|this\s+date|this\s+day|today'?s\s+number|"
    r"in\s+that|from\s+that|of\s+that)\b",
    re.IGNORECASE,
)
# Openers that usually continue the last question - only when the message is short.
_WEAK_OPENER_RE = re.compile(
    r"^\s*(with|without|including|excluding|and|also|what\s+about|how\s+about|only|just|now|then|but|so)\b",
    re.IGNORECASE,
)
_SHORT_WORDS = 9
_MAX_WORDS = 40
# A short message that does not name BOTH what to measure and when/over what ("break it down by funnel",
# "give me the percentage", "which one is best", "how many?") only makes sense with the chat before it, even
# with none of the reference words above. Up to this many words it is sent for rewriting; a message that
# already says what and when ("how many leads did we get today") is left alone.
_SHORT_ANY = 12
_METRIC_RE = re.compile(
    r"\b(leads?|payments?|revenue|spend|spent|appointments?|conversions?|converted|ads?|campaigns?|adsets?|setters?|"
    r"coach(?:es)?|funnels?|cpl|roas|ctr|cpc|clicks|impressions|orders?|registrations?|sales)\b",
    re.IGNORECASE,
)
_WHEN_RE = re.compile(
    r"\b(today|yesterday|tomorrow|tonight|this\s+(?:week|month|year|quarter)|last\s+(?:week|month|year|quarter|\d+\s+days?)|"
    r"past\s+\d+\s+days?|\d{1,2}(?:st|nd|rd|th)?\s+[a-z]{3,9}|[a-z]{3,9}\s+\d{1,2}(?:st|nd|rd|th)?|20\d\d|"
    r"in\s+total|overall|all[\s-]time|ever|so\s+far)\b",
    re.IGNORECASE,
)

_PROMPT = """Below is a conversation between a business owner and an assistant that answers from the business database.
Rewrite the owner's LAST message as ONE complete, standalone question that makes sense without the conversation.

Rules:
- Replace references (that date, those leads, them, the same, "with duplicates", "and for yesterday") with what the conversation established. Use the real calendar date or period that was named or answered, and keep names exactly as written.
- Keep the owner's intent and wording as far as possible. Do not answer the question and do not add anything new.
- If the last message already stands alone, return it unchanged.
- If the owner states a figure (for example "I got 46 leads today") keep that figure in the question.
- Output ONLY the question, on a single line, with no quotes and no explanation.

CONVERSATION:
{context}

LAST MESSAGE: {question}

STANDALONE QUESTION:"""


def looks_like_followup(question):
    text = (question or "").strip()
    words = len(text.split())
    if not text or words > _MAX_WORDS:
        return False
    if _STRONG_REFERENCE_RE.search(text):
        return True
    if words <= _SHORT_WORDS and _WEAK_OPENER_RE.search(text):
        return True
    # short, and not a complete "what + when" question on its own: it leans on what was said before
    return words <= _SHORT_ANY and not (_METRIC_RE.search(text) and _WHEN_RE.search(text))


async def resolve(question, conversation_context):
    """The standalone form of `question`, or `question` itself if nothing needed resolving."""

    if not conversation_context or not looks_like_followup(question):
        return question

    try:
        raw = await generate(_PROMPT.format(context=conversation_context, question=question), thinking_budget=0)
    except GeminiError as error:
        logger.warning(f"follow-up rewrite skipped: {error}")
        return question

    line = next((ln.strip() for ln in (raw or "").splitlines() if ln.strip()), "")
    line = line.strip("\"'` ").strip()
    line = re.sub(r"^(standalone question|question)\s*:\s*", "", line, flags=re.IGNORECASE)

    # A rewrite that is empty, or absurdly long, or not a question-sized sentence is not trusted.
    if not line or len(line) > 400 or len(line.split()) > 80:
        return question
    return line
