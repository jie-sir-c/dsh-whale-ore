// ============================================================================
// lib/runtime/texts.js —— 块7 提示词加载（运行层，读 texts/*.md）
// 启动时读取插件根目录 texts/*.md，解析成对象供注入。
// 设计 §7.5/7.6：缺失文件给友好警告不崩；使用者改完重启 DSH 生效。
// 纯 Node fs 依赖，不 import core 逻辑（core/inject.js 负责节律/取组合）。
// ============================================================================
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs'
import { join, extname, basename } from 'node:path'

/** 必读提示词文件清单（对应 §7.0 使用者要改的文件） */
export const 必读清单 = [
  'ARMOR.md', 'SCALE.md', 'SELF_AWARE.md', 'GRADIENT.md',
  'TIERS.md', 'STAGE_TEXT.md', 'HEAL.md', 'BAIT.md', '如何改提示词.md',
  // 阉割版新增：情绪段（260）/ 周期段（350）
  'EMOTION.md', 'CYCLE.md',
]

/**
 * 读全 texts/*.md。
 * @param {string} 目录  texts/ 绝对路径
 * @returns {{内容:Object<string,string>, warning:string[], 已读:string[]}}
 *  - 内容[文件名]=完整 md 文本
 *  - 缺失必读文件 → warning 收集「友好」提示，不抛异常、不崩
 */
export function loadTexts(目录) {
  const 内容 = {}
  const warning = []
  let 已读 = []
  if (!existsSync(目录)) {
    return { 内容, warning: [`提示词目录不存在：${目录}（无法加载提示词）`], 已读 }
  }
  // 先读实际存在的文件
  try {
    const 文件们 = readdirSync(目录).filter(f => extname(f) === '.md')
    for (const f of 文件们) {
      try {
        const p = join(目录, f)
        const s = statSync(p)
        if (!s.isFile()) continue
        内容[basename(f)] = readFileSync(p, 'utf8')
        已读.push(f)
      } catch (e) {
        warning.push(`【${f}】读取失败：${e.message}`)  // 单个文件坏不崩
      }
    }
  } catch (e) {
    warning.push(`读取提示词目录失败：${e.message}`)
    return { 内容, warning, 已读 }
  }
  // 缺失必读 → 友好警告
  for (const 必 of 必读清单) {
    if (!已读.includes(必)) warning.push(`提示词《${必}》未找到（缺失），该模块的注入会跳过。可新建同名 .md 恢复。`)
  }
  return { 内容, warning, 已读 }
}

/**
 * 提取 md 的一级标题（# xxx）作为文件名友好名，供面板提示词只读页渲染用。
 * 失败返回原文件名。
 */
export function md标题(文件名, 文本) {
  const m = /^#\s+(.+?)[\r\n]/.exec((文本 || '').trim())
  const t = m && m[1].trim()
  return t || 文件名
}