#!/usr/bin/env node
// dsh-safe-anything — marketplace readiness check.
//
//   node tests/marketplace.mjs
//
// Validates everything a community plugin index or marketplace crawler reads: the local manifest
// contract (also covered by tests/run.mjs) plus, with network access, the public GitHub metadata —
// repository visibility/description/license and the topics that trigger automatic discovery
// (dsh-plugin / dsh-pack). It also reports the dshopen.org badge state (未收录 until the index
// review is done) and the latest published release.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8')
const pkg = JSON.parse(read('package.json'))
const meta = JSON.parse(read('dsh.plugin.json'))

let passed = 0
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`ok ${name}`)
  } catch (error) {
    console.error(`FAIL ${name}: ${String((error && error.message) || error)}`)
    process.exitCode = 1
  }
}

// --- local contract ---------------------------------------------------------------------------
check('manifest identity matches the repository', () => {
  assert.equal(meta.id, pkg.name)
  assert.equal(meta.version, pkg.version)
  assert.equal(meta.engines.dsh, pkg.engines.dsh)
  assert.match(pkg.repository.url, /github\.com\/Fanqi89\/dsh-safe-anything/)
})
check('installable metadata is complete', () => {
  assert.ok(pkg.dsh && pkg.dsh.bundle && fs.existsSync(path.join(root, pkg.dsh.bundle.patch)))
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.ok(pkg.icon && fs.existsSync(path.join(root, pkg.icon)))
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.author, 'Fanqi89')
  assert.ok(typeof pkg.description === 'string' && pkg.description.length > 80)
  for (const keyword of ['dsh', 'dsh-plugin', 'deepseek-harness', 'safe-anything', 'security', 'sast', 'mcp']) {
    assert.ok(pkg.keywords.includes(keyword), `keyword ${keyword}`)
  }
})
check('README and licenses that indexes display are present', () => {
  const readme = read('README.md')
  assert.ok(readme.startsWith('<p align="center">'))
  assert.ok(readme.includes('icon.svg'))
  assert.ok(readme.includes('Download ZIP'))
  assert.ok(readme.includes('github:Fanqi89/dsh-safe-anything'))
  assert.ok(readme.includes('Marketplace & discovery'))
  assert.ok(fs.existsSync(path.join(root, 'LICENSE')))
  assert.ok(fs.existsSync(path.join(root, 'NOTICE.md')))
})

// --- remote GitHub metadata -------------------------------------------------------------------
const REPO = 'Fanqi89/dsh-safe-anything'
async function gh(url) {
  const response = await fetch(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'dsh-safe-anything-marketplace-check' } })
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`)
  return response.json()
}

try {
  const repo = await gh(`https://api.github.com/repos/${REPO}`)
  check('repository is public with a description', () => {
    assert.equal(repo.private, false)
    assert.equal(repo.archived, false)
    assert.ok(typeof repo.description === 'string' && repo.description.length > 40, 'description is set')
    assert.equal(repo.license && repo.license.spdx_id, 'MIT')
  })
  check('discovery topics are set (dsh-plugin / dsh-pack)', () => {
    const topics = Array.isArray(repo.topics) ? repo.topics : []
    for (const topic of ['dsh-plugin', 'dsh-pack', 'deepseek-harness', 'dsh', 'mcp']) {
      assert.ok(topics.includes(topic), `topic ${topic} is set (got: ${topics.join(', ')})`)
    }
  })
  const releases = await gh(`https://api.github.com/repos/${REPO}/releases?per_page=5`)
  check('the newest release matches the package version', () => {
    assert.ok(Array.isArray(releases) && releases.length > 0, 'at least one release exists')
    assert.equal(releases[0].tag_name, `v${pkg.version}`, `newest release is v${pkg.version}`)
  })
  try {
    const badge = await fetch(`https://dshopen.org/badge/${pkg.name}.json`, { headers: { 'user-agent': 'dsh-safe-anything-marketplace-check' } }).then((r) => r.json())
    console.log(`info dshopen.org badge: ${badge.message}${badge.message === '未收录' ? ' (submission pending review)' : ''}`)
  } catch (error) {
    console.log(`info dshopen.org badge could not be read: ${String((error && error.message) || error)}`)
  }
  console.log(`\n${passed} checks passed`)
} catch (error) {
  console.error(`\nnetwork check failed: ${String((error && error.message) || error)}`)
  console.error('Run this after publishing a release and setting the repository topics.')
  process.exit(1)
}
