# Releasing dsh-safe-anything

## Version rules

- `package.json` and `dsh.plugin.json` carry the same `version`; `engines.dsh` must match in both.
- A released version is never reused or moved. The tag is an **annotated** `vX.Y.Z`; if it already
  exists the release script stops and tells you to bump the version. Old tags and releases stay.
- The scanner version is pinned separately in `package.json` → `safeVersion` (currently `1.2.1`).
  Bumping it means re-running `tests/install-e2e.mjs` and `tests/mcp-e2e.mjs` against the new
  upstream release, then updating `pinnedSafeVersion()`'s fallback in `host/config.mjs`, NOTICE.md
  and README.

## Pre-flight

```powershell
node tests/run.mjs
node tests/approval.mjs
node tests/client-registration.mjs
node tests/install-e2e.mjs            # GitHub access; installs the pinned scanner into a temp home
node tests/mcp-e2e.mjs <that DSH_HOME>
node tests/marketplace.mjs            # after the release exists: topics/description/release checks
powershell -NoProfile -ExecutionPolicy Bypass -File tests/probe-load.ps1   # isolated DSH profile
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1 -CheckOnly
```

`release.ps1 -CheckOnly` validates: manifest versions/engines, `dsh.bundle.patch`, both JSON files,
`node --check` on every shipped JS file, the four patch markers (`safe-anything-host`,
`safe-anything-mcp`, `serverName: safe-anything`, `mcp-launcher.cjs`), icon/LICENSE/README/
RELEASING presence, `tests/run.mjs`, a clean `main` worktree, that the new version is strictly
greater than every remote tag, and that the tag does not exist locally or on the remote.

## Release

1. Bump the version in `package.json` **and** `dsh.plugin.json`.
2. Add a `## [vX.Y.Z] - YYYY-MM-DD` section to `CHANGELOG.md` (the release body).
3. Commit and push `main`.
4. Run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1 -Proxy http://127.0.0.1:26561
```

The script creates the annotated tag, pushes `main` and the tag, then creates (or idempotently
updates) the GitHub release with the CHANGELOG section as its body and `<repo> v<version>` as its
name, and reads everything back to prove it.

- Token: `-Token`, else `$env:GITHUB_TOKEN`, else `git credential fill` for `github.com`.
- Probe with `-CheckOnly`; recover a failed Release (tag pushed, release missing) with `-Resume`.
- `-SkipPush` creates commit + tag locally only.

## Install check after publishing

```bash
dsh plugin --profile probe add github:Fanqi89/dsh-safe-anything#vX.Y.Z
```

Then restart the Harness and confirm: the sidebar entry, the Settings section, the composer chip,
`safe_status` reporting the version, and `mcp__safe-anything__*` tools in the context after the
scanner is installed.

## Never

- Never move or delete a tag, and never delete an old release.
- Never publish from a dirty worktree or from a branch other than `main`.
- Never claim a release is out before `release.ps1` prints `=== RELEASE PASS ===`.
