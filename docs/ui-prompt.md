# UI Prompt — VSL ERP (MyHealthSchool Sales & Marketing CRM)

Design a web-based ERP/CRM dashboard called **VSL ERP** for a health-coaching business that sells ₹199 video-sales-letter (VSL) funnels and then converts buyers into 1:1 consultations and L1/L2 programmes. Three kinds of people log in: **Admin/Managers**, **Setters** (telecallers who call leads and book appointments) and **Health Coaches** (who run the 1:1 consult and close the sale). All three share one shell.

## Look & feel
- Clean, calm, neutral SaaS look — white canvas, hairline borders, soft card shadows. Colour is used **only** for the one primary button per screen and for status chips. No decorative gradients or tinted backgrounds.
- Font: **Outfit** (fallback Inter; Noto Sans Tamil for Tamil names). Compact density — 13.5px body, 600–700 weight for labels and buttons, no all-caps.
- Light tokens: bg `#ffffff`, soft surface `#f7f5fc`, line `#ececf3`, ink `#1b1530`, muted `#6b6684`, input border `#e4e2ee`, accent `#6d28f0` (primary button gradient `#5b21f5 → #9b1ff2`).
- Dark mode (toggle in account menu): bg `#0c0c14`, panel `#14141f`, line `#24243a`, ink `#ecebf5`, muted `#a3a1b8`, accent `#a98bff`.
- Status chip colours: green = Completed / Converted / Paid, amber = Pending / Waiting for approval, red = Overdue / Not show up / Cancelled, grey = Not started.
- Radius 10–14px on cards, 8px on inputs/buttons; 0.18s ease transitions. Search boxes have **no** focus glow. No "Refresh" buttons anywhere — data updates live.

## Shell
- **Left sidebar** (near-black `#11111b`, text `#e9e8f2`, muted `#9c9ab0`): logo on top, then collapsible sections where only one dropdown is open at a time; sub-pages sit indented on a slightly lighter `#1c1b2b` band.
- **Top bar**: page title left; right side has a global search (on pages that need it), Team Chat icon, notification bell (Unread/Read toggle, tick + Select all + Mark as done), and the avatar menu (View profile, change photo/password, theme, desktop-notification switch, sign out).
- Content area: max-width fluid, 24px padding; drawers slide in from the right; modals centred with a dimmed overlay.

## Admin navigation
- **Sales** ▸ Sales Board · Fixed Appointments · Leads · WATI · Requests (lead claims, booked-lead change approvals, converted-lead approvals) · Pay Support · Organic
- **Marketing** ▸ Analytics (funnel, CPL, audience cards) · Ad Farmer (ad/page test editor)
- **RB Module** ▸ VSL Funnel (L2 sales, ROAS, health-coach leaderboard, date chips 1D / 7D / This month / Last month)
- **Accounts** (verified payments dashboard) · **Operations** (batches + coach assignment)
- **Attendance** (Daily/Monthly toggle, person picker, colour-coded calendar, leave approve/revert, Holidays)
- **Settings** ▸ Management (targets, tactical meetings) · All Users · All Controls (role × page permission matrix with pinned header and role column)
- **Developer** ▸ Audit Logs · Cron Jobs (per-run logs) · Query desk · Agents (HC Lead Assign Agent, Setter Lead Logic Agent with ON/OFF)

## Key screens
1. **Sales Board** — funnel dropdown (All funnels, 199 - MHS, 199 - TFS, SPL Webinar, Pennovate, Incoming…), date range picker, a 3-per-row grid of KPI cards (Total Leads, Appts Fixed, Show Up, Not Show Up, Converted, Follow Ups, Not Interested, each with % sub-line). Clicking a card opens a right drawer listing those leads. Below: setter and coach insight tables with an "Efficiency ⇄ Back to Board" toggle.
2. **Leads table** — one-row toolbar: search, column picker (grouped Lead / Payment / Setter & call / Health coach / Ad & source), date range, Paid/Free toggle, Re-registered toggle, Filter button that opens an inline filter card (assignment, call state, appointment, coach status). Dense sticky-header table; re-registered rows tinted light red; row click opens the lead detail drawer with full journey timeline.
3. **Requests** — tabbed approval inbox: each request is a card with who/what/when, the before → after change, and Approve / Reject buttons.
4. **Marketing Analytics** — spend, CPL, paid leads, funnel bars, "Where the leads are now" and Audience breakdown cards.

## Setter console
Sidebar: Dashboard · Assigned · Overall Leads · Follow up for appointment · Incoming · Notifications.
- Dashboard: 2×4 grid of cards (leads today, talked, booked, response time 9–6 / 6–9, streak) + a third row Booked / Not Booked / Show Up / Not Show Up / Converted.
- Assigned list with "Sort by" (registered / assigned date); due call-backs pinned on top.
- Call panel: lead card, tap-to-call, outcome buttons (Call Back, Not Picked, Booked, Not Booked, Cancelled), appointment slot picker, "Move to Health Coach ▾" selector, notes.

## Health Coach console
Sidebar: Dashboard · Appointments · Customer Care · Leave Details · Notifications.
- Appointments page has a tab row inside it: All Appointments · My Appointments · My Follow Ups · My Conversion · Not Converted by Me · My Refund · My Overall.
- Consult form with progress status chip (Not yet started / Pending / Overdue / Completed), level buttons L1 · L2 · L1 & L2, "Send for verification" to Pay Support.

## Shared components
- WhatsApp-style **Team Chat** and **Query** chat: 1:1 + groups, image/PDF/voice bubbles, send preview, voice listen-before-send.
- Toasts top-right, confirm dialogs, skeleton loaders, empty states with a one-line hint.
- Fully responsive: sidebar collapses to a hamburger under 900px, tables scroll horizontally inside their card, KPI grid drops to 2 then 1 column.
