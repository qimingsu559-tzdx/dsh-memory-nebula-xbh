// lib/embed/model.js — 模型下载、校验与台账
//
// 冻结合同：docs/interfaces/M2-接口合同.md §6。
// 规则：镜像 failover、.part + Range 断点续传、sha256 校验、原子 rename、
//       files.json 台账、同 modelDir 单飞锁、离线预置、AbortSignal。
// 抛到模块外的错误一律是 ModelError（code: network/checksum/not-found/cancelled/in-progress/disk）。

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { writeTextAtomic } from '../store.js'

export const MODEL_NAME = 'bge-small-zh-v1.5'
export const MODEL_REPO = 'Xenova/bge-small-zh-v1.5'

/** 合同 §0 表格照抄：4 个模型文件的仓库路径、字节数与 sha256。 */
export const MODEL_FILES = [
  { name: 'model_quantized.onnx', path: 'onnx/model_quantized.onnx', size: 24010842, sha256: '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc' },
  { name: 'tokenizer.json', path: 'tokenizer.json', size: 439125, sha256: '48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26' },
  { name: 'vocab.txt', path: 'vocab.txt', size: 109540, sha256: '45bbac6b341c319adc98a532532882e91a9cefc0329aa57bac9ae761c27b291c' },
  { name: 'config.json', path: 'config.json', size: 716, sha256: 'd4193ead3a810fd694fa8a31d7fc72fbaebc0668b603e398734bf2f6538ff42f' },
]

/** 镜像顺序（冻结）：hf-mirror → huggingface → modelscope。 */
export const MIRRORS = [
  { id: 'hf-mirror', build: (repo, p) => `https://hf-mirror.com/${repo}/resolve/main/${p}` },
  { id: 'huggingface', build: (repo, p) => `https://huggingface.co/${repo}/resolve/main/${p}` },
  { id: 'modelscope', build: (repo, p) => `https://www.modelscope.cn/models/${repo}/resolve/master/${p}` },
]

/**
 * 把用户选中的镜像排到最前；'auto' 或未知 id 保持冻结顺序。
 * 只影响尝试顺序，failover 仍然会走到其余镜像。
 */
function orderMirrors(mirrors, preferred) {
  if (!preferred || preferred === 'auto') return mirrors
  const index = mirrors.findIndex(m => m.id === preferred)
  if (index <= 0) return mirrors
  return [mirrors[index], ...mirrors.slice(0, index), ...mirrors.slice(index + 1)]
}

/** 模型模块统一错误类型；code ∈ 'network'|'checksum'|'not-found'|'cancelled'|'in-progress'|'disk'。 */
export class ModelError extends Error {
  /**
   * @param {string} code 冻结错误码之一
   * @param {string} message 人读信息（network/checksum 附各镜像错误摘要）
   */
  constructor(code, message) {
    super(message)
    this.name = 'ModelError'
    this.code = code
  }
}

/**
 * @typedef {object} ModelFileSpec
 * @property {string} name 模型目录内的文件名
 * @property {string} path 仓库内相对路径
 * @property {number} size 期望字节数
 * @property {string} sha256 期望 sha256（hex）
 */

/**
 * @typedef {object} ModelOps
 * @property {(p: { file: string, fileIndex: number, fileCount: number, receivedBytes: number, totalBytes: number }) => void} [onProgress]
 *   进度回调；receivedBytes 含续传起点、单调不减。回调抛错会被忽略（不影响下载）。
 * @property {AbortSignal} [signal] abort → 保留 .part、throw ModelError('cancelled')
 * @property {{ id: string, build: (repo: string, p: string) => string }[]} [mirrors] 注入镜像（测试用）
 * @property {typeof fetch} [fetchImpl] 注入 fetch（测试用）
 * @property {ModelFileSpec[]} [expected] 注入期望文件规格（测试用小文件）
 */

const LEDGER_FILE = 'files.json'

/** 进程内单飞锁：key = path.resolve(modelDir)。 */
const inFlight = new Map()

function isAbortError(error, signal) {
  return Boolean(signal?.aborted) || error?.name === 'AbortError'
}

/** stat；ENOENT → undefined；其他错误 → ModelError('disk')。 */
async function statFile(target) {
  try {
    return await stat(target)
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw new ModelError('disk', `读取文件状态失败 ${target}: ${error?.message ?? error}`)
  }
}

/** unlink；文件不存在视为成功；其他错误 → ModelError('disk')。 */
async function unlinkQuiet(target) {
  try {
    await unlink(target)
  } catch (error) {
    if (error?.code === 'ENOENT') return
    throw new ModelError('disk', `删除文件失败 ${target}: ${error?.message ?? error}`)
  }
}

async function ensureDir(dir) {
  try {
    await mkdir(dir, { recursive: true })
  } catch (error) {
    throw new ModelError('disk', `创建目录失败 ${dir}: ${error?.message ?? error}`)
  }
}

/** 流式计算文件 sha256（hex）。 */
async function sha256File(filePath) {
  const hash = createHash('sha256')
  await pipeline(createReadStream(filePath), hash)
  return hash.digest('hex')
}

/** 读 files.json 台账；不存在或损坏（非法 JSON）→ undefined。 */
async function readLedger(modelDir) {
  try {
    const text = await readFile(path.join(modelDir, LEDGER_FILE), 'utf8')
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed : undefined
  } catch {
    return undefined
  }
}

/** 进度回调安全调用：回调自身抛错不外泄。 */
function emitProgress(onProgress, file, fileIndex, fileCount, receivedBytes, totalBytes) {
  if (typeof onProgress !== 'function') return
  try {
    onProgress({ file, fileIndex, fileCount, receivedBytes, totalBytes })
  } catch {
    // 进度回调的错误不参与下载语义，忽略
  }
}

/** 组装 files.json 台账并原子落盘。 */
async function writeLedger(modelDir, source, entries) {
  const ledger = {
    version: 1,
    model: MODEL_NAME,
    source,
    createdAt: Date.now(),
    files: entries,
  }
  try {
    await writeTextAtomic(path.join(modelDir, LEDGER_FILE), `${JSON.stringify(ledger, null, 2)}\n`)
  } catch (error) {
    if (error instanceof ModelError) throw error
    throw new ModelError('disk', `写入台账失败: ${error?.message ?? error}`)
  }
  return ledger
}

/**
 * 只读快检：只比 size + 读 files.json（不现算大文件 hash）。
 * sha256 仅当 files.json 有记录时带出。
 * @param {string} modelDir
 * @param {{ expected?: ModelFileSpec[] }} [opts] expected 注入仅测试用，默认 MODEL_FILES
 * @returns {Promise<{ complete: boolean, files: { name: string, exists: boolean, size: number|null, sha256?: string }[], missing: string[] }>}
 */
export async function checkModel(modelDir, opts = {}) {
  const expected = opts?.expected ?? MODEL_FILES
  const ledger = await readLedger(modelDir)
  const ledgerByName = new Map(
    Array.isArray(ledger?.files) ? ledger.files.filter(f => f && typeof f.name === 'string').map(f => [f.name, f]) : [],
  )
  const files = []
  const missing = []
  let complete = true
  for (const spec of expected) {
    const target = path.join(modelDir, spec.name)
    const info = await statFile(target)
    const exists = info?.isFile() === true
    const size = exists ? Number(info.size) : null
    const entry = { name: spec.name, exists, size }
    const recorded = ledgerByName.get(spec.name)
    if (typeof recorded?.sha256 === 'string') entry.sha256 = recorded.sha256
    files.push(entry)
    if (!exists || size !== spec.size) {
      complete = false
      missing.push(spec.name)
    }
  }
  return { complete, files, missing }
}

/**
 * 完整校验：逐文件算 sha256 对比 expected（默认 MODEL_FILES）。
 * @param {string} modelDir
 * @param {{ expected?: ModelFileSpec[] }} [opts]
 * @returns {Promise<{ ok: boolean, errors: { name: string, reason: string }[] }>}
 */
export async function verifyModel(modelDir, opts = {}) {
  const expected = opts?.expected ?? MODEL_FILES
  const errors = []
  for (const spec of expected) {
    const target = path.join(modelDir, spec.name)
    const info = await statFile(target)
    if (!info?.isFile()) {
      errors.push({ name: spec.name, reason: 'missing' })
      continue
    }
    if (Number(info.size) !== spec.size) {
      errors.push({ name: spec.name, reason: `size-mismatch: 期望 ${spec.size}，实际 ${info.size}` })
      continue
    }
    const actual = await sha256File(target)
    if (actual !== spec.sha256) {
      errors.push({ name: spec.name, reason: `sha256-mismatch: 期望 ${spec.sha256}，实际 ${actual}` })
    }
  }
  return { ok: errors.length === 0, errors }
}

// ---------------------------------------------------------------------------
// 重定向白名单（隐私承诺）：镜像的 3xx 只允许落到自有域或已声明的 CDN 域
// ---------------------------------------------------------------------------

/** 精确匹配的允许主机。 */
const REDIRECT_ALLOWED_HOSTS = new Set(['hf-mirror.com', 'huggingface.co', 'www.modelscope.cn'])
/** 后缀匹配的允许域（含裸域）：*.xethub.hf.co 与 *.modelscope.cn。 */
const REDIRECT_ALLOWED_SUFFIXES = ['xethub.hf.co', 'modelscope.cn']
/** 需要自己跟的 3xx 状态码。 */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
/** 单个镜像最多跟几跳。 */
const MAX_REDIRECTS = 5

/**
 * hostname 是否在重定向白名单内：精确主机 + 后缀域（含裸域）。
 * 只做字符串匹配，不做 DNS 解析；hostname 由 URL 解析器归一化（小写、punycode）。
 * @param {string} hostname
 * @returns {boolean}
 */
function isAllowedRedirectHost(hostname) {
  const host = String(hostname ?? '').toLowerCase()
  if (host === '') return false
  if (REDIRECT_ALLOWED_HOSTS.has(host)) return true
  return REDIRECT_ALLOWED_SUFFIXES.some(suffix => host === suffix || host.endsWith('.' + suffix))
}

/**
 * redirect:'manual' 自己跟 3xx，并校验每一跳的目标主机。
 * 返回 { response }（最终非 3xx 响应）或 { reason }（该镜像按 network 失败）。
 * 网络异常与 abort 原样抛给调用方，沿用既有 cancelled/network 语义。
 * @param {string} url
 * @param {{ headers?: Record<string, string>, signal?: AbortSignal, fetchImpl: typeof fetch }} ctx
 */
async function fetchWithRedirectAllowlist(url, { headers, signal, fetchImpl }) {
  let currentUrl = url
  let redirects = 0
  for (;;) {
    const response = await fetchImpl(currentUrl, { redirect: 'manual', signal, headers })
    if (!REDIRECT_STATUSES.has(response.status)) return { response }
    let location
    try {
      location = response.headers?.get?.('location') ?? undefined
    } catch {
      location = undefined
    }
    try {
      await response.body?.cancel()
    } catch {
      // 中间响应体取消失败不影响重定向语义
    }
    if (!location) return { reason: 'HTTP ' + response.status + ' 缺少 Location' }
    redirects += 1
    if (redirects > MAX_REDIRECTS) return { reason: 'redirect-limit: 超过 ' + MAX_REDIRECTS + ' 跳' }
    let next
    try {
      next = new URL(location, currentUrl)
    } catch {
      return { reason: 'Location 无法解析: ' + location }
    }
    if (next.protocol !== 'https:' && next.protocol !== 'http:') {
      return { reason: '不允许的重定向协议: ' + next.protocol }
    }
    if (!isAllowedRedirectHost(next.hostname)) return { reason: 'redirect-host' }
    currentUrl = next.toString()
  }
}

/**
 * 单镜像单次下载尝试。结果三态：
 * - { ok: true }                     传输完成且 sha256 通过，.part 已原子 rename 为目标名
 * - { ok: false, kind: 'network' }   404/5xx/网络错误/416；.part 保留（供续传）
 * - { ok: false, kind: 'checksum' }  传输完成但 sha256 不符；.part 已删除（换镜像从头下）
 * ModelError（cancelled/disk）直接向上抛。
 */
async function attemptDownload(mirror, spec, modelDir, ctx) {
  const { expectedSize, expectedSha, onProgress, signal, fetchImpl, fileIndex, fileCount } = ctx
  const partPath = path.join(modelDir, `${spec.name}.part`)
  const finalPath = path.join(modelDir, spec.name)
  let url
  try {
    url = mirror.build(MODEL_REPO, spec.path)
  } catch (error) {
    return { ok: false, kind: 'network', reason: `URL 构造失败: ${error?.message ?? error}` }
  }

  let partStat = await statFile(partPath)
  if (partStat && !partStat.isFile()) {
    await unlinkQuiet(partPath)
    partStat = undefined
  }
  // .part 比期望还大 = 脏数据，删掉从头下，避免 Range 语义混乱
  if (partStat && Number(partStat.size) > expectedSize) {
    await unlinkQuiet(partPath)
    partStat = undefined
  }
  const startBytes = partStat ? Number(partStat.size) : 0

  let response
  try {
    const headers = startBytes > 0 ? { Range: `bytes=${startBytes}-` } : undefined
    const followed = await fetchWithRedirectAllowlist(url, { headers, signal, fetchImpl })
    if (!followed.response) {
      return { ok: false, kind: 'network', reason: followed.reason }
    }
    response = followed.response
  } catch (error) {
    if (isAbortError(error, signal)) {
      throw new ModelError('cancelled', `下载已取消: ${spec.name}（${mirror.id}）`)
    }
    return { ok: false, kind: 'network', reason: `${error?.message ?? error}` }
  }

  try {
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      return { ok: false, kind: 'network', reason: `HTTP ${response.status}` }
    }
    // 416 已被 !ok 拦截；206 → 追加续传；200 → 从头写（服务端无视 Range）
    const resume = response.status === 206 && startBytes > 0
    let received = resume ? startBytes : 0
    let handle
    try {
      handle = await open(partPath, resume ? 'a' : 'w')
    } catch (error) {
      throw new ModelError('disk', `打开 ${partPath} 失败: ${error?.message ?? error}`)
    }
    try {
      emitProgress(onProgress, spec.name, fileIndex, fileCount, received, expectedSize)
      const reader = response.body?.getReader()
      if (!reader) throw new TypeError('响应没有可读 body')
      for (;;) {
        let chunk
        try {
          chunk = await reader.read()
        } catch (error) {
          if (isAbortError(error, signal)) {
            throw new ModelError('cancelled', `下载已取消: ${spec.name}（${mirror.id}）`)
          }
          return { ok: false, kind: 'network', reason: `传输中断: ${error?.message ?? error}` }
        }
        if (chunk.done) break
        const bytes = chunk.value
        try {
          await handle.write(bytes)
        } catch (error) {
          throw new ModelError('disk', `写入 ${partPath} 失败: ${error?.message ?? error}`)
        }
        received += bytes.length
        emitProgress(onProgress, spec.name, fileIndex, fileCount, received, expectedSize)
      }
    } finally {
      try { await handle.close() } catch { /* 忽略关闭错误 */ }
    }

    const actual = await sha256File(partPath)
    if (actual !== expectedSha) {
      await unlinkQuiet(partPath)
      return { ok: false, kind: 'checksum', reason: `sha256 不符: 期望 ${expectedSha}，实际 ${actual}` }
    }
    try {
      await rename(partPath, finalPath)
    } catch (error) {
      throw new ModelError('disk', `原子重命名失败 ${partPath} → ${finalPath}: ${error?.message ?? error}`)
    }
    return { ok: true }
  } finally {
    await response.body?.cancel().catch(() => {})
  }
}

/** 单文件按镜像顺序下载（冻结规则 2/3/4/5）。 */
async function downloadFileWithMirror(spec, modelDir, ctx) {
  const { mirrors, signal } = ctx
  if (mirrors.length === 0) {
    throw new ModelError('network', `${spec.name}: 没有可用镜像`)
  }
  const failures = []
  let sawChecksum = false
  for (const mirror of mirrors) {
    if (signal?.aborted) {
      throw new ModelError('cancelled', `下载已取消: ${spec.name}`)
    }
    let outcome
    try {
      outcome = await attemptDownload(mirror, spec, modelDir, ctx)
    } catch (error) {
      if (error instanceof ModelError) throw error
      throw new ModelError('network', `${spec.name}（${mirror.id}）: ${error?.message ?? error}`)
    }
    if (outcome.ok) return mirror.id
    failures.push(`${mirror.id}: [${outcome.kind}] ${outcome.reason}`)
    if (outcome.kind === 'checksum') sawChecksum = true
  }
  const code = sawChecksum ? 'checksum' : 'network'
  throw new ModelError(code, `${spec.name} 在所有镜像上失败 → ${failures.join(' | ')}`)
}

/** downloadModel 的锁内实现（ensureModel 复用）。 */
async function downloadModelLocked(modelDir, opts = {}) {
  const expected = opts?.expected ?? MODEL_FILES
  const mirrors = orderMirrors(opts?.mirrors ?? MIRRORS, opts?.mirror)
  const fetchImpl = opts?.fetchImpl ?? fetch
  const signal = opts?.signal
  const onProgress = opts?.onProgress

  await ensureDir(modelDir)
  const oldLedger = await readLedger(modelDir)
  const oldByName = new Map(
    Array.isArray(oldLedger?.files) ? oldLedger.files.filter(f => f && typeof f.name === 'string').map(f => [f.name, f]) : [],
  )

  const entries = []
  let usedMirror
  for (let fileIndex = 0; fileIndex < expected.length; fileIndex++) {
    const spec = expected[fileIndex]
    if (signal?.aborted) {
      throw new ModelError('cancelled', `下载已取消: ${spec.name}`)
    }
    const finalPath = path.join(modelDir, spec.name)
    const existing = await statFile(finalPath)
    if (existing?.isFile() && Number(existing.size) === spec.size) {
      // 已存在且 size 正确 → 校验 sha256 后跳过；损坏则删除重下（规则 1 + 损坏自愈）
      const actual = await sha256File(finalPath)
      if (actual === spec.sha256) {
        const recorded = oldByName.get(spec.name)
        entries.push({
          name: spec.name,
          size: spec.size,
          sha256: actual,
          downloadedAt: typeof recorded?.downloadedAt === 'number' ? recorded.downloadedAt : Date.now(),
        })
        emitProgress(onProgress, spec.name, fileIndex, expected.length, spec.size, spec.size)
        continue
      }
      await unlinkQuiet(finalPath)
    }
    const mirrorId = await downloadFileWithMirror(spec, modelDir, {
      mirrors,
      signal,
      fetchImpl,
      onProgress,
      fileIndex,
      fileCount: expected.length,
      expectedSize: spec.size,
      expectedSha: spec.sha256,
    })
    if (usedMirror === undefined) usedMirror = mirrorId
    entries.push({ name: spec.name, size: spec.size, sha256: spec.sha256, downloadedAt: Date.now() })
  }

  const source = usedMirror ?? 'offline'
  const ledger = await writeLedger(modelDir, source, entries)
  return { complete: true, ledger, usedMirror: source }
}

/**
 * 下载缺失文件（冻结规则 1–6、8–10）。
 * 同一 modelDir 已有下载进行中 → ModelError('in-progress')（进程内单飞锁）。
 * @param {string} modelDir
 * @param {ModelOps} [opts]
 * @returns {Promise<{ complete: true, ledger: object, usedMirror: string }>}
 */
export async function downloadModel(modelDir, opts = {}) {
  const key = path.resolve(String(modelDir))
  if (inFlight.has(key)) {
    throw new ModelError('in-progress', `该模型目录已有下载进行中: ${key}`)
  }
  inFlight.set(key, true)
  try {
    return await downloadModelLocked(modelDir, opts)
  } finally {
    inFlight.delete(key)
  }
}

/** ensureModel 的锁内实现。 */
async function ensureModelLocked(modelDir, opts = {}) {
  const expected = opts?.expected ?? MODEL_FILES
  const checked = await checkModel(modelDir, { expected })
  if (checked.complete) {
    const ledger = await readLedger(modelDir)
    if (ledger) {
      return { complete: true, ledger, usedMirror: typeof ledger.source === 'string' ? ledger.source : 'offline' }
    }
    // 离线预置：4 文件齐但无台账 → 完整校验后补写，零网络请求（规则 8）
    const verified = await verifyModel(modelDir, { expected })
    if (verified.ok) {
      const files = expected.map(spec => ({
        name: spec.name,
        size: spec.size,
        sha256: spec.sha256,
        downloadedAt: Date.now(),
      }))
      const written = await writeLedger(modelDir, 'offline', files)
      return { complete: true, ledger: written, usedMirror: 'offline' }
    }
    // size 齐但内容损坏 → 落入下载路径重下坏文件
  }
  return downloadModelLocked(modelDir, opts)
}

/**
 * 模型就绪入口：完整（含离线预置补台账）→ 直接返回；否则 downloadModel。
 * 与 downloadModel 共享同一把单飞锁。
 * @param {string} modelDir
 * @param {ModelOps} [opts]
 * @returns {Promise<{ complete: true, ledger: object, usedMirror: string }>}
 */
export async function ensureModel(modelDir, opts = {}) {
  const key = path.resolve(String(modelDir))
  if (inFlight.has(key)) {
    throw new ModelError('in-progress', `该模型目录已有下载进行中: ${key}`)
  }
  inFlight.set(key, true)
  try {
    return await ensureModelLocked(modelDir, opts)
  } finally {
    inFlight.delete(key)
  }
}
