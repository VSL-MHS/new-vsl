/* -------------------------------------------------------------------------
   WHERE A HOVER CARD LANDS

   The score badge's card is FIXED rather than absolutely positioned, and
   that is not a preference. Every table the badge sits in scrolls —
   `.ledger.scroll-x`, the metric grid inside its twenty-row box — and a
   scroll container clips whatever is absolutely positioned inside it. The
   card was drawn correctly and then cut off at the top of the table on
   every row near the top of it.

   Fixed puts it outside all of those, at the cost of having to write the
   coordinates by hand. Three things to get right: above the badge where
   there is room, below it where there is not, and never hanging off either
   edge of the window.

   It lives here rather than in score.jsx because it is geometry rather than
   markup, and because a .jsx file cannot be imported by a test.
   ------------------------------------------------------------------------- */

// Clear of the badge, and of the window's own edges.
export const CARD_GAP = 8;
export const CARD_EDGE = 8;

export function placeCard(badge, card, win = typeof window === "undefined" ? { innerWidth: 1024 } : window) {
  if (!badge || !card) return;
  const b = badge.getBoundingClientRect();
  // Falling back to the stylesheet's own size, for the first hover before
  // the card has ever been laid out.
  const h = card.offsetHeight || 220;
  const w = card.offsetWidth || 244;

  const above = b.top - CARD_GAP - h >= 4;
  card.style.top = `${above ? b.top - CARD_GAP - h : b.bottom + CARD_GAP}px`;

  /* CENTRED ON THE BADGE, AND NOT JAMMED INTO A CORNER.

     Clamping a centred card to the window's edge is correct and reads
     badly: the score column is the last column of every table it is in, so
     the card always arrived flush against the right-hand edge of the
     screen, as far from the row it belongs to as it could be.

     So where a centred card would not fit, it is hung off the LEFT of the
     badge instead — beside the row, pointing at it. The clamp is still
     there underneath, because a window narrower than the card has no good
     answer and an edge is better than off-screen. */
  const centred = b.left + b.width / 2 - w / 2;
  const room = win.innerWidth - CARD_EDGE;
  const beside = b.left - CARD_GAP - w;
  const want = centred + w <= room ? centred : beside >= CARD_EDGE ? beside : centred;
  card.style.left = `${Math.max(CARD_EDGE, Math.min(want, room - w))}px`;
}
