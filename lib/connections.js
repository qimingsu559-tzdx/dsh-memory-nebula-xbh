// lib/connections.js — 记忆「连接数」的唯一口径。
//
// 定义：两条记忆之间的余弦相似度 ≥ CONNECTION_MIN_COS 就算有连接。
// 一条记忆的连接数 = 与它有连接的其他记忆条数；星图只为这些对画线。
// 详情面板的「连接数」和星图连边都从这里取数，保证两处一致。

/** 有连接的最低余弦。低于它的只算“像”，不算“连着”。 */
export const CONNECTION_MIN_COS = 0.75

/** 余弦；向量通常已归一化，这里仍按范数算，避免脏数据放大。 */
function cosine(a, b) {
  const n = Math.min(a.length, b.length)
  let dot = 0
  let na = 0
  let nb = 0
  for (let k = 0; k < n; k += 1) {
    dot += a[k] * b[k]
    na += a[k] * a[k]
    nb += b[k] * b[k]
  }
  if (na === 0 || nb === 0) return 0
  return dot / Math.sqrt(na * nb)
}

/**
 * 所有有连接的点对。
 * @param {{id:string, vector:Float32Array|number[]}[]} entries
 * @param {{minCos?:number}} [opts]
 * @returns {{a:string, b:string, cos:number}[]}
 */
export function connectionPairs(entries, opts = {}) {
  const list = Array.isArray(entries) ? entries : []
  const minCos = Number.isFinite(opts.minCos) ? opts.minCos : CONNECTION_MIN_COS
  const pairs = []
  for (let i = 0; i < list.length; i += 1) {
    const left = list[i]
    if (!left || typeof left.id !== 'string' || !left.vector) continue
    for (let j = i + 1; j < list.length; j += 1) {
      const right = list[j]
      if (!right || typeof right.id !== 'string' || !right.vector) continue
      const cos = cosine(left.vector, right.vector)
      if (cos >= minCos) pairs.push({ a: left.id, b: right.id, cos })
    }
  }
  return pairs
}

/**
 * 单条记忆的连接数（详情面板用，O(n·d)）。
 * @param {string} id
 * @param {{id:string, vector:Float32Array|number[]}[]} entries
 * @param {{minCos?:number}} [opts]
 * @returns {number}
 */
export function connectionDegreeFor(id, entries, opts = {}) {
  const list = Array.isArray(entries) ? entries : []
  const minCos = Number.isFinite(opts.minCos) ? opts.minCos : CONNECTION_MIN_COS
  const self = list.find((entry) => entry && entry.id === id)
  if (!self || !self.vector) return 0
  let count = 0
  for (const other of list) {
    if (!other || other.id === id || !other.vector) continue
    if (cosine(self.vector, other.vector) >= minCos) count += 1
  }
  return count
}
