### 插件地址 / Plugin link

https://github.com/Fanqi89/dsh-safe-anything

### 简短说明 / Summary

非官方 dsh 插件：把 MIT 开源的安全扫描器 **safe-anything**（github.com/erkamyaman/safe-anything，110+ 规则 / 9 种语言）接进 DeepSeek Harness。通过官方 MCP 服务提供 `mcp__safe-anything__scan` 与 `mcp__safe-anything__list_rules` 两个工具（代码漏洞、泄露密钥、移动端/云配置、OSV 依赖漏洞、AI 智能体配置），另有 4 个 Host 工具（`safe_status` / `safe_install` / `safe_cli` / `safe_tools`）；侧栏面板含**中文 / English 切换**、扫描器状态与**校验 SHA256 的一键安装**、**工具组开 / 关**（MCP 与 Host 两组实时生效）、**插件版本检查 + 一键更新 + 一键重启 Harness**。**模型发起的下载/安装先向宿主取得单次用户同意（失败即拒绝，不下载）。**

Unofficial plugin that brings the **safe-anything** scanner (MIT, github.com/erkamyaman/safe-anything; 110+ rules, 9 languages) into DeepSeek Harness: `mcp__safe-anything__scan` / `mcp__safe-anything__list_rules` through the official MCP server, four host tools (`safe_status` / `safe_install` / `safe_cli` / `safe_tools`), and a sidebar panel with a **Chinese / English** switch, a **SHA256-verified one-click scanner install**, **live on/off switches for both tool groups**, and **update check + one-click plugin update and Harness restart**. **Model-initiated downloads/installs require a one-shot host approval and fail closed without one.**

### 插件实际效果 / Plugin screenshots

_No response_

### 补充信息 / Additional details

- Version: 0.1.4
- Pinned commit (v0.1.4): 515d6972e1beb56fb6e0ad60d09bebc8581b8dbf
- Author: Fanqi89
- Install (GitHub): `dsh plugin --profile desktop add github:Fanqi89/dsh-safe-anything#v0.1.4` (restart the Harness once so the panel loads)
- Install (ZIP, no git/npm/build needed): download `dsh-safe-anything-0.1.4.zip` from the release, extract it, then `dsh plugin --profile desktop add "<absolute path to the extracted folder>"` — verified in a clean profile (v0.1.4, 31 files, no `node_modules`, both rows activate)
- package.json declares `dsh.bundle.patch`, `dsh.client`, `engines.dsh: >=0.2.1-rc.2`, MIT, `icon.svg`; `dsh.plugin.json` matches; GitHub topics include `dsh-plugin` and `dsh-pack`
- The repository is GitHub-only (no npm release); this is why the request pins a Git commit. If a public npm version is required, please tell me and I will publish one.
- The plugin does not vendor the scanner: it downloads the official safe-anything release binary and verifies the release `SHA256SUMS` before installing it.
- **Consent (v0.1.3, answering the first review comment):** the model-facing `safe_install` tool calls the Harness approval seam (`ctx.approval.request`, one-shot) before any network/filesystem work. Only `allowed-once` proceeds; missing service, agent-less call, rejection, cancellation, abort, throwing answerer, or unknown outcome fail closed and download nothing. Each ask/outcome pair is appended to `<root>/consent.log` (JSONL, 0600). The panel's Install button stays a direct user action and does not prompt; sessions with approval prompts disabled (`never`) reject model installs by design and fall back to the panel.
- **Token issuance (v0.1.4, answering the second review comment):** `GET /dsh-safe-anything/api/token` now mints the Bearer token only after DSH confirms the caller's session. The handler requires a live Peer from `connection.admit()`, then `connection.authentication.authenticate()`, then the older `connection.requestRejection()` line. A missing hook, a thrown verifier, a rejected/aborted credential, or an unrecognized answer all reply **401** and issue nothing — so a build that ignores the route `auth` key and exposes no connection hook can no longer hand out a token anonymously. Session checks run through the root DSH context (the plugin context throws inject errors inside the admission chain). Local CLI scripts keep using `<root>/http.token` (0600) instead of the route; `DSH_SAFE_AUTH_DEBUG=1` logs one line per decision without credential values. The status report exposes `auth: { tokenRoute: "session-confirmed", session: { available, mechanisms }, tokenFile }`.
- Verified on DSH 0.2.1-rc.5 / Windows 11 x64: clean-profile GitHub install and ZIP-folder install of v0.1.4; unit suite **23/23**; approval gate tests **5/5** (allowed-once vs fail-closed, zero install calls on every non-grant); exact patch launcher → MCP `initialize` / `tools/list` / real `scan`; isolated profile with both rows active; live token-route control — real browser session (launch-token exchange) → **200 + token**, no session → **401**, forged cookie → **401**, `<root>/http.token` Bearer → status **200** with `auth.tokenRoute=session-confirmed`; routes answer 401 loopback / 403 forged Host; tool groups toggled off/on live; the repository self-scans clean with its own scanner (26 files, 0 findings).
- README: centered icon at the top, three install transports (GitHub URL / ZIP folder / clone), a Marketplace & discovery section, a Security section documenting the one-shot approval gate, MIT license and third-party NOTICE.
