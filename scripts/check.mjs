// ============================================================================
// scripts/check.mjs —— 全源码语法检查（替代只查 3 个入口的旧 scripts.check）
//
// 背景（2026-11-26）：package.json 的 check 原来只 `node --check` 三个入口文件
// （lib/index.js、client.js、assets/widget.js），README 却声称「全量自审」——
// core/runtime/judge 下十几个模块改坏也照样绿。现在递归扫全仓 .js/.mjs 逐个过语法，
// 任一文件坏掉直接非零退出。
//
// 跑：node scripts/check.mjs
// ============================================================================
import { readdirSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative } from 'node:path'

const 根 = dirname(dirname(fileURLToPath(import.meta.url)))
// 跳过依赖/备份/产物目录
const 跳过 = new Set(['node_modules', '.git', 'dist', 'build', '_backup', '_old'])

function 扫(dir, out = []) {
  let items = []
  try { items = readdirSync(dir) } catch { return out }
  for (const name of items) {
    if (跳过.has(name)) continue
    const p = join(dir, name)
    let st = null
    try { st = statSync(p) } catch { continue }
    if (st.isDirectory()) 扫(p, out)
    else if (/\.(js|mjs|cjs)$/.test(name)) out.push(p)
  }
  return out
}

const 文件们 = 扫(根).sort()
let 通过 = 0
const 失败 = []

for (const f of 文件们) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' })
    通过++
  } catch (e) {
    const 详情 = String((e && (e.stderr || e.stdout)) || e).trim()
    失败.push({ 文件: relative(根, f), 详情 })
  }
}

console.log(`语法检查：${通过} PASS / ${失败.length} FAIL（共 ${文件们.length} 个文件）`)
for (const x of 失败) {
  console.error(`  ✗ ${x.文件}`)
  if (x.详情) console.error('    ' + x.详情.split('\n').slice(0, 4).join('\n    '))
}
if (失败.length) process.exit(1)
