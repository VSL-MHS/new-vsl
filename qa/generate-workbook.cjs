/* senior-qa-pro — build qa/Functionality_Test_Cases.xlsx with exceljs.
   Run:  NODE_PATH=admin-backend/node_modules node qa/generate-workbook.cjs
   Covers every app in the monorepo. Status reflects the ACTUAL last run. */
const path = require('path')
const ExcelJS = require('exceljs')

const REF = ['TC ID', 'Card', 'Value Shown', 'Data Source (Where It Comes From)',
  'How It Is Calculated (Exact Logic)', 'Filters That Change It', 'Status', 'Notes']
const TRACE = ['Scenario', 'Expected Result', 'Testing Type', 'Priority', 'Automated/Manual',
  'Actual Result', 'Evidence', 'Related Test File', 'Approval']
const COLS = [...REF, ...TRACE]
const WIDTH = [12, 24, 16, 30, 36, 22, 11, 26, 32, 30, 14, 10, 16, 24, 14, 26, 14]

// Generic case builder. Defaults = a passing automated test; override as needed.
const C = (o) => ({
  value: '', card: '', src: '', calc: '', filt: 'none', notes: '', scenario: '', expected: '',
  type: 'Functional', priority: 'Medium', mode: 'Automated', status: 'Pass', actual: 'Pass',
  evidence: '', file: '', approval: 'Approved', ...o,
})
const plan = (o) => C({ status: 'Not Run', actual: '', approval: 'Deferred', mode: o.mode || 'Automated',
  notes: o.notes || 'Planned — not yet built', ...o })

const EV = {
  adminU: 'admin-backend vitest — 20/20 (unit+integration)',
  adminI: 'admin-backend vitest integration — real vsl_test, 20/20',
  fb: 'funnel-backend vitest+supertest — 11/11 (real vsl_test)',
  f199: '199-funnel-backend vitest+supertest — 10/10 (real vsl_test)',
  f2: 'funnel2-backend vitest+supertest — 10/10 (real vsl_test)',
  aibot: 'pytest — 1028 passed, 40 skipped (4.7s)',
}

const PAGES = [
  // ---------------- admin-backend ----------------
  { name: 'Converted Sheet (admin unit)', sections: [{ name: 'buildConvertedSheet — DB mocked, expected derived independently', cases: [
    C({ id: 'TC-CS-001', card: 'Header', scenario: '15 columns incl. Health Coach', src: 'converted-sync COLUMNS', calc: 'fixed 15-col order', expected: 'exact header order', type: 'Unit', priority: 'High', file: 'admin-backend/test/unit/converted-sheet.test.js', evidence: EV.adminU, notes: 'DB mocked' }),
    C({ id: 'TC-CS-002', card: 'Type', scenario: 'level + amount', src: 'hc_data.level + amount', calc: 'typeLabel → "L2 (29,000)"', expected: 'L2 (29,000)', type: 'Unit', priority: 'High', file: 'admin-backend/test/unit/converted-sheet.test.js', evidence: EV.adminU }),
    C({ id: 'TC-CS-003', card: 'Type', scenario: 'amount, no level', calc: 'bare amount when level blank', expected: '25,000', type: 'Unit', file: 'admin-backend/test/unit/converted-sheet.test.js', evidence: EV.adminU }),
    C({ id: 'TC-CS-004', card: 'Type', scenario: 'Indian grouping', calc: 'inr() grouping', expected: '1,28,318', type: 'Boundary', file: 'admin-backend/test/unit/converted-sheet.test.js', evidence: EV.adminU }),
    C({ id: 'TC-CS-005', card: 'Paid Date', scenario: 'format', calc: 'DD-Mon-YYYY', expected: '13-Oct-2026', type: 'Unit', priority: 'High', file: 'admin-backend/test/unit/converted-sheet.test.js', evidence: EV.adminU }),
    C({ id: 'TC-CS-006', card: 'Web Batch/Course', scenario: 'prefill VSL', calc: 'prefill "VSL" when empty', expected: 'VSL on every row', priority: 'High', file: 'admin-backend/test/unit/converted-sheet.test.js', evidence: EV.adminU }),
    C({ id: 'TC-CS-007', card: 'Conversion Mode', scenario: 'manual vs online', calc: 'manual→Offline else Online', expected: 'Offline/Online', priority: 'High', file: 'admin-backend/test/unit/converted-sheet.test.js', evidence: EV.adminU }),
    C({ id: 'TC-CS-008', card: 'Email', scenario: 'placeholder blanked', calc: 'void@razorpay → blank', expected: 'blank / real kept', type: 'Data Integrity', file: 'admin-backend/test/unit/converted-sheet.test.js', evidence: EV.adminU }),
    C({ id: 'TC-CS-009', card: 'Status/PayMode/HC', scenario: 'constants + mapping', calc: 'Enrolled; EMI caps; coach name', expected: 'Enrolled, EMI, coach', priority: 'High', file: 'admin-backend/test/unit/converted-sheet.test.js', evidence: EV.adminU }),
    C({ id: 'TC-CS-010', card: 'Rows', scenario: 'dedupe by phone', calc: 'one row per last-10 phone', expected: 'one row', type: 'Data Integrity', priority: 'High', file: 'admin-backend/test/unit/converted-sheet.test.js', evidence: EV.adminU }),
    C({ id: 'TC-CS-011', card: 'Team columns', scenario: 'typed values preserved', calc: 'team cells kept, never overwritten', expected: 'Access Batch/Remarks/Freeze kept', priority: 'Critical', file: 'admin-backend/test/unit/converted-sheet.test.js', evidence: EV.adminU }),
    C({ id: 'TC-CS-012', card: 'Empty', scenario: 'no converted leads', calc: 'header-only output', expected: 'header only', type: 'Edge', priority: 'Low', file: 'admin-backend/test/unit/converted-sheet.test.js', evidence: EV.adminU }),
  ] }] },
  { name: 'Admin Smoke+API', sections: [
    { name: 'Module load (unit)', cases: [
      C({ id: 'TC-SMK-001', card: 'converted-sync', scenario: 'loads + API', type: 'Smoke', expected: 'exports present', file: 'admin-backend/test/unit/module-smoke.test.js', evidence: EV.adminU }),
      C({ id: 'TC-SMK-002', card: 'pennovate-import', scenario: 'loads + API', type: 'Smoke', expected: 'exports present', file: 'admin-backend/test/unit/module-smoke.test.js', evidence: EV.adminU }),
      C({ id: 'TC-SMK-003', card: 'mcp-oauth', scenario: 'loads + router', type: 'Smoke', expected: 'router + verifier', file: 'admin-backend/test/unit/module-smoke.test.js', evidence: EV.adminU }),
    ] },
    { name: 'API integration (real app via Supertest, isolated vsl_test)', cases: [
      C({ id: 'TC-AB-INT-001', card: '/health', scenario: 'public health route', src: 'express', calc: 'app boots, 200', expected: 'ok=true, service=admin', type: 'Smoke', priority: 'High', file: 'admin-backend/test/integration/admin-api.test.js', evidence: EV.adminI }),
      C({ id: 'TC-AB-INT-002', card: '/api/admin', scenario: 'no token', src: 'auth middleware', calc: 'Bearer check', expected: '401 unauthorized', type: 'Authentication', priority: 'Critical', file: 'admin-backend/test/integration/admin-api.test.js', evidence: EV.adminI }),
      C({ id: 'TC-AB-INT-003', card: '/api/admin', scenario: 'wrong token', calc: 'Bearer check', expected: '401', type: 'Authentication', priority: 'Critical', file: 'admin-backend/test/integration/admin-api.test.js', evidence: EV.adminI }),
      C({ id: 'TC-AB-INT-004', card: '/api/admin/settings', scenario: 'correct admin token', calc: 'token === ADMIN_TOKEN → admin', expected: '200 + settings object', type: 'Authorization', priority: 'High', file: 'admin-backend/test/integration/admin-api.test.js', evidence: EV.adminI }),
      C({ id: 'TC-AB-INT-005', card: '/wa/conversations', scenario: 'authed DB read', src: 'wa_messages (vsl_test)', calc: 'query returns list', expected: 'empty list on empty DB', type: 'Integration', priority: 'High', file: 'admin-backend/test/integration/admin-api.test.js', evidence: EV.adminI }),
    ] },
  ] },
  // ---------------- funnel-backend ----------------
  { name: 'Funnel Backend', sections: [
    { name: 'Public landing API (real vsl_test)', cases: [
      C({ id: 'TC-FB-PUB-001', card: '/health', scenario: 'service up', expected: 'ok, service=funnel', type: 'Smoke', file: 'funnel-backend/test/integration/public.test.js', evidence: EV.fb }),
      C({ id: 'TC-FB-PUB-002', card: '/api/config', scenario: 'defaults, no settings', calc: 'revealSeconds default 900', expected: 'revealSeconds=900, null urls', file: 'funnel-backend/test/integration/public.test.js', evidence: EV.fb }),
      C({ id: 'TC-FB-PUB-003', card: '/api/testimonials', scenario: 'none seeded', expected: '[]', type: 'Edge', file: 'funnel-backend/test/integration/public.test.js', evidence: EV.fb }),
      C({ id: 'TC-FB-PUB-004', card: '/api/testimonials', scenario: 'funnel filter + sort', calc: 'WHERE funnel, ORDER BY sort_order', filt: 'funnel', expected: 'only paid, sorted', type: 'Data Integrity', priority: 'High', file: 'funnel-backend/test/integration/public.test.js', evidence: EV.fb }),
    ] },
    { name: 'Lead registration — Form 1 (real vsl_test)', cases: [
      C({ id: 'TC-FB-LEAD-001', card: 'POST /api/leads', scenario: 'no name/phone', expected: '400', type: 'Negative', priority: 'High', file: 'funnel-backend/test/integration/leads.test.js', evidence: EV.fb }),
      C({ id: 'TC-FB-LEAD-002', card: 'POST /api/leads', scenario: 'valid registration', calc: 'INSERT lead, phone PK', expected: 'exactly one row', priority: 'High', file: 'funnel-backend/test/integration/leads.test.js', evidence: EV.fb }),
      C({ id: 'TC-FB-LEAD-003', card: 'POST /api/leads', scenario: 're-register same phone', calc: 'ON CONFLICT upsert', expected: 'stays one row', type: 'Data Integrity', priority: 'High', file: 'funnel-backend/test/integration/leads.test.js', evidence: EV.fb }),
      C({ id: 'TC-FB-LEAD-004', card: 'POST /api/leads', scenario: 'first-touch landing kept', calc: 'COALESCE keeps first value', expected: 'not overwritten by blank', type: 'Data Integrity', priority: 'High', file: 'funnel-backend/test/integration/leads.test.js', evidence: EV.fb }),
    ] },
    { name: 'Razorpay webhook — signature gate (SECURITY)', cases: [
      C({ id: 'TC-FB-WH-001', card: 'POST /webhook', scenario: 'missing signature', calc: 'HMAC verify, timing-safe', expected: '400 invalid signature', type: 'Security', priority: 'Critical', file: 'funnel-backend/test/integration/webhook.test.js', evidence: EV.fb }),
      C({ id: 'TC-FB-WH-002', card: 'POST /webhook', scenario: 'valid signature passes', calc: 'correct HMAC → handler', expected: '200 (ignored: not our funnel)', type: 'Security', priority: 'High', file: 'funnel-backend/test/integration/webhook.test.js', evidence: EV.fb }),
      C({ id: 'TC-FB-WH-003', card: 'POST /webhook', scenario: 'tampered body / replay', calc: 'HMAC mismatch before any INSERT', filt: 'none', expected: '400 + NO payments row', type: 'Security', priority: 'Critical', file: 'funnel-backend/test/integration/webhook.test.js', evidence: EV.fb, notes: 'Replay-attack: inflated amount with stolen signature is rejected and leaves no trace' }),
    ] },
  ] },
  // ---------------- 199 + funnel2 (replicated) ----------------
  { name: '199 Funnel Backend', sections: [{ name: 'Public + Leads + Webhook gate (real vsl_test)', cases: [
    C({ id: 'TC-199-PUB-001', card: '/health', scenario: 'service up', type: 'Smoke', expected: 'ok', file: '199-funnel-backend/test/integration/public.test.js', evidence: EV.f199 }),
    C({ id: 'TC-199-PUB-002', card: '/api/config', scenario: 'defaults', expected: 'revealSeconds=900', file: '199-funnel-backend/test/integration/public.test.js', evidence: EV.f199 }),
    C({ id: 'TC-199-PUB-003', card: '/api/testimonials', scenario: 'none', type: 'Edge', expected: '[]', file: '199-funnel-backend/test/integration/public.test.js', evidence: EV.f199 }),
    C({ id: 'TC-199-PUB-004', card: '/api/testimonials', scenario: 'funnel filter+sort', type: 'Data Integrity', expected: 'only paid, sorted', file: '199-funnel-backend/test/integration/public.test.js', evidence: EV.f199 }),
    C({ id: 'TC-199-LEAD-001', card: 'POST /api/leads', scenario: 'no name/phone', type: 'Negative', expected: '400', file: '199-funnel-backend/test/integration/leads.test.js', evidence: EV.f199 }),
    C({ id: 'TC-199-LEAD-002', card: 'POST /api/leads', scenario: 'valid registration', expected: 'one row', file: '199-funnel-backend/test/integration/leads.test.js', evidence: EV.f199 }),
    C({ id: 'TC-199-LEAD-003', card: 'POST /api/leads', scenario: 're-register', type: 'Data Integrity', expected: 'upsert, one row', file: '199-funnel-backend/test/integration/leads.test.js', evidence: EV.f199 }),
    C({ id: 'TC-199-LEAD-004', card: 'POST /api/leads', scenario: 'first-touch kept', type: 'Data Integrity', expected: 'not overwritten', file: '199-funnel-backend/test/integration/leads.test.js', evidence: EV.f199 }),
    C({ id: 'TC-199-WH-001', card: 'POST /webhook', scenario: 'missing signature', type: 'Security', priority: 'Critical', expected: '400', file: '199-funnel-backend/test/integration/webhook.test.js', evidence: EV.f199 }),
    C({ id: 'TC-199-WH-003', card: 'POST /webhook', scenario: 'tampered/replay', type: 'Security', priority: 'Critical', expected: '400 + no payment', file: '199-funnel-backend/test/integration/webhook.test.js', evidence: EV.f199 }),
  ] }] },
  { name: 'Funnel2 Backend', sections: [{ name: 'Public + Leads + Webhook gate (real vsl_test)', cases: [
    C({ id: 'TC-F2-PUB-001', card: '/health', scenario: 'service up', type: 'Smoke', expected: 'ok', file: 'funnel2-backend/test/integration/public.test.js', evidence: EV.f2 }),
    C({ id: 'TC-F2-PUB-002', card: '/api/config', scenario: 'defaults', expected: 'revealSeconds=900', file: 'funnel2-backend/test/integration/public.test.js', evidence: EV.f2 }),
    C({ id: 'TC-F2-PUB-003', card: '/api/testimonials', scenario: 'none', type: 'Edge', expected: '[]', file: 'funnel2-backend/test/integration/public.test.js', evidence: EV.f2 }),
    C({ id: 'TC-F2-PUB-004', card: '/api/testimonials', scenario: 'funnel filter+sort', type: 'Data Integrity', expected: 'only paid, sorted', file: 'funnel2-backend/test/integration/public.test.js', evidence: EV.f2 }),
    C({ id: 'TC-F2-LEAD-001', card: 'POST /api/leads', scenario: 'no name/phone', type: 'Negative', expected: '400', file: 'funnel2-backend/test/integration/leads.test.js', evidence: EV.f2 }),
    C({ id: 'TC-F2-LEAD-002', card: 'POST /api/leads', scenario: 'valid registration', expected: 'one row', file: 'funnel2-backend/test/integration/leads.test.js', evidence: EV.f2 }),
    C({ id: 'TC-F2-LEAD-003', card: 'POST /api/leads', scenario: 're-register', type: 'Data Integrity', expected: 'upsert, one row', file: 'funnel2-backend/test/integration/leads.test.js', evidence: EV.f2 }),
    C({ id: 'TC-F2-LEAD-004', card: 'POST /api/leads', scenario: 'first-touch kept', type: 'Data Integrity', expected: 'not overwritten', file: 'funnel2-backend/test/integration/leads.test.js', evidence: EV.f2 }),
    C({ id: 'TC-F2-WH-001', card: 'POST /webhook', scenario: 'missing signature', type: 'Security', priority: 'Critical', expected: '400', file: 'funnel2-backend/test/integration/webhook.test.js', evidence: EV.f2 }),
    C({ id: 'TC-F2-WH-003', card: 'POST /webhook', scenario: 'tampered/replay', type: 'Security', priority: 'Critical', expected: '400 + no payment', file: 'funnel2-backend/test/integration/webhook.test.js', evidence: EV.f2 }),
  ] }] },
  // ---------------- frontends (component) ----------------
  { name: 'Admin Frontend (component)', sections: [
    { name: 'daterange utils (pure)', cases: [
      C({ id: 'TC-FE-ADMIN-001', card: 'isoOf/dateOf', scenario: 'round-trip', type: 'Unit', expected: 'stable iso↔date', file: 'admin-frontend/src/admin/adfarmer/lib/daterange.test.js', evidence: 'admin-frontend vitest — 17/17' }),
      C({ id: 'TC-FE-ADMIN-002', card: 'addDays', scenario: 'month boundary', type: 'Boundary', expected: 'rolls month', file: 'admin-frontend/src/admin/adfarmer/lib/daterange.test.js', evidence: 'admin-frontend vitest — 17/17' }),
      C({ id: 'TC-FE-ADMIN-003', card: 'addMonths/endOfMonth', scenario: 'day-clamp + non-leap Feb', type: 'Boundary', expected: 'Feb 28 clamp', file: 'admin-frontend/src/admin/adfarmer/lib/daterange.test.js', evidence: 'admin-frontend vitest — 17/17' }),
      C({ id: 'TC-FE-ADMIN-004', card: 'startOfWeek', scenario: 'lands on Sunday', type: 'Unit', expected: 'Sunday', file: 'admin-frontend/src/admin/adfarmer/lib/daterange.test.js', evidence: 'admin-frontend vitest — 17/17' }),
      C({ id: 'TC-FE-ADMIN-005', card: 'clamp', scenario: 'in/out of bounds', type: 'Boundary', expected: 'clamped', file: 'admin-frontend/src/admin/adfarmer/lib/daterange.test.js', evidence: 'admin-frontend vitest — 17/17' }),
      C({ id: 'TC-FE-ADMIN-006', card: 'daysBetween/countDays', scenario: 'exclusive vs inclusive', type: 'Unit', expected: 'off-by-one correct', file: 'admin-frontend/src/admin/adfarmer/lib/daterange.test.js', evidence: 'admin-frontend vitest — 17/17' }),
      C({ id: 'TC-FE-ADMIN-007', card: 'describeRange', scenario: 'all-time/single/span', type: 'Functional', expected: 'correct prose', file: 'admin-frontend/src/admin/adfarmer/lib/daterange.test.js', evidence: 'admin-frontend vitest — 17/17' }),
      C({ id: 'TC-FE-ADMIN-008', card: 'nextSelection', scenario: 'two-click picker + backward swap', type: 'Functional', expected: 'range normalized', file: 'admin-frontend/src/admin/adfarmer/lib/daterange.test.js', evidence: 'admin-frontend vitest — 17/17' }),
    ] },
    { name: 'say prose helpers (pure)', cases: [
      C({ id: 'TC-FE-ADMIN-009', card: 'listOf', scenario: 'grammatical list + custom join', type: 'Unit', expected: 'a, b and c', file: 'admin-frontend/src/admin/adfarmer/lib/say.test.js', evidence: 'admin-frontend vitest — 17/17' }),
      C({ id: 'TC-FE-ADMIN-010', card: 'count', scenario: 'pluralisation', type: 'Unit', expected: '1 lead / 2 leads', file: 'admin-frontend/src/admin/adfarmer/lib/say.test.js', evidence: 'admin-frontend vitest — 17/17' }),
      C({ id: 'TC-FE-ADMIN-011', card: 'spell', scenario: 'words 0–20 only', type: 'Boundary', expected: 'twenty-one→21', file: 'admin-frontend/src/admin/adfarmer/lib/say.test.js', evidence: 'admin-frontend vitest — 17/17' }),
      C({ id: 'TC-FE-ADMIN-012', card: 'sentence', scenario: 'caps / preposition / acronym casing', type: 'Functional', expected: 'correct casing', file: 'admin-frontend/src/admin/adfarmer/lib/say.test.js', evidence: 'admin-frontend vitest — 17/17' }),
    ] },
    { name: 'Select component (interactive)', cases: [
      C({ id: 'TC-FE-ADMIN-013', card: 'Select', scenario: 'selected label on trigger', type: 'Component', expected: 'shows current label', file: 'admin-frontend/src/admin/Select.test.jsx', evidence: 'admin-frontend vitest — 17/17' }),
      C({ id: 'TC-FE-ADMIN-014', card: 'Select', scenario: 'opens listbox', type: 'Component', expected: 'one option per child', file: 'admin-frontend/src/admin/Select.test.jsx', evidence: 'admin-frontend vitest — 17/17' }),
      C({ id: 'TC-FE-ADMIN-015', card: 'Select', scenario: 'onChange fires + closes', type: 'Component', expected: 'target.value emitted', file: 'admin-frontend/src/admin/Select.test.jsx', evidence: 'admin-frontend vitest — 17/17' }),
      C({ id: 'TC-FE-ADMIN-016', card: 'Select', scenario: 're-pick current value', type: 'Component', expected: 'onChange NOT fired', file: 'admin-frontend/src/admin/Select.test.jsx', evidence: 'admin-frontend vitest — 17/17' }),
      C({ id: 'TC-FE-ADMIN-017', card: 'Select', scenario: 'disabled stays closed', type: 'Component', expected: 'no open', file: 'admin-frontend/src/admin/Select.test.jsx', evidence: 'admin-frontend vitest — 17/17' }),
    ] },
  ] },
  { name: 'Funnel Frontends (component)', sections: [
    { name: 'funnel-frontend / 199 / funnel2 (identical landing components ×3)', cases: [
      C({ id: 'TC-FE-FUNNEL-001', card: 'CTAButton', scenario: 'renders label + stable id/class/type', type: 'Component', expected: 'correct markup', file: 'funnel-frontend/src/components/CTAButton.test.jsx', evidence: 'funnel-frontend vitest — 7/7' }),
      C({ id: 'TC-FE-FUNNEL-002', card: 'CTAButton', scenario: 'click dispatches open-booking {where}', type: 'Component', expected: 'CustomEvent fired', file: 'funnel-frontend/src/components/CTAButton.test.jsx', evidence: 'funnel-frontend vitest — 7/7' }),
      C({ id: 'TC-FE-FUNNEL-003', card: 'CTAButton', scenario: 'distinct ids primary vs final', type: 'Component', expected: 'unique ids', file: 'funnel-frontend/src/components/CTAButton.test.jsx', evidence: 'funnel-frontend vitest — 7/7' }),
      C({ id: 'TC-FE-FUNNEL-004', card: 'FAQ', scenario: 'heading + one <details> per item', type: 'Component', expected: 'all questions', file: 'funnel-frontend/src/components/FAQ.test.jsx', evidence: 'funnel-frontend vitest — 7/7' }),
      C({ id: 'TC-FE-FUNNEL-005', card: 'FAQ', scenario: 'all answers render', type: 'Component', expected: 'all bodies', file: 'funnel-frontend/src/components/FAQ.test.jsx', evidence: 'funnel-frontend vitest — 7/7' }),
      C({ id: 'TC-FE-FUNNEL-006', card: 'Qualify', scenario: 'for/not headings + footer', type: 'Component', expected: 'both sections', file: 'funnel-frontend/src/components/Qualify.test.jsx', evidence: 'funnel-frontend vitest — 7/7' }),
      C({ id: 'TC-FE-FUNNEL-007', card: 'Qualify', scenario: 'one <li> per point', type: 'Component', expected: 'correct counts', file: 'funnel-frontend/src/components/Qualify.test.jsx', evidence: 'funnel-frontend vitest — 7/7' }),
      C({ id: 'TC-FE-199-001..007', card: '199-funnel-frontend', scenario: 'same 7 component tests', type: 'Component', expected: '7/7 pass', file: '199-funnel-frontend/src/components/*.test.jsx', evidence: '199-funnel-frontend vitest — 7/7' }),
      C({ id: 'TC-FE-FUNNEL2-001..007', card: 'funnel2-frontend', scenario: 'same 7 component tests', type: 'Component', expected: '7/7 pass', file: 'funnel2-frontend/src/components/*.test.jsx', evidence: 'funnel2-frontend vitest — 7/7' }),
    ] },
  ] },
  // ---------------- aibot-backend ----------------
  { name: 'AI Bot Backend (pytest)', sections: [{ name: 'Pre-existing suite — wired into QA this run', cases: [
    C({ id: 'TC-AIBOT-SUITE', card: 'aibot-backend', scenario: '65 test files: db-query service, intent routing, PII/security guards, rate limiter, entity resolution, business-analysis, exports (docx/xlsx), timezone, schema snapshot, eval harness, load-test harness', src: 'aibot-backend/tests', calc: 'Gemini + DB mocked in-suite', filt: 'none', expected: 'all pass', type: 'Unit/Integration', priority: 'High', file: 'aibot-backend/tests/*.py', evidence: EV.aibot, notes: '1028 passed, 40 skipped. Run: cd aibot-backend && .venv/bin/pytest -q' }),
  ] }] },
  // ---------------- E2E ----------------
  { name: 'E2E (funnel stack)', sections: [{ name: 'Playwright chromium vs booted stack (vsl_test)', cases: [
    C({ id: 'TC-E2E-001', card: 'Landing page', scenario: 'renders with a CTA', type: 'E2E', priority: 'High', status: 'Blocked', actual: 'Rerun pending', approval: 'Approved', expected: 'CTA visible', file: 'e2e/funnel-stack.spec.js', evidence: 'stack booted OK; blocked only on chromium headless-shell download', notes: 'Re-run: PLAYWRIGHT_BROWSERS_PATH=/tmp/claude/ms-playwright NODE_PATH=admin-backend/node_modules playwright test -c e2e/playwright.config.js' }),
    C({ id: 'TC-E2E-002', card: '/api/config via browser', scenario: 'vite proxy → backend → vsl_test', type: 'E2E', priority: 'High', status: 'Blocked', actual: 'Rerun pending', approval: 'Approved', expected: 'revealSeconds=900', file: 'e2e/funnel-stack.spec.js', evidence: 'stack booted OK; blocked on browser binary' }),
    C({ id: 'TC-E2E-003', card: 'Booking CTA', scenario: 'opens registration form', type: 'E2E', priority: 'Medium', status: 'Blocked', actual: 'Rerun pending', approval: 'Approved', expected: 'phone field visible', file: 'e2e/funnel-stack.spec.js', evidence: 'stack booted OK; blocked on browser binary' }),
  ] }] },
  // ---------------- Deferred / not yet built ----------------
  { name: 'Planned (deferred)', sections: [{ name: 'Approved categories not yet implemented', cases: [
    plan({ id: 'TC-SB-001', card: 'Sales Board totals', scenario: 'leads/converted/CPL match independent DB count', src: 'funnelStageSql / REG_VISIT_CTE / PD_DATE', calc: 'canonical SQL', expected: 'matches dashboard', type: 'DB/Data-Integrity', priority: 'Critical', notes: 'Needs seeded vsl_test fixtures' }),
    plan({ id: 'TC-PAY-FULL', card: 'Payment→booking happy path', scenario: 'full captured-payment confirms lead + seat', expected: 'lead paid, slot confirmed', type: 'Integration', priority: 'Critical', notes: 'Needs seeded slots + Razorpay test-mode mocks' }),
    plan({ id: 'TC-MCP-001', card: 'MCP tools + OAuth', scenario: 'tool numbers match dashboards; PKCE flow', expected: 'match + token issued', type: 'Integration', priority: 'High' }),
    plan({ id: 'TC-A11Y-001', card: 'Accessibility', scenario: 'axe on admin + funnel pages', expected: 'no serious violations', type: 'Accessibility', priority: 'Medium', mode: 'Automated' }),
    plan({ id: 'TC-LOAD-001', card: 'Load/Stress', scenario: 'k6 on /api/leads + webhook', expected: 'p95 under target', type: 'Load', priority: 'Low', mode: 'Automated' }),
  ] }] },
]

const MANUAL = [
  { id: 'MT-001', page: 'Admin frontend', func: 'Dashboard cards visual', reason: 'Visual layout/readability needs human eyes', steps: 'Open each dashboard; check cards render, align, dark/light', expected: 'Clean, readable, no overflow', status: 'Not Run', comments: '', evidence: '' },
  { id: 'MT-002', page: 'Funnel checkout', func: 'Payment flow', reason: 'Real Razorpay UX on device', steps: 'Complete a test-mode checkout on mobile', expected: 'Payment success + lead created', status: 'Not Run', comments: '', evidence: '' },
  { id: 'MT-003', page: 'ChatGPT / Claude MCP', func: 'Connector end to end', reason: 'External client handshake', steps: 'Add connector, ask "converted this month"', expected: 'Correct live answer', status: 'Not Run', comments: '', evidence: '' },
  { id: 'MT-004', page: 'Converted sheet', func: 'Team edits survive sync', reason: 'Human-typed values over time', steps: 'Type Access Batch, wait a sync cycle', expected: 'Value preserved', status: 'Not Run', comments: '', evidence: '' },
  { id: 'MT-005', page: 'E2E funnel', func: 'Confirm Playwright run', reason: 'Browser binary finished downloading after the run', steps: 'Re-run e2e/playwright.config.js once chromium headless-shell is present', expected: '3/3 E2E pass', status: 'Not Run', comments: '', evidence: '' },
]

async function build() {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'senior-qa-pro'
  const headFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4C1D95' } }
  const headFont = { color: { argb: 'FFFFFFFF' }, bold: true }
  const sectFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEDE6FB' } }
  const wrap = { wrapText: true, vertical: 'top' }
  const allCases = PAGES.flatMap(p => p.sections.flatMap(s => s.cases.map(c => ({ ...c, page: p.name }))))
  const nPass = allCases.filter(c => c.status === 'Pass').length
  const nBlock = allCases.filter(c => c.status === 'Blocked').length
  const nPlan = allCases.filter(c => c.status === 'Not Run').length

  const ov = wb.addWorksheet('Project Overview')
  ov.addRow(['Field', 'Value']); ov.getRow(1).eachCell(c => { c.fill = headFill; c.font = headFont })
  for (const [k, v] of [
    ['Project', 'Mhs-vsl-app (VSL CRM) — all apps'], ['Generated', '2026-11-09'],
    ['Apps covered', '9 of 9 code apps (admin/3 funnel backends, aibot, 4 frontends)'],
    ['Automated tests passing', '1117 (incl. aibot 1028, admin 20, 3 funnel backends 31, 4 frontends 38)'],
    ['Workbook-tracked cases passing', String(nPass)],
    ['E2E blocked (rerun pending browser)', String(nBlock)],
    ['Deferred (not yet built)', String(nPlan)],
    ['Manual checks', String(MANUAL.length)],
    ['Isolated test DB', 'vsl_test — local socket cluster from prod schema dump; NEVER production'],
    ['Release readiness', 'CONDITIONALLY READY — see Release Readiness tab'],
  ]) ov.addRow([k, v])
  ov.getColumn(1).width = 36; ov.getColumn(2).width = 72; ov.views = [{ state: 'frozen', ySplit: 1 }]

  for (const page of PAGES) {
    const ws = wb.addWorksheet(page.name.slice(0, 31))
    ws.addRow(COLS); ws.getRow(1).eachCell(c => { c.fill = headFill; c.font = headFont; c.alignment = wrap })
    for (const sec of page.sections) {
      const sr = ws.addRow([sec.name]); ws.mergeCells(sr.number, 1, sr.number, COLS.length)
      sr.getCell(1).fill = sectFill; sr.getCell(1).font = { bold: true, color: { argb: 'FF3B0764' } }
      for (const c of sec.cases) {
        ws.addRow([c.id, c.card, c.value, c.src, c.calc, c.filt, c.status, c.notes,
          c.scenario, c.expected, c.type, c.priority, c.mode, c.actual, c.evidence, c.file, c.approval])
          .eachCell(cell => { cell.alignment = wrap })
      }
    }
    WIDTH.forEach((w, i) => { ws.getColumn(i + 1).width = w })
    ws.views = [{ state: 'frozen', ySplit: 1 }]
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLS.length } }
    const statusCol = REF.indexOf('Status') + 1
    for (let r = 2; r <= ws.rowCount; r++) {
      const cell = ws.getCell(r, statusCol)
      if (['Pass', 'Fail', 'Blocked', 'Not Run'].includes(cell.value)) {
        cell.dataValidation = { type: 'list', allowBlank: true, formulae: ['"Pass,Fail,Blocked,Not Run"'] }
        const map = { Pass: 'FFC6EFCE', Fail: 'FFFFC7CE', Blocked: 'FFFFEB9C', 'Not Run': 'FFE7E6E6' }
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: map[cell.value] } }
      }
    }
  }

  const simple = (title, headers, rows, widths) => {
    const ws = wb.addWorksheet(title)
    ws.addRow(headers); ws.getRow(1).eachCell(c => { c.fill = headFill; c.font = headFont; c.alignment = wrap })
    rows.forEach(r => ws.addRow(r).eachCell(c => { c.alignment = wrap }))
    ;(widths || headers.map(() => 24)).forEach((w, i) => { ws.getColumn(i + 1).width = w })
    ws.views = [{ state: 'frozen', ySplit: 1 }]
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headers.length } }
    return ws
  }

  simple('Automated Test Summary', ['TC ID', 'Page', 'Scenario', 'Type', 'Status', 'Actual', 'Test File'],
    allCases.filter(c => c.mode === 'Automated').map(c => [c.id, c.page, c.scenario, c.type, c.status, c.actual, c.file]),
    [18, 24, 40, 18, 11, 16, 40])
  simple('Manual Testing Checklist', ['Test ID', 'Page', 'Functionality', 'Reason for Manual', 'Steps', 'Expected', 'Status', 'Comments', 'Evidence'],
    MANUAL.map(m => [m.id, m.page, m.func, m.reason, m.steps, m.expected, m.status, m.comments, m.evidence]),
    [12, 18, 26, 26, 34, 28, 11, 20, 16])
  simple('Bug Report', ['Bug ID', 'TC ID', 'Module', 'Severity', 'Expected', 'Actual', 'Repro', 'Root Cause', 'Fix', 'Status'],
    [], [12, 12, 18, 12, 28, 28, 30, 26, 26, 12])
  simple('Approval History', ['Date', 'Action', 'Details'],
    [['2026-11-09', 'Created /senior-qa-pro skill; scope=full; categories=all; tools=vitest+supertest+playwright', 'approved'],
     ['2026-11-09', 'Chunk A: admin-backend unit tests (DB mocked) + workbook + manifest + pre-push hook', '15/15 passed'],
     ['2026-11-09', '"finish all" → "just finish it yourself": extend to every app', 'aibot 1028, 3 funnel backends + admin integration on isolated vsl_test, 4 frontends 38, E2E specs, extended pre-push gate'],
    ], [16, 54, 44])
  simple('Coverage Summary', ['App / Page', 'Cases', 'Pass', 'Blocked', 'Deferred', 'Runner'],
    PAGES.map(p => { const cs = p.sections.flatMap(s => s.cases); return [p.name, cs.length,
      cs.filter(c => c.status === 'Pass').length, cs.filter(c => c.status === 'Blocked').length,
      cs.filter(c => c.status === 'Not Run').length, cs[0] && cs[0].evidence ? cs[0].evidence.split(' —')[0] : ''] }),
    [30, 10, 8, 10, 10, 30])
  const rr = simple('Release Readiness', ['Verdict', 'Reason'], [['CONDITIONALLY READY',
    'Every app in the folder now has an automated suite that executes GREEN against an isolated test DB (never production): aibot 1028, admin-backend 20 (unit+integration), the three funnel backends 31 (incl. a webhook replay-attack security test), and the four frontends 38. CONDITIONS before calling it READY: (1) the 3 E2E tests need a re-run — they were blocked only by the chromium headless-shell still downloading, the stack itself booted fine; (2) 5 manual checks are human-only and Not Run; (3) coverage is representative of high-value paths, NOT exhaustive per-endpoint (admin-backend has 133 endpoints; 5 are integration-tested); (4) the test DB is an ephemeral local cluster — provision a persistent/CI one and wire the suites into deploy.yml; (5) optional categories (a11y, visual, Lighthouse, k6, ZAP) are approved but not built. 100% of implemented tests passing does NOT mean the app is bug-free.']], [26, 110])
  rr.getRow(2).eachCell(c => { c.alignment = wrap })

  const out = path.join(__dirname, 'Functionality_Test_Cases.xlsx')
  await wb.xlsx.writeFile(out)
  console.log('wrote', out, '-', PAGES.length, 'module sheets + 7 summary sheets;', nPass, 'pass,', nBlock, 'blocked,', nPlan, 'deferred')
}
build().catch(e => { console.error(e); process.exit(1) })
