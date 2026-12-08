// lib/tools-manage.js — M8 管理工具（合同 docs/interfaces/M8-工具合同.md §1）
//
// 5 个工具：memory_update / memory_forget / memory_review / memory_archive / memory_restore。
// update / review / archive / restore 复用 lib/item-service.js 的 ItemService——它自带
// 「写前 backupFile + writeAtomic」与归档的跨文件回滚，本模块不重复实现读写。
//
// memory_forget 的语义（合同 §1 给了二选一，本实现选「工具侧物理删除」）：
// - 从 memories.json 与 archive.json 中移除匹配条目，不写 30 秒内存墓碑；
// - 因此删除后 memory_restore 找不回它（restore 只负责归档恢复，与墓碑撤销是两回事），
//   只能靠目录里的 memories.json.bak-<ts> / archive.json.bak-<ts> 备份文件；
// - 返回文案固定为「已删除 N 条记忆。」（未确认的 q 只报告匹配数，不写盘）。
//
// 参数校验错误一律抛 Error（宿主会转成工具错误）；ItemService 的 invalid / not-found
// 错误码原样透传。所有写操作成功后调用 opts.afterWrite?.()，异常吞掉（合同 §0）。
//
// 本模块无顶层副作用；不 import 宿主 SDK，defineTool 由参数注入。

import { filePaths } from './paths.js'
import { backupFile, readJson, writeAtomic } from './store.js'
import { ItemService } from './item-service.js'
import { retentionOf, emotionFromMood, emotionFromMoods } from './search.js'
import { autoEmotionFor } from './auto-emotion.js'

const DAY_MS = 86_400_000

/** older_than_days 批量清理的留存上限（旧引擎语义，合同 §1 冻结）。 */
const FORGET_RETENTION = 0.15

/** 归档 dry-run 的到期阈值（合同 §1；与 ItemService 归档字段一致，未 pinned）。 */
const ARCHIVE_RETENTION = 0.1

/** update 允许的 patch 字段（与 ItemService 合同一致）。 */
const PATCH_FIELDS = ['text', 'kind', 'heat', 'who', 'pinned', 'weight', 'emotion']

const jsonOutput = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

/** 裸数组或旧版 `{ entries: [] }` 信封 → 数组；其他情况按空处理。 */
function entriesOf(json) {
  if (Array.isArray(json)) return json
  if (Array.isArray(json?.entries)) return json.entries
  return []
}

/** 非空字符串校验；失败抛普通 Error（宿主转工具错误）。 */
function requireString(value, name) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${name} 必须是非空字符串`)
  }
  return value
}

/** ids 校验：非空字符串数组，去重后返回。 */
function requireIds(value) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('ids 必须是非空字符串数组')
  }
  for (const id of value) {
    if (typeof id !== 'string' || id.trim() === '') {
      throw new Error('ids 必须是非空字符串数组')
    }
  }
  return [...new Set(value)]
}

/** 条目年龄基准：lastSeenAt 优先，退化到 ts / createdAt；都没有返回 NaN。 */
function ageTimestampOf(item) {
  if (Number.isFinite(item?.lastSeenAt)) return item.lastSeenAt
  if (Number.isFinite(item?.ts)) return item.ts
  if (Number.isFinite(item?.createdAt)) return item.createdAt
  return Number.NaN
}

/**
 * 管理工具背后的服务。
 * @param {object} opts
 * @param {string} opts.dataDir 数据目录（memories.json / archive.json 所在）
 * @param {() => number} [opts.now=Date.now] 注入时钟
 * @param {() => (void|Promise<void>)} [opts.afterWrite] 写后钩子（索引补洞/缓存失效），异常吞掉
 * @param {object} [opts.logger] 注入日志（透传给 ItemService）
 * @param {object} [opts.searchService] 合同签名保留位，本模块不用
 * @param {object} [opts.indexStatus] 合同签名保留位，本模块不用
 */
export class ManageService {
  #dataDir
  #now
  #afterWrite
  #logger

  constructor(opts = {}) {
    if (typeof opts.dataDir !== 'string' || opts.dataDir.trim() === '') {
      throw new TypeError('ManageService: dataDir 必填')
    }
    this.#dataDir = opts.dataDir
    this.#now = opts.now ?? (() => Date.now())
    this.#afterWrite = opts.afterWrite ?? null
    this.#logger = opts.logger ?? {}
  }

  get dataDir() { return this.#dataDir }

  /** 每次操作新建 ItemService：墓碑窗口按调用隔离，且与合同的 `new ItemService({dataDir, now})` 一致。 */
  #service() {
    return new ItemService({ dataDir: this.#dataDir, now: this.#now, logger: this.#logger })
  }

  async #afterWriteSafe() {
    try {
      await this.#afterWrite?.()
    } catch {
      // 合同 §0：afterWrite 失败不影响写操作本身的成功
    }
  }

  async #readBoth() {
    const fp = filePaths(this.#dataDir)
    const [memories, archive] = await Promise.all([
      readJson(fp.memories),
      readJson(fp.archive),
    ])
    return { memories: entriesOf(memories), archive: entriesOf(archive) }
  }

  /**
   * 物理删除匹配条目（主库 + 归档）。改哪个文件就先备份哪个文件，再按「先主库、
   * 后归档」写回；全部删除干净时返回 0 且不写盘、不产生备份。
   * @param {(item: object) => boolean} predicate
   * @returns {Promise<number>} 删除条数
   */
  async #removeWhere(predicate) {
    const fp = filePaths(this.#dataDir)
    const { memories, archive } = await this.#readBoth()
    const nextMemories = memories.filter(item => !predicate(item))
    const nextArchive = archive.filter(item => !predicate(item))
    const removedMain = memories.length - nextMemories.length
    const removedArchive = archive.length - nextArchive.length
    const removed = removedMain + removedArchive
    if (removed === 0) return 0

    // 只备份真正要改写的文件（避免无关 .bak 噪声）；写顺序固定（主库 → 归档）。
    if (removedMain > 0) {
      await backupFile(fp.memories)
      await writeAtomic(fp.memories, nextMemories)
    }
    if (removedArchive > 0) {
      await backupFile(fp.archive)
      await writeAtomic(fp.archive, nextArchive)
    }
    return removed
  }

  // ---------- memory_update ----------

  /**
   * 更新单条记忆（主库或归档原地更新）。
   * @returns {Promise<{ok: true, data: object}>}
   * @throws {Error} memoryId 缺失 / patch 非法（ItemService invalid）/ 不存在（not-found）
   */
  async update(args = {}) {
    const id = requireString(args.memoryId, 'memoryId')
    const patch = {}
    for (const key of PATCH_FIELDS) {
      if (args[key] !== undefined) patch[key] = args[key]
    }
    // mood 是情绪分类的入口（旧引擎 MOODS 键），落库时转成 emotion 标记。
    if (Array.isArray(args.moods)) patch.emotion = emotionFromMoods(args.moods)
    else if (args.mood !== undefined) patch.emotion = emotionFromMood(args.mood)
    // 改了正文又没显式给情绪时，按新正文重算（旧引擎同款行为；autoEmotion 关时不动原标签）。
    if (patch.emotion === undefined && typeof patch.text === 'string') {
      const auto = await autoEmotionFor(this.#service().dataDir, patch.text)
      if (auto) patch.emotion = auto.emotion
    }
    const item = await this.#service().update(id, patch)
    // 空 patch 是 ItemService 的 no-op（不写盘），不触发 afterWrite。
    if (Object.keys(patch).length > 0) await this.#afterWriteSafe()
    return { ok: true, data: item }
  }

  // ---------- memory_forget ----------

  /**
   * 删除记忆：memoryId / q / older_than_days 三选一（互斥）。
   * - memoryId：精确物理删除（主库或归档）；不存在抛 not-found。
   * - q：大小写不敏感子串匹配，未给 confirm=true 只报告匹配数，不写盘。
   * - older_than_days：超过 N 天且 retention<0.15 的条目物理删除（无需 confirm）。
   * @returns {Promise<string>} 删除数或确认提示
   * @throws {Error} 参数缺失/互斥/非法值
   */
  async forget(args = {}) {
    const hasId = args.memoryId !== undefined && args.memoryId !== null
    const hasQ = args.q !== undefined && args.q !== null
    const hasDays = args.older_than_days !== undefined && args.older_than_days !== null
    const selectorCount = [hasId, hasQ, hasDays].filter(Boolean).length
    if (selectorCount === 0) {
      throw new Error('memoryId / q / older_than_days 必须提供其中一个')
    }
    if (selectorCount > 1) {
      throw new Error('memoryId / q / older_than_days 互斥，只能提供一个')
    }
    if (args.confirm !== undefined && typeof args.confirm !== 'boolean') {
      throw new Error('confirm 必须是布尔值')
    }

    if (hasId) {
      const id = requireString(args.memoryId, 'memoryId')
      const removed = await this.#removeWhere(item => item?.id === id)
      if (removed === 0) {
        const error = new Error(`记忆不存在：${id}`)
        error.code = 'not-found'
        throw error
      }
      await this.#afterWriteSafe()
      return `已删除 ${removed} 条记忆。`
    }

    if (hasQ) {
      const needle = requireString(args.q, 'q').trim().toLowerCase()
      const matches = item => String(item?.text ?? '').toLowerCase().includes(needle)
      const { memories, archive } = await this.#readBoth()
      const matchedCount = memories.concat(archive).filter(matches).length
      if (args.confirm !== true) {
        return `匹配到 ${matchedCount} 条记忆，确认删除请带 confirm=true 重新调用。`
      }
      const removed = await this.#removeWhere(matches)
      if (removed > 0) await this.#afterWriteSafe()
      return `已删除 ${removed} 条记忆。`
    }

    const days = args.older_than_days
    if (typeof days !== 'number' || !Number.isFinite(days) || days <= 0) {
      throw new Error('older_than_days 必须是正数')
    }
    const now = this.#now()
    const cutoff = now - days * DAY_MS
    const removed = await this.#removeWhere(item => {
      const ageTs = ageTimestampOf(item)
      if (!Number.isFinite(ageTs)) return false
      return ageTs < cutoff && retentionOf(item, now) < FORGET_RETENTION
    })
    if (removed > 0) await this.#afterWriteSafe()
    return `已删除 ${removed} 条记忆。`
  }

  // ---------- memory_review ----------

  /**
   * 标记复习：lastSeenAt=now、reviewCount+1（主库与归档都查）。
   * @returns {Promise<{ok: true, reviewed: number, missing: string[]}>}
   */
  async review(args = {}) {
    const ids = requireIds(args.ids)
    const { reviewed } = await this.#service().review(ids)
    const { memories, archive } = await this.#readBoth()
    const known = new Set(memories.concat(archive).map(item => item?.id))
    const missing = ids.filter(id => !known.has(id))
    if (reviewed > 0) await this.#afterWriteSafe()
    return { ok: true, reviewed, missing }
  }

  // ---------- memory_archive ----------

  /**
   * 归档：dryRun 默认 true。
   * - dryRun 且无 ids：返回到期候选（主库内 retention<0.1 且未 pinned），不写盘。
   * - dryRun 且给 ids：只返回这些 id 里同样满足到期条件的（预览不写盘）。
   * - dryRun=false 且给 ids：ItemService.archive(ids, 'archive')。
   * @returns {Promise<{ok: true, dryRun: boolean, ids: string[], count?: number, archived?: number}>}
   */
  async archive(args = {}) {
    const dryRun = args.dryRun === undefined ? true : args.dryRun
    if (typeof dryRun !== 'boolean') throw new Error('dryRun 必须是布尔值')
    const hasIds = args.ids !== undefined && args.ids !== null
    const ids = hasIds ? requireIds(args.ids) : null

    if (!dryRun) {
      if (!ids || ids.length === 0) {
        throw new Error('dryRun=false 时 ids 必填')
      }
      const result = await this.#service().archive(ids, 'archive')
      if (result.archived > 0) await this.#afterWriteSafe()
      return { ok: true, dryRun: false, ids, archived: result.archived }
    }

    const { memories } = await this.#readBoth()
    const now = this.#now()
    const wanted = ids ? new Set(ids) : null
    const candidates = memories
      .filter(item => (wanted ? wanted.has(item?.id) : true))
      .filter(item => !item?.pinned && retentionOf(item, now) < ARCHIVE_RETENTION)
      .map(item => item.id)
    return { ok: true, dryRun: true, ids: candidates, count: candidates.length }
  }

  // ---------- memory_restore ----------

  /**
   * 从归档恢复（与软删墓碑的 restore 不是一回事）。
   * @returns {Promise<{ok: true, ids: string[], restored: number}>}
   */
  async restore(args = {}) {
    const ids = requireIds(args.ids)
    const result = await this.#service().archive(ids, 'restore')
    if (result.restored > 0) await this.#afterWriteSafe()
    return { ok: true, ids, restored: result.restored }
  }
}

/**
 * 产出 5 个管理工具定义。
 * @param {(def: object) => object} defineTool
 * @param {object} opts { dataDir, searchService?, indexStatus?, afterWrite?, logger?, now? }
 * @returns {object[]} tool[]
 */
export function createManageTools(defineTool, opts) {
  const def = typeof defineTool === 'function' ? defineTool : options => options
  const svc = new ManageService(opts)

  return [
    def({
      name: 'memory_update',
      description: '更新一条本地记忆的正文 / 分类 / 重要度 / 相关人 / 钉住状态；写前自动备份。memoryId 来自 memory_recall 结果里的 id=…。',
      parameters: {
        memoryId: { type: 'string', required: true, description: '要修改的记忆 id' },
        text: { type: 'string', description: '新的正文，最多 2000 字' },
        kind: { type: 'string', description: '新的分类' },
        heat: { type: 'number', description: '1=热，2=温，3=冷' },
        who: { type: 'string', description: '相关人；传空串或 null 清除' },
        pinned: { type: 'boolean', description: '是否钉住，留存不低于 0.95' },
        weight: { type: 'number', description: '0～1 手动权重' },
        mood: { type: 'string', description: '情绪分类：major / pos / neg / identity / promise / farewell；传空串或 all 清除' },
        moods: { type: 'array', items: { type: 'string' }, description: '多个情绪分类（可同时标，覆盖原标签）；传空数组清除；优先于 mood' },
      },
      output: jsonOutput,
      async execute(args) { return svc.update(args ?? {}) },
    }),
    def({
      name: 'memory_forget',
      description: '删除本地记忆。id/q/older_than_days 三选一。q 批量删除先报告数量，必须二次确认；older_than_days 只删超过 N 天且留存低于 0.15 的条目。',
      parameters: {
        memoryId: { type: 'string', description: '精确删除的记忆 id' },
        q: { type: 'string', description: '按关键词批量删除，必须二次确认' },
        older_than_days: { type: 'number', description: '仅删除超过此天数且留存低于 0.15 的条目' },
        confirm: { type: 'boolean', description: '收到用户对本次关键词批删的确认后才设为 true' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args) { return svc.forget(args ?? {}) },
    }),
    def({
      name: 'memory_review',
      description: '将指定记忆标记为已复习，延长记忆寿命；不存在的 id 在 missing 中返回。',
      parameters: {
        ids: { type: 'array', items: { type: 'string' }, required: true, description: '要标记为已复习的记忆 id 列表' },
      },
      output: jsonOutput,
      async execute(args) { return svc.review(args ?? {}) },
    }),
    def({
      name: 'memory_archive',
      description: '预览到期归档候选；显式给出 ids 且 dryRun=false 时将选中记忆移入可恢复的归档。钉住条目不会归档。',
      parameters: {
        ids: { type: 'array', items: { type: 'string' }, description: '要归档的记忆 id；省略只预览' },
        dryRun: { type: 'boolean', description: '默认 true，只预览；false 且给出 ids 才执行' },
      },
      output: jsonOutput,
      async execute(args) { return svc.archive(args ?? {}) },
    }),
    def({
      name: 'memory_restore',
      description: '将选中的归档记忆恢复到主库；保留正文和原始时间，重新开始归档宽限期。',
      parameters: {
        ids: { type: 'array', items: { type: 'string' }, required: true, description: '要恢复的归档记忆 id' },
      },
      output: jsonOutput,
      async execute(args) { return svc.restore(args ?? {}) },
    }),
  ]
}
