// lib/export-map.js — M5b 离线星图导出：单文件 HTML（内联数据 + Canvas 渲染器 + CSP）
//
// 合同：docs/interfaces/M5b-接口合同.md §4（冻结）；行为依据 docs/stages/M5b-3D星图与导出.md §4.7。
// - buildExportHtml：纯函数，返回完整 HTML 字符串。数据以 JSON 内联，渲染器为自包含
//   <script>（无外部资源、无 CDN、无 eval）。数学口径与 client/src/lib/map-math.js 冻结口径
//   一致（内联等价实现，不 import client 模块）：
//     · 拖拽 axis=[dy,dx,0]（归一化）、angle=hypot(dx,dy)*0.005，四元数左乘，无俯仰钳制；
//     · 透视 fov45 / near0.1 / far10 / 相机距离 3.2，缩放 0.3–8；
//     · 四元数 [x,y,z,w]，Hamilton 顺序乘法。
// - 节点不带正文全文，只带 120 字摘要（正文前 120 字 + 省略号，按 Unicode 码点截断，
//   与 routes.js 的 summary 口径一致；对已截断的摘要再截一次结果不变，幂等）。
// - CSP：default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:。
// - writeExportHtml：mkdir <dataDir>/exports，写 map-<now>.html；走 lib/store.js 的
//   tmp+fsync+rename 原子写管线（writeTextAtomic，writeAtomic 的文本底座——HTML 是文本，
//   不能走会 JSON.stringify 的 writeAtomic，否则内容会被转义破坏）；同 now 再次写入即覆盖。
//
// 只 import 合同 §4 列出的模块：node:path、node:fs/promises、lib/store.js、lib/paths.js。

import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { writeTextAtomic } from './store.js'
import { filePaths } from './paths.js'

/** 摘要最大长度（合同 §4：120 字）。 */
const SUMMARY_LIMIT = 120
const ELLIPSIS = '…'

/** CSP meta 标签（冻结文案，验收逐字比对）。 */
const CSP_CONTENT = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:`

/** 数字兜底：非有限值返回 fallback。 */
function num(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/** 钳到 [0,1]。 */
function clamp01(value) {
  return Math.min(1, Math.max(0, value))
}

/**
 * 生成节点摘要：按 Unicode 码点取前 120 字 + 省略号；不足 120 字原样返回；
 * 无文本返回空串。与 routes.js 的 summary 口径一致，重复截断幂等。
 */
function summarize(text) {
  if (typeof text !== 'string' || text.length === 0) return ''
  const chars = Array.from(text)
  if (chars.length <= SUMMARY_LIMIT) return text
  return chars.slice(0, SUMMARY_LIMIT).join('') + ELLIPSIS
}

/**
 * 节点 → 导出最小字段。text 取 node.text（全文，自行截断）或 node.summary
 * （routes.js 已按码点截断的摘要），只输出截断后的 summary，不含正文全文。
 */
function exportNode(node) {
  const position = Array.isArray(node?.position) && node.position.length >= 3
    ? [num(node.position[0]), num(node.position[1]), num(node.position[2])]
    : [0, 0, 0]
  const out = {
    id: String(node?.id ?? ''),
    title: String(node?.title ?? ''),
    kind: String(node?.kind ?? ''),
    retention: clamp01(num(node?.retention)),
    importance: clamp01(num(node?.importance)),
    ts: num(node?.ts),
    cluster: node?.cluster === undefined ? null : node.cluster,
    position,
  }
  const summary = summarize(node?.text ?? node?.summary)
  if (summary !== '') out.summary = summary
  return out
}

/** 簇 → 导出最小字段（缺省补齐，label 缺失回退「星区 N」）。 */
function exportCluster(cluster) {
  const id = cluster?.id === undefined ? 0 : cluster.id
  return {
    id,
    label: String(cluster?.label ?? `星区 ${id}`),
    words: Array.isArray(cluster?.words) ? cluster.words.map(String) : [],
    count: num(cluster?.count),
    center: Array.isArray(cluster?.center) && cluster.center.length >= 3
      ? [num(cluster.center[0]), num(cluster.center[1]), num(cluster.center[2])]
      : [0, 0, 0],
    representativeId: cluster?.representativeId === undefined ? null : String(cluster.representativeId),
  }
}

/** 边 [a,b,cos] → [String,String,number]；不合法返回 null。 */
function exportEdge(edge) {
  if (!Array.isArray(edge) || edge.length < 2) return null
  const out = [String(edge[0]), String(edge[1])]
  if (edge.length >= 3) out.push(num(edge[2]))
  return out
}

/**
 * JSON 内联安全化：把 <、U+2028、U+2029 转成 \\uXXXX 转义，
 * 防止正文里的 </script> 截断脚本标签或注入第二个脚本块。
 */
function safeJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/**
 * 生成离线星图单文件 HTML（纯函数，无 IO）。
 *
 * @param {object} params
 * @param {Array<{id:string,title:string,kind:string,retention:number,importance:number,
 *   ts:number,cluster:number,position:[number,number,number],text?:string,summary?:string}>} [params.nodes]
 *   /api/map 的 nodes；text（全文）或 summary（已截断）二选一，导出只保留 120 字摘要。
 * @param {Array<{id:number,label:string,words:string[],count:number,center:[number,number,number],
 *   representativeId:string}>} [params.clusters]
 * @param {Array<[string,string,number]>} [params.edges] kNN 边 [aId,bId,cos]
 * @param {string} [params.layoutVersion] 布局版本（sha256:...）
 * @param {number} [params.count] 节点数（缺省取 nodes.length）
 * @param {number} [params.radius] 布局半径（缺省 1）
 * @returns {string} 完整 HTML（含 CSP meta、内联数据、自包含 Canvas 渲染器）
 */
export function buildExportHtml({ nodes = [], clusters = [], edges = [], layoutVersion = '', count, radius = 1 } = {}) {
  const exportNodes = (Array.isArray(nodes) ? nodes : []).map(exportNode)
  const exportClusters = (Array.isArray(clusters) ? clusters : []).map(exportCluster)
  const exportEdges = (Array.isArray(edges) ? edges : []).map(exportEdge).filter(Boolean)
  const data = {
    layoutVersion: String(layoutVersion ?? ''),
    count: count === undefined || count === null ? exportNodes.length : num(count),
    radius: num(radius, 1),
    nodes: exportNodes,
    clusters: exportClusters,
    edges: exportEdges,
  }
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP_CONTENT}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>星忆 · 星图（离线导出）</title>
<style>
:root { color-scheme: dark; }
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
  display: flex; flex-direction: column; overflow: hidden;
  background: #070a14; color: #dfe6f5;
  font-family: system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
}
header {
  display: flex; align-items: baseline; gap: 16px; flex-wrap: wrap;
  padding: 10px 16px; background: rgba(10,14,28,.92);
  border-bottom: 1px solid rgba(120,140,190,.25);
}
.brand { font-weight: 700; font-size: 15px; letter-spacing: 1px; color: #9fc0ff; }
.meta { font-size: 12px; color: #8fa0c8; font-family: ui-monospace, Consolas, monospace; }
.hint { font-size: 12px; color: #63708f; margin-left: auto; }
#stage { position: relative; flex: 1; min-height: 0; }
#sky { position: absolute; inset: 0; width: 100%; height: 100%; display: block; cursor: grab; touch-action: none; }
#sky.dragging { cursor: grabbing; }
#detail {
  position: absolute; top: 12px; right: 12px; width: 340px;
  max-height: calc(100% - 24px); overflow: auto;
  background: rgba(12,17,34,.92); border: 1px solid rgba(120,150,220,.35);
  border-radius: 10px; padding: 14px 16px;
  font-size: 13px; line-height: 1.6;
  box-shadow: 0 8px 30px rgba(0,0,0,.45);
}
#detail[hidden] { display: none; }
.detail-head { display: flex; align-items: flex-start; gap: 8px; }
#detail-title { flex: 1; font-weight: 700; font-size: 14px; color: #cfe0ff; word-break: break-all; }
#detail-close { background: none; border: none; padding: 0 2px; color: #8fa0c8; font-size: 15px; cursor: pointer; }
#detail-close:hover { color: #fff; }
#detail-meta {
  display: grid; grid-template-columns: auto 1fr; gap: 4px 12px;
  margin: 10px 0 0; padding: 0;
  font-family: ui-monospace, Consolas, monospace; font-size: 12px;
}
#detail-meta dt { color: #63708f; margin: 0; }
#detail-meta dd { margin: 0; color: #c7d3ee; word-break: break-all; }
#detail-summary {
  margin: 10px 0 0; padding-top: 10px;
  border-top: 1px dashed rgba(120,150,220,.3);
  color: #aeb9d6; white-space: pre-wrap; word-break: break-word;
}
#legend {
  position: absolute; left: 12px; bottom: 12px; max-width: 300px;
  background: rgba(10,14,28,.78); border: 1px solid rgba(120,150,220,.25);
  border-radius: 8px; padding: 10px 12px; font-size: 12px; color: #9fb0d8;
}
#legend .lg-line { margin: 2px 0; }
#legend-clusters { display: flex; flex-wrap: wrap; gap: 4px 12px; margin-top: 8px; }
.lg-chip { display: inline-flex; align-items: center; }
.lg-dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 6px; }
#status {
  position: absolute; right: 12px; bottom: 12px;
  background: rgba(10,14,28,.78); border: 1px solid rgba(120,150,220,.25);
  border-radius: 8px; padding: 6px 10px;
  font-size: 12px; color: #9fb0d8; font-family: ui-monospace, Consolas, monospace;
}
</style>
</head>
<body>
<header>
  <div class="brand">星忆 · 星图（离线导出）</div>
  <div class="meta">布局 <span id="meta-version"></span> · <span id="meta-count">0</span> 条</div>
  <div class="hint">拖拽旋转 · 滚轮 / 双击缩放 · 点击节点看详情 · Esc 关闭详情</div>
</header>
<div id="stage">
  <canvas id="sky"></canvas>
  <aside id="detail" hidden>
    <div class="detail-head">
      <div id="detail-title"></div>
      <button id="detail-close" type="button" aria-label="关闭详情">✕</button>
    </div>
    <dl id="detail-meta"></dl>
    <p id="detail-summary"></p>
  </aside>
  <div id="legend">
    <div class="lg-line">大小 = 重要度</div>
    <div class="lg-line">亮度 = 留存</div>
    <div class="lg-line">颜色 = 星区</div>
    <div id="legend-clusters"></div>
  </div>
  <div id="status"></div>
</div>
<script>window.__NEBULA__ = ${safeJson(data)};</script>
<script>
(function () {
  'use strict'
  var DATA = window.__NEBULA__
  var nodes = DATA.nodes || []
  var clusters = DATA.clusters || []
  var edges = DATA.edges || []
  var ZMIN = 0.3
  var ZMAX = 8
  var FOV = 45
  var NEAR = 0.1
  var FAR = 10
  var CAM_DIST = 3.2
  var PICK_RADIUS = 12
  var TAU = Math.PI * 2

  var canvas = document.getElementById('sky')
  var ctx = canvas.getContext('2d')
  var detail = document.getElementById('detail')
  var detailTitle = document.getElementById('detail-title')
  var detailMeta = document.getElementById('detail-meta')
  var detailSummary = document.getElementById('detail-summary')
  var detailClose = document.getElementById('detail-close')
  var statusEl = document.getElementById('status')
  var legendClusters = document.getElementById('legend-clusters')
  var metaCount = document.getElementById('meta-count')
  var metaVersion = document.getElementById('meta-version')

  var q = [0, 0, 0, 1]
  var zoom = 1
  var selectedId = null
  var width = 1
  var height = 1
  var dpr = 1
  var dirty = true
  var projected = []
  var projById = Object.create(null)
  var byId = Object.create(null)
  var colorCache = Object.create(null)
  var dragging = false
  var lastX = 0
  var lastY = 0
  var moved = 0

  for (var i = 0; i < nodes.length; i++) byId[nodes[i].id] = nodes[i]

  function quatNormalize(v) {
    var l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2] + v[3] * v[3])
    if (l < 1e-12) return [0, 0, 0, 1]
    return [v[0] / l, v[1] / l, v[2] / l, v[3] / l]
  }

  function quatFromAxisAngle(axis, angle) {
    var l = Math.sqrt(axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2])
    if (l < 1e-12) return [0, 0, 0, 1]
    var s = Math.sin(angle / 2) / l
    return quatNormalize([axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)])
  }

  // Hamilton 顺序：a * b
  function quatMultiply(a, b) {
    return [
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]
    ]
  }

  function rotateVec(qv, v) {
    var qx = qv[0]
    var qy = qv[1]
    var qz = qv[2]
    var qw = qv[3]
    var tx = 2 * (qy * v[2] - qz * v[1])
    var ty = 2 * (qz * v[0] - qx * v[2])
    var tz = 2 * (qx * v[1] - qy * v[0])
    return [
      v[0] + qw * tx + (qy * tz - qz * ty),
      v[1] + qw * ty + (qz * tx - qx * tz),
      v[2] + qw * tz + (qx * ty - qy * tx)
    ]
  }

  // 冻结口径：axis=[dy,dx,0] 归一化，angle=hypot(dx,dy)*0.005
  function axisAngleFromDrag(dx, dy) {
    var len = Math.sqrt(dx * dx + dy * dy)
    if (len < 1e-9) return { axis: [0, 0, 1], angle: 0 }
    return { axis: [dy / len, dx / len, 0], angle: len * 0.005 }
  }

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v) }
  function clamp01(v) { return clamp(v, 0, 1) }

  function clusterColor(id) {
    if (id === null || id === undefined || id === '') return '#8fa0c8'
    var key = String(id)
    var cached = colorCache[key]
    if (cached) return cached
    var n = Number(id)
    if (!isFinite(n)) n = 0
    var color = 'hsl(' + ((n * 137.508) % 360).toFixed(1) + ',70%,62%)'
    colorCache[key] = color
    return color
  }

  function clusterHue(id) {
    var n = Number(id)
    if (!isFinite(n)) n = 0
    return (n * 137.508) % 360
  }

  function clusterLabel(c) {
    if (c && c.label) return String(c.label)
    return '星区 ' + (c ? c.id : '?')
  }

  function clusterOf(id) {
    for (var i = 0; i < clusters.length; i++) {
      if (clusters[i].id === id) return clusters[i]
    }
    return null
  }

  function resize() {
    dpr = window.devicePixelRatio || 1
    var rect = canvas.getBoundingClientRect()
    width = Math.max(1, Math.round(rect.width))
    height = Math.max(1, Math.round(rect.height))
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    dirty = true
  }

  // 透视投影（fov45/near0.1/far10/距离3.2）：返回屏幕像素（中心为原点偏移后）+ 相机前方深度
  function projectPoint(p, focal, cx, cy) {
    var r = rotateVec(q, p)
    var depth = CAM_DIST - r[2]
    if (depth <= NEAR || depth >= FAR) return null
    return { x: cx + r[0] * focal / depth, y: cy - r[1] * focal / depth, depth: depth }
  }

  function nodeRadius(node) {
    return (1.8 + 3.4 * clamp01(node.importance)) * Math.pow(zoom, 0.4)
  }

  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    var cx = width / 2
    var cy = height / 2
    var focal = (height / 2) / Math.tan((FOV / 2) * Math.PI / 180) * zoom

    ctx.fillStyle = '#070a14'
    ctx.fillRect(0, 0, width, height)
    var glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(width, height) * 0.7)
    glow.addColorStop(0, 'rgba(46,66,128,0.30)')
    glow.addColorStop(1, 'rgba(46,66,128,0)')
    ctx.fillStyle = glow
    ctx.fillRect(0, 0, width, height)

    projected.length = 0
    projById = Object.create(null)
    var visible = 0
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i]
      var pr = projectPoint(n.position, focal, cx, cy)
      if (!pr) continue
      pr.node = n
      projected.push(pr)
      projById[n.id] = pr
      visible++
    }

    // 边先画：只画两端可见的边
    ctx.lineWidth = 1
    ctx.strokeStyle = 'rgba(132,160,220,0.20)'
    ctx.beginPath()
    for (var e = 0; e < edges.length; e++) {
      var pa = projById[edges[e][0]]
      var pb = projById[edges[e][1]]
      if (!pa || !pb) continue
      ctx.moveTo(pa.x, pa.y)
      ctx.lineTo(pb.x, pb.y)
    }
    ctx.stroke()

    // 节点后画：深度排序，远 → 近；大小=重要度，亮度=留存，颜色=星区
    projected.sort(function (a, b) { return b.depth - a.depth })
    for (var j = 0; j < projected.length; j++) {
      var p = projected[j]
      ctx.globalAlpha = 0.30 + 0.70 * clamp01(p.node.retention)
      ctx.fillStyle = clusterColor(p.node.cluster)
      ctx.beginPath()
      ctx.arc(p.x, p.y, nodeRadius(p.node), 0, TAU)
      ctx.fill()
      ctx.globalAlpha = 1
    }

    // 选中环
    if (selectedId !== null && projById[selectedId]) {
      var sp = projById[selectedId]
      ctx.strokeStyle = 'rgba(255,255,255,0.9)'
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.arc(sp.x, sp.y, nodeRadius(sp.node) + 3.5, 0, TAU)
      ctx.stroke()
    }

    // 簇标签（画在簇心投影位置）
    ctx.font = '12px system-ui, sans-serif'
    for (var c = 0; c < clusters.length; c++) {
      var cl = clusters[c]
      var cp = projectPoint(cl.center, focal, cx, cy)
      if (!cp) continue
      ctx.fillStyle = 'hsla(' + clusterHue(cl.id).toFixed(1) + ',70%,72%,0.85)'
      ctx.fillText(clusterLabel(cl) + ' · ' + cl.count, cp.x + 8, cp.y - 8)
    }

    statusEl.textContent = nodes.length === 0
      ? '暂无数据'
      : '缩放 ' + zoom.toFixed(2) + 'x · 节点 ' + nodes.length + ' · 可见 ' + visible
  }

  function fmtTs(ts) {
    var d = new Date(ts)
    return isNaN(d.getTime()) ? String(ts) : d.toLocaleString()
  }

  function addPair(key, value) {
    var dt = document.createElement('dt')
    dt.textContent = key
    var dd = document.createElement('dd')
    dd.textContent = String(value)
    detailMeta.appendChild(dt)
    detailMeta.appendChild(dd)
  }

  function showDetail(node) {
    detailTitle.textContent = node.title || node.id
    detailMeta.textContent = ''
    addPair('id', node.id)
    addPair('类型', node.kind || '—')
    addPair('留存', clamp01(node.retention).toFixed(2))
    addPair('重要度', clamp01(node.importance).toFixed(2))
    addPair('时间', fmtTs(node.ts))
    var cl = clusterOf(node.cluster)
    addPair('星区', cl ? clusterLabel(cl) + '（' + cl.count + ' 条）' : String(node.cluster === null ? '—' : node.cluster))
    addPair('坐标', node.position.map(function (v) { return v.toFixed(3) }).join(', '))
    detailSummary.textContent = node.summary || '（无摘要）'
    detail.hidden = false
  }

  function hideDetail() {
    selectedId = null
    detail.hidden = true
    dirty = true
  }

  // 拾取：半径 12px 内最近节点；同距取深度更近（冻结口径）
  function pickAt(clientX, clientY) {
    var rect = canvas.getBoundingClientRect()
    var px = clientX - rect.left
    var py = clientY - rect.top
    var best = null
    var bestD2 = PICK_RADIUS * PICK_RADIUS
    var bestDepth = Infinity
    for (var i = 0; i < projected.length; i++) {
      var p = projected[i]
      var dx = p.x - px
      var dy = p.y - py
      var d2 = dx * dx + dy * dy
      if (d2 > bestD2) continue
      if (d2 < bestD2 || p.depth < bestDepth) {
        best = p
        bestD2 = d2
        bestDepth = p.depth
      }
    }
    if (best) {
      selectedId = best.node.id
      showDetail(best.node)
      dirty = true
    } else if (selectedId !== null) {
      hideDetail()
    }
  }

  canvas.addEventListener('pointerdown', function (e) {
    dragging = true
    moved = 0
    lastX = e.clientX
    lastY = e.clientY
    canvas.classList.add('dragging')
    if (canvas.setPointerCapture) {
      try { canvas.setPointerCapture(e.pointerId) } catch (err) { /* 忽略捕获失败 */ }
    }
  })

  canvas.addEventListener('pointermove', function (e) {
    if (!dragging) return
    var dx = e.clientX - lastX
    var dy = e.clientY - lastY
    lastX = e.clientX
    lastY = e.clientY
    moved += Math.abs(dx) + Math.abs(dy)
    if (dx === 0 && dy === 0) return
    // 四元数左乘，无俯仰钳制，360° 任意旋转
    var aa = axisAngleFromDrag(dx, dy)
    q = quatNormalize(quatMultiply(quatFromAxisAngle(aa.axis, aa.angle), q))
    dirty = true
  })

  canvas.addEventListener('pointerup', function (e) {
    if (!dragging) return
    dragging = false
    canvas.classList.remove('dragging')
    if (moved < 4) pickAt(e.clientX, e.clientY)
  })

  canvas.addEventListener('pointercancel', function () {
    dragging = false
    canvas.classList.remove('dragging')
  })

  canvas.addEventListener('wheel', function (e) {
    e.preventDefault()
    zoom = clamp(zoom * Math.exp(-e.deltaY * 0.0015), ZMIN, ZMAX)
    dirty = true
  }, { passive: false })

  canvas.addEventListener('dblclick', function (e) {
    e.preventDefault()
    zoom = clamp(zoom * 1.5, ZMIN, ZMAX)
    dirty = true
  })

  detailClose.addEventListener('click', hideDetail)

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !detail.hidden) hideDetail()
  })

  window.addEventListener('resize', resize)

  function buildLegend() {
    for (var i = 0; i < clusters.length; i++) {
      var c = clusters[i]
      var chip = document.createElement('span')
      chip.className = 'lg-chip'
      var dot = document.createElement('i')
      dot.className = 'lg-dot'
      dot.style.background = clusterColor(c.id)
      chip.appendChild(dot)
      chip.appendChild(document.createTextNode(clusterLabel(c) + '（' + c.count + '）'))
      legendClusters.appendChild(chip)
    }
  }

  metaCount.textContent = String(DATA.count)
  metaVersion.textContent = DATA.layoutVersion || '—'
  buildLegend()
  resize()

  requestAnimationFrame(function loop() {
    if (dirty) {
      draw()
      dirty = false
    }
    requestAnimationFrame(loop)
  })
})()
</script>
</body>
</html>`
}

/**
 * 把导出 HTML 原子写到 <dataDir>/exports/map-<now>.html。
 *
 * @param {object} params
 * @param {string} params.dataDir 数据目录（绝对路径）
 * @param {string} params.html buildExportHtml 产出的完整 HTML
 * @param {number} params.count 节点数（原样返回）
 * @param {number} [params.now] 时间戳（文件名 map-<now>.html，缺省 Date.now()；同 now 覆盖）
 * @param {{info?: Function, warn?: Function, error?: Function}} [params.logger] 注入日志
 * @returns {Promise<{path: string, bytes: number, count: number}>} 绝对路径 / UTF-8 字节数 / 条数
 */
export async function writeExportHtml({ dataDir, html, count, now = Date.now(), logger }) {
  if (typeof html !== 'string') throw new TypeError('writeExportHtml: html 必须是字符串（buildExportHtml 的返回值）')
  const paths = filePaths(dataDir)
  await mkdir(paths.exportsDir, { recursive: true })
  const filePath = path.join(paths.exportsDir, `map-${now}.html`)
  // HTML 是文本：走 writeTextAtomic（writeAtomic 的文本底座，同一套 tmp+fsync+rename 管线）
  await writeTextAtomic(filePath, html)
  const bytes = Buffer.byteLength(html, 'utf8')
  logger?.info?.(`memory-nebula: 星图已导出 ${path.basename(filePath)}（${bytes} 字节，${count} 条）`)
  return { path: filePath, bytes, count }
}
