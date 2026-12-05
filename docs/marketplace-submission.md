### 插件地址 / Plugin link

https://github.com/Fanqi89/dsh-safe-anything

### 简短说明 / Summary

非官方 dsh 插件：把 MIT 开源的安全扫描器 **safe-anything**（github.com/erkamyaman/safe-anything，110+ 规则 / 9 种语言）接进 DeepSeek Harness。通过官方 MCP 服务提供 `mcp__safe-anything__scan` 与 `mcp__safe-anything__list_rules` 两个工具（代码漏洞、泄露密钥、移动端/云配置、OSV 依赖漏洞、AI 智能体配置），另有 4 个 Host 工具（`safe_status` / `safe_install` / `safe_cli` / `safe_tools`）；侧栏面板含**中文 / English 切换**、扫描器状态与**校验 SHA256 的一键安装**、**工具组开 / 关**（MCP 与 Host 两组实时生效）、**插件版本检查 + 一键更新 + 一键重启 Harness**。

Unofficial plugin that brings the **safe-anything** scanner (MIT, github.com/erkamyaman/safe-anything; 110+ rules, 9 languages) into DeepSeek Harness: `mcp__safe-anything__scan` / `mcp__safe-anything__list_rules` through the official MCP server, four host tools (`safe_status` / `safe_install` / `safe_cli` / `safe_tools`), and a sidebar panel with a **Chinese / English** switch, a **SHA256-verified one-click scanner install**, **live on/off switches for both tool groups**, and **update check + one-click plugin update and Harness restart**.

### 插件实际效果 / Plugin screenshots

_No response_

### 补充信息 / Additional details

- Version: 0.1.2
- Pinned commit (v0.1.2): 00ffffa0a07b6c3fb14c5dfa77e928b02b2e8e47
- Author: Fanqi89
- Install (GitHub): `dsh plugin --profile desktop add github:Fanqi89/dsh-safe-anything#v0.1.2` (restart the Harness once so the panel loads)
- Install (ZIP, no git/npm/build needed): download `dsh-safe-anything-0.1.2.zip` from the release, extract it, then `dsh plugin --profile desktop add "<absolute path to the extracted folder>"` — verified in a clean profile (v0.1.2, 27 files, no `node_modules`, both rows activate)
- package.json declares `dsh.bundle.patch`, `dsh.client`, `engines.dsh: >=0.2.1-rc.2`, MIT, `icon.svg`; `dsh.plugin.json` matches; GitHub topics include `dsh-plugin` and `dsh-pack`
- The repository is GitHub-only (no npm release); this is why the request pins a Git commit. If a public npm version is required, please tell me and I will publish one.
- The plugin does not vendor the scanner: it downloads the official safe-anything release binary and verifies the release `SHA256SUMS` before installing it.
- Verified on DSH 0.2.1-rc.5 / Windows 11 x64: clean-profile GitHub install and ZIP-folder install of v0.1.2; unit suite 19/19; exact patch launcher → MCP `initialize` / `tools/list` / real `scan`; isolated profile with both rows active (routes answer 401 loopback / 403 forged Host); tool groups toggled off/on live; the repository self-scans clean with its own scanner (26 files, 0 findings).
- README: centered icon at the top, three install transports (GitHub URL / ZIP folder / clone), a Marketplace & discovery section, MIT license and third-party NOTICE.
