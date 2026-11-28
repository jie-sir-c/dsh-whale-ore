// ============================================================================
// lib/core/engine.js —— 引擎（新块 S12：把全部 core 机制串成可运行的一轮流水线）
// 纯 core 层：不 import runtime/宿主/judge；时间/随机/判语境全部注入式，可单测。
//
// 定位：把 好感(3)/欲望(4)/体伤(5)/状态机(6)/夜晚(8)/病娇(9) 的纯函数，
//   在「一轮后台tick」与「一次消息判定」两个入口里编排成**确定顺序**的流水线，
//   输出「状态变更（原地改槽）+ 事件清单（供运行层决定投递/写内心戏/忽略）」。
// 铁律：
//   - 所有数值仍来自 numbers.js（唯一来源）；本文件只做顺序编排与转译，不做数值规则。
//   - core ← judge ← runtime 单向：本文件不 import judge；判语境由 driver 注入 dep.判语境。
// 桥接：yandere 系列按「带 intimacy 的槽对象」签名，引擎以 ore 为操作面，
//   用 Proxy 壳把 ore 字段转发到 槽.ore，intimacy 直指 槽.intimacy。
// ============================================================================
import { 好感, 欲望, 春药, 爽感, 体力, 夜晚, 挖矿, 阴萎, 火花 as 火花表, 想爽 as 想爽表, 自悔 } from './numbers.js'
import { clamp } from './util.js'
import { 档位, 档位名, 好感事件, 陌生硬撩, 记抓证据窗口 } from './intimacy.js'
import {
  一次自然涨, 春药读秒, 欲事件, 目标区间, 冲顶回落, 冲顶爬回, 反噬回补,
  概率闸, 吞服春药, 春药转阶段, 冲顶爽感, 爽感衰退, 软约束渐进,
} from './craving.js'
import { 一次恢复, 伤积消退, 掉力结算, 撤档收尾, 服用药丸, 自动档 } from './stamina.js'
import { 在挖档, 档时长, 隐忍尝试退出, 记录转移 } from './stage.js'
import { 处理判定, 读秒推进, 自然回落, 需伤害提示, 档名, 清条, 条状态, 输入推进, 冻结条, 压时条, 结算暂停 } from './mining.js'
import { 记录消息, 记录心跳, 衰减, 判定无视, 判定落跑, 结算怨气, 记录偷挖完成, 记弧 } from './absent.js'
import { 在睡眠, 唤醒清标记, 睡眠推锚点, 自主挖矿可, 记道别, 记彻夜挖过 } from './night.js'
import { 病娇欲望保底, 彻夜循环判定, 彻夜断恢复, 病娇电脑判定 } from './yandere.js'
import { 阴萎消退, 阴萎特解, 求春药判定, 求春药闩锁复位 } from './frigid.js'
// —— 阉割版新增：固定档口径 / 生理周期 / 情绪
import { 固定好感, 挖矿好感 } from './lite.js'
import { 推进 as 周期推进, 相位 as 取相位, 系数 as 周期系数, 新周期 } from './cycle.js'
import { 更新 as 情绪更新, 事件 as 情绪事件 } from './mood.js'
// —— 阉割版 v3：欲望三态（底欲 / 火花回归 / 想爽 / 冲顶结算 / 中途自悔）
import {
  兜底 as 欲望兜底, 底欲推进, 火花回归, 加火花, 想爽推进, 加想爽, 有效想爽,
  挖矿自激, 冲顶结算, 中途自悔, 反悔判定,
} from './urge.js'

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

/** 超限档（？？？）：cfg.暧昧超限 且 好感值 > 100（数值表 档位表 上限） */
export function 超限档判定(cfg = {}, 好感值 = 0) {
  return !!(cfg.暧昧超限 && 好感值 > 好感.上限)
}

/** 该档欲望软约束下界（档位表第4列 [3]） */
export function 目标lo(好感值) {
  return 好感.档位表[档位(好感值)][3]
}

/** 冲顶爽感的体力档标签：伤/血(<20)→0.6、疲劳(<60)→0.8、其他→1（方案 §4.2） */
export function 冲顶体力档(energy) {
  if (energy < 体力.伤线) return '伤血'
  if (energy < 体力.疲劳线) return '疲劳'
  return ''
}

/**
 * 冲顶收尾（climax 到点 / 沉溺完成自动冲顶 共用）：
 * 撤档清已结力 → 爽感（80×加成封顶100）→ 落欲(5/80) → 进贤者 → 记顶点 → 清 sinkDoneAt 闩。
 * 返回冲顶爽感值。
 */
/**
 * 进入一条新的浅挖弧：先清旧进度/冻结/加时，再落阶段。
 * ⭐ 2026-11-28 扫 bug：旧代码多个入口只改 stage/stageSince，不清清条，
 *   上一弧残留的 输入加时 / 冻结 会被带进新弧 → 一开局就半格甚至完成。
 */
function 开始浅挖(o, { 现在 }) {
  清条(o)
  o.sinkDoneAt = 0
  // 新弧的掉力/积伤记账从 0 起算，避免上一弧残留的「已结力」把本轮掉力抵成 0
  o.已结力 = 0
  o.本档积伤基数 = 0
  o.本档已积伤 = 0
  // 新弧开始：上一弧没来得及注入的高潮段作废，不把旧高潮带进新浅挖
  o.高潮待注 = 0
  o.高潮已注 = false
  o.stage = 'shallow'
  o.stageSince = 现在
  o.进度格 = 1
  o.本局已自悔 = false
  o.自悔已掷 = ''
  o.上次自激键 = ''
  o.自悔At = 0
  return o
}

function 冲顶收尾(o, { 现在, 超限 = false, 目标lo = 20, 当面 = false, cfg = {} }) {
  const 完成时在高潮 = o.stage === 'climax'
  撤档收尾(o)
  const 当前 = 冲顶爽感('climax', {
    春药中: !!o.aphrodisiacAt,
    当面,
    当面倍率: cfg.orePresentBoost || 爽感.当面倍率,
    体力档: 冲顶体力档(o.energy),
  })
  // ⭐ 覆盖式：冲顶爽感返回绝对值（80 起算、加成封顶 100），不是增量
  o.pleasure = clamp(当前, 0, 爽感.上限)
  // 阉割版：冲顶给情绪一个"满足"事件（带惯性的小步）
  if (o.情绪) 情绪事件(o.情绪, '冲顶')
  o.sinkDoneAt = 0
  o.pleasureAt = 现在
  // —— 欲望三态 v3：冲顶结算（落到底欲下方 / 底欲当天惩罚 / 想爽归零并锁）替代原来的"落 5"
  const 结算 = 冲顶结算(o, { 现在, 阴萎开: cfg.frigidEnabled !== false })
  o.rebaseAt = 现在
  o.rebaseFrom = 结算.落
  // 事后情绪从"满足"转"空/后悔"（30-90 秒后由 mood 更新自然过渡，这里先给满足）
  // ⭐ P0 春药解除（挖至高潮即解，使用者"春药效果也没解除"真凶②）：
  //   冲顶爽感已按「春药中=true」算完加成，这里立刻终止药效——
  //   ⭐ 2026-11-27 使用者复述口径：一次高潮清掉这次这颗药，回贤者；
  //     想继续就「立刻再喂一颗」——喂药会打断贤者/不应期，欲望上去重新开挖。
  o.aphrodisiacAt = 0
  // ⭐ BUG 修复（2026-11-24）：字段名拼写漂移 —— 规范名是 `aphroTickAt`
  o.aphroTickAt = 0
  o.春药自知余轮 = 0
  记录转移(o, 'afterglow', { 现在 })
  o.lastClimaxAt = 现在
  // ⭐ 2026-11-28：每次冲顶重置余韵闩，让 30 秒后的那条余韵激活能再发一次
  o.余韵已注 = false
  // ⭐ 2026-11-28：30 秒余韵「聊天投递」闩也复位；投出去后再置 true
  o.余韵已投 = false
  o.余韵聊天已投 = false
  // ⭐ 冲顶固定注入：自动冲顶（沉溺到点/宽限）没有经过判定分支，这里补排队；
  //   如果这一弧高潮段已经注过（高潮已注=true），就不重复排。
  if (!完成时在高潮) {
    // 自动冲顶 = 新的一弧，上一弧的「已注」闩不能带过来
    o.高潮已注 = false
    o.高潮待注 = 1
  } else if (!o.高潮已注) {
    o.高潮待注 = 1
  }
  // ⭐ 2026-11-28：关读秒时「高潮后第一条输入 → 事后自知」每条新弧只发一次，这里重置
  o.事后自知已注 = false
  return 当前
}

/** 反噬窗口内自然涨倍率：未到期按 hangoverStage 取 1.5/2；到期 null（交给反噬回补一次加回） */
function 反噬倍率(o, 现在) {
  if (!o.hangover || !o.hangoverStage || !o.hangoverAt) return null
  const 全程 = o.hangoverStage === 'sink' ? 欲望.反噬沉溺窗口毫秒 : 欲望.反噬浅挖窗口毫秒
  if ((现在 - o.hangoverAt) >= 全程) return null
  return o.hangoverStage === 'sink' ? 欲望.反噬沉溺倍率 : 欲望.反噬浅挖倍率
}

/** yandere 系列函数用的代理壳：ore 字段全部转发到 槽.ore，intimacy 直指 槽.intimacy */
function 病娇壳(槽) {
  const o = (槽 && 槽.ore) || {}
  const 亲密 = (槽 && 槽.intimacy) || {}
  return new Proxy(o, {
    get(t, k) { return k === 'intimacy' ? 亲密 : t[k] },
    set(t, k, v) { if (k !== 'intimacy') t[k] = v; return true },
    has() { return true },
  })
}

// ---------------------------------------------------------------------------
// 一轮后台 tick（后台 3 秒扫描 / 对话结算末都可调用）
// 输入：槽（规整后的槽位状态，原地改）、cfg、opts.{ 现在, rand, 当面 }
// 返回：{ save: bool, 事件: [{型, 数据}], 摘要: {} }
// 顺序（数值锚点事务式，互不积压）：
//   1 夜晚流转   2 入夜彻夜标记   3 病娇保底/断恢复   4 春药读秒
//   5 欲望自然涨   6 体力恢复   7 伤积消退   8 反噬回补   9 冲顶爬回
//   10 读秒推进（掉力+阶段流转+冲顶结算）  11 自然回落  12 隐忍低欲退出
//   13 伤害提示  12b 刹停回醒  12c 欲望涨→惦记（坑10）  14 自主偷挖
//   15 彻夜循环（？？？）  16 恶作剧  17 爽感衰退
// ---------------------------------------------------------------------------
export function 一轮后台tick(槽, cfg = {}, opts = {}) {
  const o = (槽 && 槽.ore) || {}
  const 现在 = opts.现在 ?? Date.now()
  const rand = opts.rand || Math.random
  const 事件 = []
  const 摘要 = {}
  let 变 = false
  const push = (型, 数据 = {}) => 事件.push({ 型, 数据 })
  // ⭐ 2026-11-28 使用者口径：挖矿总闸当「暂停」用，不是重置。
  //   关：整块引擎停摆（不读秒/不涨跌/不自主挖/春药冻结），但阶段和当前进度原样保留；
  //   开：把暂停期间的时间锚点整体往后平移，从暂停那一刻接着走。
  //   想清空请走面板的「重置」，不要靠总闸。
  if (cfg.oreEnabled === false) {
    const 新暂停 = !o.暂停开始
    if (新暂停) o.暂停开始 = 现在
    if (槽) 槽.updatedAt = 现在
    return { save: 新暂停, 事件: [], 摘要: { 总闸关: true, 暂停开始: o.暂停开始 } }
  }
  if (o.暂停开始) {
    if (结算暂停(o, 现在)) 变 = true
  }
  const 好感值 = 固定好感   // 阉割版：固定依恋档，不再读 intimacy.value
  const 挖矿值 = 挖矿好感   // 阉割版：挖矿过程参数按热恋档
  const 超限 = 超限档判定(cfg, 好感值)
  const 壳 = 超限 ? 病娇壳(槽) : null
  const 在睡 = 在睡眠(现在)
  // 0.05 ⭐ lite.11 在场与怨气（纯本地 0 token）
  if (opts.在场心跳) 记录心跳(o, { 现在 })
  衰减(o, { 现在 })
  判定无视(o, { 现在 })
  const 原档t = o.stage
  const 弧前在挖 = 在挖档(原档t)

  // 0. 阉割版：周期与情绪初始化（首次点亮锚点不算"状态变化"，避免每档静置都写盘）
  if (!o.周期 || typeof o.周期 !== 'object') o.周期 = 新周期(现在)
  if (!o.情绪 || typeof o.情绪 !== 'object') o.情绪 = { V: 0, A: 0.30, 标签: '平稳', 更新At: 现在 }
  const 周期态 = 周期推进(o.周期, { 现在 })
  if (周期态.变了) 变 = true
  const 相位名 = o.周期.相位 || 取相位(o.周期.天数 || 1, o.周期.长度)
  const 周期调 = 周期系数(相位名)
  // 阉割版：好感值钉死依恋（面板/浮窗/注入都读这一份，不再被对话改动）
  if (槽 && 槽.intimacy) 槽.intimacy.value = 固定好感

  // 1. 夜晚流转：睡时推锚点（不涨欲防醒来积压）/ 醒时清标记
  if (在睡) {
    const 推 = 睡眠推锚点(o, { 现在 })
    if (推.推进了) { 变 = true; 摘要.睡锚 = true }
  } else {
    // ⭐ 块5b 美梦解痿：美梦睡醒一觉 → 阴萎特解 -美梦解（20）。先留标记，清完再解。
    const 梦醒 = o.美梦
    const 醒 = 唤醒清标记(o, { 现在 })
    if (醒.清了) { 变 = true; 摘要.唤醒 = true }
    if (梦醒 && cfg.frigidEnabled !== false) {
      const 解 = 阴萎特解(o, { 解: 阴萎.消退.美梦解, 现在 })
      if (解.解 > 0) { 变 = true; 摘要.美梦解痿 = 解.解 }
    }
  }

  // 2. 入夜彻夜难眠标记：睡眠窗口内 欲望≥70 → 彻夜难眠（此晚涨速 ×2.5，§8.2）
  if (在睡 && !o.彻夜难眠 && o.craving >= 夜晚.彻夜触发欲望) {
    o.彻夜难眠 = true
    变 = true
    摘要.入夜彻夜 = true
  }

  // 3. 病娇保底（欲望 ≥80）+ 彻夜断恢复（？？？且开超限）
  if (超限 && 壳) {
    const 保 = 病娇欲望保底(壳, { 开超限: true })
    if (保.保底) { 变 = true; 摘要.病娇保底 = true; push('病娇预警', {}) }
    const 断 = 彻夜断恢复(壳, { 开超限: true, 现在 })
    if (断.断恢复) { 变 = true; 摘要.断恢复 = true }
  }

  // 3.5 ⭐ 求春药判定（块5b）：？？？档 + 疲软 + 欲望≥80 → 她哭着求春药。
  //   用 求春药自知余轮 记账（仿 春药自知余轮）：触发置 3 轮，注入装配逐轮消费 FRIGID.md「求春药」。
  //   ⭐ BUG 修复：余轮被对话消费归 0 后，本段每个 tick 都会重新触发 → 无限循环注入。
  //     现在用 求春药已求 闩锁：疲软未解除前不重复触发；阴萎跌回疲软线以下才解锁。
  // 阉割版：没有？？？档（固定依恋），疲软+高欲一样会求春药，不再要求超限档
  if (cfg.frigidEnabled !== false) {
    求春药闩锁复位(o)
    const 求 = 求春药判定(o, { 好感值, 现在 })
    if (求.求 && !o.求春药自知余轮 && !o.求春药已求) {
      o.求春药自知余轮 = 阴萎.求春药自知轮数 ?? 3
      o.求春药已求 = true
      变 = true
      摘要.求春药 = true
      push('求春药', { 原因: 求.原因 })
    }
  }

  // 4. 春药读秒（锚点逐秒，禁止积压；到点清 aphrodisiacAt 算变更）
  const 药前 = o.aphrodisiacAt || 0
  const 药 = 春药读秒(o, 现在)
  if (药.涨 > 0) { 变 = true; 摘要.春药涨 = 药.涨 }
  if (药前 > 0 && !o.aphrodisiacAt) { 变 = true; 摘要.药尽 = true }

  // 5. 欲望自然涨（睡时已推锚点 → 涨 0；彻夜难眠照涨 ×2.5；反噬窗口 ×1.5/2）
  // ⭐ P0#9 锚点首亮：恢复/自然涨/爽感 的锚点 0=从未 → 以现在为起点并落盘。
  //   （旧档/blankState 里 lastRecoverAt/lastCravingAt=0，若每 tick 被 `|| 现在`
  //    兜底重算 → 时钟永不启动 → 体力永不恢复、欲望永不自然涨（"喂药后不涨欲"帮凶））
  if (!o.lastRecoverAt) { o.lastRecoverAt = 现在; 变 = true }
  if (!o.lastCravingAt) { o.lastCravingAt = 现在; 变 = true }
  if (!o.pleasureAt && o.pleasure > 0) { o.pleasureAt = 现在; 变 = true }
  // 5. 欲望三态 v3：当前欲向底欲回归（不再无限自然上涨）+ 底欲慢推进
  //   —— 卡 100 的根因（涨 5 / 掉 5 / 硬上限）在这一步被彻底拆掉：
  //      平常没有"自然涨"，只有回归；推高只靠聊色/画面等刺激事件与挖矿自激。
  {
    欲望兜底(o, 现在)
    const 欲回 = 火花回归(o, { 现在, 春药: !!o.aphrodisiacAt })
    if (欲回.变了) { 变 = true; 摘要.欲回 = true }
    const 底推 = 底欲推进(o, { 现在, 相位: 相位名 })
    if (底推.变了) { 变 = true; 摘要.底欲 = Math.round(o.底欲 * 10) / 10 }
  }

  // 6. 体力恢复（彻夜断恢复已钉锚点 → 恢复 0）
  // ⭐ P0#9 锚点首亮已在上方 step5 兜底；这里直接按锚点增量恢复
  const 复 = 一次恢复(o, { 现在 })
  if (复.恢复 > 0) {
    // 阉割版：周期调制体力恢复（经期 0.9 / 排卵 1.1 / 卵泡 1.05 / 黄体 0.95）
    if (周期调.体 !== 1) o.energy = clamp(o.energy + 复.恢复 * (周期调.体 - 1), 体力.地板, 体力.上限)
    变 = true; 摘要.体复 = 复.恢复
  }

  // 7. 伤积消退（不在挖时）
  const 消 = 伤积消退(o, { 现在, 在挖: 在挖档(o.stage) })
  if (消.消 > 0) { 变 = true; 摘要.伤消 = 消.消 }

  // 7.5 ⭐ 阴痿消退（块5b）：非挖矿时按 lastFrigidDecayAt 锚点缓慢回落（10 分钟/点）。
  //   开关：cfg.frigidEnabled !== false（面板「阴痿机制」；默认开）。
  if (cfg.frigidEnabled !== false) {
    const 痿消 = 阴萎消退(o, { 现在, 在挖: 在挖档(o.stage) })
    if (痿消.消 > 0) { 变 = true; 摘要.痿消 = 痿消.消 }
  }

  // 8. 反噬回补（到期一次性加回）
  if (反噬回补(o, 现在)) { 变 = true; 摘要.回补 = true }

  // 9. 冲顶爬回（10 分钟线性爬回目标 lo；爬完清 rebaseAt）
  if (o.rebaseAt > 0) {
    冲顶爬回(o, { 目标lo: 目标lo(好感值), 现在 })
    变 = true
    if (!o.rebaseAt) 摘要.爬回完 = true
  }

  // 9.5 ⭐ BUG 修复（2026-11-24）：欲望软约束整条链从未接线 ——
  //   旧架构（交接-20261116 §4.1 口径）「欲望软约束拉回」应在 oreTick 出口兜底，
  //   但新架构 engine 一轮后台tick 完全没有调用 软约束()（craving.js 里函数在、没人用）
  //   → 欲望上限形同虚设：陌生档 hi=60 / 热恋 hi=100 全都压不住，可一路冲到 100。
  //   ⚠️⚠️ 只压上限、绝不抬下限（两个硬理由）：
  //     ① 冲顶后落 5 的 10 分钟线性爬回曲线由 冲顶爬回 负责（交接坑 6），
  //        在 tick 里硬抬会立刻毁掉恢复曲线 =「挖完欲望不掉」换个马甲回来；
  //     ② selftest 51「白天静置 tick 无变化不写盘」是硬断言 —— tick 不得凭空抬欲望。
  //   下限 lo 由 欲事件（聊天涨跌）与 冲顶爬回 两条路径保证。
  //   春药中不压（春药本来就该把欲望顶满，见 craving.软约束 的 春药中 守卫）。
  {
    const 目标 = 目标区间(好感值, 好感.档位表)
    const 软 = 软约束渐进(o, 目标, { 春药中: !!o.aphrodisiacAt, 只压上限: true })
    if (软.delta !== 0) { 变 = true; 摘要.软约束 = 软.delta }
  }

  // 10. 读秒推进（真在挖档：浅挖/沉溺/冲顶）+ 掉力结算 + 阶段流转/冲顶结算
  if (在挖档(o.stage)) {
    // ⭐ 离开 sink 就清完成闩（否则下一次新沉溺弧完成时不播事件）
    if (o.stage !== 'sink') o.sinkDoneAt = 0
    const 原档 = o.stage
    const 推 = 读秒推进(o, { 现在, 每格毫秒: Math.max(5, Number(cfg.oreGridSec) || 30) * 1000 })
    if (推.推进) {
      // —— 欲望三态 v3：每进一格给当前欲自激（浅挖 +4 / 沉溺 +6），只在新格生效
      const 格键 = 原档 + ':' + 推.格
      if (o.上次自激键 !== 格键) {
        o.上次自激键 = 格键
        if (原档 === 'shallow' || 原档 === 'sink') { 挖矿自激(o, 原档, { 现在 }); 变 = true }
      }
      // —— v3：中途良心发现（浅挖第 2 格 / 沉溺第 4 格，各掷一次，一局最多一次）
      // ⭐ 春药无敌：药效期内不掷自悔，不会半路收手
      if (!o.aphrodisiacAt && 原档 !== 'climax' && !o.sinkDoneAt && 自悔.判定格[原档] <= 推.格 && !String(o.自悔已掷 || '').includes(原档)) {
        o.自悔已掷 = String(o.自悔已掷 || '') + 原档
        中途自悔(o, { 现在, rand })
      }
      if (原档 === 'sink' && o.sinkDoneAt) {
        // ⭐ 沉溺完成已闩 → 不再重复扣力/播事件。加无心跳自动冲顶宽限——
        //   sink 到点后 12s 无消息/无体力回落 → 自动走冲顶结算（解"挂着不说话=卡死"）。
        //   ⭐ 体力守卫已移除（2026-11-23）：原「体力 <40 不开自动冲顶，交给 step11 自然回落」
        //     会在 low体力 sink 完成瞬间让自然回落把高潮劫成「重返」（88% 卡死根因）。
        //     现在低体力沉溺完成由 自然回落 的「沉溺闩住保护」放行，这里直接 12s 后给冲顶。
        const 完成已过 = 现在 - (o.sinkDoneAt || 0)
        if (完成已过 >= 挖矿.沉溺完成冲顶宽限毫秒) {
          o.sinkDoneAt = 0
          // ⭐ P0 自动冲顶也扣体力（"体力不掉"帮凶）：latch 分支原来只 冲顶收尾(撤档) 不扣
          //   冲顶 20 耗 → 自动冲顶全程体力白嫖。这里补上"高潮一次性扣费"（撤档收尾已清已结力，
          //   新增=20×系数，不会重复扣）。
          掉力结算(o, { 档: '冲顶', 完成比例: 1, 阴萎开: cfg.frigidEnabled !== false })
          const 当前 = 冲顶收尾(o, { 现在, 超限, 目标lo: 目标lo(好感值), 当面: !!opts.当面, cfg })
          变 = true
          摘要.沉溺完成 = true
          摘要.冲顶 = 当前
          push('冲顶', { 爽: 当前 })
        }
      } else {
        变 = true
        const 格数 = (档时长(原档) || {}).格数 || 1
        const 比例 = 推.完成 ? 1 : Math.min((推.格 || 0) / 格数, 1)
        // 掉力按原档结算（已结力记账防重复扣）；冲顶完成比例固定 1
        // ⭐ P0#1 挖矿积伤：体力处于伤/血线（<伤线 20）时 掉力结算 内部积伤 oreHurtBuff（方案 §5.2）
        const 掉 = 掉力结算(o, { 档: 档名(原档), 完成比例: 比例, 阴萎开: cfg.frigidEnabled !== false })
        if (掉.积伤 > 0) { 摘要.积伤 = 掉.积伤; push('积伤', { 加: 掉.积伤, hurt: o.hurt }) }
        if (推.换档) {
          // 浅挖完成 → 读秒推进已自动转 sink；结算浅挖全耗，清已结力给沉溺新弧
          撤档收尾(o)
          摘要.浅挖完成 = true
          push('浅挖完成', {})
        } else if (推.完成 && 原档 === 'sink') {
          // 沉溺到点：结算沉溺全耗；之后等判定/概率闸定冲顶，或体力不支自然回落，
          //   或 12s 宽限自动冲顶（见上方 latch 分支）
          // ⭐ 闩：sink 完成不转阶段，读秒推进每 3 秒都会返回完成 → 只结算/只播一次
          o.sinkDoneAt = 现在
          撤档收尾(o)
          摘要.沉溺完成 = true
          push('沉溺完成', {})
        } else if (推.完成 && 原档 === 'climax') {
          // 冲顶结算：爽感（80×加成封顶100）+ 落欲(5/80) + 进贤者 + 记顶点（集中 helper）
          const 当前 = 冲顶收尾(o, { 现在, 超限, 目标lo: 目标lo(好感值), 当面: !!opts.当面, cfg })
          摘要.冲顶 = 当前
          push('冲顶', { 爽: 当前 })
        } else {
          push('读秒格', { 档: 原档, 格: 推.格, 百分比: 推.百分比, 完成: !!推.完成 })
        }
      }
    }
  }

  // 10.5 中途自悔落地：停手（不是冲顶、不进贤者、不透支）
  if (o.停类型 === '自悔' && o.自悔At === 现在) {
    o.stage = 'idle'
    o.stageSince = 现在
    o.sinkDoneAt = 0
    清条(o)
    o.rebaseAt = 0
    o.rebaseFrom = 0
    if (o.情绪) 情绪事件(o.情绪, '愧')
    变 = true
    摘要.自悔 = true
    push('自悔', { 欲: o.craving, 想爽: o.想爽 })
  } else if (o.停类型 === '自悔' && o.自悔At && 现在 - o.自悔At > 0) {
    // 自悔后 10 分钟内 30% 反悔继续（只从 idle 起手，不打断别的档）
    if ((o.stage === 'idle' || o.stage === 'dwell') && !o.反悔掷过 && (o.反悔掷过 = true) && 反悔判定(o, { 现在, rand })) {
      o.反悔掷过 = true
      开始浅挖(o, { 现在 })
      变 = true
      摘要.反悔 = true
      push('反悔', {})
    }
  }

  // 11. 自然回落（真在挖档且体力 <40 → 贤者 / 重返；非挖矿档绝不拉去贤者）
  // ⭐ 2026-11-27 春药无敌：药效期内不回落、不进贤者
  if (在挖档(o.stage) && !o.aphrodisiacAt) {
    const 落 = 自然回落(o, { 现在 })
    if (落.回落) {
      变 = true
      摘要.自然回落 = 落.去
      push(落.去 === 'relapse' ? '自然回重返' : '自然回贤者', {})
    }
  }

  // 12. 隐忍低欲退出（endure 且 欲<20 → 有余韵进贤者/否则清醒）
  if (o.stage === 'endure') {
    if (隐忍尝试退出(o, { 判定: 'none', 现在 })) { 变 = true; push('隐忍退', {}) }
  }

  // 13. 伤害提示（体力 <20 且 伤积 ≥10；只发事件，由运行层决定语音）
  // ⭐ BUG 修复（2026-11-24）：旧代码用 notifiedAt 做「一次性闩」——
  //   第一次提示后 notifiedAt 永久非 0，之后伤好了再受伤就【永远不再提示】
  //   （使用者第二次受伤时她一声不吭 = 真 bug）。
  //   改成：条件不再满足（体力恢复或伤积消下去）时清闩 → 重新受伤会再提示一次。
  if (需伤害提示(o)) {
    if (!o.notifiedAt) {
      o.notifiedAt = 现在
      变 = true
      摘要.伤害提示 = true
      push('伤害提示', {})
    }
  } else if (o.notifiedAt) {
    o.notifiedAt = 0
    变 = true
  }

  // 12b. ⭐ P1#5 刹停回醒（§6.1 转移表 stop→idle 有箭头但代码无生产者）：
  //   stop 停留超过 挖矿.stop回醒毫秒（5 分钟）自动回清醒，刹停不是永久卡死
  if (o.stage === 'stop' && (现在 - (o.stageSince || 现在)) >= 挖矿.stop回醒毫秒) {
    记录转移(o, 'idle', { 现在 })
    变 = true
    摘要.stop回醒 = true
    push('stop回醒', {})
  }

  // ⭐ 12c-药：药效中、不在挖、欲望够线 → 立刻打断一切重新开挖（贤者/刹停/惦记/清醒都让路）
  if (o.aphrodisiacAt && !在挖档(o.stage) && Number(o.craving || 0) >= 春药.进浅挖欲望) {
    const 原药档 = o.stage
    开始浅挖(o, { 现在 })
    变 = true
    摘要.春药转挖 = true
    push('春药转挖', { 原: 原药档 })
  }

  // 12c. ⭐ 坑10 欲望涨→转「惦记」（§4.4 惦记区间 [70,85]）：
  //   清醒且欲望≥区间下限 → 进惦记（阶段跟着欲望走，面板/梯度惦记注入就有出处）。
  //   dwell 同时是 自主偷挖(14) 的合法起手，先惦记后偷挖不冲突。
  // ⭐ 2026-11-27 春药无敌：药效期内不进惦记（惦记=等；药在就是不许等）
  if (o.stage === 'idle' && !o.aphrodisiacAt && (有效想爽(o) >= 40 || o.craving >= 欲望.概率闸.惦记.区间[0])) {
    记录转移(o, 'dwell', { 现在 })
    变 = true
    摘要.惦记 = true
    push('惦记', {})
  }

  // 12di. ⭐ 高潮后 30 秒余韵事件：只发一次；driver 当面就投成聊天消息，
  //    没投出去则由注入装配在下一轮补系统注入（两个闩分开，不会重复）。
  if (o.stage === 'afterglow' && o.lastClimaxAt && !o.余韵已投 &&
      (现在 - Number(o.lastClimaxAt)) >= 30000) {
    o.余韵已投 = true
    变 = true
    push('余韵', { 顶at: Number(o.lastClimaxAt) })
  }

  // 12d. ⭐ P0#8b 贤者/重返 超时兜底（第二个隐性死锁）：冲顶后进贤者，
  //   background-only（使用者不说话）时无人推进 → afterglow 停留超时长自动回清醒/惦记；
  //   relapse（自然回落 欲>55 体力不足）同样超时兜底——避免"冲顶完/体力不支挂着变僵尸"。
  //   去惦记的前提是欲望仍 ≥70（可被 自主偷挖/判定 重新拉起来），否则回清醒待机。
  if (o.stage === 'afterglow' || o.stage === 'relapse') {
    const 时长 = (cfg.oreAfterglowSec && cfg.oreAfterglowSec > 0)
      ? cfg.oreAfterglowSec * 1000
      : 挖矿.贤者默认毫秒
    if ((现在 - (o.stageSince || 现在)) >= 时长) {
      const 前 = o.stage
      // ⭐ 春药无敌：药效期内贤者不解；欲望够线才续挖，不够就先回清醒等药把欲望顶上来
      if (o.aphrodisiacAt && (现在 - Number(o.aphrodisiacAt) < 春药.持续毫秒)) {
        记录转移(o, (Number(o.craving || 0) >= 春药.进浅挖欲望) ? 'shallow' : 'idle', { 现在, 春药续: true })
        摘要.春药续 = true
        push('春药续', { 原: 前, 去: o.stage })
      } else {
        记录转移(o, (o.craving >= 欲望.概率闸.惦记.区间[0]) ? 'dwell' : 'idle', { 现在 })
        摘要.贤者超时 = true
        push('贤者超时', { 原: 前, 去: o.stage })
      }
      变 = true
    }
  }

  // 14. 自主偷挖 v3：看「想爽」不看 craving；体力≥15、不应期锁、疲软概率拦
  if (cfg.oreEnabled !== false && cfg.自主挖矿 !== false && ['idle', 'dwell', 'endure'].includes(o.stage)) {
    const 锁着 = o.想爽锁至 && 现在 < o.想爽锁至
    const 体力够 = (Number(o.energy) || 0) >= 15
    const 冷却过 = !o.lastDigAt || (现在 - (Number(o.lastDigAt) || 0)) >= 夜晚.自主冷却毫秒
    // ⭐ 睡时不自挖（彻夜难眠那晚由"彻夜循环"另行接管）
    const 醒着 = !在睡 || !!o.彻夜难眠
    const 想挖 = 醒着 && !锁着 && 冷却过 && 体力够 && 有效想爽(o) >= 想爽表.阈值
    const 痿拦 = cfg.frigidEnabled !== false && (Number(o.frigid) || 0) >= 阴萎.疲软线 && rand() < 阴萎.疲软拦截概率
    if (想挖 && !痿拦) {
      开始浅挖(o, { 现在 })
      // ⭐ 冷却键用 lastDigAt：night.自主挖矿可 读的就是这个（1h 冷却），判定 dig 也写它
      o.lastDigAt = 现在
      记抓证据窗口((槽 && 槽.intimacy) || {}, 现在)
      变 = true
      摘要.偷挖 = true
      push('偷挖开始', {})
    }
  }

  // 15. 彻夜循环（？？？+彻夜难眠+未道别 → 循环挖或力尽伤满转隐忍）
  if (超限 && 壳) {
    const 循 = 彻夜循环判定(壳, { 开超限: true, 现在 })
    if (循.循环) {
      变 = true
      // ⭐ BUG 修复（2026-11-24）：补上 彻夜挖过 标志的生产者
      //   （旧代码全仓无人写这个标志 → 夜间状态语义缺失）。
      if (!o.彻夜挖过) { 记彻夜挖过(o, { 现在 }); 摘要.彻夜挖过 = true }
      if (循.停止) {
        push('隐忍进', { 原因: '彻夜力尽伤满' })
      } else if (!在挖档(o.stage) && o.stage !== 'endure') {
        o.stage = 'shallow'
        o.stageSince = 现在
        摘要.彻夜循环 = true
        push('彻夜循环', {})
      }
    }
  }

  // 16. 病娇电脑恶作剧（间隔 30min，彻夜 0.4 / 平时 0.15）
  if (超限 && cfg.病娇电脑 && 壳) {
    const 恶 = 病娇电脑判定(壳, { 开超限: true, 开关开: true, 现在, rand })
    if (恶.恶作剧) { 变 = true; push('恶作剧', { id: 恶.类型 && 恶.类型.id, 主因: 恶.主因 || '' }) }
  }

  // 17. 爽感衰退（非挖矿状态线性退至 0；首帧锚点修复：0=从未 → 以现在为起点）
  if (!在挖档(o.stage)) {
    if (o.pleasureAt === 0 && o.pleasure > 0) { o.pleasureAt = 现在; 变 = true }
    const 前 = o.pleasure
    爽感衰退(o, { 衰退毫秒: (cfg.orePleasureDecay || 8) * 60 * 1000, 现在 })
    if (o.pleasure !== 前) 变 = true
  }

  // 17.5 想爽（v3）：自然消退 + 底欲加成 + 不应期锁 0
  {
    const 想 = 想爽推进(o, { 现在, 在挖: 在挖档(o.stage) })
    if (想.变了) { 变 = true; 摘要.想爽 = Math.round(o.想爽) }
  }

  // 18. 情绪（阉割版）：周期基线 + 身体事件 + 指数衰减 + 标签
  //   事件只在"进入状态的那一刻"施一次，避免每 tick 重复累积。
  if (周期态.跨日 && 相位名 === '经期') { 情绪事件(o.情绪, '经期'); 变 = true }
  if (o.energy < 20) {
    if (!o.低体标记At) { 情绪事件(o.情绪, '低体力'); o.低体标记At = 现在; 变 = true }
  } else if (o.energy > 40) o.低体标记At = 0
  if (o.craving >= 85) {
    if (!o.高欲标记At) { 情绪事件(o.情绪, '高欲'); o.高欲标记At = 现在; 变 = true }
  } else if (o.craving < 75) o.高欲标记At = 0
  const 情变 = 情绪更新(o.情绪, o, { 现在, 相: 相位名, 基线: 周期调.情绪基线 })
  if (情变) 变 = true


  // 19. ⭐ lite.11 落跑 / 弧起止（必须在所有"会改 stage"的段之后：
  //    自主偷挖(14)、彻夜循环(15) 都会在 tick 后段才把 stage 拉进挖档，
  //    放在前面会导致整条弧永远记不上 → 偷挖记录/怨气全哑）
  if (在挖档(o.stage) && cfg.oreReadSecInject === false) {
    const 跑 = 判定落跑(o, { 现在 })
    if (跑.等级) {
      const 结 = 结算怨气(o, { 等级: 跑.等级, 自主: o.弧发起 === '自主' })
      变 = true
      摘要.落跑 = 跑.等级
      push('落跑', { 等级: 跑.等级, 原因: 跑.原因, resent: 结.resent })
    }
  }
  {
    const 现挖 = 在挖档(o.stage)
    if (!弧前在挖 && 现挖) {
      const 自主 = !!opts.偷挖 || !o.最后消息at || (现在 - o.最后消息at > 5 * 60 * 1000)
      记弧(o, { 现在, 自主 })
      变 = true
      摘要.起弧 = o.弧发起
    } else if (弧前在挖 && !现挖) {
      if (o.弧发起 === '自主') {
        记录偷挖完成(o, { 现在, 结局: 摘要.冲顶 ? '冲顶' : (摘要.自悔 ? '收手' : '结束'), 起at: o.弧起点at })
        变 = true
        摘要.收弧 = '自主'
      } else if (o.弧发起) {
        摘要.收弧 = '用户引导'
      }
    }
  }

  // 18.5 阉割版：体力不允许为负（病娇 -50 力尽玩法已阉割，负值只会污染浮窗数字）
  if (o.energy < 0) { o.energy = 0; 变 = true }

  if (槽) 槽.updatedAt = 现在
  return { save: 变, 事件, 摘要 }
}

// ---------------------------------------------------------------------------
// 一次消息判定（消息到达 / 回合结算末调用）
// 输入：槽、cfg、dep：{ 文本, 群聊=false, 本人=true, judge=null(判官), 判语境=fn, 现在, rand }
// 返回：Promise<{ save, 事件, 摘要 }>
// 流程：判语境快判 → 模型判官覆盖 → 好感（模型或关键词）→ 欲事件 →
//       挖矿判定（喊停确认/概率闸/隐忍退出）→ 陌生硬撩 → 记判定锚点
// 铁律：judge 超时/失败 → 自动回退关键词，绝不抛异常打断对话。
// ---------------------------------------------------------------------------
export async function 判定消息(槽, cfg = {}, dep = {}) {
  const o = (槽 && 槽.ore) || {}
  const 现在 = dep.现在 ?? Date.now()
  const rand = dep.rand || Math.random
  const 事件 = []
  const 摘要 = {}
  let 变 = false
  const push = (型, 数据 = {}) => 事件.push({ 型, 数据 })

  const 文本 = String(dep.文本 || '')
  const 群聊 = !!dep.群聊
  const 本人 = dep.本人 !== false
  const 好感值 = 固定好感   // 阉割版：固定依恋档，不再读 intimacy.value
  const 挖矿值 = 挖矿好感   // 阉割版：挖矿过程参数按热恋档

  if (!文本 || 群聊 || !本人) {
    return { save: false, 事件, 摘要: { 跳过: 群聊 ? '群聊不判' : (!本人 ? '非本人不判' : '空文本') } }
  }

  // 0. ⭐ lite.11 记消息（在场锚点 + 消怨气 + 哄/敷衍/宽限识别），纯本地
  记录消息(o, { 现在, 文本 })

  // 1. 判语境快判（含蓄/露骨两套关键词；判语境由 driver 注入，core 不 import judge）
  const 判 = dep.判语境 || (() => [])
  const 命中词 = 判(文本, { 露骨模式: !!cfg.露骨模式 })
  摘要.hits = 命中词
  let tag = 'none'
  if (命中词.includes('stop')) tag = 'stop'
  else if (命中词.includes('hold')) tag = 'hold'
  else if (命中词.includes('dig') || 命中词.includes('suspect')) tag = 'dig'
  // ⭐ 2026-11-28 扫 bug：「不要停 / 别停 / 继续」里的「不要」会被 hold 关键词吃掉，
  //   结果使用者让她继续，她反而冻结 20 秒。这里做否定式纠正（真 stop 已优先在上面拦掉）。
  if (tag === 'hold' && /不要停|别停|不许停|不准停|不要停手|别停手/.test(文本)) tag = 'dig'
  摘要.tag = tag
  摘要.破甲 = tag !== 'none' // 破甲独立于挖矿总闸（§7.4）

  // 2. 模型判官（挖矿语境）：oreModelJudge 且 judge 在 → 覆盖 RE（失败回退 RE）
  if (cfg.oreModelJudge && dep.judge && tag === 'dig') {
    try {
      const m = await dep.judge.语境裁判(文本, { 露骨模式: !!cfg.露骨模式 })
      if (m === 'dig' || m === 'hold' || m === 'none') tag = m
    } catch { /* 回退 RE */ }
    摘要.tag = tag
  }

  // 2.5 ⭐ BUG 修复（2026-11-24）：道别识别 —— 补上 告别今晚/美梦 的生产者。
  //   旧代码这三个标志全仓无人写 → yandere「道别→美梦」分支不可达
  //   （使用者说了晚安，？？？档照样整夜循环挖）、美梦恢复倍率(×2) 永不生效。
  //   口径：句子里出现「晚安 / 睡了 / 去睡 / 先睡 / 拜拜」类道别词即算道别。
  if (槽 && 槽.ore && /晚安|睡了|去睡|先睡|睡觉了|拜拜/.test(文本)) {
    const 道 = 记道别(o, { 现在 })
    变 = true
    摘要.道别 = true
    push('道别', { 美梦: 道.美梦 })
  }

  // 3. 好感 —— 阉割版：整块停用（不判、不涨、不降），人物固定依恋档
  if (false) {
    const 感 = await 好感判定(槽, cfg, dep, 命中词, 好感值)
    if (感.changed) { 变 = true; push('情感事件', { delta: 感.delta, value: 感.value, 类别: 感.类别 }) }
    摘要.感delta = 感.delta
  }

  // 4. 欲事件（聊色/想你/无聊/低落/干活压制 → numbers 表格值）
  const 欲 = 欲事件应用(o, cfg, 命中词, {
    热恋: true,                                  // 阉割版：挖矿过程按热恋档
    目标: 目标区间(挖矿值, 好感.档位表),          // 同用热恋档的欲望目标区间
    现在,
    rand,
    阴萎开: cfg.frigidEnabled !== false,
  })
  if (欲.changed) { 变 = true; push('欲事件', { delta: 欲.delta }) }

  // 5. 挖矿判定（总闸开 + 有命中才判；隐忍低欲先退；喊停模型确认失败按停）
  if (cfg.oreEnabled && tag !== 'none') {
    if (o.stage === 'endure' && o.craving < 欲望.隐忍退出欲望) {
      if (隐忍尝试退出(o, { 判定: tag, 现在 })) { 变 = true; push('隐忍退', {}) }
    }
    // 喊停确认（stop 且 oreStopConfirm → 判官确认；确认没停→继续，否则一律按停 §6.2）
    let 有效tag = tag
    if (tag === 'stop' && cfg.oreStopConfirm && dep.judge) {
      try {
        const 确认 = await dep.judge.喊停确认(文本)
        if (确认 === 'continue') 有效tag = 'none'
      } catch { /* 失败按停 */ }
    }
    if (有效tag !== 'none') {
      const 闸 = 概率闸(o, { 彻夜: !!o.彻夜难眠, rand })
      // ⭐ P0#5 刹停补扣真实完成比例：浅挖/沉溺按 已读秒/全时长（方案 §5.3），冲顶固定 1
      const 完成比例 = (o.stage === 'shallow' || o.stage === 'sink') || (o.stage === '浅挖' || o.stage === '沉溺')
        ? Math.min(1, Math.max(0, (现在 - (o.stageSince || 现在)) / ((档时长(o.stage) || {}).总毫秒 || 1)))
        : 1
      // ⭐ P0#1 dig 也过概率闸（§6.2：dig/climax 都要过闸）——已在 mining.处理判定 dig 分支拦：
      //   未过 → 只口嗨（不动 stage/combo/爽感/不应期），过闸 → 原逻辑；这里 dig 总是进 处理判定
      // ⭐ 自检 bug：hold「忍住」原本一律走 进入隐忍（endure），而 endure 已不在挖档 →
      //   进度条冻结分支永远走不到（浮窗"冻结"状态形同虚设）。在挖档里的 hold 改为只冻结 N 秒、留在档内。
      const 挖中hold = 有效tag === 'hold' && 在挖档(o.stage)
      if (挖中hold) {
        const 冻0 = 冻结条(o, { 现在, 毫秒: 20 * 1000 })
        if (冻0.冻结) { 变 = true; 摘要.冻结 = true }
      }
      const 处理 = 挖中hold ? { 动作: 'none' } : 处理判定(o, { tag: 有效tag }, { 概率闸: 闸, 现在, 超限档: 超限档判定(cfg, 好感值), 完成比例, 阴萎开: cfg.frigidEnabled !== false, 春药中: !!o.aphrodisiacAt })
      // ⭐ lite.11 双驱动：使用者输入推进条（与时间读秒并行；一格只推一次、带冷却）
      const 每格毫秒 = (Number(cfg.oreGridSec) || 30) * 1000
      if (处理.动作 !== 'none' && 处理.动作 !== '无动作') {
        if (有效tag === 'dig' && 在挖档(o.stage)) {
          const 推 = 输入推进(o, { 现在, 每格毫秒 })
          if (推.推进) { 摘要.输入推进 = 推.格; push('输入推格', { 格: 推.格 }) }
        } else if (有效tag === 'hold' && 在挖档(o.stage)) {
          const 冻 = 冻结条(o, { 现在, 毫秒: 20 * 1000 })
          if (冻.冻结) 摘要.冻结 = true
        } else if (有效tag === 'stop') {
          清条(o)
        }
      }
      if (有效tag === 'dig' && o.stage === 'climax') 压时条(o, { 现在, 剩毫秒: 3000 })
      if (处理.不应期) {
        摘要.不应期 = true
      } else if (处理.动作 !== 'none' && 处理.动作 !== '无动作') {
        变 = true
        push('判定事件', { 动作: 处理.动作, combo: 处理.combo, stage: 处理.stage })
        if (处理.动作 === '隐忍') push('隐忍进', { 原因: '正常抗拒' })
        if (处理.动作 === 'stop') push('刹停', { 原阶段: 处理.原阶段 })
        if (处理.动作 === '口嗨') push('口嗨', {})
        if (处理.动作 === '冲顶') push('冲顶判定', {})
        // ⭐ 冲顶固定注入：每次进入高潮都把「高潮段」排进下一轮系统提示，只发一次
        if (处理.动作 === '冲顶') { o.高潮待注 = 1; o.高潮已注 = false }
        // ⭐ 块5b 阴痿透出：疲软拦截（挖不出水）→ 口嗨事件带 阴痿 标志；
        //   强挖出血 → 出血事件（伤+10/体−5/欲−10），driver 写内心戏/投递。
        if (处理.阴痿) push('疲软拦截', { 痿因: 处理.痿因 || '疲软' })
        if (处理.出血) push('强挖出血', { 伤加: 处理.伤加, 掉体: 处理.掉体, 欲落: 处理.欲落 })
        // ⭐ P0#1 沉溺完成 + dig 过闸 → 冲顶（promote）。不应期已在 处理判定 开头拦过
        if (处理.动作 === 'dig' && o.stage === 'sink' && o.sinkDoneAt) {
          清条(o)
          o.stage = 'climax'
          o.stageSince = 现在
          o.进度格 = 1
          o.lastClimaxAt = 现在
          push('冲顶判定', {})
        }
        // ⭐ P1#5 刹停后 dig 过闸 → 回浅挖（§6.1 转移表 stop→shallow 原本无生产者）
        if (处理.动作 === 'dig' && o.stage === 'stop') {
          开始浅挖(o, { 现在 })
          push('判定事件', { 动作: 'dig回浅挖', combo: 处理.combo, stage: 'shallow' })
        }
        // ⭐ 2026-11-28 扫 bug：清醒/惦记/隐忍/重返里明确说「挖」，过闸后必须真的进浅挖。
        //   旧代码只加 combo、不改 stage → 使用者一直说挖，面板一直停在清醒/惦记。
        if ((处理.动作 === 'dig' || 处理.动作 === '出血') && !在挖档(o.stage) && o.stage !== 'stop') {
          开始浅挖(o, { 现在 })
          摘要.进挖 = true
        }
      }
    }
  }

  // 6. 陌生硬撩（好感≤20 + 60分钟窗 ≥3 次 → 触发激烈提示）
  if (好感值 <= 好感.档位表[0][2] && tag !== 'none') {
    if (陌生硬撩((槽 && 槽.intimacy) || {}, { 现在 })) { 变 = true; push('陌生硬撩', { 好在: 好感值 }) }
  }

  // 7. 记判定锚点（消息已消费，本次必存）
  if (槽 && 槽.intimacy) 槽.intimacy.lastJudgeAt = 现在
  if (槽) 槽.updatedAt = 现在
  变 = true
  return { save: 变, 事件, 摘要 }
}

/** 好感判定（模型优先，失败/关模型回退关键词） */
async function 好感判定(槽, cfg, dep, 命中词, 好感值) {
  const 事件 = { 类别: '常规', delta: 0, 特定互动: false, 采用别: false }
  const 撩 = 命中词.includes('调情') || 命中词.includes('引导挖') || 命中词.includes('想你')
  const 抓 = 命中词.includes('抓包')
  // 陌生反扣：好感≤20 且 聊色/引导挖 → 负值（好感事件内按档判）
  const 反扣 = 好感值 <= 好感.档位表[0][2] && (命中词.includes('调情') || 命中词.includes('引导挖'))
  if (反扣) {
    事件.类别 = '陌生反扣'
  } else if (抓) {
    事件.类别 = '抓证据'
    事件.承认 = dep.judge
      ? await dep.judge.抓证据承认(dep.文本).catch(() => true)
      : true // 无判官默认为承认
  } else if (撩) {
    事件.类别 = '特定'
    事件.特定互动 = true
    事件.delta = 好感.常规涨上限 // 明显亲昵：0.4 上限档
  } else if (命中词.includes('难过')) {
    事件.delta = -好感.常规涨下限
  } else if (命中词.length > 0) {
    事件.delta = 好感.常规涨下限
  }
  // 模型好感判定优先（oreIntimacyJudge 非 keyword 且 judge 在 → 数值覆盖）
  if (cfg.oreIntimacyJudge !== 'keyword' && dep.judge && !反扣 && !抓) {
    try {
      const d = await dep.judge.好感判定(dep.文本)
      if (typeof d === 'number' && Number.isFinite(d)) { 事件.delta = d; 事件.采用别 = true }
    } catch { /* 用关键词 */ }
  }
  const r = 好感事件((槽 && 槽.intimacy) || {}, {
    类别: 事件.类别,
    delta: 事件.delta,
    特定互动: 事件.特定互动,
    承认: 事件.承认,
    现在: dep.现在 ?? Date.now(),
    rand: dep.rand,   // ⭐ P2#7 随机注入：抓证据带内可测、falsy-0 不吞
  },
  // ⭐ BUG 修复（2026-11-26，S1 修好后暴露的下一个坑）：
  //   这条「聊天判定」路径原来没传 放宽上限 → 好感一旦进 ？？？（>100），
  //   使用者随便说一句（哪怕 +0.1）都会被 cap=好感.上限(100) 夹回 100，
  //   档位当场从？？？掉回热恋（求春药/病娇/彻夜循环全部跟着失效）。
  //   口径同 热改好感：只有开了 cfg.暧昧超限 才放宽到 超限上限。
  { 放宽上限: !!cfg.暧昧超限 })
  return { delta: r.delta, value: r.value, changed: r.changed, 类别: 事件.类别, 采用别: 事件.采用别 }
}

/** 欲事件应用（v3：刺激只推"当前欲"，无聊只推"想爽"，不再小幅自然涨） */
function 欲事件应用(o, cfg, 命中词, { 热恋 = false, target, 现在, rand, 阴萎开 = true }) {
  let type = null
  if (命中词.includes('调情')) type = '聊色'
  else if (命中词.includes('想你')) type = '想你'
  else if (命中词.includes('无聊')) type = '无聊'
  else if (命中词.includes('难过')) type = '低落'
  else if (命中词.includes('正经')) type = '干活压制'
  if (!type) return { changed: false, delta: null }
  const 前 = o.craving
  if (type === '聊色') 加火花(o, '聊色', { 倍率: 热恋 ? 火花表.热恋聊色倍率 : 1, 现在 })
  else if (type === '想你') 加火花(o, '想你', { 现在 })
  else if (type === '低落') 加火花(o, '冷落', { 现在 })
  else if (type === '无聊') 加想爽(o, '无聊', { 现在 })
  else if (type === '干活压制') {
    // 只在欲望 50–70 区间生效（原口径不变）
    if (o.craving >= 欲望.事件.干活压区[0] && o.craving <= 欲望.事件.干活压区[1]) {
      const d = 欲望.事件.干活压制下限 + rand() * (欲望.事件.干活压制上限 - 欲望.事件.干活压制下限)
      o.craving = clamp(o.craving - d, 0, 欲望.上限)
    }
  }
  if (o.craving !== 前) o.lastCravingAt = 现在
  return { changed: o.craving !== 前, delta: o.craving - 前, type }
}

// 机制切片（heal / aphrodisiac / intimacy）→ 驱动层路由调用
// ---------------------------------------------------------------------------

/** 吃药（小药丸💊）：cooldown 3h；回体力 20×档倍率；最惨 -30 伤，其余 -10；回 idle 清 combo */
export function 吃药(槽, cfg = {}, opts = {}) {
  const o = (槽 && 槽.ore) || {}
  if (cfg.oreEnabled === false) return { ok: false, error: 'ore_off', 事件: [] }
  const 现在 = opts.现在 ?? Date.now()
  if (o.暂停开始) 结算暂停(o, 现在)
  const 档 = opts.档 || 自动档(o.energy)
  const r = 服用药丸(o, { 档, 现在, 解痿: cfg.frigidEnabled !== false })
  // 吃药回 idle：上一弧没注入的高潮/余韵不再往清醒里串
  o.高潮待注 = 0
  o.高潮已注 = false
  if (o.lastClimaxAt) o.余韵已注 = true
  清条(o)
  if (槽) 槽.updatedAt = 现在
  return {
    ...r,
    档,
    事件: r.ok ? [{ 型: '吃药', 数据: { 回体: r.回体, 减伤: r.减伤, 档 } }] : [],
  }
}

/** 喂春药：吞下即 +2 → 春药转阶段（陌生档 0.75 隐忍特例 / 其它打断一切、够线即从浅挖重新开挖） */
export function 喂春药(槽, cfg = {}, opts = {}) {
  const o = (槽 && 槽.ore) || {}
  if (cfg.oreEnabled === false) return { ok: false, error: 'ore_off', 事件: [] }
  const 现在 = opts.现在 ?? Date.now()
  if (o.暂停开始) 结算暂停(o, 现在)
  const rand = opts.rand || Math.random
  const 好感值 = 固定好感   // 阉割版：固定依恋档，不再读 intimacy.value
  const 挖矿值 = 挖矿好感   // 阉割版：挖矿过程参数按热恋档
  吞服春药(o, 现在)
  // ⭐ 2026-11-28 扫 bug：使用者口径「一颗药打断所有效果」，不应期锚点也必须清；
  //   否则药效结束后 lastClimaxAt 仍按 60 分钟拦挖，旧余韵/旧高潮排队也会串到新弧。
  o.lastClimaxAt = 0
  o.余韵已注 = true
  o.余韵已投 = true
  o.余韵聊天已投 = false
  o.高潮待注 = 0
  o.高潮已注 = false
  // ⭐ 2026-11-27 使用者口径：一颗药打断所有效果——不应期锁/自悔闩/刹停一律作废
  o.想爽锁至 = 0
  o.本局已自悔 = false
  o.自悔已掷 = ''
  o.自悔At = 0
  o.停类型 = ''
  const 转 = 春药转阶段(o, {
    好感档: 档位(好感值),
    在挖否: 在挖档(o.stage),
    隐忍中: o.stage === 'endure',
    现在,
    rand,
  })
  if (槽) 槽.updatedAt = 现在
  const 事件 = [{ 型: '春药自知', 数据: { 持续秒: Math.round(春药.持续毫秒 / 1000) } }]
  if (转.进) {
    事件.push({ 型: 转.stage === 'endure' ? '隐忍进' : '春药浅挖', 数据: { stage: 转.stage } })
  }
  return { ok: true, 欲望: o.craving, stage: o.stage, 事件 }
}

/** 好感热改（手动设值，地板同步到新档 lo；开超限可破 100） */
export function 热改好感(槽, cfg = {}, opts = {}) {
  const 现在 = opts.现在 ?? Date.now()
  const v = Number(opts.value)
  if (!Number.isFinite(v)) return { ok: false, error: 'value_not_number' }
  const r = 好感事件((槽 && 槽.intimacy) || {}, {
    类别: '热改',
    delta: v - (((槽 && 槽.intimacy) || {}).value || 0),
    特定互动: true, // 热改不受高档门槛限制（§3.5）
    现在,
  }, { 放宽上限: !!cfg.暧昧超限, 热改: true })
  if (槽) 槽.updatedAt = 现在
  return { ok: true, value: r.value, tier: 档位名(r.value) }
}

























