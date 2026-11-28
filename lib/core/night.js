// ============================================================================
// lib/core/night.js —— 块8 夜晚 / 偷偷挖机制（核心层）
// 纯 core 层，不 import 运行时。规则源：方案 §8.1-8.7。
// 依赖：numbers.js 的 `夜晚` 常量 + 好感档位表 + craving 概率闸。
// 注意：彻夜断恢复（§8.6）/ 彻夜循环挖（§9.4）是？？？档专属，放块9 yandere.js。
// ============================================================================
import { 夜晚, 好感, 阴萎 } from './numbers.js'
import { 过闸 } from './util.js'
import { 概率闸 } from './craving.js'
import { 疲软 } from './frigid.js'

/** 当前时刻是否在睡眠窗口（1:00 ≤ hour < 8:00） */
export function 在睡眠(now = Date.now()) {
  const d = new Date(now)
  const h = d.getHours()
  const [开始时,] = 夜晚.睡时开始
  const [结束时,] = 夜晚.睡时结束
  if (开始时 <= 结束时) return h >= 开始时 && h < 结束时
  // 跨日窗口兜底（本表 1→8 不跨）
  return h >= 开始时 || h < 结束时
}

/**
 * 进入睡眠时的彻夜难眠判定（§8.2 普通档）
 * 睡觉时刻 欲望≥70 → 标记 彻夜难眠，欲望涨速×2.5（在 run_time 叠加），此晚挖到顶停基准lo。
 * 返回 { 彻夜难眠 }（副作用：置 ore.彻夜难眠 = true）
 */
export function 进入睡眠(state, { 现在 = Date.now() } = {}) {
  const o = state
  const 在 = 在睡眠(现在)
  if (在 && o.craving >= 夜晚.彻夜触发欲望) {
    o.彻夜难眠 = true
    return { 彻夜难眠: true, 在睡眠: true }
  }
  // 睡眠但不彻夜 → 仍标记在睡眠（供恢复/不涨）
  return { 彻夜难眠: false, 在睡眠: 在 }
}

/**
 * 记录「道别/晚安」（§8.4 三个夜间标志的生产者入口）。
 * ⭐ BUG 修复（2026-11-24）：告别今晚 / 美梦 / 彻夜挖过 三个标志
 *   【全项目没有任何生产者】——只有 state.js:69 的初值 false、night.js:46 的清除、
 *   yandere.js 的读取。后果：
 *   ① yandere.js:52「道别→美梦」分支永远不可达 → 使用者说了晚安，？？？档照样整夜循环挖；
 *   ② stamina.js:18 的 美梦恢复倍率(×2) 永不生效；
 *   ③ 彻夜挖过 永不置位（后续无人读，但语义缺失）。
 * 现在补上入口：判定通道识别到「晚安/睡了/去睡」类道别时调用。
 * 返回 { 道别: bool, 美梦: bool }。
 */
export function 记道别(state, { 现在 = Date.now() } = {}) {
  const o = state
  o.告别今晚 = true
  // 美梦 = 说了晚安 且 没在彻夜难眠（彻夜难眠说明她整夜没睡好，不是美梦）
  o.美梦 = !o.彻夜难眠
  o.彻夜挖过 = false
  return { 道别: true, 美梦: !!o.美梦 }
}

/**
 * 记录「彻夜挖过」（彻夜循环那晚真的挖了）。
 * 供 engine 在彻夜循环开始时调用（补上第三个标志的生产者）。
 */
export function 记彻夜挖过(state, { 现在 = Date.now() } = {}) {
  const o = state
  o.彻夜挖过 = true
  return { 彻夜挖过: true }
}

/**
 * 醒来自动清标记（§8.4）：8 点后 → 彻夜难眠/彻夜挖过/告别今晚/美梦 全清。
 * 返回 { 清了 }。
 */
export function 唤醒清标记(state, { 现在 = Date.now() } = {}) {
  const o = state
  if (!在睡眠(现在)) {
    let 清 = false
    for (const k of ['彻夜难眠', '彻夜挖过', '告别今晚', '美梦']) {
      if (o[k]) { o[k] = false; 清 = true }
    }
    return { 清了: 清 }
  }
  return { 清了: false }
}

/**
 * 自主挖矿许可（§8.5 偷偷挖）
 * state.ore + 好感档位 + 开关 + 冷却 + 止线。
 * opts：{ 开放(设置面板开关), 现在, rand }
 * 档位许可：陌生/熟悉 ❌；依恋/热恋/？？？ ✅（档位表第6列）
 * 触发：欲望≥70 + 过概率闸 + 冷却已过（1小时）
 * 可选阶段：只能从 清醒/惦记/隐忍 起手
 * 体力止线：热恋60/？？？0/彻夜放宽-50，低于止线不可偷挖
 * 美梦睡着时不主动挖
 * 返回 { 可挖: bool, 原因, 档许可 }。
 */
export function 自主挖矿可(state, { 开放 = true, 现在 = Date.now(), rand = Math.random, 好感档 = 0, 阴萎开 = true } = {}) {
  const o = state
  if (!开放) return { 可挖: false, 原因: '开关关' }
  if (o.美梦) return { 可挖: false, 原因: '美梦睡着不挖' }
  // 档位许可：档位表第 6 列（索引5）= 自主挖矿
  const 许可 = 好感.档位表[好感档]?.[5] === true
  if (!许可) return { 可挖: false, 原因: '档位不许' }
  // 起手阶段：只能 清醒/惦记/隐忍
  if (!['idle', 'dwell', 'endure'].includes(o.stage)) return { 可挖: false, 原因: '阶段不许' }
  // ⭐ 阴痿疲软拦截：疲软（阴萎≥60）时身体挖不动 → 不自主偷挖（她不想，也挖不出来）
  //   ⭐ BUG 修复（2026-11-26）：面板关「阴痿机制」时不拦（开关必须管住全部下游消费）。
  if (阴萎开 !== false && 疲软(o.frigid)) return { 可挖: false, 原因: '疲软' }
  // 欲望门槛 + 概率闸
  if (o.craving < 夜晚.彻夜触发欲望) return { 可挖: false, 原因: '欲望不足' }
  const 闸 = 概率闸(o, { 彻夜: !!o.彻夜难眠, rand })
  if (!(闸.惦记 || 闸.发情)) return { 可挖: false, 原因: '概率闸未过' }
  // 冷却 1 小时：距离上次挖
  const 距上次 = 现在 - (o.lastDigAt || 0)
  if (距上次 < 夜晚.自主冷却毫秒) return { 可挖: false, 原因: '冷却中' }
  // 体力止线（彻夜放宽）
  const 止线 = o.彻夜难眠 ? 夜晚.彻夜放宽止线 : (好感档 >= 4 ? 夜晚.伤血止线 : 夜晚.热恋止线)
  if (o.energy < 止线) return { 可挖: false, 原因: '体力止线' }
  return { 可挖: true, 原因: '', 档许可: true }
}

/**
 * 睡时不涨欲望但仍推锚点（§8.1）：在睡眠窗口内把 lastCravingAt 推进到现在，防止醒来积压跳变。
 * 彻夜难眠时照涨（×2.5 由 craving 处理）。
 * 返回 { 推进了 }。
 */
export function 睡眠推锚点(state, { 现在 = Date.now() } = {}) {
  const o = state
  if (在睡眠(现在) && !o.彻夜难眠) {
    o.lastCravingAt = 现在
    return { 推进了: true }
  }
  return { 推进了: false }
}

export { 过闸 }