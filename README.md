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

## Install

From the DeepSeek Harness machine:

```bash
dsh plugin --profile desktop add github:Fanqi89/dsh-safe-anything
```

Then restart the Harness. The panel appears in the sidebar rail; the Settings section is
**Settings → safe-anything**; the composer chip appears in the input row.

Pinned version:

```bash
dsh plugin --profile desktop add github:Fanqi89/dsh-safe-anything#v0.1.0
```

### First run

The panel opens with the scanner **not installed**. Click **Install** (or call the `safe_install`
tool) — it resolves the latest upstream release, downloads the platform archive, verifies its
SHA256 against the release `SHA256SUMS`, unpacks it under
`<DSH_HOME>/plugins-data/dsh-safe-anything/bin/<version>/`, and probes `--version`. The MCP row
restarts onto the new binary by itself (its launcher watches `<root>/mcp.restart`), so the
`mcp__safe-anything__*` tools start working without a Harness restart.

## Tools

| Tool | What it does |
| --- | --- |
| `mcp__safe-anything__scan` | Scan a folder or file. Parameters: `path`, `offline`, `severity` (`low`/`medium`/`high`/`critical`), `include_tests`. Returns JSON findings with rule, severity, CWE, OWASP category, line, snippet, fix and learn-more link. |
| `mcp__safe-anything__list_rules` | Every rule the scanner checks, with severity/CWE/OWASP. |
| `safe_status` | Binary path/version/source, MCP tool state, host tool state, data directory, hints. `checkLatest: true` asks GitHub for the newest upstream release. |
| `safe_install` | Download/reinstall the scanner (`version`, `force`). |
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
- Tool switches are preferences, not a security boundary: whoever can use the Harness tools can
  turn them back on.

## Verified in this release

- `node tests/run.mjs`: **18/18** (versions, release asset naming, settings precedence, `ui.json`
  round-trip, mirror ordering, SHA256, Host/Origin/Bearer fence, token route).
- `node tests/client-registration.mjs`: sidebar entry, page, Settings section and composer chip all
  register, with the module id equal to the package name.
- `node tests/install-e2e.mjs`: real download of `safe-anything-v1.2.1-x86_64-pc-windows-msvc.zip`
  (SHA256 `1c3b70f17e58f3a0…` matching the release `SHA256SUMS`), unpack, `--version` probe = 1.2.1.
- `node tests/mcp-e2e.mjs <DSH_HOME>`: the exact inline launcher from `cordis.patch.yml` →
  `initialize` (server `safe-anything` 1.2.1, protocol `2025-06-18`) → `tools/list`
  (`scan`, `list_rules`) → `tools/call scan` on a fixture (2 findings: `code.sql-injection`,
  `secret.github-token`) → `list_rules`; launcher log shows the child scanner pid.
- Isolated DSH profile: both rows activate with no warnings; the MCP row starts the scanner child;
  all five management routes answer `401` for loopback and `403` for a forged Host.

## Limits

- Windows x64 is the verified platform in this release; macOS/Linux assets follow the official
  release naming but were not exercised here.
- The panel needs a Harness restart after install/update (client modules are collected at startup).
- The scanner's findings come from its own rules: a clean scan means none of those problems were
  found, not that the code is safe. Upstream reports ~2–4 false positives on its own benchmark of
  intentionally vulnerable apps.
- `safe-anything` is a third-party project; this repository is an unofficial integration.

## Development

```bash
node tests/run.mjs
node tests/client-registration.mjs
node tests/install-e2e.mjs            # needs GitHub access
node tests/mcp-e2e.mjs <DSH_HOME>     # after install-e2e
powershell -NoProfile -ExecutionPolicy Bypass -File tests/probe-load.ps1   # isolated DSH profile
```

Release flow: [RELEASING.md](RELEASING.md) · changes: [CHANGELOG.md](CHANGELOG.md) ·
third-party notices: [NOTICE.md](NOTICE.md).

## License

MIT — see [LICENSE](LICENSE). The upstream scanner keeps its own MIT license (see
[NOTICE.md](NOTICE.md)).
