// lib/map3d.js — M5b 3D 布局：PCA、k-means、c-TF-IDF 标签、kNN 图、二跳、缓存
//
// 接口合同：docs/interfaces/M5b-接口合同.md §3 / §6（v1.0 冻结，不得自行改签名）。
// 约定：
// - 纯函数部分无 IO、无随机（种子固定），同一输入逐位一致（合同 §3.1 / §6）。
// - MapLayout 负责缓存 IO：<dataDir>/cache/map.json（filePaths(dir).mapCache），写盘走 store.writeAtomic。
// - 只 import 合同 §3 白名单：lib/store.js、lib/paths.js、node:crypto。
//
// 数据形状（合同 §3.1，nodeCluster 为 Lead 补充字段）：
//   positions = { [id]: [x,y,z] }
//   nodeCluster = { [id]: clusterId }
//   clusters  = [{ id, label, words, count, center:[x,y,z], representativeId }]
//   edges     = [[aId, bId, cos], ...]
//   labels    = { [clusterId]: string[] }

import { createHash } from 'node:crypto'
import { connectionPairs, CONNECTION_MIN_COS } from './connections.js'
import { filePaths } from './paths.js'
import { readJson, writeAtomic, writeTextAtomic } from './store.js'

/** 布局模型名（合同 §3.1 冻结）。 */
const MODEL = 'bge-small-zh-v1.5'
/** 布局半径（合同 §3.1 冻结）。 */
const RADIUS = 1
/** 黄金角：2π / φ²，用于球面局部偏移（阶段文档 §4.1）。 */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
/** 簇内局部偏移半径区间（阶段文档 §4.1 冻结：0.06–0.16）。 */
const MIN_LOCAL_RADIUS = 0.06
const MAX_LOCAL_RADIUS = 0.16
/** 默认随机种子（合同 §3.1 冻结：k-means 种子 42）。 */
const DEFAULT_SEED = 42
/** 幂迭代上限；达到收敛阈值会提前退出（确定性，与机器无关）。 */
const PCA_MAX_ITER = 28
/** k-means 轮数（合同 §3.1 冻结：20 轮）。 */
const KMEANS_ROUNDS = 20
/** n ≤ 该值时 kNN 走精确两两比较；更大规模走确定性 LSH 候选（见 buildKNNGraph 注释）。 */
const EXACT_KNN_GUARD = 1500
/** LSH 签名位数（12 位 → 4096 桶，够 10k 规模，且候选召回可接受）。 */
const LSH_BITS = 12
/** 连边算法版本：改算法时递增，让旧 cache/map.json 失效。 */
const EDGE_REV = 3
/** 每个节点的最大候选数，限定大库 kNN 的时间上界。 */
const LSH_CANDIDATE_CAP = 128

// ---------------------------------------------------------------------------
// 基础工具（纯函数）
// ---------------------------------------------------------------------------

/** mulberry32：确定性 32 位 PRNG，返回 [0,1)。 */
function mulberry32(seed) {
  let state = seed >>> 0
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 规范化种子：非法值退回 42。 */
function normalizeSeed(seed) {
  return Number.isFinite(seed) ? (Math.floor(seed) >>> 0) : (DEFAULT_SEED >>> 0)
}

/** 均匀 [-1,1) 随机单位方向（未归一化，调用方自行归一化）。 */
function seededVector(dim, rng) {
  const vec = new Float64Array(dim)
  for (let d = 0; d < dim; d += 1) vec[d] = rng() * 2 - 1
  return vec
}

/** 就地正交化：vec -= Σ (vec·comp) comp。 */
function orthogonalize(vec, components) {
  for (const comp of components) {
    let dot = 0
    for (let d = 0; d < vec.length; d += 1) dot += vec[d] * comp[d]
    if (dot !== 0) {
      for (let d = 0; d < vec.length; d += 1) vec[d] -= dot * comp[d]
    }
  }
}

/** 就地归一化，返回原长度；零向量返回 0。 */
function normalizeInPlace(vec) {
  let sum = 0
  for (let d = 0; d < vec.length; d += 1) sum += vec[d] * vec[d]
  const norm = Math.sqrt(sum)
  if (!(norm > 1e-12)) return 0
  for (let d = 0; d < vec.length; d += 1) vec[d] /= norm
  return norm
}

/** 中文二元字组 / 拉丁词(≥2) / 数字串；口径与 lib/bm25.js tokenize 一致（合同 §3.1）。 */
const HAN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
const LETTER_RE = /[a-z\u00c0-\u00ff]/
const DIGIT_RE = /[0-9]/

function charKind(ch) {
  if (HAN_RE.test(ch)) return 'han'
  if (DIGIT_RE.test(ch)) return 'digit'
  if (LETTER_RE.test(ch)) return 'letter'
  return 'other'
}

/**
 * c-TF-IDF 用分词（只读复刻 lib/bm25.js 口径，合同 §3 不允许 import bm25.js）。
 * @param {string} text
 * @returns {string[]}
 */
function tokenizeForLabels(text) {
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

/** 字符串比较（codepoint 升序，不依赖 locale，保证跨环境确定性）。 */
function compareToken(a, b) {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

// ---------------------------------------------------------------------------
// PCA（合同 §3.1）
// ---------------------------------------------------------------------------

/**
 * 512 维向量集合 → 前 3 主成分投影。
 *
 * 实现：中心化后对协方差算子做幂迭代（每轮算 X v 再算 Xᵀ(X v)，等价于
 * 在隐式协方差矩阵上迭代，避免构造 d×d 矩阵），每个主成分做 Gram-Schmidt
 * 正交化；初始方向由固定种子 PRNG 给出，迭代次数与收敛阈值固定，因此结果
 * 逐位确定（合同 §6「位置逐位一致」）。
 *
 * @param {string[]} ids id 列表（与 vectors 对齐；此处仅用于长度校验）
 * @param {Float32Array[]} vectors 已 L2 归一化的向量（与 ids 对齐）
 * @param {{seed?:number, maxIter?:number}} [opts]
 * @returns {{components: Float32Array[], projected: Float32Array}} components 为 3 个
 *   长度 dim 的单位向量；projected 为行优先 Float32Array(n*3)，每个主成分缩放到 [-1,1]
 */
export function pca3(ids, vectors, opts = {}) {
  const list = Array.isArray(vectors) ? vectors : []
  const n = list.length
  const dim = n > 0 && list[0] ? list[0].length : 512
  const components = [new Float32Array(dim), new Float32Array(dim), new Float32Array(dim)]
  const projected = new Float32Array(n * 3)
  if (n === 0) return { components, projected }

  const seed = normalizeSeed(opts.seed)
  const maxIter = Number.isInteger(opts.maxIter) && opts.maxIter > 0 ? opts.maxIter : PCA_MAX_ITER

  // 均值（中心化用；逐位确定的累加顺序：按向量顺序、按维度顺序）
  const mean = new Float64Array(dim)
  for (let i = 0; i < n; i += 1) {
    const vec = list[i]
    for (let d = 0; d < dim; d += 1) mean[d] += vec[d]
  }
  for (let d = 0; d < dim; d += 1) mean[d] /= n

  for (let c = 0; c < 3; c += 1) {
    const rng = mulberry32((seed + c * 7919) >>> 0)
    const previous = components.slice(0, c)
    let v = seededVector(dim, rng)
    orthogonalize(v, previous)
    if (normalizeInPlace(v) === 0) {
      // 退化输入：退回标准基（逐个尝试，仍然确定），保证主成分不为零向量。
      for (let attempt = 0; attempt < dim; attempt += 1) {
        const basis = new Float64Array(dim)
        basis[(c + attempt) % dim] = 1
        orthogonalize(basis, previous)
        if (normalizeInPlace(basis) > 0) { v = basis; break }
      }
    }

    let prevNorm = 0
    for (let iter = 0; iter < maxIter; iter += 1) {
      const scores = new Float64Array(n)
      let meanDotV = 0
      for (let d = 0; d < dim; d += 1) meanDotV += mean[d] * v[d]
      let sumScores = 0
      for (let i = 0; i < n; i += 1) {
        const vec = list[i]
        let dot = 0
        for (let d = 0; d < dim; d += 1) dot += vec[d] * v[d]
        const w = dot - meanDotV
        scores[i] = w
        sumScores += w
      }
      // u = Σ w_i (x_i - mean) = Σ w_i x_i - mean * Σ w_i
      const u = new Float64Array(dim)
      for (let i = 0; i < n; i += 1) {
        const w = scores[i]
        if (w === 0) continue
        const vec = list[i]
        for (let d = 0; d < dim; d += 1) u[d] += w * vec[d]
      }
      for (let d = 0; d < dim; d += 1) u[d] -= mean[d] * sumScores
      orthogonalize(u, previous)
      const norm = normalizeInPlace(u)
      if (norm === 0) break
      v = u
      if (prevNorm > 0 && Math.abs(norm - prevNorm) / norm < 1e-7) break
      prevNorm = norm
    }

    // 符号规范化：绝对值最大的分量取正，消除幂迭代的符号任意性。
    let maxIndex = 0
    let maxAbs = 0
    for (let d = 0; d < dim; d += 1) {
      const abs = Math.abs(v[d])
      if (abs > maxAbs) { maxAbs = abs; maxIndex = d }
    }
    if (v[maxIndex] < 0) {
      for (let d = 0; d < dim; d += 1) v[d] = -v[d]
    }
    const comp = new Float32Array(dim)
    comp.set(v)
    components[c] = comp

    // 投影到该主成分：dot(x_i - mean, comp)
    let meanDotComp = 0
    for (let d = 0; d < dim; d += 1) meanDotComp += mean[d] * comp[d]
    let componentMax = 0
    for (let i = 0; i < n; i += 1) {
      const vec = list[i]
      let dot = 0
      for (let d = 0; d < dim; d += 1) dot += vec[d] * comp[d]
      const value = dot - meanDotComp
      projected[i * 3 + c] = value
      if (Math.abs(value) > componentMax) componentMax = Math.abs(value)
    }
    // 缩放到 [-1,1]（合同 §3.1）
    if (componentMax > 0) {
      for (let i = 0; i < n; i += 1) projected[i * 3 + c] /= componentMax
    }
  }

  return { components, projected }
}

// ---------------------------------------------------------------------------
// k-means（合同 §3.1）
// ---------------------------------------------------------------------------

/** 点到质心的平方距离。 */
function squaredDistance(points, i, centroids, c) {
  const dx = points[i * 3] - centroids[c * 3]
  const dy = points[i * 3 + 1] - centroids[c * 3 + 1]
  const dz = points[i * 3 + 2] - centroids[c * 3 + 2]
  return dx * dx + dy * dy + dz * dz
}

/**
 * k-means++ 初始化 + Lloyd 迭代（种子 42、20 轮，合同 §3.1）。
 * @param {Float32Array} points 行优先 n*3
 * @param {number} k 簇数（会被夹到 [1, n]）
 * @param {{seed?:number, rounds?:number}} [opts]
 * @returns {{assignments: Int32Array, centroids: Float32Array}}
 */
export function kmeans(points, k, opts = {}) {
  const n = Math.floor(points.length / 3)
  const requested = Number.isFinite(k) ? Math.floor(k) : 1
  const kk = Math.max(1, Math.min(requested, Math.max(1, n)))
  const assignments = new Int32Array(n)
  const centroids = new Float32Array(kk * 3)
  if (n === 0) return { assignments, centroids }

  const seed = normalizeSeed(opts.seed)
  const rounds = Number.isInteger(opts.rounds) && opts.rounds > 0 ? opts.rounds : KMEANS_ROUNDS
  const rng = mulberry32(seed)

  // ---- k-means++ 初始化 ----
  const chosen = []
  const chosenSet = new Set()
  const d2 = new Float64Array(n)
  d2.fill(Infinity)
  const distToPoint = (i, j) => {
    const dx = points[i * 3] - points[j * 3]
    const dy = points[i * 3 + 1] - points[j * 3 + 1]
    const dz = points[i * 3 + 2] - points[j * 3 + 2]
    return dx * dx + dy * dy + dz * dz
  }

  const pickFirst = Math.min(n - 1, Math.floor(rng() * n))
  chosen.push(pickFirst)
  chosenSet.add(pickFirst)
  for (let i = 0; i < n; i += 1) d2[i] = distToPoint(i, pickFirst)

  while (chosen.length < kk) {
    let total = 0
    for (let i = 0; i < n; i += 1) total += d2[i]
    let pick = -1
    if (total <= 0) {
      // 剩余点都与已选质心重合：按最小未选下标补齐，保证 k 个质心。
      for (let i = 0; i < n; i += 1) {
        if (!chosenSet.has(i)) { pick = i; break }
      }
      if (pick < 0) break
    } else {
      let target = rng() * total
      for (let i = 0; i < n; i += 1) {
        target -= d2[i]
        if (target <= 0) { pick = i; break }
      }
      if (pick < 0) pick = n - 1
      if (chosenSet.has(pick)) {
        // 浮点边界：退化为扫描第一个未选且 d2>0 的点。
        pick = -1
        for (let i = 0; i < n; i += 1) {
          if (!chosenSet.has(i) && d2[i] > 0) { pick = i; break }
        }
        if (pick < 0) break
      }
    }
    chosen.push(pick)
    chosenSet.add(pick)
    for (let i = 0; i < n; i += 1) {
      const dist = distToPoint(i, pick)
      if (dist < d2[i]) d2[i] = dist
    }
  }

  // 初始化质心
  for (let c = 0; c < chosen.length; c += 1) {
    const index = chosen[c]
    centroids[c * 3] = points[index * 3]
    centroids[c * 3 + 1] = points[index * 3 + 1]
    centroids[c * 3 + 2] = points[index * 3 + 2]
  }
  // 若 kk > chosen.length（重复点导致提前退出），复制最后一个质心补齐。
  for (let c = chosen.length; c < kk; c += 1) {
    centroids[c * 3] = centroids[0]
    centroids[c * 3 + 1] = centroids[1]
    centroids[c * 3 + 2] = centroids[2]
  }

  // ---- Lloyd 迭代 ----
  for (let round = 0; round < rounds; round += 1) {
    let changed = false
    for (let i = 0; i < n; i += 1) {
      let best = 0
      let bestDist = squaredDistance(points, i, centroids, 0)
      for (let c = 1; c < kk; c += 1) {
        const dist = squaredDistance(points, i, centroids, c)
        if (dist < bestDist) { bestDist = dist; best = c } // 同距保留较小簇号
      }
      if (assignments[i] !== best) {
        assignments[i] = best
        changed = true
      }
    }
    const counts = new Int32Array(kk)
    const sums = new Float64Array(kk * 3)
    for (let i = 0; i < n; i += 1) {
      const c = assignments[i]
      counts[c] += 1
      sums[c * 3] += points[i * 3]
      sums[c * 3 + 1] += points[i * 3 + 1]
      sums[c * 3 + 2] += points[i * 3 + 2]
    }
    for (let c = 0; c < kk; c += 1) {
      if (counts[c] === 0) continue // 空簇保留原质心（确定性）
      centroids[c * 3] = sums[c * 3] / counts[c]
      centroids[c * 3 + 1] = sums[c * 3 + 1] / counts[c]
      centroids[c * 3 + 2] = sums[c * 3 + 2] / counts[c]
    }
    if (!changed) break
  }

  return { assignments, centroids }
}

// ---------------------------------------------------------------------------
// c-TF-IDF 标签（合同 §3.1）
// ---------------------------------------------------------------------------

/**
 * 每簇 top 3 词（c-TF-IDF）。中文二元字组 / 拉丁词 / 数字，口径同 bm25。
 * 空簇或无有效词时返回空数组（由 buildLayout 回退「星区 N」）。
 * @param {string[]} texts 与 assignments 对齐
 * @param {Int32Array} assignments 每个文本所属簇
 * @param {number} k 簇数
 * @returns {string[][]} 长度 k
 */
export function ctfidfLabels(texts, assignments, k) {
  const kk = Number.isFinite(k) ? Math.max(0, Math.floor(k)) : 0
  const labels = Array.from({ length: kk }, () => [])
  const list = Array.isArray(texts) ? texts : []
  if (kk === 0 || list.length === 0) return labels

  const tf = Array.from({ length: kk }, () => new Map())
  const clusterTotals = new Float64Array(kk)
  const globalFreq = new Map()
  const n = Math.min(list.length, assignments.length)
  for (let i = 0; i < n; i += 1) {
    const c = assignments[i]
    if (!(c >= 0 && c < kk)) continue
    const tokens = tokenizeForLabels(list[i])
    const map = tf[c]
    for (const token of tokens) {
      map.set(token, (map.get(token) ?? 0) + 1)
      clusterTotals[c] += 1
      globalFreq.set(token, (globalFreq.get(token) ?? 0) + 1)
    }
  }

  let totalTerms = 0
  for (let c = 0; c < kk; c += 1) totalTerms += clusterTotals[c]
  const averageTerms = totalTerms > 0 ? totalTerms / kk : 0

  for (let c = 0; c < kk; c += 1) {
    const map = tf[c]
    if (map.size === 0) continue
    const scored = []
    for (const [token, count] of map) {
      const freq = globalFreq.get(token) ?? 0
      if (freq <= 0) continue
      const score = count * Math.log(1 + averageTerms / freq)
      scored.push([token, score])
    }
    scored.sort((a, b) => (b[1] - a[1]) || compareToken(a[0], b[0]))
    labels[c] = scored.slice(0, 3).map(entry => entry[0])
  }
  return labels
}

// ---------------------------------------------------------------------------
// kNN 图（合同 §3.1）
// ---------------------------------------------------------------------------

/** 余弦相似度（预计算范数；零向量返回 0）。 */
function cosineOf(a, b, dim, normA, normB) {
  if (!(normA > 0) || !(normB > 0)) return 0
  let dot = 0
  for (let d = 0; d < dim; d += 1) dot += a[d] * b[d]
  const cos = dot / (normA * normB)
  if (cos > 1) return 1
  if (cos < -1) return -1
  return cos
}

/** 余弦保留 6 位小数：缓存可读、跨次序列化稳定，同时不影响 ≥minCos 判定语义。 */
function roundCos(cos) {
  return Math.round(cos * 1e6) / 1e6
}

/** 建 LSH 签名与桶（随机超平面，确定性种子）。 */
function buildLsh(vectors, dim, n) {
  const rng = mulberry32(DEFAULT_SEED)
  const planes = new Float32Array(LSH_BITS * dim)
  for (let i = 0; i < planes.length; i += 1) planes[i] = rng() < 0.5 ? -1 : 1
  const codes = new Uint16Array(n)
  const buckets = new Map()
  for (let i = 0; i < n; i += 1) {
    const vec = vectors[i]
    if (!vec || vec.length !== dim) {
      codes[i] = 0
      let invalid = buckets.get(0)
      if (!invalid) { invalid = []; buckets.set(0, invalid) }
      invalid.push(i)
      continue
    }
    let code = 0
    for (let b = 0; b < LSH_BITS; b += 1) {
      const base = b * dim
      let dot = 0
      for (let d = 0; d < dim; d += 1) dot += planes[base + d] * vec[d]
      if (dot > 0) code |= 1 << b
    }
    codes[i] = code
    let list = buckets.get(code)
    if (!list) { list = []; buckets.set(code, list) }
    list.push(i)
  }
  return { codes, buckets }
}

/** 收集单个节点的大库候选（同桶 + 汉明 1/2 桶 + 兜底采样），上限 LSH_CANDIDATE_CAP。 */
function gatherCandidates(codes, buckets, i, n, k) {
  const code = codes[i]
  const cap = Math.max(k * 8, LSH_CANDIDATE_CAP)
  const candidates = new Set()
  const addBucket = (bucketCode) => {
    const list = buckets.get(bucketCode)
    if (!list) return false
    for (const j of list) {
      if (j === i) continue
      candidates.add(j)
      if (candidates.size >= cap) return true
    }
    return false
  }
  let full = addBucket(code)
  for (let b = 0; b < LSH_BITS && !full; b += 1) full = addBucket(code ^ (1 << b))
  for (let b1 = 0; b1 < LSH_BITS && !full; b1 += 1) {
    for (let b2 = b1 + 1; b2 < LSH_BITS && !full; b2 += 1) {
      full = addBucket(code ^ (1 << b1) ^ (1 << b2))
    }
  }
  const floor = Math.max(k * 4, 8)
  if (candidates.size < floor) {
    const rng = mulberry32((DEFAULT_SEED + i * 104729) >>> 0)
    let guard = 0
    while (candidates.size < floor && guard < k * 16) {
      guard += 1
      const j = Math.floor(rng() * n)
      if (j >= 0 && j < n && j !== i) candidates.add(j)
    }
  }
  return candidates
}

/**
 * kNN 图：每个节点保留余弦最大的 k 个邻居（cos ≥ minCos）。
 *
 * n ≤ EXACT_KNN_GUARD 时精确两两比较；更大规模用 12 位随机超平面 LSH
 * （同桶 + 汉明 1/2 桶 + 固定种子兜底采样）收集候选后精确校验余弦，
 * 复杂度约 O(n · cap · dim)，保证 10k 规模的构建时间可控。这是一种
 * 近似：超大库可能漏掉少量真实近邻（见交付说明的已知风险）。
 *
 * @param {Float32Array[]} vectors 已 L2 归一化（未归一化也能算）
 * @param {{k?:number, minCos?:number}} [opts]
 * @returns {{edges: [number, number, number][], adj: Map<number, number[]>}}
 *   edges 为有向 i→j（同一对可能只出现一次方向）；adj 同样是有向邻接（每个节点 ≤ k）。
 */
export function buildKNNGraph(vectors, { k = 6, minCos = 0.5 } = {}) {
  const list = Array.isArray(vectors) ? vectors : []
  const n = list.length
  const edges = []
  const adj = new Map()
  if (n === 0) return { edges, adj }
  const dim = list[0] ? list[0].length : 0
  const maxNeighbors = Math.max(0, Math.min(Number.isFinite(k) ? Math.floor(k) : 6, n - 1))
  if (maxNeighbors === 0 || dim === 0) {
    for (let i = 0; i < n; i += 1) adj.set(i, [])
    return { edges, adj }
  }
  const threshold = Number.isFinite(minCos) ? minCos : 0.5

  const norms = new Float32Array(n)
  for (let i = 0; i < n; i += 1) {
    const vec = list[i]
    let sum = 0
    if (vec && vec.length === dim) {
      for (let d = 0; d < dim; d += 1) sum += vec[d] * vec[d]
    }
    norms[i] = Math.sqrt(sum)
  }

  const lsh = n > EXACT_KNN_GUARD ? buildLsh(list, dim, n) : undefined

  for (let i = 0; i < n; i += 1) {
    const source = list[i]
    if (!source || source.length !== dim) {
      adj.set(i, [])
      continue
    }
    const candidates = []
    if (lsh) {
      for (const j of gatherCandidates(lsh.codes, lsh.buckets, i, n, maxNeighbors)) {
        if (!list[j] || list[j].length !== dim) continue
        const cos = cosineOf(source, list[j], dim, norms[i], norms[j])
        if (cos >= threshold) candidates.push([j, cos])
      }
    } else {
      for (let j = 0; j < n; j += 1) {
        if (j === i || !list[j] || list[j].length !== dim) continue
        const cos = cosineOf(source, list[j], dim, norms[i], norms[j])
        if (cos >= threshold) candidates.push([j, cos])
      }
    }
    candidates.sort((a, b) => (b[1] - a[1]) || (a[0] - b[0]))
    const picked = candidates.slice(0, maxNeighbors)
    const neighbors = []
    for (const [j, cos] of picked) {
      neighbors.push(j)
      edges.push([i, j, roundCos(cos)])
    }
    adj.set(i, neighbors)
  }

  return { edges, adj }
}

// ---------------------------------------------------------------------------
// 二跳与查询重心（合同 §3.1）
// ---------------------------------------------------------------------------

/** 取邻接表里的邻居数组（防御非 Map / 非数组）。 */
function neighborsOf(adjById, id) {
  if (!adjById || typeof adjById.get !== 'function') return []
  const list = adjById.get(id)
  return Array.isArray(list) ? list : []
}

/**
 * 二跳邻居：返回「一跳 ∪ 二跳」的 id（去重、不含 seedIds 自身）。
 * 顺序：先按 seed 顺序与邻接顺序展开一跳，再对被展开的一跳顺序展开二跳。
 * @param {Map<string, string[]>} adjById
 * @param {string[]} seedIds
 * @returns {string[]}
 */
export function twoHop(adjById, seedIds) {
  const seeds = Array.isArray(seedIds) ? seedIds : []
  const seen = new Set(seeds)
  const result = []

  const firstHop = []
  for (const seed of seeds) {
    for (const id of neighborsOf(adjById, seed)) {
      if (seen.has(id)) continue
      seen.add(id)
      firstHop.push(id)
      result.push(id)
    }
  }
  for (const id of firstHop) {
    for (const next of neighborsOf(adjById, id)) {
      if (seen.has(next)) continue
      seen.add(next)
      result.push(next)
    }
  }
  return result
}

/**
 * 查询点：命中节点位置的加权重心（权重 = importance）。
 * @param {{[id:string]: number[]}} positions
 * @param {string[]} hitIds
 * @param {{[id:string]: number}} [importanceById] 缺省 / 非法权重按 1 处理
 * @returns {[number, number, number]|null} 无命中返回 null
 */
export function queryCentroid(positions, hitIds, importanceById) {
  const hits = Array.isArray(hitIds) ? hitIds : []
  let sx = 0
  let sy = 0
  let sz = 0
  let sum = 0
  let count = 0
  for (const id of hits) {
    const point = positions?.[id]
    if (!Array.isArray(point) || point.length !== 3) continue
    if (!point.every(value => Number.isFinite(value))) continue
    const raw = importanceById?.[id]
    const weight = Number.isFinite(raw) ? Math.max(0, raw) : 1
    sx += point[0] * weight
    sy += point[1] * weight
    sz += point[2] * weight
    sum += weight
    count += 1
  }
  if (count === 0) return null
  if (!(sum > 0)) {
    // 权重全为 0：退化为等权重心，避免返回 NaN。
    sx = 0; sy = 0; sz = 0
    for (const id of hits) {
      const point = positions?.[id]
      if (!Array.isArray(point) || point.length !== 3) continue
      sx += point[0]; sy += point[1]; sz += point[2]
    }
    return [sx / count, sy / count, sz / count]
  }
  return [sx / sum, sy / sum, sz / sum]
}

// ---------------------------------------------------------------------------
// 布局主函数（合同 §3.1）
// ---------------------------------------------------------------------------

/** layoutVersion：sha256 hex of `${model}\n${count}\n${checksum}`（合同 §3.1 / §6）。 */
function layoutVersionOf(count, checksum) {
  const hex = createHash('sha256').update(`${MODEL}\n${count}\n${checksum}`, 'utf8').digest('hex')
  return `sha256:${hex}`
}

/** 黄金角球面单位方向（按簇内排名分布，确定性）。 */
function goldenDirection(rank, total) {
  const y = 1 - 2 * ((rank + 0.5) / Math.max(1, total))
  const rho = Math.sqrt(Math.max(0, 1 - y * y))
  const theta = rank * GOLDEN_ANGLE
  return [Math.cos(theta) * rho, y, Math.sin(theta) * rho]
}

/** 由内存对象取用于 c-TF-IDF 的文本（标题 + 正文）。 */
function textOfMemory(memory) {
  if (!memory) return ''
  const title = typeof memory.title === 'string' ? memory.title.trim() : ''
  const text = typeof memory.text === 'string' ? memory.text : ''
  if (title && text) return `${title}\n${text}`
  return title || text
}

/**
 * 3D 布局主函数（确定性）。
 * @param {object} input
 * @param {string[]} input.ids
 * @param {Float32Array[]} input.vectors
 * @param {string[]} [input.texts]
 * @param {{seed?:number, kNN?:number, minCos?:number, k?:number,
 *   manifestChecksum?:string, pcaIter?:number}} [input.opts]
 * @returns {{layoutVersion:string, model:string, count:number, radius:number,
 *   positions:{[id:string]:number[]}, nodeCluster:{[id:string]:number},
 *   clusters:Array<object>, edges:Array<[string,string,number]>,
 *   labels:{[clusterId:string]:string[]}}}
 */
export function buildLayout({ ids, vectors, texts, opts = {} } = {}) {
  const idList = Array.isArray(ids) ? ids : []
  const vectorList = Array.isArray(vectors) ? vectors : []
  const textList = Array.isArray(texts) ? texts : []
  const n = Math.min(idList.length, vectorList.length)
  const checksum = typeof opts.manifestChecksum === 'string' && opts.manifestChecksum
    ? opts.manifestChecksum
    : 'no-index'
  const layoutVersion = layoutVersionOf(n, checksum)

  if (n === 0) {
    return {
      layoutVersion, model: MODEL, count: 0, radius: RADIUS, edgeRev: EDGE_REV,
      positions: {}, nodeCluster: {}, clusters: [], edges: [], labels: {},
    }
  }

  const seed = normalizeSeed(opts.seed)
  const pca = pca3(idList, vectorList, { seed, maxIter: opts.pcaIter })
  const clusterCount = clampClusterCount(n, opts.k)
  const { assignments, centroids } = kmeans(pca.projected, clusterCount, { seed, rounds: KMEANS_ROUNDS })
  const labelsByCluster = ctfidfLabels(
    Array.from({ length: n }, (_, i) => textList[i] ?? ''),
    assignments,
    clusterCount,
  )

  // 逐簇成员与簇心
  const members = Array.from({ length: clusterCount }, () => [])
  for (let i = 0; i < n; i += 1) members[assignments[i]].push(i)

  const positions = {}
  const nodeCluster = {}
  const clusters = []
  const labels = {}
  for (let c = 0; c < clusterCount; c += 1) {
    const centerX = centroids[c * 3]
    const centerY = centroids[c * 3 + 1]
    const centerZ = centroids[c * 3 + 2]
    const words = labelsByCluster[c] ?? []
    const clusterMembers = members[c]
    // 按到质心距离升序（同距按下标升序）决定局部偏移半径：越靠外半径越大。
    const ranked = clusterMembers
      .map(index => ({
        index,
        dist: (pca.projected[index * 3] - centerX) ** 2
          + (pca.projected[index * 3 + 1] - centerY) ** 2
          + (pca.projected[index * 3 + 2] - centerZ) ** 2,
      }))
      .sort((a, b) => (a.dist - b.dist) || (a.index - b.index))

    for (let rank = 0; rank < ranked.length; rank += 1) {
      const { index } = ranked[rank]
      const direction = goldenDirection(rank, ranked.length)
      const ratio = ranked.length > 1 ? rank / (ranked.length - 1) : 0.5
      const localRadius = MIN_LOCAL_RADIUS + (MAX_LOCAL_RADIUS - MIN_LOCAL_RADIUS) * ratio
      positions[idList[index]] = [
        centerX + direction[0] * localRadius,
        centerY + direction[1] * localRadius,
        centerZ + direction[2] * localRadius,
      ]
      nodeCluster[idList[index]] = c
    }

    const representativeIndex = ranked.length > 0 ? ranked[0].index : -1
    clusters.push({
      id: c,
      label: words.length > 0 ? words.join(' ') : `星区 ${c}`,
      words,
      count: ranked.length,
      center: [centerX, centerY, centerZ],
      representativeId: representativeIndex >= 0 ? idList[representativeIndex] : null,
    })
    labels[c] = words
  }

  // 连边按「连接数」的唯一口径：两点余弦 ≥ CONNECTION_MIN_COS 就有连接，
  // 详情里的连接数就是这个点在这张图里的度数；没有连接的点之间不画线。
  // 大库（>EXACT_KNN_GUARD）先用 kNN 收候选，避免全量两两比较。
  const minCos = Number.isFinite(opts.minCos) ? opts.minCos : CONNECTION_MIN_COS
  const edges = []
  if (n <= EXACT_KNN_GUARD) {
    const entries = idList.slice(0, n).map((id, i) => ({ id, vector: vectorList[i] }))
    for (const pair of connectionPairs(entries, { minCos })) {
      edges.push([pair.a, pair.b, pair.cos])
    }
  } else {
    const graph = buildKNNGraph(vectorList.slice(0, n), { k: 64, minCos })
    const seen = new Map()
    for (const [i, j, cos] of graph.edges) {
      if (i === j) continue
      const key = i < j ? `${i}:${j}` : `${j}:${i}`
      const prev = seen.get(key)
      if (prev === undefined || cos > prev) seen.set(key, cos)
    }
    for (const [key, cos] of seen) {
      const [i, j] = key.split(':').map(Number)
      const a = idList[i]
      const b = idList[j]
      if (typeof a !== 'string' || typeof b !== 'string' || a === b) continue
      edges.push([a, b, cos])
    }
  }

  return {
    layoutVersion,
    model: MODEL,
    count: n,
    radius: RADIUS,
    edgeRev: EDGE_REV,
    positions,
    nodeCluster,
    clusters,
    edges,
    labels,
  }
}

/** 簇数：n≤10 → 1（合同 §3.1，避免空簇）；否则 clamp(round(sqrt(n/6)), 4, min(24, n))。 */
function clampClusterCount(n, requested) {
  if (n <= 10) return 1
  if (Number.isFinite(requested)) {
    return Math.max(1, Math.min(Math.floor(requested), Math.min(24, n)))
  }
  const raw = Math.round(Math.sqrt(n / 6))
  return Math.max(4, Math.min(24, raw, n))
}

// ---------------------------------------------------------------------------
// MapLayout：缓存 IO（合同 §3.2 / §6）
// ---------------------------------------------------------------------------

/** 降级结果（索引缺失 / 无向量，合同 §3.2：不抛错）。 */
function degradedResult() {
  return {
    degraded: true,
    layoutVersion: '',
    model: MODEL,
    count: 0,
    radius: RADIUS,
    positions: {},
    nodeCluster: {},
    clusters: [],
    edges: [],
    labels: {},
  }
}

/** 缓存对象 → 返回给调用方的布局结果（补齐缺省字段）。 */
function fromCache(cache) {
  return {
    degraded: false,
    layoutVersion: cache.layoutVersion,
    model: cache.model,
    edgeRev: EDGE_REV,
    count: cache.count,
    radius: Number.isFinite(cache.radius) ? cache.radius : RADIUS,
    positions: cache.positions ?? {},
    nodeCluster: cache.nodeCluster ?? {},
    clusters: Array.isArray(cache.clusters) ? cache.clusters : [],
    edges: Array.isArray(cache.edges) ? cache.edges : [],
    labels: cache.labels ?? {},
  }
}

/**
 * 布局缓存与构建入口。
 *
 * 缓存命中判定（合同 §6）：layoutVersion / model / count 三项一致才复用
 * <dataDir>/cache/map.json；否则用 buildLayout 重算并原子写回。
 * index 缺失或没有任何向量时返回 `{ degraded: true, ...空 }`，不抛错。
 */
export class MapLayout {
  #dataDir
  #logger
  #cache = null

  /**
   * @param {{dataDir:string, logger?:{info?:Function, warn?:Function, error?:Function}}} opts
   */
  constructor({ dataDir, logger } = {}) {
    if (typeof dataDir !== 'string' || !dataDir) throw new TypeError('MapLayout: dataDir 必填')
    this.#dataDir = dataDir
    this.#logger = logger ?? {}
  }

  /** 缓存文件路径：<dataDir>/cache/map.json。 */
  get cachePath() {
    return filePaths(this.#dataDir).mapCache
  }

  /**
   * 取缓存或重建布局。
   * @param {{memories?:object[], index?:object, opts?:object}} input
   * @returns {Promise<object>} 布局结果 + degraded 标志
   */
  async getOrBuild({ memories, index, opts = {} } = {}) {
    const memoryList = Array.isArray(memories) ? memories.filter(memory => memory && typeof memory.id === 'string') : []
    const memoryById = new Map(memoryList.map(memory => [memory.id, memory]))
    const indexIds = this.#safeIndexIds(index)
    if (indexIds.length === 0 && memoryList.length === 0) return degradedResult()

    // 主库顺序优先（memories），否则退回索引顺序；只保留索引里有的 id，并去重。
    const indexSet = new Set(indexIds)
    const orderedIds = memoryList.length > 0
      ? memoryList.map(memory => memory.id)
      : indexIds
    const seenIds = new Set()
    const candidateIds = orderedIds.filter((id) => {
      if (!indexSet.has(id) || seenIds.has(id)) return false
      seenIds.add(id)
      return true
    })
    if (candidateIds.length === 0) {
      // index 缺失：若 memory 存在但 indexIds 为空，仍按降级处理。
      return degradedResult()
    }

    const checksum = await this.#resolveChecksum(index)
    let count = candidateIds.length
    let layoutVersion = layoutVersionOf(count, checksum)

    if (this.#isMemoryHit(layoutVersion, count)) return this.#cache

    const diskCache = await this.#readCache()
    if (this.#isCacheHit(diskCache, layoutVersion, count)) {
      this.#cache = fromCache(diskCache)
      return this.#cache
    }

    // 真正需要重算：按顺序抓向量（getVector 每次返回副本，命中路径不会走到这里）。
    const ids = []
    const vectors = []
    const texts = []
    let expectedDim = 0
    for (const id of candidateIds) {
      let vector
      try {
        vector = typeof index?.getVector === 'function' ? index.getVector(id) : undefined
      } catch (error) {
        this.#log('warn', `map3d: getVector(${id}) 失败：${error?.message ?? error}`)
        vector = undefined
      }
      if (!vector || typeof vector.length !== 'number' || vector.length === 0) continue
      if (expectedDim === 0) expectedDim = vector.length
      if (vector.length !== expectedDim) {
        // 维度不一致的脏行直接跳过，避免 PCA 读到 undefined 产 NaN。
        this.#log('warn', `map3d: ${id} 向量维度 ${vector.length} ≠ ${expectedDim}，跳过`)
        continue
      }
      ids.push(id)
      vectors.push(vector)
      texts.push(textOfMemory(memoryById.get(id)))
    }

    if (ids.length === 0) return degradedResult()

    if (ids.length !== count) {
      // getIds 与 getVector 不一致（并发删改）：按实际可用向量重算版本并再查一次缓存。
      count = ids.length
      layoutVersion = layoutVersionOf(count, checksum)
      if (this.#isCacheHit(diskCache, layoutVersion, count)) {
        this.#cache = fromCache(diskCache)
        return this.#cache
      }
    }

    let layout
    try {
      layout = buildLayout({
        ids, vectors, texts,
        opts: { ...opts, manifestChecksum: checksum },
      })
    } catch (error) {
      this.#log('error', `map3d: 布局构建失败：${error?.message ?? error}`)
      return degradedResult()
    }

    const result = { ...layout, degraded: false }
    this.#cache = result
    await this.#writeCache(layout)
    return result
  }

  /**
   * 清空内存缓存并让磁盘缓存失效（测试 / 索引重建后调用，幂等）。
   *
   * 说明：合同 §3 的 import 白名单不含 node:fs，无法 unlink；这里把
   * cache/map.json 写成空文件，读取时 JSON 解析失败即视为未命中，下一次
   * getOrBuild 会重建并覆盖。
   * @returns {Promise<void>}
   */
  async invalidate() {
    this.#cache = null
    try {
      await writeTextAtomic(this.cachePath, '')
    } catch (error) {
      this.#log('warn', `map3d: 清理缓存失败：${error?.message ?? error}`)
    }
  }

  #isMemoryHit(layoutVersion, count) {
    return Boolean(this.#cache)
      && this.#cache.layoutVersion === layoutVersion
      && this.#cache.model === MODEL
      && this.#cache.count === count
      && this.#cache.edgeRev === EDGE_REV
  }

  #isCacheHit(cache, layoutVersion, count) {
    return Boolean(cache) && typeof cache === 'object'
      && cache.layoutVersion === layoutVersion
      && cache.model === MODEL
      && cache.count === count
      && cache.edgeRev === EDGE_REV
  }

  async #readCache() {
    try {
      return await readJson(this.cachePath)
    } catch (error) {
      this.#log('warn', `map3d: 缓存不可用，将重建：${error?.message ?? error}`)
      return undefined
    }
  }

  async #writeCache(layout) {
    const payload = {
      layoutVersion: layout.layoutVersion,
      model: layout.model,
      count: layout.count,
      edgeRev: layout.edgeRev,
      createdAt: Date.now(),
      radius: layout.radius,
      positions: layout.positions,
      nodeCluster: layout.nodeCluster ?? {},
      clusters: layout.clusters,
      edges: layout.edges,
      labels: layout.labels,
    }
    try {
      await writeAtomic(this.cachePath, payload)
    } catch (error) {
      // 缓存写失败不影响本帧结果：下次请求重算即可。
      this.#log('warn', `map3d: 缓存写入失败：${error?.message ?? error}`)
    }
  }

  #safeIndexIds(index) {
    if (!index || typeof index.getIds !== 'function') return []
    try {
      const ids = index.getIds()
      return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : []
    } catch (error) {
      this.#log('warn', `map3d: getIds 失败：${error?.message ?? error}`)
      return []
    }
  }

  /**
   * 从 index 解析 manifest.checksum（contract: manifest 可为属性、函数，
   * 或 VectorIndex 的 manifestPath 文件）。拿不到时用 'no-index'。
   */
  async #resolveChecksum(index) {
    if (!index || typeof index !== 'object') return 'no-index'
    const direct = index.manifest
    if (direct && typeof direct === 'object' && typeof direct.checksum === 'string') {
      return direct.checksum
    }
    try {
      if (typeof direct === 'function') {
        const manifest = await direct()
        if (manifest && typeof manifest.checksum === 'string') return manifest.checksum
      }
      if (typeof index.manifestPath === 'string' && index.manifestPath) {
        const manifest = await readJson(index.manifestPath)
        if (manifest && typeof manifest.checksum === 'string') return manifest.checksum
      }
    } catch (error) {
      this.#log('warn', `map3d: 读取 manifest 失败：${error?.message ?? error}`)
    }
    return 'no-index'
  }

  #log(level, message) {
    const handler = this.#logger?.[level]
    if (typeof handler === 'function') {
      try { handler.call(this.#logger, message) } catch { /* 日志失败不影响主流程 */ }
    }
  }
}
