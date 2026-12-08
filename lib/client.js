window.__ModuleLoader__.load({ id: "dsh-memory-nebula", factory: function (require) {
var module = { exports: {} }; var exports = module.exports;
var __m = {};
function __req(key) {
  if (key === "react" || key === "react-dom") return require(key);
  var m = __m[key]; if (!m) throw new Error("build-client: 未知模块 " + key);
  if (typeof m === "function") { __m[key] = m(); m = __m[key]; }
  return m;
}
__m["shell.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
// client/src/shell.js — 全屏三栏外壳（M4 文档 §4.3 组件树，Lead 独占）
//
// 职责：App = 全屏浮层（role=dialog aria-modal）+ Topbar（面包屑/索引胶囊/关闭）
//   + Rail（6 一级、可折叠）+ Content（Subnav 二级 tabs + View）+ CommandPalette + Toast。
// 交互：焦点陷阱（Tab 循环限制在浮层内）、Esc 分层（命令面板 → 详情 → 浮层）、
//   关闭归还焦点（index.js 的按钮 ref）、⌘K 命令面板、列表键盘（↑↓/Enter/E/P/Delete）。
// 数据：useReducer(state.js) + api.js。视图（views/*.js）只读 state、通过 actions/api 触发变更：
//   - 视图自己调 api.* 做写操作，成功后 dispatch 低层事件（updateOk/removeOk/...）；
//   - props.actions 是绑定过 dispatch 的 action 构造器包；props.api 是裸 api。
//
// 只用 React.createElement（bundler 不转 JSX）；文案走 copy、令牌走 tokens。

const { createElement, useState, useEffect, useReducer, useRef, useMemo } = __req("react");
const { api } = __req("api.js");
const { initialState, reducer, actions: stateActions, RAIL, hasTabs, tabsFor, currentTab, buildListQuery, hashFromState, stateFromHash } = __req("state.js");
const { OverviewView } = __req("views/overview.js");
const { LibraryView } = __req("views/library.js");
const { SearchView } = __req("views/search.js");
const { MapView } = __req("views/map3d.js");
const { MaintainView } = __req("views/maintain.js");
const { SettingsView } = __req("views/settings.js");
const { MigrateView } = __req("views/migrate.js");
const { emitOpenMap, onOpenSearch } = __req("events.js");
const { copy } = __req("copy.js");
const { tokens, PALETTE, themeStyle, setActiveTheme } = __req("tokens.js");

// ---------- 样式 ----------
function buildCss() {
  const base = PALETTE.nebula
  const v = Object.entries({
    '--mn-bg': base.bg, '--mn-panel': base.panel, '--mn-panel-2': base.panel2,
    '--mn-line': base.line, '--mn-line-bright': base.lineBright,
    '--mn-text': base.text, '--mn-muted': base.muted,
    '--mn-cyan': base.cyan, '--mn-amber': base.amber, '--mn-violet': base.violet,
    '--mn-green': base.green, '--mn-red': base.red,
  }).map(([k, val]) => `${k}:${val}`).join(';')
  return [
    `.mn-root{position:fixed;inset:0;z-index:${tokens.zOverlay};display:flex;flex-direction:column;`,
    `background:var(--mn-bg,#05070D);color:var(--mn-text,#E6F1FF);`,
    `font:${tokens.fontBody}/1.85 system-ui,"Segoe UI",sans-serif;${v};outline:none}`,
    '.mn-root *{box-sizing:border-box}',
    '.mn-root button{font:inherit;color:inherit;background:none;border:none;cursor:pointer;padding:0}',
    '.mn-root :focus,.mn-root :focus-visible{outline:none!important}',
    '.mn-topbar{position:relative;display:flex;align-items:center;gap:12px;padding:10px 160px 10px 16px;border-bottom:1px solid var(--mn-line,#1B2A3D);min-height:52px}',
    '.mn-root .mn-close{display:inline-flex;align-items:center;gap:6px;padding:4px 12px;border-radius:999px;border:1px solid color-mix(in srgb,var(--mn-cyan,#6EE7FF) 40%,transparent);background:linear-gradient(120deg,color-mix(in srgb,var(--mn-cyan,#6EE7FF) 16%,transparent),color-mix(in srgb,var(--mn-violet,#B388FF) 22%,transparent));color:var(--mn-text,#E6F1FF);font-size:12px;line-height:1.5;white-space:nowrap;-webkit-app-region:no-drag;transition:border-color 120ms,box-shadow 120ms,background 120ms}',
    '.mn-root .mn-close:hover{border-color:var(--mn-cyan,#6EE7FF);background:linear-gradient(120deg,color-mix(in srgb,var(--mn-cyan,#6EE7FF) 26%,transparent),color-mix(in srgb,var(--mn-violet,#B388FF) 34%,transparent));box-shadow:0 0 14px color-mix(in srgb,var(--mn-cyan,#6EE7FF) 24%,transparent)}',
    '.mn-root .mn-close .x{color:var(--mn-cyan,#6EE7FF);font-size:14px;line-height:1}',
    '.mn-body{flex:1;display:flex;min-height:0}',
    '.mn-rail{width:220px;border-right:1px solid var(--mn-line,#1B2A3D);padding:10px 8px;display:flex;flex-direction:column;gap:4px;overflow-y:auto;flex-shrink:0}',
    '.mn-rail.collapsed{width:64px}',
    '.mn-rail-item{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:10px;color:var(--mn-muted,#8296AD);font-size:13px;text-align:left;width:100%}',
    '.mn-rail-item:hover{color:var(--mn-text,#E6F1FF)}',
    '.mn-rail-item.active{color:var(--mn-cyan,#6EE7FF);background:color-mix(in srgb,var(--mn-cyan,#6EE7FF) 12%,transparent)}',
    '.mn-rail-item .bar{width:3px;height:14px;border-radius:2px;background:transparent;flex-shrink:0}',
    '.mn-rail-item.active .bar{background:var(--mn-cyan,#6EE7FF)}',
    '.mn-content{flex:1;display:flex;flex-direction:column;min-width:0;overflow:hidden}',
    '.mn-subnav{display:flex;align-items:center;gap:4px;padding:8px 16px;border-bottom:1px solid var(--mn-line,#1B2A3D);flex-wrap:wrap}',
    '.mn-subnav .tab{padding:5px 10px;border-radius:8px;color:var(--mn-muted,#8296AD);font-size:12px}',
    '.mn-subnav .tab:hover{color:var(--mn-text,#E6F1FF)}',
    '.mn-subnav .tab.active{color:var(--mn-cyan,#6EE7FF);background:color-mix(in srgb,var(--mn-cyan,#6EE7FF) 12%,transparent)}',
    '.mn-view{flex:1;overflow:auto;padding:16px}',
    '.mn-pill{font-size:12px;padding:3px 9px;border-radius:999px;border:1px solid var(--mn-line-bright,#27405A);color:var(--mn-muted,#8296AD)}',
    '.mn-pill.warn{border-color:var(--mn-amber,#FFB86B);color:var(--mn-amber,#FFB86B)}',
    '.mn-breadcrumb{font-size:12px;color:var(--mn-muted,#8296AD)}',
    '.mn-breadcrumb b{color:var(--mn-text,#E6F1FF);font-weight:600}',
    '.mn-title{font-size:14px;font-weight:600;color:var(--mn-text,#E6F1FF)}',
    '.mn-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);display:flex;align-items:center;gap:12px;padding:10px 16px;border-radius:12px;background:var(--mn-panel-2,#0D1626);border:1px solid var(--mn-line-bright,#27405A);box-shadow:0 8px 30px rgba(0,0,0,.4);z-index:1001}',
    '.mn-toast button{color:var(--mn-cyan,#6EE7FF);font-size:13px}',
    '.mn-skeleton{height:14px;border-radius:7px;background:rgba(130,150,173,.15);animation:mn-pulse 1.2s ease-in-out infinite}',
    '@keyframes mn-pulse{0%,100%{opacity:.5}50%{opacity:1}}',
    '@media (prefers-reduced-motion:reduce){.mn-skeleton{animation:none}}',
  ].join('\n')
}

function useStyle(css) {
  useEffect(() => {
    const style = document.createElement('style')
    style.setAttribute('data-memory-nebula-style', 'shell')
    style.textContent = css
    document.head.appendChild(style)
    return () => { style.remove() }
  }, [css])
}

function useFocusTrap(rootRef) {
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const focusables = () => Array.from(root.querySelectorAll(
      'button:not([disabled]),input:not([disabled]),textarea,select,[tabindex]:not([tabindex="-1"])',
    )).filter(el => !el.hasAttribute('disabled'))
    const onKey = (e) => {
      if (e.key !== 'Tab') return
      const els = focusables()
      if (!els.length) return
      const first = els[0]
      const last = els[els.length - 1]
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey, true)
    const first = focusables()[0]
    if (first) first.focus()
    return () => document.removeEventListener('keydown', onKey, true)
  }, [])
}

const isTypingTarget = el => {
  const tag = el && el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (el && el.isContentEditable)
}

// ---------- 内部小组件 ----------
function Breadcrumb(props) {
  const { rail, tab, title } = props
  const parts = [copy.brand, copy.rail[rail] ?? rail]
  if (tab && hasTabs(rail)) parts.push(copy.tab[tab] ?? tab)
  if (title) parts.push(title)
  return createElement('div', { className: 'mn-breadcrumb' },
    parts.map((p, i) => createElement('span', { key: i },
      i > 0 ? createElement('b', null, ' / ') : null,
      i === parts.length - 1 ? createElement('b', null, p) : p,
    )),
  )
}

function IndexPill(props) {
  const { indexStatus } = props
  if (!indexStatus) return null
  const degraded = indexStatus.phase === 'degraded' || indexStatus.phase === 'error'
  const label = degraded ? copy.state.degraded : `${indexStatus.indexed ?? '?'}/${indexStatus.count ?? '?'}`
  return createElement('span', { className: 'mn-pill' + (degraded ? ' warn' : '') }, label)
}

function Topbar(props) {
  const { rail, tab, title, indexStatus, onClose } = props
  return createElement('div', { className: 'mn-topbar' },
    createElement('span', { className: 'mn-title' }, copy.brand),
    createElement(Breadcrumb, { rail, tab, title }),
    createElement('span', { style: { flex: 1 } }),
    createElement(IndexPill, { indexStatus }),
    createElement('button', {
      type: 'button', className: 'mn-close', onClick: onClose, title: '关闭', 'aria-label': '关闭',
    },
      createElement('span', null, '关闭'),
      createElement('span', { className: 'x', 'aria-hidden': 'true' }, '×'),
    ),
  )
}

function Rail(props) {
  const { rail, collapsed, onNavigate, onToggle } = props
  return createElement('div', { className: 'mn-rail' + (collapsed ? ' collapsed' : '') },
    createElement('button', {
      type: 'button', onClick: onToggle, title: collapsed ? '展开' : '折叠',
      style: { color: 'var(--mn-muted,#8296AD)', textAlign: 'left', padding: '4px 10px', fontSize: '13px' },
    }, collapsed ? '»' : '«'),
    RAIL.map(r => createElement('button', {
      key: r, type: 'button',
      className: 'mn-rail-item' + (r === rail ? ' active' : ''),
      onClick: () => onNavigate(r),
      'aria-current': r === rail ? 'page' : undefined,
    },
      createElement('span', { className: 'bar' }),
      collapsed ? null : createElement('span', null, copy.rail[r] ?? r),
    )),
  )
}

function Subnav(props) {
  const { rail, tab, onSetTab } = props
  if (!hasTabs(rail)) return null
  const tabs = tabsFor(rail)
  return createElement('div', { className: 'mn-subnav' },
    tabs.map(t => createElement('button', {
      key: t, type: 'button', className: 'mn-subnav tab' + (t === tab ? ' active' : ''),
      onClick: () => onSetTab(t),
    }, copy.tab[t] ?? t)),
  )
}

function Placeholder(props) {
  const { rail } = props
  return createElement('div', { className: 'mn-view' },
    createElement('div', { style: { color: 'var(--mn-muted,#8296AD)', textAlign: 'center', paddingTop: 80 } },
      copy.placeholder[rail] ?? '建设中'),
  )
}

function Toast(props) {
  const { toast, onUndo, onDismiss } = props
  if (!toast) return null
  const message = toast.message ?? ''
  const undo = toast.undoId
  return createElement('div', { className: 'mn-toast', role: 'status' },
    createElement('span', null, message),
    undo ? createElement('button', { type: 'button', onClick: onUndo }, copy.toast.undo) : null,
    createElement('button', { type: 'button', onClick: onDismiss, 'aria-label': '关闭提示' }, '×'),
  )
}

function CommandPalette(props) {
  const { open, onClose, onOpenItem, onJump } = props
  const [q, setQ] = useState('')
  const [results, setResults] = useState(null)
  const inputRef = useRef(null)

  useEffect(() => {
    if (!open) return
    setQ('')
    setResults(null)
    const t = setTimeout(() => inputRef.current && inputRef.current.focus(), 0)
    return () => clearTimeout(t)
  }, [open])

  useEffect(() => {
    if (!open) return
    const query = q.trim()
    if (!query) { setResults(null); return }
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const data = await api.search(query, { limit: 8 })
        if (!cancelled) setResults(data.items ?? [])
      } catch {
        if (!cancelled) setResults([])
      }
    }, 250)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [q, open])

  if (!open) return null
  const jumps = RAIL.map(r => ({ key: r, label: copy.rail[r] ?? r }))

  return createElement('div', {
    style: {
      position: 'fixed', inset: 0, zIndex: 1002, background: 'rgba(5,7,13,.6)',
      display: 'flex', alignItems: 'flex-start', justifyContent: 'center', paddingTop: '12vh',
    },
    onClick: onClose,
  },
    createElement('div', {
      style: {
        width: 'min(560px,90vw)', background: 'var(--mn-panel-2,#0D1626)',
        border: '1px solid var(--mn-line-bright,#27405A)', borderRadius: 14,
        boxShadow: '0 16px 60px rgba(0,0,0,.5)', overflow: 'hidden',
      },
      onClick: e => e.stopPropagation(),
    },
      createElement('input', {
        ref: inputRef, value: q, onChange: e => setQ(e.target.value),
        placeholder: copy.cmd.searchMemory, 'aria-label': copy.cmd.searchMemory,
        style: {
          width: '100%', padding: '12px 16px', background: 'transparent', border: 'none',
          color: 'var(--mn-text,#E6F1FF)', fontSize: '15px', outline: 'none',
        },
      }),
      createElement('div', { style: { borderTop: '1px solid var(--mn-line,#1B2A3D)', maxHeight: 360, overflow: 'auto' } },
        q.trim()
          ? (results === null
            ? createElement('div', { style: { padding: 12, color: 'var(--mn-muted,#8296AD)' } }, copy.state.loading)
            : (results.length === 0
              ? createElement('div', { style: { padding: 12, color: 'var(--mn-muted,#8296AD)' } }, copy.state.listEmpty)
              : results.map(item => createElement('button', {
                key: item.id, type: 'button', onClick: () => { onOpenItem(item.id); onClose() },
                style: { display: 'block', width: '100%', textAlign: 'left', padding: '10px 16px', color: 'var(--mn-text,#E6F1FF)', borderBottom: '1px solid var(--mn-line,#1B2A3D)' },
              }, createElement('span', { style: { color: 'var(--mn-muted,#8296AD)', fontSize: 12 } }, `[${item.kind}] `), item.title))))
          : createElement('div', { style: { padding: 8 } },
            jumps.map(j => createElement('button', {
              key: j.key, type: 'button', onClick: () => { onJump(j.key); onClose() },
              style: { display: 'block', width: '100%', textAlign: 'left', padding: '8px 12px', borderRadius: 8, color: 'var(--mn-text,#E6F1FF)', fontSize: 13 },
            }, copy.cmd.goto + ' · ' + j.label)),
          ),
      ),
    ),
  )
}

// ---------- M6 降级横幅 ----------
function DegradeBanner(props) {
  const { items, onDismiss, onAction } = props
  if (!items || !items.length) return null
  return createElement('div', {
    style: {
      display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
      padding: '7px 16px', borderBottom: '1px solid var(--mn-line,#1B2A3D)',
      background: 'rgba(255,184,107,.08)', fontSize: 13,
    },
  },
    createElement('span', { style: { fontWeight: 600, color: 'var(--mn-amber,#FFB86B)' } }, copy.degrade.banner),
    items.map(it => createElement('span', { key: it.id, style: { color: 'var(--mn-text,#E6F1FF)' } }, it.message)),
    items.map(it => createElement('button', {
      key: 'a-' + it.id, type: 'button',
      onClick: () => onAction(it.action),
      style: { color: 'var(--mn-cyan,#6EE7FF)', fontSize: 13 },
    }, it.action?.label ?? copy.degrade.fix)),
    createElement('button', {
      type: 'button', onClick: onDismiss,
      style: { marginLeft: 'auto', color: 'var(--mn-muted,#8296AD)', fontSize: 13 },
    }, copy.degrade.dismiss),
  )
}

// ---------- App ----------
function App(props) {
  const { onClose, triggerRef } = props
  const [state, dispatch] = useReducer(reducer, undefined, initialState)
  const [collapsed, setCollapsed] = useState(false)
  const [theme, setTheme] = useState('nebula')
  const [listReload, setListReload] = useState(0)
  const [overviewReload, setOverviewReload] = useState(0)
  const [searchKick, setSearchKick] = useState(0)
  const [dedupeKick, setDedupeKick] = useState(0)
  const [mapFocus, setMapFocus] = useState(null)
  const [degradeItems, setDegradeItems] = useState([])
  const [degradeDismissed, setDegradeDismissed] = useState(false)
  const [migrateOpen, setMigrateOpen] = useState(false)
  const rootRef = useRef(null)
  const searchPrevRef = useRef(null)
  const searchKickRef = useRef(0)
  const css = useMemo(buildCss, [])
  useStyle(css)
  useFocusTrap(rootRef)

  const rail = state.rail
  const tab = currentTab(state)

  // 深链接恢复（打开时；M5a 检索参数随 hash 恢复）
  useEffect(() => {
    const fromHash = stateFromHash(location.hash || '')
    if (fromHash.rail && RAIL.includes(fromHash.rail)) {
      dispatch(stateActions.navigate(fromHash.rail, fromHash.tab, fromHash.id, fromHash.search ?? null))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 深链接同步（状态变化 → hash；M5a 检索台的查询/模式/过滤也写入）
  useEffect(() => {
    if (history && history.replaceState) history.replaceState(null, '', hashFromState(state))
  }, [state.rail, state.tabs, state.selection, state.search?.q, state.search?.mode, state.search?.kind, state.search?.includeArchived, state.search?.limit])

  // M6：全局索引状态 + 降级横幅（挂载拉一次 + 每 5s 轮询；索引胶囊常显）
  useEffect(() => {
    let alive = true
    const load = () => {
      api.indexStatus().then(d => { if (alive) dispatch(stateActions.indexStatusOk(d)) }).catch(() => {})
      api.degrade().then(d => { if (alive) setDegradeItems(d.items ?? []) }).catch(() => {})
    }
    load()
    const t = setInterval(load, 5000)
    return () => { alive = false; clearInterval(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // M6：首次打开迁移向导（未迁移时自动弹出）
  useEffect(() => {
    api.migrateStatus().then(s => { if (s && s.status === 'not-migrated') setMigrateOpen(true) }).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 主题同步给 canvas / WebGL（它们取不到 CSS 变量，只能读具体色值）。
  useEffect(() => { setActiveTheme(theme) }, [theme])

  // 外观主题：挂载时读一次公开配置，保存设置后由 mn-config-saved 事件即时换色。
  useEffect(() => {
    let alive = true
    api.configLoad().then(cfg => { if (alive && cfg && cfg.ui && cfg.ui.theme) setTheme(cfg.ui.theme) }).catch(() => {})
    const onSaved = (event) => {
      const next = event && event.detail && event.detail.ui ? event.detail.ui.theme : null
      if (next) setTheme(next)
    }
    window.addEventListener('mn-config-saved', onSaved)
    return () => { alive = false; window.removeEventListener('mn-config-saved', onSaved) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 绑定 actions：全部 action 构造器包 dispatch；listStart/overviewStart 额外触发重取。
  const bound = useMemo(() => {
    const b = {}
    for (const key of Object.keys(stateActions)) {
      b[key] = (...a) => dispatch(stateActions[key](...a))
    }
    b.listStart = () => { dispatch(stateActions.listStart()); setListReload(r => r + 1) }
    b.overviewStart = () => { dispatch(stateActions.overviewStart()); setOverviewReload(r => r + 1) }
    return b
  }, [])

  // Esc 分层 + ⌘K + 列表键盘
  useEffect(() => {
    const moveSelection = (dir) => {
      // M5a：检索台语义搜索 tab 的结果列表同样支持 ↑↓ 移动
      const items = rail === 'search' ? (state.search?.items ?? []) : (state.list.items ?? [])
      if (!items.length) return
      const idx = items.findIndex(it => it && it.id === state.selection)
      let next
      if (dir === 'down') next = items[Math.min(items.length - 1, (idx < 0 ? 0 : idx) + 1)]
      else next = items[Math.max(0, (idx <= 0 ? 0 : idx) - 1)]
      if (next && next.id) bound.select(next.id)
    }
    const clickAction = (action) => {
      const btn = document.querySelector(`[data-mn-action="${action}"]`)
      if (btn) btn.click()
    }
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (state.paletteOpen) bound.paletteClose()
        else if (state.selection) bound.select(null)
        else onClose()
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (state.paletteOpen) bound.paletteClose()
        else bound.paletteOpen()
        return
      }
      const inLibrary = rail === 'library'
      const inSearchList = rail === 'search' && tab === 'semantic'
      if ((!inLibrary && !inSearchList) || isTypingTarget(e.target)) return
      if (e.key === 'ArrowDown') { e.preventDefault(); moveSelection('down') }
      else if (e.key === 'ArrowUp') { e.preventDefault(); moveSelection('up') }
      else if (e.key === 'Enter' && state.selection) { /* 已选中即已打开详情 */ }
      else if (!inSearchList && (e.key === 'e' || e.key === 'E')) { e.preventDefault(); clickAction('edit') }
      else if (!inSearchList && (e.key === 'p' || e.key === 'P')) { e.preventDefault(); clickAction('pin') }
      else if (!inSearchList && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); clickAction('delete') }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [state.paletteOpen, state.selection, rail, tab, bound, onClose, state.list.items, state.search?.items])

  // 关闭归还焦点
  useEffect(() => () => {
    if (triggerRef && triggerRef.current && typeof triggerRef.current.focus === 'function') {
      triggerRef.current.focus()
    }
  }, [triggerRef])

  // 总览数据
  useEffect(() => {
    if (rail !== 'overview') return
    let cancelled = false
    dispatch(stateActions.overviewStart())
    api.overview().then(d => { if (!cancelled) dispatch(stateActions.overviewOk(d)) })
      .catch(err => { if (!cancelled) dispatch(stateActions.overviewFail(err)) })
    api.indexStatus().then(d => { if (!cancelled) dispatch(stateActions.indexStatusOk(d)) })
      .catch(() => {})
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rail, overviewReload])

  // 列表数据
  useEffect(() => {
    if (rail !== 'library') return
    let cancelled = false
    dispatch(stateActions.listStart())
    api.list(buildListQuery(state)).then(d => { if (!cancelled) dispatch(stateActions.listOk(d.items, d.total)) })
      .catch(err => { if (!cancelled) dispatch(stateActions.listFail(err)) })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rail, tab, state.list.q, state.list.sort, state.list.offset, state.list.kind, state.list.mood, state.list.archived, state.list.nonce, listReload])

  // 详情 + 相似记忆
  useEffect(() => {
    if (!state.selection) return
    let cancelled = false
    api.item(state.selection).then(d => { if (!cancelled) dispatch(stateActions.detailOk(d)) })
      .catch(err => { if (!cancelled) dispatch(stateActions.detailFail(err)) })
    api.related(state.selection, { limit: 6 }).then(d => { if (!cancelled) dispatch(stateActions.relatedOk(d.items)) })
      .catch(() => {})
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.selection])

  // M5a：检索台数据（q 输入 250ms 防抖；模式/过滤/回车立即重查；后发覆盖先发）
  useEffect(() => {
    if (rail !== 'search' || tab !== 'semantic') return
    const s = state.search ?? {}
    const q = String(s.q ?? '').trim()
    if (!q) {
      searchPrevRef.current = null
      if (s.status !== 'idle' || (s.items ?? []).length) dispatch(stateActions.searchReset())
      return
    }
    const prev = searchPrevRef.current
    const kicked = searchKick > searchKickRef.current
    if (kicked) searchKickRef.current = searchKick
    let delay = 250
    if (!prev || kicked) delay = 0
    else if (['mode', 'kind', 'includeArchived', 'limit'].some(k => prev[k] !== s[k])) delay = 0
    searchPrevRef.current = { mode: s.mode, kind: s.kind, includeArchived: s.includeArchived, limit: s.limit }
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      dispatch(stateActions.searchStart())
      try {
        const data = await api.search(q, {
          mode: s.mode,
          limit: s.limit,
          kind: s.kind || undefined,
          includeArchived: s.includeArchived,
          signal: controller.signal,
        })
        dispatch(stateActions.searchOk(data))
      } catch (error) {
        if (error?.name === 'AbortError') return
        dispatch(stateActions.searchFail(error))
      }
    }, delay)
    return () => { clearTimeout(timer); controller.abort() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rail, tab, state.search?.q, state.search?.mode, state.search?.kind, state.search?.includeArchived, state.search?.limit, searchKick])

  // M5a：去重建议（进入子页 / 合并后刷新时取预览；预览不写库）
  useEffect(() => {
    if (rail !== 'search' || tab !== 'dedupe') return
    let cancelled = false
    const controller = new AbortController()
    dispatch(stateActions.dedupeStart())
    api.dedupePreview({ threshold: 0.92, signal: controller.signal })
      .then(d => { if (!cancelled) dispatch(stateActions.dedupeOk(d.pairs ?? [], d.degraded)) })
      .catch(err => { if (!cancelled && err?.name !== 'AbortError') dispatch(stateActions.dedupeFail(err)) })
    return () => { cancelled = true; controller.abort() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rail, tab, dedupeKick])

  // M5a：星图 → 检索台（nebula:open-search：填入 query、选中 id；失败只提示不崩）
  useEffect(() => {
    return onOpenSearch(detail => {
      const query = typeof detail?.query === 'string' ? detail.query : ''
      const id = typeof detail?.id === 'string' && detail.id ? detail.id : null
      dispatch(stateActions.navigate('search', 'semantic', id, query ? { q: query } : null))
    })
  }, [])

  // 删除撤销计时（toast 带 undoId 时 8 秒自动消失）
  useEffect(() => {
    if (!state.toast || !state.toast.undoId) return
    const t = setTimeout(() => dispatch(stateActions.dismissToast()), 8000)
    return () => clearTimeout(t)
  }, [state.toast])

  const undoDelete = () => {
    const id = state.toast && state.toast.undoId
    if (!id) return
    api.restore(id).then(() => {
      bound.dismissToast()
      bound.listStart()
    }).catch(() => { bound.dismissToast() })
  }

  const onDegradeAction = (action) => {
    const type = action?.type
    if (type === 'download-model' || type === 'retry-model') { api.modelDownload().catch(() => {}) }
    else if (type === 'rebuild-index') { api.indexRebuild().catch(() => {}) }
    else if (type === 'restart-worker') { /* 无宿主重启入口，仅提示 */ }
    setDegradeDismissed(true) // 修复动作后隐藏，下次轮询未恢复会再次出现
  }

  const onRetry = () => { if (rail === 'library') bound.listStart(); else bound.overviewStart() }
  const viewProps = {
    state,
    actions: bound,
    api,
    onRetry,
    onRefresh: onRetry,
    // 调用方既可能传 id 也可能传 item（记忆库/总览传对象，检索台传 id）。
    // 已在记忆库时只选详情：navigate 会清空列表且同 rail 不重取，真实点击会卡在 0/0。
    onOpen: target => {
      const id = typeof target === 'string' ? target : (target && target.id)
      if (!id) return
      if (rail === 'library') bound.select(id)
      else bound.navigate('library', null, id)
    },
    onSelect: id => bound.select(id),
    onMigrate: () => setMigrateOpen(true),
    onEmptyAction: () => bound.navigate('maintain'),
    // M5a：检索台回调
    onSubmitSearch: () => setSearchKick(k => k + 1),
    onRefreshDedupe: () => setDedupeKick(k => k + 1),
    onLocate: id => {
      // 契约事件先发（M5b 监听 window），再切到星图一级；focusId 暂存给 MapView 挂载时聚焦
      setMapFocus(id)
      emitOpenMap(id)
      bound.navigate('map')
    },
    // M5b：星图视图 props（focusId 由 shell 暂存，MapView 挂载时聚焦并回调清除）
    focusId: mapFocus,
    onFocusHandled: () => setMapFocus(null),
  }

  let view = null
  if (rail === 'overview') view = createElement(OverviewView, viewProps)
  else if (rail === 'library') view = createElement(LibraryView, viewProps)
  else if (rail === 'search') view = createElement(SearchView, viewProps)
  else if (rail === 'map') view = createElement(MapView, viewProps)
  else if (rail === 'maintain') view = createElement(MaintainView, viewProps)
  else if (rail === 'settings') view = createElement(SettingsView, viewProps)
  else view = createElement(Placeholder, { rail })

  const detailTitle = state.detail && (state.detail.title || (state.detail.text || '').slice(0, 20))

  return createElement('div', {
    ref: rootRef, className: 'mn-root', role: 'dialog', 'aria-modal': 'true',
    'aria-label': copy.brand, tabIndex: -1, style: themeStyle(theme),
  },
    createElement(Topbar, { rail, tab, title: detailTitle, indexStatus: state.indexStatus, onClose }),
    createElement(DegradeBanner, {
      items: degradeDismissed ? [] : degradeItems,
      onDismiss: () => setDegradeDismissed(true),
      onAction: onDegradeAction,
    }),
    createElement('div', { className: 'mn-body' },
      createElement(Rail, { rail, collapsed, onNavigate: bound.navigate, onToggle: () => setCollapsed(c => !c) }),
      createElement('div', { className: 'mn-content' },
        createElement(Subnav, { rail, tab, onSetTab: bound.setTab }),
        view,
      ),
    ),
    createElement(CommandPalette, {
      open: state.paletteOpen, onClose: bound.paletteClose,
      onOpenItem: id => bound.navigate('library', null, id),
      onJump: r => bound.navigate(r),
    }),
    createElement(Toast, { toast: state.toast, onUndo: undoDelete, onDismiss: bound.dismissToast }),
    migrateOpen ? createElement(MigrateView, {
      api,
      onClose: () => setMigrateOpen(false),
      onDone: () => {
        setMigrateOpen(false)
        // 迁移/建索引完成后刷新总览与列表计数，避免浮层停在「0 条 / 未迁移」
        setOverviewReload(r => r + 1)
        setListReload(r => r + 1)
      },
    }) : null,
  )
}

exports.App = App;
return module.exports; };
__m["api.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
/**
 * client/src/api.js — 星忆 · Memory Nebula 客户端 HTTP 封装（M4）
 *
 * 合同：docs/interfaces/M4-接口合同.md §5.3
 * - 基路径 `/memory-nebula/api`；后端统一返回 `{ ok, data }` 或 `{ ok:false, error }`。
 * - 所有方法返回 `data`；非 2xx 或 `ok !== true` 时 `throw new Error(error ?? 'HTTP ' + status)`。
 * - 写请求带 `content-type: application/json`；所有 GET 支持传入 `AbortSignal`。
 * - 只用浏览器全局 `fetch`，不 import 任何包（node 侧只做 `--check` 语法自检）。
 *
 * 错误对象附加字段（非合同要求，仅便于 UI 判断）：
 * - `err.status`：HTTP 状态码（网络错误时为 0）
 * - `err.code`：后端 `error` 字段（如 'not-found' / 'gone' / 'invalid' / 'internal'）
 */

/** 后端 API 基路径（唯一出口）。 */
const API_BASE = '/memory-nebula/api'

/** 写请求头（GET 不带，避免无谓的预检）。 */
const JSON_HEADERS = Object.freeze({ 'content-type': 'application/json' })

/**
 * 把对象编成 query string。
 * - `undefined` / `null` / `''` / `false` 跳过（false 即后端默认值）
 * - `true` → '1'（routes.js 的布尔解析同时接受 '1' 与 'true'）
 * - 数字 0 保留
 *
 * @param {Record<string, unknown>} [params]
 * @returns {string} 以 '?' 开头，或空串
 */
function qs(params = {}) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '' || value === false) continue
    search.set(key, value === true ? '1' : String(value))
  }
  const text = search.toString()
  return text ? '?' + text : ''
}

/**
 * 统一请求：解析 `{ ok, data }` 信封，失败抛 `Error`。
 *
 * @param {string} path 相对 API_BASE 的路径（以 '/' 开头）
 * @param {{ method?: string, body?: unknown, signal?: AbortSignal }} [opts]
 * @returns {Promise<any>} 信封中的 `data`
 */
async function request(path, opts = {}) {
  const { method = 'GET', body, signal } = opts
  /** @type {RequestInit} */
  const init = { method, signal }
  if (body !== undefined) {
    init.headers = JSON_HEADERS
    init.body = JSON.stringify(body)
  }

  const response = await fetch(API_BASE + path, init)

  let payload = null
  const text = await response.text()
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }

  if (!response.ok || !payload || payload.ok !== true) {
    const message = payload && typeof payload.error === 'string' && payload.error
      ? payload.error
      : 'HTTP ' + response.status
    const error = new Error(message)
    error.status = response.status
    if (payload && typeof payload.error === 'string') error.code = payload.error
    if (payload && typeof payload.code === 'string') error.code = payload.code
    throw error
  }

  return payload.data
}

/** 只保留给定 key 中确实存在的字段（undefined 不传）。 */
function pick(source, keys) {
  const out = {}
  if (!source || typeof source !== 'object') return out
  for (const key of keys) {
    if (source[key] !== undefined) out[key] = source[key]
  }
  return out
}

const LIST_PARAM_KEYS = ['q', 'kind', 'mood', 'sort', 'limit', 'offset', 'archived', 'pinned']
const SEARCH_BODY_KEYS = ['mode', 'limit', 'kind', 'includeArchived', 'minScore']

const api = {
  /**
   * 总览统计（M4-A4）。
   *
   * @param {AbortSignal} [signal]
   * @returns {Promise<object>} §2.3：{ total, archived, todayNew, dueReview, kinds, recent, fading, indexStatus, migration }
   */
  overview(signal) {
    return request('/overview', { signal })
  },

  /**
   * 记忆库列表。
   *
   * @param {{ q?: string, kind?: string|null, sort?: string, limit?: number, offset?: number, archived?: boolean, pinned?: boolean }} [query]
   * @param {AbortSignal} [signal]
   * @returns {Promise<{ items: object[], total: number, limit: number, offset: number }>}
   */
  list(query = {}, signal) {
    return request('/list' + qs(pick(query, LIST_PARAM_KEYS)), { signal })
  },

  /**
   * 单条记忆（详情）。
   *
   * @param {string} id
   * @param {AbortSignal} [signal]
   * @returns {Promise<object>} item
   */
  item(id, signal) {
    return request('/item/' + encodeURIComponent(id), { signal })
  },

  /**
   * 更新记忆（PUT /item/:id）。
   *
   * @param {string} id
   * @param {{ text?: string, kind?: string, heat?: number, who?: string, pinned?: boolean, weight?: number }} patch
   * @returns {Promise<object>} 更新后的完整 item
   */
  update(id, patch) {
    return request('/item/' + encodeURIComponent(id), { method: 'PUT', body: patch })
  },

  /**
   * 软删除（DELETE /item/:id，服务端 30s 墓碑）。
   *
   * @param {string} id
   * @returns {Promise<{ tombstoneId: string }>}
   */
  remove(id) {
    return request('/item/' + encodeURIComponent(id), { method: 'DELETE' })
  },

  /**
   * 撤销删除（POST /trash/:id/restore）。
   *
   * @param {string} id
   * @returns {Promise<object>} 恢复后的完整 item
   */
  restore(id) {
    return request('/trash/' + encodeURIComponent(id) + '/restore', { method: 'POST' })
  },

  /**
   * 批量归档 / 恢复（POST /archive）。
   *
   * @param {string[]} ids
   * @param {'archive'|'restore'} direction
   * @returns {Promise<{ archived: number, restored: number }>}
   */
  archive(ids, direction) {
    return request('/archive', { method: 'POST', body: { ids, direction } })
  },

  /**
   * 批量复习（POST /review）。
   *
   * @param {string[]} ids
   * @returns {Promise<{ reviewed: number }>}
   */
  review(ids) {
    return request('/review', { method: 'POST', body: { ids } })
  },

  /**
   * 命令面板搜索（POST /search，复用 M3）。
   * `opts.signal` 只用于取消请求，不进入请求体。
   *
   * @param {string} q
   * @param {{ mode?: string, limit?: number, kind?: string, includeArchived?: boolean, minScore?: number, signal?: AbortSignal }} [opts]
   * @returns {Promise<{ items: object[], tookMs: number, mode: string, degraded: boolean }>}
   */
  search(q, opts = {}) {
    const { signal, ...rest } = opts || {}
    const body = { q, ...pick(rest, SEARCH_BODY_KEYS) }
    return request('/search', { method: 'POST', body, signal })
  },

  /**
   * 相似记忆（POST /related，复用 M3）。
   *
   * @param {string} id
   * @param {{ limit?: number, signal?: AbortSignal }} [opts]
   * @returns {Promise<{ items: object[], tookMs: number, degraded: boolean }>}
   */
  related(id, opts = {}) {
    const { signal, ...rest } = opts || {}
    const body = { id, ...pick(rest, ['limit']) }
    return request('/related', { method: 'POST', body, signal })
  },

  /**
   * 索引状态（GET /index/status → getStatus()）。
   *
   * @param {AbortSignal} [signal]
   * @returns {Promise<object>} { phase, indexed, count, lag, ... }
   */
  indexStatus(signal) {
    return request('/index/status', { signal })
  },

  /**
   * 去重候选对预览（GET /dedupe/preview，M5a；只读，不写库）。
   *
   * @param {{ threshold?: number, signal?: AbortSignal }} [opts]
   * @returns {Promise<{ pairs: object[], threshold: number, count: number, degraded: boolean }>}
   */
  dedupePreview(opts = {}) {
    const { signal, threshold } = opts || {}
    return request('/dedupe/preview' + qs({ threshold }), { signal })
  },

  /**
   * 合并一组候选对（POST /dedupe/merge，M5a；服务端先备份再原子写）。
   *
   * @param {string[]} ids 恰好两个 id：[保留 id, 删除 id]
   * @returns {Promise<{ keptId: string, removedIds: string[], removedCount: number, backup?: string }>}
   */
  dedupeMerge(ids) {
    return request('/dedupe/merge', { method: 'POST', body: { ids } })
  },

  /**
   * 记住「跳过」的去重候选对（POST /dedupe/dismiss；之后预览不再返回它）。
   *
   * @param {string[]} ids 恰好两个记忆 id
   * @returns {Promise<{ key: string }>}
   */
  dedupeDismiss(ids) {
    return request('/dedupe/dismiss', { method: 'POST', body: { ids } })
  },

  /**
   * 3D 星图布局（GET /map，M5b）。
   *
   * @param {{ view?: 'all'|'cluster'|'time', cluster?: number, from?: number, to?: number }} [opts]
   * @param {AbortSignal} [signal]
   * @returns {Promise<object>} { layoutVersion, model, count, radius, config, nodes, clusters, edges, degraded? }
   */
  map(opts = {}, signal) {
    return request('/map' + qs(pick(opts, ['view', 'cluster', 'from', 'to'])), { signal })
  },

  /**
   * 主题簇列表（GET /clusters，M5b）。
   *
   * @param {AbortSignal} [signal]
   * @returns {Promise<{ clusters: object[], degraded?: boolean }>}
   */
  clusters(signal) {
    return request('/clusters', { signal })
  },

  /**
   * 导出离线星图（POST /export-map，M5b）。
   *
   * @param {{ view?: string, cluster?: number, from?: number, to?: number }} [opts]
   * @returns {Promise<{ path: string, bytes: number, count: number }>}
   */
  exportMap(opts = {}) {
    return request('/export-map', { method: 'POST', body: pick(opts, ['view', 'cluster', 'from', 'to']) })
  },

  // ---------- M6：配置 / 迁移 / 维护 / 健康 / 降级 ----------

  /**
   * 公开配置（GET /config）。
   *
   * @param {AbortSignal} [signal]
   * @returns {Promise<object>} 公开配置
   */
  configLoad(signal) {
    return request('/config', { signal })
  },

  /**
   * 保存配置（PUT /config，服务端白名单校验，未知字段整次 400）。
   *
   * @param {object} save 嵌套部分配置对象
   * @returns {Promise<{ config: object, backup?: string }>}
   */
  configSave(save) {
    return request('/config', { method: 'PUT', body: save })
  },

  /**
   * 迁移预览（POST /migrate/preview，只读不写）。
   *
   * @returns {Promise<object>} plan（sourceExists/transactionPending/sourceCount/…）
   */
  migratePreview() {
    return request('/migrate/preview', { method: 'POST' })
  },

  /**
   * 执行迁移（POST /migrate/commit）。
   *
   * @param {'cancel'|'overwrite'|'merge'} mode 目标已存在时的行为
   * @returns {Promise<{ status: string, count: number, backup?: string }>}
   */
  migrateCommit(mode) {
    return request('/migrate/commit', { method: 'POST', body: { mode } })
  },

  /**
   * 迁移状态（GET /migrate/status）。
   *
   * @param {AbortSignal} [signal]
   * @returns {Promise<object>} migration 状态（或 { status:'not-migrated' }）
   */
  migrateStatus(signal) {
    return request('/migrate/status', { signal })
  },

  /**
   * 回退步骤（POST /migrate/rollback-guide）。
   *
   * @returns {Promise<{ steps: string[] }>}
   */
  migrateRollbackGuide() {
    return request('/migrate/rollback-guide', { method: 'POST' })
  },

  /**
   * 导入预览（POST /import/preview，不写盘）。
   *
   * @param {{ source: 'json'|'markdown'|'text', text: string }} body
   * @returns {Promise<{ source: string, count: number, kinds: object, duplicates: object[], estimatedNew: number, errors: object[] }>}
   */
  importPreview(body) {
    return request('/import/preview', { method: 'POST', body })
  },

  /**
   * 导入提交（POST /import/commit，备份后写入）。
   *
   * @param {{ source: 'json'|'markdown'|'text', text: string }} body
   * @returns {Promise<{ added: number, skipped: number, duplicateIds: string[], backup?: string, report: string }>}
   */
  importCommit(body) {
    return request('/import/commit', { method: 'POST', body })
  },

  /**
   * 备份列表（GET /backup/list，最近 5 份）。
   *
   * @param {AbortSignal} [signal]
   * @returns {Promise<{ backups: { name: string, ts: number, bytes: number }[] }>}
   */
  backupList(signal) {
    return request('/backup/list', { signal })
  },

  /**
   * 手动备份（POST /backup/create）。
   *
   * @returns {Promise<{ name: string, ts: number, bytes: number }>}
   */
  backupCreate() {
    return request('/backup/create', { method: 'POST' })
  },

  /**
   * 恢复备份（POST /backup/restore，恢复前自动备份当前库）。
   *
   * @param {string} name 备份文件名
   * @returns {Promise<{ restored: true, backup: string }>}
   */
  backupRestore(name) {
    return request('/backup/restore', { method: 'POST', body: { name } })
  },

  /**
   * 健康检查（GET /health）。
   *
   * @param {AbortSignal} [signal]
   * @returns {Promise<{ checks: object[], degraded: boolean }>}
   */
  health(signal) {
    return request('/health', { signal })
  },

  /**
   * 单项修复（POST /health/fix）。
   *
   * @param {string} id 检查项 id
   * @returns {Promise<{ fixed: boolean, detail: string }>}
   */
  healthFix(id) {
    return request('/health/fix', { method: 'POST', body: { id } })
  },

  /**
   * 模型状态（GET /model/status）。
   *
   * @param {AbortSignal} [signal]
   * @returns {Promise<{ model: string, dim: number, ready: boolean, downloading: boolean, progress: object|null, error: object|null, files: object, mirrors: string[] }>}
   */
  modelStatus(signal) {
    return request('/model/status', { signal })
  },

  /**
   * 模型下载/校验（POST /model/download）。
   *
   * @param {{ mirror?: string }} [opts] 可选镜像偏好（不传沿用已保存的）
   * @returns {Promise<{ accepted: boolean, phase?: string, reason?: string }>}
   */
  modelDownload(opts = {}) {
    const body = opts && typeof opts.mirror === 'string' && opts.mirror ? { mirror: opts.mirror } : {}
    return request('/model/download', { method: 'POST', body })
  },

  /**
   * 打开模型目录（POST /model/open-dir）。
   *
   * @returns {Promise<{ opened: true }>}
   */
  modelOpenDir() {
    return request('/model/open-dir', { method: 'POST', body: {} })
  },

  /**
   * 切换下载镜像并持久化（POST /model/mirror）。
   *
   * @param {string} mirror 'auto' | 'hf-mirror' | 'huggingface' | 'modelscope'
   * @returns {Promise<{ mirror: string }>}
   */
  modelSetMirror(mirror) {
    return request('/model/mirror', { method: 'POST', body: { mirror } })
  },

  /**
   * 降级状态（GET /degrade）。
   *
   * @param {AbortSignal} [signal]
   * @returns {Promise<{ items: { id: string, message: string, action: { type: string, label: string } }[] }>}
   */
  degrade(signal) {
    return request('/degrade', { signal })
  },

  /**
   * 索引重建（POST /index/rebuild）。
   *
   * @returns {Promise<object>} { accepted: boolean, ... }
   */
  indexRebuild() {
    return request('/index/rebuild', { method: 'POST' })
  },

  /**
   * 索引补洞（POST /index/repair）。
   *
   * @returns {Promise<object>} { accepted: boolean, ... }
   */
  indexRepair() {
    return request('/index/repair', { method: 'POST' })
  },

  /**
   * 取消索引任务（POST /index/cancel）。
   *
   * @returns {Promise<object>}
   */
  indexCancel() {
    return request('/index/cancel', { method: 'POST' })
  },
}

exports.default = api

exports.API_BASE = API_BASE; exports.api = api;
return module.exports; };
__m["state.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
/**
 * client/src/state.js — 星忆 · Memory Nebula 客户端状态机（M4）
 *
 * 合同：docs/interfaces/M4-接口合同.md §5.4
 * - 纯逻辑模块：不 import react、不 import api.js、不读时钟 / fetch / localStorage。
 * - `reducer` 永不修改入参：总是返回新对象（可安全用在 useReducer）。
 * - 状态形状：
 *   {
 *     rail,                    // 当前一级（RAIL 之一）
 *     tabs, tab,               // 每个一级记住的二级 tab（同一个对象的两个名字：§5.4 用 tab，shell 用 tabs）
 *     list: { q, kind, sort, offset, archived, items, total, limit },
 *     selection, detail, detailStatus, detailError,
 *     related, relatedStatus, relatedError,
 *     overview, overviewStatus, overviewError, indexStatus,
 *     batch,                   // 批量勾选的 id 数组
 *     status, error,           // 列表加载状态：idle / loading / ready / error
 *     toast, paletteOpen, overlayOpen, fadingOnly,
 *   }
 *
 * 二级 tab 归属（冻结）：library = all/knowledge/impression/conversation/event/diary/pinned/fading/archived；
 * search = semantic/similar/dedupe/clusters（M5a，clusters 为 M5b 星图入口）；
 * overview / map / maintain / settings 无二级。
 *
 * 列表查询口径（与 api.list 对齐，见 buildListQuery）：
 * - knowledge/impression/conversation/event/diary → `kind` 为对应中文分类
 * - fading → 强制 `sort:'fading'`（留存升序），kind 不限
 * - pinned → `pinned:true`（kind 不限；后端 /list 未支持该参数时由 shell 本地兜底过滤）
 * - archived → `archived:true`（进入归档库）
 * - all → 无额外筛选
 */

/** 一级 rail（冻结顺序）。 */
const RAIL = ['overview', 'library', 'search', 'map', 'maintain', 'settings']

/** 记忆分类（冻结顺序）。 */
const KINDS = ['知识', '印象', '对话', '事件', '日记']

/** 情绪筛选键（顺序即 UI 顺序，与旧引擎 MOODS 一致）。 */
const MOODS = ['all', 'major', 'pos', 'neg', 'identity', 'promise', 'farewell', 'daily']

/** 列表排序（冻结顺序）。 */
const SORTS = ['recent', 'oldest', 'fading', 'linked']

/** library 二级 tab（冻结顺序）。 */
const TABS = ['all', 'knowledge', 'impression', 'conversation', 'event', 'diary', 'pinned', 'fading', 'archived']

/** search 二级 tab（M5a 冻结顺序；clusters 是 M5b 星图入口）。 */
const SEARCH_TABS = ['semantic', 'similar', 'dedupe', 'clusters']

/** 一级 rail → 二级 tabs；无二级的 rail 为 null。 */
const TABS_BY_RAIL = Object.freeze({
  overview: null,
  library: TABS,
  search: SEARCH_TABS,
  map: null,
  maintain: null,
  settings: null,
})

/** 每页条数（冻结 50）。 */
const PAGE_SIZE = 50

/** 各 rail 的默认二级 tab。 */
const DEFAULT_TAB = Object.freeze({ library: 'all', search: 'semantic' })

/**
 * tab → 列表查询口径。只写与 all 不同的部分。
 * @type {Readonly<Record<string, { kind?: string|null, sort?: string, archived?: boolean, pinned?: boolean }>>}
 */
const TAB_QUERY = Object.freeze({
  all: { kind: null },
  knowledge: { kind: '知识' },
  impression: { kind: '印象' },
  conversation: { kind: '对话' },
  event: { kind: '事件' },
  diary: { kind: '日记' },
  pinned: { kind: null, pinned: true },
  fading: { kind: null, sort: 'fading' },
  archived: { kind: null, archived: true },
})

/** 列表加载状态取值（文档用）。 */
const LIST_STATUS = Object.freeze(['idle', 'loading', 'ready', 'error'])

/**
 * 该 rail 是否有二级 tab。
 *
 * @param {string} rail
 * @returns {boolean}
 */
function hasTabs(rail) {
  return Array.isArray(TABS_BY_RAIL[rail])
}

/**
 * rail 的默认二级 tab（无二级返回 null）。
 *
 * @param {string} rail
 * @returns {string|null}
 */
function defaultTab(rail) {
  return DEFAULT_TAB[rail] ?? null
}

/**
 * 该 rail 的二级 tab 列表（拷贝，调用方可放心排序）。
 *
 * @param {string} rail
 * @returns {string[]}
 */
function tabsFor(rail) {
  const tabs = TABS_BY_RAIL[rail]
  return tabs ? tabs.slice() : []
}

/**
 * 当前二级 tab（无二级 rail 返回 null）。
 * 同时兼容 `state.tabs[rail]` 与合同 §5.4 的 `state.tab[rail]`。
 *
 * @param {object} state
 * @returns {string|null}
 */
/** rail 允许的二级 tab 列表（无二级返回空数组）。 */
function validTabs(rail) {
  const tabs = TABS_BY_RAIL[rail]
  return tabs ?? []
}

function currentTab(state) {
  const rail = state?.rail
  if (!hasTabs(rail)) return null
  const stored = state?.tabs?.[rail] ?? state?.tab?.[rail]
  return validTabs(rail).includes(stored) ? stored : defaultTab(rail)
}

/**
 * 把 `{ ...state, tab: map }` 两个别名一起更新（避免 tabs / tab 失步）。
 *
 * @param {object} state
 * @param {Record<string, string|null>} patch
 * @returns {object}
 */
function withTabs(state, patch) {
  const tabs = { ...(state.tabs ?? {}), ...patch }
  return { ...state, tabs, tab: tabs }
}

/**
 * 从错误值取出可展示文案。
 *
 * @param {unknown} error
 * @param {string} [fallback]
 * @returns {string}
 */
function messageOf(error, fallback = 'error') {
  if (!error) return fallback
  if (typeof error === 'string') return error
  if (typeof error.message === 'string' && error.message) return error.message
  return fallback
}

/**
 * 校验并归一化检索状态补丁（M5a §4.2）：
 * q ≤200 字；mode ∈ hybrid/semantic/keyword；kind ∈ KINDS 或 ''；
 * includeArchived 布尔；limit ∈ 8/12/20。未知字段与非法值一律忽略。
 *
 * @param {object} patch
 * @returns {object}
 */
function normalizeSearchPatch(patch) {
  const out = {}
  if (!patch || typeof patch !== 'object') return out
  if (typeof patch.q === 'string') out.q = Array.from(patch.q).slice(0, 200).join('')
  if (patch.mode === 'hybrid' || patch.mode === 'semantic' || patch.mode === 'keyword') out.mode = patch.mode
  if (patch.kind === '' || KINDS.includes(patch.kind)) out.kind = patch.kind
  if (typeof patch.includeArchived === 'boolean') out.includeArchived = patch.includeArchived
  if (patch.limit === 8 || patch.limit === 12 || patch.limit === 20) out.limit = patch.limit
  return out
}

/** 去重候选对的稳定 key（两个 id 排序后拼接）。 */
function pairKeyOf(ids) {
  if (!Array.isArray(ids) || ids.length !== 2) return null
  const a = String(ids[0])
  const b = String(ids[1])
  return a < b ? a + '|' + b : b + '|' + a
}

/**
 * 初始状态。
 *
 * @param {object} [overrides] 仅供测试/深链接恢复时局部覆盖
 * @returns {object}
 */
function initialState(overrides = {}) {
  const base = {
    rail: 'overview',
    tabs: { library: 'all' },
    tab: null, // 下面统一指向同一个 tabs 对象
    list: {
      q: '',
      kind: null,
      mood: 'all',
      sort: 'recent',
      offset: 0,
      archived: false,
      items: [],
      total: 0,
      limit: PAGE_SIZE,
    },
    search: {
      q: '',
      mode: 'hybrid',
      kind: '',
      includeArchived: false,
      limit: 8,
      status: 'idle',
      items: [],
      tookMs: null,
      modeEffective: null,
      degraded: false,
      error: null,
    },
    dedupe: {
      pairs: [],
      status: 'idle',
      error: null,
      merging: null,
      degraded: false,
    },
    selection: null,
    detail: null,
    detailStatus: 'idle',
    detailError: null,
    related: null,
    relatedStatus: 'idle',
    relatedError: null,
    overview: null,
    overviewStatus: 'idle',
    overviewError: null,
    indexStatus: null,
    batch: [],
    status: 'idle',
    error: null,
    toast: null,
    paletteOpen: false,
    overlayOpen: false,
    fadingOnly: false,
  }
  const merged = { ...base, ...overrides }
  const tabs = { library: 'all', ...(merged.tabs ?? {}) }
  return { ...merged, tabs, tab: tabs }
}

/**
 * 纯 reducer。
 *
 * @param {object} state
 * @param {{ type: string, [key: string]: any }} action
 * @returns {object}
 */
function reducer(state, action) {
  const current = state ?? initialState()
  if (!action || typeof action.type !== 'string') return current

  switch (action.type) {
    case 'navigate': {
      const rail = RAIL.includes(action.rail) ? action.rail : current.rail
      const allowed = hasTabs(rail)
      const remembered = validTabs(rail).includes(current.tabs?.[rail]) ? current.tabs[rail] : null
      const requested = validTabs(rail).includes(action.tab) ? action.tab : null
      const tab = allowed ? requested ?? remembered ?? defaultTab(rail) : null
      const id = typeof action.id === 'string' && action.id ? action.id : null
      const kind = tab ? TAB_QUERY[tab]?.kind ?? null : null
      // 同一 rail 内切筛选（不带 id）时保留旧列表，等新数据回来再替换，避免骨架屏闪一下。
      // navigate 每次都递增 list.nonce，让列表 effect 即使 tab 没变也会重新拉一次。
      const sameRail = rail === current.rail
      const keepItems = sameRail && rail === 'library' && !id
      let next = {
        ...current,
        rail,
        list: {
          ...current.list,
          offset: 0,
          items: keepItems ? current.list.items : [],
          total: keepItems ? current.list.total : 0,
          kind,
          archived: tab ? Boolean(TAB_QUERY[tab]?.archived) : false,
          nonce: (Number(current.list?.nonce) || 0) + 1,
        },
        selection: id,
        detail: null,
        detailStatus: id ? 'loading' : 'idle',
        detailError: null,
        related: null,
        relatedStatus: 'idle',
        relatedError: null,
        batch: [],
        status: 'idle',
        error: null,
        fadingOnly: tab === 'fading',
      }
      if (allowed) next = withTabs(next, { [rail]: tab })
      // M5a：深链接/事件桥带检索状态补丁时应用（navigate 其他行为不变）
      if (action.search) {
        next = { ...next, search: { ...next.search, ...normalizeSearchPatch(action.search) } }
      }
      return next
    }

    case 'setTab': {
      return reducer(current, { type: 'navigate', rail: current.rail, tab: action.tab })
    }

    case 'listStart':
      return { ...current, status: 'loading', error: null }

    case 'listOk': {
      // 同时支持 listOk(items, total)、listOk({ items, total, limit, offset }) 与 listOk(...payload)
      const payload = Array.isArray(action.items)
        ? action
        : Array.isArray(action.items?.items)
          ? action.items
          : Array.isArray(action.payload?.items)
            ? action.payload
            : {}
      const items = Array.isArray(payload.items) ? payload.items : []
      const total = Number.isInteger(payload.total) ? payload.total : items.length
      const limit = Number.isInteger(payload.limit) && payload.limit > 0 ? payload.limit : current.list.limit
      const offset = Number.isInteger(payload.offset) && payload.offset >= 0 ? payload.offset : current.list.offset
      return {
        ...current,
        status: 'ready',
        error: null,
        list: { ...current.list, items, total, limit, offset },
      }
    }

    case 'listFail':
      return { ...current, status: 'error', error: messageOf(action.error) }

    case 'select': {
      const id = typeof action.id === 'string' && action.id ? action.id : null
      return {
        ...current,
        selection: id,
        detail: null,
        detailStatus: id ? 'loading' : 'idle',
        detailError: null,
        related: null,
        relatedStatus: id ? 'loading' : 'idle',
        relatedError: null,
      }
    }

    case 'detailOk': {
      const item = action.item ?? null
      if (!item || typeof item !== 'object') return current
      const id = item.id ?? current.selection
      const known = current.list.items.some((it) => it?.id === id)
      return {
        ...current,
        selection: id ?? null,
        detail: item,
        detailStatus: 'ready',
        detailError: null,
        list: known
          ? { ...current.list, items: current.list.items.map((it) => (it?.id === id ? { ...it, ...item } : it)) }
          : current.list,
      }
    }

    case 'detailFail':
      return { ...current, detail: null, detailStatus: 'error', detailError: messageOf(action.error) }

    case 'relatedOk':
      return {
        ...current,
        related: Array.isArray(action.items) ? action.items : [],
        relatedStatus: 'ready',
        relatedError: null,
      }

    case 'relatedFail':
      return { ...current, related: null, relatedStatus: 'error', relatedError: messageOf(action.error) }

    case 'overviewStart':
      return { ...current, overviewStatus: 'loading', overviewError: null }

    case 'overviewOk':
      return {
        ...current,
        overview: action.overview ?? action.data ?? null,
        overviewStatus: 'ready',
        overviewError: null,
        indexStatus: action.overview?.indexStatus ?? action.data?.indexStatus ?? current.indexStatus,
      }

    case 'overviewFail':
      return { ...current, overview: null, overviewStatus: 'error', overviewError: messageOf(action.error) }

    case 'indexStatusOk':
      return { ...current, indexStatus: action.indexStatus ?? action.data ?? null }

    case 'updateOk': {
      const item = action.item ?? null
      if (!item || !item.id) return current
      const patch = { ...item }
      const inList = current.list.items.some((it) => it?.id === item.id)
      return {
        ...current,
        detail: current.detail && current.detail.id === item.id ? { ...current.detail, ...patch } : current.detail,
        list: inList
          ? { ...current.list, items: current.list.items.map((it) => (it?.id === item.id ? { ...it, ...patch } : it)) }
          : current.list,
      }
    }

    case 'removeOk': {
      const id =
        (typeof action.tombstoneId === 'string' && action.tombstoneId) ||
        (typeof action.id === 'string' && action.id) ||
        (typeof action.tombstone === 'string' && action.tombstone) ||
        null
      if (!id) return current
      const before = current.list.items.length
      const items = current.list.items.filter((it) => it?.id !== id)
      const removed = before - items.length
      return {
        ...current,
        list: { ...current.list, items, total: Math.max(0, current.list.total - removed) },
        selection: current.selection === id ? null : current.selection,
        detail: current.detail && current.detail.id === id ? null : current.detail,
        detailStatus: current.detail && current.detail.id === id ? 'idle' : current.detailStatus,
        detailError: null,
        related: current.selection === id ? null : current.related,
        relatedStatus: current.selection === id ? 'idle' : current.relatedStatus,
        batch: current.batch.filter((x) => x !== id),
      }
    }

    case 'archiveOk': {
      const ids = Array.isArray(action.ids) ? action.ids : []
      const direction = action.direction === 'restore' ? 'restore' : 'archive'
      // 'archive' 让条目离开非归档列表；'restore' 让条目离开归档列表。
      const leavesView = direction === 'archive' ? current.list.archived !== true : current.list.archived === true
      if (!ids.length || !leavesView) return current
      const drop = new Set(ids)
      const before = current.list.items.length
      const items = current.list.items.filter((it) => !drop.has(it?.id))
      const removed = before - items.length
      const detailGone = Boolean(current.detail && drop.has(current.detail.id))
      return {
        ...current,
        list: { ...current.list, items, total: Math.max(0, current.list.total - removed) },
        selection: current.selection && drop.has(current.selection) ? null : current.selection,
        detail: detailGone ? null : current.detail,
        detailStatus: detailGone ? 'idle' : current.detailStatus,
        batch: current.batch.filter((x) => !drop.has(x)),
      }
    }

    case 'reviewOk': {
      const ids = new Set(Array.isArray(action.ids) ? action.ids : [])
      if (!ids.size) return current
      const at = Number.isFinite(action.at) ? action.at : null
      const bump = (item) => {
        if (!item || !ids.has(item.id)) return item
        const next = { ...item, reviewCount: (item.reviewCount ?? 0) + 1 }
        if (at !== null) next.lastSeenAt = at
        return next
      }
      return {
        ...current,
        detail: bump(current.detail),
        list: { ...current.list, items: current.list.items.map(bump) },
      }
    }

    case 'toast': {
      const { type: _type, ...rest } = action
      return { ...current, toast: { message: current.toast?.message ?? '', ...rest } }
    }

    case 'dismissToast':
      return { ...current, toast: null }

    case 'paletteOpen':
      return { ...current, paletteOpen: true }

    case 'paletteClose':
      return { ...current, paletteOpen: false }

    case 'overlayOpen':
      return { ...current, overlayOpen: true }

    case 'overlayClose':
      return { ...current, overlayOpen: false, paletteOpen: false }

    case 'resetFilter': {
      const rail = current.rail
      const resetTab = hasTabs(rail) ? defaultTab(rail) : null
      let next = {
        ...current,
        list: {
          ...current.list,
          q: '',
          kind: resetTab ? TAB_QUERY[resetTab]?.kind ?? null : null,
          mood: 'all',
          sort: 'recent',
          offset: 0,
          archived: false,
          items: [],
          total: 0,
        },
        selection: null,
        detail: null,
        detailStatus: 'idle',
        detailError: null,
        related: null,
        relatedStatus: 'idle',
        relatedError: null,
        batch: [],
        status: 'idle',
        error: null,
        fadingOnly: resetTab === 'fading',
      }
      if (resetTab) next = withTabs(next, { [rail]: resetTab })
      return next
    }

    case 'setQuery': {
      const q = typeof action.q === 'string' ? action.q : ''
      return { ...current, list: { ...current.list, q, offset: 0 } }
    }

    case 'setSort': {
      if (!SORTS.includes(action.sort)) return current
      return { ...current, list: { ...current.list, sort: action.sort, offset: 0 } }
    }

    case 'setMood': {
      const mood = MOODS.includes(action.mood) ? action.mood : 'all'
      return { ...current, list: { ...current.list, mood, offset: 0 } }
    }

    case 'setOffset': {
      const offset = Number.isInteger(action.offset) && action.offset >= 0 ? action.offset : 0
      return { ...current, list: { ...current.list, offset } }
    }

    case 'nextPage':
      return { ...current, list: { ...current.list, offset: current.list.offset + current.list.limit } }

    case 'prevPage': {
      const offset = Math.max(0, current.list.offset - current.list.limit)
      return { ...current, list: { ...current.list, offset } }
    }

    case 'batchToggle': {
      const id = typeof action.id === 'string' ? action.id : null
      if (!id) return current
      const has = current.batch.includes(id)
      return { ...current, batch: has ? current.batch.filter((x) => x !== id) : [...current.batch, id] }
    }

    case 'batchSet':
      return { ...current, batch: Array.isArray(action.ids) ? [...new Set(action.ids)] : [] }

    case 'batchClear':
      return { ...current, batch: [] }

    // ---------- M5a：检索台 / 去重 ----------

    case 'searchSet': {
      const patch = normalizeSearchPatch(action)
      return { ...current, search: { ...current.search, ...patch } }
    }

    case 'searchReset':
      return {
        ...current,
        search: {
          ...current.search,
          status: 'idle',
          items: [],
          tookMs: null,
          modeEffective: null,
          degraded: false,
          error: null,
        },
      }

    case 'searchStart':
      return { ...current, search: { ...current.search, status: 'loading', error: null } }

    case 'searchOk': {
      const items = Array.isArray(action.items) ? action.items : []
      const search = {
        ...current.search,
        items,
        status: items.length ? 'success' : 'empty',
        tookMs: Number.isFinite(action.tookMs) ? action.tookMs : null,
        modeEffective: typeof action.mode === 'string' ? action.mode : current.search.mode,
        degraded: Boolean(action.degraded),
        error: null,
      }
      // 选中项按 id 保留；不在新结果里则默认选第一条（M5a §4.2）
      const selection = items.some(it => it?.id === current.selection)
        ? current.selection
        : (items[0]?.id ?? null)
      if (selection === current.selection) return { ...current, search }
      return {
        ...current,
        search,
        selection,
        detail: null,
        detailStatus: selection ? 'loading' : 'idle',
        detailError: null,
        related: null,
        relatedStatus: selection ? 'loading' : 'idle',
        relatedError: null,
      }
    }

    case 'searchFail':
      return { ...current, search: { ...current.search, status: 'error', error: messageOf(action.error) } }

    case 'dedupeStart':
      return { ...current, dedupe: { ...current.dedupe, status: 'loading', error: null } }

    case 'dedupeOk':
      return {
        ...current,
        dedupe: {
          ...current.dedupe,
          pairs: Array.isArray(action.pairs) ? action.pairs : [],
          status: 'ready',
          error: null,
          merging: null,
          degraded: Boolean(action.degraded),
        },
      }

    case 'dedupeFail':
      return { ...current, dedupe: { ...current.dedupe, status: 'error', error: messageOf(action.error), merging: null } }

    case 'dedupeMerging':
      return { ...current, dedupe: { ...current.dedupe, merging: typeof action.merging === 'string' ? action.merging : null } }

    case 'dedupeMergeOk': {
      const removed = new Set(Array.isArray(action.removedIds) ? action.removedIds : [])
      const next = { ...current, dedupe: { ...current.dedupe, merging: null } }
      if (!removed.size) return next
      return {
        ...next,
        dedupe: {
          ...next.dedupe,
          pairs: next.dedupe.pairs.filter(p => !(p?.ids ?? []).some(id => removed.has(id))),
        },
      }
    }

    case 'dedupeSkip': {
      const key = pairKeyOf(action.ids)
      if (!key) return current
      return {
        ...current,
        dedupe: { ...current.dedupe, pairs: current.dedupe.pairs.filter(p => pairKeyOf(p?.ids) !== key) },
      }
    }

    default:
      return current
  }
}

/**
 * 动作构造器：shell / views 只通过这里 dispatch，避免手写 action 字面量。
 */
const actions = {
  /** @param {string} rail @param {string} [tab] @param {string} [id] @param {object} [search] 检索状态补丁（深链接/事件桥恢复用） */
  navigate(rail, tab = null, id = null, search = null) {
    return { type: 'navigate', rail, tab, id, ...(search ? { search } : {}) }
  },
  /** @param {string} tab */
  setTab(tab) {
    return { type: 'setTab', tab }
  },
  listStart() {
    return { type: 'listStart' }
  },
  /** @param {object[]} items @param {number} total @param {{ limit?: number, offset?: number }} [extra] */
  listOk(items, total, extra = {}) {
    return { type: 'listOk', items, total, ...extra }
  },
  /** @param {unknown} error */
  listFail(error) {
    return { type: 'listFail', error }
  },
  /** @param {string|null} id */
  select(id) {
    return { type: 'select', id }
  },
  /** @param {object} item */
  detailOk(item) {
    return { type: 'detailOk', item }
  },
  /** @param {unknown} error */
  detailFail(error) {
    return { type: 'detailFail', error }
  },
  /** @param {object[]} items */
  relatedOk(items) {
    return { type: 'relatedOk', items }
  },
  /** @param {unknown} error */
  relatedFail(error) {
    return { type: 'relatedFail', error }
  },
  overviewStart() {
    return { type: 'overviewStart' }
  },
  /** @param {object} overview */
  overviewOk(overview) {
    return { type: 'overviewOk', overview }
  },
  /** @param {unknown} error */
  overviewFail(error) {
    return { type: 'overviewFail', error }
  },
  /** @param {object} indexStatus */
  indexStatusOk(indexStatus) {
    return { type: 'indexStatusOk', indexStatus }
  },
  /** @param {object} item */
  updateOk(item) {
    return { type: 'updateOk', item }
  },
  /** @param {string|{ tombstoneId?: string, id?: string }} tombstone */
  removeOk(tombstone) {
    const id = typeof tombstone === 'string' ? tombstone : tombstone?.tombstoneId ?? tombstone?.id ?? null
    return { type: 'removeOk', tombstoneId: id }
  },
  /** @param {string[]} ids @param {'archive'|'restore'} [direction] */
  archiveOk(ids, direction = 'archive') {
    return { type: 'archiveOk', ids, direction }
  },
  /** @param {string[]} ids @param {number} [at] */
  reviewOk(ids, at) {
    return { type: 'reviewOk', ids, at }
  },
  /** @param {string} message @param {{ tone?: string, undoId?: string, action?: string }} [opts] */
  toast(message, opts = {}) {
    return { type: 'toast', message, ...opts }
  },
  dismissToast() {
    return { type: 'dismissToast' }
  },
  paletteOpen() {
    return { type: 'paletteOpen' }
  },
  paletteClose() {
    return { type: 'paletteClose' }
  },
  overlayOpen() {
    return { type: 'overlayOpen' }
  },
  overlayClose() {
    return { type: 'overlayClose' }
  },
  resetFilter() {
    return { type: 'resetFilter' }
  },
  /** @param {string} q */
  setQuery(q) {
    return { type: 'setQuery', q }
  },
  /** @param {string} sort */
  setSort(sort) {
    return { type: 'setSort', sort }
  },
  /** @param {string} mood 情绪筛选键（all / major / pos / neg / identity / promise / farewell / daily） */
  setMood(mood) {
    return { type: 'setMood', mood }
  },
  /** @param {number} offset */
  setOffset(offset) {
    return { type: 'setOffset', offset }
  },
  nextPage() {
    return { type: 'nextPage' }
  },
  prevPage() {
    return { type: 'prevPage' }
  },
  /** @param {string} id */
  batchToggle(id) {
    return { type: 'batchToggle', id }
  },
  /** @param {string[]} ids */
  batchSet(ids) {
    return { type: 'batchSet', ids }
  },
  batchClear() {
    return { type: 'batchClear' }
  },
  /** @param {object} patch 检索状态补丁（q/mode/kind/includeArchived/limit） */
  searchSet(patch) {
    return { type: 'searchSet', ...patch }
  },
  searchReset() {
    return { type: 'searchReset' }
  },
  searchStart() {
    return { type: 'searchStart' }
  },
  /** @param {{ items: object[], tookMs?: number, mode?: string, degraded?: boolean }} result */
  searchOk(result) {
    return { type: 'searchOk', ...result }
  },
  /** @param {unknown} error */
  searchFail(error) {
    return { type: 'searchFail', error }
  },
  dedupeStart() {
    return { type: 'dedupeStart' }
  },
  /** @param {object[]} pairs @param {boolean} [degraded] */
  dedupeOk(pairs, degraded = false) {
    return { type: 'dedupeOk', pairs, degraded }
  },
  /** @param {unknown} error */
  dedupeFail(error) {
    return { type: 'dedupeFail', error }
  },
  /** @param {string|null} merging 合并中的候选对 key */
  dedupeMerging(merging) {
    return { type: 'dedupeMerging', merging }
  },
  /** @param {string[]} removedIds 合并后删除的 id */
  dedupeMergeOk(removedIds) {
    return { type: 'dedupeMergeOk', removedIds }
  },
  /** @param {string[]} ids 跳过的候选对 */
  dedupeSkip(ids) {
    return { type: 'dedupeSkip', ids }
  },
}

/** 深链接前缀（冻结）。 */
const HASH_PREFIX = '#/nebula'

/**
 * 状态 → 深链接：`#/nebula/<rail>[/<tab>][/<id>]`。
 * 无二级的 rail（overview/search/map/maintain/settings）省略 tab 段。
 *
 * @param {object} state
 * @returns {string}
 */
function hashFromState(state) {
  const rail = RAIL.includes(state?.rail) ? state.rail : 'overview'
  const parts = [HASH_PREFIX, rail]
  const tab = currentTab(state)
  if (tab) parts.push(tab)
  const id = state?.selection
  if (typeof id === 'string' && id) parts.push(encodeURIComponent(id))
  let hash = parts.join('/')
  // M5a：检索台的查询/模式/过滤写入 hash（只写非默认值），刷新可恢复
  if (rail === 'search') {
    const s = state?.search ?? {}
    const params = []
    if (typeof s.q === 'string' && s.q) params.push('q=' + encodeURIComponent(s.q))
    if (s.mode && s.mode !== 'hybrid') params.push('mode=' + encodeURIComponent(s.mode))
    if (s.kind) params.push('kind=' + encodeURIComponent(s.kind))
    if (s.includeArchived === true) params.push('archived=1')
    if (Number.isInteger(s.limit) && s.limit !== 8) params.push('limit=' + s.limit)
    if (params.length) hash += '?' + params.join('&')
  }
  return hash
}

/**
 * 深链接 → `{ rail, tab, id }`（tab 归一化：无二级 rail 为 null，未知 tab 回默认）。
 * 容错：缺 '#'、缺 'nebula' 前缀、尾随 '/'、未知 rail（回 overview）。
 *
 * @param {string} hash
 * @returns {{ rail: string, tab: string|null, id: string|null }}
 */
function stateFromHash(hash) {
  const out = { rail: 'overview', tab: null, id: null }
  if (typeof hash !== 'string') return out

  let text = hash.trim()
  if (text.startsWith('#')) text = text.slice(1)
  if (text.startsWith('!')) text = text.slice(1) // '#!...' hashbang 兼容
  // M5a：检索台的查询参数放在 '?' 之后，先摘出来再按 '/' 分段
  const queryIndex = text.indexOf('?')
  const queryPart = queryIndex >= 0 ? text.slice(queryIndex + 1) : ''
  if (queryIndex >= 0) text = text.slice(0, queryIndex)
  const segments = text.split('/').filter((part) => part !== '')
  const offset = segments[0] === 'nebula' ? 1 : 0
  const rail = segments[offset]
  if (!RAIL.includes(rail)) return out
  out.rail = rail

  const rest = segments.slice(offset + 1).map((part) => {
    try {
      return decodeURIComponent(part)
    } catch {
      return part
    }
  })

  if (hasTabs(rail)) {
    const candidate = rest[0]
    if (validTabs(rail).includes(candidate)) {
      out.tab = rest.shift()
    } else {
      out.tab = defaultTab(rail)
      // 第二段不像 tab、后面还有段 → 视为写错的 tab 丢掉，别把它当 id
      if (rest.length > 1) rest.shift()
    }
  } else {
    out.tab = null
  }

  if (rest.length && rest[0]) out.id = rest[0]
  if (rail === 'search' && queryPart) {
    const params = new URLSearchParams(queryPart)
    const patch = normalizeSearchPatch({
      q: params.get('q') ?? undefined,
      mode: params.get('mode') ?? undefined,
      kind: params.get('kind') ?? undefined,
      includeArchived: params.get('archived') === '1' || undefined,
      limit: params.get('limit') !== null ? Number(params.get('limit')) : undefined,
    })
    if (Object.keys(patch).length) out.search = patch
  }
  return out
}

/**
 * 当前状态对应的 `api.list` 查询参数。
 *
 * @param {object} state
 * @returns {{ q: string, kind: string|null, sort: string, limit: number, offset: number, archived: boolean, pinned?: boolean }}
 */
function buildListQuery(state) {
  const tab = currentTab(state)
  const tabQuery = tab ? TAB_QUERY[tab] ?? {} : {}
  const list = state?.list ?? {}

  const sort = tab === 'fading'
    ? 'fading'
    : SORTS.includes(list.sort)
      ? list.sort
      : 'recent'
  const kind = tab
    ? tabQuery.kind ?? null
    : KINDS.includes(list.kind)
      ? list.kind
      : null
  const mood = MOODS.includes(list.mood) ? list.mood : 'all'

  /** @type {{ q: string, kind: string|null, sort: string, limit: number, offset: number, archived: boolean, pinned?: boolean }} */
  const query = {
    q: typeof list.q === 'string' ? list.q : '',
    kind,
    sort,
    limit: PAGE_SIZE,
    offset: Number.isInteger(list.offset) && list.offset > 0 ? list.offset : 0,
    archived: tab ? Boolean(tabQuery.archived) : list.archived === true,
  }
  // 情绪筛选只在非「全部」时带 mood，其余 tab 保持合同 §5.4 的字段集不变。
  if (mood !== 'all') query.mood = mood
  // 只有「钉住」tab 才带 pinned，其余 tab 保持合同 §5.4 的字段集不变。
  if (tabQuery.pinned) query.pinned = true
  return query
}

/** 列表状态取值（只读导出，便于 shell 断言用）。 */
const listStatuses = LIST_STATUS

exports.RAIL = RAIL; exports.KINDS = KINDS; exports.MOODS = MOODS; exports.SORTS = SORTS; exports.TABS = TABS; exports.SEARCH_TABS = SEARCH_TABS; exports.TABS_BY_RAIL = TABS_BY_RAIL; exports.PAGE_SIZE = PAGE_SIZE; exports.actions = actions; exports.listStatuses = listStatuses; exports.hasTabs = hasTabs; exports.defaultTab = defaultTab; exports.tabsFor = tabsFor; exports.currentTab = currentTab; exports.initialState = initialState; exports.reducer = reducer; exports.hashFromState = hashFromState; exports.stateFromHash = stateFromHash; exports.buildListQuery = buildListQuery;
return module.exports; };
__m["views/overview.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
/**
 * client/src/views/overview.js — 星忆 · 总览视图（M4）
 *
 * 合同：docs/interfaces/M4-接口合同.md §5.5、docs/stages/M4-三栏外壳与记忆库.md §3.2。
 *
 * 展示 + 回调：只读 props.state，不持有全局状态。
 * 文案一律取 copy，颜色/圆角/字号取 tokens；间距与布局数值是结构量，不入文案。
 *
 * 读取的 state 字段（state.js 冻结形状）：
 *   state.overview          GET /overview 的 data（§2.3）
 *   state.overviewStatus    idle / loading / ready / error
 *   state.overviewError     错误文案
 *   state.indexStatus       索引状态（可选覆盖 overview.indexStatus）
 *
 * 触发的动作（期望 props.actions 是 shell 用 dispatch 绑定后的可调用函数，
 * 而不是 state.js 里的 action 构造器）：
 *   actions.navigate('library', 'all', id)  打开最近保存 / 快忘了的条目
 *   actions.navigate('maintain')            迁移入口（M4 只到维护占位页）
 *   actions.overviewStart()                 总览重试（shell 监听 status 拉取）
 * 可选的 props 回调（优先于 actions）：onOpen(item) / onSelect(item) / onRetry() /
 *   onMigrate() / onEmptyAction(kind)。
 */
const { createElement, useState } = __req("react");
const { copy } = __req("copy.js");
const { tokens } = __req("tokens.js");

const h = createElement

/* ---------- 留存口径：镜像 lib/search.js 的 retentionOf（只读参照，不跨层 import） ---------- */

const DAY = 86400000
const HALF_LIFE = Object.freeze({ 1: 30, 2: 12, 3: 6 })
const EVENT_HALF_LIFE = 3
const EMOTION_HALF_LIFE = 90
const RETENTION_CAP = 1.15

function stabilityOf(memory) {
  if (Number.isFinite(memory?.stability) && memory.stability > 0) return memory.stability
  const emotion = Array.isArray(memory?.emotion) ? memory.emotion : []
  if (emotion.some((mark) => (mark?.w ?? 0) >= 3)) return EMOTION_HALF_LIFE
  if (memory?.kind === '事件') return EVENT_HALF_LIFE
  return HALF_LIFE[memory?.heat] ?? HALF_LIFE[2]
}

function boostOf(memory) {
  return 0.5 * (1 - Math.exp(-((memory?.boosts ?? 0)) / 4))
}

function retentionOf(memory, now = Date.now()) {
  const stability = stabilityOf(memory)
  const ageDays = (now - (memory?.lastSeenAt ?? memory?.ts ?? now)) / DAY
  if (memory?.pinned) {
    return Math.min(RETENTION_CAP, Math.max(0.95, Math.exp(-ageDays / stability) + boostOf(memory)))
  }
  const halfLife = stability * (Number.isFinite(memory?.weight) ? 0.5 + 1.5 * memory.weight : 1)
  return Math.min(RETENTION_CAP, Math.exp(-ageDays / halfLife) + boostOf(memory))
}

function titleOf(memory) {
  if (memory?.title) return String(memory.title)
  return Array.from(String(memory?.text ?? '')).slice(0, 20).join('')
}

function formatTime(ts) {
  const value = Number(ts)
  if (!Number.isFinite(value)) return '—'
  try {
    return new Date(value).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return '—'
  }
}

function formatPercent(ratio) {
  if (!Number.isFinite(ratio)) return '—'
  return Math.round(ratio * 100) + '%'
}

function messageOf(error) {
  if (!error) return ''
  if (typeof error === 'string') return error
  if (typeof error.message === 'string' && error.message) return error.message
  return String(error)
}

function numberOr(value, fallback) {
  return Number.isFinite(value) ? value : fallback
}

/* ---------- 样式 ---------- */

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

const S = {
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
    flex: '1 1 auto',
    minHeight: 0,
    minWidth: 0,
    overflowY: 'auto',
    padding: '2px 2px 28px',
    boxSizing: 'border-box',
  },
  cards: {
    display: 'grid',
    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
    gap: '12px',
  },
  card: {
    background: tokens.panel,
    border: '1px solid ' + tokens.line,
    borderRadius: tokens.radius,
    padding: '14px 16px',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    minWidth: 0,
  },
  cardLabel: {
    color: tokens.muted,
    fontSize: tokens.fontSubnav,
    letterSpacing: '0.04em',
  },
  cardValue: {
    fontFamily: MONO,
    fontSize: tokens.fontTitle,
    lineHeight: 1.2,
    fontVariantNumeric: 'tabular-nums',
  },
  cardHint: {
    color: tokens.muted,
    fontSize: tokens.fontSubnav,
    fontFamily: MONO,
  },
  panel: {
    background: tokens.panel,
    border: '1px solid ' + tokens.line,
    borderRadius: tokens.radius,
    padding: '16px',
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
    minWidth: 0,
  },
  sectionHead: {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: '12px',
  },
  sectionTitle: {
    margin: 0,
    color: tokens.text,
    fontSize: tokens.fontBody,
    fontWeight: 600,
  },
  meta: {
    color: tokens.muted,
    fontSize: tokens.fontSubnav,
  },
  list: {
    listStyle: 'none',
    margin: 0,
    padding: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  row: {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: '12px',
    width: '100%',
    padding: '9px 12px',
    background: tokens.panel2,
    border: '1px solid ' + tokens.line,
    borderRadius: tokens.radiusSm,
    color: tokens.text,
    font: 'inherit',
    fontSize: tokens.fontBody,
    textAlign: 'left',
    cursor: 'pointer',
    boxSizing: 'border-box',
  },
  rowTitle: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
  rowMeta: {
    color: tokens.muted,
    fontSize: tokens.fontSubnav,
    fontFamily: MONO,
    whiteSpace: 'nowrap',
    flex: '0 0 auto',
  },
  muted: {
    color: tokens.muted,
    fontSize: tokens.fontBody,
    margin: 0,
  },
  indexRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    flexWrap: 'wrap',
  },
  progress: {
    flex: '1 1 180px',
    height: '6px',
    minWidth: '120px',
    background: tokens.line,
    borderRadius: '999px',
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    background: tokens.cyan,
    borderRadius: '999px',
    transition: 'width ' + tokens.motionView + ' ease',
  },
  guide: {
    background: tokens.panel,
    border: '1px solid ' + tokens.lineBright,
    borderRadius: tokens.radiusLg,
    padding: '36px 24px',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '18px',
    textAlign: 'center',
  },
  guideTitle: {
    margin: 0,
    color: tokens.text,
    fontSize: tokens.fontTitle,
    fontWeight: 600,
  },
  guideActions: {
    display: 'flex',
    gap: '10px',
    flexWrap: 'wrap',
    justifyContent: 'center',
  },
  error: {
    background: tokens.panel2,
    border: '1px solid ' + tokens.red,
    borderRadius: tokens.radiusSm,
    padding: '10px 12px',
    color: tokens.text,
    fontSize: tokens.fontBody,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
    flexWrap: 'wrap',
  },
  errorText: {
    color: tokens.red,
  },
  skeleton: {
    background: tokens.panel2,
    border: '1px solid ' + tokens.line,
    borderRadius: tokens.radiusSm,
    height: '46px',
  },
  btn: {
    padding: '6px 12px',
    background: 'transparent',
    color: tokens.text,
    border: '1px solid ' + tokens.lineBright,
    borderRadius: tokens.radiusSm,
    font: 'inherit',
    fontSize: tokens.fontSubnav,
    cursor: 'pointer',
    transition: 'border-color ' + tokens.motionHover + ' ease',
  },
  btnPrimary: {
    borderColor: tokens.cyan,
    color: tokens.cyan,
  },
  btnDisabled: {
    opacity: 0.55,
    cursor: 'default',
  },
  pin: {
    color: tokens.cyan,
    fontFamily: MONO,
  },
}

/* ---------- 原子组件 ---------- */

function Btn({ label, onClick, variant = 'default', disabled = false, title }) {
  const variantStyle = variant === 'primary' ? S.btnPrimary : null
  return h(
    'button',
    {
      type: 'button',
      title: title ?? label,
      disabled: Boolean(disabled),
      onClick,
      style: {
        ...S.btn,
        ...(variantStyle || null),
        ...(disabled ? S.btnDisabled : null),
      },
    },
    label,
  )
}

function StatCard({ label, value, hint, color }) {
  return h(
    'div',
    { style: S.card },
    h('span', { style: S.cardLabel }, label),
    h('span', { style: { ...S.cardValue, color } }, String(value)),
    hint ? h('span', { style: S.cardHint }, hint) : null,
  )
}

/* ---------- 回调封装 ---------- */

function openMemory(props, item) {
  const id = item?.id
  if (!id) return
  if (typeof props.onOpen === 'function') return props.onOpen(item)
  if (typeof props.onSelect === 'function') return props.onSelect(item)
  const actions = props.actions
  if (actions && typeof actions.navigate === 'function') {
    return actions.navigate('library', 'all', id)
  }
  return undefined
}

function retryOverview(props) {
  if (typeof props.onRetry === 'function') return props.onRetry()
  const actions = props.actions
  if (actions && typeof actions.loadOverview === 'function') return actions.loadOverview()
  if (actions && typeof actions.overviewStart === 'function') return actions.overviewStart()
  return undefined
}

function openMigration(props) {
  if (typeof props.onMigrate === 'function') return props.onMigrate()
  const actions = props.actions
  if (actions && typeof actions.migrate === 'function') return actions.migrate()
  if (actions && typeof actions.navigate === 'function') return actions.navigate('maintain')
  return undefined
}

function runEmptyAction(props, kind) {
  if (typeof props.onEmptyAction === 'function') return props.onEmptyAction(kind)
  if (kind === 'migrate') return openMigration(props)
  const actions = props.actions
  if (actions && typeof actions.emptyAction === 'function') return actions.emptyAction(kind)
  // M4 不做迁移向导 / 导入 UI：统一落到「维护」占位页，避免死链。
  if (actions && typeof actions.navigate === 'function') return actions.navigate('maintain')
  return undefined
}

/* ---------- 渲染片段 ---------- */

function renderMemorySection({ title, items, props, showRetention }) {
  return h(
    'section',
    { style: S.panel, 'aria-label': title },
    h('div', { style: S.sectionHead }, h('h2', { style: S.sectionTitle }, title)),
    items.length
      ? h(
          'ul',
          { style: S.list },
          items.map((item, index) =>
            h(
              'li',
              { key: item?.id ?? 'item-' + index },
              h(
                'button',
                {
                  type: 'button',
                  style: S.row,
                  onClick: () => openMemory(props, item),
                  'data-id': item?.id ?? '',
                  'data-index': index,
                },
                h('span', { style: S.rowTitle }, titleOf(item)),
                h(
                  'span',
                  { style: S.rowMeta },
                  [
                    item?.kind ? String(item.kind) : null,
                    showRetention ? formatPercent(retentionOf(item)) : null,
                    formatTime(item?.ts),
                  ]
                    .filter(Boolean)
                    .join(' · '),
                ),
              ),
            ),
          ),
        )
      : h('p', { style: S.muted }, '—'),
  )
}

function renderGuide(props) {
  return h(
    'section',
    { style: S.guide, 'aria-labelledby': 'mn-overview-empty-title' },
    h('h2', { id: 'mn-overview-empty-title', style: S.guideTitle }, copy.empty.guideTitle),
    h(
      'div',
      { style: S.guideActions },
      h(Btn, { label: copy.empty.migrate, onClick: () => runEmptyAction(props, 'migrate'), variant: 'primary' }),
      h(Btn, { label: copy.empty.agentNote, onClick: () => runEmptyAction(props, 'agentNote') }),
      h(Btn, { label: copy.empty.importFile, onClick: () => runEmptyAction(props, 'importFile') }),
    ),
  )
}

function renderIndexPanel(overview, state, props) {
  const indexStatus = overview?.indexStatus ?? state?.indexStatus ?? null
  const hasStatus = indexStatus && typeof indexStatus === 'object'
  const indexed = hasStatus ? numberOr(indexStatus.indexed, 0) : null
  const count = hasStatus ? numberOr(indexStatus.count, 0) : null
  const percent = Number.isFinite(indexed) && Number.isFinite(count) && count > 0
    ? Math.max(0, Math.min(100, Math.round((indexed / count) * 100)))
    : null
  const phase = hasStatus && indexStatus.phase ? String(indexStatus.phase) : '—'
  const migration = overview?.migration ?? state?.migration ?? null

  return h(
    'section',
    { style: S.panel, 'aria-labelledby': 'mn-overview-index-title' },
    h(
      'div',
      { style: S.sectionHead },
      h('h2', { id: 'mn-overview-index-title', style: S.sectionTitle }, copy.overview.indexStatus),
      h(Btn, { label: copy.overview.migrate, onClick: () => openMigration(props) }),
    ),
    h(
      'div',
      { style: S.indexRow },
      h(
        'span',
        { style: S.meta, 'aria-live': 'polite' },
        [copy.overview.indexCoverage, percent === null ? '—' : percent + '%', phase, migration ? String(migration) : null]
          .filter(Boolean)
          .join(' · '),
      ),
      h(
        'div',
        {
          style: S.progress,
          role: 'progressbar',
          'aria-label': copy.overview.indexCoverage,
          'aria-valuemin': 0,
          'aria-valuemax': 100,
          'aria-valuenow': percent === null ? 0 : percent,
        },
        h('div', { style: { ...S.progressFill, width: (percent === null ? 0 : percent) + '%' } }),
      ),
      hasStatus
        ? h('span', { style: { ...S.cardHint, color: tokens.text } }, indexed + ' / ' + count)
        : null,
    ),
  )
}

/* ---------- 视图 ---------- */

/**
 * 总览视图。
 *
 * @param {{ state: object, actions?: object, api?: object,
 *           onOpen?: (item: object) => void, onSelect?: (item: object) => void,
 *           onRetry?: () => void, onMigrate?: () => void,
 *           onEmptyAction?: (kind: 'migrate'|'agentNote'|'importFile') => void }} props
 * @returns {import('react').ReactElement}
 */
function OverviewView(props) {
  const state = props?.state ?? {}
  const overview = state.overview && typeof state.overview === 'object' ? state.overview : null
  const status = String(state.overviewStatus ?? 'idle')
  const loading = status === 'loading' || status === 'idle'
  const failed = status === 'error'
  const errorMessage = messageOf(state.overviewError)

  const total = overview ? numberOr(overview.total, null) : null
  const todayNew = overview ? numberOr(overview.todayNew, 0) : null
  const dueReview = overview ? numberOr(overview.dueReview, 0) : null
  const indexStatus = overview?.indexStatus ?? state.indexStatus ?? null
  const indexed = indexStatus ? numberOr(indexStatus.indexed, null) : null
  const count = indexStatus ? numberOr(indexStatus.count, null) : null
  const coverage = Number.isFinite(indexed) && Number.isFinite(count) && count > 0
    ? Math.round((indexed / count) * 100) + '%'
    : '—'

  const recent = Array.isArray(overview?.recent) ? overview.recent.slice(0, 5) : []
  const fading = Array.isArray(overview?.fading) ? overview.fading.slice(0, 5) : []
  const isEmpty = overview !== null && total === 0

  if (!overview && loading) {
    return h(
      'div',
      { style: S.root, 'aria-busy': 'true' },
      h(
        'div',
        { style: S.cards },
        [0, 1, 2, 3].map((index) => h('div', { key: 'card-' + index, style: S.skeleton })),
      ),
      h('p', { style: S.muted, role: 'status', 'aria-live': 'polite' }, copy.state.loading),
      h('div', { style: S.skeleton }),
      h('div', { style: S.skeleton }),
    )
  }

  if (!overview && failed) {
    return h(
      'div',
      { style: S.root },
      h(
        'div',
        { style: S.error, role: 'alert' },
        h('span', { style: S.errorText }, copy.state.error + (errorMessage ? ' · ' + errorMessage : '')),
        h(Btn, { label: copy.action.retry, onClick: () => retryOverview(props) }),
      ),
    )
  }

  return h(
    'div',
    { style: S.root },
    failed
      ? h(
          'div',
          { style: S.error, role: 'alert' },
          h('span', { style: S.errorText }, copy.state.error + (errorMessage ? ' · ' + errorMessage : '')),
          h(Btn, { label: copy.action.retry, onClick: () => retryOverview(props) }),
        )
      : null,
    h(
      'div',
      { style: S.cards, role: 'group', 'aria-label': copy.rail.overview },
      h(StatCard, { label: copy.overview.total, value: total === null ? '—' : total, color: tokens.cyan }),
      h(StatCard, { label: copy.overview.todayNew, value: todayNew === null ? '—' : todayNew, color: tokens.green }),
      h(StatCard, { label: copy.overview.dueReview, value: dueReview === null ? '—' : dueReview, color: tokens.amber }),
      h(StatCard, {
        label: copy.overview.indexCoverage,
        value: coverage,
        hint: Number.isFinite(indexed) && Number.isFinite(count) ? indexed + ' / ' + count : null,
        color: tokens.violet,
      }),
    ),
    isEmpty
      ? renderGuide(props)
      : h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '16px' } },
          renderMemorySection({ title: copy.overview.recentSaved, items: recent, props, showRetention: false }),
          renderMemorySection({ title: copy.overview.fading, items: fading, props, showRetention: true }),
        ),
    renderIndexPanel(overview, state, props),
  )
}

exports.OverviewView = OverviewView;
return module.exports; };
__m["copy.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
// client/src/copy.js — 中文文案表（M4，冻结）
//
// 纯数据模块：无 import、无副作用，只被 shell.js / views 只读引用。
// key 由 docs/interfaces/M4-接口合同.md §5.2 冻结，不得增删改名（预留 i18n 位，
// 未来英文文案按同一批 key 换值即可）。语气克制、仪表盘式，不用感叹号与表情。

/** 全站中文文案。 */
const copy = {
  brand: '星忆', entry: '✦ 星忆',
  rail: { overview: '总览', library: '记忆库', search: '检索台', map: '星图', maintain: '维护', settings: '设置' },
  tab: { all: '全部', knowledge: '知识', impression: '印象', conversation: '对话', event: '事件', diary: '日记', pinned: '钉住', fading: '快忘了', archived: '已归档', semantic: '语义搜索', similar: '相似记忆', dedupe: '去重建议', clusters: '主题簇' },
  sort: { recent: '最近', oldest: '最老', fading: '快忘了', linked: '连接最多' },
  mood: { all: '全部', major: '重情绪', pos: '正向', neg: '负向', identity: '身份', promise: '承诺', farewell: '离别', daily: '日常' },
  heat: { 1: '热', 2: '温', 3: '冷' },
  overview: { total: '总数', todayNew: '今日新增', dueReview: '待复习', indexCoverage: '索引覆盖', recentSaved: '最近保存', fading: '快忘了', indexStatus: '索引状态', migrate: '迁移入口' },
  empty: { guideTitle: '记忆库还是空的', migrate: '迁移旧库', agentNote: '让 agent 记一条', importFile: '导入文件' },
  state: { loading: '加载中…', listEmpty: '当前筛选没有结果', clearFilter: '清除筛选', degraded: '关键词模式', error: '出了点问题' },
  detail: { kind: '分类', heat: '重要度', retention: '留存', connections: '连接数', time: '时间', emotion: '情绪', who: '相关人', similar: '相似记忆' },
  edit: { save: '保存', cancel: '取消', saved: '已保存', draftRetained: '保存失败，草稿已保留' },
  action: { pin: '钉住', unpin: '取消钉住', review: '复习', archive: '归档', restore: '恢复', delete: '删除', edit: '编辑', batchArchive: '批量归档', batchPin: '批量钉住', batchDelete: '批量删除', retry: '重试' },
  toast: { deleted: '已删除', undo: '撤销', restored: '已恢复' },
  confirm: { delete: '确定删除这条记忆？', batchDelete: '确定删除选中的记忆？' },
  cmd: { searchMemory: '搜索记忆', goto: '跳转', action: '动作' },
  placeholder: { search: '检索台建设中', map: '星图建设中', maintain: '维护建设中', settings: '设置建设中' },
  search: {
    queryLabel: '检索记忆', placeholder: '输入关键词或描述，回车检索', submit: '检索',
    modeLabel: '检索模式', modes: { hybrid: '混合', semantic: '语义', keyword: '关键词' },
    kindLabel: '分类', allKinds: '全部分类', includeArchived: '包含归档', limitLabel: '结果条数',
    took: '耗时', count: '条结果',
    initial: '输入查询，开始检索记忆', recent: '最近查询',
    empty: '没有找到相关记忆', suggest: '可以试试',
    suggestRephrase: '换一种说法', suggestKeyword: '切到关键词模式', suggestLoosen: '放宽分类 / 包含归档',
    loading: '检索中…', rank: '名次', finalScore: '最终分', noHit: '未命中',
    evidence: {
      title: '证据面板', body: '正文', semantic: '语义', keyword: '关键词',
      retention: '留存', importance: '重要度', matched: '命中词', matchedNone: '未命中',
      vectorRank: '向量名次', keywordRank: '关键词名次', why: '为什么命中',
    },
    action: { locate: '在星图定位', openDetail: '打开详情', copy: '复制正文', copied: '已复制', copyFailed: '复制失败，未写入剪贴板' },
    similar: { pickFirst: '先在语义搜索里选中一条记忆，或从下面挑一条', empty: '暂无近邻数据', degraded: '索引未就绪，暂无近邻' },
    dedupe: {
      title: '去重建议', similarity: '相似度', lcs: '文本重合', preview: '并排预览', merge: '合并', skip: '跳过',
      merging: '合并中…', confirm: '确认合并？', keep: '将保留', remove: '将删除',
      backupNote: '合并前自动备份，失败不会改动原数据', merged: '已合并', empty: '没有相似度超过阈值的记忆对',
      degraded: '索引未就绪，暂时无法计算相似度', refresh: '刷新',
    },
    clusters: {
      title: '主题簇', hint: '按语义把全库记忆自动分组；点开一簇看里面都有什么', unit: '条记忆', clusterUnit: '簇',
      count: '条', refresh: '刷新', viewMap: '在星图里看', openRep: '看代表记忆',
      expand: '展开成员', collapse: '收起成员', representative: '代表', noMembers: '这一簇暂无成员',
      unnamed: '星区', loading: '正在聚类…', empty: '还没有足够的数据来聚类',
      degraded: '索引未就绪，暂时无法聚类', noApi: '接口不可用',
    },
  },
  map: {
    title: '星图',
    hint: '拖拽旋转 · 滚轮缩放 · 点击节点',
    view: { all: '全库', cluster: '簇', queryPath: '查询路径', time: '时间切片' },
    toolbar: { reset: '复位', autoRotate: '自转', autoRotateOff: '关闭自转', export: '导出星图' },
    legend: { size: '大小=重要度', brightness: '亮度=留存', color: '颜色=星区', dashed: '虚线=查询路径' },
    status: { zoom: '缩放', nodes: '节点', fps: '帧率' },
    query: { placeholder: '输入查询，画出路径', noHit: '没有找到，换一种说法', exit: '退出路径' },
    time: { all: '全部', month: '按月', range: '时间范围' },
    export: { exporting: '导出中…', done: '已导出', tooLarge: '数据较大，建议先切时间切片或簇视图', path: '路径', size: '大小' },
    cluster: { count: '条', representative: '代表' },
    detail: { openInSearch: '在检索台打开', locate: '在图里高亮' },
    empty: '暂无数据，先让 agent 记几条',
    error: '星图数据加载失败',
  },
  maintain: {
    title: '维护',
    tabs: { index: '索引', model: '模型', import: '导入', backup: '备份', health: '健康检查' },
    index: { model: '模型', dim: '维度', coverage: '覆盖', lag: '落后', lastRebuild: '上次重建', duration: '耗时',
      rebuild: '重建索引', repair: '补洞', cancel: '取消', rebuilding: '重建中…', patching: '补洞中…',
      canceled: '已取消，旧索引仍可用', empty: '暂无索引', notReady: '索引未就绪' },
    model: { version: '版本', size: '大小', sha: 'SHA', mirror: '镜像', status: '状态', download: '下载', retry: '重试',
      redownload: '重新下载', changeMirror: '换镜像', openDir: '打开目录', downloading: '下载中', ready: '就绪', missing: '未下载',
      mirrorAuto: '自动', mirrorAutoFull: '自动（hf-mirror → huggingface → modelscope）', mirrorChanged: '已切换镜像：',
      downloadStarted: '已开始下载/校验模型', upToDate: '模型已就绪，无需下载', busy: '已有任务在运行，请稍候',
      openDone: '已打开模型目录', source: '上次下载来源',
      hostStale: '插件后端还是旧版本，请完全退出并重启 DSH 后再用这些按钮' },
    import: { legacy: '旧库迁移', json: 'JSON 文件', markdown: 'Markdown 目录', text: '逐行文本', qq: 'QQ 桥接',
      preview: '预览', submit: '提交', source: '来源', count: '条数', duplicate: '重复', estimatedNew: '预计新增',
      noText: '请选择文件或粘贴内容', done: '导入完成', added: '新增', skipped: '跳过', errors: '解析失败', report: '报告' },
    backup: { recent: '最近备份', time: '时间', size: '大小', create: '手动备份', download: '下载', restore: '恢复',
      restoreConfirm: '确认恢复到该备份？恢复前会自动备份当前库', restoreDone: '已恢复', empty: '暂无备份', created: '已备份' },
    health: { title: '健康检查', orphan: '孤立向量', missing: '缺失向量', duplicate: '重复候选', archiveConflict: '归档冲突',
      corrupt: '损坏文件', run: '运行检查', fix: '修复', fixConfirm: '确认执行该修复？不会自动删除数据', fixed: '已修复',
      ok: '正常', warn: '需关注', error: '异常', detail: '说明' },
    exportEntry: '导出星图',
  },
  settings: {
    title: '设置',
    groups: { recall: '检索', appearance: '外观', automation: '自动化', privacy: '隐私', about: '关于' },
    common: { save: '保存', saved: '已保存', saveFailed: '保存失败', restoreDefault: '恢复默认',
      restoreDefaultConfirm: '恢复默认只影响当前分组，确认？', invalid: '非法值', saving: '保存中…' },
    recall: { mode: '默认模式', modes: { hybrid: '混合', semantic: '语义', keyword: '关键词' }, weights: '权重',
      semantic: '语义', keyword: '关键词', retention: '留存', importance: '重要度', minSemantic: '语义阈值',
      candidates: '候选数', limit: '结果条数', mmr: 'MMR', sumHint: '权重和须 > 0（建议 1.0）' },
    appearance: { theme: '主题', themes: { nebula: '星云', ion: '离子', amber: '琥珀', mono: '单色' },
      density: '星野密度', motion: '动效', autoRotate: '自转' },
    automation: { autoMemory: '自动记忆', maxPerTurn: '每轮上限', dailyCap: '每日上限',
      autoEmotion: '自动情绪标签', autoEmotionHint: '按词表给新记忆标情绪，命中时重要度记为热',
      autoImport: '自动导入', intervalMinutes: '导入间隔（分钟）' },
    privacy: { localNote: '记忆正文仅在本机编码与存储，不出本机', modelSource: '模型下载来源', autoDownload: '自动下载模型',
      clearIndex: '清空索引', clearIndexConfirm: '确认清空索引？清空后关键词模式仍可用', clearIndexPending: '尚未接后端清空索引，留待后续版本' },
    about: { version: '版本', dataDir: '数据目录', license: '许可证', buildTime: '构建时间', copyPath: '复制路径', checkUpdate: '手动检查更新', copied: '已复制' },
  },
  migrate: {
    title: '迁移向导', detect: '检测', preview: '预览', confirm: '确认', copy: '复制与校验', indexing: '建索引', done: '完成',
    sourcePath: '旧库路径', sourceCount: '旧库条数', archivedCount: '归档数', modifiedAt: '最近修改',
    toCopy: '将复制', ignoreFields: '忽略字段', estimatedTime: '预计耗时', diskUse: '磁盘占用',
    noSource: '未检测到旧库', startFromEmpty: '从空库开始', transactionPending: '旧库有未完成归档事务，请先启动旧插件完成恢复',
    targetExists: '目标已有记忆', merge: '合并', overwrite: '覆盖', cancel: '取消', overwriteConfirm: '覆盖前会自动备份目标目录',
    corrupt: '迁移中断，可续跑或重来', retry: '重来', resume: '续跑', rollback: '回退步骤', copyRollback: '复制回退步骤',
    start: '开始迁移', failed: '迁移失败', completed: '已完成迁移', indexHint: '索引可稍后在维护页重建',
  },
  degrade: {
    banner: '降级', dismiss: '知道了', fix: '去修复',
    modelMissing: '语义检索不可用，当前关键词模式', modelLoadFailed: '模型加载失败：{reason}',
    indexCorrupt: '索引损坏，正在重建', workerCrashed: '语义编码暂不可用', lowMemory: '模型已卸载，按需重载',
    action: { downloadModel: '下载模型', retryModel: '重试', rebuildIndex: '重建索引', restartWorker: '重启', openLog: '打开日志' },
  },
}

exports.copy = copy;
return module.exports; };
__m["tokens.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
// client/src/tokens.js — 设计令牌（M4）
//
// 结构约定：
// - 颜色令牌（bg/panel/panel2/line/lineBright/text/muted/cyan/amber/violet/green/red）
//   现在是 CSS 变量引用，实际色值来自 THEMES 色板；shell 在 .mn-root 上以内联
//   --mn-* 变量注入（themeStyle），视图里 `background: tokens.panel` 这类写法自动跟随主题。
// - 尺寸 / 字体 / 动效 / 层级仍是字面值，与 M4 合同 §5.1 一致，不受主题影响。
// - 需要 WebGL / canvas 真实色值的模块（如 map3d 的星区调色）直接用 PALETTE 的原始 hex，
//   不要用 tokens 的 var() 字符串。

/** 尺寸 / 字体 / 动效令牌（M4 冻结）。 */
const SIZES = {
  radius: '12px', radiusSm: '10px', radiusLg: '14px',
  fontRail: '13px', fontSubnav: '12px', fontTitle: '20px', fontBody: '14px',
  lineBody: 1.85, railWidth: '220px', railCollapsed: '64px', minWidth: '1100px',
  motionView: '180ms', motionHover: '120ms',
  zOverlay: 1000,
}

/**
 * 主题色板：四套明显不同的配色 + 左上角的背景光晕（wall）。
 * panel / panel2 是原始 hex，注入时转成半透明 rgba，让 wall 渐变透上来。
 */
const THEMES = {
  nebula: {
    bg: '#070A1A', panel: '#10143A', panel2: '#171D4C',
    line: '#2C2C66', lineBright: '#4B4BA8',
    text: '#EAE9FF', muted: '#9C9AD6',
    cyan: '#8C7BFF', amber: '#FFB86B', violet: '#C39BFF',
    green: '#5EEAD4', red: '#FF7A90',
    wall: 'radial-gradient(1200px 900px at 0% -8%, rgba(140,123,255,0.42) 0%, rgba(140,123,255,0) 58%), radial-gradient(900px 760px at -6% 0%, rgba(90,120,255,0.32) 0%, rgba(90,120,255,0) 55%), linear-gradient(155deg, #0C1136 0%, #04060F 100%)',
  },
  ion: {
    bg: '#02090F', panel: '#07222F', panel2: '#0B2E42',
    line: '#144A61', lineBright: '#2185AB',
    text: '#E6FBFF', muted: '#7FB2C6',
    cyan: '#27E6FF', amber: '#FFD166', violet: '#6FA8FF',
    green: '#3DFFC4', red: '#FF6B81',
    wall: 'radial-gradient(1300px 950px at 0% -10%, rgba(39,230,255,0.46) 0%, rgba(39,230,255,0) 60%), radial-gradient(820px 720px at 0% 0%, rgba(61,255,196,0.30) 0%, rgba(61,255,196,0) 52%), linear-gradient(150deg, #04242F 0%, #01070C 100%)',
  },
  amber: {
    bg: '#0C0803', panel: '#211609', panel2: '#2E1F0E',
    line: '#5E421D', lineBright: '#956C33',
    text: '#F8EAD3', muted: '#BC9E6E',
    cyan: '#FFB657', amber: '#FFCB7A', violet: '#E0A45C',
    green: '#A8C98A', red: '#F58C7A',
    wall: 'radial-gradient(1200px 880px at 0% -8%, rgba(255,182,87,0.40) 0%, rgba(255,182,87,0) 58%), radial-gradient(840px 700px at 0% 0%, rgba(224,164,92,0.28) 0%, rgba(224,164,92,0) 52%), linear-gradient(150deg, #261809 0%, #06040A 100%)',
  },
  mono: {
    bg: '#060607', panel: '#18181E', panel2: '#202028',
    line: '#3C3C46', lineBright: '#5A5A64',
    text: '#EDEDF0', muted: '#9E9EA8',
    cyan: '#D8D8E2', amber: '#C8C8D2', violet: '#B4B4C0',
    green: '#C6C6D0', red: '#D9A3A3',
    wall: 'radial-gradient(1100px 820px at 0% -8%, rgba(198,198,212,0.22) 0%, rgba(198,198,212,0) 58%), linear-gradient(155deg, #1C1C22 0%, #050506 100%)',
  },
}

/** 原始 hex 色板别名（WebGL / canvas 用）。 */
const PALETTE = THEMES

/** 当前生效主题（canvas / WebGL 无法使用 var()，靠它取真实色值）。 */
let activeTheme = 'nebula'

/** 切换当前主题（shell 在主题变化时调用）。 */
function setActiveTheme(name) {
  activeTheme = THEMES[name] ? name : 'nebula'
}

/** 当前主题的原始色板。 */
function currentPalette() {
  return THEMES[activeTheme]
}

/** #RRGGBB → rgba()，供主题变量用（浅色/深色统一注入半透明面板）。 */
function toRgba(hex, alpha) {
  const match = /^#([0-9a-fA-F]{6})$/.exec(String(hex))
  if (!match) return String(hex)
  const value = parseInt(match[1], 16)
  return 'rgba(' + ((value >> 16) & 255) + ',' + ((value >> 8) & 255) + ',' + (value & 255) + ',' + alpha + ')'
}

/** 主题名 → CSS 变量覆盖（与 buildCss 里的 --mn-* 同名）；未知主题回落到星云。 */
function themeVars(name) {
  const p = THEMES[name] || THEMES.nebula
  return {
    '--mn-bg': p.bg,
    '--mn-panel': toRgba(p.panel, 0.74),
    '--mn-panel-2': toRgba(p.panel2, 0.86),
    '--mn-line': p.line,
    '--mn-line-bright': p.lineBright,
    '--mn-text': p.text,
    '--mn-muted': p.muted,
    '--mn-cyan': p.cyan,
    '--mn-amber': p.amber,
    '--mn-violet': p.violet,
    '--mn-green': p.green,
    '--mn-red': p.red,
  }
}

/** 主题名 → 直接铺在 .mn-root 上的内联样式：变量 + 左上角起点背景渐变。 */
function themeStyle(name) {
  const p = THEMES[name] || THEMES.nebula
  return { ...themeVars(name), backgroundImage: p.wall }
}

/** 全量设计令牌（颜色走 CSS 变量，跟随当前主题）。 */
const tokens = {
  bg: 'var(--mn-bg)', panel: 'var(--mn-panel)', panel2: 'var(--mn-panel-2)',
  line: 'var(--mn-line)', lineBright: 'var(--mn-line-bright)',
  text: 'var(--mn-text)', muted: 'var(--mn-muted)',
  cyan: 'var(--mn-cyan)', amber: 'var(--mn-amber)', violet: 'var(--mn-violet)',
  green: 'var(--mn-green)', red: 'var(--mn-red)',
  ...SIZES,
}

/**
 * 把 tokens 转成 CSS 变量对象（键统一加 `--` 前缀），供 styles.insert 使用。
 * 纯函数，不读写任何外部状态。
 * @param {Record<string, string|number>} [t] 令牌表，默认用 tokens
 * @returns {Record<string, string|number>} 形如 { '--bg': 'var(--mn-bg)', ... }
 */
function cssVars(t = tokens) {
  /** @type {Record<string, string|number>} */
  const vars = {}
  for (const [key, value] of Object.entries(t)) {
    vars[`--${key}`] = value
  }
  return vars
}

exports.THEMES = THEMES; exports.PALETTE = PALETTE; exports.tokens = tokens; exports.setActiveTheme = setActiveTheme; exports.currentPalette = currentPalette; exports.themeVars = themeVars; exports.themeStyle = themeStyle; exports.cssVars = cssVars;
return module.exports; };
__m["views/library.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
/**
 * client/src/views/library.js — 星忆 · 记忆库视图（M4）
 *
 * 合同：docs/interfaces/M4-接口合同.md §5.5、docs/stages/M4-三栏外壳与记忆库.md §3.3 / §4.6。
 *
 * 展示 + 回调：只读 props.state，不持有全局状态。
 * - 列表查询（q / sort / offset / archived / kind）全部受控于 state.list；
 * - 搜索 250ms 防抖由 shell 负责（视图只调用 actions.setQuery）；
 * - 键盘 ↑↓ / Enter / E / P / Delete 由 shell 绑定（视图只提供 listbox / option 与 data-*）。
 * - 编辑草稿、保存失败原因、删除确认是视图内瞬态 UI 状态（不进全局 reducer）。
 *
 * 读取的 state 字段（state.js 冻结形状）：
 *   state.list { q, kind, sort, offset, archived, items, total, limit }
 *   state.tabs.library / state.tab.library     当前二级 tab
 *   state.selection / state.detail / state.detailStatus / state.detailError
 *   state.related / state.relatedStatus         相似记忆
 *   state.batch                                 批量勾选 id 数组
 *   state.status / state.error                  列表加载状态
 *
 * 触发的动作（期望 props.actions 是 shell 用 dispatch 绑定后的可调用函数，
 * 而不是 state.js 里的 action 构造器）：
 *   低层：select(id) / setQuery(q) / setSort(sort) / nextPage() / prevPage() /
 *         resetFilter() / batchToggle(id) / batchClear() / updateOk(item) /
 *         removeOk(tombstone) / archiveOk(ids, direction) / reviewOk(ids) /
 *         toast(message, opts) / listStart()
 *   可选（优先于创建器，若 shell 提供则用来刷新「钉住 / 已归档」视角与错误重试）：
 *         refreshList() / loadList() / loadDetail(id)
 *   可选 props 回调：onSelect(item) / onOpen(item) / onRetry() / onRefresh()。
 */
const { createElement, useEffect, useState } = __req("react");
const { copy } = __req("copy.js");
const { tokens } = __req("tokens.js");
const { MOODS } = __req("state.js");

const h = createElement

/* ---------- 常量与展示口径 ---------- */

const PAGE_SIZE = 50
const SORTS = ['recent', 'oldest', 'fading', 'linked']

const KIND_COPY_KEY = Object.freeze({
  知识: 'knowledge',
  印象: 'impression',
  对话: 'conversation',
  事件: 'event',
  日记: 'diary',
})

const DAY = 86400000
const HALF_LIFE = Object.freeze({ 1: 30, 2: 12, 3: 6 })
const EVENT_HALF_LIFE = 3
const EMOTION_HALF_LIFE = 90
const RETENTION_CAP = 1.15

function stabilityOf(memory) {
  if (Number.isFinite(memory?.stability) && memory.stability > 0) return memory.stability
  const emotion = Array.isArray(memory?.emotion) ? memory.emotion : []
  if (emotion.some((mark) => (mark?.w ?? 0) >= 3)) return EMOTION_HALF_LIFE
  if (memory?.kind === '事件') return EVENT_HALF_LIFE
  return HALF_LIFE[memory?.heat] ?? HALF_LIFE[2]
}

function boostOf(memory) {
  return 0.5 * (1 - Math.exp(-((memory?.boosts ?? 0)) / 4))
}

/** 镜像 lib/search.js 的 retentionOf 口径（客户端只读展示，不跨层 import）。 */
function retentionOf(memory, now = Date.now()) {
  const stability = stabilityOf(memory)
  const ageDays = (now - (memory?.lastSeenAt ?? memory?.ts ?? now)) / DAY
  if (memory?.pinned) {
    return Math.min(RETENTION_CAP, Math.max(0.95, Math.exp(-ageDays / stability) + boostOf(memory)))
  }
  const halfLife = stability * (Number.isFinite(memory?.weight) ? 0.5 + 1.5 * memory.weight : 1)
  return Math.min(RETENTION_CAP, Math.exp(-ageDays / halfLife) + boostOf(memory))
}

function titleOf(memory) {
  if (memory?.title) return String(memory.title)
  return Array.from(String(memory?.text ?? '')).slice(0, 20).join('')
}

function formatPercent(ratio) {
  if (!Number.isFinite(ratio)) return '—'
  return Math.round(ratio * 100) + '%'
}

function formatTime(ts) {
  const value = Number(ts)
  if (!Number.isFinite(value)) return '—'
  try {
    return new Date(value).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return '—'
  }
}

function formatDateTime(ts) {
  const value = Number(ts)
  if (!Number.isFinite(value)) return '—'
  try {
    return new Date(value).toLocaleString('zh-CN')
  } catch {
    return '—'
  }
}

function messageOf(error) {
  if (!error) return ''
  if (typeof error === 'string') return error
  if (typeof error.message === 'string' && error.message) return error.message
  return String(error)
}

function kindLabel(kind) {
  if (!kind) return '—'
  const key = KIND_COPY_KEY[kind]
  return key ? copy.tab[key] : String(kind)
}

function emotionText(item) {
  const marks = Array.isArray(item?.emotion) ? item.emotion : []
  const parts = marks
    .map((mark) => {
      if (typeof mark === 'string') return mark
      if (!mark || typeof mark !== 'object') return ''
      return mark.label ?? mark.name ?? mark.type ?? (Number.isFinite(mark.w) ? String(mark.w) : '')
    })
    .filter(Boolean)
  return parts.length ? parts.join('、') : '—'
}

function libraryTab(state) {
  const stored = state?.tabs?.library ?? state?.tab?.library
  return typeof stored === 'string' && stored ? stored : 'all'
}

function isArchived(item, list) {
  return Boolean(item?.archiveAt) || list?.archived === true
}

/* ---------- 样式 ---------- */

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

const S = {
  root: {
    display: 'flex',
    flex: '1 1 auto',
    gap: '12px',
    minHeight: 0,
    minWidth: 0,
    alignItems: 'stretch',
    boxSizing: 'border-box',
  },
  listPane: {
    display: 'flex',
    flexDirection: 'column',
    flex: '1 1 auto',
    minWidth: 0,
    minHeight: 0,
    background: tokens.panel,
    border: '1px solid ' + tokens.line,
    borderRadius: tokens.radius,
    overflow: 'hidden',
  },
  toolbar: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    flexWrap: 'wrap',
    padding: '10px 12px',
    borderBottom: '1px solid ' + tokens.line,
  },
  moodBar: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    flexWrap: 'wrap',
    padding: '6px 12px',
    borderBottom: '1px solid ' + tokens.line,
  },
  moodChip: {
    padding: '3px 10px',
    borderRadius: '999px',
    border: '1px solid ' + tokens.line,
    borderColor: tokens.line,
    background: 'transparent',
    color: tokens.muted,
    fontSize: tokens.fontSubnav,
    cursor: 'pointer',
  },
  moodChipActive: {
    borderColor: tokens.cyan,
    background: 'rgba(110,231,255,.10)',
    color: tokens.cyan,
  },
  search: {
    flex: '1 1 160px',
    minWidth: '140px',
    height: '32px',
    padding: '0 10px',
    background: tokens.panel2,
    color: tokens.text,
    border: '1px solid ' + tokens.line,
    borderRadius: tokens.radiusSm,
    font: 'inherit',
    fontSize: tokens.fontBody,
    boxSizing: 'border-box',
  },
  select: {
    height: '32px',
    padding: '0 8px',
    background: tokens.panel2,
    color: tokens.text,
    border: '1px solid ' + tokens.line,
    borderRadius: tokens.radiusSm,
    font: 'inherit',
    fontSize: tokens.fontSubnav,
  },
  degraded: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    padding: '3px 8px',
    border: '1px solid ' + tokens.amber,
    borderRadius: '999px',
    color: tokens.amber,
    fontSize: tokens.fontSubnav,
  },
  listbox: {
    flex: '1 1 auto',
    minHeight: 0,
    overflowY: 'auto',
    padding: '6px',
    outline: 'none',
    boxSizing: 'border-box',
  },
  rowWrap: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '8px',
    padding: '8px 10px',
    margin: '0 0 4px',
    background: 'transparent',
    border: '1px solid transparent',
    borderColor: 'transparent',
    borderRadius: tokens.radiusSm,
    boxSizing: 'border-box',
  },
  rowWrapSelected: {
    background: tokens.panel2,
    borderColor: tokens.line,
    boxShadow: 'inset 2px 0 0 ' + tokens.cyan,
  },
  checkbox: {
    marginTop: '3px',
    width: '14px',
    height: '14px',
    flex: '0 0 auto',
    accentColor: tokens.cyan,
    cursor: 'pointer',
  },
  option: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    flex: '1 1 auto',
    minWidth: 0,
    cursor: 'pointer',
    color: tokens.text,
  },
  rowTitleLine: {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: '8px',
    minWidth: 0,
  },
  rowTitle: {
    color: tokens.text,
    fontSize: tokens.fontBody,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
  rowMeta: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    flexWrap: 'wrap',
    color: tokens.muted,
    fontSize: tokens.fontSubnav,
  },
  mono: {
    fontFamily: MONO,
    fontVariantNumeric: 'tabular-nums',
  },
  retentionLow: {
    color: tokens.amber,
  },
  pin: {
    color: tokens.cyan,
    flex: '0 0 auto',
  },
  pager: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: '8px',
    padding: '8px 12px',
    borderTop: '1px solid ' + tokens.line,
    color: tokens.muted,
    fontSize: tokens.fontSubnav,
  },
  batchBar: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    flexWrap: 'wrap',
    padding: '8px 12px',
    borderBottom: '1px solid ' + tokens.lineBright,
    background: tokens.panel2,
    color: tokens.text,
    fontSize: tokens.fontSubnav,
  },
  batchCount: {
    fontFamily: MONO,
    color: tokens.cyan,
  },
  error: {
    margin: '8px',
    padding: '10px 12px',
    border: '1px solid ' + tokens.red,
    borderRadius: tokens.radiusSm,
    background: tokens.panel2,
    color: tokens.red,
    fontSize: tokens.fontBody,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
    flexWrap: 'wrap',
  },
  empty: {
    margin: 'auto',
    padding: '32px 16px',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '12px',
    color: tokens.muted,
    fontSize: tokens.fontBody,
    textAlign: 'center',
  },
  skeletonRow: {
    height: '42px',
    margin: '0 0 6px',
    background: tokens.panel2,
    border: '1px solid ' + tokens.line,
    borderRadius: tokens.radiusSm,
  },
  detail: {
    flex: '0 0 420px',
    width: '420px',
    maxWidth: '100%',
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
    background: tokens.panel,
    border: '1px solid ' + tokens.line,
    borderRadius: tokens.radius,
    padding: '16px',
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
  },
  detailHead: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    minWidth: 0,
  },
  detailTitle: {
    margin: 0,
    color: tokens.text,
    fontSize: tokens.fontTitle,
    lineHeight: 1.35,
    overflowWrap: 'anywhere',
  },
  detailSub: {
    color: tokens.muted,
    fontSize: tokens.fontSubnav,
    fontFamily: MONO,
    fontVariantNumeric: 'tabular-nums',
  },
  actions: {
    display: 'flex',
    gap: '8px',
    flexWrap: 'wrap',
  },
  body: {
    margin: 0,
    color: tokens.text,
    fontSize: tokens.fontBody,
    lineHeight: tokens.lineBody,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  metaGrid: {
    display: 'grid',
    gridTemplateColumns: '76px minmax(0, 1fr)',
    gap: '8px 12px',
    margin: 0,
  },
  metaLabel: {
    color: tokens.muted,
    fontSize: tokens.fontSubnav,
  },
  metaValue: {
    margin: 0,
    color: tokens.text,
    fontSize: tokens.fontSubnav,
    overflowWrap: 'anywhere',
  },
  meter: {
    height: '6px',
    background: tokens.line,
    borderRadius: '999px',
    overflow: 'hidden',
    marginTop: '4px',
  },
  meterFill: {
    height: '100%',
    borderRadius: '999px',
  },
  meterRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
  },
  similarList: {
    listStyle: 'none',
    margin: 0,
    padding: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  similarBtn: {
    width: '100%',
    textAlign: 'left',
    padding: '6px 8px',
    background: tokens.panel2,
    border: '1px solid ' + tokens.line,
    borderRadius: tokens.radiusSm,
    color: tokens.text,
    font: 'inherit',
    fontSize: tokens.fontSubnav,
    cursor: 'pointer',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  confirm: {
    border: '1px solid ' + tokens.red,
    borderRadius: tokens.radiusSm,
    background: tokens.panel2,
    padding: '10px 12px',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    color: tokens.text,
    fontSize: tokens.fontBody,
  },
  confirmRow: {
    display: 'flex',
    gap: '8px',
    flexWrap: 'wrap',
  },
  saveError: {
    margin: 0,
    padding: '8px 10px',
    border: '1px solid ' + tokens.red,
    borderRadius: tokens.radiusSm,
    background: tokens.panel2,
    color: tokens.red,
    fontSize: tokens.fontSubnav,
    overflowWrap: 'anywhere',
  },
  counter: {
    color: tokens.muted,
    fontSize: tokens.fontSubnav,
    fontFamily: MONO,
    textAlign: 'right',
  },
  counterBad: {
    color: tokens.red,
  },
  textarea: {
    width: '100%',
    minHeight: '260px',
    resize: 'vertical',
    padding: '10px 12px',
    background: tokens.panel2,
    color: tokens.text,
    border: '1px solid ' + tokens.line,
    borderRadius: tokens.radiusSm,
    font: 'inherit',
    fontSize: tokens.fontBody,
    lineHeight: tokens.lineBody,
    boxSizing: 'border-box',
  },
  btn: {
    padding: '6px 12px',
    background: 'transparent',
    color: tokens.text,
    border: '1px solid ' + tokens.lineBright,
    borderRadius: tokens.radiusSm,
    font: 'inherit',
    fontSize: tokens.fontSubnav,
    cursor: 'pointer',
    transition: 'border-color ' + tokens.motionHover + ' ease',
  },
  btnPrimary: {
    borderColor: tokens.cyan,
    color: tokens.cyan,
  },
  btnDanger: {
    borderColor: tokens.red,
    color: tokens.red,
  },
  btnDisabled: {
    opacity: 0.55,
    cursor: 'default',
  },
  muted: {
    color: tokens.muted,
    fontSize: tokens.fontBody,
    margin: 0,
  },
  srOnly: {
    position: 'absolute',
    width: '1px',
    height: '1px',
    padding: 0,
    margin: '-1px',
    overflow: 'hidden',
    clip: 'rect(0, 0, 0, 0)',
    whiteSpace: 'nowrap',
    border: 0,
  },
}

/* ---------- 原子组件 ---------- */

function Btn({ label, onClick, variant = 'default', disabled = false, title, ...rest }) {
  const variantStyle = variant === 'primary'
    ? S.btnPrimary
    : variant === 'danger'
      ? S.btnDanger
      : null
  return h(
    'button',
    {
      type: 'button',
      title: title ?? label,
      disabled: Boolean(disabled),
      onClick,
      ...rest,
      style: {
        ...S.btn,
        ...(variantStyle || null),
        ...(disabled ? S.btnDisabled : null),
      },
    },
    label,
  )
}

/* ---------- 回调封装 ---------- */

function callAction(actions, name, ...args) {
  const fn = actions?.[name]
  if (typeof fn !== 'function') return undefined
  return fn(...args)
}

function openMemory(props, item) {
  const id = item?.id
  if (!id) return undefined
  if (typeof props.onOpen === 'function') return props.onOpen(item)
  if (typeof props.onSelect === 'function') return props.onSelect(item)
  return callAction(props.actions, 'select', id)
}

function retryList(props) {
  if (typeof props.onRetry === 'function') return props.onRetry()
  const actions = props.actions
  if (typeof actions?.loadList === 'function') return actions.loadList()
  if (typeof actions?.refreshList === 'function') return actions.refreshList()
  return callAction(actions, 'listStart')
}

function retryDetail(props, selectionId) {
  if (typeof props.onRetryDetail === 'function') return props.onRetryDetail(selectionId)
  const actions = props.actions
  if (typeof actions?.loadDetail === 'function') return actions.loadDetail(selectionId)
  if (typeof actions?.reloadDetail === 'function') return actions.reloadDetail(selectionId)
  return callAction(actions, 'select', selectionId)
}

function refreshList(props) {
  if (typeof props.onRefresh === 'function') return props.onRefresh()
  const actions = props.actions
  if (typeof actions?.refreshList === 'function') return actions.refreshList()
  if (typeof actions?.loadList === 'function') return actions.loadList()
  return undefined
}

function notify(actions, message, opts) {
  return callAction(actions, 'toast', message, opts)
}

/* ---------- 视图 ---------- */

/**
 * 记忆库视图（列表 + 右栏详情 / 内联编辑）。
 *
 * @param {{ state: object, actions?: object, api?: object,
 *           onSelect?: (item: object) => void, onOpen?: (item: object) => void,
 *           onRetry?: () => void, onRefresh?: () => void }} props
 * @returns {import('react').ReactElement}
 */
function LibraryView(props) {
  const state = props?.state ?? {}
  const actions = props?.actions
  const api = props?.api
  const list = state.list && typeof state.list === 'object' ? state.list : {}
  const items = Array.isArray(list.items) ? list.items : []
  const total = Number.isFinite(list.total) ? list.total : items.length
  const limit = Number.isFinite(list.limit) && list.limit > 0 ? list.limit : PAGE_SIZE
  const offset = Number.isFinite(list.offset) && list.offset >= 0 ? list.offset : 0
  const query = typeof list.q === 'string' ? list.q : ''
  const sort = SORTS.includes(list.sort) ? list.sort : 'recent'
  const mood = MOODS.includes(list.mood) ? list.mood : 'all'
  const archivedList = list.archived === true
  const tab = libraryTab(state)
  const batch = Array.isArray(state.batch) ? state.batch : []
  const filtersActive = Boolean(query) || tab !== 'all' || archivedList || Boolean(list.kind) || mood !== 'all'

  const selectionId = typeof state.selection === 'string'
    ? state.selection
    : state.selection && typeof state.selection === 'object'
      ? state.selection.id ?? null
      : null
  const detail = state.detail && typeof state.detail === 'object' ? state.detail : null
  const listItem = selectionId ? items.find((item) => item?.id === selectionId) ?? null : null
  const activeItem = detail && (!selectionId || detail.id === selectionId) ? detail : listItem
  const detailStatus = String(state.detailStatus ?? 'idle')
  const related = Array.isArray(state.related) ? state.related : []
  const relatedStatus = String(state.relatedStatus ?? 'idle')

  const listStatus = String(state.status ?? 'idle')
  const loading = listStatus === 'loading' || (listStatus === 'idle' && items.length === 0)
  const listFailed = listStatus === 'error'
  const listError = messageOf(state.error)

  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saveError, setSaveError] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false)

  useEffect(() => {
    setEditing(false)
    setDraft('')
    setSaveError('')
    setActionError('')
    setBusy(null)
    setConfirmDelete(false)
    setConfirmBatchDelete(false)
  }, [selectionId])

  /* ----- 写操作：api 直接调用（合同 §5.3）后 dispatch 冻结的低层事件 ----- */

  async function runSave() {
    if (!activeItem) return
    const text = String(draft).trim()
    if (text.length < 1 || text.length > 2000) return
    if (!api || typeof api.update !== 'function') {
      setSaveError(copy.edit.draftRetained)
      return
    }
    setBusy('save')
    setSaveError('')
    try {
      const updated = await api.update(activeItem.id, { text })
      callAction(actions, 'updateOk', updated)
      notify(actions, copy.edit.saved)
      setEditing(false)
      setDraft('')
    } catch (error) {
      // 失败保留草稿；原因附在固定文案后面。
      const reason = messageOf(error)
      setSaveError(copy.edit.draftRetained + (reason ? ' · ' + reason : ''))
    } finally {
      setBusy(null)
    }
  }

  function cancelEdit() {
    // 取消不发请求，只丢弃草稿。
    setEditing(false)
    setDraft('')
    setSaveError('')
  }

  async function togglePin(item) {
    if (!item || !api || typeof api.update !== 'function') return
    setBusy('pin')
    setActionError('')
    try {
      const updated = await api.update(item.id, { pinned: !item.pinned })
      callAction(actions, 'updateOk', updated)
      notify(actions, updated.pinned ? copy.action.pin : copy.action.unpin)
      // 「钉住」tab 里取消钉住后条目应离开当前视图，需要 shell 重新取数；其他 tab 原地更新即可。
      if (tab === 'pinned') refreshList(props)
    } catch (error) {
      setActionError(messageOf(error))
    } finally {
      setBusy(null)
    }
  }

  async function reviewItem(item) {
    if (!item || !api || typeof api.review !== 'function') return
    setBusy('review')
    setActionError('')
    try {
      await api.review([item.id])
      callAction(actions, 'reviewOk', [item.id])
      notify(actions, copy.action.review)
    } catch (error) {
      setActionError(messageOf(error))
    } finally {
      setBusy(null)
    }
  }

  async function archiveItem(item) {
    if (!item || !api || typeof api.archive !== 'function') return
    const direction = isArchived(item, list) ? 'restore' : 'archive'
    setBusy('archive')
    setActionError('')
    try {
      await api.archive([item.id], direction)
      callAction(actions, 'archiveOk', [item.id], direction)
      notify(actions, direction === 'restore' ? copy.action.restore : copy.action.archive)
    } catch (error) {
      setActionError(messageOf(error))
    } finally {
      setBusy(null)
    }
  }

  async function deleteItem(item) {
    if (!item || !api || typeof api.remove !== 'function') return
    setBusy('delete')
    setActionError('')
    try {
      const tombstone = await api.remove(item.id)
      const tombstoneId = tombstone?.tombstoneId ?? item.id
      callAction(actions, 'removeOk', { tombstoneId })
      // shell 负责渲染 toast；undoId 用于「撤销」按钮（8 秒）。
      notify(actions, copy.toast.deleted, { undoId: tombstoneId })
      setConfirmDelete(false)
    } catch (error) {
      setActionError(messageOf(error))
    } finally {
      setBusy(null)
    }
  }

  async function batchPin() {
    if (!api || typeof api.update !== 'function' || batch.length === 0) return
    setBusy('batch-pin')
    setActionError('')
    try {
      const updated = await Promise.all(batch.map((id) => api.update(id, { pinned: true })))
      for (const item of updated) callAction(actions, 'updateOk', item)
      notify(actions, copy.action.batchPin)
      callAction(actions, 'batchClear')
    } catch (error) {
      setActionError(messageOf(error))
    } finally {
      setBusy(null)
    }
  }

  async function batchArchive() {
    if (!api || typeof api.archive !== 'function' || batch.length === 0) return
    setBusy('batch-archive')
    setActionError('')
    try {
      const ids = batch.slice()
      await api.archive(ids, 'archive')
      callAction(actions, 'archiveOk', ids, 'archive')
      notify(actions, copy.action.batchArchive)
      callAction(actions, 'batchClear')
    } catch (error) {
      setActionError(messageOf(error))
    } finally {
      setBusy(null)
    }
  }

  async function batchDelete() {
    if (!api || typeof api.remove !== 'function' || batch.length === 0) return
    setBusy('batch-delete')
    setActionError('')
    try {
      const ids = batch.slice()
      for (const id of ids) {
        await api.remove(id)
        callAction(actions, 'removeOk', { tombstoneId: id })
      }
      notify(actions, copy.toast.deleted)
      callAction(actions, 'batchClear')
      setConfirmBatchDelete(false)
    } catch (error) {
      setActionError(messageOf(error))
    } finally {
      setBusy(null)
    }
  }

  /* ----- 头部工具栏 ----- */

  const onQueryChange = (event) => {
    const value = event.target.value
    if (typeof props.onQueryChange === 'function') props.onQueryChange(value)
    else callAction(actions, 'setQuery', value)
  }

  const onSortChange = (event) => {
    const value = event.target.value
    if (typeof props.onSortChange === 'function') props.onSortChange(value)
    else callAction(actions, 'setSort', value)
  }

  const onMoodChange = (value) => {
    if (typeof props.onMoodChange === 'function') props.onMoodChange(value)
    else callAction(actions, 'setMood', value)
  }

  const goPrev = () => {
    if (typeof props.onPageChange === 'function') props.onPageChange(Math.max(0, offset - limit))
    else callAction(actions, 'prevPage')
  }

  const goNext = () => {
    if (typeof props.onPageChange === 'function') props.onPageChange(offset + limit)
    else callAction(actions, 'nextPage')
  }

  const clearFilters = () => {
    if (typeof props.onClearFilter === 'function') props.onClearFilter()
    else callAction(actions, 'resetFilter')
  }

  /* ----- 列表行 ----- */

  function renderRow(item, index) {
    const id = item?.id
    if (!id) return null
    const selected = id === selectionId
    const checked = batch.includes(id)
    const retention = retentionOf(item)
    return h(
      'div',
      {
        role: 'presentation',
        key: id,
        style: { ...S.rowWrap, ...(selected ? S.rowWrapSelected : null) },
        'data-row-id': id,
      },
      h('input', {
        type: 'checkbox',
        checked,
        style: S.checkbox,
        'aria-labelledby': 'mn-row-title-' + id,
        onClick: (event) => event.stopPropagation(),
        onChange: () => callAction(actions, 'batchToggle', id),
      }),
      h(
        'div',
        {
          role: 'option',
          id: 'mn-row-' + id,
          tabIndex: -1,
          'aria-selected': selected,
          'data-id': id,
          'data-index': index,
          'data-kind': item.kind ?? '',
          style: S.option,
          onClick: () => openMemory(props, item),
        },
        h(
          'div',
          { style: S.rowTitleLine },
          h('span', { id: 'mn-row-title-' + id, style: S.rowTitle }, titleOf(item)),
          item.pinned ? h('span', { style: S.pin, role: 'img', 'aria-label': copy.action.pin }, '★') : null,
        ),
        h(
          'div',
          { style: S.rowMeta },
          h('span', null, kindLabel(item.kind)),
          h('span', { style: { ...S.mono, ...(retention < 0.3 ? S.retentionLow : null) } }, formatPercent(retention)),
          h('span', { style: S.mono }, formatTime(item.ts)),
          item.archiveAt ? h('span', null, copy.tab.archived) : null,
        ),
      ),
    )
  }

  function renderListBody() {
    if (loading && items.length === 0) {
      return h(
        'div',
        { style: S.listbox, 'aria-busy': 'true' },
        h('span', { style: S.srOnly, role: 'status', 'aria-live': 'polite' }, copy.state.loading),
        [0, 1, 2, 3, 4, 5, 6, 7].map((index) => h('div', { key: 'skeleton-' + index, style: S.skeletonRow })),
      )
    }

    if (listFailed && items.length === 0) {
      return h(
        'div',
        { style: S.listbox },
        h(
          'div',
          { style: S.error, role: 'alert' },
          h('span', null, copy.state.error + (listError ? ' · ' + listError : '')),
          h(Btn, { label: copy.action.retry, onClick: () => retryList(props) }),
        ),
      )
    }

    if (items.length === 0) {
      return h(
        'div',
        { style: S.empty },
        h('p', { style: S.muted }, copy.state.listEmpty),
        filtersActive
          ? h(Btn, { label: copy.state.clearFilter, onClick: clearFilters, variant: 'primary' })
          : null,
      )
    }

    return h(
      'div',
      {
        role: 'listbox',
        'aria-label': copy.rail.library,
        'aria-multiselectable': 'true',
        'aria-activedescendant': selectionId ? 'mn-row-' + selectionId : undefined,
        'aria-busy': loading ? 'true' : undefined,
        tabIndex: 0,
        style: S.listbox,
        'data-active-id': selectionId ?? '',
      },
      items.map(renderRow),
    )
  }

  /* ----- 详情 ----- */

  function renderEditForm(item) {
    const length = draft.length
    const trimmed = draft.trim()
    const invalid = trimmed.length < 1 || trimmed.length > 2000
    return h(
      'aside',
      { style: S.detail, 'aria-labelledby': 'mn-detail-title' },
      h(
        'div',
        { style: S.detailHead },
        h('h2', { id: 'mn-detail-title', style: S.detailTitle }, titleOf(item)),
        h('span', { style: S.detailSub }, kindLabel(item.kind)),
      ),
      h('textarea', {
        value: draft,
        maxLength: 2000,
        rows: 12,
        style: S.textarea,
        'aria-label': copy.action.edit,
        'aria-invalid': invalid ? 'true' : undefined,
        onChange: (event) => setDraft(event.target.value),
      }),
      h('span', { style: { ...S.counter, ...(invalid ? S.counterBad : null) } }, length + ' / 2000'),
      saveError ? h('p', { style: S.saveError, role: 'alert' }, saveError) : null,
      h(
        'div',
        { style: S.actions },
        h(Btn, {
          label: copy.edit.save,
          variant: 'primary',
          disabled: invalid || busy === 'save',
          onClick: runSave,
        }),
        h(Btn, { label: copy.edit.cancel, onClick: cancelEdit, disabled: busy === 'save' }),
      ),
    )
  }

  function renderEmptyDetail() {
    if (selectionId && detailStatus === 'loading') {
      return h(
        'aside',
        { style: S.detail, 'aria-live': 'polite', 'aria-busy': 'true' },
        h('p', { style: S.muted }, copy.state.loading),
      )
    }
    if (selectionId && detailStatus === 'error') {
      return h(
        'aside',
        { style: S.detail },
        h(
          'div',
          { style: S.error, role: 'alert' },
          h('span', null, copy.state.error + (messageOf(state.detailError) ? ' · ' + messageOf(state.detailError) : '')),
          h(Btn, { label: copy.action.retry, onClick: () => retryDetail(props, selectionId) }),
        ),
      )
    }
    // 未选中条目：右栏留空（copy 合同暂无「选择一条记忆」文案，见交付说明）。
    return h('aside', { style: S.detail, 'aria-label': copy.rail.library })
  }

  function renderDetail(item) {
    const retention = retentionOf(item)
    const percent = Math.round(retention * 100)
    const meterColor = retention < 0.3 ? tokens.amber : retention < 0.6 ? tokens.cyan : tokens.green
    const archived = isArchived(item, list)
    const connections = Number.isFinite(item.connections) ? item.connections : 0
    const pinLabel = item.pinned ? copy.action.unpin : copy.action.pin
    const archiveLabel = archived ? copy.action.restore : copy.action.archive

    return h(
      'aside',
      { style: S.detail, 'aria-labelledby': 'mn-detail-title' },
      h(
        'div',
        { style: S.detailHead },
        h(
          'div',
          { style: S.rowTitleLine },
          h('h2', { id: 'mn-detail-title', style: S.detailTitle }, titleOf(item)),
          item.pinned ? h('span', { style: S.pin, role: 'img', 'aria-label': copy.action.pin }, '★') : null,
        ),
        h(
          'span',
          { style: S.detailSub },
          [kindLabel(item.kind), copy.heat[item.heat] ?? '—', formatDateTime(item.ts)].join(' · '),
        ),
      ),
      actionError ? h('p', { style: S.saveError, role: 'alert' }, actionError) : null,
      h(
        'div',
        { style: S.actions },
        h(Btn, { label: pinLabel, onClick: () => togglePin(item), disabled: busy !== null, 'data-mn-action': 'pin' }),
        h(Btn, { label: copy.action.review, onClick: () => reviewItem(item), disabled: busy !== null, 'data-mn-action': 'review' }),
        h(Btn, { label: archiveLabel, onClick: () => archiveItem(item), disabled: busy !== null, 'data-mn-action': 'archive' }),
        h(Btn, { label: copy.action.edit, onClick: () => {
          setEditing(true)
          setDraft(String(item.text ?? ''))
          setSaveError('')
        }, disabled: busy !== null, 'data-mn-action': 'edit' }),
        h(Btn, {
          label: copy.action.delete,
          variant: 'danger',
          onClick: () => setConfirmDelete(true),
          disabled: busy !== null,
          'data-mn-action': 'delete',
        }),
      ),
      confirmDelete
        ? h(
            'div',
            { style: S.confirm, role: 'alertdialog', 'aria-labelledby': 'mn-delete-confirm' },
            h('p', { id: 'mn-delete-confirm', style: S.body }, copy.confirm.delete),
            h(
              'div',
              { style: S.confirmRow },
              h(Btn, {
                label: copy.action.delete,
                variant: 'danger',
                disabled: busy === 'delete',
                onClick: () => deleteItem(item),
              }),
              h(Btn, { label: copy.edit.cancel, onClick: () => setConfirmDelete(false) }),
            ),
          )
        : null,
      h('p', { style: S.body }, item.text ? String(item.text) : '—'),
      h(
        'dl',
        { style: S.metaGrid },
        h('dt', { style: S.metaLabel }, copy.detail.kind),
        h('dd', { style: S.metaValue }, kindLabel(item.kind)),
        h('dt', { style: S.metaLabel }, copy.detail.heat),
        h('dd', { style: S.metaValue }, (item.heat ? String(item.heat) + ' · ' : '') + (copy.heat[item.heat] ?? '—')),
        h('dt', { style: S.metaLabel }, copy.detail.retention),
        h(
          'dd',
          { style: S.metaValue },
          h(
            'div',
            { style: S.meterRow },
            h(
              'div',
              { style: { ...S.meter, flex: '1 1 auto' }, 'aria-hidden': 'true' },
              h('div', { style: { ...S.meterFill, width: Math.max(0, Math.min(100, percent)) + '%', background: meterColor } }),
            ),
            h('span', { style: S.mono }, formatPercent(retention)),
          ),
        ),
        h('dt', { style: S.metaLabel }, copy.detail.connections),
        h('dd', { style: S.metaValue }, String(connections)),
        h('dt', { style: S.metaLabel }, copy.detail.time),
        h('dd', { style: S.metaValue }, formatDateTime(item.ts)),
        h('dt', { style: S.metaLabel }, copy.detail.emotion),
        h('dd', { style: S.metaValue }, emotionText(item)),
        h('dt', { style: S.metaLabel }, copy.detail.who),
        h('dd', { style: S.metaValue }, item.who ? String(item.who) : '—'),
      ),
      h(
        'section',
        { style: { display: 'flex', flexDirection: 'column', gap: '6px' }, 'aria-label': copy.detail.similar },
        h('h3', { style: { ...S.metaLabel, margin: 0 } }, copy.detail.similar),
        relatedStatus === 'loading'
          ? h('p', { style: S.muted }, copy.state.loading)
          : related.length
            ? h(
                'ul',
                { style: S.similarList },
                related.slice(0, 5).map((similar) =>
                  h(
                    'li',
                    { key: similar?.id ?? titleOf(similar) },
                    h(
                      'button',
                      {
                        type: 'button',
                        style: S.similarBtn,
                        onClick: () => openMemory(props, similar),
                        'data-id': similar?.id ?? '',
                      },
                      titleOf(similar),
                    ),
                  ),
                ),
              )
            : h('p', { style: S.muted }, '—'),
      ),
    )
  }

  /* ----- 列表外壳 ----- */

  const pageStart = total === 0 ? 0 : offset + 1
  const pageEnd = Math.min(offset + items.length, total)
  const canPrev = offset > 0 && !loading
  const canNext = offset + limit < total && !loading

  return h(
    'div',
    { style: S.root },
    h(
      'section',
      { style: S.listPane, 'aria-label': copy.rail.library },
      h(
        'div',
        { style: S.toolbar },
        h('input', {
          type: 'search',
          value: query,
          style: S.search,
          'aria-label': copy.cmd.searchMemory,
          onChange: onQueryChange,
        }),
        h(
          'select',
          {
            value: sort,
            style: S.select,
            'aria-label': SORTS.map((key) => copy.sort[key]).join(' / '),
            onChange: onSortChange,
          },
          SORTS.map((key) => h('option', { key, value: key }, copy.sort[key])),
        ),
        list.degraded || state.degraded ? h('span', { style: S.degraded }, copy.state.degraded) : null,
      ),
      h(
        'div',
        { style: S.moodBar, role: 'group', 'aria-label': copy.detail.emotion },
        MOODS.map((key) => h(
          'button',
          {
            key,
            type: 'button',
            'aria-pressed': mood === key,
            style: mood === key ? { ...S.moodChip, ...S.moodChipActive } : S.moodChip,
            onClick: () => onMoodChange(key),
          },
          copy.mood[key] ?? key,
        )),
      ),
      batch.length > 0
        ? h(
            'div',
            { style: S.batchBar, role: 'region', 'aria-label': copy.rail.library },
            h('span', { style: S.batchCount }, String(batch.length)),
            h(Btn, { label: copy.action.batchArchive, onClick: batchArchive, disabled: busy !== null }),
            h(Btn, { label: copy.action.batchPin, onClick: batchPin, disabled: busy !== null }),
            h(Btn, {
              label: copy.action.batchDelete,
              variant: 'danger',
              onClick: () => setConfirmBatchDelete(true),
              disabled: busy !== null,
            }),
            h(Btn, { label: copy.edit.cancel, onClick: () => callAction(actions, 'batchClear') }),
          )
        : null,
      confirmBatchDelete
        ? h(
            'div',
            { style: { ...S.confirm, margin: '8px' }, role: 'alertdialog', 'aria-labelledby': 'mn-batch-confirm' },
            h('p', { id: 'mn-batch-confirm', style: S.body }, copy.confirm.batchDelete),
            h(
              'div',
              { style: S.confirmRow },
              h(Btn, {
                label: copy.action.delete,
                variant: 'danger',
                disabled: busy === 'batch-delete',
                onClick: batchDelete,
              }),
              h(Btn, { label: copy.edit.cancel, onClick: () => setConfirmBatchDelete(false) }),
            ),
          )
        : null,
      listFailed && items.length > 0
        ? h(
            'div',
            { style: S.error, role: 'alert' },
            h('span', null, copy.state.error + (listError ? ' · ' + listError : '')),
            h(Btn, { label: copy.action.retry, onClick: () => retryList(props) }),
          )
        : null,
      renderListBody(),
      h(
        'div',
        { style: S.pager },
        h('span', { style: S.mono }, pageStart + '–' + pageEnd + ' / ' + total),
        h(Btn, { label: '←', title: copy.sort.oldest, onClick: goPrev, disabled: !canPrev }),
        h(Btn, { label: '→', title: copy.sort.recent, onClick: goNext, disabled: !canNext }),
      ),
    ),
    editing && activeItem ? renderEditForm(activeItem) : activeItem ? renderDetail(activeItem) : renderEmptyDetail(),
  )
}

exports.LibraryView = LibraryView;
return module.exports; };
__m["views/search.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
/**
 * client/src/views/search.js — 检索台（M5a §3.1 / §4.1）
 *
 * 容器 + 语义搜索主界面：查询框（Enter 立即查，输入由 shell 250ms 防抖）、
 * 模式 radio group（hybrid/semantic/keyword，切换即重查）、分类过滤、包含归档、
 * 结果条数（8/12/20）、耗时；结果列表（名次/标题/分类/最终分/留存/命中摘要，
 * role=listbox + aria-selected，键盘 ↑↓/Enter 由 shell 绑定）。
 * 状态：idle（初始 + 最近查询）/ loading（骨架或旧结果防闪）/ success / empty /
 * error（内联错误 + 重试，保留查询与模式）/ degraded（顶栏胶囊）。
 * 子页（二级 tab）分发给 search-similar / search-dedupe / search-clusters。
 * 数据获取全部在 shell.js（AbortController 后发覆盖先发）；本视图只读 state、
 * 通过 props.actions / 回调触发变更。
 */
const { createElement, useEffect, useState } = __req("react");
const { copy } = __req("copy.js");
const { tokens } = __req("tokens.js");
const { KINDS, currentTab } = __req("state.js");
const { SearchEvidence } = __req("views/search-evidence.js");
const { SearchSimilarView } = __req("views/search-similar.js");
const { SearchDedupeView } = __req("views/search-dedupe.js");
const { SearchClustersView } = __req("views/search-clusters.js");
const { kindLabelOf, formatPercent, messageOf } = __req("components/detail.js");

const h = createElement
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

const MODES = ['hybrid', 'semantic', 'keyword']
const LIMITS = [8, 12, 20]
const RECENT_KEY = 'mn-search-recent'
const RECENT_MAX = 5

const S = {
  root: { display: 'flex', flex: '1 1 auto', gap: '12px', minHeight: 0, minWidth: 0, alignItems: 'stretch' },
  listPane: {
    display: 'flex', flexDirection: 'column', flex: '1 1 auto', minWidth: 0, minHeight: 0,
    background: tokens.panel, border: '1px solid ' + tokens.line, borderRadius: tokens.radius,
    overflow: 'hidden',
  },
  toolbar: {
    display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap',
    padding: '10px 12px', borderBottom: '1px solid ' + tokens.line,
  },
  search: {
    flex: '1 1 160px', minWidth: '140px', height: '32px', padding: '0 10px',
    background: tokens.panel2, color: tokens.text, border: '1px solid ' + tokens.line,
    borderRadius: tokens.radiusSm, font: 'inherit', fontSize: tokens.fontBody, boxSizing: 'border-box',
  },
  select: {
    height: '32px', padding: '0 8px', background: tokens.panel2, color: tokens.text,
    border: '1px solid ' + tokens.line, borderRadius: tokens.radiusSm,
    font: 'inherit', fontSize: tokens.fontSubnav,
  },
  radio: { display: 'flex', alignItems: 'center', gap: '10px', padding: '0 4px' },
  radioItem: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: tokens.fontSubnav, color: tokens.text, cursor: 'pointer' },
  radioInput: { accentColor: tokens.cyan, cursor: 'pointer' },
  checkLabel: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: tokens.fontSubnav, color: tokens.text, cursor: 'pointer' },
  checkInput: { accentColor: tokens.cyan, cursor: 'pointer' },
  statusRow: {
    display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap',
    padding: '6px 12px', color: tokens.muted, fontSize: tokens.fontSubnav,
  },
  mono: { fontFamily: MONO, fontVariantNumeric: 'tabular-nums' },
  degraded: {
    display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '3px 8px',
    border: '1px solid ' + tokens.amber, borderRadius: '999px', color: tokens.amber, fontSize: tokens.fontSubnav,
  },
  listbox: { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: '6px', outline: 'none', boxSizing: 'border-box' },
  rowWrap: {
    display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '8px 10px', margin: '0 0 4px',
    background: 'transparent', border: '1px solid transparent', borderColor: 'transparent', borderRadius: tokens.radiusSm, boxSizing: 'border-box',
  },
  rowWrapSelected: { background: tokens.panel2, borderColor: tokens.line, boxShadow: 'inset 2px 0 0 ' + tokens.cyan },
  option: { display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 auto', minWidth: 0, cursor: 'pointer', color: tokens.text },
  rowTitleLine: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px', minWidth: 0 },
  rank: { color: tokens.muted, fontSize: tokens.fontSubnav, fontFamily: MONO, flex: '0 0 auto' },
  rowTitle: { color: tokens.text, fontSize: tokens.fontBody, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
  rowMeta: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', color: tokens.muted, fontSize: tokens.fontSubnav },
  snippet: { margin: 0, color: tokens.muted, fontSize: tokens.fontSubnav, overflowWrap: 'anywhere' },
  empty: {
    margin: 'auto', padding: '32px 16px', display: 'flex', flexDirection: 'column',
    alignItems: 'center', gap: '12px', color: tokens.muted, fontSize: tokens.fontBody, textAlign: 'center',
  },
  suggestRow: { display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' },
  btn: {
    padding: '6px 12px', background: 'transparent', color: tokens.text,
    border: '1px solid ' + tokens.lineBright, borderRadius: tokens.radiusSm,
    font: 'inherit', fontSize: tokens.fontSubnav, cursor: 'pointer',
  },
  btnPrimary: { borderColor: tokens.cyan, color: tokens.cyan },
  error: {
    margin: '8px', padding: '10px 12px', border: '1px solid ' + tokens.red, borderRadius: tokens.radiusSm,
    background: tokens.panel2, color: tokens.red, fontSize: tokens.fontBody,
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap',
  },
  skeletonRow: { height: '42px', margin: '0 0 6px', background: tokens.panel2, border: '1px solid ' + tokens.line, borderRadius: tokens.radiusSm },
  idle: {
    margin: 'auto', padding: '32px 16px', display: 'flex', flexDirection: 'column',
    alignItems: 'center', gap: '12px', color: tokens.muted, fontSize: tokens.fontBody, textAlign: 'center',
  },
  recentList: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '4px' },
  recentBtn: {
    padding: '4px 10px', background: tokens.panel2, border: '1px solid ' + tokens.line,
    borderRadius: '999px', color: tokens.text, font: 'inherit', fontSize: tokens.fontSubnav, cursor: 'pointer',
  },
}

/* ---------- 最近查询（localStorage，尽力而为） ---------- */

function readRecent() {
  try {
    if (typeof localStorage === 'undefined') return []
    const raw = localStorage.getItem(RECENT_KEY)
    const list = JSON.parse(raw ?? '[]')
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string').slice(0, RECENT_MAX) : []
  } catch {
    return []
  }
}

function pushRecent(q) {
  try {
    if (typeof localStorage === 'undefined') return
    const list = readRecent().filter((x) => x !== q)
    list.unshift(q)
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX)))
  } catch {
    /* 隐私模式等场景直接放弃 */
  }
}

/**
 * 检索台容器：按二级 tab 分发。
 * @param {{ state: object, actions?: object, api?: object,
 *           onSubmitSearch?: () => void, onRefreshDedupe?: () => void,
 *           onLocate?: (id: string) => void, onSelect?: (id: string) => void,
 *           onOpen?: (id: string) => void }} props
 */
function SearchView(props) {
  const tab = currentTab(props?.state)
  if (tab === 'similar') return h(SearchSimilarView, props)
  if (tab === 'dedupe') return h(SearchDedupeView, props)
  if (tab === 'clusters') return h(SearchClustersView, props)
  return h(SearchMain, props)
}

/**
 * 语义搜索主界面：左列表 + 右证据面板。
 */
function SearchMain(props) {
  const state = props?.state ?? {}
  const actions = props?.actions
  const s = state.search ?? {}
  const items = Array.isArray(s.items) ? s.items : []
  const status = String(s.status ?? 'idle')
  const query = typeof s.q === 'string' ? s.q : ''
  const mode = MODES.includes(s.mode) ? s.mode : 'hybrid'
  const kind = typeof s.kind === 'string' ? s.kind : ''
  const includeArchived = s.includeArchived === true
  const limit = LIMITS.includes(s.limit) ? s.limit : 8
  const selectionId = typeof state.selection === 'string' ? state.selection : null

  const [recent, setRecent] = useState([])
  useEffect(() => { setRecent(readRecent()) }, [])

  const selectedItem = selectionId ? items.find((it) => it?.id === selectionId) ?? null : null
  const selectedRank = selectedItem ? items.indexOf(selectedItem) + 1 : null
  const loading = status === 'loading'

  function set(patch) {
    if (typeof actions?.searchSet === 'function') actions.searchSet(patch)
  }

  function submit() {
    const q = String(s.q ?? '').trim()
    if (q) pushRecent(q)
    setRecent(readRecent())
    if (typeof props.onSubmitSearch === 'function') props.onSubmitSearch()
  }

  function onQueryKeyDown(event) {
    if (event.key === 'Enter') {
      event.preventDefault()
      submit()
    }
  }

  function selectItem(item) {
    const id = item?.id
    if (!id) return
    if (typeof props.onSelect === 'function') props.onSelect(id)
    else if (typeof actions?.select === 'function') actions.select(id)
  }

  function openDetail(id) {
    if (typeof props.onOpen === 'function') props.onOpen(id)
    else if (typeof actions?.navigate === 'function') actions.navigate('library', null, id)
  }

  function locate(id) {
    if (typeof props.onLocate === 'function') props.onLocate(id)
  }

  /* ----- 空结果的三个建议（M5a-A3/A9） ----- */
  function renderEmpty() {
    return h(
      'div',
      { style: S.empty },
      h('p', { style: { margin: 0 } }, copy.search.empty),
      h(
        'div',
        { style: S.suggestRow },
        h('button', {
          type: 'button', style: { ...S.btn, ...S.btnPrimary },
          onClick: () => {
            const input = document.getElementById('mn-search-input')
            if (input && typeof input.focus === 'function') input.focus()
          },
        }, copy.search.suggestRephrase),
        h('button', {
          type: 'button', style: S.btn,
          onClick: () => set({ mode: 'keyword' }),
        }, copy.search.suggestKeyword),
        h('button', {
          type: 'button', style: S.btn,
          onClick: () => set({ kind: '', includeArchived: true }),
        }, copy.search.suggestLoosen),
      ),
    )
  }

  function renderRow(item, index) {
    const id = item?.id
    if (!id) return null
    const selected = id === selectionId
    return h(
      'div',
      { role: 'presentation', key: id, style: { ...S.rowWrap, ...(selected ? S.rowWrapSelected : null) } },
      h('span', { style: S.rank }, String(index + 1)),
      h(
        'div',
        {
          role: 'option', id: 'mn-search-row-' + id, tabIndex: -1, 'aria-selected': selected,
          'data-id': id, 'data-index': index, style: S.option, onClick: () => selectItem(item),
        },
        h(
          'div',
          { style: S.rowTitleLine },
          h('span', { id: 'mn-search-row-title-' + id, style: S.rowTitle },
            kindLabelOf(item.kind) ? '[' + kindLabelOf(item.kind) + '] ' + (item.title ?? '') : (item.title ?? '')),
          Number.isFinite(item.score) ? h('span', { style: S.mono }, item.score.toFixed(2)) : null,
        ),
        h(
          'div',
          { style: S.rowMeta },
          h('span', { style: S.mono }, copy.detail.retention + ' ' + formatPercent(item.retention)),
          Array.isArray(item.matchedTerms) && item.matchedTerms.length
            ? h('span', null, copy.search.evidence.matched + ' ' + item.matchedTerms.join('、'))
            : h('span', null, copy.search.noHit),
        ),
        item.snippet ? h('p', { style: S.snippet }, String(item.snippet)) : null,
      ),
    )
  }

  function renderListBody() {
    if (status === 'idle' && !query.trim()) {
      return h(
        'div',
        { style: S.idle },
        h('p', { style: { margin: 0 } }, copy.search.initial),
        recent.length
          ? h(
              'div',
              null,
              h('p', { style: { margin: 0, fontSize: tokens.fontSubnav } }, copy.search.recent),
              h(
                'ul',
                { style: S.recentList },
                recent.map((q) =>
                  h('li', { key: q },
                    h('button', {
                      type: 'button', style: S.recentBtn,
                      onClick: () => { set({ q }); props.onSubmitSearch?.() },
                    }, q)),
                ),
              ),
            )
          : null,
      )
    }
    if (loading && items.length === 0) {
      return h(
        'div',
        { style: S.listbox, 'aria-busy': 'true' },
        [0, 1, 2, 3, 4, 5, 6, 7].map((index) => h('div', { key: 'skeleton-' + index, style: S.skeletonRow })),
      )
    }
    if (status === 'error' && items.length === 0) {
      return h(
        'div',
        { style: S.listbox },
        h(
          'div',
          { style: S.error, role: 'alert' },
          h('span', null, copy.state.error + (s.error ? ' · ' + s.error : '')),
          h('button', { type: 'button', style: { ...S.btn, ...S.btnPrimary }, onClick: submit }, copy.action.retry),
        ),
      )
    }
    if (status === 'empty') {
      return h('div', { style: S.listbox }, renderEmpty())
    }
    return h(
      'div',
      {
        role: 'listbox', 'aria-label': copy.rail.search,
        'aria-activedescendant': selectionId ? 'mn-search-row-' + selectionId : undefined,
        'aria-busy': loading ? 'true' : undefined,
        tabIndex: 0, style: S.listbox, 'data-active-id': selectionId ?? '',
      },
      items.map(renderRow),
    )
  }

  const modeEffective = typeof s.modeEffective === 'string' && s.modeEffective !== mode ? s.modeEffective : null

  return h(
    'div',
    { style: S.root },
    h(
      'section',
      { style: S.listPane, 'aria-label': copy.rail.search },
      h(
        'div',
        { style: S.toolbar },
        h('input', {
          type: 'search', id: 'mn-search-input', value: query, style: S.search,
          placeholder: copy.search.placeholder, 'aria-label': copy.search.queryLabel,
          onChange: (event) => set({ q: event.target.value }),
          onKeyDown: onQueryKeyDown,
        }),
        h(
          'div',
          { role: 'radiogroup', 'aria-label': copy.search.modeLabel, style: S.radio },
          MODES.map((m) =>
            h(
              'label',
              { key: m, style: S.radioItem },
              h('input', {
                type: 'radio', name: 'mn-search-mode', value: m,
                checked: mode === m, style: S.radioInput,
                onChange: () => set({ mode: m }),
              }),
              copy.search.modes[m],
            ),
          ),
        ),
        h(
          'select',
          {
            value: kind, style: S.select, 'aria-label': copy.search.kindLabel,
            onChange: (event) => set({ kind: event.target.value }),
          },
          h('option', { value: '' }, copy.search.allKinds),
          KINDS.map((k) => h('option', { key: k, value: k }, k)),
        ),
        h(
          'label',
          { style: S.checkLabel },
          h('input', {
            type: 'checkbox', checked: includeArchived, style: S.checkInput,
            onChange: (event) => set({ includeArchived: event.target.checked }),
          }),
          copy.search.includeArchived,
        ),
        h(
          'select',
          {
            value: limit, style: S.select, 'aria-label': copy.search.limitLabel,
            onChange: (event) => set({ limit: Number(event.target.value) }),
          },
          LIMITS.map((n) => h('option', { key: n, value: n }, String(n))),
        ),
      ),
      h(
        'div',
        { style: S.statusRow },
        loading ? h('span', { role: 'status' }, copy.search.loading) : null,
        items.length ? h('span', { style: S.mono }, items.length + ' ' + copy.search.count) : null,
        Number.isFinite(s.tookMs) && status !== 'idle' ? h('span', { style: S.mono }, copy.search.took + ' ' + s.tookMs + 'ms') : null,
        modeEffective ? h('span', { style: S.mono }, copy.search.modes[modeEffective]) : null,
        s.degraded ? h('span', { style: S.degraded }, copy.state.degraded) : null,
      ),
      renderListBody(),
    ),
    status === 'idle' && !query.trim()
      ? null
      : h(SearchEvidence, {
        item: selectedItem,
        rank: selectedRank,
        onLocate: locate,
        onOpen: openDetail,
      }),
  )
}

exports.SearchView = SearchView;
return module.exports; };
__m["views/search-evidence.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
/**
 * client/src/views/search-evidence.js — 证据面板（M5a §3.1 / §4.4）
 *
 * 数据源：POST /api/search 的单条结果（M3 冻结字段，前端不改写、why 只换行）。
 * 四条分数：语义(青)/关键词(琥珀)/留存(紫)/重要度(灰青)；
 * 条宽 = 分数×100%，数值同时显示（颜色不是唯一信息载体）。
 * 某项为 0 时显示 0 与「未命中」，不隐藏。
 * 动作：在星图定位（nebula:open-map）/ 打开详情 / 复制正文。
 */
const { createElement, useState } = __req("react");
const { copy } = __req("copy.js");
const { tokens } = __req("tokens.js");
const { titleOf, kindLabelOf, formatDateTime, messageOf } = __req("components/detail.js");

const h = createElement
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

const MODES = ['hybrid', 'semantic', 'keyword']

const S = {
  panel: {
    flex: '0 0 420px',
    width: '420px',
    maxWidth: '100%',
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
    background: tokens.panel,
    border: '1px solid ' + tokens.line,
    borderRadius: tokens.radius,
    padding: '16px',
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
  },
  head: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 },
  titleLine: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px', minWidth: 0 },
  title: { margin: 0, color: tokens.text, fontSize: tokens.fontTitle, lineHeight: 1.35, overflowWrap: 'anywhere' },
  sub: { color: tokens.muted, fontSize: tokens.fontSubnav, fontFamily: MONO, fontVariantNumeric: 'tabular-nums' },
  actions: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
  btn: {
    padding: '6px 12px', background: 'transparent', color: tokens.text,
    border: '1px solid ' + tokens.lineBright, borderRadius: tokens.radiusSm,
    font: 'inherit', fontSize: tokens.fontSubnav, cursor: 'pointer',
  },
  btnPrimary: { borderColor: tokens.cyan, color: tokens.cyan },
  btnDisabled: { opacity: 0.55, cursor: 'default' },
  barRow: { display: 'flex', alignItems: 'center', gap: '10px' },
  barLabel: { color: tokens.muted, fontSize: tokens.fontSubnav, flex: '0 0 56px' },
  barTrack: {
    flex: '1 1 auto', height: '8px', background: tokens.line,
    borderRadius: '999px', overflow: 'hidden',
  },
  barFill: { height: '100%', borderRadius: '999px', transition: 'width ' + tokens.motionView + ' ease' },
  barValue: { color: tokens.text, fontSize: tokens.fontSubnav, fontFamily: MONO, fontVariantNumeric: 'tabular-nums', flex: '0 0 auto' },
  miss: { color: tokens.muted },
  chips: { display: 'flex', flexWrap: 'wrap', gap: '6px' },
  chip: {
    padding: '2px 9px', borderRadius: '999px', fontSize: tokens.fontSubnav,
    border: '1px solid ' + tokens.line, color: tokens.amber, background: tokens.panel2,
  },
  why: {
    margin: 0, padding: '10px 12px', border: '1px solid ' + tokens.line,
    borderRadius: tokens.radiusSm, background: tokens.panel2,
    color: tokens.text, fontSize: tokens.fontBody, lineHeight: tokens.lineBody,
    whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
  },
  body: {
    margin: 0, color: tokens.text, fontSize: tokens.fontBody, lineHeight: tokens.lineBody,
    whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
  },
  note: { color: tokens.muted, fontSize: tokens.fontSubnav, margin: 0 },
  muted: { color: tokens.muted, fontSize: tokens.fontBody, margin: 0, padding: '24px 0', textAlign: 'center' },
}

function clamp01(value) {
  return Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0))
}

/** 分数条：条宽 + 数值双载体；0 分附「未命中」。 */
function ScoreBar({ label, value, color }) {
  const missing = !Number.isFinite(value) || value <= 0
  const pct = Math.round(clamp01(value) * 100)
  return h(
    'div',
    { style: S.barRow },
    h('span', { style: S.barLabel }, label),
    h('div', { style: S.barTrack, 'aria-hidden': 'true' },
      h('div', { style: { ...S.barFill, width: pct + '%', background: color } })),
    h(
      'span',
      { style: S.barValue },
      clamp01(value).toFixed(2),
      missing ? h('span', { style: S.miss }, ' · ' + copy.search.evidence.matchedNone) : null,
    ),
  )
}

/**
 * 证据面板。
 * @param {{ item: object, rank?: number, onLocate?: (id: string) => void,
 *           onOpen?: (id: string) => void }} props
 */
function SearchEvidence({ item, rank, onLocate, onOpen }) {
  const [copied, setCopied] = useState(null) // null | 'ok' | 'fail'

  if (!item || typeof item !== 'object') {
    return h('aside', { style: S.panel, 'aria-label': copy.search.evidence.title },
      h('p', { style: S.muted }, copy.search.evidence.title))
  }

  const e = copy.search.evidence
  const matched = Array.isArray(item.matchedTerms) ? item.matchedTerms.filter(Boolean) : []

  async function copyBody() {
    const text = String(item.text ?? '')
    setCopied(null)
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text)
      } else {
        throw new Error('clipboard unavailable')
      }
      setCopied('ok')
    } catch (error) {
      void error
      setCopied('fail')
    }
  }

  return h(
    'aside',
    { style: S.panel, 'aria-label': e.title, 'aria-live': 'polite' },
    h(
      'div',
      { style: S.head },
      h(
        'div',
        { style: S.titleLine },
        h('h2', { id: 'mn-evidence-title', style: S.title }, titleOf(item)),
        rank ? h('span', { style: S.sub }, copy.search.rank + ' ' + rank) : null,
      ),
      h(
        'span',
        { style: S.sub },
        [kindLabelOf(item.kind), formatDateTime(item.ts), copy.search.finalScore + ' ' + clamp01(item.score).toFixed(2)].join(' · '),
      ),
    ),
    h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
      h(ScoreBar, { label: e.semantic, value: item.semantic, color: tokens.cyan }),
      h(ScoreBar, { label: e.keyword, value: item.keyword, color: tokens.amber }),
      h(ScoreBar, { label: e.retention, value: item.retention, color: tokens.violet }),
      h(ScoreBar, { label: e.importance, value: item.importance, color: tokens.muted }),
    ),
    h(
      'div',
      { style: S.chips },
      matched.length
        ? matched.map((term, index) => h('span', { key: index, style: S.chip }, term))
        : h('span', { style: { ...S.chip, color: tokens.muted } }, e.matchedNone),
    ),
    h(
      'p',
      { style: S.sub },
      e.vectorRank + ' ' + (item.vectorRank ?? '—') + ' · ' + e.keywordRank + ' ' + (item.keywordRank ?? '—'),
    ),
    h('p', { style: S.why }, item.why ? String(item.why) : '—'),
    h(
      'div',
      { style: S.actions },
      h('button', {
        type: 'button', style: { ...S.btn, ...S.btnPrimary },
        onClick: () => onLocate?.(item.id),
        'data-mn-action': 'locate',
      }, copy.search.action.locate),
      h('button', {
        type: 'button', style: S.btn,
        onClick: () => onOpen?.(item.id),
        'data-mn-action': 'open-detail',
      }, copy.search.action.openDetail),
      h('button', {
        type: 'button', style: S.btn, onClick: copyBody,
        'data-mn-action': 'copy-body',
      }, copy.search.action.copy),
    ),
    copied === 'ok' ? h('p', { style: S.note, role: 'status' }, copy.search.action.copied) : null,
    copied === 'fail' ? h('p', { style: S.note, role: 'alert' }, copy.search.action.copyFailed) : null,
    h('h3', { style: { ...S.sub, margin: 0 } }, e.body),
    h('p', { style: S.body }, item.text ? String(item.text) : '—'),
  )
}

{ MODES }

exports.SearchEvidence = SearchEvidence; exports.MODES = MODES;
return module.exports; };
__m["components/detail.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
/**
 * client/src/components/detail.js — 记忆条目详情（M5a 拥有；M4 同口径；M5b 只读复用）
 *
 * 只读详情：标题/分类/重要度/时间、留存进度条（数值+颜色双载体）、正文全文、
 * 相似记忆列表。编辑/删除等写操作不在本组件——那是记忆库视图（M4）的事。
 * 消费方：M5a 相似记忆子页（锚点详情）；M5b 星图节点详情。
 * 文案走 copy、颜色/间距走 tokens；留存口径镜像 lib/search.js（客户端只读展示）。
 */
const { createElement } = __req("react");
const { copy } = __req("copy.js");
const { tokens } = __req("tokens.js");

const h = createElement
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

const KIND_COPY_KEY = Object.freeze({
  知识: 'knowledge', 印象: 'impression', 对话: 'conversation', 事件: 'event', 日记: 'diary',
})

const DAY = 86400000
const HALF_LIFE = Object.freeze({ 1: 30, 2: 12, 3: 6 })
const EVENT_HALF_LIFE = 3
const EMOTION_HALF_LIFE = 90
const RETENTION_CAP = 1.15

function stabilityOf(memory) {
  if (Number.isFinite(memory?.stability) && memory.stability > 0) return memory.stability
  const emotion = Array.isArray(memory?.emotion) ? memory.emotion : []
  if (emotion.some((mark) => (mark?.w ?? 0) >= 3)) return EMOTION_HALF_LIFE
  if (memory?.kind === '事件') return EVENT_HALF_LIFE
  return HALF_LIFE[memory?.heat] ?? HALF_LIFE[2]
}

function boostOf(memory) {
  return 0.5 * (1 - Math.exp(-((memory?.boosts ?? 0)) / 4))
}

/** 镜像 lib/search.js 的 retentionOf 口径（不跨层 import）。 */
function retentionOf(memory, now = Date.now()) {
  const stability = stabilityOf(memory)
  const ageDays = (now - (memory?.lastSeenAt ?? memory?.ts ?? now)) / DAY
  if (memory?.pinned) {
    return Math.min(RETENTION_CAP, Math.max(0.95, Math.exp(-ageDays / stability) + boostOf(memory)))
  }
  const halfLife = stability * (Number.isFinite(memory?.weight) ? 0.5 + 1.5 * memory.weight : 1)
  return Math.min(RETENTION_CAP, Math.exp(-ageDays / halfLife) + boostOf(memory))
}

/** 记忆标题：title 优先，否则正文前 20 字。 */
function titleOf(memory) {
  if (memory?.title) return String(memory.title)
  return Array.from(String(memory?.text ?? '')).slice(0, 20).join('')
}

/** 分类中文标签（走 copy.tab）。 */
function kindLabelOf(kind) {
  if (!kind) return '—'
  const key = KIND_COPY_KEY[kind]
  return key ? copy.tab[key] : String(kind)
}

/** 时间格式化（zh-CN 全量）。 */
function formatDateTime(ts) {
  const value = Number(ts)
  if (!Number.isFinite(value)) return '—'
  try { return new Date(value).toLocaleString('zh-CN') } catch { return '—' }
}

/** 百分比（留存等 0~1 值）。 */
function formatPercent(ratio) {
  if (!Number.isFinite(ratio)) return '—'
  return Math.round(ratio * 100) + '%'
}

/** 错误 → 可展示文案。 */
function messageOf(error) {
  if (!error) return ''
  if (typeof error === 'string') return error
  if (typeof error.message === 'string' && error.message) return error.message
  return String(error)
}

const S = {
  detail: {
    flex: '0 0 420px',
    width: '420px',
    maxWidth: '100%',
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
    background: tokens.panel,
    border: '1px solid ' + tokens.line,
    borderRadius: tokens.radius,
    padding: '16px',
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
  },
  detailHead: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 },
  detailTitle: {
    margin: 0, color: tokens.text, fontSize: tokens.fontTitle, lineHeight: 1.35, overflowWrap: 'anywhere',
  },
  detailSub: { color: tokens.muted, fontSize: tokens.fontSubnav, fontFamily: MONO, fontVariantNumeric: 'tabular-nums' },
  body: {
    margin: 0, color: tokens.text, fontSize: tokens.fontBody, lineHeight: tokens.lineBody,
    whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
  },
  metaGrid: { display: 'grid', gridTemplateColumns: '76px minmax(0, 1fr)', gap: '8px 12px', margin: 0 },
  metaLabel: { color: tokens.muted, fontSize: tokens.fontSubnav },
  metaValue: { margin: 0, color: tokens.text, fontSize: tokens.fontSubnav, overflowWrap: 'anywhere' },
  meter: { height: '6px', background: tokens.line, borderRadius: '999px', overflow: 'hidden', marginTop: '4px' },
  meterFill: { height: '100%', borderRadius: '999px' },
  meterRow: { display: 'flex', alignItems: 'center', gap: '8px' },
  mono: { fontFamily: MONO, fontVariantNumeric: 'tabular-nums' },
  pin: { color: tokens.cyan, flex: '0 0 auto' },
  similarList: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '4px' },
  similarBtn: {
    width: '100%', textAlign: 'left', padding: '6px 8px', background: tokens.panel2,
    border: '1px solid ' + tokens.line, borderRadius: tokens.radiusSm, color: tokens.text,
    font: 'inherit', fontSize: tokens.fontSubnav, cursor: 'pointer',
    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  },
}

/** 头部：标题（含钉住星标）+ 分类/重要度/时间。 */
function DetailHead({ item }) {
  return h(
    'div',
    { style: S.detailHead },
    h(
      'div',
      { style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px', minWidth: 0 } },
      h('h2', { id: 'mn-detail-title-' + (item?.id ?? 'x'), style: S.detailTitle }, titleOf(item)),
      item?.pinned ? h('span', { style: S.pin, role: 'img', 'aria-label': copy.action.pin }, '★') : null,
    ),
    h(
      'span',
      { style: S.detailSub },
      [kindLabelOf(item?.kind), copy.heat[item?.heat] ?? '—', formatDateTime(item?.ts)].join(' · '),
    ),
  )
}

/** 元信息表：分类/重要度/留存（进度条）/连接数/时间/情绪/相关人。 */
function DetailMeta({ item }) {
  const retention = retentionOf(item)
  const percent = Math.round(Math.min(115, Math.max(0, retention * 100)))
  const meterColor = retention < 0.3 ? tokens.amber : retention < 0.6 ? tokens.cyan : tokens.green
  const connections = Number.isFinite(item?.connections) ? item.connections : 0
  const marks = Array.isArray(item?.emotion) ? item.emotion : []
  const emotionParts = marks
    .map((mark) => {
      if (typeof mark === 'string') return mark
      if (!mark || typeof mark !== 'object') return ''
      return mark.label ?? mark.name ?? mark.type ?? (Number.isFinite(mark.w) ? String(mark.w) : '')
    })
    .filter(Boolean)
  return h(
    'dl',
    { style: S.metaGrid },
    h('dt', { style: S.metaLabel }, copy.detail.kind),
    h('dd', { style: S.metaValue }, kindLabelOf(item?.kind)),
    h('dt', { style: S.metaLabel }, copy.detail.heat),
    h('dd', { style: S.metaValue }, (item?.heat ? String(item.heat) + ' · ' : '') + (copy.heat[item?.heat] ?? '—')),
    h('dt', { style: S.metaLabel }, copy.detail.retention),
    h(
      'dd',
      { style: S.metaValue },
      h(
        'div',
        { style: S.meterRow },
        h('div', { style: { ...S.meter, flex: '1 1 auto' }, 'aria-hidden': 'true' },
          h('div', { style: { ...S.meterFill, width: percent + '%', background: meterColor } })),
        h('span', { style: S.mono }, formatPercent(retention)),
      ),
    ),
    h('dt', { style: S.metaLabel }, copy.detail.connections),
    h('dd', { style: S.metaValue }, String(connections)),
    h('dt', { style: S.metaLabel }, copy.detail.time),
    h('dd', { style: S.metaValue }, formatDateTime(item?.ts)),
    h('dt', { style: S.metaLabel }, copy.detail.emotion),
    h('dd', { style: S.metaValue }, emotionParts.length ? emotionParts.join('、') : '—'),
    h('dt', { style: S.metaLabel }, copy.detail.who),
    h('dd', { style: S.metaValue }, item?.who ? String(item.who) : '—'),
  )
}

/** 正文全文（保留换行）。 */
function DetailBody({ item }) {
  return h('p', { style: S.body }, item?.text ? String(item.text) : '—')
}

/** 相似记忆列表（点击打开）。 */
function SimilarList({ items, onOpen }) {
  const list = Array.isArray(items) ? items.slice(0, 5) : []
  if (!list.length) return h('p', { style: { ...S.metaValue, margin: 0 } }, '—')
  return h(
    'ul',
    { style: S.similarList },
    list.map((similar) =>
      h(
        'li',
        { key: similar?.id ?? titleOf(similar) },
        h('button', {
          type: 'button', style: S.similarBtn, onClick: () => onOpen?.(similar),
          'data-id': similar?.id ?? '',
        }, titleOf(similar)),
      ),
    ),
  )
}

/**
 * 组合的只读详情。header / footer 是调用方插入的 ReactNode（动作条、分数条等）。
 * @param {{ item: object, related?: object[], onOpen?: (item: object) => void,
 *           header?: object, footer?: object, ariaLabel?: string }} props
 */
function MemoryDetail({ item, related, onOpen, header, footer, ariaLabel }) {
  if (!item || typeof item !== 'object') return null
  return h(
    'aside',
    { style: S.detail, 'aria-label': ariaLabel ?? copy.rail.library, 'aria-labelledby': 'mn-detail-title-' + (item.id ?? 'x') },
    h(DetailHead, { item }),
    header ?? null,
    h(DetailBody, { item }),
    h(DetailMeta, { item }),
    related
      ? h(
          'section',
          { style: { display: 'flex', flexDirection: 'column', gap: '6px' }, 'aria-label': copy.detail.similar },
          h('h3', { style: { ...S.metaLabel, margin: 0 } }, copy.detail.similar),
          h(SimilarList, { items: related, onOpen }),
        )
      : null,
    footer ?? null,
  )
}

exports.retentionOf = retentionOf; exports.titleOf = titleOf; exports.kindLabelOf = kindLabelOf; exports.formatDateTime = formatDateTime; exports.formatPercent = formatPercent; exports.messageOf = messageOf; exports.DetailHead = DetailHead; exports.DetailMeta = DetailMeta; exports.DetailBody = DetailBody; exports.SimilarList = SimilarList; exports.MemoryDetail = MemoryDetail;
return module.exports; };
__m["views/search-similar.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
/**
 * client/src/views/search-similar.js — 相似记忆子页（M5a §3.2）
 *
 * 锚点 = 当前选中记忆（state.selection，详情与近邻由 shell 的既有 effect 加载：
 * api.item + api.related）。无选中时提示，并可从语义搜索结果里快速挑一条。
 * 近邻条目动作：打开（跳记忆库详情）、在图里定位（nebula:open-map）。
 */
const { createElement } = __req("react");
const { copy } = __req("copy.js");
const { tokens } = __req("tokens.js");
const { MemoryDetail, titleOf, kindLabelOf, messageOf, formatDateTime } = __req("components/detail.js");

const h = createElement
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

const S = {
  root: { display: 'flex', flex: '1 1 auto', gap: '12px', minHeight: 0, minWidth: 0, alignItems: 'stretch' },
  pickPane: {
    flex: '1 1 auto', minWidth: 0, background: tokens.panel,
    border: '1px solid ' + tokens.line, borderRadius: tokens.radius,
    padding: '16px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '10px',
  },
  hint: { color: tokens.muted, fontSize: tokens.fontBody, margin: 0 },
  pickTitle: { color: tokens.text, fontSize: tokens.fontBody, margin: 0, fontWeight: 600 },
  pickList: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '6px' },
  pickBtn: {
    width: '100%', textAlign: 'left', padding: '8px 10px', background: tokens.panel2,
    border: '1px solid ' + tokens.line, borderRadius: tokens.radiusSm, color: tokens.text,
    font: 'inherit', fontSize: tokens.fontSubnav, cursor: 'pointer',
    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  },
  listPane: {
    flex: '1 1 auto', minWidth: 0, background: tokens.panel,
    border: '1px solid ' + tokens.line, borderRadius: tokens.radius,
    padding: '16px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '10px',
  },
  listTitle: { color: tokens.text, fontSize: tokens.fontBody, margin: 0, fontWeight: 600 },
  row: {
    padding: '10px 12px', background: tokens.panel2,
    border: '1px solid ' + tokens.line, borderRadius: tokens.radiusSm,
    display: 'flex', flexDirection: 'column', gap: '6px',
  },
  rowTitleLine: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px', minWidth: 0 },
  rowTitle: { color: tokens.text, fontSize: tokens.fontBody, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
  rowMeta: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', color: tokens.muted, fontSize: tokens.fontSubnav },
  mono: { fontFamily: MONO, fontVariantNumeric: 'tabular-nums' },
  snippet: { margin: 0, color: tokens.muted, fontSize: tokens.fontSubnav, overflowWrap: 'anywhere' },
  actions: { display: 'flex', gap: '8px' },
  btn: {
    padding: '5px 10px', background: 'transparent', color: tokens.text,
    border: '1px solid ' + tokens.lineBright, borderRadius: tokens.radiusSm,
    font: 'inherit', fontSize: tokens.fontSubnav, cursor: 'pointer',
  },
  btnPrimary: { borderColor: tokens.cyan, color: tokens.cyan },
  skeletonRow: { height: '52px', background: tokens.panel2, border: '1px solid ' + tokens.line, borderRadius: tokens.radiusSm },
  error: {
    margin: '8px 0', padding: '10px 12px', border: '1px solid ' + tokens.red,
    borderRadius: tokens.radiusSm, background: tokens.panel2, color: tokens.red, fontSize: tokens.fontBody,
  },
  empty: { margin: 'auto', color: tokens.muted, fontSize: tokens.fontBody, textAlign: 'center', padding: '24px 0' },
}

/**
 * 相似记忆子页。
 * @param {{ state: object, actions?: object, onOpen?: (id: string) => void,
 *           onLocate?: (id: string) => void }} props
 */
function SearchSimilarView(props) {
  const state = props?.state ?? {}
  const actions = props?.actions
  const selectionId = typeof state.selection === 'string' ? state.selection : null
  const detail = state.detail && typeof state.detail === 'object' ? state.detail : null
  const related = Array.isArray(state.related) ? state.related : []
  const relatedStatus = String(state.relatedStatus ?? 'idle')
  const relatedError = messageOf(state.relatedError)
  const searchItems = Array.isArray(state.search?.items) ? state.search.items : []

  const anchor = detail && (!selectionId || detail.id === selectionId) ? detail : null

  function pick(id) {
    if (typeof props.onSelect === 'function') props.onSelect(id)
    else if (typeof actions?.select === 'function') actions.select(id)
  }

  function open(id) {
    if (typeof props.onOpen === 'function') props.onOpen(id)
    else if (typeof actions?.navigate === 'function') actions.navigate('library', null, id)
  }

  if (!selectionId) {
    return h(
      'div',
      { style: S.pickPane, 'aria-label': copy.tab.similar },
      h('p', { style: S.hint }, copy.search.similar.pickFirst),
      searchItems.length
        ? h(
            'div',
            null,
            h('p', { style: S.pickTitle }, copy.rail.search),
            h(
              'ul',
              { style: S.pickList },
              searchItems.slice(0, 8).map((item) =>
                h(
                  'li',
                  { key: item?.id },
                  h('button', { type: 'button', style: S.pickBtn, onClick: () => pick(item.id) },
                    '[' + (item.kind ?? '') + '] ' + titleOf(item)),
                ),
              ),
            ),
          )
        : null,
    )
  }

  return h(
    'div',
    { style: S.root },
    anchor
      ? h(MemoryDetail, { item: anchor, ariaLabel: copy.tab.similar })
      : h(
          'aside',
          { style: S.pickPane, 'aria-busy': 'true' },
          relatedStatus === 'loading' ? h('p', { style: S.hint }, copy.state.loading) : null,
        ),
    h(
      'section',
      { style: S.listPane, 'aria-label': copy.detail.similar },
      h('p', { style: S.listTitle }, copy.detail.similar),
      relatedStatus === 'loading'
        ? [0, 1, 2, 3, 4].map((index) => h('div', { key: 'skeleton-' + index, style: S.skeletonRow }))
        : relatedStatus === 'error'
          ? h('div', { style: S.error, role: 'alert' }, copy.state.error + (relatedError ? ' · ' + relatedError : ''))
          : related.length
            ? related.slice(0, 5).map((neighbor) => h(
                'div',
                { key: neighbor?.id, style: S.row },
                h(
                  'div',
                  { style: S.rowTitleLine },
                  h('span', { style: S.rowTitle }, titleOf(neighbor)),
                  Number.isFinite(neighbor?.semantic)
                    ? h('span', { style: S.mono }, neighbor.semantic.toFixed(2))
                    : null,
                ),
                h(
                  'div',
                  { style: S.rowMeta },
                  h('span', null, kindLabelOf(neighbor?.kind)),
                  h('span', { style: S.mono }, formatDateTime(neighbor?.ts)),
                ),
                neighbor?.snippet ? h('p', { style: S.snippet }, String(neighbor.snippet)) : null,
                h(
                  'div',
                  { style: S.actions },
                  h('button', {
                    type: 'button', style: S.btn,
                    onClick: () => open(neighbor.id),
                    'data-id': neighbor?.id ?? '',
                  }, copy.search.action.openDetail),
                  h('button', {
                    type: 'button', style: { ...S.btn, ...S.btnPrimary },
                    onClick: () => props.onLocate?.(neighbor.id),
                  }, copy.search.action.locate),
                ),
              ))
            : h('p', { style: S.empty }, copy.search.similar.empty),
    ),
  )
}

exports.SearchSimilarView = SearchSimilarView;
return module.exports; };
__m["views/search-dedupe.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
/**
 * client/src/views/search-dedupe.js — 去重建议子页（M5a §3.2 / §4.5）
 *
 * 数据：GET /api/dedupe/preview 的候选对（余弦 ≥0.92；预览不写库）。
 * 每对可并排预览两条正文；合并前显示保留 id / 删除条数 / 备份提示；
 * 合并中按钮 loading、禁止重复提交；失败保留预览并显示服务端原因。
 * 合并 = POST /api/dedupe/merge（服务端备份 + 原子写，每次一组）。
 */
const { createElement, useState } = __req("react");
const { copy } = __req("copy.js");
const { tokens } = __req("tokens.js");
const { messageOf } = __req("components/detail.js");

const h = createElement
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

const S = {
  root: {
    flex: '1 1 auto', minWidth: 0, background: tokens.panel,
    border: '1px solid ' + tokens.line, borderRadius: tokens.radius,
    padding: '16px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px',
  },
  head: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' },
  title: { color: tokens.text, fontSize: tokens.fontTitle, margin: 0, fontWeight: 600 },
  actions: { display: 'flex', gap: '8px' },
  btn: {
    padding: '6px 12px', background: 'transparent', color: tokens.text,
    border: '1px solid ' + tokens.lineBright, borderRadius: tokens.radiusSm,
    font: 'inherit', fontSize: tokens.fontSubnav, cursor: 'pointer',
  },
  btnPrimary: { borderColor: tokens.cyan, color: tokens.cyan },
  btnDanger: { borderColor: tokens.red, color: tokens.red },
  btnDisabled: { opacity: 0.55, cursor: 'default' },
  pair: {
    border: '1px solid ' + tokens.line, borderRadius: tokens.radiusSm,
    background: tokens.panel2, padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px',
  },
  pairTitleLine: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  pairTitle: { color: tokens.text, fontSize: tokens.fontBody, fontWeight: 600, overflowWrap: 'anywhere' },
  pairMeta: { display: 'flex', gap: '10px', color: tokens.muted, fontSize: tokens.fontSubnav, flexWrap: 'wrap' },
  mono: { fontFamily: MONO, fontVariantNumeric: 'tabular-nums' },
  cyan: { color: tokens.cyan },
  previews: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '10px' },
  preview: {
    padding: '10px 12px', background: tokens.panel, border: '1px solid ' + tokens.line,
    borderRadius: tokens.radiusSm, display: 'flex', flexDirection: 'column', gap: '4px',
    fontSize: tokens.fontSubnav, color: tokens.text, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap',
    maxHeight: '260px', overflowY: 'auto',
  },
  previewLabel: { color: tokens.muted, fontWeight: 600 },
  confirm: {
    border: '1px solid ' + tokens.amber, borderRadius: tokens.radiusSm,
    background: tokens.panel, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '8px',
    color: tokens.text, fontSize: tokens.fontBody,
  },
  confirmRow: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' },
  note: { color: tokens.muted, fontSize: tokens.fontSubnav, margin: 0 },
  error: {
    margin: 0, padding: '10px 12px', border: '1px solid ' + tokens.red,
    borderRadius: tokens.radiusSm, background: tokens.panel, color: tokens.red, fontSize: tokens.fontSubnav,
    overflowWrap: 'anywhere',
  },
  empty: { margin: 'auto', color: tokens.muted, fontSize: tokens.fontBody, textAlign: 'center', padding: '32px 0' },
  skeletonRow: { height: '64px', background: tokens.panel2, border: '1px solid ' + tokens.line, borderRadius: tokens.radiusSm },
}

function pairKeyOf(ids) {
  if (!Array.isArray(ids) || ids.length !== 2) return null
  const a = String(ids[0])
  const b = String(ids[1])
  return a < b ? a + '|' + b : b + '|' + a
}

function pairLabel(pair) {
  const a = pair?.a?.title ?? pair?.ids?.[0] ?? '?'
  const b = pair?.b?.title ?? pair?.ids?.[1] ?? '?'
  return a + ' ↔ ' + b
}

/**
 * 去重建议子页。
 * @param {{ state: object, actions?: object, api?: object,
 *           onRefresh?: () => void, onToast?: (message: string) => void }} props
 */
function SearchDedupeView(props) {
  const state = props?.state ?? {}
  const actions = props?.actions
  const api = props?.api
  const dedupe = state.dedupe ?? {}
  const pairs = Array.isArray(dedupe.pairs) ? dedupe.pairs : []
  const status = String(dedupe.status ?? 'idle')
  const [expanded, setExpanded] = useState(() => new Set())
  const [confirmKey, setConfirmKey] = useState(null)
  const [busyKey, setBusyKey] = useState(null)
  const [actionError, setActionError] = useState('')

  const d = copy.search.dedupe

  function toggle(key) {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
    setConfirmKey(null)
    setActionError('')
  }

  async function skip(pair) {
    setConfirmKey(null)
    setActionError('')
    // 持久化跳过：只改本地状态的话，切页/刷新后预览会重新算出来。
    if (api && typeof api.dedupeDismiss === 'function') {
      try {
        await api.dedupeDismiss(pair.ids)
      } catch (error) {
        // 老宿主还没有这个端点时退回「只隐藏本地」；错误照样提示，免得以为已经持久化。
        setActionError(messageOf(error))
      }
    }
    if (typeof actions?.dedupeSkip === 'function') actions.dedupeSkip(pair.ids)
  }

  async function merge(pair) {
    if (!api || typeof api.dedupeMerge !== 'function' || busyKey) return
    const key = pairKeyOf(pair.ids)
    setBusyKey(key)
    setActionError('')
    try {
      const result = await api.dedupeMerge(pair.ids)
      if (typeof actions?.dedupeMergeOk === 'function') actions.dedupeMergeOk(result.removedIds ?? [])
      if (typeof actions?.toast === 'function') actions.toast(d.merged)
      setConfirmKey(null)
      setExpanded((prev) => {
        const next = new Set(prev)
        next.delete(key)
        return next
      })
      if (typeof props.onRefresh === 'function') props.onRefresh()
    } catch (error) {
      // 失败保留预览并显示服务端原因（M5a-A6）
      setActionError(messageOf(error))
    } finally {
      setBusyKey(null)
    }
  }

  return h(
    'section',
    { style: S.root, 'aria-label': copy.tab.dedupe },
    h(
      'div',
      { style: S.head },
      h('h2', { style: S.title }, d.title),
      h(
        'div',
        { style: S.actions },
        h('button', {
          type: 'button', style: S.btn, onClick: () => props.onRefresh?.(),
          disabled: status === 'loading',
        }, d.refresh),
      ),
    ),
    actionError ? h('p', { style: S.error, role: 'alert' }, actionError) : null,
    status === 'loading' && pairs.length === 0
      ? [0, 1, 2].map((index) => h('div', { key: 'skeleton-' + index, style: S.skeletonRow }))
      : status === 'error'
        ? h(
            'div',
            { style: { ...S.error, fontSize: tokens.fontBody }, role: 'alert' },
            copy.state.error + (dedupe.error ? ' · ' + dedupe.error : ''),
            h(
              'div',
              { style: S.confirmRow },
              h('button', { type: 'button', style: { ...S.btn, ...S.btnPrimary }, onClick: () => props.onRefresh?.() }, copy.action.retry),
            ),
          )
        : pairs.length === 0
          ? h('p', { style: S.empty }, dedupe.degraded ? d.degraded : d.empty)
          : pairs.map((pair) => {
              const key = pairKeyOf(pair?.ids)
              if (!key) return null
              const isOpen = expanded.has(key)
              const isConfirm = confirmKey === key
              const isBusy = busyKey === key
              const mergingElsewhere = busyKey && busyKey !== key
              return h(
                'div',
                { key: key, style: S.pair },
                h(
                  'div',
                  { style: S.pairTitleLine },
                  h('span', { style: S.pairTitle }, pairLabel(pair)),
                  h(
                    'span',
                    { style: S.pairMeta },
                    h('span', { style: S.mono }, d.similarity + ' ' + (Number.isFinite(pair.cosine) ? pair.cosine.toFixed(2) : '—')),
                    h('span', { style: S.mono }, d.lcs + ' ' + (Number.isFinite(pair.lcs) ? Math.round(pair.lcs * 100) + '%' : '—')),
                  ),
                ),
                h(
                  'div',
                  { style: S.actions },
                  h('button', {
                    type: 'button', style: S.btn, onClick: () => toggle(key),
                    'aria-expanded': isOpen ? 'true' : 'false',
                  }, d.preview),
                  h('button', {
                    type: 'button', style: { ...S.btn, ...S.btnDanger },
                    onClick: () => setConfirmKey(isConfirm ? null : key),
                    disabled: Boolean(isBusy || mergingElsewhere),
                  }, d.merge),
                  h('button', {
                    type: 'button', style: S.btn, onClick: () => skip(pair),
                    disabled: Boolean(isBusy || mergingElsewhere),
                  }, d.skip),
                ),
                isConfirm
                  ? h(
                      'div',
                      { style: S.confirm, role: 'alertdialog', 'aria-label': d.confirm },
                      h('p', { style: { margin: 0 } }, d.confirm),
                      h('p', { style: S.note },
                        d.keep + ' ',
                        h('span', { style: S.mono }, pair.ids[0]),
                        '；' + d.remove + ' 1'),
                      h('p', { style: S.note }, d.backupNote),
                      h(
                        'div',
                        { style: S.confirmRow },
                        h('button', {
                          type: 'button', style: { ...S.btn, ...S.btnDanger },
                          onClick: () => merge(pair), disabled: isBusy,
                        }, isBusy ? d.merging : d.merge),
                        h('button', {
                          type: 'button', style: S.btn,
                          onClick: () => setConfirmKey(null), disabled: isBusy,
                        }, copy.edit.cancel),
                      ),
                    )
                  : null,
                isOpen
                  ? h(
                      'div',
                      { style: S.previews },
                      h(
                        'div',
                        { style: S.preview, 'aria-label': pair?.a?.title ?? '' },
                        h('span', { style: S.previewLabel }, (pair?.a?.title ?? '') + ' · ' + (pair?.a?.kind ?? '')),
                        pair?.a?.preview ?? '',
                      ),
                      h(
                        'div',
                        { style: S.preview, 'aria-label': pair?.b?.title ?? '' },
                        h('span', { style: S.previewLabel }, (pair?.b?.title ?? '') + ' · ' + (pair?.b?.kind ?? '')),
                        pair?.b?.preview ?? '',
                      ),
                    )
                  : null,
              )
            }),
  )
}

exports.SearchDedupeView = SearchDedupeView;
return module.exports; };
__m["views/search-clusters.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
/**
 * client/src/views/search-clusters.js — 主题簇列表（检索台第四个 tab）
 *
 * 数据来自 GET /map（布局有缓存）：节点带 cluster，按簇分组就能拿到成员；
 * 代表记忆优先用 layout 给的 representativeId。纯列表，不碰 3D。
 * 交互：展开某一簇看成员，点成员打开记忆库详情，可跳到星图看同一份布局。
 */
const { createElement, useEffect, useState } = __req("react");
const { copy } = __req("copy.js");
const { tokens } = __req("tokens.js");
const { titleOf, kindLabelOf, formatPercent, messageOf } = __req("components/detail.js");

const h = createElement
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

const S = {
  root: {
    display: 'flex', flexDirection: 'column', flex: '1 1 auto', minWidth: 0, minHeight: 0,
    background: tokens.panel, border: '1px solid ' + tokens.line, borderRadius: tokens.radius,
    overflow: 'hidden',
  },
  head: {
    display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap',
    padding: '10px 12px', borderBottom: '1px solid ' + tokens.line,
  },
  title: { color: tokens.text, fontSize: tokens.fontBody, fontWeight: 600, margin: 0 },
  hint: { color: tokens.muted, fontSize: tokens.fontSubnav, margin: 0, flex: '1 1 200px' },
  count: { color: tokens.muted, fontSize: tokens.fontSubnav, fontFamily: MONO },
  grid: {
    display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '10px',
    padding: '12px', overflowY: 'auto', alignContent: 'start', flex: '1 1 auto', minHeight: 0,
  },
  card: {
    display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px 12px',
    background: tokens.panel2, border: '1px solid ' + tokens.line, borderRadius: tokens.radiusSm,
    minWidth: 0,
  },
  cardHead: {
    display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px',
    background: 'transparent', border: 'none', padding: 0, margin: 0, textAlign: 'left',
    color: tokens.text, font: 'inherit', cursor: 'pointer', minWidth: 0,
  },
  cardTitle: { fontSize: tokens.fontBody, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
  countChip: {
    flex: '0 0 auto', padding: '1px 7px', border: '1px solid ' + tokens.lineBright, borderRadius: '999px',
    color: tokens.muted, fontSize: tokens.fontSubnav, fontFamily: MONO,
  },
  words: { display: 'flex', gap: '4px', flexWrap: 'wrap' },
  word: {
    padding: '1px 6px', background: tokens.panel, border: '1px solid ' + tokens.line,
    borderRadius: '999px', color: tokens.muted, fontSize: tokens.fontSubnav,
  },
  rep: { margin: 0, color: tokens.muted, fontSize: tokens.fontSubnav, overflowWrap: 'anywhere' },
  cardActions: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
  btn: {
    padding: '4px 9px', background: 'transparent', color: tokens.text,
    border: '1px solid ' + tokens.lineBright, borderRadius: tokens.radiusSm,
    font: 'inherit', fontSize: tokens.fontSubnav, cursor: 'pointer',
  },
  btnPrimary: {
    padding: '4px 9px', background: 'transparent', color: tokens.cyan,
    border: '1px solid ' + tokens.cyan, borderRadius: tokens.radiusSm,
    font: 'inherit', fontSize: tokens.fontSubnav, cursor: 'pointer',
  },
  members: { listStyle: 'none', margin: 0, padding: '6px 0 0', display: 'flex', flexDirection: 'column', gap: '4px', borderTop: '1px solid ' + tokens.line },
  member: {
    width: '100%', display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px',
    background: 'transparent', border: 'none', padding: '3px 2px', color: tokens.text,
    font: 'inherit', fontSize: tokens.fontSubnav, textAlign: 'left', cursor: 'pointer', minWidth: 0,
  },
  memberTitle: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
  memberMeta: { flex: '0 0 auto', color: tokens.muted, fontFamily: MONO },
  center: {
    margin: 'auto', padding: '32px 16px', display: 'flex', flexDirection: 'column',
    alignItems: 'center', gap: '12px', color: tokens.muted, fontSize: tokens.fontBody, textAlign: 'center',
  },
  skeleton: { height: '96px', background: tokens.panel2, border: '1px solid ' + tokens.line, borderRadius: tokens.radiusSm },
  error: {
    margin: '12px', padding: '10px 12px', border: '1px solid ' + tokens.red, borderRadius: tokens.radiusSm,
    background: tokens.panel2, color: tokens.red, fontSize: tokens.fontBody,
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap',
  },
}

/** 成员按留存、重要度、时间依次降序，最值得看·最该记的排在前面。 */
function sortMembers(list) {
  return list.slice().sort((a, b) =>
    (Number(b?.retention) || 0) - (Number(a?.retention) || 0)
    || (Number(b?.importance) || 0) - (Number(a?.importance) || 0)
    || (Number(b?.ts) || 0) - (Number(a?.ts) || 0))
}

/**
 * 主题簇列表。
 * @param {{ api?: object, actions?: object, onOpen?: (id: string) => void }} props
 */
function SearchClustersView(props) {
  const api = props?.api
  const actions = props?.actions
  const [status, setStatus] = useState('loading')
  const [error, setError] = useState('')
  const [data, setData] = useState({ clusters: [], degraded: false, total: 0 })
  const [expanded, setExpanded] = useState([])
  const [reload, setReload] = useState(0)

  useEffect(() => {
    if (!api || typeof api.map !== 'function') {
      setStatus('error')
      setError(copy.search.clusters.noApi)
      return undefined
    }
    const controller = new AbortController()
    let alive = true
    setStatus('loading')
    setError('')
    api.map({}, controller.signal).then((payload) => {
      if (!alive) return
      const nodes = Array.isArray(payload?.nodes) ? payload.nodes : []
      const grouped = new Map()
      for (const node of nodes) {
        const cid = Number(node?.cluster)
        if (!Number.isFinite(cid)) continue
        if (!grouped.has(cid)) grouped.set(cid, [])
        grouped.get(cid).push(node)
      }
      const clusters = (Array.isArray(payload?.clusters) ? payload.clusters : []).map((cluster) => {
        const cid = Number(cluster?.id)
        const members = sortMembers(grouped.get(cid) ?? [])
        const rep = members.find((m) => m?.id === cluster?.representativeId) ?? members[0] ?? null
        const count = Number(cluster?.count)
        return {
          id: cid,
          label: String(cluster?.label ?? ''),
          words: Array.isArray(cluster?.words) ? cluster.words.map(String) : [],
          count: Number.isFinite(count) ? count : members.length,
          members,
          representative: rep,
        }
      }).sort((a, b) => b.count - a.count)
      setData({ clusters, degraded: payload?.degraded === true, total: nodes.length })
      setStatus('success')
    }).catch((err) => {
      if (!alive || err?.name === 'AbortError') return
      setError(messageOf(err))
      setStatus('error')
    })
    return () => { alive = false; controller.abort() }
  }, [api, reload])

  function toggle(id) {
    setExpanded((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  function open(id) {
    if (!id) return
    if (typeof props?.onOpen === 'function') props.onOpen(id)
    else if (typeof actions?.navigate === 'function') actions.navigate('library', null, id)
  }

  function showMap() {
    if (typeof actions?.navigate === 'function') actions.navigate('map')
  }

  const clusters = data.clusters

  return h(
    'section',
    { style: S.root, 'aria-label': copy.tab.clusters },
    h(
      'div',
      { style: S.head },
      h('h2', { style: S.title }, copy.search.clusters.title),
      h('p', { style: S.hint }, copy.search.clusters.hint),
      h('span', { style: S.count }, data.total + ' ' + copy.search.clusters.unit + ' · ' + clusters.length + ' ' + copy.search.clusters.clusterUnit),
      h('button', { type: 'button', style: S.btn, onClick: () => setReload((n) => n + 1) }, copy.search.clusters.refresh),
      h('button', { type: 'button', style: S.btnPrimary, onClick: showMap }, copy.search.clusters.viewMap),
    ),
    status === 'loading'
      ? h('div', { style: S.grid, 'aria-busy': 'true' },
          [0, 1, 2, 3].map((index) => h('div', { key: 'cluster-skeleton-' + index, style: S.skeleton })))
      : status === 'error'
        ? h('div', { style: S.error, role: 'alert' },
            h('span', null, copy.state.error + (error ? ' · ' + error : '')),
            h('button', { type: 'button', style: S.btn, onClick: () => setReload((n) => n + 1) }, copy.action.retry))
        : data.degraded
          ? h('div', { style: S.center }, h('p', { style: { margin: 0 } }, copy.search.clusters.degraded))
          : clusters.length === 0
            ? h('div', { style: S.center }, h('p', { style: { margin: 0 } }, copy.search.clusters.empty))
            : h(
                'div',
                { style: S.grid },
                clusters.map((cluster) => {
                  const isOpen = expanded.includes(cluster.id)
                  return h(
                    'article',
                    { key: 'cluster-' + cluster.id, style: S.card },
                    h(
                      'button',
                      {
                        type: 'button', style: S.cardHead,
                        'aria-expanded': isOpen ? 'true' : 'false',
                        onClick: () => toggle(cluster.id),
                      },
                      h('span', { style: S.cardTitle }, cluster.label || copy.search.clusters.unnamed + ' ' + cluster.id),
                      h('span', { style: S.countChip }, cluster.count + ' ' + copy.search.clusters.count),
                    ),
                    cluster.words.length
                      ? h('div', { style: S.words }, cluster.words.slice(0, 6).map((word) => h('span', { key: word, style: S.word }, word)))
                      : null,
                    cluster.representative
                      ? h('p', { style: S.rep }, copy.search.clusters.representative + ' · ' + titleOf(cluster.representative))
                      : null,
                    h(
                      'div',
                      { style: S.cardActions },
                      cluster.representative
                        ? h('button', { type: 'button', style: S.btn, onClick: () => open(cluster.representative.id) }, copy.search.clusters.openRep)
                        : null,
                      h('button', { type: 'button', style: S.btnPrimary, onClick: () => toggle(cluster.id) },
                        isOpen ? copy.search.clusters.collapse : copy.search.clusters.expand + '（' + cluster.count + '）'),
                    ),
                    isOpen
                      ? h('ul', { style: S.members },
                          cluster.members.length
                            ? cluster.members.map((member) => h(
                                'li',
                                { key: member.id },
                                h(
                                  'button',
                                  { type: 'button', style: S.member, onClick: () => open(member.id) },
                                  h('span', { style: S.memberTitle }, titleOf(member)),
                                  h('span', { style: S.memberMeta },
                                    kindLabelOf(member.kind) + ' · ' + formatPercent(member.retention)),
                                ),
                              ))
                            : h('li', { style: S.rep }, copy.search.clusters.noMembers))
                      : null,
                  )
                }),
              ),
  )
}

exports.SearchClustersView = SearchClustersView;
return module.exports; };
__m["views/map3d.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
/**
 * client/src/views/map3d.js — 3D 星图视图（M5b §3 / §4；接口合同 §7）
 *
 * 职责（只读共享文件，不改 state/shell/api/copy/tokens/detail）：
 * - 四元数相机：拖拽只绕竖直轴左右旋转（不改俯仰）、惯性、慢速自转、复位；选中星簇/其成员后镜头推进到刚好容纳该簇的范围、旋转中心切到簇心、
 *   聚焦、Shift/右键平移（平移不改旋转）、滚轮以光标为中心缩放。
 * - Canvas 2D 渲染：每帧 projectPoints（旋转 + 透视投影）→ 深度排序 →
 *   边先画、节点后画、标签最后；节点圆精灵按颜色/半径缓存；DPR / resize 重建。
 * - LOD：<0.8x 簇精灵（≤24）、0.8–2x 按重要度采样（≤2000）、>2x 全量（≤10000）；
 *   阈值 0.05 滞后 + 150ms 交叉淡入淡出；选中节点跨级别保持。
 * - 拾取：复用同一帧 projectPoints 缓存 + pickNearest（12px），不在别处重算。
 * - 详情：api.item + api.related → MemoryDetail 右栏；加载骨架 / 错误重试；
 *   详情请求不阻塞渲染循环。
 * - 查询路径：api.search top5 → 用 /api/map 的 edges 建邻接 → 一跳∪二跳 →
 *   命中青色 / 二跳紫色 / 其他 15% → fitBBox 自动 fit（600ms）→ 退出恢复原视角。
 * - 时间切片：按节点 ts 本地过滤，不重算布局；显示条数与范围。
 * - 事件：挂载监听 onOpenMap（聚焦节点 + 打开详情）；「在检索台打开」emitOpenSearch。
 * - 键盘：方向键旋转、+/- 缩放、0 复位、F 聚焦、Esc 关详情/退出聚焦/退出路径。
 *
 * 约束：
 * - 只用 React.createElement，不写 JSX；不 import 白名单外的本地模块。
 * - 顶层无 window/document 访问（全部在 effect / 事件处理器里）。
 * - 文案走 copy.map.*，颜色走 tokens；数值/阈值沿用合同冻结口径。
 */

const { createElement, useEffect, useMemo, useRef, useState } = __req("react");
const { fitBBox, pickNearest, projectPoints, quatFromAxisAngle, quatMultiply, quatNormalize, quatSlerp } = __req("lib/map-math.js");
const { api: fallbackApi } = __req("api.js");
const { onOpenMap, emitOpenSearch } = __req("events.js");
const { MemoryDetail } = __req("components/detail.js");
const { copy } = __req("copy.js");
const { tokens, currentPalette } = __req("tokens.js");

const h = createElement
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

/* ---------- 冻结口径（合同 §5 / §7） ---------- */

const FOV = 45
const NEAR = 0.1
const FAR = 10
const CAMERA_DISTANCE = 3.2
const PICK_RADIUS = 12
const LOD_NEAR = 0.8
const LOD_FAR = 2
const LOD_HYSTERESIS = 0.05
const LOD_FADE_MS = 150
const INTRO_HINT_MS = 1500
const RESET_MS = 300
const FOCUS_MS = 300
const FIT_MS = 600
const FADE_EXIT_MS = 300
const MAX_LOD1 = 2000
const MAX_LOD2 = 10000
const TOP_LABELS = 20
const MAX_EDGE_DRAW = 20000
const NODE_BASE_RADIUS = 2.2
const NODE_IMPORTANCE_RADIUS = 3.2

const DEFAULT_CONFIG = Object.freeze({
  autoRotate: true,
  spin: 0.2,
  zoomMin: 0.3,
  zoomMax: 8,
  lod: 'auto',
  resumeAfterMs: 2000,
})

const IDENTITY = Object.freeze([0, 0, 0, 1])

/* ---------- 纯工具 ---------- */

/** 数值夹取。 */
function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value
}

/** 线性插值。 */
function lerp(from, to, t) {
  return from + (to - from) * t
}

/** #RRGGBB → rgba()（带缓存；颜色一律来自 tokens）。 */
const RGBA_CACHE = new Map()

/** 当前主题的真实色值（canvas 用；tokens 里是 var()，canvas 解析不了）。 */
const pal = () => currentPalette()
function hexToRgba(hex, alpha) {
  // tokens 颜色是 CSS 变量；用 color-mix 让 canvas 叠加层跟着主题走。
  const raw = String(hex)
  if (raw.startsWith('var(')) return 'color-mix(in srgb, ' + raw + ' ' + Math.round(alpha * 100) + '%, transparent)'
  const key = raw + '|' + alpha
  const cached = RGBA_CACHE.get(key)
  if (cached) return cached
  let r = 255
  let g = 255
  let b = 255
  const match = /^#([0-9a-fA-F]{6})$/.exec(String(hex))
  if (match) {
    const value = parseInt(match[1], 16)
    r = (value >> 16) & 255
    g = (value >> 8) & 255
    b = value & 255
  }
  const out = 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')'
  RGBA_CACHE.set(key, out)
  return out
}

/** 解析 #RRGGBB → [r,g,b]。 */
function parseHex(hex) {
  const match = /^#([0-9a-fA-F]{6})$/.exec(String(hex))
  if (!match) return [255, 255, 255]
  const value = parseInt(match[1], 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

/** 两个 token 颜色混合（用于同一星区颜色变体）。 */
function mixHex(from, to, t) {
  const a = parseHex(from)
  const b = parseHex(to)
  const r = Math.round(lerp(a[0], b[0], t))
  const g = Math.round(lerp(a[1], b[1], t))
  const bl = Math.round(lerp(a[2], b[2], t))
  return '#' + ((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1)
}

/** 星区固定配色（不跟主题走，保留星图原本的颜色）。 */
const CLUSTER_COLORS = ['#6EE7FF', '#B388FF', '#FFB86B', '#5EEAD4', '#FF7A90', '#E6F1FF', '#27405A', '#8296AD']

/** 银河底色（固定），主题只允许轻微影响。 */
const GALAXY = { bg: '#05060F', bandA: '#2C3468', bandB: '#8B7AC6', star: '#DCE6FF' }

/** 星团连接线颜色（固定，不跟主题）。 */
const EDGE_COLOR = '#33517A'


function clusterPalette() {
  return CLUSTER_COLORS
}

/** 星区 id → 颜色（调色板来自 tokens，最多 24 簇）。 */
function clusterColor(clusterId) {
  const numeric = Number.isFinite(clusterId) ? Math.abs(Math.trunc(clusterId)) : 0
  const list = clusterPalette()
  const base = list[numeric % list.length]
  const rounds = Math.floor(numeric / list.length)
  if (!rounds) return base
  return mixHex(base, pal().panel2, Math.min(0.55, 0.18 * rounds))
}

/** 节点标题（cluster 用 label）。 */
function titleOf(point) {
  if (point && point.isCluster) return String(point.label ?? '')
  if (point && point.title) return String(point.title)
  return Array.from(String((point && point.text) ?? '')).slice(0, 20).join('')
}

/** 按字符数截断（CJK 安全）。 */
function truncateText(text, max) {
  const chars = Array.from(String(text ?? ''))
  if (chars.length <= max) return chars.join('')
  return chars.slice(0, max).join('') + '...'
}

/** 本地月份 key：YYYY-MM。 */
function monthKeyOf(ts) {
  const value = Number(ts)
  if (!Number.isFinite(value)) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0')
}

/** YYYY-MM → [月初 ts, 下月初 ts)。 */
function monthRangeOf(key) {
  const parts = String(key ?? '').split('-')
  const year = Number(parts[0])
  const month = Number(parts[1])
  if (!Number.isFinite(year) || !Number.isFinite(month)) return null
  return [new Date(year, month - 1, 1).getTime(), new Date(year, month, 1).getTime()]
}

/** ts → 本地日期字符串（仅展示）。 */
function formatDate(ts) {
  const value = Number(ts)
  if (!Number.isFinite(value)) return '---'
  try {
    return new Date(value).toLocaleDateString('zh-CN')
  } catch {
    return '---'
  }
}

/** 字节数 → 可读大小。 */
function formatBytes(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value < 0) return '0 B'
  if (value < 1024) return value + ' B'
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB'
  return (value / (1024 * 1024)).toFixed(2) + ' MB'
}

/** 归一化三维向量；零向量返回 null。 */
function normalize3(vector) {
  if (!Array.isArray(vector) || vector.length < 3) return null
  const x = Number(vector[0])
  const y = Number(vector[1])
  const z = Number(vector[2])
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
  const length = Math.hypot(x, y, z)
  if (!(length > 1e-9)) return null
  return [x / length, y / length, z / length]
}

/**
 * 让 position 方向转到相机正面（+z）的四元数。
 * 投影约定：q 先旋转点，再看 z 方向（近处 +z 面向相机）。
 */
function quatFacing(position) {
  const direction = normalize3(position)
  if (!direction) return IDENTITY.slice()
  const dot = clamp(direction[2], -1, 1)
  if (dot > 0.999999) return IDENTITY.slice()
  if (dot < -0.999999) return quatFromAxisAngle([0, 1, 0], Math.PI)
  const axis = [direction[1], -direction[0], 0]
  return quatFromAxisAngle(axis, Math.acos(dot))
}

/** 命中节点的加权重心（权重 = importance）。 */
function weightedCentroid(nodeById, ids) {
  let sx = 0
  let sy = 0
  let sz = 0
  let weightSum = 0
  for (const id of ids) {
    const node = nodeById.get(id)
    if (!node || !Array.isArray(node.position)) continue
    const weight = Number.isFinite(node.importance) ? Math.max(0.05, node.importance) : 1
    sx += node.position[0] * weight
    sy += node.position[1] * weight
    sz += node.position[2] * weight
    weightSum += weight
  }
  if (!(weightSum > 0)) return null
  return [sx / weightSum, sy / weightSum, sz / weightSum]
}

/** edges → 无向邻接表（Map<id, string[]>）。 */
function buildAdjacency(edges) {
  const adjacency = new Map()
  for (const edge of edges) {
    if (!Array.isArray(edge) || edge.length < 2) continue
    const a = typeof edge[0] === 'string' ? edge[0] : null
    const b = typeof edge[1] === 'string' ? edge[1] : null
    if (!a || !b || a === b) continue
    if (!adjacency.has(a)) adjacency.set(a, [])
    if (!adjacency.has(b)) adjacency.set(b, [])
    adjacency.get(a).push(b)
    adjacency.get(b).push(a)
  }
  return adjacency
}

/** seedIds 的一跳 ∪ 二跳（不含 seed 自身），与 lib/map3d.twoHop 口径一致。 */
function twoHopIds(adjacency, seedIds) {
  const seeds = new Set(seedIds)
  const neighbors = new Set()
  for (const id of seeds) {
    for (const next of adjacency.get(id) ?? []) {
      if (!seeds.has(next)) neighbors.add(next)
    }
  }
  const firstHop = [...neighbors]
  for (const id of firstHop) {
    for (const next of adjacency.get(id) ?? []) {
      if (!seeds.has(next) && !neighbors.has(next)) neighbors.add(next)
    }
  }
  return [...neighbors]
}

/** 星区 → 渲染用伪节点。 */
function toClusterPoint(cluster) {
  return {
    id: 'cluster:' + String(cluster && cluster.id),
    isCluster: true,
    label: cluster && cluster.label,
    count: Number(cluster && cluster.count) || 0,
    cluster: Number(cluster && cluster.id),
    representativeId: cluster && cluster.representativeId,
    position: Array.isArray(cluster && cluster.center) ? cluster.center : [0, 0, 0],
    importance: Math.min(1, Math.log2((Number(cluster && cluster.count) || 1) + 1) / 6),
    retention: 1,
  }
}

/** 'cluster:3' → 3（非簇 id 返回 null）。 */
function clusterIdOf(id) {
  const text = String(id ?? '')
  if (!text.startsWith('cluster:')) return null
  const numeric = Number(text.slice('cluster:'.length))
  return Number.isFinite(numeric) ? numeric : null
}

/** 带滞后的 LOD 级别：0 簇 / 1 采样 / 2 全量。 */
function lodForZoom(zoom, current) {
  if (current === 0) {
    if (zoom > LOD_NEAR + LOD_HYSTERESIS) return zoom > LOD_FAR + LOD_HYSTERESIS ? 2 : 1
    return 0
  }
  if (current === 1) {
    if (zoom < LOD_NEAR - LOD_HYSTERESIS) return 0
    if (zoom > LOD_FAR + LOD_HYSTERESIS) return 2
    return 1
  }
  if (zoom < LOD_FAR - LOD_HYSTERESIS) return zoom < LOD_NEAR - LOD_HYSTERESIS ? 0 : 1
  return 2
}

/** 以 (x,y) 为屏幕中心缩放；返回缩放后的 zoom。 */
function applyZoom(camera, factor, x, y, width, height) {
  const maxZoom = Math.min(camera.zoomMax, camera.zoomCap || Infinity)
  const next = clamp(camera.zoom * factor, camera.zoomMin, maxZoom)
  if (!(next > 0) || next === camera.zoom) return camera.zoom
  const ratio = next / camera.zoom
  const cx = x - width / 2
  const cy = y - height / 2
  camera.pan.x = cx * (1 - ratio) + camera.pan.x * ratio
  camera.pan.y = cy * (1 - ratio) + camera.pan.y * ratio
  camera.zoom = next
  return next
}

/** 三次贝塞尔曲线按 progress 部分描边（查询路径 600ms 动画）。 */
function strokePartialCurve(ctx, x0, y0, x1, y1, x2, y2, x3, y3, progress) {
  const amount = clamp(progress, 0, 1)
  if (amount <= 0) return
  const steps = Math.max(2, Math.ceil(24 * amount))
  ctx.beginPath()
  ctx.moveTo(x0, y0)
  for (let index = 1; index <= steps; index += 1) {
    const t = (index / steps) * amount
    const mt = 1 - t
    const x = mt * mt * mt * x0 + 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t * x3
    const y = mt * mt * mt * y0 + 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t * y3
    ctx.lineTo(x, y)
  }
  ctx.stroke()
}

/* ---------- 样式 ---------- */

const S = {
  root: {
    display: 'flex', flex: '1 1 auto', height: 'calc(100vh - 84px)', minHeight: '420px',
    minWidth: 0, gap: '12px', alignItems: 'stretch',
  },
  stage: {
    position: 'relative', flex: '1 1 auto', minWidth: 0, minHeight: 0,
    background: tokens.bg, border: '1px solid ' + tokens.line, borderRadius: tokens.radius,
    overflow: 'hidden', outline: 'none', userSelect: 'none',
  },
  canvas: {
    position: 'absolute', top: 0, left: 0, width: '100%', height: '100%',
    display: 'block', cursor: 'grab', touchAction: 'none',
  },
  toolbar: {
    position: 'absolute', top: '12px', left: '12px', right: '12px',
    display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap',
    padding: '8px 10px', background: hexToRgba(tokens.panel, 0.9),
    border: '1px solid ' + tokens.line, borderRadius: tokens.radiusSm,
    backdropFilter: 'blur(4px)', zIndex: 2,
  },
  btn: {
    padding: '4px 10px', height: '28px', background: 'transparent', color: tokens.text,
    border: '1px solid ' + tokens.lineBright, borderColor: tokens.lineBright, borderRadius: '999px',
    font: 'inherit', fontSize: tokens.fontSubnav, cursor: 'pointer', whiteSpace: 'nowrap',
  },
  btnActive: {
    borderColor: tokens.cyan, color: tokens.cyan, background: hexToRgba(tokens.cyan, 0.1),
  },
  btnDisabled: { opacity: 0.45, cursor: 'default' },
  search: {
    flex: '1 1 180px', minWidth: '150px', height: '28px', padding: '0 10px',
    background: tokens.panel2, color: tokens.text, border: '1px solid ' + tokens.line,
    borderRadius: tokens.radiusSm, font: 'inherit', fontSize: tokens.fontSubnav,
    boxSizing: 'border-box',
  },
  select: {
    height: '28px', padding: '0 6px', background: tokens.panel2, color: tokens.text,
    border: '1px solid ' + tokens.line, borderRadius: tokens.radiusSm,
    font: 'inherit', fontSize: tokens.fontSubnav,
  },
  exportNote: {
    flex: '1 0 100%', margin: '2px 0 0', paddingTop: '6px',
    borderTop: '1px solid ' + tokens.line,
    color: tokens.text, fontSize: tokens.fontSubnav, fontFamily: MONO,
    textAlign: 'center', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', wordBreak: 'break-all',
    userSelect: 'text', cursor: 'text', lineHeight: 1.5,
  },
  exportNoteInline: {
    color: tokens.muted, fontSize: tokens.fontSubnav, fontFamily: MONO,
    maxWidth: '260px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  },
  hint: {
    position: 'absolute', top: '74px', left: '50%', transform: 'translateX(-50%)',
    padding: '6px 12px', background: hexToRgba(tokens.panel2, 0.88),
    border: '1px solid ' + tokens.line, borderRadius: '999px',
    color: tokens.muted, fontSize: tokens.fontSubnav, pointerEvents: 'none',
    transition: 'opacity ' + tokens.motionView + ' ease', zIndex: 2,
  },
  legend: {
    position: 'absolute', left: '12px', bottom: '12px', padding: '8px 10px',
    background: hexToRgba(tokens.panel, 0.88), border: '1px solid ' + tokens.line,
    borderRadius: tokens.radiusSm, display: 'flex', flexDirection: 'column', gap: '4px',
    color: tokens.muted, fontSize: tokens.fontSubnav, pointerEvents: 'none', zIndex: 2,
  },
  legendRow: { display: 'flex', alignItems: 'center', gap: '6px' },
  // 图例色块固定用星图原色，不跟主题。
  legendDot: { width: '8px', height: '8px', borderRadius: '50%', background: CLUSTER_COLORS[0], flex: '0 0 auto' },
  legendDotDim: { width: '8px', height: '8px', borderRadius: '50%', background: CLUSTER_COLORS[7], opacity: 0.5, flex: '0 0 auto' },
  legendDots: { display: 'flex', gap: '2px', flex: '0 0 auto' },
  legendDash: {
    width: '14px', height: 0, borderTop: '1px dashed ' + CLUSTER_COLORS[0], flex: '0 0 auto',
  },
  status: {
    position: 'absolute', right: '12px', bottom: '12px', display: 'flex', gap: '10px',
    padding: '6px 10px', background: hexToRgba(tokens.panel, 0.88),
    border: '1px solid ' + tokens.line, borderRadius: tokens.radiusSm,
    color: tokens.muted, fontSize: tokens.fontSubnav, fontFamily: MONO,
    fontVariantNumeric: 'tabular-nums', pointerEvents: 'none', zIndex: 2,
  },
  tooltip: {
    position: 'absolute', zIndex: 3, pointerEvents: 'none', maxWidth: '260px',
    padding: '6px 9px', background: tokens.panel2, border: '1px solid ' + tokens.lineBright,
    borderRadius: tokens.radiusSm, boxShadow: '0 6px 18px ' + hexToRgba(tokens.bg, 0.55),
    color: tokens.text, fontSize: tokens.fontSubnav, lineHeight: 1.5,
  },
  tooltipMeta: { color: tokens.muted, fontSize: tokens.fontSubnav },
  overlay: {
    position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
    flexDirection: 'column', gap: '10px', padding: '24px', textAlign: 'center',
    color: tokens.muted, fontSize: tokens.fontBody, zIndex: 2,
  },
  overlayPanel: {
    maxWidth: '420px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px',
    padding: '16px 18px', background: hexToRgba(tokens.panel, 0.94),
    border: '1px solid ' + tokens.line, borderRadius: tokens.radius,
  },
  queryNotice: {
    position: 'absolute', top: '74px', left: '50%', transform: 'translateX(-50%)',
    padding: '6px 12px', background: hexToRgba(tokens.panel2, 0.92),
    border: '1px solid ' + tokens.amber, borderRadius: '999px',
    color: tokens.amber, fontSize: tokens.fontSubnav, zIndex: 2, pointerEvents: 'none',
  },
  detailWrap: {
    width: '360px', flex: '0 0 360px', minWidth: 0, minHeight: 0,
    display: 'flex', flexDirection: 'column',
  },
  detailPane: {
    flex: '1 1 auto', minWidth: 0, minHeight: 0, overflowY: 'auto',
    background: tokens.panel, border: '1px solid ' + tokens.line,
    borderRadius: tokens.radius, padding: '16px',
    display: 'flex', flexDirection: 'column', gap: '12px',
  },
  detailActions: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
  skeleton: {
    height: '46px', borderRadius: tokens.radiusSm, background: tokens.panel2,
    border: '1px solid ' + tokens.line,
  },
  error: {
    margin: 0, padding: '10px 12px', border: '1px solid ' + tokens.red,
    borderRadius: tokens.radiusSm, background: tokens.panel2, color: tokens.red,
    fontSize: tokens.fontBody,
  },
  mono: { fontFamily: MONO, fontVariantNumeric: 'tabular-nums' },
}

/* ---------- 小组件 ---------- */

/** 星图工具条按钮。 */
function MapButton(props) {
  const { label, onClick, active, disabled, title } = props
  const style = disabled
    ? { ...S.btn, ...S.btnDisabled }
    : active
      ? { ...S.btn, ...S.btnActive }
      : S.btn
  return h('button', { type: 'button', title, disabled: Boolean(disabled), style, onClick }, label)
}

/** 左下角图例。 */
function Legend() {
  return h(
    'div',
    { style: S.legend, 'aria-hidden': 'true' },
    h('div', { style: S.legendRow }, h('span', { style: { ...S.legendDot, width: '12px', height: '12px' } }), copy.map.legend.size),
    h('div', { style: S.legendRow }, h('span', { style: S.legendDotDim }), copy.map.legend.brightness),
    h(
      'div',
      { style: S.legendRow },
      h(
        'span',
        { style: S.legendDots },
        h('span', { style: { ...S.legendDot, background: CLUSTER_COLORS[0] } }),
        h('span', { style: { ...S.legendDot, background: CLUSTER_COLORS[1] } }),
        h('span', { style: { ...S.legendDot, background: CLUSTER_COLORS[2] } }),
      ),
      copy.map.legend.color,
    ),
    h('div', { style: S.legendRow }, h('span', { style: S.legendDash }), copy.map.legend.dashed),
  )
}

/** 右栏详情：骨架 / 错误重试 / MemoryDetail（复用 M5a 组件）。 */
function DetailPanel(props) {
  const { detail, related, status, error, onRetry, onOpen, onOpenInSearch, onLocate } = props
  if (status === 'error' && !detail) {
    return h(
      'div',
      { style: S.detailWrap },
      h(
        'aside',
        { style: S.detailPane, 'aria-busy': 'false' },
        h('p', { style: S.error, role: 'alert' }, copy.map.error + (error ? ' · ' + error : '')),
        h('button', { type: 'button', style: { ...S.btn, ...S.btnActive }, onClick: onRetry }, copy.action.retry),
      ),
    )
  }
  if (!detail) {
    return h(
      'div',
      { style: S.detailWrap },
      h(
        'aside',
        { style: S.detailPane, 'aria-busy': 'true', 'aria-label': copy.map.title },
        [0, 1, 2, 3, 4, 5].map((index) => h('div', { key: 'detail-skeleton-' + index, style: S.skeleton })),
      ),
    )
  }
  return h(
    'div',
    { style: S.detailWrap, className: 'mn-map-detail' },
    h(MemoryDetail, {
      item: detail,
      related,
      onOpen,
      ariaLabel: copy.map.title,
      footer: h(
        'div',
        { style: S.detailActions },
        h('button', { type: 'button', style: { ...S.btn, ...S.btnActive }, onClick: onOpenInSearch }, copy.map.detail.openInSearch),
        h('button', { type: 'button', style: S.btn, onClick: onLocate }, copy.map.detail.locate),
      ),
    }),
  )
}

/* ---------- 视图 ---------- */

/**
 * 3D 星图。
 *
 * @param {{ state?: object, actions?: object, api?: object,
 *           focusId?: string|null, onFocusHandled?: () => void }} props
 *   state 只读；actions 绑定过 dispatch 的 action 包；api 为裸 api；
 *   focusId 挂载时若有值则聚焦并打开详情，处理后调 onFocusHandled。
 * @returns {object} React 元素
 */
function MapView(props) {
  const apiClient = (props && props.api) || fallbackApi
  const focusId = props && typeof props.focusId === 'string' && props.focusId ? props.focusId : null
  const onFocusHandled = props ? props.onFocusHandled : null

  /* ----- React 状态（只存 UI / 数据，不存每帧相机） ----- */
  const [data, setData] = useState(null)
  const [loadStatus, setLoadStatus] = useState('loading')
  const [loadError, setLoadError] = useState(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [selectedId, setSelectedId] = useState(null)
  const [detail, setDetail] = useState(null)
  const [related, setRelated] = useState([])
  const [detailStatus, setDetailStatus] = useState('idle')
  const [detailError, setDetailError] = useState(null)
  const [detailRetry, setDetailRetry] = useState(0)
  const [viewMode, setViewMode] = useState('all')
  const [timeMode, setTimeMode] = useState('all')
  const [timeMonth, setTimeMonth] = useState('')
  const [queryInput, setQueryInput] = useState('')
  const [queryPath, setQueryPath] = useState(null)
  const [queryStatus, setQueryStatus] = useState('idle')
  const [queryError, setQueryError] = useState(null)
  const [autoRotate, setAutoRotate] = useState(true)
  const [exportState, setExportState] = useState({ status: 'idle', path: '', bytes: 0, tooLarge: false })
  const [statusInfo, setStatusInfo] = useState({ zoom: 1, nodes: 0, fps: 0 })
  const [tooltip, setTooltip] = useState(null)
  const [showHint, setShowHint] = useState(true)
  const [reducedMotion, setReducedMotion] = useState(false)

  /* ----- refs（相机 / 帧缓存 / 事件回调） ----- */
  const stageRef = useRef(null)
  const canvasRef = useRef(null)
  const queryInputRef = useRef(null)
  const cameraRef = useRef(null)
  if (!cameraRef.current) {
    cameraRef.current = {
      q: IDENTITY.slice(),
      zoom: 1,
      pan: { x: 0, y: 0 },
      /** 动态缩放上限：全库时保证整团都在画面里，聚焦星簇时保证整簇不被裁掉。 */
      zoomCap: Infinity,
      /** 观察/旋转中心；相机绕它转，它也始终在画面中心。 */
      target: [0, 0, 0],
      spin: DEFAULT_CONFIG.spin,
      autoRotate: true,
      zoomMin: DEFAULT_CONFIG.zoomMin,
      zoomMax: DEFAULT_CONFIG.zoomMax,
      resumeAfterMs: DEFAULT_CONFIG.resumeAfterMs,
      dragging: false,
      inertia: null,
      lastInteract: 0,
    }
  }
  const animRef = useRef(null)
  const lodRef = useRef({ level: 1, prev: null, fadeStart: 0 })
  const frameRef = useRef(null)
  const sizeRef = useRef({ width: 800, height: 600, dpr: 1 })
  const uiRef = useRef(null)
  const reducedMotionRef = useRef(false)
  const hoverRef = useRef(null)
  const hoverTimerRef = useRef(null)
  const pointerRef = useRef({ active: false, mode: null, lastX: 0, lastY: 0, lastT: 0, startX: 0, startY: 0, moved: 0, samples: [] })
  const pathReturnRef = useRef(null)
  const focusReturnRef = useRef(null)
  const selectReturnRef = useRef(null)
  /** 当前聚焦的星簇 id：LOD 采样时强制把成员都画出来。 */
  const activeClusterRef = useRef(null)
  const focusNodeRef = useRef(() => {})
  const adjacencyRef = useRef(new Map())

  /* ----- 派生数据 ----- */
  const config = (data && data.config) || DEFAULT_CONFIG
  const nodes = (data && data.nodes) || []
  const clusters = (data && data.clusters) || []
  const edges = (data && data.edges) || []

  /** 正交投影下不再需要为了「不进云团」而限制缩放。 */
  const allViewZoomCap = Infinity

  const nodeById = useMemo(() => {
    const map = new Map()
    for (const node of nodes) if (node && node.id) map.set(node.id, node)
    return map
  }, [nodes])

  const clusterPoints = useMemo(() => clusters.slice(0, 24).map(toClusterPoint), [clusters])

  const pointById = useMemo(() => {
    const map = new Map()
    for (const node of nodes) if (node && node.id) map.set(node.id, node)
    for (const point of clusterPoints) map.set(point.id, point)
    return map
  }, [nodes, clusterPoints])

  const clusterById = useMemo(() => {
    const map = new Map()
    for (const cluster of clusters) if (cluster && Number.isFinite(cluster.id)) map.set(cluster.id, cluster)
    return map
  }, [clusters])

  const months = useMemo(() => {
    const set = new Set()
    for (const node of nodes) {
      const key = monthKeyOf(node && node.ts)
      if (key) set.add(key)
    }
    return [...set].sort()
  }, [nodes])

  const slice = useMemo(() => {
    if (timeMode !== 'month' || !timeMonth) return nodes
    const range = monthRangeOf(timeMonth)
    if (!range) return nodes
    return nodes.filter((node) => {
      const ts = Number(node && node.ts)
      return Number.isFinite(ts) && ts >= range[0] && ts < range[1]
    })
  }, [nodes, timeMode, timeMonth])

  const sliceRange = useMemo(() => {
    let from = null
    let to = null
    for (const node of slice) {
      const ts = Number(node && node.ts)
      if (!Number.isFinite(ts)) continue
      if (from === null || ts < from) from = ts
      if (to === null || ts > to) to = ts
    }
    return from === null ? null : { from, to }
  }, [slice])

  const levelSets = useMemo(() => {
    const byImportance = slice.slice().sort((a, b) => (Number(b && b.importance) || 0) - (Number(a && a.importance) || 0))
    return {
      0: clusterPoints,
      1: byImportance.slice(0, MAX_LOD1),
      2: byImportance.slice(0, MAX_LOD2),
    }
  }, [slice, clusterPoints])

  const levelIds = useMemo(() => ({
    0: new Set(levelSets[0].map((point) => point.id)),
    1: new Set(levelSets[1].map((point) => point.id)),
    2: new Set(levelSets[2].map((point) => point.id)),
  }), [levelSets])

  const labelNodes = useMemo(() => levelSets[2].slice(0, TOP_LABELS), [levelSets])

  const adjacency = useMemo(() => buildAdjacency(edges), [edges])
  adjacencyRef.current = adjacency

  const queryHitSet = useMemo(() => new Set(queryPath ? queryPath.hitIds : []), [queryPath])
  const queryHopSet = useMemo(() => new Set(queryPath ? queryPath.hopIds : []), [queryPath])

  /* ----- 数据加载（/api/map；config 由响应初始化相机口径） ----- */
  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    setLoadStatus('loading')
    setLoadError(null)
    apiClient.map({}, controller.signal).then((payload) => {
      if (cancelled) return
      const rawConfig = payload && typeof payload.config === 'object' && payload.config ? payload.config : {}
      const nextConfig = {
        autoRotate: rawConfig.autoRotate !== false,
        spin: Number.isFinite(rawConfig.spin) ? rawConfig.spin : DEFAULT_CONFIG.spin,
        zoomMin: Number.isFinite(rawConfig.zoomMin) ? Math.max(0.01, rawConfig.zoomMin) : DEFAULT_CONFIG.zoomMin,
        zoomMax: Number.isFinite(rawConfig.zoomMax) ? rawConfig.zoomMax : DEFAULT_CONFIG.zoomMax,
        lod: typeof rawConfig.lod === 'string' ? rawConfig.lod : DEFAULT_CONFIG.lod,
        resumeAfterMs: Number.isFinite(rawConfig.resumeAfterMs) ? rawConfig.resumeAfterMs : DEFAULT_CONFIG.resumeAfterMs,
      }
      const nextNodes = Array.isArray(payload && payload.nodes) ? payload.nodes.filter((node) => node && node.id) : []
      const nextClusters = Array.isArray(payload && payload.clusters) ? payload.clusters : []
      const nextEdges = Array.isArray(payload && payload.edges) ? payload.edges : []
      setData({
        layoutVersion: payload && payload.layoutVersion,
        model: payload && payload.model,
        count: payload && Number.isFinite(payload.count) ? payload.count : nextNodes.length,
        radius: payload && payload.radius,
        config: nextConfig,
        nodes: nextNodes,
        clusters: nextClusters,
        edges: nextEdges,
        degraded: Boolean(payload && payload.degraded),
      })
      setAutoRotate(nextConfig.autoRotate)
      setLoadStatus('ready')
    }).catch((error) => {
      if (cancelled || (error && error.name === 'AbortError')) return
      setLoadError(error && error.message ? error.message : String(error || ''))
      setLoadStatus('error')
    })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [apiClient, reloadNonce])

  /* ----- 相机配置同步（来自 /api/map 的 config，不写死） ----- */
  useEffect(() => {
    const camera = cameraRef.current
    camera.zoomMin = config.zoomMin
    camera.zoomMax = config.zoomMax
    camera.spin = config.spin
    camera.resumeAfterMs = config.resumeAfterMs
    camera.autoRotate = autoRotate && config.autoRotate
    if (activeClusterRef.current === null) camera.zoomCap = allViewZoomCap
    camera.zoom = clamp(camera.zoom, camera.zoomMin, Math.min(camera.zoomMax, camera.zoomCap || Infinity))
  }, [autoRotate, config, allViewZoomCap])

  /* ----- prefers-reduced-motion ----- */
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const apply = () => {
      setReducedMotion(Boolean(media.matches))
      reducedMotionRef.current = Boolean(media.matches)
    }
    apply()
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', apply)
      return () => media.removeEventListener('change', apply)
    }
    return undefined
  }, [])

  /* ----- 首次进入提示 1.5s ----- */
  useEffect(() => {
    const timer = setTimeout(() => setShowHint(false), INTRO_HINT_MS)
    return () => clearTimeout(timer)
  }, [])

  /* ----- 卸载时清掉悬停计时器 ----- */
  useEffect(() => () => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
  }, [])

  /* ----- 详情样式覆盖：MemoryDetail 固定 420px → 星图右栏 360px ----- */
  useEffect(() => {
    const style = document.createElement('style')
    style.setAttribute('data-memory-nebula-style', 'map3d')
    style.textContent = '.mn-map-detail > aside{flex:1 1 auto !important;width:100% !important;max-width:100% !important;min-width:0 !important}'
    document.head.appendChild(style)
    return () => { style.remove() }
  }, [])

  /* ----- 详情数据（api.item + api.related；不阻塞渲染） ----- */
  useEffect(() => {
    if (!selectedId) {
      setDetail(null)
      setRelated([])
      setDetailStatus('idle')
      setDetailError(null)
      return undefined
    }
    let cancelled = false
    const controller = new AbortController()
    setDetail(null)
    setRelated([])
    setDetailStatus('loading')
    setDetailError(null)
    apiClient.item(selectedId, controller.signal).then((item) => {
      if (cancelled) return
      setDetail(item && typeof item === 'object' ? item : null)
      setDetailStatus('ready')
    }).catch((error) => {
      if (cancelled || (error && error.name === 'AbortError')) return
      setDetail(null)
      setDetailStatus('error')
      setDetailError(error && error.message ? error.message : String(error || ''))
    })
    apiClient.related(selectedId, { limit: 6, signal: controller.signal }).then((result) => {
      if (cancelled) return
      setRelated(Array.isArray(result && result.items) ? result.items : [])
    }).catch(() => {
      if (!cancelled) setRelated([])
    })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [apiClient, selectedId, detailRetry])

  /* ----- 选中节点消失时清空 ----- */
  useEffect(() => {
    if (selectedId && data && !nodeById.has(selectedId)) setSelectedId(null)
  }, [data, selectedId, nodeById])

  /* ----- 时间切片默认月份 ----- */
  useEffect(() => {
    if (timeMode === 'month' && !timeMonth && months.length) setTimeMonth(months[months.length - 1])
  }, [timeMode, timeMonth, months])

  /* ----- 相机动作 ----- */
  function snapshotCamera() {
    const camera = cameraRef.current
    return {
      q: camera.q.slice(), zoom: camera.zoom, pan: { x: camera.pan.x, y: camera.pan.y },
      target: camera.target.slice(),
    }
  }

  function animateCamera(toQ, toZoom, duration, toPan, toTarget) {
    const camera = cameraRef.current
    const pan = toPan || { x: 0, y: 0 }
    const nextTarget = Array.isArray(toTarget) && toTarget.length >= 3
      ? [toTarget[0], toTarget[1], toTarget[2]]
      : camera.target.slice()
    camera.dragging = false
    camera.inertia = null
    camera.lastInteract = performance.now()
    animRef.current = {
      fromQ: camera.q.slice(),
      toQ: quatNormalize(toQ || IDENTITY),
      fromZoom: camera.zoom,
      toZoom: clamp(toZoom, camera.zoomMin, Math.min(camera.zoomMax, camera.zoomCap || Infinity)),
      fromPan: { x: camera.pan.x, y: camera.pan.y },
      toPan: { x: pan.x, y: pan.y },
      fromTarget: camera.target.slice(),
      toTarget: nextTarget,
      start: performance.now(),
      duration: reducedMotionRef.current ? 0 : duration,
    }
  }

  function resetCamera() {
    focusReturnRef.current = null
    selectReturnRef.current = null
    activeClusterRef.current = null
    cameraRef.current.zoomCap = allViewZoomCap
    // 复位 = 退出簇聚焦，回到整体星云（同时关掉详情面板与选中态）。
    setViewMode('all')
    setSelectedId(null)
    animateCamera(IDENTITY.slice(), Math.min(1, allViewZoomCap), RESET_MS, { x: 0, y: 0 }, [0, 0, 0])
  }

  /** 星簇取景：成员包围盒算距离，簇心做观察中心，保证簇内点都在画面里。 */
  function clusterFit(id) {
    const cluster = clusterById.get(Number(id))
    if (!cluster) return null
    const positions = []
    for (const node of nodes) {
      if (Number(node.cluster) === Number(id) && Array.isArray(node.position)) positions.push(node.position)
    }
    const center = Array.isArray(cluster.center) && cluster.center.length >= 3
      ? [cluster.center[0], cluster.center[1], cluster.center[2]]
      : (fitBBox(positions, { padding: 0.35 }) || {}).center
    if (!Array.isArray(center)) return null
    // 以簇心为球心取「最远成员」半径：旋转到任何角度，整簇仍落在视锥内。
    let radius = 0
    for (const p of positions) {
      if (!Array.isArray(p)) continue
      const d = Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2])
      if (Number.isFinite(d) && d > radius) radius = d
    }
    const tanHalf = Math.tan((FOV / 2) * Math.PI / 180)
    // 垂直和水平取更紧的一边：窄窗口/详情面板打开后画布变窄也不会裁掉簇边缘。
    const size = sizeRef.current
    const aspect = size && size.height > 0 ? Math.max(0.2, size.width / size.height) : 1
    const fitRadius = Math.max(0.05, radius) * 1.35 * Math.max(1, 1 / aspect)
    const distance = fitRadius / Math.max(0.0001, tanHalf)
    return { center, zoom: CAMERA_DISTANCE / Math.max(0.0001, distance) }
  }

  /** 把镜头推到某个星簇：中心对准簇心，距离刚好容纳该簇全部记忆点。 */
  function focusCluster(id) {
    const fit = clusterFit(id)
    if (!fit) return false
    activeClusterRef.current = Number(id)
    // 聚焦期间锁在取景距离：再往里滚会把簇成员转出画布。
    cameraRef.current.zoomCap = Math.max(cameraRef.current.zoomMin, fit.zoom)
    setViewMode('all')
    animateCamera(
      quatFacing(fit.center), clamp(fit.zoom, cameraRef.current.zoomMin, cameraRef.current.zoomMax),
      FOCUS_MS, { x: 0, y: 0 }, fit.center,
    )
    return true
  }

  function focusNode(id) {
    const node = nodeById.get(id)
    if (!node) return
    focusReturnRef.current = snapshotCamera()
    setViewMode('all')
    setSelectedId(id)
    activeClusterRef.current = null
    cameraRef.current.zoomCap = allViewZoomCap
    if (Number.isFinite(Number(node.cluster)) && focusCluster(Number(node.cluster))) return
    animateCamera(
      quatFacing(node.position), clamp(3, cameraRef.current.zoomMin, cameraRef.current.zoomMax),
      FOCUS_MS, { x: 0, y: 0 }, node.position,
    )
  }
  focusNodeRef.current = focusNode

  function enterCluster(id) {
    const cluster = clusterById.get(id)
    if (!cluster) return
    if (!selectReturnRef.current) selectReturnRef.current = snapshotCamera()
    if (!focusCluster(id)) {
      activeClusterRef.current = Number(id)
      animateCamera(
        quatFacing(cluster.center), clamp(2.4, cameraRef.current.zoomMin, cameraRef.current.zoomMax),
        FOCUS_MS, { x: 0, y: 0 }, cluster.center,
      )
    }
    if (cluster.representativeId && nodeById.has(cluster.representativeId)) setSelectedId(cluster.representativeId)
  }

  function fitToIds(ids) {
    activeClusterRef.current = null
    cameraRef.current.zoomCap = allViewZoomCap
    const positions = []
    for (const id of ids) {
      const node = nodeById.get(id)
      if (node && Array.isArray(node.position)) positions.push(node.position)
    }
    if (!positions.length) return
    const box = fitBBox(positions, { padding: 0.2 })
    if (!box) return
    cameraRef.current.zoomCap = allViewZoomCap
    if (!pathReturnRef.current) pathReturnRef.current = snapshotCamera()
    const zoom = CAMERA_DISTANCE / Math.max(0.0001, box.distance)
    animateCamera(quatFacing(box.center), clamp(zoom, cameraRef.current.zoomMin, cameraRef.current.zoomMax), FIT_MS, { x: 0, y: 0 }, box.center)
  }

  function exitQuery() {
    setQueryPath(null)
    setQueryStatus('idle')
    setQueryError(null)
    const saved = pathReturnRef.current
    pathReturnRef.current = null
    if (saved) animateCamera(saved.q, saved.zoom, FADE_EXIT_MS, saved.pan, saved.target)
    else resetCamera()
  }

  /* ----- 查询路径（top5 + 一跳∪二跳） ----- */
  async function runQuery() {
    const query = String(queryInput || '').trim()
    if (!query) return
    setQueryStatus('loading')
    setQueryError(null)
    try {
      const result = await apiClient.search(query, { limit: 5 })
      const items = Array.isArray(result && result.items) ? result.items : []
      const hitIds = []
      for (const item of items) {
        const id = item && item.id
        if (typeof id === 'string' && nodeById.has(id)) hitIds.push(id)
      }
      if (!hitIds.length) {
        setQueryPath(null)
        setQueryStatus('empty')
        return
      }
      const hops = twoHopIds(adjacencyRef.current, hitIds)
      setQueryPath({ query, hitIds, hopIds: hops, startedAt: Date.now() })
      setQueryStatus('idle')
      fitToIds(hitIds)
    } catch (error) {
      setQueryStatus('error')
      setQueryError(error && error.message ? error.message : String(error || ''))
    }
  }

  /* ----- 导出（遵循当前时间切片） ----- */
  async function runExport() {
    setExportState({ status: 'loading', path: '', bytes: 0, tooLarge: false })
    const range = timeMode === 'month' && timeMonth ? monthRangeOf(timeMonth) : null
    const params = { view: range ? 'time' : 'all' }
    if (range) {
      params.from = range[0]
      params.to = range[1]
    }
    try {
      const result = await apiClient.exportMap(params)
      setExportState({
        status: 'done',
        path: String((result && result.path) || ''),
        bytes: Number(result && result.bytes) || 0,
        tooLarge: false,
      })
    } catch (error) {
      const tooLarge = Boolean(error && (error.status === 413 || error.code === 'too-large'))
      setExportState({ status: 'error', path: '', bytes: 0, tooLarge })
    }
  }

  /* ----- 鼠标命中（复用同一帧 projectPoints 缓存） ----- */
  function localPoint(event) {
    const target = canvasRef.current || stageRef.current
    if (!target) return { x: 0, y: 0 }
    const rect = target.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  function pickAt(x, y) {
    const projected = frameRef.current
    const size = sizeRef.current
    if (!projected || !projected.length || !size.width || !size.height) return null
    return pickNearest(projected, {
      x: x - size.width / 2,
      y: y - size.height / 2,
      radius: PICK_RADIUS,
    })
  }

  function clearHover() {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
    hoverRef.current = null
    setTooltip(null)
  }

  function updateHover(x, y) {
    const id = pickAt(x, y)
    if (id === hoverRef.current) return
    hoverRef.current = id
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
    if (!id) {
      setTooltip(null)
      return
    }
    hoverTimerRef.current = setTimeout(() => {
      const ui = uiRef.current
      if (!ui || hoverRef.current !== id) return
      const point = ui.pointById.get(id)
      if (!point) return
      let meta = ''
      if (point.isCluster) {
        const cluster = ui.clusterById.get(Number(point.cluster))
        const representative = cluster && cluster.representativeId ? ui.nodeById.get(cluster.representativeId) : null
        meta = String(point.count || 0) + copy.map.cluster.count
        if (representative) meta += ' · ' + copy.map.cluster.representative + ' ' + titleOf(representative)
      } else {
        const kind = point.kind ? String(point.kind) : ''
        const date = formatDate(point.ts)
        meta = kind ? kind + ' · ' + date : date
      }
      setTooltip({ x, y, title: titleOf(point), meta })
    }, 80)
  }

  function handleNodeClick(id) {
    if (!id) {
      setSelectedId(null)
      activeClusterRef.current = null
      cameraRef.current.zoomCap = allViewZoomCap
      const saved = selectReturnRef.current || focusReturnRef.current
      selectReturnRef.current = null
      focusReturnRef.current = null
      if (saved) animateCamera(saved.q, saved.zoom, RESET_MS, saved.pan, saved.target)
      return
    }
    const clusterId = clusterIdOf(id)
    if (clusterId !== null) {
      enterCluster(clusterId)
      return
    }
    const node = nodeById.get(id)
    if (!node) return
    if (!selectReturnRef.current) selectReturnRef.current = snapshotCamera()
    setSelectedId(id)
    activeClusterRef.current = null
    cameraRef.current.zoomCap = allViewZoomCap
    if (Number.isFinite(Number(node.cluster)) && focusCluster(Number(node.cluster))) return
    animateCamera(
      quatFacing(node.position), clamp(3, cameraRef.current.zoomMin, cameraRef.current.zoomMax),
      FOCUS_MS, { x: 0, y: 0 }, node.position,
    )
  }

  /* ----- 指针交互 ----- */
  function onPointerDown(event) {
    if (event.button !== 0 && event.button !== 1 && event.button !== 2) return
    const stage = stageRef.current
    if (!stage) return
    const point = localPoint(event)
    const pointer = pointerRef.current
    const camera = cameraRef.current
    const panMode = event.button === 1 || event.button === 2 || (event.button === 0 && event.shiftKey)
    pointer.active = true
    pointer.mode = panMode ? 'pan' : 'rotate'
    pointer.lastX = point.x
    pointer.lastY = point.y
    pointer.lastT = performance.now()
    pointer.startX = point.x
    pointer.startY = point.y
    pointer.moved = 0
    pointer.samples = []
    camera.dragging = true
    camera.inertia = null
    camera.lastInteract = performance.now()
    animRef.current = null
    clearHover()
    try {
      if (typeof event.currentTarget.setPointerCapture === 'function') event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      /* 指针捕获尽力而为 */
    }
    if (typeof stage.focus === 'function') stage.focus()
  }

  function onPointerMove(event) {
    const stage = stageRef.current
    if (!stage) return
    const point = localPoint(event)
    const pointer = pointerRef.current
    if (!pointer.active) {
      updateHover(point.x, point.y)
      return
    }
    const now = performance.now()
    const dx = point.x - pointer.lastX
    const dy = point.y - pointer.lastY
    const dt = Math.max(0.001, (now - pointer.lastT) / 1000)
    pointer.lastX = point.x
    pointer.lastY = point.y
    pointer.lastT = now
    pointer.moved += Math.hypot(dx, dy)
    const camera = cameraRef.current
    if (pointer.mode === 'pan') {
      camera.pan.x += dx
      camera.pan.y += dy
    } else if (dx) {
      // 只绕竖直轴左右旋转：上下拖拽不再改俯仰，避免整个星云翻来覆去。
      const delta = { axis: [0, 1, 0], angle: dx * 0.005 }
      camera.q = quatNormalize(quatMultiply(quatFromAxisAngle(delta.axis, delta.angle), camera.q))
      pointer.samples.push({ axis: delta.axis, angle: delta.angle, dt })
      if (pointer.samples.length > 3) pointer.samples.shift()
    }
    camera.lastInteract = now
  }

  function releasePointer(event) {
    try {
      if (event && typeof event.currentTarget.releasePointerCapture === 'function') {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    } catch {
      /* 忽略释放失败 */
    }
  }

  function onPointerUp(event) {
    const pointer = pointerRef.current
    if (!pointer.active) return
    const camera = cameraRef.current
    const wasPan = pointer.mode === 'pan'
    const samples = pointer.samples
    pointer.active = false
    pointer.mode = null
    camera.dragging = false
    camera.lastInteract = performance.now()
    releasePointer(event)
    if (!wasPan && samples.length) {
      let angleSum = 0
      let timeSum = 0
      for (const sample of samples) {
        angleSum += sample.angle
        timeSum += sample.dt
      }
      const speed = timeSum > 0 ? angleSum / timeSum : 0
      if (speed > 0.05) {
        const last = samples[samples.length - 1]
        camera.inertia = { axis: last.axis, anglePerSec: Math.min(8, speed) }
      }
    }
    if (!wasPan && pointer.moved < 6) {
      const point = { x: pointer.startX, y: pointer.startY }
      handleNodeClick(pickAt(point.x, point.y))
    }
  }

  function onPointerCancel(event) {
    const pointer = pointerRef.current
    pointer.active = false
    pointer.mode = null
    cameraRef.current.dragging = false
    releasePointer(event)
  }

  function onPointerLeave() {
    if (!pointerRef.current.active) clearHover()
  }

  function onDoubleClick(event) {
    const point = localPoint(event)
    const id = pickAt(point.x, point.y)
    if (id && clusterIdOf(id) === null) {
      focusNode(id)
      return
    }
    const size = sizeRef.current
    applyZoom(cameraRef.current, 1.8, point.x, point.y, size.width, size.height)
    cameraRef.current.lastInteract = performance.now()
  }

  function onContextMenu(event) {
    event.preventDefault()
  }

  function zoomBy(factor) {
    const size = sizeRef.current
    const camera = cameraRef.current
    animRef.current = null
    applyZoom(camera, factor, size.width / 2, size.height / 2, size.width, size.height)
    camera.lastInteract = performance.now()
  }

  /* ----- 键盘 ----- */
  function handleKeyDown(event) {
    const target = event.target
    const tag = target && target.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (target && target.isContentEditable)) return
    const key = event.key
    const camera = cameraRef.current
    if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown') {
      event.preventDefault()
      const horizontal = key === 'ArrowLeft' || key === 'ArrowRight'
      const axis = horizontal ? [0, 1, 0] : [1, 0, 0]
      const sign = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1
      camera.q = quatNormalize(quatMultiply(quatFromAxisAngle(axis, 0.12 * sign), camera.q))
      camera.lastInteract = performance.now()
      return
    }
    if (key === '+' || key === '=') {
      event.preventDefault()
      zoomBy(1.15)
      return
    }
    if (key === '-' || key === '_') {
      event.preventDefault()
      zoomBy(1 / 1.15)
      return
    }
    if (key === '0') {
      event.preventDefault()
      resetCamera()
      return
    }
    if (key === 'f' || key === 'F') {
      if (selectedId) {
        event.preventDefault()
        focusNode(selectedId)
      }
      return
    }
    if (key === 'Escape') {
      if (selectedId) {
        event.preventDefault()
        event.stopPropagation()
        setSelectedId(null)
        activeClusterRef.current = null
        cameraRef.current.zoomCap = allViewZoomCap
        {
          const saved = selectReturnRef.current || focusReturnRef.current
          selectReturnRef.current = null
          focusReturnRef.current = null
          if (saved) animateCamera(saved.q, saved.zoom, RESET_MS, saved.pan, saved.target)
        }
        return
      }
      if (queryPath) {
        event.preventDefault()
        event.stopPropagation()
        exitQuery()
        return
      }
      if (focusReturnRef.current) {
        event.preventDefault()
        event.stopPropagation()
        const saved = focusReturnRef.current
        focusReturnRef.current = null
        animateCamera(saved.q, saved.zoom, RESET_MS, saved.pan, saved.target)
      }
    }
  }

  /* ----- 最新 UI 快照给渲染循环（每帧只读 ref，不触发 React 渲染） ----- */
  useEffect(() => {
    uiRef.current = {
      nodes,
      slice,
      sliceCount: slice.length,
      sliceRange,
      clusters,
      clusterPoints,
      clusterById,
      edges,
      nodeById,
      pointById,
      levelSets,
      levelIds,
      labelNodes,
      queryPath,
      queryHitSet,
      queryHopSet,
      selectedId,
      viewMode,
      timeMode,
      timeMonth,
      reducedMotion,
      clusterCount: clusters.length,
    }
  })

  /* ----- 事件：检索台 → 星图 ----- */
  useEffect(() => {
    const off = onOpenMap((detailEvent) => {
      const id = detailEvent && typeof detailEvent.focusId === 'string' ? detailEvent.focusId : null
      if (id) focusNodeRef.current(id)
    })
    return off
  }, [])

  /* ----- 挂载时 focusId（shell 暂存，处理完回调清除） ----- */
  useEffect(() => {
    if (!focusId) return
    if (loadStatus === 'ready' && data) {
      focusNodeRef.current(focusId)
      if (typeof onFocusHandled === 'function') onFocusHandled()
      return
    }
    if (loadStatus === 'error') {
      if (typeof onFocusHandled === 'function') onFocusHandled()
    }
  }, [focusId, loadStatus, data, onFocusHandled])

  /* ----- Canvas 渲染循环（只在这里访问 DOM / window） ----- */
  useEffect(() => {
    const canvas = canvasRef.current
    const stage = stageRef.current
    if (!canvas || !stage) return undefined
    const ctx = canvas.getContext('2d')
    if (!ctx) return undefined

    let disposed = false
    let raf = 0
    let width = 0
    let height = 0
    let dpr = 1
    let stars = []
    let lastFrameAt = 0
    let statusAt = 0
    let frameCount = 0
    let fpsEstimate = 0
    const sprites = new Map()

    function buildStars(w, h) {
      // 星野放在球壳上，和星团共用同一套相机：转视角时一起动，
      // 但只跟随约 40% 的旋转量（见绘制处的 quatSlerp），幅度小于星团。
      const count = Math.max(420, Math.min(1400, Math.round((w * h) / 2600)))
      // 银河平面：法线定一个斜角，星带沿大圆分布，转动视角时整条带跟着走。
      const out = []
      for (let index = 0; index < count; index += 1) {
        const radius = 1.5 + Math.random() * 0.7
        // 星星均匀铺满球壳（银河带改由屏幕空间的光带画，任何角度都看得见）。
        const uValue = Math.random() * 2 - 1
        const theta = Math.random() * Math.PI * 2
        const ring = Math.sqrt(Math.max(0, 1 - uValue * uValue))
        const dx = Math.cos(theta) * ring
        const dy = Math.sin(theta) * ring
        const dz = uValue
        out.push({
          id: 'star-' + index,
          position: [dx * radius, dy * radius, dz * radius],
          r: 0.35 + Math.random() * 1.2,
          a: 0.22 + Math.random() * 0.45,
        })
      }
      return out
    }

    function resize() {
      width = Math.max(1, stage.clientWidth)
      height = Math.max(1, stage.clientHeight)
      dpr = Math.min(3, (typeof window !== 'undefined' && window.devicePixelRatio) || 1)
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      canvas.style.width = width + 'px'
      canvas.style.height = height + 'px'
      sizeRef.current = { width, height, dpr }
      stars = buildStars(width, height)
    }

    function spriteFor(color, radius) {
      // 兜底：任何 CSS 变量色都不能进 canvas 渐变，否则 addColorStop 会抛错并中断整帧。
      const safeColor = typeof color === 'string' && color.startsWith('var(') ? '#6EE7FF' : color
      const rounded = Math.max(2, Math.round(radius))
      const key = safeColor + '|' + rounded
      const cached = sprites.get(key)
      if (cached) return cached
      const size = Math.max(8, Math.ceil(rounded * 4))
      const offscreen = document.createElement('canvas')
      offscreen.width = size
      offscreen.height = size
      const offscreenCtx = offscreen.getContext('2d')
      if (offscreenCtx) {
        const center = size / 2
        const gradient = offscreenCtx.createRadialGradient(center, center, 0, center, center, rounded * 1.9)
        gradient.addColorStop(0, hexToRgba(safeColor, 1))
        gradient.addColorStop(0.45, hexToRgba(safeColor, 0.82))
        gradient.addColorStop(1, hexToRgba(color, 0))
        offscreenCtx.fillStyle = gradient
        offscreenCtx.beginPath()
        offscreenCtx.arc(center, center, rounded * 1.9, 0, Math.PI * 2)
        offscreenCtx.fill()
      }
      const entry = { canvas: offscreen, size }
      sprites.set(key, entry)
      return entry
    }

    function drawEdges(screen, list, alpha) {
      if (!list || !list.length || alpha <= 0.01) return
      const step = list.length > MAX_EDGE_DRAW ? Math.ceil(list.length / MAX_EDGE_DRAW) : 1
      ctx.beginPath()
      let drawn = 0
      for (let index = 0; index < list.length; index += step) {
        const edge = list[index]
        if (!Array.isArray(edge) || edge.length < 2) continue
        const from = screen.get(edge[0])
        const to = screen.get(edge[1])
        if (!from || !to) continue
        ctx.moveTo(from.x, from.y)
        ctx.lineTo(to.x, to.y)
        drawn += 1
      }
      if (!drawn) return
      ctx.save()
      ctx.globalAlpha = alpha
      ctx.strokeStyle = hexToRgba(EDGE_COLOR, 0.42)
      ctx.lineWidth = 0.6
      ctx.stroke()
      ctx.restore()
    }

    function visualOf(point, id, ui) {
      let color = clusterColor(point.cluster || 0)
      let radius = (point.isCluster ? 4.5 + Math.log2((Number(point.count) || 1) + 1) * 1.5 : NODE_BASE_RADIUS + (Number.isFinite(point.importance) ? point.importance : 0) * NODE_IMPORTANCE_RADIUS)
      let alpha = point.isCluster ? 0.9 : 0.45 + (Number.isFinite(point.retention) ? point.retention : 0.5) * 0.55
      // 聚焦某个簇时：本簇提亮并稍微放大，其他簇保留但明显压暗。
      const focusClusterId = activeClusterRef.current
      if (focusClusterId !== null) {
        if (Number(point.cluster) === focusClusterId) {
          alpha = Math.min(1, alpha + 0.4)
          radius += 0.8
        } else {
          alpha *= 0.16
        }
      }
      if (ui.queryPath) {
        if (ui.queryHitSet.has(id)) {
          color = pal().cyan
          alpha = 1
          radius += 1.4
        } else if (ui.queryHopSet.has(id)) {
          color = pal().violet
          alpha = 1
          radius += 0.8
        } else {
          alpha = 0.15
        }
      }
      if (id === ui.selectedId) {
        // canvas 渐变不接受 CSS 变量，这里必须用主题的真实色值。
        color = pal().cyan
        alpha = 1
        radius += 3
      } else if (id === hoverRef.current) {
        alpha = 1
        radius += 1.6
      }
      return { color, radius, alpha }
    }

    function paintNodes(list, ui, alphaMul) {
      if (alphaMul <= 0.01) return
      for (const projected of list) {
        if (!projected || projected.visible === false) continue
        const point = ui.pointById.get(projected.id)
        if (!point) continue
        const visual = visualOf(point, projected.id, ui)
        const alpha = visual.alpha * alphaMul
        if (alpha <= 0.02) continue
        const sprite = spriteFor(visual.color, visual.radius)
        ctx.globalAlpha = alpha
        ctx.drawImage(sprite.canvas, projected.x - sprite.size / 2, projected.y - sprite.size / 2)
      }
      ctx.globalAlpha = 1
    }

    function paintLabels(list, ui, alphaMul, level) {
      if (alphaMul <= 0.01) return
      const ids = new Set(ui.labelNodes.map((node) => node.id))
      if (ui.selectedId) ids.add(ui.selectedId)
      if (hoverRef.current) ids.add(hoverRef.current)
      if (level === 0) {
        for (const point of ui.clusterPoints) ids.add(point.id)
      }
      ctx.font = '12px system-ui, "Segoe UI", sans-serif'
      ctx.textBaseline = 'middle'
      for (const projected of list) {
        if (!projected || projected.visible === false || !ids.has(projected.id)) continue
        const point = ui.pointById.get(projected.id)
        if (!point) continue
        let text = titleOf(point)
        if (point.isCluster) text = titleOf(point) + ' ' + String(point.count || 0) + copy.map.cluster.count
        text = truncateText(text, 18)
        if (!text) continue
        ctx.globalAlpha = 0.95 * alphaMul
        ctx.fillStyle = pal().text
        ctx.shadowColor = 'rgba(0,0,0,0.85)'
        ctx.shadowBlur = 5
        ctx.fillText(text, projected.x + 10, projected.y)
        ctx.shadowBlur = 0
        ctx.shadowColor = 'transparent'
      }
      ctx.globalAlpha = 1
    }

    function drawQueryPath(screen, ui, opts, progress, now) {
      const path = ui.queryPath
      if (!path) return
      const camera = cameraRef.current
      const centroid = weightedCentroid(ui.nodeById, path.hitIds)
      let origin = null
      if (centroid) {
        const projected = projectPoints([{ id: '__query__', position: centroid }], camera.q, opts)
        const first = projected[0]
        if (first && first.visible !== false) origin = { x: first.x + camera.pan.x, y: first.y + camera.pan.y }
      }
      ctx.save()
      ctx.setLineDash([4, 4])
      ctx.lineDashOffset = ui.reducedMotion ? 0 : -((now / 24) % 8)
      ctx.lineWidth = 1.2
      const curve = (from, to, seed) => {
        const dx = to.x - from.x
        const dy = to.y - from.y
        const length = Math.hypot(dx, dy) || 1
        const sign = seed % 2 === 0 ? 1 : -1
        const bend = Math.min(80, length * 0.2) * sign
        const nx = -dy / length
        const ny = dx / length
        strokePartialCurve(
          ctx,
          from.x, from.y,
          from.x + dx * 0.33 + nx * bend, from.y + dy * 0.33 + ny * bend,
          from.x + dx * 0.66 + nx * bend, from.y + dy * 0.66 + ny * bend,
          to.x, to.y,
          progress,
        )
      }
      if (origin) {
        ctx.strokeStyle = hexToRgba(pal().cyan, 0.7)
        path.hitIds.forEach((id, index) => {
          const point = screen.get(id)
          if (point) curve(origin, point, index)
        })
        ctx.strokeStyle = hexToRgba(pal().violet, 0.55)
        path.hopIds.forEach((id, index) => {
          const point = screen.get(id)
          if (!point) return
          let nearest = origin
          let best = Infinity
          for (const hitId of path.hitIds) {
            const hit = screen.get(hitId)
            if (!hit) continue
            const distance = Math.hypot(hit.x - point.x, hit.y - point.y)
            if (distance < best) {
              best = distance
              nearest = hit
            }
          }
          curve(nearest, point, index)
        })
      }
      ctx.restore()
      if (origin) {
        ctx.save()
        ctx.strokeStyle = pal().cyan
        ctx.globalAlpha = 0.8
        ctx.lineWidth = 1.2
        ctx.beginPath()
        ctx.arc(origin.x, origin.y, 4 + progress * 5, 0, Math.PI * 2)
        ctx.stroke()
        ctx.restore()
      }
    }

    function frame(timestamp) {
      if (disposed) return
      raf = window.requestAnimationFrame(frame)
      const ui = uiRef.current
      const camera = cameraRef.current
      if (!ui || !width || !height) return
      let dt = lastFrameAt ? (timestamp - lastFrameAt) / 1000 : 0
      lastFrameAt = timestamp
      if (dt > 0.05) dt = 0.05

      /* 相机：复位/聚焦/fit 动画优先，其次是惯性、自转 */
      const anim = animRef.current
      if (anim) {
        const raw = anim.duration > 0 ? (timestamp - anim.start) / anim.duration : 1
        const t = clamp(raw, 0, 1)
        const eased = 1 - Math.pow(1 - t, 3)
        camera.q = quatNormalize(quatSlerp(anim.fromQ, anim.toQ, eased))
        camera.zoom = lerp(anim.fromZoom, anim.toZoom, eased)
        camera.pan.x = lerp(anim.fromPan.x, anim.toPan.x, eased)
        camera.pan.y = lerp(anim.fromPan.y, anim.toPan.y, eased)
        camera.target[0] = lerp(anim.fromTarget[0], anim.toTarget[0], eased)
        camera.target[1] = lerp(anim.fromTarget[1], anim.toTarget[1], eased)
        camera.target[2] = lerp(anim.fromTarget[2], anim.toTarget[2], eased)
        if (t >= 1) animRef.current = null
      } else if (!camera.dragging) {
        const inertia = camera.inertia
        if (inertia) {
          if (Math.abs(inertia.anglePerSec) > 0.02) {
            camera.q = quatNormalize(quatMultiply(quatFromAxisAngle(inertia.axis, inertia.anglePerSec * dt), camera.q))
            inertia.anglePerSec *= Math.pow(0.92, dt * 60)
          } else {
            camera.inertia = null
          }
        }
        if (camera.autoRotate && !reducedMotionRef.current && timestamp - camera.lastInteract > camera.resumeAfterMs) {
          camera.q = quatNormalize(quatMultiply(quatFromAxisAngle([0, 1, 0], camera.spin * dt), camera.q))
        }
      }

      /* LOD（带滞后 + 150ms 交叉淡入淡出） */
      const lod = lodRef.current
      const targetLevel = ui.viewMode === 'cluster' ? 0 : lodForZoom(camera.zoom, lod.level)
      if (targetLevel !== lod.level) {
        lod.prev = lod.level
        lod.level = targetLevel
        lod.fadeStart = timestamp
      }
      const fade = lod.prev === null ? 1 : clamp((timestamp - lod.fadeStart) / LOD_FADE_MS, 0, 1)
      if (fade >= 1) lod.prev = null
      const level = lod.level
      const opts = {
        fov: FOV,
        near: NEAR,
        far: FAR,
        distance: CAMERA_DISTANCE / Math.max(0.0001, camera.zoom),
        width,
        height,
        radius: 1,
        origin: camera.target,
        // 星图用正交投影：点在相机背后也照样投影，旋转时不会成片消失。
        ortho: true,
      }

      /* 当前级别投影（拾取与渲染共用这一份） */
      const projected = projectPoints(ui.levelSets[level] || [], camera.q, opts)
      const levelIds = ui.levelIds[level] || new Set()
      const extras = []
      if (ui.selectedId && !levelIds.has(ui.selectedId)) extras.push(ui.selectedId)
      if (ui.queryPath) {
        for (const id of ui.queryPath.hitIds) {
          if (!levelIds.has(id) && !extras.includes(id)) extras.push(id)
        }
        for (const id of ui.queryPath.hopIds) {
          if (!levelIds.has(id) && !extras.includes(id)) extras.push(id)
        }
      }
      // 簇聚焦时其他簇仍然渲染，只在视觉上压暗；当前簇的成员强制参与渲染并提亮。
      const activeCluster = activeClusterRef.current
      if (activeCluster !== null) {
        for (const node of ui.nodes) {
          if (Number(node.cluster) === activeCluster && !levelIds.has(node.id) && !extras.includes(node.id)) {
            extras.push(node.id)
          }
        }
      }
      if (extras.length) {
        const extraPoints = []
        for (const id of extras) {
          const node = ui.nodeById.get(id)
          if (node && Array.isArray(node.position)) extraPoints.push({ id, position: node.position })
        }
        if (extraPoints.length) {
          const extraProjected = projectPoints(extraPoints, camera.q, opts)
          for (const item of extraProjected) projected.push(item)
        }
      }
      const screen = new Map()
      const visible = []
      for (const item of projected) {
        if (!item || item.visible === false) continue
        item.x += camera.pan.x
        item.y += camera.pan.y
        screen.set(item.id, item)
        visible.push(item)
      }
      visible.sort((a, b) => b.depth - a.depth)
      frameRef.current = visible

      /* 绘制 */
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, width, height)
      // 银河底：固定深蓝夜色 + 25% 主题底色，保留星图原本的颜色；主题只给一点色偏。
      ctx.fillStyle = mixHex(GALAXY.bg, pal().bg, 0.25)
      ctx.fillRect(0, 0, width, height)
      const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, Math.max(width, height) * 1.2)
      glow.addColorStop(0, hexToRgba(pal().cyan, 0.1))
      glow.addColorStop(0.5, hexToRgba(GALAXY.bandB, 0.07))
      glow.addColorStop(1, hexToRgba(GALAXY.bg, 0))
      ctx.fillStyle = glow
      ctx.fillRect(0, 0, width, height)
      ctx.save()
      ctx.translate(width / 2, height / 2)

      if (stars.length) {
        const starQ = quatSlerp([0, 0, 0, 1], camera.q, 0.4)
        const starOpts = { fov: FOV, near: NEAR, far: FAR, distance: CAMERA_DISTANCE, width, height, radius: 1 }
        // 银河带柔光：屏幕空间常驻（不随视角消失），只用相机姿态做一点轻微倾斜；
        // 先画带子、再压暗中心，最后才画星团，保证星团对比度不被抢。
        const axisPoints = projectPoints([{ id: 'axis-x', position: [1.7, 0, 0] }], starQ, starOpts)
        const axisX = axisPoints[0]
        const tilt = axisX && axisX.visible ? Math.atan2(axisX.y, axisX.x) * 0.22 : 0
        const bandAngle = -0.44 + (Number.isFinite(tilt) ? tilt : 0)
        const bandWidth = Math.max(width, height) * 0.34
        const diag = Math.max(width, height) * 1.9
        ctx.save()
        ctx.translate(camera.pan.x * 0.25, camera.pan.y * 0.25)
        ctx.rotate(bandAngle)
        const bandGradient = ctx.createLinearGradient(0, -bandWidth, 0, bandWidth)
        bandGradient.addColorStop(0, hexToRgba(GALAXY.bandA, 0))
        bandGradient.addColorStop(0.3, hexToRgba(GALAXY.bandA, 0.26))
        bandGradient.addColorStop(0.5, hexToRgba(GALAXY.bandB, 0.42))
        bandGradient.addColorStop(0.7, hexToRgba(GALAXY.bandA, 0.26))
        bandGradient.addColorStop(1, hexToRgba(GALAXY.bandA, 0))
        ctx.fillStyle = bandGradient
        ctx.fillRect(-diag, -bandWidth, diag * 2, bandWidth * 2)
        ctx.restore()
        const centerDim = ctx.createRadialGradient(0, 0, 0, 0, 0, Math.max(width, height) * 0.34)
        centerDim.addColorStop(0, hexToRgba(GALAXY.bg, 0.5))
        centerDim.addColorStop(1, hexToRgba(GALAXY.bg, 0))
        ctx.fillStyle = centerDim
        ctx.fillRect(-width, -height, width * 2, height * 2)
        const projectedStars = projectPoints(stars, starQ, starOpts)
        ctx.fillStyle = GALAXY.star
        for (let index = 0; index < projectedStars.length; index += 1) {
          const item = projectedStars[index]
          if (!item.visible) continue
          const star = stars[index]
          ctx.globalAlpha = Math.min(0.95, star.a + 0.1)
          ctx.beginPath()
          ctx.arc(item.x + camera.pan.x * 0.35, item.y + camera.pan.y * 0.35, star.r, 0, Math.PI * 2)
          ctx.fill()
        }
      }
      ctx.globalAlpha = 1

      /* 聚焦星簇：在簇心补一块柔光，让当前簇从压暗的背景里跳出来。 */
      const lightClusterId = activeClusterRef.current
      if (lightClusterId !== null) {
        const cluster = ui.clusterById.get(Number(lightClusterId))
        const center = cluster && Array.isArray(cluster.center) ? cluster.center : null
        if (center) {
          const light = projectPoints([{ id: '__focus_light__', position: center }], camera.q, opts)[0]
          if (light && light.visible) {
            let worldRadius = 0
            for (const node of ui.nodes) {
              if (Number(node.cluster) !== Number(lightClusterId) || !Array.isArray(node.position)) continue
              const [x, y, z] = node.position
              const d = Math.hypot(x - center[0], y - center[1], z - center[2])
              if (Number.isFinite(d) && d > worldRadius) worldRadius = d
            }
            const focal = (height / 2) / Math.tan((FOV / 2) * Math.PI / 180)
            const scale = focal / Math.max(0.0001, opts.distance)
            const screenRadius = clamp(worldRadius * scale * 2.4, 40, Math.max(width, height) * 0.5)
            const color = clusterColor(Number(lightClusterId))
            const glow = ctx.createRadialGradient(light.x, light.y, 0, light.x, light.y, screenRadius)
            glow.addColorStop(0, hexToRgba(color, 0.3))
            glow.addColorStop(0.45, hexToRgba(color, 0.12))
            glow.addColorStop(1, hexToRgba(color, 0))
            ctx.save()
            ctx.globalCompositeOperation = 'lighter'
            ctx.fillStyle = glow
            ctx.beginPath()
            ctx.arc(light.x, light.y, screenRadius, 0, Math.PI * 2)
            ctx.fill()
            ctx.restore()
          }
        }
      }

      /* 上一级别（淡出） */
      if (lod.prev !== null && fade < 1) {
        const previousPoints = ui.levelSets[lod.prev] || []
        const previousProjected = projectPoints(previousPoints, camera.q, opts)
        const previousScreen = new Map()
        const previousVisible = []
        for (const item of previousProjected) {
          if (!item || item.visible === false) continue
          item.x += camera.pan.x
          item.y += camera.pan.y
          previousScreen.set(item.id, item)
          previousVisible.push(item)
        }
        previousVisible.sort((a, b) => b.depth - a.depth)
        drawEdges(previousScreen, ui.edges, (1 - fade) * 0.8)
        paintNodes(previousVisible, ui, 1 - fade)
      }

      /* 当前级别：边 → 查询曲线 → 节点 → 标签 */
      drawEdges(screen, ui.edges, fade)
      const progress = ui.queryPath && !ui.reducedMotion
        ? clamp((Date.now() - ui.queryPath.startedAt) / FIT_MS, 0, 1)
        : 1
      drawQueryPath(screen, ui, opts, progress, timestamp)
      paintNodes(visible, ui, fade)
      paintLabels(visible, ui, fade, level)

      /* 选中环 */
      const selected = screen.get(ui.selectedId)
      if (selected) {
        ctx.save()
        ctx.strokeStyle = pal().cyan
        ctx.globalAlpha = 0.9
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.arc(selected.x, selected.y, 9, 0, Math.PI * 2)
        ctx.stroke()
        ctx.restore()
      }
      ctx.restore()

      /* 状态（节流 500ms，不逐帧 setState） */
      frameCount += 1
      if (!statusAt) statusAt = timestamp
      if (timestamp - statusAt >= 500) {
        fpsEstimate = Math.round((frameCount * 1000) / Math.max(1, timestamp - statusAt))
        frameCount = 0
        statusAt = timestamp
        const zoom = Math.round(camera.zoom * 100) / 100
        setStatusInfo((previous) => (
          previous.zoom === zoom && previous.nodes === ui.sliceCount && previous.fps === fpsEstimate
            ? previous
            : { zoom, nodes: ui.sliceCount, fps: fpsEstimate }
        ))
      }
    }

    const onWheel = (event) => {
      event.preventDefault()
      const rect = canvas.getBoundingClientRect()
      const x = event.clientX - rect.left
      const y = event.clientY - rect.top
      const camera = cameraRef.current
      const size = sizeRef.current
      const factor = Math.exp(-event.deltaY * 0.0015)
      animRef.current = null
      applyZoom(camera, factor, x, y, size.width, size.height)
      camera.lastInteract = performance.now()
    }

    let observer = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => resize())
      observer.observe(stage)
    }
    window.addEventListener('resize', resize)
    canvas.addEventListener('wheel', onWheel, { passive: false })
    resize()
    if (typeof stage.focus === 'function') stage.focus()
    raf = window.requestAnimationFrame(frame)

    return () => {
      disposed = true
      if (observer) observer.disconnect()
      window.removeEventListener('resize', resize)
      canvas.removeEventListener('wheel', onWheel)
      window.cancelAnimationFrame(raf)
    }
  }, [])

  /* ----- 文案/状态派生 ----- */
  const sliceLabel = sliceRange
    ? formatDate(sliceRange.from) + ' - ' + formatDate(sliceRange.to)
    : ''
  const exportNote = exportState.status === 'loading'
    ? copy.map.export.exporting
    : exportState.status === 'done'
      ? copy.map.export.done + ' · ' + copy.map.export.size + ' ' + formatBytes(exportState.bytes) + ' · ' + copy.map.export.path + ' ' + exportState.path
      : exportState.status === 'error'
        ? (exportState.tooLarge ? copy.map.export.tooLarge : copy.map.error)
        : ''
  const queryNotice = queryStatus === 'empty'
    ? copy.map.query.noHit
    : queryStatus === 'error'
      ? copy.map.error + (queryError ? ' · ' + queryError : '')
      : ''

  function openInSearch() {
    if (!detail) return
    const query = queryPath && queryPath.query ? queryPath.query : titleOf(detail)
    emitOpenSearch(query, detail.id)
  }

  function openRelated(item) {
    const id = item && item.id
    if (typeof id === 'string' && nodeById.has(id)) focusNode(id)
  }

  /* ----- 工具条子节点 ----- */
  const toolbarChildren = [
    h(MapButton, {
      key: 'view-all',
      label: copy.map.view.all,
      active: viewMode === 'all' && timeMode === 'all',
      onClick: () => { setViewMode('all'); setTimeMode('all') },
    }),
    h(MapButton, {
      key: 'view-cluster',
      label: copy.map.view.cluster,
      active: viewMode === 'cluster',
      onClick: () => setViewMode(viewMode === 'cluster' ? 'all' : 'cluster'),
    }),
    h(MapButton, {
      key: 'view-time',
      label: copy.map.view.time,
      active: timeMode === 'month',
      onClick: () => {
        if (timeMode === 'month') {
          setTimeMode('all')
          return
        }
        setViewMode('all')
        setTimeMode('month')
        if (!timeMonth && months.length) setTimeMonth(months[months.length - 1])
      },
    }),
    h(MapButton, {
      key: 'view-query',
      label: queryPath ? copy.map.query.exit : copy.map.view.queryPath,
      active: Boolean(queryPath),
      onClick: () => {
        if (queryPath) {
          exitQuery()
          return
        }
        if (queryInputRef.current && typeof queryInputRef.current.focus === 'function') queryInputRef.current.focus()
      },
    }),
    h(MapButton, { key: 'reset', label: copy.map.toolbar.reset, onClick: resetCamera }),
    h(MapButton, {
      key: 'auto-rotate',
      label: copy.map.toolbar.autoRotate,
      active: autoRotate,
      onClick: () => setAutoRotate(!autoRotate),
    }),
    h(MapButton, {
      key: 'export',
      label: exportState.status === 'loading' ? copy.map.export.exporting : copy.map.toolbar.export,
      disabled: exportState.status === 'loading',
      onClick: runExport,
    }),
    h('input', {
      key: 'query-input',
      ref: queryInputRef,
      type: 'search',
      value: queryInput,
      placeholder: copy.map.query.placeholder,
      'aria-label': copy.map.query.placeholder,
      style: S.search,
      onChange: (event) => setQueryInput(event.target.value),
      onKeyDown: (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          runQuery()
        }
      },
    }),
  ]
  if (timeMode === 'month') {
    toolbarChildren.push(h(
      'select',
      {
        key: 'month',
        value: timeMonth,
        style: S.select,
        'aria-label': copy.map.time.month,
        onChange: (event) => setTimeMonth(event.target.value),
      },
      months.map((month) => h('option', { key: month, value: month }, month)),
    ))
  }
  if (exportNote) {
    // 导出完成后路径单独占一行、居中并允许换行，长路径也能完整看见（不再截断成 …）。
    const done = exportState.status === 'done'
    toolbarChildren.push(h('span', {
      key: 'export-note',
      style: done ? S.exportNote : S.exportNoteInline,
      title: exportState.path || undefined,
      role: done ? 'status' : undefined,
    }, exportNote))
  }

  const statusText = copy.map.status.zoom + ' ' + statusInfo.zoom.toFixed(2) + 'x'
    + ' · ' + copy.map.status.nodes + ' ' + statusInfo.nodes
    + ' · ' + copy.map.status.fps + ' ' + statusInfo.fps

  return h(
    'div',
    { style: S.root },
    h(
      'section',
      {
        ref: stageRef,
        style: S.stage,
        tabIndex: 0,
        role: 'application',
        'aria-label': copy.map.title,
        onKeyDown: handleKeyDown,
      },
      h('canvas', {
        ref: canvasRef,
        style: S.canvas,
        'aria-hidden': 'true',
        onPointerDown,
        onPointerMove,
        onPointerUp,
        onPointerCancel,
        onPointerLeave,
        onDoubleClick,
        onContextMenu,
      }),
      h('div', { style: S.toolbar }, toolbarChildren),
      showHint && loadStatus === 'ready' ? h('div', { style: S.hint, role: 'status' }, copy.map.hint) : null,
      queryNotice ? h('div', { style: S.queryNotice, role: 'status' }, queryNotice) : null,
      h(Legend),
      h(
        'div',
        { style: S.status, 'aria-live': 'off' },
        h('span', null, statusText),
        timeMode === 'month' && sliceLabel ? h('span', null, sliceLabel) : null,
      ),
      tooltip
        ? h(
            'div',
            { style: { ...S.tooltip, left: tooltip.x + 14, top: tooltip.y + 14 } },
            h('div', null, tooltip.title),
            h('div', { style: S.tooltipMeta }, tooltip.meta),
          )
        : null,
      loadStatus === 'loading'
        ? h('div', { style: S.overlay, role: 'status' }, copy.state.loading)
        : null,
      loadStatus === 'error'
        ? h(
            'div',
            { style: S.overlay },
            h(
              'div',
              { style: S.overlayPanel },
              h('p', { style: { margin: 0 } }, copy.map.error + (loadError ? ' · ' + loadError : '')),
              h('button', {
                type: 'button',
                style: { ...S.btn, ...S.btnActive },
                onClick: () => setReloadNonce((value) => value + 1),
              }, copy.action.retry),
            ),
          )
        : null,
      loadStatus === 'ready' && nodes.length === 0
        ? h(
            'div',
            { style: S.overlay },
            h(
              'div',
              { style: S.overlayPanel },
              h('p', { style: { margin: 0 } }, copy.map.empty),
              h('button', {
                type: 'button',
                style: S.btn,
                onClick: () => setReloadNonce((value) => value + 1),
              }, copy.action.retry),
            ),
          )
        : null,
    ),
    selectedId
      ? h(DetailPanel, {
        detail,
        related,
        status: detailStatus,
        error: detailError,
        onRetry: () => setDetailRetry((value) => value + 1),
        onOpen: openRelated,
        onOpenInSearch: openInSearch,
        onLocate: () => focusNode(selectedId),
      })
      : null,
  )
}

exports.MapView = MapView;
return module.exports; };
__m["lib/map-math.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
/**
 * client/src/lib/map-math.js — 3D 星图数学纯函数（M5b · 所有者：map-math 子 agent）
 *
 * 接口口径：docs/interfaces/M5b-接口合同.md §5（冻结）+ docs/stages/M5b-3D星图与导出.md §4.2/§4.3/§4.5/§4.6。
 * 纯函数、node 可测：零 import、不读 DOM、无网络、无副作用；任何输入不抛错。
 *
 * 坐标与相机口径（渲染 / 导出侧照此对齐）：
 * - 四元数为 [x, y, z, w] 数组，Hamilton 顺序：quatMultiply(a, b) = a*b，作用于向量时 b 先、a 后。
 * - 场景绕原点旋转（场景四元数 q），相机固定在 +z 轴 distance 处、朝 −z 方向看向原点、up = +y。
 * - 相机空间点 p（已旋转）：depth = distance − p.z（相机前方距离；相机后方为负）。
 * - 焦距 focal = (height/2) / tan(fov/2)，fov 为垂直视场角（度）。
 * - 投影返回的 x/y 是「以画布中心为原点」的屏幕像素：x 向右为正，y 向下为正
 *   （相机空间 +y 在屏幕上方，故 y 取负）。
 * - visible：near ≤ depth ≤ far 且 |sx| ≤ width/2 且 |sy| ≤ height/2（含边界）。
 *
 * 防御性约定（非法输入不抛错、不产生 NaN）：
 * - 四元数 / 向量入参缺项或分量非有限 → 该分量按 0 处理。
 * - 全零（长度 0）四元数归一化时返回单位四元数；零长轴或非有限角度的轴角构造返回单位四元数。
 * - 非有限 point（含任一 NaN 分量）整体视为非法：投影返回 x=0、y=0、depth=Infinity、visible=false
 *   ——宁可不画，也不画在错误位置；相机后方（depth ≤ 0）同样不投影，x/y 返回 0。
 * - pickNearest 跳过 visible !== true 与坐标非有限的条目（背面节点不会被拾取）。
 *
 * 缩放（0.3–8x）：本模块不内置缩放语义。视图侧可用 projectPoints 的 opts.radius（世界缩放倍率，
 * position × radius 后投影）承载「场景放大」，或直接调 opts.distance（注意同步放大 far）。
 */

// ---------------------------------------------------------------- 冻结常量

/** 默认垂直视场角（度）。 */
const FOV = 45

/** 近裁剪面（相机前方距离）。 */
const NEAR = 0.1

/** 远裁剪面（相机前方距离）。 */
const FAR = 10

/** 默认相机到原点距离。 */
const CAMERA_DISTANCE = 3.2

/** 屏幕拾取命中半径（像素）。 */
const PICK_RADIUS = 12

/** 惯性阻尼：松手后每帧角速度乘数（M5b §4.2）。 */
const INERTIA_DAMPING = 0.92

/** 慢速自转角速度（rad/s，M5b §4.2）。 */
const SPIN_RAD_S = 0.2

/** 缩放下限（倍）。 */
const ZOOM_MIN = 0.3

/** 缩放上限（倍）。 */
const ZOOM_MAX = 8

/** 停止操作后恢复慢速自转的等待时间（毫秒）。 */
const RESUME_AFTER_MS = 2000

// ---------------------------------------------------------------- 内部工具

/** 默认投影参数（合同 §5）。 */
const DEFAULT_PROJECTION = {
  fov: FOV,
  near: NEAR,
  far: FAR,
  distance: CAMERA_DISTANCE,
  width: 800,
  height: 600,
}

/** 拖拽增量 → 角度系数（rad/px，M5b §4.2）。 */
const DRAG_RAD_PER_PX = 0.005

/** quatSlerp 认为夹角过小、退化为 lerp 的 dot 阈值。 */
const SLERP_LERP_DOT = 0.9995

/** 单位四元数。 */
const IDENTITY = [0, 0, 0, 1]

/** 读取四元数 4 分量：缺项 / 非有限按 0。 */
function quatComps(q) {
  const a = Array.isArray(q) ? q : []
  const out = [0, 0, 0, 0]
  for (let i = 0; i < 4; i++) {
    const v = a[i]
    out[i] = Number.isFinite(v) ? v : 0
  }
  return out
}

/** 读取向量 3 分量：缺项 / 非有限按 0。 */
function vecComps(v) {
  const a = Array.isArray(v) ? v : []
  const out = [0, 0, 0]
  for (let i = 0; i < 3; i++) {
    const x = a[i]
    out[i] = Number.isFinite(x) ? x : 0
  }
  return out
}

/** 用已归一化四元数旋转向量（rotateVec 与 projectPoints 共用公式）。 */
function rotateNormalized(qx, qy, qz, qw, vx, vy, vz) {
  const tx = 2 * (qy * vz - qz * vy)
  const ty = 2 * (qz * vx - qx * vz)
  const tz = 2 * (qx * vy - qy * vx)
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ]
}

/**
 * 透视核心：旋转后的相机空间坐标 → { x, y, depth, visible }（不含 id）。
 * 非有限坐标 → x=0、y=0、depth=Infinity、visible=false；depth ≤ 0 → x=0、y=0、visible=false。
 */
function projectRotated(rx, ry, rz, o) {
  if (!Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(rz)) {
    return { x: 0, y: 0, depth: Infinity, visible: false }
  }
  const depth = o.distance - rz
  if (!(depth > 0)) {
    return { x: 0, y: 0, depth, visible: false }
  }
  const focal = (o.height / 2) / Math.tan((o.fov / 2) * Math.PI / 180)
  if (!Number.isFinite(focal) || !(focal > 0)) {
    return { x: 0, y: 0, depth, visible: false }
  }
  const sx = (rx * focal) / depth
  const sy = (ry * focal) / depth
  const visible =
    depth >= o.near &&
    depth <= o.far &&
    Math.abs(sx) <= o.width / 2 &&
    Math.abs(sy) <= o.height / 2
  // || 0 仅用于把 ±0 统一为 +0，避免输出负零（其余值不受影响）
  return { x: sx || 0, y: -sy || 0, depth, visible }
}

/** 合并投影参数：仅接受有限数值，非法项逐项回落默认值。 */
function projectionOpts(opts) {
  const out = { ...DEFAULT_PROJECTION }
  if (opts && typeof opts === 'object') {
    for (const key of Object.keys(DEFAULT_PROJECTION)) {
      const v = opts[key]
      if (Number.isFinite(v)) out[key] = v
    }
  }
  return out
}

// ---------------------------------------------------------------- 四元数

/**
 * 轴角 → 四元数。axis 为 [x,y,z]（不要求归一化，分量缺项/非有限按 0）；angle 为弧度。
 * 轴长度为 0 或 angle 非有限时返回单位四元数。返回已归一化的 [x,y,z,w]。
 *
 * @param {number[]} axis
 * @param {number} angle
 * @returns {number[]}
 */
function quatFromAxisAngle(axis, angle) {
  if (!Number.isFinite(angle)) return IDENTITY.slice()
  const [ax, ay, az] = vecComps(axis)
  const len = Math.hypot(ax, ay, az)
  if (!(len > 0)) return IDENTITY.slice()
  const half = angle / 2
  const s = Math.sin(half) / len
  return quatNormalize([ax * s, ay * s, az * s, Math.cos(half)])
}

/**
 * 四元数乘法（Hamilton 顺序 a*b）。作用于向量时 rotateVec(a*b, v) = rotateVec(a, rotateVec(b, v))，
 * 即 b 的旋转先作用、a 的旋转后作用——M5b §4.2 的新拖拽左乘 q = normalize(drag * q) 与此配套。
 * 裸代数：分量缺项/非有限按 0，输出不强制归一化（组合本模块其他函数返回的单位四元数时自然为单位）。
 *
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number[]}
 */
function quatMultiply(a, b) {
  const [ax, ay, az, aw] = quatComps(a)
  const [bx, by, bz, bw] = quatComps(b)
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]
}

/**
 * 归一化四元数。分量缺项/非有限按 0；全零（长度 0）四元数返回单位四元数。
 *
 * @param {number[]} q
 * @returns {number[]}
 */
function quatNormalize(q) {
  const [x, y, z, w] = quatComps(q)
  const len = Math.hypot(x, y, z, w)
  if (!(len > 0)) return IDENTITY.slice()
  return [x / len, y / len, z / len, w / len]
}

/**
 * 球面插值（短路径）。t ∈ [0,1]（越界截断、非有限按 0）；t=0 返回归一化的 a，t=1 返回归一化的 b。
 * a、b 接近对径（同一旋转的两种表示）时翻转 b 走短路径；夹角过小（dot > 0.9995）退化为 lerp + 归一化。
 * 输入不要求归一化；返回值总是归一化四元数，任何输入不产生 NaN。
 *
 * @param {number[]} a
 * @param {number[]} b
 * @param {number} t
 * @returns {number[]}
 */
function quatSlerp(a, b, t) {
  const qa = quatNormalize(a)
  const qb = quatNormalize(b)
  const k = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0
  if (k <= 0) return qa.slice()
  if (k >= 1) return qb.slice()
  let d = qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3]
  let bx = qb[0]
  let by = qb[1]
  let bz = qb[2]
  let bw = qb[3]
  if (d < 0) {
    bx = -bx
    by = -by
    bz = -bz
    bw = -bw
    d = -d
  }
  if (d > SLERP_LERP_DOT) {
    return quatNormalize([
      qa[0] + (bx - qa[0]) * k,
      qa[1] + (by - qa[1]) * k,
      qa[2] + (bz - qa[2]) * k,
      qa[3] + (bw - qa[3]) * k,
    ])
  }
  const theta = Math.acos(d)
  const s = Math.sin(theta)
  const wa = Math.sin((1 - k) * theta) / s
  const wb = Math.sin(k * theta) / s
  return quatNormalize([
    qa[0] * wa + bx * wb,
    qa[1] * wa + by * wb,
    qa[2] * wa + bz * wb,
    qa[3] * wa + bw * wb,
  ])
}

/**
 * 用四元数 q 旋转向量 v（v 不归一化，分量缺项/非有限按 0）。
 * q 内部先归一化（非法/全零 → 单位四元数 → 不旋转）。实现用 v' = v + w·t + u×t，t = 2·(u×v)。
 *
 * @param {number[]} q
 * @param {number[]} v
 * @returns {number[]}
 */
function rotateVec(q, v) {
  const [qx, qy, qz, qw] = quatNormalize(q)
  const [vx, vy, vz] = vecComps(v)
  return rotateNormalized(qx, qy, qz, qw, vx, vy, vz)
}

// ---------------------------------------------------------------- 拖拽

/**
 * 拖拽增量 → 屏幕空间轴角（M5b §4.2）。
 * axis = normalize([dy, dx, 0])（恒在屏幕平面内，z=0；长度 0 时退化 [0,0,1]），
 * angle = hypot(dx, dy) * 0.005。
 * 方向语义（抓取式）：向右拖 → 前方表面向右转（轴 +y）；向下拖 → 前方表面向下转（轴 +x）。
 *
 * @param {number} dx
 * @param {number} dy
 * @returns {{ axis: number[], angle: number }}
 */
function axisAngleFromDrag(dx, dy) {
  const x = Number.isFinite(dx) ? dx : 0
  const y = Number.isFinite(dy) ? dy : 0
  const len = Math.hypot(x, y)
  if (!(len > 0)) return { axis: [0, 0, 1], angle: 0 }
  return { axis: [y / len, x / len, 0], angle: len * DRAG_RAD_PER_PX }
}

// ---------------------------------------------------------------- 投影

/**
 * 透视投影单点（M5b §4.3：fov 45°、near 0.1、far 10、distance 3.2、画布 800×600）。
 * point 是「旋转后的相机空间坐标」[x,y,z]——本函数不再做旋转；先 rotateVec 再调本函数。
 * opts 可逐项覆盖 { fov, near, far, distance, width, height }（非有限项回落默认）。
 * 返回 { x, y, depth, visible }：
 * - x/y：以画布中心为原点的屏幕像素，x 向右为正、y 向下为正；depth ≤ 0（相机后方）或
 *   point 非有限时 x/y 为 0；视锥外（near/far/画布范围）的点仍返回真实投影坐标，由 visible=false 标记。
 * - depth：相机前方距离（distance − z）；相机后方为负、point 非有限为 Infinity。
 * - visible：near ≤ depth ≤ far 且投影落在画布范围内（含边界）。
 *
 * @param {number[]} point
 * @param {{ fov?: number, near?: number, far?: number, distance?: number, width?: number, height?: number }} [opts]
 * @returns {{ x: number, y: number, depth: number, visible: boolean }}
 */
function perspectiveProject(point, opts = {}) {
  const a = Array.isArray(point) ? point : []
  const r = projectRotated(a[0], a[1], a[2], projectionOpts(opts))
  return { x: r.x, y: r.y, depth: r.depth, visible: r.visible }
}

/**
 * 批量投影：先 rotateVec（四元数旋转）再 perspectiveProject，渲染与拾取共用同一帧投影缓存。
 * points 为 { id, position:[x,y,z] }[]；q 为场景四元数；opts 为投影参数 + { radius=1, origin }。
 * radius 是世界缩放倍率：position × radius 后再旋转投影，默认 1 = 原始坐标；radius 越大
 * 场景越贴近相机（可越过相机，身后部分按 visible=false 裁掉）。
 * origin 是观察/旋转中心（世界坐标，默认原点）：先把点平移到以 origin 为原点再旋转，
 * 于是 origin 始终落在画布中心——星图选中星簇后镜头靠近簇心、绕簇心转就靠它。
 * opts.ortho=true 时用正交投影：只按旋转后的 x/y 缩放，不看深度，点在相机背后也不会被裁掉
 * （星图整团旋转时不再出现「转到某个角度就消失」）。
 * 输出与输入同序同长；畸形条目（缺 position / 分量非有限 / null）输出
 * { id, x: 0, y: 0, depth: Infinity, visible: false }。
 *
 * @param {Array<{ id: any, position: number[] }>} points
 * @param {number[]} q
 * @param {{ fov?: number, near?: number, far?: number, distance?: number, width?: number, height?: number, radius?: number, origin?: number[], ortho?: boolean }} [opts]
 * @returns {Array<{ id: any, x: number, y: number, depth: number, visible: boolean }>}
 */
function projectPoints(points, q, opts = {}) {
  if (!Array.isArray(points)) return []
  const o = projectionOpts(opts)
  const ortho = Boolean(opts && opts.ortho)
  const radius = opts && Number.isFinite(opts.radius) && opts.radius > 0 ? opts.radius : 1
  const rawOrigin = opts && Array.isArray(opts.origin) ? opts.origin : null
  const ox = rawOrigin && Number.isFinite(rawOrigin[0]) ? rawOrigin[0] : 0
  const oy = rawOrigin && Number.isFinite(rawOrigin[1]) ? rawOrigin[1] : 0
  const oz = rawOrigin && Number.isFinite(rawOrigin[2]) ? rawOrigin[2] : 0
  const [qx, qy, qz, qw] = quatNormalize(q)
  const out = new Array(points.length)
  for (let i = 0; i < points.length; i++) {
    const p = points[i]
    const pos = p && Array.isArray(p.position) ? p.position : null
    let r
    if (pos && Number.isFinite(pos[0]) && Number.isFinite(pos[1]) && Number.isFinite(pos[2])) {
      const rotated = rotateNormalized(
        qx, qy, qz, qw,
        pos[0] * radius - ox, pos[1] * radius - oy, pos[2] * radius - oz,
      )
      if (ortho) {
        const focal = (o.height / 2) / Math.tan((o.fov / 2) * Math.PI / 180)
        const scale = focal / Math.max(0.0001, o.distance)
        const x = rotated[0] * scale
        const y = -rotated[1] * scale
        r = {
          x: x || 0,
          y: y || 0,
          depth: o.distance - rotated[2],
          visible: Math.abs(x) <= o.width / 2 && Math.abs(y) <= o.height / 2,
        }
      } else {
        r = projectRotated(rotated[0], rotated[1], rotated[2], o)
      }
    } else {
      r = { x: 0, y: 0, depth: Infinity, visible: false }
    }
    out[i] = { id: p ? p.id : undefined, x: r.x, y: r.y, depth: r.depth, visible: r.visible }
  }
  return out
}

// ---------------------------------------------------------------- 拾取

/**
 * 屏幕拾取（M5b §4.5）：距离 ≤ radius 的最近节点；严格同距（平方距离相等）取 depth 更近。
 * projected 为 projectPoints 的输出；opts.x / opts.y 为光标坐标——与投影输出同一坐标系
 * （画布中心为原点、y 向下为正）；radius 默认 PICK_RADIUS = 12。
 * visible !== true（背面 / 相机后方 / 视锥外）或坐标非有限的条目一律跳过。
 * 返回命中条目的 id；无命中（含空数组、非法参数）返回 null。
 *
 * @param {Array<{ id: any, x: number, y: number, depth: number, visible: boolean }>} projected
 * @param {{ x: number, y: number, radius?: number }} opts
 * @returns {any|null}
 */
function pickNearest(projected, opts = {}) {
  if (!Array.isArray(projected)) return null
  const x = opts && Number.isFinite(opts.x) ? opts.x : NaN
  const y = opts && Number.isFinite(opts.y) ? opts.y : NaN
  const radius = opts && Number.isFinite(opts.radius) ? opts.radius : PICK_RADIUS
  if (!Number.isFinite(x) || !Number.isFinite(y) || !(radius >= 0)) return null
  const r2 = radius * radius
  let bestId = null
  let bestD2 = Infinity
  let bestDepth = Infinity
  for (const p of projected) {
    if (!p || p.visible !== true) continue
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.depth)) continue
    const dx = p.x - x
    const dy = p.y - y
    const d2 = dx * dx + dy * dy
    if (d2 > r2) continue
    if (d2 < bestD2 || (d2 === bestD2 && p.depth < bestDepth)) {
      bestId = p.id
      bestD2 = d2
      bestDepth = p.depth
    }
  }
  return bestId
}

// ---------------------------------------------------------------- 相机 fit

/**
 * 相机 fit（M5b §4.6）：命中包围盒 + padding → 目标中心与目标距离。
 * positions 为 [x,y,z][]（命中集合的世界坐标；非有限点跳过；空集合 / 全无效 / 非数组返回 null）。
 * padding 为包围半径膨胀比例（0.2 = 20% 边距）。
 * center：包围盒几何中心。distance：相机到包围盒中心的距离 = 半对角线 × (1+padding) / tan(fov/2)
 * （按垂直 fov 计算，默认画布 800×600 下垂直是紧约束）；退化（半径 0）时下限 2·NEAR。
 * opts.fov 可覆盖计算用视场角（默认 FOV）。
 * 视图侧用法：先把 center 方向转到面向相机（rotateVec(q*, normalize(center)) ≈ [0,0,1]），
 * 再把投影 distance 设为 |center| + fit.distance（zoom=1 时），包围盒即恰好充满视锥。
 *
 * @param {number[][]} positions
 * @param {{ padding?: number, fov?: number }} [opts]
 * @returns {{ center: number[], distance: number }|null}
 */
function fitBBox(positions, opts = {}) {
  if (!Array.isArray(positions)) return null
  const padding = opts && Number.isFinite(opts.padding) ? opts.padding : 0.2
  const fov = opts && Number.isFinite(opts.fov) ? opts.fov : FOV
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  let seen = 0
  for (const p of positions) {
    if (!Array.isArray(p)) continue
    const x = p[0]
    const y = p[1]
    const z = p[2]
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    seen++
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  if (seen === 0) return null
  const center = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2]
  const radius = 0.5 * Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * (1 + padding)
  const tanHalf = Math.tan((fov / 2) * Math.PI / 180)
  const distance = tanHalf > 0 ? radius / tanHalf : Infinity
  if (!Number.isFinite(distance) || !(distance > 2 * NEAR)) {
    return { center, distance: 2 * NEAR }
  }
  return { center, distance }
}

exports.FOV = FOV; exports.NEAR = NEAR; exports.FAR = FAR; exports.CAMERA_DISTANCE = CAMERA_DISTANCE; exports.PICK_RADIUS = PICK_RADIUS; exports.INERTIA_DAMPING = INERTIA_DAMPING; exports.SPIN_RAD_S = SPIN_RAD_S; exports.ZOOM_MIN = ZOOM_MIN; exports.ZOOM_MAX = ZOOM_MAX; exports.RESUME_AFTER_MS = RESUME_AFTER_MS; exports.quatFromAxisAngle = quatFromAxisAngle; exports.quatMultiply = quatMultiply; exports.quatNormalize = quatNormalize; exports.quatSlerp = quatSlerp; exports.rotateVec = rotateVec; exports.axisAngleFromDrag = axisAngleFromDrag; exports.perspectiveProject = perspectiveProject; exports.projectPoints = projectPoints; exports.pickNearest = pickNearest; exports.fitBBox = fitBBox;
return module.exports; };
__m["events.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
// client/src/events.js — 与星图的契约事件桥（M5a §3.3，M5b 只读复用）
//
// 纯 DOM CustomEvent，不 import react（node 可单测）：
// - nebula:open-map    detail { focusId }   检索台 → 星图（在星图定位）
// - nebula:open-search detail { query, id } 星图 → 检索台（填入查询并选中结果）
// 任一方向失败只提示、不整页崩：事件只是通知，接收方自行容错。

const OPEN_MAP_EVENT = 'nebula:open-map'
const OPEN_SEARCH_EVENT = 'nebula:open-search'

/** 事件目标：浏览器用 window，node 测试传显式 EventTarget。 */
function defaultTarget() {
  return typeof window !== 'undefined' ? window : globalThis
}

/** 触发「在星图定位」（M5a-A7）。 */
function emitOpenMap(focusId, target = defaultTarget()) {
  target.dispatchEvent(new CustomEvent(OPEN_MAP_EVENT, { detail: { focusId } }))
}

/** 触发「在检索台打开」（M5b 反向，M5a-A10 接收）。 */
function emitOpenSearch(query, id, target = defaultTarget()) {
  target.dispatchEvent(new CustomEvent(OPEN_SEARCH_EVENT, { detail: { query, id } }))
}

/** 监听 nebula:open-map；返回解绑函数。 */
function onOpenMap(handler, target = defaultTarget()) {
  const listener = (event) => { handler(event.detail) }
  target.addEventListener(OPEN_MAP_EVENT, listener)
  return () => { target.removeEventListener(OPEN_MAP_EVENT, listener) }
}

/** 监听 nebula:open-search；返回解绑函数。 */
function onOpenSearch(handler, target = defaultTarget()) {
  const listener = (event) => { handler(event.detail) }
  target.addEventListener(OPEN_SEARCH_EVENT, listener)
  return () => { target.removeEventListener(OPEN_SEARCH_EVENT, listener) }
}

exports.OPEN_MAP_EVENT = OPEN_MAP_EVENT; exports.OPEN_SEARCH_EVENT = OPEN_SEARCH_EVENT; exports.emitOpenMap = emitOpenMap; exports.emitOpenSearch = emitOpenSearch; exports.onOpenMap = onOpenMap; exports.onOpenSearch = onOpenSearch;
return module.exports; };
__m["views/maintain.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
/**
 * client/src/views/maintain.js — 维护五页（M6 §2.3 / §8）
 *
 * 内部五个二级 tab（本地 useState 切页，不依赖全局 state.tab）：
 *   索引 index / 模型 model / 导入 import / 备份 backup / 健康检查 health。
 * 数据一律走 shell 注入的 props.api（api.js），文案只读 copy.maintain.*，样式取 tokens。
 * 每个 tab 进入时拉一次数据；索引每 1 秒轮询 GET /index/status，卸载时清定时器。
 * 错误态可重试；空态有文案；写动作（重建/补洞/取消/下载/备份/恢复/修复/导入）
 * 都是显式点击触发，不做任何后台自动写。
 *
 * 只 import react / ../api.js / ../copy.js / ../tokens.js（M6 客户端引用白名单）。
 */

const { createElement, useEffect, useState } = __req("react");
const { api } = __req("api.js");
const { copy } = __req("copy.js");
const { tokens } = __req("tokens.js");

const h = createElement
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

const TAB_IDS = ['index', 'model', 'import', 'backup', 'health']

/** 索引 job/phase 里视为「任务进行中」的取值。 */
const ACTIVE_PHASES = ['downloading', 'loading', 'encoding', 'rebuilding', 'patching']

/** 导入来源（旧库迁移走迁移向导；QQ 桥接 API 口径未冻结，占位）。 */
const IMPORT_OPTIONS = [
  { id: 'legacy', label: copy.maintain.import.legacy },
  { id: 'json', label: copy.maintain.import.json },
  { id: 'markdown', label: copy.maintain.import.markdown },
  { id: 'text', label: copy.maintain.import.text },
  { id: 'qq', label: copy.maintain.import.qq },
]

/** 健康检查 id → copy.maintain.health 标签（服务端没给 label 时兜底）。 */
const HEALTH_LABELS = {
  'orphan-vectors': copy.maintain.health.orphan,
  'missing-vectors': copy.maintain.health.missing,
  'duplicate-candidates': copy.maintain.health.duplicate,
  'archive-conflict': copy.maintain.health.archiveConflict,
  'corrupt-files': copy.maintain.health.corrupt,
}

const HEALTH_TONES = {
  ok: { label: copy.maintain.health.ok, style: 'pillOk' },
  warn: { label: copy.maintain.health.warn, style: 'pillWarn' },
  error: { label: copy.maintain.health.error, style: 'pillError' },
}

/** 合同未冻结文案的占位说明（缺 key 已列给 Lead，不自行改 copy.js）。 */
const PLACEHOLDER = '暂未支持（M7）'
const FILE_READ_FAILED = '文件读取失败'
const NO_CHECKS = '暂无检查项'

const S = {
  root: {
    display: 'flex', flexDirection: 'column', flex: '1 1 auto', minWidth: 0, minHeight: 0,
    background: tokens.panel, border: '1px solid ' + tokens.line, borderRadius: tokens.radius,
    overflow: 'hidden',
  },
  tabs: {
    display: 'flex', gap: '4px', padding: '8px 12px 0', flexWrap: 'wrap',
    borderBottom: '1px solid ' + tokens.line,
  },
  tab: {
    padding: '8px 12px', background: 'transparent', color: tokens.muted,
    border: '1px solid transparent', borderColor: 'transparent', borderBottom: 'none',
    borderRadius: tokens.radiusSm + ' ' + tokens.radiusSm + ' 0 0',
    font: 'inherit', fontSize: tokens.fontSubnav, cursor: 'pointer',
  },
  tabActive: { color: tokens.cyan, borderColor: tokens.line, background: tokens.panel2 },
  panel: {
    flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: '16px',
    display: 'flex', flexDirection: 'column', gap: '12px',
  },
  head: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' },
  title: { color: tokens.text, fontSize: tokens.fontTitle, margin: 0, fontWeight: 600 },
  actions: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
  btn: {
    padding: '6px 12px', background: 'transparent', color: tokens.text,
    border: '1px solid ' + tokens.lineBright, borderRadius: tokens.radiusSm,
    font: 'inherit', fontSize: tokens.fontSubnav, cursor: 'pointer',
  },
  btnPrimary: { borderColor: tokens.cyan, color: tokens.cyan },
  btnDanger: { borderColor: tokens.red, color: tokens.red },
  btnDisabled: { opacity: 0.55, cursor: 'default' },
  grid: {
    display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))',
    gap: '10px', margin: 0,
  },
  field: {
    display: 'flex', flexDirection: 'column', gap: '2px', padding: '8px 10px',
    background: tokens.panel2, border: '1px solid ' + tokens.line, borderRadius: tokens.radiusSm,
  },
  fieldLabel: { color: tokens.muted, fontSize: tokens.fontSubnav },
  fieldValue: { color: tokens.text, fontSize: tokens.fontBody, overflowWrap: 'anywhere' },
  mono: { fontFamily: MONO, fontVariantNumeric: 'tabular-nums' },
  progress: { display: 'flex', flexDirection: 'column', gap: '4px' },
  progressText: { color: tokens.muted, fontSize: tokens.fontSubnav, margin: 0 },
  bar: {
    height: '6px', background: tokens.panel2, border: '1px solid ' + tokens.line,
    borderRadius: '999px', overflow: 'hidden',
  },
  barFill: { height: '100%', background: tokens.cyan },
  note: { color: tokens.muted, fontSize: tokens.fontSubnav, margin: 0, overflowWrap: 'anywhere' },
  error: {
    margin: 0, padding: '10px 12px', border: '1px solid ' + tokens.red,
    borderRadius: tokens.radiusSm, background: tokens.panel2, color: tokens.red,
    fontSize: tokens.fontSubnav, overflowWrap: 'anywhere',
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap',
  },
  loading: { padding: '32px 0', color: tokens.muted, fontSize: tokens.fontBody, textAlign: 'center' },
  empty: { margin: 'auto', padding: '32px 0', color: tokens.muted, fontSize: tokens.fontBody, textAlign: 'center' },
  list: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' },
  row: {
    display: 'grid', gridTemplateColumns: 'minmax(0, 1.7fr) minmax(0, 0.9fr) minmax(0, 0.6fr) auto',
    gap: '10px', alignItems: 'center', padding: '10px 12px',
    background: tokens.panel2, border: '1px solid ' + tokens.line,
    borderRadius: tokens.radiusSm, fontSize: tokens.fontSubnav, color: tokens.text,
  },
  rowText: { minWidth: 0, overflowWrap: 'anywhere' },
  confirm: {
    border: '1px solid ' + tokens.amber, borderRadius: tokens.radiusSm,
    background: tokens.panel2, padding: '10px 12px', display: 'flex', flexDirection: 'column',
    gap: '8px', color: tokens.text, fontSize: tokens.fontBody,
  },
  confirmRow: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' },
  radioGroup: { display: 'flex', gap: '6px', flexWrap: 'wrap' },
  radio: {
    padding: '6px 12px', border: '1px solid ' + tokens.line, borderColor: tokens.line, borderRadius: '999px',
    background: 'transparent', color: tokens.text, font: 'inherit',
    fontSize: tokens.fontSubnav, cursor: 'pointer',
  },
  radioActive: { borderColor: tokens.cyan, color: tokens.cyan, background: tokens.panel2 },
  textarea: {
    width: '100%', minHeight: '160px', padding: '10px 12px', background: tokens.panel2,
    color: tokens.text, border: '1px solid ' + tokens.line, borderRadius: tokens.radiusSm,
    font: 'inherit', fontSize: tokens.fontBody, boxSizing: 'border-box', resize: 'vertical',
  },
  file: { color: tokens.muted, fontSize: tokens.fontSubnav, maxWidth: '100%' },
  pill: {
    display: 'inline-flex', alignItems: 'center', padding: '2px 8px',
    borderRadius: '999px', border: '1px solid', fontSize: tokens.fontSubnav,
  },
  pillOk: { borderColor: tokens.green, color: tokens.green },
  pillWarn: { borderColor: tokens.amber, color: tokens.amber },
  pillError: { borderColor: tokens.red, color: tokens.red },
  checkRow: {
    display: 'flex', flexDirection: 'column', gap: '6px', padding: '10px 12px',
    background: tokens.panel2, border: '1px solid ' + tokens.line, borderRadius: tokens.radiusSm,
  },
  checkHead: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  checkTitle: { color: tokens.text, fontSize: tokens.fontBody, fontWeight: 600 },
  checkDetail: { color: tokens.muted, fontSize: tokens.fontSubnav, margin: 0, overflowWrap: 'anywhere' },
}

/* ---------- 小工具 ---------- */

/** 错误 → 展示文本（err.code 优先于 status 文案）。 */
function messageOf(error) {
  if (!error) return ''
  if (typeof error === 'string') return error
  if (typeof error.message === 'string' && error.message) return error.message
  return String(error)
}

/** toast 是尽力而为：shell 没注入 actions.toast 时静默跳过。 */
function notify(actions, message) {
  if (!message) return
  try {
    if (typeof actions?.toast === 'function') actions.toast(message)
  } catch {
    /* toast 失败不影响主流程 */
  }
}

/** 字节数 → 可读大小。 */
function formatBytes(value) {
  if (value === null || value === undefined || value === '') return '—'
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return '—'
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
  return (n / (1024 * 1024)).toFixed(1) + ' MB'
}

/** 毫秒时间戳 → 本地时间文本。 */
function formatTime(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return '—'
  try {
    return new Date(n).toLocaleString()
  } catch {
    return String(n)
  }
}

/** 0–1 比例 → 百分比。 */
function formatPercent(ratio) {
  const n = Number(ratio)
  if (!Number.isFinite(n)) return '—'
  return Math.round(n * 100) + '%'
}

/** 导入 kinds 对象 → 「知识 3 · 印象 2」。 */
function kindsText(kinds) {
  if (!kinds || typeof kinds !== 'object') return ''
  const parts = []
  for (const [key, value] of Object.entries(kinds)) {
    const n = Number(value)
    if (Number.isFinite(n) && n > 0) parts.push(key + ' ' + n)
  }
  return parts.join(' · ')
}

/** 服务端 errors 条目 → 一行文本（结构未冻结，做防御性展示）。 */
function describeEntry(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value !== 'object') return String(value)
  const parts = []
  if (value.line !== undefined) parts.push('L' + value.line)
  if (value.reason !== undefined) parts.push(String(value.reason))
  else if (value.message !== undefined) parts.push(String(value.message))
  else if (value.text !== undefined) parts.push(String(value.text))
  if (parts.length) return parts.join(' · ')
  try {
    return JSON.stringify(value)
  } catch {
    return ''
  }
}

/** 索引是否正在跑任务（job 优先，phase 兜底）。 */
function isIndexActive(status) {
  if (!status) return false
  const job = status.job === undefined || status.job === null ? 'none' : String(status.job)
  if (job !== 'none') return true
  return ACTIVE_PHASES.includes(String(status.phase ?? ''))
}

/** 通用加载态。 */
function loadingBox() {
  return h('div', { style: S.loading, role: 'status' }, copy.state.loading)
}

/** 通用错误态（可重试）。 */
function errorBox(message, onRetry) {
  return h(
    'div',
    { style: S.error, role: 'alert' },
    h('span', null, copy.state.error + (message ? ' · ' + message : '')),
    typeof onRetry === 'function'
      ? h('button', { type: 'button', style: { ...S.btn, ...S.btnPrimary }, onClick: onRetry }, copy.action.retry)
      : null,
  )
}

/** 进度条 + done/total/percent。 */
function progressBlock(progress) {
  if (!progress || typeof progress !== 'object') return null
  const percent = Number.isFinite(Number(progress.percent)) ? Math.max(0, Math.min(100, Number(progress.percent))) : 0
  const done = Number.isFinite(Number(progress.done)) ? Number(progress.done) : null
  const total = Number.isFinite(Number(progress.total)) ? Number(progress.total) : null
  return h(
    'div',
    { style: S.progress },
    h('div', { style: S.bar, role: 'progressbar', 'aria-valuenow': percent, 'aria-valuemin': 0, 'aria-valuemax': 100 },
      h('div', { style: { ...S.barFill, width: percent + '%' } })),
    h('p', { style: S.progressText },
      (done !== null && total !== null ? done + ' / ' + total + ' · ' : '') + percent + '%'),
  )
}

/** 只读字段。 */
function field(label, value, title) {
  return h(
    'div',
    { style: S.field },
    h('span', { style: S.fieldLabel }, label),
    h('span', { style: S.fieldValue, title: title ?? undefined }, value),
  )
}

/** 64 位 sha256 → 中间省略的短形式（完整值放 title）。 */
function shortSha(value) {
  const text = String(value ?? '')
  if (text.length <= 20) return text || '—'
  return text.slice(0, 12) + '…' + text.slice(-8)
}

/* ---------- 容器 ---------- */

/**
 * 维护视图：五个二级 tab。
 *
 * @param {{ state?: object, actions?: object, api?: object,
 *           onRetry?: () => void, onRefresh?: () => void, onOpen?: (id: string) => void,
 *           onSelect?: (id: string) => void, onMigrate?: () => void,
 *           onEmptyAction?: () => void, onSubmitSearch?: () => void,
 *           onRefreshDedupe?: () => void, onLocate?: (id: string) => void,
 *           focusId?: string|null, onFocusHandled?: () => void }} props
 */
function MaintainView(props) {
  const [tab, setTab] = useState('index')
  const client = props?.api ?? api
  const actions = props?.actions

  function tabButton(id) {
    const active = tab === id
    return h(
      'button',
      {
        key: id, type: 'button', role: 'tab', id: 'mn-maintain-tab-' + id,
        'aria-selected': active, 'aria-controls': 'mn-maintain-panel-' + id,
        style: { ...S.tab, ...(active ? S.tabActive : null) },
        onClick: () => setTab(id),
      },
      copy.maintain.tabs[id],
    )
  }

  let panel = null
  if (tab === 'index') panel = h(IndexPanel, { api: client, actions })
  else if (tab === 'model') panel = h(ModelPanel, { api: client, actions })
  else if (tab === 'import') panel = h(ImportPanel, { api: client, actions, onMigrate: props?.onMigrate })
  else if (tab === 'backup') panel = h(BackupPanel, { api: client, actions })
  else panel = h(HealthPanel, { api: client, actions })

  return h(
    'section',
    { style: S.root, 'aria-label': copy.maintain.title },
    h('div', { style: S.tabs, role: 'tablist', 'aria-label': copy.maintain.title }, TAB_IDS.map(tabButton)),
    h('div', {
      role: 'tabpanel', id: 'mn-maintain-panel-' + tab, 'aria-labelledby': 'mn-maintain-tab-' + tab,
      style: { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0, minWidth: 0 },
    }, panel),
  )
}

/* ---------- 1. 索引 ---------- */

/**
 * 索引状态：进入拉 status，每 1 秒轮询；重建 / 补洞 / 取消。
 * @param {{ api: object, actions?: object }} props
 */
function IndexPanel(props) {
  const client = props.api
  const actions = props.actions
  const t = copy.maintain.index
  const [status, setStatus] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    const load = () => {
      client.indexStatus(controller.signal).then((data) => {
        if (cancelled) return
        setStatus(data ?? null)
        setError('')
      }).catch((err) => {
        if (cancelled || err?.name === 'AbortError') return
        setError(messageOf(err))
      })
    }
    load()
    const timer = setInterval(load, 1000)
    return () => {
      cancelled = true
      clearInterval(timer)
      controller.abort()
    }
  }, [client, tick])

  const active = isIndexActive(status)

  async function run(kind) {
    if (!client || busy) return
    setBusy(kind)
    setError('')
    try {
      let result = null
      if (kind === 'rebuild') result = await client.indexRebuild()
      else if (kind === 'repair') result = await client.indexRepair()
      else result = await client.indexCancel()
      if (kind === 'cancel') notify(actions, t.canceled)
      if (result && result.accepted === false) {
        setError(result.reason ? String(result.reason) : copy.state.error)
      }
      setTick((n) => n + 1)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy('')
    }
  }

  const disabledAll = active || Boolean(busy)
  const rebuildLabel = busy === 'rebuild' ? t.rebuilding : t.rebuild
  const repairLabel = busy === 'repair' ? t.patching : t.repair

  return h(
    'div',
    { style: S.panel },
    h(
      'div',
      { style: S.head },
      h('h2', { style: S.title }, copy.maintain.tabs.index),
      h(
        'div',
        { style: S.actions },
        h('button', {
          type: 'button', style: { ...S.btn, ...S.btnPrimary, ...(disabledAll ? S.btnDisabled : null) },
          onClick: () => run('rebuild'), disabled: disabledAll,
        }, rebuildLabel),
        h('button', {
          type: 'button', style: { ...S.btn, ...(disabledAll ? S.btnDisabled : null) },
          onClick: () => run('repair'), disabled: disabledAll,
        }, repairLabel),
        h('button', {
          type: 'button', style: { ...S.btn, ...S.btnDanger, ...(!active || busy ? S.btnDisabled : null) },
          onClick: () => run('cancel'), disabled: !active || Boolean(busy),
        }, t.cancel),
      ),
    ),
    error ? errorBox(error, () => setTick((n) => n + 1)) : null,
    !status && !error ? loadingBox() : null,
    status
      ? h(
          'div',
          { style: S.grid },
          field(t.model, status.model ?? '—'),
          field(t.dim, status.dim === null || status.dim === undefined ? '—' : String(status.dim)),
          field(
            t.coverage,
            (Number.isFinite(Number(status.indexed)) ? Number(status.indexed) : 0) + ' / '
              + (Number.isFinite(Number(status.count)) ? Number(status.count) : 0)
              + '（' + formatPercent(Number(status.count) > 0 ? Number(status.indexed) / Number(status.count) : NaN) + '）',
          ),
          field(t.lag, status.lag === undefined || status.lag === null ? '—' : String(status.lag)),
          field(t.lastRebuild, status.lastRebuild === undefined || status.lastRebuild === null
            ? '—'
            : (typeof status.lastRebuild === 'number' ? formatTime(status.lastRebuild) : String(status.lastRebuild))),
          field(t.duration, status.duration === undefined || status.duration === null
            ? '—'
            : String(status.duration)),
        )
      : null,
    status && status.progress ? progressBlock(status.progress) : null,
    status && status.error
      ? h('p', { style: S.error, role: 'alert' },
        String(status.error.code ?? '') + (status.error.message ? ' · ' + String(status.error.message) : ''))
      : null,
    status && String(status.phase ?? '') === 'not-started'
      ? h('p', { style: S.empty }, t.empty)
      : status && ['degraded', 'error'].includes(String(status.phase ?? ''))
        ? h('p', { style: S.note }, t.notReady)
        : null,
  )
}

/* ---------- 2. 模型 ---------- */

/**
 * 模型状态：进入拉 status；下载/校验；下载中轮询 progress。
 * 三个动作都接真实后端：下载（补缺失/损坏文件）、打开目录、换镜像（持久化偏好）。
 * @param {{ api: object, actions?: object }} props
 */
function ModelPanel(props) {
  const client = props.api
  const actions = props.actions
  const t = copy.maintain.model
  const [status, setStatus] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [opening, setOpening] = useState(false)
  const [mirrorBusy, setMirrorBusy] = useState('')
  const [mirrorOpen, setMirrorOpen] = useState(false)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    client.modelStatus(controller.signal).then((data) => {
      if (cancelled) return
      setStatus(data ?? null)
      setError('')
    }).catch((err) => {
      if (cancelled || err?.name === 'AbortError') return
      setError(messageOf(err))
    })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [client, tick])

  const downloading = status?.downloading === true

  useEffect(() => {
    if (!downloading) return undefined
    let cancelled = false
    const controller = new AbortController()
    const timer = setInterval(() => {
      client.modelStatus(controller.signal).then((data) => {
        if (!cancelled) setStatus(data ?? null)
      }).catch(() => {
        /* 轮询失败留给用户重试，不覆盖已有数据 */
      })
    }, 1500)
    return () => {
      cancelled = true
      clearInterval(timer)
      controller.abort()
    }
  }, [client, downloading])

  function mirrorLabel(id) {
    return id === 'auto' ? t.mirrorAuto : id
  }

  async function download() {
    if (!client || busy || downloading) return
    setBusy(true)
    setError('')
    try {
      const result = await client.modelDownload()
      if (result && result.accepted === false) {
        if (result.reason === 'in-progress' || result.reason === 'busy') notify(actions, t.busy)
        else if (result.reason === 'complete') notify(actions, t.upToDate)
        else setError(result.reason ? String(result.reason) : copy.state.error)
      } else {
        notify(actions, t.downloadStarted)
        setStatus((prev) => (prev ? { ...prev, downloading: true } : prev))
      }
      setTick((n) => n + 1)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  async function openDir() {
    if (!client || opening) return
    setOpening(true)
    setError('')
    try {
      await client.modelOpenDir()
      notify(actions, t.openDone)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setOpening(false)
    }
  }

  async function chooseMirror(id) {
    if (!client || mirrorBusy) return
    setMirrorBusy(id)
    setError('')
    try {
      const data = await client.modelSetMirror(id)
      const next = data && typeof data.mirror === 'string' ? data.mirror : id
      setStatus((prev) => (prev ? { ...prev, mirror: next } : prev))
      setMirrorOpen(false)
      notify(actions, t.mirrorChanged + mirrorLabel(next))
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setMirrorBusy('')
    }
  }

  const ready = status?.ready === true
  const files = status?.files && typeof status.files === 'object' ? status.files : {}
  const mirrors = Array.isArray(status?.mirrors) ? status.mirrors : []
  const mirror = typeof status?.mirror === 'string' && status.mirror ? status.mirror : 'auto'
  const mirrorChoices = ['auto', ...mirrors.filter(id => id !== 'auto')]
  const statusText = ready ? t.ready : downloading ? t.downloading : t.missing
  const downloadLabel = ready ? t.redownload : status?.error ? t.retry : t.download
  const downloadDisabled = Boolean(busy) || downloading

  return h(
    'div',
    { style: S.panel },
    h(
      'div',
      { style: S.head },
      h('h2', { style: S.title }, copy.maintain.tabs.model),
      h(
        'div',
        { style: S.actions },
        h('button', {
          type: 'button',
          style: { ...S.btn, ...S.btnPrimary, ...(downloadDisabled ? S.btnDisabled : null) },
          onClick: download, disabled: downloadDisabled,
        }, downloadLabel),
        h('button', {
          type: 'button',
          style: { ...S.btn, ...(opening ? S.btnDisabled : null) },
          onClick: openDir, disabled: opening,
        }, t.openDir),
        h('button', {
          type: 'button',
          style: { ...S.btn, ...(downloading || mirrorBusy ? S.btnDisabled : null) },
          onClick: () => setMirrorOpen((open) => !open),
          disabled: downloading || Boolean(mirrorBusy),
          'aria-expanded': mirrorOpen,
        }, t.changeMirror),
      ),
    ),
    mirrorOpen
      ? h(
          'div',
          { style: S.radioGroup, role: 'group', 'aria-label': t.changeMirror },
          mirrorChoices.map((id) => h('button', {
            key: id, type: 'button',
            style: { ...S.radio, ...(mirror === id ? S.radioActive : null), ...(mirrorBusy ? S.btnDisabled : null) },
            onClick: () => chooseMirror(id),
            disabled: Boolean(mirrorBusy),
            'aria-pressed': mirror === id,
          }, mirrorLabel(id))),
        )
      : null,
    status && !Object.prototype.hasOwnProperty.call(files, 'complete')
      ? h('p', { style: S.note }, t.hostStale)
      : null,
    error ? errorBox(error, () => setTick((n) => n + 1)) : null,
    !status && !error ? loadingBox() : null,
    status
      ? h(
          'div',
          { style: S.grid },
          field(t.version, status.model ?? '—'),
          field(t.size, files.present ? formatBytes(files.sizeBytes) : '—',
            Number.isFinite(Number(files.sizeBytes)) ? String(files.sizeBytes) + ' B' : undefined),
          field(t.sha, files.sha ? shortSha(files.sha) : '—', files.sha ? String(files.sha) : undefined),
          field(t.mirror, mirror === 'auto' ? t.mirrorAutoFull : mirror),
          field(t.status, statusText),
        )
      : null,
    status?.source ? h('p', { style: S.note }, t.source + '：' + status.source) : null,
    status?.progress ? progressBlock(status.progress) : null,
    status?.error
      ? h('p', { style: S.error, role: 'alert' },
        String(status.error.code ?? '') + (status.error.message ? ' · ' + String(status.error.message) : ''))
      : null,
  )
}

/* ---------- 3. 导入 ---------- */

/**
 * 导入：来源选择 / 文件或粘贴文本 / 预览 / 提交。
 * 「旧库迁移」点击后直接交给 shell 的 onMigrate（迁移向导）。
 * @param {{ api: object, actions?: object, onMigrate?: () => void }} props
 */
function ImportPanel(props) {
  const client = props.api
  const actions = props.actions
  const t = copy.maintain.import
  const [source, setSource] = useState('json')
  const [text, setText] = useState('')
  const [preview, setPreview] = useState(null)
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')

  const isQq = source === 'qq'

  function choose(id) {
    setError('')
    if (id === 'legacy') {
      if (typeof props.onMigrate === 'function') props.onMigrate()
      return
    }
    setSource(id)
    setPreview(null)
    setResult(null)
  }

  function onFile(event) {
    const file = event.target.files && event.target.files[0]
    if (!file) return
    setError('')
    if (typeof FileReader === 'undefined') {
      setError(FILE_READ_FAILED)
      return
    }
    try {
      const reader = new FileReader()
      reader.onload = () => {
        setText(typeof reader.result === 'string' ? reader.result : '')
        setPreview(null)
        setResult(null)
      }
      reader.onerror = () => setError(FILE_READ_FAILED)
      reader.readAsText(file, 'utf-8')
    } catch {
      setError(FILE_READ_FAILED)
    }
  }

  async function previewImport() {
    if (!client || busy) return
    const bodyText = text.trim()
    if (!isQq && !bodyText) {
      setError(t.noText)
      return
    }
    setBusy('preview')
    setError('')
    try {
      const data = isQq
        ? await client.importPreview({ source: 'qq-bridge' })
        : await client.importPreview({ source, text: bodyText })
      setPreview(data ?? null)
      setResult(null)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy('')
    }
  }

  async function submitImport() {
    if (!client || busy) return
    const bodyText = text.trim()
    if (!isQq && !bodyText) {
      setError(t.noText)
      return
    }
    setBusy('submit')
    setError('')
    try {
      const data = isQq
        ? await client.importCommit({ source: 'qq-bridge' })
        : await client.importCommit({ source, text: bodyText })
      setResult(data ?? null)
      setPreview(null)
      notify(actions, t.done)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy('')
    }
  }

  const accept = source === 'json'
    ? '.json,application/json'
    : source === 'markdown'
      ? '.md,.markdown,text/markdown'
      : '.txt,.md,text/plain'

  const kinds = preview?.kinds && typeof preview.kinds === 'object' ? kindsText(preview.kinds) : ''
  const duplicates = Array.isArray(preview?.duplicates) ? preview.duplicates.length : 0
  const importErrors = Array.isArray(preview?.errors) ? preview.errors : []

  return h(
    'div',
    { style: S.panel },
    h('h2', { style: S.title }, copy.maintain.tabs.import),
    h(
      'div',
      { style: S.note },
      h('span', null, t.source + '：'),
      h(
        'div',
        { style: S.radioGroup, role: 'radiogroup', 'aria-label': t.source },
        IMPORT_OPTIONS.map((option) => h('button', {
          key: option.id, type: 'button', role: 'radio',
          'aria-checked': source === option.id,
          onClick: () => choose(option.id),
          style: { ...S.radio, ...(source === option.id ? S.radioActive : null) },
        }, option.label)),
      ),
    ),
    isQq
      ? h('p', { style: S.note }, t.qq + '：只读导入 QQ 桥接状态目录（QQ_BRIDGE_DIR 或配置 import.qqBridgeDir），不会修改桥接文件；来源目录缺失时会提示。')
      : null,
    source !== 'legacy' && !isQq
      ? h('input', {
        type: 'file', accept, style: S.file, 'aria-label': t.source,
        onChange: onFile,
      })
      : null,
    source !== 'legacy' && !isQq
      ? h('textarea', {
        style: S.textarea, value: text, placeholder: t.noText, 'aria-label': t.source,
        onChange: (event) => {
          setText(event.target.value)
          setPreview(null)
          setResult(null)
        },
      })
      : null,
    h(
      'div',
      { style: S.actions },
      h('button', {
        type: 'button',
        style: { ...S.btn, ...S.btnPrimary, ...(busy ? S.btnDisabled : null) },
        onClick: previewImport, disabled: Boolean(busy),
      }, busy === 'preview' ? copy.state.loading : t.preview),
      h('button', {
        type: 'button',
        style: { ...S.btn, ...(busy ? S.btnDisabled : null) },
        onClick: submitImport, disabled: Boolean(busy),
      }, busy === 'submit' ? copy.state.loading : t.submit),
    ),
    error ? h('p', { style: S.error, role: 'alert' }, error) : null,
    preview
      ? h(
          'div',
          { style: S.confirm },
          h('div', { style: S.grid },
            field(t.count, String(preview.count ?? 0)),
            field(t.duplicate, String(duplicates)),
            field(t.estimatedNew, String(preview.estimatedNew ?? 0)),
            field(t.errors, String(importErrors.length)),
          ),
          kinds ? h('p', { style: S.note }, kinds) : null,
          importErrors.length
            ? h(
                'ul',
                { style: S.list },
                importErrors.slice(0, 50).map((entry, index) =>
                  h('li', { key: 'import-error-' + index, style: S.note }, describeEntry(entry))),
              )
            : null,
        )
      : null,
    result
      ? h(
          'div',
          { style: S.confirm },
          h('p', { style: { margin: 0 } }, t.done),
          h('div', { style: S.grid },
            field(t.added, String(result.added ?? 0)),
            field(t.skipped, String(result.skipped ?? 0)),
            field(t.duplicate, String(Array.isArray(result.duplicateIds) ? result.duplicateIds.length : 0)),
          ),
          result.report ? h('p', { style: S.note }, String(result.report)) : null,
        )
      : null,
  )
}

/* ---------- 4. 备份 ---------- */

/**
 * 备份：最近 5 份 / 手动备份 / 恢复（二次确认）/ 下载占位 / 导出星图。
 * @param {{ api: object, actions?: object }} props
 */
function BackupPanel(props) {
  const client = props.api
  const actions = props.actions
  const t = copy.maintain.backup
  const [backups, setBackups] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [confirmName, setConfirmName] = useState(null)
  const [exporting, setExporting] = useState(false)
  const [exported, setExported] = useState(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    client.backupList(controller.signal).then((data) => {
      if (cancelled) return
      setBackups(Array.isArray(data?.backups) ? data.backups : [])
      setError('')
    }).catch((err) => {
      if (cancelled || err?.name === 'AbortError') return
      setError(messageOf(err))
    })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [client, tick])

  const list = Array.isArray(backups) ? backups.slice(0, 5) : []

  async function create() {
    if (!client || busy) return
    setBusy('create')
    setError('')
    try {
      await client.backupCreate()
      notify(actions, t.created)
      setTick((n) => n + 1)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy('')
    }
  }

  async function restore(name) {
    if (!client || busy || !name) return
    setBusy('restore')
    setError('')
    try {
      await client.backupRestore(name)
      notify(actions, t.restoreDone)
      setConfirmName(null)
      setTick((n) => n + 1)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy('')
    }
  }

  async function exportMap() {
    if (!client || exporting) return
    setExporting(true)
    setError('')
    try {
      const data = await client.exportMap({})
      setExported(data ?? null)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setExporting(false)
    }
  }

  function placeholder(label) {
    notify(actions, label + '：' + PLACEHOLDER)
  }

  return h(
    'div',
    { style: S.panel },
    h(
      'div',
      { style: S.head },
      h('h2', { style: S.title }, copy.maintain.tabs.backup),
      h(
        'div',
        { style: S.actions },
        h('button', {
          type: 'button',
          style: { ...S.btn, ...S.btnPrimary, ...(busy ? S.btnDisabled : null) },
          onClick: create, disabled: Boolean(busy),
        }, busy === 'create' ? copy.state.loading : t.create),
        h('button', {
          type: 'button',
          style: { ...S.btn, ...(exporting ? S.btnDisabled : null) },
          onClick: exportMap, disabled: exporting,
        }, exporting ? copy.state.loading : copy.maintain.exportEntry),
      ),
    ),
    error ? errorBox(error, () => setTick((n) => n + 1)) : null,
    exported
      ? h('p', { style: S.note },
        h('span', { style: S.mono }, String(exported.path ?? '—')),
        ' · ' + formatBytes(exported.bytes))
      : null,
    confirmName
      ? h(
          'div',
          { style: S.confirm, role: 'alertdialog', 'aria-label': t.restoreConfirm },
          h('p', { style: { margin: 0 } }, t.restoreConfirm),
          h('p', { style: S.note }, h('span', { style: S.mono }, confirmName)),
          h(
            'div',
            { style: S.confirmRow },
            h('button', {
              type: 'button',
              style: { ...S.btn, ...S.btnDanger, ...(busy ? S.btnDisabled : null) },
              onClick: () => restore(confirmName), disabled: Boolean(busy),
            }, busy === 'restore' ? copy.state.loading : t.restore),
            h('button', {
              type: 'button', style: S.btn, onClick: () => setConfirmName(null), disabled: Boolean(busy),
            }, copy.migrate.cancel),
          ),
        )
      : null,
    backups && list.length === 0 ? h('p', { style: S.empty }, t.empty) : null,
    !backups && !error ? loadingBox() : null,
    list.length ? h('p', { style: S.note }, t.recent) : null,
    list.length
      ? h(
          'ul',
          { style: S.list },
          list.map((entry) => {
            const name = String(entry?.name ?? '')
            const isBusy = busy === 'restore'
            return h(
              'li',
              { key: name || formatTime(entry?.ts), style: S.row },
              h('span', { style: S.rowText }, h('span', { style: S.mono }, name || '—')),
              h('span', { style: S.mono }, formatTime(entry?.ts)),
              h('span', { style: S.mono }, formatBytes(entry?.bytes)),
              h(
                'span',
                { style: S.confirmRow },
                h('button', {
                  type: 'button',
                  style: { ...S.btn, ...S.btnDanger, ...(isBusy ? S.btnDisabled : null) },
                  onClick: () => setConfirmName(confirmName === name ? null : name),
                  disabled: isBusy || !name,
                }, t.restore),
                h('button', {
                  type: 'button', style: S.btn, onClick: () => placeholder(t.download), disabled: isBusy,
                }, t.download),
              ),
            )
          }),
        )
      : null,
  )
}

/* ---------- 5. 健康检查 ---------- */

/**
 * 健康检查：进入拉 /health；每项二次确认后单项修复（不自动删数据）。
 * @param {{ api: object, actions?: object }} props
 */
function HealthPanel(props) {
  const client = props.api
  const actions = props.actions
  const t = copy.maintain.health
  const [checks, setChecks] = useState(null)
  const [error, setError] = useState('')
  const [confirmId, setConfirmId] = useState(null)
  const [fixingId, setFixingId] = useState('')
  const [fixResults, setFixResults] = useState({})
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    client.health(controller.signal).then((data) => {
      if (cancelled) return
      setChecks(Array.isArray(data?.checks) ? data.checks : [])
      setError('')
    }).catch((err) => {
      if (cancelled || err?.name === 'AbortError') return
      setError(messageOf(err))
    })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [client, tick])

  const list = Array.isArray(checks) ? checks : []

  async function fix(id) {
    if (!client || !id || fixingId) return
    setFixingId(id)
    setError('')
    try {
      const data = await client.healthFix(id)
      setFixResults((prev) => ({ ...prev, [id]: data ?? { fixed: false, detail: '' } }))
      if (data?.fixed === true) notify(actions, t.fixed)
      setConfirmId(null)
      setTick((n) => n + 1)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setFixingId('')
    }
  }

  function labelOf(check) {
    if (check && typeof check.label === 'string' && check.label) return check.label
    return HEALTH_LABELS[check?.id] ?? String(check?.id ?? '')
  }

  function renderCheck(check, index) {
    const id = String(check?.id ?? '')
    const tone = HEALTH_TONES[String(check?.status ?? '')] ?? HEALTH_TONES.warn
    const fixResult = fixResults[id]
    return h(
      'li',
      { key: id || 'check-' + index, style: S.checkRow },
      h(
        'div',
        { style: S.checkHead },
        h('span', { style: S.checkTitle }, labelOf(check)),
        h('span', { style: { ...S.pill, ...S[tone.style] } }, tone.label),
        h('span', { style: { flex: '1 1 auto' } }),
        h('button', {
          type: 'button',
          style: {
            ...S.btn,
            ...(check?.status === 'ok' || fixingId ? S.btnDisabled : null),
          },
          onClick: () => setConfirmId(confirmId === id ? null : id),
          disabled: check?.status === 'ok' || Boolean(fixingId) || !id,
        }, t.fix),
      ),
      check?.detail ? h('p', { style: S.checkDetail }, String(check.detail)) : null,
      confirmId === id
        ? h(
            'div',
            { style: S.confirm, role: 'alertdialog', 'aria-label': t.fixConfirm },
            h('p', { style: { margin: 0 } }, t.fixConfirm),
            h(
              'div',
              { style: S.confirmRow },
              h('button', {
                type: 'button',
                style: { ...S.btn, ...S.btnPrimary, ...(fixingId ? S.btnDisabled : null) },
                onClick: () => fix(id), disabled: Boolean(fixingId),
              }, fixingId === id ? copy.state.loading : t.fix),
              h('button', {
                type: 'button', style: S.btn, onClick: () => setConfirmId(null), disabled: Boolean(fixingId),
              }, copy.migrate.cancel),
            ),
          )
        : null,
      fixResult
        ? h('p', { style: S.checkDetail },
          (fixResult.fixed === true ? t.fixed : t.warn)
            + (fixResult.detail ? ' · ' + String(fixResult.detail) : ''))
        : null,
    )
  }

  return h(
    'div',
    { style: S.panel },
    h(
      'div',
      { style: S.head },
      h('h2', { style: S.title }, t.title),
      h(
        'div',
        { style: S.actions },
        h('button', {
          type: 'button', style: { ...S.btn, ...S.btnPrimary },
          onClick: () => setTick((n) => n + 1),
        }, t.run),
      ),
    ),
    error ? errorBox(error, () => setTick((n) => n + 1)) : null,
    !checks && !error ? loadingBox() : null,
    checks && list.length === 0 ? h('p', { style: S.empty }, NO_CHECKS) : null,
    list.length ? h('ul', { style: S.list }, list.map(renderCheck)) : null,
  )
}

exports.MaintainView = MaintainView;
return module.exports; };
__m["views/settings.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
/**
 * client/src/views/settings.js — 设置视图（M6 §3.3 / §4.5）
 *
 * 五组设置（检索 / 外观 / 自动化 / 隐私 / 关于），左侧分组、右侧表单。
 * 数据：进入时 api.configLoad() 拉公开配置 → 本地草稿；「保存」显式
 * api.configSave(draft) → 成功后用服务端返回的 config 覆盖草稿；失败回滚 UI
 * 并显示服务端原因。「恢复默认」二次确认，只重置当前分组（不提交）。
 *
 * 校验：validateSettingField 做前端即时校验（非法值红框 + 保存禁用），
 * 服务端仍会二次校验；保存只提交 M6 合同 §3 白名单内的字段。
 *
 * 约束：只用 React.createElement（构建器不转 JSX）；文案 copy.*、颜色 tokens.*。
 * 属性：props.api（shell 注入的 api；缺省时回退 ../api.js）。
 */

const { createElement, useEffect, useState } = __req("react");
const { api: defaultApi } = __req("api.js");
const { copy } = __req("copy.js");
const { tokens } = __req("tokens.js");
const { SETTINGS_DEFAULTS, restoreGroupDefault, validateSettingField } = __req("lib/settings-config.js");

const h = createElement
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

/** 分组顺序（与 copy.settings.groups 一致）。 */
const GROUPS = ['recall', 'appearance', 'automation', 'privacy', 'about']

/** 需要前端即时校验的字段：group/key 交给 validateSettingField，path 用于读写草稿。 */
const VALIDATED_FIELDS = [
  { group: 'recall', key: 'mode', path: 'recall.mode' },
  { group: 'recall', key: 'weights.semantic', path: 'recall.weights.semantic' },
  { group: 'recall', key: 'weights.keyword', path: 'recall.weights.keyword' },
  { group: 'recall', key: 'weights.retention', path: 'recall.weights.retention' },
  { group: 'recall', key: 'weights.importance', path: 'recall.weights.importance' },
  { group: 'recall', key: 'weights', path: 'recall.weights' },
  { group: 'recall', key: 'minSemantic', path: 'recall.minSemantic' },
  { group: 'recall', key: 'candidates', path: 'recall.candidates' },
  { group: 'recall', key: 'limit', path: 'recall.limit' },
  { group: 'recall', key: 'mmr', path: 'recall.mmr' },
  { group: 'appearance', key: 'theme', path: 'ui.theme' },
  { group: 'appearance', key: 'autoRotate', path: 'ui.map.autoRotate' },
  { group: 'appearance', key: 'spin', path: 'ui.map.spin' },
  { group: 'appearance', key: 'zoomMin', path: 'ui.map.zoomMin' },
  { group: 'appearance', key: 'zoomMax', path: 'ui.map.zoomMax' },
  { group: 'appearance', key: 'lod', path: 'ui.map.lod' },
  { group: 'automation', key: 'autoMemory.enabled', path: 'autoMemory.enabled' },
  { group: 'automation', key: 'autoEmotion.enabled', path: 'autoEmotion.enabled' },
  { group: 'automation', key: 'autoMemory.maxPerTurn', path: 'autoMemory.maxPerTurn' },
  { group: 'automation', key: 'autoMemory.dailyCap', path: 'autoMemory.dailyCap' },
  { group: 'automation', key: 'autoImport.enabled', path: 'autoImport.enabled' },
  { group: 'automation', key: 'autoImport.intervalMinutes', path: 'autoImport.intervalMinutes' },
  { group: 'privacy', key: 'autoDownload', path: 'embedding.autoDownload' },
]

const S = {
  root: { display: 'flex', gap: '12px', alignItems: 'stretch', minHeight: '100%', minWidth: 0 },
  nav: {
    flex: '0 0 180px', display: 'flex', flexDirection: 'column', gap: '4px',
    padding: '8px', background: tokens.panel, border: '1px solid ' + tokens.line,
    borderRadius: tokens.radius, alignSelf: 'flex-start', minWidth: 0,
  },
  navItem: {
    display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 10px',
    borderRadius: tokens.radiusSm, color: tokens.muted, fontSize: tokens.fontRail,
    textAlign: 'left', background: 'transparent', border: '1px solid transparent', borderColor: 'transparent', cursor: 'pointer',
  },
  navItemActive: {
    color: tokens.cyan, background: tokens.panel2, borderColor: tokens.line,
    boxShadow: 'inset 2px 0 0 ' + tokens.cyan,
  },
  panel: {
    flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column',
    background: tokens.panel, border: '1px solid ' + tokens.line,
    borderRadius: tokens.radius, overflow: 'hidden',
  },
  head: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    gap: '8px', flexWrap: 'wrap', padding: '12px 16px', borderBottom: '1px solid ' + tokens.line,
  },
  titleLine: { display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap', minWidth: 0 },
  title: { margin: 0, color: tokens.text, fontSize: tokens.fontTitle, fontWeight: 600 },
  groupTitle: { color: tokens.muted, fontSize: tokens.fontSubnav },
  actions: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  btn: {
    padding: '6px 12px', background: 'transparent', color: tokens.text,
    border: '1px solid ' + tokens.lineBright, borderRadius: tokens.radiusSm,
    font: 'inherit', fontSize: tokens.fontSubnav, cursor: 'pointer',
  },
  btnPrimary: { borderColor: tokens.cyan, color: tokens.cyan },
  btnDanger: { borderColor: tokens.red, color: tokens.red },
  btnDisabled: { opacity: 0.5, cursor: 'default' },
  body: { padding: '16px', display: 'flex', flexDirection: 'column', gap: '14px', minWidth: 0 },
  section: { display: 'flex', flexDirection: 'column', gap: '10px', minWidth: 0 },
  sectionTitle: {
    margin: 0, color: tokens.muted, fontSize: tokens.fontSubnav,
    letterSpacing: '0.08em', textTransform: 'uppercase',
  },
  row: {
    display: 'grid', gridTemplateColumns: 'minmax(140px, 220px) minmax(0, 1fr)',
    gap: '12px', alignItems: 'center', minWidth: 0,
  },
  rowLabel: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 },
  label: { color: tokens.text, fontSize: tokens.fontBody },
  hint: { color: tokens.muted, fontSize: tokens.fontSubnav, overflowWrap: 'anywhere' },
  control: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: 0 },
  input: {
    width: '120px', height: '32px', padding: '0 8px', background: tokens.panel2,
    color: tokens.text, border: '1px solid ' + tokens.line, borderColor: tokens.line, borderRadius: tokens.radiusSm,
    font: 'inherit', fontSize: tokens.fontSubnav, boxSizing: 'border-box', fontVariantNumeric: 'tabular-nums',
  },
  inputSmall: { width: '84px' },
  inputError: { borderColor: tokens.red },
  select: {
    height: '32px', padding: '0 8px', background: tokens.panel2, color: tokens.text,
    border: '1px solid ' + tokens.line, borderColor: tokens.line, borderRadius: tokens.radiusSm,
    font: 'inherit', fontSize: tokens.fontSubnav, cursor: 'pointer',
  },
  range: { width: '160px', accentColor: tokens.cyan, cursor: 'pointer' },
  percent: { color: tokens.muted, fontSize: tokens.fontSubnav, fontFamily: MONO, minWidth: '38px' },
  suffix: { color: tokens.muted, fontSize: tokens.fontSubnav, fontFamily: MONO },
  errorText: { color: tokens.red, fontSize: tokens.fontSubnav, width: '100%', overflowWrap: 'anywhere' },
  mono: { fontFamily: MONO, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' },
  checkLabel: {
    display: 'inline-flex', alignItems: 'center', gap: '6px',
    color: tokens.text, fontSize: tokens.fontSubnav, cursor: 'pointer',
  },
  checkInput: { accentColor: tokens.cyan, cursor: 'pointer' },
  note: {
    margin: 0, padding: '10px 12px', background: tokens.panel2,
    border: '1px solid ' + tokens.line, borderRadius: tokens.radiusSm,
    color: tokens.muted, fontSize: tokens.fontSubnav, lineHeight: tokens.lineBody, overflowWrap: 'anywhere',
  },
  confirmBar: {
    display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap',
    margin: '0 16px', padding: '10px 12px', border: '1px solid ' + tokens.amber,
    borderRadius: tokens.radiusSm, background: tokens.panel, color: tokens.text, fontSize: tokens.fontBody,
  },
  danger: {
    display: 'flex', flexDirection: 'column', gap: '10px', padding: '12px',
    border: '1px solid ' + tokens.red, borderRadius: tokens.radiusSm, background: tokens.panel2,
  },
  dangerTitle: { margin: 0, color: tokens.red, fontSize: tokens.fontBody, fontWeight: 600 },
  aboutGrid: { display: 'grid', gridTemplateColumns: 'minmax(120px, 180px) minmax(0, 1fr)', gap: '10px 12px', alignItems: 'center' },
  toast: {
    position: 'fixed', left: '50%', bottom: '76px', transform: 'translateX(-50%)',
    zIndex: tokens.zOverlay, maxWidth: 'min(560px, calc(100vw - 32px))',
    padding: '10px 16px', borderRadius: tokens.radius,
    border: '1px solid ' + tokens.lineBright, borderColor: tokens.lineBright, background: tokens.panel2,
    color: tokens.text, fontSize: tokens.fontBody, boxShadow: '0 8px 30px rgba(0,0,0,.4)',
    overflowWrap: 'anywhere',
  },
  toastError: { borderColor: tokens.red, color: tokens.red },
  state: {
    margin: 'auto', padding: '32px 16px', display: 'flex', flexDirection: 'column',
    alignItems: 'center', gap: '12px', color: tokens.muted, fontSize: tokens.fontBody, textAlign: 'center',
  },
  skeleton: { height: '16px', borderRadius: '8px', background: tokens.panel2 },
}

// ---------------------------------------------------------------- 纯工具

/** 错误 → 可读文本。 */
function messageOf(error) {
  if (error && typeof error.message === 'string' && error.message) return error.message
  if (typeof error === 'string' && error) return error
  return 'unknown error'
}

/** 深拷贝（配置草稿只含 plain object / array / 原始值）。 */
function cloneConfig(value) {
  if (Array.isArray(value)) return value.map(cloneConfig)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value)) out[key] = cloneConfig(value[key])
    return out
  }
  return value
}

/** 按点号路径读值。 */
function getIn(source, path) {
  let cursor = source
  for (const key of String(path).split('.')) {
    if (!cursor || typeof cursor !== 'object') return undefined
    cursor = cursor[key]
  }
  return cursor
}

/** 按点号路径写值，返回新对象（不修改入参）。 */
function setIn(source, path, value) {
  const keys = String(path).split('.')
  const root = source && typeof source === 'object' ? { ...source } : {}
  let cursor = root
  for (let index = 0; index < keys.length - 1; index += 1) {
    const key = keys[index]
    const child = cursor[key]
    cursor[key] = child && typeof child === 'object' ? (Array.isArray(child) ? child.slice() : { ...child }) : {}
    cursor = cursor[key]
  }
  cursor[keys[keys.length - 1]] = value
  return root
}

function numberOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function booleanOr(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

function enumOr(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback
}

/** 公开配置 → 表单草稿（只含表单字段，缺项回退 SETTINGS_DEFAULTS）。 */
function normalizeConfig(config) {
  const source = config && typeof config === 'object' && !Array.isArray(config) ? config : {}
  const d = SETTINGS_DEFAULTS
  const recall = source.recall && typeof source.recall === 'object' ? source.recall : {}
  const weights = recall.weights && typeof recall.weights === 'object' ? recall.weights : {}
  const ui = source.ui && typeof source.ui === 'object' ? source.ui : {}
  const map = ui.map && typeof ui.map === 'object' ? ui.map : {}
  const autoMemory = source.autoMemory && typeof source.autoMemory === 'object' ? source.autoMemory : {}
  const autoEmotion = source.autoEmotion && typeof source.autoEmotion === 'object' ? source.autoEmotion : {}
  const autoImport = source.autoImport && typeof source.autoImport === 'object' ? source.autoImport : {}
  const embedding = source.embedding && typeof source.embedding === 'object' ? source.embedding : {}
  return {
    recall: {
      mode: enumOr(recall.mode, ['hybrid', 'semantic', 'keyword'], d.recall.mode),
      weights: {
        semantic: numberOr(weights.semantic, d.recall.weights.semantic),
        keyword: numberOr(weights.keyword, d.recall.weights.keyword),
        retention: numberOr(weights.retention, d.recall.weights.retention),
        importance: numberOr(weights.importance, d.recall.weights.importance),
      },
      minSemantic: numberOr(recall.minSemantic, d.recall.minSemantic),
      candidates: numberOr(recall.candidates, d.recall.candidates),
      limit: numberOr(recall.limit, d.recall.limit),
      mmr: numberOr(recall.mmr, d.recall.mmr),
    },
    ui: {
      theme: enumOr(ui.theme, ['nebula', 'ion', 'amber', 'mono'], d.ui.theme),
      map: {
        autoRotate: booleanOr(map.autoRotate, d.ui.map.autoRotate),
        spin: numberOr(map.spin, d.ui.map.spin),
        zoomMin: numberOr(map.zoomMin, d.ui.map.zoomMin),
        zoomMax: numberOr(map.zoomMax, d.ui.map.zoomMax),
        lod: enumOr(map.lod, ['auto', 'low', 'high'], d.ui.map.lod),
      },
    },
    autoMemory: {
      enabled: booleanOr(autoMemory.enabled, d.autoMemory.enabled),
      maxPerTurn: numberOr(autoMemory.maxPerTurn, d.autoMemory.maxPerTurn),
      dailyCap: numberOr(autoMemory.dailyCap, d.autoMemory.dailyCap),
    },
    autoEmotion: {
      enabled: booleanOr(autoEmotion.enabled, d.autoEmotion.enabled),
    },
    autoImport: {
      enabled: booleanOr(autoImport.enabled, d.autoImport.enabled),
      intervalMinutes: numberOr(autoImport.intervalMinutes, d.autoImport.intervalMinutes),
    },
    embedding: {
      autoDownload: booleanOr(embedding.autoDownload, d.embedding.autoDownload),
    },
  }
}

/** 草稿 → 只含 M6 白名单字段的保存补丁。 */
function buildSavePayload(draft, known) {
  const d = normalizeConfig(draft)
  const payload = {
    recall: {
      mode: d.recall.mode,
      weights: {
        semantic: d.recall.weights.semantic,
        keyword: d.recall.weights.keyword,
        retention: d.recall.weights.retention,
        importance: d.recall.weights.importance,
      },
      minSemantic: d.recall.minSemantic,
      candidates: d.recall.candidates,
      limit: d.recall.limit,
      mmr: d.recall.mmr,
    },
    ui: {
      theme: d.ui.theme,
      map: {
        autoRotate: d.ui.map.autoRotate,
        spin: d.ui.map.spin,
        zoomMin: d.ui.map.zoomMin,
        zoomMax: d.ui.map.zoomMax,
        lod: d.ui.map.lod,
      },
    },
    autoMemory: {
      enabled: d.autoMemory.enabled,
      maxPerTurn: d.autoMemory.maxPerTurn,
      dailyCap: d.autoMemory.dailyCap,
    },
    autoImport: {
      enabled: d.autoImport.enabled,
      intervalMinutes: d.autoImport.intervalMinutes,
    },
    embedding: { autoDownload: d.embedding.autoDownload },
  }
  // 兼容旧宿主：白名单外的未知顶层键会让整次写入被 400 拒绝。
  // 只有服务端 GET /config 里已经有这个键时才提交，避免新旧版本错位导致「全组都保存不了」。
  if (!known || Object.prototype.hasOwnProperty.call(known, 'autoEmotion')) payload.autoEmotion = { enabled: d.autoEmotion.enabled }
  return payload
}

/** 草稿 → { path: message } 非法项集合（path 与 VALIDATED_FIELDS 一致）。 */
function collectIssues(draft) {
  const issues = {}
  if (!draft) return issues
  for (const field of VALIDATED_FIELDS) {
    const result = validateSettingField(field.group, field.key, getIn(draft, field.path))
    if (!result.ok) issues[field.path] = result.message
  }
  return issues
}

/** 四项权重和（非数字按 0 计入，只用于提示）。 */
function weightSum(weights) {
  let sum = 0
  for (const key of ['semantic', 'keyword', 'retention', 'importance']) {
    const value = weights && weights[key]
    if (typeof value === 'number' && Number.isFinite(value)) sum += value
  }
  return sum
}

/** 权重百分比文案。 */
function percentOf(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return Math.round(value * 100) + '%'
}

/** 数字输入字符串 → number | ''（空串保留，交给校验标红）。 */
function parseNumberInput(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  const value = Number(text)
  return Number.isFinite(value) ? value : ''
}

/** 复制路径（Clipboard API 不可用时退化为选中文本 + execCommand）。 */
async function copyText(text) {
  if (!text) return false
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* 继续尝试退化方案 */
  }
  try {
    if (typeof document === 'undefined') return false
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', 'readonly')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
    area.remove()
    return ok === true
  } catch {
    return false
  }
}

// ---------------------------------------------------------------- 视图

/**
 * 设置视图。
 *
 * @param {{ state?: object, actions?: object, api?: object,
 *           onRetry?: () => void, onRefresh?: () => void }} props
 *   shell 注入的 props；本视图只依赖 props.api（configLoad / configSave）。
 * @returns {object} React element
 */
function SettingsView(props) {
  const client = props?.api ?? defaultApi
  const [status, setStatus] = useState('loading')
  const [loadError, setLoadError] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [rawConfig, setRawConfig] = useState(null)
  const [savedDraft, setSavedDraft] = useState(null)
  const [draft, setDraft] = useState(null)
  const [group, setGroup] = useState('recall')
  const [saving, setSaving] = useState(false)
  const [toast, setToast] = useState(null)
  const [restoreConfirm, setRestoreConfirm] = useState(false)
  const [clearConfirm, setClearConfirm] = useState(false)
  const [clearNotice, setClearNotice] = useState(false)

  useEffect(() => {
    let cancelled = false
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    setStatus('loading')
    setLoadError('')
    if (!client || typeof client.configLoad !== 'function') {
      setStatus('error')
      setLoadError('configLoad unavailable')
      return undefined
    }
    Promise.resolve(client.configLoad(controller ? controller.signal : undefined))
      .then((data) => {
        if (cancelled) return
        const next = normalizeConfig(data)
        setRawConfig(data && typeof data === 'object' ? data : {})
        setSavedDraft(next)
        setDraft(cloneConfig(next))
        setStatus('ready')
      })
      .catch((error) => {
        if (cancelled || (error && error.name === 'AbortError')) return
        setStatus('error')
        setLoadError(messageOf(error))
      })
    return () => {
      cancelled = true
      if (controller) controller.abort()
    }
  }, [reloadKey])

  useEffect(() => {
    if (!toast) return undefined
    const timer = setTimeout(() => setToast(null), 2800)
    return () => clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    setRestoreConfirm(false)
    setClearConfirm(false)
    setClearNotice(false)
  }, [group])

  const issues = collectIssues(draft)
  const hasIssues = Object.keys(issues).length > 0
  const saveDisabled = status !== 'ready' || saving || hasIssues || !draft

  function showToast(text, tone) {
    setToast({ text, tone: tone === 'error' ? 'error' : 'ok' })
  }

  function setField(path, value) {
    setDraft((prev) => (prev ? setIn(prev, path, value) : prev))
  }

  function reload() {
    setReloadKey((key) => key + 1)
  }

  async function save() {
    if (saveDisabled || !draft) return
    if (!client || typeof client.configSave !== 'function') {
      showToast(copy.settings.common.saveFailed, 'error')
      return
    }
    setSaving(true)
    try {
      const result = await client.configSave(buildSavePayload(draft, rawConfig))
      const serverConfig = result && typeof result === 'object' && result.config && typeof result.config === 'object'
        ? result.config
        : null
      const next = normalizeConfig(serverConfig ?? draft)
      if (serverConfig) {
        setRawConfig((prev) => ({ ...(prev ?? {}), ...serverConfig }))
        if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('mn-config-saved', { detail: serverConfig }))
      }
      setSavedDraft(next)
      setDraft(cloneConfig(next))
      showToast(copy.settings.common.saved, 'ok')
    } catch (error) {
      setDraft(savedDraft ? cloneConfig(savedDraft) : draft)
      showToast(copy.settings.common.saveFailed + '：' + messageOf(error), 'error')
    } finally {
      setSaving(false)
    }
  }

  function applyRestoreDefault() {
    if (!draft) return
    setDraft(restoreGroupDefault(draft, group))
    setRestoreConfirm(false)
  }

  async function copyDataDir(path) {
    const ok = await copyText(path)
    if (ok) showToast(copy.settings.about.copied, 'ok')
  }

  // ---------- 表单小工具 ----------

  function fieldId(path) {
    return 'mn-settings-' + String(path).replace(/\./g, '-')
  }

  function renderRow(options) {
    const id = options.htmlFor
    return h(
      'div',
      { style: S.row, key: options.path },
      h(
        'div',
        { style: S.rowLabel },
        h('label', { style: S.label, htmlFor: id }, options.label),
        options.hint ? h('span', { style: S.hint }, options.hint) : null,
      ),
      h(
        'div',
        { style: S.control },
        options.control,
        options.error ? h('span', { style: S.errorText, role: 'alert' }, options.error) : null,
      ),
    )
  }

  function renderNumber(options) {
    const id = fieldId(options.path)
    const error = issues[options.path]
    return renderRow({
      path: options.path,
      htmlFor: id,
      label: options.label,
      hint: options.hint,
      error,
      control: [
        h('input', {
          key: 'input',
          id,
          type: 'number',
          min: options.min,
          max: options.max,
          step: options.step ?? 1,
          value: options.value === '' ? '' : options.value,
          style: { ...S.input, ...(error ? S.inputError : null) },
          'aria-invalid': error ? 'true' : undefined,
          onChange: (event) => options.onChange(parseNumberInput(event.target.value)),
        }),
        options.suffix ? h('span', { key: 'suffix', style: S.suffix }, options.suffix) : null,
      ],
    })
  }

  function renderToggle(options) {
    const id = fieldId(options.path)
    const error = issues[options.path]
    return renderRow({
      path: options.path,
      htmlFor: id,
      label: options.label,
      hint: options.hint,
      error,
      control: h(
        'label',
        { style: S.checkLabel },
        h('input', {
          id,
          type: 'checkbox',
          checked: options.value === true,
          style: S.checkInput,
          onChange: (event) => options.onChange(event.target.checked),
        }),
      ),
    })
  }

  function renderSelect(options) {
    const id = fieldId(options.path)
    const error = issues[options.path]
    return renderRow({
      path: options.path,
      htmlFor: id,
      label: options.label,
      hint: options.hint,
      error,
      control: h(
        'select',
        {
          id,
          value: options.value,
          style: { ...S.select, ...(error ? S.inputError : null) },
          'aria-invalid': error ? 'true' : undefined,
          onChange: (event) => options.onChange(event.target.value),
        },
        options.choices.map((choice) => h('option', { key: choice.value, value: choice.value }, choice.label)),
      ),
    })
  }

  function renderWeight(key, label) {
    const path = 'recall.weights.' + key
    const error = issues[path]
    // 权重和 ≤ 0 时四项一起标红（单项错误只标该项）
    const marked = error || issues['recall.weights']
    const value = getIn(draft, path)
    const numeric = typeof value === 'number' && Number.isFinite(value) ? value : 0
    return renderRow({
      path,
      htmlFor: fieldId(path),
      label,
      error,
      control: [
        h('input', {
          key: 'range',
          type: 'range',
          min: 0,
          max: 2,
          step: 0.01,
          value: numeric,
          style: S.range,
          'aria-label': label,
          onChange: (event) => setField(path, Number(event.target.value)),
        }),
        h('input', {
          key: 'number',
          id: fieldId(path),
          type: 'number',
          min: 0,
          max: 10,
          step: 0.05,
          value: value === '' ? '' : value,
          style: { ...S.input, ...S.inputSmall, ...(marked ? S.inputError : null) },
          'aria-invalid': marked ? 'true' : undefined,
          onChange: (event) => setField(path, parseNumberInput(event.target.value)),
        }),
        h('span', { key: 'percent', style: S.percent }, percentOf(value)),
      ],
    })
  }

  // ---------- 各组表单 ----------

  function renderRecall() {
    const recall = draft.recall
    const sum = weightSum(recall.weights)
    const sumError = issues['recall.weights']
    return h(
      'div',
      { style: S.section },
      renderSelect({
        path: 'recall.mode',
        label: copy.settings.recall.mode,
        value: recall.mode,
        onChange: (value) => setField('recall.mode', value),
        choices: [
          { value: 'hybrid', label: copy.settings.recall.modes.hybrid },
          { value: 'semantic', label: copy.settings.recall.modes.semantic },
          { value: 'keyword', label: copy.settings.recall.modes.keyword },
        ],
      }),
      h('h3', { style: S.sectionTitle }, copy.settings.recall.weights),
      renderWeight('semantic', copy.settings.recall.semantic),
      renderWeight('keyword', copy.settings.recall.keyword),
      renderWeight('retention', copy.settings.recall.retention),
      renderWeight('importance', copy.settings.recall.importance),
      h(
        'div',
        { style: { ...S.hint, color: sumError ? tokens.red : tokens.muted }, 'aria-live': 'polite' },
        copy.settings.recall.sumHint + ' · ' + Math.round(sum * 100) + '%' + (sumError ? ' · ' + sumError : ''),
      ),
      renderNumber({
        path: 'recall.minSemantic',
        label: copy.settings.recall.minSemantic,
        value: recall.minSemantic,
        min: 0,
        max: 1,
        step: 0.01,
        suffix: percentOf(recall.minSemantic),
        onChange: (value) => setField('recall.minSemantic', value),
      }),
      renderNumber({
        path: 'recall.candidates',
        label: copy.settings.recall.candidates,
        value: recall.candidates,
        min: 1,
        max: 1000,
        step: 1,
        onChange: (value) => setField('recall.candidates', value),
      }),
      renderNumber({
        path: 'recall.limit',
        label: copy.settings.recall.limit,
        value: recall.limit,
        min: 1,
        max: 100,
        step: 1,
        onChange: (value) => setField('recall.limit', value),
      }),
      renderNumber({
        path: 'recall.mmr',
        label: copy.settings.recall.mmr,
        value: recall.mmr,
        min: 0,
        max: 1,
        step: 0.01,
        onChange: (value) => setField('recall.mmr', value),
      }),
    )
  }

  function renderAppearance() {
    const map = draft.ui.map
    return h(
      'div',
      { style: S.section },
      renderSelect({
        path: 'ui.theme',
        label: copy.settings.appearance.theme,
        value: draft.ui.theme,
        onChange: (value) => setField('ui.theme', value),
        choices: [
          { value: 'nebula', label: copy.settings.appearance.themes.nebula },
          { value: 'ion', label: copy.settings.appearance.themes.ion },
          { value: 'amber', label: copy.settings.appearance.themes.amber },
          { value: 'mono', label: copy.settings.appearance.themes.mono },
        ],
      }),
      renderToggle({
        path: 'ui.map.autoRotate',
        label: copy.settings.appearance.autoRotate,
        value: map.autoRotate,
        onChange: (value) => setField('ui.map.autoRotate', value),
      }),
      renderNumber({
        path: 'ui.map.spin',
        label: copy.settings.appearance.motion,
        value: map.spin,
        min: 0,
        max: 5,
        step: 0.05,
        onChange: (value) => setField('ui.map.spin', value),
      }),
      renderRow({
        path: 'ui.map.zoom',
        htmlFor: fieldId('ui.map.zoomMin'),
        label: copy.settings.appearance.density,
        control: [
          h('input', {
            key: 'min',
            id: fieldId('ui.map.zoomMin'),
            type: 'number',
            min: 0.1,
            max: 1,
            step: 0.05,
            value: map.zoomMin === '' ? '' : map.zoomMin,
            style: {
              ...S.input,
              ...S.inputSmall,
              ...(issues['ui.map.zoomMin'] ? S.inputError : null),
            },
            'aria-invalid': issues['ui.map.zoomMin'] ? 'true' : undefined,
            onChange: (event) => setField('ui.map.zoomMin', parseNumberInput(event.target.value)),
          }),
          h('span', { key: 'dash', style: S.suffix }, '–'),
          h('input', {
            key: 'max',
            id: fieldId('ui.map.zoomMax'),
            type: 'number',
            min: 1,
            max: 20,
            step: 0.5,
            value: map.zoomMax === '' ? '' : map.zoomMax,
            style: {
              ...S.input,
              ...S.inputSmall,
              ...(issues['ui.map.zoomMax'] ? S.inputError : null),
            },
            'aria-invalid': issues['ui.map.zoomMax'] ? 'true' : undefined,
            onChange: (event) => setField('ui.map.zoomMax', parseNumberInput(event.target.value)),
          }),
          h('span', { key: 'unit', style: S.suffix }, '×'),
          issues['ui.map.zoomMin'] ? h('span', { key: 'emin', style: S.errorText, role: 'alert' }, issues['ui.map.zoomMin']) : null,
          issues['ui.map.zoomMax'] ? h('span', { key: 'emax', style: S.errorText, role: 'alert' }, issues['ui.map.zoomMax']) : null,
        ],
      }),
      renderSelect({
        path: 'ui.map.lod',
        label: 'LOD',
        value: map.lod,
        onChange: (value) => setField('ui.map.lod', value),
        choices: [
          { value: 'auto', label: 'auto' },
          { value: 'low', label: 'low' },
          { value: 'high', label: 'high' },
        ],
      }),
    )
  }

  function renderAutomation() {
    const autoMemory = draft.autoMemory
    const autoEmotion = draft.autoEmotion || {}
    const autoImport = draft.autoImport
    return h(
      'div',
      { style: S.section },
      h('h3', { style: S.sectionTitle }, copy.settings.automation.autoMemory),
      renderToggle({
        path: 'autoMemory.enabled',
        label: copy.settings.automation.autoMemory,
        value: autoMemory.enabled,
        onChange: (value) => setField('autoMemory.enabled', value),
      }),
      renderNumber({
        path: 'autoMemory.maxPerTurn',
        label: copy.settings.automation.maxPerTurn,
        value: autoMemory.maxPerTurn,
        min: 0,
        max: 50,
        step: 1,
        onChange: (value) => setField('autoMemory.maxPerTurn', value),
      }),
      renderNumber({
        path: 'autoMemory.dailyCap',
        label: copy.settings.automation.dailyCap,
        value: autoMemory.dailyCap,
        min: 0,
        max: 1000,
        step: 1,
        onChange: (value) => setField('autoMemory.dailyCap', value),
      }),
      h('h3', { style: S.sectionTitle }, copy.settings.automation.autoEmotion),
      renderToggle({
        path: 'autoEmotion.enabled',
        label: copy.settings.automation.autoEmotion,
        hint: copy.settings.automation.autoEmotionHint,
        value: autoEmotion.enabled,
        onChange: (value) => setField('autoEmotion.enabled', value),
      }),
      h('h3', { style: S.sectionTitle }, copy.settings.automation.autoImport),
      renderToggle({
        path: 'autoImport.enabled',
        label: copy.settings.automation.autoImport,
        value: autoImport.enabled,
        onChange: (value) => setField('autoImport.enabled', value),
      }),
      renderNumber({
        path: 'autoImport.intervalMinutes',
        label: copy.settings.automation.intervalMinutes,
        value: autoImport.intervalMinutes,
        min: 1,
        max: 10080,
        step: 1,
        onChange: (value) => setField('autoImport.intervalMinutes', value),
      }),
    )
  }

  function renderPrivacy() {
    const model = rawConfig && rawConfig.embedding && typeof rawConfig.embedding.model === 'string'
      ? rawConfig.embedding.model
      : '—'
    return h(
      'div',
      { style: S.section },
      h('p', { style: S.note }, copy.settings.privacy.localNote),
      renderRow({
        path: 'privacy.modelSource',
        label: copy.settings.privacy.modelSource,
        control: h('span', { style: S.mono }, model),
      }),
      renderToggle({
        path: 'embedding.autoDownload',
        label: copy.settings.privacy.autoDownload,
        value: draft.embedding.autoDownload,
        onChange: (value) => setField('embedding.autoDownload', value),
      }),
      h(
        'div',
        { style: S.danger },
        h('h3', { style: S.dangerTitle }, copy.settings.privacy.clearIndex),
        h(
          'div',
          { style: S.control },
          h(
            'button',
            {
              type: 'button',
              style: { ...S.btn, ...S.btnDanger },
              onClick: () => {
                setClearConfirm(true)
                setClearNotice(false)
              },
            },
            copy.settings.privacy.clearIndex,
          ),
        ),
        clearConfirm
          ? h(
              'div',
              { style: S.confirmBar },
              h('span', null, copy.settings.privacy.clearIndexConfirm),
              h(
                'button',
                {
                  type: 'button',
                  style: { ...S.btn, ...S.btnDanger },
                  onClick: () => {
                    setClearConfirm(false)
                    setClearNotice(true)
                  },
                },
                copy.settings.privacy.clearIndex,
              ),
              h(
                'button',
                {
                  type: 'button',
                  style: S.btn,
                  onClick: () => setClearConfirm(false),
                },
                copy.migrate.cancel,
              ),
            )
          : null,
        clearNotice
          ? h(
              'p',
              { style: S.note, role: 'status' },
              copy.settings.privacy.clearIndexPending || copy.settings.privacy.clearIndex,
            )
          : null,
      ),
    )
  }

  function renderAbout() {
    const version = rawConfig && rawConfig.version !== undefined ? String(rawConfig.version) : '—'
    const dataDir = pickDataDir(rawConfig)
    const buildTime = rawConfig && rawConfig.buildTime !== undefined ? String(rawConfig.buildTime) : '—'
    const about = copy.settings.about
    return h(
      'div',
      { style: S.section },
      h(
        'div',
        { style: S.aboutGrid },
        h('span', { style: S.label }, about.version),
        h('span', { style: S.mono }, version),
        h('span', { style: S.label }, about.dataDir),
        h(
          'div',
          { style: S.control },
          h('span', { style: S.mono }, dataDir || '—'),
          h(
            'button',
            {
              type: 'button',
              style: { ...S.btn, ...(dataDir ? null : S.btnDisabled) },
              disabled: !dataDir,
              onClick: () => { if (dataDir) copyDataDir(dataDir) },
            },
            about.copyPath,
          ),
        ),
        h('span', { style: S.label }, about.license),
        h('span', { style: S.mono }, 'MIT'),
        h('span', { style: S.label }, about.buildTime),
        h('span', { style: S.mono }, buildTime),
      ),
    )
  }

  function renderGroup() {
    if (!draft) return null
    if (group === 'recall') return renderRecall()
    if (group === 'appearance') return renderAppearance()
    if (group === 'automation') return renderAutomation()
    if (group === 'privacy') return renderPrivacy()
    return renderAbout()
  }

  // ---------- 状态页 ----------

  if (status === 'loading') {
    return h(
      'div',
      { style: { ...S.panel, minHeight: '320px' }, 'aria-busy': 'true' },
      h(
        'div',
        { style: S.state },
        h('span', null, copy.state.loading),
        h('div', { style: { ...S.skeleton, width: 'min(420px, 80%)' } }),
        h('div', { style: { ...S.skeleton, width: 'min(320px, 64%)' } }),
        h('div', { style: { ...S.skeleton, width: 'min(360px, 72%)' } }),
      ),
    )
  }

  if (status === 'error' || !draft) {
    return h(
      'div',
      { style: { ...S.panel, minHeight: '320px' } },
      h(
        'div',
        { style: S.state },
        h('span', { role: 'alert' }, copy.state.error + ' · ' + loadError),
        h(
          'button',
          { type: 'button', style: { ...S.btn, ...S.btnPrimary }, onClick: reload },
          copy.action.retry,
        ),
      ),
    )
  }

  const restoreConfirmBar = restoreConfirm
    ? h(
        'div',
        { style: S.confirmBar, role: 'alert' },
        h('span', null, copy.settings.common.restoreDefaultConfirm),
        h(
          'button',
          { type: 'button', style: { ...S.btn, ...S.btnPrimary }, onClick: applyRestoreDefault },
          copy.settings.common.restoreDefault,
        ),
        h(
          'button',
          { type: 'button', style: S.btn, onClick: () => setRestoreConfirm(false) },
          copy.migrate.cancel,
        ),
      )
    : null

  const toastView = toast
    ? h(
        'div',
        {
          style: { ...S.toast, ...(toast.tone === 'error' ? S.toastError : null) },
          role: 'status',
          'aria-live': 'polite',
        },
        toast.text,
      )
    : null

  return h(
    'div',
    { style: S.root },
    h(
      'nav',
      { style: S.nav, 'aria-label': copy.settings.title },
      GROUPS.map((id) =>
        h(
          'button',
          {
            key: id,
            type: 'button',
            style: { ...S.navItem, ...(group === id ? S.navItemActive : null) },
            'aria-current': group === id ? 'page' : undefined,
            onClick: () => setGroup(id),
          },
          copy.settings.groups[id],
        ),
      ),
    ),
    h(
      'section',
      { style: S.panel, 'aria-label': copy.settings.groups[group] },
      h(
        'div',
        { style: S.head },
        h(
          'div',
          { style: S.titleLine },
          h('h2', { style: S.title }, copy.settings.title),
          h('span', { style: S.groupTitle }, copy.settings.groups[group]),
        ),
        h(
          'div',
          { style: S.actions },
          group === 'about'
            ? null
            : h(
                'button',
                {
                  type: 'button',
                  style: S.btn,
                  onClick: () => setRestoreConfirm(true),
                },
                copy.settings.common.restoreDefault,
              ),
          h(
            'button',
            {
              type: 'button',
              style: { ...S.btn, ...S.btnPrimary, ...(saveDisabled ? S.btnDisabled : null) },
              disabled: saveDisabled,
              onClick: save,
            },
            saving ? copy.settings.common.saving : copy.settings.common.save,
          ),
        ),
      ),
      restoreConfirmBar,
      h('div', { style: S.body }, renderGroup()),
      toastView,
    ),
  )
}

/** 从公开配置里取数据目录（不猜后端字段结构，取不到就返回空串）。 */
function pickDataDir(config) {
  if (!config || typeof config !== 'object') return ''
  if (typeof config.dataDir === 'string') return config.dataDir
  if (config.paths && typeof config.paths === 'object' && typeof config.paths.dataDir === 'string') {
    return config.paths.dataDir
  }
  return ''
}

exports.SettingsView = SettingsView;
return module.exports; };
__m["lib/settings-config.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
/**
 * client/src/lib/settings-config.js — 设置页纯逻辑（M6 · §8 客户端引用白名单）
 *
 * 职责（全部为纯函数）：
 * - SETTINGS_DEFAULTS：与后端 lib/config.js 的 DEFAULT_CONFIG 对齐的可编辑默认值
 *   （recall / ui / autoMemory / autoImport / embedding；embedding 只含 autoDownload）。
 * - restoreGroupDefault(config, group)：只把当前设置分组对应的键恢复默认，返回新对象。
 * - validateSettingField(group, key, value)：按 M6 合同 §3 白名单做前端即时校验。
 *
 * 约束：零 import、不读 window/DOM/localStorage、无副作用；任何输入都不抛异常
 * （未知分组除外——那是调用方接线错误，直接 RangeError 暴露）。
 *
 * group 取值（与 copy.settings.groups 一致）：
 *   'recall' | 'appearance' | 'automation' | 'privacy' | 'about'
 * 分组 → 配置键映射：appearance → ui，privacy → embedding，
 * automation → autoMemory + autoImport（两棵子树一起恢复）。
 */

// ---------------------------------------------------------------- 默认值

/**
 * 可编辑配置默认值。必须与后端 lib/config.js DEFAULT_CONFIG 的对应值保持一致；
 * ui.personaFile / personaText 等非表单字段不在此列。
 */
const SETTINGS_DEFAULTS = deepFreeze({
  recall: {
    mode: 'hybrid',
    weights: { semantic: 0.55, keyword: 0.30, retention: 0.10, importance: 0.05 },
    minSemantic: 0.35,
    candidates: 50,
    limit: 8,
    mmr: 0.7,
  },
  ui: {
    theme: 'nebula',
    hideEntry: false,
    guideOnEmpty: true,
    map: { autoRotate: true, spin: 0.2, zoomMin: 0.3, zoomMax: 8, lod: 'auto', resumeAfterMs: 2000 },
  },
  autoMemory: { enabled: false, maxPerTurn: 2, dailyCap: 40 },
  autoEmotion: { enabled: true },
  autoImport: { enabled: true, intervalMinutes: 60 },
  embedding: { autoDownload: false },
})

// ---------------------------------------------------------------- 分组映射

/** 设置分组 → 需要恢复默认的配置键（about 无配置键）。 */
const GROUP_KEYS = {
  recall: ['recall'],
  appearance: ['ui'],
  automation: ['autoMemory', 'autoEmotion', 'autoImport'],
  privacy: ['embedding'],
  about: [],
}

// ---------------------------------------------------------------- 内部工具

/** 深冻结（防误改导出默认值）。 */
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return value
}

/** 深拷贝纯 JSON 值（配置对象只含 plain object / array / 原始值）。 */
function cloneValue(value) {
  if (Array.isArray(value)) return value.map(cloneValue)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value)) out[key] = cloneValue(value[key])
    return out
  }
  return value
}

/** 权重字段的固定顺序。 */
const WEIGHT_KEYS = ['semantic', 'keyword', 'retention', 'importance']

/** 各分组可用的字段别名 → 配置绝对路径。 */
const ALIASES = {
  recall: {
    mode: 'recall.mode',
    weights: 'recall.weights',
    'weights.semantic': 'recall.weights.semantic',
    'weights.keyword': 'recall.weights.keyword',
    'weights.retention': 'recall.weights.retention',
    'weights.importance': 'recall.weights.importance',
    semantic: 'recall.weights.semantic',
    keyword: 'recall.weights.keyword',
    retention: 'recall.weights.retention',
    importance: 'recall.weights.importance',
    minSemantic: 'recall.minSemantic',
    candidates: 'recall.candidates',
    limit: 'recall.limit',
    mmr: 'recall.mmr',
  },
  appearance: {
    theme: 'ui.theme',
    hideEntry: 'ui.hideEntry',
    guideOnEmpty: 'ui.guideOnEmpty',
    autoRotate: 'ui.map.autoRotate',
    spin: 'ui.map.spin',
    zoomMin: 'ui.map.zoomMin',
    zoomMax: 'ui.map.zoomMax',
    lod: 'ui.map.lod',
    resumeAfterMs: 'ui.map.resumeAfterMs',
    'map.autoRotate': 'ui.map.autoRotate',
    'map.spin': 'ui.map.spin',
    'map.zoomMin': 'ui.map.zoomMin',
    'map.zoomMax': 'ui.map.zoomMax',
    'map.lod': 'ui.map.lod',
    'map.resumeAfterMs': 'ui.map.resumeAfterMs',
  },
  automation: {
    enabled: 'autoMemory.enabled',
    maxPerTurn: 'autoMemory.maxPerTurn',
    dailyCap: 'autoMemory.dailyCap',
    intervalMinutes: 'autoImport.intervalMinutes',
    'autoMemory.enabled': 'autoMemory.enabled',
    'autoMemory.maxPerTurn': 'autoMemory.maxPerTurn',
    'autoMemory.dailyCap': 'autoMemory.dailyCap',
    'autoImport.enabled': 'autoImport.enabled',
    'autoImport.intervalMinutes': 'autoImport.intervalMinutes',
    'autoEmotion.enabled': 'autoEmotion.enabled',
  },
  privacy: {
    autoDownload: 'embedding.autoDownload',
  },
  about: {},
}

/** 校验规则表（绝对路径 → 规则）；范围/枚举取自 M6 合同 §3。 */
const SPECS = {
  'recall.mode': { type: 'enum', values: ['hybrid', 'semantic', 'keyword'] },
  'recall.weights': { type: 'weights' },
  'recall.weights.semantic': { type: 'number', min: 0, max: 10 },
  'recall.weights.keyword': { type: 'number', min: 0, max: 10 },
  'recall.weights.retention': { type: 'number', min: 0, max: 10 },
  'recall.weights.importance': { type: 'number', min: 0, max: 10 },
  'recall.minSemantic': { type: 'number', min: 0, max: 1 },
  'recall.candidates': { type: 'int', min: 1, max: 1000 },
  'recall.limit': { type: 'int', min: 1, max: 100 },
  'recall.mmr': { type: 'number', min: 0, max: 1 },
  'ui.theme': { type: 'enum', values: ['nebula', 'ion', 'amber', 'mono'] },
  'ui.hideEntry': { type: 'bool' },
  'ui.guideOnEmpty': { type: 'bool' },
  'ui.map.autoRotate': { type: 'bool' },
  'ui.map.spin': { type: 'number', min: 0, max: 5 },
  'ui.map.zoomMin': { type: 'number', min: 0.1, max: 1 },
  'ui.map.zoomMax': { type: 'number', min: 1, max: 20 },
  'ui.map.lod': { type: 'enum', values: ['auto', 'low', 'high'] },
  'ui.map.resumeAfterMs': { type: 'int', min: 0, max: 60000 },
  'autoMemory.enabled': { type: 'bool' },
  'autoMemory.maxPerTurn': { type: 'int', min: 0, max: 50 },
  'autoMemory.dailyCap': { type: 'int', min: 0, max: 1000 },
  'autoImport.enabled': { type: 'bool' },
  'autoImport.intervalMinutes': { type: 'int', min: 1, max: 10080 },
  'autoEmotion.enabled': { type: 'bool' },
  'embedding.autoDownload': { type: 'bool' },
}

/**
 * 把 (group, key) 解析成配置绝对路径。
 * 支持三种写法：相对键（'mode' / 'weights.semantic' / 'map.spin'）、
 * 分组内点号键（'autoMemory.enabled'）、以及完整绝对路径（'recall.mode'）。
 *
 * @param {string} group
 * @param {string} key
 * @returns {string|null}
 */
function absolutePathOf(group, key) {
  const text = String(key ?? '')
  if (!text) return null
  if (Object.hasOwn(SPECS, text)) return text
  const table = ALIASES[group]
  if (!table) return text
  if (table[text]) return table[text]
  // 完整路径的另一种写法：group 前缀 + 相对键
  if (group === 'recall' && text.startsWith('recall.')) return text
  if (group === 'appearance' && text.startsWith('ui.')) return text
  if (group === 'privacy' && text.startsWith('embedding.')) return text
  return null
}

/** 校验一个普通数字。 */
function checkNumber(spec, value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, message: '须为数字' }
  }
  if (value < spec.min || value > spec.max) {
    return { ok: false, message: '取值范围 ' + spec.min + '–' + spec.max }
  }
  return { ok: true, message: '' }
}

/** 校验一个整数。 */
function checkInteger(spec, value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    return { ok: false, message: '须为整数' }
  }
  if (value < spec.min || value > spec.max) {
    return { ok: false, message: '取值范围 ' + spec.min + '–' + spec.max }
  }
  return { ok: true, message: '' }
}

/** 校验四项权重对象：逐项 0–10，和 > 0。 */
function checkWeights(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, message: '权重须为对象' }
  }
  let sum = 0
  for (const name of WEIGHT_KEYS) {
    const checked = checkNumber({ min: 0, max: 10 }, value[name])
    if (!checked.ok) return { ok: false, message: name + ' ' + checked.message }
    sum += value[name]
  }
  if (sum <= 0) return { ok: false, message: '权重和须大于 0' }
  return { ok: true, message: '' }
}

// ---------------------------------------------------------------- 导出：恢复默认

/**
 * 只恢复当前分组，其他分组原样返回（返回深拷贝，不修改入参）。
 *
 * @param {object} config 当前配置（完整或草稿均可；只要求分组键存在）
 * @param {'recall'|'appearance'|'automation'|'privacy'|'about'} group
 * @returns {object} 新配置对象
 * @throws {RangeError} 未知分组
 */
function restoreGroupDefault(config, group) {
  if (!Object.hasOwn(GROUP_KEYS, group)) {
    throw new RangeError('未知设置分组：' + String(group))
  }
  const source = config && typeof config === 'object' && !Array.isArray(config) ? config : {}
  const out = cloneValue(source)
  for (const key of GROUP_KEYS[group]) {
    out[key] = cloneValue(SETTINGS_DEFAULTS[key])
  }
  return out
}

// ---------------------------------------------------------------- 导出：字段校验

/**
 * 校验单个设置字段。
 *
 * @param {'recall'|'appearance'|'automation'|'privacy'|'about'} group
 * @param {string} key 相对键（'mode' / 'weights.semantic' / 'map.spin' /
 *    'autoMemory.enabled' / 'autoDownload'）或配置绝对路径
 * @param {unknown} value 待校验值
 * @returns {{ ok: boolean, message: string }} 非法时 message 为中文原因
 */
function validateSettingField(group, key, value) {
  if (!Object.hasOwn(GROUP_KEYS, group)) {
    return { ok: false, message: '未知设置分组：' + String(group) }
  }
  if (group === 'about') return { ok: true, message: '' }

  const path = absolutePathOf(group, key)
  if (!path) return { ok: false, message: '未知设置项：' + String(key) }
  const spec = SPECS[path]
  if (!spec) return { ok: false, message: '未知设置项：' + String(key) }

  switch (spec.type) {
    case 'bool':
      return typeof value === 'boolean'
        ? { ok: true, message: '' }
        : { ok: false, message: '须为布尔值' }
    case 'enum':
      return spec.values.includes(value)
        ? { ok: true, message: '' }
        : { ok: false, message: '须为 ' + spec.values.join(' / ') + ' 之一' }
    case 'int':
      return checkInteger(spec, value)
    case 'number':
      return checkNumber(spec, value)
    case 'weights':
      return checkWeights(value)
    default:
      return { ok: false, message: '未知设置项：' + String(key) }
  }
}

exports.SETTINGS_DEFAULTS = SETTINGS_DEFAULTS; exports.restoreGroupDefault = restoreGroupDefault; exports.validateSettingField = validateSettingField;
return module.exports; };
__m["views/migrate.js"] = function () {
var module = { exports: {} }; var exports = module.exports;
/**
 * client/src/views/migrate.js — 迁移向导（M6 §3.1）
 *
 * 合同：docs/interfaces/M6-接口合同.md §2.2（迁移 API）、§8（api.js 新方法 + copy.migrate 文案）。
 *
 * 形态：模态浮层（固定定位遮罩 + 居中卡片，遮罩/卡片写法参考 shell.js 的 CommandPalette），
 * 由 shell 渲染，不 portal、不接管焦点陷阱（外层 shell 已做），Esc 只在非复制阶段关闭。
 *
 * 步骤状态机（本地 useState，单一 phase）：
 *   detect ──preview 成功──→ preview ──下一步──→ confirm ──开始迁移──→ copy ──commit 成功──→ indexing ──→ done
 *     │                        │                    │                    │
 *     ├─ 无旧库 ──→ empty      └─ plan.error ──→ failed ←── commit 失败 ──┘
 *     └─ 中断状态 ──→ interrupted（续跑 / 重来）
 *
 * 数据：全部走 props.api（migratePreview / migrateCommit / migrateStatus / migrateRollbackGuide），
 * 视图不直接 fetch、不写盘、不 import api.js（只读引用 props.api）。
 *
 * props（shell 至少传这三个）：
 *   - api：api.js 的 api 对象（必需；缺失时各分支降级为失败态文案）
 *   - onClose()：关闭向导（「从空库开始」/取消/完成/去维护页都会调用）
 *   - onDone()：迁移完成后通知 shell 刷新（去维护页、完成收尾时调用）
 *
 * 危险操作：目标已存在时默认「取消」；「覆盖」需二次确认（copy.migrate.overwriteConfirm）。
 */
const { createElement, useEffect, useRef, useState } = __req("react");
const { copy } = __req("copy.js");
const { tokens } = __req("tokens.js");

const h = createElement
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

/**
 * 视图内兜底文案：copy.js 缺这些 key 时不至于空行（已列进交接，由 Lead 决定是否补 key）。
 * 只兜底「首次出现就必须有字」的两处：旧库不被修改的告知、忽略字段的说明。
 */
const FALLBACK = {
  noChange: '旧库不会被修改：迁移只读旧库、写入新库，完成后可按回退步骤还原',
  ignoredFields: '旧插件中未映射的配置字段（如 graphLayout、uiPort）',
}

/** 步骤顺序（标签统一从 copy.migrate 取，名字即 key）。 */
const STEP_KEYS = ['detect', 'preview', 'confirm', 'copy', 'indexing', 'done']

/* ---------- 纯函数小工具 ---------- */

/** 步骤标签：copy.migrate.<key>，缺 key 时退回 key 本身。 */
function stepLabel(key) {
  const label = copy.migrate[key]
  return typeof label === 'string' && label ? label : key
}

/**
 * phase → 步骤序号（用于顶部 stepper 高亮）。
 * @param {string} phase
 * @returns {number}
 */
function stepIndex(phase) {
  switch (phase) {
    case 'preview': return 1
    case 'confirm': return 2
    case 'copy':
    case 'failed': return 3
    case 'indexing': return 4
    case 'done': return 5
    case 'detect':
    case 'empty':
    case 'interrupted':
    default: return 0
  }
}

/** 错误码归一化：'target-exists' / 'TARGET_EXISTS' / 'Target Exists' 都折成 TARGETEXISTS。 */
function normalizeCode(code) {
  return String(code || '').toUpperCase().replace(/[-_\s]/g, '')
}

/**
 * 错误码 → 文案。优先用 copy.migrate 里已有的三句，
 * 其余（DISK_INSUFFICIENT / VALIDATION_FAILED / HASH_MISMATCH …）显示服务端 error 字符串。
 *
 * @param {string} code 错误码（可能为空）
 * @param {string} [message] 服务端 error / Error.message
 * @returns {string}
 */
function errorLine(code, message) {
  const key = normalizeCode(code)
  if (key === 'SOURCEMISSING') return copy.migrate.noSource
  if (key === 'TRANSACTIONPENDING') return copy.migrate.transactionPending
  if (key === 'TARGETEXISTS') return copy.migrate.targetExists
  const detail = typeof message === 'string' && message ? message : String(code || '')
  return copy.migrate.failed + (detail ? '：' + detail : '')
}

/** 数字展示：非有限值给 '—'。 */
function numberText(value) {
  return Number.isFinite(value) ? String(value) : '—'
}

/** 毫秒 → 人类可读耗时（只做单位换算，不加文案）。 */
function formatSeconds(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return Math.round(ms) + ' 毫秒'
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' 秒'
  const minutes = Math.floor(ms / 60000)
  const seconds = Math.round((ms % 60000) / 1000)
  return minutes + ' 分 ' + seconds + ' 秒'
}

/** 粗估耗时（秒）：按条数线性，只用于预览页，不做承诺。 */
function estimateSeconds(count) {
  const n = Number.isFinite(count) ? count : 0
  return Math.max(2, Math.round(n * 0.02 + 2))
}

/** 粗估磁盘占用（MB）：记忆 JSON 约 1.5KB/条。 */
function estimateDiskMB(count) {
  const n = Number.isFinite(count) ? count : 0
  const mb = (n * 1.5) / 1024
  return (mb < 0.1 ? 0.1 : mb).toFixed(1)
}

/** 时间展示（plan.modifiedAt 有值时用；合同未定义该字段，纯防御）。 */
function formatTime(value) {
  if (value === undefined || value === null || value === '') return '—'
  const date = typeof value === 'number' ? new Date(value) : new Date(String(value))
  if (Number.isNaN(date.getTime())) return String(value)
  try {
    return date.toLocaleString('zh-CN', { hour12: false })
  } catch {
    return String(value)
  }
}

/** 忽略字段说明：优先用服务端 plan.ignoredFields，缺失时用兜底说明。 */
function ignoredText(plan) {
  const list = plan && Array.isArray(plan.ignoredFields) ? plan.ignoredFields : null
  if (list && list.length > 0) return list.join('、')
  if (list) return '—'
  return FALLBACK.ignoredFields
}

/**
 * 复制文本：优先 navigator.clipboard，失败退回临时 textarea + execCommand。
 * 两条路都不可用时返回 false（步骤本身已在页面可见，不额外造错误文案）。
 *
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function writeClipboard(text) {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* 落到 execCommand */
  }
  try {
    if (typeof document === 'undefined' || !document.body) return false
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', 'readonly')
    area.style.position = 'fixed'
    area.style.top = '0'
    area.style.left = '0'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return Boolean(ok)
  } catch {
    return false
  }
}

/* ---------- 样式 ---------- */

const S = {
  overlay: {
    position: 'fixed', inset: 0, zIndex: tokens.zOverlay + 3,
    background: 'rgba(5,7,13,.66)', display: 'flex', alignItems: 'center', justifyContent: 'center',
    padding: '24px', boxSizing: 'border-box',
  },
  card: {
    width: 'min(600px,94vw)', maxHeight: '86vh', display: 'flex', flexDirection: 'column',
    background: tokens.panel2, border: '1px solid ' + tokens.lineBright, borderRadius: tokens.radiusLg,
    boxShadow: '0 18px 64px rgba(0,0,0,.55)', color: tokens.text, overflow: 'hidden',
    outline: 'none', boxSizing: 'border-box',
  },
  head: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px',
    padding: '12px 16px', borderBottom: '1px solid ' + tokens.line,
  },
  titleWrap: { display: 'flex', alignItems: 'baseline', gap: '10px', minWidth: 0, flexWrap: 'wrap' },
  title: { fontSize: tokens.fontTitle, color: tokens.text },
  phaseTag: {
    fontSize: tokens.fontSubnav, color: tokens.cyan,
    border: '1px solid ' + tokens.lineBright, borderRadius: '999px', padding: '2px 8px',
  },
  closeBtn: {
    width: '28px', height: '28px', background: 'transparent', border: '1px solid ' + tokens.line,
    borderRadius: tokens.radiusSm, color: tokens.muted, cursor: 'pointer', fontSize: '16px', lineHeight: 1,
  },
  closeBtnDisabled: { opacity: 0.4, cursor: 'not-allowed' },
  stepper: {
    display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap',
    padding: '10px 16px', borderBottom: '1px solid ' + tokens.line,
  },
  stepItem: { display: 'inline-flex', alignItems: 'center', gap: '5px' },
  dot: { width: '6px', height: '6px', borderRadius: '999px', background: tokens.line, display: 'inline-block' },
  dotActive: { background: tokens.cyan, boxShadow: '0 0 8px ' + tokens.cyan },
  dotDone: { background: tokens.lineBright },
  stepLabel: { fontSize: tokens.fontSubnav, color: tokens.muted },
  stepLabelActive: { color: tokens.cyan },
  stepLabelDone: { color: tokens.text },
  body: { padding: '14px 16px', overflowY: 'auto', flex: '1 1 auto', minHeight: 0 },
  stack: { display: 'flex', flexDirection: 'column', gap: '10px' },
  center: {
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px',
    textAlign: 'center', padding: '18px 4px',
  },
  panel: { border: '1px solid ' + tokens.line, borderRadius: tokens.radius, background: tokens.panel, overflow: 'hidden' },
  row: {
    display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '12px',
    padding: '7px 12px', borderBottom: '1px solid ' + tokens.line,
  },
  rowLabel: { color: tokens.muted, fontSize: tokens.fontSubnav, flex: '0 0 auto' },
  rowValue: { color: tokens.text, fontSize: tokens.fontSubnav, textAlign: 'right', overflowWrap: 'anywhere', minWidth: 0 },
  mono: { fontFamily: MONO, fontVariantNumeric: 'tabular-nums' },
  note: {
    margin: 0, padding: '8px 12px', border: '1px solid ' + tokens.lineBright,
    borderRadius: tokens.radiusSm, background: tokens.panel, color: tokens.text,
    fontSize: tokens.fontBody, lineHeight: tokens.lineBody, textAlign: 'left',
  },
  hint: { margin: 0, color: tokens.muted, fontSize: tokens.fontSubnav, lineHeight: tokens.lineBody },
  choices: { display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' },
  choice: {
    padding: '6px 14px', background: 'transparent', border: '1px solid ' + tokens.line, borderColor: tokens.line,
    borderRadius: tokens.radiusSm, color: tokens.text, font: 'inherit',
    fontSize: tokens.fontBody, cursor: 'pointer',
  },
  choiceActive: { borderColor: tokens.cyan, color: tokens.cyan, background: 'rgba(110,231,255,.08)' },
  btnRow: { display: 'flex', gap: '8px', justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: '4px' },
  btn: {
    padding: '6px 12px', background: 'transparent', color: tokens.text,
    border: '1px solid ' + tokens.lineBright, borderRadius: tokens.radiusSm,
    font: 'inherit', fontSize: tokens.fontSubnav, cursor: 'pointer',
  },
  btnPrimary: { borderColor: tokens.cyan, color: tokens.cyan },
  btnDanger: { borderColor: tokens.red, color: tokens.red },
  emptyTitle: { margin: 0, color: tokens.text, fontSize: '16px', fontWeight: 600 },
  bigCount: {
    margin: 0, fontFamily: MONO, fontVariantNumeric: 'tabular-nums',
    fontSize: '28px', color: tokens.cyan, letterSpacing: '1px',
  },
  errorText: { margin: 0, color: tokens.red, fontSize: tokens.fontBody, overflowWrap: 'anywhere', lineHeight: tokens.lineBody },
  monoLine: {
    margin: 0, fontFamily: MONO, fontVariantNumeric: 'tabular-nums',
    fontSize: tokens.fontSubnav, color: tokens.muted, overflowWrap: 'anywhere',
  },
  progressTrack: { width: '100%', height: '6px', background: tokens.line, borderRadius: '999px', overflow: 'hidden' },
  progressBar: {
    width: '62%', height: '100%', borderRadius: '999px',
    background: 'linear-gradient(90deg,' + tokens.cyan + ',' + tokens.violet + ')',
    transition: 'width 240ms linear',
  },
  loading: { margin: 0, color: tokens.muted, fontSize: tokens.fontBody },
  rollbackBox: {
    border: '1px solid ' + tokens.line, borderRadius: tokens.radius,
    background: tokens.panel, padding: '10px 12px', textAlign: 'left',
  },
  rollbackHead: { display: 'flex', alignItems: 'center', gap: '10px', justifyContent: 'space-between', marginBottom: '6px', flexWrap: 'wrap' },
  rollbackTitle: { color: tokens.text, fontSize: tokens.fontBody },
  linkBtn: {
    background: 'transparent', border: 'none', color: tokens.cyan, cursor: 'pointer',
    font: 'inherit', fontSize: tokens.fontSubnav, padding: 0,
  },
  copied: { color: tokens.green, fontSize: tokens.fontSubnav },
  stepList: { margin: 0, paddingLeft: '18px', color: tokens.text, fontSize: tokens.fontSubnav, lineHeight: tokens.lineBody },
  stepListItem: { margin: '0 0 4px' },
}

/* ---------- 小组件 ---------- */

/**
 * 定义列表一行。
 * @param {string} key
 * @param {string} label
 * @param {string} value
 * @param {boolean} [mono] 数字/路径用等宽
 */
function detailRow(key, label, value, mono) {
  return h('div', { key, style: S.row },
    h('span', { style: S.rowLabel }, label),
    h('span', { style: mono ? { ...S.rowValue, ...S.mono } : S.rowValue }, value),
  )
}

/**
 * 操作按钮。
 * @param {string} key
 * @param {string} label
 * @param {() => void} onClick
 * @param {'primary'|'danger'|'plain'} [kind]
 */
function actionButton(key, label, onClick, kind) {
  let style = S.btn
  if (kind === 'primary') style = { ...S.btn, ...S.btnPrimary }
  if (kind === 'danger') style = { ...S.btn, ...S.btnDanger }
  return h('button', { key, type: 'button', onClick, style }, label)
}

/** 预览/确认页共用的摘要（只读 plan，不估算写入）。 */
function summaryRows(plan) {
  const p = plan && typeof plan === 'object' ? plan : {}
  const rows = [
    detailRow('sourcePath', copy.migrate.sourcePath, p.source ? String(p.source) : '—', true),
    detailRow('sourceCount', copy.migrate.sourceCount, numberText(p.sourceCount), true),
    detailRow('archivedCount', copy.migrate.archivedCount, numberText(p.archivedCount), true),
  ]
  if (p.targetExists) {
    rows.push(detailRow('targetCount', copy.migrate.targetExists, numberText(p.targetCount), true))
  }
  rows.push(detailRow('toCopy', copy.migrate.toCopy, numberText(p.toCopy), true))
  // 合同 §8.2 没有 copy.migrate.conflicts，借用维护页导入分组的「重复」标签。
  rows.push(detailRow('conflicts', copy.maintain.import.duplicate, numberText(p.conflicts), true))
  rows.push(detailRow('ignoreFields', copy.migrate.ignoreFields, ignoredText(p), false))
  rows.push(detailRow('estimatedTime', copy.migrate.estimatedTime, '约 ' + estimateSeconds(p.toCopy) + ' 秒', true))
  rows.push(detailRow('diskUse', copy.migrate.diskUse, '约 ' + estimateDiskMB(p.toCopy) + ' MB', true))
  if (p.modifiedAt !== undefined) {
    rows.push(detailRow('modifiedAt', copy.migrate.modifiedAt, formatTime(p.modifiedAt), true))
  }
  return rows
}

/* ---------- 主视图 ---------- */

/**
 * 迁移向导浮层。
 *
 * 内部 phase 取值为：
 *   'detect' | 'empty' | 'preview' | 'confirm' | 'copy' | 'indexing' | 'done' | 'failed' | 'interrupted'
 *
 * @param {{ api: object, onClose?: () => void, onDone?: () => void }} props
 */
function MigrateView(props) {
  const api = props && props.api ? props.api : null
  const onClose = props && typeof props.onClose === 'function' ? props.onClose : function () {}
  const onDone = props && typeof props.onDone === 'function' ? props.onDone : function () {}

  const [phase, setPhase] = useState('detect')
  const [plan, setPlan] = useState(null)
  const [error, setError] = useState(null)
  const [migration, setMigration] = useState(null)
  const [mode, setMode] = useState('cancel')
  const [overwriteArmed, setOverwriteArmed] = useState(false)
  const [result, setResult] = useState(null)
  const [rollback, setRollback] = useState({ loading: false, steps: [], error: '' })
  const [copied, setCopied] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [rebuilding, setRebuilding] = useState(false)

  const runRef = useRef(0)
  const cardRef = useRef(null)

  /** 关窗（复制中禁止，避免半份数据让人以为已取消）。 */
  function close() {
    if (phase === 'copy') return
    onClose()
  }

  /** 收尾：先通知 shell 刷新，再关向导。 */
  function finish() {
    onDone()
    onClose()
  }

  /**
   * 重新 preview（重来 / 首次检测）。
   * @param {number} token
   */
  async function runPreview(token) {
    setPhase('detect')
    try {
      const next = api ? await api.migratePreview() : null
      if (token !== runRef.current) return
      if (!next || typeof next !== 'object') {
        throw new Error(copy.migrate.failed)
      }
      setPlan(next)
      const code = next.error && next.error.code ? String(next.error.code) : ''
      if (!next.sourceExists || normalizeCode(code) === 'SOURCEMISSING') {
        setPhase('empty')
        return
      }
      if (code) {
        const detail = next.error.reason || next.error.line || ''
        setError({ code, message: String(detail), line: errorLine(code, detail) })
        setPhase('failed')
        return
      }
      setMode(next.targetExists ? 'cancel' : 'merge')
      setOverwriteArmed(false)
      setError(null)
      setPhase('preview')
    } catch (err) {
      if (token !== runRef.current) return
      const code = err && err.code ? err.code : ''
      const message = err && err.message ? err.message : String(err)
      setError({ code: String(code), message, line: errorLine(code, message) })
      setPhase('failed')
    }
  }

  /**
   * 执行迁移（复制 + 校验）。成功后进入 indexing。
   * @param {'merge'|'overwrite'|'cancel'} nextMode
   */
  async function runCommit(nextMode) {
    const token = runRef.current
    setPhase('copy')
    setError(null)
    const startedAt = Date.now()
    try {
      const data = api ? await api.migrateCommit(nextMode) : null
      if (token !== runRef.current) return
      const total = plan && Number.isFinite(plan.toCopy)
        ? plan.toCopy
        : (data && Number.isFinite(data.count) ? data.count : 0)
      const count = data && Number.isFinite(data.count) ? data.count : total
      setResult({ count, toCopy: total, elapsedMs: Date.now() - startedAt })
      setPhase('indexing')
    } catch (err) {
      if (token !== runRef.current) return
      const code = err && err.code ? err.code : ''
      const message = err && err.message ? err.message : String(err)
      setError({ code: String(code), message, line: errorLine(code, message) })
      setPhase('failed')
    }
  }

  /** 重来：重新走一遍检测 + 预览。 */
  function retry() {
    setAttempt(function (n) { return n + 1 })
  }

  async function copyRollbackSteps() {
    const text = rollback.steps.join('\n')
    if (!text) return
    const ok = await writeClipboard(text)
    if (ok) setCopied(true)
  }

  // 首次进入 / 重来：先读迁移状态（判断是否中断），再 preview。
  useEffect(() => {
    let cancelled = false
    const token = runRef.current + 1
    runRef.current = token

    async function boot() {
      setPhase('detect')
      setError(null)
      setResult(null)
      setCopied(false)
      setOverwriteArmed(false)
      setPlan(null)

      let status = null
      try {
        status = api ? await api.migrateStatus() : null
      } catch {
        status = null
      }
      if (cancelled || runRef.current !== token) return
      setMigration(status)

      const name = status && typeof status.status === 'string' ? status.status : ''
      if (name === 'running' || name === 'failed' || name === 'copying' || name === 'validating') {
        setPhase('interrupted')
        return
      }
      await runPreview(token)
    }

    boot()
    return function () { cancelled = true }
  }, [attempt])

  // 完成页：拉回退步骤（失败不阻断流程，显示服务端 error）。
  useEffect(() => {
    if (phase !== 'done') return undefined
    let cancelled = false
    setCopied(false)
    setRollback({ loading: true, steps: [], error: '' })
    Promise.resolve()
      .then(function () { return api ? api.migrateRollbackGuide() : null })
      .then(function (data) {
        if (cancelled) return
        const steps = data && Array.isArray(data.steps)
          ? data.steps.filter(function (step) { return typeof step === 'string' && step })
          : []
        setRollback({ loading: false, steps, error: '' })
      })
      .catch(function (err) {
        if (cancelled) return
        setRollback({ loading: false, steps: [], error: err && err.message ? err.message : String(err) })
      })
    return function () { cancelled = true }
  }, [phase])

  // Esc 关闭（复制中不响应）；挂载后把焦点放到卡片上，键盘用户可直接 Tab。
  useEffect(function () {
    if (typeof window === 'undefined') return undefined
    function onKeyDown(event) {
      if (event.key !== 'Escape') return
      if (phase === 'copy') return
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return function () { window.removeEventListener('keydown', onKeyDown) }
  }, [phase, onClose])

  useEffect(function () {
    if (cardRef.current && typeof cardRef.current.focus === 'function') cardRef.current.focus()
  }, [])

  const activeStep = stepIndex(phase)
  const planSafe = plan && typeof plan === 'object' ? plan : null

  /* ---------- 各阶段主体 ---------- */

  function previewFooter() {
    return h('div', { style: S.btnRow },
      actionButton('back', copy.migrate.cancel, close),
      actionButton('next', copy.migrate.confirm, function () { setPhase('confirm') }, 'primary'),
    )
  }

  function bodyPreview() {
    return h('div', { style: S.stack },
      h('div', { style: S.panel }, summaryRows(planSafe)),
      previewFooter(),
    )
  }

  function overwritePanel() {
    return h('div', { style: S.stack },
      h('p', { style: S.note }, copy.migrate.overwriteConfirm),
      h('div', { style: S.btnRow },
        actionButton('overwrite-cancel', copy.migrate.cancel, function () { setOverwriteArmed(false) }),
        actionButton('overwrite-go', copy.migrate.overwrite, function () { runCommit('overwrite') }, 'danger'),
      ),
    )
  }

  function confirmFooter() {
    // 覆盖二次确认期间，动作由 overwritePanel 提供（取消/覆盖），这里只留「返回预览」。
    if (overwriteArmed) {
      return h('div', { style: S.btnRow },
        actionButton('back', copy.migrate.preview, function () {
          setOverwriteArmed(false)
          setPhase('preview')
        }),
      )
    }
    const buttons = []
    buttons.push(actionButton('back', copy.migrate.preview, function () { setPhase('preview') }))
    if (!planSafe || !planSafe.targetExists) {
      buttons.push(actionButton('cancel', copy.migrate.cancel, close))
      buttons.push(actionButton('start', copy.migrate.start, function () { runCommit('merge') }, 'primary'))
    } else if (mode === 'cancel') {
      // 默认取消：三个选项里预选取消，主按钮就是关窗。
      buttons.push(actionButton('cancel', copy.migrate.cancel, close))
    } else if (mode === 'overwrite') {
      buttons.push(actionButton('start', copy.migrate.start, function () { setOverwriteArmed(true) }, 'primary'))
    } else {
      buttons.push(actionButton('cancel', copy.migrate.cancel, close))
      buttons.push(actionButton('start', copy.migrate.start, function () { runCommit('merge') }, 'primary'))
    }
    return h('div', { style: S.btnRow }, buttons)
  }

  function bodyConfirm() {
    const children = [
      h('p', { key: 'note', style: S.note }, copy.migrate.noChange || FALLBACK.noChange),
      h('div', { key: 'summary', style: S.panel }, summaryRows(planSafe)),
    ]
    if (planSafe && planSafe.targetExists && !overwriteArmed) {
      const choices = [
        ['merge', copy.migrate.merge],
        ['overwrite', copy.migrate.overwrite],
        ['cancel', copy.migrate.cancel],
      ]
      children.push(h('div', { key: 'choices', style: S.choices, role: 'radiogroup', 'aria-label': copy.migrate.targetExists },
        choices.map(function (pair) {
          const value = pair[0]
          const label = pair[1]
          return h('button', {
            key: 'mode-' + value,
            type: 'button',
            role: 'radio',
            'aria-checked': mode === value,
            style: mode === value ? { ...S.choice, ...S.choiceActive } : S.choice,
            onClick: function () { setMode(value); setOverwriteArmed(false) },
          }, label)
        }),
      ))
    }
    if (overwriteArmed) children.push(h('div', { key: 'overwrite', style: S.stack }, overwritePanel()))
    children.push(h('div', { key: 'footer', style: S.btnRow }, confirmFooter()))
    return h('div', { style: S.stack }, children)
  }

  function bodyCopy() {
    const totalText = planSafe && Number.isFinite(planSafe.toCopy)
      ? copy.migrate.toCopy + '：' + numberText(planSafe.toCopy)
      : ''
    return h('div', { style: S.center },
      h('p', { style: S.emptyTitle }, copy.migrate.copy + '…'),
      h('div', { style: S.progressTrack },
        h('div', { style: S.progressBar }),
      ),
      totalText ? h('p', { style: S.hint }, totalText) : null,
    )
  }

  function countText() {
    if (!result) return '—'
    const total = Number.isFinite(result.toCopy) && result.toCopy > 0 ? result.toCopy : result.count
    return String(result.count) + ' / ' + String(total)
  }

  /** 「重建索引」：真正触发 POST /index/rebuild（异步接受即算成功），再收尾。 */
  function startIndexing() {
    if (rebuilding) return
    if (!api || typeof api.indexRebuild !== 'function') { finish(); return }
    setRebuilding(true)
    api.indexRebuild().then(function () { finish() }).catch(function (err) {
      setRebuilding(false)
      const code = err && err.code ? String(err.code) : ''
      const message = err && err.message ? err.message : String(err)
      setError({ code, message, line: errorLine(code, message) })
      setPhase('failed')
    })
  }

  function bodyIndexing() {
    return h('div', { style: S.center },
      h('p', { style: S.emptyTitle }, copy.migrate.completed),
      h('p', { style: S.bigCount }, countText()),
      h('p', { style: S.hint }, copy.migrate.indexHint),
      h('div', { style: S.btnRow },
        actionButton('later', copy.migrate.done, function () { setPhase('done') }),
        // 合同 §8.2 无 copy.migrate.gotoMaintain；按钮文案借维护页「重建索引」，
        // 因此行为也必须是真重建（此前只关窗，用户会以为已开始）。
        actionButton('maintain', rebuilding ? copy.state.loading : copy.maintain.index.rebuild, startIndexing, 'primary'),
      ),
    )
  }

  function rollbackList() {
    if (rollback.loading) return h('p', { style: S.hint }, copy.state.loading)
    if (rollback.error) return h('p', { style: S.errorText }, copy.migrate.failed + '：' + rollback.error)
    if (rollback.steps.length === 0) return h('p', { style: S.hint }, '—')
    return h('ol', { style: S.stepList },
      rollback.steps.map(function (step, index) {
        return h('li', { key: 'rollback-' + index, style: S.stepListItem }, step)
      }),
    )
  }

  function bodyDone() {
    return h('div', { style: S.stack },
      h('p', { style: S.emptyTitle }, copy.migrate.completed),
      h('p', { style: S.bigCount }, countText()),
      h('div', { style: S.panel },
        detailRow('elapsed', copy.maintain.index.duration, formatSeconds(result ? result.elapsedMs : NaN), true),
        detailRow('sourcePath', copy.migrate.sourcePath, planSafe && planSafe.source ? String(planSafe.source) : '—', true),
      ),
      h('div', { style: S.rollbackBox },
        h('div', { style: S.rollbackHead },
          h('span', { style: S.rollbackTitle }, copy.migrate.rollback),
          h('span', null,
            h('button', {
              type: 'button',
              style: S.linkBtn,
              onClick: copyRollbackSteps,
              disabled: rollback.loading || rollback.steps.length === 0,
            }, copy.migrate.copyRollback),
            copied ? h('span', { style: { ...S.copied, marginLeft: '8px' }, role: 'status' }, copy.settings.about.copied) : null,
          ),
        ),
        rollbackList(),
      ),
      h('div', { style: S.btnRow },
        actionButton('finish', copy.migrate.done, finish, 'primary'),
      ),
    )
  }

  function bodyFailed() {
    const line = error && error.line ? error.line : errorLine(error && error.code, error && error.message)
    return h('div', { style: S.center },
      h('p', { style: S.emptyTitle }, copy.migrate.failed),
      h('p', { style: S.errorText }, line),
      error && error.code ? h('p', { style: S.monoLine }, String(error.code)) : null,
      h('div', { style: S.btnRow },
        actionButton('cancel', copy.migrate.cancel, close),
        actionButton('retry', copy.migrate.retry, retry, 'primary'),
      ),
    )
  }

  function bodyEmpty() {
    return h('div', { style: S.center },
      h('p', { style: S.emptyTitle }, copy.migrate.noSource),
      planSafe && planSafe.source ? h('p', { style: S.monoLine }, copy.migrate.sourcePath + '：' + String(planSafe.source)) : null,
      h('div', { style: S.btnRow },
        actionButton('empty-start', copy.migrate.startFromEmpty, close, 'primary'),
      ),
    )
  }

  function bodyInterrupted() {
    return h('div', { style: S.center },
      h('p', { style: S.emptyTitle }, copy.migrate.corrupt),
      migration && migration.status ? h('p', { style: S.monoLine }, String(migration.status)) : null,
      h('div', { style: S.btnRow },
        actionButton('later', copy.migrate.cancel, close),
        actionButton('restart', copy.migrate.retry, retry),
        // 续跑：交给后端 recoverInterrupted 清理残留后重跑，merge 不删目标既有数据。
        actionButton('resume', copy.migrate.resume, function () { runCommit('merge') }, 'primary'),
      ),
    )
  }

  function bodyDetect() {
    return h('div', { style: S.center },
      h('p', { style: S.loading }, copy.state.loading),
    )
  }

  let body = bodyDetect()
  if (phase === 'empty') body = bodyEmpty()
  else if (phase === 'preview') body = bodyPreview()
  else if (phase === 'confirm') body = bodyConfirm()
  else if (phase === 'copy') body = bodyCopy()
  else if (phase === 'indexing') body = bodyIndexing()
  else if (phase === 'done') body = bodyDone()
  else if (phase === 'failed') body = bodyFailed()
  else if (phase === 'interrupted') body = bodyInterrupted()

  const steps = STEP_KEYS.map(function (key, index) {
    let dotStyle = S.dot
    let labelStyle = S.stepLabel
    if (index === activeStep) {
      dotStyle = { ...S.dot, ...S.dotActive }
      labelStyle = { ...S.stepLabel, ...S.stepLabelActive }
    } else if (index < activeStep) {
      dotStyle = { ...S.dot, ...S.dotDone }
      labelStyle = { ...S.stepLabel, ...S.stepLabelDone }
    }
    return h('div', { key: 'step-' + key, role: 'listitem', style: S.stepItem },
      h('span', { style: dotStyle, 'aria-hidden': 'true' }),
      h('span', { style: labelStyle }, stepLabel(key)),
    )
  })

  return h('div', {
    style: S.overlay,
    onClick: function (event) {
      if (event.target === event.currentTarget) close()
    },
  },
    h('div', {
      ref: cardRef,
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': copy.migrate.title,
      tabIndex: -1,
      style: S.card,
      onClick: function (event) { event.stopPropagation() },
    },
      h('div', { style: S.head },
        h('div', { style: S.titleWrap },
          h('span', { style: S.title }, copy.migrate.title),
          h('span', { style: S.phaseTag }, stepLabel(STEP_KEYS[activeStep])),
        ),
        h('button', {
          type: 'button',
          onClick: close,
          disabled: phase === 'copy',
          'aria-label': copy.migrate.cancel,
          style: phase === 'copy' ? { ...S.closeBtn, ...S.closeBtnDisabled } : S.closeBtn,
        }, '×'),
      ),
      h('div', { style: S.stepper, role: 'list' }, steps),
      h('div', { style: S.body }, body),
    ),
  )
}

exports.MigrateView = MigrateView;
return module.exports; };
(function () {
// client/src/index.js — DSH 客户端入口（M4 槽位注入，Lead 独占）
//
// 这是 client bundle 的入口：build-client.mjs 会把它连同依赖打成单文件 lib/client.js，
// 并包进 window.__ModuleLoader__.load({ id, factory })。宿主加载后调用本模块的 apply(ctx)。
//
// 槽位（M4 文档 §4.2）：优先 conversation.session.header.actions（头部按钮区），
// 老宿主没有该槽时回退 conversation.session.header.views.actions（「更多视图」菜单）。
//
// 浮层用 ReactDOM.createPortal 挂到 document.body（槽位说明要求 overlay 必须 portal）。

const { createElement, useState, Fragment } = __req("react");
const { createPortal } = __req("react-dom");
const { App } = __req("shell.js");
const { copy } = __req("copy.js");
const { tokens } = __req("tokens.js");

const SLOT = 'conversation.session.header.actions'
const FALLBACK = 'conversation.session.header.views.actions'
const ENTRY_ID = 'memory-nebula'
const ORDER = 50

/** 头部入口按钮样式：深色星忆配色，带默认值兜底（宿主可能没加载主题）。 */
const ENTRY_STYLE = {
  padding: '7px 12px',
  borderRadius: tokens.radiusSm,
  border: '1px solid var(--mn-line-bright, #27405A)',
  background: 'var(--mn-panel, #0A111D)',
  color: 'var(--mn-text, #E6F1FF)',
  font: 'inherit',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  flexShrink: 0,
}

/**
 * 槽位注册的组件：渲染头部按钮 + 打开时的全屏浮层（portal 到 body）。
 * 按钮与浮层同属一个组件，关闭后焦点由 App 归还到按钮。
 */
function NebulaEntry() {
  const [open, setOpen] = useState(false)
  const buttonRef = { current: null }

  const openOverlay = () => setOpen(true)
  const closeOverlay = () => setOpen(false)

  return createElement(
    Fragment,
    null,
    createElement(
      'button',
      {
        type: 'button',
        ref: el => { buttonRef.current = el },
        onClick: openOverlay,
        title: copy.brand,
        'aria-haspopup': 'dialog',
        'data-memory-nebula-entry': 'open',
        style: ENTRY_STYLE,
      },
      copy.entry,
    ),
    open
      ? createPortal(
        createElement(App, { onClose: closeOverlay, triggerRef: buttonRef }),
        document.body,
      )
      : null,
  )
}

/**
 * 注册到头部槽位。只注册第一个可用的槽（优先 header.actions）。
 * @param ctx 宿主 Cordis 上下文（声明了 inject: ['slots']，故 ctx.slots 可用）。
 */
function apply(ctx) {
  try {
    if (!ctx || !ctx.slots || typeof ctx.slots.inject !== 'function') {
      console.warn('[memory-nebula] 宿主没有 slots 服务，跳过星忆入口（记忆工具不受影响）')
      return
    }
    const target = (typeof ctx.slots.has === 'function' && !ctx.slots.has(SLOT)) ? FALLBACK : SLOT
    ctx.slots.inject(target, () => {
      let disposable = null
      try {
        disposable = ctx.slots.register(
          {
            name: target,
            id: ENTRY_ID,
            order: ORDER,
            label: () => copy.entry,
          },
          NebulaEntry,
        )
      } catch (error) {
        console.warn('[memory-nebula] 注册到 ' + target + ' 失败：', error)
      }
      return disposable
    })
  } catch (error) {
    console.error('[memory-nebula] 槽位注册失败：', error)
  }
}

/** 声明依赖 slots 服务（宿主据此注入 ctx.slots）。 */
const inject = ['slots']

exports.inject = inject; exports.apply = apply;
})();

return module.exports; } });
