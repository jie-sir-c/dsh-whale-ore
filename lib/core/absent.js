// ============================================================================
// lib/core/absent.js —— 块6c 落跑判定 + 怨气（纯本地，0 token）
// 设计源：ORE-lite-挖矿读秒与进度条方案 v2 第九~十二节。
// 职责：
//   - 在场信号：真实消息 > 正在输入 > 面板心跳 > 无
//   - 分级 L1/L2/L3（晾着 / 半跑 / 跑干净），每级独立冷却
//   - 怨气 resent 0–100：累积、衰减、哄、敷衍、无视、爽约
//   - 偷挖记录（自行起手的弧结束）与待告知
// 铁律：只读时间戳 + 字符串匹配，绝不调模型；不改挖矿数值。
// ============================================================================
import { 落跑 } from './numbers.js'

const 在挖档 = (st) => st === 'shallow' || st === 'sink' || st === 'climax'
const 夹 = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

/** 在场判定：返回 { 在场, 源 } */
export function 在场判定(o, { 现在 = Date.now(), 消息窗口毫秒 = 60 * 1000 } = {}) {
  if (!o) return { 在场: false, 源: '无' }
  const 消息at = o.最后消息at || 0
  if (消息at && 现在 - 消息at < Math.min(消息窗口毫秒, 落跑.在场心跳毫秒 * 4)) return { 在场: true, 源: '消息' }
  if (o.输入中 && o.输入中at && 现在 - o.输入中at < 12 * 1000) return { 在场: true, 源: '输入中' }
  if (o.在场心跳at && 现在 - o.在场心跳at < 落跑.在场心跳毫秒) return { 在场: true, 源: '心跳' }
  return { 在场: false, 源: '无' }
}

/** 使用者发了一条本人私聊消息：记时间、消怨气、识别安抚/敷衍/宽限 */
export function 记录消息(o, { 现在 = Date.now(), 文本 = '' } = {}) {
  if (!o) return { resent: 0 }
  o.最后消息at = 现在
  const 文 = String(文本 || '')
  const 有哄 = 落跑.哄词.some(k => 文.includes(k))
  const 有效 = 文.trim().length >= 4 || 有哄 || /[?？!！]/.test(文)
  let delta = 落跑.怨气.任意消息
  if (有哄) {
    delta += 落跑.怨气.安抚
    o.哄连击 = (o.哄连击 || 0) + 1
    if (o.哄连击 >= 2) delta += 落跑.怨气.连招
  } else {
    o.哄连击 = 0
  }
  if (!有效) delta = 0  // 敷衍：不消
  if (有效) o.敷衍计数 = 0
  else o.敷衍计数 = (o.敷衍计数 || 0) + 1
  if (落跑.宽限词.some(k => 文.includes(k))) o.宽限至 = 现在 + 3 * 落跑.L2浅挖毫秒
  o.resent = 夹((o.resent || 0) + delta, 0, 100)
  o.已判级 = {}          // 回来即清分级累积
  o.隔夜已记 = 0
  return { resent: o.resent, delta, 有效, 有哄 }
}

/** 前端心跳（面板/浮窗在时就算在场） */
export function 记录心跳(o, { 现在 = Date.now() } = {}) { if (o) { o.在场心跳at = 现在 } }
/** 前端输入中 */
export function 记录输入中(o, { 现在 = Date.now() } = {}) { if (o) { o.输入中at = 现在 } }

/** 欠的隔夜/睡眠修正：调用方传「有效静默」更准；缺省按原始静默 */
export function 判定落跑(o, { 现在 = Date.now(), 有效静默 = null, 开关 = true } = {}) {
  if (!o || !开关 || !在挖档(o.stage)) return { 等级: 0 }
  const 起点 = o.弧起点at || o.stageSince || 0
  const 弧长 = Math.max(0, 现在 - 起点)
  // ⭐ 自检 bug：面板心跳/正在输入也算"人在"，不能按"最后一条消息"算静默
  //   → 否则使用者开着浮窗只是不说话，她照样判使用者跑了
  const 在场 = 在场判定(o, { 现在 })
  if (在场.在场) return { 等级: 0, 静默: 0, 弧长, 在场: true, 源: 在场.源 }
  // ⭐ BUG 修复：最后消息at=0（从没开口）时，静默应从弧起点算，别算成 0（永远判不出落跑）
  const 消息 = o.最后消息at || 0
  const 静默 = 有效静默 == null ? Math.max(0, 现在 - Math.max(消息, 起点)) : Math.max(0, 有效静默)
  const 已判 = o.已判级 || {}
  const 冷却内 = (级, 毫秒) => !!(已判[级] && 现在 - 已判[级] < 毫秒)
  const 记 = (级) => { o.已判级 = Object.assign({}, 已判, { [级]: 现在 }) }

  // 隔夜：>6h 只记一次 L1（不累 L2/L3），弧强制结束交给调用方
  if (静默 >= 落跑.隔夜毫秒) {
    if (!o.隔夜已记) { o.隔夜已记 = 现在; o.resent = 夹((o.resent || 0) + 落跑.怨气.L1 * (o.弧发起 === '自主' ? 落跑.怨气.自主系数 : 1), 0, 100) }
    return { 等级: 1, 静默, 弧长, 隔夜: true, 原因: '隔夜' }
  }
  // 宽限（说了“等我一下”）
  if (o.宽限至 && 现在 < o.宽限至) {
    if (静默 >= 落跑.L2浅挖毫秒 || (o.stage === 'sink' && 静默 >= 落跑.L2沉溺毫秒)) return { 等级: 1, 静默, 弧长, 原因: '宽限内' }
    return { 等级: 0 }
  }
  // ⭐ 顺序修正（lite.11 自检）：先判最高级 L3，再 L2，最后 L1；
  //   旧顺序里 L1 每 60s 复发会把 L2/L3 永远挡在门外（怨气永远升不到"被抛下"）。
  // L3 跑干净：静默 ≥ 240s，或 ≥ 弧长 60%（弧长下限 60s）
  // ⭐ 比例分支加 180s 地板：否则「刚挖就没人说话」会 60s 直接跳 L3（越过 L1/L2）
  const L3达 = 静默 >= 落跑.L3毫秒 || (静默 >= 落跑.L2沉溺毫秒 && 弧长 >= 落跑.弧长下限毫秒 && 静默 >= 弧长 * 落跑.L3弧长比)
  if (L3达 && 弧长 >= 落跑.弧长下限毫秒 && !冷却内('L3', 24 * 3600 * 1000)) { 记('L3'); return { 等级: 3, 静默, 弧长, 原因: '跑干净' } }
  // L2 半跑
  const L2达 = (o.stage === 'shallow' && 静默 >= 落跑.L2浅挖毫秒) || ((o.stage === 'sink' || o.stage === 'climax') && 静默 >= 落跑.L2沉溺毫秒)
  if (L2达 && !冷却内('L2', 落跑.冷却.L2)) { 记('L2'); return { 等级: 2, 静默, 弧长, 原因: '半跑' } }
  // L1 浅挖晾着（只在还没到 L2 之前发，不重复挡路）
  const L2线 = o.stage === 'shallow' ? 落跑.L2浅挖毫秒 : 落跑.L2沉溺毫秒
  if (o.stage === 'shallow' && 静默 >= 落跑.L1浅挖毫秒 && 静默 < L2线 && !冷却内('L1', 落跑.冷却.L1)) { 记('L1'); return { 等级: 1, 静默, 弧长, 原因: '晾着' } }
  return { 等级: 0, 静默, 弧长 }
}

/** 结算怨气：按等级 + 自主系数 */
export function 结算怨气(o, { 等级 = 0, 自主 = false } = {}) {
  if (!o || !等级) return { resent: (o && o.resent) || 0, delta: 0 }
  const 基 = { 1: 落跑.怨气.L1, 2: 落跑.怨气.L2, 3: 落跑.怨气.L3 }[等级] || 0
  const 系 = 自主 ? 落跑.怨气.自主系数 : 1
  const delta = 基 * 系
  o.resent = 夹((o.resent || 0) + delta, 0, 100)
  return { resent: o.resent, delta }
}

/** 时间衰减：每 30 分钟 -2（按整 30 分结算，防每 tick 扣） */
export function 衰减(o, { 现在 = Date.now() } = {}) {
  if (!o) return 0
  // ⭐ BUG 修复：首次调用只落锚点（否则常驻 tick 会把整段时间一次扣光）
  if (!o.怨气衰减at) { o.怨气衰减at = 现在; return 0 }
  const 上次 = o.怨气衰减at
  const 段 = Math.floor((现在 - 上次) / (30 * 60 * 1000))
  if (段 <= 0) return 0
  o.怨气衰减at = 上次 + 段 * 30 * 60 * 1000
  const d = 落跑.怨气.衰减每30分 * 段
  o.resent = 夹((o.resent || 0) + d, 0, 100)
  return d
}

/** 她开口没人接：≥90s 无视 → +3（冷却 5 分钟） */
export function 判定无视(o, { 现在 = Date.now() } = {}) {
  if (!o) return { 加: 0 }
  const 开 = o.她最后开口at || 0
  if (!开) return { 加: 0 }
  const 消息 = o.最后消息at || 0
  if (消息 >= 开) return { 加: 0 }           // 已经回了
  if (现在 - 开 < 落跑.无视判定毫秒) return { 加: 0 }
  if (o.无视判at && 现在 - o.无视判at < 5 * 60 * 1000) return { 加: 0 }
  o.无视判at = 现在
  o.resent = 夹((o.resent || 0) + 落跑.怨气.无视, 0, 100)
  return { 加: 落跑.怨气.无视 }
}

/** 怨气档：'' | '委屈' | '被抛下' | '要哄' */
export function 怨气档(o) {
  const r = (o && o.resent) || 0
  if (r >= 落跑.阈值.要哄) return '要哄'
  if (r >= 落跑.阈值.被抛下) return '被抛下'
  if (r >= 落跑.阈值.委屈) return '委屈'
  return ''
}

/** 记一次偷挖完成（只在 弧发起=自主 时由调用方调用） */
export function 记录偷挖完成(o, { 现在 = Date.now(), 结局 = '冲顶', 起at = 0 } = {}) {
  if (!o) return null
  const 条 = { at: 现在, 起at: 起at || o.弧起点at || 现在, 结局, 已告知: 'no' }
  const 列 = Array.isArray(o.偷挖记录) ? o.偷挖记录 : []
  列.push(条)
  while (列.length > 落跑.偷挖记录上限) 列.shift()
  o.偷挖记录 = 列
  o.偷挖待告知 = (o.偷挖待告知 || 0) + 1
  return 条
}

/** 取未告知的偷挖记录（最近一条；超 6h 陈旧清理） */
export function 取偷挖待告知(o, { 现在 = Date.now() } = {}) {
  if (!o || !Array.isArray(o.偷挖记录)) return null
  o.偷挖记录 = o.偷挖记录.filter(x => x && 现在 - x.at <= 落跑.偷挖陈旧毫秒)
  // 返回「还没被她亲口说过」的最近一条；是否本轮注入由调用方看 已告知 === 'no'
  // （'pending' = 提示已发过一轮，她还没开口 → 不再重复注入）
  const 未 = [...o.偷挖记录].reverse().find(x => x.已告知 !== '已说')
  return 未 || null
}

/** 标记已告知（'pending' 已发提示 / '已说' 她开口提过） */
export function 标记偷挖(o, 记录, 状态 = 'pending') {
  if (o && 记录) 记录.已告知 = 状态
  if (o && 状态 === '已说') o.偷挖待告知 = 0
}

/** 弧起点标记（进挖档时调用） */
export function 记弧(o, { 现在 = Date.now(), 自主 = false } = {}) {
  if (!o) return
  o.弧起点at = 现在
  o.弧发起 = 自主 ? '自主' : '用户引导'
  o.已判级 = {}
  o.宽限至 = 0
}
