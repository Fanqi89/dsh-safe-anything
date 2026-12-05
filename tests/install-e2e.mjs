#!/usr/bin/env node
// dsh-safe-anything — real installer end-to-end test.
//
//   node tests/install-e2e.mjs [version]
//
// Downloads the official safe-anything release into a throwaway DSH_HOME, verifies the SHA256SUMS
// entry, unpacks it, probes the installed binary's --version, and checks the config.json /
// mcp.restart bookkeeping. This performs real network I/O (curl or fetch) and is the only test that
// needs GitHub access.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const rootDir = path.resolve(here, '..')
const load = (relative) => import(pathToFileURL(path.join(rootDir, relative)).href)

const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-sa-e2e-'))
process.env.DSH_HOME = tempHome
const version = process.argv[2] || 'latest'

const config = await load('host/config.mjs')
const install = await load('host/install.mjs')

const settings = config.resolveSettings({})
console.log(`root: ${settings.root}`)
assert.equal(settings.root, path.join(tempHome, 'plugins-data', 'dsh-safe-anything'))

const logs = []
const result = await install.installBinary(settings, { version, onLog: (line) => { logs.push(line); console.log(`  ${line}`) } })
console.log(JSON.stringify(result, null, 2))
assert.equal(result.ok, true)
assert.ok(/^\d+\.\d+\.\d+/.test(result.version), 'a version was installed')
assert.ok(fs.existsSync(result.path), 'the binary exists')
assert.equal(path.basename(result.path), config.BINARY_NAME)
assert.ok(fs.statSync(result.path).size > 1_000_000, 'the binary is a real executable')
assert.match(result.sha256, /^[a-f0-9]{64}$/)

const configFile = path.join(settings.root, 'config.json')
const saved = JSON.parse(fs.readFileSync(configFile, 'utf8'))
assert.equal(saved.installedVersion, result.version)
assert.equal(saved.binaryPath, result.path)
assert.ok(fs.existsSync(path.join(settings.root, 'mcp.restart')), 'the launcher restart marker was written')

const resolved = config.resolveBinary(config.resolveSettings({}))
assert.equal(resolved.path, result.path)
assert.equal(resolved.version, result.version)
assert.equal(resolved.source, 'config')

console.log(`\ninstall e2e ok: safe-anything ${result.version} at ${result.path}`)
console.log(`temporary DSH_HOME: ${tempHome}`)
