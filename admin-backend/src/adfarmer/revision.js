/* ==========================================================================
   WHO MAY OVERWRITE THE REGISTER

   Its own file so it can be tested without standing the server up, the way
   guard.js is. Both questions are asked of the document already held and
   the document arriving, and neither needs anything else.
   ========================================================================== */
/* TWO TABS ARE TWO PEOPLE WRITING THE SAME PAGE.

   The register is saved whole — every edit sends the entire document and
   this used to write it over whatever was there, with no question asked.
   So a tab loaded in the morning and left open all day holds a register
   with a morning's worth of ads in it, and one stray toggle at six
   o'clock posts that morning back over the evening. Everything built in
   between is gone, silently, and the only sign is a number that still
   looks free.

   That is how AD011 and AD022 were lost: built here, named correctly,
   created in Meta, and absent from the register an hour later.

   Each saved copy now carries the number of the edit it is, and a write
   must say which edit it was built on. One that was built on an older
   one is refused and told to reload. It costs the stale tab its last
   change, which is a far smaller thing than what it was costing before.

   A write carrying no number at all is a tab running a bundle from before
   this existed — refused for the same reason, once the document has a
   number to be behind. */
export function staleWrite(held, body) {
  const here = Number.isInteger(held?.rev) ? held.rev : 0;
  if (!here) return null;
  const sent = body?.rev;
  if (!Number.isInteger(sent)) {
    return "This tab is running an older version of Animus than the register was last saved with. Reload the page and make the change again — nothing was overwritten.";
  }
  if (sent === here) return null;
  /* Ahead rather than behind means the held copy is not the one this tab was
     reading — a restore from a snapshot, or a funnel's document swapped
     underneath. Refused all the same, and not described as being behind. */
  const behind = here - sent;
  const how = behind > 0 ? `${behind === 1 ? "one edit" : `${behind} edits`} behind` : "out of step with";
  return `This tab is ${how} the register — it was saved somewhere else since this page loaded, most likely another tab. Reload the page and make the change again; nothing here was overwritten.`;
}

/* The same question the leads sheet is asked, of the document that cannot
   be re-imported from anywhere. Half is the line there and the line here:
   the register loses ads one at a time when somebody deletes one, never in
   handfuls, so a write that halves it is a write that has lost its place. */
export function wouldGutRegister(held, next) {
  const was = (held?.ads || []).length;
  if (!was) return null;
  const coming = (next?.ads || []).length;
  if (coming >= was * 0.5) return null;
  return coming
    ? `${coming} ads came back where ${was} are already here — less than half. The ${was} were kept.`
    : `A register with no ads in it arrived where ${was} are already here. The ${was} were kept.`;
}
