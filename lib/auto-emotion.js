// lib/auto-emotion.js — 自动情绪标签（规则版，词表与旧引擎 lib/decay.js 对齐）
//
// 旧引擎在保存 / 改正文时用 inferEmotion(text) 命中词表打标签，命中时 heat 记 1。
// 这里保持同样的判定，但受 config.autoEmotion.enabled 控制（默认开）：
// - enabled 为 false 时返回 null，调用方跳过自动逻辑、保留显式/原标签。
// - 词表为空命中时返回 { emotion: [], heat: 2 }，改正文会清掉旧标签（与旧引擎一致）。

import { readJson } from './store.js'
import { filePaths } from './paths.js'
import { DEFAULT_CONFIG, mergeConfig } from './config.js'
import { inferEmotion } from './search.js'

/** 自动情绪是否开启；配置缺失或读失败一律按默认（开）。 */
export async function autoEmotionEnabled(dataDir) {
  try {
    const stored = await readJson(filePaths(dataDir).config)
    const config = mergeConfig(DEFAULT_CONFIG, stored && typeof stored === 'object' ? stored : {})
    return config?.autoEmotion?.enabled !== false
  } catch {
    return true
  }
}

/**
 * 按正文推断情绪；关闭时返回 null（调用方据此不动原有标签）。
 * @param {string} dataDir
 * @param {string} text
 * @returns {Promise<{ emotion: { tag: string, w: number }[], heat: number } | null>}
 */
export async function autoEmotionFor(dataDir, text) {
  if (!(await autoEmotionEnabled(dataDir))) return null
  const emotion = inferEmotion(text)
  return { emotion, heat: emotion.length ? 1 : 2 }
}
