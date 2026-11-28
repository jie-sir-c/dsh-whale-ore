// ============================================================================
// lib/core/stage.js —— 块6 状态机（9 阶段）核心
// 纯 core 层。规则源：方案 §6.1 / 6.2.1。
// 职责：
//   - 9 阶段定义与合法转移表
//   - 集中式「进入隐忍」入口（4 来源表，防散写 if）
//   - 转阶段只由读秒到点/判定决定（combo 与转阶段解耦）
// ============================================================================
import { 挖矿, 欲望, 体力, 伤积 } from './numbers.js'

/** 9 阶段全集（id 稳定，文案在 texts/*.md 层） */
export const 阶段 = {
  idle: '清醒', dwell: '惦记', endure: '隐忍', shallow: '浅挖',
  stop: '刹停', sink: '沉溺', climax: '高峰', afterglow: '贤者', relapse: '重返',
}

/** 合法直接转移表（key: 现态, val: 允许转向的集合；缺省转 idle） */
export const 转移 = {
  idle:     ['idle', 'dwell', 'endure', 'shallow', 'stop'],
  dwell:    ['idle', 'endure', 'shallow', 'stop', 'dwell'],
  endure:   ['idle', 'shallow', 'sink', 'stop', 'afterglow', 'relapse'],
  shallow:  ['stop', 'sink', 'climax', 'afterglow', 'dwell', 'idle'],
  stop:     ['idle', 'dwell', 'shallow'],
  sink:     ['climax', 'afterglow', 'stop', 'shallow', 'dwell', 'idle'],
  climax:   ['afterglow', 'sink'],
  afterglow:['idle', 'relapse', 'dwell', 'shallow'],
  relapse:  ['shallow', 'sink', 'afterglow', 'idle'],
}

/** 是否在"真正在挖矿"档（§6.6：只有这三种才判自然回落） */
export function 在挖档(stage) {
  return 挖矿.在挖档.includes(stage)
}

/** 读秒核对：浅挖 60s/4格、沉溺 120s/8格，每格 15s */
export function 档时长(档) {
  if (档 === 'sink' || 档 === '沉溺') return 挖矿.沉溺
  if (档 === 'shallow' || 档 === '浅挖') return 挖矿.浅挖
  if (档 === 'climax' || 档 === '高潮') return { 总毫秒: 挖矿.冲顶冲刺毫秒, 格数: 1 }
  return null
}

/**
 * 隐忍入口表（§6.2.1）—— 唯一入口，不许散写 if
 * state.ore + 判定结果 → 返回是否进入隐忍
 * 来源：
 *   1 正常抗拒：hold 且 欲望≥75
 *   2 力尽伤满：？？？档 彻夜循环 体力≤-50 且 伤积≥50
 *   3 陌生喂药：陌生档喂春药 概率0.75（由 craving.春药转阶段 处理，这里不重复）
 * 红线：熟悉/依恋/热恋/？？？喂药不隐忍，直接发情挖（§4.5 已在 craving 保证）
 */
export function 隐忍判定(state, { 判定 = 'none', 欲望v = null, 超限档 = false, 现有体力 = null, 现有伤 = null } = {}) {
  const o = state
  const 欲 = 欲望v ?? o.craving
  const 体 = 现有体力 ?? o.energy
  const 伤v = 现有伤 ?? o.hurt
  const lo = o.stage // 当前态
  if (lo === 'endure') return { 隐忍: true, 原因: '已隐忍' }
  // 来源1：hold 且 欲望≥75
  if (判定 === 'hold' && 欲 >= 欲望.隐忍欲望门槛) return { 隐忍: true, 原因: '正常抗拒' }
  // 来源2：？？？档 力尽伤满（彻夜循环）
  if (超限档 && 体 <= 体力.地板 && 伤v >= 伤积.上限) return { 隐忍: true, 原因: '力尽伤满' }
  return { 隐忍: false, 原因: '' }
}

/**
 * 进入隐忍（集中赋值）：endure + 写挣扎值（来源4低欲望退出会清零）
 */
export function 进入隐忍(state, { 原因 = '', 挣扎 = 0, 现在 = Date.now() } = {}) {
  const o = state
  记录转移(o, 'endure', { 现在 })
  o.struggle = 挣扎 || o.struggle || 0
  o.隐忍原因 = 原因
  return o
}

/**
 * 隐忍退出（来源4）：隐忍中 欲望<20 且判定 none → 有余韵→贤者，否则→清醒
 * 成功退出返回 true。
 */
export function 隐忍尝试退出(state, { 判定 = 'none', 欲望v = null, 现在 = Date.now() } = {}) {
  const o = state
  if (o.stage !== 'endure') return false
  const 欲 = 欲望v ?? o.craving
  if (判定 === 'none' && 欲 < 欲望.隐忍退出欲望) {
    // 余韵：若刚冲顶过（最近有 climax）→ 贤者；否则清醒
    const 余韵 = (现在 - (o.lastClimaxAt || 0)) < 挖矿.贤者默认毫秒
    记录转移(o, 余韵 ? 'afterglow' : 'idle', { 现在 })
    o.struggle = 0
    return true
  }
  return false
}

/** 纯配置：给定目标档，是否允许从现态转移（供调用方判断是否非法转）
 *  ⭐ 修复（2026-11-26）：原来「导出但生产零调用」= 死代码，转移表实际上没人校验。
 *    现在由 读秒推进/引擎 的转阶段处经 记录转移() 调用（非法转移只记 diag，不硬拦，
 *    避免历史存档里的旧阶段把新代码卡死）。 */
export function 允许转移(现态, 目标) {
  const 集 = 转移[现态] || ['idle']
  if (集.includes(目标)) return true
  // 宽松：always 可回 idle
  if (目标 === 'idle') return true
  return false
}

/** 转阶段统一出口：做转移表校验（非法只在错误表里记一笔，不阻止转移）。
 *  @param {object} o - ore 状态
 *  @param {string} 目标 - 目标阶段 id
 *  @param {{现在?: number, 错误?: function}} [opts]
 */
export function 记录转移(o, 目标, opts = {}) {
  const 前 = o && o.stage
  if (o) {
    o.stage = 目标
    o.stageSince = opts.现在 ?? Date.now()
  }
  if (前 && 前 !== 目标 && !允许转移(前, 目标) && typeof opts.错误 === 'function') {
    try { opts.错误(`非法转移 ${前} → ${目标}（转移表未许可，已放行）`) } catch {}
  }
  return o
}