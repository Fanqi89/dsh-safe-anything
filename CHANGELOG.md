# Changelog

All notable changes to this plugin. Releases are published from this file: `scripts/release.ps1`
takes the `## [v<version>]` section as the GitHub release body, so write every entry in user-facing
terms.

## [v0.1.4] - 2026-12-14

The management-token route now refuses any request whose DSH session it cannot confirm (second
maintainer review request on the community index).

### Security

- `GET /dsh-safe-anything/api/token` mints a bearer token only after the running DSH confirms the
  caller's session. The handler asks DSH for a live Peer through `connection.admit()`, falls back
  to `connection.authentication.authenticate()`, and finally to the older
  `connection.requestRejection()` line; **a missing hook, a thrown verifier, a rejected or
  aborted credential, or an unrecognized answer all reply 401 and issue nothing**. Before this
  release a build that silently ignored the route `auth` key *and* exposed no connection hook
  answered the token route anonymously.
- Session checks run through the root DSH context: reading the connection service from the plugin's
  own context throws inject errors inside the admission chain, which previously would have made a
  legitimate browser session look unconfirmed.
- `DSH_SAFE_AUTH_DEBUG=1` logs one line per token-route decision (mechanism, status, whether a
  cookie or Authorization header was present) for field diagnosis; it never logs credential values.

### Added

- `host/http-auth.mjs`: `confirmDshSession()`, `connectionOf()`, `privilegedContext()` and
  `sessionProbe()`, plus the `requireSession` guard option used by the token route.
- Status report gains `auth: { tokenRoute: "session-confirmed", session: { available, mechanisms },
  tokenFile }`; `safe_status` renders the mechanism, and a closed route is reported as a hint
  instead of looking like a bug.

### Tests

- `tests/run.mjs` **23/23** (was 20/20): new cases prove the token route refuses when no connection
  service exists, when no hook exists at all, when `admit()` rejects 401/503/403 or throws, when it
  returns no peer or an aborted peer, and when the legacy hook rejects, answers something unknown or
  throws; and that it still mints for a confirmed Peer on each DSH line (including a source-policy
  rejection followed by a credential Peer). Every refusal case also asserts the token does not appear
  in the response body.
- `tests/probe-load.ps1` adds a live positive control: it bootstraps the real browser session the
  page uses (`GET /?token=...` → 303 + signed cookie), then proves session → **200 + token**, no
  session → **401**, forged cookie → **401**, and reads `<root>/http.token` to prove the Bearer
  status path still answers 200 with `auth.tokenRoute=session-confirmed`.

## [v0.1.3] - 2026-12-08

One-shot host approval for model-initiated installs (maintainer review request on the community
index).

### Security

- `safe_install` is now gated by DSH's host approval seam (`ctx.approval.request`): the model can no
  longer download and install a binary on its own. Each call asks the host user once with a reason
  naming the release and target directory; only the `allowed-once` outcome proceeds. A missing
  approval service, an agent-less call, a rejection, a cancellation, an aborted tool call, a
  throwing answerer, or an unknown outcome all fail closed **before any network or filesystem
  work**.
- Every ask/outcome pair is appended to `<root>/consent.log` (JSONL, 0600) for audit.
- The panel's **Install** button stays a direct user action and does not prompt; sessions with
  approval prompts disabled (`never` policy) reject model-initiated installs by design and fall back
  to the panel.
- The status report exposes `approval: { available, mode: "one-shot", consentLog }`, and `safe_status`
  renders the approval state.

### Added

- `host/approval.mjs` (approval request, outcomes, consent log) and `tests/approval.mjs` (**5/5**):
  `allowed-once` is the only outcome that downloads; rejection/cancellation/missing-service/
  agent-less/throwing/rogue outcomes all fail closed with zero install calls.
- The unit suite gained the `safe_install` approval-gate test (**20/20**).

### Changed

- Version bump; no change to scanning, the MCP tools, or the panel UI.

## [v0.1.2] - 2026-12-05

Install-transport and plugin-marketplace release.

### Added

- The README now opens with the centered plugin icon and badges, and documents **three install
  transports**: the GitHub URL (recommended), a **downloaded ZIP archive installed from its extracted
  folder** (no git, no `npm install`, no build step), and a local clone — with 中文 notes for the ZIP
  path.
- `tests/marketplace.mjs`: checks the public metadata community indexes read (repository
  visibility/description/license, discovery topics `dsh-plugin` / `dsh-pack`, newest release matching
  the package version, and the dshopen.org badge state).
- A marketplace-metadata test in `tests/run.mjs`: package fields (name/version/author/license/icon/
  keywords/repository), `engines.dsh`, `dsh.bundle.patch`, `dsh.client`, `dsh.plugin.json` identity,
  `icon.svg` size limit, MIT LICENSE, and the README icon + install + marketplaces sections.
- A "Marketplace & discovery" README section listing each index (dshopen.org, dsh.so,
  dshmarketplace.dev, dpharness.com) and how it finds the plugin.

### Changed

- Version bump; plugin behaviour and the management routes are unchanged.

## [v0.1.1] - 2026-12-05

Patch release after v0.1.0.

### Fixed

- `tests/mcp-e2e.mjs` no longer embeds a literal fake GitHub token. The fixture token is assembled at
  runtime, so scanning this repository with the plugin itself reports **no findings** (the end-to-end
  test still proves `secret.github-token` is detected in the generated fixture).

## [v0.1.0] - 2026-12-05

First public release: safe-anything inside DeepSeek Harness.

### Added

- **MCP bridge**: the `safe-anything-mcp` row runs the official scanner (`safe-anything mcp`) through
  a small supervisor (`scripts/mcp-launcher.cjs`), exposing `mcp__safe-anything__scan` and
  `mcp__safe-anything__list_rules`. The supervisor resolves the binary from `config.json`,
  `bin/<newest>/` and `PATH`, owns the child's lifetime, and restarts only the child when
  `mcp.restart` changes, so upgrading the scanner needs no Harness restart.
- **Host tools**: `safe_status` (install/tool report, optional upstream latest check),
  `safe_install` (verified download/install), `safe_cli` (any scanner CLI flag, exit codes
  preserved), `safe_tools` (read or switch the tool groups live).
- **Verified installer**: resolves the latest upstream release, downloads the platform asset,
  verifies the release `SHA256SUMS` entry, unpacks it under
  `<DSH_HOME>/plugins-data/dsh-safe-anything/bin/<version>/`, probes `--version`, and records
  `config.json`. Versioned directories avoid the Windows "file in use" problem. GitHub mirrors are
  tried when direct access fails; curl honors the system proxy.
- **Panel**: sidebar page with scanner state, install/reinstall, latest upstream check, live tool
  switches, usage card, plugin update card and Harness restart; one composer chip that toggles the
  MCP tools; a Settings section with the same switches.
- **中文 / English** switch on the panel and in the Settings section, remembered in `localStorage`
  and in `<root>/ui.json`.
- **Tool on/off**: the MCP tools switch through the Harness plugin manager live (tools appear and
  disappear without a restart); the host tools unregister/re-register live and the choice is
  persisted.
- **Plugin self-update**: update check against `Fanqi89/dsh-safe-anything` GitHub releases,
  one-click install through the plugin manager, and a one-click restart through a detached helper
  (`scripts/restart-dsh.mjs`).
- **Authenticated management routes** (`/dsh-safe-anything/api/*`): loopback Host fence,
  same-origin fence, DSH session admission (route auth on current DSH,
  `connection.requestRejection()` on `<= 0.2.1-rc.5`), and a random per-process Bearer token.
- **Tests**: `tests/run.mjs` (18 checks), `tests/client-registration.mjs`,
  `tests/install-e2e.mjs` (real download + SHA256), `tests/mcp-e2e.mjs` (exact patch launcher +
  MCP handshake + real scan), `tests/probe-load.ps1` (isolated DSH profile).

### Verified

- Windows x64: safe-anything **1.2.1** installed from the official release with a matching SHA256
  (`1c3b70f17e58f3a0…`), MCP tools answer `initialize`/`tools/list`/`tools/call scan`, and an
  isolated DSH profile activates both rows with no warnings (routes `401` loopback / `403` forged
  Host).
- `engines.dsh` is `>=0.2.1-rc.2`, matching the rest of the Fanqi89 plugin set.

### Known limits

- macOS and Linux installs follow the official release asset names but were not exercised in this
  release; Windows x64 is the verified platform.
- The panel appears after a Harness restart (client modules are collected at startup).
- A custom `root` also needs `DSH_SAFE_ROOT` exported, because the Harness strips `DSH_*` variables
  from MCP child environments.
