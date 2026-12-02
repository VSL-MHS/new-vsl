/* ==========================================================================
   THE QUESTION BEFORE THIS ONE

   Every question was read as though it were the first one ever asked. "Best
   ads by CTR last 14 days" was answered exactly right; "and last week?" —
   which is the next thing anybody types — was a question about nothing,
   because the engine had no idea what the "and" was continuing. To change
   one word you retyped the sentence. That is not a conversation, it is a
   search box with a chat's manners.

   A FOLLOW-UP IS CARRIED BY WHAT IT LEAVES OUT

   "And last week?" names a period and nothing else, and what it means by
   saying nothing else is that every other dial stays where it was. So the
   rule is: where this question is silent and the last one spoke, the last
   one still holds.

   ONLY FOR A QUESTION THAT COULD NOT HAVE STOOD ALONE

   This is the whole risk of the idea. A complete question that happens not
   to name a period is asking about the default period, not about last
   time's — inherit into it and the engine quietly answers something the
   reader did not ask, with a headline that looks exactly like an answer to
   what they did. So a follow-up has to announce itself: either it opens on
   a connective, or it has no question frame in it at all. "Which ads are in
   the red" asks for itself. "The worst ones" cannot.

   AND IT SAYS WHAT IT CARRIED

   Anything inherited is listed on the receipt under the answer, marked as
   carried rather than read. A silent inheritance is a wrong answer waiting
   for the one time the reader meant to start again.
   ========================================================================== */

const lower = (s) => String(s || "").toLowerCase();

/* Words that only make sense after something else. */
const OPENER =
  /^(?:and|also|ok(?:ay)?|so|then|now|but|plus|what about|how about|whatabout|same|what if|and what about|and how about)\b/;

/* A question frame. Anything carrying one of these is asking on its own
   account, whatever it leaves out. */
const FRAME = /\b(which|what|who|how|show|list|find|why|are|is|was|were|give|tell|do|does|did|can|compare|vs|versus)\b/;

/* Pointing back at whatever was last talked about. */
const PRONOUN = /\b(it|its|it'?s|them|they|their|that one|those|these|the same)\b/;

export const DIALS = ["measure", "level", "entity", "status", "stage", "window", "magnitude"];

const dialsIn = (said) => DIALS.filter((d) => said[d]).length;

/* Whether this question is a continuation or a fresh start. */
export function isFollowUp(text, said, last) {
  if (!last) return false;
  const t = lower(text).trim();
  if (!t) return false;
  if (OPENER.test(t)) return true;

  /* A pronoun outranks the frame, because a pronoun IS the continuation.
     "How much did it spend?" is a proper question by every other test —
     it opens on no connective and carries three frame words — and it is
     still meaningless on its own. Read as a fresh start it came back with
     what the whole account spent, under a headline that looked exactly
     like an answer about the ad just named. */
  if (PRONOUN.test(t)) return true;
  if (FRAME.test(t)) return false;

  /* A question that says both WHAT to rank and WHICH END of it wants no
     help. "Best ads by CTR" carries no frame word and is nobody’s
     fragment; "the worst ones" is the same direction with the subject
     left out, and the subject is exactly what it is asking to inherit. */
  if (said.level && said.magnitude) return false;

  /* No frame and nothing recognised either is not a follow-up, it is
     gibberish — and gibberish inheriting five dials answers gibberish
     confidently, which is worse than not answering it. */
  return dialsIn(said) >= 1;
}

/* What the last question still says about this one.

   Each dial carries only where this question is silent about it, and the
   period carries only if the last question actually named one — an assumed
   default is not something the reader chose, so passing it on dresses a
   default up as an intention. */
export function carry(said, last, text) {
  const t = lower(text);
  const out = { carried: [] };
  const take = (key, value, name) => {
    out[key] = value;
    out.carried.push(name);
  };

  if (!said.measure && last.measure) take("measure", last.measure, "metric");
  if (!said.level && !said.entity && last.level) take("level", last.level, "level");
  if (!said.window && last.window && !last.window.assumed) take("window", last.window, "period");
  if (!said.status && last.status) take("status", last.status, "status");
  if (!said.stage && last.stage) take("stage", last.stage, "stage");

  /* THE AD STAYS UNTIL THE QUESTION CHANGES THE SUBJECT.

     "And last week?" in the middle of a conversation about AD056 changes
     the period and nothing else, so it is still about AD056 — dropping it
     there answered for the whole account without saying it had stopped
     talking about the ad. A metric or a period is a different question
     about the same thing. A level, a direction or a status filter is a
     different thing: "the worst ones" and "what about the paused ones?"
     are about a population, whatever was named before them.

     And a pronoun brings it back regardless, because that is what a
     pronoun is for. */
  const changesSubject = said.level || said.magnitude || said.status || said.stage;
  if (!said.entity && last.entities?.length && (PRONOUN.test(t) || !changesSubject)) {
    take("entities", last.entities, last.entities.map((e) => e.code).join(" · "));
  }

  /* Intent carries only into a question that produced none of its own —
     "and last week?" is still a ranking. Where this question has an intent
     it keeps it, which is how "what about the worst?" turns the list round
     instead of repeating it. */
  if (last.intent && last.intent !== "help") out.intent = last.intent;
  if (!said.magnitude && last.worst != null) out.worst = last.worst;

  return out;
}
