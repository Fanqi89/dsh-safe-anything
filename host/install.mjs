// dsh-safe-anything — upstream binary installer.
//
// Downloads the official safe-anything release for this machine from
// github.com/erkamyaman/safe-anything, verifies the release SHA256SUMS entry before unpacking, and
// installs the executable under <root>/bin/<version>/. Versioned directories are deliberate: on
// Windows a running executable cannot be overwritten, and the MCP launcher restarts its child when
// <root>/mcp.restart changes, so an upgrade moves the MCP tools onto the new binary without touching
// the Harness.
//
// Network: curl is used when available (it honors HTTPS_PROXY, which Node's fetch does not, and on
// Windows it needs --ssl-no-revoke here). GitHub mirrors (gh-proxy.com by default) are tried when
// there is no proxy or the direct attempt fails, so a blocked GitHub does not stall the install.

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  BINARY_NAME,
  IS_WINDOWS,
  UPSTREAM,
  TAG_PREFIX,
  binDir,
  compareVersions,
  downloadsDir,
  installedVersionDirs,
  packageMeta,
  pinnedSafeVersion,
  readConfigFile,
  readJson,
  releaseAsset,
  versionBinDir,
  writeJson,
} from './config.mjs'

const DEFAULT_MIRRORS = [
  'https://gh-proxy.com/',
  'https://gh-proxy.org/',
  'https://ghproxy.net/',
]

const latestCache = { at: 0, value: null }

function curlPath() {
  if (curlPath.cached !== undefined) return curlPath.cached
  try {
    const result = spawnSync(IS_WINDOWS ? 'curl.exe' : 'curl', ['--version'], { encoding: 'utf8', timeout: 5000, windowsHide: true })
    curlPath.cached = result.status === 0 ? (IS_WINDOWS ? 'curl.exe' : 'curl') : null
  } catch {
    curlPath.cached = null
  }
  return curlPath.cached
}
curlPath.cached = undefined

function envProxy() {
  return process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || ''
}

function hasProxy(proxy) {
  return Boolean(proxy || envProxy())
}

/** URL candidates: GitHub through each mirror, in an order that fits the network. */
export function urlCandidates(url, mirrorBases) {
  const isGitHubHost = /^(https?:\/\/)?(github\.com|api\.github\.com|codeload\.github\.com|objects\.githubusercontent\.com)\//i.test(url)
  if (!isGitHubHost) return [url]
  const mirrors = (Array.isArray(mirrorBases) && mirrorBases.length > 0 ? mirrorBases : DEFAULT_MIRRORS)
    .map((base) => String(base).trim())
    .filter(Boolean)
    .map((base) => (base.endsWith('/') ? base : `${base}/`))
  const proxied = mirrors.map((base) => `${base}${url}`)
  return hasProxy() ? [url, ...proxied] : [...proxied, url]
}

function curlArgs(url, { proxy, maxTime = 900, output } = {}) {
  const args = ['--fail', '--location', '--silent', '--show-error', '--retry', '2', '--retry-delay', '2', '--max-time', String(maxTime)]
  if (IS_WINDOWS) args.push('--ssl-no-revoke')
  if (proxy) args.push('--proxy', proxy)
  if (output) args.push('--output', output)
  args.push(url)
  return args
}

/** GET text from the first candidate URL that answers (curl first when present). */
export async function httpGetText(url, options = {}) {
  const { proxy, mirrors, timeoutMs = 20000 } = options
  const errors = []
  const candidates = urlCandidates(url, mirrors)
  const curl = curlPath()
  if (curl) {
    for (const candidate of candidates) {
      const result = spawnSync(curl, ['--fail', '--location', '--silent', '--show-error', '--max-time', String(Math.ceil(timeoutMs / 1000) + 5), ...(IS_WINDOWS ? ['--ssl-no-revoke'] : []), ...(proxy ? ['--proxy', proxy] : []), candidate], { encoding: 'utf8', timeout: timeoutMs + 10000, windowsHide: true })
      if (result.status === 0 && typeof result.stdout === 'string' && result.stdout.length > 0) return { text: result.stdout, url: candidate }
      errors.push(`${candidate}: ${String(result.stderr || result.status || 'no output').slice(0, 200)}`)
    }
  }
  for (const candidate of candidates) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const response = await fetch(candidate, { signal: controller.signal, headers: { accept: 'application/vnd.github+json, text/plain, */*' } })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const text = await response.text()
        if (text.length > 0) return { text, url: candidate }
        throw new Error('empty response')
      } finally {
        clearTimeout(timer)
      }
    } catch (error) {
      errors.push(`${candidate}: ${String((error && error.message) || error).slice(0, 200)}`)
    }
  }
  throw new Error(`request failed: ${url}\n${errors.join('\n')}`)
}

/** Download a URL to a file, trying mirrors; returns the URL that worked. */
export async function downloadFile(url, dest, options = {}) {
  const { proxy, mirrors, maxTime = 900 } = options
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const errors = []
  const candidates = urlCandidates(url, mirrors)
  const curl = curlPath()
  if (curl) {
    for (const candidate of candidates) {
      try { fs.rmSync(dest, { force: true }) } catch { /* ignore */ }
      const result = spawnSync(curl, curlArgs(candidate, { proxy, maxTime, output: dest }), { timeout: (maxTime + 60) * 1000, windowsHide: true })
      let size = 0
      try { size = fs.statSync(dest).size } catch { size = 0 }
      if (result.status === 0 && size > 0) return { url: candidate, bytes: size }
      errors.push(`${candidate}: ${String(result.stderr || result.status || 'no output').slice(0, 200)}`)
    }
  }
  for (const candidate of candidates) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), maxTime * 1000)
      try {
        const response = await fetch(candidate, { signal: controller.signal })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const buffer = Buffer.from(await response.arrayBuffer())
        if (buffer.length === 0) throw new Error('empty response')
        fs.writeFileSync(dest, buffer)
        return { url: candidate, bytes: buffer.length }
      } finally {
        clearTimeout(timer)
      }
    } catch (error) {
      errors.push(`${candidate}: ${String((error && error.message) || error).slice(0, 200)}`)
    }
  }
  throw new Error(`download failed: ${url}\n${errors.join('\n')}`)
}

export function sha256File(file) {
  const hash = createHash('sha256')
  const fd = fs.openSync(file, 'r')
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    let read = 0
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, read))
  } finally {
    fs.closeSync(fd)
  }
  return hash.digest('hex')
}

/** The latest upstream release version, e.g. "1.2.1". Falls back to the pinned version. */
export async function latestUpstreamVersion(options = {}) {
  const { force = false, proxy, mirrors } = options
  if (!force && latestCache.value && Date.now() - latestCache.at < 10 * 60 * 1000) {
    return { version: latestCache.value, source: 'cache' }
  }
  try {
    const api = `https://api.github.com/repos/${UPSTREAM.owner}/${UPSTREAM.repo}/releases/latest`
    const { text } = await httpGetText(api, { proxy, mirrors, timeoutMs: 20000 })
    const parsed = JSON.parse(text)
    const tag = typeof parsed.tag_name === 'string' ? parsed.tag_name.trim() : ''
    const version = tag.replace(new RegExp(`^${TAG_PREFIX}`), '')
    if (/^\d+\.\d+\.\d+/.test(version)) {
      latestCache.at = Date.now()
      latestCache.value = version
      return { version, source: 'github' }
    }
  } catch { /* fall back to the pinned version */ }
  return { version: pinnedSafeVersion(), source: 'pinned' }
}

function parseSums(text) {
  const map = new Map()
  for (const line of String(text).split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})\s+\*?(.+?)\s*$/i.exec(line.trim())
    if (match) map.set(path.basename(match[2]), match[1].toLowerCase())
  }
  return map
}

/** Find the safe-anything executable inside an extracted archive tree. */
function findBinary(dir, depth = 0) {
  if (depth > 4) return null
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return null }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isFile()) {
      const lower = entry.name.toLowerCase()
      if (IS_WINDOWS ? lower === BINARY_NAME.toLowerCase() : lower === 'safe-anything') return full
    }
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const found = findBinary(path.join(dir, entry.name), depth + 1)
    if (found) return found
  }
  return null
}

function extractArchive(archive, destDir, kind) {
  fs.mkdirSync(destDir, { recursive: true })
  if (kind === 'zip') {
    const powershell = IS_WINDOWS ? 'powershell.exe' : 'pwsh'
    const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`], { encoding: 'utf8', timeout: 180000, windowsHide: true })
    if (result.status !== 0) throw new Error(`Expand-Archive failed: ${String(result.stderr || result.stdout || result.status).slice(0, 500)}`)
    return
  }
  const result = spawnSync('tar', ['-xzf', archive, '-C', destDir], { encoding: 'utf8', timeout: 180000, windowsHide: true })
  if (result.status !== 0) throw new Error(`tar failed: ${String(result.stderr || result.stdout || result.status).slice(0, 500)}`)
}

/** Write <root>/mcp.restart so the running MCP launcher restarts its child on the new binary. */
export function writeRestartMarker(root) {
  try {
    fs.mkdirSync(root, { recursive: true })
    fs.writeFileSync(path.join(root, 'mcp.restart'), `${new Date().toISOString()}\n`)
  } catch { /* best effort */ }
}

/**
 * Install (or reinstall) an upstream safe-anything version.
 * @returns {ok, version, path, sha256, bytes, alreadyInstalled, output}
 */
export async function installBinary(settings, options = {}) {
  const { force = false, onLog = () => {} } = options
  const root = settings.root
  const log = (line) => { try { onLog(line) } catch { /* ignore */ } }
  const fileConfig = readConfigFile(root)
  const requested = typeof options.version === 'string' && options.version.trim() ? options.version.trim() : 'latest'
  let version = requested.replace(new RegExp(`^${TAG_PREFIX}`), '')
  if (requested === 'latest') {
    log('resolving the latest upstream release ...')
    const latest = await latestUpstreamVersion({ force, proxy: settings.proxy, mirrors: settings.downloadMirrors })
    version = latest.version
    log(`latest safe-anything is ${version} (${latest.source})`)
  }
  if (!/^\d+\.\d+\.\d+/.test(version)) throw new Error(`invalid version "${requested}"`)

  const existing = path.join(versionBinDir(root, version), BINARY_NAME)
  if (!force && fs.existsSync(existing)) {
    const installed = typeof fileConfig.installedVersion === 'string' ? fileConfig.installedVersion : version
    if (compareVersions(installed, version) === 0) {
      return { ok: true, alreadyInstalled: true, version, path: existing, bytes: fs.statSync(existing).size, output: `safe-anything ${version} is already installed at ${existing}` }
    }
  }

  const asset = releaseAsset(version)
  log(`downloading ${asset.name} ...`)
  const downloads = downloadsDir(root)
  fs.mkdirSync(downloads, { recursive: true })

  log('fetching SHA256SUMS ...')
  const sumsText = await httpGetText(asset.sumsUrl, { proxy: settings.proxy, mirrors: settings.downloadMirrors, timeoutMs: 30000 })
  const sums = parseSums(sumsText.text)
  const expected = sums.get(asset.name)
  if (!expected) throw new Error(`SHA256SUMS for v${version} does not list ${asset.name}`)

  const archive = path.join(downloads, asset.name)
  let downloaded = { url: null, bytes: 0 }
  let reuse = false
  if (!force && fs.existsSync(archive) && sha256File(archive) === expected) {
    reuse = true
    downloaded = { url: 'cached', bytes: fs.statSync(archive).size }
    log('reusing the cached archive (SHA256 matches)')
  } else {
    downloaded = await downloadFile(asset.url, archive, { proxy: settings.proxy, mirrors: settings.downloadMirrors })
  }
  const digest = sha256File(archive)
  if (digest !== expected) {
    try { fs.rmSync(archive, { force: true }) } catch { /* ignore */ }
    throw new Error(`SHA256 mismatch for ${asset.name}: expected ${expected}, got ${digest}`)
  }
  log(`verified SHA256 ${digest.slice(0, 16)}… (${(downloaded.bytes / 1024 / 1024).toFixed(2)} MiB)${reuse ? ' from cache' : ''}`)

  const staging = path.join(downloads, `extract-${version}-${process.pid}`)
  try { fs.rmSync(staging, { recursive: true, force: true }) } catch { /* ignore */ }
  log('unpacking ...')
  extractArchive(archive, staging, asset.kind)
  const source = findBinary(staging)
  if (!source) throw new Error(`no safe-anything executable found inside ${asset.name}`)

  const targetDir = versionBinDir(root, version)
  fs.mkdirSync(targetDir, { recursive: true })
  const target = path.join(targetDir, BINARY_NAME)
  try { fs.rmSync(target, { force: true }) } catch { /* ignore */ }
  fs.copyFileSync(source, target)
  if (!IS_WINDOWS) fs.chmodSync(target, 0o755)

  const probe = spawnSync(target, ['--version'], { encoding: 'utf8', timeout: 15000, windowsHide: true })
  const probed = /(\d+\.\d+\.\d+)/.exec(`${probe.stdout || ''} ${probe.stderr || ''}`)
  if (!probed || compareVersions(probed[1], version) !== 0) {
    throw new Error(`installed binary reports version ${probed ? probed[1] : '(none)'}, expected ${version}`)
  }

  writeJson(path.join(root, 'config.json'), {
    ...readJson(path.join(root, 'config.json'), {}),
    binaryPath: target,
    installedVersion: version,
    installedAt: new Date().toISOString(),
    upstream: UPSTREAM.url,
    asset: asset.name,
  })
  writeRestartMarker(root)
  try { fs.rmSync(staging, { recursive: true, force: true }) } catch { /* ignore */ }
  try { fs.rmSync(archive, { force: true }) } catch { /* ignore */ }

  log(`installed safe-anything ${version} at ${target}`)
  return {
    ok: true,
    alreadyInstalled: false,
    version,
    path: target,
    sha256: digest,
    bytes: fs.statSync(target).size,
    output: `installed safe-anything ${version} (${asset.name}, sha256 ${digest.slice(0, 16)}…) at ${target}. The MCP launcher restarts onto the new binary; the mcp__safe-anything__* tools keep working.`,
  }
}

/** What the status report needs about the installed copies. */
export function installState(settings) {
  const root = settings.root
  const versions = installedVersionDirs(root)
  const config = readConfigFile(root)
  const meta = packageMeta()
  return {
    root,
    versions,
    configuredVersion: typeof config.installedVersion === 'string' ? config.installedVersion : null,
    installedAt: typeof config.installedAt === 'string' ? config.installedAt : null,
    pinnedVersion: pinnedSafeVersion(),
    pluginVersion: typeof meta.version === 'string' ? meta.version : '0.0.0',
    platform: `${process.platform}-${process.arch}`,
    node: process.versions.node,
  }
}

export { DEFAULT_MIRRORS, binDir, downloadsDir, versionBinDir }
