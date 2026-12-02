// Live demo scripts for the hc guide, keyed by guide screen id. Each plays the
// real app on sample data (fixtures/hc.js). See LiveDemo.jsx for the actions.

// ---- shared bits ------------------------------------------------------------
const NAV = (label) => `.adm-nav button[title="${label}"]`
// The Appointments tabs are their own sidebar items in the coach console.
const HUB_LABELS = ['All Appointments', 'My Appointments', 'My Conversion', 'Not Converted by Me', 'My Refund', 'My Overall']
const HUB_TAB = (n) => NAV(HUB_LABELS[n - 1]) // 1 All · 2 My Appts · 3 My Conversion · 4 Not Converted · 5 My Refund · 6 My Overall
const ROW = (n) => `.cc-table tbody tr:nth-child(${n})`
const OPT = (n) => `.dd-menu .dd-opt:nth-child(${n})`   // the open dropdown's nth option
// Date-range picker quick ranges (left column): 3 = Last 7 days, 11 = Maximum.
// Date filter: outside buttons 1D · 7D · 15D · 30D · Custom; Maximum = 4th in the Custom card's top row.
const DATE_BTN = (host, n) => `${host} .trp-seg-btn:nth-child(${n})`
const CARD_MAX = '.trp-pop .trp-seg--card .trp-seg-btn:nth-child(4)'
const FIELD = (n) => `.hcm-outcome-row .hcm-field:nth-child(${n})` // 1 attendance · 2 level · 3 consult date
const STATUS_DD = '.hcm-form > .hcm-field .dd-btn'          // first dropdown below the top row = Status
const pad = (n) => String(n).padStart(2, '0')
const yesterdayIso = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` })()

// Open the coach's My Appointments tab.
const openMine = [
  { click: HUB_TAB(2) },
  { waitFor: `${ROW(1)} .hcw-start` },
]
// Pick today in an open date picker and set the time (hh, mm, AM/PM).
const pickToday = (hh, mm, ampm) => [
  { waitFor: '.dtp-pop' },
  { click: '.dtp-pop .dtp-cell.is-today' },
  { type: '.dtp-pop .dtp-hm input:first-child', text: hh },
  { type: '.dtp-pop .dtp-hm input:last-child', text: mm },
  { click: `.dtp-pop .dtp-ampm button:${ampm === 'AM' ? 'first-child' : 'last-child'}` },
  { click: '.dtp-pop .dtp-confirm' },
]
// Find a lead on My Appointments and open its 1:1 form, then fill the top row.
const startConsult = (name, level) => [
  { type: '.cc-search', text: name },
  { wait: 700 },
  { click: `${ROW(1)} .hcw-start` },
  { waitFor: '.hcm .hcm-facts' },
]
const attendanceLevelDate = (level, hh, mm, ampm) => [
  { click: `${FIELD(1)} .dd-btn` },
  { click: OPT(2) },                                       // Showed up
  { click: `${FIELD(2)} .dd-btn` },
  { click: OPT(level === 2 ? 3 : 2) },                     // Level 1 / Level 2
  { click: `${FIELD(3)} .dtp-trigger` },
  ...pickToday(hh, mm, ampm),
]
// Save the form and close the outcome animation.
const saveConsult = [
  { click: '.hcm-save' },
  { waitFor: '.mascot-btn', timeout: 9000 },
  { wait: 600 },
  { click: '.mascot-btn' },
]

export const HC_DEMOS = {
  // ---------------------------------------------------------------------------
  dashboard: {
    chapters: ['Check today\'s cards', 'See the top performers'],
    script: [
      { chapter: 0, say: 'This is your Dashboard, the first page you see each day.' },
      { click: NAV('Dashboard') },
      { waitFor: '.sdc-grid .sdc' },
      { say: 'The four cards count your work for today.' },
      { hover: '.sdc--amber' },
      { say: 'Today\'s Follow-ups: leads you promised to call back today.' },
      { wait: 1200 },
      { hover: '.sdc--red', say: 'Today\'s Partial Payments: leads with a balance due today.' },
      { wait: 1200 },
      { hover: '.sdc--green', say: 'Today\'s Appointments: 1:1s booked for today that you have not held yet.' },
      { wait: 1200 },
      { hover: '.sdc--blue', say: 'Today\'s Conversions: leads who paid today.' },
      { wait: 1500 },

      { chapter: 1, say: 'At the top, the three best coaches this month, ranked by conversions.' },
      { hover: '.tpc-card--p1' },
      { wait: 1200 },
      { click: '.tpc-card--p2', say: 'Click a picture to bring that coach to the front.' },
      { wait: 1200 },
      { hover: '.hcd-lead-list', say: 'The leaderboard beside it lists every coach. Your own row is highlighted.' },
      { hover: '.hcd-lead-row.is-me' },
      { wait: 1800 },

      { say: 'That is your day at a glance. The Dashboard is only a view, so nothing here can be changed by mistake.' },
      { wait: 2500 },
    ],
  },

  // ---------------------------------------------------------------------------
  'all-appointments': {
    chapters: ['Find an appointment', 'Read the row', 'Press Grab', 'Check it is yours', 'Handle a clash'],
    script: [
      { chapter: 0, say: 'Open Appointments from the left menu. All Appointments is the shared list for every coach.' },
      { click: HUB_TAB(1) },
      { waitFor: '.hcaa-table tbody tr .hcaa-lead' },
      { wait: 800 },
      { hover: '.hcaa-bar .trp', say: 'You can narrow the list by appointment date, setter or coach.' },
      { wait: 1000 },
      { type: '.hcaa-search', text: 'Asha', say: 'Or just type a name, phone or setter in the search box.' },
      { wait: 1000 },

      { chapter: 1, say: 'Each row shows the name, phone, appointment date and time, setter and health coach.' },
      { hover: '.hcaa-table tbody tr:nth-child(2) td:nth-child(4)' },
      { wait: 1400 },
      { hover: '.hcaa-table tbody tr:nth-child(1) .hcaa-pill', say: 'A green tick means this one is already yours.' },
      { wait: 1400 },

      { chapter: 2, say: 'Asha Rani has no coach yet, so she shows a Grab button.' },
      { hover: '.hcaa-table tbody tr:nth-child(2) .hcaa-grab' },
      { wait: 800 },
      { click: '.hcaa-table tbody tr:nth-child(2) .hcaa-grab', say: 'Press Grab to take her.' },

      { chapter: 3, waitFor: '.hcaa-table tbody tr:nth-child(2) .hcaa-pill' },
      { hover: '.hcaa-table tbody tr:nth-child(2) .hcaa-pill', say: 'The row now shows “Yours”, and the lead is added to My Appointments.' },
      { wait: 2000 },

      { chapter: 4, type: '.hcaa-search', text: 'Prakash', say: 'Sometimes another coach is faster than you.' },
      { wait: 800 },
      { click: '.hcaa-table tbody tr:nth-child(1) .hcaa-grab', say: 'Here a coach grabbed Prakash a moment before us.' },
      { waitFor: '.hcaa-table tbody tr:nth-child(1) .hcaa-taken' },
      { hover: '.hcaa-table tbody tr:nth-child(1) .hcaa-taken', say: 'The row shows who has it. Just pick another free row.' },
      { wait: 2000 },
      { say: 'That is it: find a free row, press Grab, and it becomes yours.' },
      { wait: 2500 },
    ],
  },

  // ---------------------------------------------------------------------------
  'my-appointments': {
    chapters: ['Filter the list', 'Search the list', 'Message the lead', 'Start the consultation', 'Release if needed'],
    script: [
      { chapter: 0, say: 'My Appointments lists the 1:1s you grabbed and your follow-ups.' },
      ...openMine,
      { wait: 800 },
      { click: '.seg-toggle .seg-btn:nth-child(2)', say: 'Fresh shows only new appointments you have not held yet.' },
      { wait: 1300 },
      { click: '.seg-toggle .seg-btn:nth-child(3)', say: 'Follow up shows leads you need to call back.' },
      { wait: 1300 },
      { click: '.seg-toggle .seg-btn:nth-child(1)', say: 'All shows both together.' },
      { wait: 1000 },

      { chapter: 1, type: '.cc-search', text: 'Meera', say: 'Type a name, phone or setter to find one lead.' },
      { wait: 900 },
      { hover: '.cc-search-row .trp', say: 'The date picker beside it narrows the list to certain days.' },
      { wait: 1200 },

      { chapter: 2, click: `${ROW(1)} .hcw-msg`, say: 'The green WhatsApp icon opens this lead\'s chat in Customer Care.' },
      { waitFor: '.wa-thread-head' },
      { wait: 1800 },
      { click: NAV('My Appointments'), say: 'Back to My Appointments.' },
      { waitFor: `${ROW(1)} .hcw-start` },

      { chapter: 3, click: `${ROW(1)} .hcw-start`, say: 'Press Start 1:1 to open the consult form for this lead.' },
      { waitFor: '.hcm .hcm-facts' },
      { say: 'The form opens. The next guide section shows how to fill it in.' },
      { wait: 1800 },
      { click: '.hcm-foot .adm-btn-ghost' },

      { chapter: 4, type: '.cc-search', text: 'Kiran', say: 'If you cannot take an appointment, you can give it back.' },
      { wait: 800 },
      { click: `${ROW(1)} .hcw-revert`, say: 'Press Revert on the row.' },
      { waitFor: '.hcw-revert-dialog' },
      { hover: '.hcw-revert-dialog .hcw-revert-go', say: 'Confirm, and it goes back to All Appointments for any coach to grab.' },
      { wait: 1000 },
      { click: '.hcw-revert-dialog .hcw-revert-go' },
      { wait: 900 },
      { click: HUB_TAB(1), say: 'In All Appointments, Kiran is free again with a Grab button.' },
      { type: '.hcaa-search', text: 'Kiran' },
      { hover: '.hcaa-table tbody tr:nth-child(1) .hcaa-grab' },
      { wait: 1500 },
      { say: 'That is My Appointments: filter, search, message, start the 1:1, or release it.' },
      { wait: 2500 },
    ],
  },

  // ---------------------------------------------------------------------------
  'record-consultation': {
    chapters: ['Choose attendance', 'Choose the level', 'Pick the consultation date', 'Choose the status', 'Write your remarks', 'Save'],
    script: [
      { say: 'After the 1:1 call, open My Appointments and press Start 1:1 on the lead.' },
      ...openMine,
      ...startConsult('Asha'),
      { hover: '.hcm-remarks', say: 'At the top are the setter\'s notes. They are read-only.' },
      { wait: 1500 },

      { chapter: 0, click: `${FIELD(1)} .dd-btn`, say: 'Under 1:1 attendance, choose whether the lead showed up.' },
      { hover: OPT(3) },
      { click: OPT(2), say: 'Asha joined the call, so we pick Showed up.' },
      { wait: 600 },

      { chapter: 1, click: `${FIELD(2)} .dd-btn`, say: 'Next, choose the Level of the consult.' },
      { click: OPT(2), say: 'Level 1.' },
      { wait: 600 },

      { chapter: 2, click: `${FIELD(3)} .dtp-trigger`, say: 'Then pick the date and time the 1:1 really happened.' },
      ...pickToday('11', '30', 'AM'),
      { wait: 600 },

      { chapter: 3, click: STATUS_DD, say: 'Now choose the Status: Follow up, Paid or Not paid.' },
      { hover: OPT(3) },
      { click: OPT(2), say: 'Asha wants a little time, so we pick Follow up.' },
      { wait: 500 },
      { click: '.hcm-form > .hcm-field .dtp-trigger', say: 'Follow up asks when to call back.' },
      ...pickToday('06', '00', 'PM'),

      { chapter: 4, type: '.hcm-ta', text: 'Client is keen, will decide by Friday', say: 'Write your notes from the call in HC remarks.' },
      { wait: 600 },

      { chapter: 5, hover: '.hcm-save', say: 'Save & complete 1:1 stays grey until the needed fields are filled.' },
      { wait: 900 },
      ...saveConsult,
      { waitFor: `${ROW(1)} .hcw-start` },
      { say: 'Saved. A Follow up stays in My Appointments until you record the final result.' },
      { wait: 2500 },
    ],
  },

  // ---------------------------------------------------------------------------
  'my-conversion': {
    chapters: ['Choose Paid', 'Pick the payment mode', 'Enter the amount', 'Set the payment date', 'Extra fields', 'Read the list'],
    script: [
      { say: 'When a lead pays, record it in the 1:1 form. Here Meera has just paid.' },
      ...openMine,
      ...startConsult('Meera'),
      ...attendanceLevelDate(2, '03', '00', 'PM'),

      { chapter: 0, click: STATUS_DD, say: 'Set Status to Paid. The payment fields then open.' },
      { click: OPT(3) },
      { wait: 600 },

      { chapter: 1, click: '.hcm-form > .hcm-field:nth-child(4) .dd-btn', say: 'Choose Full payment, Partial payment or EMI in Payment mode.' },
      { hover: OPT(2) },
      { click: OPT(4), say: 'Meera is paying by EMI.' },
      { wait: 500 },

      { chapter: 2, type: '.hcm-money input', text: '15000', say: 'Type only the number in Paid amount. The rupee sign is already there.' },
      { wait: 500 },

      { chapter: 3, click: '.hcm-form > .hcm-field .dtp-trigger', say: 'Pick the Payment date. The conversion is counted on this date.' },
      ...pickToday('04', '00', 'PM'),

      { chapter: 4, click: '.hcm-form > .hcm-field:last-child .dd-btn', say: 'For EMI, choose the EMI provider. For Partial payment you would pick a follow-up date instead.' },
      { click: OPT(6) },
      { wait: 500 },
      { type: '.hcm-ta', text: 'Joined on EMI, 6 months' },
      ...saveConsult,

      { chapter: 5, click: HUB_TAB(3), say: 'Open My Conversion. Every lead who paid is listed here.' },
      { waitFor: `${ROW(1)} .hcw-refund` },
      { type: '.cc-search', text: ' ' },  // clear the search so every conversion shows
      { waitFor: `${ROW(4)} .hcw-refund` },
      { hover: `${ROW(1)} td:nth-child(7)`, say:'Each row shows the batch, funnel, appointment, amount, payment platform and converted date.' },
      { wait: 1500 },
      { hover: `${ROW(1)} td:nth-child(8)` },
      { wait: 1200 },
      { say: 'That is a conversion recorded: Paid, mode, amount and date, then it shows on My Conversion.' },
      { wait: 2500 },
    ],
  },

  // ---------------------------------------------------------------------------
  'not-converted': {
    chapters: ['Mark not converted', 'Find it later', 'Change your mind', 'Move it back', 'See everything'],
    script: [
      { chapter: 0, say: 'When a lead does not buy, record that too. Here we open Ravi\'s 1:1 form.' },
      ...openMine,
      ...startConsult('Ravi'),
      ...attendanceLevelDate(1, '05', '30', 'PM'),
      { click: STATUS_DD, say: 'Choose Status Not paid.' },
      { click: OPT(4) },
      { type: '.hcm-ta', text: 'Wants to try diet on his own first', say: 'Add your HC remarks, then save.' },
      ...saveConsult,

      { chapter: 1, click: HUB_TAB(4), say: 'The lead now appears on Not Converted by Me.' },
      { waitFor: `${ROW(1)} .set-edit-btn` },
      { type: '.cc-search', text: ' ' },  // clear the search so every not-converted lead shows
      { waitFor: `${ROW(3)} .set-edit-btn` },
      { hover: `${ROW(1)} td:nth-child(2)` },
      { wait: 1400 },

      { chapter: 2, click: `${ROW(1)} .set-edit-btn`, say: 'The pencil opens the consult form again, so you can change the result.' },
      { waitFor: '.hcm .hcm-facts' },
      { wait: 1500 },
      { click: '.hcm-x' },

      { chapter: 3, click: `${ROW(2)} .hcw-revert`, say: 'Revert sends a lead back to My Appointments. Your remarks are kept.' },
      { waitFor: '.hcw-revert-dialog' },
      { wait: 900 },
      { click: '.hcw-revert-dialog .hcw-revert-go' },
      { wait: 900 },

      { chapter: 4, click: HUB_TAB(6), say: 'My Overall lists every lead handed to you.' },
      { waitFor: '.cc-table tbody tr .af-edit-btn' },
      { wait: 800 },
      { click: '.kf-btn', say: 'Filter by status, for example Not converted.' },
      { click: '.kf-menu label.kf-opt:nth-of-type(5) input' },
      { wait: 600 },
      { click: '.kf-btn' },
      { hover: `${ROW(1)} .hc-ovst` },
      { wait: 1500 },
      { say: 'Not paid leads live on Not Converted by Me, and My Overall finds any lead.' },
      { wait: 2500 },
    ],
  },

  // ---------------------------------------------------------------------------
  'my-refund': {
    chapters: ['Open the dialog', 'Check the amount', 'Set the date', 'Give a reason', 'Save the refund'],
    script: [
      { chapter: 0, say: 'A refund starts from My Conversion.' },
      { click: HUB_TAB(3) },
      { waitFor: `${ROW(4)} .hcw-refund` },
      { hover: `${ROW(4)} td:nth-child(2)`, say: 'Anita asked for her money back.' },
      { wait: 800 },
      { click: `${ROW(4)} .hcw-refund`, say: 'Press ↺ Refund on her row.' },
      { waitFor: '.hcw-refund-dialog' },

      { chapter: 1, hover: '.hcw-refund-dialog input[type="number"]', say: 'Refund amount starts with the full amount paid. Change it if the refund is smaller.' },
      { wait: 1800 },

      { chapter: 2, type: '.hcw-refund-dialog input[type="date"]', text: yesterdayIso, say: 'Pick the Refund date. Future dates are not allowed.' },
      { wait: 600 },

      { chapter: 3, type: '.hcw-refund-dialog textarea', text: 'Client asked to cancel the programme', say: 'Write the Reason.' },
      { wait: 600 },

      { chapter: 4, hover: '.hcw-refund-dialog .hcw-revert-go', say: 'Check the amount carefully. A saved refund cannot be edited or reverted.' },
      { wait: 1500 },
      { click: '.hcw-refund-dialog .hcw-revert-go' },
      { wait: 900 },
      { click: HUB_TAB(5), say: 'The lead moves to My Refund and no longer counts as a conversion.' },
      { waitFor: `${ROW(1)} .hcw-msg` },
      { hover: `${ROW(1)} td:nth-child(8)`, say: 'Each row shows what was paid, the refund amount, its date and the reason.' },
      { wait: 1500 },
      { hover: `${ROW(1)} td:nth-child(10)` },
      { wait: 1500 },
      { say: 'That is a refund: amount, date, reason, then Record refund.' },
      { wait: 2500 },
    ],
  },

  // ---------------------------------------------------------------------------
  wati: {
    chapters: ['Open a chat', 'Read the thread', 'Type your reply', 'Send'],
    script: [
      { chapter: 0, say: 'Customer Care is your WhatsApp inbox, with chats from the leads handed to you.' },
      { click: NAV('Customer Care') },
      { waitFor: '.wa-conv' },
      { wait: 600 },
      { hover: '.wa-conv.has-unread .wa-unread', say: 'A number badge shows unread messages.' },
      { wait: 1200 },
      { click: '.wa-conv:nth-child(2)', say: 'Click a person in the left list to open their chat.' },
      { waitFor: '.wa-msgs .wa-bubble' },
      { wait: 1800 },
      { type: '.wa-search', text: 'Asha', say: 'To find someone quickly, type their name in Search chats.' },
      { wait: 600 },
      { click: '.wa-conv' },
      { waitFor: '.wa-msgs .wa-bubble' },

      { chapter: 1, hover: '.wa-msgs .wa-in', say: 'Their messages are on the left, yours on the right.' },
      { wait: 1600 },
      { hover: '.wa-msgs .wa-out', say: 'Your own earlier replies show on the right.' },
      { wait: 1600 },

      { chapter: 2, type: '.wa-compose input', text: 'Hello, your 1:1 is today at 11:30 AM.', say: 'Type your reply in the box at the bottom.' },
      { wait: 600 },

      { chapter: 3, hover: '.wa-compose button[type="submit"]', say: 'Read it once more. A sent message cannot be taken back.' },
      { wait: 1000 },
      { click: '.wa-compose button[type="submit"]', say: 'Press Send.' },
      { wait: 1500 },
      { say: 'Your message appears in the thread. You can also reach a chat from the WhatsApp icon on any lead\'s row.' },
      { wait: 2500 },
    ],
  },
  // ---------------------------------------------------------------------------
  'my-overall': {
    chapters: ['Find a lead', 'Pick the dates', 'Filter by status', 'Read the row', 'Open the lead'],
    script: [
      { chapter: 0, say: 'My Overall lists every lead handed to you, whatever stage they are at.' },
      { click: HUB_TAB(6) },
      { waitFor: `${ROW(1)} .af-edit-btn` },
      { wait: 600 },
      { hover: '.cc-search-row .cc-count', say: 'The count shows how many leads are in the list.' },
      { wait: 1200 },
      { type: '.cc-search', text: 'Pooja', say: 'Type a name, phone or setter in the search box to find one lead.' },
      { wait: 1200 },
      { type: '.cc-search', text: ' ' },   // clear the search again
      { wait: 600 },

      { chapter: 1, hover: '.cc-search-row .trp', say: 'The date buttons show only leads whose appointment falls on those days.' },
      { wait: 700 },
      { click: DATE_BTN('.cc-search-row', 2), say: '7D — the last 7 days, for example.' },
      { hover: '.cc-search-row .cc-count' },
      { wait: 1400 },
      { click: '.cc-search-row .trp-seg-btn--custom', say: 'Custom → Maximum shows every date again.' },
      { waitFor: CARD_MAX },
      { click: CARD_MAX },
      { wait: 600 },

      { chapter: 2, click: '.hc-stseg .seg-btn:nth-child(5)', say: 'The status buttons show only some stages. Press Converted to see the leads who paid.' },
      { wait: 500 },
      { hover: `${ROW(1)} .hc-ovst` },
      { wait: 1600 },
      { click: '.hc-stseg .seg-btn:nth-child(1)', say: 'All brings every status back. You can turn on more than one status at a time.' },
      { wait: 600 },

      { chapter: 3, hover: `${ROW(1)} td:nth-child(2)`, say: 'Each row shows the name, phone and funnel,' },
      { hover: `${ROW(1)} td:nth-child(4)` },
      { wait: 900 },
      { hover: `${ROW(1)} td:nth-child(5)`, say: 'the appointment date and time, and the setter who booked it.' },
      { hover: `${ROW(1)} td:nth-child(6)` },
      { wait: 900 },
      { hover: `${ROW(2)} .hc-ovst`, say: 'The coloured Status tells you where the lead is now.' },
      { wait: 1200 },
      { hover: `${ROW(5)} .hc-ovst` },
      { wait: 1200 },

      { chapter: 4, hover: `${ROW(1)} .hcw-msg`, say: 'The green WhatsApp icon opens this lead\'s chat in Customer Care.' },
      { wait: 1200 },
      { click: `${ROW(1)} .af-edit-btn`, say: 'Edit opens the health-coach form for the lead, at any time.' },
      { waitFor: '.hcm .hcm-facts' },
      { wait: 1800 },
      { click: '.hcm-x' },
      { wait: 500 },
      { say: 'That is My Overall: search, filter by date or status, and open any lead.' },
      { wait: 2500 },
    ],
  },

  // ---------------------------------------------------------------------------
  'tactical-notifications': {
    chapters: ['Open a meeting', 'Watch as slides', 'Spot the badge', 'Filter the inbox'],
    script: [
      { chapter: 0, say: 'Tactical Meeting shows the team meetings. As a coach you can only view them.' },
      { click: NAV('Tactical Meeting') },
      { waitFor: '.tacm-grid .tacm-card' },
      { wait: 500 },
      { hover: '.tacm-alerts .tacm-alert', say: 'A box at the top warns you when one of your numbers is below its target.' },
      { wait: 1800 },
      { hover: '.tacm-card:nth-child(1) .tacm-card-name', say: 'Each card is one meeting, with its date and the dates the values cover.' },
      { wait: 1400 },
      { click: '.tacm-card:nth-child(1) .tacm-view-btn:not(.tacm-act-btn)', say: 'Press View to see your own numbers.' },
      { waitFor: '.tacv-card .tacv-kpi' },
      { wait: 800 },
      { hover: '.tacv-card .tacv-kpi--red', say: 'A red tile is below the minimum target for that meeting.' },
      { wait: 1800 },
      { hover: '.tacv-card .tacv-explain-btn', say: 'My solution is where you write why, and what you will do next.' },
      { wait: 1600 },
      { click: '.tacv .gdash-back' },
      { waitFor: '.tacm-grid .tacm-card' },

      { chapter: 1, click: '.tacm-card:nth-child(1) .tacm-act-btn', say: 'Press PPT to see the same numbers as slides.' },
      { waitFor: '.mdeck .mdeck-title' },
      { wait: 1400 },
      { click: '.mdeck .mdeck-nav[aria-label="Next slide"]', say: 'The next slide is your own performance.' },
      { waitFor: '.mdeck .mdeck-kpi' },
      { hover: '.mdeck .mdeck-kpis' },
      { wait: 2000 },
      { click: '.mdeck .mdeck-close' },
      { wait: 500 },

      { chapter: 2, hover: `${NAV('Notifications')} .tacm-nav-badge`, say: 'A number badge on the menu shows new alerts or new notifications.' },
      { wait: 1800 },
      { click: NAV('Notifications'), say: 'Notifications lists below-target alerts and updates on your leave requests.' },
      { waitFor: '.ntf .ntf-item' },
      { wait: 1500 },

      { chapter: 3, click: '.ntf-seg button:nth-child(2)', say: 'Unread shows what is still open. Read keeps what you marked as done.' },
      { wait: 1400 },
      { click: '.ntf-seg button:nth-child(1)' },
      { click: '.ntf-list .ntf-item:nth-child(1) .ntf-check', say: 'Tick items, or press Select all, then Mark as done.' },
      { wait: 1400 },
      { click: '.ntf-list .ntf-item:nth-child(1) .ntf-check' },
      { say: 'Click an item itself to jump to its page.' },
      { click: '.ntf-list .ntf-item:nth-child(2) .ntf-open' },
      { waitFor: '.tacm-grid .tacm-card' },
      { wait: 1200 },
      { say: 'That is it: View or PPT for meetings, and Notifications for alerts and leave updates.' },
      { wait: 2500 },
    ],
  },

  // ---------------------------------------------------------------------------
  'leave-and-photo': {
    chapters: ['Start a request', 'Choose the type', 'Pick the dates', 'Add a reason and send', 'Change your photo'],
    script: [
      { chapter: 0, say: 'Leave Details is where you ask for time off.' },
      { click: NAV('Leave Details') },
      { waitFor: '.prf-leave .prf-leave-item' },
      { hover: '.prf-leave .prf-leave-item:nth-child(1) .prf-pill', say: 'Your latest requests are listed with their status.' },
      { wait: 1400 },
      { click: '.prf-leave .prf-card-tools .prf-btn--primary', say: 'Press + Add leave on the Leave details card.' },
      { waitFor: '.prf-leave-form' },

      { chapter: 1, click: '.prf-leave-form .setp-field:nth-child(1) .dd-btn', say: 'Choose 2 hrs, Half day or Full day in Leave type.' },
      { hover: '.dd-menu .dd-opt:nth-child(3)' },
      { wait: 900 },
      { click: '.dd-menu .dd-opt:nth-child(3)' },

      { chapter: 2, click: '.prf-leave-form .trp-trigger', say: 'A Full day lets you pick a range of Dates.' },
      { waitFor: '.trp-pop' },
      { wait: 1800 },
      { click: '.trp-pop .trp-btn--ghost' },
      { click: '.prf-leave-form .setp-field:nth-child(1) .dd-btn', say: 'The other types use one date. Here we need a Half day.' },
      { click: '.dd-menu .dd-opt:nth-child(2)' },
      { click: '.prf-leave-form .dp-input' },
      { waitFor: '.dp-pop' },
      { click: '.dp-pop .dp-nav button:last-child' },
      { click: '.dp-pop button.dp-day:nth-of-type(9)' },
      { wait: 700 },

      { chapter: 3, type: '.prf-leave-form .setp-leave-reason', text: 'Child\'s school annual day', say: 'Optionally write a Reason.' },
      { wait: 400 },
      { click: '.prf-leave-form .setp-actions .prf-btn--primary', say: 'Press Request leave to send it to your manager.' },
      { waitFor: '.prf-leave .prf-leave-item:nth-child(1) .prf-pill.is-wait' },
      { hover: '.prf-leave .prf-leave-item:nth-child(1) .prf-pill', say: 'It shows Requested until your manager marks it Accepted or Denied.' },
      { wait: 2000 },

      { chapter: 4, hover: '.adm-usercard-avbtn', say: 'To change your profile photo, click your round picture at the bottom of the left menu.' },
      { wait: 1200 },
      { click: '.adm-usercard-avbtn' },
      { waitFor: '.pflow .pflow-confirm' },
      { hover: '.pflow .adm-btn-primary', say: 'Yes, upload lets you pick a photo and crop it twice: a portrait, then a round icon.' },
      { wait: 2200 },
      { click: '.pflow .adm-btn-ghost', say: 'No closes it without changing anything.' },
      { wait: 1000 },
      { say: 'That is it: request leave here and watch its status, and change your photo from the menu.' },
      { wait: 2500 },
    ],
  },
}
