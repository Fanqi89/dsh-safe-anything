#!/usr/bin/env node
// dsh-safe-anything — unit tests for the Host half (no Harness required).
//
//   node tests/run.mjs
//
// Covers: version comparison and release asset naming, settings precedence, <root>/ui.json
// round-trips, GitHub mirror candidate ordering, SHA256 file hashing, and the management-route auth
// fence (Host/Origin/Bearer + token route).

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const load = (relative) => import(pathToFileURL(path.join(root, relative)).href)
const { compareVersions, releaseAsset, normalizeRowConfig, resolveSettings, rootDir, dshHome, pinnedSafeVersion, BINARY_NAME } = await load('host/config.mjs')
const { readUi, updateUi, UI_DEFAULTS } = await load('host/ui-prefs.mjs')
const { urlCandidates, sha256File } = await load('host/install.mjs')
const { hostAllowed, originAllowed, bearerOf, guarded, tokenRouteHandler, sendJson, TOKEN_ROUTE_AUTH, safeRouteAuth, confirmDshSession, sessionProbe } = await load('host/http-auth.mjs')
const { installTool } = await load('host/index.js')

let passed = 0
const failures = []
const asyncChecks = []
function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`ok ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`FAIL ${name}: ${String((error && error.message) || error)}`)
  }
}
function testAsync(name, fn) {
  asyncChecks.push((async () => {
    try {
      await fn()
      passed += 1
      console.log(`ok ${name}`)
    } catch (error) {
      failures.push({ name, error })
      console.log(`FAIL ${name}: ${String((error && error.message) || error)}`)
    }
  })())
}

// --- versions --------------------------------------------------------------------------------
test('compareVersions orders normal releases', () => {
  assert.equal(compareVersions('1.2.1', '1.2.0'), 1)
  assert.equal(compareVersions('1.2.0', '1.2.1'), -1)
  assert.equal(compareVersions('1.2.1', '1.2.1'), 0)
  assert.equal(compareVersions('0.1.0', '0.10.0'), -1)
  assert.equal(compareVersions('1.0.0', '1.0.0-rc.1'), 1)
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0-rc.2'), -1)
})

test('releaseAsset picks the official Windows asset', () => {
  const asset = releaseAsset('1.2.1')
  assert.equal(asset.tag, 'v1.2.1')
  assert.match(asset.name, /^safe-anything-v1\.2\.1-/)
  assert.match(asset.name, /\.(zip|tar\.gz)$/)
  assert.match(asset.url, /github\.com\/erkamyaman\/safe-anything\/releases\/download\/v1\.2\.1\//)
  assert.match(asset.sumsUrl, /SHA256SUMS$/)
  if (process.platform === 'win32') assert.equal(asset.name, 'safe-anything-v1.2.1-x86_64-pc-windows-msvc.zip')
  assert.equal(asset.kind, process.platform === 'win32' ? 'zip' : 'tar.gz')
})

test('pinned version comes from package.json', () => {
  const meta = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.equal(pinnedSafeVersion(), meta.safeVersion)
})

// --- settings --------------------------------------------------------------------------------
test('normalizeRowConfig accepts null and rejects junk', () => {
  const empty = normalizeRowConfig(null)
  assert.equal(empty.binaryPath, undefined)
  assert.deepEqual(empty.trustedHosts, [])
  assert.equal(empty.allowNonLoopback, false)
  const given = normalizeRowConfig({ binaryPath: '  C:\\tools\\safe.exe ', allowNonLoopback: true, trustedHosts: ['myhost:51404', 42], downloadMirrors: [' https://gh-proxy.com/ ', null] })
  assert.equal(given.allowNonLoopback, true)
  assert.deepEqual(given.trustedHosts, ['myhost:51404'])
  assert.deepEqual(given.downloadMirrors, ['https://gh-proxy.com/'])
  assert.ok(path.isAbsolute(given.binaryPath))
})

test('resolveSettings precedence: env > config.json > row', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-sa-settings-'))
  const previousEnv = process.env.DSH_SAFE_ROOT
  try {
    process.env.DSH_SAFE_ROOT = temp
    fs.writeFileSync(path.join(temp, 'config.json'), JSON.stringify({ binaryPath: path.join(temp, 'from-config.exe'), proxy: 'http://config-proxy' }))
    const settings = resolveSettings({ binaryPath: path.join(temp, 'from-row.exe'), proxy: 'http://row-proxy' })
    assert.equal(settings.root, temp)
    assert.equal(settings.binaryPath, path.join(temp, 'from-config.exe'))
    assert.equal(settings.proxy, 'http://config-proxy')
    process.env.DSH_SAFE_BINARY = path.join(temp, 'from-env.exe')
    process.env.DSH_SAFE_PROXY = 'http://env-proxy'
    const overridden = resolveSettings({})
    assert.equal(overridden.binaryPath, path.join(temp, 'from-env.exe'))
    assert.equal(overridden.proxy, 'http://env-proxy')
  } finally {
    delete process.env.DSH_SAFE_BINARY
    delete process.env.DSH_SAFE_PROXY
    if (previousEnv === undefined) delete process.env.DSH_SAFE_ROOT
    else process.env.DSH_SAFE_ROOT = previousEnv
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('rootDir and dshHome honor DSH_HOME / DSH_SAFE_ROOT', () => {
  const previousHome = process.env.DSH_HOME
  const previousRoot = process.env.DSH_SAFE_ROOT
  try {
    delete process.env.DSH_SAFE_ROOT
    process.env.DSH_HOME = path.join(os.tmpdir(), 'fake-dsh-home')
    assert.equal(dshHome(), path.join(os.tmpdir(), 'fake-dsh-home'))
    assert.equal(rootDir({}), path.join(os.tmpdir(), 'fake-dsh-home', 'plugins-data', 'dsh-safe-anything'))
    process.env.DSH_SAFE_ROOT = path.join(os.tmpdir(), 'fake-safe-root')
    assert.equal(rootDir({}), path.join(os.tmpdir(), 'fake-safe-root'))
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    if (previousRoot === undefined) delete process.env.DSH_SAFE_ROOT
    else process.env.DSH_SAFE_ROOT = previousRoot
  }
})

test('binary name follows the platform', () => {
  assert.equal(BINARY_NAME, process.platform === 'win32' ? 'safe-anything.exe' : 'safe-anything')
})

// --- ui prefs --------------------------------------------------------------------------------
test('ui prefs default, round-trip and validation', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-sa-ui-'))
  try {
    assert.deepEqual(readUi(temp), UI_DEFAULTS)
    fs.writeFileSync(path.join(temp, 'ui.json'), '{ not json ')
    assert.deepEqual(readUi(temp), UI_DEFAULTS)
    const updated = updateUi(temp, { tools: { mcp: false }, lang: 'zh', composerChip: false })
    assert.equal(updated.tools.mcp, false)
    assert.equal(updated.tools.host, true)
    assert.equal(updated.lang, 'zh')
    assert.equal(updated.composerChip, false)
    assert.deepEqual(readUi(temp), updated)
    const merged = updateUi(temp, { tools: { host: false } })
    assert.equal(merged.tools.mcp, false)
    assert.equal(merged.tools.host, false)
    assert.equal(merged.lang, 'zh')
    const ignored = updateUi(temp, { lang: 'klingon', tools: { mcp: 'yes' } })
    assert.equal(ignored.lang, 'zh')
    assert.equal(ignored.tools.mcp, false)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

// --- mirrors ---------------------------------------------------------------------------------
test('GitHub URLs go through mirrors when no proxy is configured', () => {
  const names = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]))
  for (const name of names) delete process.env[name]
  try {
    const candidates = urlCandidates('https://github.com/a/b/releases/download/v1/x.zip', ['https://gh-proxy.com/'])
    assert.equal(candidates[0], 'https://gh-proxy.com/https://github.com/a/b/releases/download/v1/x.zip')
    assert.equal(candidates[candidates.length - 1], 'https://github.com/a/b/releases/download/v1/x.zip')
    assert.equal(urlCandidates('https://example.com/x', []).length, 1)
    process.env.HTTPS_PROXY = 'http://127.0.0.1:1234'
    const proxied = urlCandidates('https://api.github.com/repos/a/b', ['https://gh-proxy.com/'])
    assert.equal(proxied[0], 'https://api.github.com/repos/a/b')
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name]
      else process.env[name] = previous[name]
    }
  }
})

// --- hashing ---------------------------------------------------------------------------------
test('sha256File matches the known digest', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-sa-sha-'))
  try {
    const file = path.join(temp, 'x.txt')
    fs.writeFileSync(file, 'hello')
    assert.equal(sha256File(file), '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

// --- auth fence ------------------------------------------------------------------------------
function fakeRes() {
  const res = { statusCode: 0, headers: {}, body: '', setHeader(name, value) { this.headers[name] = value }, end(text) { this.body = text } }
  return res
}
function fakeReq(headers, method = 'GET') {
  return { method, headers, url: '/' }
}
const auth = { token: 't'.repeat(40), allowNonLoopback: false, trustedHosts: [], connection: () => undefined }

test('host fence accepts loopback and rejects rebinding', () => {
  assert.equal(hostAllowed(fakeReq({ host: '127.0.0.1:51404' }), auth), true)
  assert.equal(hostAllowed(fakeReq({ host: 'localhost:51404' }), auth), true)
  assert.equal(hostAllowed(fakeReq({ host: 'evil.example:51404' }), auth), false)
  assert.equal(hostAllowed(fakeReq({ host: '192.168.1.5:51404' }), auth), false)
  const widened = { ...auth, allowNonLoopback: true, trustedHosts: ['192.168.1.5:51404'] }
  assert.equal(hostAllowed(fakeReq({ host: '192.168.1.5:51404' }), widened), true)
})

test('origin fence rejects cross-site origins', () => {
  assert.equal(originAllowed(fakeReq({ host: '127.0.0.1:51404', origin: 'http://127.0.0.1:51404' }), auth), true)
  assert.equal(originAllowed(fakeReq({ host: '127.0.0.1:51404', origin: 'https://evil.example' }), auth), false)
  assert.equal(originAllowed(fakeReq({ host: '127.0.0.1:51404', origin: 'http://127.0.0.1:9999' }), auth), false)
})

test('bearer parsing is strict', () => {
  assert.equal(bearerOf(fakeReq({ authorization: `Bearer ${auth.token}` })), auth.token)
  assert.equal(bearerOf(fakeReq({ authorization: `bearer ${auth.token}` })), auth.token)
  assert.equal(bearerOf(fakeReq({ authorization: 'Basic abc' })), undefined)
  assert.equal(bearerOf(fakeReq({})), undefined)
})

testAsync('guarded() answers 401 without a bearer token', async () => {
  const handler = guarded(async (req, res) => { sendJson(res, 200, { ok: true }) }, auth)
  const res = fakeRes()
  await handler(fakeReq({ host: '127.0.0.1:51404' }), res)
  assert.equal(res.statusCode, 401)
  assert.match(res.body, /unauthorized/)
})

testAsync('guarded() answers 403 for a forged Host', async () => {
  const handler = guarded(async (req, res) => { sendJson(res, 200, { ok: true }) }, auth)
  const res = fakeRes()
  await handler(fakeReq({ host: 'evil.example', authorization: `Bearer ${auth.token}` }), res)
  assert.equal(res.statusCode, 403)
})

testAsync('guarded() admits a loopback bearer request', async () => {
  const handler = guarded(async (req, res) => { sendJson(res, 200, { ok: true }) }, auth)
  const res = fakeRes()
  await handler(fakeReq({ host: '127.0.0.1:51404', authorization: `Bearer ${auth.token}` }), res)
  assert.equal(res.statusCode, 200)
  assert.match(res.body, /"ok":true/)
})

// A live Peer: the only thing `confirmDshSession` accepts as proof of a DSH session.
const peer = { signal: { aborted: false } }
const sessionAuth = { ...auth, connection: () => ({ admit: () => ({ peer }) }) }

testAsync('token route needs no bearer but is GET-only', async () => {
  const handler = tokenRouteHandler(sessionAuth)
  const res = fakeRes()
  await handler(fakeReq({ host: '127.0.0.1:51404' }), res)
  assert.equal(res.statusCode, 200)
  assert.match(res.body, new RegExp(auth.token))
  const post = fakeRes()
  await handler(fakeReq({ host: '127.0.0.1:51404' }, 'POST'), post)
  assert.equal(post.statusCode, 405)
  assert.equal(TOKEN_ROUTE_AUTH, 'required')
})

// The maintainer's requirement: the credential-minting route must refuse when the DSH session
// cannot be confirmed. A missing hook must read as "unconfirmed", never as "admitted".
testAsync('token route refuses every unconfirmed session', async () => {
  const cases = [
    ['no connection service', () => undefined, 401],
    ['no session hook at all', () => ({}), 401],
    ['admit rejects 401', () => ({ admit: () => ({ rejection: 401 }) }), 401],
    ['admit rejects 503', () => ({ admit: () => ({ rejection: 503 }) }), 401],
    ['admit rejects 403 on source policy', () => ({ admit: () => ({ rejection: 403 }) }), 403],
    ['admit throws', () => ({ admit: () => { throw new Error('boom') } }), 401],
    ['admit returns no peer', () => ({ admit: () => ({}) }), 401],
    ['peer already aborted', () => ({ admit: () => ({ peer: { signal: { aborted: true } } }) }), 401],
    ['legacy hook rejects', () => ({ requestRejection: () => 401 }), 401],
    ['legacy hook unknown answer', () => ({ requestRejection: () => 500 }), 401],
    ['legacy hook throws', () => ({ requestRejection: () => { throw new Error('boom') } }), 401],
  ]
  for (const [label, connection, expected] of cases) {
    const res = fakeRes()
    await tokenRouteHandler({ ...auth, connection })(fakeReq({ host: '127.0.0.1:51404' }), res)
    assert.equal(res.statusCode, expected, label)
    assert.doesNotMatch(res.body, new RegExp(auth.token), `${label} must not leak the token`)
  }
})

testAsync('token route accepts a confirmed session from each DSH line', async () => {
  const lines = [
    ['current admit()', { admit: () => ({ peer }) }],
    ['credential registry', { authentication: { authenticate: () => ({ peer }) } }],
    ['legacy requestRejection', { requestRejection: () => undefined }],
    // source policy may reject first; a credential peer still confirms the session
    ['admit rejects, credential peer', { admit: () => ({ rejection: 403 }), authentication: { authenticate: () => ({ peer }) } }],
  ]
  for (const [label, connection] of lines) {
    const res = fakeRes()
    await tokenRouteHandler({ ...auth, connection })(fakeReq({ host: '127.0.0.1:51404' }), res)
    assert.equal(res.statusCode, 200, label)
    assert.match(res.body, new RegExp(auth.token), label)
  }
})

test('session confirmation reports which hooks the build offers', () => {
  assert.deepEqual(sessionProbe(undefined), { available: false, mechanisms: [] })
  assert.deepEqual(sessionProbe({}), { available: false, mechanisms: [] })
  assert.deepEqual(sessionProbe({ admit() {} }), { available: true, mechanisms: ['connection.admit'] })
  assert.deepEqual(
    sessionProbe({ admit() {}, authentication: { authenticate() {} }, requestRejection() {} }),
    { available: true, mechanisms: ['connection.admit', 'connection.authentication', 'connection.requestRejection'] },
  )
  // A throwing getter must not be treated as an available mechanism.
  const hostile = { get admission() { throw new Error('no') } }
  assert.equal(sessionProbe(hostile).available, false)
  assert.equal(confirmDshSession(undefined, fakeReq({})).confirmed, false)
})

test('route auth marks browser requests required and CLI requests anonymous', () => {
  assert.equal(safeRouteAuth({ headers: { 'sec-fetch-site': 'same-origin' } }), 'required')
  assert.equal(safeRouteAuth({ headers: { 'sec-fetch-site': 'none' } }), 'anonymous')
  assert.equal(safeRouteAuth({ headers: {} }), 'anonymous')
  assert.equal(safeRouteAuth({ headers: { origin: 'http://127.0.0.1:51404' } }), 'required')
})

// --- marketplace metadata contract -----------------------------------------------------------
// Community indexes (dshopen.org, dsh.so, dshmarketplace.dev, dpharness.com) read these fields; a
// missing one is why a plugin silently never gets listed. Keep this test strict.
test('marketplace metadata contract', () => {
  const read = (name) => fs.readFileSync(path.join(root, name), 'utf8')
  const pkg = JSON.parse(read('package.json'))
  const meta = JSON.parse(read('dsh.plugin.json'))
  assert.equal(pkg.name, 'dsh-safe-anything')
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
  assert.equal(pkg.author, 'Fanqi89')
  assert.equal(pkg.license, 'MIT')
  assert.ok(typeof pkg.description === 'string' && pkg.description.length > 80, 'description is present')
  assert.ok(pkg.icon && fs.existsSync(path.join(root, pkg.icon)), 'icon file exists')
  assert.ok(fs.statSync(path.join(root, pkg.icon)).size < 262144, 'icon is under the 256 KiB limit')
  assert.match(pkg.repository.url, /github\.com\/Fanqi89\/dsh-safe-anything/)
  assert.match(pkg.homepage, /dsh-safe-anything/)
  assert.match(pkg.bugs.url, /issues/)
  for (const keyword of ['dsh', 'dsh-plugin', 'deepseek-harness', 'safe-anything', 'security', 'sast', 'mcp']) {
    assert.ok(pkg.keywords.includes(keyword), `keyword ${keyword} is present`)
  }
  assert.ok(pkg.engines && pkg.engines.dsh, 'engines.dsh is declared')
  assert.ok(pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch, 'dsh.bundle.patch is declared')
  assert.ok(fs.existsSync(path.join(root, pkg.dsh.bundle.patch)), 'the patch file exists')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.ok(Array.isArray(pkg.dsh.client.inject) && pkg.dsh.client.inject.length >= 2)
  assert.equal(meta.id, pkg.name)
  assert.equal(meta.version, pkg.version)
  assert.equal(meta.engines.dsh, pkg.engines.dsh)
  assert.ok(meta.contributes.tools.includes('safe_status'))
  assert.ok(meta.contributes.mcp.includes('safe-anything'))
  assert.ok(fs.readFileSync(path.join(root, 'LICENSE'), 'utf8').startsWith('MIT License'))
  const readme = read('README.md')
  assert.ok(readme.startsWith('<p align="center">'), 'the README opens with the centered icon block')
  assert.ok(readme.includes('icon.svg'), 'the README renders the icon')
  assert.ok(readme.includes('Download ZIP'), 'the README documents the ZIP install path')
  assert.ok(readme.includes('dsh plugin --profile desktop add'), 'the README documents the CLI install')
  assert.ok(readme.includes('github:Fanqi89/dsh-safe-anything'), 'the README documents the GitHub URL install')
  assert.ok(readme.includes('Marketplace & discovery'), 'the README documents the marketplace contract')
  for (const file of ['README.md', 'CHANGELOG.md', 'NOTICE.md', 'RELEASING.md', 'cordis.patch.yml', 'client.js', 'host/index.js', 'scripts/mcp-launcher.cjs']) {
    assert.ok(fs.existsSync(path.join(root, file)), `${file} is shipped`)
  }
})

// --- model-initiated installs need a one-shot host approval -----------------------------------
testAsync('safe_install cannot download without a one-shot host approval', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-safe-anything-approval-'))
  let installs = 0
  const make = (approval) => installTool(
    () => ({ ctx: { get: (name) => (name === 'approval' ? approval : undefined) }, settings: { root: dir }, toggleHostTools: () => {} }),
    { installBinary: async () => { installs += 1; return { ok: true, output: 'fake install' } } },
  )
  const exec = { agent: {}, callId: 'call-1' }
  let result = await make({ request: async () => 'rejected' }).execute({}, exec)
  assert.equal(result.ok, false)
  assert.equal(result.approval, 'rejected')
  assert.equal(installs, 0, 'rejected approval must not download')
  result = await make({ request: async () => 'allowed-once' }).execute({}, exec)
  assert.equal(result.ok, true)
  assert.equal(result.approval, 'allowed-once')
  assert.equal(installs, 1)
  const outcomes = fs.readFileSync(path.join(dir, 'consent.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line).outcome)
  assert.deepEqual(outcomes, ['rejected', 'allowed-once'])
})

await Promise.all(asyncChecks)
console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(`\n${failure.name}\n${failure.error && failure.error.stack}`)
  process.exit(1)
}
