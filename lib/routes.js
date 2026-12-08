// lib/routes.js — HTTP API（M1 只读 + M2 索引/模型 + M3 检索 + M4 写操作与总览）
//
// M1 只读端点：
//   GET /memory-nebula/api/health
//   GET /memory-nebula/api/list
//   GET /memory-nebula/api/item/:id
// M2 索引端点（docs/interfaces/M2-接口合同.md §9）：
//   GET  /index/status；POST /index/rebuild | /index/repair | /index/cancel | /model/download
// M3 检索端点：
//   POST /search、POST /related
// M4 写操作与总览端点（docs/interfaces/M4-接口合同.md §2）：
//   GET  /overview
//   PUT  /item/:id；DELETE /item/:id；POST /trash/:id/restore；POST /archive；POST /review
// M5a 去重端点（docs/stages/M5a-检索台与证据面板.md §4.3）：
//   GET  /dedupe/preview（只读，不写库）；POST /dedupe/merge（备份后合并，每次一组）
// 统一返回 { ok, data } 或 { ok:false, error }；仅本机 Host。

import path from 'node:path'
import { filePaths, resolveDataDir, resolveSourceDir, modelDir } from './paths.js'
import * as store from './store.js'
import { readMigrationStatus, planMigration, runMigration, MigrationError } from './migrate.js'
import { SearchService, retentionOf, titleOf, importanceOf, matchesMood } from './search.js'
import { lcsRatio, mergeMemories } from './dedupe.js'
import { pairKey, readDismissed, filterDismissed, addDismissed } from './dedupe-dismissed.js'
import { mergeConfig, DEFAULT_CONFIG } from './config.js'
import { writeConfig, ConfigWriteError, publicConfig } from './config-write.js'
import { runHealthCheck, runHealthFix } from './health.js'
import { MIRRORS, MODEL_FILES } from './embed/model.js'
import { openPath } from './open-path.js'
import { connectionDegreeFor } from './connections.js'

const PREFIX = '/memory-nebula/api'
const VERSION = '0.2.0'
const ALLOWED_SORTS = ['ts', 'createdAt', 'heat', 'recent', 'oldest', 'fading', 'linked']
const MIRROR_IDS = new Set(['auto', ...MIRRORS.map(m => m.id)])

/** 允许 POST 的端点白名单（含 M2/M3/M4 静态路径；/trash/:id/restore 为动态路径，单独处理）。 */
const POST_ROUTES = new Set([
  '/index/rebuild', '/index/repair', '/index/cancel', '/model/download',
  '/model/mirror', '/model/open-dir',
  '/search', '/related', '/archive', '/review', '/dedupe/merge', '/dedupe/dismiss', '/export-map',
  '/migrate/preview', '/migrate/commit', '/migrate/rollback-guide',
  '/import/preview', '/import/commit',
  '/backup/create', '/backup/restore',
  '/health/fix',
])

/** dataDir → IndexStatus 服务单例（懒加载；index-status.js 未就绪时端点回 503，不影响 M1 路由）。 */
const indexServices = new Map()

/** 测试钩子：注入 IndexStatus 工厂（集成测试用 fake，避免触发真实模型下载）。生产代码不得使用。 */
let indexStatusFactory = null
export function _setIndexStatusFactoryForTest(factory) {
  indexStatusFactory = factory ?? null
}

/** 测试钩子：注入「打开目录」实现，避免集成测试真的拉起 Explorer。生产代码不得使用。 */
let openPathImpl = openPath
export function _setOpenPathForTest(fn) {
  openPathImpl = fn ?? openPath
}

/** dataDir → SearchService 服务单例。 */
const searchServices = new Map()

/** dataDir → ItemService 服务单例（M4 写操作；懒加载，未就绪时只影响写端点）。 */
const itemServices = new Map()

/** dataDir → MapLayout 服务单例（M5b；懒加载）。 */
const mapLayouts = new Map()

/** 关闭并清空全部服务（host dispose / 测试收尾用；幂等）。 */
export async function shutdownIndexStatuses() {
  searchServices.clear()
  itemServices.clear()
  mapLayouts.clear()
  const pending = [...indexServices.values()]
  indexServices.clear()
  for (const promise of pending) {
    try {
      const service = await promise
      await service.shutdown()
    } catch {
      // 服务创建失败或已关闭：忽略
    }
  }
}

/**
 * 获取（或创建）某数据目录的 IndexStatus 服务。
 * 懒 dynamic import：M2 模块未合并时抛错，由端点转 503，M1 路由不受影响。
 */
export async function getIndexStatusService(dataDir, ctx) {
  let service = indexServices.get(dataDir)
  if (!service) {
    service = (async () => {
      const [{ readJson }, { filePaths }, { mergeConfig, DEFAULT_CONFIG }] = await Promise.all([
        import('./store.js'),
        import('./paths.js'),
        import('./config.js'),
      ])
      const stored = await readJson(filePaths(dataDir).config).catch(() => undefined)
      const config = mergeConfig(DEFAULT_CONFIG, stored ?? {})
      const logger = ctx?.logger
        ? {
          info: (...args) => ctx.logger.info?.(...args),
          warn: (...args) => ctx.logger.warn?.(...args),
          error: (...args) => ctx.logger.error?.(...args),
        }
        : undefined
      const status = indexStatusFactory
        ? await indexStatusFactory({ dataDir, config, logger, autoStart: false })
        : new (await import('./index-status.js')).IndexStatus({ dataDir, config, logger, autoStart: false })
      await status.reconcileAndSync?.()
      return status
    })()
    service.catch(() => indexServices.delete(dataDir))
    indexServices.set(dataDir, service)
  }
  return service
}

function sendJson(res, status, value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.byteLength),
    'cache-control': 'no-store',
  })
  res.end(body)
}

/** 获取（或创建）某数据目录的 SearchService（M3）。 */
export async function getSearchService(dataDir, ctx) {
  let service = searchServices.get(dataDir)
  if (!service) {
    service = (async () => {
      const indexStatus = await getIndexStatusService(dataDir, ctx)
      const [{ readJson }, { filePaths }, { mergeConfig, DEFAULT_CONFIG }] = await Promise.all([
        import('./store.js'),
        import('./paths.js'),
        import('./config.js'),
      ])
      const stored = await readJson(filePaths(dataDir).config).catch(() => undefined)
      const config = mergeConfig(DEFAULT_CONFIG, stored ?? {})
      const logger = ctx?.logger
        ? {
          info: (...args) => ctx.logger.info?.(...args),
          warn: (...args) => ctx.logger.warn?.(...args),
          error: (...args) => ctx.logger.error?.(...args),
        }
        : undefined
      return new SearchService({ dataDir, indexStatus, config, logger })
    })()
    service.catch(() => searchServices.delete(dataDir))
    searchServices.set(dataDir, service)
  }
  return service
}

/** 获取（或创建）某数据目录的 ItemService（M4 写操作）。 */
export async function getItemService(dataDir, ctx) {
  let service = itemServices.get(dataDir)
  if (!service) {
    service = (async () => {
      const { ItemService } = await import('./item-service.js')
      const logger = ctx?.logger
        ? {
          info: (...args) => ctx.logger.info?.(...args),
          warn: (...args) => ctx.logger.warn?.(...args),
          error: (...args) => ctx.logger.error?.(...args),
        }
        : undefined
      return new ItemService({ dataDir, logger })
    })()
    service.catch(() => itemServices.delete(dataDir))
    itemServices.set(dataDir, service)
  }
  return service
}

/** 获取（或创建）某数据目录的 MapLayout（M5b；懒 dynamic import）。 */
export async function getMapLayout(dataDir, ctx) {
  let service = mapLayouts.get(dataDir)
  if (!service) {
    service = (async () => {
      const { MapLayout } = await import('./map3d.js')
      const logger = ctx?.logger
        ? {
          info: (...args) => ctx.logger.info?.(...args),
          warn: (...args) => ctx.logger.warn?.(...args),
          error: (...args) => ctx.logger.error?.(...args),
        }
        : undefined
      return new MapLayout({ dataDir, logger })
    })()
    service.catch(() => mapLayouts.delete(dataDir))
    mapLayouts.set(dataDir, service)
  }
  return service
}

/** 仅允许本机 Host 访问（空 Host / 非本机一律拒绝；IPv6 按 [..] 取主机名）。 */
function isLocalHost(req) {
  const raw = String(req.headers?.host ?? '')
  if (!raw) return false
  let hostname
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']')
    hostname = (end > 0 ? raw.slice(1, end) : raw).toLowerCase()
  } else {
    hostname = raw.split(':')[0].toLowerCase()
  }
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
}

/** 跨源防护：无 Origin（原生客户端/同源）放行；有 Origin 时其 host 必须是本机。 */
function isLocalOrigin(req) {
  const origin = String(req.headers?.origin ?? '')
  if (!origin) return true
  try {
    const hostname = new URL(origin).hostname.replace(/^\[|\]$/g, '').toLowerCase()
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
  } catch {
    return false
  }
}

function parseRequest(req) {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const rest = url.pathname.startsWith(PREFIX)
    ? url.pathname.slice(PREFIX.length).replace(/\/+$/, '') || '/'
    : undefined
  return { rest, url }
}

/** 列表排序（M1 数值降序 + M4 recent/oldest/fading/linked）。 */
function sortItems(items, sort, now) {
  const sorted = [...items]
  if (sort === 'recent') {
    sorted.sort((a, b) => (b?.ts ?? 0) - (a?.ts ?? 0))
  } else if (sort === 'oldest') {
    sorted.sort((a, b) => (a?.ts ?? 0) - (b?.ts ?? 0))
  } else if (sort === 'fading') {
    sorted.sort((a, b) => retentionOf(a ?? {}, now) - retentionOf(b ?? {}, now))
  } else if (sort === 'linked') {
    sorted.sort((a, b) => (b?.connections ?? 0) - (a?.connections ?? 0))
  } else {
    sorted.sort((a, b) => {
      const av = a?.[sort]
      const bv = b?.[sort]
      if (typeof av === 'number' && typeof bv === 'number') return bv - av
      return String(bv ?? '').localeCompare(String(av ?? ''))
    })
  }
  return sorted
}

/** 列表（纯逻辑，可单测）。 */
export async function listMemories(dir, opts = {}) {
  const tp = filePaths(dir)
  const { q, kind, mood, sort = 'ts', limit = 50, offset = 0, archived = false, pinned, fading } = opts
  const now = Date.now()

  let items
  if (archived) {
    const archive = await store.readJson(tp.archive)
    items = Array.isArray(archive) ? archive : []
  } else {
    items = (await store.readJson(tp.memories)) ?? []
    if (!Array.isArray(items)) items = []
  }

  if (kind) items = items.filter(memory => memory?.kind === kind)
  if (pinned) items = items.filter(memory => memory?.pinned === true)
  if (fading) items = items.filter(memory => retentionOf(memory ?? {}, now) < 0.3)
  if (mood) items = items.filter(memory => matchesMood(memory, mood))
  if (q) {
    const needle = String(q).toLowerCase()
    items = items.filter(memory => typeof memory?.text === 'string' && memory.text.toLowerCase().includes(needle))
  }

  const sorted = sortItems(items, sort, now)
  const total = sorted.length
  const page = sorted.slice(offset, offset + limit)
    .map(m => ({ ...m, retention: retentionOf(m ?? {}, now) }))
  return { items: page, total, limit, offset }
}

/** 读取单条（先主库后归档，纯逻辑，可单测）。 */
export async function getMemory(dir, id) {
  const tp = filePaths(dir)
  for (const file of [tp.memories, tp.archive]) {
    const list = await store.readJson(file)
    if (Array.isArray(list)) {
      const hit = list.find(memory => memory?.id === id)
      if (hit) return hit
    }
  }
  return undefined
}

/**
 * 单条记忆的连接数：与主库里其他记忆余弦 ≥ CONNECTION_MIN_COS 的条数。
 * 与星图连边同一口径（lib/connections.js）；索引未就绪时返回 0。
 */
async function connectionsOfMemory(dir, ctx, id) {
  try {
    const service = await getIndexStatusService(dir, ctx)
    const index = service?.getIndex?.()
    if (!index) return 0
    const memories = await store.readJson(filePaths(dir).memories)
    const list = Array.isArray(memories) ? memories : []
    const entries = []
    for (const memory of list) {
      if (!memory || typeof memory.id !== 'string') continue
      const vector = index.getVector(memory.id)
      if (vector && vector.length) entries.push({ id: memory.id, vector })
    }
    return connectionDegreeFor(id, entries)
  } catch {
    return 0
  }
}

// ---------- M5a：语义去重（docs/stages/M5a-检索台与证据面板.md §4.3） ----------

/** 余弦相似度（向量缺失、长度不齐或零向量返回 0）。 */
function cosineOf(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  if (!na || !nb) return 0
  return dot / Math.sqrt(na * nb)
}

/** 预览侧的条目摘要（标题 / 分类 / 120 字预览）。 */
function pairSummary(memory) {
  const chars = Array.from(String(memory?.text ?? ''))
  return {
    id: memory?.id,
    title: titleOf(memory ?? {}),
    kind: memory?.kind,
    ts: memory?.ts,
    preview: chars.slice(0, 120).join('') + (chars.length > 120 ? '…' : ''),
  }
}

/**
 * 纯逻辑：主库条目 + 向量表 → 余弦 ≥ threshold 的候选对（按相似度降序，默认前 100 对）。
 * @param {object[]} memories 主库条目（含 id/text）
 * @param {Map<string, Array<number>>} vectors id → 向量
 * @param {number} threshold
 * @param {{ limit?: number, lcs?: (a: string, b: string) => number }} [opts]
 * @returns {{ ids: string[], cosine: number, lcs: number, a: object, b: object }[]}
 */
export function dedupePairs(memories, vectors, threshold, opts = {}) {
  const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : 100
  const lcsOf = typeof opts.lcs === 'function' ? opts.lcs : lcsRatio
  const items = (memories ?? []).filter(m => m && typeof m.id === 'string' && vectors.has(m.id))
  const pairs = []
  for (let i = 0; i < items.length; i += 1) {
    const va = vectors.get(items[i].id)
    for (let j = i + 1; j < items.length; j += 1) {
      const cosine = cosineOf(va, vectors.get(items[j].id))
      if (cosine >= threshold) {
        pairs.push({
          ids: [items[i].id, items[j].id],
          cosine,
          lcs: lcsOf(items[i].text ?? '', items[j].text ?? ''),
          a: pairSummary(items[i]),
          b: pairSummary(items[j]),
        })
      }
    }
  }
  pairs.sort((x, y) => y.cosine - x.cosine)
  return pairs.slice(0, limit)
}

/**
 * 纯逻辑：把一组（恰好两个）id 合并成新主库列表。
 * 保留第一个 id（dedupe.mergeMemories：正文取较长者、boosts 相加、时间取更早）。
 * @param {object[]} memories 主库
 * @param {string[]} ids [保留id, 删除id]
 * @returns {{ list: object[], kept: object, removed: object } | { error: 'invalid' | 'not-found' }}
 */
export function applyMerge(memories, ids) {
  if (!Array.isArray(ids) || ids.length !== 2 || ids.some(id => typeof id !== 'string' || !id)) {
    return { error: 'invalid' }
  }
  const [keepId, dropId] = ids
  if (keepId === dropId) return { error: 'invalid' }
  const list = Array.isArray(memories) ? memories : []
  const keep = list.find(m => m?.id === keepId)
  const drop = list.find(m => m?.id === dropId)
  if (!keep || !drop) return { error: 'not-found' }
  const merged = mergeMemories(keep, drop)
  return {
    list: list.map(m => (m?.id === keepId ? merged : m)).filter(m => m?.id !== dropId),
    kept: merged,
    removed: drop,
  }
}

/** GET /dedupe/preview：候选对只读计算，不写库（M5a-A5）。 */
async function handleDedupePreview(ctx, req, res, url, dir) {
  const raw = Number(url.searchParams.get('threshold') ?? '0.92')
  const threshold = Number.isFinite(raw) ? Math.min(0.99, Math.max(0.5, raw)) : 0.92
  let search
  try { search = await getSearchService(dir, ctx) } catch (error) {
    sendJson(res, 503, { ok: false, error: `索引服务不可用：${error?.message ?? error}` })
    return
  }
  try {
    const memories = (await store.readJson(filePaths(dir).memories)) ?? []
    const status = search.indexStatus?.getStatus?.()
    const index = search.indexStatus?.getIndex?.()
    const degraded = !index
      || !Array.isArray(memories)
      || !memories.length
      || ['degraded', 'error', 'not-started'].includes(status?.phase)
    let pairs = []
    if (!degraded && typeof index.getVector === 'function') {
      const vectors = new Map()
      for (const m of memories) {
        if (m?.id) {
          const v = index.getVector(m.id)
          if (v) vectors.set(m.id, v)
        }
      }
      pairs = dedupePairs(memories, vectors, threshold)
      // 已跳过的候选对不再出现（键是 id 对，和顺序无关）。
      const dismissed = await readDismissed(dir)
      pairs = filterDismissed(pairs, dismissed)
    }
    sendJson(res, 200, { ok: true, data: { pairs, threshold, count: pairs.length, degraded: Boolean(degraded) } })
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
  }
}

/** POST /dedupe/merge：备份 → 原子写；写失败不改原数据（M5a-A5/A6）。 */
async function handleDedupeMerge(ctx, req, res, dir) {
  const body = await readJsonBody(req)
  if (body === null) { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON。' }); return }
  const tp = filePaths(dir)
  let result
  try {
    result = applyMerge(await store.readJson(tp.memories), body.ids)
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
    return
  }
  if (result.error === 'invalid') {
    sendJson(res, 400, { ok: false, error: 'ids 需为两个不同的记忆 id（每次合并一组）。' })
    return
  }
  if (result.error === 'not-found') {
    sendJson(res, 404, { ok: false, error: 'not-found' })
    return
  }
  let backup
  try {
    backup = await store.backupFile(tp.memories)
    await store.writeAtomic(tp.memories, result.list)
  } catch (error) {
    sendJson(res, 500, { ok: false, error: `合并失败，原数据未改动：${error?.message ?? error}` })
    return
  }
  try { (await getSearchService(dir, ctx)).invalidateCache() } catch { /* 检索缓存失效失败不影响合并结果 */ }
  sendJson(res, 200, { ok: true, data: { keptId: result.kept.id, removedIds: [result.removed.id], removedCount: 1, backup } })
}

/** POST /dedupe/dismiss：记住「跳过」的候选对，之后预览不再返回它。 */
async function handleDedupeDismiss(ctx, req, res, dir) {
  const body = await readJsonBody(req)
  if (body === null) { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON。' }); return }
  const ids = body && Array.isArray(body.ids) ? body.ids : []
  if (ids.length !== 2 || typeof ids[0] !== 'string' || typeof ids[1] !== 'string' || !pairKey(ids[0], ids[1])) {
    sendJson(res, 400, { ok: false, error: 'ids 需为两个不同的记忆 id。' })
    return
  }
  try {
    const key = await addDismissed(dir, ids[0], ids[1])
    sendJson(res, 200, { ok: true, data: { key } })
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
  }
}

// ---------- M5b：3D 星图与导出（docs/stages/M5b-3D星图与导出.md §4.8） ----------

/** 读取主库 + 索引就绪状态，供 map/clusters/export 复用。 */
async function mapSource(dir, ctx) {
  const search = await getSearchService(dir, ctx)
  const memories = (await store.readJson(filePaths(dir).memories)) ?? []
  const list = Array.isArray(memories) ? memories : []
  const index = search.indexStatus?.getIndex?.()
  const phase = search.indexStatus?.getStatus?.()?.phase
  const degraded = !index || !list.length || !['ready'].includes(phase)
  const stored = await store.readJson(filePaths(dir).config).catch(() => undefined)
  const config = mergeConfig(DEFAULT_CONFIG, stored ?? {}).ui?.map ?? DEFAULT_CONFIG.ui.map
  return { search, list, index, degraded, config }
}

/** GET /clusters：星区、标签、数量、代表记忆（M5b §4.8）。 */
async function handleClusters(ctx, req, res, dir) {
  let src
  try { src = await mapSource(dir, ctx) } catch (error) {
    sendJson(res, 503, { ok: false, error: `索引服务不可用：${error?.message ?? error}` }); return
  }
  if (src.degraded) {
    sendJson(res, 200, { ok: true, data: { clusters: [], degraded: true } })
    return
  }
  try {
    const layout = await (await getMapLayout(dir, ctx)).getOrBuild({ memories: src.list, index: src.index, opts: {} })
    const now = Date.now()
    const clusters = (layout.clusters ?? []).map((c) => {
      const rep = src.list.find((m) => m?.id === c.representativeId)
      if (!rep) return null
      return {
        id: c.id, label: c.label, words: c.words ?? [], count: c.count,
        representative: { id: rep.id, title: titleOf(rep), kind: rep.kind, retention: retentionOf(rep, now) },
      }
    }).filter(Boolean)
    sendJson(res, 200, { ok: true, data: { clusters } })
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
  }
}

/** GET /map：节点、边、星区、3D 位置、layoutVersion（M5b §4.8）。 */
async function handleMap(ctx, req, res, dir) {
  let src
  try { src = await mapSource(dir, ctx) } catch (error) {
    sendJson(res, 503, { ok: false, error: `索引服务不可用：${error?.message ?? error}` }); return
  }
  if (src.degraded) {
    sendJson(res, 200, { ok: true, data: { layoutVersion: '', model: 'bge-small-zh-v1.5', count: 0, radius: 1, config: src.config, nodes: [], clusters: [], edges: [], degraded: true } })
    return
  }
  try {
    const layout = await (await getMapLayout(dir, ctx)).getOrBuild({ memories: src.list, index: src.index, opts: {} })
    const now = Date.now()
    const nodes = src.list.map((m) => {
      const position = layout.positions?.[m.id]
      if (!position) return null
      return {
        id: m.id, title: titleOf(m), kind: m.kind, retention: retentionOf(m, now),
        importance: importanceOf(m), ts: m.ts, cluster: layout.nodeCluster?.[m.id] ?? 0, position,
      }
    }).filter(Boolean)
    sendJson(res, 200, { ok: true, data: {
      layoutVersion: layout.layoutVersion, model: layout.model, count: layout.count, radius: layout.radius,
      config: src.config, nodes, clusters: layout.clusters ?? [], edges: layout.edges ?? [],
    } })
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
  }
}

/** POST /export-map：生成离线 HTML，返回路径/大小（M5b §4.7/§4.8）。 */
async function handleExportMap(ctx, req, res, dir) {
  const body = await readJsonBody(req)
  if (body === null) { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON。' }); return }
  let src
  try { src = await mapSource(dir, ctx) } catch (error) {
    sendJson(res, 503, { ok: false, error: `索引服务不可用：${error?.message ?? error}` }); return
  }
  if (src.degraded) { sendJson(res, 503, { ok: false, error: '索引未就绪，无法导出。' }); return }
  try {
    const layout = await (await getMapLayout(dir, ctx)).getOrBuild({ memories: src.list, index: src.index, opts: {} })
    const now = Date.now()
    const nodes = src.list.map((m) => {
      const position = layout.positions?.[m.id]
      if (!position) return null
      const chars = Array.from(String(m.text ?? ''))
      return {
        id: m.id, title: titleOf(m), kind: m.kind, retention: retentionOf(m, now),
        importance: importanceOf(m), ts: m.ts, cluster: layout.nodeCluster?.[m.id] ?? 0, position,
        summary: chars.slice(0, 120).join('') + (chars.length > 120 ? '…' : ''),
      }
    }).filter(Boolean)
    const { buildExportHtml, writeExportHtml } = await import('./export-map.js')
    const html = buildExportHtml({ nodes, clusters: layout.clusters ?? [], edges: layout.edges ?? [], layoutVersion: layout.layoutVersion, count: nodes.length, radius: layout.radius })
    if (Buffer.byteLength(html, 'utf8') > 8 * 1024 * 1024) {
      sendJson(res, 413, { ok: false, error: 'too-large' })
      return
    }
    const result = await writeExportHtml({ dataDir: dir, html, count: nodes.length, logger: ctx?.logger })
    sendJson(res, 200, { ok: true, data: result })
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
  }
}

// ---------- M6：配置 / 迁移 / 导入 / 备份 / 健康 / 降级 ----------

/** PUT /config（白名单校验 + 备份 + 原子写；未知字段/非法值整次 400）。 */
async function handlePutConfig(ctx, req, res, dir) {
  const body = await readJsonBody(req)
  if (body === null) { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON。' }); return }
  try {
    const result = await writeConfig(dir, body)
    sendJson(res, 200, { ok: true, data: result })
  } catch (error) {
    if (error instanceof ConfigWriteError && error.code === 'invalid') {
      const first = error.details?.errors?.[0]
      const reason = first ? `${first.path}：${first.reason}` : '校验失败'
      sendJson(res, 400, { ok: false, error: `配置校验失败：${reason}` })
    } else {
      sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
    }
  }
}

/** POST /migrate/preview：只读检测与预览，不写盘。 */
async function handleMigratePreview(ctx, req, res, dir) {
  try {
    const plan = await planMigration(resolveSourceDir(), dir)
    sendJson(res, 200, { ok: true, data: plan })
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
  }
}

/** POST /migrate/commit：执行复制与校验。 */
async function handleMigrateCommit(ctx, req, res, dir) {
  const body = await readJsonBody(req)
  if (body === null) { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON。' }); return }
  const mode = ['cancel', 'overwrite', 'merge'].includes(body.mode) ? body.mode : 'cancel'
  try {
    const result = await runMigration(resolveSourceDir(), dir, { mode, backupBeforeOverwrite: true })
    sendJson(res, 200, {
      ok: true,
      data: {
        status: result.status,
        count: result.migration?.counts?.memories ?? result.sourceCount,
        reportPath: result.reportPath,
      },
    })
  } catch (error) {
    if (error instanceof MigrationError) {
      sendJson(res, error.code === 'TARGET_EXISTS' ? 409 : 400, { ok: false, error: error.code })
    } else {
      sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
    }
  }
}

/** POST /migrate/rollback-guide：返回回退步骤文本。 */
async function handleMigrateRollbackGuide(ctx, req, res, dir) {
  const source = resolveSourceDir()
  const steps = [
    '1. 确认旧库目录未被改动（迁移只读旧库，不修改、不删除）。',
    `2. 旧库仍在原位置（${source}），可直接重新启用旧插件继续使用。`,
    `3. 如要彻底回退新库：停用新插件后，删除或改名新数据目录（${dir}）。`,
    '4. 若迁移前目标目录已存在并选择「覆盖」，覆盖前的备份在目标目录同级，形如 <目录>.bak-<时间戳>。',
  ]
  sendJson(res, 200, { ok: true, data: { steps } })
}

/** POST /import/preview：解析 + 校验 + 去重 + 统计，不写盘。 */
async function handleImportPreview(ctx, req, res, dir) {
  const body = await readJsonBody(req)
  if (body === null) { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON。' }); return }
  const source = typeof body.source === 'string' ? body.source : 'text'
  if (!['json', 'markdown', 'text', 'qq-bridge'].includes(source)) {
    sendJson(res, 400, { ok: false, error: '未知导入来源' }); return
  }
  const text = typeof body.text === 'string' ? body.text : ''
  const sourcePath = typeof body.path === 'string' && body.path ? body.path : undefined
  try {
    const { previewImport } = await import('./import.js')
    sendJson(res, 200, { ok: true, data: await previewImport({ dataDir: dir, source, text, path: sourcePath }) })
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
  }
}

/** POST /import/commit：备份 → 去重 → 写入 → 报告；成功后触发索引补洞（非阻塞）。 */
async function handleImportCommit(ctx, req, res, dir) {
  const body = await readJsonBody(req)
  if (body === null) { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON。' }); return }
  const source = typeof body.source === 'string' ? body.source : 'text'
  if (!['json', 'markdown', 'text', 'qq-bridge'].includes(source)) {
    sendJson(res, 400, { ok: false, error: '未知导入来源' }); return
  }
  const text = typeof body.text === 'string' ? body.text : ''
  const sourcePath = typeof body.path === 'string' && body.path ? body.path : undefined
  try {
    const { commitImport } = await import('./import.js')
    const result = await commitImport({ dataDir: dir, source, text, path: sourcePath })
    try { (await getIndexStatusService(dir, ctx)).repair() } catch { /* 补洞失败不影响导入结果 */ }
    sendJson(res, 200, { ok: true, data: result })
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
  }
}

/** POST /backup/create：手动备份。 */
async function handleBackupCreate(ctx, req, res, dir) {
  try {
    const { createBackup } = await import('./backup.js')
    sendJson(res, 200, { ok: true, data: await createBackup(dir) })
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
  }
}

/** POST /backup/restore：恢复前自动备份当前库。 */
async function handleBackupRestore(ctx, req, res, dir) {
  const body = await readJsonBody(req)
  if (body === null) { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON。' }); return }
  const name = typeof body.name === 'string' ? body.name : ''
  try {
    const { restoreBackup } = await import('./backup.js')
    sendJson(res, 200, { ok: true, data: await restoreBackup(dir, name) })
  } catch (error) {
    sendJson(res, error?.code === 'not-found' ? 404 : 500, {
      ok: false,
      error: error?.code === 'not-found' ? 'not-found' : (error?.message ?? String(error)),
    })
  }
}

/** POST /health/fix：单项修复（保守，不自动删数据）。 */
async function handleHealthFix(ctx, req, res, dir) {
  const body = await readJsonBody(req)
  if (body === null) { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON。' }); return }
  const id = typeof body.id === 'string' ? body.id : ''
  let indexStatus = null
  try { indexStatus = await getIndexStatusService(dir, ctx) } catch { indexStatus = null }
  sendJson(res, 200, { ok: true, data: await runHealthFix({ dataDir: dir, id, indexStatus }) })
}

/** GET /model/status：模型文件、校验、下载进度、镜像偏好。 */
async function handleModelStatus(ctx, req, res, dir) {
  let service
  try { service = await getIndexStatusService(dir, ctx) } catch (error) {
    sendJson(res, 503, { ok: false, error: `索引服务不可用：${error?.message ?? error}` })
    return
  }
  const status = service.getStatus()
  const modelPath = modelDir(dir, status.model ?? 'bge-small-zh-v1.5')
  let present = false
  let sizeBytes = null
  let complete = false
  try {
    const { stat } = await import('node:fs/promises')
    const s = await stat(modelPath)
    if (s.isDirectory()) {
      present = true
      let total = 0
      let all = true
      for (const spec of MODEL_FILES) {
        try {
          const f = await stat(path.join(modelPath, spec.name))
          total += f.size
          if (f.size !== spec.size) all = false
        } catch { all = false }
      }
      sizeBytes = total
      complete = all
    } else if (s.isFile()) {
      present = true
      sizeBytes = s.size
    }
  } catch { present = false }
  let source = null
  let sha = null
  try {
    const ledger = await store.readJson(path.join(modelPath, 'files.json'))
    if (ledger && typeof ledger.source === 'string') source = ledger.source
    const entries = Array.isArray(ledger?.files) ? ledger.files : []
    const main = entries.find(entry => entry && entry.name === 'model_quantized.onnx')
    if (main && typeof main.sha256 === 'string') sha = main.sha256
  } catch { source = null; sha = null }
  sendJson(res, 200, {
    ok: true,
    data: {
      model: status.model,
      dim: status.dim,
      ready: status.phase === 'ready',
      downloading: status.phase === 'downloading' || status.job === 'download',
      progress: status.progress,
      error: status.error,
      files: { present, sizeBytes, sha, complete },
      mirrors: MIRRORS.map(m => m.id),
      mirror: typeof service.getMirror === 'function' ? service.getMirror() : 'auto',
      source,
    },
  })
}

/** POST /model/download：补缺失/损坏的模型文件，完成后重建 client；可带 mirror。 */
async function handleModelDownload(ctx, req, res, dir, service) {
  const body = await readJsonBody(req)
  if (body === null) { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON。' }); return }
  if (body.mirror !== undefined) {
    if (typeof body.mirror !== 'string' || !MIRROR_IDS.has(body.mirror)) {
      sendJson(res, 400, { ok: false, error: 'mirror 仅支持 auto/hf-mirror/huggingface/modelscope。' })
      return
    }
    service.setMirror?.(body.mirror)
  }
  if (service.getStatus().job !== 'none') {
    sendJson(res, 200, { ok: true, data: { accepted: false, reason: 'in-progress' } })
    return
  }
  const result = await service.download()
  sendJson(res, 200, {
    ok: true,
    data: result.accepted
      ? { accepted: true, phase: result.phase }
      : { accepted: false, reason: result.reason === 'busy' ? 'in-progress' : result.reason },
  })
}

/** POST /model/mirror：持久化镜像偏好并即时切换（不用重启）。 */
async function handleModelMirror(ctx, req, res, dir) {
  const body = await readJsonBody(req)
  if (body === null) { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON。' }); return }
  const mirror = body.mirror
  if (typeof mirror !== 'string' || !MIRROR_IDS.has(mirror)) {
    sendJson(res, 400, { ok: false, error: 'mirror 仅支持 auto/hf-mirror/huggingface/modelscope。' })
    return
  }
  try {
    await writeConfig(dir, { embedding: { mirror } })
  } catch (error) {
    if (error instanceof ConfigWriteError) {
      sendJson(res, 400, { ok: false, error: 'invalid' })
      return
    }
    sendJson(res, 500, { ok: false, error: '配置写入失败' })
    return
  }
  try {
    const service = await getIndexStatusService(dir, ctx)
    service.setMirror?.(mirror)
  } catch { /* 服务未就绪也不影响偏好已落盘；下次启动会读到 */ }
  sendJson(res, 200, { ok: true, data: { mirror } })
}

/** POST /model/open-dir：在系统文件管理器里打开模型目录。 */
async function handleModelOpenDir(ctx, req, res, dir) {
  let modelName = 'bge-small-zh-v1.5'
  try {
    const status = (await getIndexStatusService(dir, ctx)).getStatus()
    if (typeof status.model === 'string' && status.model) modelName = status.model
  } catch { /* 服务不可用时仍打开默认模型目录 */ }
  const target = modelDir(dir, modelName)
  try {
    const { mkdir } = await import('node:fs/promises')
    await mkdir(target, { recursive: true })
    await openPathImpl(target)
    sendJson(res, 200, { ok: true, data: { opened: true } })
  } catch (error) {
    ctx.logger?.warn?.('memory-nebula: 打开模型目录失败', error?.message ?? error)
    sendJson(res, 500, { ok: false, error: '打开目录失败' })
  }
}

/** GET /degrade：降级横幅（六种降级，M6 实现四种可检测的，low-memory/offline 保留）。 */
async function handleDegrade(ctx, req, res, dir) {
  let status
  try { status = (await getIndexStatusService(dir, ctx)).getStatus() } catch (error) {
    sendJson(res, 200, { ok: true, data: { items: [] } })
    return
  }
  const items = []
  const code = status.error?.code
  if (status.phase === 'degraded' && code === 'model-missing') {
    items.push({ id: 'model-missing', message: '语义检索不可用，当前关键词模式', action: { type: 'download-model', label: '下载模型' } })
  } else if (code === 'network') {
    items.push({ id: 'model-missing', message: '模型下载失败（网络不可用），当前关键词模式', action: { type: 'download-model', label: '重试下载' } })
  } else if (code === 'init-failed' || code === 'encode-failed' || code === 'encode-timeout') {
    items.push({ id: 'model-load-failed', message: `模型加载失败：${status.error?.message ?? code}`, action: { type: 'retry-model', label: '重试' } })
  } else if (code === 'disk') {
    items.push({ id: 'index-corrupt', message: '磁盘空间不足，索引写入失败', action: { type: 'rebuild-index', label: '重建索引' } })
  } else if (code === 'checksum' || status.phase === 'error') {
    items.push({ id: 'index-corrupt', message: '索引损坏，正在重建', action: { type: 'rebuild-index', label: '重建索引' } })
  } else if (code === 'worker-crashed') {
    items.push({ id: 'worker-crashed', message: '语义编码暂不可用', action: { type: 'restart-worker', label: '重启' } })
  }
  sendJson(res, 200, { ok: true, data: { items } })
}

/** 挂载路由。 */
export function registerRoutes(ctx, server) {
  ctx.effect(() => server.register({
    kind: 'prefix',
    path: PREFIX,
    handler: (req, res) => dispatch(ctx, req, res).catch(error => {
      const status = error && typeof error.status === 'number' ? error.status : 500
      const message = status === 413 ? 'too-large' : status === 415 ? 'unsupported-content-type' : 'internal'
      if (status >= 500) ctx.logger?.error?.('memory-nebula: api route failed', error)
      if (!res.headersSent) sendJson(res, status, { ok: false, error: message })
      else res.end()
    }),
  }), 'memory-nebula: api')
  ctx.effect(() => () => { shutdownIndexStatuses().catch(() => {}) }, 'memory-nebula: index-status')
}

async function dispatch(ctx, req, res) {
  const { rest, url } = parseRequest(req)
  if (!isLocalHost(req)) {
    sendJson(res, 403, { ok: false, error: '仅允许本机访问。' })
    return
  }
  if (!isLocalOrigin(req)) {
    sendJson(res, 403, { ok: false, error: '拒绝跨源请求。' })
    return
  }

  const dir = resolveDataDir()

  // M4：PUT /item/:id
  if (req.method === 'PUT' && rest.startsWith('/item/')) {
    await handlePut(ctx, req, res, rest, dir)
    return
  }
  // M6：PUT /config（配置写入白名单）
  if (req.method === 'PUT' && rest === '/config') {
    await handlePutConfig(ctx, req, res, dir)
    return
  }
  // M4：DELETE /item/:id
  if (req.method === 'DELETE' && rest.startsWith('/item/')) {
    await handleDelete(ctx, req, res, rest, dir)
    return
  }
  // POST 白名单 + 动态 /trash/:id/restore
  if (req.method === 'POST') {
    if (POST_ROUTES.has(rest) || rest.startsWith('/trash/') && rest.endsWith('/restore')) {
      await handlePost(ctx, req, res, rest, dir)
      return
    }
    sendJson(res, 405, { ok: false, error: '该端点不支持 POST。' })
    return
  }
  // GET 打 POST-only 端点 → 405（方法白名单，M2 回归）
  if (req.method === 'GET' && (POST_ROUTES.has(rest) || rest.startsWith('/trash/') && rest.endsWith('/restore'))) {
    sendJson(res, 405, { ok: false, error: '该端点只支持 POST。' })
    return
  }
  // 仅 GET 往下
  if (req.method !== 'GET') {
    sendJson(res, 405, { ok: false, error: '只接受 GET。' })
    return
  }

  if (rest === '/index/status') {
    try {
      const service = await getIndexStatusService(dir, ctx)
      sendJson(res, 200, { ok: true, data: service.getStatus() })
    } catch (error) {
      sendJson(res, 503, { ok: false, error: `索引服务不可用：${error?.message ?? error}` })
    }
    return
  }

  if (rest === '/overview') {
    const itemService = await getItemService(dir, ctx)
    const overview = await itemService.overview()
    let indexStatus = null
    try {
      const svc = await getIndexStatusService(dir, ctx)
      indexStatus = svc.getStatus()
    } catch {
      indexStatus = null
    }
    const migration = await readMigrationStatus(dir)
    sendJson(res, 200, { ok: true, data: { ...overview, indexStatus, migration: migration.status } })
    return
  }

  if (rest === '/health') {
    const memories = await store.readJson(filePaths(dir).memories)
    const migration = await readMigrationStatus(dir)
    let index = null
    try { index = (await getIndexStatusService(dir, ctx)).getIndex() } catch { index = null }
    const health = await runHealthCheck({ dataDir: dir, index })
    sendJson(res, 200, {
      ok: true,
      data: {
        version: VERSION,
        dataDir: dir,
        count: Array.isArray(memories) ? memories.length : 0,
        migration: migration.status,
        checks: health.checks,
        degraded: health.degraded,
      },
    })
    return
  }

  // M6：GET /config（公开配置 + 数据目录，供设置·关于页复制路径）
  if (rest === '/config') {
    const stored = await store.readJson(filePaths(dir).config).catch(() => undefined)
    sendJson(res, 200, { ok: true, data: { ...publicConfig(mergeConfig(DEFAULT_CONFIG, stored ?? {})), dataDir: dir } })
    return
  }

  // M6：GET /migrate/status
  if (rest === '/migrate/status') {
    sendJson(res, 200, { ok: true, data: await readMigrationStatus(dir) })
    return
  }

  // M6：GET /model/status
  if (rest === '/model/status') {
    await handleModelStatus(ctx, req, res, dir)
    return
  }

  // M6：GET /backup/list
  if (rest === '/backup/list') {
    const { listBackups } = await import('./backup.js')
    sendJson(res, 200, { ok: true, data: await listBackups(dir) })
    return
  }

  // M6：GET /degrade（降级横幅）
  if (rest === '/degrade') {
    await handleDegrade(ctx, req, res, dir)
    return
  }

  if (rest === '/list') {
    const sort = url.searchParams.get('sort') ?? 'ts'
    const limitRaw = url.searchParams.get('limit')
    const offsetRaw = url.searchParams.get('offset')
    const limit = limitRaw === null ? 50 : Number(limitRaw)
    const offset = offsetRaw === null ? 0 : Number(offsetRaw)
    const flag = p => ['1', 'true'].includes((url.searchParams.get(p) ?? '').toLowerCase())

    if (!ALLOWED_SORTS.includes(sort)) {
      sendJson(res, 400, { ok: false, error: 'sort 仅支持 ts/createdAt/heat/recent/oldest/fading/linked。' })
      return
    }
    if (!Number.isInteger(limit) || limit < 0 || limit > 500) {
      sendJson(res, 400, { ok: false, error: 'limit 需为 0–500 的整数。' })
      return
    }
    if (!Number.isInteger(offset) || offset < 0) {
      sendJson(res, 400, { ok: false, error: 'offset 需为 ≥0 的整数。' })
      return
    }

    const result = await listMemories(dir, {
      q: url.searchParams.get('q') ?? undefined,
      kind: url.searchParams.get('kind') ?? undefined,
      mood: url.searchParams.get('mood') ?? undefined,
      sort,
      limit,
      offset,
      archived: flag('archived'),
      pinned: flag('pinned'),
      fading: flag('fading'),
    })
    sendJson(res, 200, { ok: true, data: result })
    return
  }

  if (rest === '/dedupe/preview') {
    await handleDedupePreview(ctx, req, res, url, dir)
    return
  }

  if (rest === '/clusters') {
    await handleClusters(ctx, req, res, dir)
    return
  }

  if (rest === '/map') {
    await handleMap(ctx, req, res, dir)
    return
  }

  if (rest.startsWith('/item/')) {
    let id
    try { id = decodeURIComponent(rest.slice('/item/'.length)) } catch { id = undefined }
    if (!id) {
      sendJson(res, 400, { ok: false, error: '缺少 id。' })
      return
    }
    const item = await getMemory(dir, id)
    if (item === undefined) {
      sendJson(res, 404, { ok: false, error: 'not found' })
      return
    }
    const connections = await connectionsOfMemory(dir, ctx, id)
    sendJson(res, 200, { ok: true, data: { ...item, retention: retentionOf(item ?? {}, Date.now()), connections } })
    return
  }

  sendJson(res, 404, { ok: false, error: 'not found' })
}

/** 读取 JSON 请求体；空体返回 {}；非法 JSON 返回 null；非 JSON content-type / 超限抛带 status 的错误。 */
async function readJsonBody(req, maxBytes = 1 * 1024 * 1024) {
  const contentType = String(req.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase()
  if (contentType && contentType !== 'application/json') {
    const error = new Error('请求体需为 application/json。')
    error.status = 415
    throw error
  }
  const chunks = []
  let total = 0
  try {
    for await (const chunk of req) {
      total += chunk.length
      if (total > maxBytes) {
        try { req.destroy() } catch { /* 已断开 */ }
        const error = new Error('请求体过大。')
        error.status = 413
        throw error
      }
      chunks.push(chunk)
    }
  } catch (error) {
    if (error && typeof error.status === 'number') throw error
    return null
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text.trim()) return {}
  try { return JSON.parse(text) } catch { return null }
}

/** 从 /item/:id 或 /trash/:id/restore 取 id（decodeURIComponent；非法编码返回 undefined）。 */
function idFromPath(rest, prefix) {
  const tail = rest.slice(prefix.length)
  if (!tail) return undefined
  try { return decodeURIComponent(tail) } catch { return undefined }
}

/** PUT /item/:id（M4 更新）。 */
async function handlePut(ctx, req, res, rest, dir) {
  const id = idFromPath(rest, '/item/')
  if (!id) { sendJson(res, 400, { ok: false, error: '缺少 id。' }); return }
  const body = await readJsonBody(req)
  if (body === null) { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON。' }); return }
  let service
  try { service = await getItemService(dir, ctx) } catch (error) {
    sendJson(res, 503, { ok: false, error: `写服务不可用：${error?.message ?? error}` }); return
  }
  try {
    const item = await service.update(id, body)
    sendJson(res, 200, { ok: true, data: item })
  } catch (error) {
    const status = error?.code === 'not-found' ? 404 : error?.code === 'invalid' ? 400 : 500
    sendJson(res, status, { ok: false, error: error?.message ?? String(error) })
  }
}

/** DELETE /item/:id（M4 软删，返回墓碑 id）。 */
async function handleDelete(ctx, req, res, rest, dir) {
  const id = idFromPath(rest, '/item/')
  if (!id) { sendJson(res, 400, { ok: false, error: '缺少 id。' }); return }
  let service
  try { service = await getItemService(dir, ctx) } catch (error) {
    sendJson(res, 503, { ok: false, error: `写服务不可用：${error?.message ?? error}` }); return
  }
  try {
    const result = await service.remove(id)
    sendJson(res, 200, { ok: true, data: result })
  } catch (error) {
    const status = error?.code === 'not-found' ? 404 : 500
    sendJson(res, status, { ok: false, error: error?.message ?? String(error) })
  }
}

/**
 * POST 端点：
 * - M2：/index/rebuild、/index/repair、/index/cancel、/model/download
 * - M3：/search、/related
 * - M4：/archive、/review、/trash/:id/restore
 * - M5a：/dedupe/merge
 */
async function handlePost(ctx, req, res, rest, dir) {
  if (rest === '/search' || rest === '/related') {
    const body = await readJsonBody(req)
    if (body === null) { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON。' }); return }
    let search
    try { search = await getSearchService(dir, ctx) } catch (error) {
      sendJson(res, 503, { ok: false, error: `检索服务不可用：${error?.message ?? error}` }); return
    }
    try {
      if (rest === '/search') {
        const data = await search.search(body.q, {
          mode: body.mode, limit: body.limit, kind: body.kind,
          includeArchived: body.includeArchived, minScore: body.minScore,
        })
        sendJson(res, 200, { ok: true, data })
      } else {
        const data = await search.related(body.id, { k: body.limit })
        sendJson(res, 200, { ok: true, data })
      }
    } catch (error) {
      sendJson(res, error?.code === 'not-found' ? 404 : 400, { ok: false, error: error?.message ?? String(error) })
    }
    return
  }

  // M4 写端点（/archive、/review、/trash/:id/restore）
  if (rest === '/archive' || rest === '/review' || (rest.startsWith('/trash/') && rest.endsWith('/restore'))) {
    const body = await readJsonBody(req)
    if (body === null) { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON。' }); return }
    let service
    try { service = await getItemService(dir, ctx) } catch (error) {
      sendJson(res, 503, { ok: false, error: `写服务不可用：${error?.message ?? error}` }); return
    }
    try {
      if (rest === '/archive') {
        const ids = Array.isArray(body.ids) ? body.ids.filter(id => typeof id === 'string') : []
        const direction = body.direction === 'restore' ? 'restore' : 'archive'
        if (!ids.length) { sendJson(res, 400, { ok: false, error: 'ids 需为非空字符串数组。' }); return }
        sendJson(res, 200, { ok: true, data: await service.archive(ids, direction) })
      } else if (rest === '/review') {
        const ids = Array.isArray(body.ids) ? body.ids.filter(id => typeof id === 'string') : []
        if (!ids.length) { sendJson(res, 400, { ok: false, error: 'ids 需为非空字符串数组。' }); return }
        sendJson(res, 200, { ok: true, data: await service.review(ids) })
      } else {
        const id = idFromPath(rest, '/trash/').replace(/\/restore$/, '')
        sendJson(res, 200, { ok: true, data: await service.restore(id) })
      }
    } catch (error) {
      const status = error?.code === 'gone' ? 410 : error?.code === 'not-found' ? 404 : error?.code === 'invalid' ? 400 : 500
      sendJson(res, status, { ok: false, error: error?.message ?? String(error) })
    }
    return
  }

  // M5a：POST /dedupe/merge
  if (rest === '/dedupe/merge') {
    await handleDedupeMerge(ctx, req, res, dir)
    return
  }

  // M5a：POST /dedupe/dismiss（记住跳过的候选对）
  if (rest === '/dedupe/dismiss') {
    await handleDedupeDismiss(ctx, req, res, dir)
    return
  }

  // M5b：POST /export-map
  if (rest === '/export-map') {
    await handleExportMap(ctx, req, res, dir)
    return
  }

  // M6：迁移 / 导入 / 备份 / 健康修复
  if (rest === '/migrate/preview') { await handleMigratePreview(ctx, req, res, dir); return }
  if (rest === '/migrate/commit') { await handleMigrateCommit(ctx, req, res, dir); return }
  if (rest === '/migrate/rollback-guide') { await handleMigrateRollbackGuide(ctx, req, res, dir); return }
  if (rest === '/import/preview') { await handleImportPreview(ctx, req, res, dir); return }
  if (rest === '/import/commit') { await handleImportCommit(ctx, req, res, dir); return }
  if (rest === '/backup/create') { await handleBackupCreate(ctx, req, res, dir); return }
  if (rest === '/backup/restore') { await handleBackupRestore(ctx, req, res, dir); return }
  if (rest === '/health/fix') { await handleHealthFix(ctx, req, res, dir); return }
  if (rest === '/model/mirror') { await handleModelMirror(ctx, req, res, dir); return }
  if (rest === '/model/open-dir') { await handleModelOpenDir(ctx, req, res, dir); return }

  let service
  try { service = await getIndexStatusService(dir, ctx) } catch (error) {
    sendJson(res, 503, { ok: false, error: `索引服务不可用：${error?.message ?? error}` }); return
  }

  if (rest === '/index/rebuild') { sendJson(res, 200, { ok: true, data: await service.rebuild() }); return }
  if (rest === '/index/repair') { sendJson(res, 200, { ok: true, data: await service.repair() }); return }
  if (rest === '/index/cancel') { sendJson(res, 200, { ok: true, data: service.cancel() }); return }
  if (rest === '/model/download') { await handleModelDownload(ctx, req, res, dir, service); return }
  sendJson(res, 404, { ok: false, error: 'not found' })
}
