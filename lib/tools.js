// lib/tools.js — memory_* 工具定义与输出（M3 阶段文档 §3.4/§4.5）
//
// - createTools(defineTool, svc)：产出 5 个工具定义（memory_recall / memory_save /
//   memory_stats / memory_related / memory_index）。
// - MemoryService：工具背后的服务（读 store、语义去重、写回、触发索引补洞、格式化输出）。
//   对 SearchService / IndexStatus 只做鸭子类型依赖，不 import 它们，保持可注入测试。
//
// 工具名与旧引擎保持一致（全局不变量 #3），参数向后兼容（旧提示词无需改）。
// 本模块无顶层副作用；defineTool 由宿主解析后注入（见 lib/index.js），不 import 宿主 SDK。

import { randomBytes } from 'node:crypto'
import { filePaths } from './paths.js'
import { backupFile, readJson, writeAtomic } from './store.js'
import { decideMerge, mergeMemories } from './dedupe.js'
import { formatRecallText, retentionOf, titleOf, emotionFromMood, emotionFromMoods } from './search.js'
import { createManageTools } from './tools-manage.js'
import { autoEmotionFor } from './auto-emotion.js'
import { createKnowledgeTools } from './tools-knowledge.js'
import { createMapTool } from './tools-map.js'

const textOutput = { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }

function entriesOf(json) {
  if (Array.isArray(json)) return json
  if (Array.isArray(json?.entries)) return json.entries
  return []
}

async function readMemories(dataDir, { includeArchived = false } = {}) {
  const fp = filePaths(dataDir)
  const mem = entriesOf(await readJson(fp.memories))
  if (!includeArchived) return mem
  const arc = entriesOf(await readJson(fp.archive))
  return [...mem, ...arc]
}

function newId(now) {
  return `m-${now}-${randomBytes(3).toString('hex')}`
}

/**
 * 记忆读写 + 检索编排服务（工具背后的单一收口）。
 * @param {object} opts
 * @param {string} opts.dataDir
 * @param {object} opts.searchService SearchService 兼容对象（search/related/invalidateCache）
 * @param {object} [opts.indexStatus] IndexStatus 兼容对象（getClient/getIndex/getStatus/repair/rebuild）
 * @param {object} [opts.logger]
 * @param {()=>number} [opts.now]
 */
export class MemoryService {
  #dataDir
  #searchService
  #indexStatus
  #logger
  #now

  constructor(opts = {}) {
    if (!opts.dataDir) throw new TypeError('MemoryService: dataDir 必填')
    if (!opts.searchService) throw new TypeError('MemoryService: searchService 必填')
    this.#dataDir = opts.dataDir
    this.#searchService = opts.searchService
    this.#indexStatus = opts.indexStatus ?? null
    this.#logger = opts.logger ?? {}
    this.#now = opts.now ?? (() => Date.now())
  }

  get dataDir() { return this.#dataDir }

  /**
   * 扩展工具工厂共用的依赖包（M8）：dataDir、检索/索引服务、写后钩子。
   * @returns {{dataDir:string,searchService:object,indexStatus:object|null,logger:object,now:()=>number,afterWrite:()=>Promise<void>}}
   */
  toolOptions() {
    return {
      dataDir: this.#dataDir,
      searchService: this.#searchService,
      indexStatus: this.#indexStatus,
      logger: this.#logger,
      now: this.#now,
      afterWrite: () => this.#afterWrite(),
    }
  }

  // ---------- memory_recall ----------
  async recall(args = {}) {
    const { q, mode, limit, kind, includeArchived = false, minScore = 0, explain = false } = args
    if (typeof q !== 'string' || !q.trim()) throw new Error('q 必须是非空字符串')
    const result = await this.#searchService.search(q, { mode, limit, kind, includeArchived, minScore, explain })
    return formatRecallText(q, result, { explain })
  }

  // ---------- memory_save（语义去重 + 写回 + 补洞） ----------
  async save(args = {}) {
    if (typeof args.text !== 'string' || !args.text.trim()) throw new Error('text 必须是非空字符串')
    const now = this.#now()
    // 显式 mood/moods 优先；都没给时按词表自动推断（config.autoEmotion，默认开，命中时 heat 记 1）。
    const explicitEmotion = Array.isArray(args.moods)
      ? emotionFromMoods(args.moods)
      : (args.mood !== undefined ? emotionFromMood(args.mood) : null)
    const auto = explicitEmotion === null ? await autoEmotionFor(this.#dataDir, args.text) : null
    const incoming = {
      id: newId(now),
      kind: args.kind ?? '对话',
      heat: [1, 2, 3].includes(args.heat) ? args.heat : (auto ? auto.heat : 2),
      text: args.text,
      ts: Number.isFinite(args.ts) ? args.ts : now,
      emotion: explicitEmotion ?? (auto ? auto.emotion : []),
      boosts: 0,
      createdAt: now,
      ...(args.who ? { who: args.who } : {}),
      ...(args.pinned ? { pinned: true } : {}),
      ...(Number.isFinite(args.weight) ? { weight: args.weight } : {}),
    }

    const list = await readMemories(this.#dataDir)
    const fp = filePaths(this.#dataDir)

    // 语义去重（模型/索引可用时才做；降级时直接保存）
    const dedupe = await this.#semanticDedupe(args.text, list)
    if (dedupe.action === 'merge') {
      const target = dedupe.candidate.memory
      const merged = mergeMemories(target, { ...incoming, id: target.id })
      const next = list.map(m => (m?.id === target.id ? merged : m))
      await backupFile(fp.memories)
      await writeAtomic(fp.memories, next)
      await this.#afterWrite()
      return `已合并到既有记忆（相似度 ${dedupe.cosine.toFixed(2)}，LCS ${dedupe.lcs.toFixed(2)}）：${titleOf(merged)}`
    }

    const next = [...list, incoming]
    await backupFile(fp.memories)
    await writeAtomic(fp.memories, next)
    await this.#afterWrite()
    const hint = dedupe.action === 'hint'
      ? `（注意：与「${titleOf(dedupe.candidate.memory)}」语义相似度 ${dedupe.cosine.toFixed(2)}，未自动合并）`
      : ''
    return `已记住：${titleOf(incoming)}（重要度 ${['', '热', '温', '冷'][incoming.heat]}）${hint}`
  }

  async #semanticDedupe(text, list) {
    const client = this.#indexStatus?.getClient?.()
    const index = this.#indexStatus?.getIndex?.()
    if (!client || !index) return { action: 'none' }
    let vec
    try { vec = await client.encodeQuery(text) } catch { return { action: 'none' } }
    const hits = await index.searchTopK(vec, { k: 10 })
    const byId = new Map(list.map(m => [m?.id, m]))
    const candidates = hits
      .filter(h => h.score >= 0.92 && byId.has(h.id))
      .map(h => ({ id: h.id, memory: byId.get(h.id), cosine: h.score }))
    return decideMerge(text, candidates)
  }

  async #afterWrite() {
    this.#searchService.invalidateCache?.()
    try { await this.#indexStatus?.repair?.() } catch { /* 补洞失败不阻塞保存，下次对账自愈 */ }
  }

  // ---------- memory_stats ----------
  async stats() {
    const now = this.#now()
    const list = await readMemories(this.#dataDir, { includeArchived: true })
    const archived = await readMemories(this.#dataDir)
    const archivedCount = list.length - archived.length
    const kinds = new Map()
    const moods = new Map()
    let fading = 0
    let oldest = null
    for (const m of list) {
      if (!m) continue
      kinds.set(m.kind, (kinds.get(m.kind) ?? 0) + 1)
      for (const em of (m.emotion ?? [])) moods.set(em?.tag, (moods.get(em?.tag) ?? 0) + 1)
      if (retentionOf(m, now) < 0.3) fading += 1
      if (Number.isFinite(m.ts) && (oldest === null || m.ts < oldest)) oldest = m.ts
    }
    const status = this.#indexStatus?.getStatus?.()
    const lines = ['记忆库状态']
    lines.push(`- 总条数：${list.length}${kinds.size ? `（${[...kinds.entries()].map(([k, c]) => `${k} ${c}`).join(' / ')}）` : ''}`)
    if (moods.size) lines.push(`- 情绪分布：${[...moods.entries()].sort((a, b) => b[1] - a[1]).map(([t, c]) => `${t} ${c}`).join(' / ')}`)
    lines.push(`- 快忘了的（留存<0.3）：${fading} 条`)
    lines.push(`- 已归档：${archivedCount} 条`)
    lines.push(`- 最老：${oldest === null ? '暂无' : new Date(oldest).toISOString().slice(0, 10)}`)
    if (status) {
      const indexed = `${status.indexed ?? '?'}/${status.count ?? '?'}`
      lines.push(`- 索引：${status.phase ?? '未知'}（模型 ${status.model ?? '?'}，${indexed} 已索引，落后 ${status.lag ?? '?'}）`)
    }
    return lines.join('\n')
  }

  // ---------- memory_related ----------
  async related(args = {}) {
    const id = args.memoryId ?? args.id
    if (typeof id !== 'string' || !id) throw new Error('memoryId 必须是非空字符串')
    const { items } = await this.#searchService.related(id, { k: args.limit })
    if (!items.length) return `「${id}」没有语义近邻（索引可能尚未就绪）。`
    return items.map((item, i) => `${i + 1}. [${item.kind ?? '未知'}] ${item.title}（语义 ${item.semantic.toFixed(2)}；id=${item.id}）\n   ${item.snippet}`).join('\n')
  }

  // ---------- memory_index ----------
  async indexAction(args = {}) {
    const action = args.action ?? 'status'
    if (action === 'status' || action === undefined) {
      const status = this.#indexStatus?.getStatus?.()
      if (!status) return '索引服务不可用。'
      const progress = status.progress ? `（进度 ${status.progress.percent}%）` : ''
      return `索引状态：${status.phase}${progress}\n- 模型：${status.model}（${status.dim ?? '?'} 维）\n- 已索引：${status.indexed}/${status.count}，落后 ${status.lag}\n- 错误：${status.error ? `${status.error.code}：${status.error.message}` : '无'}`
    }
    if (action === 'rebuild') {
      const result = await this.#indexStatus?.rebuild?.()
      this.#searchService.invalidateCache?.()
      return result?.accepted ? '已开始全量重建索引。' : `未执行：${result?.reason ?? '未知原因'}。`
    }
    if (action === 'repair') {
      const result = await this.#indexStatus?.repair?.()
      this.#searchService.invalidateCache?.()
      return result?.accepted ? '已开始补洞。' : `未执行：${result?.reason ?? '未知原因'}。`
    }
    throw new Error('action 仅支持 status / rebuild / repair')
  }
}

/**
 * 产出 5 个工具定义。
 * @param {(def:object)=>object} defineTool
 * @param {MemoryService} svc
 */
export function createTools(defineTool, svc) {
  const def = typeof defineTool === 'function' ? defineTool : options => options
  const base = [
    def({
      name: 'memory_recall',
      description: '按话题或语义查本地记忆。q 用具体关键词或一句自然的说法（如「自行车」「手冲咖啡」）；'
        + '默认混合检索（意思 + 原词），可用 mode 切 semantic（只看意思）或 keyword（只看字面）。与 QQ 桥接记忆独立。',
      parameters: {
        q: { type: 'string', required: true, description: '要查的话题、关键词或一句话' },
        mode: { type: 'string', description: 'hybrid（默认）/ semantic / keyword' },
        limit: { type: 'number', description: '返回条数，默认 8，最大 20' },
        minScore: { type: 'number', description: '最低最终分 0~1，默认 0' },
        explain: { type: 'boolean', description: '是否逐条输出分数拆解，默认 false' },
        kind: { type: 'string', description: '只看某一分类' },
        includeArchived: { type: 'boolean', description: '同时检索归档，默认 false' },
        hops: { type: 'number', description: '兼容旧参数，当前版本忽略（不再做联想跳数）' },
      },
      output: textOutput,
      async execute(args) { return svc.recall(args ?? {}); },
    }),
    def({
      name: 'memory_save',
      description: '把值得记住的事保存到跨会话的本地记忆，保存前会做语义去重（近义重复自动合并）。与 QQ 桥接记忆独立。'
        + '该存：对方的称呼/偏好/忌讳/习惯、答应过的事、情绪特别重的瞬间、新学到的知识、当天小结。'
        + '不该存：寒暄、重复内容、纯事务性对话。一天三五条足够，存前可先用 memory_recall 查重。',
      parameters: {
        text: { type: 'string', required: true, description: '记忆正文，最多 2000 字' },
        kind: { type: 'string', description: '分类，默认对话；可用知识/印象/日记/对话/事件或自定义' },
        heat: { type: 'number', description: '1=热，2=温，3=冷；省略默认 2' },
        who: { type: 'string', description: '跟谁有关' },
        ts: { type: 'number', description: '事情发生的毫秒时间戳，默认现在' },
        pinned: { type: 'boolean', description: '钉住：留存不低于 0.95、不进复习清单' },
        weight: { type: 'number', description: '0～1 手动权重，省略不设置' },
        mood: { type: 'string', description: '情绪分类：major(重情绪) / pos(正向) / neg(负向) / identity(身份) / promise(承诺) / farewell(离别)；省略时按词表自动推断（可在设置里关）；显式传值优先' },
        moods: { type: 'array', items: { type: 'string' }, description: '多个情绪分类（可同时标）：major / pos / neg / identity / promise / farewell；优先于 mood' },
      },
      output: textOutput,
      async execute(args) { return svc.save(args ?? {}); },
    }),
    def({
      name: 'memory_stats',
      description: '查看本地记忆总数、分类、衰减状态、最老日期和索引状态（模型、已索引条数、落后条数）。',
      parameters: {},
      output: textOutput,
      async execute() { return svc.stats(); },
    }),
    def({
      name: 'memory_related',
      description: '按记忆 id 返回语义近邻 top N（向量余弦相似）。id 来自 memory_recall 结果里的 id=…。',
      parameters: {
        memoryId: { type: 'string', required: true, description: '要查语义近邻的记忆 id' },
        limit: { type: 'number', description: '返回条数，默认 8，最大 20' },
      },
      output: textOutput,
      async execute(args) { return svc.related(args ?? {}); },
    }),
    def({
      name: 'memory_index',
      description: '查看或维护向量索引：status 看状态，rebuild 全量重建，repair 补洞。',
      parameters: {
        action: { type: 'string', description: 'status（默认）/ rebuild / repair' },
      },
      output: textOutput,
      async execute(args) { return svc.indexAction(args ?? {}); },
    }),
  ]

  // M8：管理 / 知识 / 地图 9 个工具，仅真实 MemoryService 提供 toolOptions 时接入
  // （单测里的轻量 mock 仍只拿 5 个基础工具，避免工厂因缺 dataDir 抛错）。
  const opts = typeof svc?.toolOptions === 'function' ? svc.toolOptions() : null
  if (!opts) return base
  return [
    ...base,
    ...createManageTools(def, opts),
    ...createKnowledgeTools(def, opts),
    ...createMapTool(def, opts),
  ]
}
