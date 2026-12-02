import express from 'express'
import crypto from 'node:crypto'
import rateLimit from 'express-rate-limit'
import { query } from '../db.js'
import { ah } from '../lib/ah.js'
import { ensureApiKeys } from './external.js'
import { verifyOAuthToken } from './mcp-oauth.js'
import { TOOLS, ToolError } from './mcp-tools.js'

// ============================================================
// MCP server — /api/mcp
// A Model Context Protocol endpoint so a Claude account (or any MCP client) can
// ask this CRM questions in natural language. READ-ONLY: no write tools.
// Auth is the same API key the external /api/v1 uses
// (Authorization: Bearer vsl_ro_… or X-API-Key). Transport: stateless
// Streamable HTTP (one JSON-RPC exchange per POST), so it serves many Claude
// accounts at once — each connects with its own key.
//
// The metric tools call the CRM's OWN dashboard endpoints (via callAdmin), so
// their numbers match the Sales Board / Fixed Appointments pages exactly rather
// than re-deriving the metric a second, divergent way.
// ============================================================

const KEY_PREFIX = 'vsl_ro_'
const hashKey = (k) => crypto.createHash('sha256').update(k).digest('hex')
const SERVER = { name: 'vsl-crm', version: '2.0.0' }
const PROTO = ['2025-06-18', '2025-03-26', '2024-11-05']

// Tools live in mcp-tools.js. Every tool is read-only (readOnlyHint), so
// ChatGPT / Claude never ask to "confirm a write" before calling one.
const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]))
const TOOL_LIST = TOOLS.map(({ name, description, inputSchema }) => ({
  name, description, inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
}))

// Never hand secrets or bulky machine fields to a model, whatever a tool returns.
const DROP = new Set(['password', 'password_hash', 'pass_hash', 'token', 'secret', 'key_hash', 'raw_payload',
  'client_ip', 'client_user_agent', 'ip', 'user_agent', 'fbp', 'fbc', 'photo', 'photoSquare', 'application_event_id'])
function scrub(v) {
  if (Array.isArray(v)) return v.map(scrub)
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    const o = {}
    for (const [k, x] of Object.entries(v)) if (!DROP.has(k)) o[k] = scrub(x)
    return o
  }
  return v
}

// Clients cap one tool result (Claude Code ~25k tokens by default), so keep a
// result under MAX_CHARS: halve the biggest list until it fits and say so, which
// tells the model to page with offset/limit instead of silently losing rows.
const MAX_CHARS = 90000
function biggestArray(node, best = { arr: null, size: 0 }) {
  if (Array.isArray(node)) {
    const size = JSON.stringify(node).length
    if (node.length > 1 && size > best.size) { best.arr = node; best.size = size }
    node.forEach((x) => biggestArray(x, best))
  } else if (node && typeof node === 'object') Object.values(node).forEach((x) => biggestArray(x, best))
  return best
}
function fit(value) {
  let text = JSON.stringify(value)
  if (text.length <= MAX_CHARS) return text
  const copy = JSON.parse(text)
  const cut = new Map() // array → its original length
  for (let i = 0; i < 20 && text.length > MAX_CHARS; i++) {
    const { arr } = biggestArray(copy)
    if (!arr) break
    if (!cut.has(arr)) cut.set(arr, arr.length)
    arr.length = Math.ceil(arr.length / 2)
    text = JSON.stringify(copy)
  }
  // A paged list that got shortened: correct its paging fields, so the model's
  // next page starts right after the last row it actually received.
  for (const [arr, was] of cut) {
    if (copy.shown === was && Number.isInteger(copy.offset)) {
      copy.shown = arr.length
      copy.hasMore = true
      copy.nextOffset = copy.offset + arr.length
    }
  }
  copy._truncated = 'Result was too large, so the longest list was shortened. Continue with offset = nextOffset, or ask for a smaller limit.'
  text = JSON.stringify(copy)
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}…` : text
}

// ---- JSON-RPC / Streamable HTTP plumbing ----------------------------------
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })
const rpcOk = (id, result) => ({ jsonrpc: '2.0', id, result })

async function handleRpc(msg, ctx) {
  const { id, method, params } = msg || {}
  const isNotification = id === undefined || id === null
  try {
    if (method === 'initialize') {
      const want = params?.protocolVersion
      const proto = PROTO.includes(want) ? want : PROTO[0]
      return rpcOk(id, { protocolVersion: proto, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER, instructions: INSTRUCTIONS })
    }
    if (method === 'ping') return rpcOk(id, {})
    if (method === 'notifications/initialized' || method?.startsWith('notifications/')) return null
    if (method === 'tools/list') return rpcOk(id, { tools: TOOL_LIST })
    if (method === 'tools/call') {
      const tool = TOOL_MAP.get(params?.name)
      if (!tool) return rpcError(id, -32602, `unknown tool "${params?.name}"`)
      try {
        const out = await tool.run(params?.arguments || {}, ctx)
        const text = out.text != null ? out.text : fit(scrub(out.json))
        return rpcOk(id, { content: [{ type: 'text', text }] })
      } catch (e) {
        // A tool failure goes back as a RESULT the model can read and act on
        // (wrong funnel name, bad date …), not as a protocol error.
        const msgText = e instanceof ToolError ? e.message : `The tool failed: ${e.message}`
        return rpcOk(id, { content: [{ type: 'text', text: msgText }], isError: true })
      }
    }
    if (isNotification) return null
    return rpcError(id, -32601, `method not found: ${method}`)
  } catch (e) {
    if (isNotification) return null
    return rpcError(id, -32603, `internal error: ${e.message}`)
  }
}

const INSTRUCTIONS = [
  'Read-only access to the VSL / Doctor Farmer CRM (leads, calls, notes, appointments, conversions, payments, ads, WhatsApp, team, audit log).',
  'Dates are IST calendar days, YYYY-MM-DD (or YYYY-MM for a month). Phones are Indian 10-digit numbers.',
  'Funnels: all | paid | 199 | 199-mnj | 50 | 50-organic | free | pennovate | incoming.',
  'The summary tools return the same numbers as the matching app page. Lists are paged: check hasMore and ask again with offset.',
  'For one person use lead_details; to browse use list_leads; for headline numbers use sales_summary / analytics_summary.',
].join(' ')

export const mcpRouter = express.Router()

mcpRouter.use(rateLimit({ windowMs: 60000, max: 120, standardHeaders: true, legacyHeaders: false }))

// Auth: a raw vsl_ro_ API key (Claude / direct) OR an OAuth access token
// (ChatGPT, via mcp-oauth.js). On 401 we point MCP clients at the OAuth
// discovery document so an OAuth client knows how to authenticate.
mcpRouter.use(ah(async (req, res, next) => {
  const raw = String(req.headers['x-api-key'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '')).trim()
  const unauth = () => {
    const meta = `${(req.headers['x-forwarded-proto'] || req.protocol || 'https')}://${req.headers.host}/.well-known/oauth-protected-resource`
    res.set('WWW-Authenticate', `Bearer resource_metadata="${meta}"`)
    return res.status(401).json({ error: 'missing or invalid credentials' })
  }
  if (!raw) return unauth()
  let k = null
  if (raw.startsWith(KEY_PREFIX)) {
    await ensureApiKeys()
    k = (await query('SELECT id, name FROM api_keys WHERE key_hash=$1 AND revoked_at IS NULL', [hashKey(raw)])).rows[0] || null
  } else {
    k = await verifyOAuthToken(raw)
  }
  if (!k) return unauth()
  req.apiKey = k
  query('UPDATE api_keys SET last_used_at=now() WHERE id=$1', [k.id]).catch(() => {})
  next()
}))

// Per-request context for tools: the public base URL (search/fetch links).
const ctxOf = (req) => ({ baseUrl: `${req.headers['x-forwarded-proto'] || req.protocol || 'https'}://${req.headers.host}`, apiKey: req.apiKey })

// Streamable HTTP: the client POSTs JSON-RPC; we answer with a single JSON body.
mcpRouter.post('/', ah(async (req, res) => {
  const body = req.body
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handleRpc(m, ctxOf(req))))).filter(Boolean)
    return out.length ? res.json(out) : res.status(202).end()
  }
  const out = await handleRpc(body, ctxOf(req))
  if (!out) return res.status(202).end()
  res.json(out)
}))

// No server-initiated streaming and no sessions to end.
mcpRouter.get('/', (_req, res) => res.status(405).set('Allow', 'POST').json({ error: 'use POST for MCP' }))
mcpRouter.delete('/', (_req, res) => res.status(200).end())
