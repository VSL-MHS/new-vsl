"""Greetings / thanks / help are answered instantly, an empty answer says how recent the data is, and
Web Search falls back to the web only when the database declines."""

import asyncio
from datetime import datetime, timedelta, timezone

from routes import chat as chat_routes
from services import db_query_service, smalltalk


def test_greetings_thanks_and_help_get_a_friendly_reply():
    assert "AI Assistant" in smalltalk.reply_for("hi")
    assert "AI Assistant" in smalltalk.reply_for("Hello!")
    assert "AI Assistant" in smalltalk.reply_for("good morning")
    assert smalltalk.reply_for("thanks").startswith("You're welcome")
    assert smalltalk.reply_for("Thank you so much!").startswith("You're welcome")
    assert smalltalk.reply_for("ok thanks").startswith("You're welcome")
    assert "what I can do" in smalltalk.reply_for("what can you do").lower() or "Here is what I can do" in smalltalk.reply_for("what can you do")
    assert "AI Assistant" in smalltalk.reply_for("who are you?")
    assert smalltalk.reply_for("bye").startswith("Goodbye")


def test_real_questions_are_never_taken_for_small_talk():
    assert smalltalk.reply_for("hi, how many leads today?") is None
    assert smalltalk.reply_for("how many leads on 9 october") is None
    assert smalltalk.reply_for("hello team what is the spend yesterday") is None
    assert smalltalk.reply_for("what data do you have access to?") is None
    assert smalltalk.reply_for("yes") is None      # may answer a clarifying question
    assert smalltalk.reply_for("") is None


def test_freshness_note_names_the_newest_records():
    ist = timezone(timedelta(hours=5, minutes=30))
    note = db_query_service._build_freshness_note({
        "last_lead": datetime(2026, 10, 9, 10, 17, tzinfo=ist),
        "last_payment": datetime(2026, 10, 9, 9, 44, tzinfo=ist),
    })
    assert "9 Oct 2026, 10:17 am" in note and "9 Oct 2026, 9:44 am" in note
    assert db_query_service._build_freshness_note({"last_lead": None, "last_payment": None}) == ""
    assert db_query_service._with_note("A.", "") == "A."
    assert db_query_service._with_note("A.", "B.") == "A. B."


def test_only_the_databases_own_refusals_trigger_the_web_fallback():
    assert chat_routes._is_database_refusal("I couldn't answer that from the database.")
    assert chat_routes._is_database_refusal("I can't answer that reliably from the connected data - nothing about policies.")
    assert not chat_routes._is_database_refusal("You received 28 leads on 9 October 2026.")
    assert not chat_routes._is_database_refusal("I don't have enough recorded data to answer that reliably.")


def _collect(stream):
    async def run():
        return [event async for event in stream]
    return asyncio.run(run())


def test_web_fallback_keeps_a_real_database_answer_and_replaces_a_refusal(monkeypatch):
    async def answer(text, sources):
        yield {"type": "chunk", "text": text}
        yield {"type": "done", "sources": sources}

    async def web(question, language, context, web_search):
        assert web_search is True
        yield {"type": "chunk", "text": "From the web."}
        yield {"type": "done", "sources": [{"type": "web"}]}

    monkeypatch.setattr(chat_routes.chat_service, "answer_general_knowledge", web)

    kept = _collect(chat_routes._database_then_web(answer("28 leads.", [{"type": "database"}]), "q", None, ""))
    assert [e.get("text") for e in kept if e["type"] == "chunk"] == ["28 leads."]
    assert kept[-1]["sources"] == [{"type": "database"}]

    swapped = _collect(chat_routes._database_then_web(answer("I couldn't answer that from the database.", []), "q", None, ""))
    texts = "".join(e.get("text", "") for e in swapped if e["type"] == "chunk")
    assert texts.startswith("Your database has nothing on that") and texts.endswith("From the web.")
    assert swapped[-1]["sources"] == [{"type": "web"}]


def test_database_errors_are_recognised_with_psycopg3_sqlstate():
    """psycopg 3 exposes the SQLSTATE as .sqlstate (psycopg2 used .pgcode) - both must be read, or no database
    error is ever recognised and the corrective retry for rejected SQL never runs."""
    from services import db_client

    class Wrapped(Exception):
        def __init__(self, orig):
            self.orig = orig

    class P3:  # psycopg 3 style
        def __init__(self, code):
            self.sqlstate = code

    class P2:  # psycopg2 style
        def __init__(self, code):
            self.pgcode = code

    assert db_client._is_sql_error_class(Wrapped(P3("42803")))      # grouping_error: retry-worthy
    assert db_client._is_sql_error_class(Wrapped(P2("42703")))      # undefined_column
    assert not db_client._is_sql_error_class(Wrapped(P3("08006")))  # connection failure: not retry-worthy
    assert db_client._is_statement_timeout(Wrapped(P3("57014")))
    assert not db_client._is_statement_timeout(Wrapped(P3("42803")))
    assert not db_client._is_sql_error_class(Wrapped(object()))
