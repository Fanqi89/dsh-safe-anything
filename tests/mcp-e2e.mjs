#!/usr/bin/env node
// dsh-safe-anything — MCP row end-to-end test.
//
//   node tests/mcp-e2e.mjs <dshHome>
//
// Reproduces exactly what the Harness does for the `safe-anything-mcp` row: it reads the inline
// launcher script out of cordis.patch.yml, starts it with the same env (ELECTRON_RUN_AS_NODE,
// DSH_HOME), then speaks MCP over stdio: initialize, notifications/initialized, tools/list, and a
// tools/call `scan` against a fixture with a leaked token. It also checks that <root>/mcp-launcher.cjs
// was found (the Host half writes it) and that the child scanner was really launched.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const rootDir = path.resolve(here, '..')
const dshHome = process.argv[2] ? path.resolve(process.argv[2]) : process.env.DSH_HOME
if (!dshHome) {
  console.error('usage: node tests/mcp-e2e.mjs <DSH_HOME>')
  process.exit(2)
}
const pluginRoot = path.join(dshHome, 'plugins-data', 'dsh-safe-anything')
process.env.DSH_HOME = dshHome
delete process.env.DSH_SAFE_ROOT
const load = (relative) => import(pathToFileURL(path.join(rootDir, relative)).href)

const config = await load('host/config.mjs')
const install = await load('host/install.mjs')

// The Host half normally copies the launcher during apply(); do the same when testing standalone.
fs.mkdirSync(pluginRoot, { recursive: true })
fs.copyFileSync(path.join(rootDir, 'scripts', 'mcp-launcher.cjs'), path.join(pluginRoot, 'mcp-launcher.cjs'))
const settings = config.resolveSettings({})
const binary = config.resolveBinary(settings)
assert.ok(binary.path, 'install the binary first (tests/install-e2e.mjs)')
console.log(`binary: ${binary.path} (${binary.version})`)

// --- pull the inline launcher out of the patch (same text the Loader runs) ---------------------
const patch = fs.readFileSync(path.join(rootDir, 'cordis.patch.yml'), 'utf8')
const lines = patch.split(/\r?\n/)
const start = lines.findIndex((line) => /^\s*-\s*>-\s*$/.test(line))
assert.ok(start >= 0, 'cordis.patch.yml has an inline launcher block')
const indent = lines[start].match(/^\s*/)[0].length
const block = []
for (let index = start + 1; index < lines.length; index += 1) {
  const line = lines[index]
  if (line.trim() === '') break
  const lineIndent = line.match(/^\s*/)[0].length
  if (lineIndent <= indent) break
  block.push(line.trim())
}
const inlineScript = block.join(' ')
assert.match(inlineScript, /mcp-launcher\.cjs/, 'the launcher script is referenced')
console.log(`inline launcher: ${inlineScript.length} chars`)

// --- MCP conversation ------------------------------------------------------------------------
const child = spawn(process.execPath, ['-e', inlineScript], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: dshHome },
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
})
let stdout = ''
let stderr = ''
child.stdout.on('data', (chunk) => { stdout += chunk })
child.stderr.on('data', (chunk) => { stderr += chunk })
child.on('error', (error) => { console.error('launcher error:', error); process.exit(1) })

const pending = new Map()
let nextId = 1
function request(method, params) {
  const id = nextId++
  const payload = { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }
  child.stdin.write(`${JSON.stringify(payload)}\n`)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 30000)
    pending.set(id, { resolve, reject, timer })
  })
}
let buffer = ''
child.stdout.on('data', () => {
  let index
  while ((index = stdout.indexOf('\n')) >= 0) {
    const line = stdout.slice(0, index).trim()
    stdout = stdout.slice(index + 1)
    if (!line) continue
    try {
      const message = JSON.parse(line)
      if (message.id !== undefined && pending.has(message.id)) {
        const entry = pending.get(message.id)
        pending.delete(message.id)
        clearTimeout(entry.timer)
        entry.resolve(message)
      }
    } catch { /* ignore non-JSON lines (the scanner is silent on stdout except JSON-RPC) */ }
  }
})

try {
  const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'dsh-safe-anything-test', version: '0.1.0' } })
  assert.equal(init.result.serverInfo.name, 'safe-anything')
  assert.equal(init.result.serverInfo.version, binary.version)
  assert.match(init.result.instructions, /scan/i)
  console.log(`initialize ok: safe-anything ${init.result.serverInfo.version}, protocol ${init.result.protocolVersion}`)

  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)

  const list = await request('tools/list')
  const names = list.result.tools.map((tool) => tool.name).sort()
  assert.deepEqual(names, ['list_rules', 'scan'])
  const scan = list.result.tools.find((tool) => tool.name === 'scan')
  assert.equal(scan.inputSchema.required[0], 'path')
  console.log(`tools/list ok: ${names.join(', ')}`)

  const fixture = fs.mkdtempSync(path.join(dshHome, 'fixture-'))
  // The token is assembled at runtime so this repository does not itself contain a string the
  // scanner reports as a leaked GitHub token.
  const fakeToken = ['ghp', '1234567890abcdefghijklmnopqrstuvwxyz'].join('_')
  fs.writeFileSync(path.join(fixture, 'app.js'), `const q = "SELECT * FROM users WHERE id = " + req.query.id;\nconst token = "${fakeToken}";\n`)
  const scanResult = await request('tools/call', { name: 'scan', arguments: { path: fixture, offline: true } })
  assert.ok(scanResult.result && Array.isArray(scanResult.result.content), 'scan returned content')
  const report = JSON.parse(scanResult.result.content[0].text)
  assert.ok(Array.isArray(report.findings) && report.findings.length >= 2, 'scan returned findings')
  const rules = report.findings.map((finding) => finding.rule)
  assert.ok(rules.includes('secret.github-token'), 'the leaked GitHub token was reported')
  assert.ok(rules.includes('code.sql-injection'), 'the SQL injection was reported')
  assert.ok(report.findings.every((finding) => typeof finding.line === 'number' && typeof finding.fix === 'string'))
  console.log(`tools/call scan ok: ${report.findings.length} findings (${rules.join(', ')}), ${report.files_scanned} files`)

  const rulesResult = await request('tools/call', { name: 'list_rules', arguments: {} })
  assert.ok(String(rulesResult.result.content[0].text).length > 1000)
  console.log('tools/call list_rules ok')

  await new Promise((resolve) => setTimeout(resolve, 300))
  const logFile = path.join(pluginRoot, 'mcp-launcher.log')
  assert.ok(fs.existsSync(logFile), 'the launcher wrote its log')
  const launcherLog = fs.readFileSync(logFile, 'utf8')
  assert.match(launcherLog, /launching .*safe-anything(\.exe)? mcp/)
  assert.match(launcherLog, /child pid=\d+/)
  console.log('launcher log ok: child scanner process was started')
} finally {
  try { child.stdin.end() } catch { /* already closed */ }
  const closed = new Promise((resolve) => child.on('close', resolve))
  const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* ignore */ } resolve() }, 5000)
  await closed
  clearTimeout(timer)
}

if (stderr.trim()) console.log(`\nlauncher stderr:\n${stderr.trim()}`)
console.log('\nmcp e2e ok')
