// lib/auto-import.js — M8b QQ 桥接自动导入调度（合同 docs/interfaces/M8b-QQ桥接导入.md §4）
//
// 边界：
// - 只在 config.autoImport.enabled 时工作（缺省 true）；默认每 60 分钟一轮，最小 1 分钟。
// - start() 延迟 startupDelayMs 后跑首轮，随后 setInterval；stop() 清定时器并挡住后续 runOnce。
// - runOnce()：resolveBridgeRoot → collectBridge（只读）→ commitImport（按正文去重，幂等）。
//   桥接目录缺失返回 missing；任何异常只 logger.warn，不抛，返回 { error }。
// - 不写桥接目录、不建 import-ledger（正文 hash 去重已够）；本模块不 console，不 import 宿主 SDK。

import { collectBridge, resolveBridgeRoot } from './bridge-import.js'
import { commitImport } from './import.js'

const DEFAULT_INTERVAL_MINUTES = 60
const MIN_INTERVAL_MINUTES = 1
const MINUTE_MS = 60 * 1000
const DEFAULT_STARTUP_DELAY_MS = 8000

/** enabled 缺省 true；只有显式 false 才停。 */
function isEnabled(config) {
  const enabled = config?.autoImport?.enabled
  return enabled === undefined ? true : enabled !== false
}

/** 间隔：测试注入的 intervalMs 优先；否则 intervalMinutes（默认 60，最小 1）。 */
function resolveIntervalMs(config, injected) {
  if (Number.isFinite(injected) && injected > 0) return injected
  const minutes = Number(config?.autoImport?.intervalMinutes)
  const safeMinutes = Number.isFinite(minutes)
    ? Math.max(MIN_INTERVAL_MINUTES, minutes)
    : DEFAULT_INTERVAL_MINUTES
  return safeMinutes * MINUTE_MS
}

/**
 * 创建 QQ 桥接自动导入调度器。
 * @param {{
 *   dataDir: string,
 *   config?: object,
 *   now?: () => number,
 *   logger?: {warn?: Function},
 *   sleep?: (ms:number) => Promise<unknown>,
 *   startupDelayMs?: number,
 *   intervalMs?: number
 * }} [options]
 * @returns {{start: () => void, stop: () => void, runOnce: () => Promise<object>}}
 */
export function createAutoImport({
  dataDir,
  config,
  now = Date.now,
  logger,
  sleep,
  startupDelayMs = DEFAULT_STARTUP_DELAY_MS,
  intervalMs,
} = {}) {
  if (typeof dataDir !== 'string' || dataDir.length === 0) {
    throw new TypeError('createAutoImport: dataDir 必填')
  }
  const log = logger ?? {}
  const delay = Number.isFinite(startupDelayMs) && startupDelayMs >= 0 ? startupDelayMs : DEFAULT_STARTUP_DELAY_MS
  const period = resolveIntervalMs(config, intervalMs)

  let timer
  let startupTimer = null
  let generation = 0
  let started = false
  let stopped = false
  let running = false

  /** 只记 warn；日志器自己抛错也不外抛。 */
  function warn(message) {
    try {
      if (typeof log.warn === 'function') log.warn(message)
    } catch { /* 日志器异常不应影响调度 */ }
  }

  /**
   * 跑一轮：采集 → 提交。幂等由 commitImport 的正文去重保证。
   * @returns {Promise<object>} { skipped } | { missing, warnings } | { added, skipped, missing:false, warnings? } | { error }
   */
  async function runOnce() {
    if (stopped || !isEnabled(config)) return { skipped: true }
    if (running) return { skipped: true }
    running = true
    try {
      const root = resolveBridgeRoot({ config })
      const bridge = await collectBridge({ root })
      if (bridge.missing) {
        return { missing: true, warnings: Array.isArray(bridge.warnings) ? bridge.warnings : [] }
      }
      const result = await commitImport({ dataDir, source: 'qq-bridge', path: root })
      const warnings = Array.isArray(result.warnings) ? result.warnings : bridge.warnings
      // 采集与提交之间桥接目录被删：commitImport 会再报 missing，不能当成 0 条新增。
      if (result.missing === true) {
        return { missing: true, warnings: Array.isArray(warnings) ? warnings : [] }
      }
      const summary = { added: result.added ?? 0, skipped: result.skipped ?? 0, missing: false }
      if (Array.isArray(warnings) && warnings.length > 0) summary.warnings = warnings
      return summary
    } catch (error) {
      const message = error?.message === undefined ? String(error) : String(error.message)
      warn('QQ 桥接自动导入失败：' + message)
      return { error: message }
    } finally {
      running = false
    }
  }

  /** 启动等待：默认 sleep 可被 stop() 取消；注入 sleep 由调用方负责，token 校验兜底。 */
  function waitStartup() {
    if (typeof sleep === 'function') return sleep(delay)
    return new Promise(resolve => {
      startupTimer = setTimeout(() => {
        startupTimer = null
        resolve()
      }, delay)
    })
  }

  /** 延迟首轮 → 定时。重复调用无副作用；stop 后 token 不匹配，旧链自然结束。 */
  function start() {
    if (started) return
    started = true
    stopped = false
    const token = ++generation
    void (async () => {
      try {
        await waitStartup()
        if (stopped || token !== generation) return
        await runOnce()
        if (stopped || token !== generation) return
        timer = setInterval(() => {
          if (stopped) return
          void runOnce()
        }, period)
        timer.unref?.()
      } catch (error) {
        warn('QQ 桥接自动导入启动失败：' + (error?.message === undefined ? String(error) : String(error.message)))
      }
    })()
  }

  /** 清理定时器与启动等待，并挡住后续 runOnce（再次 start 可恢复）。 */
  function stop() {
    started = false
    stopped = true
    generation += 1
    if (timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
    if (startupTimer !== null) {
      clearTimeout(startupTimer)
      startupTimer = null
    }
  }

  // now 目前没有 ledger 需求（正文 hash 去重已保证幂等），保留参数供上层/测试统一注入。
  void now

  return { start, stop, runOnce }
}
