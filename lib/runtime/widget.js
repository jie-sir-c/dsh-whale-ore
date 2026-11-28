// ============================================================================
// lib/runtime/widget.js —— 块1 浮窗面板 · 运行层提供者
// 向路由提供：浮窗前端脚本（读 assets/widget.js，缺则回退最小壳）+ 档位图标 png。
// 数据组装逻辑在 core/widget.js（纯函数，可测）。
// 图标规则（使用者 2026-11-18）：
//   正常档 = maid-normal.png（捂脸害羞），？？？ = maid-yandere.png（病娇笑）；
//   各好感档预留专属文件名（maid-stranger/familiar/attached/lover.png），
//   ⭐ 文件不存在就回退，绝不因为缺图崩——没有不影响运行。
// 回退链：档专属 → maid-normal.png → maid.png → 1x1 透明。
// ============================================================================
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { 图标文件, 图标通用 } from '../core/widget.js'

const 本目录 = path.dirname(fileURLToPath(import.meta.url))
const 插件根 = path.normalize(path.join(本目录, '..', '..'))
const 资产 = path.join(插件根, 'assets')

/** 浮窗前端脚本字符串：优先真实 assets/widget.js，缺则回退最小壳（不崩）。 */
export function widgetScript() {
  const f = path.join(资产, 'widget.js')
  if (existsSync(f)) {
    try { return readFileSync(f, 'utf8') } catch { /* 读失败回退 */ }
  }
  return `/* dsh-whale-ore widget · 缺 assets/widget.js，回退最小壳 */;(()=>{ console.log('[whale-ore] widget skeleton') })();`
}

/** 设置面板前端脚本：插件根 client.js（桌面端 index-inject 自加载用）。 */
export function clientScript() {
  const f = path.join(插件根, 'client.js')
  if (existsSync(f)) {
    try { return readFileSync(f, 'utf8') } catch { /* 读失败回退 */ }
  }
  return '/* dsh-whale-ore client · 缺 client.js */'
}

function 读图(名) {
  const f = path.join(资产, 名)
  if (!existsSync(f)) return null
  try { return readFileSync(f) } catch { return null }
}

/**
 * 档位图标字节：按档名选文件，缺则逐级回退（档专属→通用→旧 maid.png→1x1 透明）。
 * 任何一级读失败都继续往下走，绝不抛出。
 * @param {string|null} 档名 '陌生'|'熟悉'|'依恋'|'热恋'|'？？？'|null
 */
export function maidPng(档名 = null) {
  if (档名) {
    const 专属 = 读图(图标文件(档名))
    if (专属) return 专属
  }
  const 通用 = 读图(图标通用)
  if (通用) return 通用
  const 旧 = 读图('maid.png')
  if (旧) return 旧
  const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  return Buffer.from(b64, 'base64')
}
