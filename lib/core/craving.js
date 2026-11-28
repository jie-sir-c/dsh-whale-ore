// ============================================================================
// lib/core/craving.js —— 块4 欲望 / 爽感机制（含春药、饮鸩止渴反噬）
// 纯 core 层。
// 规则源：方案 §4.1-4.6（数值唯一来源 numbers.js）。
// 关键锚点破坏：自然上涨用 `lastCravingAt`，禁止一次性补算积压。
//   后台 3 秒 read / 对话回合共享同一状态对象，谁结算都基于上次锚点增量。
// ============================================================================
import { 欲望, 春药, 爽感 } from './numbers.js'
import { clamp, 过闸 } from './util.js'
import { 档位 as 好感档 } from './intimacy.js'
import { 涨速系数, 事件折损 } from './frigid.js'

/** 档位软约束目标区间（由好感档位表给：陌生[20,60]熟悉[40,80]依恋[50,100]热恋[60,100]？？？[80,100]）
 *  返回 { lo, hi }。 */
export function 目标区间(好感值, 好感表) {
  const 档 = 好感档(好感值)
  const row = 好感表[档]   // ['陌生',0,20,20,60,true] 欲望目标 lo=row[3] hi=row[4]
  return { lo: row[3], hi: row[4] }
}

/**
 * 欲望自然上涨结算（★ 禁止一次性补算积压）
 * state.ore：{ craving, lastCravingAt, ... }
 * opts：{ 彻夜难眠, 反噬倍率(1.5|2|null), 现在, rand }
 * 规则（§4.1）：<50→6min/点；50~70→10min/点；≥70→2min/点。
 *   夜间彻夜 ×2.5；反噬窗口 浅挖×1.5/沉溺×2。
 * 实现：把上次锚点到现在的时长按速率折算成 +1 的次数，逐次 +1（避免一次性巨量），
 *   然后推进 lastCravingAt 到"用掉的时刻"——防止积压锁死。
 * 返回 { craving, lastCravingAt, 自然涨 }
 */
export function 一次自然涨(state, opts = {}) {
  const o = state
  const 现在 = opts.现在 ?? Date.now()
  const 锚 = o.lastCravingAt || 现在
  // ⭐ 阴痿压制：基于当前阴萎值取涨速系数（正常1 / 压制期0.7 / 疲软0.3）
  //   ⭐ BUG 修复：春药中必须【完全无视】阴痿压制（使用者定：春药无视机制）——
  //     旧代码没判春药 → 药效期间涨速被压制拖慢（药只有一半劲），违反口径。
  // ⭐ BUG 修复（2026-11-26）：opts.阴萎开 === false（面板关「阴痿机制」）→ 不压制。
  const 压 = (o.aphrodisiacAt || opts.春药中 || opts.阴萎开 === false) ? 1 : 涨速系数(o.frigid)
  // 基准速率
  const 速率 = 速率毫秒(o.craving)
  // 反噬/彻夜 倍率
  let 倍 = 1
  if (opts.彻夜难眠) 倍 *= 欲望.彻夜倍率
  if (opts.反噬倍率) 倍 *= opts.反噬倍率
  // 只消费到当前时刻（锚点推进到真正用掉的时刻，多余零头留下次 → 禁止一次性补算积压）
  const 已过 = 现在 - 锚
  if (已过 <= 0) return { craving: o.craving, lastCravingAt: 锚, 自然涨: 0 }
  // 逐次 +1，实时推进锚点与速率判定；阴痿压制把速率拉长（除以系数）
  let 涨 = 0
  let 剩 = 已过
  let ptr = 锚
  while (剩 > 0 && o.craving < 欲望.上限) {
    const cur = (速率毫秒(o.craving) / 倍) / 压
    if (剩 < cur) break
    o.craving = clamp(o.craving + 1, 0, 欲望.上限)
    涨++
    剩 -= cur
    ptr += cur
  }
  // ⭐ P0 满欲不冻结锚（"挖完欲望不掉"真凶①帮凶）：craving=上限 时 while 一次不进、
  //   ptr 保持锚 → lastCravingAt 冻在很久以前 → 冲顶落欲(5)后，自然涨从老锚点巨量补，
  //   把刚降下的欲望又秒顶回去。满欲期间时长无意义，直接丢到 现在。
  if (涨 === 0 && o.craving >= 欲望.上限) ptr = 现在
  o.lastCravingAt = ptr
  return { craving: o.craving, lastCravingAt: ptr, 自然涨: 涨 }
}

/** 按当前欲望取速率毫秒（速率分段） */
export function 速率毫秒(v) {
  for (const seg of 欲望.涨速档) { if (v < seg.顶) return seg.毫秒 }
  return 欲望.涨速档[欲望.涨速档.length - 1].毫秒
}

/**
 * 欲望事件涨跌（§4.1 表格）
 * type: '聊色' | '想他等他' | '无聊' | '低落' | '干活压制'
 * state：ore，opts.{ 热恋(是否热恋档), 干区(是否在干活压制区), 彻夜, target(目标区间 lo,hi, 用于软约束), 春药中 }
 */
export function 欲事件(state, type, opts = {}) {
  const { craving, 上限 = 欲望.上限 } = state
  let d = 0
  if (type === '聊色') {
    d = 欲望.事件.聊到色
    if (opts.热恋) d *= 欲望.事件.热恋聊色倍率
  } else if (type === '想他等他') d = 欲望.事件.想他等他
  else if (type === '无聊') d = opts.指定 || (欲望.事件.无聊下限 + (opts.rand || Math.random)() * (欲望.事件.无聊上限 - 欲望.事件.无聊下限))
  else if (type === '低落') d = 欲望.事件.低落
  else if (type === '干活压制') d = -(欲望.事件.干活压制下限 + (opts.rand || Math.random)() * (欲望.事件.干活压制上限 - 欲望.事件.干活压制下限))
  let nv = craving + d
  // ⭐ 阴痿折损：正向涨欲事件（聊色/想你/无聊）按阴萎档乘折损（正常1 / 压制期0.8 / 疲软0.5）。
  //   她身体已经不对劲了，被撩也提不起劲；春药中完全豁免（无视机制）。
  // ⭐ BUG 修复（2026-11-26）：opts.阴萎开 === false（面板关「阴痿机制」）→ 不折损。
  const 折 = opts.阴萎开 === false ? 1 : 事件折损(state.frigid)
  const 春药豁免 = opts.春药中 || !!state.aphrodisiacAt
  if (d > 0 && 折 < 1 && !春药豁免) nv = craving + d * 折
  if (opts.目标 || opts.target) {
    // 档位软约束（渐进版）：越界只【缓慢拉回】，不是砍平。
    // ⭐ BUG 修复（2026-11-24）：引擎侧传的是 `target`，旧代码只认 `目标`
    //   → 软约束整条链从未生效（欲望可无上限冲到 100，陌生档 hi=60 形同虚设）。
    //   两个名字都认，避免再断链。
    // ⚠️ 为什么不能硬 clamp（`nv > hi → nv = hi`）：
    //   ① 欲事件里硬 clamp = 「聊色 +2」在 hi 边界被整份吃掉 → 事件彻底无效
    //      （使用者说"我聊了，她没反应"）；
    //   ② 数值表写的是「欲望**目标**区间」，交接文档原话是「拉回」= 越界往回挪，
    //      不是砍到边界。硬砍还把概率闸区间（惦记 70-85 / 发情 85+）堵死
    //      —— 陌生档 hi=60、熟悉档 hi=80 时，惦记/发情永远进不去。
    //   现在：事件增量照常生效，越界部分每步只往回挪一点（默认 1 点），
    //   其余交给后台 tick 的渐进拉回（每 tick 最多挪 2 点）慢慢收。
    const T = opts.目标 || opts.target
    if (!opts.春药中) {
      const 步 = opts.每步点数 > 0 ? opts.每步点数 : 1
      if (nv < T.lo) nv = Math.min(nv + 步, T.lo)
      else if (nv > T.hi) nv = Math.max(nv - 步, T.hi)
    }
  }
  nv = clamp(nv, 0, 上限)
  // 干压只在 [50,70] 区间生效
  if (type === '干活压制' && !(opts.干区)) nv = craving
  state.craving = nv
  return { craving: nv, delta: nv - craving }
}

/** 档位软约束单独调（缓慢抬/压），不引事件
 *  ⚠️ 本函数 = **一次性对齐到目标区间**（硬 clamp 到 [lo,hi]），保留既有契约
 *    （selftest 17「目标[20,60] 65 压到 60」）。
 *  ⭐ 后台 tick / 欲事件 请用【软约束渐进】（逐步往回挪）——
 *    硬 clamp 当成 tick 的常态口径会堵死概率闸区间（惦记 70-85 / 发情 85+）：
 *    陌生档 hi=60、熟悉档 hi=80 时，惦记/发情永远进不去（概率闸整条死掉）。
 *  ⭐ opts.只压上限：只压不抬（爬回窗口内用——冲顶落 5 后要 10 分钟线性爬回 lo，
 *    硬抬会立刻毁掉恢复曲线，见 交接-20261116 坑 6）。
 *  ⭐ opts.春药中：药效期间完全不压（春药就该把欲望顶满）。 */
export function 软约束(state, 目标, opts = {}) {
  let nv = state.craving
  if (!opts.春药中) {
    if (!opts.只压上限 && nv < 目标.lo) nv = 目标.lo
    if (nv > 目标.hi) nv = 目标.hi
  }
  nv = clamp(nv, 0, 欲望.上限)
  const delta = nv - state.craving
  state.craving = nv
  return { craving: nv, delta }
}

/**
 * 档位软约束（渐进版）——后台 tick 用。
 * 越界只往回挪【每步点数】点（默认 2），区间内完全不动。
 * ⚠️ 与 软约束 的区别就是这里：硬 clamp 会把欲望上限从 欲望.上限(100)
 *    砍成"档位 hi"，导致概率闸区间（惦记 70-85 / 发情 85+）永远进不去。
 *    渐进版让区间依旧可达，越界后又被缓缓拉回，不至于一路飘到 100 失控。
 * opts：{ 春药中, 只压上限, 每步点数 }
 */
export function 软约束渐进(state, 目标, opts = {}) {
  let nv = state.craving
  if (!opts.春药中) {
    const 步 = opts.每步点数 > 0 ? opts.每步点数 : 2
    if (!opts.只压上限 && nv < 目标.lo) {
      nv += Math.min(目标.lo - nv, 步)
    } else if (nv > 目标.hi) {
      nv -= Math.min(nv - 目标.hi, 步)
    }
  }
  nv = clamp(nv, 0, 欲望.上限)
  const delta = nv - state.craving
  state.craving = nv
  return { craving: nv, delta }
}

/**
 * 冲顶回落（§4.1）
 * state：ore{ craving, rebaseAt, rebaseFrom }
 * 超限档（好感≥101 且开超限）→ 落 80；否则落 5。留 10 分钟线性爬回 lo。
 * 返回 { 回落, rebaseFrom }
 */
export function 冲顶回落(state, { 超限档 = false, 目标lo = 20, 现在 = Date.now() } = {}) {
  const 落 = 超限档 ? 欲望.冲顶回落超限 : 欲望.冲顶回落
  state.craving = 落
  state.rebaseAt = 现在
  state.rebaseFrom = 落
  // ⭐ 死字段清理（2026-11-26）：原来还写 state.rebase目标 = 目标lo，
  //   但全仓无人读取它（冲顶爬回 用的是传参 目标lo）→ 白占落盘字段，已删。
  return { 回落: 落, rebaseFrom: 落 }
}

/** 10 分钟恢复窗口：现在在本档 lo 爬（调用方基于 rebaseAt/rebaseFrom 推进）。
 *  ⭐ 坑14：恢复曲线当「下限」不当「覆盖」——
 *   旧代码每 tick 覆盖式写 craving=曲线值，把 春药读秒(+2/s)/自然涨 的增量压回去，
 *   面板显示「读秒涨欲望又掉了」（跑完窗口才突然起飞）。改成 max(当前, 曲线)：
 *   春药/自然涨永远赢过曲线，欲望只升不降；正常无药流程零回归（曲线照旧）。
 *   爬回完成也只在当前仍低于 目标lo 时才钉到 lo，不突降春药顶高的欲望。 */
export function 冲顶爬回(state, { 目标lo = 20, 现在 = Date.now() } = {}) {
  const o = state
  if (!o.rebaseAt) return o.craving
  const 过 = 现在 - o.rebaseAt
  const 全程 = 欲望.冲顶恢复窗口毫秒
  const 曲线 = o.rebaseFrom + (目标lo - o.rebaseFrom) * Math.min(过 / 全程, 1)
  if (过 >= 全程) {
    o.craving = Math.max(o.craving, 目标lo)
    o.rebaseAt = 0
    return o.craving
  }
  o.craving = Math.max(o.craving, Math.round(曲线))
  return o.craving
}

/**
 * 饮鸩止渴（§4.3）—— 浅挖/沉溺结束
 * 扣 -30/-60 进 hangover，记 hangoverStage；随后按反噬窗口回补。
 * ？？？超限档 80 保底。
 * state：ore{ craving, hangover, hangoverStage, hangoverAt }
 * 返回 { 定点, hangover }
 */
export function 饮鸩止渴(state, { 沉溺 = false, 超限保底 = false, 现在 = Date.now() } = {}) {
  const 扣 = 沉溺 ? 欲望.饮鸩沉溺 : 欲望.饮鸩浅挖  // 已是负值（如 -30/-60）
  const 原 = state.craving
  let 定点
  if (超限保底 && 原 + 扣 <= 欲望.超限保底) 定点 = 欲望.超限保底
  else 定点 = Math.max(0, 原 + 扣)
  state.craving = 定点
  state.hangover = (state.hangover || 0) + Math.abs(原 - 定点)
  state.hangoverStage = 沉溺 ? 'sink' : 'shallow'
  state.hangoverAt = 现在
  return { 定点, hangover: state.hangover }
}

/**
 * 解放 hangover（反噬回补）：浅挖 30 分钟 / 沉溺 60 分钟满后一次性加回。
 * 返回是否已回补（调用方据此清 hangover）
 */
export function 反噬回补(state, now = Date.now()) {
  const o = state
  if (!o.hangover) return false
  const 全程 = o.hangoverStage === 'sink' ? 欲望.反噬沉溺窗口毫秒 : 欲望.反噬浅挖窗口毫秒
  if ((now - (o.hangoverAt || 0)) >= 全程) {
    o.craving = clamp(o.craving + o.hangover, 0, 欲望.上限)
    o.hangover = 0
    o.hangoverStage = ''
    return true
  }
  return false
}

/**
 * 欲望概率闸（§4.4）
 * 返回 { 惦记: bool, 发情: bool } —— 没过闸只算口嗨。
 */
export function 概率闸(state, { 彻夜 = false, rand = Math.random } = {}) {
  const c = state.craving
  // ⭐ BUG 修复（2026-11-24）：原来这里写死 70/85/0.3/0.7/0.6/0.95，
  //   与 numbers.js 的 欲望.概率闸 重复定义 → 改数值表不生效（违反唯一数值来源铁律）。
  //   现在全部读常量；并去掉 85 处的区间重叠（惦记原为 <=85、发情原为 >=85 → 85 时两闸同掷）。
  const 惦 = 欲望.概率闸.惦记
  const 发 = 欲望.概率闸.发情
  const 惦下 = 惦.区间[0], 惦上 = 惦.区间[1]
  const 发下 = 发.区间[0]
  const 惦记 = (c >= 惦下 && c < 发下) ? 过闸(彻夜 ? 惦.彻夜 : 惦.平时, rand) : false
  const 发情 = (c >= 发下) ? 过闸(彻夜 ? 发.彻夜 : 发.平时, rand) : false
  return { 惦记, 发情 }
}

/** 春药即时吞下：欲望 +2 */
export function 吞服春药(state, now = Date.now()) {
  state.craving = clamp(state.craving + 春药.即涨, 0, 欲望.上限)
  state.aphrodisiacAt = now
  state.aphroTickAt = now
  return state.craving
}

/** 春药读秒：10 分钟持续、每秒 +2（基于 aphroTickAt 锚点，禁止积压）。
 *  返回 { 在效, 涨 }。在效=ture 时还在持续期。 */
export function 春药读秒(state, now = Date.now()) {
  const o = state
  const 药起 = o.aphrodisiacAt || 0
  if (!药起) return { 在效: false, 涨: 0 }
  if ((now - 药起) > 春药.持续毫秒) { o.aphrodisiacAt = 0; o.aphroTickAt = 0; return { 在效: false, 涨: 0 } }
  const 锚 = o.aphroTickAt || 药起
  const 过 = now - 锚
  if (过 <= 0) return { 在效: true, 涨: 0 }
  // 每秒 +2，逐秒结算
  let 涨 = 0
  let 剩 = 过
  let ptr = 锚
  while (剩 >= 1000 && o.craving < 欲望.上限) {
    o.craving = clamp(o.craving + 春药.每秒涨, 0, 欲望.上限)
    涨++
    剩 -= 1000
    ptr += 1000
  }
  // ⭐ BUG 修复（2026-11-24）：满欲丢锚 —— 欲望已顶到上限时 while 一次都不进，
  //   ptr 停在老锚点 → 锚点被【冻结】在很久以前；等欲望因别的原因掉到 100 以下，
  //   下一次 tick 会把冻结期间攒下的秒数一次性补算 → 欲望瞬间又弹回 100
  //   （"挖完欲望不掉"同族症状）。同文件 一次自然涨 早就有这个补偿（满仓丢到 now），
  //   春药读秒漏了。现在补上：涨=0 且已满欲 → 锚点直接丢到 now。
  // ⭐ 2026-11-28 扫 bug：不仅「涨=0 且满欲」要丢锚；涨到满欲的那一秒后
  //   剩余秒数也必须丢掉，否则欲望一掉下来会把冻结的剩余秒数一次性补回 100。
  if (o.craving >= 欲望.上限) ptr = now
  o.aphroTickAt = ptr
  return { 在效: (now - 药起) <= 春药.持续毫秒, 涨 }
}

/**
 * 爽感档位基础（§4.2）
 * stage: 'shallow'|'sink'|'climax'（浅挖10 / 沉溺30 / 冲顶80）
 */
export function 爽感基础(stage) {
  if (stage === 'sink' || stage === '沉溺') return 爽感.沉溺基础
  if (stage === 'climax' || stage === '冲顶') return 爽感.冲顶基础
  return 爽感.浅挖基础 // 浅挖/默认
}

/**
 * 冲顶爽感加成（§4.2）：加成只在「冲顶」叠，封顶 100。
 * opts：{ 春药中, 当面, 体力档(伤血0.6|疲劳0.8|其他1) }
 * 例：80 × 1.25 × 1.15 = 115 → 封顶 100（使用者的"上升空间"）
 */
export function 冲顶爽感(stage, opts = {}) {
  let v = 爽感基础(stage)
  const is顶 = stage === 'climax' || stage === '冲顶'
  if (is顶) {
    if (opts.春药中) v *= 春药.爽感倍率
    if (opts.当面) v *= opts.当面倍率 || 爽感.当面倍率
    if (opts.体力档 === '伤血') v *= 爽感.体力打折伤血
    else if (opts.体力档 === '疲劳') v *= 爽感.体力打折疲劳
    v = clamp(v, 0, 爽感.封顶)
  }
  return v
}

/** 爽感衰退：非挖矿状态按 orePleasureDecay 线性退（绝对值速率，不受当前数值影响） */
export function 爽感衰退(state, { 衰退毫秒 = 爽感.衰退默认毫秒, 现在 = Date.now() } = {}) {
  const o = state
  if (o.pleasure <= 0) { o.pleasure = 0; return 0 }
  const 锚 = o.pleasureAt || 现在
  const 过 = Math.min(Math.max(0, 现在 - 锚), 衰退毫秒)
  if (过 <= 0) return o.pleasure
  // ⭐ 2026-11-28 BUG 修复：旧实现是「按剩余值比例退 + 每次四舍五入」，
  //   3 秒一 tick 时 76×3s/8min≈0.48 → Math.round=0 → 永远退不动（一晚不掉的真凶）。
  //   改成绝对值速率：上限 100 在 衰退毫秒 内线性退到 0，3 秒扣 0.625，浮点保留。
  const 速率 = 爽感.上限 / Math.max(1, 衰退毫秒)   // 每毫秒扣多少
  const 退 = 速率 * 过
  o.pleasure = Math.max(0, o.pleasure - 退)
  if (o.pleasure < 0.01) o.pleasure = 0
  o.pleasureAt = 现在
  return o.pleasure
}

export { clamp }

// ============================================================================
// 春药转阶段（§4.5 阶段跟进 + 隐忍特例）——供挖矿状态机（块6）调用
// 喂药后，若欲望≥70 且非隐忍中且非在挖 → 直接进浅挖；
// 陌生档隐忍特例：仅陌生档可按 0.75 概率进 endure，挣扎值≥50。
// ============================================================================
/**
 * 春药转阶段判定
 * state.ore: { craving, stage, struggle, ... }
 * opts: { 好感档(0~4), 在挖否(true=正在挖), 隐忍中(false=未隐忍), 现在 }
 * 返回 { 进, stage, 需挣扎 }
 *   - 不出闸（欲望<70 或已在挖或已隐忍）：{ 进:false }
 *   - 出闸且陌生命#### 隐忍：{ 进:true, stage:'endure', 需挣扎:true }
 *   - 否则：{ 进:true, stage:'shallow', 需挣扎:false }
 */
export function 春药转阶段(state, { 好感档 = 0, 在挖否 = false, 隐忍中 = false, 现在 = Date.now(), rand = Math.random, 打断 = true } = {}) {
  const o = state
  if (o.craving < 春药.进浅挖欲望) return { 进: false }
  // 隐忍特例：仅陌生档（档0）
  if (好感档 === 0 && !隐忍中 && 过闸(春药.陌生隐忍概率, rand)) {
    o.stage = 'endure'
    o.struggle = Math.max(o.struggle || 0, 欲望.隐忍挣扎上限)
    o.stageSince = 现在
    return { 进: true, stage: 'endure', 需挣扎: true }
  }
  // ⭐ 2026-11-27 使用者口径：喂药直接打断所有效果（贤者/不应期/刹停/惦记），
  //   欲望够线就从浅挖重新开挖；不清爽感/体力，只重置挖矿条。
  if (打断 && !在挖否) {
    o.stage = 'shallow'
    o.stageSince = 现在
    o.进度格 = 1
    o.sinkDoneAt = 0
    o.已结力 = 0
    o.本档积伤基数 = 0
    o.本档已积伤 = 0
    // 新弧开始：上一弧没来得及注入的高潮段作废
    o.高潮待注 = 0
    o.高潮已注 = false
    o.输入加时 = 0
    o.冻结至 = 0
    o.冻结起 = 0
    o.冻结补 = 0
    return { 进: true, stage: 'shallow', 打断: true, 需挣扎: false }
  }
  return { 进: false }
}