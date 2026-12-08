// lib/backup.js — 备份快照的列表 / 创建 / 恢复
//
// 备份 = 单个 JSON 快照文件 `<dataDir>/backups/backup-<ts>.json`，内容仅
// `{ createdAt, memories, archive, config, fadeState }` 四类数据；
// 索引向量、模型文件、导出 HTML 一律不入备份（M6 接口合同 §7）。
//
// 写盘约定：备份文件与恢复写回都走 lib/store.js 的原子写（tmp + fsync + rename），
// 与全局写操作安全约定保持同一语义。

import path from 'node:path'
import { mkdir, readdir, stat } from 'node:fs/promises'
import { readJson, writeAtomic } from './store.js'
import { filePaths } from './paths.js'

/** 备份操作错误。code 目前使用：'not-found' | 'invalid' | 'name-collision'。 */
export class BackupError extends Error {
  constructor(code, details = {}) {
    super(code)
    this.name = 'BackupError'
    this.code = code
    this.details = details
  }
}

const SNAPSHOT_NAME_RE = /^backup-(\d+)\.json$/

function nameOf(ts) {
  return `backup-${ts}.json`
}

/** 从备份文件名解析 ts；不符合 `backup-<ts>.json` 名称的返回 null。 */
function tsOf(name) {
  if (typeof name !== 'string') return null
  const match = SNAPSHOT_NAME_RE.exec(name)
  return match === null ? null : Number(match[1])
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 取注入时钟；缺省 Date.now，便于测试得到确定时间戳。 */
function clockOf(options) {
  if (options === undefined || options === null) return Date.now
  const { now } = options
  if (now === undefined) return Date.now
  if (typeof now !== 'function') {
    throw new TypeError('options.now 必须是返回毫秒时间戳的函数')
  }
  return now
}

function timestampOf(now) {
  const ts = now()
  if (!Number.isSafeInteger(ts) || ts < 0) {
    throw new TypeError('now() 必须返回非负安全整数时间戳')
  }
  return ts
}

/** 读一个 JSON；缺失（undefined）统一记 null，其余解析错误向上抛。 */
async function readOrNull(filePath) {
  return (await readJson(filePath)) ?? null
}

/**
 * 在 backups 目录里挑一个未占用的时间戳。
 * 同一毫秒内连续备份时顺延 1ms，避免覆盖已有快照（丢备份）。
 */
async function freeTimestamp(backupsDir, now) {
  let ts = timestampOf(now)
  for (let attempt = 0; attempt < 10000; attempt += 1) {
    const name = nameOf(ts)
    try {
      await stat(path.join(backupsDir, name))
    } catch (error) {
      if (error?.code === 'ENOENT') return { ts, name }
      throw error
    }
    ts += 1
  }
  throw new BackupError('name-collision', { backupsDir })
}

/**
 * 列出最近 5 份备份。
 * @param {string} dataDir 数据目录
 * @returns {Promise<{backups: Array<{name: string, ts: number, bytes: number}>}>}
 *   按 ts 降序；目录不存在时为空数组。
 */
export async function listBackups(dataDir) {
  const { backupsDir } = filePaths(dataDir)
  let entries
  try {
    entries = await readdir(backupsDir)
  } catch (error) {
    if (error?.code === 'ENOENT') return { backups: [] }
    throw error
  }

  const backups = []
  for (const name of entries) {
    const ts = tsOf(name)
    if (ts === null) continue
    try {
      const info = await stat(path.join(backupsDir, name))
      if (!info.isFile()) continue
      backups.push({ name, ts, bytes: info.size })
    } catch (error) {
      // 扫描期间被删掉的条目直接跳过，不让列表失败。
      if (error?.code === 'ENOENT') continue
      throw error
    }
  }

  backups.sort((a, b) => b.ts - a.ts || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
  return { backups: backups.slice(0, 5) }
}

/**
 * 为当前数据目录创建一份快照。
 * @param {string} dataDir 数据目录
 * @param {{ now?: () => number }} [options] 测试可注入时钟，缺省 Date.now
 * @returns {Promise<{name: string, ts: number, bytes: number}>}
 */
export async function createBackup(dataDir, options) {
  const now = clockOf(options)
  const fp = filePaths(dataDir)
  const [memories, archive, config, fadeState] = await Promise.all([
    readOrNull(fp.memories),
    readOrNull(fp.archive),
    readOrNull(fp.config),
    readOrNull(fp.fadeState),
  ])

  await mkdir(fp.backupsDir, { recursive: true })
  const { ts, name } = await freeTimestamp(fp.backupsDir, now)
  const filePath = path.join(fp.backupsDir, name)
  const snapshot = {
    createdAt: ts,
    memories: memories ?? [],
    archive: archive ?? [],
    config: config ?? null,
    fadeState: fadeState ?? null,
  }

  await writeAtomic(filePath, snapshot)
  const info = await stat(filePath)
  return { name, ts, bytes: info.size }
}

/**
 * 恢复一份已有快照：先自动备份当前数据，再逐文件写回。
 * @param {string} dataDir 数据目录
 * @param {string} name 备份文件名（形如 `backup-<ts>.json`）
 * @param {{ now?: () => number }} [options] 测试可注入时钟，缺省 Date.now
 * @returns {Promise<{restored: true, backup: string}>} backup 为恢复前自动备份的文件名
 * @throws {BackupError} name 不存在/非法时 code 'not-found'；快照无法解析时 code 'invalid'
 */
export async function restoreBackup(dataDir, name, options) {
  if (tsOf(name) === null) {
    // 非法名（含路径穿越）按不存在处理，不碰任何文件。
    throw new BackupError('not-found', { name })
  }

  const fp = filePaths(dataDir)
  const autoBackup = await createBackup(dataDir, options)
  if (autoBackup.name === name) {
    // freeTimestamp 会跳过已存在的文件名，所以走到这里说明所选快照原本不存在
    // （时间戳恰好等于注入时钟）。此时必须报 not-found，不能读回刚写的自动备份。
    throw new BackupError('not-found', { name })
  }

  let snapshot
  try {
    snapshot = await readJson(path.join(fp.backupsDir, name))
  } catch (error) {
    throw new BackupError('invalid', { name, cause: error })
  }
  if (snapshot === undefined) throw new BackupError('not-found', { name })
  if (!isPlainObject(snapshot)) throw new BackupError('invalid', { name })

  const files = [
    [fp.memories, snapshot.memories ?? []],
    [fp.archive, snapshot.archive ?? []],
    [fp.config, snapshot.config ?? null],
    [fp.fadeState, snapshot.fadeState ?? null],
  ]
  for (const [filePath, value] of files) {
    await writeAtomic(filePath, value)
  }

  return { restored: true, backup: autoBackup.name }
}
