// ============================================================================
// lib/core/widget.js —— 块1 浮窗面板（核心层：面板数据组装，纯函数）
// 纯 core 层，不 import 运行时。规则源：方案 §1.1-1.4。
// 职责：把 raw state + cfg 组装成前端可直接渲染的面板字段。
// 前端脚本本身在 assets/widget.js + lib/runtime/widget.js。
// ============================================================================
import { 好感, 药丸, 春药, 挖矿, 体力, 欲望, 爽感, 伤积, 阴萎, 面板, 底欲 as 底欲表 } from './numbers.js'
import { 阶段 as 阶段表 } from './stage.js'
import { 条状态 } from './mining.js'
import { 档位名 } from './intimacy.js'
export { 档位名 }

/**
 * 组装面板显示数据（§1.2）。
 * state.ore + state.intimacy + cfg
 * opts：{ 名字, 总闸开, 春药中, 药丸冷却剩余分钟 }
 * 返回前端渲染对象（各横条百分比、label、按钮态）。
 */
export function 组装面板({ ore = {}, intimacy = {}, cfg = {} }, opts = {}) {
  const o = ore
  const 现在 = opts.现在 ?? Date.now()
  const 名字 = opts.名字 || '她'
  const 总闸开 = opts.总闸开 !== false
  // 档位名（好感值）
  const 好感值 = intimacy.value ?? o.intimacy ?? 0
  const 档名 = 档位名(好感值)
  const 病娇 = 好感值 > 好感.上限   // >100 → ？？？警告
  // 阶段 label
  const 阶段label = 阶段名(o.stage)
  // 待命态
  const 待命 = !总闸开
  // ⭐ 2026-11-28 扫 bug：总闸关=暂停，所有时间型数值（春药倒计时/药丸冷却/挖矿条）
  //   都必须钉在暂停那一刻，否则面板显示药效在跑、条在动，和真实冻结不一致。
  const 表盘现在 = 待命 && o.暂停开始 ? Number(o.暂停开始) : 现在
  // 横条：欲望0-100 / 体力-50~100 / 爽感0-100 / 伤积0-50 / 好感0-120
  // ⭐ BUG 修复（2026-11-24）：横条区间全部写死 = numbers.js 的副本 → 改数值表不生效
  //   （伤积上限已经从 100 改到 50 过一次，这类副本迟早又漂）。现在全部读常量。
  const 欲望p = clampPct(o.craving ?? 0, 0, 欲望.上限)
  const 体力p = clampPct((o.energy ?? 0) - 体力.地板, 0, 体力.上限 - 体力.地板)
  const 体力负 = (o.energy ?? 0) < 0                          // 负值单独配色
  const 爽感p = clampPct(o.pleasure ?? 0, 0, 爽感.上限)
  const 伤积p = clampPct(o.hurt ?? 0, 0, 伤积.上限)
  const 好感p = clampPct(好感值, 0, 好感.超限上限)
  const 阴痿p = clampPct(o.frigid ?? 0, 0, 阴萎.上限)   // 块5b 阴痿 0~100（随体力变动）
  // —— v3 欲望三态：底欲 / 想爽（想爽 0-100，底欲按 75 上限算百分比）
  const 底欲p = clampPct(o.底欲 ?? 35, 0, 底欲表.上限)
  const 有效想爽值 = (Number(o.想爽) || 0) + (Number(o.想爽积压) || 0)
  const 想爽p = clampPct(Math.min(100, 有效想爽值), 0, 100)
  // 春药倒计时（秒）：若春药中
  const 春药中 = opts.春药中 || 春药在窗口(o, 表盘现在)
  const 倒计时 = 春药中 ? 剩余秒(o, 表盘现在) : null
  // 药丸冷却剩余分钟（3h 冷却，未在冷却给 null）
  const 冷却剩 = 药丸冷却剩余分钟(o, 表盘现在)
  // 记录（条数走 numbers.js 的 挖矿.记录区展示）
  // ⭐ 2026-11-28 使用者口径：记录区只显示四字段行（偷偷挖 · 阶段 · 百分比 · 时间），
  //   旧版带台词/格数的历史条目一律不再展示。
  const 记录 = Array.isArray(o.log)
    ? o.log.filter(x => typeof x === 'string' && /^(偷偷挖|当面) · /.test(x)).slice(-挖矿.记录区展示).reverse()
    : []
  // ⭐ lite.11 挖矿分段条（读秒/输入双驱动共用一条）
  //   总闸关=暂停：面板进度钉在暂停那一刻，不跟着真实时间往前跑。
  const 条现在 = 表盘现在
  let 挖矿条 = { 在挖: false }
  try {
    挖矿条 = 条状态(o, {
      现在: 条现在,
      每格毫秒: (Number(cfg.oreGridSec) || 30) * 1000,
    })
  } catch {}
  return {
    名字, 标题: `${名字} · 挖矿`,
    总闸开, 待命,
    大数字: 待命 ? ('暂停中 · ' + 阶段label) : `${阶段label} · 情动${Math.round(o.craving ?? 0)}`,
    阶段: 阶段label, 欲望: Math.round(o.craving ?? 0),
    档名, 病娇警告: 病娇,
    病娇阈值: 好感.上限,   // ⭐ 前端 ？？？门槛从这里取，不要在 client/浮窗里再写死 100
    图标URL: 图标URL(档名),
    横条: {
      欲望: round1(欲望p), 体力: round1(体力p), 体力负,
      爽感: round1(爽感p), 伤积: round1(伤积p), 好感p: round1(好感p),
      阴痿: round1(阴痿p),                       // 块5b 阴痿（浮窗横条）
      底欲: round1(底欲p), 想爽: round1(想爽p),   // v3 底欲/想爽
      体力值: Math.round(o.energy ?? 0),
      爽感值: Math.round(o.pleasure ?? 0),
      伤积值: Math.round(o.hurt ?? 0),
      好感值: Math.round(好感值),
      阴痿值: Math.round(o.frigid ?? 0),         // 块5b 阴痿数值（浮窗显示）
      底欲值: Math.round(o.底欲 ?? 35), 想爽值: Math.round(Math.min(100, 有效想爽值)),
    },
    挖矿条,
    春药倒计时: 倒计时, 春药中,
    药丸冷却剩余分钟: 冷却剩,
    // ⭐ 修复（2026-11-26）：浮窗拉取间隔由后端带下来（numbers.js 面板.* 是唯一来源），
    //   前端不再写死 1000/2000 —— 改数值表就生效，不再出现「前端副本漂移」。
    刷新毫秒: {
      收起: 面板.收起拉取毫秒,
      展开: 面板.展开拉取毫秒,
      春药收起: 面板.春药收起拉取毫秒,
      春药展开: 面板.春药展开拉取毫秒,
    },
    记录按钮: `记录 ▾ ${记录.length}条`,
    记录,
  }
}

/** 药丸冷却剩余分钟（3h 冷却，未在冷却给 null） */
export function 药丸冷却剩余分钟(o, 现在 = Date.now()) {
  if (!o || !o.healAt) return null
  const 距 = (o.healAt || 0) - 现在 + 药丸.冷却毫秒
  if (距 <= 0) return null
  return Math.ceil(距 / 60000)
}

/** 阶段中文名（id → 名；未知回原文） */
export function 阶段名(s) {
  return 阶段表[s] || '清醒'
}

/** 春药是否仍在窗口内（时长走 numbers.js 的 春药.持续毫秒）
 *  ⭐ BUG 修复（2026-11-24）：原来写死 10*60*1000 —— 药效改 8 分钟这里就错，
 *   面板倒计时会和实际药效对不上。 */
export function 春药在窗口(o, 现在 = Date.now()) {
  if (!o.aphrodisiacAt) return false
  return (现在 - o.aphrodisiacAt) < 春药.持续毫秒
}

/** 春药剩余秒 */
export function 剩余秒(o, 现在 = Date.now()) {
  if (!春药在窗口(o, 现在)) return 0
  return Math.max(0, Math.ceil((春药.持续毫秒 - (现在 - o.aphrodisiacAt)) / 1000))
}

/**
 * 档位 → 图标文件名映射。
 * ⭐ 使用者 2026-11-19 定：目前只有两张贴图，所以**除 ？？？ 外全部复用冒心心那张**
 * （maid-normal.png）；？？？ 用病娇笑（maid-yandere.png）。
 * 将来画了新图，只需把下面各档的值换成 maid-stranger/familiar/attached/lover.png，
 * 文件放好即生效——回退链不变（档专属缺 → 通用 → 旧 maid.png → 1x1 透明），
 * 绝不因为缺图崩。
 */
export const 图标档表 = {
  '陌生': 'maid-normal.png',
  '熟悉': 'maid-normal.png',
  '依恋': 'maid-normal.png',
  '热恋': 'maid-normal.png',
  '？？？': 'maid-yandere.png',
}
export const 图标通用 = 'maid-normal.png'

/** 档名 → 首选图标文件名（未知档回通用） */
export function 图标文件(档名) {
  return 图标档表[档名] || 图标通用
}

/** 图标请求 URL（带 tier，前端直接当 img src；后端按档选文件、缺则回退） */
export function 图标URL(档名) {
  return '/dsh-whale-ore/maid.png?tier=' + encodeURIComponent(档名)
}

function clampPct(v, lo, hi) {
  return Math.min(100, Math.max(0, ((v - lo) / (hi - lo)) * 100))
}
function round1(x) { return Math.round(x * 10) / 10 }

