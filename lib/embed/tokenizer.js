// lib/embed/tokenizer.js — BERT 中文 WordPiece 分词器（vocab.txt 驱动）
//
// 接口合同：docs/interfaces/M2-接口合同.md §3（冻结）。规则要点：
// - kind='query' 先拼 QUERY_PREFIX 再分词；passage 不拼。
// - 输出 = [CLS] + 子词 + [SEP]，总长 ≤ maxLen，截断保头部。
// - attentionMask 全 1、tokenTypeIds 全 0；不做 padding（padding 由 worker 组 batch 时做）。
// - BasicTokenizer 按 BERT：去控制字符、CJK 逐字切分、ASCII 标点切分、空白折叠、lowercase。
// - WordPiece：贪心最长匹配 + ## 续接；词长 >100 或匹配失败 → [UNK]。
// - 不依赖 tokenizer.json（vocab.txt 即可）。

/** query 编码前缀（仅 kind='query' 时拼接）。 */
export const QUERY_PREFIX = '为这个句子生成表示以用于检索相关文章：'

/** 默认最大序列长度（含 [CLS]/[SEP]）。 */
export const DEFAULT_MAX_LEN = Object.freeze({ passage: 128, query: 64 })

/** 单个词进入 WordPiece 的最大字符数，超过直接 [UNK]（BERT 原实现同值 100）。 */
const MAX_WORD_LEN = 100

/**
 * 解析 vocab.txt：行序即 id；去掉文件末尾空行；每行去 \r。
 * @param {string} vocabText vocab.txt 全文
 * @returns {Map<string, number>} token → id
 */
export function loadVocab(vocabText) {
  const lines = String(vocabText).split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  const vocab = new Map()
  lines.forEach((line, i) => vocab.set(line.replace(/\r$/, ''), i))
  return vocab
}

/** BERT _is_chinese_char 的码点区间。 */
function isCJK(codePoint) {
  return (
    (codePoint >= 0x4e00 && codePoint <= 0x9fff) ||
    (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
    (codePoint >= 0x20000 && codePoint <= 0x2a6df) ||
    (codePoint >= 0x2a700 && codePoint <= 0x2b73f) ||
    (codePoint >= 0x2b740 && codePoint <= 0x2b81f) ||
    (codePoint >= 0x2b820 && codePoint <= 0x2ceaf) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0x2f800 && codePoint <= 0x2fa1f)
  )
}

/** 控制字符与非法码点：直接丢弃（NUL、FFFD、cp<0x20、DEL）。 */
function isControl(codePoint) {
  return codePoint === 0 || codePoint === 0xfffd || codePoint < 0x20 || codePoint === 0x7f
}

/** ASCII 标点（BERT：0x21-0x7E 中非字母数字），切成独立 token。 */
function isAsciiPunctuation(ch) {
  const codePoint = ch.charCodeAt(0)
  return codePoint >= 33 && codePoint <= 126 && !/[A-Za-z0-9]/.test(ch)
}

/**
 * BERT BasicTokenizer：去控制字符、CJK 逐字切分、ASCII 标点切分、空白折叠、lowercase。
 * @param {string} text 原始文本
 * @returns {string[]} 基础 token 列表
 */
function basicTokenize(text) {
  const out = []
  for (const ch of text) {
    if (/\s/.test(ch)) {
      out.push(' ')
      continue
    }
    const codePoint = ch.codePointAt(0)
    if (isControl(codePoint)) continue
    if (isCJK(codePoint) || isAsciiPunctuation(ch)) {
      out.push(' ', ch, ' ')
      continue
    }
    out.push(ch)
  }
  return out.join('').toLowerCase().split(/\s+/).filter(Boolean)
}

/**
 * WordPiece：贪心最长匹配，续接子词加 ## 前缀。
 * 词长超过 MAX_WORD_LEN 或任一位置无法匹配 → 整词 [UNK]。
 * @param {string} word 单个基础 token
 * @param {Map<string, number>} vocab 词表
 * @returns {string[]} 子词 token 列表
 */
function wordpieceTokenize(word, vocab) {
  if (word.length > MAX_WORD_LEN) return ['[UNK]']
  const chars = [...word]
  const subwords = []
  let start = 0
  while (start < chars.length) {
    let end = chars.length
    let found = null
    while (start < end) {
      let sub = chars.slice(start, end).join('')
      if (start > 0) sub = `##${sub}`
      if (vocab.has(sub)) {
        found = sub
        break
      }
      end -= 1
    }
    if (found === null) return ['[UNK]']
    subwords.push(found)
    start = end
  }
  return subwords
}

/**
 * 创建 tokenizer（合同 §3）。
 * @param {Map<string, number>} vocab loadVocab 的返回值
 * @returns {{ encode(text: string, opts?: { kind?: 'passage'|'query', maxLen?: number }): { inputIds: number[], attentionMask: number[], tokenTypeIds: number[] } }}
 */
export function createTokenizer(vocab) {
  const unkId = vocab.get('[UNK]') ?? 100
  const clsId = vocab.get('[CLS]') ?? 101
  const sepId = vocab.get('[SEP]') ?? 102

  /**
   * 编码单条文本（不含 padding）。
   * @param {string} text 原始文本
   * @param {{ kind?: 'passage'|'query', maxLen?: number }} [opts] kind 默认 passage；maxLen 默认 DEFAULT_MAX_LEN[kind]
   * @returns {{ inputIds: number[], attentionMask: number[], tokenTypeIds: number[] }}
   */
  function encode(text, opts = {}) {
    const kind = opts.kind === 'query' ? 'query' : 'passage'
    const maxLen =
      Number.isInteger(opts.maxLen) && opts.maxLen >= 2 ? opts.maxLen : DEFAULT_MAX_LEN[kind]
    const source = kind === 'query' ? QUERY_PREFIX + String(text ?? '') : String(text ?? '')
    const limit = maxLen - 2
    const body = []
    outer: for (const word of basicTokenize(source)) {
      for (const sub of wordpieceTokenize(word, vocab)) {
        body.push(vocab.get(sub) ?? unkId)
        if (body.length >= limit) break outer
      }
    }
    const inputIds = [clsId, ...body, sepId]
    return {
      inputIds,
      attentionMask: inputIds.map(() => 1),
      tokenTypeIds: inputIds.map(() => 0),
    }
  }

  return { encode }
}
