// ============================================================================
// lib/core/urge.js —— 欲望三态（阉割版 v3）
//
//   底欲（慢变量，天级）     —— 身体的底色，由周期/体力/阴痿/事后惩罚决定
//   当前欲 = craving（快）   —— 向底欲回归；只有刺激与挖矿自激能推高
//   想爽（意图，独立）       —— 决定"要不要现在挖"，与欲高低解耦
//
// 铁律：
//   1) 一切按"距上次锚点的时间差"算，禁止每 tick 直接赋值/累加（3 秒 tick 会爆）
//   2) 当前欲永远不写回底欲（除冲顶结算的惩罚）
//   3) 冲顶结算顺序：落欲 → 底欲惩罚 → 想爽归零并锁 → 情绪（由引擎做）
// ============================================================================
import { 底欲 as 底欲表, 火花 as 火花表, 想爽 as 想爽表, 自激, 事后, 自悔, 欲望, 阴萎, 春药 as 春药表 } from './numbers.js'
import { clamp, 日期键 } from './util.js'

const 天 = 24 * 60 * 60 * 1000

/** 补齐字段（旧档/新建槽都用；缺字段给默认，不做迁移） */
export function 兜底(o, 现在 = Date.now()) {
  if (!o || typeof o !== 'object') return o
  if (!Number.isFinite(o.底欲)) o.底欲 = 底欲表.初值
  o.底欲 = clamp(o.底欲, 底欲表.下限, 底欲表.上限)
  if (!o.last底欲At) o.last底欲At = 现在
  if (!Number.isFinite(o.想爽)) o.想爽 = 想爽表.初值
  o.想爽 = clamp(o.想爽, 0, 100)
  if (!o.last想爽At) o.last想爽At = 现在
  if (!Number.isFinite(o.当日挖次数)) o.当日挖次数 = 0
  if (!o.想爽锁至) o.想爽锁至 = 0
  if (typeof o.本局已自悔 !== 'boolean') o.本局已自悔 = false
  if (!o.自悔At) o.自悔At = 0
  return o
}

/** 底欲目标值（周期基准 + 体力/阴痿修正） */
export function 底欲目标(o, 相位 = '') {
  const 基 = 底欲表.周期基准[相位] ?? 底欲表.初值
  let 目标 = 基
  const 体力 = Number(o.energy) || 0
  if (体力 < 底欲表.体力低线) 目标 += 底欲表.体力低修正
  if (体力 > 底欲表.体力高线) 目标 += 底欲表.体力高修正
  if (o.frigid) 目标 += 底欲表.阴痿每10点 * (Number(o.frigid) / 10)
  return clamp(目标, 底欲表.下限, 底欲表.上限)
}

/**
 * 底欲推进：按真实时间向目标靠 30%/天。
 * 返回 { 底欲, 变了 }
 */
export function 底欲推进(o, { 现在 = Date.now(), 相位 = '' } = {}) {
  兜底(o, 现在)
  const dt = Math.max(0, 现在 - o.last底欲At)
  if (dt <= 0) return { 底欲: o.底欲, 变了: false }
  o.last底欲At = 现在
  const 目标 = 底欲目标(o, 相位)
  const k = Math.min(1, (dt / 天) * 底欲表.靠拢率每天)
  const 旧 = o.底欲
  o.底欲 = clamp(o.底欲 + (目标 - o.底欲) * k, 底欲表.下限, 底欲表.上限)
  return { 底欲: o.底欲, 变了: Math.abs(o.底欲 - 旧) > 1e-4 }
}

/** 当前欲向底欲回归（半衰期 50 分钟）；春药期间跳过（药力自己顶） */
export function 火花回归(o, { 现在 = Date.now(), 春药 = false } = {}) {
  兜底(o, 现在)
  if (春药 || o.aphrodisiacAt) return { craving: o.craving, 变了: false }
  const 锚 = o.lastCravingAt || 现在
  const dt = Math.max(0, 现在 - 锚)
  if (dt <= 0) return { craving: o.craving, 变了: false }
  const k = 1 - Math.pow(0.5, dt / 火花表.半衰期毫秒)
  const 旧 = o.craving
  o.craving = clamp(o.craving + (o.底欲 - o.craving) * k, 0, 欲望.上限)
  o.lastCravingAt = 现在   // ⭐ 锚点必须前移，否则每 tick 都按"从上次撩算起"重复衰减 → 掉得飞快
  return { craving: o.craving, 变了: Math.abs(o.craving - 旧) > 1e-4 }
}

/** 施加一次刺激（聊色/画面/意淫/当面/想你/被夸/冷落） */
export function 加火花(o, 类型, { 倍率 = 1, 春药 = false, 现在 = Date.now() } = {}) {
  const 表 = 火花表.事件
  let v = 表[类型]
  if (v == null) return false
  if (倍率 !== 1) v *= 倍率
  const 春药中 = 春药 || (Number(o.aphrodisiacAt) > 0 && 现在 - Number(o.aphrodisiacAt) < 春药表.持续毫秒)
  if (!春药中 && o.frigid >= 60 && v > 0) v *= 0.5   // 疲软期撩不太起来（春药可越过）
  o.craving = clamp((Number(o.craving) || 0) + v, 0, 欲望.上限)
  // ⭐ 2026-11-28 扫 bug：事件必须把回归锚点推到「现在」，
  //   否则下一 tick 会按"从上次锚点到现在"的老 dt 直接把刚加的欲望衰减掉。
  o.lastCravingAt = 现在
  return true
}

/** 想爽推进：自然消退 + 底欲加成；不在挖、且锁定期内直接 0 */
/** 有效想爽 = 瞬时（事件/发痒）+ 积压（几天没挖，慢积累） */
export function 有效想爽(o) {
  return Math.min(100, (Number(o.想爽) || 0) + (Number(o.想爽积压) || 0))
}

export function 想爽推进(o, { 现在 = Date.now(), 在挖 = false } = {}) {
  兜底(o, 现在)
  if (o.想爽锁至 && 现在 < o.想爽锁至) { o.想爽 = 0; o.last想爽At = 现在; return { 想爽: 0, 变了: false } }
  const dt = Math.max(0, 现在 - o.last想爽At)
  const 旧 = o.想爽
  if (dt > 0) {
    o.last想爽At = 现在
    const k = 1 - Math.pow(0.5, dt / 想爽表.半衰期毫秒)
    // 积压：几天没挖 → 想爽慢慢攒（每天 +20，封顶 60），冲顶后清零
    o.想爽积压 = clamp((Number(o.想爽积压) || 0) + dt / 86400000 * 想爽表.未挖每天, 0, 想爽表.未挖上限)
    o.想爽 = clamp(o.想爽 * (1 - k), 0, 100)
    // 底欲高的时候慢慢"发痒"：每分钟 +0.08，封在 +15
    if (!在挖 && o.底欲 >= 想爽表.底欲加成线) {
      o.想爽 = clamp(o.想爽 + Math.min(dt / 60000, 60) * 0.08, 0, 100)
    }
  }
  return { 想爽: o.想爽, 变了: Math.abs(o.想爽 - 旧) > 1e-4 }
}

/** 施加一次想爽来源（无聊/夜里/被夸/点单） */
export function 加想爽(o, 类型, { 现在 = Date.now() } = {}) {
  const v = 想爽表.事件[类型]
  if (v == null) return false
  o.想爽 = clamp((Number(o.想爽) || 0) + v, 0, 100)
  if (o.想爽 > 0) o.想爽锁至 = 0
  // ⭐ 同理：想爽事件也要把消退锚点推到现在，否则下一 tick 按老 dt 把它消掉。
  o.last想爽At = 现在
  return true
}

/** 挖矿每格自激：动作本身把欲望推上去 */
export function 挖矿自激(o, stage, { 现在 = Date.now() } = {}) {
  const v = 自激[stage]
  if (!v) return false
  o.craving = clamp((Number(o.craving) || 0) + v, 0, 欲望.上限)
  o.lastCravingAt = 现在
  return true
}

/** 当天挖矿次数（按日期键归零） */
export function 当日次数加一(o, 现在 = Date.now()) {
  const 键 = 日期键(现在)
  if (o.挖日键 !== 键) { o.挖日键 = 键; o.当日挖次数 = 0 }
  o.当日挖次数 = (Number(o.当日挖次数) || 0) + 1
  return o.当日挖次数
}

/**
 * 冲顶结算（在 冲顶收尾 里调用，替代原来的"落 5"）。
 * 顺序：落欲 → 当天次数 → 底欲惩罚/阴痿 → 想爽归零并锁
 * 返回 { 落, 次数, 惩罚 }
 */
export function 冲顶结算(o, { 现在 = Date.now(), 阴萎开 = true } = {}) {
  兜底(o, 现在)
  const 次数 = 当日次数加一(o, 现在)
  const 底 = o.底欲
  o.craving = clamp(Math.max(底 - 事后.底欲上方, o.craving - 事后.欲落), 0, 欲望.上限)
  const 额外 = 次数 >= 2 ? (事后.连挖惩罚[Math.min(次数, 事后.连挖惩罚.length - 1)] || 0) : 0
  const 惩罚 = 事后.底欲惩罚 + 额外
  o.底欲 = clamp(o.底欲 - 惩罚, 底欲表.下限, 底欲表.上限)
  if (阴萎开 && 次数 >= 4) o.frigid = clamp((Number(o.frigid) || 0) + 事后.连挖阴痿, 0, 阴萎.上限)
  o.想爽 = 0
  o.想爽积压 = 0
  const 锁毫秒 = 次数 >= 3 ? 想爽表.不应期三次后毫秒 : 想爽表.不应期毫秒
  o.想爽锁至 = 现在 + 锁毫秒
  o.本局已自悔 = false
  o.停类型 = '冲顶'
  return { 落: o.craving, 次数, 惩罚 }
}

/**
 * 中途良心发现判定（每格调用一次；一次挖矿最多触发一次）
 * 返回 true = 这一格停手了
 */
export function 中途自悔(o, { 现在 = Date.now(), rand = Math.random } = {}) {
  if (o.本局已自悔) return false
  const 次数 = Number(o.当日挖次数) || 0
  let p = 自悔.概率健康
  if (次数 >= 3) p = 自悔.概率当天三次起
  else if (次数 === 2) p = 自悔.概率当天二次
  else if ((Number(o.energy) || 0) < 底欲表.体力低线) p = 自悔.概率虚
  if (rand() >= p) return false
  o.craving = clamp((Number(o.craving) || 0) - 自悔.欲减, 0, 欲望.上限)
  o.想爽 = clamp((Number(o.想爽) || 0) - 自悔.想爽减, 0, 100)
  o.本局已自悔 = true
  o.反悔掷过 = false
  o.自悔At = 现在
  o.停类型 = '自悔'
  return true
}

/** 自悔后 10 分钟内 30% 反悔继续：返回 true = 又开始了 */
export function 反悔判定(o, { 现在 = Date.now(), rand = Math.random } = {}) {
  if (!o.自悔At) return false
  if (现在 - o.自悔At > 自悔.反悔窗口毫秒) return false
  if ((Number(o.想爽) || 0) < 30) return false
  if (rand() >= 自悔.反悔概率) return false
  o.自悔At = 0
  o.本局已自悔 = true
  o.反悔掷过 = false       // 同一局不再触发第二次自悔
  return true
}

/** 是否在"有点虚/很虚"区间（挖矿路径用） */
export function 体力档(o) {
  const e = Number(o && o.energy) || 0
  if (e < 15) return '很虚'
  if (e < 40) return '有点虚'
  return '健康'
}













