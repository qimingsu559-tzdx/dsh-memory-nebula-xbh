// lib/bridge-import.js — M8b QQ 桥接只读解析（合同 docs/interfaces/M8b-QQ桥接导入.md §1）
//
// 边界：
// - 桥接目录只读；本模块不写盘、不生成记忆 id、不 import 宿主 SDK。
// - 只解析四类 state 文件；缺失文件、坏 JSON、坏条目一律进 warnings，不抛错。
// - 函数式、无顶层副作用；环境变量与配置在调用时读取。

import { readFileSync, statSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

/** validate.js 冻结的单条 text 上限。 */
const MAX_TEXT_LENGTH = 2000

const DEFAULT_HEAT = 2

/** 四类来源文件（origin.file 原样记录相对路径）。 */
const BRIDGE_FILES = {
  knowledge: 'state/knowledge.json',
  social: 'state/social-v2.json',
  stars: 'state/starmap/stars.json',
  boosts: 'state/starmap/retrieval-boosts.json',
  slang: 'state/slang.json',
}

/** 空统计（按桥接来源分类，不是记忆 kind）。 */
function emptyCounts() {
  return { 知识: 0, 印象: 0, 对话: 0, 重大情绪: 0, 俚语: 0 }
}

function textValue(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 按码点截断到 max 个 UTF-16 单元，不拆代理对。 */
function truncateText(text, max = MAX_TEXT_LENGTH) {
  if (typeof text !== 'string' || text.length <= max) return text
  let out = ''
  let units = 0
  for (const char of text) {
    if (units + char.length > max) break
    out += char
    units += char.length
  }
  return out
}

/** 桥接时间：数字毫秒、数字字符串或可解析日期；无效返回 null。 */
export function parseBridgeTime(value) {
  if (value === null || value === undefined || value === '') return null
  const raw = String(value).trim()
  if (raw.length === 0) return null
  const numeric = Number(raw)
  const time = Number.isFinite(numeric) ? numeric : Date.parse(raw)
  if (!Number.isFinite(time) || Math.abs(time) > 8640000000000000) return null
  return time
}

function normalizeHeat(value) {
  return value === 1 || value === 2 || value === 3 ? value : DEFAULT_HEAT
}

function normalizeEmotion(value) {
  if (!Array.isArray(value)) return []
  const marks = []
  for (const mark of value) {
    if (!isPlainObject(mark) || typeof mark.tag !== 'string' || !Number.isFinite(mark.w)) continue
    marks.push({ tag: mark.tag, w: mark.w })
  }
  return marks
}

function bridgeDirFromConfig(config) {
  if (!isPlainObject(config)) return ''
  return textValue(config.import?.qqBridgeDir)
}

/** 从 home / home/memory-nebula 的 config.json 兜底读 qqBridgeDir（读不到就当没有）。 */
function bridgeDirFromHome(home) {
  const base = textValue(home)
  if (!base) return ''
  const candidates = [path.join(base, 'config.json'), path.join(base, 'memory-nebula', 'config.json')]
  for (const file of candidates) {
    try {
      const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/u, '')
      const dir = bridgeDirFromConfig(JSON.parse(raw))
      if (dir) return dir
    } catch { /* 没有配置文件或内容损坏时继续找下一个 */ }
  }
  return ''
}

function hasStateDir(root) {
  try {
    return statSync(path.join(root, 'state')).isDirectory()
  } catch {
    return false
  }
}

/**
 * 解析桥接根目录（合同 §0 顺序）：opts.root → QQ_BRIDGE_DIR → config.import.qqBridgeDir。
 * 候选无效（不存在 / 缺 state）就继续试下一个；全都无效返回 null。
 * @param {{root?:string, envRoot?:string, config?:object, home?:string}} [options]
 * @returns {string|null} 绝对路径；<root>/state 必须是目录
 */
export function resolveBridgeRoot({ root, envRoot = process.env.QQ_BRIDGE_DIR, config, home } = {}) {
  const explicit = textValue(root)
  if (explicit) {
    const resolved = path.resolve(explicit)
    if (hasStateDir(resolved)) return resolved
  }
  const fromEnv = textValue(envRoot)
  if (fromEnv) {
    const resolved = path.resolve(fromEnv)
    if (hasStateDir(resolved)) return resolved
  }
  const configured = bridgeDirFromConfig(config) || bridgeDirFromHome(home)
  if (configured) {
    const resolved = path.resolve(configured)
    if (hasStateDir(resolved)) return resolved
  }
  return null
}

async function isStateDir(root) {
  try {
    return (await stat(path.join(root, 'state'))).isDirectory()
  } catch {
    return false
  }
}

function membersOf(conversation) {
  const members = conversation?.memberImpressions
  if (Array.isArray(members)) return members.map((member, index) => [String(member?.name ?? index), member])
  if (isPlainObject(members)) return Object.entries(members)
  return []
}

/**
 * 只读收集桥接条目。缺失/坏文件与坏条目只进 warnings，永不抛错。
 * @param {{root?:string, io?:{readFile?:Function}}} [options]
 * @returns {Promise<{missing:boolean, root?:string, entries:object[], warnings:string[], counts:object}>}
 */
export async function collectBridge({ root, io } = {}) {
  const resolved = textValue(root) ? path.resolve(root) : null
  if (!resolved || !(await isStateDir(resolved))) {
    return { missing: true, entries: [], warnings: [], counts: emptyCounts() }
  }

  const readText = typeof io?.readFile === 'function' ? io.readFile : readFile
  const warnings = []
  const entries = []
  const counts = emptyCounts()
  let invalid = 0

  async function readJson(relativePath, fallback) {
    try {
      const raw = await readText(path.join(resolved, relativePath), 'utf8')
      return JSON.parse(String(raw).replace(/^\uFEFF/u, ''))
    } catch (error) {
      if (error?.code === 'ENOENT') warnings.push(relativePath + '：未找到，已略过')
      else warnings.push(relativePath + '：无法读取或 JSON 损坏，已略过')
      return fallback
    }
  }

  /** 单条统一口径：正文/时间无效计入 invalid；who/title 只在有值时保留。 */
  function add(raw) {
    const text = truncateText(textValue(raw?.text))
    const ts = Number.isFinite(raw?.ts) ? raw.ts : null
    if (text.length === 0 || ts === null) {
      invalid += 1
      return
    }
    const entry = {
      text,
      kind: textValue(raw.kind) || '对话',
      ts,
      heat: normalizeHeat(raw.heat),
      emotion: normalizeEmotion(raw.emotion),
      boosts: Number.isInteger(raw.boosts) && raw.boosts >= 0 ? raw.boosts : 0,
      origin: { source: 'qq-bridge', file: raw.file },
      category: raw.category,
    }
    const who = textValue(raw.who)
    if (who) entry.who = who
    const title = textValue(raw.title)
    if (title) entry.title = title
    entries.push(entry)
    if (Object.hasOwn(counts, entry.category)) counts[entry.category] += 1
  }

  // 1) knowledge.json：数组 {topic, fact, at}
  const knowledge = await readJson(BRIDGE_FILES.knowledge, [])
  if (!Array.isArray(knowledge)) {
    warnings.push(BRIDGE_FILES.knowledge + '：应为数组，已略过')
  } else {
    for (const item of knowledge) {
      const topic = textValue(item?.topic)
      const fact = textValue(item?.fact)
      const ts = parseBridgeTime(item?.at ?? item?.ts)
      if (!topic || !fact || ts === null) {
        invalid += 1
        continue
      }
      add({
        text: topic + '：' + fact,
        kind: '知识',
        ts,
        heat: DEFAULT_HEAT,
        emotion: [],
        file: BRIDGE_FILES.knowledge,
        category: '知识',
        title: topic,
      })
    }
  }

  // 2) social-v2.json：conversations[].memberImpressions[]，每条 trait 一条
  const social = await readJson(BRIDGE_FILES.social, {})
  const conversations = social?.conversations
  if (social !== undefined && social !== null && !isPlainObject(social) && !Array.isArray(social)) {
    warnings.push(BRIDGE_FILES.social + '：结构无法识别，已略过')
  }
  const conversationList = Array.isArray(conversations)
    ? conversations.map((conversation, index) => [String(conversation?.id ?? index), conversation])
    : isPlainObject(conversations)
      ? Object.entries(conversations)
      : []
  for (const [, conversation] of conversationList) {
    for (const [memberKey, member] of membersOf(conversation)) {
      const who = textValue(member?.name) || memberKey
      const ts = parseBridgeTime(member?.lastSeenAt)
      const traits = Array.isArray(member?.traits) ? member.traits : []
      for (const trait of traits) {
        const text = textValue(trait)
        if (text.length === 0) {
          invalid += 1
          continue
        }
        add({
          text,
          kind: '印象',
          ts,
          heat: DEFAULT_HEAT,
          emotion: [],
          file: BRIDGE_FILES.social,
          category: '印象',
          who,
        })
      }
    }
  }

  // 3) starmap：retrieval-boosts 提供 boosts；重大情绪星先处理，保住 heat/emotion
  const boostRaw = await readJson(BRIDGE_FILES.boosts, {})
  const counters = isPlainObject(boostRaw?.boosts)
    ? boostRaw.boosts
    : isPlainObject(boostRaw)
      ? boostRaw
      : {}
  const boostOf = (id) => {
    if (typeof id !== 'string' || id.length === 0) return 0
    const value = counters[id]
    return Number.isInteger(value) && value >= 0 ? value : 0
  }
  const snapshot = await readJson(BRIDGE_FILES.stars, {})
  const stars = Array.isArray(snapshot)
    ? snapshot
    : Array.isArray(snapshot?.stars)
      ? snapshot.stars
      : []
  const ordered = stars
    .slice()
    .sort((a, b) => Number(b?.layer === 'emotion') - Number(a?.layer === 'emotion'))
  for (const star of ordered) {
    const isEmotion = star?.layer === 'emotion'
    const ts = parseBridgeTime(star?.ts ?? star?.at)
    const text = textValue(star?.text)
    if (text.length === 0 || ts === null) {
      invalid += 1
      continue
    }
    const emotion = normalizeEmotion(star?.emotion)
    if (isEmotion && !emotion.some(mark => mark.w >= 3)) emotion.push({ tag: '重大情绪', w: 3 })
    add({
      text,
      kind: isEmotion ? '事件' : textValue(star?.kind) || '对话',
      ts,
      heat: isEmotion ? 1 : normalizeHeat(star?.heat),
      emotion,
      boosts: boostOf(star?.id),
      who: star?.who,
      title: star?.title,
      file: BRIDGE_FILES.stars,
      category: isEmotion ? '重大情绪' : '对话',
    })
  }

  // 4) slang.json：数组 / {entries} / word → meaning 映射
  const slang = await readJson(BRIDGE_FILES.slang, [])
  let words = []
  if (Array.isArray(slang)) {
    words = slang
  } else if (Array.isArray(slang?.entries)) {
    words = slang.entries
  } else if (isPlainObject(slang)) {
    words = Object.entries(slang).map(([word, item]) => (
      typeof item === 'string' ? { word, definition: item } : { word, ...item }
    ))
  } else if (slang !== undefined && slang !== null) {
    warnings.push(BRIDGE_FILES.slang + '：结构无法识别，已略过')
  }
  for (const item of words) {
    const word = textValue(item?.word ?? item?.term ?? item?.content)
    const meaning = textValue(item?.meaning ?? item?.definition)
    const ts = parseBridgeTime(item?.at ?? item?.createdAt ?? item?.updatedAt)
    if (!word || !meaning || ts === null) {
      invalid += 1
      continue
    }
    add({
      text: word + '：' + meaning,
      kind: '知识',
      ts,
      heat: DEFAULT_HEAT,
      emotion: [],
      file: BRIDGE_FILES.slang,
      category: '俚语',
      title: word,
    })
  }

  if (invalid > 0) warnings.push('略过 ' + invalid + ' 条正文或时间无效的桥接记录')
  return { missing: false, root: resolved, entries, warnings, counts }
}
