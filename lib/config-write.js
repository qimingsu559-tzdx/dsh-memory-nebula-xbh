// lib/config-write.js — 配置写入：白名单校验、备份（保留 5 份）、原子写（M6 §4.1）
//
// 规则（docs/interfaces/M6-接口合同.md §3、§4）：
// - PUT 只接受白名单内的嵌套部分对象；未知字段 / 类型错 / 范围错 / 权重和 ≤0 → 整次拒绝（ConfigWriteError('invalid')）。
// - 写前备份 config.json → config.json.bak-<ts>，保留 5 份；临时文件 + rename（走 store.writeAtomic）。
// - 返回公开配置（过滤路径/密钥类字段）；不返回密钥/路径。

import path from 'node:path'
import { readdir, unlink } from 'node:fs/promises'
import { DEFAULT_CONFIG, mergeConfig } from './config.js'
import * as store from './store.js'
import { filePaths } from './paths.js'

/** 配置写入失败/校验失败时抛出的结构化错误。 */
export class ConfigWriteError extends Error {
  constructor(code, details = {}) {
    super(code)
    this.name = 'ConfigWriteError'
    this.code = code
    this.details = details
  }
}

/** 白名单（docs/interfaces/M6-接口合同.md §3）。叶子 = { type }；中间节点 = 普通对象。 */
const WHITELIST = {
  recall: {
    mode: { type: 'enum', values: ['hybrid', 'semantic', 'keyword'] },
    weights: {
      semantic: { type: 'number', min: 0, max: 10 },
      keyword: { type: 'number', min: 0, max: 10 },
      retention: { type: 'number', min: 0, max: 10 },
      importance: { type: 'number', min: 0, max: 10 },
    },
    minSemantic: { type: 'number', min: 0, max: 1 },
    candidates: { type: 'int', min: 1, max: 1000 },
    limit: { type: 'int', min: 1, max: 100 },
    mmr: { type: 'number', min: 0, max: 1 },
  },
  ui: {
    theme: { type: 'enum', values: ['nebula', 'ion', 'amber', 'mono'] },
    hideEntry: { type: 'bool' },
    guideOnEmpty: { type: 'bool' },
    map: {
      autoRotate: { type: 'bool' },
      spin: { type: 'number', min: 0, max: 5 },
      zoomMin: { type: 'number', min: 0.1, max: 1 },
      zoomMax: { type: 'number', min: 1, max: 20 },
      lod: { type: 'enum', values: ['auto', 'low', 'high'] },
      resumeAfterMs: { type: 'int', min: 0, max: 60000 },
    },
  },
  autoMemory: {
    enabled: { type: 'bool' },
    maxPerTurn: { type: 'int', min: 0, max: 50 },
    dailyCap: { type: 'int', min: 0, max: 1000 },
  },
  autoImport: {
    enabled: { type: 'bool' },
    intervalMinutes: { type: 'int', min: 1, max: 10080 },
  },
  autoEmotion: {
    enabled: { type: 'bool' },
  },
  embedding: {
    autoDownload: { type: 'bool' },
    mirror: { type: 'enum', values: ['auto', 'hf-mirror', 'huggingface', 'modelscope'] },
  },
}

const WEIGHTS_KEYS = ['semantic', 'keyword', 'retention', 'importance']

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateLeaf(pathArr, spec, value, errors) {
  const p = pathArr.join('.')
  switch (spec.type) {
    case 'bool':
      if (typeof value !== 'boolean') errors.push({ path: p, reason: '应为布尔值' })
      break
    case 'int':
      if (!Number.isInteger(value)) errors.push({ path: p, reason: '应为整数' })
      else if (spec.min !== undefined && value < spec.min) errors.push({ path: p, reason: `不能小于 ${spec.min}` })
      else if (spec.max !== undefined && value > spec.max) errors.push({ path: p, reason: `不能大于 ${spec.max}` })
      break
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) errors.push({ path: p, reason: '应为数字' })
      else if (spec.min !== undefined && value < spec.min) errors.push({ path: p, reason: `不能小于 ${spec.min}` })
      else if (spec.max !== undefined && value > spec.max) errors.push({ path: p, reason: `不能大于 ${spec.max}` })
      break
    case 'enum':
      if (!spec.values.includes(value)) errors.push({ path: p, reason: `应为 ${spec.values.join(' / ')} 之一` })
      break
    default:
      errors.push({ path: p, reason: '未知字段类型' })
  }
}

function validateNode(patch, spec, pathArr, errors) {
  for (const [key, value] of Object.entries(patch)) {
    const p = [...pathArr, key]
    const s = spec[key]
    if (s === undefined) {
      errors.push({ path: p.join('.'), reason: '未知字段' })
      continue
    }
    if (typeof s.type === 'string') {
      validateLeaf(p, s, value, errors)
    } else if (isPlainObject(s)) {
      if (!isPlainObject(value)) {
        errors.push({ path: p.join('.'), reason: '应为对象' })
        continue
      }
      validateNode(value, s, p, errors)
    } else {
      errors.push({ path: p.join('.'), reason: '未知字段类型' })
    }
  }
}

/**
 * 校验配置补丁。
 * @param {unknown} patch 嵌套部分对象
 * @returns {{ok:boolean, errors:{path:string, reason:string}[]}}
 */
export function validateConfigPatch(patch) {
  const errors = []
  if (!isPlainObject(patch)) {
    return { ok: false, errors: [{ path: '(root)', reason: '补丁应为对象' }] }
  }
  validateNode(patch, WHITELIST, [], errors)
  // 权重专项：四项和须 > 0（M6 §3.3 不允许全 0）
  if (isPlainObject(patch.recall) && isPlainObject(patch.recall.weights)) {
    const w = patch.recall.weights
    const sum = WEIGHTS_KEYS.reduce((acc, k) => acc + (typeof w[k] === 'number' ? w[k] : 0), 0)
    if (sum <= 0) errors.push({ path: 'recall.weights', reason: '四项权重之和须 > 0' })
  }
  return { ok: errors.length === 0, errors }
}

/** 公开配置投影：过滤路径/密钥类字段（personaFile/personaText/import.*）。 */
export function publicConfig(config) {
  const c = structuredClone(config ?? {})
  if (c.ui && typeof c.ui === 'object') {
    delete c.ui.personaFile
    delete c.ui.personaText
  }
  delete c.import
  return c
}

/** 保留最近 5 份 config.json.bak-*，更旧的删除（幂等，失败静默）。 */
async function pruneBackups(configPath) {
  const dir = path.dirname(configPath)
  const base = path.basename(configPath)
  let entries
  try {
    entries = await readdir(dir)
  } catch {
    return
  }
  const baks = entries
    .filter(name => name.startsWith(`${base}.bak-`))
    .sort() // 时间戳字符串，字典序即时间序
  while (baks.length > 5) {
    const oldest = baks.shift()
    await unlink(path.join(dir, oldest)).catch(() => {})
  }
}

/**
 * 校验 → 备份（保留 5 份）→ 原子写 → 返回公开配置 + 备份文件名。
 * @param {string} dataDir 数据目录
 * @param {unknown} patch 白名单内的嵌套部分对象
 * @returns {Promise<{config:object, backup?:string}>}
 * @throws {ConfigWriteError} 校验失败（code 'invalid'）
 */
export async function writeConfig(dataDir, patch) {
  const check = validateConfigPatch(patch)
  if (!check.ok) throw new ConfigWriteError('invalid', { errors: check.errors })

  const fp = filePaths(dataDir)
  const stored = await store.readJson(fp.config).catch(() => undefined)
  const merged = mergeConfig(DEFAULT_CONFIG, stored ?? {})
  const next = mergeConfig(merged, patch)

  let backup
  try {
    backup = await store.backupFile(fp.config)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  await pruneBackups(fp.config)
  await store.writeAtomic(fp.config, next)

  return { config: publicConfig(next), backup: backup ? path.basename(backup) : undefined }
}
