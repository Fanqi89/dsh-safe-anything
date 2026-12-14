// dsh-safe-anything — Host half.
//
// What this half owns:
//   * the host tools safe_status / safe_install / safe_cli / safe_tools;
//   * the /dsh-safe-anything/api/* management routes behind the auth fence in host/http-auth.mjs;
//   * the install/update/restart plumbing (host/install.mjs, host/update.mjs);
//   * the tool on/off switches, persisted in <root>/ui.json (host/ui-prefs.mjs);
//   * writing <root>/mcp-launcher.cjs so the MCP row can start the scanner.
//
// The MCP row (cordis.patch.yml) is separate: it runs @deepseek-ai/dsh-mcp-client on the inline
// launcher, which resolves the installed binary and serves its two tools as
// mcp__safe-anything__scan and mcp__safe-anything__list_rules.

import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import {
  BINARY_NAME,
  IS_WINDOWS,
  PACKAGE_DIR,
  PLUGIN_REPO,
  UPSTREAM,
  dshHome,
  existsFile,
  packageMeta,
  pinnedSafeVersion,
  resolveBinary,
  resolveSettings,
} from './config.mjs'
import { installBinary, installState, latestUpstreamVersion } from './install.mjs'
import { approvalDeniedOutput, requestInstallApproval } from './approval.mjs'
import { createHttpAuth, guarded, sendJson, safeRouteAuth, sessionProbe, TOKEN_ROUTE_AUTH, tokenRouteHandler } from './http-auth.mjs'
import { readUi, uiRouteHandler, UI_DEFAULTS, updateUi } from './ui-prefs.mjs'
import {
  RESTART_ROUTE,
  UPDATE_ROUTE,
  createUpdateService,
  ensureRestartHelper,
  restartLogFile,
  restartRouteHandler,
  updateRouteHandler,
} from './update.mjs'

const PREFIX = '/dsh-safe-anything/api'
const ROUTES = {
  token: `${PREFIX}/token`,
  status: `${PREFIX}/status`,
  install: `${PREFIX}/install`,
  tools: `${PREFIX}/tools`,
  update: UPDATE_ROUTE,
  restart: RESTART_ROUTE,
  ui: `${PREFIX}/ui`,
}

const MCP_ROW_ID = 'safe-anything-mcp'
const MCP_ENTRY_FALLBACK = `include:${MCP_ROW_ID}`
const MCP_ENTRY_MODULE = '@deepseek-ai/dsh-mcp-client'
const MCP_TOOLS = ['scan', 'list_rules']
const HOST_TOOL_NAMES = ['safe_status', 'safe_install', 'safe_cli', 'safe_tools']

// The Host half registers tools, so cordis must inject the tool service into this plugin's fiber;
// without this declaration `ctx.tools` throws "cannot get property tools without inject".
export const inject = ['tools']

const statusCache = { at: 0, value: null }

// ---------------------------------------------------------------------------------------------
// small helpers

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
      if (body.length > limit) {
        reject(new Error('request body is too large'))
        req.destroy()
      }
    })
    req.on('end', () => resolve(body))
    req.on('error', reject)
  })
}

function parseJsonBody(body) {
  try {
    const value = body && body.trim() ? JSON.parse(body) : {}
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

function trimText(text, maxChars) {
  const value = String(text || '').trimEnd()
  if (value.length <= maxChars) return value
  return `${value.slice(0, maxChars)}\n... [${value.length - maxChars} more characters trimmed]`
}

/** Run the installed scanner; resolves with code/stdout/stderr and never throws for a non-zero exit. */
function runSafe(binary, argv, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? Math.max(1000, Math.trunc(options.timeoutMs)) : 120000
  const started = Date.now()
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(binary, argv, { cwd: options.cwd || undefined, windowsHide: true, env: { ...process.env } })
    } catch (error) {
      resolve({ code: null, stdout: '', stderr: String((error && error.message) || error), ms: Date.now() - started, timedOut: false, error: true })
      return
    }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const limit = 1024 * 1024
    child.stdout.on('data', (chunk) => { if (stdout.length < limit) stdout += chunk })
    child.stderr.on('data', (chunk) => { if (stderr.length < limit) stderr += chunk })
    const timer = setTimeout(() => {
      timedOut = true
      try { child.kill('SIGKILL') } catch { /* ignore */ }
    }, timeoutMs)
    if (options.signal) {
      const abort = () => { try { child.kill('SIGKILL') } catch { /* ignore */ } }
      if (options.signal.aborted) abort()
      else options.signal.addEventListener('abort', abort, { once: true })
    }
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ code: null, stdout, stderr: `${stderr}${stderr ? '\n' : ''}${String((error && error.message) || error)}`, ms: Date.now() - started, timedOut })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr, ms: Date.now() - started, timedOut })
    })
  })
}

async function managerOf(ctx) {
  try {
    const manager = ctx.get('pluginManager')
    return manager && typeof manager === 'object' ? manager : null
  } catch {
    return null
  }
}

/** The Loader entry id of the MCP row (listPlugins is authoritative when available). */
async function mcpEntry(ctx) {
  const manager = await managerOf(ctx)
  if (manager && typeof manager.listPlugins === 'function') {
    try {
      const plugins = await manager.listPlugins()
      const entry = (Array.isArray(plugins) ? plugins : []).find((item) => {
        const entryId = String((item && item.entryId) || '')
        const patchId = String((item && item.patchId) || '')
        return patchId === MCP_ROW_ID || entryId === MCP_ENTRY_FALLBACK || entryId.endsWith(MCP_ROW_ID)
      })
      if (entry) {
        return { entryId: String(entry.entryId), enabled: entry.enabled !== false, fiberPhase: entry.fiberPhase || null, found: true }
      }
    } catch { /* fall through to the conventional id */ }
  }
  return { entryId: MCP_ENTRY_FALLBACK, enabled: null, fiberPhase: null, found: false }
}

/** Toggle the MCP row live through the plugin manager. */
async function setMcpEnabled(ctx, enabled) {
  const manager = await managerOf(ctx)
  if (!manager || typeof manager.setPluginEnabled !== 'function') {
    return { ok: false, error: 'pluginManager is not available in this Harness' }
  }
  const entry = await mcpEntry(ctx)
  try {
    const result = await manager.setPluginEnabled(entry.entryId, enabled)
    return {
      ok: !result || result.application !== 'failed',
      entryId: entry.entryId,
      enabled,
      application: result && result.application ? result.application : 'applied',
      warnings: result && Array.isArray(result.warnings) ? result.warnings : [],
      restartRequired: Boolean(result && result.application === 'restart-required'),
    }
  } catch (error) {
    return { ok: false, entryId: entry.entryId, error: String((error && error.message) || error) }
  }
}

/** Which files the Host half must place in <root> for the MCP row and the restarter. */
function ensureSupportFiles(settings) {
  const copied = []
  try {
    fs.mkdirSync(settings.root, { recursive: true })
    const launcherTarget = path.join(settings.root, 'mcp-launcher.cjs')
    fs.copyFileSync(path.join(PACKAGE_DIR, 'scripts', 'mcp-launcher.cjs'), launcherTarget)
    copied.push(launcherTarget)
  } catch { /* the MCP row reports a clear error until the next apply */ }
  const restarter = ensureRestartHelper(settings.root)
  if (restarter) copied.push(restarter)
  return copied
}

// ---------------------------------------------------------------------------------------------
// status report

async function buildStatus(ctx, settings, options = {}) {
  const rows = readUi(settings.root)
  const binary = resolveBinary(settings)
  const install = installState(settings)
  const entry = await mcpEntry(ctx)
  const meta = packageMeta()
  const report = {
    ok: true,
    plugin: {
      name: typeof meta.name === 'string' ? meta.name : 'dsh-safe-anything',
      version: typeof meta.version === 'string' ? meta.version : '0.0.0',
      repo: `${PLUGIN_REPO.owner}/${PLUGIN_REPO.repo}`,
      upstream: UPSTREAM.url,
      platform: `${process.platform}-${process.arch}`,
      node: process.versions.node,
      root: settings.root,
      dshHome: dshHome(),
    },
    binary: {
      installed: Boolean(binary.path),
      path: binary.path,
      version: binary.version,
      source: binary.source,
      pinned: pinnedSafeVersion(),
      managedVersions: install.versions,
      configuredVersion: install.configuredVersion,
      installedAt: install.installedAt,
      fileName: BINARY_NAME,
    },
    mcp: {
      rowId: MCP_ROW_ID,
      entryId: entry.entryId,
      enabled: entry.enabled,
      fiberPhase: entry.fiberPhase,
      found: entry.found,
      tools: MCP_TOOLS.map((name) => `mcp__safe-anything__${name}`),
    },
    tools: {
      host: { enabled: rows.tools.host, names: HOST_TOOL_NAMES },
      mcp: { enabled: entry.enabled !== false, names: MCP_TOOLS },
    },
    ui: rows,
    restart: { log: restartLogFile(settings.root), helper: path.join(settings.root, 'restart-dsh.mjs') },
    hints: [],
  }
  // Model-triggered installs go through the host approval seam (one-shot, fail-closed). The panel's
  // Install button is a direct user action and does not need this gate.
  let approvalService
  try {
    approvalService = ctx && typeof ctx.get === 'function' ? ctx.get('approval') : undefined
  } catch {
    approvalService = undefined
  }
  report.approval = {
    available: Boolean(approvalService && typeof approvalService.request === 'function'),
    mode: 'one-shot',
    consentLog: path.join(settings.root, 'consent.log'),
  }
  if (!report.approval.available) {
    report.hints.push('Model-initiated installs are blocked: no host approval channel is available. Use the panel Install button (a direct user action) instead.')
  }
  // The management-token route only answers a caller whose DSH session it could confirm. Report
  // which hooks this build offers so a closed route is visible instead of looking like a bug.
  let connection
  try {
    connection = ctx && typeof ctx.get === 'function' ? ctx.get('connection') : undefined
  } catch {
    connection = undefined
  }
  const session = sessionProbe(connection)
  report.auth = {
    tokenRoute: 'session-confirmed',
    session,
    tokenFile: path.join(settings.root, 'http.token'),
  }
  if (!session.available) {
    report.hints.push('The management-token route is closed: this DSH build exposes no session-confirmation hook, so /api/token answers 401. Local scripts can read <root>/http.token (0600) instead.')
  }
  if (!report.binary.installed) {
    report.hints.push('safe-anything is not installed yet: run safe_install (or the panel install button) to download the verified official release.')
  }
  if (report.mcp.enabled === false) {
    report.hints.push('The MCP tools are switched off; turn them on from the panel or with safe_tools {mcp:true}.')
  }
  if (!rows.tools.host) report.hints.push('The host tools are switched off; turn them on from the panel or with the install route.')
  if (options.checkLatest) {
    try {
      const latest = await latestUpstreamVersion({ force: Boolean(options.force), proxy: settings.proxy, mirrors: settings.downloadMirrors })
      report.latest = { version: latest.version, source: latest.source }
      if (report.binary.version && report.latest.version) {
        report.latest.hasUpdate = report.latest.version !== report.binary.version
      }
    } catch (error) {
      report.latest = { error: String((error && error.message) || error).slice(0, 300) }
    }
  }
  return report
}

async function cachedStatus(ctx, settings, options = {}) {
  const fresh = options.force === true
  if (!fresh && statusCache.value && Date.now() - statusCache.at < 15000) return statusCache.value
  statusCache.value = await buildStatus(ctx, settings, options)
  statusCache.at = Date.now()
  return statusCache.value
}

function renderStatus(value) {
  const lines = []
  lines.push(`dsh-safe-anything ${value.plugin.version} (${value.plugin.repo})`)
  lines.push(`upstream: ${value.plugin.upstream}`)
  lines.push(`root: ${value.plugin.root}`)
  lines.push('')
  lines.push(`binary: ${value.binary.installed ? `${value.binary.version || 'unknown version'} at ${value.binary.path} (${value.binary.source})` : 'NOT INSTALLED'}`)
  if (value.binary.managedVersions && value.binary.managedVersions.length > 0) lines.push(`managed versions: ${value.binary.managedVersions.join(', ')}`)
  lines.push(`MCP tools: ${value.mcp.enabled === false ? 'OFF' : 'on'} (${value.mcp.tools.join(', ')})`)
  lines.push(`host tools: ${value.tools.host.enabled ? 'on' : 'OFF'} (${value.tools.host.names.join(', ')})`)
  const approval = value.approval || {}
  lines.push(`install approval: ${approval.available ? 'one-shot host approval available' : 'UNAVAILABLE (model installs fail closed; use the panel Install button)'}`)
  const auth = value.auth || {}
  lines.push(`management token: ${auth.tokenRoute === 'session-confirmed' ? `session-confirmed (${(auth.session && auth.session.mechanisms || []).join(' + ') || 'no session hook'})` : 'unknown'}`)
  if (value.latest && value.latest.version) lines.push(`latest upstream: ${value.latest.version}${value.latest.hasUpdate ? ' (update available)' : ''}`)
  if (value.latest && value.latest.error) lines.push(`latest upstream: check failed (${value.latest.error})`)
  if (value.hints.length > 0) {
    lines.push('')
    for (const hint of value.hints) lines.push(`! ${hint}`)
  }
  return [{ type: 'text', text: lines.join('\n') }]
}

// ---------------------------------------------------------------------------------------------
// tools

function statusTool(getContext) {
  return {
    name: 'safe_status',
    description:
      'Report the local safe-anything install for DeepSeek Harness: the scanner binary path, version and how it was found, the MCP tools (mcp__safe-anything__scan, mcp__safe-anything__list_rules), the host tools, the plugin data directory and the tool switches. Read-only. Pass checkLatest:true to ask GitHub for the newest upstream release (uses the network).',
    parameters: {
      type: 'object',
      properties: {
        checkLatest: { type: 'boolean', description: 'Ask GitHub for the latest upstream release (network).' },
        refresh: { type: 'boolean', description: 'Ignore the 15 s status cache.' },
      },
    },
    output: { schema: { type: 'object' }, render: (_args, value) => renderStatus(value) },
    async execute(args) {
      const { ctx, settings } = getContext()
      return cachedStatus(ctx, settings, { checkLatest: args?.checkLatest === true, force: args?.refresh === true })
    },
  }
}

export function installTool(getContext, deps = {}) {
  const install = typeof deps.installBinary === 'function' ? deps.installBinary : installBinary
  return {
    name: 'safe_install',
    description:
      'Download or update the official safe-anything scanner for this machine from github.com/erkamyaman/safe-anything releases into the plugin data directory, verifying the release SHA256SUMS entry before unpacking. A model-initiated install FIRST asks the host user for a one-shot approval through the Harness approval seam; without an available approval channel it fails closed and downloads nothing. (The panel Install button is a direct user action and needs no prompt.) Versioned installs (<root>/bin/<version>) mean a running MCP server is never blocked; the launcher restarts onto the new binary so mcp__safe-anything__* keeps working without a Harness restart. Uses the system proxy and GitHub mirrors when direct access fails.',
    parameters: {
      type: 'object',
      properties: {
        version: { type: 'string', description: 'Release version such as "1.2.1", or "latest" (default).' },
        force: { type: 'boolean', description: 'Re-download even when that version is already installed.' },
      },
    },
    output: {
      schema: { type: 'object' },
      render: (_args, value) => [{ type: 'text', text: value.output || (value.ok ? 'installed' : 'install failed') }],
    },
    async execute(args, exec) {
      const { ctx, settings } = getContext()
      const version = typeof args?.version === 'string' && args.version.trim() ? args.version.trim() : 'latest'

      // Consent gate: the model does not get to download and install a binary on its own. Every
      // call asks once; only `allowed-once` proceeds, everything else fails closed before any
      // network or filesystem work. The outcome is written to <root>/consent.log.
      const approval = await requestInstallApproval(ctx, exec, { version, root: settings.root })
      if (approval.outcome !== 'allowed-once') {
        const output = approvalDeniedOutput(approval.outcome)
        return { ok: false, denied: true, approval: approval.outcome, output, error: output }
      }

      const lines = []
      try {
        const result = await install(settings, {
          version,
          force: Boolean(args?.force),
          signal: exec?.signal,
          onLog: (line) => lines.push(line),
        })
        statusCache.at = 0
        const output = lines.length > 0 ? `${lines.join('\n')}\n\n${result.output}` : result.output
        return { ...result, approval: 'allowed-once', output: trimText(output, 8000) }
      } catch (error) {
        lines.push(String((error && error.message) || error))
        return { ok: false, approval: 'allowed-once', output: trimText(lines.join('\n'), 8000), error: String((error && error.message) || error) }
      }
    },
  }
}

function cliTool(getContext) {
  return {
    name: 'safe_cli',
    description:
      'Run the installed safe-anything scanner with any arguments and return the exit code, stdout and stderr. The MCP tools cover the normal path (scan, list_rules); use this for the other CLI flags: "--json", "--sarif", "--sarif-file <file>", "--offline", "--severity low|medium|high|critical", "--fail-on ...", "--include-tests", "--list-rules", "--baseline <file>", "--write-baseline <file>". The first positional argument is the folder to scan. Exit code 1 means high/critical findings, 2 means the scan did not finish.',
    parameters: {
      type: 'object',
      properties: {
        args: { type: 'array', items: { type: 'string' }, description: 'Exact CLI arguments, e.g. ["C:\\\\project","--offline","--json"].' },
        cwd: { type: 'string', description: 'Working directory for the command.' },
        timeoutMs: { type: 'integer', description: 'Kill the command after this many milliseconds (default 120000, 0 = no timeout).' },
        maxOutputChars: { type: 'integer', description: 'Trim each stream to this many characters (default 6000, max 60000).' },
      },
      required: ['args'],
    },
    output: {
      schema: { type: 'object' },
      render: (_args, value) => {
        const lines = [`$ ${value.command}`, `exit ${value.exitCode ?? 'null'}${value.timedOut ? ' (timed out, killed)' : ''} in ${value.ms} ms`]
        if (value.stdout) lines.push('--- stdout ---', value.stdout)
        if (value.stderr) lines.push('--- stderr ---', value.stderr)
        if (!value.stdout && !value.stderr) lines.push('(no output)')
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      const { settings } = getContext()
      const binary = resolveBinary(settings)
      if (!binary.path) {
        throw new Error('safe-anything is not installed. Run safe_install (it asks the host user once before downloading and verifies the release SHA256), then retry.')
      }
      const argv = Array.isArray(args?.args) ? args.args.map(String) : []
      if (argv.length === 0) throw new Error('args must contain at least one CLI argument, e.g. ["--version"] or ["<folder>","--json"].')
      const timeoutMs = Number.isFinite(args?.timeoutMs) ? Math.max(0, Math.trunc(args.timeoutMs)) : 120000
      const maxChars = Math.min(60000, Math.max(500, Number.isFinite(args?.maxOutputChars) ? Math.trunc(args.maxOutputChars) : 6000))
      const result = await runSafe(binary.path, argv, { cwd: args?.cwd ? path.resolve(String(args.cwd)) : undefined, timeoutMs: timeoutMs || 0, signal: exec?.signal })
      const command = [binary.path, ...argv].map((part) => (/[\s"]/.test(part) ? JSON.stringify(part) : part)).join(' ')
      return {
        ok: result.code === 0,
        exitCode: result.timedOut ? null : result.code,
        timedOut: Boolean(result.timedOut),
        stdout: trimText(result.stdout, maxChars),
        stderr: trimText(result.stderr, maxChars),
        command,
        ms: result.ms,
      }
    },
  }
}

function toolsTool(getContext) {
  return {
    name: 'safe_tools',
    description:
      'Turn the plugin\'s tool groups on or off and report the current state. "mcp" controls the MCP row live: the mcp__safe-anything__scan and mcp__safe-anything__list_rules tools are added to or removed from the context immediately (no restart). "host" controls safe_status / safe_install / safe_cli / safe_tools (the change is persisted; turning host off removes the tools after this call). With no arguments it only reports. Panel switches use the same persisted preferences (<root>/ui.json).',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'set'], description: 'status (default) or set.' },
        mcp: { type: 'boolean', description: 'With action=set: enable or disable the MCP tools.' },
        host: { type: 'boolean', description: 'With action=set: enable or disable the host tools.' },
      },
    },
    output: { schema: { type: 'object' }, render: (_args, value) => renderStatus(value) },
    async execute(args) {
      const { ctx, settings, toggleHostTools } = getContext()
      const current = await cachedStatus(ctx, settings, {})
      if (args?.action !== 'set' || (typeof args.mcp !== 'boolean' && typeof args.host !== 'boolean')) {
        return current
      }
      const results = []
      if (typeof args.mcp === 'boolean') {
        const result = await setMcpEnabled(ctx, args.mcp)
        results.push({ group: 'mcp', ...result })
      }
      if (typeof args.host === 'boolean') {
        updateUi(settings.root, { tools: { host: args.host } })
        if (args.host) toggleHostTools(true)
        else setTimeout(() => { try { toggleHostTools(false) } catch { /* ignore */ } }, 250)
        results.push({ group: 'host', ok: true, enabled: args.host })
      }
      statusCache.at = 0
      const report = await cachedStatus(ctx, settings, { force: true })
      return { ...report, applied: results }
    },
  }
}

// ---------------------------------------------------------------------------------------------
// routes

function statusRouteHandler(getContext) {
  return async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: 'GET only' })
      return
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    try {
      const { ctx, settings } = getContext()
      sendJson(res, 200, await cachedStatus(ctx, settings, {
        checkLatest: url.searchParams.get('latest') === '1',
        force: url.searchParams.get('refresh') === '1',
      }))
    } catch (error) {
      sendJson(res, 500, { ok: false, error: String((error && error.message) || error) })
    }
  }
}

function installRouteHandler(getContext) {
  return async (req, res) => {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'POST only' })
      return
    }
    let body
    try { body = parseJsonBody(await readBody(req)) } catch (error) {
      sendJson(res, 400, { ok: false, error: String((error && error.message) || error) })
      return
    }
    const { ctx, settings } = getContext()
    const version = typeof body.version === 'string' && body.version.trim() ? body.version.trim() : 'latest'
    const logs = []
    try {
      const result = await installBinary(settings, { version, force: body.force === true, onLog: (line) => logs.push(line) })
      statusCache.at = 0
      const report = await cachedStatus(ctx, settings, { force: true })
      sendJson(res, 200, { ...result, logs, status: report })
    } catch (error) {
      statusCache.at = 0
      sendJson(res, 500, { ok: false, error: String((error && error.message) || error), logs })
    }
  }
}

function toolsRouteHandler(getContext) {
  return async (req, res) => {
    const { ctx, settings, toggleHostTools } = getContext()
    if (req.method === 'GET' || req.method === 'HEAD') {
      sendJson(res, 200, await cachedStatus(ctx, settings, {}))
      return
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'GET or POST only' })
      return
    }
    let body
    try { body = parseJsonBody(await readBody(req)) } catch (error) {
      sendJson(res, 400, { ok: false, error: String((error && error.message) || error) })
      return
    }
    const applied = []
    try {
      if (typeof body.mcp === 'boolean') {
        applied.push({ group: 'mcp', ...(await setMcpEnabled(ctx, body.mcp)) })
      }
      if (typeof body.host === 'boolean') {
        updateUi(settings.root, { tools: { host: body.host } })
        toggleHostTools(body.host)
        applied.push({ group: 'host', ok: true, enabled: body.host })
      }
      if (typeof body.composerChip === 'boolean') {
        updateUi(settings.root, { composerChip: body.composerChip })
        applied.push({ group: 'chip', ok: true, enabled: body.composerChip })
      }
      statusCache.at = 0
      sendJson(res, 200, { ok: true, applied, status: await cachedStatus(ctx, settings, { force: true }) })
    } catch (error) {
      sendJson(res, 500, { ok: false, error: String((error && error.message) || error), applied })
    }
  }
}

// ---------------------------------------------------------------------------------------------
// apply

export function apply(ctx, config) {
  // `config:` with only comments parses as null; normalize before reading knobs.
  const settings = resolveSettings(config || {})
  const ui = readUi(settings.root)
  ensureSupportFiles(settings)

  // Host tools can be switched off at runtime. The closure is shared by the tools and the routes so
  // both paths (tool call, panel request) operate on the same live registration.
  let hostToolDisposers = []
  let hostToolsEnabled = ui.tools.host
  const definitions = [statusTool, installTool, cliTool, toolsTool]

  function registerHostTools() {
    if (hostToolDisposers.length > 0) return
    const disposers = []
    try {
      for (const factory of definitions) disposers.push(ctx.tools.register(factory(getContext)))
      hostToolDisposers = disposers
      hostToolsEnabled = true
    } catch (error) {
      while (disposers.length > 0) { try { disposers.pop()?.() } catch { /* ignore */ } }
      throw error
    }
  }

  function unregisterHostTools() {
    while (hostToolDisposers.length > 0) {
      const dispose = hostToolDisposers.pop()
      try { dispose?.() } catch { /* keep unloading the rest */ }
    }
    hostToolsEnabled = false
  }

  function toggleHostTools(enabled) {
    if (enabled) registerHostTools()
    else unregisterHostTools()
  }

  function getContext() {
    return { ctx, settings, toggleHostTools }
  }

  ctx.effect(() => {
    if (ui.tools.host) registerHostTools()
    return () => unregisterHostTools()
  }, 'dsh-safe-anything: host tools')

  // The MCP row needs <root>/mcp-launcher.cjs; keep it fresh on every load and report failures in
  // the status page instead of failing the plugin.
  ctx.effect(() => {
    ensureSupportFiles(settings)
    return () => { /* nothing to clean up */ }
  }, 'dsh-safe-anything: support files')

  const httpAuth = createHttpAuth(ctx, settings)
  const updateService = createUpdateService({ getSettings: () => settings, ctx })

  ctx.inject(['webServer'], (webCtx) => {
    const route = (routePath, handler, authPolicy) => {
      const base = { kind: 'exact', path: routePath, handler }
      const spec = authPolicy === undefined ? base : { ...base, auth: authPolicy }
      try {
        return webCtx.webServer.register(spec)
      } catch (error) {
        if (authPolicy === undefined) throw error
        return webCtx.webServer.register(base)
      }
    }
    webCtx.effect(() => route(ROUTES.token, tokenRouteHandler(httpAuth), TOKEN_ROUTE_AUTH), 'dsh-safe-anything: token route')
    webCtx.effect(() => route(ROUTES.status, guarded(statusRouteHandler(getContext), httpAuth), safeRouteAuth), 'dsh-safe-anything: status route')
    webCtx.effect(() => route(ROUTES.install, guarded(installRouteHandler(getContext), httpAuth), safeRouteAuth), 'dsh-safe-anything: install route')
    webCtx.effect(() => route(ROUTES.tools, guarded(toolsRouteHandler(getContext), httpAuth), safeRouteAuth), 'dsh-safe-anything: tools route')
    webCtx.effect(() => route(ROUTES.ui, guarded(uiRouteHandler(() => settings.root), httpAuth), safeRouteAuth), 'dsh-safe-anything: ui route')
    webCtx.effect(() => route(ROUTES.update, guarded(updateRouteHandler(updateService), httpAuth), safeRouteAuth), 'dsh-safe-anything: update route')
    webCtx.effect(() => route(ROUTES.restart, guarded(restartRouteHandler(updateService), httpAuth), safeRouteAuth), 'dsh-safe-anything: restart route')
  })

  // Keep the module-level status cache honest across reloads.
  statusCache.at = 0
  statusCache.value = null
}

export { HOST_TOOL_NAMES, MCP_ROW_ID, MCP_TOOLS, ROUTES, buildStatus, runSafe }
