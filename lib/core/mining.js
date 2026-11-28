// ============================================================================
// lib/core/mining.js —— 块6 核心挖矿机制（当面）
// 纯 core 层。规则源：方案 §6.2-6.9。
// 装配：判定结果 → combo/爽感/体力/阶段；读秒推进；撤档；自然回落；伤害提示。
// 判定文本与喊停模型确认在块11（judge/），本模块消费其结果。
// ============================================================================
import { 挖矿, 欲望, 体力, 伤积, 爽感, 阴萎 as 阴萎常量 } from './numbers.js'
import { clamp, 过闸 } from './util.js'
import { 档时长, 在挖档 } from './stage.js'
import { 饮鸩止渴 } from './craving.js'
import { 掉力结算, 伤积消退 } from './stamina.js'
import { 疲软拦截, 强挖出血 } from './frigid.js'

/**
 * 挖矿判定消费（§6.2）
 * 输入判定结果 { tag: 'dig'|'hold'|'stop'|'climax'|'none' }
 * 依据状态 state.ore + 判结果 → 转阶段 / combo / 爽感 / 体力。
 * opts：{ 顾虑此刻挡(档位), 超限档, 概率闸结果, 现在, rand }
 * 返回 { 动作, 文案型, ... }
 *
 * 规则：
 *  - dig：combo+1，记 lastDigAt，加料爽感（连击×2最多+6），不改阶段
 *  - hold：欲望≥75→隐忍(撤档+隐忍文案)；否则→刹停(stop)
 *  - stop：刹停（中途撤档补扣）—— 已在块11喊停确认；这里只消费
 *  - climax：过概率闸→冲顶(climax)；未过→只口嗨(不改阶段)
 *  - none：不动
 *  - dig/climax 都要过概率闸（隐忍豁免）。理论：若在隐忍，优先退出逻辑，不在此判定挖。
 *  不应期：冲顶后 60 分钟内不再判挖（在块11/本函数开头拦截）。
 */
export function 处理判定(state, 判定, opts = {}) {
  const o = state
  const 现在 = opts.现在 ?? Date.now()
  const 判 = (判定 && 判定.tag) || 'none'
  const 结果 = { 动作: 判, combo: o.combo, stage: o.stage }

  // 不应期拦截：冲顶后 60 分钟内 不再判挖（使用者改）
  // ⭐ BUG 修复（2026-11-24）：不应期只拦「主动挖矿」动作（dig/climax），
  //   绝不拦「拒绝类」判定（hold/stop）——
  //   旧代码把 hold 也拉进不应期 → 使用者说「等等/不要」时被整条吞掉，
  //   既不转隐忍也不刹停，她照旧继续挖 = 拒绝无效（最伤真实感的一类 bug）。
  //   口径：hold = 她抗拒（应进隐忍/刹停）；stop = 使用者喊停（必须立即撤档）。
  // ⭐ 2026-11-27 春药无敌：药效期内无不应期（冲顶后照样能接着判挖）
  if (判 !== 'none' && !opts.春药中) {
    const 距冲顶 = 现在 - (o.lastClimaxAt || -Infinity)
    if (判 === 'dig' || 判 === 'climax') {
      if (距冲顶 < 挖矿.不应期毫秒) {
        return { 动作: '无动作', 不应期: true, combo: o.combo, stage: o.stage }
      }
    }
  }

  // ⭐ P0#1 dig 过概率闸（§6.2：dig/climax 都要过闸）：未过 → 只口嗨，不改阶段不上连击
  //   dig 不进任何坑（combo/爽感/不应期 全不触发）；过闸走原逻辑（combo+1 加料爽感/沉溺冲顶）
  if (判 === 'dig') {
    const 闸 = opts.概率闸 || null
    if (闸 && !(闸.惦记 || 闸.发情)) {
      结果.动作 = '口嗨'
      结果.口嗨 = true
      return 结果
    }
    // ⭐ 阴痿疲软拦截：还没到概率闸放行这一步，她身体先说了不——
    //   疲软（阴萎≥60）且没吃春药 → 70% 挖不出水（只口嗨，不产 combo/爽感/体力），
    //   30% 硬挤 → 强挖出血（伤+10/体−5/欲−10）。
    // ⭐ BUG 修复（2026-11-26）：面板关掉「阴痿机制」时不得再拦
    //   （旧代码只把 消退/解痿 挂到开关上，累积+拦截照旧 → 关了开关反而只涨不落、永久疲软）。
    const 痿拦 = opts.阴萎开 !== false
      ? 疲软拦截({ 疲软中: o.frigid >= 阴萎常量.疲软线, 春药中: !!o.aphrodisiacAt, rand: opts.rand })
      : { 拦截: false, 原因: '' }
    if (痿拦.拦截) {
      结果.动作 = '口嗨'
      结果.口嗨 = true
      结果.阴痿 = true
      结果.痿因 = 痿拦.原因 || '疲软'
      return 结果
    }
    if (痿拦.原因 === '硬挤出') {
      o.combo = (o.combo || 0) + 1
      结果.动作 = '出血'
      结果.出血 = true
      结果.combo = o.combo
      结果.stage = o.stage // 不改阶段
      const 血 = 强挖出血(o, { 现在 })
      Object.assign(结果, 血)
      return 结果
    }
    o.combo = (o.combo || 0) + 1
    o.lastDigAt = 现在
    // 加料爽感：连击×2 最多+6
    const 加 = Math.min(o.combo * 爽感.连击加料每层, 爽感.连击加料封顶)
    o.pleasure = clamp((o.pleasure || 0) + 加, 0, 爽感.上限)
    结果.combo = o.combo
    结果.加料 = 加
    结果.stage = o.stage // 不改阶段
    return 结果
  }

  if (判 === 'hold') {
    const 欲 = o.craving
    if (欲 >= 欲望.隐忍欲望门槛) {
      // 进隐忍（撤档文案*2 handled by 调用方，这里只转阶段 + 隐忍标志）
      o.stage = 'endure'
      o.stageSince = 现在
      o.struggle = o.struggle || 0
      结果.动作 = '隐忍'
      结果.stage = 'endure'
      return 结果
    } else {
      return 刹停(state, opts) // 欲望<75 → 刹停
    }
  }

  if (判 === 'stop') return 刹停(state, opts)

  if (判 === 'climax') {
    // 过概率闸？调用方已算好传入，或此处用 opts.概率闸
    const 闸 = opts.概率闸 || null
    if (闸 && (闸.惦记 || 闸.发情)) {
      // ⭐ 阴痿疲软拦截：疲软且没吃春药 → 70% 冲不出来（只口嗨，不冲顶不加爽感）；
      //   30% 硬挤 → 先 强挖出血（伤+10/体−5/欲−10），仍硬顶到冲顶（血与泪的顶点）。
      // ⭐ BUG 修复（2026-11-26）：面板关掉「阴痿机制」时不得再拦
      //   （旧代码只把 消退/解痿 挂到开关上，累积+拦截照旧 → 关了开关反而只涨不落、永久疲软）。
      const 痿拦 = opts.阴萎开 !== false
        ? 疲软拦截({ 疲软中: o.frigid >= 阴萎常量.疲软线, 春药中: !!o.aphrodisiacAt, rand: opts.rand })
        : { 拦截: false, 原因: '' }
      if (痿拦.拦截) {
        结果.动作 = '口嗨'
        结果.口嗨 = true
        结果.阴痿 = true
        结果.痿因 = 痿拦.原因 || '疲软'
        return 结果
      }
      if (痿拦.原因 === '硬挤出') {
        结果.出血 = true
        Object.assign(结果, 强挖出血(o, { 现在 }))
      }
      // ⭐ 2026-11-28 扫 bug：进高潮先清上一弧的进度/加时/冻结，避免高潮条从半格起跳
      清条(o)
      o.stage = 'climax'
      o.stageSince = 现在
      o.进度格 = 1
      o.lastClimaxAt = 现在
      // 冲顶爽感结算交给调用方（需要春药/当面/体力档信息），这里只播爽感基础
      结果.动作 = '冲顶'
      结果.stage = 'climax'
      结果.冲顶 = true
      return 结果
    } else {
      结果.动作 = '口嗨' // 没过闸 → 只口嗨，不改阶段
      结果.口嗨 = true
      return 结果
    }
  }

  // none
  结果.动作 = 'none'
  return 结果
}

/**
 * 刹停（§6.5 中途撤档）：浅挖/沉溺未完成就撤 → 按完成比例补扣体力、按体力档加伤、触发饮鸩止渴
 * state.ore，opts：{ 完成比例, 超限档, 现在 }
 */
export function 刹停(state, opts = {}) {
  const o = state
  if (o.stage !== 'idle' && o.stage !== 'dwell' && o.stage !== 'endure') {
    // 真在挖（shallow/sink/climax）→ 撤档补扣
    掉力结算(o, { 档: 档名(o.stage), 完成比例: opts.完成比例 || 0, 阴萎开: opts.阴萎开 })
    // 饮鸩止渴（浅挖-30/沉溺-60，超限80保底）
    饮鸩止渴(o, { 沉溺: o.stage === 'sink', 超限保底: opts.超限档, 现在: opts.现在 ?? Date.now() })
  }
  // ⭐ BUG 修复（2026-11-24）：清 已结力 ——
  //   本档的力已补扣完，档也结束了 → 记账必须清零。
  //   否则：刹停后重新挖一轮，新一轮「总掉 - 已结力」≈ 0 → 【体力一点不掉】
  //   （撤档收尾 只在 换档/沉溺完成/冲顶收尾 调用，刹停这条路漏了）。
  o.已结力 = 0
  // ⭐ 积伤计数同步清零（积伤按「整趟挖」折算，刹停后重新起算）
  o.本档积伤基数 = 0
  o.本档已积伤 = 0
  const 原 = o.stage
  o.stage = 'stop'
  o.stageSince = opts.现在 ?? Date.now()
  return { 动作: 'stop', 原阶段: 原, stage: 'stop', 撤档: true }
}

/** stage → 档名（掉力用） */
export function 档名(s) {
  if (s === 'shallow') return '浅挖'
  if (s === 'sink') return '沉溺'
  if (s === 'climax') return '冲顶'
  return null
}

/**
 * 读秒推进（§6.4）：当面。每 3 秒扫一次。浅挖 60s/4格、沉溺 120s/8格、每格 15s。
 * 中途插话打断当轮投递（数值照算不倒退）：由调用方传 打断 标志。
 * 完成后自动转阶段：浅挖→沉溺；沉溺→（冲顶由判定/概率闸定，这里到点即沉溺完成）
 * 返回值供投递判断。
 */
/**
 * ⭐ lite.11 双驱动推进：时间 + 使用者输入，一格只推一次。
 *  - 每格毫秒可被 opts 覆盖（面板 oreGridSec），总时长 = 格数 × 每格
 *  - 冻结（hold）：冻结期间平移 stageSince，解除后不跳格
 *  - 输入推进（dig）：把当前格补到终点（最多一格），带全局冷却
 *  - 压时（climax）：把当前格剩余压到 N 秒
 *  - 清条（stop）：进度、加时、冻结、冷却全清
 */
export function 读秒推进(state, opts = {}) {
  const o = state
  const 现在 = opts.现在 ?? Date.now()
  if (!在挖档(o.stage)) return { 推进: false, 在挖: false }
  const 档 = 档时长(o.stage)
  if (!档) return { 推进: false }
  const 参 = 条参数(o, opts.每格毫秒)
  const 每格 = 参.每格
  const 格数 = 参.格数
  const 总毫秒 = 参.总毫秒
  const 原档 = o.stage
  // 冻结平移：冻结期间时间不推进
  if (o.冻结至 && o.冻结至 > (o.stageSince || 0)) {
    const 起 = Math.max(o.冻结起 || 0, o.stageSince || 0)
    const 上 = Math.min(现在, o.冻结至)
    const 已补 = o.冻结补 || 0
    const 应补 = Math.max(0, 上 - 起 - 已补)
    if (应补 > 0) { o.stageSince = (o.stageSince || 0) + 应补; o.冻结补 = 已补 + 应补 }
  }
  const 已过 = Math.max(0, 现在 - o.stageSince) + Math.max(0, o.输入加时 || 0)
  const 格 = Math.min(Math.floor(已过 / 每格) + 1, 格数)
  const 完成 = 已过 >= 总毫秒
  const 百分比 = Math.min(100, Math.round((已过 / 总毫秒) * 100))
  if (完成 && o.stage === 'shallow') {
    o.stage = 'sink'
    o.stageSince = 现在
    o.输入加时 = 0
    o.冻结至 = 0; o.冻结起 = 0; o.冻结补 = 0
    o.输入推格 = 0
  }
  o.进度格 = 格
  const 换档 = 完成 && 原档 === 'shallow'
  return { 推进: true, 在挖: true, 格, 完成, 换档, 百分比, 档: o.stage, 冻结: !!(o.冻结至 && 现在 < o.冻结至) }
}

/**
 * 结算总闸暂停：把暂停期间的时间锚点整体往后平移，表现上等于「时间没走」。
 * 总闸重新打开时调用（后台 tick / 注入装配 / 喂药前都可先调，幂等）。
 * 返回是否真的平移过。
 */
export function 结算暂停(o, 现在 = Date.now()) {
  if (!o || !o.暂停开始) return false
  const 停毫秒 = Math.max(0, 现在 - Number(o.暂停开始))
  if (停毫秒 > 0) {
    for (const k of Object.keys(o)) {
      const 是At = /At$/i.test(k) || k.endsWith('Since') || k === '冻结起' || k === '冻结至' || k === '想爽锁至'
      if (!是At) continue
      const v = Number(o[k])
      if (v > 0) o[k] = v + 停毫秒
    }
  }
  o.暂停开始 = 0
  return 停毫秒 > 0
}

/** 当前档的条参数：浅挖/沉溺按配置的每格秒数，高潮固定用 3 秒冲刺（不吃 30 秒格） */
function 条参数(o, 每格输入) {
  const 档 = 档时长(o.stage)
  const 格数 = (档 && 档.格数) || 1
  const 每格 = Math.max(5000, 每格输入 || 挖矿.每格毫秒)
  const 总毫秒 = o.stage === 'climax'
    ? Math.max(1000, Number(档 && 档.总毫秒) || 挖矿.冲顶冲刺毫秒)
    : 每格 * 格数
  return { 档, 格数, 每格: 总毫秒 / 格数, 总毫秒 }
}

/** 冻结中尚未由读秒推进补回的时间（面板纯读用） */
function 未补冻结毫秒(o, 现在) {
  const 起 = Number(o.冻结起) || 0
  const 至 = Number(o.冻结至) || 0
  if (!起 || !至) return 0
  const 当前冻 = Math.max(0, Math.min(现在, 至) - 起)
  return Math.max(0, 当前冻 - (Number(o.冻结补) || 0))
}

/**
 * 当前条状态（面板/浮窗/提示词用，纯读，不改状态） */
export function 条状态(state, opts = {}) {
  const o = state
  const 现在 = opts.现在 ?? Date.now()
  if (!在挖档(o.stage)) return { 在挖: false }
  const 档 = 档时长(o.stage)
  if (!档) return { 在挖: false }
  const 参 = 条参数(o, opts.每格毫秒)
  const 格数 = 参.格数
  const 总毫秒 = 参.总毫秒
  const 每格 = 参.每格
  const 已过 = Math.max(0, 现在 - (o.stageSince || 0)) - 未补冻结毫秒(o, 现在) + Math.max(0, o.输入加时 || 0)
  const 格 = Math.min(Math.floor(已过 / 每格) + 1, 格数)
  const 冻结 = !!(o.冻结至 && 现在 < o.冻结至)
  return { 在挖: true, stage: o.stage, 格, 格数, 每格毫秒: Math.round(每格), 百分比: Math.min(100, Math.round(已过 / 总毫秒 * 100)), 冻结, 完成: 已过 >= 总毫秒 }
}

/** 使用者一句 dig：把当前格补到终点（一格一次 + 全局冷却） */
export function 输入推进(state, opts = {}) {
  const o = state
  const 现在 = opts.现在 ?? Date.now()
  if (!在挖档(o.stage)) return { 推进: false, 原因: '不在挖档' }
  if (o.冻结至 && 现在 < o.冻结至) return { 推进: false, 原因: '冻结中' }
  const 冷却 = opts.冷却毫秒 ?? 8 * 1000
  if (o.输入推进at && 现在 - o.输入推进at < 冷却) return { 推进: false, 原因: '冷却' }
  const 参 = 条参数(o, opts.每格毫秒)
  const 每格 = 参.每格
  const 已过 = Math.max(0, 现在 - (o.stageSince || 0)) + Math.max(0, o.输入加时 || 0)
  const 本格起 = Math.floor(已过 / 每格) * 每格
  const 补 = Math.max(0, 每格 - (已过 - 本格起))
  if (补 <= 0) return { 推进: false, 原因: '本格已满' }
  o.输入加时 = (o.输入加时 || 0) + 补
  o.输入推进at = 现在
  o.输入推格 = 本格起 / 每格 + 1
  return { 推进: true, 格: o.输入推格, 补 }
}

/** hold：冻结条 N 毫秒（冻结期间时间不推进） */
export function 冻结条(state, opts = {}) {
  const o = state
  if (!在挖档(o.stage)) return { 冻结: false }
  const 现在 = opts.现在 ?? Date.now()
  const 毫秒 = opts.毫秒 ?? 20 * 1000
  if (o.冻结至 && o.冻结至 > 现在) {
    // 冻结中再 hold：延长本次冻结，已补记账保留
    o.冻结起 = o.冻结起 || 现在
    o.冻结至 = o.冻结至 + 毫秒
  } else {
    // 新一次冻结：冻结补必须归零，否则第二次 hold 会被上一次的已补量吃掉
    o.冻结起 = 现在
    o.冻结至 = 现在 + 毫秒
    o.冻结补 = 0
  }
  return { 冻结: true, 至: o.冻结至 }
}

/** climax 判定：把当前格剩余压到 剩毫秒（只加速，不倒扣） */
export function 压时条(state, opts = {}) {
  const o = state
  const 现在 = opts.现在 ?? Date.now()
  if (!在挖档(o.stage)) return { 压时: false }
  const 参 = 条参数(o, opts.每格毫秒)
  const 每格 = 参.每格
  const 剩 = Math.min(opts.剩毫秒 ?? 5 * 1000, 每格)
  const 已过 = Math.max(0, 现在 - (o.stageSince || 0)) + Math.max(0, o.输入加时 || 0)
  const 本格起 = Math.floor(已过 / 每格) * 每格
  const 目标 = 本格起 + 每格 - 剩
  if (目标 > 已过) o.输入加时 = (o.输入加时 || 0) + (目标 - 已过)
  return { 压时: true, 目标 }
}

/** stop / 撤档 / 自然回落：清条（进度、加时、冻结、冷却全清） */
export function 清条(state) {
  const o = state
  if (!o) return
  o.进度格 = 0
  o.输入加时 = 0
  o.输入推进at = 0
  o.输入推格 = 0
  o.冻结至 = 0
  o.冻结起 = 0
  o.冻结补 = 0
}

/**
 * 自然回落（§6.6）：只在真在挖档(浅挖/沉溺/高峰)判。
 * 体力<40 → 贤者；欲望>55 → 重返(relapse)。
 * 非挖矿档（清醒/惦记/隐忍/刹停）绝不能被拉去贤者。
 * 返回 { 回落: bool, 去: 'afterglow'|'relapse'|null }
 */
export function 自然回落(state, opts = {}) {
  const o = state
  const 现在 = opts.现在 ?? Date.now()
  if (!在挖档(o.stage)) return { 回落: false }   // 绝不误伤非挖矿档
  if (o.冻结至 && 现在 < o.冻结至) return { 回落: false }   // hold 冻结中不抢跑
  // ⭐ 修复（2026-11-23）：末段保护——当前档只剩不到一格就读完时（浅挖/沉溺/冲顶），
  //   体力再低也不拉去贤者/重返，让她把这一档走完。
  //   病根：沉溺到第8格 88%（还剩 <15s 即完成）时体力跌破 40，step11 自然回落抢先
  //   把她拖成「重返」，【沉溺完成】和【冲顶】全丢失，记录永远卡在第8格 88%。
  //   （沉溺完成 → 闩 → 12s 宽限自动冲顶；climax 冲刺 10s 全程在末段保护内）
  const 档 = 档时长(o.stage)
  const 格数 = (档 && 档.格数) || 1
  const 每格 = Math.max(5000, opts.每格毫秒 || 挖矿.每格毫秒)
  const 已过 = Math.max(0, 现在 - (o.stageSince ?? 0)) + Math.max(0, o.输入加时 || 0)
  const 总 = o.stage === 'climax'
    ? Math.max(1000, Number(档 && 档.总毫秒) || 挖矿.冲顶冲刺毫秒)
    : 每格 * 格数
  const 剩 = 总 - 已过
  if (档 && 剩 < (o.stage === 'climax' ? 挖矿.冲顶冲刺毫秒 : 每格)) return { 回落: false }
  // 沉溺已闩（sinkDoneAt 有值）→ 低体力也不拉走（等 12s 宽限自动冲顶；防闩后被劫）
  if (o.stage === 'sink' && o.sinkDoneAt) return { 回落: false }
  if (o.energy >= 挖矿.自然回落体力线) return { 回落: false }
  const 欲 = o.craving
  if (欲 > 挖矿.自然回落重返线) {
    o.stage = 'relapse'
    清条(o)
    o.stageSince = 现在
    return { 回落: true, 去: 'relapse' }
  }
  o.stage = 'afterglow'
  清条(o)
  o.stageSince = 现在
  o.lastClimaxAt = o.lastClimaxAt || 现在 // 余韵判定用
  return { 回落: true, 去: 'afterglow' }
}

/**
 * 伤害提示（§6.7）：体力<伤线 且 伤积≥10 → 需追加提示
 * 返回是否应提示。
 */
export function 需伤害提示(state, { 伤线 = 体力.伤线, 门槛 = 伤积.提示门槛 } = {}) {
  const o = state
  return (o.energy < 伤线) && (o.hurt >= 门槛)
}

export { clamp }