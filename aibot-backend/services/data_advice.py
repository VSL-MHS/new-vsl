"""
DATA + ADVICE: "how many leads today, and what do I do to get more?"

One message that asks for a FIGURE from the business database AND for advice
("how to increase", "what should I do", "ideas", ...). Sent down the plain
database path, the whole sentence went to the SQL writer, which turned the
advice half into a comparison/breakdown query - and then the "today" safety
check in db_query_service refused the answer outright, so the person got
neither the number nor the advice. Here the message is split in two:

  * the data half goes to the normal database path (same SQL guard, same
    business rules) and its answer is shown first, exactly as it is;
  * a second small database question pulls the last 7 days' trend and the
    biggest contributors, so the advice has the business's own numbers to
    stand on;
  * the advice half is answered by a Google-Search-grounded Gemini call that
    is handed those numbers, so it can say "today is X, the last week looked
    like Y, here is what to do about it" with sources.

The database figures are never rewritten by the advice step - they are passed
in as fixed facts, and if the database half could not be verified the advice
says so instead of guessing a number.

An ASYNC GENERATOR with the same event shape as every answer_* function in
services/chat_service.py: {"type": "chunk", "text": ...} events, then one
{"type": "done", "sources": [...]}.
"""

import asyncio
import json
import logging
import re

from services.db_query_service import answer_database_question_full
from services.gemini_client import GeminiError, generate, generate_with_search

logger = logging.getLogger("uvicorn")

_ADVICE_RE = re.compile(
    r"(how\s+(can|do|could|should|to)\b.{0,50}\b(increase|improve|grow|boost|raise|get\s+more|generate|reduce|lower|fix)"
    r"|\b(increase|improve|grow|boost|raise|reduce|lower)\b.{0,30}\b(leads?|sales|conversions?|numbers|revenue|cpl|spend|roas)"
    r"|what\s+(should|can|could|must)\s+(i|we)\s+do"
    r"|what\s+(are|is)\s+(the\s+)?(things?|steps?|ways?|tips?|ideas?|actions?)\b"
    r"|\b(suggest|suggestions?|recommend|recommendations?|advice|advise|tips|ideas|strateg(y|ies)|ways\s+to)\b)",
    re.IGNORECASE | re.DOTALL,
)


def wants_advice(question):
    """True if the message also asks for advice / ideas, not just figures."""

    return bool(_ADVICE_RE.search(question or ""))


_SPLIT_PROMPT = """A business owner typed ONE message that asks for figures from their own database AND for advice. Split it.

Return ONLY a JSON object with exactly these keys:
- "data_question": the part asking for figures, as a complete standalone question. Keep any time word they used (today, yesterday, this month) exactly. Use "" (empty) if the message asks for NO figure - for example when the owner just states a number they already know ("today I got 46 leads, how do I get more?") and only asks for advice.
- "context_question": a second standalone database question that gives the advice something to stand on: the same metric for each of the last 7 days, and its biggest contributors over the last 7 days (for example by source, campaign or ad). It must NOT contain the words today or yesterday.
- "advice_question": the advice part, as a standalone question (for example "What can I do to increase leads?").

MESSAGE: {question}

JSON:"""

_ADVICE_PROMPT = """You are a practical growth advisor talking to the owner of the business whose own database figures are given below.

FIGURES FROM THE BUSINESS'S OWN DATABASE (exact - never change, round or contradict them):
{data_answer}

RECENT TREND / BREAKDOWN FROM THE SAME DATABASE (last 7 days):
{context_answer}

WHAT THE OWNER HAS SAID IN THIS CHAT (use any figure they state as their own current number):
{conversation}

THE OWNER ASKED: {advice_question}

Use web search to find current, proven ways to achieve this for a business like theirs (a lead-generation funnel: paid ads -> landing page / video sales page -> a small paid front-end offer -> consultation call -> the main programme). Then write a short, practical answer:

1. "What the numbers say" - 2 or 3 lines using ONLY the figures above. If a figure above says it could not be verified or is missing, say that plainly; never guess a number.
2. "What to do to raise it" - 5 to 7 specific actions, most important first. Each action: what to do, why it should help, and (where the data above supports it) which figure it ties to. Prefer actions on ads/creatives, landing page and form conversion, follow-up speed, audiences, budget pacing and tracking.
3. Mention the sources you used naturally. Do not invent statistics about this business.

Keep it clear and plain - no filler."""


def _json_object(text):
    text = (text or "").strip()
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE)
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end == -1:
        return None
    try:
        data = json.loads(text[start : end + 1])
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


async def _split(question):
    """(data_question, context_question, advice_question); falls back to the
    whole message as the data question if the split fails."""

    try:
        raw = await generate(_SPLIT_PROMPT.format(question=question), thinking_budget=0)
        data = _json_object(raw) or {}
    except GeminiError:
        data = {}

    data_q = (data.get("data_question") if "data_question" in data else question) or ""
    data_q = data_q.strip()
    context_q = (data.get("context_question") or "").strip()
    advice_q = (data.get("advice_question") or "").strip() or "What can I do to improve these numbers?"
    return data_q, context_q, advice_q


async def answer_data_and_advice(question, language_instruction="", conversation_context=""):
    data_q, context_q, advice_q = await _split(question)

    wants_figure = bool(data_q.strip())

    data_task = (
        asyncio.create_task(answer_database_question_full(data_q, language_instruction, conversation_context))
        if wants_figure
        else None
    )
    context_task = (
        asyncio.create_task(answer_database_question_full(context_q, language_instruction, "")) if context_q else None
    )

    # 1) The figure itself, the moment it is ready.
    if data_task is not None:
        try:
            data_result = await data_task
            data_answer = (data_result.get("answer") or "").strip()
        except GeminiError:
            raise
        except Exception as error:  # a failed database leg must not lose the advice leg
            logger.warning(f"data+advice: data leg failed: {error}")
            data_answer = "The figure could not be read from the database just now."
        yield {"type": "chunk", "text": f"**Your numbers**\n\n{data_answer}\n\n"}
    else:
        data_answer = "No figure was requested - the owner is asking for advice."

    # 2) The 7-day context for the advice (best effort).
    context_answer = "Not available."
    if context_task is not None:
        try:
            context_result = await context_task
            context_answer = (context_result.get("answer") or "").strip() or context_answer
        except Exception as error:
            logger.warning(f"data+advice: context leg failed: {error}")

    # 3) The advice, grounded in those figures and in live web search.
    prompt = (
        _ADVICE_PROMPT.format(
            data_answer=data_answer,
            context_answer=context_answer,
            conversation=(conversation_context or "").strip() or "(nothing earlier)",
            advice_question=advice_q,
        )
        + language_instruction
    )
    sources = []
    try:
        advice, sources = await generate_with_search(prompt)
    except GeminiError as error:
        advice = f"I could not fetch advice just now ({error}). The figures above are from your database."
    yield {"type": "chunk", "text": f"**How to improve it**\n\n{advice}"}
    yield {"type": "done", "sources": sources}
