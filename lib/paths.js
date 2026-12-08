// lib/paths.js — 数据目录与文件路径
//
// 约定：
// - 新数据目录  ~/.dsh/memory-nebula/（DSH_HOME 优先，否则 $HOME/.dsh）
// - 旧数据目录  ~/.dsh/memory-engine/（只读，迁移源）
// - 所有路径由本模块统一解析，其他模块不自行拼 DSH_HOME。

import os from 'node:os'
import path from 'node:path'

/** 解析 DSH 主目录：DSH_HOME 优先，缺省 $HOME/.dsh。 */
export function resolveDsHome(env = process.env) {
  return env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

/** 新数据目录（迁移目标）。 */
export function resolveDataDir(env = process.env) {
  return path.join(resolveDsHome(env), 'memory-nebula')
}

/** 旧数据目录（迁移源，只读）。 */
export function resolveSourceDir(env = process.env) {
  return path.join(resolveDsHome(env), 'memory-engine')
}

/** 模型目录：<dataDir>/models/<model>（M2）。 */
export function modelDir(dataDir, model = 'bge-small-zh-v1.5') {
  return path.join(dataDir, 'models', model)
}

/** 向量索引文件路径（M2）：index/manifest.json + index/vectors.f32。 */
export function indexPaths(dataDir) {
  const dir = path.join(dataDir, 'index')
  return {
    dir,
    manifest: path.join(dir, 'manifest.json'),
    vectors: path.join(dir, 'vectors.f32'),
  }
}

/** 一个数据目录下的全部文件路径。新旧目录共用命名，migration/logs 仅新目录用。 */
export function filePaths(dir) {
  return {
    dir,
    memories: path.join(dir, 'memories.json'),
    archive: path.join(dir, 'archive.json'),
    fadeState: path.join(dir, 'fade-state.json'),
    config: path.join(dir, 'config.json'),
    migration: path.join(dir, 'migration.json'),
    autoLog: path.join(dir, 'auto-log.json'),
    importLedger: path.join(dir, 'import-ledger.json'),
    logs: path.join(dir, 'logs'),
    cache: path.join(dir, 'cache'),
    mapCache: path.join(dir, 'cache', 'map.json'),
    exportsDir: path.join(dir, 'exports'),
    backupsDir: path.join(dir, 'backups'),
  }
}
