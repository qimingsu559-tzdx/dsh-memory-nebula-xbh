// lib/tools-map.js — memory_map 工具（M8 工具补齐 §3）
//
// 合同：docs/interfaces/M8-工具合同.md §3（冻结）
// - 参数：out / pageTitle / open / mood / kind。
// - 数据来源：<dataDir>/memories.json + 注入的 indexStatus（getStatus/getIndex），
//   与 routes.js 的 mapSource 同口径；构图复用 lib/map3d.js 的 MapLayout，
//   导出复用 lib/export-map.js 的 buildExportHtml（同一套 Canvas 渲染器与 CSP），
//   写盘复用 lib/store.js 的 backupFile + writeTextAtomic。
// - HTML 是文本，必须走 writeTextAtomic（writeAtomic 的文本底座，同一套 tmp+fsync+rename
//   管线）；writeAtomic 会 JSON.stringify，会把 HTML 转义坏，不能用。
// - out 默认 <dataDir>/starmap.html；相对路径按 dataDir 解析；目录/空串直接报错。
// - open=true 不实际拉起浏览器（宿主没有统一 API），只在返回文案里提示手动打开。
// - mood：按 emotion 标记过滤（口径与 lib/search.js 的 matchesMood 一致，键 all/major/pos/neg/
//   identity/promise/farewell/daily）；daily = 没有任何情绪标记。
//
// 工厂返回 tool[]（合同 §0 约定），由 Lead 在 lib/tools.js 汇总注册。

import path from 'node:path'
import { stat } from 'node:fs/promises'
import { filePaths } from './paths.js'
import { backupFile, readJson, writeTextAtomic } from './store.js'
import { buildExportHtml } from './export-map.js'
import { MapLayout } from './map3d.js'
import { importanceOf, matchesMood, retentionOf, titleOf } from './search.js'

/** 与 POST /export-map 一致的体积上限（8 MB）。 */
const MAX_HTML_BYTES = 8 * 1024 * 1024
/** 默认输出文件名（合同 §3：<dataDir>/starmap.html）。 */
const DEFAULT_OUT_NAME = 'starmap.html'
/** 节点摘要长度，与 routes.js 的 handleExportMap 口径一致（Unicode 码点 120 字）。 */
const SUMMARY_LIMIT = 120
/** export-map.js 写死的标题，pageTitle 用字符串替换覆盖。 */
const DEFAULT_TITLE = '星忆 · 星图（离线导出）'

const textOutput = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: value }],
}

/** HTML 文本转义（pageTitle 内联到 <title> 时防止注入标签）。 */
function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * 解析并校验 out：缺省 <dataDir>/starmap.html；相对路径相对 dataDir；目录与空串报错。
 * @returns {Promise<string>} 绝对路径
 */
async function resolveOutPath(dataDir, out) {
  if (out === undefined || out === null) return path.join(dataDir, DEFAULT_OUT_NAME)
  if (typeof out !== 'string') throw new Error('out 必须是文件路径字符串。')
  const raw = out.trim()
  if (!raw) {
    throw new Error('out 不能为空字符串；省略该参数时默认写到 <数据目录>/starmap.html。')
  }
  // 以分隔符结尾的一律当目录（即使还不存在），避免把 HTML 写成同名目录下的怪路径。
  if (/[\\/]+$/.test(raw)) throw new Error(`out 必须是文件路径，不能是目录：${out}`)
  const target = path.resolve(dataDir, raw)
  let info
  try {
    info = await stat(target)
  } catch (error) {
    if (error?.code === 'ENOENT') info = undefined
    else throw error
  }
  if (info?.isDirectory()) throw new Error(`out 指向的是目录，不能写文件：${target}`)
  return target
}

/** kind 参数：省略/空串= 不过滤；非字符串报错。 */
function normalizeKind(value) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new Error('kind 必须是字符串（如 知识 / 印象 / 事件 / 日记 / 对话）。')
  return value.trim()
}

/** mood 参数：只做格式校验，当前版本不参与过滤（见文件头说明）。 */
function normalizeMood(value) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') {
    throw new Error('mood 必须是字符串：all / major / pos / neg / identity / promise / farewell / daily。')
  }
  return value.trim()
}

/** pageTitle 参数：省略/空串= 用默认标题；非字符串报错。 */
function normalizePageTitle(value) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new Error('pageTitle 必须是字符串。')
  return value.trim()
}

/** 用 pageTitle 覆盖 buildExportHtml 的默认 <title>；其他文案不动。 */
function applyPageTitle(html, pageTitle) {
  if (!pageTitle) return html
  const from = `<title>${DEFAULT_TITLE}</title>`
  if (!html.includes(from)) return html
  return html.replace(from, `<title>${escapeHtml(pageTitle)}</title>`)
}

/** 主库读取：与 routes.js 的 mapSource 一致，只认顶层数组。 */
async function readMemoryList(dataDir) {
  const stored = await readJson(filePaths(dataDir).memories)
  if (!Array.isArray(stored)) return []
  return stored.filter((memory) => memory && typeof memory.id === 'string')
}

/** 节点投影：字段与 routes.js 的 handleExportMap 逐项一致（含 120 字摘要）。 */
function buildNodes(list, layout, now) {
  return list
    .map((memory) => {
      const position = layout?.positions?.[memory.id]
      if (!position) return null
      const chars = Array.from(String(memory.text ?? ''))
      return {
        id: memory.id,
        title: titleOf(memory),
        kind: memory.kind,
        retention: retentionOf(memory, now),
        importance: importanceOf(memory),
        ts: memory.ts,
        cluster: layout.nodeCluster?.[memory.id] ?? 0,
        position,
        summary: chars.slice(0, SUMMARY_LIMIT).join('') + (chars.length > SUMMARY_LIMIT ? '…' : ''),
      }
    })
    .filter(Boolean)
}

/**
 * 创建 memory_map 工具（返回 tool[]，合同 §0）。
 * @param {(def:object)=>object} defineTool 宿主注入的工具定义包装（测试可直接传 x=>x）
 * @param {object} opts
 * @param {string} opts.dataDir 数据目录（必填）
 * @param {object} [opts.indexStatus] IndexStatus 兼容对象（getStatus/getIndex）
 * @param {()=>number} [opts.now]
 * @param {object} [opts.logger]
 * @param {()=>Promise<void>} [opts.afterWrite] 写成功后调用（错误吞掉，合同 §0）
 */
export function createMapTool(defineTool, opts = {}) {
  if (typeof opts.dataDir !== 'string' || !opts.dataDir) {
    throw new TypeError('createMapTool: dataDir 必填')
  }
  const def = typeof defineTool === 'function' ? defineTool : (options) => options
  const dataDir = opts.dataDir
  const logger = opts.logger ?? {}
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now()
  const afterWrite = typeof opts.afterWrite === 'function' ? opts.afterWrite : null
  const indexStatus = opts.indexStatus ?? null

  // 每个工厂对应一个 dataDir：复用同一份 MapLayout（内存 + 磁盘缓存）。
  let mapLayout = null
  function getMapLayout() {
    if (!mapLayout) mapLayout = new MapLayout({ dataDir, logger })
    return mapLayout
  }

  async function execute(args = {}) {
    // 1) 先校验参数：非法 out 在任何磁盘写入之前报错。
    const target = await resolveOutPath(dataDir, args.out)
    const kind = normalizeKind(args.kind)
    const mood = normalizeMood(args.mood)
    const pageTitle = normalizePageTitle(args.pageTitle)

    // 2) 索引就绪判定与 POST /export-map 一致：无 index / 无记忆 / phase≠ready → 拒绝导出。
    const memories = await readMemoryList(dataDir)
    const index = indexStatus?.getIndex?.() ?? null
    const phase = indexStatus?.getStatus?.()?.phase
    if (!index || memories.length === 0 || phase !== 'ready') {
      throw new Error('索引未就绪，无法导出星图：请先完成向量索引（memory_index action=rebuild）后重试。')
    }

    // 3) 先按 item.kind / mood 过滤，再交给 MapLayout 构图（合同 §3「先过滤再导出」）。
    let filtered = kind ? memories.filter((memory) => String(memory.kind ?? '') === kind) : memories
    const moodKey = mood ? mood.toLowerCase() : ''
    if (moodKey && moodKey !== 'all') {
      filtered = filtered.filter((memory) => matchesMood(memory, moodKey))
    }

    // 4) 构图：复用 MapLayout（PCA + k-means + kNN 边），与 GET /map 同一条路径。
    const layout = await getMapLayout().getOrBuild({ memories: filtered, index, opts: {} })
    const at = now()
    const nodes = buildNodes(filtered, layout, at)
    const html = applyPageTitle(buildExportHtml({
      nodes,
      clusters: layout?.clusters ?? [],
      edges: layout?.edges ?? [],
      layoutVersion: layout?.layoutVersion ?? '',
      count: nodes.length,
      radius: layout?.radius ?? 1,
    }), pageTitle)

    const bytes = Buffer.byteLength(html, 'utf8')
    if (bytes > MAX_HTML_BYTES) {
      throw new Error('导出内容超过 8 MB 上限，已取消（可先按 kind 过滤再导出）。')
    }

    // 5) 写盘：先备份旧文件，再原子写；失败时 writeTextAtomic 会清掉临时文件。
    try {
      await backupFile(target)
      await writeTextAtomic(target, html)
    } catch (error) {
      throw new Error(`星图写出失败（${target}）：${error?.message ?? error}`)
    }

    // 6) afterWrite 由 Lead 注入（缓存失效等）；失败不影响导出结果（合同 §0）。
    if (afterWrite) {
      try { await afterWrite() } catch { /* 忽略 */ }
    }

    const kb = (bytes / 1024).toFixed(1)
    const lines = [`已生成 ${target}（${kb} KB，${nodes.length} 个节点）`]
    if (moodKey && moodKey !== 'all') {
      lines.push(`注：已按情绪「${moodKey}」过滤，导出 ${nodes.length} 条。`)
    }
    if (args.open === true) {
      lines.push('注：当前环境不会自动打开浏览器，请手动打开这个文件。')
    }
    return lines.join('\n')
  }

  return [
    def({
      name: 'memory_map',
      description: '把本地记忆导出成可离线打开的 3D 星图 HTML（单文件，无外部依赖）。'
        + '可按分类（kind）或情绪（mood：all/major/pos/neg/identity/promise/farewell/daily）只看一部分。',
      parameters: {
        out: { type: 'string', description: '输出 HTML 路径；省略默认 <数据目录>/starmap.html，相对路径相对数据目录' },
        pageTitle: { type: 'string', description: '页面标题，默认「星忆 · 星图（离线导出）」' },
        open: { type: 'boolean', description: '兼容旧参数：true 时不会真打开浏览器，只在结果里提示手动打开' },
        mood: { type: 'string', description: '只看某个情绪：all / major(重情绪) / pos(正向) / neg(负向) / identity(身份) / promise(承诺) / farewell(离别) / daily(日常无情绪)' },
        kind: { type: 'string', description: '只看某一分类，如 知识 / 印象 / 事件 / 日记 / 对话' },
      },
      output: textOutput,
      async execute(toolArgs) { return execute(toolArgs ?? {}) },
    }),
  ]
}
