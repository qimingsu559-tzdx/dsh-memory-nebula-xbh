// lib/tools-knowledge.js — M8 知识工具：memory_import / memory_dedupe / memory_prime
//
// 合同：docs/interfaces/M8-工具合同.md §2（冻结）。工厂签名 createKnowledgeTools(defineTool, opts)，
// opts = { dataDir, searchService, indexStatus, afterWrite?, logger?, now? }。
//
// 边界：
// - import 复用 lib/import.js 的 previewImport / commitImport；工具只负责读单文件（json/markdown/text），
//   目录导入按合同 §2 明确拒绝。source='qq-bridge'（M8b）不读单文件，path 可选桥接根。
//   commitImport 内部已是 backupFile + writeAtomic。
// - dedupe 复用 lib/routes.js 已导出的 dedupePairs（M5a 冻结口径）与 lib/dedupe.js 的 mergeMemories；
//   向量取自 opts.indexStatus.getIndex().getVector(id)；逐对 backupFile + writeAtomic，写完再 afterWrite。
// - prime 组合钉住 / 快忘 / topic 检索 / 最近新增，去重截断后写 <dataDir>/prime.md（原子写）。
// - 写盘一律走 store.js；本模块无顶层副作用，不 import 宿主 SDK，defineTool 由参数注入。

import { stat } from 'node:fs/promises'
import path from 'node:path'

import { filePaths } from './paths.js'
import { backupFile, readJson, readText, writeAtomic, writeTextAtomic } from './store.js'
import { commitImport, previewImport } from './import.js'
import { mergeMemories } from './dedupe.js'
import { dedupePairs } from './routes.js'
import { retentionOf, titleOf } from './search.js'

/** 导入来源白名单（M8b 起增加桥接目录）。 */
const IMPORT_SOURCES = ['json', 'markdown', 'text', 'qq-bridge']

/** memory_dedupe 阈值（合同 §2）。 */
const DEDUPE_DEFAULT_THRESHOLD = 0.7
const DEDUPE_MIN_THRESHOLD = 0.5
const DEDUPE_MAX_THRESHOLD = 0.95

/** memory_prime 条数与快忘阈值（合同 §2）。 */
const PRIME_DEFAULT_LIMIT = 8
const PRIME_MAX_LIMIT = 20
const PRIME_FADING_RETENTION = 0.3
const PRIME_FILE = 'prime.md'

const textOutput = { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }
const jsonOutput = { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] }

/** 裸数组或 `{ entries: [...] }` 信封 → 数组（与 import.js / routes.js 同口径）。 */
function entriesOf(json) {
  if (Array.isArray(json)) return json
  if (Array.isArray(json?.entries)) return json.entries
  return []
}

/** source 校验：json / markdown / text / qq-bridge。 */
function normalizeSource(source) {
  if (!IMPORT_SOURCES.includes(source)) {
    throw new Error('source 仅支持 json / markdown / text / qq-bridge')
  }
  return source
}

/** threshold 校验：0.5~0.95，缺省 0.7；越界/非数字报错（不做静默夹取）。 */
function normalizeThreshold(value) {
  if (value === undefined || value === null) return DEDUPE_DEFAULT_THRESHOLD
  if (!Number.isFinite(value) || value < DEDUPE_MIN_THRESHOLD || value > DEDUPE_MAX_THRESHOLD) {
    throw new Error('threshold 必须是 0.5~0.95 之间的数字')
  }
  return value
}

/** limit 校验：1~20 整数，缺省 8。 */
function normalizeLimit(value) {
  if (value === undefined || value === null) return PRIME_DEFAULT_LIMIT
  if (!Number.isInteger(value) || value < 1 || value > PRIME_MAX_LIMIT) {
    throw new Error('limit 必须是 1~20 的整数')
  }
  return value
}

/** 最近新增的排序键：createdAt 优先，回退 ts。 */
function createdOf(memory) {
  if (Number.isFinite(memory?.createdAt)) return memory.createdAt
  if (Number.isFinite(memory?.ts)) return memory.ts
  return 0
}

/** 单行化（标题可能带换行，不能破坏 prime.md 的行结构）。 */
function oneLine(text) {
  return String(text ?? '').replace(/\s+/gu, ' ').trim()
}

/** 去重预览文本：候选 N 对 + 前 3 对摘要。 */
function formatPairPreview(pairs, threshold, memoryCount, vectorCount) {
  const lines = [`候选 ${pairs.length} 对（阈值 ${threshold.toFixed(2)}，${vectorCount}/${memoryCount} 条有向量）。`]
  pairs.slice(0, 3).forEach((pair, index) => {
    lines.push(`${index + 1}. 「${pair.a.title}」↔「${pair.b.title}」（余弦 ${pair.cosine.toFixed(2)}，LCS ${pair.lcs.toFixed(2)}）`)
  })
  if (pairs.length > 3) lines.push(`…另有 ${pairs.length - 3} 对未列出。`)
  lines.push('预览模式未写盘；确认后传 dry_run=false 才会合并。')
  return lines.join('\n')
}

/** 导入预览文本。 */
function formatImportPreview(preview, filePath) {
  const lines = [`导入预览（${preview.source}）：解析 ${preview.count} 条，重复 ${preview.duplicates.length} 条，将导入 ${preview.estimatedNew} 条。`]
  const kinds = Object.entries(preview.kinds ?? {})
  if (kinds.length) lines.push(`- 分类：${kinds.map(([kind, count]) => `${kind} ${count}`).join(' / ')}`)
  if (preview.errors?.length) lines.push(`- 校验失败：${preview.errors.length} 条`)
  lines.push(`- 来源：${filePath}`)
  lines.push('预览模式未写盘；确认后传 dry_run=false 才会导入。')
  return lines.join('\n')
}

/** 导入提交文本（commitImport 已给中文小结）。 */
function formatImportCommit(result, filePath) {
  const lines = [result.report]
  if (result.backup) lines.push(`- 备份：${result.backup}`)
  lines.push(`- 来源：${filePath}`)
  if (result.duplicateIds?.length) lines.push(`- 跳过的已存在条目：${result.duplicateIds.join('、')}`)
  return lines.join('\n')
}

/** qq-bridge 预览文本：missing 与统计分开说。 */
function formatBridgePreview(preview) {
  if (preview.missing) {
    return 'QQ 桥接目录未找到（缺少 <root>/state）：未解析任何条目。可设置环境变量 QQ_BRIDGE_DIR 或 config.import.qqBridgeDir 后重试；预览未写盘。'
  }
  const lines = ['QQ 桥接导入预览（' + preview.root + '）：解析 ' + preview.count + ' 条，重复 ' + preview.duplicates.length + ' 条，将导入 ' + preview.estimatedNew + ' 条。']
  const counts = Object.entries(preview.counts ?? {}).filter(([, count]) => count > 0)
  if (counts.length) lines.push('- 来源分类：' + counts.map(([category, count]) => category + ' ' + count).join(' / '))
  if (preview.errors?.length) lines.push('- 校验失败：' + preview.errors.length + ' 条')
  for (const warning of preview.warnings ?? []) lines.push('- 警告：' + warning)
  lines.push('预览模式未写盘；确认后传 dry_run=false 才会导入。')
  return lines.join('\n')
}

/** qq-bridge 提交文本：missing 不冒充统计。 */
function formatBridgeCommit(result) {
  if (result.missing) {
    return 'QQ 桥接目录未找到：新增 0 条，跳过 0 条。可设置环境变量 QQ_BRIDGE_DIR 或 config.import.qqBridgeDir 后重试。'
  }
  const lines = ['QQ 桥接导入：' + result.report, '- 桥接目录：' + result.root]
  if (result.backup) lines.push('- 备份：' + result.backup)
  for (const warning of result.warnings ?? []) lines.push('- 警告：' + warning)
  return lines.join('\n')
}

/**
 * 产出 3 个知识工具定义。
 * @param {(def:object)=>object} [defineTool] 宿主注入的工具定义包装（缺省原样返回）
 * @param {object} options
 * @param {string} options.dataDir 数据目录（必填）
 * @param {object} [options.searchService] SearchService 兼容对象（search）
 * @param {object} [options.indexStatus] IndexStatus 兼容对象（getIndex → VectorIndex）
 * @param {()=>Promise<void>|void} [options.afterWrite] 写成功后回调（索引补洞/缓存失效），错误吞掉
 * @param {(err:Error)=>void} [options.logger] 预留
 * @param {()=>number} [options.now] 注入时钟
 * @returns {object[]}
 */
export function createKnowledgeTools(defineTool, options = {}) {
  const opts = options ?? {}
  if (typeof opts.dataDir !== 'string' || opts.dataDir.length === 0) {
    throw new TypeError('createKnowledgeTools: dataDir 必填')
  }
  const def = typeof defineTool === 'function' ? defineTool : value => value
  const now = () => (typeof opts.now === 'function' ? opts.now() : Date.now())

  /** 写后回调：索引补洞 / 缓存失效失败不影响工具结果。 */
  async function afterWrite() {
    if (typeof opts.afterWrite !== 'function') return
    try { await opts.afterWrite() } catch { /* 由注入方决定重试，工具不因此失败 */ }
  }

  /** 读单文件导入源；目录、缺失文件、非普通文件都给明确错误。 */
  async function readImportFile(rawPath) {
    if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
      throw new Error('path 必填：传入单个文件的绝对路径')
    }
    const filePath = path.resolve(rawPath.trim())
    let info
    try {
      info = await stat(filePath)
    } catch (error) {
      if (error?.code === 'ENOENT') throw new Error(`文件不存在：${filePath}`)
      throw error
    }
    if (info.isDirectory()) {
      throw new Error(`暂不支持目录导入：${filePath} 是目录，请指定单个文件（.json / .md / .txt）`)
    }
    if (!info.isFile()) throw new Error(`不是普通文件：${filePath}`)
    const text = await readText(filePath)
    return { filePath, text: text ?? '' }
  }

  /** 主库条目（不含归档；prime / dedupe 都只看主库）。 */
  async function readMainMemories() {
    return entriesOf(await readJson(filePaths(opts.dataDir).memories))
  }

  /** 从 indexStatus.getIndex() 收集 id → 向量；索引未就绪时 indexReady=false。 */
  function collectVectors(memories) {
    const index = opts.indexStatus?.getIndex?.()
    if (!index || typeof index.getVector !== 'function') {
      return { vectors: new Map(), indexReady: false }
    }
    const vectors = new Map()
    for (const memory of memories) {
      if (typeof memory?.id !== 'string' || memory.id.length === 0) continue
      let vector
      try { vector = index.getVector(memory.id) } catch { vector = null }
      if (vector) vectors.set(memory.id, vector)
    }
    return { vectors, indexReady: true }
  }

  /** qq-bridge 的 path 必须是目录；显式指向文件时给参数错误（不存在则按 missing 处理）。 */
  async function assertBridgeRootPath(rootPath) {
    if (!rootPath) return
    let info
    try {
      info = await stat(rootPath)
    } catch (error) {
      if (error?.code === 'ENOENT') return
      throw error
    }
    if (!info.isDirectory()) {
      throw new Error('source=qq-bridge 时 path 必须是桥接根目录（目录），不能是文件：' + rootPath)
    }
  }

  /** memory_import：qq-bridge 走桥接目录；其余来源读单文件 → previewImport / commitImport。 */
  async function importAction(args = {}) {
    const source = normalizeSource(args.source)
    const dryRun = args.dry_run !== false
    if (source === 'qq-bridge') {
      const rootPath = typeof args.path === 'string' && args.path.trim().length > 0
        ? path.resolve(args.path.trim())
        : undefined
      await assertBridgeRootPath(rootPath)
      if (dryRun) {
        const preview = await previewImport({ dataDir: opts.dataDir, source, path: rootPath })
        return formatBridgePreview(preview)
      }
      const result = await commitImport({ dataDir: opts.dataDir, source, path: rootPath })
      if (!result.missing) await afterWrite()
      return formatBridgeCommit(result)
    }
    const { filePath, text } = await readImportFile(args.path)
    if (dryRun) {
      const preview = await previewImport({ dataDir: opts.dataDir, source, text })
      return formatImportPreview(preview, filePath)
    }
    const result = await commitImport({ dataDir: opts.dataDir, source, text })
    await afterWrite()
    return formatImportCommit(result, filePath)
  }

  /** memory_dedupe：候选对 → 预览或逐对备份+合并。 */
  async function dedupeAction(args = {}) {
    const threshold = normalizeThreshold(args.threshold)
    const dryRun = args.dry_run !== false
    const memories = await readMainMemories()
    const { vectors, indexReady } = collectVectors(memories)
    if (!indexReady) {
      return '索引未就绪，暂时算不出去重候选（可先用 memory_index 查看状态，或等索引重建完成）。'
    }
    const pairs = dedupePairs(memories, vectors, threshold)
    if (dryRun) return formatPairPreview(pairs, threshold, memories.length, vectors.size)

    const fp = filePaths(opts.dataDir)
    const beforeCount = memories.length
    let merged = 0
    let backups = 0
    for (const pair of pairs) {
      // 每对都重新读盘：前一对可能已经把后一对的某一方合并掉了
      const current = entriesOf(await readJson(fp.memories))
      const keep = current.find(item => item?.id === pair.ids[0])
      const drop = current.find(item => item?.id === pair.ids[1])
      if (!keep || !drop || keep.id === drop.id) continue
      const mergedItem = mergeMemories(keep, drop)
      const next = current
        .map(item => (item?.id === keep.id ? mergedItem : item))
        .filter(item => item?.id !== drop.id)
      if (await backupFile(fp.memories)) backups += 1
      await writeAtomic(fp.memories, next)
      merged += 1
    }
    if (merged === 0) return '没有可合并的候选对，主库未改动。'
    await afterWrite()
    const afterCount = entriesOf(await readJson(fp.memories)).length
    return `已合并 ${merged} 对记忆：主库 ${beforeCount} → ${afterCount} 条（备份 ${backups} 个）。`
  }

  /** topic 检索（失败降级为空，不阻塞速览生成）。 */
  async function searchTopic(topic, take) {
    if (!topic || typeof opts.searchService?.search !== 'function') return []
    try {
      const result = await opts.searchService.search(topic, { limit: take })
      return Array.isArray(result?.items) ? result.items : []
    } catch {
      return []
    }
  }

  /** memory_prime：钉住 → 快忘 → topic 检索 → 最近新增，去重截断后写 prime.md。 */
  async function primeAction(args = {}) {
    const limit = normalizeLimit(args.limit)
    if (args.topic !== undefined && args.topic !== null && typeof args.topic !== 'string') {
      throw new Error('topic 必须是字符串')
    }
    const topic = typeof args.topic === 'string' ? args.topic.trim() : ''
    const current = now()
    const list = await readMainMemories()
    const byId = new Map()
    for (const item of list) {
      if (typeof item?.id === 'string' && item.id.length > 0) byId.set(item.id, item)
    }

    const selected = []
    const seen = new Set()
    const consider = (item) => {
      const id = item?.id
      if (typeof id !== 'string' || id.length === 0 || seen.has(id) || selected.length >= limit) return
      seen.add(id)
      selected.push(item)
    }

    // 1. 钉住条目
    for (const item of list) {
      if (item?.pinned === true || item?.pin === true) consider(item)
    }

    // 2. 快忘（retention<0.3，最紧急的先来；钉住的不重复算）
    const fading = list
      .filter(item => !(item?.pinned === true || item?.pin === true))
      .map(item => ({ item, retention: retentionOf(item, current) }))
      .filter(entry => entry.retention < PRIME_FADING_RETENTION)
      .sort((a, b) => a.retention - b.retention)
    for (const entry of fading) consider(entry.item)

    // 3. topic 检索 top N（命中已不在主库时用检索结果本体兜底）
    for (const hit of await searchTopic(topic, limit)) {
      consider(byId.get(hit?.id) ?? hit)
    }

    // 4. 最近新增（createdAt 倒序）补满剩余名额
    const recent = [...list].sort((a, b) => createdOf(b) - createdOf(a))
    for (const item of recent) consider(item)

    const items = selected.map(item => ({
      id: item.id,
      kind: typeof item.kind === 'string' && item.kind.length > 0 ? item.kind : '未知',
      title: titleOf(item),
      retention: retentionOf(item, current),
    }))

    const primePath = path.join(opts.dataDir, PRIME_FILE)
    const markdown = items.length
      ? `${items.map(item => `- [${item.kind}] ${oneLine(item.title)}（id=${item.id}，留存 ${item.retention.toFixed(2)}）`).join('\n')}\n`
      : ''
    await writeTextAtomic(primePath, markdown)
    await afterWrite()

    return { ok: true, data: { path: primePath, count: items.length, items } }
  }

  return [
    def({
      name: 'memory_import',
      description: '从 JSON、Markdown、逐行纯文本或 QQ 桥接目录导入本地记忆。默认只预览；显式 dry_run=false 才备份并导入。不会修改来源文件。',
      parameters: {
        source: { type: 'string', required: true, description: 'json / markdown / text / qq-bridge' },
        path: { type: 'string', description: 'json/markdown/text 的文件绝对路径；qq-bridge 可选桥接根目录（缺省用 QQ_BRIDGE_DIR / config.import.qqBridgeDir）' },
        dry_run: { type: 'boolean', description: '默认 true，只报告；false 先备份本插件记忆再导入' },
      },
      output: textOutput,
      async execute(args) { return importAction(args ?? {}) },
    }),
    def({
      name: 'memory_dedupe',
      description: '检测全库相似重复记忆。默认只预览；用户确认后显式 dry_run=false 才备份并执行合并。',
      parameters: {
        threshold: { type: 'number', description: '相似度阈值，默认 0.7，范围 0.5–0.95' },
        dry_run: { type: 'boolean', description: '默认 true，只报告；false 备份后执行合并' },
      },
      output: textOutput,
      async execute(args) { return dedupeAction(args ?? {}) },
    }),
    def({
      name: 'memory_prime',
      description: '按当前话题取相关记忆，补充钉住和最紧急复习项，并生成本地记忆速览 prime.md。',
      parameters: {
        topic: { type: 'string', description: '当前话题，省略则只给最紧急的' },
        limit: { type: 'number', description: '返回条数，默认 8，最多 20' },
      },
      output: jsonOutput,
      async execute(args) { return primeAction(args ?? {}) },
    }),
  ]
}
