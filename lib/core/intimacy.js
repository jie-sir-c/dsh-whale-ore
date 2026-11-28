// ============================================================================
// lib/core/intimacy.js —— 块3 好感机制（纯 core 层）
// 多角色独立：每个槽位自己的 intimacy{value/floor/tierRound/catchEvidenceAt...}
// 规则源：方案 §3.1-3.5。
//   - 初值 0（陌生）
//   - 档位地板锁：正常涨跌最低只到当前档 lo，掉不回上一档；
//     手动热改不受限（热改后地板同步到新档 lo）
//   - 陌生档（≤20）聊色/引导挖/喂春药 → 反扣（负值）
//   - 60 以上需特定互动才继续涨
//   - 抓证据：自主挖后 24h 内被提起 + 她承认 +0.2~0.4；嘴硬 +0.1
// ============================================================================
import { 好感 as 好 } from './numbers.js'
import { 同一天 } from './util.js'

/** 档位索引：0陌生 1熟悉 2依恋 3热恋 4？？？
 *  档位表 [名称, 下限lo, 上限hi, ...] —— 用上限 hi 判"属于哪档" */
export function 档位(v) {
  const 表 = 好.档位表
  for (let i = 0; i < 表.length; i++) { if (v <= 表[i][2]) return i }
  return 表.length - 1
}
export function 档位名(v) {
  return 好.档位表[档位(v)][0]
}
// 档位下限 = 该档区间下界 [1] 列
export function 档lo(v) { return 好.档位表[档位(v)][1] }

/** 上限：开超限 → 120，否则 100 */
export function 好感上限(放宽 = false) { return 放宽 ? 好.超限上限 : 好.上限 }

/**
 * 好感增量，被加进 intimacy.value。
 * - ✅ 常规互动 +0.1~+0.4（delta 由判定通道给）
 * - ✅ 抓证据：24h 窗口内 +0.2~0.4；嘴硬 +0.1
 * - ✅ 陌生（≤20）聊色/引导挖/喂药 → 反扣（delta 传负）
 * - ✅ 高档门槛：value≥60 且非特定互动 → 不加（返回 0）
 * opts: { 特定互动 } true 表示本次是「特定互动」（聊暧昧/引导挖/抓证据）可破门槛
 */
export function 可增量(value, curDeltaboundary, opts = {}) {
  // 60 以上需特定互动：opts.特定互动 为 true 才允许正增量
  if (value >= 好.高档门槛 && !opts.特定互动 && (curDeltaboundary > 0)) return 0
  return curDeltaboundary // 原封放行（可能为负）
}

/** 增量后夹取在档位允许范围内（受地板锁 + 上限约束）。不单独用——统一走好感事件。 */

/**
 * 好感总线：执行一次"事件"。
 * state：{ value, floor, catchEvidenceAt, hardPush, shutAt }
 * e：{ 类别, 特定互动, 抓证据, 承认,  现在, 越 window }
 * 返回 { value, floor, changed, delta }
 */
export function 好感事件(state, e, opts = {}) {
  const 现在 = e.现在 || Date.now()
  let { value, floor } = state
  const 档前 = 档位(value)
  let delta = 0
  const 类别 = e.类别 || '常规'

  if (类别 === '抓证据') {
    // 抓证据：承认 → +0.2~0.4；嘴硬 → +0.1
    const 在窗口 = (现在 - (state.catchEvidenceAt || 0)) < 好.抓证据窗口毫秒
    if (e.承认 === true || (e.承认 === undefined && opts.默认承认)) {
      if (在窗口 || opts.无视窗口) {
        // ⭐ P2#7 falsy-0 不吞：e.指定 为 0 也算指定；随机传入 rand 可测
        //   兼容字段：engine 传 e.rand（数据事件），也认 opts.rand（调用方顶层注入）
        const r = (e.rand ?? opts.rand ?? Math.random)() 
        delta = e.指定 != null ? e.指定 : 好.抓证据涨下限 + r * (好.抓证据涨上限 - 好.抓证据涨下限)
      }
    } else {
      delta = 好.嘴硬不承认涨 // 不承认也 +0.1（弱小可防反扣）
    }
  } else if (类别 === '陌生反扣') {
    // 陌生（≤20）聊色/引导挖/喂药
    const 档 = 档位(value)
    // ⭐ 冗余条件清理（2026-11-26）：原来还写 `&& value <= 20` —— 但 档===0 本身就等价于
    //   「value ≤ 档位表[0][2]」，第二个条件是恒真的副本（写死 20）。
    //   一旦使用者把档位表陌生档上限从 20 改大，写死的 20 就会让新档区间的反扣失效 → 真 bug。
    //   删掉副本，只靠 档 === 0（唯一来源 numbers.档位表）。
    if (档 === 0) delta = e.扣 || -0.5 // 反扣（负）
    else delta = 0
  } else {
    // 常规/特定互动
    delta = e.delta != null ? e.delta : 0
    delta = 可增量(value, delta, { 特定互动: e.特定互动 || 类别 === '特定' })
  }

  // 累计
  let nv = value + delta
  // 地板锁：正常路径（非热改）最低只到当前档 lo
  const lo = Math.max(state.floor || 0, 0)
  const cap = opts.放宽上限 ? 好.超限上限 : 好.上限
  nv = Math.min(cap, Math.max(lo, nv))
  floor = state.floor // 地板在升级时同步，下面处理

  const 档后 = 档位(nv)
  // 升档 → 地板同步到新区间下界（热改也同步）；并保证 value 至少到新档 lo
  if (档后 !== 档前 || opts.热改) {
    floor = 好.档位表[档后][1]
    if (nv < floor) nv = floor
  }

  const changed = nv !== value || floor !== state.floor
  state.value = nv
  state.floor = floor
  return { value: nv, floor, changed, delta: nv - value }
}

/** 更新 catchEvidenceAt（自主挖后标记证据窗口） */
export function 记抓证据窗口(state, 现在 = Date.now()) {
  const s = state
  s.catchEvidenceAt = 现在
  return s
}

/**
 * 陌生硬撩累计：60 分钟内 +1 次；满阈值 → 返回 true（触发激烈提示词）。
 * - hardPush 硬撩计数；hardAt 最后一次累加时刻（窗口计时基准）。
 * - 触发后清 hardPush，记 shutAt（同晚 ≤1 次注入判断用）。
 * 规则（§3.4B）：好感 ≤20 且 60 分钟内硬撩累计 ≥3 → 触发。
 */
export function 陌生硬撩(state, { 现在 = Date.now() } = {}) {
  const 窗口 = 好.陌生硬撩窗口毫秒
  // ⭐ 修复（2026-11-26）：把「在注入冷却」与「同晚 ≤ 陌生夜注入上限 次」真正接上——
  //   旧代码这两个约束只写在 numbers 里（陌生夜注入上限）和导出函数里（在注入冷却），
  //   生产路径一次都没用过 → 硬撩每累计 3 次就再推一次激烈提示，一个晚上能刷好几次。
  if (在注入冷却(state, 现在)) return false
  if (state.shutAt && 同一天(state.shutAt, 现在) &&
      (state.夜注入次数 || 0) >= 好.陌生夜注入上限) {
    return false
  }
  // 硬撩基数基准：hardAt（累计起点）；shutAt 只用于「注入冷却/同晚上限」判定
  const 基准 = state.hardAt || 0
  if (!基准 || (现在 - 基准) >= 窗口) {
    // 窗口外（或首次）→ 重置为 1，记为起点
    state.hardPush = 1
    state.hardAt = 现在
  } else {
    // 窗口内 → 累加
    state.hardPush = (state.hardPush || 0) + 1
    state.hardAt = 现在
  }
  if (state.hardPush >= 好.陌生硬撩触发次) {
    state.hardPush = 0      // 触发后清零
    state.shutAt = 现在      // 记录注入时刻
    // 同晚注入计数（跨天自动归零）
    state.夜注入次数 = 同一天(state.lastShutDayAt || 0, 现在) ? (state.夜注入次数 || 0) + 1 : 1
    state.lastShutDayAt = 现在
    return true
  }
  return false
}

/** 是否在"注入冷却"内（shutAt 后 x 分钟不再注入） */
export function 在注入冷却(state, 现在 = Date.now(), 毫秒 = 好.陌生硬撩窗口毫秒) {
  const 最近 = state.shutAt || 0
  return 最近 > 0 && (现在 - 最近) < 毫秒
}