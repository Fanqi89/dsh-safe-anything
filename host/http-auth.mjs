// dsh-safe-anything — management HTTP authentication.
//
// The plugin registers exact routes on DSH's host Web server. That carrier performs no
// authentication of its own ("route owners such as dsh-client-connection enforce their own request
// policy"), so every `/dsh-safe-anything/api/*` route is guarded here, in four layers:
//
//   1. Host fence — the Host header must be loopback, unless the row config widens it
//      (`allowNonLoopback` + `trustedHosts`). Blocks DNS rebinding.
//   2. Origin fence — a browser Origin must equal the request authority and stay local;
//      cross-site requests are refused before any work happens (CSRF). Non-browser clients send no
//      Origin and fall through to the Bearer check.
//   3. DSH session admission — three mechanisms, chosen by what the running DSH offers:
//        * Route auth (`auth` on the route; `safeRouteAuth` / `TOKEN_ROUTE_AUTH` below). Current
//          DSH decides browser sessions in the `webserver/authorize` waterfall
//          (connection.authentication), and a missing listener denies with 503, so `required`
//          fails closed on its own. Handlers must NOT call into that service there: it is
//          inject-only. `safeRouteAuth` marks browser requests `required` and local CLI requests
//          `anonymous`; the Bearer token below still gates the latter.
//        * `connection.admit()` / `connection.authentication.authenticate()` — current DSH's
//          credential registry. `confirmDshSession` requires a live Peer from one of them.
//        * `connection.requestRejection()` — DSH <= 0.2.1-rc.5 have no route-level auth, so the
//          browser session gate runs inside the handler when that hook exists.
//   4. Bearer token — this plugin's own random per-process token, required on every management
//      request (the token route itself needs only the DSH session).
//
// The token route is `required` for DSH session admission and additionally re-confirms the session
// in the handler (`requireSession`). Both must pass: it mints a credential, so it must never answer
// a caller whose DSH session cannot be established — including on a carrier that ignores the route
// `auth` key and exposes no connection hook (that case answers `401`, not a token). Local CLI
// clients read `<root>/http.token` (0600) instead of calling the route.

import fs from 'node:fs'
import path from 'node:path'
import { randomBytes, timingSafeEqual } from 'node:crypto'

/** DSH session admission for the token route: browsers only, never anonymous. */
export const TOKEN_ROUTE_AUTH = 'required'

/** One header value, normalized to a string (arrays are joined, names are case-insensitive). */
export function headerOf(headers, name) {
  if (!headers) return undefined
  const wanted = name.toLowerCase()
  let value = headers[name]
  if (value === undefined) value = headers[wanted]
  if (value === undefined) {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === wanted) { value = headers[key]; break }
    }
  }
  if (Array.isArray(value)) return value.join(', ')
  return typeof value === 'string' ? value : undefined
}

/**
 * DSH route-auth rule: browser sessions are admitted by the `webserver/authorize` waterfall,
 * local CLI clients are anonymous and stay gated by the Bearer token.
 */
export function safeRouteAuth(request) {
  const headers = request?.headers
  const site = headerOf(headers, 'sec-fetch-site')
  if (site !== undefined) return site === 'none' ? 'anonymous' : 'required'
  if (headerOf(headers, 'origin') !== undefined || headerOf(headers, 'referer') !== undefined) return 'required'
  return 'anonymous'
}

/** Browser-originated request? A page fetch carries Sec-Fetch-*; navigation is `none`. */
export function isBrowserRequest(req) {
  const site = headerOf(req.headers, 'sec-fetch-site')
  if (site !== undefined) return site !== 'none'
  return headerOf(req.headers, 'origin') !== undefined || headerOf(req.headers, 'referer') !== undefined
}

/**
 * Ask the DSH connection service to admit a browser request, when that hook exists.
 * DSH <= 0.2.1-rc.5 expose `requestRejection()`; current DSH removed it and enforces the same
 * decision through route auth before the handler runs.
 */
export function connectionRejection(connection, headers) {
  if (!connection || typeof connection.requestRejection !== 'function') return undefined
  try {
    const rejection = connection.requestRejection({ headers })
    return rejection === 401 || rejection === 403 ? rejection : undefined
  } catch {
    return undefined
  }
}

/**
 * The most privileged DSH context reachable from ours. Cordis services are read through inject-checked
 * proxies, so `connection.admit()` throws `cannot get property "connection.authentication" without
 * inject` when called from a Context that never injected that service — even though this plugin's side
 * of the call is fine. Reading the connection service from the root Context (its own Proxy simply
 * forwards `get`) lets the admission chain touch its own dependencies. Falls back to our context.
 */
export function privilegedContext(ctx) {
  try {
    const root = ctx?.[Symbol.for('cordis.root')]
    if (root !== undefined && root !== null) return root
  } catch { /* no root symbol: use the caller's context */ }
  return ctx
}

/**
 * Positively confirm a DSH session for one request. Fail-closed by construction: the only
 * acceptable answer is a live DSH Peer (or an explicit "no rejection" from a line that enforces
 * admission in the handler). Every other outcome — an unavailable hook, a thrown verifier, an
 * aborted or missing peer, an unknown rejection — refuses the request.
 *
 * The token route must never mint a credential for a caller whose DSH session cannot be
 * established: on a build that answers `admit()` with a rejection, or that exposes none of these
 * hooks at all, the answer is `401` rather than a token.
 *
 * Probe order follows the DSH lines this plugin supports:
 *   1. `connection.admit(facts)` — current DSH; returns `{ peer }` or `{ rejection: 401|403 }`.
 *   2. `connection.authentication.authenticate(facts)` — the credential registry behind it.
 *   3. `connection.requestRejection({ headers })` — DSH <= 0.2.1-rc.5, where `undefined` means
 *      "admitted" and the fence already ran inside the connection service.
 *   4. Nothing usable — refuse.
 * A rejection from step 1 can be the source policy rather than credentials, so 2 is tried before
 * refusing; a credential rejection (401) is final on its own.
 */
export function confirmDshSession(connection, req) {
  const facts = { headers: req.headers || {} }
  if (req.signal !== undefined) facts.signal = req.signal
  if (req.socket !== undefined) facts.socket = req.socket
  const live = (admission) => Boolean(
    admission && typeof admission === 'object' && admission.peer !== undefined &&
    admission.peer !== null && admission.peer.signal?.aborted !== true,
  )

  let sourceRejection
  let credentialRejection
  if (connection && typeof connection.admit === 'function') {
    try {
      const admission = connection.admit(facts)
      if (live(admission)) return { confirmed: true, via: 'connection.admit', peer: admission.peer }
      const status = admission && typeof admission.rejection === 'number' ? admission.rejection : 401
      // 401 says the credentials were not accepted; 403 is the source policy. A credential answer
      // gets the credential registry's own opinion before this function refuses.
      if (status === 401 || status === 503) credentialRejection = 401
      else sourceRejection = status
    } catch (error) {
      if (process.env.DSH_SAFE_AUTH_DEBUG === '1') console.error('[dsh-safe-anything] admit threw:', error?.stack ?? error)
      return { confirmed: false, status: 401, via: 'connection.admit', reason: 'the DSH session verifier failed' }
    }
  }

  let authentication
  try { authentication = connection?.authentication } catch { authentication = undefined }
  if (authentication && typeof authentication.authenticate === 'function') {
    try {
      const admission = authentication.authenticate(facts)
      if (live(admission)) return { confirmed: true, via: 'connection.authentication', peer: admission.peer }
      const status = admission && typeof admission.rejection === 'number' ? admission.rejection : 401
      if (status === 401 || status === 503) {
        credentialRejection = 401
      } else {
        sourceRejection = sourceRejection ?? status
      }
    } catch (error) {
      if (process.env.DSH_SAFE_AUTH_DEBUG === '1') console.error('[dsh-safe-anything] authentication threw:', error?.stack ?? error)
      return { confirmed: false, status: 401, via: 'connection.authentication', reason: 'the DSH session verifier failed' }
    }
  }

  if (sourceRejection !== undefined) {
    return { confirmed: false, status: sourceRejection, via: 'connection.admit', reason: 'the request source is not trusted by DSH' }
  }
  if (credentialRejection !== undefined) {
    return { confirmed: false, status: credentialRejection, via: 'connection.authentication', reason: 'no DSH session credential was accepted' }
  }

  if (connection && typeof connection.requestRejection === 'function') {
    try {
      const rejection = connection.requestRejection({ headers: facts.headers })
      if (rejection === 401 || rejection === 403) {
        return { confirmed: false, status: rejection, via: 'connection.requestRejection', reason: 'DSH refused the request' }
      }
      if (rejection === undefined) return { confirmed: true, via: 'connection.requestRejection', peer: undefined }
      return { confirmed: false, status: 401, via: 'connection.requestRejection', reason: 'DSH returned an unrecognized rejection' }
    } catch {
      return { confirmed: false, status: 401, via: 'connection.requestRejection', reason: 'the DSH admission hook failed' }
    }
  }

  return { confirmed: false, status: 401, via: 'none', reason: 'this DSH build exposes no way to confirm a session' }
}

function debugSession(outcome, req) {
  if (process.env.DSH_SAFE_AUTH_DEBUG !== '1') return outcome
  const hasCookie = typeof headerOf(req?.headers, 'cookie') === 'string'
  const hasAuth = typeof headerOf(req?.headers, 'authorization') === 'string'
  console.error(`[dsh-safe-anything] session ${outcome.confirmed ? 'confirmed' : 'refused'} via=${outcome.via} status=${outcome.status ?? '-'} cookie=${hasCookie} authorization=${hasAuth}${outcome.reason ? ` reason=${outcome.reason}` : ''}`)
  return outcome
}

/** Which session-confirmation hooks this DSH build offers (for the status report and hints). */
export function sessionProbe(connection) {
  const has = (name) => {
    try { return Boolean(connection && typeof connection[name] === 'function') } catch { return false }
  }
  let authentication = false
  try { authentication = typeof connection?.authentication?.authenticate === 'function' } catch { authentication = false }
  const mechanisms = []
  if (has('admit')) mechanisms.push('connection.admit')
  if (authentication) mechanisms.push('connection.authentication')
  if (has('requestRejection')) mechanisms.push('connection.requestRejection')
  return { available: mechanisms.length > 0, mechanisms }
}

export function authorityOf(value) {  if (typeof value !== 'string' || value.length === 0) return undefined
  try { return new URL(`http://${value}`) } catch { return undefined }
}

export function isLoopbackHostname(hostname) {
  const normal = String(hostname || '').toLowerCase()
  if (normal === 'localhost' || normal === '::1' || normal === '[::1]') return true
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(normal)
  if (!match) return false
  const octets = match.slice(1).map(Number)
  return octets.every((part) => part >= 0 && part <= 255) && octets[0] === 127
}

/** Host header fence: loopback only unless the profile explicitly widens it. */
export function hostAllowed(req, auth) {
  const authority = authorityOf(headerOf(req.headers, 'host'))
  if (!authority) return false
  if (isLoopbackHostname(authority.hostname)) return true
  if (!auth.allowNonLoopback) return false
  const normalized = authority.host.toLowerCase()
  return (auth.trustedHosts || []).some((entry) => {
    const trusted = authorityOf(entry)
    return trusted !== undefined && trusted.host.toLowerCase() === normalized
  })
}

/** Origin fence: a browser Origin must equal the request authority and stay local. */
export function originAllowed(req, auth) {
  const origin = headerOf(req.headers, 'origin')
  if (origin === undefined) return true // non-browser client: gated by the Bearer token
  let parsed
  try { parsed = new URL(origin) } catch { return false }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  const trusted = auth.trustedHosts || []
  if (!isLoopbackHostname(parsed.hostname) && !(auth.allowNonLoopback && trusted.length > 0)) return false
  const authority = authorityOf(headerOf(req.headers, 'host'))
  if (!authority) return false
  return parsed.host.toLowerCase() === authority.host.toLowerCase()
}

export function bearerOf(req) {
  const value = headerOf(req.headers, 'authorization')
  if (typeof value !== 'string') return undefined
  const match = /^Bearer[ \t]+([A-Za-z0-9._~+/=-]{8,4096})$/i.exec(value.trim())
  return match ? match[1] : undefined
}

export function constantEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

export function sendJson(res, status, payload) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('vary', 'Origin')
  res.end(JSON.stringify(payload))
}

/**
 * Read the connection service from the auth state. `createHttpAuth` stores a thunk (the service may
 * appear after the plugin applies); a plain object is accepted too so the fence can be exercised
 * without a live DSH.
 */
export function connectionOf(auth) {
  const value = auth?.connection
  if (typeof value === 'function') {
    try { return value() } catch (error) {
      if (process.env.DSH_SAFE_AUTH_DEBUG === '1') console.error('[dsh-safe-anything] connection thunk failed:', error?.message ?? error)
      return undefined
    }
  }
  return value
}

/** undefined: authorized; 401/403: answer that status and stop before any side effect. */
export async function rejectRequest(req, auth, options = {}) {
  const requireToken = options.requireToken !== false
  const requireConnection = options.requireConnection === 'always'
  const requireSession = options.requireSession === true
  if (!hostAllowed(req, auth)) return 403
  if (!originAllowed(req, auth)) return 403
  // Layer 3. Route auth already decided browser sessions on current DSH; the connection hook is the
  // fallback for DSH lines that still enforce admission in the handler.
  if (requireConnection || isBrowserRequest(req)) {
    const rejection = connectionRejection(connectionOf(auth), req.headers)
    if (rejection !== undefined) return rejection
  }
  // Layer 3b. Credential-minting routes must confirm the session themselves: a null result from
  // the hooks above is not proof (older carriers silently ignore route auth, and a removed hook
  // reads as "admitted"). Fail closed when DSH cannot confirm the caller.
  if (requireSession) {
    const session = debugSession(confirmDshSession(connectionOf(auth), req), req)
    if (session.confirmed !== true) return session.status === 403 ? 403 : 401
  }
  if (requireToken && !constantEquals(bearerOf(req), auth.token)) return 401
  return undefined
}

export function guarded(handler, auth, options = {}) {
  return async (req, res) => {
    const rejection = await rejectRequest(req, auth, options)
    if (rejection !== undefined) {
      sendJson(res, rejection, {
        ok: false,
        error: rejection === 401 ? 'unauthorized' : 'forbidden',
        hint: rejection === 401 && options.requireToken !== false
          ? 'management routes require Authorization: Bearer <token> from /dsh-safe-anything/api/token'
          : undefined,
      })
      return
    }
    return handler(req, res)
  }
}

/**
 * `GET /dsh-safe-anything/api/token` — hands the Bearer token to the Web page only after DSH
 * confirmed the caller's session. Nothing else can mint it: a request whose DSH session cannot be
 * verified gets `401`, and local CLI clients read `<root>/http.token` instead.
 */
export function tokenRouteHandler(auth) {
  return guarded(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: 'GET only' })
      return
    }
    sendJson(res, 200, { ok: true, token: auth.token })
  }, auth, { requireToken: false, requireSession: true })
}

/**
 * Create the per-process auth state. The token is written owner-only under the plugin data
 * directory so local CLI clients can read it; `DSH_SAFE_HTTP_TOKEN` (>=32 chars) can override it.
 */
export function createHttpAuth(ctx, settings) {
  const override = process.env.DSH_SAFE_HTTP_TOKEN
  const token = typeof override === 'string' && override.length >= 32
    ? override
    : randomBytes(32).toString('base64url')
  try {
    fs.mkdirSync(settings.root, { recursive: true })
    fs.writeFileSync(path.join(settings.root, 'http.token'), `${token}\n`, { encoding: 'utf8', mode: 0o600 })
  } catch { /* token file is best effort */ }
  return {
    token,
    allowNonLoopback: settings.allowNonLoopback === true,
    trustedHosts: settings.trustedHosts || [],
    // Session checks go through the root context so the admission chain can read the services it
    // needs (see privilegedContext).
    connection: () => {
      try { return privilegedContext(ctx).get('connection') } catch { return undefined }
    },
  }
}
