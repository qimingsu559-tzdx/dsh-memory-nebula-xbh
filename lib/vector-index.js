// lib/vector-index.js — 向量索引：manifest.json + vectors.f32 读写、校验、对账、检索
//
// 布局（阶段文档 §4.3 / 接口合同 §7，冻结）：
//   <indexDir>/manifest.json — { version, model, dim, normalized, count, createdAt, checksum, ids }
//   <indexDir>/vectors.f32   — 行优先 count×dim float32 小端，与 manifest.ids 顺序一一对应
//
// 语义：
// - load() 报告五种状态：empty / ok / manifest-missing / size-mismatch / checksum-mismatch，
//   对这四类损坏都不 throw；是否重建由上层（IndexStatus）决定。
// - IndexError 只用于内部/显式场景（manifest JSON 解析失败、addRows 尺寸不符等）。
// - flush() 原子落盘：先 vectors.f32（tmp + fsync + rename），再算 checksum 写 manifest（tmp + rename）。
//   因此「vectors 新、manifest 旧」的不一致窗口只会让下次 load 报 size/checksum 不符 → 触发重建（A9）。
// - createdAt：load('ok') 时保留 manifest 原值（patch 语义）；未加载过旧 manifest 的新索引
//   flush 时取当前时间（rebuild 语义）。
// - scheduleFlush() 防抖 debounceMs；窗口内重入重置计时器；进程退出前调用方需 flush()/close()。

import { createHash, randomBytes } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import { exists, writeAtomic } from './store.js'

export const MANIFEST_VERSION = 1
export const MANIFEST_FILE = 'manifest.json'
export const VECTORS_FILE = 'vectors.f32'

/**
 * 索引相关错误。
 * code ∈ 'manifest-missing' | 'checksum-mismatch' | 'size-mismatch' | 'corrupt'
 */
export class IndexError extends Error {
  constructor(code, message) {
    super(message ?? code)
    this.name = 'IndexError'
    this.code = code
  }
}

/**
 * 读 <indexDir>/manifest.json。
 * @param {string} indexDir
 * @returns {Promise<object|undefined>} manifest 对象；文件不存在返回 undefined
 * @throws {IndexError} code='corrupt'：文件存在但 JSON 解析失败
 */
export async function readManifest(indexDir) {
  let text
  try {
    text = await readFile(path.join(indexDir, MANIFEST_FILE), 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new IndexError('corrupt', 'manifest.json 解析失败')
  }
}

/**
 * vectors.f32 原始字节的校验和。
 * @param {Uint8Array|Buffer} bytes
 * @returns {string} 'sha256:<hex>'
 */
export function checksumVectors(bytes) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

/** 原子写二进制：tmp + fsync + rename（与 store.writeTextAtomic 同语义，失败清理 tmp）。 */
async function writeBinaryAtomic(filePath, buffer) {
  await mkdir(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  let handle
  try {
    handle = await open(tmp, 'w')
    await handle.writeFile(buffer)
    await handle.sync()
    await handle.close()
    handle = undefined
    await rename(tmp, filePath)
  } catch (error) {
    if (handle) {
      try { await handle.close() } catch { /* 保留原始错误 */ }
    }
    try { await unlink(tmp) } catch { /* tmp 可能尚未创建 */ }
    throw error
  }
}

/** manifest schema 校验（合同 §7：字段不多不少）。 */
function isValidManifest(manifest) {
  return Boolean(manifest)
    && manifest.version === MANIFEST_VERSION
    && typeof manifest.model === 'string'
    && Number.isInteger(manifest.dim) && manifest.dim > 0
    && manifest.normalized === true
    && Number.isInteger(manifest.count) && manifest.count >= 0
    && Number.isInteger(manifest.createdAt)
    && typeof manifest.checksum === 'string'
    && Array.isArray(manifest.ids) && manifest.ids.length === manifest.count
}

/** readManifest 的安全版：corrupt 也返回 undefined（触发上层重建）。 */
async function readManifestSafe(indexDir) {
  try {
    return await readManifest(indexDir)
  } catch (error) {
    if (error instanceof IndexError) return undefined
    throw error
  }
}

/**
 * 向量索引：内存 Map<id, Float32Array(dim)> + manifest.json/vectors.f32 落盘。
 */
export class VectorIndex {
  /** @type {Map<string, Float32Array>} */
  #map = new Map()
  #state = 'empty'
  #createdAt = undefined
  #timer = null
  #dirty = false
  #lastError = undefined

  /**
   * @param {object} opts
   * @param {string} opts.indexDir 索引目录（manifest.json / vectors.f32 所在）
   * @param {string} [opts.model='bge-small-zh-v1.5']
   * @param {number} [opts.dim=512]
   * @param {number} [opts.debounceMs=1000] scheduleFlush 防抖窗口
   */
  constructor(opts = {}) {
    if (!opts.indexDir) throw new TypeError('VectorIndex: indexDir 必填')
    this.indexDir = opts.indexDir
    this.model = opts.model ?? 'bge-small-zh-v1.5'
    this.dim = opts.dim ?? 512
    this.debounceMs = opts.debounceMs ?? 1000
  }

  get manifestPath() { return path.join(this.indexDir, MANIFEST_FILE) }
  get vectorsPath() { return path.join(this.indexDir, VECTORS_FILE) }
  get count() { return this.#map.size }
  /** 最近一次 load() 的状态（未 load 过为 'empty'）。 */
  get state() { return this.#state }
  /** scheduleFlush 后台落盘失败的最后一个错误（供诊断）。 */
  get lastError() { return this.#lastError }

  /**
   * 加载并校验索引文件；'ok' 时向量读入内存。四类损坏都返回 state，不 throw。
   * manifest JSON corrupt 视同 'manifest-missing'（触发重建）。
   * manifest.dim 与本实例 dim 不一致时按 'size-mismatch' 处理（语义不符 → 重建），
   * 维度/模型变化的正式判定走 reconcile()。
   * @returns {Promise<{state:'empty'|'ok'|'manifest-missing'|'size-mismatch'|'checksum-mismatch', manifest?:object, count:number}>}
   */
  async load() {
    const manifest = await readManifestSafe(this.indexDir)
    this.#map.clear()
    this.#createdAt = undefined
    this.#dirty = false

    if (!isValidManifest(manifest)) {
      const vectorsExist = await exists(this.vectorsPath)
      this.#state = vectorsExist ? 'manifest-missing' : 'empty'
      return { state: this.#state, count: 0 }
    }

    let bytes
    try {
      bytes = await readFile(this.vectorsPath)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      bytes = undefined
    }
    const expected = manifest.count * manifest.dim * 4
    if (bytes === undefined) {
      if (expected === 0) {
        this.#state = 'ok'
        this.#createdAt = manifest.createdAt
        return { state: 'ok', manifest, count: 0 }
      }
      this.#state = 'size-mismatch'
      return { state: 'size-mismatch', count: 0 }
    }
    if (bytes.byteLength !== expected || manifest.dim !== this.dim) {
      this.#state = 'size-mismatch'
      return { state: 'size-mismatch', count: 0 }
    }
    if (checksumVectors(bytes) !== manifest.checksum) {
      this.#state = 'checksum-mismatch'
      return { state: 'checksum-mismatch', count: 0 }
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (let row = 0; row < manifest.count; row += 1) {
      const vec = new Float32Array(this.dim)
      for (let col = 0; col < this.dim; col += 1) {
        vec[col] = view.getFloat32((row * this.dim + col) * 4, true)
      }
      this.#map.set(manifest.ids[row], vec)
    }
    this.#state = 'ok'
    this.#createdAt = manifest.createdAt
    return { state: 'ok', manifest, count: manifest.count }
  }

  /**
   * 与主库 id 集合对账（合同 §7）。内存未加载时会先 load()。
   * @param {Iterable<string>} storeIds 目标集合（memories ∪ archive 的 id 并集）
   * @returns {Promise<{missing:string[], extra:string[], modelChanged:boolean, dimChanged:boolean, action:'none'|'patch'|'rebuild'}>}
   */
  async reconcile(storeIds) {
    if (this.#state !== 'ok') {
      try { await this.load() } catch { /* 非 ok 状态照常对账，action 会给出 rebuild */ }
    }
    const manifest = await readManifestSafe(this.indexDir)
    const indexIds = this.getIds()
    const indexSet = new Set(indexIds)
    const storeSet = new Set(storeIds ?? [])
    const missing = [...storeSet].filter(id => !indexSet.has(id))
    const extra = indexIds.filter(id => !storeSet.has(id))
    const modelChanged = Boolean(manifest) && manifest.model !== this.model
    const dimChanged = Boolean(manifest) && manifest.dim !== this.dim
    let action
    if (modelChanged || dimChanged) action = 'rebuild'
    else if (this.#state !== 'ok' && this.#state !== 'empty') action = 'rebuild'
    else if (missing.length > 0 || extra.length > 0) action = 'patch'
    else action = 'none'
    return { missing, extra, modelChanged, dimChanged, action }
  }

  /**
   * upsert 行（调用方保证向量已 L2 归一化）。同 id 覆盖、保持原位置。
   * @param {string[]} ids
   * @param {Float32Array} vectors ids.length×dim 行优先
   */
  async addRows(ids, vectors) {
    if (!Array.isArray(ids)) throw new TypeError('addRows: ids 必须是 string[]')
    if (!(vectors instanceof Float32Array)) throw new TypeError('addRows: vectors 必须是 Float32Array')
    if (vectors.length !== ids.length * this.dim) {
      throw new IndexError('size-mismatch', `addRows: vectors.length=${vectors.length}，期望 ${ids.length}×${this.dim}=${ids.length * this.dim}`)
    }
    for (let i = 0; i < ids.length; i += 1) {
      this.#map.set(ids[i], vectors.subarray(i * this.dim, (i + 1) * this.dim).slice())
    }
    if (ids.length > 0) this.#dirty = true
  }

  /** 删除行；不存在的 id 忽略。 */
  async removeRows(ids) {
    let removed = false
    for (const id of ids ?? []) {
      if (this.#map.delete(id)) removed = true
    }
    if (removed) this.#dirty = true
  }

  /** @returns {Float32Array|undefined} 副本；不存在返回 undefined */
  getVector(id) {
    const vec = this.#map.get(id)
    return vec === undefined ? undefined : vec.slice()
  }

  /** 当前内存顺序的 id 列表（load 后 = manifest.ids 顺序）。 */
  getIds() {
    return [...this.#map.keys()]
  }

  /**
   * 立即原子落盘：先 vectors.f32（tmp+fsync+rename），再算 checksum 写 manifest（tmp+rename）。
   * @returns {Promise<object>} 写出的 manifest
   */
  async flush() {
    if (this.#timer) { clearTimeout(this.#timer); this.#timer = null }
    const ids = this.getIds()
    const count = ids.length
    const bytes = Buffer.alloc(count * this.dim * 4)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let offset = 0
    for (const id of ids) {
      const row = this.#map.get(id)
      for (let col = 0; col < this.dim; col += 1) {
        view.setFloat32(offset, row[col], true)
        offset += 4
      }
    }
    await writeBinaryAtomic(this.vectorsPath, bytes)
    const createdAt = this.#createdAt ?? Date.now()
    this.#createdAt = createdAt
    const manifest = {
      version: MANIFEST_VERSION,
      model: this.model,
      dim: this.dim,
      normalized: true,
      count,
      createdAt,
      checksum: checksumVectors(bytes),
      ids,
    }
    await writeAtomic(this.manifestPath, manifest)
    this.#dirty = false
    this.#state = 'ok'
    this.#lastError = undefined
    return manifest
  }

  /** 防抖落盘：debounceMs 窗口内重入重置计时器。后台失败记入 lastError，不 throw。 */
  scheduleFlush() {
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = setTimeout(() => {
      this.#timer = null
      this.flush().catch(error => { this.#lastError = error })
    }, this.debounceMs)
    this.#timer.unref?.()
  }

  /**
   * 余弦 Top-K（向量已归一化 → 点积即余弦）。queryVec 未归一化时先归一化。
   * @param {Float32Array|number[]} queryVec dim 维
   * @param {{k?:number, excludeIds?:Iterable<string>}} [opts]
   * @returns {Promise<{id:string, score:number}[]>} 按 score 降序，最多 k 条
   */
  async searchTopK(queryVec, opts = {}) {
    const k = opts.k ?? 10
    const exclude = new Set(opts.excludeIds ?? [])
    const src = queryVec instanceof Float32Array ? queryVec : Float32Array.from(queryVec ?? [])
    if (src.length !== this.dim) {
      throw new IndexError('size-mismatch', `searchTopK: queryVec 长度 ${src.length} ≠ dim ${this.dim}`)
    }
    const q = src.slice()
    let sum = 0
    for (let i = 0; i < q.length; i += 1) sum += q[i] * q[i]
    const norm = Math.sqrt(sum)
    if (norm > 0) {
      for (let i = 0; i < q.length; i += 1) q[i] /= norm
    }
    const results = []
    for (const [id, vec] of this.#map) {
      if (exclude.has(id)) continue
      let score = 0
      for (let i = 0; i < this.dim; i += 1) score += q[i] * vec[i]
      results.push({ id, score })
    }
    results.sort((a, b) => b.score - a.score)
    return results.slice(0, Math.max(0, k))
  }

  /**
   * 关闭：取消防抖计时器，必要时落盘（仅当索引健康或有未落盘修改，
   * 避免把损坏状态覆盖成空索引），释放内存。
   */
  async close() {
    if (this.#timer) { clearTimeout(this.#timer); this.#timer = null }
    if (this.#state === 'ok' || this.#dirty) await this.flush()
    this.#map.clear()
  }
}
