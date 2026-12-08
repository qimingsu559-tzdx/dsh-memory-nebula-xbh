// lib/bm25.js — BM25 关键词通道（M3 阶段文档 §4.1）
//
// 分词规则（冻结）：
// - 中文：连续汉字切成二元字组；单个汉字序列保留单字（单字查询不退化成空）。
// - 拉丁：连续字母转小写，长度 ≥2 才保留（单个字母丢弃）。
// - 数字：完整数字串作为一个 token 保留。
// - 其它（标点 / 空白 / emoji / 全角符号）作为分隔符，不产出 token。
// - 字段权重：标题 2.0，正文 1.0；k1=1.2，b=0.75。
// - 文档长度按「加权 token 数」（标题 token ×2 + 正文 token ×1）；全库平均长度缓存。
//
// 纯逻辑、无 IO、无副作用；可被 lib/search.js 与测试直接 import。

const HAN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
const LETTER_RE = /[a-z\u00c0-\u00ff]/
const DIGIT_RE = /[0-9]/

/** 字符类别：han / letter / digit / other（other = 分隔符）。 */
function charKind(ch) {
  if (HAN_RE.test(ch)) return 'han'
  if (DIGIT_RE.test(ch)) return 'digit'
  if (LETTER_RE.test(ch)) return 'letter'
  return 'other'
}

/**
 * 分词：中文二元字组 / 拉丁词(≥2) / 数字串。
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  const tokens = []
  const chars = Array.from(String(text ?? '').toLowerCase())
  let kind = null
  let run = []

  const flush = () => {
    if (!run.length) return
    if (kind === 'han') {
      if (run.length === 1) tokens.push(run[0])
      else for (let i = 0; i < run.length - 1; i += 1) tokens.push(run[i] + run[i + 1])
    } else if (kind === 'letter') {
      if (run.length >= 2) tokens.push(run.join(''))
    } else if (kind === 'digit') {
      tokens.push(run.join(''))
    }
    run = []
  }

  for (const ch of chars) {
    const k = charKind(ch)
    if (k !== kind) { flush(); kind = k }
    run.push(ch)
  }
  flush()
  return tokens
}

/**
 * BM25 索引与打分。
 * - index(docs)：docs = [{ id, title, text }]；title 可为空串。
 * - search(query, { k, excludeIds })：→ [{ id, score, matched }]，按原始 BM25 分降序，
 *   matched = 命中的查询 token（去重，用于 explain）。
 */
export class BM25 {
  #k1
  #b
  #titleWeight
  #bodyWeight
  #docs = new Map()
  #postings = new Map()
  #avgdl = 0

  constructor(opts = {}) {
    this.#k1 = opts.k1 ?? 1.2
    this.#b = opts.b ?? 0.75
    this.#titleWeight = opts.titleWeight ?? 2.0
    this.#bodyWeight = opts.bodyWeight ?? 1.0
  }

  /** 已索引文档数。 */
  get docCount() { return this.#docs.size }

  /** 全库平均文档长度（加权 token 数）。 */
  get avgdl() { return this.#avgdl }

  /** 重置全部索引状态（内存引用直接替换，无外部资源）。 */
  clear() {
    this.#docs = new Map()
    this.#postings = new Map()
    this.#avgdl = 0
  }

  /**
   * 建立索引。重复调用会整体重建（覆盖旧索引）。
   * @param {{id:string, title?:string, text:string}[]} docs
   */
  index(docs) {
    this.clear()
    let totalLen = 0
    for (const doc of docs ?? []) {
      if (!doc || typeof doc.id !== 'string') continue
      const titleTokens = tokenize(doc.title ?? '')
      const bodyTokens = tokenize(doc.text ?? '')
      // 加权词频与加权长度
      const termFreq = new Map()
      const add = (term, weight) => termFreq.set(term, (termFreq.get(term) ?? 0) + weight)
      for (const t of titleTokens) add(t, this.#titleWeight)
      for (const t of bodyTokens) add(t, this.#bodyWeight)
      const length = this.#titleWeight * titleTokens.length + this.#bodyWeight * bodyTokens.length
      this.#docs.set(doc.id, { length, termFreq })
      totalLen += length
      for (const [term, tf] of termFreq) {
        let posting = this.#postings.get(term)
        if (!posting) { posting = new Map(); this.#postings.set(term, posting) }
        posting.set(doc.id, tf)
      }
    }
    this.#avgdl = this.#docs.size > 0 ? totalLen / this.#docs.size : 0
  }

  /**
   * 打分（原始 BM25 分，未归一化）。
   * @param {string} query
   * @param {{k?:number, excludeIds?:Iterable<string>}} [opts]
   * @returns {{id:string, score:number, matched:string[]}[]}
   */
  search(query, opts = {}) {
    const k = opts.k ?? 50
    const exclude = new Set(opts.excludeIds ?? [])
    const n = this.#docs.size
    const avgdl = this.#avgdl || 1
    const scores = new Map()
    const matched = new Map()

    // 查询 token 去重（同词只算一次）
    const seen = new Set()
    for (const term of tokenize(query)) {
      if (seen.has(term)) continue
      seen.add(term)
      const posting = this.#postings.get(term)
      if (!posting || posting.size === 0) continue
      const df = posting.size
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5))
      for (const [docId, tf] of posting) {
        if (exclude.has(docId)) continue
        const doc = this.#docs.get(docId)
        if (!doc) continue
        const denom = tf + this.#k1 * (1 - this.#b + this.#b * (doc.length / avgdl))
        const contrib = idf * (tf * (this.#k1 + 1)) / denom
        scores.set(docId, (scores.get(docId) ?? 0) + contrib)
        let set = matched.get(docId)
        if (!set) { set = new Set(); matched.set(docId, set) }
        set.add(term)
      }
    }

    const out = [...scores.entries()].map(([id, score]) => ({
      id,
      score,
      matched: [...(matched.get(id) ?? [])],
    }))
    out.sort((a, b) => b.score - a.score)
    return out.slice(0, Math.max(0, k))
  }
}
