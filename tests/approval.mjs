#!/usr/bin/env node
// dsh-safe-anything — one-shot approval gate tests (no Harness required).
//
//   node tests/approval.mjs
//
// Proves the model-facing `safe_install` tool cannot download anything without a single-use host
// approval, that every non-grant fails closed, that the approval reason names the real target, and
// that <root>/consent.log records each ask/outcome pair.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const load = (relative) => import(pathToFileURL(path.join(root, relative)).href)
const { requestInstallApproval, approvalDeniedOutput, consentLogFile, INSTALL_TOOL_NAME } = await load('host/approval.mjs')
const { installTool } = await load('host/index.js')

let passed = 0
const failures = []
async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`ok ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`FAIL ${name}: ${String((error && error.message) || error)}`)
  }
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-safe-anything-approval-'))
const exec = { agent: { session: {} }, callId: 'call-42', signal: undefined }

function settingsFor(dir) {
  return { root: dir, proxy: undefined, downloadMirrors: undefined, binaryPath: undefined, allowNonLoopback: false, trustedHosts: [] }
}

function toolFor({ dir, approval, install, agent = exec.agent }) {
  const ctx = { get: (name) => (name === 'approval' ? approval : undefined) }
  return installTool(() => ({ ctx, settings: settingsFor(dir), toggleHostTools: () => {} }), {
    installBinary: install || (async () => ({ ok: true, output: 'fake install' })),
  }).execute
}

const readLog = (dir) => fs.readFileSync(consentLogFile(dir), 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))

await test('allowed-once is the only gate to the download', async () => {
  const dir = fs.mkdtempSync(path.join(tempRoot, 'allowed-'))
  let calls = 0
  const execute = toolFor({
    dir,
    approval: { request: async (req) => { assert.equal(req.toolName, INSTALL_TOOL_NAME); assert.match(req.reason, /GitHub releases/); return 'allowed-once' } },
    install: async (settings, options) => { calls += 1; assert.ok(options.onLog); return { ok: true, output: 'installed 1.2.1' } },
  })
  const result = await execute({ version: '1.2.1' }, exec)
  assert.equal(calls, 1)
  assert.equal(result.ok, true)
  assert.equal(result.approval, 'allowed-once')
  const log = readLog(dir)
  assert.equal(log.length, 1)
  assert.equal(log[0].outcome, 'allowed-once')
  assert.equal(log[0].tool, 'safe_install')
  assert.equal(log[0].callId, 'call-42')
  assert.match(log[0].reason, /version: 1\.2\.1/)
})

await test('a rejection fails closed with no download', async () => {
  const dir = fs.mkdtempSync(path.join(tempRoot, 'rejected-'))
  let calls = 0
  const execute = toolFor({ dir, approval: { request: async () => 'rejected' }, install: async () => { calls += 1; return { ok: true, output: 'x' } } })
  const result = await execute({}, exec)
  assert.equal(calls, 0)
  assert.equal(result.ok, false)
  assert.equal(result.denied, true)
  assert.equal(result.approval, 'rejected')
  assert.match(result.output, /panel/)
  assert.equal(readLog(dir)[0].outcome, 'rejected')
})

await test('cancelled and unavailable also block the download', async () => {
  for (const outcome of ['cancelled', 'unavailable']) {
    const dir = fs.mkdtempSync(path.join(tempRoot, outcome + '-'))
    let calls = 0
    const execute = toolFor({ dir, approval: { request: async () => outcome }, install: async () => { calls += 1; return { ok: true, output: 'x' } } })
    const result = await execute({}, exec)
    assert.equal(calls, 0, outcome)
    assert.equal(result.ok, false, outcome)
    assert.equal(result.approval, outcome)
    assert.ok(approvalDeniedOutput(outcome).length > 20)
  }
})

await test('missing approval service, missing agent and throwing seam fail closed', async () => {
  for (const [label, approval, agent] of [
    ['no-service', undefined, exec.agent],
    ['no-agent', { request: async () => 'allowed-once' }, undefined],
    ['throw', { request: async () => { throw new Error('no open turn') } }, exec.agent],
    ['rogue', { request: async () => 'allow-always' }, exec.agent],
  ]) {
    const dir = fs.mkdtempSync(path.join(tempRoot, label + '-'))
    let calls = 0
    const execute = toolFor({ dir, approval, agent, install: async () => { calls += 1; return { ok: true, output: 'x' } } })
    const result = await execute({}, { ...exec, agent })
    assert.equal(calls, 0, label)
    assert.equal(result.ok, false, label)
    assert.equal(result.approval, 'unavailable', label)
    assert.equal(readLog(dir)[0].outcome, 'unavailable', label)
  }
})

await test('the approval reason names the verified target directory', async () => {
  const dir = fs.mkdtempSync(path.join(tempRoot, 'reason-'))
  let seen = ''
  const result = await requestInstallApproval(
    { get: (name) => (name === 'approval' ? { request: async (req) => { seen = req.reason; return 'allowed-once' } } : undefined) },
    exec,
    { version: '1.2.1', root: dir },
  )
  assert.equal(result.outcome, 'allowed-once')
  assert.match(seen, /safe-anything scanner/)
  assert.match(seen, new RegExp(path.join(dir, 'bin').replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')))
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(`\n${failure.name}\n${failure.error && failure.error.stack}`)
  process.exit(1)
}
