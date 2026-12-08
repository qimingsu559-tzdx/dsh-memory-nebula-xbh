// lib/open-path.js — 在桌面文件管理器里打开一个本地目录（维护页「打开目录」）。
//
// 只做「打开」：不执行 shell、不拼接命令，参数用数组传给 spawn。
// Windows 上 explorer.exe 即使成功也可能返回非 0，所以只等 spawn，不等 exit。

import { spawn } from 'node:child_process'

/** 当前平台的打开命令。 */
function commandFor(platform) {
  if (platform === 'win32') return 'explorer.exe'
  if (platform === 'darwin') return 'open'
  return 'xdg-open'
}

/**
 * 打开本地目录。
 * @param {string} target 已存在的绝对目录
 * @param {{ platform?: NodeJS.Platform }} [opts]
 * @returns {Promise<{ opened: true }>}
 */
export function openPath(target, opts = {}) {
  const platform = opts.platform ?? process.platform
  return new Promise((resolve, reject) => {
    const child = spawn(commandFor(platform), [target], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve({ opened: true })
    })
  })
}
