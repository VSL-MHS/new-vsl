/* ==========================================================================
   INSIDE THE VSL ADMIN APP

   Ad Farmer renders inside a Shadow DOM root (see ../ShadowHost.jsx) so its
   20,000-line stylesheet and the admin app's never meet. The few places that
   reached for the page itself — portals onto <body>, a class on <body>, a
   document-wide querySelector, click-away tests against e.target — ask here
   instead, so they land inside that root. Outside the admin app (nothing
   registered) every helper falls back to the plain document behaviour.
   ========================================================================== */

let current = { host: null, root: null, mount: null };

export function setShadow(next) {
  current = next || { host: null, root: null, mount: null };
}

// Where a portal goes: inside the shadow root, so the app's styles apply to it.
export const portalTarget = () => current.mount || document.body;

// The element standing in for <body>/<html> (classes such as dock-hidden).
export const shadowHost = () => current.host || document.body;

// querySelector that looks inside the shadow root.
export const shadowQuery = (selector) => (current.root || document).querySelector(selector);
