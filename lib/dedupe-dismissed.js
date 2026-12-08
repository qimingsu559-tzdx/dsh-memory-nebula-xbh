// lib/dedupe-dismissed.js — 去重建议「跳过」的持久化
//
// 预览每次现算，跳过只留在客户端状态里，切页/刷新后会重新出现。
// 这里把被跳过的 id 对写进 <dataDir>/dedupe-dismissed.json（字符串数组），
// 预览时过滤掉。键按 id 字典序拼成 "a|b"，与传入顺序无关。

import path from 'node:path'
import { readJson, writeAtomic } from './store.js'

/** 跳过的候选对文件名（与 memories.json 同目录）。 */
export const DISMISSED_FILE = 'dedupe-dismissed.json'

/** 上限：超出时保留最新 N 个键，避免文件无限增长。 */
export const MAX_DISMISSED = 2000

export function dismissedPath(dataDir) {
  return path.join(dataDir, DISMISSED_FILE)
}

/** 与顺序无关的候选对键；非法输入返回空串。 */
export function pairKey(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b || a === b) return ''
  return a < b ? a + '|' + b : b + '|' + a
}

/** 读取已跳过的键集合；文件缺失/损坏按空处理。 */
export async function readDismissed(dataDir) {
  const raw = await readJson(dismissedPath(dataDir)).catch(() => undefined)
  const list = Array.isArray(raw) ? raw : []
  return new Set(list.filter(key => typeof key === 'string' && key.includes('|')))
}

/** 记录一次跳过；返回写入的键。 */
export async function addDismissed(dataDir, a, b) {
  const key = pairKey(a, b)
  if (!key) throw new Error('ids 需为两个不同的记忆 id')
  const set = await readDismissed(dataDir)
  set.add(key)
  await writeAtomic(dismissedPath(dataDir), [...set].slice(-MAX_DISMISSED))
  return key
}

/** 过滤掉已跳过的候选对（pairs 形如 { ids: [a, b] }）。 */
export function filterDismissed(pairs, dismissed) {
  if (!Array.isArray(pairs) || !(dismissed instanceof Set) || !dismissed.size) return pairs
  return pairs.filter(pair => {
    const ids = pair && Array.isArray(pair.ids) ? pair.ids : []
    const key = pairKey(ids[0], ids[1])
    return !key || !dismissed.has(key)
  })
}
