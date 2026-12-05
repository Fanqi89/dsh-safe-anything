// dsh-safe-anything — plugin self-update and Harness restart.
//
// Two independent "update" stories, deliberately kept apart:
//   * the upstream safe-anything binary (host/install.mjs) — installed into <root>/bin/<version>/;
//   * this DSH plugin itself (this file) — installed from github:Fanqi89/dsh-safe-anything#v<tag>.
//
// Updating the plugin replaces the Host/Client modules, so it needs a Harness restart before the new
// version is in use. A process cannot restart itself cleanly, so the restart is handed to a detached
// helper (scripts/restart-dsh.mjs, copied to <root>/restart-dsh.mjs) that waits for the HTTP response
// to leave, stops exactly that pid, and relaunches it detached.

import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { PLUGIN_REPO, PACKAGE_DIR, compareVersions, packageMeta, readJson, writeJson } from './config.mjs'
import { sendJson } from './http-auth.mjs'
import { httpGetText } from './install.mjs'

export const UPDATE_ROUTE = '/dsh-safe-anything/api/update'
export const RESTART_ROUTE = '/dsh-safe-anything/api/restart'

const latestCache = { at: 0, value: null }
const UPDATE_REFRESH_MS = 10 * 60 * 1000

/** The plugin's own current version. */
export function currentPluginVersion() {
  const meta = packageMeta()
  return typeof meta.version === 'string' ? meta.version : '0.0.0'
}

/** Latest published plugin release (GitHub API, 10 minute cache). */
export async function latestPluginRelease(settings, options = {}) {
  const force = options.force === true
  if (!force && latestCache.value && Date.now() - latestCache.at < UPDATE_REFRESH_MS) return { ok: true, release: latestCache.value }
  const api = `https://api.github.com/repos/${PLUGIN_REPO.owner}/${PLUGIN_REPO.repo}/releases/latest`
  try {
    const { text } = await httpGetText(api, { proxy: settings.proxy, mirrors: settings.downloadMirrors, timeoutMs: 20000 })
    const parsed = JSON.parse(text)
    const tag = typeof parsed.tag_name === 'string' ? parsed.tag_name.trim() : ''
    const version = tag.replace(/^v/, '')
    if (!/^\d+\.\d+\.\d+/.test(version)) return { ok: false, error: 'the GitHub release response named no version' }
    const release = {
      tag,
      version,
      name: typeof parsed.name === 'string' ? parsed.name : tag,
      url: typeof parsed.html_url === 'string' ? parsed.html_url : `https://github.com/${PLUGIN_REPO.owner}/${PLUGIN_REPO.repo}/releases/tag/${tag}`,
      publishedAt: typeof parsed.published_at === 'string' ? parsed.published_at : null,
      notes: typeof parsed.body === 'string' ? parsed.body.slice(0, 4000) : '',
    }
    latestCache.at = Date.now()
    latestCache.value = release
    return { ok: true, release }
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error).slice(0, 500) }
  }
}

/** Update check payload used by the panel and the routes. */
export async function updateReport(settings, options = {}) {
  const current = currentPluginVersion()
  const latest = await latestPluginRelease(settings, options)
  const base = { ok: true, current, repo: `${PLUGIN_REPO.owner}/${PLUGIN_REPO.repo}` }
  if (!latest.ok) return { ...base, latest: null, hasUpdate: false, checkError: latest.error }
  const release = latest.release
  return {
    ...base,
    latest: release.version,
    tag: release.tag,
    releaseUrl: release.url,
    publishedAt: release.publishedAt,
    notes: release.notes,
    hasUpdate: compareVersions(release.version, current) > 0,
  }
}

/** Desktop or CLI relaunch command for this exact process. */
export function relaunchCommand() {
  const runAsNode = process.env.ELECTRON_RUN_AS_NODE === '1'
  if (runAsNode) {
    // `dsh` CLI: [runtime, cli.js, ...args]. Keep every argument so --profile survives.
    return [process.execPath, ...process.argv.slice(1)]
  }
  // Desktop app: the executable reopens the application in its usual mode.
  return [process.execPath]
}

export function restartLogFile(root) {
  return path.join(root, 'restart.log')
}

/** Copy the detached restarter next to the plugin data, once per load. */
export function ensureRestartHelper(root) {
  const target = path.join(root, 'restart-dsh.mjs')
  try {
    fs.mkdirSync(root, { recursive: true })
    fs.copyFileSync(path.join(PACKAGE_DIR, 'scripts', 'restart-dsh.mjs'), target)
    return target
  } catch {
    return null
  }
}

/** Hand a restart to the detached helper (returns immediately). */
export function restartHarness(root) {
  const helper = ensureRestartHelper(root)
  if (!helper) return { ok: false, error: 'restart helper is missing' }
  const marker = path.join(root, 'restart.pending')
  const previous = readJson(marker, null)
  if (previous && typeof previous.at === 'string' && Date.now() - Date.parse(previous.at) < 30000) {
    return { ok: false, error: 'a restart was already requested moments ago' }
  }
  const command = relaunchCommand()
  if (!Array.isArray(command) || command.length === 0 || typeof command[0] !== 'string') {
    return { ok: false, error: 'cannot determine how to relaunch the Harness' }
  }
  try {
    writeJson(marker, { at: new Date().toISOString(), pid: process.pid, command })
  } catch { /* marker is best effort */ }
  try {
    const child = spawn(process.execPath, [
      helper,
      '--pid', String(process.pid),
      '--delay', '900',
      '--cmd', JSON.stringify(command),
      '--cwd', process.cwd(),
      '--log', restartLogFile(root),
    ], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
    child.unref()
    return { ok: true, pid: child.pid, helper, log: restartLogFile(root), restarting: true }
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) }
  }
}

/**
 * One update service per Host load: owns the release cache, the single background install job, and
 * the restart helper. The panel polls `report()` while `job.status === 'running'`.
 */
export function createUpdateService({ getSettings, ctx }) {
  let job = null

  async function install(tag) {
    if (job && job.status === 'running') return { ok: false, error: 'an install is already running', job }
    const normalized = String(tag || '').trim()
    if (!/^v?\d+\.\d+\.\d+/.test(normalized)) return { ok: false, error: 'install needs a release tag such as v0.1.0' }
    const displayTag = normalized.startsWith('v') ? normalized : `v${normalized}`
    job = { status: 'running', tag: displayTag, startedAt: new Date().toISOString(), finishedAt: null, detail: 'preparing', result: null, log: [] }
    const log = (line) => {
      job.log.push(`${new Date().toISOString()} ${line}`)
      if (job.log.length > 120) job.log.splice(0, job.log.length - 120)
      job.detail = line
    }
    try {
      const spec = `github:${PLUGIN_REPO.owner}/${PLUGIN_REPO.repo}#${displayTag}`
      log(`installing ${spec} ...`)
      let manager
      try { manager = ctx.get('pluginManager') } catch { manager = undefined }
      if (!manager || typeof manager.installBundle !== 'function') {
        throw new Error(`pluginManager is not available in this Harness; install with: dsh plugin --profile <profile> add ${spec}`)
      }
      const result = await manager.installBundle(spec, { enabled: true })
      const application = result && result.application ? result.application : 'applied'
      job.result = {
        ok: application !== 'failed',
        method: 'pluginManager',
        spec,
        application,
        version: result && result.version ? result.version : null,
        warnings: result && Array.isArray(result.warnings) ? result.warnings : [],
        restartRequired: true,
      }
      job.status = job.result.ok ? 'done' : 'failed'
      log(job.result.ok ? `installed ${displayTag} (${application}); restart the Harness to load it` : `install failed (${application})`)
      latestCache.at = 0
      latestCache.value = null
    } catch (error) {
      job.status = 'failed'
      job.result = { ok: false, error: String((error && error.message) || error) }
      log(job.result.error)
    } finally {
      job.finishedAt = new Date().toISOString()
    }
    return job
  }

  async function report(options = {}) {
    const payload = await updateReport(getSettings(), options)
    return { ...payload, job }
  }

  return {
    report,
    install,
    job: () => job,
    restart: () => restartHarness(getSettings().root),
  }
}

/** GET (report) / POST {tag} (start install) for `/dsh-safe-anything/api/update`. */
export function updateRouteHandler(service) {
  return async (req, res) => {
    if (req.method === 'GET' || req.method === 'HEAD') {
      try {
        sendJson(res, 200, await service.report({ force: false }))
      } catch (error) {
        sendJson(res, 500, { ok: false, error: String((error && error.message) || error) })
      }
      return
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'GET or POST only' })
      return
    }
    let body = ''
    await new Promise((resolve) => {
      req.on('data', (chunk) => { body += chunk; if (body.length > 64 * 1024) req.destroy() })
      req.on('end', resolve)
      req.on('error', resolve)
    })
    let payload = {}
    try { payload = body.trim() ? JSON.parse(body) : {} } catch { payload = {} }
    const result = await service.install(payload.tag)
    sendJson(res, result.ok === false && result.job && result.job.status === 'running' ? 409 : 202, { ok: true, job: result.job || result })
  }
}

/** POST `/dsh-safe-anything/api/restart`. */
export function restartRouteHandler(service) {
  return async (req, res) => {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'POST only' })
      return
    }
    const result = service.restart()
    sendJson(res, result.ok ? 202 : 409, result)
  }
}
