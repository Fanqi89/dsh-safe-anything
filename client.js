// dsh-safe-anything — Client half.
//
// A "safe-anything" panel in the sidebar rail (`sidebar.panellist`), its page in the central column
// (`main`, keyed by the same id), a Settings section, and one composer chip. The page reads live
// state from the Host half (`/dsh-safe-anything/api/*`), installs/updates the scanner, switches the
// two tool groups on and off, checks for plugin updates and restarts the Harness when asked.
//
// The page carries its own language switch (中文 / English, remembered in localStorage) and never
// touches the DOM outside its own React tree; it styles itself with the Harness theme tokens.

window.__ModuleLoader__.load({
  id: 'dsh-safe-anything',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PANEL_ID = 'safe-anything'
    const API = '/dsh-safe-anything/api'
    const ROUTES = {
      token: `${API}/token`,
      status: `${API}/status`,
      install: `${API}/install`,
      tools: `${API}/tools`,
      ui: `${API}/ui`,
      update: `${API}/update`,
      restart: `${API}/restart`,
    }
    const LANG_KEY = 'dsh-safe-anything:lang'
    const STATUS_REFRESH_MS = 120000

    // --- authenticated fetch -----------------------------------------------------------------
    // Every management route needs Authorization: Bearer <token>. The token is minted per Harness
    // process and handed out by a route that itself sits behind the DSH session gate; a rotated
    // token shows up as one 401, which re-bootstraps and retries once.
    let tokenPromise = null
    function fetchToken() {
      if (!tokenPromise) {
        tokenPromise = fetch(ROUTES.token, { headers: { accept: 'application/json' }, credentials: 'same-origin' })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`token route answered HTTP ${response.status}`))))
          .then((body) => {
            if (!body || typeof body.token !== 'string' || body.token.length < 16) throw new Error('token route returned no token')
            return body.token
          })
          .catch((error) => { tokenPromise = null; throw error })
      }
      return tokenPromise
    }
    function apiFetch(path, options = {}) {
      const request = (token) => fetch(path, {
        ...options,
        credentials: 'same-origin',
        headers: { accept: 'application/json', ...(options.headers || {}), authorization: `Bearer ${token}` },
      })
      return fetchToken().then(request).then((response) => {
        if (response.status !== 401) return response
        tokenPromise = null
        return fetchToken().then(request)
      })
    }
    async function apiJson(path, options = {}) {
      const response = await apiFetch(path, options)
      let body = null
      try { body = await response.json() } catch { body = null }
      if (!response.ok) {
        const message = body && body.error ? body.error : `HTTP ${response.status}`
        throw new Error(message)
      }
      return body
    }
    function postJson(path, payload) {
      return apiJson(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload || {}) })
    }

    // --- language ----------------------------------------------------------------------------
    function detectLang() {
      try {
        const saved = localStorage.getItem(LANG_KEY)
        if (saved === 'zh' || saved === 'en') return saved
      } catch { /* storage may be unavailable */ }
      try {
        const nav = (navigator.language || 'en').toLowerCase()
        return nav.startsWith('zh') ? 'zh' : 'en'
      } catch {
        return 'en'
      }
    }
    const langStore = { listeners: new Set(), lang: detectLang() }
    function setLang(next) {
      if (next !== 'zh' && next !== 'en') return
      langStore.lang = next
      try { localStorage.setItem(LANG_KEY, next) } catch { /* best effort */ }
      // Persist in the Host preferences too, so the Settings section and the panel agree everywhere.
      postJson(ROUTES.ui, { lang: next }).catch(() => { /* best effort */ })
      for (const listener of Array.from(langStore.listeners)) {
        try { listener(next) } catch { /* keep notifying */ }
      }
    }
    function useLang() {
      const [lang, setLocal] = React.useState(langStore.lang)
      React.useEffect(() => {
        const listener = (next) => setLocal(next)
        langStore.listeners.add(listener)
        return () => { langStore.listeners.delete(listener) }
      }, [])
      return [lang, setLang]
    }

    // --- strings -----------------------------------------------------------------------------
    const STRINGS = {
      en: {
        tagline: 'Security review for your code and your AI agent.',
        pageDesc: '110+ rules across 9 languages: SQL injection and XSS, leaked secrets, risky mobile and cloud config, vulnerable dependencies (OSV.dev) and unsafe AI agent setups. Every finding comes with the file, the line, why it matters and how to fix it.',
        lang: 'Language',
        statusTitle: 'Scanner',
        binary: 'safe-anything binary',
        version: 'Version',
        path: 'Path',
        source: 'Found via',
        sourceManaged: 'managed install',
        sourceConfig: 'configured path',
        sourcePath: 'PATH',
        notInstalled: 'not installed',
        pinned: 'Built against',
        managed: 'Installed versions',
        install: 'Install / reinstall',
        installing: 'Installing …',
        installLatest: 'Install latest',
        reinstall: 'Reinstall',
        refresh: 'Refresh',
        latestUpstream: 'Latest upstream',
        checkLatest: 'Check upstream',
        mcpTitle: 'MCP tools',
        mcpDesc: 'Exposed to the model as mcp__safe-anything__scan and mcp__safe-anything__list_rules.',
        hostTitle: 'Host tools',
        hostDesc: 'safe_status, safe_install, safe_cli, safe_tools.',
        on: 'On',
        off: 'Off',
        switchOn: 'Turn on',
        switchOff: 'Turn off',
        mcpOffHint: 'The MCP tools are off. Turn them on to let the model scan a folder.',
        hostOffHint: 'The host tools are off.',
        usageTitle: 'How it is used',
        usageText: 'Ask the model to scan a folder ("scan this project for security problems") and it calls mcp__safe-anything__scan. Findings include severity, CWE, the line and a fix. High or critical findings make the scan exit with code 1, so it also works as a pre-commit check.',
        pluginTitle: 'This plugin',
        pluginCurrent: 'Installed version',
        updateCheck: 'Check for updates',
        updateChecking: 'Checking …',
        updateUpToDate: 'Up to date',
        updateAvailable: 'Version {version} is available',
        updateInstall: 'Install update',
        updateInstalling: 'Installing update …',
        updateRestartNeeded: 'The new version loads after the Harness restarts.',
        restart: 'Restart Harness',
        restarting: 'Restarting …',
        restartHint: 'Restarting closes this page for a moment and reconnects when the Harness is back (the port may change).',
        viewRelease: 'Release notes',
        settingsTitle: 'Panel & tools',
        settingsDesc: 'Switches are saved to the plugin data directory, so they survive a restart.',
        showChip: 'Show the composer chip',
        showChipHint: 'The chip in the input row toggles the MCP tools in one click.',
        saved: 'Saved',
        error: 'Error',
        busy: 'Working …',
        copy: 'Copy',
        copied: 'Copied',
        none: 'none',
        pluginData: 'Plugin data',
        upstreamRepo: 'Upstream project',
        restartLog: 'Restart log',
      },
      zh: {
        tagline: '给代码和 AI 智能体做一次安全审查。',
        pageDesc: '覆盖 9 种语言的 110+ 条规则：SQL 注入与 XSS、泄露的密钥、移动端与云配置风险、有已知漏洞的依赖（OSV.dev），以及不安全的 AI 智能体配置。每条发现都带文件、行号、原因和修复方式。',
        lang: '语言',
        statusTitle: '扫描器',
        binary: 'safe-anything 程序',
        version: '版本',
        path: '路径',
        source: '来源',
        sourceManaged: '托管安装',
        sourceConfig: '指定路径',
        sourcePath: 'PATH',
        notInstalled: '未安装',
        pinned: '适配上游版本',
        managed: '已安装版本',
        install: '安装 / 重装',
        installing: '正在安装 …',
        installLatest: '安装最新版',
        reinstall: '重装',
        refresh: '刷新',
        latestUpstream: '上游最新版',
        checkLatest: '检查上游版本',
        mcpTitle: 'MCP 工具',
        mcpDesc: '以 mcp__safe-anything__scan 和 mcp__safe-anything__list_rules 提供给模型。',
        hostTitle: '宿主工具',
        hostDesc: 'safe_status、safe_install、safe_cli、safe_tools。',
        on: '开',
        off: '关',
        switchOn: '开启',
        switchOff: '关闭',
        mcpOffHint: 'MCP 工具已关闭。开启后模型才能扫描目录。',
        hostOffHint: '宿主工具已关闭。',
        usageTitle: '怎么用',
        usageText: '让模型扫描一个目录（例如“扫描这个项目的安全问题”），它会调用 mcp__safe-anything__scan。发现会带严重级别、CWE、行号和修复建议。出现 high / critical 时扫描以退出码 1 结束，所以也能当提交前检查。',
        pluginTitle: '本插件',
        pluginCurrent: '已安装版本',
        updateCheck: '检查更新',
        updateChecking: '正在检查 …',
        updateUpToDate: '已是最新',
        updateAvailable: '发现新版本 {version}',
        updateInstall: '安装更新',
        updateInstalling: '正在安装更新 …',
        updateRestartNeeded: '新版本需要重启 Harness 后才会加载。',
        restart: '重启 Harness',
        restarting: '正在重启 …',
        restartHint: '重启会让本页短暂断开，Harness 回来后会重新连接（端口可能变化）。',
        viewRelease: '发布说明',
        settingsTitle: '面板与工具',
        settingsDesc: '开关保存在插件数据目录，重启后仍然有效。',
        showChip: '显示输入框小开关',
        showChipHint: '输入框那一行的小开关可一键开/关 MCP 工具。',
        saved: '已保存',
        error: '出错了',
        busy: '处理中 …',
        copy: '复制',
        copied: '已复制',
        none: '无',
        pluginData: '插件数据目录',
        upstreamRepo: '上游项目',
        restartLog: '重启日志',
      },
    }
    function useStrings() {
      const [lang] = useLang()
      return [lang, STRINGS[lang] || STRINGS.en]
    }
    function format(template, values) {
      return String(template).replace(/\{(\w+)\}/g, (_match, key) => (values && values[key] !== undefined ? String(values[key]) : `{${key}}`))
    }

    // --- shared stores -----------------------------------------------------------------------
    const prefsStore = { prefs: null, listeners: new Set() }
    function publishPrefs(prefs) {
      prefsStore.prefs = prefs
      for (const listener of Array.from(prefsStore.listeners)) {
        try { listener(prefs) } catch { /* keep notifying */ }
      }
    }
    function loadPrefs() {
      return apiJson(ROUTES.ui).then((body) => {
        if (body && body.ui) publishPrefs(body.ui)
        return body ? body.ui : null
      }).catch(() => null)
    }
    async function savePrefs(patch) {
      const body = await postJson(ROUTES.ui, patch)
      if (body && body.ui) publishPrefs(body.ui)
      return body ? body.ui : null
    }

    // --- styles ------------------------------------------------------------------------------
    const css = `
      .dsh-sa-page{box-sizing:border-box;min-height:100%;padding:28px 32px 40px;overflow:auto;color:var(--dsw-alias-label-primary,#1f2328);}
      .dsh-sa-inner{max-width:980px;margin:0 auto;display:flex;flex-direction:column;gap:16px;}
      .dsh-sa-head{display:flex;align-items:center;gap:14px;}
      .dsh-sa-mark{display:flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:14px;background:linear-gradient(135deg,#2f7ff0,#1c4fb8);box-shadow:0 6px 18px rgba(31,94,208,.25);flex:none;}
      .dsh-sa-head-main{min-width:0;flex:1;}
      .dsh-sa-title{margin:0;font-size:22px;line-height:1.25;font-weight:650;letter-spacing:.2px;}
      .dsh-sa-sub{margin:4px 0 0;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-secondary,#5b6470);}
      .dsh-sa-tagline{margin:0;font-size:13px;color:var(--dsw-alias-label-secondary,#5b6470);}
      .dsh-sa-card{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.22));border-radius:14px;padding:16px 18px;background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.045));}
      .dsh-sa-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px;}
      .dsh-sa-card-title{margin:0;font-size:14px;font-weight:600;letter-spacing:.2px;}
      .dsh-sa-card-sub{margin:0 0 10px;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary,#5b6470);}
      .dsh-sa-rows{display:flex;flex-direction:column;gap:2px;}
      .dsh-sa-row{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:7px 0;font-size:13px;border-bottom:1px dashed var(--dsw-alias-border-l2,rgba(128,128,128,.18));}
      .dsh-sa-row:last-child{border-bottom:none;}
      .dsh-sa-row-label{color:var(--dsw-alias-label-secondary,#5b6470);flex:none;}
      .dsh-sa-row-value{min-width:0;text-align:right;word-break:break-all;font-variant-numeric:tabular-nums;}
      .dsh-sa-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;}
      .dsh-sa-pill{display:inline-flex;align-items:center;gap:6px;padding:2px 9px;border-radius:999px;font-size:12px;background:rgba(128,128,128,.12);}
      .dsh-sa-pill[data-tone="ok"]{background:rgba(46,160,67,.14);color:var(--dsw-alias-state-success-primary,#1a7f37);}
      .dsh-sa-pill[data-tone="warn"]{background:rgba(191,135,0,.16);color:var(--dsw-alias-state-warn-primary,#9a6700);}
      .dsh-sa-pill[data-tone="off"]{background:rgba(128,128,128,.14);color:var(--dsw-alias-label-secondary,#5b6470);}
      .dsh-sa-dot{width:6px;height:6px;border-radius:50%;background:currentColor;opacity:.9;flex:none;}
      .dsh-sa-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;}
      .dsh-sa-btn{appearance:none;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.3));background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));color:var(--dsw-alias-label-primary,#1f2328);font:inherit;font-size:12.5px;line-height:1;padding:8px 12px;border-radius:9px;cursor:pointer;transition:background .15s,border-color .15s,opacity .15s;white-space:nowrap;}
      .dsh-sa-btn:hover:not(:disabled){background:rgba(128,128,128,.16);}
      .dsh-sa-btn:disabled{opacity:.5;cursor:default;}
      .dsh-sa-btn[data-variant="primary"]{background:var(--dsw-alias-brand-primary,#2f7ff0);border-color:transparent;color:#fff;}
      .dsh-sa-btn[data-variant="primary"]:hover:not(:disabled){filter:brightness(1.06);background:var(--dsw-alias-brand-primary,#2f7ff0);}
      .dsh-sa-btn[data-variant="danger"]{color:#c0392b;border-color:rgba(192,57,43,.35);}
      .dsh-sa-switch{display:inline-flex;align-items:center;gap:8px;cursor:pointer;user-select:none;font-size:12.5px;}
      .dsh-sa-switch input{position:absolute;opacity:0;pointer-events:none;}
      .dsh-sa-track{position:relative;width:34px;height:20px;border-radius:999px;background:rgba(128,128,128,.35);transition:background .18s;flex:none;}
      .dsh-sa-knob{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .18s;}
      .dsh-sa-switch input:checked + .dsh-sa-track{background:var(--dsw-alias-brand-primary,#2f7ff0);}
      .dsh-sa-switch input:checked + .dsh-sa-track .dsh-sa-knob{transform:translateX(14px);}
      .dsh-sa-switch input:disabled + .dsh-sa-track{opacity:.5;}
      .dsh-sa-lang{display:inline-flex;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));border-radius:9px;overflow:hidden;flex:none;}
      .dsh-sa-lang button{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary,#5b6470);font:inherit;font-size:12px;padding:6px 11px;cursor:pointer;}
      .dsh-sa-lang button[data-active="true"]{background:var(--dsw-alias-brand-primary,#2f7ff0);color:#fff;}
      .dsh-sa-msg{font-size:12px;line-height:1.5;padding:8px 11px;border-radius:9px;background:rgba(46,160,67,.12);color:var(--dsw-alias-state-success-primary,#1a7f37);word-break:break-word;}
      .dsh-sa-msg[data-tone="error"]{background:rgba(192,57,43,.12);color:#c0392b;}
      .dsh-sa-msg[data-tone="info"]{background:rgba(128,128,128,.12);color:var(--dsw-alias-label-secondary,#5b6470);}
      .dsh-sa-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px;}
      @media (max-width:760px){.dsh-sa-grid{grid-template-columns:1fr;}.dsh-sa-page{padding:18px 16px 30px;}}
      .dsh-sa-note{margin:6px 0 0;font-size:11.5px;line-height:1.5;color:var(--dsw-alias-label-secondary,#5b6470);}
      .dsh-sa-code{display:block;white-space:pre-wrap;word-break:break-all;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.6;padding:10px 12px;border-radius:9px;background:rgba(128,128,128,.1);color:var(--dsw-alias-label-secondary,#5b6470);}
      .dsh-sa-hint{display:flex;gap:8px;font-size:12px;line-height:1.5;padding:8px 10px;border-radius:9px;background:rgba(191,135,0,.12);color:var(--dsw-alias-state-warn-primary,#9a6700);}
      .dsh-sa-chip{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 9px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.26));background:transparent;color:var(--dsw-alias-label-secondary,#5b6470);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap;}
      .dsh-sa-chip:hover{background:rgba(128,128,128,.12);}
      .dsh-sa-chip[data-on="true"]{color:var(--dsw-alias-label-primary,#1f2328);}
      .dsh-sa-chip .dsh-sa-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-border-l2,#9aa4b2);}
      .dsh-sa-chip[data-on="true"] .dsh-sa-dot{background:var(--dsw-alias-state-success-primary,#2ea043);}
      .dsh-sa-settings{max-width:760px;display:flex;flex-direction:column;gap:14px;}
      .dsh-sa-settings h2{margin:0;font-size:16px;}
    `

    // --- primitives --------------------------------------------------------------------------
    function Dot({ tone }) {
      return h('span', { className: 'dsh-sa-dot', 'data-tone': tone })
    }
    function Pill({ tone, children }) {
      return h('span', { className: 'dsh-sa-pill', 'data-tone': tone }, h(Dot, { tone }), children)
    }
    function Btn({ children, onClick, variant, disabled, busy, title }) {
      return h('button', { type: 'button', className: 'dsh-sa-btn', 'data-variant': variant, onClick, disabled: Boolean(disabled || busy), title }, busy ? `${children} …` : children)
    }
    function Switch({ checked, onChange, disabled, labelOn, labelOff }) {
      return h('label', { className: 'dsh-sa-switch' },
        h('input', { type: 'checkbox', checked: Boolean(checked), disabled: Boolean(disabled), onChange: (event) => onChange(event.target.checked) }),
        h('span', { className: 'dsh-sa-track' }, h('span', { className: 'dsh-sa-knob' })),
        h('span', null, checked ? (labelOn || 'On') : (labelOff || 'Off')))
    }
    function LangSwitch() {
      const [lang] = useLang()
      return h('div', { className: 'dsh-sa-lang', role: 'group' },
        h('button', { type: 'button', 'data-active': lang === 'zh', onClick: () => setLang('zh') }, '中文'),
        h('button', { type: 'button', 'data-active': lang === 'en', onClick: () => setLang('en') }, 'English'))
    }
    function Card({ title, extra, children }) {
      return h('section', { className: 'dsh-sa-card' },
        title ? h('div', { className: 'dsh-sa-card-head' }, h('h2', { className: 'dsh-sa-card-title' }, title), extra || null) : null,
        children)
    }
    function Row({ label, children }) {
      return h('div', { className: 'dsh-sa-row' }, h('span', { className: 'dsh-sa-row-label' }, label), h('span', { className: 'dsh-sa-row-value' }, children))
    }
    function SafeIcon({ size }) {
      return h('svg', { width: size || 26, height: size || 26, viewBox: '0 0 64 64', 'aria-hidden': 'true' },
        h('path', { d: 'M32 7l18 6.8v14c0 12.4-7.4 21.8-18 27-10.6-5.2-18-14.6-18-27v-14L32 7z', fill: '#ffffff' }),
        h('path', { d: 'M23.5 32.5l5.6 5.6 11-11', fill: 'none', stroke: '#2f7ff0', strokeWidth: '5', strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    // --- status hook -------------------------------------------------------------------------
    const statusStore = { value: null, at: 0, listeners: new Set() }
    function publishStatus(value) {
      statusStore.value = value
      statusStore.at = Date.now()
      for (const listener of Array.from(statusStore.listeners)) {
        try { listener(value) } catch { /* keep notifying */ }
      }
    }
    function useStatus() {
      const [value, setValue] = React.useState(statusStore.value)
      const [error, setError] = React.useState(null)
      const [loading, setLoading] = React.useState(!statusStore.value)
      React.useEffect(() => {
        const listener = (next) => setValue(next)
        statusStore.listeners.add(listener)
        return () => { statusStore.listeners.delete(listener) }
      }, [])
      const load = React.useCallback(async (options = {}) => {
        setLoading(true)
        try {
          const query = options.latest ? '?refresh=1&latest=1' : (options.refresh ? '?refresh=1' : '')
          const body = await apiJson(`${ROUTES.status}${query}`)
          publishStatus(body)
          setError(null)
          return body
        } catch (failure) {
          setError(String((failure && failure.message) || failure))
          return null
        } finally {
          setLoading(false)
        }
      }, [])
      React.useEffect(() => {
        if (!statusStore.value) load().catch(() => {})
        const timer = setInterval(() => { load().catch(() => {}) }, STATUS_REFRESH_MS)
        return () => clearInterval(timer)
      }, [load])
      return { status: value, error, loading, load }
    }

    // --- page --------------------------------------------------------------------------------
    function ScannerCard({ status, s, onBusy, busy, notify }) {
      const binary = status.binary || {}
      const [latest, setLatest] = React.useState(null)
      const [checking, setChecking] = React.useState(false)
      const [logs, setLogs] = React.useState('')
      const tone = binary.installed ? 'ok' : 'warn'
      const sourceName = binary.source === 'managed' ? s.sourceManaged : binary.source === 'config' ? s.sourceConfig : binary.source === 'path' ? s.sourcePath : ''
      async function checkLatest() {
        setChecking(true)
        try {
          const body = await apiJson(`${ROUTES.status}?refresh=1&latest=1`)
          setLatest(body.latest || null)
        } catch (failure) {
          notify('error', String((failure && failure.message) || failure))
        } finally {
          setChecking(false)
        }
      }
      async function install(version) {
        onBusy('install')
        setLogs('')
        try {
          const body = await postJson(ROUTES.install, { version: version || 'latest' })
          if (body && Array.isArray(body.logs) && body.logs.length > 0) setLogs(body.logs.join('\n'))
          if (body && body.status) publishStatus(body.status)
          notify('ok', body && body.output ? body.output : s.saved)
        } catch (failure) {
          notify('error', String((failure && failure.message) || failure))
        } finally {
          onBusy('')
        }
      }
      return h(Card, {
        title: s.statusTitle,
        extra: h(Pill, { tone }, binary.installed ? (binary.version || '?') : s.notInstalled),
      },
        h('div', { className: 'dsh-sa-rows' },
          h(Row, { label: s.binary }, h('span', { className: 'dsh-sa-mono' }, binary.path || s.none)),
          h(Row, { label: s.source }, sourceName || s.none),
          h(Row, { label: s.pinned }, `v${binary.pinned || '?'}`),
          binary.managedVersions && binary.managedVersions.length > 0
            ? h(Row, { label: s.managed }, h('span', { className: 'dsh-sa-mono' }, binary.managedVersions.join(', ')))
            : null,
          h(Row, { label: s.latestUpstream }, latest && latest.version
            ? h('span', null, `v${latest.version}`, latest.hasUpdate ? h(Pill, { tone: 'warn' }, '↑') : null)
            : (latest && latest.error ? h('span', { className: 'dsh-sa-mono' }, latest.error) : h('span', null, s.none)))),
        h('div', { className: 'dsh-sa-actions', style: { marginTop: '12px' } },
          h(Btn, { variant: 'primary', busy: busy === 'install', onClick: () => install(latest && latest.version ? latest.version : 'latest') }, binary.installed ? s.reinstall : s.install),
          h(Btn, { busy: checking, onClick: checkLatest }, checking ? s.updateChecking : s.checkLatest),
          h(Btn, { onClick: () => install('latest'), disabled: busy === 'install' }, s.installLatest)),
        logs ? h('pre', { className: 'dsh-sa-code', style: { marginTop: '10px' } }, logs) : null)
    }

    function ToolsCard({ status, s, notify }) {
      const [busy, setBusy] = React.useState('')
      const mcpOn = status.mcp.enabled !== false
      const hostOn = status.tools.host.enabled !== false
      async function toggle(group, enabled) {
        setBusy(group)
        try {
          const body = await postJson(ROUTES.tools, { [group]: enabled })
          if (body && body.status) publishStatus(body.status)
          notify('ok', s.saved)
        } catch (failure) {
          notify('error', String((failure && failure.message) || failure))
        } finally {
          setBusy('')
        }
      }
      return h(Card, { title: `${s.mcpTitle} · ${s.hostTitle}` },
        h('div', { className: 'dsh-sa-rows' },
          h('div', { className: 'dsh-sa-row' },
            h('span', { className: 'dsh-sa-row-label' }, s.mcpTitle),
            h('span', { className: 'dsh-sa-row-value' },
              h(Switch, { checked: mcpOn, disabled: busy === 'mcp', labelOn: s.on, labelOff: s.off, onChange: (next) => toggle('mcp', next) }))),
          h('div', { className: 'dsh-sa-row' },
            h('span', { className: 'dsh-sa-row-label' }, s.hostTitle),
            h('span', { className: 'dsh-sa-row-value' },
              h(Switch, { checked: hostOn, disabled: busy === 'host', labelOn: s.on, labelOff: s.off, onChange: (next) => toggle('host', next) })))),
        h('p', { className: 'dsh-sa-card-sub', style: { margin: '10px 0 0' } }, s.mcpDesc),
        h('p', { className: 'dsh-sa-card-sub', style: { margin: '4px 0 0' } }, s.hostDesc),
        !mcpOn ? h('div', { className: 'dsh-sa-hint', style: { marginTop: '10px' } }, s.mcpOffHint) : null)
    }

    function UsageCard({ s }) {
      const [copied, setCopied] = React.useState(false)
      const sample = 'mcp__safe-anything__scan({ path: "C:\\\\project" })'
      async function copy() {
        try {
          await navigator.clipboard.writeText(sample)
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        } catch { /* clipboard may be unavailable */ }
      }
      return h(Card, { title: s.usageTitle, extra: h(Btn, { onClick: copy }, copied ? s.copied : s.copy) },
        h('p', { className: 'dsh-sa-card-sub', style: { margin: 0 } }, s.usageText),
        h('code', { className: 'dsh-sa-code', style: { marginTop: '10px' } }, sample))
    }

    function PluginCard({ s, notify }) {
      const [update, setUpdate] = React.useState(null)
      const [checking, setChecking] = React.useState(false)
      const [installing, setInstalling] = React.useState(false)
      const [restarting, setRestarting] = React.useState(false)
      const [job, setJob] = React.useState(null)
      const current = (update && update.current) || (statusStore.value && statusStore.value.plugin ? statusStore.value.plugin.version : '0.1.0')

      async function check() {
        setChecking(true)
        try {
          setUpdate(await apiJson(ROUTES.update))
        } catch (failure) {
          notify('error', String((failure && failure.message) || failure))
        } finally {
          setChecking(false)
        }
      }
      async function install() {
        if (!update || !update.tag) return
        setInstalling(true)
        try {
          const body = await postJson(ROUTES.update, { tag: update.tag })
          setJob(body.job || null)
          const deadline = Date.now() + 90000
          let latest = body.job || null
          while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 1500))
            const report = await apiJson(ROUTES.update)
            setUpdate(report)
            latest = report.job || null
            setJob(latest)
            if (!latest || latest.status !== 'running') break
          }
          if (latest && latest.status === 'done') notify('ok', s.updateRestartNeeded)
          else if (latest && latest.status === 'failed') notify('error', (latest.result && latest.result.error) || s.error)
        } catch (failure) {
          notify('error', String((failure && failure.message) || failure))
        } finally {
          setInstalling(false)
        }
      }
      async function restart() {
        setRestarting(true)
        try {
          await postJson(ROUTES.restart, {})
          notify('info', s.restartHint)
        } catch (failure) {
          notify('error', String((failure && failure.message) || failure))
          setRestarting(false)
        }
      }
      const hasUpdate = Boolean(update && update.hasUpdate)
      return h(Card, { title: s.pluginTitle, extra: h(Pill, { tone: 'ok' }, `v${current}`) },
        !update ? h('div', { className: 'dsh-sa-actions' }, h(Btn, { busy: checking, onClick: check }, checking ? s.updateChecking : s.updateCheck)) : null,
        update ? h('div', null,
          h('div', { className: 'dsh-sa-rows' },
            h(Row, { label: s.pluginCurrent }, `v${update.current}`),
            h(Row, { label: s.latestUpstream }, update.latest ? `v${update.latest}` : (update.checkError || s.none))),
          hasUpdate
            ? h('div', { className: 'dsh-sa-actions', style: { marginTop: '10px' } },
                h('span', { className: 'dsh-sa-hint' }, format(s.updateAvailable, { version: update.latest })),
                h(Btn, { variant: 'primary', busy: installing, onClick: install }, installing ? s.updateInstalling : s.updateInstall))
            : h('div', { className: 'dsh-sa-actions', style: { marginTop: '10px' } },
                h(Pill, { tone: 'ok' }, s.updateUpToDate),
                h(Btn, { busy: checking, onClick: check }, checking ? s.updateChecking : s.updateCheck)),
          job && job.status === 'running' ? h('p', { className: 'dsh-sa-note' }, job.detail || s.busy) : null,
          job && job.status === 'done' ? h('div', { className: 'dsh-sa-msg', style: { marginTop: '10px' } }, s.updateRestartNeeded) : null,
          job && job.status === 'failed' ? h('div', { className: 'dsh-sa-msg', 'data-tone': 'error', style: { marginTop: '10px' } }, (job.result && job.result.error) || s.error) : null,
          h('div', { className: 'dsh-sa-actions', style: { marginTop: '12px' } },
            h(Btn, { variant: 'danger', busy: restarting, onClick: restart }, restarting ? s.restarting : s.restart)))
        : null,
        h('p', { className: 'dsh-sa-note' }, s.restartHint))
    }

    function InfoCard({ status, s }) {
      const plugin = status.plugin || {}
      return h(Card, { title: s.settingsTitle },
        h('div', { className: 'dsh-sa-rows' },
          h(Row, { label: s.pluginData }, h('span', { className: 'dsh-sa-mono' }, plugin.root || '')),
          h(Row, { label: s.upstreamRepo }, h('a', { href: plugin.upstream || 'https://github.com/erkamyaman/safe-anything', target: '_blank', rel: 'noreferrer noopener' }, 'erkamyaman/safe-anything'))),
        status.hints && status.hints.length > 0
          ? h('div', { style: { marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '6px' } }, status.hints.map((hint, index) => h('div', { key: index, className: 'dsh-sa-hint' }, hint)))
          : null)
    }

    function Page() {
      const { status, error, loading, load } = useStatus()
      const [, s] = useStrings()
      const [busy, setBusy] = React.useState('')
      const [notice, setNotice] = React.useState(null)
      const notify = (tone, text) => {
        setNotice({ tone, text })
        setTimeout(() => setNotice((current) => (current && current.text === text ? null : current)), tone === 'error' ? 12000 : 7000)
      }
      return h('div', { className: 'dsh-sa-page', 'data-dsh-safe-anything': 'page' },
        h('style', null, css),
        h('div', { className: 'dsh-sa-inner' },
          h('header', { className: 'dsh-sa-head' },
            h('div', { className: 'dsh-sa-mark' }, h(SafeIcon, { size: 28 })),
            h('div', { className: 'dsh-sa-head-main' },
              h('h1', { className: 'dsh-sa-title' }, 'safe-anything'),
              h('p', { className: 'dsh-sa-tagline' }, s.tagline),
              h('p', { className: 'dsh-sa-sub' }, s.pageDesc)),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'flex-end' } },
              h(LangSwitch),
              h(Btn, { busy: loading, onClick: () => load({ refresh: true, latest: true }) }, s.refresh))),
          notice ? h('div', { className: 'dsh-sa-msg', 'data-tone': notice.tone === 'ok' ? undefined : notice.tone }, notice.text) : null,
          error ? h('div', { className: 'dsh-sa-msg', 'data-tone': 'error' }, error) : null,
          !status ? h(Card, { title: s.busy }, h('p', { className: 'dsh-sa-note' }, s.busy)) : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '16px' } },
            h('div', { className: 'dsh-sa-grid' },
              h(ScannerCard, { status, s, busy, onBusy: setBusy, notify }),
              h(ToolsCard, { status, s, notify })),
            h('div', { className: 'dsh-sa-grid' },
              h(UsageCard, { s }),
              h(PluginCard, { s, notify })),
            h(InfoCard, { status, s }))))
    }

    // --- settings section --------------------------------------------------------------------
    function SettingsSection() {
      const { status, load } = useStatus()
      const [, s] = useStrings()
      const [prefs, setPrefs] = React.useState(prefsStore.prefs)
      React.useEffect(() => {
        const listener = (next) => setPrefs(next)
        prefsStore.listeners.add(listener)
        if (!prefsStore.prefs) loadPrefs().catch(() => {})
        return () => { prefsStore.listeners.delete(listener) }
      }, [])
      async function toggle(group, enabled) {
        try {
          if (group === 'chip') {
            await savePrefs({ composerChip: enabled })
          } else {
            const body = await postJson(ROUTES.tools, { [group]: enabled })
            if (body && body.status) publishStatus(body.status)
            await loadPrefs()
          }
        } catch { /* the panel reports errors */ }
      }
      const mcpOn = status ? status.mcp.enabled !== false : (prefs ? prefs.tools.mcp : true)
      const hostOn = status ? status.tools.host.enabled !== false : (prefs ? prefs.tools.host : true)
      const chipOn = prefs ? prefs.composerChip : true
      return h('div', { className: 'dsh-sa-settings', 'data-dsh-safe-anything': 'settings' },
        h('style', null, css),
        h('h2', null, s.settingsTitle),
        h('p', { className: 'dsh-sa-note', style: { marginTop: 0 } }, s.settingsDesc),
        h(Card, { title: `${s.mcpTitle} · ${s.hostTitle}` },
          h('div', { className: 'dsh-sa-rows' },
            h('div', { className: 'dsh-sa-row' },
              h('span', { className: 'dsh-sa-row-label' }, s.mcpTitle),
              h('span', { className: 'dsh-sa-row-value' }, h(Switch, { checked: mcpOn, labelOn: s.on, labelOff: s.off, onChange: (next) => toggle('mcp', next) }))),
            h('div', { className: 'dsh-sa-row' },
              h('span', { className: 'dsh-sa-row-label' }, s.hostTitle),
              h('span', { className: 'dsh-sa-row-value' }, h(Switch, { checked: hostOn, labelOn: s.on, labelOff: s.off, onChange: (next) => toggle('host', next) }))),
            h('div', { className: 'dsh-sa-row' },
              h('span', { className: 'dsh-sa-row-label' }, s.showChip),
              h('span', { className: 'dsh-sa-row-value' }, h(Switch, { checked: chipOn, labelOn: s.on, labelOff: s.off, onChange: (next) => toggle('chip', next) }))))),
        h('p', { className: 'dsh-sa-note' }, s.showChipHint),
        h('div', { className: 'dsh-sa-actions' }, h(LangSwitch)))
    }

    // --- composer chip -----------------------------------------------------------------------
    function Chip() {
      const [, s] = useStrings()
      const [on, setOn] = React.useState(statusStore.value ? statusStore.value.mcp.enabled !== false : true)
      const [busy, setBusy] = React.useState(false)
      React.useEffect(() => {
        const listener = (next) => { if (next) setOn(next.mcp.enabled !== false) }
        statusStore.listeners.add(listener)
        if (!statusStore.value) {
          apiJson(ROUTES.tools).then((body) => { publishStatus(body) }).catch(() => { /* chip keeps its default */ })
        }
        return () => { statusStore.listeners.delete(listener) }
      }, [])
      async function toggle() {
        if (busy) return
        setBusy(true)
        try {
          const body = await postJson(ROUTES.tools, { mcp: !on })
          if (body && body.status) publishStatus(body.status)
          setOn(!on)
        } catch { /* the panel shows the error */ } finally {
          setBusy(false)
        }
      }
      return h(React.Fragment, null,
        h('style', null, css),
        h('button', {
          type: 'button',
          className: 'dsh-sa-chip',
          'data-on': on ? 'true' : 'false',
          title: on ? `${s.mcpTitle}: ${s.on}` : `${s.mcpTitle}: ${s.off}`,
          onClick: toggle,
          disabled: busy,
        }, h('span', { className: 'dsh-sa-dot' }), 'Safe', h('span', { style: { opacity: .7 } }, on ? s.on : s.off)))
    }

    // --- registration ------------------------------------------------------------------------
    return {
      inject: ['slots'],
      apply(ctx) {
        const slots = ctx.slots
        slots.inject('sidebar.panellist', () => slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 56,
          label: () => 'safe-anything',
        }, () => h(SafeIcon, { size: 22 })))
        slots.inject('main', () => slots.register({ name: 'main', key: PANEL_ID }, Page))
        slots.inject('settings.section', () => slots.register({
          name: 'settings.section',
          id: PANEL_ID,
          order: 132,
          label: () => 'safe-anything',
        }, SettingsSection))

        // The composer chip can be hidden from the Settings section; hiding unregisters the slot
        // instead of leaving an empty box. `prefsStore.prefs === null` means the first Host answer
        // has not arrived yet, so wait for it (a user who hid it never sees it flash in).
        let chipDisposer = null
        const syncChip = (prefs) => {
          const wanted = !prefs || prefs.composerChip !== false
          if (wanted && !chipDisposer) {
            chipDisposer = slots.inject('conversation.input.left', () => slots.register({
              name: 'conversation.input.left',
              id: `${PANEL_ID}/chip`,
              order: 86,
              label: () => 'safe-anything',
            }, Chip))
          } else if (!wanted && chipDisposer) {
            try { chipDisposer() } catch { /* keep unloading */ }
            chipDisposer = null
          }
        }
        prefsStore.listeners.add(syncChip)
        if (prefsStore.prefs) syncChip(prefsStore.prefs)
        else loadPrefs().then((prefs) => { if (prefs) syncChip(prefs); else syncChip(null) }).catch(() => syncChip(null))
        if (typeof ctx.effect === 'function') {
          ctx.effect(() => () => {
            prefsStore.listeners.delete(syncChip)
            if (chipDisposer) { try { chipDisposer() } catch { /* ignore */ } chipDisposer = null }
          }, 'dsh-safe-anything: composer chip')
        }
      },
    }
  },
})
