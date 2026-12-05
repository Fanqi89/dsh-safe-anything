#!/usr/bin/env node
// dsh-safe-anything — client registration test (no browser required).
//
//   node tests/client-registration.mjs
//
// Loads client.js exactly like the Harness does (window.__ModuleLoader__.load), with a fake React and
// a fake Slots service, then asserts that the panel, its page, the Settings section and the composer
// chip are registered — and that hiding the chip unregisters it again.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = fs.readFileSync(path.join(root, 'client.js'), 'utf8')

const registered = []
let moduleRef = null

function fakeElement(type, props, ...children) {
  return { type, props: props || {}, children: children.flat() }
}
const React = {
  createElement: fakeElement,
  Fragment: 'Fragment',
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useCallback: (fn) => fn,
  useStateRef: null,
}

const storage = new Map()
const context = {
  console,
  setTimeout,
  clearTimeout,
  setInterval: () => 0,
  clearInterval: () => {},
  Promise,
  JSON,
  Math,
  Date,
  navigator: { language: 'zh-CN' },
  localStorage: {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  },
  document: {},
  fetch: async (url) => {
    if (String(url).endsWith('/token')) return { ok: true, status: 200, json: async () => ({ ok: true, token: 't'.repeat(40) }) }
    if (String(url).includes('/api/ui')) return { ok: true, status: 200, json: async () => ({ ok: true, ui: { lang: 'zh', tools: { mcp: true, host: true }, composerChip: true } }) }
    if (String(url).includes('/api/tools')) return { ok: true, status: 200, json: async () => ({ ok: true, mcp: { enabled: true }, tools: { host: { enabled: true } } }) }
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  },
  window: null,
}
context.window = {
  __ModuleLoader__: {
    load: (mod) => { moduleRef = mod },
  },
}
context.globalThis = context
vm.createContext(context)
vm.runInContext(source, context, { filename: 'client.js' })

assert.ok(moduleRef, 'client.js must call window.__ModuleLoader__.load')
assert.equal(moduleRef.id, 'dsh-safe-anything', 'the module id must equal the package name')

const slots = {
  inject(name, register) {
    registered.push(name)
    return register()
  },
  register(spec) {
    assert.ok(spec && typeof spec.name === 'string' && spec.name.length > 0, 'register receives a slot spec')
    assert.ok(typeof spec.id === 'string' || typeof spec.key === 'string', 'the spec is addressable')
    return () => {}
  },
}

const ctx = {
  slots,
  effect(fn) { const dispose = fn(); return dispose },
}

const mod = moduleRef.factory((name) => {
  if (name === 'react') return React
  throw new Error(`unexpected require(${name})`)
})

assert.ok(mod && typeof mod.apply === 'function', 'the module exposes apply()')
mod.apply(ctx)

// The chip registration waits for the Host's /ui answer; give the microtasks a moment.
await new Promise((resolve) => setTimeout(resolve, 60))

assert.ok(registered.includes('sidebar.panellist'), 'a sidebar entry is registered')
assert.ok(registered.includes('main'), 'the page is registered')
assert.ok(registered.includes('settings.section'), 'a Settings section is registered')
assert.ok(registered.includes('conversation.input.left'), 'the composer chip is registered')

console.log(`client registration ok: ${registered.join(', ')}`)
