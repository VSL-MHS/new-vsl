import React from "react";

/**
 * PerformanceFunnel — 3D stacked-bowl funnel with hanging label tags.
 *
 * SINGLE FILE. No CSS import, no icon font, no dependency but React.
 * Drop it anywhere and use it.
 *
 * ── GEOMETRY CONTRACT ────────────────────────────────────────────────────────
 * The seamless stack depends on two invariants. Break either and you get a
 * white gap or an overlap between tiers:
 *   1. A tier's bottom rx  ==  the next tier's rim rx.
 *   2. A tier's bottom edge (arc y + ry)  ==  the next tier's rim top (cy - ry).
 * Verified in-browser: rx taper 130 → 112 → 94 → 78 → 64 (base 50);
 * joins land flush at y = 85, 149, 205, 253.
 *
 * TIER_CENTRES are the % positions of each tier's rim within the 308-unit
 * viewBox — they place the icon and its label row. ROPE_START is how far left
 * of the label column each rope begins (negative = over the graphic) so every
 * rope reaches its own tier's edge. Changing the tier count means updating
 * TIERS, TIER_CENTRES, ROPE_START *and* the five SVG paths together.
 *
 * USAGE
 *   import PerformanceFunnel, { FunnelIcons } from "./PerformanceFunnel";
 *
 *   <PerformanceFunnel steps={[
 *     { name: "Spent",          value: "₹10,14,057",  icon: FunnelIcons.rupee  },
 *     { name: "Impressions",    value: "1,12,53,389", icon: FunnelIcons.image  },
 *     { name: "Clicks",         value: "1,90,815",    icon: FunnelIcons.filter },
 *     { name: "Leads",          value: "4,562",       icon: FunnelIcons.bars   },
 *     { name: "L1 Conversions", value: "0",           icon: FunnelIcons.check  },
 *   ]} />
 */

/* ─────────────────────────── styles (injected once) ─────────────────────── */

const STYLE_ID = "performance-funnel-styles";

const CSS = `
.performance-funnel {
  display: flex;
  align-items: center;
  gap: 0;
  padding: 8px 0;
  min-height: 240px;
}

.funnel-graphic-wrap {
  position: relative;
  width: 340px;
  max-width: 62%;
  flex-shrink: 0;
  filter: drop-shadow(0 5px 12px rgba(76, 29, 149, 0.25));
}

.funnel-graphic-svg { display: block; width: 100%; height: auto; }

/* Flex + line-height:1 shrink the box to the glyph itself, so the -50%
   translate centres the ICON rather than an inherited line box. */
.funnel-graphic-icon {
  position: absolute;
  left: 50%;
  transform: translate(-50%, -50%);
  display: flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
  color: #ffffff;
  opacity: 0.95;
  pointer-events: none;
  filter: drop-shadow(0 1px 3px rgba(0, 0, 0, 0.35));
}

/* Desktop shows the icon; the name-on-bowl is a mobile-only swap (below). */
.funnel-graphic-name { display: none; }

.funnel-label-stack {
  position: relative;
  flex: 1;
  align-self: stretch;
  min-height: 220px;
  min-width: 0;
}

.funnel-label-block {
  position: absolute;
  left: 0;
  right: 0;
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  min-width: 0;
}

/* Rope starts at its own tier's edge and sags into the tag's punch hole, so
   each tag reads as hanging off its segment. z-index lifts it over the tag. */
.funnel-rope {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  height: 40px;
  overflow: visible;
  pointer-events: none;
  z-index: 2;
}
.funnel-rope path {
  fill: none;
  stroke: #b3a3e0;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-dasharray: 4 3;
}
.funnel-rope circle { fill: #b3a3e0; }

.funnel-tag {
  position: relative;
  margin-left: 14px;
  margin-right: 4px;
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 5px 10px 5px 22px;
  background: linear-gradient(180deg, #ffffff 0%, #f7f5fd 100%);
  border: 1px solid #e6e1f5;
  border-radius: 8px;
  box-shadow: 0 1px 3px rgba(76, 29, 149, 0.10);
  /* Without this, the name/value's white-space:nowrap lets the tag's content
     overflow past its own (shrunk-to-fit) box instead of wrapping or
     clipping — the tag was spilling out past the card's rounded edge. */
  overflow: hidden;
}

/* Inset shadow makes the hole read as pierced through the card. */
.funnel-tag-hole {
  position: absolute;
  left: 7px;
  top: 50%;
  transform: translateY(-50%);
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #ece8f8;
  box-shadow: inset 0 1px 2px rgba(46, 16, 101, 0.40);
}

.funnel-label-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 0.78rem;
  font-weight: 600;
  color: #475569;
  line-height: 1.2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* margin-left:auto aligns every value to the tag's right edge. */
.funnel-label-value {
  font-size: 0.92rem;
  flex: 0 0 auto;
  font-weight: 800;
  color: #1e293b;
  line-height: 1.2;
  white-space: nowrap;
  margin-left: auto;
}

/* Flowing droplets cascading from each bowl into the next. Each drop starts at
   a bowl's bottom (cy) and falls --dy units into the next bowl's cavity, looping;
   staggered top→bottom so the whole funnel reads as continuously flowing. */
.funnel-drop {
  fill: var(--dot, #ffffff);
  opacity: 0;
  animation: funnelDrop 6s linear infinite;
  filter: drop-shadow(0 0 3px var(--dot, rgba(255, 255, 255, 0.9)));
}
@keyframes funnelDrop {
  0%   { transform: translateY(0);              opacity: 0; }
  12%  { opacity: 1; }
  82%  { opacity: 1; }
  100% { transform: translateY(var(--dy, 26px)); opacity: 0; }
}
@media (prefers-reduced-motion: reduce) { .funnel-drop { animation: none; opacity: 0; } }

@media (max-width: 520px) {
  .performance-funnel { flex-direction: column; align-items: stretch; }
  .funnel-graphic-wrap { width: 100%; max-width: 340px; margin: 0 auto; }
  .funnel-label-stack { position: static; min-height: 0; margin-top: 12px; }
  .funnel-label-block { position: static; transform: none; margin-bottom: 8px; }
  .funnel-rope { display: none; }
  .funnel-tag { margin-left: 0; padding-left: 10px; }
  .funnel-tag-hole { display: none; }
}

/* Mobile: put the step NAME on the bowl instead of the icon, so the funnel is
   self-labelled on a phone. Small white text, wraps to fit each bowl's width. */
@media (max-width: 760px) {
  .funnel-graphic-icon .funnel-graphic-sym { display: none; }
  .funnel-graphic-name {
    display: block; max-width: 92px; color: #fff;
    font-size: 0.6rem; font-weight: 800; line-height: 1.05; letter-spacing: .01em;
    text-align: center; white-space: normal; word-break: normal;
    text-shadow: 0 1px 3px rgba(0, 0, 0, 0.5);
  }
}
`;

// Runs once per bundle. Guarded by an id lookup rather than a module flag so
// hot-reload or a second copy of the module can't inject duplicate styles.
if (typeof document !== "undefined") {
  let tag = document.getElementById(STYLE_ID);
  if (!tag) { tag = document.createElement("style"); tag.id = STYLE_ID; document.head.appendChild(tag); }
  // Update-on-exists so hot-reloaded style changes apply without a full refresh.
  if (tag.textContent !== CSS) tag.textContent = CSS;
}

/* ──────────────────────────────── geometry ──────────────────────────────── */

const TIER_CENTRES = ["21.4%", "42.9%", "61.7%", "77.9%", "92%"];
const ROPE_START = [-33, -53, -73, -90, -105];
const HOLE_X = 26; // centre of the tag's punch hole, px from the column's left edge
// Where each rope starts, as a share of the funnel's width (measured from the funnel's left edge): the fixed
// ROPE_START pixels above were drawn for a ~340px funnel. Below NARROW the ropes use these shares instead,
// so a small funnel (a phone) still gets each rope starting at its own bowl's edge.
const ROPE_SHARE = [0.903, 0.844, 0.785, 0.735, 0.69];
const NARROW = 240;

/* Each bowl's dark CAVITY ellipse (rim opening). Droplets are clipped to these
   so the flow shows INSIDE the hollow — dripping in from the top edge and sinking
   out of sight — never in front of the bowl face. Staggered top → bottom. */
// `color` = that funnel tier's shade, so the dots take the colour of the bowl
// they flow inside (magenta at the top → indigo at the bottom).
const FLOW_CAVITIES = [
  { id: 1, cy: 30, rx: 110, ry: 13, delay: 0.0, color: "#f3a6e6" },
  { id: 2, cy: 100, rx: 95, ry: 12, delay: 0.8, color: "#e084d6" },
  { id: 3, cy: 162, rx: 79, ry: 10, delay: 1.6, color: "#c3aef7" },
  { id: 4, cy: 216, rx: 66, ry: 8, delay: 2.4, color: "#9a97f2" },
  { id: 5, cy: 262, rx: 54, ry: 7, delay: 3.2, color: "#7d88ec" },
];
// Same geometry, formal-theme droplet colours — graphite fading to the one
// ultramarine accent, matching TIERS_FORMAL above.
const FLOW_CAVITIES_FORMAL = FLOW_CAVITIES.map((c, i) => ({
  ...c, color: ["#8b9b9f", "#7a8b90", "#647178", "#7d8fe0", "#7d8fe0"][i],
}));
// Reads the app-wide theme (see Admin.jsx's useAdmTheme) so the SVG gradient
// fills above — inline React attributes, unreachable by CSS — can swap
// palettes. Listens for the same same-tab 'adm-theme-set' event the theme
// switch dispatches, plus reads the attribute directly on mount.
function useFormalTheme() {
  const [formal, setFormal] = React.useState(() =>
    typeof document !== "undefined" && document.documentElement.getAttribute("data-theme") === "formal");
  React.useEffect(() => {
    const onSet = (e) => setFormal(e.detail === "formal");
    window.addEventListener("adm-theme-set", onSet);
    return () => window.removeEventListener("adm-theme-set", onSet);
  }, []);
  return formal;
}
// Multiple dots per bowl, SCATTERED across the opening. Fixed fractions (of rx)
// + varied delays spread across the (long, slow) cycle so several drift at once
// at different spots — deterministic (stable across renders, not per-frame random).
const DOT_XF = [-0.62, -0.4, -0.18, 0.02, 0.22, 0.44, 0.64, -0.28, 0.34];
const DOT_DELAY = [0.0, 1.9, 0.9, 2.9, 0.5, 1.6, 2.5, 3.3, 1.2]; // spread over ~3.5s
const DOT_DUR = [3.6, 4.2, 3.4, 4.4, 3.8, 3.2, 4.0, 4.3, 3.5];   // slow, a touch quicker

/* Per tier: body gradient (left shadow → highlight → right shadow), light
   outer rim, dark inner cavity. Magenta at the top cooling to indigo. */
const TIERS = [
  { id: "1", body: ["#a32d90", "#d94fc4", "#9e2a8b"], rim: "#e08ad4", cavity: "#a32d90" },
  { id: "2", body: ["#8b2a83", "#bd3fb0", "#86277e"], rim: "#cc74c2", cavity: "#8e2a85" },
  { id: "3", body: ["#7357c2", "#a184e8", "#6e52bb"], rim: "#b9a3f0", cavity: "#34276b" },
  { id: "4", body: ["#4340bb", "#6a66e2", "#3f3cb4"], rim: "#8b88ea", cavity: "#2b2870" },
  { id: "5", body: ["#2b3596", "#4a55cc", "#283291"], rim: "#6f7ae0", cavity: "#232a66" },
];
/* Formal theme (AdFarmer look): graphite/ink instead of the purple-glass
   palette, with the ONE bold accent — ultramarine — spent only on the last
   two (highest-value) tiers, same "one accent, everything else quiet"
   principle AdFarmer's own palette uses. These are SVG fill/gradient-stop
   attributes set inline by React, so no CSS override can reach them — the
   component has to pick the palette itself (see useFormalTheme below). */
const TIERS_FORMAL = [
  { id: "1", body: ["#33454b", "#54666c", "#2c3c41"], rim: "#8b9b9f", cavity: "#33454b" },
  { id: "2", body: ["#2c3c41", "#475b61", "#263338"], rim: "#7a8b90", cavity: "#2c3c41" },
  { id: "3", body: ["#233238", "#3b4d53", "#1e2b30"], rim: "#647178", cavity: "#233238" },
  { id: "4", body: ["#1f3560", "#2f49d1", "#1a2c52"], rim: "#7d8fe0", cavity: "#1a2c52" },
  { id: "5", body: ["#182a52", "#2f49d1", "#142346"], rim: "#7d8fe0", cavity: "#142346" },
];

/* ────────────────────────────────── icons ───────────────────────────────── */

const ICON = {
  width: 15,
  height: 15,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2.3,
  strokeLinecap: "round",
  strokeLinejoin: "round",
};

export const FunnelIcons = {
  rupee: (
    <svg {...ICON} aria-hidden="true">
      <path d="M6 3h11M6 8h11M6 3v9a5 5 0 0 0 5 5H6M13 21 8 17" />
    </svg>
  ),
  link: (
    <svg {...ICON} aria-hidden="true">
      <path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1" />
      <path d="M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1" />
    </svg>
  ),
  page: (
    <svg {...ICON} aria-hidden="true">
      <rect x="4" y="3" width="16" height="18" rx="2.5" />
      <path d="M8 8h8M8 12h8M8 16h5" />
    </svg>
  ),
  image: (
    <svg {...ICON} aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <circle cx="8.5" cy="9.5" r="1.6" />
      <path d="m4 18 5.5-5.5 4 4L17 13l3 3" />
    </svg>
  ),
  filter: (
    <svg {...ICON} aria-hidden="true">
      <path d="M3 5h18l-7 8v6l-4 2v-8Z" />
    </svg>
  ),
  bars: (
    <svg {...ICON} aria-hidden="true">
      <path d="M5 20V12M12 20V5M19 20v-6" />
    </svg>
  ),
  check: (
    <svg {...ICON} aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12 3 3 5-6" />
    </svg>
  ),
};

/* ───────────────────────────────  component  ────────────────────────────── */

/**
 * @param {{ steps: { name: string, value: React.ReactNode, icon: React.ReactNode }[] }} props
 *        `steps` takes exactly 5 entries, widest tier first.
 */
export default function PerformanceFunnel({ steps = [] }) {
  const formal = useFormalTheme();
  const tiers = formal ? TIERS_FORMAL : TIERS;
  const flowCavities = formal ? FLOW_CAVITIES_FORMAL : FLOW_CAVITIES;
  // The funnel's drawn width, so the ropes can follow it when it is small.
  const wrapRef = React.useRef(null);
  const [fw, setFw] = React.useState(0);
  React.useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const read = () => setFw(Math.round(el.getBoundingClientRect().width));
    read();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const narrow = fw > 0 && fw < NARROW;
  return (
    <div className="performance-funnel">
      <div className="funnel-graphic-wrap" ref={wrapRef}>
        <svg
          className="funnel-graphic-svg"
          viewBox="0 0 300 308"
          preserveAspectRatio="xMidYMid meet"
          aria-hidden="true"
        >
          <defs>
            {tiers.map((t) => (
              <linearGradient key={t.id} id={`funnelBody${t.id}`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor={t.body[0]} />
                <stop offset="45%" stopColor={t.body[1]} />
                <stop offset="100%" stopColor={t.body[2]} />
              </linearGradient>
            ))}
            {/* Clip each bowl's dark CAVITY, so the flow droplets are only visible
               inside the hollow — they drip in and sink out of view, never in
               front of the solid bowl face. */}
            {flowCavities.map((c) => (
              <clipPath key={c.id} id={`fcav${c.id}`}>
                <ellipse cx="150" cy={c.cy} rx={c.rx} ry={c.ry} />
              </clipPath>
            ))}
          </defs>

          {/* Tier 1 — bottom rx 112 == tier 2 rim rx; bottom edge 85 == tier 2 rim top */}
          <path d="M 20,30 A 130,17 0 0 0 280,30 L 262,70 A 112,15 0 0 1 38,70 Z" fill="url(#funnelBody1)" />
          <ellipse cx="150" cy="30" rx="130" ry="17" fill={tiers[0].rim} />
          <ellipse cx="150" cy="30" rx="110" ry="13" fill={tiers[0].cavity} />

          {/* Tier 2 */}
          <path d="M 38,100 A 112,15 0 0 0 262,100 L 244,136 A 94,13 0 0 1 56,136 Z" fill="url(#funnelBody2)" />
          <ellipse cx="150" cy="100" rx="112" ry="15" fill={tiers[1].rim} />
          <ellipse cx="150" cy="100" rx="95" ry="12" fill={tiers[1].cavity} />

          {/* Tier 3 */}
          <path d="M 56,162 A 94,13 0 0 0 244,162 L 228,194 A 78,11 0 0 1 72,194 Z" fill="url(#funnelBody3)" />
          <ellipse cx="150" cy="162" rx="94" ry="13" fill={tiers[2].rim} />
          <ellipse cx="150" cy="162" rx="79" ry="10" fill={tiers[2].cavity} />

          {/* Tier 4 */}
          <path d="M 72,216 A 78,11 0 0 0 228,216 L 214,244 A 64,9 0 0 1 86,244 Z" fill="url(#funnelBody4)" />
          <ellipse cx="150" cy="216" rx="78" ry="11" fill={tiers[3].rim} />
          <ellipse cx="150" cy="216" rx="66" ry="8" fill={tiers[3].cavity} />

          {/* Tier 5 */}
          <path d="M 86,262 A 64,9 0 0 0 214,262 L 200,288 A 50,8 0 0 1 100,288 Z" fill="url(#funnelBody5)" />
          <ellipse cx="150" cy="262" rx="64" ry="9" fill={tiers[4].rim} />
          <ellipse cx="150" cy="262" rx="54" ry="7" fill={tiers[4].cavity} />

          {/* Flow — droplets dripping INSIDE each bowl's cavity (clipped to the
             hollow), cascading top → bottom so the whole funnel reads as flowing. */}
          <g className="funnel-flow" aria-hidden="true">
            {flowCavities.map((c) => (
              <g key={c.id} clipPath={`url(#fcav${c.id})`} style={{ "--dot": c.color }}>
                {DOT_XF.map((f, k) => (
                  <circle key={k} className="funnel-drop"
                    cx={150 + Math.round(f * c.rx)} cy={c.cy - c.ry - 4} r={k % 2 ? 2 : 2.6}
                    style={{
                      "--dy": `${c.ry * 2 + 12}px`,
                      animationDelay: `${(c.delay + DOT_DELAY[k]).toFixed(2)}s`,
                      animationDuration: `${DOT_DUR[k]}s`,
                    }} />
                ))}
              </g>
            ))}
          </g>
        </svg>

        {steps.map((step, i) => (
          <div key={step.name} className="funnel-graphic-icon" style={{ top: TIER_CENTRES[i] }}>
            {/* Desktop shows the icon; on mobile the step NAME is shown on the
               bowl instead (see the max-width:760px block below). */}
            <span className="funnel-graphic-sym">{step.icon}</span>
            <span className="funnel-graphic-name">{step.name}</span>
          </div>
        ))}
      </div>

      <div className="funnel-label-stack">
        {steps.map((step, i) => {
          // Rope spans this tier's edge to the tag's hole. The 1:1 viewBox-to-px
          // mapping keeps the sag identical at every length.
          const ropeLeft = narrow ? Math.round(ROPE_SHARE[i] * fw - fw) : ROPE_START[i];
          const ropeW = HOLE_X - ropeLeft;
          return (
            <div key={step.name} className="funnel-label-block" style={{ top: TIER_CENTRES[i] }}>
              <svg
                className="funnel-rope"
                style={{ left: ropeLeft, width: ropeW }}
                viewBox={`0 0 ${ropeW} 40`}
                aria-hidden="true"
              >
                <path d={`M 0 20 Q ${ropeW * 0.55} 31 ${ropeW - 6} 20`} />
                <circle cx={ropeW - 6} cy="20" r="2.2" />
              </svg>
              <div className="funnel-tag">
                <span className="funnel-tag-hole" aria-hidden="true" />
                <span className="funnel-label-name">{step.name}</span>
                <span className="funnel-label-value">{step.value}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
