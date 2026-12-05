// dsh-safe-anything — panel preferences (<root>/ui.json).
//
// Persisted here rather than in the browser so the Host half can honor them at load time (which tool
// groups register) and so the Settings section and the panel agree even on another browser profile.
// The panel also mirrors `lang` into localStorage for a flash-free first paint; this file is the
// source of truth for the tool switches.

import { readJson, uiFile, writeJson } from './config.mjs'
import { sendJson } from './http-auth.mjs'

export const UI_DEFAULTS = {
  // 'auto' follows the browser language; 'zh' / 'en' pin it.
  lang: 'auto',
  tools: { mcp: true, host: true },
  composerChip: true,
}

function asBoolean(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

/** Read <root>/ui.json merged over the defaults, with every field validated. */
export function readUi(root) {
  const raw = readJson(uiFile(root), {})
  const tools = raw && typeof raw.tools === 'object' && raw.tools !== null ? raw.tools : {}
  return {
    lang: raw && (raw.lang === 'zh' || raw.lang === 'en') ? raw.lang : UI_DEFAULTS.lang,
    tools: {
      mcp: asBoolean(tools.mcp, UI_DEFAULTS.tools.mcp),
      host: asBoolean(tools.host, UI_DEFAULTS.tools.host),
    },
    composerChip: asBoolean(raw && raw.composerChip, UI_DEFAULTS.composerChip),
  }
}

/** Merge a partial patch into <root>/ui.json and return the new value. */
export function updateUi(root, patch = {}) {
  const current = readUi(root)
  const tools = patch && typeof patch.tools === 'object' && patch.tools !== null ? patch.tools : {}
  const next = {
    lang: patch.lang === 'zh' || patch.lang === 'en' || patch.lang === 'auto' ? patch.lang : current.lang,
    tools: {
      mcp: asBoolean(tools.mcp, current.tools.mcp),
      host: asBoolean(tools.host, current.tools.host),
    },
    composerChip: asBoolean(patch.composerChip, current.composerChip),
  }
  writeJson(uiFile(root), next)
  return next
}

/** GET/POST handler for `/dsh-safe-anything/api/ui` (wrap with guarded()). */
export function uiRouteHandler(getRoot) {
  return async (req, res) => {
    const root = getRoot()
    if (req.method === 'GET' || req.method === 'HEAD') {
      sendJson(res, 200, { ok: true, ui: readUi(root), defaults: UI_DEFAULTS })
      return
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'GET or POST only' })
      return
    }
    let body = ''
    await new Promise((resolve, reject) => {
      req.on('data', (chunk) => {
        body += chunk
        if (body.length > 64 * 1024) {
          reject(new Error('request body is too large'))
          req.destroy()
        }
      })
      req.on('end', resolve)
      req.on('error', reject)
    })
    let patch = {}
    try {
      patch = body.trim() ? JSON.parse(body) : {}
    } catch {
      sendJson(res, 400, { ok: false, error: 'body must be JSON' })
      return
    }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      sendJson(res, 400, { ok: false, error: 'body must be a JSON object' })
      return
    }
    try {
      sendJson(res, 200, { ok: true, ui: updateUi(root, patch) })
    } catch (error) {
      sendJson(res, 500, { ok: false, error: String((error && error.message) || error) })
    }
  }
}
