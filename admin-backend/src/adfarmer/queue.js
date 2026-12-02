/* ==========================================================================
   ONE JOB AT A TIME, PER KEY

   Written for the Meta pull, which has two ways in — the browser's own sync
   and the scheduler's — and until this existed neither knew the other did.
   Both fire every fifteen minutes, so they line up: two full pulls of the
   same ad account at once, on an instance with half a gigabyte to its name,
   and the one that loses is a 502 from the proxy in front of it. Then both
   write the same document, and the slower one writes a window it read before
   the faster one had finished.

   The key is the account. Two funnels are two accounts and must not hold
   each other up.
   ========================================================================== */

export function createQueue() {
  const running = new Map();

  return {
    /* join: a job already running IS the job this caller wanted, so it waits
       for that one and is handed the same result.

       queue: a DIFFERENT question about the same key — a full re-read of the
       whole history rather than the usual fortnight — so it runs after,
       rather than being handed an answer to a question it did not ask. */
    run(key, fn, { join = true } = {}) {
      const before = running.get(key);
      if (before && join) return before;

      // A failure ahead of us in the queue is not ours to rethrow.
      const job = (before ? before.catch(() => {}).then(fn) : Promise.resolve().then(fn)).finally(() => {
        // Only if nobody has queued behind us, or we would free their slot.
        if (running.get(key) === job) running.delete(key);
      });
      running.set(key, job);
      return job;
    },

    // What is in flight, for a health line or a test.
    get size() {
      return running.size;
    },
  };
}
