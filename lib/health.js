// lib/health.js — 健康检查五类 + 单项修复（M6 §3.2 维护·健康检查）
//
// 只读检查 + 保守修复：不自动删数据；修复动作逐项确认（docs/interfaces/M6-接口合同.md §5）。
// 五类：orphan-vectors / missing-vectors / duplicate-candidates / archive-conflict / corrupt-files。

import { filePaths } from './paths.js'
import * as store from './store.js'
import { validateMemories } from './validate.js'
import { pairKey, readDismissed } from './dedupe-dismissed.js'

const CHECK_LABELS = {
  'orphan-vectors': '孤立向量',
  'missing-vectors': '缺失向量',
  'duplicate-candidates': '重复候选',
  'archive-conflict': '归档冲突',
  'corrupt-files': '损坏文件',
}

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

async function safeReadJson(p) {
  try {
    return { value: await store.readJson(p), error: null }
  } catch (error) {
    return { value: undefined, error }
  }
}

/**
 * 运行五项健康检查（只读，不写、不删）。
 * @param {{ dataDir: string, index?: { getIds?: Function, getVector?: Function } }} opts
 * @returns {Promise<{checks:{id:string,label:string,status:'ok'|'warn'|'error',detail:string}[], degraded:boolean}>}
 */
export async function runHealthCheck({ dataDir, index }) {
  const fp = filePaths(dataDir)
  const [memRes, arcRes, cfgRes] = await Promise.all([
    safeReadJson(fp.memories),
    safeReadJson(fp.archive),
    safeReadJson(fp.config),
  ])

  const memList = Array.isArray(memRes.value) ? memRes.value : []
  const arcList = Array.isArray(arcRes.value) ? arcRes.value : []
  const memIds = new Set(memList.map(m => m?.id).filter(id => typeof id === 'string'))
  const arcIds = new Set(arcList.map(m => m?.id).filter(id => typeof id === 'string'))
  const allIds = [...new Set([...memIds, ...arcIds])]
  const indexIds = typeof index?.getIds === 'function' ? new Set(index.getIds() ?? []) : null

  const checks = []

  // 1. 孤立向量：索引里有、主库+归档都没有
  if (indexIds) {
    const orphans = [...indexIds].filter(id => !memIds.has(id) && !arcIds.has(id))
    checks.push({
      id: 'orphan-vectors', label: CHECK_LABELS['orphan-vectors'],
      status: orphans.length ? 'warn' : 'ok',
      detail: orphans.length ? `索引里有 ${orphans.length} 个向量在记忆中不存在` : '无孤立向量',
    })
  } else {
    checks.push({ id: 'orphan-vectors', label: CHECK_LABELS['orphan-vectors'], status: 'ok', detail: '索引未就绪，跳过' })
  }

  // 2. 缺失向量：主库+归档有、索引没有
  if (indexIds) {
    const missing = allIds.filter(id => !indexIds.has(id))
    checks.push({
      id: 'missing-vectors', label: CHECK_LABELS['missing-vectors'],
      status: missing.length ? 'warn' : 'ok',
      detail: missing.length ? `${missing.length} 条记忆缺少向量` : '无缺失向量',
    })
  } else {
    checks.push({ id: 'missing-vectors', label: CHECK_LABELS['missing-vectors'], status: 'warn', detail: '索引未就绪，全部记忆缺向量' })
  }

  // 3. 重复候选：主库内余弦 ≥0.92 的对数（O(n²)，n>2000 跳过全量比对）。
  // 口径与检索台「去重建议」一致：只看主库、同样 0.92，并跳过用户在去重建议里点过「跳过」的 id 对。
  if (indexIds && memIds.size <= 2000) {
    const mainIds = [...memIds]
    const dismissed = await readDismissed(dataDir)
    let pairs = 0
    let skipped = 0
    const vecs = mainIds.map(id => (typeof index?.getVector === 'function' ? index.getVector(id) : undefined))
    for (let i = 0; i < mainIds.length; i += 1) {
      for (let j = i + 1; j < mainIds.length; j += 1) {
        if (cosineOf(vecs[i], vecs[j]) < 0.92) continue
        const key = pairKey(mainIds[i], mainIds[j])
        if (key && dismissed.has(key)) skipped += 1
        else pairs += 1
      }
    }
    const skippedNote = skipped ? `（另有 ${skipped} 对已跳过）` : ''
    checks.push({
      id: 'duplicate-candidates', label: CHECK_LABELS['duplicate-candidates'],
      status: pairs ? 'warn' : 'ok',
      detail: pairs ? `${pairs} 对相似度 ≥0.92${skippedNote}` : (skipped ? `无待处理的重复候选${skippedNote}` : '无重复候选'),
    })
  } else {
    checks.push({ id: 'duplicate-candidates', label: CHECK_LABELS['duplicate-candidates'], status: 'ok', detail: '索引未就绪或条目过多，跳过' })
  }

  // 4. 归档冲突：同一 id 同时出现在主库与归档
  const conflicts = [...memIds].filter(id => arcIds.has(id))
  checks.push({
    id: 'archive-conflict', label: CHECK_LABELS['archive-conflict'],
    status: conflicts.length ? 'error' : 'ok',
    detail: conflicts.length ? `${conflicts.length} 个 id 同时在主库和归档` : '无归档冲突',
  })

  // 5. 损坏文件：解析失败 / 顶层类型错 / 校验失败
  const corrupt = []
  if (memRes.error) corrupt.push('memories.json 解析失败')
  else if (memRes.value === undefined) corrupt.push('memories.json 不存在')
  else if (!Array.isArray(memRes.value)) corrupt.push('memories.json 顶层不是数组')
  else {
    const v = validateMemories(memRes.value)
    if (!v.ok) corrupt.push(`memories.json 校验失败（${v.errors.length} 处）`)
  }
  if (arcRes.error) corrupt.push('archive.json 解析失败')
  else if (arcRes.value !== undefined && !Array.isArray(arcRes.value)) corrupt.push('archive.json 顶层不是数组')
  if (cfgRes.error) corrupt.push('config.json 解析失败')
  checks.push({
    id: 'corrupt-files', label: CHECK_LABELS['corrupt-files'],
    status: corrupt.length ? 'error' : 'ok',
    detail: corrupt.length ? corrupt.join('；') : '文件完好',
  })

  return { checks, degraded: checks.some(c => c.status !== 'ok') }
}

/**
 * 单项修复（保守：不自动删数据）。
 * @param {{ dataDir: string, id: string, indexStatus?: { rebuild?: Function, repair?: Function } }} opts
 * @returns {Promise<{fixed:boolean, detail:string}>}
 */
export async function runHealthFix({ id, indexStatus }) {
  if (id === 'missing-vectors') {
    if (typeof indexStatus?.repair !== 'function') return { fixed: false, detail: '索引服务不可用' }
    const r = await indexStatus.repair()
    return r?.accepted === false
      ? { fixed: false, detail: `补洞未执行：${r.reason ?? 'busy'}` }
      : { fixed: true, detail: '已触发补洞' }
  }
  if (id === 'orphan-vectors') {
    if (typeof indexStatus?.rebuild !== 'function') return { fixed: false, detail: '索引服务不可用' }
    const r = await indexStatus.rebuild()
    return r?.accepted === false
      ? { fixed: false, detail: `重建未执行：${r.reason ?? 'busy'}` }
      : { fixed: true, detail: '已触发重建' }
  }
  if (id === 'corrupt-files') return { fixed: false, detail: '损坏文件需手动处理：备份当前目录后重建或从备份恢复' }
  if (id === 'duplicate-candidates') return { fixed: false, detail: '请到检索台·去重建议手动合并' }
  if (id === 'archive-conflict') return { fixed: false, detail: '请手动检查主库与归档的重复 id' }
  return { fixed: false, detail: '未知检查项' }
}
