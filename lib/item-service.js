// lib/item-service.js — 记忆条目写操作 + 总览统计（M4 合同 §4）
//
// 职责：update / remove（内存墓碑）/ restore / archive / review / overview。
// 数据：<dataDir>/memories.json（主库数组）、<dataDir>/archive.json（归档数组，条目带 archiveAt）。
//       兼容旧版 `{ entries: [...] }` 信封读取，写回一律裸数组（与 M1–M3 一致）。
//
// 写操作安全（全局不变量 #8）：
// - 每次写盘前 backupFile(file)，再 writeAtomic(file)（tmp + fsync + rename）。
// - remove 是软删：条目移出文件，同时留在实例内存墓碑 Map<id,{item,expiresAt}>，30 秒内可 restore；
//   进程重启即失效（备份仍在，数据不丢，只是撤销窗口关闭）。
// - 归档/恢复会同时改动两个文件，顺序固定为「先写新增侧、再写移除侧」：
//   写完第一份后第二份失败 → 用备份回滚第一份（尽力而为），宁可短暂重复也不丢记忆。
//
// 本模块无顶层副作用；不 import index-status.js（overview 的 indexStatus 由 routes.js 合并）。
// 日志只走注入 logger，模块内不写 console。

import { copyFile, rm } from 'node:fs/promises'
import { filePaths } from './paths.js'
import { backupFile, readJson, writeAtomic } from './store.js'
import { retentionOf } from './search.js'

/** 删除墓碑有效期（毫秒，合同冻结）。 */
export const TOMBSTONE_TTL_MS = 30_000

/** 记忆分类（合同 §3 冻结）。 */
export const KINDS = ['知识', '印象', '对话', '事件', '日记']

/** update 允许的 patch 字段（合同 §3 冻结）。 */
const PATCH_FIELDS = new Set(['text', 'kind', 'heat', 'who', 'pinned', 'weight', 'emotion'])

/** 留存低于该值视为「快忘了 / 待复习」（产品文档 §6.5）。 */
const FADING_THRESHOLD = 0.3

/** 构造带 code 的错误；routes.js 按 error.code 映射 HTTP 状态（合同 §7）。 */
function serviceError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function invalid(message) {
  return serviceError('invalid', message)
}

function notFound(id) {
  return serviceError('not-found', `记忆不存在：${id}`)
}

function gone(id) {
  return serviceError('gone', `撤销窗口已关闭或不存在的墓碑：${id}`)
}

/** 裸数组或旧版 `{ entries: [] }` 信封 → 数组；其他情况按空处理。 */
function entriesOf(json) {
  if (Array.isArray(json)) return json
  if (Array.isArray(json?.entries)) return json.entries
  return []
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 条目时间戳：ts 优先，退化到 createdAt，都没有按最小时间（排序时垫底）。 */
function tsOf(item) {
  if (isFiniteNumber(item?.ts)) return item.ts
  if (isFiniteNumber(item?.createdAt)) return item.createdAt
  return Number.NEGATIVE_INFINITY
}

/** 本地时区当天 00:00 的时间戳。 */
function startOfLocalDay(now) {
  const date = new Date(now)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/** 本地时区次日 00:00 的时间戳（按日期推进，跨夏令时也正确）。 */
function startOfNextLocalDay(now) {
  const date = new Date(now)
  date.setHours(0, 0, 0, 0)
  date.setDate(date.getDate() + 1)
  return date.getTime()
}

/**
 * 校验并规范化 update 的 patch。
 * - 未知字段 → invalid（合同：patch ⊆ {text,kind,heat,who,pinned,weight,emotion}）。
 * - undefined 值视为未提供（JSON 里不会出现）。
 * - text trim 后 1–2000 字（按码点计，emoji 算 1 字）；kind ∈ KINDS；heat ∈ 1/2/3；
 *   pinned boolean；weight 0–1；who 为 string（trim），null / 空串表示删除该字段。
 * @returns {object} 只含实际要应用的字段（who 清除记作 null）
 */
function normalizePatch(patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    throw invalid('patch 必须是对象')
  }
  for (const key of Object.keys(patch)) {
    if (!PATCH_FIELDS.has(key)) throw invalid(`patch 不支持字段：${key}`)
  }

  const out = {}
  if (patch.text !== undefined) {
    if (typeof patch.text !== 'string') throw invalid('text 必须是字符串')
    const text = patch.text.trim()
    const length = Array.from(text).length
    if (length < 1 || length > 2000) throw invalid('text 需为 1–2000 字')
    out.text = text
  }
  if (patch.kind !== undefined) {
    if (!KINDS.includes(patch.kind)) throw invalid(`kind 只能是：${KINDS.join('/')}`)
    out.kind = patch.kind
  }
  if (patch.heat !== undefined) {
    if (![1, 2, 3].includes(patch.heat)) throw invalid('heat 只能是 1/2/3')
    out.heat = patch.heat
  }
  if (patch.who !== undefined) {
    if (patch.who === null) out.who = null
    else if (typeof patch.who !== 'string') throw invalid('who 必须是字符串')
    else {
      const who = patch.who.trim()
      out.who = who === '' ? null : who
    }
  }
  if (patch.pinned !== undefined) {
    if (typeof patch.pinned !== 'boolean') throw invalid('pinned 必须是布尔值')
    out.pinned = patch.pinned
  }
  if (patch.weight !== undefined) {
    if (!isFiniteNumber(patch.weight) || patch.weight < 0 || patch.weight > 1) {
      throw invalid('weight 需为 0–1 的数字')
    }
    out.weight = patch.weight
  }
  if (patch.emotion !== undefined) {
    if (!Array.isArray(patch.emotion)) throw invalid('emotion 必须是数组')
    const emotion = []
    for (const mark of patch.emotion) {
      if (mark === null || typeof mark !== 'object' || typeof mark.tag !== 'string' || !isFiniteNumber(mark.w)) {
        throw invalid('emotion 结构应为 {tag, w}')
      }
      emotion.push({ tag: mark.tag, w: mark.w })
    }
    out.emotion = emotion
  }
  return out
}

/** 应用已规范化的 patch（返回新对象，不改原条目）。 */
function applyPatch(item, patch) {
  const next = { ...item }
  if ('text' in patch) next.text = patch.text
  if ('kind' in patch) next.kind = patch.kind
  if ('heat' in patch) next.heat = patch.heat
  if ('pinned' in patch) next.pinned = patch.pinned
  if ('weight' in patch) next.weight = patch.weight
  if ('emotion' in patch) next.emotion = patch.emotion
  if ('who' in patch) {
    if (patch.who === null) delete next.who
    else next.who = patch.who
  }
  return next
}

/** 校验 ids 为字符串数组；返回去重集合（顺序按首次出现）。 */
function normalizeIds(ids) {
  if (!Array.isArray(ids)) throw invalid('ids 必须是字符串数组')
  const wanted = new Set()
  for (const id of ids) {
    if (!isNonEmptyString(id)) throw invalid('ids 必须是非空字符串数组')
    wanted.add(id)
  }
  return wanted
}

/**
 * 记忆条目写操作 + 总览统计服务。
 * @param {object} opts
 * @param {string} opts.dataDir 数据目录（memories.json / archive.json 所在）
 * @param {() => number} [opts.now=Date.now] 注入时钟（墓碑 TTL / 统计 / lastSeenAt 用）
 * @param {{info?: Function, warn?: Function, error?: Function}} [opts.logger] 注入日志
 */
export class ItemService {
  #dataDir
  #fp
  #now
  #logger
  /** @type {Map<string, {item: object, expiresAt: number}>} 实例内存墓碑 */
  #tombstones = new Map()

  constructor(opts = {}) {
    if (!isNonEmptyString(opts.dataDir)) throw new TypeError('ItemService: dataDir 必填')
    this.#dataDir = opts.dataDir
    this.#fp = filePaths(opts.dataDir)
    this.#now = opts.now ?? (() => Date.now())
    this.#logger = opts.logger ?? {}
  }

  get dataDir() { return this.#dataDir }

  /** 仅测试断言用：当前未过期墓碑数（不清理、不写盘）。 */
  get tombstoneCount() {
    const now = this.#now()
    let count = 0
    for (const entry of this.#tombstones.values()) {
      if (entry.expiresAt > now) count += 1
    }
    return count
  }

  // ---------- 内部：读写 ----------

  async #read(file) {
    return entriesOf(await readJson(file))
  }

  async #readBoth() {
    const [memories, archive] = await Promise.all([
      this.#read(this.#fp.memories),
      this.#read(this.#fp.archive),
    ])
    return { memories, archive }
  }

  /** 备份 + 原子写；返回备份路径（文件原先不存在时为 undefined，供回滚判断）。 */
  async #write(file, list) {
    const backup = await backupFile(file)
    await writeAtomic(file, list)
    return backup
  }

  /** 回滚失败时按备份恢复；失败只记日志（不掩盖原始错误）。 */
  async #rollback(file, backup) {
    try {
      if (backup) await copyFile(backup, file)
      else await rm(file, { force: true })
    } catch (error) {
      this.#logger?.warn?.('memory-nebula: 回滚失败，备份文件仍保留', { file, backup, error: error?.message ?? String(error) })
    }
  }

  /** 清掉已过期墓碑（remove / restore 时顺手做）。 */
  #pruneTombstones() {
    const now = this.#now()
    for (const [id, entry] of this.#tombstones) {
      if (entry.expiresAt <= now) this.#tombstones.delete(id)
    }
  }

  // ---------- 更新 ----------

  /**
   * 更新单条记忆（写回它所在的库：主库或归档）。
   * @param {string} id
   * @param {object} patch ⊆ {text,kind,heat,who,pinned,weight}
   * @returns {Promise<object>} 更新后的完整 item
   * @throws {{code: 'not-found'|'invalid'}}
   */
  async update(id, patch) {
    if (!isNonEmptyString(id)) throw invalid('id 必须是非空字符串')
    const normalized = normalizePatch(patch)
    const fp = this.#fp
    const { memories, archive } = await this.#readBoth()

    const mainIndex = memories.findIndex(item => item?.id === id)
    const archiveIndex = mainIndex === -1 ? archive.findIndex(item => item?.id === id) : -1
    if (mainIndex === -1 && archiveIndex === -1) throw notFound(id)

    const fromMain = mainIndex !== -1
    const source = fromMain ? memories : archive
    const index = fromMain ? mainIndex : archiveIndex
    const updated = applyPatch(source[index], normalized)

    // 空 patch 是合法的 no-op：返回当前条目，不写盘、不产生备份。
    if (Object.keys(normalized).length === 0) return updated

    const next = source.slice()
    next[index] = updated
    await this.#write(fromMain ? fp.memories : fp.archive, next)
    this.#logger?.info?.(`memory-nebula: 记忆已更新 ${id}`)
    return updated
  }

  // ---------- 删除 / 撤销 ----------

  /**
   * 软删：从主库或归档移出，写入实例内存墓碑（30 秒内可 restore）。
   * @param {string} id
   * @returns {Promise<{tombstoneId: string}>}
   * @throws {{code: 'not-found'|'invalid'}}
   */
  async remove(id) {
    if (!isNonEmptyString(id)) throw invalid('id 必须是非空字符串')
    const fp = this.#fp
    const { memories, archive } = await this.#readBoth()

    const mainIndex = memories.findIndex(item => item?.id === id)
    const archiveIndex = mainIndex === -1 ? archive.findIndex(item => item?.id === id) : -1
    if (mainIndex === -1 && archiveIndex === -1) throw notFound(id)

    const fromMain = mainIndex !== -1
    const source = fromMain ? memories : archive
    const index = fromMain ? mainIndex : archiveIndex
    const item = source[index]

    const next = source.slice()
    next.splice(index, 1)
    await this.#write(fromMain ? fp.memories : fp.archive, next)

    this.#pruneTombstones()
    this.#tombstones.set(id, { item, expiresAt: this.#now() + TOMBSTONE_TTL_MS })
    this.#logger?.info?.(`memory-nebula: 记忆已删除（墓碑 30s）${id}`)
    return { tombstoneId: id }
  }

  /**
   * 撤销删除：墓碑未过期 → 写回主库（backup + atomic），移除墓碑。
   * 主库若已存在同 id 条目（并发/重复恢复）抛 conflict，避免产生重复 id。
   * @param {string} id
   * @returns {Promise<object>} 恢复后的完整 item（已移除 archiveAt）
   * @throws {{code: 'gone'|'conflict'|'invalid'}}
   */
  async restore(id) {
    if (!isNonEmptyString(id)) throw invalid('id 必须是非空字符串')
    this.#pruneTombstones()
    const entry = this.#tombstones.get(id)
    if (!entry) throw gone(id)

    const fp = this.#fp
    const memories = await this.#read(fp.memories)
    if (memories.some(item => item?.id === id)) {
      throw serviceError('conflict', `主库已存在同 id 记忆：${id}`)
    }

    const restored = { ...entry.item }
    // 主库不放带 archiveAt 的条目（合同 §4 归档判定）。
    delete restored.archiveAt
    await this.#write(fp.memories, memories.concat([restored]))
    this.#tombstones.delete(id)
    this.#logger?.info?.(`memory-nebula: 记忆已恢复 ${id}`)
    return restored
  }

  // ---------- 归档 / 恢复 ----------

  /**
   * 批量归档或取消归档；不存在的 id 跳过，不整体失败。
   * 原子性：先读两份 → 算新主库/新归档 → 「先写新增侧、再写移除侧」，后写失败回滚先写的。
   * @param {string[]} ids
   * @param {'archive'|'restore'} direction
   * @returns {Promise<{archived: number, restored: number}>}
   * @throws {{code: 'invalid'}}
   */
  async archive(ids, direction) {
    if (direction !== 'archive' && direction !== 'restore') {
      throw invalid("direction 只支持 'archive' 或 'restore'")
    }
    const wanted = normalizeIds(ids)
    if (wanted.size === 0) return { archived: 0, restored: 0 }

    const fp = this.#fp
    const { memories, archive } = await this.#readBoth()
    const now = this.#now()

    if (direction === 'archive') {
      const moving = []
      const nextMemories = []
      for (const item of memories) {
        if (wanted.has(item?.id)) moving.push({ ...item, archiveAt: now })
        else nextMemories.push(item)
      }
      if (moving.length === 0) return { archived: 0, restored: 0 }

      const movingIds = new Set(moving.map(item => item.id))
      const nextArchive = archive.filter(item => !movingIds.has(item?.id)).concat(moving)

      // 先归档（新增侧），再从主库移除；后一步失败则回滚归档。
      const archiveBackup = await this.#write(fp.archive, nextArchive)
      try {
        await this.#write(fp.memories, nextMemories)
      } catch (error) {
        await this.#rollback(fp.archive, archiveBackup)
        throw error
      }
      this.#logger?.info?.(`memory-nebula: 已归档 ${moving.length} 条`)
      return { archived: moving.length, restored: 0 }
    }

    const moving = []
    const nextArchive = []
    for (const item of archive) {
      if (wanted.has(item?.id)) {
        const { archiveAt, ...restoredItem } = item
        moving.push(restoredItem)
      } else {
        nextArchive.push(item)
      }
    }
    if (moving.length === 0) return { archived: 0, restored: 0 }

    const movingIds = new Set(moving.map(item => item.id))
    const nextMemories = memories.filter(item => !movingIds.has(item?.id)).concat(moving)

    // 先回主库（新增侧），再从归档移除；后一步失败则回滚主库。
    const memoriesBackup = await this.#write(fp.memories, nextMemories)
    try {
      await this.#write(fp.archive, nextArchive)
    } catch (error) {
      await this.#rollback(fp.memories, memoriesBackup)
      throw error
    }
    this.#logger?.info?.(`memory-nebula: 已从归档恢复 ${moving.length} 条`)
    return { archived: 0, restored: moving.length }
  }

  // ---------- 复习 ----------

  /**
   * 标记复习：每条置 lastSeenAt=now、reviewCount=(reviewCount ?? 0)+1（主库与归档都查）。
   * 不存在的 id 跳过；只写实际变化的文件。
   * @param {string[]} ids
   * @returns {Promise<{reviewed: number}>}
   * @throws {{code: 'invalid'}}
   */
  async review(ids) {
    const wanted = normalizeIds(ids)
    if (wanted.size === 0) return { reviewed: 0 }

    const fp = this.#fp
    const { memories, archive } = await this.#readBoth()
    const now = this.#now()

    let reviewed = 0
    const nextMemories = memories.map(item => {
      if (!wanted.has(item?.id)) return item
      reviewed += 1
      return { ...item, lastSeenAt: now, reviewCount: (isFiniteNumber(item?.reviewCount) ? item.reviewCount : 0) + 1 }
    })
    const nextArchive = archive.map(item => {
      if (!wanted.has(item?.id)) return item
      reviewed += 1
      return { ...item, lastSeenAt: now, reviewCount: (isFiniteNumber(item?.reviewCount) ? item.reviewCount : 0) + 1 }
    })
    if (reviewed === 0) return { reviewed: 0 }

    const mainChanged = reviewed > 0 && memories.some(item => wanted.has(item?.id))
    const archiveChanged = archive.some(item => wanted.has(item?.id))

    if (mainChanged) {
      const memoriesBackup = await this.#write(fp.memories, nextMemories)
      if (archiveChanged) {
        try {
          await this.#write(fp.archive, nextArchive)
        } catch (error) {
          await this.#rollback(fp.memories, memoriesBackup)
          throw error
        }
      }
    } else if (archiveChanged) {
      await this.#write(fp.archive, nextArchive)
    }

    return { reviewed }
  }

  // ---------- 总览 ----------

  /**
   * store 侧总览统计（合同 §2.3 去掉 indexStatus/migration，由 routes.js 合并）。
   *
   * 口径（写清以便审查）：
   * - total = 主库 + 归档条数（记忆总数含已归档，与 indexStatus.count 覆盖范围一致）；
   * - archived = archive.json 条数，是 total 的子集；
   * - todayNew = 主库 + 归档中 ts（退化 createdAt）落在「本地时区今天」的条数；
   * - kinds = 主库 + 归档按 kind 合计，固定返回五个分类（没有的为 0，未知 kind 忽略）；
   * - dueReview / recent / fading 只看非归档条目：dueReview = retentionOf(m, now) < 0.3 的条数，
   *   recent = ts desc 前 5，fading = retention < 0.3 按 retention asc 前 5（留存最低的排前面）。
   *   返回的条目为原样 item（不注入计算字段）。
   * @returns {Promise<{total: number, archived: number, todayNew: number, dueReview: number, kinds: Record<string, number>, recent: object[], fading: object[]}>}
   */
  async overview() {
    const now = this.#now()
    const { memories, archive } = await this.#readBoth()

    const kinds = {}
    for (const kind of KINDS) kinds[kind] = 0
    const all = memories.concat(archive)
    for (const item of all) {
      if (Object.hasOwn(kinds, item?.kind)) kinds[item.kind] += 1
    }

    const dayStart = startOfLocalDay(now)
    const nextDayStart = startOfNextLocalDay(now)
    let todayNew = 0
    for (const item of all) {
      const ts = tsOf(item)
      if (ts >= dayStart && ts < nextDayStart) todayNew += 1
    }

    const scored = memories.map(item => ({ item, retention: retentionOf(item, now) }))
    const fading = scored
      .filter(entry => entry.retention < FADING_THRESHOLD)
      .sort((a, b) => a.retention - b.retention)
    const recent = memories.slice().sort((a, b) => tsOf(b) - tsOf(a)).slice(0, 5)

    return {
      total: all.length,
      archived: archive.length,
      todayNew,
      dueReview: fading.length,
      kinds,
      recent,
      fading: fading.slice(0, 5).map(entry => entry.item),
    }
  }
}
