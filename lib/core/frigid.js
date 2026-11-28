// ============================================================================
// lib/core/frigid.js —— 块5b 阴痿机制（核心层，独立模块）
// 纯 core 层，不 import 运行时。规则源：使用者 2026-XX 阴痿方案（数值唯一来源 numbers.js）。
//
// 定位：给「越挖越空虚」补一根身体刹车。阴萎值 0~100 挂在 ore.frigid，
//   - 挖得多（体力掉得多）→ 阴萎累积（体力越低积得越快）
//   - 阴萎 ≥30 欲望被压制（涨速×、事件折损）；≥60 疲软（挖不出水，强挖出血）
//   - 春药无视一切；？？？档无视压制但照样疲软 → 求春药
// 独立性：所有阴萎行为集中在此，其他块只调本模块函数，不散写 if。
// ============================================================================
import { 阴萎 as 阴萎常量, 体力, 伤积, 欲望, 好感 } from './numbers.js'
import { clamp, 过闸 } from './util.js'

/** 阴萎分档（0 正常 / 1 累计压制 / 2 疲软） */
export function 阴萎档(值) {
  const v = Number(值) || 0
  if (v >= 阴萎常量.疲软线) return 2
  if (v >= 阴萎常量.压制.起步阴萎) return 1
  return 0
}

/** 是否疲软（≥疲软线 60） */
export function 疲软(值) { return 阴萎档(值) === 2 }

/** 是否进入欲望压制期（≥30） */
export function 压制中(值) { return 阴萎档(值) >= 1 }

/** 低体加深倍率（与 stamina.体力档系数 同源：复读 numbers.体力.体力档系数，不进 stamina 避免循环依赖） */
function 低体倍率(能量值) {
  const 值 = Number(能量值) ?? 0
  for (const seg of 体力.体力档系数) { if (值 < seg.顶) return seg.倍 }
  return 1
}

/**
 * 掉力结算后的阴萎累积（随体力变动）：
 *   增量 = 本次实际掉力 × 累积系数 × 低体加深倍率
 *   低体加深：体力 <30 → ×2 / <60 → ×1.5 / 其他 ×1（复用体力档系数表）
 *   目的：同一轮挖，体力越虚积得越快 → "越挖越空虚"的加速度。
 * state.ore：{ frigid, energy, hurt }
 * 返回 { 加, frigid }。
 */
export function 阴萎累积(state, { 掉力 = 0, 现在 = Date.now(), 体力前 = null } = {}) {
  const o = state
  if (!(掉力 > 0)) return { 加: 0, frigid: o.frigid || 0 }
  // ⭐ 口径统一（BUG 修复）：低体倍率按【扣力前】的体力判档，
  //   与 stamina.掉力结算 用扣前体力算 体力档系数 同源（同一个物理时刻）。
  //   旧代码用「扣完后的体力」→ 体力 31 挖一下掉到 21，倍率从 1.5 跳成 2，
  //   同一次挖矿前后判出两个不同档，倍率漂移。
  const 判档体力 = 体力前 != null ? Number(体力前) : (Number(o.energy) || 0)
  const 低体倍 = 低体倍率(判档体力)  // <30×2 / <60×1.5 / ≥60×1（与掉力同源表）
  const 加 = 阴萎常量.累积系数 * 掉力 * 低体倍
  o.frigid = clamp((o.frigid || 0) + 加, 0, 阴萎常量.上限)
  return { 加, frigid: o.frigid }
}

/**
 * 阴萎消退（随体力恢复缓慢回落 + 特解）：
 *   自然：每 阴萎.消退.每点毫秒 消 1 点（基于 lastFrigidDecayAt 锚点，只在非挖矿时推）
 *   春药/美梦特解由调用方直接 阴萎特解()。
 * 仿 伤积消退 的锚点首亮口径。
 * state.ore：{ frigid, lastFrigidDecayAt, stage }
 * opts：{ 现在, 在挖 }。返回 { 消, frigid }。
 */
export function 阴萎消退(state, { 现在 = Date.now(), 在挖 = false } = {}) {
  const o = state
  const 当前 = Number(o.frigid) || 0
  if (当前 <= 0) return { 消: 0, frigid: 当前 }
  // ⭐ BUG 修复：挖矿期间锚点【不推进】→ 挖完解禁瞬间，
  //   已过时间 = 整个挖矿时长 → 一次性多消一大截（挖 1 小时解禁瞬间消 6 点）。
  //   正确口径：消退速率是「停挖后每 10 分钟 1 点」→ 挖矿期间锚点跟着推进，
  //   解禁后从「停止挖掘的时刻」起算。
  if (在挖) {
    o.lastFrigidDecayAt = 现在
    return { 消: 0, frigid: 当前 }
  }
  // 锚点首亮：从未 → 钉现在（下一 tick 才开始算，防一次性补消巨量）
  if (!o.lastFrigidDecayAt) {
    o.lastFrigidDecayAt = 现在
    return { 消: 0, frigid: 当前 }
  }
  const 已过 = 现在 - o.lastFrigidDecayAt
  if (已过 <= 0) return { 消: 0, frigid: 当前 }
  const 消 = Math.floor(已过 / 阴萎常量.消退.每点毫秒)
  if (消 < 1) return { 消: 0, frigid: 当前 }
  o.frigid = clamp(当前 - 消, 0, 阴萎常量.上限)
  // 余数不丢：推进到"真正用掉的时刻"
  o.lastFrigidDecayAt = o.lastFrigidDecayAt + 消 * 阴萎常量.消退.每点毫秒
  // ⭐ 归零时清锚点（下次再攒重新首亮，避免残留旧锚点秒消）
  if (o.frigid <= 0) o.lastFrigidDecayAt = 0
  return { 消, frigid: o.frigid }
}

/** 阴萎特解（吃药💊 / 美梦睡醒 直接减）：返回 { 解: 本次实际解掉, frigid } */
export function 阴萎特解(state, { 解 = 0, 现在 = Date.now() } = {}) {
  const o = state
  if (!(解 > 0)) return { 解: 0, frigid: o.frigid || 0 }
  const 前 = Number(o.frigid) || 0
  o.frigid = clamp(前 - 解, 0, 阴萎常量.上限)
  o.lastFrigidDecayAt = 现在  // 复位消退锚点（特解后重新起算）
  return { 解: 前 - o.frigid, frigid: o.frigid }
}

/**
 * 欲望自然涨速系数（§方案 压制）：
 *   阴萎 <30 → 1；压制期(30~59) → ×0.7；疲软(≥60) → ×0.3。
 * 供 craving.一次自然涨 乘（速率毫秒 / 系数 = 更慢）。
 */
export function 涨速系数(阴萎值) {
  const 档 = 阴萎档(阴萎值)
  if (档 === 2) return 阴萎常量.压制.涨速系数疲软
  if (档 === 1) return 阴萎常量.压制.涨速系数压制
  return 1
}

/**
 * 欲事件折损（聊色/想你 增量 × 折损）：
 *   <30 → 1；压制期 → ×0.8；疲软 → ×0.5。
 * 供 craving.欲事件 外边乘。
 */
export function 事件折损(阴萎值) {
  const 档 = 阴萎档(阴萎值)
  if (档 === 2) return 阴萎常量.压制.事件折损疲软
  if (档 === 1) return 阴萎常量.压制.事件折损压制
  return 1
}

/**
 * 疲软拦截（判定 dig/climax 用）：疲软中 → 过闸(疲软拦截概率0.7) 命中 → 拦截（挖不出水，只口嗨），
 * 未命中 → 放行 → 走 强挖出血（30% 硬挤出）。
 * ？？？档 不豁免（照样疲软）；春药中 完全豁免（无视机制）。
 * opts：{ 疲软中, 春药中, rand }。返回 { 拦截: bool, 原因 }。
 */
export function 疲软拦截({ 疲软中 = false, 春药中 = false, rand = Math.random } = {}) {
  if (!疲软中 || 春药中) return { 拦截: false, 原因: '' }
  // 过闸语义 rand()<p 为过：0.7 = 拦截率（70% 挖不出水），否则 30% 硬挤出
  if (过闸(阴萎常量.疲软拦截概率, rand)) return { 拦截: true, 原因: '疲软' }
  return { 拦截: false, 原因: '硬挤出' }
}

/**
 * 强挖出血：疲软中还硬挖（判定放行/自主偷挖强来）→ 伤积+、掉体、欲回落。
 * state.ore：{ hurt, energy, craving }
 * 返回 { 出血: bool, 伤加, 掉体, 欲落, hurt, energy, craving }。
 */
export function 强挖出血(state, { 现在 = Date.now() } = {}) {
  const o = state
  const 伤加 = 阴萎常量.出血.伤积
  const 掉体 = 阴萎常量.出血.体力
  const 欲落 = 阴萎常量.出血.欲回落
  o.hurt = clamp((o.hurt || 0) + 伤加, 0, 伤积.上限)
  o.energy = clamp((o.energy || 0) - 掉体, 体力.地板, 体力.上限)
  o.craving = clamp((o.craving || 0) + 欲落, 0, 欲望.上限)
  // ⭐ 不清 已结力（BUG 修复）：已结力 是「本档按比例已扣的力」记账，
  //   掉力结算 用 总掉 - 已结力 算新增。清零会让本档【剩余的力被重复全额扣】
  //   （复现：浅挖 25% 已扣 1.25 → 硬挤出清零 → 下一 tick 按 50% 重扣 2.5，多扣一倍）。
  //   本档真正结束（撤档收尾 / 服用药丸 / 换档）时才清，那才是正确时机。
  return { 出血: true, 伤加, 掉体, 欲落, hurt: o.hurt, energy: o.energy, craving: o.craving }
}

/**
 * 求春药闩锁（BUG 修复）：求春药自知余轮被对话消费归 0 后，
 *   引擎每个 tick 都会重新判定 → 又置 3 轮 → 注入装配再消费 → 无限循环注入求药自知。
 * 现在：一旦触发过（求春药已求 = true），疲软未解除前不再重复触发；
 *   阴萎跌回疲软线以下（疲软解除）才解锁，允许下次再求。
 * state.ore：{ frigid, 求春药已求 }
 */
export function 求春药闩锁复位(state) {
  const o = state
  if (!疲软(o.frigid)) {
    o.求春药已求 = false
    return { 解锁: true }
  }
  return { 解锁: false }
}

/** 是否 ？？？档 求春药（？？？ + 疲软 + 高欲 → 哭着求药）：
 *  ⭐ 春药中 完全豁免（药效里她已经被满足，不会求药，同一颗药不能既满足又求）。
 *  return { 求: bool, 原因 }。仿 春药自知余轮 模式的触发判定。 */
export function 求春药判定(state, { 好感值 = 0, 现在 = Date.now() } = {}) {
  const o = state
  if (o.aphrodisiacAt) return { 求: false, 原因: '春药中' }
  const 档 = 阴萎档(o.frigid)
  if (档 !== 2) return { 求: false, 原因: '未疲软' }
  // ？？？档判定读 numbers.好感.上限（数值唯一来源铁律；旧代码写死 100，
  //   使用者以后把好感上限一改，这里就漂）
  // 阉割版：固定依恋档（41–80），不再要求 ？ ？ ？ 档的好感>100；
  if ((Number(好感值) || 0) < 41) return { 求: false, 原因: '非依恋档' }
  if ((o.craving || 0) < 阴萎常量.求春药欲望门槛) return { 求: false, 原因: '欲不够' }
  return { 求: true, 原因: '病娇疲软求药' }
}

export { clamp, 过闸 }
