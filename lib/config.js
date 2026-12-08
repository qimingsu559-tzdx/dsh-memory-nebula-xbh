// lib/config.js — 配置 v1：默认值、合并、旧配置字段映射（母文档 §10.3）
//
// 规则：
// - 未知字段读取时保留、写入时拒绝；迁移阶段不认识的字段进 configIgnored。
// - 旧字段按 §10.3 映射，同名保留的字段直接覆盖/合并默认值。

export const DEFAULT_CONFIG = {
  version: 1,
  embedding: { model: 'bge-small-zh-v1.5', dim: 512, backend: 'onnx', device: 'cpu', autoDownload: false, mirror: 'auto' },
  recall: {
    mode: 'hybrid',
    weights: { semantic: 0.55, keyword: 0.30, retention: 0.10, importance: 0.05 },
    minSemantic: 0.35,
    candidates: 50,
    limit: 8,
    mmr: 0.7,
  },
  index: { autoRepair: true, maxDesignRows: 10000 },
  ui: { theme: 'nebula', hideEntry: false, guideOnEmpty: true, map: { autoRotate: true, spin: 0.2, zoomMin: 0.3, zoomMax: 8, lod: 'auto', resumeAfterMs: 2000 } },
  autoMemory: { enabled: false, maxPerTurn: 2, dailyCap: 40 },
  autoImport: { enabled: true, intervalMinutes: 60 },
  autoEmotion: { enabled: true },
}

const THEME_MAP = { classic: 'nebula', neon: 'ion', paper: 'amber', mono: 'mono' }

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 深合并：patch 覆盖 base，对象递归合并，其余直接覆盖。 */
export function mergeConfig(base, patch) {
  if (!isPlainObject(patch)) return base
  const out = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(base[key])) {
      out[key] = mergeConfig(base[key], value)
    } else {
      out[key] = value
    }
  }
  return out
}

function clone(value) {
  return structuredClone(value)
}

/**
 * 旧配置 → 新配置 v1 + 忽略字段清单。
 * @param {unknown} oldConfig 旧 config.json 解析结果
 * @returns {{config:object, ignored:string[]}}
 */
export function migrateConfig(oldConfig) {
  const ignored = []
  const config = clone(DEFAULT_CONFIG)
  if (!isPlainObject(oldConfig)) return { config, ignored }

  for (const [key, value] of Object.entries(oldConfig)) {
    switch (key) {
      case 'graphTheme':
        config.ui.theme = Object.hasOwn(THEME_MAP, value) ? THEME_MAP[value] : value
        break
      case 'graphLayout':
        ignored.push(key)
        break
      case 'hideButton':
        config.ui.hideEntry = Boolean(value)
        break
      case 'showGuideOnEmpty':
        config.ui.guideOnEmpty = Boolean(value)
        break
      case 'showAutoMemoryCostHint':
        config.ui.costHint = Boolean(value)
        break
      case 'autoMemory':
        config.autoMemory = mergeConfig(DEFAULT_CONFIG.autoMemory, value)
        break
      case 'autoImport':
        config.autoImport = mergeConfig(DEFAULT_CONFIG.autoImport, value)
        break
      case 'personaFile':
        config.ui.personaFile = value
        break
      case 'personaText':
        config.ui.personaText = value
        break
      case 'spinSpeed':
        config.ui.map = { ...(config.ui.map ?? {}), spin: value }
        break
      case 'bridgeRoot':
        config.import = { ...(config.import ?? {}), qqBridgeDir: value }
        break
      case 'diaryDir':
        config.import = { ...(config.import ?? {}), diaryDir: value }
        break
      case 'uiPort':
        ignored.push(key)
        break
      default:
        ignored.push(key)
        break
    }
  }
  return { config, ignored }
}
