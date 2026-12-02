import express from 'express'
import crypto from 'node:crypto'
import { query } from '../db.js'
import { ah } from '../lib/ah.js'

// ============================================================
// OAuth 2.1 for the MCP server — so ChatGPT (which only offers "OAuth" or
// "No authentication" when adding a connector) can connect. The flow is gated by
// the SAME API key the server already uses: the authorize page asks the person to
// paste their vsl_ro_… key, and only a valid key issues a token. So the security
// model is unchanged — OAuth is just the envelope ChatGPT requires.
//
//   discovery  GET /.well-known/oauth-protected-resource   (what/where the AS is)
//              GET /.well-known/oauth-authorization-server  (RFC 8414 metadata)
//   register   POST /api/mcp/oauth/register                 (dynamic client reg)
//   authorize  GET/POST /api/mcp/oauth/authorize            (paste key → code)
//   token      POST /api/mcp/oauth/token                    (code/refresh → token)
//
// Access tokens (vsl_at_…) map to an api_key; the MCP endpoint accepts either a
// raw vsl_ro_ key (Claude) or a vsl_at_ access token (ChatGPT via OAuth).
// ============================================================

const KEY_PREFIX = 'vsl_ro_'
const AT_PREFIX = 'vsl_at_'
const RT_PREFIX = 'vsl_rt_'
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex')
const rand = (p) => p + crypto.randomBytes(32).toString('base64url')
const ACCESS_TTL_S = 30 * 24 * 3600
const REFRESH_TTL_S = 120 * 24 * 3600
const CODE_TTL_MS = 5 * 60 * 1000

let _ready = null
export function ensureOAuthTables() {
  if (!_ready) {
    _ready = query(`CREATE TABLE IF NOT EXISTS oauth_clients (
        client_id TEXT PRIMARY KEY, client_name TEXT, redirect_uris TEXT[] NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
      .then(() => query(`CREATE TABLE IF NOT EXISTS oauth_tokens (
        token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL, api_key_id INT NOT NULL, client_id TEXT,
        refresh_hash TEXT, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS oauth_tokens_exp_idx ON oauth_tokens (expires_at)`))
      .catch((e) => { _ready = null; throw e })
  }
  return _ready
}

// Auth codes are short-lived and single-use → in memory is fine (lost on restart,
// which only means a half-finished sign-in must be retried).
const codes = new Map()
const pruneCodes = () => { const now = Date.now(); for (const [k, v] of codes) if (v.exp < now) codes.delete(k) }

const baseUrl = (req) => `${(req.headers['x-forwarded-proto'] || req.protocol || 'https')}://${req.headers.host}`
const MCP_PATH = '/api/mcp'

// Accept an access token issued here; returns the backing api_keys row or null.
export async function verifyOAuthToken(token) {
  if (!token || !token.startsWith(AT_PREFIX)) return null
  await ensureOAuthTables()
  const { rows: [t] } = await query(
    `SELECT k.id, k.name FROM oauth_tokens o JOIN api_keys k ON k.id = o.api_key_id
      WHERE o.token_hash = $1 AND o.kind = 'access' AND o.expires_at > now() AND k.revoked_at IS NULL`,
    [hash(token)])
  return t || null
}

// ---- discovery metadata ---------------------------------------------------
export function mountOAuthWellKnown(app) {
  // RFC 9728 — points the client at the authorization server for this resource.
  const protectedResource = (req, res) => res.json({
    resource: `${baseUrl(req)}${MCP_PATH}`,
    authorization_servers: [baseUrl(req)],
    bearer_methods_supported: ['header'],
    scopes_supported: ['crm.read'],
  })
  app.get('/.well-known/oauth-protected-resource', protectedResource)
  app.get('/.well-known/oauth-protected-resource/api/mcp', protectedResource)
  // RFC 8414 — authorization server metadata.
  const asMeta = (req, res) => { const b = baseUrl(req); res.json({
    issuer: b,
    authorization_endpoint: `${b}/api/mcp/oauth/authorize`,
    token_endpoint: `${b}/api/mcp/oauth/token`,
    registration_endpoint: `${b}/api/mcp/oauth/register`,
    scopes_supported: ['crm.read'],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  }) }
  app.get('/.well-known/oauth-authorization-server', asMeta)
  app.get('/.well-known/oauth-authorization-server/api/mcp', asMeta)
}

// ---- the authorization server endpoints (mounted at /api/mcp/oauth) --------
export const oauthRouter = express.Router()
// /token and the authorize form post arrive as x-www-form-urlencoded; /register
// as JSON. Parse both here (the app-level json parser handles the JSON case).
oauthRouter.use(express.urlencoded({ extended: false }))
oauthRouter.use(express.json())

// Dynamic client registration (RFC 7591) — ChatGPT registers itself, no secret.
oauthRouter.post('/register', ah(async (req, res) => {
  await ensureOAuthTables()
  const uris = Array.isArray(req.body?.redirect_uris) ? req.body.redirect_uris.filter((u) => typeof u === 'string').slice(0, 10) : []
  if (!uris.length) return res.status(400).json({ error: 'invalid_redirect_uri', error_description: 'redirect_uris is required' })
  const clientId = 'vslc_' + crypto.randomBytes(16).toString('hex')
  await query('INSERT INTO oauth_clients (client_id, client_name, redirect_uris) VALUES ($1, $2, $3)',
    [clientId, String(req.body?.client_name || 'MCP client').slice(0, 120), uris])
  res.status(201).json({
    client_id: clientId, client_id_issued_at: Math.floor(Date.now() / 1000),
    redirect_uris: uris, token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
  })
}))

const PAGE = (msg, hidden, err) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect VSL CRM</title><style>
:root{color-scheme:light dark}body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#f6f4fb;color:#241445;margin:0;display:grid;place-items:center;min-height:100vh}
@media(prefers-color-scheme:dark){body{background:#120d1f;color:#ece6fb}}
.card{background:#fff;border-radius:16px;padding:28px;width:min(400px,92vw);box-shadow:0 20px 60px rgba(46,16,101,.25)}
@media(prefers-color-scheme:dark){.card{background:#1c1530}}
h1{font-size:1.2rem;margin:0 0 6px}p{color:#6b5f88;font-size:.9rem;margin:0 0 16px}
@media(prefers-color-scheme:dark){p{color:#a99ccb}}
label{font-size:.8rem;font-weight:600;display:block;margin-bottom:6px}
input{width:100%;box-sizing:border-box;padding:11px 12px;border:1px solid #ddd5ef;border-radius:10px;font-size:.95rem;font-family:ui-monospace,monospace;background:transparent;color:inherit}
button{width:100%;margin-top:14px;padding:12px;border:0;border-radius:10px;background:#5b21b6;color:#fff;font-size:.95rem;font-weight:600;cursor:pointer}
.err{color:#be123c;font-size:.85rem;margin:10px 0 0}.ok{font-size:.78rem;color:#6b5f88;margin-top:14px}
</style></head><body><div class="card"><h1>Connect VSL CRM</h1>
<p>${msg}</p><form method="POST" action="/api/mcp/oauth/authorize">
<label>API key</label><input name="api_key" type="password" placeholder="vsl_ro_…" autocomplete="off" autofocus required>
${hidden}${err ? `<p class="err">${err}</p>` : ''}<button type="submit">Authorize</button>
<p class="ok">Read-only access. The app that asked for this will be able to read CRM data, not change it.</p>
</form></div></body></html>`

// Every field validAuthorize needs, carried through the form so the POST is a
// complete authorize request (not just the pasted key).
const hiddenFields = (v) => Object.entries({
  client_id: v.clientId, redirect_uri: v.redirectUri, response_type: 'code',
  code_challenge: v.challenge, code_challenge_method: 'S256', state: v.state, scope: v.scope,
}).map(([k, val]) => `<input type="hidden" name="${k}" value="${String(val).replace(/"/g, '&quot;')}">`).join('')

function validAuthorize(q) {
  const clientId = String(q.client_id || '')
  const redirectUri = String(q.redirect_uri || '')
  const challenge = String(q.code_challenge || '')
  if (!clientId || !redirectUri) return { error: 'invalid_request' }
  if (String(q.response_type || '') !== 'code') return { error: 'unsupported_response_type' }
  if (!challenge || String(q.code_challenge_method || '') !== 'S256') return { error: 'invalid_request', desc: 'PKCE S256 required' }
  return { clientId, redirectUri, challenge, state: String(q.state || ''), scope: String(q.scope || 'crm.read') }
}

oauthRouter.get('/authorize', ah(async (req, res) => {
  await ensureOAuthTables()
  const v = validAuthorize(req.query)
  if (v.error) return res.status(400).send(`${v.error}: ${v.desc || 'bad authorize request'}`)
  const { rows: [client] } = await query('SELECT redirect_uris FROM oauth_clients WHERE client_id = $1', [v.clientId])
  if (!client || !client.redirect_uris.includes(v.redirectUri)) return res.status(400).send('invalid_client or redirect_uri')
  const hidden = hiddenFields(v)
  res.set('Content-Type', 'text/html').send(PAGE('Paste your VSL CRM API key to let this app read your CRM data.', hidden, ''))
}))

oauthRouter.post('/authorize', ah(async (req, res) => {
  await ensureOAuthTables(); pruneCodes()
  const v = validAuthorize(req.body)
  if (v.error) return res.status(400).send(`${v.error}`)
  const { rows: [client] } = await query('SELECT redirect_uris FROM oauth_clients WHERE client_id = $1', [v.clientId])
  if (!client || !client.redirect_uris.includes(v.redirectUri)) return res.status(400).send('invalid_client or redirect_uri')
  const key = String(req.body?.api_key || '').trim()
  const hidden = hiddenFields(v)
  if (!key.startsWith(KEY_PREFIX)) return res.set('Content-Type', 'text/html').send(PAGE('Paste your VSL CRM API key.', hidden, 'That does not look like a vsl_ro_ key.'))
  const { rows: [k] } = await query('SELECT id FROM api_keys WHERE key_hash = $1 AND revoked_at IS NULL', [hash(key)])
  if (!k) return res.set('Content-Type', 'text/html').send(PAGE('Paste your VSL CRM API key.', hidden, 'That key is not valid or has been revoked.'))
  const code = crypto.randomBytes(24).toString('base64url')
  codes.set(code, { clientId: v.clientId, redirectUri: v.redirectUri, challenge: v.challenge, apiKeyId: k.id, exp: Date.now() + CODE_TTL_MS })
  const u = new URL(v.redirectUri)
  u.searchParams.set('code', code)
  if (v.state) u.searchParams.set('state', v.state)
  res.redirect(302, u.toString())
}))

oauthRouter.post('/token', ah(async (req, res) => {
  await ensureOAuthTables(); pruneCodes()
  const grant = String(req.body?.grant_type || '')
  const issue = async (apiKeyId, clientId) => {
    const access = rand(AT_PREFIX); const refresh = rand(RT_PREFIX)
    await query(`INSERT INTO oauth_tokens (token_hash, kind, api_key_id, client_id, refresh_hash, expires_at)
                 VALUES ($1,'access',$2,$3,$4, now() + ($5 || ' seconds')::interval)`,
      [hash(access), apiKeyId, clientId || null, hash(refresh), String(ACCESS_TTL_S)])
    await query(`INSERT INTO oauth_tokens (token_hash, kind, api_key_id, client_id, expires_at)
                 VALUES ($1,'refresh',$2,$3, now() + ($4 || ' seconds')::interval)`,
      [hash(refresh), apiKeyId, clientId || null, String(REFRESH_TTL_S)])
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: 'crm.read' }
  }
  if (grant === 'authorization_code') {
    const code = String(req.body?.code || '')
    const verifier = String(req.body?.code_verifier || '')
    const c = codes.get(code)
    if (!c || c.exp < Date.now()) return res.status(400).json({ error: 'invalid_grant' })
    codes.delete(code) // single use
    if (String(req.body?.redirect_uri || '') !== c.redirectUri || String(req.body?.client_id || '') !== c.clientId)
      return res.status(400).json({ error: 'invalid_grant' })
    const computed = crypto.createHash('sha256').update(verifier).digest('base64url')
    if (!verifier || computed !== c.challenge) return res.status(400).json({ error: 'invalid_grant', error_description: 'PKCE check failed' })
    return res.json(await issue(c.apiKeyId, c.clientId))
  }
  if (grant === 'refresh_token') {
    const rt = String(req.body?.refresh_token || '')
    const { rows: [r] } = await query(
      `SELECT api_key_id, client_id FROM oauth_tokens WHERE token_hash = $1 AND kind = 'refresh' AND expires_at > now()`, [hash(rt)])
    if (!r) return res.status(400).json({ error: 'invalid_grant' })
    const ok = await query('SELECT 1 FROM api_keys WHERE id = $1 AND revoked_at IS NULL', [r.api_key_id])
    if (!ok.rowCount) return res.status(400).json({ error: 'invalid_grant' })
    return res.json(await issue(r.api_key_id, r.client_id))
  }
  res.status(400).json({ error: 'unsupported_grant_type' })
}))
