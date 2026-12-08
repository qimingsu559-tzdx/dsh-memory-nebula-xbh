// lib/validate.js — 记忆 schema 校验与错误定位
//
// 口径（M1，已冻结）：
// - 必填字段严格校验：id / text / kind / ts / heat / emotion / boosts / createdAt
// - 可选与旧版字段原样透传、不校验不丢弃：
//   who / title / origin / pin / pinned / weight / stability / lastSeenAt / reviewCount / archiveAt
// - 错误必须能定位「第几条 / id / 字段 / 原因」。

const HEAT_VALUES = [1, 2, 3]

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 校验单条记忆。
 * @param {unknown} item 单条记忆
 * @param {number} index 0-based 下标（报错时转 1-based「第几条」）
 * @returns {{no:number, index:number, id:string|undefined, field:string, reason:string}[]}
 */
export function validateMemory(item, index) {
  const no = index + 1
  if (item === null || typeof item !== 'object' || Array.isArray(item)) {
    return [{ no, index, id: undefined, field: '(条目)', reason: '条目不是对象' }]
  }
  const id = typeof item.id === 'string' ? item.id : undefined
  const errors = []
  const push = (field, reason) => errors.push({ no, index, id, field, reason })

  if (typeof item.id !== 'string' || item.id.length === 0) push('id', '缺少或不是非空字符串')
  if (typeof item.text !== 'string' || item.text.length < 1 || item.text.length > 2000) {
    push('text', '缺少、不是字符串或长度不在 1–2000 字')
  }
  if (typeof item.kind !== 'string' || item.kind.length === 0) push('kind', '缺少或不是非空字符串')
  if (!isFiniteNumber(item.ts)) push('ts', '缺少或不是数字')
  if (!HEAT_VALUES.includes(item.heat)) push('heat', '缺少或不在 1/2/3 内')

  if (!Array.isArray(item.emotion)) {
    push('emotion', '缺少或不是数组')
  } else {
    item.emotion.forEach((emotion, i) => {
      if (emotion === null || typeof emotion !== 'object' || typeof emotion.tag !== 'string' || !isFiniteNumber(emotion.w)) {
        push(`emotion[${i}]`, '结构应为 {tag, w}')
      }
    })
  }

  if (!Number.isInteger(item.boosts) || item.boosts < 0) push('boosts', '缺少、不是整数或 <0')
  if (!isFiniteNumber(item.createdAt)) push('createdAt', '缺少或不是数字')

  return errors
}

/**
 * 校验整个 memories.json。
 * @param {unknown} list 顶层值
 * @returns {{ok:boolean, errors: Array}}
 */
export function validateMemories(list) {
  if (!Array.isArray(list)) {
    return { ok: false, errors: [{ no: 0, index: -1, id: undefined, field: '(文件)', reason: 'memories.json 顶层不是数组' }] }
  }
  const errors = []
  for (let i = 0; i < list.length; i += 1) {
    errors.push(...validateMemory(list[i], i))
  }
  return { ok: errors.length === 0, errors }
}

/** 把一条校验错误格式化成人读的一句话。 */
export function formatValidationError(error) {
  return `第 ${error.no} 条 id=${error.id ?? '(无 id)'} ${error.field}: ${error.reason}`
}
