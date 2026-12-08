// lib/index.js — DSH host 入口（M3：只读 API + 索引状态服务 + memory_* 工具装配）
//
// M2 已有：HTTP 端点 + 后台索引服务预热。
// M3 新增：5 个 memory_* 工具（memory_recall / memory_save / memory_stats /
// memory_related / memory_index），复用 routes.js 的 SearchService / IndexStatus 单例。

import { registerRoutes, getIndexStatusService, getSearchService } from './routes.js'
import { resolveDataDir } from './paths.js'
import { MemoryService, createTools } from './tools.js'
import { createAutoImport } from './auto-import.js'
import { DEFAULT_CONFIG, mergeConfig } from './config.js'
import { filePaths } from './paths.js'
import { readJson } from './store.js'
import fs from 'node:fs'
import path from 'node:path'

export const name = 'dsh-memory-nebula-xbh'
export const inject = ['tools', 'webServer']

// 临时诊断（2026-12-05）：工具装配静默失败时把真实报错落盘，定位完可删。
function writeToolDiag(line) {
  try {
    const dir = path.join(resolveDataDir(), 'logs')
    fs.mkdirSync(dir, { recursive: true })
    fs.appendFileSync(path.join(dir, 'tools-error.log'), `[${new Date().toISOString()}] ${line}\n`)
  } catch { /* 诊断失败不影响主流程 */ }
}

function logger(ctx) {
  const log = ctx?.logger
  if (!log) return undefined
  const named = typeof log === 'function' ? log(name) : log
  return {
    info: (...args) => named?.info?.(...args),
    warn: (...args) => named?.warn?.(...args),
    error: (...args) => named?.error?.(...args),
  }
}

/**
 * 宿主 SDK 的 defineTool 在不同 DSH 版本间签名一致，但包不一定解析得到（插件装在宿主
 * node_modules 之外）。解析失败退回直通实现：工具照常注册，只是少了宿主的返回值包装。
 */
async function resolveDefineTool() {
  try {
    const sdk = await import('@deepseek-ai/dsh-tools')
    if (typeof sdk.defineTool === 'function') return sdk.defineTool
  } catch {
    // 回退到直通
  }
  return options => options
}

/** 装配并注册 5 个工具；返回退订函数。任何一步失败都不影响已注册的 HTTP 路由。 */
async function setupTools(ctx) {
  const disposers = []
  try {
    const defineTool = await resolveDefineTool()
    const dataDir = resolveDataDir()
    const [searchService, indexStatus] = await Promise.all([
      getSearchService(dataDir, ctx),
      getIndexStatusService(dataDir, ctx),
    ])
    const service = new MemoryService({ dataDir, searchService, indexStatus, logger: logger(ctx) })
    writeToolDiag(`defineTool=${typeof defineTool === 'function' ? (defineTool.name || 'anonymous') : 'none'}`)
    const built = createTools(defineTool, service)
    writeToolDiag(`built=${built.length} tools: ${built.map((t) => t && t.name).join(',')}`)
    for (const tool of built) {
      disposers.push(ctx.tools.register(tool))
    }
    writeToolDiag(`registered=${disposers.length}`)
    // M8b：QQ 桥接自动导入（配置 autoImport.enabled / intervalMinutes；默认开、60 分钟）
    try {
      const stored = await readJson(filePaths(dataDir).config).catch(() => undefined)
      const config = mergeConfig(DEFAULT_CONFIG, stored ?? {})
      const automation = createAutoImport({ dataDir, config, logger: logger(ctx) })
      automation.start()
      disposers.push(() => automation.stop())
    } catch (error) {
      logger(ctx)?.warn?.(`memory-nebula: 自动导入启动失败（记忆工具不受影响）: ${error?.message ?? error}`)
    }
    return () => { for (const dispose of disposers.reverse()) dispose() }
  } catch (error) {
    for (const dispose of disposers.reverse()) { try { dispose() } catch { /* 继续回滚 */ } }
    writeToolDiag(`FAILED after ${disposers.length} disposers: ${error?.stack ?? error?.message ?? error}`)
    logger(ctx)?.error?.(`memory-nebula: 工具装配失败（HTTP 路由仍可用）: ${error?.message ?? error}`)
    return undefined
  }
}

/**
 * @param ctx Host 插件上下文（tools / webServer / logger / effect）
 */
export function apply(ctx) {
  registerRoutes(ctx, ctx.webServer)

  // 工具装配：host 无 tools 服务时跳过（不报错，路由仍可用）。
  if (typeof ctx?.tools?.register === 'function') {
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => setupTools(ctx), 'memory-nebula.tools')
    } else {
      Promise.resolve(setupTools(ctx)).catch(() => {})
    }
  }

  // M2：后台预热索引状态服务（启动对账 / 自动建索引；不阻塞 host 启动）。
  Promise.resolve()
    .then(() => getIndexStatusService(resolveDataDir(), ctx))
    .catch(error => logger(ctx)?.warn?.(`memory-nebula: 索引服务预热失败`, error?.message ?? error))
}
