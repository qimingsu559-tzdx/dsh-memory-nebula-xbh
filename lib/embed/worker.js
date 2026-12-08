process.env.ORT_DISABLE_TELEMETRY = '1' // 必须是第一条语句：早于任何 ONNX 运行时加载（合同 §0，关闭原生 DLL 内置 1DS 遥测）

// lib/embed/worker.js — 嵌入编码 worker 线程（onnxruntime-node + bge-small-zh-v1.5）
//
// 协议（docs/interfaces/M2-接口合同.md §4，冻结）：
//   main → worker: {type:'init',modelDir} / {type:'encode',id,kind,texts} / {type:'unload'} / {type:'shutdown'}
//   worker → main: {type:'ready',model,dim} / {type:'vectors',id,data:Float32Array} / {type:'unloaded'} / {type:'error',id?,code,message}
//
// - encode 内部按 ≤16 条/批分批执行，批内右 padding 到最长（attention_mask=0），合并成一条 vectors 返回。
// - 输出 N×512 行优先、每行 L2 归一化；buffer 走 transferList。
// - shutdown：处理完当前消息后 process.exit(0)，不回消息。
// - 未捕获异常 → 非零退出，由 client 负责重启策略。
//
// 遥测开关说明（已实测）：onnxruntime 原生 DLL 读 OS 级环境变量；worker 线程内对 process.env
// 的赋值只改本线程副本、原生层不可见，所以下面第一行的设置在 worker_threads 场景不生效，
// 真正起作用的是 client.js 在 spawn 前于主线程的同名设置（uv_os_setenv 同步到 OS 环境）。
// 第一行仍保留：覆盖「直接被 spawn 为进程且父进程已带该环境变量之外的兜底」与合同 §0 的字面要求。

import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parentPort } from 'node:worker_threads'
import { DEFAULT_MAX_LEN, createTokenizer, loadVocab } from './tokenizer.js'

const MODEL_NAME = 'bge-small-zh-v1.5'
const MAX_BATCH = 16

/** 本文件是否被直接当作主模块运行（import 安全守卫，M1 约定）。 */
const isMainProcess =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href

let ort = null
/** 懒加载原生包（CJS）；只有 init 之后才会执行到，确保遥测开关先落地。 */
function loadOrt() {
  if (!ort) ort = createRequire(import.meta.url)('onnxruntime-node')
  return ort
}

let session = null
let tokenizer = null
let dim = 0

/**
 * 编码一个 ≤MAX_BATCH 的 chunk：tokenize → 右 padding → session.run → CLS 池化 + L2 归一化。
 * @param {string[]} texts 非空文本数组
 * @param {'passage'|'query'} kind 编码类型
 * @returns {Promise<{ data: Float32Array, dim: number }>} 行优先、每行已 L2 归一化
 */
async function encodeChunk(texts, kind) {
  const maxLen = DEFAULT_MAX_LEN[kind]
  const seqs = texts.map((t) => tokenizer.encode(t, { kind, maxLen }))
  const width = Math.max(...seqs.map((s) => s.inputIds.length))
  const b = texts.length
  const ids = new BigInt64Array(b * width)
  const mask = new BigInt64Array(b * width)
  const types = new BigInt64Array(b * width)
  seqs.forEach((s, i) => {
    s.inputIds.forEach((id, j) => {
      ids[i * width + j] = BigInt(id)
      mask[i * width + j] = 1n
    })
  })
  const o = loadOrt()
  const results = await session.run({
    input_ids: new o.Tensor('int64', ids, [b, width]),
    attention_mask: new o.Tensor('int64', mask, [b, width]),
    token_type_ids: new o.Tensor('int64', types, [b, width]),
  })
  const outName = results.last_hidden_state ? 'last_hidden_state' : session.outputNames[0]
  const out = results[outName]
  const outDim = out.dims[2]
  const data = new Float32Array(b * outDim)
  for (let i = 0; i < b; i++) {
    const offset = i * width * outDim // CLS = 第 0 位
    let sum = 0
    for (let j = 0; j < outDim; j++) {
      const v = out.data[offset + j]
      data[i * outDim + j] = v
      sum += v * v
    }
    const norm = Math.sqrt(sum) || 1
    for (let j = 0; j < outDim; j++) data[i * outDim + j] /= norm
  }
  return { data, dim: outDim }
}

/** 拼接多个 Float32Array。 */
function concatF32(chunks, total) {
  const data = new Float32Array(total)
  let offset = 0
  for (const chunk of chunks) {
    data.set(chunk, offset)
    offset += chunk.length
  }
  return data
}

async function handleInit(msg) {
  const modelDir = String(msg.modelDir ?? '')
  const modelFile = path.join(modelDir, 'model_quantized.onnx')
  const vocabFile = path.join(modelDir, 'vocab.txt')
  if (!existsSync(modelFile) || !existsSync(vocabFile)) {
    parentPort.postMessage({
      type: 'error',
      code: 'model-missing',
      message: `模型文件缺失（需要 model_quantized.onnx 与 vocab.txt）：${modelDir}`,
    })
    return
  }
  try {
    if (session) {
      await session.release().catch(() => {})
      session = null
    }
    const o = loadOrt()
    session = await o.InferenceSession.create(modelFile, {
      executionProviders: ['cpu'],
      graphOptimizationLevel: 'all',
    })
    tokenizer = createTokenizer(loadVocab(readFileSync(vocabFile, 'utf8')))
    const probe = await encodeChunk(['init'], 'passage') // 预热并探测输出维度
    dim = probe.dim
    parentPort.postMessage({ type: 'ready', model: MODEL_NAME, dim })
  } catch (error) {
    session = null
    parentPort.postMessage({
      type: 'error',
      code: 'init-failed',
      message: error?.message ?? String(error),
    })
  }
}

async function handleEncode(msg) {
  const id = msg.id
  try {
    if (!session || !tokenizer) {
      const error = new Error('worker 未初始化（缺少 init）')
      error.code = 'init-failed'
      throw error
    }
    const kind = msg.kind === 'query' ? 'query' : 'passage'
    const texts = Array.isArray(msg.texts) ? msg.texts.map((t) => String(t ?? '')) : []
    if (texts.length === 0) {
      const empty = new Float32Array(0)
      parentPort.postMessage({ type: 'vectors', id, data: empty }, [empty.buffer])
      return
    }
    const chunks = []
    let total = 0
    for (let i = 0; i < texts.length; i += MAX_BATCH) {
      const part = await encodeChunk(texts.slice(i, i + MAX_BATCH), kind)
      chunks.push(part.data)
      total += part.data.length
      dim = part.dim || dim
    }
    const data = chunks.length === 1 ? chunks[0] : concatF32(chunks, total)
    parentPort.postMessage({ type: 'vectors', id, data }, [data.buffer])
  } catch (error) {
    parentPort.postMessage({
      type: 'error',
      id,
      code: error?.code ?? 'encode-failed',
      message: error?.message ?? String(error),
    })
  }
}

async function handleUnload() {
  try {
    if (session) await session.release()
  } catch {
    // 释放失败也视为已卸载
  }
  session = null
  parentPort.postMessage({ type: 'unloaded' })
}

if (parentPort) {
  // 串行化消息处理：init/encode/unload/shutdown 按到达顺序逐个完成。
  let chain = Promise.resolve()
  parentPort.on('message', (msg) => {
    chain = chain.then(async () => {
      switch (msg?.type) {
        case 'init':
          await handleInit(msg)
          break
        case 'encode':
          await handleEncode(msg)
          break
        case 'unload':
          await handleUnload()
          break
        case 'shutdown':
          process.exit(0)
          break
        default:
          if (msg?.id !== undefined) {
            parentPort.postMessage({
              type: 'error',
              id: msg.id,
              code: 'encode-failed',
              message: `未知消息类型：${msg?.type}`,
            })
          }
      }
    })
  })
} else if (isMainProcess) {
  // 被直接当作主模块运行（node lib/embed/worker.js）：协议要求以 worker_threads 启动。
  process.exit(1)
}
// 其余情况（被 import，如 scripts/build.mjs 的可加载校验）：无副作用，绝不退出宿主进程。
