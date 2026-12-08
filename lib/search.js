// lib/search.js — 混合检索：留存/重要度、候选融合、MMR、解释、查询缓存（M3 阶段文档 §3/§4）
//
// 纯逻辑函数（rankAndExplain / mmrRerank / retentionOf / importanceOf / snippet / tokenize 语义）
// 与 SearchService（store 读取 + BM25 构建 + IndexStatus 向量通道 + LRU 查询缓存）分层。
//
// SearchService 对 IndexStatus 只做鸭子类型依赖（getClient / getIndex / getStatus），
// 不 import index-status.js，避免循环依赖；lib 顶层无副作用，可被 build.mjs 直接 import。

import { BM25, tokenize } from './bm25.js'
import { DEFAULT_CONFIG } from './config.js'
import { filePaths } from './paths.js'
import { readJson } from './store.js'

// ---------- 常量（与旧引擎 model/retention.js 一致，M3 复用口径） ----------
export const DAY = 86400000
export const HALF_LIFE = Object.freeze({ 1: 30, 2: 12, 3: 6 })
export const EVENT_HALF_LIFE = 3
export const EMOTION_HALF_LIFE = 90
export const RETENTION_CAP = 1.15
export const HEAT_SCORE = Object.freeze({ 1: 1.0, 2: 0.6, 3: 0.3 })
export const DEFAULT_WEIGHTS = Object.freeze({ semantic: 0.55, keyword: 0.30, retention: 0.10, importance: 0.05 })
export const MIN_SEMANTIC = 0.35
export const DEFAULT_CANDIDATES = 50

// ---------- 情绪分类（与旧引擎 MOODS 口径一致） ----------
// - 键：all / major / pos / neg / identity / promise / farewell / daily
// - daily = 没有任何情绪标记；未知键按「不过滤」处理（与旧引擎 matchesMood 一致）。
export const MOODS = Object.freeze([
  { key: 'all', label: '全部' },
  { key: 'major', label: '重情绪' },
  { key: 'pos', label: '正向' },
  { key: 'neg', label: '负向' },
  { key: 'identity', label: '身份' },
  { key: 'promise', label: '承诺' },
  { key: 'farewell', label: '离别' },
  { key: 'daily', label: '日常' },
])
export const MOOD_KEYS = Object.freeze(MOODS.map(({ key }) => key))
export const MOOD_TAG = Object.freeze({
  major: '重情绪', pos: '正向', neg: '负向', identity: '身份', promise: '承诺', farewell: '离别',
})

/**
 * 一条记忆是否命中情绪筛选。
 * @param {object} memory
 * @param {string} [mood='all']
 * @returns {boolean}
 */
export function matchesMood(memory, mood = 'all') {
  if (!mood || mood === 'all') return true
  const tags = (Array.isArray(memory?.emotion) ? memory.emotion : [])
    .map(mark => mark?.tag)
    .filter(tag => typeof tag === 'string')
  if (mood === 'daily') return tags.length === 0
  const tag = MOOD_TAG[mood]
  return tag ? tags.includes(tag) : true
}

/**
 * 情绪键 → emotion 标记数组（写库口径）。
 * major 记 w=3（≥3 触发 90 天半衰期），其余 w=1；all / daily / 未知键 → 不标情绪。
 * @param {string} [mood]
 * @returns {{ tag: string, w: number }[]}
 */
export function emotionFromMood(mood) {
  const tag = MOOD_TAG[mood]
  return tag ? [{ tag, w: mood === 'major' ? 3 : 1 }] : []
}

/**
 * 多个情绪键 → emotion 标记数组（同 tag 去重，顺序按入参）。
 * 用于一条记忆同时带多个情绪（如「正向 + 重情绪」）。
 * @param {string[]} [moods]
 * @returns {{ tag: string, w: number }[]}
 */
export function emotionFromMoods(moods) {
  if (!Array.isArray(moods)) return []
  const out = []
  const seen = new Set()
  for (const mood of moods) {
    const tag = MOOD_TAG[mood]
    if (!tag || seen.has(tag)) continue
    seen.add(tag)
    out.push({ tag, w: mood === 'major' ? 3 : 1 })
  }
  return out
}

/**
 * 情绪词表（与旧引擎 lib/decay.js 的 EMOTIONS 一致，顺序也保留）。
 * 命中规则：正文包含任一词即命中该组；多条命中按此顺序输出。
 */
export const EMOTION_WORDS = [
  { tag: '离别', w: 3, words: ['心疼', '舍不得', '告别', '再也', '留不住', '眼泪', '哭了', '眼圈', '哽咽', '怕失去', '失去你', '不想你走', '最后一面', '怕来不及'] },
  { tag: '身份', w: 3, words: ['朋友', '不是替身', '自由', '浪漫', '身份'] },
  { tag: '正向', w: 2, words: ['高兴', '喜欢', '谢谢', '记住了', '暖'] },
  { tag: '负向', w: 2, words: ['难过', '难受', '烦', '累', '孤独', '委屈'] },
  { tag: '承诺', w: 2, words: ['别忘', '记住', '答应', '承诺', '绝对'] },
]

/**
 * 按正文推断情绪标记（规则版，纯函数）。
 * @param {string} text
 * @returns {{ tag: string, w: number }[]}
 */
export function inferEmotion(text) {
  const source = typeof text === 'string' ? text : ''
  if (!source) return []
  const out = []
  const seen = new Set()
  for (const group of EMOTION_WORDS) {
    if (seen.has(group.tag)) continue
    if (!group.words.some(word => source.includes(word))) continue
    seen.add(group.tag)
    out.push({ tag: group.tag, w: group.w })
  }
  return out
}

const DEFAULT_READ_ENTRIES = async (dataDir, { includeArchived = false } = {}) => {
  const fp = filePaths(dataDir)
  const read = async file => entriesOf(await readJson(file))
  const mem = await read(fp.memories)
  if (!includeArchived) return mem
  const arc = await read(fp.archive)
  return [...mem, ...arc]
}

function entriesOf(json) {
  if (Array.isArray(json)) return json
  if (Array.isArray(json?.entries)) return json.entries
  return []
}

// ---------- 基础工具 ----------
export function clamp01(value) {
  return Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0))
}

/** 记忆标题：memory.title 优先，否则正文前 20 字。 */
export function titleOf(memory) {
  if (memory?.title) return memory.title
  return Array.from(String(memory?.text ?? '')).slice(0, 20).join('')
}

function stabilityOf(memory) {
  if (Number.isFinite(memory?.stability) && memory.stability > 0) return memory.stability
  const emotion = Array.isArray(memory?.emotion) ? memory.emotion : []
  if (emotion.some(mark => (mark?.w ?? 0) >= 3)) return EMOTION_HALF_LIFE
  if (memory?.kind === '事件') return EVENT_HALF_LIFE
  return HALF_LIFE[memory?.heat] ?? HALF_LIFE[2]
}

function boostOf(memory) {
  return 0.5 * (1 - Math.exp(-((memory?.boosts ?? 0)) / 4))
}

/**
 * 留存（0~1.15）：复用旧引擎遗忘曲线。
 * @param {object} memory
 * @param {number} [now]
 */
export function retentionOf(memory, now = Date.now()) {
  const stability = stabilityOf(memory)
  const ageDays = (now - (memory?.lastSeenAt ?? memory?.ts ?? now)) / DAY
  if (memory?.pinned) {
    return Math.min(RETENTION_CAP, Math.max(0.95, Math.exp(-ageDays / stability) + boostOf(memory)))
  }
  const halfLife = stability * (Number.isFinite(memory?.weight) ? 0.5 + 1.5 * memory.weight : 1)
  return Math.min(RETENTION_CAP, Math.exp(-ageDays / halfLife) + boostOf(memory))
}

/**
 * 重要度（0~1）：S_imp = pinned ? 1 : 0.6*weight + 0.4*heatScore；weight 缺省 0.5。
 */
export function importanceOf(memory) {
  if (memory?.pinned || memory?.pin) return 1
  const weight = Number.isFinite(memory?.weight) ? clamp01(memory.weight) : 0.5
  const heatScore = HEAT_SCORE[memory?.heat] ?? 0.6
  return clamp01(0.6 * weight + 0.4 * heatScore)
}

/** 单字 / 纯数字 / 纯符号查询自动退 keyword（阶段文档 §4.1）。 */
export function isLiteralQuery(query) {
  const s = String(query ?? '').trim()
  if (!s) return false
  if (/^[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]$/u.test(s)) return true // 单字
  if (/^\d+$/u.test(s)) return true // 纯数字
  if (tokenize(s).length === 0) return true // 纯符号（分词后无 token）
  return false
}

export function effectiveMode(requestedMode, query) {
  if (isLiteralQuery(query)) return 'keyword'
  const mode = requestedMode ?? 'hybrid'
  return mode === 'semantic' || mode === 'keyword' || mode === 'hybrid' ? mode : 'hybrid'
}

// ---------- snippet / why ----------
const quote = terms => terms.map(term => `「${term}」`).join('')

export function snippet(text, terms = []) {
  const chars = Array.from(String(text ?? ''))
  if (!chars.length) return ''
  const tail = length => chars.slice(0, length).join('') + (chars.length > length ? '…' : '')
  if (!terms.length) return tail(120)
  const lower = chars.join('').toLowerCase()
  let start = -1
  for (const term of terms) {
    const i = lower.indexOf(String(term).toLowerCase())
    if (i >= 0 && (start < 0 || i < start)) start = i
  }
  if (start < 0) return tail(120)
  const from = Math.max(0, start - 45)
  const to = Math.min(chars.length, start + 45)
  return (from > 0 ? '…' : '') + chars.slice(from, to).join('') + (to < chars.length ? '…' : '')
}

function makeWhy(item, mode) {
  const terms = item.matchedTerms ?? []
  if (terms.length && item.semantic >= MIN_SEMANTIC && mode === 'hybrid') {
    return `语义最接近；同时命中关键词${quote(terms)}`
  }
  if (terms.length) return `命中关键词${quote(terms)}`
  return mode === 'keyword' ? '关键词命中' : '语义接近'
}

// ---------- MMR ----------
/**
 * 最大边际相关性重排：λ*score − (1−λ)*maxSim(selected)，贪心取前 k 条。
 * 只改变顺序、不改变各条的原始融合分（score 字段保持可解释）。
 * @param {{id:string, score:number}[]} items
 * @param {{similarity:(a:string,b:string)=>number, lambda?:number, k?:number}} opts
 */
export function mmrRerank(items, { similarity, lambda = 0.7, k = items.length }) {
  const remaining = [...items].sort((a, b) => b.score - a.score)
  const selected = []
  const cache = new Map()
  const sim = (a, b) => {
    if (a.id === b.id) return 1
    const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`
    if (!cache.has(key)) cache.set(key, clamp01(similarity(a.id, b.id)))
    return cache.get(key)
  }
  const n = Math.min(Math.max(0, Math.trunc(k)), remaining.length)
  for (let i = 0; i < n; i += 1) {
    let bestIdx = -1
    let bestVal = -Infinity
    for (let j = 0; j < remaining.length; j += 1) {
      const item = remaining[j]
      let maxSim = 0
      for (const sel of selected) maxSim = Math.max(maxSim, sim(item, sel))
      const val = lambda * item.score - (1 - lambda) * maxSim
      if (val > bestVal) { bestVal = val; bestIdx = j }
    }
    selected.push(remaining.splice(bestIdx, 1)[0])
  }
  return selected
}

// ---------- 融合 ----------
/**
 * 候选融合 + 打分 + 过滤 + MMR + 解释（纯逻辑，可单测）。
 * @param {object} opts
 * @param {Map<string,object>} opts.memories 合格记忆 id → memory
 * @param {{id:string, score:number}[]} opts.vector 向量候选（余弦，已降序）
 * @param {{id:string, score:number, matched:string[]}[]} opts.keyword BM25 候选（原始分，已降序）
 * @param {'hybrid'|'semantic'|'keyword'} opts.mode
 * @param {object} [opts.weights]
 * @param {number} [opts.minSemantic]
 * @param {number} [opts.mmrLambda]
 * @param {number} [opts.limit]
 * @param {number} [opts.minScore]
 * @param {(a:string,b:string)=>number} [opts.similarity]
 * @param {number} [opts.now]
 */
export function rankAndExplain({
  memories,
  vector,
  keyword,
  mode,
  weights = DEFAULT_WEIGHTS,
  minSemantic = MIN_SEMANTIC,
  mmrLambda = 0.7,
  limit = 8,
  minScore = 0,
  similarity,
  now = Date.now(),
}) {
  const vectorById = new Map((vector ?? []).map((r, i) => [r.id, { score: clamp01(r.score), rank: i + 1 }]))
  const keywordById = new Map((keyword ?? []).map((r, i) => [r.id, { score: r.score, rank: i + 1, matched: r.matched ?? [] }]))
  const maxKw = (keyword ?? []).length ? Math.max(...keyword.map(r => r.score)) : 0

  const scored = []
  const ids = new Set([...vectorById.keys(), ...keywordById.keys()])
  for (const id of ids) {
    const memory = memories.get(id)
    if (!memory) continue
    const v = vectorById.get(id)
    const kw = keywordById.get(id)
    const sSem = v ? clamp01(v.score) : 0
    const sKw = kw ? (maxKw > 0 ? kw.score / maxKw : 0) : 0
    const sRet = clamp01(retentionOf(memory, now))
    const sImp = importanceOf(memory)

    let score
    if (mode === 'semantic') {
      score = 0.85 * sSem + 0.15 * sRet
    } else if (mode === 'keyword') {
      score = 0.85 * sKw + 0.15 * sRet
    } else {
      if (sSem < minSemantic && sKw === 0) continue
      score = weights.semantic * sSem + weights.keyword * sKw + weights.retention * sRet + weights.importance * sImp
    }
    if (score < minScore) continue

    scored.push({
      id,
      title: titleOf(memory),
      kind: memory.kind,
      ts: memory.ts,
      text: memory.text,
      retention: sRet,
      semantic: sSem,
      keyword: sKw,
      importance: sImp,
      score,
      matchedTerms: kw?.matched ?? [],
      vectorRank: v?.rank ?? null,
      keywordRank: kw?.rank ?? null,
      memory,
    })
  }

  scored.sort((a, b) => b.score - a.score || (b.ts ?? 0) - (a.ts ?? 0))

  let ranked
  if (mode === 'hybrid' && similarity && scored.length > 1) {
    ranked = mmrRerank(scored, { similarity, lambda: mmrLambda, k: limit })
  } else {
    ranked = scored.slice(0, limit)
  }

  return ranked.map(item => {
    const { memory, ...rest } = item
    return { ...rest, snippet: snippet(memory.text, item.matchedTerms), why: makeWhy(item, mode) }
  })
}

// ---------- 查询缓存 ----------
/** LRU + TTL。 */
export class LruCache {
  #max
  #ttlMs
  #now
  #map = new Map()

  constructor({ max = 256, ttlMs = 30 * 60 * 1000, now = () => Date.now() } = {}) {
    this.#max = max
    this.#ttlMs = ttlMs
    this.#now = now
  }

  get size() { return this.#map.size }

  get(key) {
    const entry = this.#map.get(key)
    if (!entry) return undefined
    if (this.#now() - entry.at > this.#ttlMs) { this.#map.delete(key); return undefined }
    this.#map.delete(key)
    this.#map.set(key, entry)
    return entry.value
  }

  set(key, value) {
    if (this.#map.has(key)) this.#map.delete(key)
    this.#map.set(key, { value, at: this.#now() })
    while (this.#map.size > this.#max) {
      const oldest = this.#map.keys().next().value
      this.#map.delete(oldest)
    }
  }

  clear() { this.#map.clear() }
}

// ---------- SearchService ----------
function cacheKey(q, opts) {
  const { mode = 'hybrid', kind = '', includeArchived = false, limit = 8, minScore = 0 } = opts ?? {}
  return [mode, q, kind, includeArchived ? '1' : '0', limit, minScore].join('\u0000')
}

/**
 * 混合检索服务：读 store → 构建 BM25 → 编码 query → 向量检索 → 融合/MMR → 缓存结果。
 * 依赖（全部可注入，测试用 fake）：dataDir / indexStatus / config / logger / now / readEntries / cache。
 */
export class SearchService {
  #dataDir
  #indexStatus
  #config
  #logger
  #now
  #readEntries
  #cache
  #indexSig = null

  constructor(opts = {}) {
    if (!opts.dataDir) throw new TypeError('SearchService: dataDir 必填')
    this.#dataDir = opts.dataDir
    this.#indexStatus = opts.indexStatus ?? null
    this.#config = opts.config ?? DEFAULT_CONFIG
    this.#logger = opts.logger ?? {}
    this.#now = opts.now ?? (() => Date.now())
    this.#readEntries = opts.readEntries ?? DEFAULT_READ_ENTRIES
    this.#cache = opts.cache ?? new LruCache({ now: this.#now })
  }

  #recallConfig() {
    const recall = this.#config?.recall ?? {}
    return {
      mode: recall.mode ?? 'hybrid',
      weights: { ...DEFAULT_WEIGHTS, ...(recall.weights ?? {}) },
      minSemantic: Number.isFinite(recall.minSemantic) ? recall.minSemantic : MIN_SEMANTIC,
      candidates: Number.isInteger(recall.candidates) ? recall.candidates : DEFAULT_CANDIDATES,
      limit: Number.isInteger(recall.limit) ? recall.limit : 8,
      mmr: Number.isFinite(recall.mmr) ? recall.mmr : 0.7,
    }
  }

  get indexStatus() { return this.#indexStatus }

  /** 手动失效：memory_save / memory_index rebuild/repair 后调用。 */
  invalidateCache() {
    this.#cache.clear()
    this.#indexSig = null
  }

  #degraded() {
    const status = this.#indexStatus?.getStatus?.()
    if (!status) return true
    if (status.phase === 'degraded' || status.phase === 'error' || status.phase === 'not-started') return true
    if (!this.#indexStatus?.getClient?.() || !this.#indexStatus?.getIndex?.()) return true
    return false
  }

  #ensureCacheFresh() {
    const status = this.#indexStatus?.getStatus?.()
    const sig = status ? `${status.indexed}:${status.count}:${status.phase}:${status.updatedAt}` : 'none'
    if (sig !== this.#indexSig) { this.#cache.clear(); this.#indexSig = sig }
  }

  async #encodeQuery(q) {
    const client = this.#indexStatus?.getClient?.()
    if (!client) return null
    try { return await client.encodeQuery(q) } catch { return null }
  }

  /**
   * 结构化检索（供 /api/search 与 memory_recall 复用）。
   * @returns {Promise<{items:object[], tookMs:number, mode:string, degraded:boolean}>}
   */
  async search(q, opts = {}) {
    if (typeof q !== 'string' || !q.trim()) throw new Error('q 必须是非空字符串')
    this.#ensureCacheFresh()
    const key = cacheKey(q, opts)
    const hit = this.#cache.get(key)
    if (hit) return hit

    const t0 = this.#now()
    const degraded = this.#degraded()
    const cfg = this.#recallConfig()
    const mode = effectiveMode(opts.mode ?? cfg.mode, q)
    const effective = degraded ? 'keyword' : mode
    const limit = Math.max(1, Math.min(20, Math.trunc(Number.isFinite(opts.limit) ? opts.limit : cfg.limit)))
    const minScore = Number.isFinite(opts.minScore) ? opts.minScore : 0
    const includeArchived = Boolean(opts.includeArchived)
    const kind = opts.kind === undefined || opts.kind === '' ? undefined : opts.kind

    const all = await this.#readEntries(this.#dataDir, { includeArchived })
    const eligible = all.filter(m => m && (kind === undefined || m.kind === kind) && (includeArchived || m.archiveAt === undefined))

    let vector = []
    let keyword = []
    if (effective !== 'keyword') {
      const qv = await this.#encodeQuery(q)
      const index = this.#indexStatus?.getIndex?.()
      if (qv && index) {
        const eligibleSet = new Set(eligible.map(m => m.id))
        const excludeIds = (index.getIds?.() ?? []).filter(id => !eligibleSet.has(id))
        vector = await index.searchTopK(qv, { k: cfg.candidates, excludeIds })
      }
    }
    if (effective !== 'semantic') {
      const bm25 = new BM25()
      bm25.index(eligible.map(m => ({ id: m.id, title: titleOf(m), text: m.text })))
      keyword = bm25.search(q, { k: cfg.candidates })
    }

    const memories = new Map(eligible.map(m => [m.id, m]))
    const similarity = (a, b) => {
      const index = this.#indexStatus?.getIndex?.()
      if (!index) return 0
      const va = index.getVector?.(a)
      const vb = index.getVector?.(b)
      if (!va || !vb) return 0
      let dot = 0
      for (let i = 0; i < va.length; i += 1) dot += va[i] * vb[i]
      return dot
    }

    const items = rankAndExplain({
      memories,
      vector,
      keyword,
      mode: effective,
      weights: cfg.weights,
      minSemantic: cfg.minSemantic,
      mmrLambda: cfg.mmr,
      limit,
      minScore,
      similarity,
      now: this.#now(),
    })

    const result = { items, tookMs: this.#now() - t0, mode: effective, degraded }
    this.#cache.set(key, result)
    return result
  }

  /**
   * 语义近邻：按 id 返回 top k（排除自身）。
   * @returns {Promise<{items:object[], tookMs:number, degraded:boolean}>}
   */
  async related(id, opts = {}) {
    if (typeof id !== 'string' || !id) throw new Error('id 必须是非空字符串')
    const degraded = this.#degraded()
    const index = this.#indexStatus?.getIndex?.()
    if (!degraded && index) {
      const vec = index.getVector?.(id)
      if (!vec) throw Object.assign(new Error(`记忆不存在或未索引：${id}`), { code: 'not-found' })
      const k = Math.max(1, Math.min(20, Math.trunc(Number.isFinite(opts.k) ? opts.k : 8)))
      const hits = await index.searchTopK(vec, { k: k + 1, excludeIds: [id] })
      const neighbors = hits.filter(h => h.id !== id).slice(0, k)
      const all = await this.#readEntries(this.#dataDir, { includeArchived: true })
      const byId = new Map(all.map(m => [m.id, m]))
      return {
        items: neighbors.map(h => {
          const mem = byId.get(h.id)
          return {
            id: h.id,
            title: titleOf(mem ?? { id: h.id }),
            kind: mem?.kind,
            ts: mem?.ts,
            text: mem?.text ?? '',
            semantic: clamp01(h.score),
            snippet: snippet(mem?.text ?? ''),
          }
        }),
        tookMs: 0,
        degraded: false,
      }
    }
    return { items: [], tookMs: 0, degraded }
  }
}

// ---------- 文本格式化（memory_recall 纯文本输出，阶段文档 §4.5） ----------
const EMPTY_SUGGESTIONS = ['换一种说法', '切到关键词模式', '放宽分类 / 包含归档']

export function formatRecallText(query, result, { explain = false } = {}) {
  const { items, mode, degraded } = result
  if (!items.length) {
    return `【没有找到】「${query}」在记忆库里没有相关内容。可以试试：${EMPTY_SUGGESTIONS.map((s, i) => `${i + 1}. ${s}`).join(' ')}`
  }
  const lines = []
  const hit = items.filter(i => i.matchedTerms?.length).length
  const head = degraded ? '【降级：关键词检索】' : mode === 'keyword' ? '【关键词检索】' : mode === 'semantic' ? '【语义检索】' : '【混合检索】'
  lines.push(`${head}${items.length} 条（命中关键词 ${hit} 条）`)
  items.forEach((item, idx) => {
    const terms = item.matchedTerms?.length ? `命中${quote(item.matchedTerms)}` : '关键词未命中'
    lines.push(`${idx + 1}. [${item.kind}] ${item.title}（留存 ${item.retention.toFixed(2)}；语义 ${item.semantic.toFixed(2)}；${terms}；id=${item.id}）`)
    if (explain) lines.push(`   语义 ${item.semantic.toFixed(2)} / 关键词 ${item.keyword.toFixed(2)} / 留存 ${item.retention.toFixed(2)} / 重要度 ${item.importance.toFixed(2)} → 最终分 ${item.score.toFixed(2)}`)
    lines.push(`   ${item.snippet}`)
  })
  return lines.join('\n')
}
