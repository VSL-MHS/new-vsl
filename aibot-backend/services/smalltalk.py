"""
Greetings, thanks and "what can you do" - answered at once, in a friendly way, with no database query and no
Gemini call, so they are instant and cannot be wrong.

Before this, "hi" or "thanks" fell through to the database-only refusal ("I can only answer questions about your own
data ... I don't answer general or outside questions"), which read like a locked door rather than an assistant.

Only a message that is, as a whole, one of these short phrases counts. Anything with a real question in it
("hello, how many leads today?") is left to the normal path.
"""

import re

_WORDS_ONLY = re.compile(r"[^a-z\s]")
_SPACES = re.compile(r"\s+")

_HELP_EXAMPLES = (
    "Try things like:\n"
    "- “How many leads did we get on 9 October?”\n"
    "- “Which setter got the most leads this month?”\n"
    "- “Total payments by funnel”\n"
    "- “Which ad has the highest spend?”"
)

GREETING_REPLY = (
    "Hello! I'm the AI Assistant for this admin app. I answer from your live data - leads, payments, appointments, "
    "conversions, setters, health coaches and Meta ads.\n\n" + _HELP_EXAMPLES
)
THANKS_REPLY = "You're welcome! Ask me anything else about your data whenever you like."
ACK_REPLY = "Alright! What would you like to look at next?"
BYE_REPLY = "Goodbye! Come back any time you need a number."
HOW_ARE_YOU_REPLY = "I'm doing well, thank you! What would you like to look at - leads, payments, appointments or ads?"
WHO_REPLY = (
    "I'm the AI Assistant built into this admin app. I read your live database (read-only, so I can never change "
    "anything) and answer questions about leads, payments, appointments, conversions, setters, health coaches and "
    "Meta ads."
)
HELP_REPLY = (
    "Here is what I can do:\n"
    "- **Answer from your live data** - counts, totals, rankings and breakdowns by date, funnel, setter, coach or ad.\n"
    "- **Follow up on what we just said** - \"and yesterday?\", \"break it down by funnel\", \"show their names\".\n"
    "- **Search the web** - switch on the globe (Web search) for questions outside your data.\n"
    "- **Read a PDF or an image** you attach, and **talk by voice**.\n\n" + _HELP_EXAMPLES
)

_GREETING = re.compile(
    r"^(hi+|hii+|hello+|hey+|heyy+|hai|helo|yo|hola|namaste|vanakkam|good (morning|afternoon|evening|night)|gm)"
    r"( (there|assistant|bot|team|everyone|sir|madam|buddy))?$"
)
_THANKS = re.compile(
    r"^((ok(ay)?|great|nice|cool|perfect|awesome|good) )?(thanks|thank you|thank u|thx|ty|thanks a lot|thank you so much|many thanks|nandri)"
    r"( (a lot|so much|bro|buddy|assistant|bot))?$"
)
# (not "yes" / "sure": those may be the answer to a clarifying question the assistant just asked)
_ACK = re.compile(r"^(ok|okay|k|kk|alright|all right|cool|great|nice|got it|understood|perfect|awesome)$")
_BYE = re.compile(r"^(bye|goodbye|good bye|see you|see ya|take care|cya|bye bye)( (later|soon|bro|buddy))?$")
_HOW_ARE_YOU = re.compile(r"^(hi |hello |hey )?(how are you|how are you doing|how r u|how are u|how do you do|whats up|what s up|sup)$")
_WHO = re.compile(
    r"^(who are you|who r u|who is this|what are you|what is your name|whats your name|what s your name|"
    r"tell me about yourself|introduce yourself|are you a bot|are you ai|are you a robot)$"
)
_HELP = re.compile(
    r"^(help|help me|can you help( me)?|how can you help( me)?|what can you do|what do you do|what can i ask( you)?|"
    r"how do i use you|how to use you|how does this work|what are your features|what are your capabilities|"
    r"show me what you can do|what can i ask)$"
)

_RULES = (
    (_GREETING, GREETING_REPLY),
    (_THANKS, THANKS_REPLY),
    (_HOW_ARE_YOU, HOW_ARE_YOU_REPLY),
    (_WHO, WHO_REPLY),
    (_HELP, HELP_REPLY),
    (_BYE, BYE_REPLY),
    (_ACK, ACK_REPLY),
)


def _normalise(text):
    cleaned = _WORDS_ONLY.sub(" ", str(text or "").lower().replace("'", " ").replace("’", " "))
    return _SPACES.sub(" ", cleaned).strip()


def reply_for(question):
    """The fixed reply for a greeting / thanks / who-are-you / help message, or None for anything else."""

    text = _normalise(question)
    if not text or len(text.split()) > 8:
        return None
    for pattern, reply in _RULES:
        if pattern.match(text):
            return reply
    return None
