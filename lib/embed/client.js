// lib/embed/client.js — 嵌入编码客户端（主线程侧）
//
// 接口合同：docs/interfaces/M2-接口合同.md §5（冻结）。要点：
// - 所有 init/encode/unload/shutdown 走 FIFO 单并发队列。
// - encode 按 batchSize（≤16）拆批，每批一条 encode 消息；每批超时 timeoutMs，超时重试一次后抛 EmbedError('encode-timeout')。
// - worker 崩溃自动重启（maxRestarts 次，默认 1）；进行中的 encode 在重启后重试；再崩 → state 'degraded'，
//   之后所有调用 reject EmbedError('worker-crashed')。
// - idleUnloadMs 闲置后自动 unload（state → 'unloaded'）；下次 encode 自动重新 init。
// - shutdown 后任何调用 reject EmbedError('shutdown')。
// - 本模块不 import model.js；模型缺失由 worker init 报 'model-missing'，透传为 EmbedError('model-missing')。

import { Worker } from 'node:worker_threads'

/**
 * 嵌入链路错误。
 * this.code ∈（合同 §12 冻结）：
 * 'worker-crashed' | 'encode-timeout' | 'model-missing' | 'init-failed' | 'encode-failed' | 'shutdown'
 */
export class EmbedError extends Error {
  /**
   * @param {'worker-crashed'|'encode-timeout'|'model-missing'|'init-failed'|'encode-failed'|'shutdown'} code 冻结错误码
   * @param {string} [message] 人读信息
   */
  constructor(code, message) {
    super(message || code)
    this.name = 'EmbedError'
    this.code = code
  }
}

/** 内部标记：worker 意外退出导致的可恢复失败（等待重启后重试）。 */
const CRASH_MARK = '__embedCrash'
/** 内部标记：单批编码超时（可重试一次）。 */
const TIMEOUT_MARK = '__embedTimeout'

/** shutdown 时等待 worker 自行退出的宽限，超过则 terminate 兜底。 */
const SHUTDOWN_GRACE_MS = 2000

/**
 * 嵌入编码客户端：懒加载 worker、FIFO 单并发队列、拆批、超时重试、崩溃重启、闲置卸载。
 */
export class EmbedClient {
  #modelDir
  #workerPath
  #batchSize
  #timeoutMs
  #maxRestarts
  #idleUnloadMs
  #logger

  #state = 'idle'
  #model
  #dim
  #worker = null
  #nextId = 0
  #pending = new Map()
  #initWaiter = null
  #unloadWaiter = null
  #gateWaiters = []
  #queue = Promise.resolve()
  #restartsUsed = 0
  #shutdownRequested = false
  #idleTimer = null
  #listeners = new Map()

  /**
   * @param {object} opts 配置
   * @param {string} opts.modelDir 模型目录（必填，含 model_quantized.onnx 与 vocab.txt）
   * @param {string|URL} [opts.workerPath] worker 入口，默认 ./worker.js
   * @param {number} [opts.batchSize=16] 每批条数，上限 16
   * @param {number} [opts.timeoutMs=5000] 每批超时；超时重试一次再抛 encode-timeout
   * @param {number} [opts.maxRestarts=1] 崩溃自动重启次数；超过 → degraded
   * @param {number|false} [opts.idleUnloadMs=600000] 闲置多久自动 unload；false 关闭
   * @param {{ info?: Function, warn?: Function, error?: Function }} [opts.logger] 注入日志
   */
  constructor(opts = {}) {
    if (!opts || typeof opts.modelDir !== 'string' || opts.modelDir === '') {
      throw new TypeError('EmbedClient: opts.modelDir 必填（非空字符串）')
    }
    this.#modelDir = opts.modelDir
    this.#workerPath = opts.workerPath ?? new URL('./worker.js', import.meta.url)
    this.#batchSize = Math.min(16, Math.max(1, Math.trunc(opts.batchSize ?? 16)))
    this.#timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 5000
    this.#maxRestarts =
      Number.isInteger(opts.maxRestarts) && opts.maxRestarts >= 0 ? opts.maxRestarts : 1
    if (opts.idleUnloadMs === false) this.#idleUnloadMs = false
    else if (Number.isFinite(opts.idleUnloadMs) && opts.idleUnloadMs > 0) {
      this.#idleUnloadMs = opts.idleUnloadMs
    } else this.#idleUnloadMs = 600000
    this.#logger = { info() {}, warn() {}, error() {}, ...(opts.logger ?? {}) }
  }

  /** @returns {'idle'|'loading'|'ready'|'unloaded'|'crashed'|'degraded'} 当前状态 */
  get state() {
    return this.#state
  }

  /** @returns {number|undefined} ready 后 = 512；否则 undefined */
  get dim() {
    return this.#state === 'ready' ? this.#dim : undefined
  }

  /**
   * 订阅事件。
   * @param {'crash'|'restart'|'degraded'} event 事件名
   * @param {(payload: { code: string, message: string, restarts?: number }) => void} cb 回调
   * @returns {this}
   */
  on(event, cb) {
    if (typeof cb !== 'function') throw new TypeError('EmbedClient.on: cb 必须是函数')
    const list = this.#listeners.get(event) ?? []
    list.push(cb)
    this.#listeners.set(event, list)
    return this
  }

  /**
   * 确保模型已加载（懒加载、幂等）。
   * @returns {Promise<{ model: string, dim: number }>}
   */
  ensureReady() {
    return this.#enqueue(async () => {
      this.#assertUsable()
      await this.#ensureReadyLocked()
      this.#touchIdle()
      return { model: this.#model, dim: this.#dim }
    })
  }

  /**
   * 批量编码。
   * @param {string[]} texts 文本数组；[] → 空 Float32Array
   * @param {{ kind?: 'passage'|'query' }} [opts] 默认 passage
   * @returns {Promise<Float32Array>} N×dim 行优先，已 L2 归一化
   */
  encode(texts, opts = {}) {
    return this.#enqueue(async () => {
      this.#assertUsable()
      if (!Array.isArray(texts)) throw new TypeError('EmbedClient.encode: texts 必须是数组')
      if (texts.length === 0) return new Float32Array(0)
      const kind = opts?.kind === 'query' ? 'query' : 'passage'
      return this.#encodeImpl(
        texts.map((t) => String(t ?? '')),
        kind,
      )
    })
  }

  /**
   * 编码单条查询（query 前缀 + maxLen 64）——交接给 M3 的 API。
   * @param {string} text 查询文本
   * @returns {Promise<Float32Array>} dim 维（512），已 L2 归一化
   */
  encodeQuery(text) {
    return this.#enqueue(async () => {
      this.#assertUsable()
      return this.#encodeImpl([String(text ?? '')], 'query')
    })
  }

  /**
   * 释放模型（worker 保活）；state → 'unloaded'；下次 encode 自动重新 init。
   * @returns {Promise<void>}
   */
  unload() {
    return this.#enqueue(async () => {
      this.#assertUsable()
      await this.#unloadLocked()
    })
  }

  /**
   * 终止 worker；之后再调用任何方法 reject EmbedError('shutdown')。
   * @returns {Promise<void>}
   */
  shutdown() {
    return this.#enqueue(async () => {
      this.#assertUsable()
      this.#shutdownRequested = true
      this.#clearIdleTimer()
      const worker = this.#worker
      this.#worker = null // 先摘除引用：exit 事件不再按「崩溃」处理
      if (worker) {
        const exited = new Promise((resolve) => worker.once('exit', () => resolve()))
        try {
          worker.postMessage({ type: 'shutdown' })
        } catch {
          // worker 可能已死；等 exit 事件兜底
        }
        const killer = setTimeout(() => {
          worker.terminate().catch(() => {})
        }, SHUTDOWN_GRACE_MS)
        killer.unref?.()
        await exited
        clearTimeout(killer)
      }
      const error = new EmbedError('shutdown', 'EmbedClient 已 shutdown')
      this.#settleInit(error)
      this.#settleGate(error)
      this.#settleUnload()
      for (const entry of this.#pending.values()) {
        clearTimeout(entry.timer)
        entry.reject(error)
      }
      this.#pending.clear()
    })
  }

  // ---------- 内部：队列 ----------

  /** FIFO 单并发队列：所有公开操作串行执行。 */
  #enqueue(fn) {
    const run = this.#queue.then(fn, fn)
    this.#queue = run.then(
      () => {},
      () => {},
    )
    return run
  }

  #assertUsable() {
    if (this.#shutdownRequested) {
      throw new EmbedError('shutdown', 'EmbedClient 已 shutdown，不能再调用')
    }
  }

  // ---------- 内部：worker 生命周期 ----------

  #spawnWorker() {
    // 遥测硬开关（合同 §0 / M2-A10）：onnxruntime 原生 DLL 读的是 OS 级环境变量。
    // 主线程 process.env 赋值会经 uv_os_setenv 同步到 OS 环境；worker 线程内的赋值只改
    // 自己的副本、原生层看不到（已实测）。因此必须在 spawn 之前于主线程设置。
    // worker.js 第一行的同名设置保留，作为直接 spawn worker.js 场景的双保险。
    if (process.env.ORT_DISABLE_TELEMETRY !== '1') process.env.ORT_DISABLE_TELEMETRY = '1'
    const worker = new Worker(this.#workerPath)
    this.#worker = worker
    worker.on('message', (msg) => {
      if (this.#worker === worker) this.#onWorkerMessage(msg)
    })
    worker.on('error', (error) => {
      this.#logger.error?.('[embed] worker error 事件：' + (error?.message ?? error))
    })
    worker.on('exit', (code) => {
      if (this.#worker === worker) this.#onWorkerExit(code)
    })
    return worker
  }

  #onWorkerMessage(msg) {
    if (this.#shutdownRequested) return
    switch (msg?.type) {
      case 'ready': {
        this.#model = msg.model
        this.#dim = msg.dim
        this.#state = 'ready'
        this.#settleInit(null, { model: msg.model, dim: msg.dim })
        this.#settleGate(null)
        this.#touchIdle()
        break
      }
      case 'vectors': {
        const entry = this.#pending.get(msg.id)
        if (!entry) return // 超时后被丢弃的迟到响应
        this.#pending.delete(msg.id)
        clearTimeout(entry.timer)
        entry.resolve(msg.data)
        break
      }
      case 'unloaded': {
        this.#settleUnload()
        break
      }
      case 'error': {
        if (msg.id !== undefined) {
          const entry = this.#pending.get(msg.id)
          if (!entry) return
          this.#pending.delete(msg.id)
          clearTimeout(entry.timer)
          entry.reject(new EmbedError(msg.code || 'encode-failed', msg.message))
          return
        }
        // init 失败：model-missing / init-failed（透传合同错误码）
        const error = new EmbedError(
          msg.code === 'model-missing' ? 'model-missing' : msg.code || 'init-failed',
          msg.message,
        )
        if (this.#state === 'loading') this.#state = 'idle'
        this.#settleInit(error)
        this.#settleGate(error)
        break
      }
      default:
        break
    }
  }

  #onWorkerExit(code) {
    if (this.#shutdownRequested) return
    this.#worker = null
    this.#state = 'crashed'
    const crash = new Error('embed worker 意外退出（exit code ' + code + '）')
    crash[CRASH_MARK] = true
    this.#settleInit(crash)
    this.#settleUnload()
    for (const entry of this.#pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(crash)
    }
    this.#pending.clear()
    this.#logger.warn?.('[embed] worker 意外退出（exit code ' + code + '）')
    this.#emit('crash', {
      code: 'worker-crashed',
      message: 'worker 意外退出（exit code ' + code + '）',
      restarts: this.#restartsUsed,
    })
    if (this.#restartsUsed < this.#maxRestarts) {
      this.#restartsUsed += 1
      this.#emit('restart', {
        code: 'worker-crashed',
        message: '自动重启 worker（第 ' + this.#restartsUsed + ' 次）',
        restarts: this.#restartsUsed,
      })
      this.#respawn()
    } else {
      this.#state = 'degraded'
      const error = new EmbedError(
        'worker-crashed',
        'worker 累计崩溃 ' + (this.#restartsUsed + 1) + ' 次，嵌入链路降级（关键词模式）',
      )
      this.#settleGate(error)
      this.#logger.error?.('[embed] ' + error.message)
      this.#emit('degraded', { code: 'worker-crashed', message: error.message, restarts: this.#restartsUsed })
    }
  }

  /** 崩溃后自动重启：spawn + init；结果由消息/退出处理器驱动状态。 */
  #respawn() {
    this.#state = 'loading'
    try {
      const worker = this.#spawnWorker()
      worker.postMessage({ type: 'init', modelDir: this.#modelDir })
    } catch (error) {
      this.#state = 'degraded'
      const e = new EmbedError('worker-crashed', 'worker 重启失败：' + (error?.message ?? error))
      this.#settleGate(e)
      this.#emit('degraded', { code: 'worker-crashed', message: e.message, restarts: this.#restartsUsed })
      return
    }
    this.#waitInit().catch((error) => {
      if (error?.[CRASH_MARK]) return // 又崩了：exit 处理器接管（重启或降级）
      this.#logger.error?.('[embed] worker 重启后 init 失败：' + (error?.message ?? error))
      // init-failed / model-missing：状态已被消息处理器复位为 idle，gate 已 settle
    })
  }

  // ---------- 内部：等待器 ----------

  #waitInit() {
    if (this.#state === 'ready') return Promise.resolve({ model: this.#model, dim: this.#dim })
    if (!this.#initWaiter) {
      let resolve
      let reject
      const promise = new Promise((res, rej) => {
        resolve = res
        reject = rej
      })
      this.#initWaiter = { resolve, reject, promise }
    }
    return this.#initWaiter.promise
  }

  #settleInit(error, value) {
    const waiter = this.#initWaiter
    this.#initWaiter = null
    if (!waiter) return
    if (error) waiter.reject(error)
    else waiter.resolve(value)
  }

  /** 等待「恢复完成」：ready → resolve；degraded → reject EmbedError('worker-crashed')。 */
  #waitGate() {
    if (this.#state === 'ready') return Promise.resolve()
    if (this.#state === 'degraded') {
      return Promise.reject(new EmbedError('worker-crashed', 'embed worker 已降级（多次崩溃）'))
    }
    return new Promise((resolve, reject) => {
      this.#gateWaiters.push({ resolve, reject })
    })
  }

  #settleGate(error) {
    const waiters = this.#gateWaiters
    this.#gateWaiters = []
    for (const waiter of waiters) {
      if (error) waiter.reject(error)
      else waiter.resolve()
    }
  }

  #settleUnload() {
    const waiter = this.#unloadWaiter
    this.#unloadWaiter = null
    if (waiter) waiter.resolve()
  }

  // ---------- 内部：核心流程 ----------

  /** 已在队列内调用：确保 worker 就绪；崩溃恢复中则等待 gate。 */
  async #ensureReadyLocked() {
    for (;;) {
      this.#assertUsable()
      if (this.#state === 'ready') return
      if (this.#state === 'degraded') {
        throw new EmbedError('worker-crashed', 'embed worker 已降级（多次崩溃）')
      }
      if (this.#state === 'loading' || this.#state === 'crashed') {
        await this.#waitGate() // 重启（后台）完成 → ready；失败 → reject
        continue
      }
      // idle / unloaded：启动（或复用）worker 并发 init
      if (!this.#worker) this.#spawnWorker()
      this.#state = 'loading'
      this.#worker.postMessage({ type: 'init', modelDir: this.#modelDir })
      try {
        await this.#waitInit()
      } catch (error) {
        if (error?.[CRASH_MARK]) continue // 崩溃：exit 处理器接管，回到循环顶重新判断
        throw error // model-missing / init-failed（state 已复位 idle，可重试）
      }
    }
  }

  /** 发一批 encode 并等结果（带超时标记）；不做重试。 */
  #sendEncode(kind, texts) {
    return new Promise((resolve, reject) => {
      if (!this.#worker) {
        const crash = new Error('worker 不可用')
        crash[CRASH_MARK] = true
        reject(crash)
        return
      }
      const id = ++this.#nextId
      const entry = { resolve, reject, timer: null }
      entry.timer = setTimeout(() => {
        if (this.#pending.get(id) !== entry) return
        this.#pending.delete(id)
        const error = new Error('encode 批超时（' + this.#timeoutMs + 'ms）')
        error[TIMEOUT_MARK] = true
        reject(error)
      }, this.#timeoutMs)
      entry.timer.unref?.()
      this.#pending.set(id, entry)
      try {
        this.#worker.postMessage({ type: 'encode', id, kind, texts })
      } catch (error) {
        clearTimeout(entry.timer)
        this.#pending.delete(id)
        const crash = new Error('worker postMessage 失败：' + (error?.message ?? error))
        crash[CRASH_MARK] = true
        reject(crash)
      }
    })
  }

  /** 单批编码：超时重试一次；崩溃等待恢复后重试；degraded → EmbedError('worker-crashed')。 */
  async #encodeBatchLocked(kind, texts) {
    let timeoutRetried = false
    for (;;) {
      this.#assertUsable()
      if (this.#state === 'degraded') {
        throw new EmbedError('worker-crashed', 'embed worker 已降级（多次崩溃）')
      }
      if (this.#state !== 'ready') await this.#ensureReadyLocked()
      try {
        return await this.#sendEncode(kind, texts)
      } catch (error) {
        if (error?.[CRASH_MARK]) {
          this.#logger.warn?.('[embed] encode 期间 worker 崩溃，等待恢复后重试')
          await this.#waitGate().catch(() => {}) // 恢复 → 重试；degraded → 下一轮循环抛错
          continue
        }
        if (error?.[TIMEOUT_MARK]) {
          if (!timeoutRetried) {
            timeoutRetried = true
            this.#logger.warn?.('[embed] encode 批超时（' + this.#timeoutMs + 'ms），重试一次')
            continue
          }
          throw new EmbedError(
            'encode-timeout',
            'encode 批两次超时（每次 ' + this.#timeoutMs + 'ms）',
          )
        }
        throw error
      }
    }
  }

  /** 已在队列内调用：整组编码（按 batchSize 拆批）。 */
  async #encodeImpl(texts, kind) {
    await this.#ensureReadyLocked()
    const dim = this.#dim
    const out = new Float32Array(texts.length * dim)
    for (let i = 0; i < texts.length; i += this.#batchSize) {
      const chunk = texts.slice(i, i + this.#batchSize)
      const data = await this.#encodeBatchLocked(kind, chunk)
      if (!(data instanceof Float32Array) || data.length !== chunk.length * dim) {
        throw new EmbedError(
          'encode-failed',
          'worker 返回长度异常：期望 ' + chunk.length * dim + '，实际 ' + (data?.length ?? 'null'),
        )
      }
      out.set(data, i * dim)
      this.#touchIdle()
    }
    return out
  }

  /** 已在队列内调用：发 unload 并等确认（尽力而为，超时/崩溃不抛）。 */
  async #unloadLocked() {
    this.#clearIdleTimer()
    if (this.#state !== 'ready' || !this.#worker) return
    const worker = this.#worker
    let settleSelf = null
    const done = new Promise((resolve) => {
      settleSelf = () => {
        if (this.#unloadWaiter && this.#unloadWaiter.resolve === resolve) this.#unloadWaiter = null
        resolve()
      }
      this.#unloadWaiter = { resolve }
      const timer = setTimeout(settleSelf, this.#timeoutMs)
      timer.unref?.()
    })
    try {
      worker.postMessage({ type: 'unload' })
    } catch {
      // worker 已死；exit 处理器接管
    }
    await done
    settleSelf?.()
    if (this.#state === 'ready') this.#state = 'unloaded'
  }

  // ---------- 内部：闲置与事件 ----------

  #clearIdleTimer() {
    if (this.#idleTimer) {
      clearTimeout(this.#idleTimer)
      this.#idleTimer = null
    }
  }

  /** 每次成功操作后重置闲置计时；到点自动 unload（走队列）。 */
  #touchIdle() {
    this.#clearIdleTimer()
    if (this.#idleUnloadMs === false || this.#shutdownRequested) return
    const timer = setTimeout(() => {
      this.#idleTimer = null
      this.#enqueue(() => {
        if (this.#shutdownRequested) return undefined
        if (this.#state !== 'ready') return undefined
        this.#logger.info?.('[embed] 闲置超时，自动 unload')
        return this.#unloadLocked()
      }).catch((error) => {
        this.#logger.warn?.('[embed] 闲置 unload 失败：' + (error?.message ?? error))
      })
    }, this.#idleUnloadMs)
    timer.unref?.()
    this.#idleTimer = timer
  }

  #emit(event, payload) {
    for (const cb of this.#listeners.get(event) ?? []) {
      try {
        cb(payload)
      } catch (error) {
        this.#logger.error?.("[embed] '" + event + "' 监听器异常：" + (error?.message ?? error))
      }
    }
  }
}
