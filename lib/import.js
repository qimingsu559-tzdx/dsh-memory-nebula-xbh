// lib/import.js — M6 导入服务（接口合同 §6，签名已冻结）
//
// 职责：把外部内容（JSON / Markdown / 逐行文本）解析成 M1 口径的记忆条目，
//       与主库去重后预览或提交（备份 → 合并 → 原子写）。
//
// 边界（合同 §6）：
// - 只 import lib/store.js、lib/validate.js、lib/paths.js（本实现未用到 node:path）。
// - 不改来源文件、不触发索引、不写日志（模块内无 console）。
//
// M8b：source='qq-bridge' 时按桥接目录只读解析（lib/bridge-import.js）：
//       保留来源 ts/createdAt/who/title/origin/boosts/emotion/heat，id 仍用内容 hash；
//       桥接目录缺失时 preview/commit 返回 missing=true，不写盘、不抛错。
//
// 导入口径：
// - 每条 id = `m-imp-` + sha256Hex(text) 前 16 位十六进制（内容稳定 → id 稳定）。
// - text 超过 2000 字时按码点截断到 2000 字（且不超过 2000 个 UTF-16 单元，不拆代理对），
//   截断不报错、原样保留其余内容；空 text 交给 validateMemory 判失败。
// - kind 默认「对话」；heat 默认 2；emotion 默认 []；boosts 默认 0；
//   ts 与 createdAt 一律用本次导入的 now（不做时间戳迁移）。
// - 校验失败只进 errors（{ index, reason }），不影响同批其他条目。

import { collectBridge, resolveBridgeRoot } from './bridge-import.js'
import { filePaths } from './paths.js'
import { backupFile, readJson, sha256Hex, writeAtomic } from './store.js'
import { validateMemory } from './validate.js'

/** 导入条目 id 前缀（与库内手工 id 区分）。 */
const IMPORT_ID_PREFIX = 'm-imp-'

/** validate.js 冻结的单条 text 上限。 */
const MAX_TEXT_LENGTH = 2000

const DEFAULT_KIND = '对话'
const DEFAULT_HEAT = 2
const DEFAULT_BOOSTS = 0

/**
 * 按码点截断 text，保证结果不超过 max 个 UTF-16 单元（因此也满足 validate.js 的 length ≤ 2000）。
 * @param {unknown} text
 * @param {number} [max=2000]
 * @returns {string}
 */
function truncateText(text, max = MAX_TEXT_LENGTH) {
  if (typeof text !== 'string') return ''
  if (text.length <= max) return text
  let out = ''
  let units = 0
  for (const char of text) {
    if (units + char.length > max) break
    out += char
    units += char.length
  }
  return out
}

/** 内容 hash → 稳定导入 id。 */
function importId(text) {
  return `${IMPORT_ID_PREFIX}${sha256Hex(text).slice(0, 16)}`
}

/**
 * 单条来源对象 → 候选条目（不校验）。
 * 只采纳 text/kind/heat/emotion/boosts；id/ts/createdAt 一律重算，避免来源 id 冲突与时间戳漂移。
 * @param {unknown} raw
 * @param {number} now
 * @returns {object|undefined} 非对象返回 undefined
 */
function candidateOf(raw, now) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const text = truncateText(raw.text)
  return {
    id: importId(text),
    text,
    kind: typeof raw.kind === 'string' && raw.kind.length > 0 ? raw.kind : DEFAULT_KIND,
    ts: now,
    heat: raw.heat === undefined ? DEFAULT_HEAT : raw.heat,
    emotion: raw.emotion === undefined ? [] : raw.emotion,
    boosts: raw.boosts === undefined ? DEFAULT_BOOSTS : raw.boosts,
    createdAt: now,
  }
}

/** 一行/一段纯文本 → 候选条目（默认字段全走 candidateOf）。 */
function candidateOfText(text, now) {
  return candidateOf({ text }, now)
}

/** 校验候选条目；成功返回 item，失败返回一句话 reason。 */
function acceptCandidate(raw, index, now) {
  const candidate = candidateOf(raw, now)
  if (candidate === undefined) return { error: { index, reason: '条目不是对象' } }
  const validation = validateMemory(candidate, index)
  if (validation.length > 0) {
    const reason = validation.map(entry => `${entry.field}: ${entry.reason}`).join('；')
    return { error: { index, reason } }
  }
  return { item: candidate }
}

/** 逐条收集 JSON 来源数组。 */
function collectRawItems(list, now) {
  const items = []
  const errors = []
  for (let index = 0; index < list.length; index += 1) {
    const result = acceptCandidate(list[index], index, now)
    if (result.error) errors.push(result.error)
    else items.push(result.item)
  }
  return { items, errors }
}

/**
 * 解析 JSON 导入文本（纯函数，无 IO）。
 * 顶层为数组，或 `{ entries: [...] }`；每条独立校验，失败进 errors 不影响其余条目。
 * JSON 本体解析失败时返回一条 index:-1 的 error。
 * @param {string} text
 * @param {number} [now=Date.now()] 注入时钟（ts/createdAt）
 * @returns {{items: object[], errors: Array<{index:number, reason:string}>}}
 */
export function parseJsonImport(text, now = Date.now()) {
  let json
  try {
    json = JSON.parse(text)
  } catch (error) {
    return { items: [], errors: [{ index: -1, reason: `JSON 解析失败：${error?.message ?? String(error)}` }] }
  }
  let list
  if (Array.isArray(json)) list = json
  else if (Array.isArray(json?.entries)) list = json.entries
  else return { items: [], errors: [{ index: -1, reason: '顶层应为数组或 { entries: [...] }' }] }
  return collectRawItems(list, now)
}

/**
 * 解析 Markdown 导入文本（纯函数，无 IO）。
 * 以 `## ` 标题分条：每个标题到下一个 `## ` 之间为一条，text 含标题行；无 `## ` 标题则整篇一条。
 * 第一个 `## ` 之前的内容（如总标题/前言）不属于任何条目，按合同不导入。
 * @param {string} text
 * @param {number} [now=Date.now()]
 * @returns {{items: object[], errors: Array<{index:number, reason:string}>}}
 */
export function parseMarkdownImport(text, now = Date.now()) {
  const source = typeof text === 'string' ? text : ''
  const lines = source.split(/\r?\n/)
  const starts = []
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].startsWith('## ')) starts.push(index)
  }

  const items = []
  const errors = []
  if (starts.length === 0) {
    const whole = source.trim()
    if (whole.length === 0) return { items, errors }
    const candidate = candidateOfText(whole, now)
    const validation = validateMemory(candidate, 0)
    if (validation.length > 0) {
      errors.push({ index: 0, reason: validation.map(entry => `${entry.field}: ${entry.reason}`).join('；') })
    } else {
      items.push(candidate)
    }
    return { items, errors }
  }

  for (let i = 0; i < starts.length; i += 1) {
    const end = i + 1 < starts.length ? starts[i + 1] : lines.length
    const segment = lines.slice(starts[i], end).join('\n').trim()
    if (segment.length === 0) continue
    const candidate = candidateOfText(segment, now)
    const validation = validateMemory(candidate, i)
    if (validation.length > 0) {
      errors.push({ index: i, reason: validation.map(entry => `${entry.field}: ${entry.reason}`).join('；') })
    } else {
      items.push(candidate)
    }
  }
  return { items, errors }
}

/**
 * 解析逐行文本（纯函数，无 IO）：每个非空行（trim 后）一条。
 * @param {string} text
 * @param {number} [now=Date.now()]
 * @returns {{items: object[], errors: Array<{index:number, reason:string}>}}
 */
export function parseTextImport(text, now = Date.now()) {
  const source = typeof text === 'string' ? text : ''
  const lines = source.split(/\r?\n/)
  const items = []
  const errors = []
  let index = 0
  for (const line of lines) {
    const content = line.trim()
    if (content.length === 0) continue
    const candidate = candidateOfText(content, now)
    const validation = validateMemory(candidate, index)
    if (validation.length > 0) {
      errors.push({ index, reason: validation.map(entry => `${entry.field}: ${entry.reason}`).join('；') })
    } else {
      items.push(candidate)
    }
    index += 1
  }
  return { items, errors }
}

/**
 * 桥接条目 → 候选记忆（qq-bridge 专用）。
 * 保留来源 ts/createdAt/who/title/origin/boosts/emotion/heat；id 仍按内容 hash。
 * @param {unknown} raw
 * @param {number} now
 * @returns {object|undefined} 非对象返回 undefined
 */
function bridgeCandidateOf(raw, now) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const text = truncateText(raw.text)
  const ts = Number.isFinite(raw.ts) ? raw.ts : now
  const candidate = {
    id: importId(text),
    text,
    kind: typeof raw.kind === 'string' && raw.kind.length > 0 ? raw.kind : DEFAULT_KIND,
    ts,
    heat: [1, 2, 3].includes(raw.heat) ? raw.heat : DEFAULT_HEAT,
    emotion: Array.isArray(raw.emotion) ? raw.emotion : [],
    boosts: Number.isInteger(raw.boosts) && raw.boosts >= 0 ? raw.boosts : DEFAULT_BOOSTS,
    createdAt: ts,
  }
  if (typeof raw.who === 'string' && raw.who.length > 0) candidate.who = raw.who
  if (typeof raw.title === 'string' && raw.title.length > 0) candidate.title = raw.title
  if (raw.origin !== null && typeof raw.origin === 'object' && !Array.isArray(raw.origin)) {
    candidate.origin = raw.origin
  }
  return candidate
}

/** 桥接条目逐条校验；坏条目进 errors，不影响同批其他条目。 */
function parseBridgeEntries(entries, now) {
  const list = Array.isArray(entries) ? entries : []
  const items = []
  const errors = []
  for (let index = 0; index < list.length; index += 1) {
    const candidate = bridgeCandidateOf(list[index], now)
    if (candidate === undefined) {
      errors.push({ index, reason: '条目不是对象' })
      continue
    }
    const validation = validateMemory(candidate, index)
    if (validation.length > 0) {
      const reason = validation.map(entry => entry.field + ': ' + entry.reason).join('；')
      errors.push({ index, reason })
    } else {
      items.push(candidate)
    }
  }
  return { items, errors }
}

/** 裸数组或旧版 `{ entries: [...] }` 信封 → 数组；其他情况按空数组。 */
function entriesOf(json) {
  if (Array.isArray(json)) return json
  if (Array.isArray(json?.entries)) return json.entries
  return []
}

/** 读主库现有条目；文件不存在视为空库（沿用 store.readJson 口径）。 */
async function readExisting(dataDir) {
  return entriesOf(await readJson(filePaths(dataDir).memories))
}

/**
 * 与现有主库去重（纯函数）。
 * - text 完全相同 或 id 相同即重复；
 * - 同批导入内部重复也判为重复（existingId 指向先出现的那条），避免写出重复 id；
 * - kinds 按全部 items 的 kind 计数（含重复项），kind 以实际值为准。
 * @param {object[]} items 待导入条目
 * @param {object[]|{entries: object[]}} existing 主库现有条目
 * @returns {{fresh: object[], duplicates: Array<{item: object, existingId: string}>, kinds: Record<string, number>}}
 */
export function diffImport(items, existing) {
  const incoming = Array.isArray(items) ? items : []
  const current = entriesOf(existing)

  const ids = new Map()
  const texts = new Map()
  for (const item of current) {
    if (item === null || typeof item !== 'object') continue
    if (typeof item.id === 'string' && item.id.length > 0 && !ids.has(item.id)) ids.set(item.id, item.id)
    if (typeof item.text === 'string' && !texts.has(item.text)) texts.set(item.text, item.id)
  }

  const fresh = []
  const duplicates = []
  const kinds = {}
  const seenIds = new Map()
  const seenTexts = new Map()

  for (const item of incoming) {
    if (item === null || typeof item !== 'object') continue
    if (typeof item.kind === 'string' && item.kind.length > 0) {
      kinds[item.kind] = (kinds[item.kind] ?? 0) + 1
    }

    let existingId
    if (typeof item.id === 'string' && ids.has(item.id)) existingId = ids.get(item.id)
    else if (typeof item.text === 'string' && texts.has(item.text)) existingId = texts.get(item.text)
    else if (typeof item.id === 'string' && seenIds.has(item.id)) existingId = seenIds.get(item.id)
    else if (typeof item.text === 'string' && seenTexts.has(item.text)) existingId = seenTexts.get(item.text)

    if (existingId !== undefined) {
      duplicates.push({ item, existingId })
      continue
    }
    fresh.push(item)
    if (typeof item.id === 'string') seenIds.set(item.id, item.id)
    if (typeof item.text === 'string') seenTexts.set(item.text, item.id)
  }

  return { fresh, duplicates, kinds }
}

/** 按 source 选解析器；未知来源抛 TypeError（路由层应先校验 source）。 */
function parseBySource(source, text, now, bridgeEntries = []) {
  if (source === 'qq-bridge') return parseBridgeEntries(bridgeEntries, now)
  if (source === 'json') return parseJsonImport(text, now)
  if (source === 'markdown') return parseMarkdownImport(text, now)
  if (source === 'text') return parseTextImport(text, now)
  throw new TypeError(`未知导入来源：${source}`)
}

/**
 * 解析本次导入的桥接根：显式 path 优先，否则走 QQ_BRIDGE_DIR / dataDir 的 config。
 * 只在 source='qq-bridge' 时调用。
 */
async function collectBridgeFor(dataDir, rootPath) {
  let config
  try {
    config = await readJson(filePaths(dataDir).config)
  } catch {
    config = undefined
  }
  const requested = typeof rootPath === 'string' && rootPath.trim().length > 0 ? rootPath.trim() : undefined
  return collectBridge({ root: resolveBridgeRoot({ root: requested, config }) })
}

/**
 * 导入预览：读主库 → 解析 → 去重 → 统计；不写盘。
 * source='qq-bridge' 时 path 是可选桥接根；缺失时 missing=true、count=0。
 * @param {{dataDir: string, source: 'json'|'markdown'|'text'|'qq-bridge', text?: string, path?: string}} opts
 * @returns {Promise<object>} 非 qq-bridge 的字段与 M6 一致；qq-bridge 额外带 missing/root/warnings/counts
 */
export async function previewImport({ dataDir, source, text, path: rootPath } = {}) {
  if (typeof dataDir !== 'string' || dataDir.length === 0) throw new TypeError('previewImport: dataDir 必填')
  const now = Date.now()
  const bridge = source === 'qq-bridge' ? await collectBridgeFor(dataDir, rootPath) : undefined
  const parsed = parseBySource(source, text, now, bridge?.entries)
  const existing = await readExisting(dataDir)
  const { fresh, duplicates, kinds } = diffImport(parsed.items, existing)
  const result = {
    source,
    count: parsed.items.length,
    kinds,
    duplicates,
    estimatedNew: fresh.length,
    errors: parsed.errors,
  }
  if (bridge) {
    result.missing = bridge.missing
    result.root = bridge.root
    result.warnings = bridge.warnings
    result.counts = bridge.counts
  }
  return result
}

/** 提交报告：一句中文小结。 */
function buildReport({ added, skipped, errorCount }) {
  let report = `导入完成：新增 ${added} 条，跳过 ${skipped} 条`
  if (errorCount > 0) report += `，解析失败 ${errorCount} 条`
  return `${report}。`
}

/**
 * 导入提交：备份 memories.json → 合并 fresh → 原子写回；不改来源、不触发索引。
 * 备份文件由 store.backupFile 生成（主库尚不存在时 backup 为 undefined）。
 * source='qq-bridge' 时 path 是可选桥接根；缺失时 missing=true 且不写盘。
 * @param {{dataDir: string, source: 'json'|'markdown'|'text'|'qq-bridge', text?: string, path?: string}} opts
 * @returns {Promise<{added: number, skipped: number, duplicateIds: string[], backup: string|undefined, report: string, missing?: boolean, root?: string, warnings?: string[]}>}
 */
export async function commitImport({ dataDir, source, text, path: rootPath } = {}) {
  if (typeof dataDir !== 'string' || dataDir.length === 0) throw new TypeError('commitImport: dataDir 必填')
  const now = Date.now()
  const bridge = source === 'qq-bridge' ? await collectBridgeFor(dataDir, rootPath) : undefined
  const parsed = parseBySource(source, text, now, bridge?.entries)
  if (bridge?.missing) {
    return {
      added: 0,
      skipped: 0,
      duplicateIds: [],
      backup: undefined,
      missing: true,
      root: undefined,
      warnings: bridge.warnings,
      report: 'QQ 桥接目录未找到：未导入任何条目。',
    }
  }
  const fp = filePaths(dataDir)
  const existing = await readExisting(dataDir)
  const { fresh, duplicates } = diffImport(parsed.items, existing)

  const backup = await backupFile(fp.memories)
  await writeAtomic(fp.memories, existing.concat(fresh))

  const duplicateIds = []
  const seen = new Set()
  for (const entry of duplicates) {
    const id = entry.existingId
    if (typeof id !== 'string' || id.length === 0 || seen.has(id)) continue
    seen.add(id)
    duplicateIds.push(id)
  }

  const added = fresh.length
  const skipped = parsed.items.length - added
  const result = {
    added,
    skipped,
    duplicateIds,
    backup,
    report: buildReport({ added, skipped, errorCount: parsed.errors.length }),
  }
  if (bridge) {
    result.missing = false
    result.root = bridge.root
    result.warnings = bridge.warnings
  }
  return result
}
