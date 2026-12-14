<p align="center">
  <img src="./icon.svg" width="96" height="96" alt="dsh-safe-anything icon">
</p>

<p align="center">
  <a href="https://github.com/Fanqi89/dsh-safe-anything/releases"><img alt="release" src="https://img.shields.io/github/v/release/Fanqi89/dsh-safe-anything?color=2F7FF0"></a>
  <img alt="license" src="https://img.shields.io/badge/license-MIT-555.svg">
  <img alt="DSH" src="https://img.shields.io/badge/dsh-%3E%3D0.2.1--rc.2-2F7FF0.svg">
  <img alt="platform" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-555.svg">
</p>

# dsh-safe-anything

**safe-anything for DeepSeek Harness** — scan a codebase for security problems from the chat:
code vulnerabilities (SQL injection, XSS, SSRF...), leaked secrets, risky mobile and cloud config,
vulnerable dependencies (OSV.dev) and unsafe AI agent setups. 110+ rules, 9 languages, and every
finding carries the file, the line, why it matters and how to fix it.

**把 safe-anything 安全扫描器接进 DeepSeek Harness** —— 在对话里扫描代码安全问题：SQL 注入、XSS、
SSRF 等代码漏洞，泄露的密钥，移动端与云配置风险，有已知漏洞的依赖（OSV.dev），以及不安全的 AI
智能体配置。110+ 条规则、9 种语言，每条发现都带文件、行号、原因和修复方式。

- MCP tools: `mcp__safe-anything__scan`, `mcp__safe-anything__list_rules`.
- Host tools: `safe_status`, `safe_install`, `safe_cli`, `safe_tools`.
- Panel: sidebar page + Settings section + one composer chip, with a **中文 / English** switch and
  **on/off switches for both tool groups**.
- Verified one-click install of the official scanner, **plugin self-update** with a one-click
  Harness restart.

## Upstream project

This plugin is an integration, not a fork. The scanner is the third-party project
[**safe-anything**](https://github.com/erkamyaman/safe-anything) by **Erkam Yaman**
([@erkamyaman](https://github.com/erkamyaman)), MIT licensed
(`Copyright (c) 2026 Erkam Yaman (erkamyaman)`). The plugin **downloads the official release
binary** (versioned, SHA256-verified against the release `SHA256SUMS`) and runs the official
`safe-anything mcp` server; it contains no upstream source code. See [NOTICE.md](NOTICE.md).
The version this release is built and verified against: **1.2.1** (`package.json` → `safeVersion`).

## Requirements

- DeepSeek Harness `>= 0.2.1-rc.2` (`engines.dsh`; the same floor as the other Fanqi89 plugins).
- Windows x64, macOS (arm64/x64) or Linux (x64/arm64). The Windows x64 path is the one verified in
  this release.
- Network access to GitHub for the first install of the scanner (mirrors are tried when direct
  access fails). Scanning itself is local; only the dependency check talks to OSV.dev, and
  `scan` with `offline: true` skips it.
- **A model-initiated install needs an approval-capable session**: `safe_install` asks the host user
  for a one-shot approval through the Harness approval seam and fails closed without one. The
  panel's **Install** button is a direct user action and does not need an approval prompt.

## Install

Three ways, all run on the DeepSeek Harness machine. **No build step, no `npm install`, no bundled
binaries** — the package is plain ESM JavaScript, and the scanner itself is downloaded (SHA256
verified) on first run. Pick whichever transport you already use.

### Method A — GitHub URL (recommended)

```bash
dsh plugin --profile desktop add github:Fanqi89/dsh-safe-anything
# pin a version instead of tracking main:
dsh plugin --profile desktop add github:Fanqi89/dsh-safe-anything#v0.1.4
```

### Method B — download the ZIP and install from the extracted folder

Use this when the machine has no git, or when GitHub is only reachable through a browser/download
mirror.

1. Download the archive from
   [Releases](https://github.com/Fanqi89/dsh-safe-anything/releases) (Assets → Source code zip) or
   from **Code → Download ZIP** on the repository page. The tag archive for `v0.1.4` is
   `dsh-safe-anything-0.1.4.zip`.
2. Extract it. You get a folder such as `dsh-safe-anything-0.1.4` (or `dsh-safe-anything-main`)
   containing `package.json`, `cordis.patch.yml`, `host/`, `client.js`, `scripts/`, `icon.svg`.
3. Install that extracted folder by its absolute path:

```powershell
dsh plugin --profile desktop add "C:\Users\<you>\Downloads\dsh-safe-anything-0.1.4"
# equivalent explicit-link form:
# dsh plugin --profile desktop add "link:C:/Users/<you>/Downloads/dsh-safe-anything-0.1.4"
```

The folder only needs the files from the archive — no `.git`, no `node_modules`, no build output.
The panel's **Install** button, or the model-facing `safe_install` tool (which first asks the host
user once), downloads the scanner later.

**中文**：没有 git 也能装。到 Releases 或仓库页 **Code → Download ZIP** 下载压缩包，解压出
`dsh-safe-anything-0.1.4` 这类文件夹，然后 `dsh plugin --profile desktop add "解压后的绝对路径"`
（或 `link:` 形式）。不需要构建、不需要 `npm install`；扫描器稍后在面板/`safe_install` 里下载。

### Method C — clone the repository

```bash
git clone https://github.com/Fanqi89/dsh-safe-anything.git
dsh plugin --profile desktop add "C:\path\to\dsh-safe-anything"
```

### After any method

Restart the Harness once. The panel appears in the sidebar rail, the Settings section is
**Settings → safe-anything**, and the composer chip appears in the input row. Host tools and the MCP
row activate immediately (no restart needed for them); the panel's client half is collected at
startup, which is why the single restart is required.

### First run

The panel opens with the scanner **not installed**. Click **Install** — it resolves the latest
upstream release, downloads the platform archive, verifies its SHA256 against the release
`SHA256SUMS`, unpacks it under `<DSH_HOME>/plugins-data/dsh-safe-anything/bin/<version>/`, and
probes `--version`. The MCP row restarts onto the new binary by itself (its launcher watches
`<root>/mcp.restart`), so the `mcp__safe-anything__*` tools start working without a Harness restart.

The model can also call the `safe_install` tool, but that path first asks the host user for a
**one-shot approval** naming the release and target directory; if there is no approval channel (or
the user denies/cancels) the tool downloads nothing. The panel button is the direct user action, so
it needs no prompt.

## Tools

| Tool | What it does |
| --- | --- |
| `mcp__safe-anything__scan` | Scan a folder or file. Parameters: `path`, `offline`, `severity` (`low`/`medium`/`high`/`critical`), `include_tests`. Returns JSON findings with rule, severity, CWE, OWASP category, line, snippet, fix and learn-more link. |
| `mcp__safe-anything__list_rules` | Every rule the scanner checks, with severity/CWE/OWASP. |
| `safe_status` | Binary path/version/source, MCP tool state, host tool state, data directory, hints. `checkLatest: true` asks GitHub for the newest upstream release. |
| `safe_install` | Download/reinstall the scanner (`version`, `force`). **Model-initiated installs first request a one-shot host approval and fail closed without one.** |
| `safe_cli` | Run the scanner with any CLI flags (`--json`, `--sarif`, `--sarif-file`, `--offline`, `--severity`, `--fail-on`, `--baseline`, `--write-baseline`, `--list-rules`...). |
| `safe_tools` | Read or switch the two tool groups (`mcp: true/false`, `host: true/false`). |

Exit codes of the scanner are preserved by `safe_cli`: `1` = high/critical findings, `2` = the scan
did not finish.

## Panel

- **Language**: 中文 / English, remembered in `localStorage` and in `<root>/ui.json`.
- **Scanner card**: installed version/path/source, pinned upstream version, managed versions,
  latest upstream check, install/reinstall.
- **Tools card**: live on/off switches for the MCP tools and the host tools.
- **Usage card**: the exact `mcp__safe-anything__scan` call shape, copyable.
- **Plugin card**: current plugin version, update check, one-click update, one-click Harness
  restart.
- **Composer chip**: one click toggles the MCP tools; can be hidden from Settings.
- **Settings section**: the same switches plus the language switch.

## Configuration

Row config (`cordis.patch.yml`, `safe-anything-host`):

| Key | Meaning |
| --- | --- |
| `binaryPath` | Run a specific scanner executable instead of the managed install. |
| `root` | Override the plugin data directory. **When you set this, also export `DSH_SAFE_ROOT` to the same path** — the Harness strips `DSH_*` variables from MCP child environments, and the MCP row resolves the launcher from that variable (the patch also injects the default root at composition time). |
| `proxy` | Proxy used by the installer and update check (curl also honors `HTTPS_PROXY`). |
| `downloadMirrors` | GitHub mirror prefixes (default `gh-proxy.com`, `gh-proxy.org`, `ghproxy.net`). |
| `allowNonLoopback` + `trustedHosts` | Widen the management-route Host/Origin fence when the Web UI is deliberately served beyond loopback. |

Environment: `DSH_SAFE_ROOT`, `DSH_SAFE_BINARY`, `DSH_SAFE_PROXY`, `DSH_SAFE_HTTP_TOKEN`
(overrides the per-process management token when it is at least 32 characters).

### Data directory

```
<DSH_HOME>/plugins-data/dsh-safe-anything/
  config.json        installedVersion, installedAt, binaryPath, asset
  ui.json            lang, tools.mcp, tools.host, composerChip
  http.token         management-route Bearer token (0600)
  mcp-launcher.cjs   copied from the package on every load
  mcp-launcher.log   launcher child pid/exit log (rotated at 64 KiB)
  mcp.restart        touched after a scanner install; the launcher restarts the child
  consent.log        JSONL audit of model-initiated install approvals (ask + outcome, 0600)
  restart-dsh.mjs    detached Harness restarter
  restart.log        restart log
  bin/<version>/safe-anything(.exe)
```

## Security notes

- Every management route (`/dsh-safe-anything/api/*`) is behind four gates: loopback Host fence,
  same-origin fence, the DSH session admission (route auth on current DSH,
  `connection.requestRejection()` on `<= 0.2.1-rc.5`), and a random per-process Bearer token.
  Unauthenticated loopback requests answer `401`; a forged `Host` answers `403`.
- The scanner only reads the path you ask it to scan; upstream masks recognised secrets in its
  output. It does not execute scanned code. Its only network call is the OSV.dev dependency check.
- **Model-initiated downloads/installs require a one-shot host approval.** The `safe_install` tool
  calls the Harness approval seam (`ctx.approval.request`) with a reason naming the release and the
  target directory; only the `allowed-once` outcome proceeds. A missing approval service, an
  agent-less call, a rejection, a cancellation, an aborted tool call, a throwing answerer, or an
  unknown outcome all fail closed **before any network or filesystem work**. Every ask/outcome pair
  is appended to `<root>/consent.log` (JSONL, 0600). Sessions whose approval policy is `never`
  therefore reject model installs by design — use the panel's **Install** button, which is a direct
  user action and does not prompt.
- `GET /dsh-safe-anything/api/token` only answers a caller whose DSH session it can confirm: the
  handler asks the running DSH for a live Peer (`connection.admit()`, then
  `connection.authentication.authenticate()`, then the older `connection.requestRejection()`). A
  missing hook, a thrown verifier, a rejected or aborted credential, or an unrecognized answer all
  reply `401` and mint nothing — a bearer token is never handed to a request whose session could not
  be established. Local CLI scripts do not use the route: they read `http.token` (0600) from the
  plugin data directory.
- Tool switches are preferences, not a security boundary: whoever can use the Harness tools can
  turn them back on.

## Marketplace & discovery

The repository is laid out so community plugin indexes and crawlers can read it without a manual
manifest: everything they look for is public and versioned.

- **`package.json`**: `name` `dsh-safe-anything`, semantic `version`, English description,
  `author: Fanqi89`, MIT `license`, `icon: ./icon.svg`, `repository` / `homepage` / `bugs`,
  `engines.dsh`, `dsh.bundle.patch`, `dsh.client`, and the keywords `dsh`, `dsh-plugin`,
  `deepseek-harness`, `safe-anything`, `security`, `sast`, `secrets`, `mcp`.
- **`dsh.plugin.json`**: `id` equal to the package name, the same `version` / `engines.dsh`, and
  `contributes.tools` + `contributes.mcp` (`safe-anything`).
- **Repository topics**: `dsh-plugin`, `dsh-pack`, `deepseek-harness`, `dsh`, `mcp`, `security`,
  `sast`, `secrets`, `safe-anything`, `vulnerability-scanner`, `security-scanner`, `ai-agents`.
- **Files the scanners read**: `icon.svg` (license-clean, far below the 256 KiB display limit),
  `LICENSE` (MIT), `README.md` (this file), `CHANGELOG.md`, `NOTICE.md` (upstream attribution), and
  `cordis.patch.yml` with its two rows.
- **No build artifacts required**: a fresh clone or an extracted ZIP archive is directly
  installable (`package.json` has no build script and no runtime `dependencies`).

Where it is discoverable, and how each index finds it:

| Index / marketplace | How plugins get in | Status |
| --- | --- | --- |
| [dshopen.org](https://dshopen.org/zh/) (开放插件市场) | issue in `polang233/dsh-plugin-index`; a pinned Git commit is accepted when there is no npm release | submitted — [issue #1001](https://github.com/polang233/dsh-plugin-index/issues/1001) (manual review; **v0.1.3 added the requested one-shot model-install approval and v0.1.4 the session-confirmed token route**; the badge reads 未收录 until review) |
| [dsh.so](https://www.dsh.so/) | GitHub topic `dsh-plugin` / `dsh-pack` (automatic discovery), plus its submit page | topics set; automatic crawl (its FAQ: add the topic and dsh.so discovers the repo) |
| [dshmarketplace.dev](https://dshmarketplace.dev/) | GitHub topic `dsh-plugin` (mostly automatic) + manual submit form | topic set; automatic |
| [dpharness.com](https://dpharness.com/) | crawls GitHub public repositories; `unverified` until it runs an install check | submitted through its submit API and accepted (`user-submission-pending-review`, hidden until reviewed); public repo, badge starts at `unverified` |

`node tests/marketplace.mjs` validates this contract locally (manifest fields, icon, license,
README install section) and, with network access, the public GitHub topics/description/license;
`node tests/run.mjs` includes the same local checks so the release script cannot ship a package that
an index would skip.

## Verified in this release

- `node tests/run.mjs`: **20/20** (versions, release asset naming, settings precedence, `ui.json`
  round-trip, mirror ordering, SHA256, Host/Origin/Bearer fence, token route, marketplace metadata
  contract, and the one-shot approval gate on `safe_install`).
- `node tests/approval.mjs`: **5/5** — `allowed-once` is the only outcome that downloads; rejection,
  cancellation, a missing approval service, an agent-less call, a throwing answerer and a rogue
  outcome all fail closed with zero install calls, and `consent.log` records each outcome.
- `node tests/client-registration.mjs`: sidebar entry, page, Settings section and composer chip all
  register, with the module id equal to the package name.
- `node tests/marketplace.mjs`: manifest/metadata contract plus the public GitHub topics, description
  and license (network).
- **Install transports**: both the published tag and the `main` branch are exercised — `dsh plugin
  add github:Fanqi89/dsh-safe-anything[#v0.1.4]` and installing the extracted folder from the
  GitHub ZIP archive (`dsh-safe-anything-0.1.4.zip` / `dsh-safe-anything-main.zip`, no `.git`, no
  build step) via `tests/install-transports.ps1`; both end at version 0.1.4 with no `node_modules`.
- `node tests/install-e2e.mjs`: real download of `safe-anything-v1.2.1-x86_64-pc-windows-msvc.zip`
  (SHA256 `1c3b70f17e58f3a0…` matching the release `SHA256SUMS`), unpack, `--version` probe = 1.2.1.
- `node tests/mcp-e2e.mjs <DSH_HOME>`: the exact inline launcher from `cordis.patch.yml` →
  `initialize` (server `safe-anything` 1.2.1, protocol `2025-06-18`) → `tools/list`
  (`scan`, `list_rules`) → `tools/call scan` on a fixture (2 findings: `code.sql-injection`,
  `secret.github-token`) → `list_rules`; launcher log shows the child scanner pid.
- Isolated DSH profile: both rows activate with no warnings; the MCP row starts the scanner child;
  all five management routes answer `401` for loopback and `403` for a forged Host.
- The repository self-scans clean with its own plugin (26 files, 0 findings): the test fixture builds
  its fake token at runtime.

## Limits

- Windows x64 is the verified platform in this release; macOS/Linux assets follow the official
  release naming but were not exercised here.
- The package is published on GitHub only (no npm release). `dshopen.org` accepts a pinned Git
  commit in that case; `dsh plugin add github:…` and the ZIP folder install are the two supported
  transports.
- The panel needs a Harness restart after install/update (client modules are collected at startup).
- The scanner's findings come from its own rules: a clean scan means none of those problems were
  found, not that the code is safe. Upstream reports ~2–4 false positives on its own benchmark of
  intentionally vulnerable apps.
- The approval prompt/UI is rendered by DSH (`@deepseek-ai/dsh-user-approval` plus its answerer); this
  plugin only calls the seam and maps the outcome. The unit tests cover every outcome with a fake
  seam; live interactive approval needs a session whose approval policy is `ask` with an answerer.
  Sessions with `never` (or no answerer) fail closed and must use the panel button.
- `safe-anything` is a third-party project; this repository is an unofficial integration.

## Development

```bash
node tests/run.mjs
node tests/approval.mjs               # one-shot approval gate: allowed-once vs fail-closed
node tests/client-registration.mjs
node tests/marketplace.mjs            # network: public repo topics/description + release
node tests/install-e2e.mjs            # needs GitHub access
node tests/mcp-e2e.mjs <DSH_HOME>     # after install-e2e
powershell -NoProfile -ExecutionPolicy Bypass -File tests/install-transports.ps1 -Tag v0.1.4
powershell -NoProfile -ExecutionPolicy Bypass -File tests/probe-load.ps1   # isolated DSH profile
```

Release flow: [RELEASING.md](RELEASING.md) · changes: [CHANGELOG.md](CHANGELOG.md) ·
third-party notices: [NOTICE.md](NOTICE.md).

## License

MIT — see [LICENSE](LICENSE). The upstream scanner keeps its own MIT license (see
[NOTICE.md](NOTICE.md)).
