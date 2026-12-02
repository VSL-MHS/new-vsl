/* ==========================================================================
   AN ASYNC ROUTE THAT REJECTS MUST NOT TAKE THE SERVER WITH IT

   Express 4 does not catch a promise returned by a route handler. A handler
   that throws synchronously reaches the error handler at the foot of
   index.js; one that rejects becomes an unhandled rejection, and Node exits
   on those. So the whole service dies of an error one request should have
   absorbed.

   It happened on an ordinary Sunday:

     Error: timeout exceeded when trying to connect
         at async Object.read (server/storage.js:150)
         at async server/index.js:502        <- GET /api/spend

   Supabase was slow handing out a pooled connection. The read timed out,
   the promise rejected, the process exited. On Render that is a restart,
   and on the free tier a restart is a cold start with the dashboard dark
   for the better part of a minute — over a blip the next request would
   have survived.

   Seven of the eighteen routes had no try of their own, and the nineteenth
   to be written would not have had one either. So the rejection is ROUTED
   rather than the routes PATCHED: every handler registered after this runs
   inside a promise whose rejection is handed to next(), which is what the
   error handler at the foot of index.js has always been waiting for.

   Four-argument middleware is Express's own error-handler signature and is
   passed through untouched — wrapping it would change its arity and Express
   would stop recognising it as one.

   `app.get` is also Express's settings reader — app.get("env") — so a call
   with a single string argument has no handler to wrap and comes back
   unchanged, which falls out of the mapping rather than needing a case.
   ========================================================================== */

const METHODS = ["get", "post", "put", "patch", "delete", "all", "use"];

export function guardAsyncRoutes(app) {
  for (const method of METHODS) {
    const register = app[method].bind(app);
    app[method] = (...args) => register(...args.map(guardOne));
  }
  return app;
}

function guardOne(arg) {
  // Not a handler at all: a path, an options object, an array of paths.
  if (typeof arg !== "function") return arg;
  // (err, req, res, next) — Express's error handler. Its arity IS its meaning.
  if (arg.length >= 4) return arg;
  return function guarded(req, res, next) {
    try {
      return Promise.resolve(arg(req, res, next)).catch(next);
    } catch (err) {
      // A handler that threw before returning a promise at all.
      return next(err);
    }
  };
}
