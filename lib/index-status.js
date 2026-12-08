// lib/index-status.js — 索引状态机 + 后台 job（重建 / 补洞 / 下载编排）
//
// 对应：阶段文档 §3.2 状态机、§4.4 启动与恢复；接口合同 §8（冻结）。
//
// 要点：
// - 启动流程（§4.4）：checkModel 不完整 → degraded(model-missing, retryable)，不自动下载；
//   模型完整 → index.load()：empty/manifest-missing/size-mismatch/checksum-mismatch → 后台全量重建；
//   ok → reconcile：patch → 后台补洞、rebuild（模型/维度变）→ 后台重建、none → ready。
// - job 序列：(downloading →) loading → encoding（每批 ≤16，逐批更新 progress、检查取消）→ flush → ready。
// - 失败分类：模型/下载/worker 类错误码 → degraded（关键词模式可用），其他 → error。
//   rebuild 失败不落盘（旧索引原样）；patch 每批 flush，失败/取消保留已 flush 批。
// - 单飞：同时最多一个 job；job 期间 rebuild/repair → { accepted:false, reason:'busy' }。
// - 对 lib/embed/** 的引用只走【懒 dynamic import】（默认 deps 工厂内部），并行开发期缺失不影响本模块加载。
// - 计数口径（冻结）：count = memories ∪ archive 的 id 并集条数；indexed = 索引 ids ∩ 目标集合；lag = count - indexed。

import { DEFAULT_CONFIG } from './config.js'
import { filePaths, indexPaths, modelDir as modelDirOf } from './paths.js'
import { readJson } from './store.js'
import { VectorIndex } from './vector-index.js'

/** 状态机全部合法 phase（合同 §8，冻结）。 */
export const PHASES = ['not-started', 'downloading', 'loading', 'encoding', 'ready', 'patching', 'rebuilding', 'degraded', 'error']

/** 每批编码条数上限（合同 §8：≤16）。 */
const BATCH_SIZE = 16

/** 模型/下载/worker 类错误 → degraded（关键词模式仍可用）。 */
const DEGRADED_CODES = new Set([
  'model-missing', 'network', 'checksum', 'disk', 'in-progress',
  'worker-crashed', 'init-failed', 'encode-timeout', 'encode-failed',
])

/** 可重试错误码（'not-found' 降级但不可重试）。 */
const RETRYABLE_CODES = new Set([
  'model-missing', 'network', 'checksum', 'disk', 'in-progress',
  'worker-crashed', 'init-failed', 'encode-timeout', 'encode-failed',
])

/** 这些降级可由 repair 重新创建 embed client 恢复（worker 重启 / init 重试）。 */
const CLIENT_RECOVERY_CODES = new Set(['init-failed', 'encode-failed', 'encode-timeout', 'worker-crashed'])

/** Node 文件系统「磁盘满/只读」类错误码：统一归类为冻结的 disk 降级码。 */
const FS_DISK_ERROR_CODES = new Set(['ENOSPC', 'EDQUOT', 'EROFS', 'EFBIG'])

/** 取错误码：文件系统磁盘类错误 → 'disk'，非字符串码 → 'internal-error'。 */
function errorCodeOf(error) {
  const raw = error?.code
  if (typeof raw !== 'string') return 'internal-error'
  return FS_DISK_ERROR_CODES.has(raw) ? 'disk' : raw
}

/** memories.json / archive.json 兼容：裸数组或 { entries: [...] }。 */
function entriesOf(json) {
  if (Array.isArray(json)) return json
  if (Array.isArray(json?.entries)) return json.entries
  return []
}

async function readEntries(file) {
  try {
    return entriesOf(await readJson(file))
  } catch {
    return [] // 解析失败按空处理，不让状态机崩
  }
}

/** 默认 readStoreIds：memories ∪ archive 的 id 并集（保持 memories 在前）。 */
async function defaultReadStoreIds(dataDir) {
  const fp = filePaths(dataDir)
  const [mem, arc] = await Promise.all([readEntries(fp.memories), readEntries(fp.archive)])
  const ids = []
  const seen = new Set()
  for (const entry of [...mem, ...arc]) {
    if (entry && typeof entry.id === 'string' && !seen.has(entry.id)) {
      seen.add(entry.id)
      ids.push(entry.id)
    }
  }
  const archivedIds = arc.map(entry => entry?.id).filter(id => typeof id === 'string')
  return { ids, archivedIds }
}

/** 默认 readTexts：从 memories.json + archive.json 取 text 字段（编码输入 = 原文）。 */
async function defaultReadTexts(dataDir, ids) {
  const fp = filePaths(dataDir)
  const [mem, arc] = await Promise.all([readEntries(fp.memories), readEntries(fp.archive)])
  const want = new Set(ids ?? [])
  const texts = new Map()
  for (const entry of [...mem, ...arc]) {
    if (entry && want.has(entry.id) && typeof entry.text === 'string' && !texts.has(entry.id)) {
      texts.set(entry.id, entry.text)
    }
  }
  return texts
}

/** 默认 deps：对 lib/embed/** 只做懒 dynamic import（并行开发期可能不存在）。 */
function makeDefaultDeps() {
  return {
    ensureModel: (modelDir, hooks) => import('./embed/model.js').then(m => m.ensureModel(modelDir, hooks)),
    checkModel: modelDir => import('./embed/model.js').then(m => m.checkModel(modelDir)),
    createEmbedClient: async (opts) => {
      const m = await import('./embed/client.js')
      return new m.EmbedClient(opts)
    },
    createIndex: opts => new VectorIndex(opts),
    readStoreIds: defaultReadStoreIds,
    readTexts: defaultReadTexts,
    now: () => Date.now(),
  }
}

/**
 * 索引状态机：维护 getStatus() 快照，编排后台 rebuild / patch job（含模型下载）。
 */
export class IndexStatus {
  #state
  #listeners = new Set()
  #deps
  #dataDir
  #config
  #logger
  /** @type {VectorIndex|null} 当前「已加载/健康」的索引对象 */
  #index = null
  /** @type {object|null} 当前 EmbedClient 兼容对象 */
  #client = null
  /** 下载镜像偏好：'auto' 或 MIRRORS 的 id；只影响尝试顺序。 */
  #mirror = 'auto'
  #job = 'none'
  #jobPromise = null
  #abort = null
  #shutdown = false

  /**
   * @param {object} opts
   * @param {string} opts.dataDir 数据目录（必填；模型/索引目录由 paths.js 推出）
   * @param {object} [opts.config] DEFAULT_CONFIG 形状；用 config.embedding.{model,dim}
   * @param {{info?:Function, warn?:Function, error?:Function}} [opts.logger]
   * @param {boolean} [opts.autoStart=true] 构造后后台 reconcileAndSync()，不阻塞构造、不 throw
   * @param {object} [opts.deps] 注入 ensureModel/checkModel/createEmbedClient/createIndex/readStoreIds/readTexts/now
   */
  constructor(opts = {}) {
    if (!opts.dataDir) throw new TypeError('IndexStatus: dataDir 必填')
    this.#dataDir = opts.dataDir
    this.#config = opts.config ?? DEFAULT_CONFIG
    this.#logger = opts.logger ?? {}
    this.#deps = { ...makeDefaultDeps(), ...(opts.deps ?? {}) }
    const embedding = this.#config.embedding ?? {}
    const model = embedding.model ?? 'bge-small-zh-v1.5'
    const dim = Number.isInteger(embedding.dim) ? embedding.dim : 512
    this.#mirror = typeof embedding.mirror === 'string' && embedding.mirror ? embedding.mirror : 'auto'
    this.#state = {
      phase: 'not-started',
      model,
      dim,
      count: 0,
      indexed: 0,
      lag: 0,
      progress: null,
      error: null,
      backend: 'onnx-node',
      job: 'none',
      updatedAt: this.#deps.now(),
    }
    if (opts.autoStart !== false) {
      // 后台启动，不阻塞构造；reconcileAndSync 内部捕获一切异常
      Promise.resolve().then(() => this.reconcileAndSync()).catch(() => {})
    }
  }

  #modelDir() { return modelDirOf(this.#dataDir, this.#state.model) }
  #indexDir() { return indexPaths(this.#dataDir).dir }

  #log(level, message, extra) {
    try { this.#logger[level]?.(message, extra) } catch { /* logger 出错不影响状态机 */ }
  }

  /** 合并状态补丁、刷新 updatedAt、通知订阅者。 */
  #set(patch) {
    this.#state = { ...this.#state, ...patch, updatedAt: this.#deps.now() }
    const snapshot = this.getStatus()
    for (const cb of this.#listeners) {
      try { cb(snapshot) } catch { /* 订阅者异常不影响状态机 */ }
    }
  }

  /**
   * 同步返回状态快照（字段冻结，合同 §8）。
   * @returns {{phase:string, model:string, dim:number|null, count:number, indexed:number, lag:number,
   *   progress:{done:number,total:number,percent:number,etaMs:number|null}|null,
   *   error:{code:string,message:string,retryable:boolean}|null,
   *   backend:'onnx-node', job:'none'|'download'|'patch'|'rebuild', updatedAt:number}}
   */
  getStatus() {
    const s = this.#state
    return {
      ...s,
      progress: s.progress ? { ...s.progress } : null,
      error: s.error ? { ...s.error } : null,
    }
  }

  /**
   * 当前 EmbedClient 兼容对象（M3 检索路径复用；可能为 null：未就绪/已降级/已关闭）。
   * M3 起对外开放，仅供只读检索使用，不得用于触发 init/encode 之外的状态变更。
   */
  getClient() {
    return this.#client
  }

  /** 当前下载镜像偏好（'auto' 表示冻结顺序）。不进入 getStatus 合同字段。 */
  getMirror() {
    return this.#mirror
  }

  /** 设置下载镜像偏好；下一次下载/重建生效。 */
  setMirror(mirror) {
    this.#mirror = typeof mirror === 'string' && mirror ? mirror : 'auto'
  }

  /**
   * 当前「已加载/健康」的 VectorIndex（M3 检索路径复用；可能为 null）。
   * 只读检索（getIds / getVector / searchTopK）；索引重建会整体替换引用，调用方每次取新引用。
   */
  getIndex() {
    return this.#index
  }

  /**
   * 订阅状态变化（每次 phase/progress/count 更新回调快照）。
   * @param {(status:object)=>void} cb
   * @returns {()=>void} 退订函数
   */
  onChange(cb) {
    this.#listeners.add(cb)
    return () => { this.#listeners.delete(cb) }
  }

  async #ensureIndex() {
    if (!this.#index) {
      this.#index = await this.#deps.createIndex({
        indexDir: this.#indexDir(),
        model: this.#state.model,
        dim: Number.isInteger(this.#state.dim) ? this.#state.dim : 512,
      })
    }
    return this.#index
  }

  /** 按冻结口径重算 count/indexed/lag。 */
  async #refreshCounts(ids) {
    let indexIds = []
    try {
      const index = await this.#ensureIndex()
      indexIds = index.getIds() ?? []
    } catch { indexIds = [] }
    const target = new Set(ids ?? [])
    const count = target.size
    const indexed = indexIds.filter(id => target.has(id)).length
    return { count, indexed, lag: Math.max(0, count - indexed) }
  }

  /**
   * 启动流程（合同 §8 / 阶段文档 §4.4）。内部捕获一切异常落 status.error，不向外 throw。
   * 已有 job 在跑或已 shutdown 时直接返回。重活（重建/补洞）在后台 job 里跑，不阻塞本方法。
   */
  async reconcileAndSync() {
    if (this.#shutdown || this.#job !== 'none') return
    try {
      const { ids } = await this.#deps.readStoreIds(this.#dataDir)
      let check
      try {
        check = await this.#deps.checkModel(this.#modelDir())
      } catch (error) {
        // embed/model.js 缺失或异常：按模型不完整处理（degraded），不影响关键词路径
        check = { complete: false, missing: [], message: error?.message ?? String(error) }
      }
      const index = await this.#ensureIndex()
      let loaded
      try {
        loaded = await index.load()
      } catch (error) {
        this.#log('warn', `index.load 失败：${error?.message ?? error}`)
        loaded = { state: 'empty', count: 0 }
      }
      const counts = await this.#refreshCounts(ids)

      if (!check?.complete) {
        const detail = (check?.missing ?? []).join(', ') || check?.message || '未知原因'
        this.#set({
          ...counts,
          phase: 'degraded',
          progress: null,
          error: { code: 'model-missing', message: `模型不完整：${detail}`, retryable: true },
        })
        return
      }

      if (loaded.state !== 'ok') {
        if (ids.length === 0) {
          // 空库 + 无健康索引：直接就绪，不起 job、不落盘
          this.#set({ ...counts, phase: 'ready', progress: null, error: null })
          return
        }
        this.#log('info', `索引状态 ${loaded.state}，后台全量重建`)
        this.#set({ ...counts, error: null })
        this.#beginJob('rebuild')
        return
      }

      const rec = await index.reconcile(ids)
      if (rec.action === 'rebuild') {
        this.#log('info', '模型/维度变化，后台全量重建')
        this.#set({ ...counts, error: null })
        this.#beginJob('rebuild')
        return
      }
      if (rec.action === 'patch') {
        this.#log('info', `索引落后（缺 ${rec.missing.length} / 多 ${rec.extra.length}），后台补洞`)
        this.#set({ ...counts, error: null })
        this.#beginJob('patch')
        return
      }
      this.#set({ ...counts, phase: 'ready', progress: null, error: null })
    } catch (error) {
      this.#fail(error)
    }
  }

  /**
   * 全量重建。模型缺失时 job 内先下载（phase 'downloading'）。
   * @returns {Promise<{accepted:true, phase:string}|{accepted:false, reason:'busy'}>}
   */
  async rebuild() {
    if (this.#shutdown || this.#job !== 'none') return { accepted: false, reason: 'busy' }
    this.#beginJob('rebuild')
    return { accepted: true, phase: this.#state.phase }
  }

  /**
   * 只下载/校验模型：补齐缺失或损坏的文件，重建 embed client；索引本身有问题时接着重建/补洞。
   * 与 rebuild 共用单飞锁；模型已完整时只做校验与重新加载，不联网。
   * @returns {Promise<{accepted:true, phase:string}|{accepted:false, reason:'busy'}>}
   */
  async download() {
    if (this.#shutdown || this.#job !== 'none') return { accepted: false, reason: 'busy' }
    this.#beginJob('download')
    return { accepted: true, phase: this.#state.phase }
  }

  /**
   * 补洞（对账后只编码缺失部分）。无洞 → no-op；索引损坏/模型维度变 → 升级为重建。
   * @returns {Promise<{accepted:true}|{accepted:false, reason:'busy'|'no-op'}>}
   */
  async repair() {
    if (this.#shutdown || this.#job !== 'none') return { accepted: false, reason: 'busy' }
    try {
      const { ids } = await this.#deps.readStoreIds(this.#dataDir)
      const index = await this.#ensureIndex()
      let loaded
      try {
        loaded = await index.load()
      } catch {
        loaded = { state: 'empty', count: 0 }
      }
      const counts = await this.#refreshCounts(ids)
      // 降级/错误态下的 repair 语义：
      // - 客户端/worker 类失败 → 重建即重初始化 embed client，等价 restart-worker；
      // - 模型缺失/网络/磁盘等 → 不做隐式下载或修复，保持降级，恢复走 rebuild / model/download。
      const degradedPhase = this.#state.phase
      const degradedCode = this.#state.error?.code
      if (degradedPhase === 'degraded' || degradedPhase === 'error') {
        if (degradedCode && CLIENT_RECOVERY_CODES.has(degradedCode)) {
          this.#set({ ...counts, error: null })
          this.#beginJob('rebuild')
          return { accepted: true }
        }
        this.#set({ ...counts, progress: null })
        return { accepted: false, reason: 'no-op' }
      }
      if (loaded.state !== 'ok') {
        if (ids.length === 0) {
          this.#set({ ...counts, phase: 'ready', progress: null, error: null })
          return { accepted: false, reason: 'no-op' }
        }
        this.#set({ ...counts, error: null })
        this.#beginJob('rebuild')
        return { accepted: true }
      }
      const rec = await index.reconcile(ids)
      if (rec.action === 'none') {
        this.#set({ ...counts, phase: 'ready', progress: null, error: null })
        return { accepted: false, reason: 'no-op' }
      }
      this.#set({ ...counts, error: null })
      this.#beginJob(rec.action === 'rebuild' ? 'rebuild' : 'patch')
      return { accepted: true }
    } catch (error) {
      this.#fail(error)
      return { accepted: false, reason: 'no-op' }
    }
  }

  /**
   * 取消当前 job（批粒度生效）。
   * 取消 rebuild：丢弃已产向量、不写 manifest（旧索引原样）；取消 patch：已 flush 的增量批保留。
   * @returns {{cancelled:boolean}}
   */
  cancel() {
    if (this.#job === 'none' || !this.#abort) return { cancelled: false }
    this.#abort.abort()
    return { cancelled: true }
  }

  /** 取消当前 job + 关闭 embed client + 关闭索引。幂等。 */
  async shutdown() {
    if (this.#shutdown) return
    this.#shutdown = true
    this.cancel()
    if (this.#jobPromise) {
      try { await this.#jobPromise } catch { /* job 内部已处理 */ }
    }
    if (this.#client) {
      try { await this.#client.shutdown() } catch { /* 忽略关闭错误 */ }
      this.#client = null
    }
    if (this.#index) {
      try { await this.#index.close() } catch { /* 忽略关闭错误 */ }
    }
    this.#set({ job: 'none' })
  }

  /** 同步登记 job 并后台启动（单飞：调用前必须确认 #job === 'none'）。 */
  #beginJob(kind) {
    this.#job = kind
    this.#abort = new AbortController()
    this.#set({
      job: kind,
      phase: kind === 'download' ? 'downloading' : kind === 'rebuild' ? 'rebuilding' : 'patching',
      error: null,
      progress: null,
    })
    this.#jobPromise = this.#runJob(kind)
      .catch(async (error) => {
        if (this.#abort?.signal.aborted) await this.#jobCancelled()
        else this.#fail(error)
      })
      .finally(() => {
        this.#job = 'none'
        this.#jobPromise = null
        this.#set({ job: 'none' })
      })
  }

  #runJob(kind) {
    const signal = this.#abort.signal
    if (kind === 'download') return this.#runDownload(signal)
    return kind === 'rebuild' ? this.#runRebuild(signal) : this.#runPatch(signal)
  }

  /**
   * 模型保障 + 创建 client（每个 job 都新建 client —— degraded 恢复 = 换新 client，合同 §5）。
   * @param {AbortSignal} signal
   * @param {string} workingPhase 模型就绪后回到/进入的工作 phase（rebuild → 'loading'，patch → 'patching'）
   * @returns {Promise<{client:object, dim:number}|null>} null = 已取消
   */
  async #ensureModelAndClient(signal, workingPhase) {
    let check
    try {
      check = await this.#deps.checkModel(this.#modelDir())
    } catch (error) {
      check = { complete: false, missing: [], message: error?.message ?? String(error) }
    }
    if (!check?.complete) {
      if (signal.aborted) return null
      this.#set({ phase: 'downloading', progress: null })
      await this.#deps.ensureModel(this.#modelDir(), {
        mirror: this.#mirror,
        onProgress: p => {
          const total = Number(p?.totalBytes) || 0
          const done = Number(p?.receivedBytes) || 0
          this.#set({
            progress: {
              done,
              total,
              percent: total > 0 ? Math.min(99, Math.floor((done / total) * 100)) : 0,
              etaMs: null,
            },
          })
        },
        signal,
      })
      if (signal.aborted) return null
      try {
        check = await this.#deps.checkModel(this.#modelDir())
      } catch {
        check = { complete: false }
      }
      if (!check?.complete) {
        const error = new Error('下载完成后模型仍不完整')
        error.code = 'model-missing'
        throw error
      }
    }
    if (signal.aborted) return null
    this.#set({ phase: workingPhase, progress: null })

    if (this.#client) {
      try { await this.#client.shutdown() } catch { /* 忽略旧 client 关闭错误 */ }
      this.#client = null
    }
    const client = await this.#deps.createEmbedClient({ modelDir: this.#modelDir(), logger: this.#logger })
    this.#client = client
    let info
    try {
      info = await client.ensureReady()
    } catch (error) {
      try { await client.shutdown() } catch { /* 忽略 */ }
      this.#client = null
      throw error
    }
    const dim = Number.isInteger(info?.dim) && info.dim > 0 ? info.dim : this.#state.dim
    if (dim !== this.#state.dim) this.#set({ dim })
    return { client, dim }
  }

  /** 模型下载/校验 job：只补模型文件，必要时把索引恢复成 ready。 */
  async #runDownload(signal) {
    const ready = await this.#ensureModelAndClient(signal, 'loading')
    if (!ready) return this.#jobCancelled()
    if (signal.aborted) return this.#jobCancelled()

    const { ids } = await this.#deps.readStoreIds(this.#dataDir)
    const index = await this.#ensureIndex()
    let loaded
    try {
      loaded = await index.load()
    } catch (error) {
      this.#log('warn', `模型下载后 index.load 失败：${error?.message ?? error}`)
      loaded = { state: 'empty', count: 0 }
    }

    if (loaded.state !== 'ok') {
      if ((ids ?? []).length === 0) {
        const counts = await this.#refreshCounts(ids)
        this.#set({ ...counts, phase: 'ready', progress: null, error: null })
        return undefined
      }
      // 索引本身为空/损坏：模型就绪后继续全量重建（不会重复下载）。
      return this.#runRebuild(signal)
    }

    const rec = await index.reconcile(ids)
    if (rec.action === 'rebuild') return this.#runRebuild(signal)
    if (rec.action === 'patch') return this.#runPatch(signal)

    const counts = await this.#refreshCounts(ids)
    this.#log('info', '模型文件校验/下载完成')
    this.#set({ ...counts, phase: 'ready', progress: null, error: null })
    return undefined
  }

  /** 全量重建 job：编码进新索引，全部成功才 flush；取消/失败一律不落盘（旧索引原样）。 */
  async #runRebuild(signal) {
    const ready = await this.#ensureModelAndClient(signal, 'loading')
    if (!ready) return this.#jobCancelled()
    const { client, dim } = ready
    if (signal.aborted) return this.#jobCancelled()

    const { ids } = await this.#deps.readStoreIds(this.#dataDir)
    const texts = await this.#deps.readTexts(this.#dataDir, ids)
    const encIds = (ids ?? []).filter(id => texts.has(id))
    const total = encIds.length

    const freshIndex = await this.#deps.createIndex({
      indexDir: this.#indexDir(),
      model: this.#state.model,
      dim,
    })
    this.#set({ phase: 'encoding', progress: { done: 0, total, percent: total === 0 ? 100 : 0, etaMs: null } })

    const startAt = this.#deps.now()
    let done = 0
    for (let i = 0; i < encIds.length; i += BATCH_SIZE) {
      if (signal.aborted) return this.#jobCancelled()
      const batch = encIds.slice(i, i + BATCH_SIZE)
      const vectors = await client.encode(batch.map(id => texts.get(id)), { kind: 'passage' })
      if (signal.aborted) return this.#jobCancelled()
      await freshIndex.addRows(batch, vectors)
      done += batch.length
      const elapsed = Math.max(0, this.#deps.now() - startAt)
      const etaMs = done >= total ? 0 : (done > 0 ? Math.round((elapsed / done) * (total - done)) : null)
      this.#set({
        progress: { done, total, percent: total === 0 ? 100 : Math.floor((done / total) * 100), etaMs },
      })
    }
    if (signal.aborted) return this.#jobCancelled()

    await freshIndex.flush()
    // 成功后才替换旧索引引用；旧对象直接丢弃（不调 close，避免旧内容回写覆盖新文件）
    this.#index = freshIndex
    const counts = await this.#refreshCounts(ids)
    this.#log('info', `索引重建完成：${counts.indexed}/${counts.count}`)
    this.#set({
      phase: 'ready',
      error: null,
      progress: { done: total, total, percent: 100, etaMs: 0 },
      ...counts,
    })
    return undefined
  }

  /** 补洞 job：只编码缺失 id；每批 addRows + flush（取消/失败保留已 flush 批）；多余 id 删除。 */
  async #runPatch(signal) {
    const index = await this.#ensureIndex()
    const { ids } = await this.#deps.readStoreIds(this.#dataDir)
    const rec = await index.reconcile(ids)
    if (rec.action === 'rebuild') {
      this.#job = 'rebuild'
      this.#set({ job: 'rebuild', phase: 'rebuilding' })
      return this.#runRebuild(signal)
    }
    if (rec.action === 'none') {
      const counts = await this.#refreshCounts(ids)
      this.#set({ phase: 'ready', progress: null, error: null, ...counts })
      return undefined
    }

    let client = null
    const texts = rec.missing.length > 0 ? await this.#deps.readTexts(this.#dataDir, rec.missing) : new Map()
    const encIds = rec.missing.filter(id => texts.has(id))

    if (encIds.length > 0) {
      const ready = await this.#ensureModelAndClient(signal, 'patching')
      if (!ready) return this.#jobCancelled()
      client = ready.client
    }
    if (signal.aborted) return this.#jobCancelled()

    if (rec.extra.length > 0) {
      await index.removeRows(rec.extra)
      await index.flush()
    }

    const total = encIds.length
    this.#set({ phase: 'patching', progress: { done: 0, total, percent: total === 0 ? 100 : 0, etaMs: null } })
    const startAt = this.#deps.now()
    let done = 0
    for (let i = 0; i < encIds.length; i += BATCH_SIZE) {
      if (signal.aborted) return this.#jobCancelled()
      const batch = encIds.slice(i, i + BATCH_SIZE)
      const vectors = await client.encode(batch.map(id => texts.get(id)), { kind: 'passage' })
      if (signal.aborted) return this.#jobCancelled()
      await index.addRows(batch, vectors)
      await index.flush() // patch：每批落盘，取消/失败保留已 flush 批
      done += batch.length
      const elapsed = Math.max(0, this.#deps.now() - startAt)
      const etaMs = done >= total ? 0 : (done > 0 ? Math.round((elapsed / done) * (total - done)) : null)
      this.#set({
        progress: { done, total, percent: total === 0 ? 100 : Math.floor((done / total) * 100), etaMs },
      })
    }
    if (signal.aborted) return this.#jobCancelled()

    const counts = await this.#refreshCounts(ids)
    this.#log('info', `补洞完成：${counts.indexed}/${counts.count}`)
    this.#set({
      phase: 'ready',
      error: null,
      progress: { done: total, total, percent: 100, etaMs: 0 },
      ...counts,
    })
    return undefined
  }

  /** job 被取消：回到旧索引对应的稳定 phase，不写任何新内容。 */
  async #jobCancelled() {
    try {
      const index = await this.#ensureIndex()
      if (index.state !== 'ok') {
        try { await index.load() } catch { /* 保持现状 */ }
      }
      const { ids } = await this.#deps.readStoreIds(this.#dataDir)
      const counts = await this.#refreshCounts(ids)
      this.#set({
        phase: index.state === 'ok' ? 'ready' : 'not-started',
        progress: null,
        ...counts,
      })
    } catch {
      this.#set({ phase: 'not-started', progress: null })
    }
    return undefined
  }

  /** job/流程失败：按错误码分类 degraded / error，记录 retryable。 */
  #fail(error) {
    const code = errorCodeOf(error)
    const message = error?.message ?? String(error)
    const retryable = RETRYABLE_CODES.has(code)
    const phase = DEGRADED_CODES.has(code) ? 'degraded' : 'error'
    this.#log('error', `索引任务失败 [${code}] ${message}`)
    this.#set({ phase, progress: null, error: { code, message, retryable } })
  }
}
