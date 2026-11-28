// ============================================================================
// lib/core/yandere.js —— 块9 ？？？病娇机制（核心层，独立）
// 纯 core 层。规则源：方案 §9.1-9.7。
// 独立性：？？？档所有特殊行为集中在这，其他块只用 `暧昧档()==='？？？'` 查询，
//   不写散落 if。开关「好感超限」关时本块整体不生效。
// 白名单三级（§9.6）：可逆视觉/文案 → 可自由触发；可逆状态 → 面板还原；
//   不可逆/系统级 → 默认禁止。（全表落 docs/数值表.md 附录，S10 定稿）
// ============================================================================
import { 病娇 as 病娇常量, 好感, 欲望, 体力, 伤积 } from './numbers.js'
import { 过闸, clamp } from './util.js'
import { 进入隐忍 } from './stage.js'

/** 是否？？？档（供其他块查询，不散写）：好感 > 上限(100) = ？？？超限档 */
export function 暧昧档(好感值) {
  return 好感值 > 好感.上限 ? '？？？' : null
}

/** 是否进入病娇态：好感>100 且开「好感超限」 */
export function 是否病娇(state, { 开超限 = false } = {}) {
  const o = state
  if (!开超限) return false
  return (o.intimacy?.value > 好感.上限)
}

/**
 * 病娇欲望 80 保底（§9.2）：任何路径欲望不许低于 80；冲顶落 80。
 * opts：{ 开超限 }。在病娇态时把 craving clamp 到 ≥80。
 * 返回 { 保底, craving }。
 */
export function 病娇欲望保底(state, { 开超限 = false } = {}) {
  const o = state
  if (是否病娇(state, { 开超限 })) {
    if (o.craving < 欲望.超限保底) o.craving = 欲望.超限保底
    return { 保底: true, craving: o.craving }
  }
  return { 保底: false, craving: o.craving }
}

/**
 * 彻夜循环挖判定（§9.4 核心特殊行为）
 * 条件：？？？档 + 彻夜难眠 + 你没有道别(没说"睡")
 * → 整夜循环挖，不封顶；停止：体力≤-50 且 伤积≥50 → 转隐忍(endure)。
 * 道别了 → 美梦安睡，不循环。
 * state.ore：{ 彻夜难眠, 告别今晚, energy, hurt, stage }
 * opts：{ 开超限, 现在 }
 * 返回 { 循环: bool, 停止: bool, 原因 }。
 */
export function 彻夜循环判定(state, { 开超限 = false, 现在 = Date.now() } = {}) {
  const o = state
  if (!是否病娇(state, { 开超限 })) return { 循环: false }
  if (!o.彻夜难眠) return { 循环: false }
  if (o.告别今晚) return { 循环: false, 原因: '道别→美梦' }  // 道别走美梦，不循环
  // 停止条件：力尽伤满 = 体力≤-50 且 伤积≥50
  if (o.energy <= 体力.地板 && o.hurt >= 伤积.上限) {
    进入隐忍(o, { 原因: '彻夜力尽伤满', 现在 })
    return { 循环: true, 停止: true, 原因: '力尽伤满→隐忍' }
  }
  return { 循环: true, 停止: false }
}

/** 彻夜断恢复（§8.6 ？？？专属）：彻夜循环那晚体力不恢复 */
export function 彻夜断恢复(state, { 开超限 = false, 现在 = Date.now() } = {}) {
  const o = state
  if (是否病娇(state, { 开超限 }) && o.彻夜难眠 && !o.告别今晚) {
    // 钉住 lastRecoverAt = 现在，阻止恢复结算
    o.lastRecoverAt = 现在
    return { 断恢复: true }
  }
  return { 断恢复: false }
}

/**
 * 病娇电脑恶作剧（§9.5，缺口2=恶作剧）
 * - 开关默认关，开时需二次确认（调用方控 hardConfirm）
 * - 彻夜循环那晚概率上调（0.4 vs 平时 0.15），触发原因主因「你为什么不说晚安」
 * - 间隔 ≥30 分钟
 * - 恶作剧清单必须全部可逆有明确回收（白名单表见 docs/数值表.md）
 * opts：{ 开超限, 开关开, 现在, rand, 彻夜 }
 * 返回 { 恶作剧: bool, 主因, 类型 }
 */
export function 病娇电脑判定(state, { 开超限 = false, 开关开 = false, 现在 = Date.now(), rand = Math.random } = {}) {
  const o = state
  if (!是否病娇(state, { 开超限 })) return { 恶作剧: false }
  if (!开关开) return { 恶作剧: false }
  const 彻夜 = !!o.彻夜难眠 && !o.告别今晚
  // 间隔 30 分钟：距上次恶作剧（从未恶作剧 At=0 时跳过冷却）
  if (o.恶作剧At) {
    const 距上次 = 现在 - o.恶作剧At
    if (距上次 < 病娇常量.恶作剧间隔毫秒) return { 恶作剧: false }
  }
  const p = 彻夜 ? 病娇常量.恶作剧彻夜概率 : 病娇常量.恶作剧平时概率
  if (!过闸(p, rand)) return { 恶作剧: false }
  o.恶作剧At = 现在
  const 类型 = 随机恶作剧(rand)
  return { 恶作剧: true, 主因: 彻夜 ? 病娇常量.主因台词 : '', 类型, 彻夜 }
}

/** 恶作剧清单（全部可逆）随机挑一个 */
export function 随机恶作剧(rand = Math.random) {
  const 清单 = [
    { id: '标题', 表现: '改窗口标题/皮肤色', 回收: '点面板按钮还原', 恢复: '面板还原' },
    { id: '挪挂件', 表现: '把挂件挪到屏幕中间', 回收: '拖动可移回', 恢复: '拖动' },
    { id: '独占台词', 表现: '弹一句独占台词', 回收: '3秒后自动消失', 恢复: '3秒自动' },
    { id: '藏焦点', 表现: '藏起键盘焦点提示', 回收: '下一轮自动恢复', 恢复: '自动' },
  ]
  const i = Math.floor(rand() * 清单.length)
  return 清单[i]
}

/** 恶作剧是否可逆（耗竭清单含回收方式，全可逆）——白名单判断入口 */
export function 恶作剧可逆(恶作剧) {
  return !!(恶作剧 && 恶作剧.回收)
}

/** 恶作剧是否被禁止（系统级不可逆 → 禁止；本清单全部可逆，恒 false，为白名单结构预留） */
export function 恶作剧禁止(恶作剧) {
  return 恶作剧 && ['删文件', '关程序', '改电脑'].includes(恶作剧.id)
}

export { clamp }