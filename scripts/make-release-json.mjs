#!/usr/bin/env node
// Builds the GitHub release JSON payload for scripts/release.ps1. Kept in Node so release notes
// that contain Chinese text, quotes or emoji never pass through a PowerShell string.
import fs from 'node:fs'

const args = { tag: '', name: '', bodyFile: '', out: '', prerelease: 'false' }
const argv = process.argv.slice(2)
for (let index = 0; index < argv.length; index += 1) {
  const key = argv[index]
  if (!key.startsWith('--')) throw new Error(`unexpected argument: ${key}`)
  // Accept both --body-file and --bodyFile; kebab-case is what the PowerShell release script
  // documents, camelCase is what this object uses.
  const name = key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
  if (argv[index + 1] === undefined) throw new Error(`missing value for ${key}`)
  args[name] = argv[index + 1]
  index += 1
}
if (!args.tag || !args.bodyFile || !args.out) {
  throw new Error('usage: make-release-json.mjs --tag v0.1.0 --name "dsh-safe-anything v0.1.0" --body-file notes.md --out payload.json')
}
const body = fs.readFileSync(args.bodyFile, 'utf8').trim()
if (!body) throw new Error(`release notes file is empty: ${args.bodyFile}`)
const payload = {
  tag_name: args.tag,
  name: args.name || `dsh-safe-anything ${args.tag}`,
  body,
  draft: false,
  prerelease: args.prerelease === 'true',
}
fs.writeFileSync(args.out, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
process.stdout.write(`${args.out}\n`)
