// dsh-safe-anything — shared paths, config and binary discovery.
//
// Everything the Host half and the MCP launcher need to agree on lives here: where the plugin data
// directory is, how <root>/config.json and <root>/ui.json are read and written, which release asset
// belongs to this machine, and how the installed safe-anything binary is found and versioned.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const IS_WINDOWS = process.platform === 'win32'
export const IS_MAC = process.platform === 'darwin'
export const BINARY_NAME = IS_WINDOWS ? 'safe-anything.exe' : 'safe-anything'

/** Upstream project this plugin bridges. */
export const UPSTREAM = { owner: 'erkamyaman', repo: 'safe-anything', url: 'https://github.com/erkamyaman/safe-anything' }
/** This plugin's own repository (self-update). */
export const PLUGIN_REPO = { owner: 'Fanqi89', repo: 'dsh-safe-anything' }

/** Release tags keep the leading "v"; versions do not. */
export const TAG_PREFIX = 'v'

/** Read the bundled package metadata once. */
export function packageMeta() {
  try {
    return JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8'))
  } catch {
    return { name: 'dsh-safe-anything', version: '0.0.0' }
  }
}

/** The upstream version this plugin was built and verified against. */
export function pinnedSafeVersion() {
  const meta = packageMeta()
  return typeof meta.safeVersion === 'string' && /^\d+\.\d+\.\d+/.test(meta.safeVersion) ? meta.safeVersion : '1.2.1'
}

/** DSH home: DSH_HOME when the Harness sets it, else the usual per-user location. */
export function dshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim()) return path.resolve(fromEnv.trim())
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir()
  return path.join(home, '.dsh')
}

/** Plugin data directory. */
export function rootDir(settings = {}) {
  if (typeof settings.root === 'string' && settings.root.trim()) return path.resolve(settings.root.trim())
  const fromEnv = process.env.DSH_SAFE_ROOT
  if (typeof fromEnv === 'string' && fromEnv.trim()) return path.resolve(fromEnv.trim())
  return path.join(dshHome(), 'plugins-data', 'dsh-safe-anything')
}

export function binDir(root) {
  return path.join(root, 'bin')
}

export function versionBinDir(root, version) {
  return path.join(root, 'bin', version)
}

export function downloadsDir(root) {
  return path.join(root, 'downloads')
}

export function configFile(root) {
  return path.join(root, 'config.json')
}

export function uiFile(root) {
  return path.join(root, 'ui.json')
}

export function readJson(file, fallback = null) {
  try {
    const text = fs.readFileSync(file, 'utf8')
    const value = JSON.parse(text)
    return value && typeof value === 'object' ? value : fallback
  } catch {
    return fallback
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(tmp, file)
}

/** Read <root>/config.json (written by the installer/panel). */
export function readConfigFile(root) {
  return readJson(configFile(root), {})
}

/** Normalize the patch row config; `config:` with only comments parses as null. */
export function normalizeRowConfig(raw) {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const stringList = (input) => (Array.isArray(input) ? input.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim()) : undefined)
  return {
    binaryPath: typeof value.binaryPath === 'string' && value.binaryPath.trim() ? path.resolve(value.binaryPath.trim()) : undefined,
    root: typeof value.root === 'string' && value.root.trim() ? path.resolve(value.root.trim()) : undefined,
    proxy: typeof value.proxy === 'string' && value.proxy.trim() ? value.proxy.trim() : undefined,
    downloadMirrors: stringList(value.downloadMirrors),
    allowNonLoopback: value.allowNonLoopback === true,
    trustedHosts: stringList(value.trustedHosts) || [],
  }
}

/** Effective settings: row config < <root>/config.json < environment. */
export function resolveSettings(rowConfig = {}) {
  const row = normalizeRowConfig(rowConfig)
  const root = rootDir(row)
  const file = readConfigFile(root)
  const envBinary = process.env.DSH_SAFE_BINARY && process.env.DSH_SAFE_BINARY.trim()
  const envProxy = process.env.DSH_SAFE_PROXY && process.env.DSH_SAFE_PROXY.trim()
  return {
    ...row,
    root,
    binaryPath: envBinary ? path.resolve(envBinary) : (typeof file.binaryPath === 'string' && file.binaryPath.trim() ? path.resolve(file.binaryPath.trim()) : row.binaryPath),
    proxy: envProxy || (typeof file.proxy === 'string' && file.proxy.trim() ? file.proxy.trim() : row.proxy),
    downloadMirrors: Array.isArray(file.downloadMirrors) && file.downloadMirrors.length > 0 ? file.downloadMirrors : row.downloadMirrors,
    // Installer bookkeeping.
    installedVersion: typeof file.installedVersion === 'string' ? file.installedVersion : undefined,
    installedAt: typeof file.installedAt === 'string' ? file.installedAt : undefined,
  }
}

/** Is this a usable executable file? */
export function existsFile(file) {
  try {
    return typeof file === 'string' && file.length > 0 && fs.statSync(file).isFile()
  } catch {
    return false
  }
}

/** Run `<binary> --version` and return the version string, or null. */
export function probeVersion(binary, timeoutMs = 5000) {
  if (!existsFile(binary)) return null
  try {
    const result = spawnSync(binary, ['--version'], { encoding: 'utf8', timeout: timeoutMs, windowsHide: true })
    const text = `${result.stdout || ''} ${result.stderr || ''}`
    const match = /(\d+\.\d+\.\d+)/.exec(text)
    return match ? match[1] : null
  } catch {
    return null
  }
}

/** Version directories under <root>/bin, newest first. */
export function installedVersionDirs(root) {
  try {
    return fs.readdirSync(binDir(root), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d+\.\d+\.\d+/.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => compareVersions(b, a))
  } catch {
    return []
  }
}

/** Which path on PATH would run, if any (no shell, cross-platform). */
export function whichOnPath(name = BINARY_NAME) {
  const pathValue = process.env.PATH || process.env.Path || ''
  const parts = pathValue.split(path.delimiter).filter(Boolean)
  const exts = IS_WINDOWS ? ['', '.exe', '.cmd', '.bat'] : ['']
  for (const dir of parts) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${name}${ext}`)
      if (existsFile(candidate)) return candidate
    }
  }
  return null
}

/**
 * Resolve the safe-anything binary to run.
 * Order: settings.binaryPath (env > config.json > row) > managed <root>/bin/<newest>/ > PATH.
 */
export function resolveBinary(settings) {
  const candidates = []
  if (settings.binaryPath) candidates.push({ source: 'config', path: settings.binaryPath })
  const root = settings.root
  for (const version of installedVersionDirs(root)) {
    candidates.push({ source: 'managed', path: path.join(versionBinDir(root, version), BINARY_NAME), version })
  }
  const onPath = whichOnPath()
  if (onPath) candidates.push({ source: 'path', path: onPath })
  for (const candidate of candidates) {
    if (!existsFile(candidate.path)) continue
    const version = probeVersion(candidate.path)
    if (version) return { ...candidate, version }
  }
  const first = candidates.find((candidate) => existsFile(candidate.path))
  return first ? { ...first, version: null } : { path: null, source: null, version: null }
}

/** Platform release asset for an upstream version. */
export function releaseAsset(version) {
  const arch = process.arch
  const tag = `${TAG_PREFIX}${version}`
  let triple
  if (IS_WINDOWS) triple = 'x86_64-pc-windows-msvc'
  else if (IS_MAC) triple = arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'
  else triple = arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu'
  const ext = IS_WINDOWS ? 'zip' : 'tar.gz'
  return {
    tag,
    name: `safe-anything-${tag}-${triple}.${ext}`,
    kind: IS_WINDOWS ? 'zip' : 'tar.gz',
    url: `https://github.com/${UPSTREAM.owner}/${UPSTREAM.repo}/releases/download/${tag}/safe-anything-${tag}-${triple}.${ext}`,
    sumsUrl: `https://github.com/${UPSTREAM.owner}/${UPSTREAM.repo}/releases/download/${tag}/SHA256SUMS`,
  }
}

/** Semantic-ish compare for dotted versions with optional prerelease suffix. */
export function compareVersions(left, right) {
  const parse = (value) => {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+](.*))?$/.exec(String(value || '').trim())
    return match ? { nums: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] || '' } : null
  }
  const a = parse(left)
  const b = parse(right)
  if (!a && !b) return 0
  if (!a) return -1
  if (!b) return 1
  for (let index = 0; index < 3; index += 1) {
    if (a.nums[index] !== b.nums[index]) return a.nums[index] < b.nums[index] ? -1 : 1
  }
  if (a.pre === b.pre) return 0
  if (!a.pre) return 1
  if (!b.pre) return -1
  return a.pre < b.pre ? -1 : 1
}
