/* ==========================================================================
   AD FARMER'S BOX INSIDE THE ADMIN PAGE

   Ad Farmer's stylesheet (~20,000 lines) uses short, generic class names
   (.nav, .btn, .panel …) that would collide with the admin app's own ~11,000
   lines if both shared one document. A Shadow DOM root keeps them apart in
   both directions, with no iframe: its CSS cannot leak out and the admin's
   cannot leak in.

   The stylesheet is injected verbatim apart from a few mechanical rewrites
   for page-level selectors that mean nothing inside a shadow tree:
     :root[data-theme="dark"] → :host([data-theme="dark"])   (dark tokens)
     :root                    → :host                         (light tokens)
     body.dock-hidden         → :host(.dock-hidden)            (see ui/dock.jsx)
   and the <body>/<html> reset is restated against :host below.

   The root is registered with lib/shadow.js so the few things that used to
   reach for the page itself (portals, the dock's class, a header lookup)
   land in here instead.
   ========================================================================== */

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import rawCss from "./styles.css?raw";
import adminSkinCss from "./admin-skin.css?raw";
// VSL ERP look on top of the skin — drop this import (and its use below) for the previous look.
import vslAfThemeCss from "./vsl-af-theme.css?raw";
// Old-copy enhancements per Marketing tab, rebuilt in the VSL look (2026-11-16) —
// one file per tab, loaded after the theme so they can lean on its tokens.
import vslAfResultsCss from "./vsl-af-results.css?raw";
import vslAfDashboardCss from "./vsl-af-dashboard.css?raw";
import vslAfAbtestCss from "./vsl-af-abtest.css?raw";
import vslAfPlaybookCss from "./vsl-af-playbook.css?raw";
import { setShadow } from "./lib/shadow.js";
import { enableSearchClear } from "../searchClear.js";

const SCOPED_CSS = rawCss
  .replaceAll(':root[data-theme="dark"]', ':host([data-theme="dark"])')
  .replaceAll(":root", ":host")
  .replaceAll("body.dock-hidden", ":host(.dock-hidden)");

// What styles.css puts on <html>/<body>, restated for the host element.
const HOST_RESET = `
:host { all: initial; display: block; min-height: 100%; background: var(--ground); color: var(--ink);
  font-family: var(--sans); font-size: 14px; line-height: 1.45; -webkit-font-smoothing: antialiased;
  font-variant-numeric: tabular-nums; color-scheme: light; }
:host([data-theme="dark"]) { color-scheme: dark; }
:host * { box-sizing: border-box; }
.adfarmer-native-body { min-height: 100%; }
`;

/**
 * @param {{ theme?: 'light'|'dark', children: React.ReactNode }} props
 *   `theme` goes on the host as data-theme, which the rewritten
 *   :host([data-theme="dark"]) rules read — the admin app's own switch.
 */
/* TABLES THAT ARE WIDER THAN THEIR BOX.

   A table normally flows with the page, its title row pinned under the top bar while the page scrolls
   (see "TABLES FLOW WITH THE PAGE" in admin-skin.css). A table with more columns than the width allows has to
   scroll sideways, and a box that scrolls sideways cannot also pin its title row to the page - so such a table is
   marked is-wide and keeps its own box (title row pinned inside it) until the screen is wide enough again. */
function watchWideTables(root) {
  const watched = new WeakSet();
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver((entries) => entries.forEach((e) => mark(e.target.closest(".ledger") || e.target))) : null;
  let queued = false;
  function mark(box) {
    if (!box || !box.classList || !box.classList.contains("ledger")) return;
    // Card and stacked tables (phones) reflow to the width they have and never scroll sideways; a few pixels over
    // is rounding, not a wide table.
    // Only at phone width: above it these are ordinary tables (the Creative list has 14 columns) and a table wider than its
    // box has to scroll inside it, or its columns spill out past the card's edge.
    const reflows = window.matchMedia("(max-width: 640px)").matches && Boolean(box.querySelector(":scope > table.sheet--cards, :scope > table.sheet--stack"));
    const wide = !reflows && box.scrollWidth > box.clientWidth + 6;
    if (wide !== box.classList.contains("is-wide")) box.classList.toggle("is-wide", wide);
    // The band row above the column titles (Ads Data) is as tall as it is; the titles pin right under it.
    const band = box.querySelector("thead tr.sheet__span");
    if (band) box.style.setProperty("--span-h", `${Math.round(band.getBoundingClientRect().height)}px`);
  }
  function scan() {
    queued = false;
    root.querySelectorAll(".ledger").forEach((box) => {
      if (!watched.has(box)) {
        watched.add(box);
        ro && ro.observe(box);
        const table = box.querySelector(":scope > table");
        if (table && ro) ro.observe(table);
      }
      mark(box);
    });
  }
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(scan);
  };
  const mo = new MutationObserver(queue);
  mo.observe(root, { childList: true, subtree: true });
  window.addEventListener("resize", queue);
  queue();
  return () => {
    mo.disconnect();
    ro && ro.disconnect();
    window.removeEventListener("resize", queue);
  };
}

export default function ShadowHost({ theme = "light", children }) {
  const hostRef = useRef(null);
  const [mountNode, setMountNode] = useState(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const root = host.shadowRoot || host.attachShadow({ mode: "open" });
    if (!root.querySelector("style[data-adfarmer]")) {
      const style = document.createElement("style");
      style.setAttribute("data-adfarmer", "");
      // Ad Farmer's own stylesheet, then the admin skin on top (admin-skin.css).
      style.textContent = HOST_RESET + SCOPED_CSS + "\n" + adminSkinCss + "\n" + vslAfThemeCss
        + "\n" + vslAfResultsCss + "\n" + vslAfDashboardCss + "\n" + vslAfAbtestCss + "\n" + vslAfPlaybookCss;
      root.appendChild(style);
    }
    let body = root.querySelector(".adfarmer-native-body");
    if (!body) {
      body = document.createElement("div");
      body.className = "adfarmer-native-body";
      root.appendChild(body);
    }
    setShadow({ host, root, mount: body });
    setMountNode(body);
    // The same clear (✕) button on every search box inside Ad Farmer.
    const stopClear = enableSearchClear(root);
    const stopWide = watchWideTables(root);
    return () => {
      stopClear();
      stopWide();
      setShadow(null);
    };
  }, []);

  useEffect(() => {
    if (!hostRef.current) return;
    if (theme === "dark") hostRef.current.setAttribute("data-theme", "dark");
    else hostRef.current.removeAttribute("data-theme"); // light = no mark, as in the standalone app
  }, [theme]);

  return <div ref={hostRef} className="adf-host">{mountNode && createPortal(children, mountNode)}</div>;
}
