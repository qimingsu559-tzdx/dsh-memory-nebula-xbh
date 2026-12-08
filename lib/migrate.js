// lib/migrate.js — 旧库迁移：检测、dry-run、复制、校验、记录、断点恢复
//
// 只读旧目录，绝不修改/删除/重命名；目标写盘走原子写；任何校验不一致立即中止并保留现场。

import path from 'node:path'
import { mkdir, readdir, rename, stat, statfs, unlink } from 'node:fs/promises'
import { filePaths } from './paths.js'
import * as store from './store.js'
import { validateMemories, formatValidationError } from './validate.js'
import { migrateConfig } from './config.js'

const TRANSACTION_FILE = '.archive-transaction.json'

/** 迁移失败/中止时抛出的结构化错误。 */
export class MigrationError extends Error {
  constructor(code, details = {}) {
    super(code)
    this.name = 'MigrationError'
    this.code = code
    this.details = details
  }
}

function messageOf(error) {
  if (error instanceof MigrationError) {
    const { code, details } = error
    switch (code) {
      case 'SOURCE_MISSING':
        return '找不到旧记忆库（源目录不存在）'
      case 'TRANSACTION_PENDING':
        return '旧库有未完成的归档事务，请先启动旧插件完成恢复'
      case 'PARSE_ERROR':
        return `memories.json 解析失败：${details.reason}`
      case 'VALIDATION_FAILED':
        return details.line ?? '校验失败'
      case 'TARGET_EXISTS':
        return '目标目录已有记忆，请选择合并/覆盖/取消'
      case 'DISK_INSUFFICIENT':
        return `可用空间不足，需要约 ${details.requiredMB} MB`
      case 'HASH_MISMATCH':
        return '读回校验 hash 与源不一致'
      case 'READBACK_VALIDATION_FAILED':
        return details.line ?? '目标读回校验失败'
      default:
        return `迁移失败（${code}）`
    }
  }
  return error?.message ?? String(error)
}

/** 检测旧目录：是否存在源、是否有未完成事务。 */
export async function inspectSource(sourceDir) {
  const sp = filePaths(sourceDir)
  const sourceExists = await store.exists(sp.memories)
  const transaction = path.join(sourceDir, TRANSACTION_FILE)
  const transactionPending = await store.exists(transaction)
  return { sourceDir, sourceExists, transactionPending, transaction }
}

/**
 * 迁移前的只读规划（dry-run 的核心）。
 * @returns 计划对象，`error` 非空表示中止原因。
 */
export async function planMigration(sourceDir, targetDir) {
  const plan = {
    source: sourceDir,
    target: targetDir,
    sourceExists: false,
    transactionPending: false,
    targetExists: false,
    sourceCount: 0,
    targetCount: 0,
    toCopy: 0,
    conflicts: 0,
    archivedCount: 0,
    error: undefined,
  }

  const { sourceExists, transactionPending } = await inspectSource(sourceDir)
  plan.sourceExists = sourceExists
  plan.transactionPending = transactionPending
  if (transactionPending) {
    plan.error = { code: 'TRANSACTION_PENDING' }
    return plan
  }
  if (!sourceExists) {
    plan.error = { code: 'SOURCE_MISSING' }
    return plan
  }

  const sp = filePaths(sourceDir)
  const tp = filePaths(targetDir)

  let sourceMemories
  try {
    const text = await store.readText(sp.memories)
    sourceMemories = JSON.parse(text)
  } catch (error) {
    plan.error = { code: 'PARSE_ERROR', reason: error.message }
    return plan
  }

  const validation = validateMemories(sourceMemories)
  if (!validation.ok) {
    plan.error = {
      code: 'VALIDATION_FAILED',
      no: validation.errors[0].no,
      line: formatValidationError(validation.errors[0]),
    }
    return plan
  }

  plan.sourceCount = sourceMemories.length
  plan.toCopy = sourceMemories.length
  plan.archivedCount = (await store.readJson(sp.archive))?.length ?? 0

  const targetMemories = await store.readJson(tp.memories)
  plan.targetExists = Array.isArray(targetMemories) && targetMemories.length > 0
  if (Array.isArray(targetMemories)) {
    plan.targetCount = targetMemories.length
    const targetIds = new Set(targetMemories.map(memory => memory?.id))
    plan.conflicts = sourceMemories.filter(memory => targetIds.has(memory.id)).length
  }

  return plan
}

/** 读迁移状态；未迁移返回 `{ status: 'not-migrated' }`。 */
export async function readMigrationStatus(targetDir) {
  const migration = await store.readJson(filePaths(targetDir).migration)
  if (migration === undefined) return { status: 'not-migrated' }
  return migration
}

/** 中断恢复：上次状态为 running 时清理残留临时文件，不续写半份数据。 */
async function recoverInterrupted(targetDir) {
  const migration = await store.readJson(filePaths(targetDir).migration)
  if (migration?.status !== 'running') return
  let entries
  try {
    entries = await readdir(targetDir)
  } catch {
    return
  }
  await Promise.all(entries
    .filter(name => name.includes('.tmp-'))
    .map(name => unlink(path.join(targetDir, name)).catch(() => {})))
}

/** 覆盖前备份整个目标目录到 `<target>.bak-<ts>`。 */
async function backupTargetDir(targetDir) {
  if (!(await store.exists(targetDir))) return
  const bak = `${targetDir}.bak-${Date.now()}`
  await rename(targetDir, bak)
  return bak
}

/** 磁盘余量检查：按源数据 ×2 + 32 MB 边际估算。 */
async function checkDiskSpace(targetDir, sourceBytes) {
  try {
    const fsInfo = await statfs(path.dirname(targetDir))
    const required = sourceBytes * 2 + 32 * 1024 * 1024
    if (fsInfo.available < required) {
      throw new MigrationError('DISK_INSUFFICIENT', { requiredMB: Math.ceil(required / 1024 / 1024) })
    }
  } catch (error) {
    if (error instanceof MigrationError) throw error
    // statfs 不可用时跳过检查（不因环境差异阻断迁移）。
  }
}

/**
 * 执行迁移。
 * @param {object} [opts]
 * @param {boolean} [opts.dryRun] 只规划不写
 * @param {'cancel'|'overwrite'|'merge'} [opts.mode] 目标已存在时的行为
 * @param {boolean} [opts.backupBeforeOverwrite] 覆盖前备份目标目录
 */
export async function runMigration(sourceDir, targetDir, opts = {}) {
  const { dryRun = false, mode = 'cancel', backupBeforeOverwrite = true } = opts
  const startedAt = Date.now()
  const sp = filePaths(sourceDir)
  const tp = filePaths(targetDir)

  const plan = await planMigration(sourceDir, targetDir)
  if (plan.error) throw new MigrationError(plan.error.code, plan.error)

  if (dryRun) {
    return { dryRun: true, ...plan }
  }

  if (plan.targetExists && mode === 'cancel') {
    throw new MigrationError('TARGET_EXISTS', plan)
  }

  await recoverInterrupted(targetDir)

  if (plan.targetExists && mode === 'overwrite' && backupBeforeOverwrite) {
    await backupTargetDir(targetDir)
  }

  // 先落 running 状态，中断后可被 recoverInterrupted 识别。
  await store.writeAtomic(tp.migration, {
    version: 1,
    status: 'running',
    source: sourceDir,
    target: targetDir,
    counts: {},
    hashes: {},
    configIgnored: [],
    startedAt,
    finishedAt: null,
  })

  try {
    const sourceMemories = JSON.parse(await store.readText(sp.memories))
    const validation = validateMemories(sourceMemories)
    if (!validation.ok) {
      throw new MigrationError('VALIDATION_FAILED', {
        no: validation.errors[0].no,
        line: formatValidationError(validation.errors[0]),
      })
    }

    const sourceArchive = (await store.readJson(sp.archive)) ?? []
    const sourceFade = (await store.readJson(sp.fadeState)) ?? {}
    const sourceConfig = (await store.readJson(sp.config)) ?? {}
    const sourceAutoLog = await store.readText(sp.autoLog)
    const sourceImportLedger = await store.readText(sp.importLedger)

    const sourceBytes = (await Promise.all(
      [sp.memories, sp.archive, sp.fadeState, sp.config, sp.autoLog, sp.importLedger]
        .map(async file => ((await store.exists(file)) ? (await stat(file)).size : 0)),
    )).reduce((sum, size) => sum + size, 0)
    await checkDiskSpace(targetDir, sourceBytes)

    // 写目标（原子写）；config 走映射，其余原样复制。
    await store.writeAtomic(tp.memories, sourceMemories)
    await store.writeAtomic(tp.archive, sourceArchive)
    await store.writeAtomic(tp.fadeState, sourceFade)
    const { config: newConfig, ignored } = migrateConfig(sourceConfig)
    await store.writeAtomic(tp.config, newConfig)
    if (sourceAutoLog !== undefined) await store.writeTextAtomic(tp.autoLog, sourceAutoLog)
    if (sourceImportLedger !== undefined) await store.writeTextAtomic(tp.importLedger, sourceImportLedger)

    // 读回目标，重新校验并比对 hash。
    const readback = await store.readJson(tp.memories)
    const readbackValidation = validateMemories(readback)
    if (!readbackValidation.ok) {
      throw new MigrationError('READBACK_VALIDATION_FAILED', {
        no: readbackValidation.errors[0].no,
        line: formatValidationError(readbackValidation.errors[0]),
      })
    }
    const sourceHash = store.hashOf(sourceMemories)
    if (sourceHash !== store.hashOf(readback)) {
      throw new MigrationError('HASH_MISMATCH', { sourceHash, readbackHash: store.hashOf(readback) })
    }

    const migration = {
      version: 1,
      status: 'done',
      source: sourceDir,
      target: targetDir,
      counts: { memories: sourceMemories.length, archived: sourceArchive.length },
      hashes: {
        memories: sourceHash,
        archive: store.hashOf(sourceArchive),
        fadeState: store.hashOf(sourceFade),
      },
      configIgnored: ignored,
      startedAt,
      finishedAt: Date.now(),
    }
    await store.writeAtomic(tp.migration, migration)

    const reportPath = await writeReport(targetDir, migration)

    return { dryRun: false, status: 'done', migration, reportPath, ...plan }
  } catch (error) {
    await store.writeAtomic(tp.migration, {
      version: 1,
      status: 'failed',
      source: sourceDir,
      target: targetDir,
      counts: {},
      hashes: {},
      configIgnored: [],
      error: messageOf(error),
      startedAt,
      finishedAt: Date.now(),
    }).catch(() => {})
    throw error
  }
}

/** 迁移报告 Markdown 落盘 `logs/migrate-<ts>.md`。 */
async function writeReport(targetDir, migration) {
  const logsDir = filePaths(targetDir).logs
  await mkdir(logsDir, { recursive: true })
  const reportPath = path.join(logsDir, `migrate-${migration.finishedAt}.md`)
  const lines = [
    '# 迁移报告',
    '',
    `- 状态：${migration.status}`,
    `- 源目录：${migration.source}`,
    `- 目标目录：${migration.target}`,
    `- 记忆条数：${migration.counts.memories}`,
    `- 归档条数：${migration.counts.archived}`,
    `- 忽略配置字段：${(migration.configIgnored ?? []).join(', ') || '（无）'}`,
    `- 开始：${new Date(migration.startedAt).toISOString()}`,
    `- 结束：${new Date(migration.finishedAt).toISOString()}`,
    '',
    '## 校验',
    '',
    `- memories: \`${migration.hashes.memories}\``,
    `- archive: \`${migration.hashes.archive}\``,
    `- fade-state: \`${migration.hashes.fadeState}\``,
    '',
  ]
  await store.writeTextAtomic(reportPath, lines.join('\n'))
  return reportPath
}

export { messageOf }
