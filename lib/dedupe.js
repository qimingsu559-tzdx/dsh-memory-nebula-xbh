// lib/dedupe.js — 语义去重（M3 阶段文档 §4.4）
//
// 判定规则（从严）：
// - 余弦 ≥0.92 且 LCS ≥0.55 → merge（自动合并，每次最多 1 条）。
// - 余弦 ≥0.96 但 LCS <0.55 → hint（只提示，不自动合并）。
// - 其余 → none。
// LCS 复用旧引擎口径：去标点/空白/大小写后取前 500 字，滚动 DP 求 LCS 长度，除以较短前缀长度。
//
// 纯逻辑、无 IO、无副作用。

const STRIP_RE = /[\s，。！？、；：""''（）《》【】,.!?;:"'()<>[\]]/gu

export function norm(value) {
  return String(value ?? '').replace(STRIP_RE, '').toLowerCase()
}

/**
 * LCS 长度（滚动 DP，最多 501 个 Uint16，不建 N×N 矩阵）。
 * @param {string[]|string} a
 * @param {string[]|string} b
 */
export function lcsLength(a, b) {
  const as = Array.from(a)
  const bs = Array.from(b)
  if (as.length > bs.length) return lcsLength(bs, as)
  const dp = new Uint16Array(as.length + 1)
  for (const right of bs) {
    let prev = 0
    for (let i = 1; i <= as.length; i += 1) {
      const above = dp[i]
      dp[i] = as[i - 1] === right ? prev + 1 : Math.max(above, dp[i - 1])
      prev = above
    }
  }
  return dp[as.length]
}

/** 归一化 LCS 相似度（0~1）。 */
export function lcsRatio(a, b) {
  const an = Array.from(norm(a))
  const bn = Array.from(norm(b))
  const ap = an.slice(0, 500)
  const bp = bn.slice(0, 500)
  const shorter = Math.min(ap.length, bp.length)
  if (!shorter) return an.join('') === bn.join('') ? 1 : 0
  return lcsLength(ap, bp) / shorter
}

/**
 * 判定合并/提示。
 * @param {string} newText 新正文
 * @param {{id:string, memory:{text?:string}, cosine:number}[]} candidates 按余弦降序
 * @returns {{action:'merge'|'hint'|'none', candidate?:object, cosine?:number, lcs?:number}}
 */
export function decideMerge(newText, candidates, { mergeCos = 0.92, mergeLcs = 0.55, hintCos = 0.96 } = {}) {
  let hint = null
  for (const candidate of candidates ?? []) {
    const cosine = Number.isFinite(candidate?.cosine) ? candidate.cosine : 0
    if (cosine < mergeCos) break // 已按余弦降序，更低的不会满足任何阈值
    const lcs = lcsRatio(newText, candidate?.memory?.text ?? '')
    if (lcs >= mergeLcs) return { action: 'merge', candidate, cosine, lcs }
    if (cosine >= hintCos && !hint) hint = { candidate, cosine, lcs }
  }
  if (hint) return { action: 'hint', ...hint }
  return { action: 'none' }
}

/**
 * 合并两条记忆（保留旧 id、更早时间、boosts 相加；正文取较长者）。
 */
export function mergeMemories(old, incoming) {
  const incomingLonger = Array.from(incoming?.text ?? '').length > Array.from(old?.text ?? '').length
  return {
    ...old,
    text: incomingLonger ? incoming.text : old.text,
    ...(incomingLonger && incoming.title ? { title: incoming.title } : {}),
    boosts: (old.boosts ?? 0) + (incoming.boosts ?? 0),
    ts: Math.min(old.ts ?? Infinity, incoming.ts ?? Infinity),
    createdAt: Math.min(old.createdAt ?? Infinity, incoming.createdAt ?? Infinity),
  }
}
