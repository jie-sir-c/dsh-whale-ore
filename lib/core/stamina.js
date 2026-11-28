// ============================================================================
// lib/core/stamina.js —— 块5 体力 / 伤积机制（含小药丸💊）
// 纯 core 层，不 import 运行时。
// 规则源：方案 §5.1-5.5（数值唯一来源 numbers.js）。
// 关键：体力自然恢复用 `lastRecoverAt` 锚点（后台+对话共享），禁止一次性补算积压。
// 注意：阴萎累积（块5b）挂在 掉力结算 出口 —— 掉力多=积得多（体力越虚越快）。
// ============================================================================
import { 体力, 伤积, 药丸 as 药丸常量, 阴萎 } from './numbers.js'
import { clamp } from './util.js'
import { 阴萎累积, 阴萎特解 } from './frigid.js'

/** 按当前体力取恢复速率毫秒（>60→6min、20~60→10min、0~20→20min、<0→40min）
 *  ⭐ BUG 修复（2026-11-24）：原用 `v > seg.底`（严格大于）——
 *   体力恰好 = 0（血线）时不满足 `0 > 0` → 掉到下一档取 40min/点，
 *   而规格是 0~20 → 20min/点（最该回血的时候回得最慢）。
 *   改成 `v >= seg.底`：60→10min档、20→20min档、0→20min档、<0→40min档，
 *   与 numbers.js 体力.恢复档 的注释口径逐点对齐。
 *   （规格 ">60→6min、20~60→10min"：v=60 归 10min 档、v=20 归 20min 档，两处边界本就正确。） */
export function 恢复速率(v) {
  for (const seg of 体力.恢复档) { if (v >= seg.底) return seg.毫秒 }
  return 体力.恢复档[体力.恢复档.length - 1].毫秒
}

/** 恢复倍率：美梦睡时 时间减半（恢复 ×2） */
export function 恢复倍率(o) {
  return (o && o.美梦) ? 体力.美梦恢复倍率 : 1
}

/**
 * 体力自然恢复结算（share lastRecoverAt 锚点，逐次 +1，锚点推进到用掉时刻）
 * state.ore：{ energy, lastRecoverAt, 美梦 }
 * 返回 { energy, lastRecoverAt, 恢复 }
 */
export function 一次恢复(state, opts = {}) {
  const o = state
  const 现在 = opts.现在 ?? Date.now()
  const 锚 = o.lastRecoverAt || 现在
  const 已过 = 现在 - 锚
  if (已过 <= 0) return { energy: o.energy, lastRecoverAt: 锚, 恢复: 0 }
  let 恢复 = 0
  let 剩 = 已过
  let ptr = 锚
  while (剩 > 0 && o.energy < 体力.上限) {
    const cur = 恢复速率(o.energy) / 恢复倍率(o)
    if (剩 < cur) break
    o.energy = clamp(o.energy + 1, 体力.地板, 体力.上限)
    恢复++
    剩 -= cur
    ptr += cur
  }
  // ⭐ P0 满仓不冻结锚（"挖完体力不掉"真凶④）：energy=上限 时 while 一次不进、
  //   ptr 保持锚 → lastRecoverAt 冻死在很久以前 → 之后一掉力，恢复从老锚点巨量补，
  //   掉多少瞬间回满 100（看起来"体力不掉"）。满仓期间时长本就无意义，直接丢到 现在。
  if (恢复 === 0 && o.energy >= 体力.上限) ptr = 现在
  o.lastRecoverAt = ptr
  return { energy: o.energy, lastRecoverAt: ptr, 恢复 }
}

/**
 * 伤积消退：每 28 分钟消 1 点（基于真实时间锚点，调用方传 lastHurtDecayAt 或自管理）
 * 这里用 state.hurtSince 作消退锚点（块5 语义：没在挖时才消退）。
 * 返回 { hurt, 消 }
 */
export function 伤积消退(state, { 现在 = Date.now(), 在挖 = false } = {}) {
  const o = state
  if (在挖 || o.hurt <= 0) return { hurt: o.hurt, 消: 0 }
  // ⭐ BUG 修复（2026-11-24）：锚点首亮 —— hurtSince 初值 0，且【全项目只有本函数写过它】
  //   （state.js:62 的初值 0；没人写、没人清）→ 旧代码 `锚 = o.hurtSince || 现在`
  //   每次都把锚点重置成"现在" → 已过永远为 0 → 消退【永远不发生】→
  //   伤积只增不减，一路顶满 伤积.上限=50 → 立刻触发「力尽伤满」转隐忍。
  //   现在：伤积 >0 且锚点从未点亮时，先把锚点钉在"现在"再返回（下一 tick 才开始算消退）。
  if (!o.hurtSince) {
    o.hurtSince = 现在
    return { hurt: o.hurt, 消: 0 }
  }
  const 锚 = o.hurtSince
  const 已过 = 现在 - 锚
  if (已过 <= 0) return { hurt: o.hurt, 消: 0 }
  const 消 = Math.floor(已过 / 伤积.消退毫秒)
  if (消 < 1) return { hurt: o.hurt, 消: 0 }
  o.hurt = clamp(o.hurt - 消, 0, 伤积.上限)
  // ⭐ 余数不丢：推进到"真正用掉的时刻"（锚 + 消 × 消退毫秒），
  //   旧代码直接写 现在 → 每 28 分钟退 1 点后进度全丢（消退实际慢了 28 分钟）。
  o.hurtSince = 锚 + 消 * 伤积.消退毫秒
  return { hurt: o.hurt, 消 }
}

/**
 * 挖矿掉体力（§5.3）
 * 掉力 = 档耗 × 连续天数系数 × 体力档系数 × 完成比例
 * 档耗：浅挖5/沉溺15/冲顶20；冲顶完成比例固定 1。
 * state.ore：{ energy, dayCount, 已结力 }
 * 拦截中途撤档补扣差额：每次调用累计到 `已结力`，防重复扣。
 */
export function 掉力结算(state, { 档, 完成比例 = 1, 完成比例累计 = 完成比例, 阴萎开 = true } = {}) {
  const o = state
  const 档耗 = { 浅挖: 体力.档耗.浅挖, 沉溺: 体力.档耗.沉溺, 冲顶: 体力.档耗.冲顶 }[档] || 0
  const 天系数 = 连续天数系数(o.dayCount)
  const 体系数 = 体力档系数(o.energy)
  const 总掉 = 档耗 * 天系数 * 体系数 * 完成比例
  // 防重复：只扣"新增差额"
  const 新增 = 总掉 - (o.已结力 || 0)
  const 实际扣 = Math.max(0, 新增)
  const 扣前体力 = o.energy          // ⭐ 块5b：阴萎累积要按【扣前】体力判低体档（与 体系数 同源）
  o.energy = clamp(o.energy - 实际扣, 体力.地板, 体力.上限)
  o.已结力 = (o.已结力 || 0) + 实际扣
  // ⭐ 块5b 阴萎累积（越挖越空虚）：按本次实际掉力 + 体力档系数（低体更快）
  //   体力判档用【扣前】体力（BUG 修复）：否则体力 31→21 时前后判出两个倍率（1.5 vs 2）漂移。
  // ⭐ BUG 修复（2026-11-26）：累积也必须认 cfg.frigidEnabled ——
  //   旧代码只有「消退」看开关、累积不看，导致面板一关阴痿：只涨不落 → 永久疲软（越关越糟）。
  const 痿 = (阴萎开 !== false && 实际扣 > 0)
    ? 阴萎累积(o, { 掉力: 实际扣, 体力前: 扣前体力 })
    : { 加: 0 }
  // ⭐ P0#1 挖矿积伤（方案 §5.2）：挖矿掉力后若体力处于伤/血线（<伤线 20），积伤 oreHurtBuff
  //   —— 修复"伤积只降不涨"断点；伤上限 50 靠 clamp 兜住（伤满 = 上限 50）。
  // ⭐ BUG 修复（2026-11-24）：积伤原来【每次掉力结算】都加一次 挖矿积伤(10)，
  //   而 engine 每 3 秒 tick 就调一次 掉力结算 → 一轮浅挖(60s=20 tick)能把伤积
  //   直接打到上限 50 → 立刻触发「力尽伤满」转隐忍（使用者体感：挖一轮就废了）。
  //   数值表 伤积.挖矿积伤=10 的口径是「一整趟挖」的量，不是「每 tick」的量。
  //   现在按【本档累计掉力占比】折算：本档掉满 100% 才积满 挖矿积伤；
  //   累计量记在 o.本档积伤基数 里（换档/撤档时由 撤档收尾 清零）。
  let 积伤 = 0
  const 本档基数 = 档耗 > 0 ? 档耗 * 天系数 * 体系数 : 0
  if (实际扣 > 0 && o.energy < 体力.伤线 && o.hurt < 伤积.上限) {
    o.本档积伤基数 = (o.本档积伤基数 || 0) + 实际扣
    const 占比 = 本档基数 > 0 ? Math.min(1, o.本档积伤基数 / 本档基数) : 0
    const 应积 = 伤积.挖矿积伤 * 占比
    const 已积 = o.本档已积伤 || 0
    const 待积 = Math.max(0, 应积 - 已积)
    if (待积 > 0) {
      积伤 = Math.min(Math.round(待积), 伤积.上限 - o.hurt)
      o.hurt = clamp(o.hurt + 积伤, 0, 伤积.上限)
      o.本档已积伤 = 已积 + 积伤
    }
  }
  return { 掉: 实际扣, energy: o.energy, 已结力: o.已结力, 积伤 }
}

/** 连续天数系数：第1天1.0/2天1.2/3天1.5/4天+2.0 */
export function 连续天数系数(天) {
  const i = Math.max(0, Math.min(体力.连续天数系数.length - 1, (天 || 1) - 1))
  return 体力.连续天数系数[i]
}

/** 体力档系数：<30→2.0 / <60→1.5 / ≥60→1.0 */
export function 体力档系数(体力值) {
  for (const seg of 体力.体力档系数) { if (体力值 < seg.顶) return seg.倍 }
  return 1
}

/** 撤档收尾：结算剩余比例，重置已结力（供调用方在档结束/撤档时调用）
 *  ⭐ 同时清本档积伤计数（积伤按「整趟挖」折算，换档/撤档后重新起算）。 */
export function 撤档收尾(state) {
  // ⭐ lite.11 双驱动：撤档/换档统一清条（进度、输入加时、冻结、冷却）
  state.进度格 = 0
  state.输入加时 = 0
  state.输入推进at = 0
  state.输入推格 = 0
  state.冻结至 = 0
  state.冻结起 = 0
  state.冻结补 = 0
  state.已结力 = 0
  state.本档积伤基数 = 0
  state.本档已积伤 = 0
  return state.已结力
}

/**
 * 小药丸 💊（§5.4）
 * 回体力 = 20 × 档位倍率；减伤最惨-30其余-10；冷却 3h；回 idle 清 combo。
 * state.ore：{ energy, hurt, healAt, stage, combo }
 * opts: { 档(血线/伤线/疲劳/健康), 现在 }
 * 返回 { 冷却中(bool), 剩余分钟, 回体, 减伤, ok, 档 }
 */
export function 服用药丸(state, { 档 = '健康', 现在 = Date.now(), 解痿 = true } = {}) {
  const o = state
  // 冷却检测
  const 距上次 = 现在 - (o.healAt || 0)
  if (o.healAt && 距上次 < 药丸常量.冷却毫秒) {
    return { 冷却中: true, 剩余分钟: Math.ceil((药丸常量.冷却毫秒 - 距上次) / 60000) }
  }
  const 倍率 = 档位倍率(档)
  const 回体 = Math.round(药丸常量.回体力 * 倍率)
  o.energy = clamp(o.energy + 回体, 体力.地板, 体力.上限)
  // 减伤：伤/血线（体力<伤线 20，方案/数值表"惨线 20"）→ -30，其余 -10
  const 减伤 = (档 === '血线' || 档 === '伤线') ? 药丸常量.减伤惨 : 药丸常量.减伤常
  o.hurt = clamp(o.hurt - 减伤, 0, 伤积.上限)
  o.healAt = 现在
  // 回 idle 清 combo
  o.stage = 'idle'
  o.combo = 0
  // ⭐ BUG 修复（2026-11-24）：清 已结力 ——
  //   已结力 是「本档已扣的力」防重复扣的记账（掉力结算 用 总掉 - 已结力 算新增）。
  //   撤档收尾 会清它，但 服用药丸 这条「回 idle」路径没清 →
  //   吃药后重新挖一轮时：新一轮总掉 ≈ 上轮已结力 → 新增 ≈ 0 → 【体力一点不掉】。
  o.已结力 = 0
  // ⭐ 阴痿特解（块5b）：小药丸 💊 也是解痿手段 —— 吃药一次 -阴萎.消退.药丸解（10），
  //   复位消退锚点。她实在撑不住，药丸把身体拉回来一点。
  //   ⭐ 开关：cfg.frigidEnabled 关时不该解痿 —— 但 服用药丸 拿不到 cfg，
  //     这里用「调用方在 cfg 关时不传解」的口径（见 engine 吃药分支）。
  if (解痿) 阴萎特解(o, { 解: 阴萎.消退.药丸解, 现在 })
  return { 冷却中: false, 回体, 减伤, 档, ok: true }
}

/** 药丸档位倍率：血线×2.5/伤线×1.5/疲劳×1.0/健康×0.5 */
export function 档位倍率(档) {
  return 药丸常量.倍率[档] ?? 药丸常量.倍率['健康']
}

/** 根据当前体力自动判档（供调用方决定用哪个档位倍率）
 *  ⭐ BUG 修复（2026-11-24）：原来写死 0/20/60，违反「数值唯一来源」铁律
 *   （体力上限/伤线/疲劳线一改这里就错）→ 改读 体力.血线/伤线/疲劳线。 */
export function 自动档(energy) {
  if (energy < 体力.血线) return '血线'
  if (energy < 体力.伤线) return '伤线'
  if (energy < 体力.疲劳线) return '疲劳'
  return '健康'
}

export { clamp }