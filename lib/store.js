// lib/store.js — 记忆读写、校验、备份、原子写
//
// 写操作安全约定（全局不变量 §8）：
// - 先写临时文件 `*.tmp-<pid>-<rand>`，fsync 后原子 rename。
// - 覆盖前先备份（调用方决定，见 backupFile）。
// - 读不到文件视为「不存在」（返回 undefined），不抛错。

import { createHash, randomBytes } from 'node:crypto'
import { copyFile, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises'
import path from 'node:path'

/** 规范化 JSON：对象 key 排序、数组顺序保持，用于稳定 hash。 */
export function canonical(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`
  }
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 值的稳定 hash，形如 `sha256:...`。 */
export function hashOf(value) {
  return `sha256:${sha256Hex(canonical(value))}`
}

/** 读文本；文件不存在返回 undefined。 */
export async function readText(filePath) {
  try {
    return await readFile(filePath, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
}

/** 读并解析 JSON；文件不存在返回 undefined。 */
export async function readJson(filePath) {
  const text = await readText(filePath)
  if (text === undefined) return undefined
  return JSON.parse(text)
}

/** 原子写文本：临时文件 + fsync + rename；失败（如 ENOSPC）清理临时文件。 */
export async function writeTextAtomic(filePath, text) {
  const dir = path.dirname(filePath)
  await mkdir(dir, { recursive: true })
  const tmp = `${filePath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  let handle
  try {
    handle = await open(tmp, 'w')
    await handle.writeFile(text, 'utf8')
    await handle.sync()
    await handle.close()
    handle = undefined
    await rename(tmp, filePath)
  } catch (error) {
    if (handle) {
      try { await handle.close() } catch { /* 保留原始错误 */ }
    }
    // 半成品临时文件不留在目录里；删除失败不掩盖原始错误
    try { await unlink(tmp) } catch { /* tmp 可能尚未创建 */ }
    throw error
  }
}

/** 原子写 JSON（2 空格缩进 + 末尾换行）。 */
export async function writeAtomic(filePath, value) {
  return writeTextAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`)
}

/** 备份一个已存在的文件到 `<file>.bak-<ts>`；不存在返回 undefined。 */
export async function backupFile(filePath) {
  try {
    await stat(filePath)
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
  const bak = `${filePath}.bak-${Date.now()}`
  await copyFile(filePath, bak)
  return bak
}

/** 判断路径是否存在。 */
export async function exists(filePath) {
  try {
    await stat(filePath)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}
