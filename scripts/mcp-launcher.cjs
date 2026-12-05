#!/usr/bin/env node
// dsh-safe-anything — MCP child supervisor.
//
// Copied by the Host half to <DSH_HOME>/plugins-data/dsh-safe-anything/mcp-launcher.cjs. The patch
// row's inline script requires this file and calls start({root}). It:
//
//   1. resolves the scanner: <root>/config.json binaryPath, then <root>/bin/<newest>/safe-anything,
//      then PATH;
//   2. spawns `<binary> mcp` with inherited stdio (the pipes dsh-mcp-client reads and writes);
//   3. forwards the exit code, and on SIGTERM/SIGINT/SIGHUP stops the child with a bounded
//      TERM → KILL escalation before exiting;
//   4. watches <root>/mcp.restart (written by the installer) and restarts only the child, so an
//      upgrade moves the MCP tools onto the new binary without reconnecting the Harness.
//
// It never talks to the network and never changes the binary it was asked to run.

const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

const EXE = process.platform === 'win32' ? 'safe-anything.exe' : 'safe-anything'

function readJson(file, fallback) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'))
    return value && typeof value === 'object' ? value : fallback
  } catch {
    return fallback
  }
}

function isFile(file) {
  try { return Boolean(file) && fs.statSync(file).isFile() } catch { return false }
}

function compareVersions(left, right) {
  const parse = (value) => {
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(String(value || ''))
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
  }
  const a = parse(left)
  const b = parse(right)
  if (!a && !b) return 0
  if (!a) return -1
  if (!b) return 1
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1
  }
  return 0
}

/** Resolve the scanner executable from the plugin data directory or PATH. */
function resolveBinary(root) {
  const candidates = []
  const config = readJson(path.join(root, 'config.json'), {})
  if (typeof config.binaryPath === 'string' && config.binaryPath) candidates.push(config.binaryPath)
  let versions = []
  try {
    versions = fs.readdirSync(path.join(root, 'bin'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d+\.\d+\.\d+/.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => compareVersions(b, a))
  } catch { /* no managed install yet */ }
  for (const version of versions) candidates.push(path.join(root, 'bin', version, EXE))
  const pathParts = String(process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean)
  for (const dir of pathParts) candidates.push(path.join(dir, EXE))
  return candidates.find((candidate) => isFile(candidate)) || null
}

function appendLog(root, line) {
  try {
    const file = path.join(root, 'mcp-launcher.log')
    const text = `[${new Date().toISOString()}] ${line}\n`
    try {
      const stat = fs.statSync(file)
      if (stat.size > 64 * 1024) fs.writeFileSync(file, '')
    } catch { /* first write */ }
    fs.appendFileSync(file, text)
  } catch { /* logging is best effort */ }
}

function start({ root }) {
  const logRoot = root || process.cwd()
  let binary = resolveBinary(logRoot)
  if (!binary) {
    const message = `[dsh-safe-anything] safe-anything is not installed under ${logRoot} (expected ${path.join(logRoot, 'bin', '<version>', EXE)}) and is not on PATH. Run safe_install (or the panel install button), then reload the plugin.`
    console.error(message)
    appendLog(logRoot, 'no binary found')
    process.exit(2)
  }
  appendLog(logRoot, `launching ${binary} mcp`)

  let current = null
  let token = 0
  let stopping = false

  function spawnChild() {
    const mine = ++token
    current = spawn(binary, ['mcp'], { stdio: 'inherit', windowsHide: true, env: { ...process.env } })
    appendLog(logRoot, `child pid=${current.pid} binary=${binary}`)
    current.on('error', (error) => {
      console.error(`[dsh-safe-anything] cannot start ${binary}: ${String((error && error.message) || error)}`)
      appendLog(logRoot, `spawn error: ${String((error && error.message) || error)}`)
      process.exit(1)
    })
    current.on('exit', (code, signal) => {
      if (stopping) return
      if (mine !== token) return // superseded by a restart
      appendLog(logRoot, `child exit code=${code} signal=${signal || ''}`)
      setTimeout(() => process.exit(code === null ? (signal ? 1 : 0) : code), 10)
    })
  }

  function restartChild(reason) {
    if (stopping) return
    const old = current
    token += 1 // the old child's exit is now stale
    appendLog(logRoot, `restarting child (${reason})`)
    try { old.kill('SIGTERM') } catch { /* already gone */ }
    setTimeout(() => { try { old.kill('SIGKILL') } catch { /* already gone */ } }, 900)
    setTimeout(() => {
      if (stopping) return
      const next = resolveBinary(logRoot)
      if (next) binary = next
      spawnChild()
    }, 1100)
  }

  function stop() {
    if (stopping) return
    stopping = true
    appendLog(logRoot, 'stopping')
    try { current.kill('SIGTERM') } catch { /* already gone */ }
    setTimeout(() => { try { current.kill('SIGKILL') } catch { /* already gone */ } }, 1200)
    setTimeout(() => process.exit(0), 2000)
  }

  // <root>/mcp.restart: the installer writes it after replacing the binary. fs.watch covers the
  // normal case; the poll covers filesystems where watch events are unreliable.
  const marker = path.join(logRoot, 'mcp.restart')
  let lastMtime = 0
  try { lastMtime = fs.statSync(marker).mtimeMs } catch { lastMtime = 0 }
  let pending = false
  const checkMarker = () => {
    let mtime = 0
    try { mtime = fs.statSync(marker).mtimeMs } catch { mtime = 0 }
    if (mtime > lastMtime) {
      lastMtime = mtime
      if (!pending) {
        pending = true
        setTimeout(() => { pending = false; restartChild('mcp.restart') }, 250)
      }
    }
  }
  try { fs.watch(logRoot, { persistent: false }, (event, name) => { if (name === 'mcp.restart') checkMarker() }) } catch { /* poll only */ }
  const poll = setInterval(checkMarker, 2000)
  if (poll.unref) poll.unref()

  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.on(signal, stop)
  }
  process.on('exit', () => { try { if (current) current.kill('SIGKILL') } catch { /* ignore */ } })

  spawnChild()
}

module.exports = { start, resolveBinary }
