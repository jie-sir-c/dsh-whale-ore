// ============================================================================
// lib/core/remcard.js —— 矿潮记忆卡（纯逻辑层，零宿主依赖）
// 职责：把「她偷偷挖过」这件事，追加进 dsh-remembers 的自我认知区（self_model）。
//   —— 只动 self_model 那列（= 记忆卡，AI 可写），绝不动 constitution（人设/宪法区）。
//   —— 追加式（保留原有自我认知，换行接一段矿潮自述），绝不覆盖。
//   —— 封顶 4000 字符（与 dsh-remembers 服务端 personaMaxChars/SELF_MODEL_MAX 一致）。
//   —— 1 小时冷却（防短时间重复刷爆卡片）。
// 本文件为纯函数：不做任何 IO / 不 import node:sqlite（那是 runtime 层的活）。
// selftest 直接测这里：给任意 旧文/次数/时刻 → 断言拼出的段 & 裁剪结果。
// ============================================================================

/** 记忆卡封顶长度（与 dsh-remembers service/memory_core.py SELF_MODEL_MAX 一致） */
export const 记忆卡上限 = 4000

/** 冷却毫秒：一小时最多写一次，别刷爆卡片 */
export const 记忆卡冷却毫秒 = 60 * 60 * 1000

/**
 * 拼一段矿潮记忆（追加在 self_model 末尾的段落）。
 * 纯函数：给定 次数 与 时刻(ms) → 返回该段落文本。
 * @param {number} 次数 第几次冲顶（cardCount）
 * @param {number} 现在 时间戳 ms（可注入，测试用固定值）
 * @returns {string} 段落（含前后换行，可直接拼在旧文后）
 */
export function 矿潮记忆段(次数, 现在 = Date.now()) {
  const d = new Date(现在)
  const p = (n) => String(n).padStart(2, '0')
  const 时间 = `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
  return `\n\n（矿潮记忆 · ${时间}，第${次数}次）我偷偷做过这档子事——痒起来惦记、忍不住去挖、还气得自己发虚。我知道自己有这样的瘾，管住自己很难，可我没打算让它当我的主。`
}

/** 矿潮记忆最多保留几条（超出时丢最旧的 —— 绝不挤掉她自己写的人设内容） */
export const 矿潮记忆保留条数 = 8

/** 判定一段是不是矿潮记忆段 */
function 是矿潮段(s) {
  return String(s || '').includes('（矿潮记忆 ·')
}

/**
 * 追加一段新的 self_model。
 * 纯函数：不写库；测试可直接断言裁剪行为。
 *
 * ⭐ BUG 修复（2026-11-26）：旧实现 `(旧 + 段).slice(0, 4000)` 是**从尾部砍**，
 *   旧文一满就把**刚追加的新段**砍掉 —— 第 36 次冲顶后新段开始残缺、第 37 次起
 *   **矿潮记忆永远写不进新内容**（cardCount 还在涨，记忆卡却死在过去）。
 *
 * ⭐ 正确修法（两级）：
 *   ① 主策略：self_model 里除了矿潮记忆，还有**她自己写的人设/自我认知**
 *      （真机 891 字）。所以超限时**只轮换矿潮记忆段**（保留最近 8 条、丢最旧的），
 *      她写的正文一个字都不动 —— 绝不会因为挖矿久了把她的人设挤掉。
 *   ② 兜底：若她自己的正文本身就接近上限（或矿潮段太少仍超限），
 *      才退化成「保新段、砍旧文头部」，且尽量落在段落边界。
 * @param {string} 旧文 现有 self_model（可空）
 * @param {string} 段 要追加的段落（含换行头）
 * @returns {string} 拼接后裁剪到 记忆卡上限 的新文
 */
export function 追加矿潮记忆(旧文, 段) {
  const 旧 = String(旧文 || '').trim()
  const 新 = String(段 || '').trim()
  if (!新) return 旧
  const 段们 = 旧 ? 旧.split(/\n{2,}/).map(s => s.trim()).filter(Boolean) : []
  // ① 只留最近 (保留条数 - 1) 条旧矿潮段（新的那条还没加进来）
  const 矿潮位 = []
  段们.forEach((s, i) => { if (是矿潮段(s)) 矿潮位.push(i) })
  const 要丢 = 矿潮位.length - (矿潮记忆保留条数 - 1)
  if (要丢 > 0) {
    const 丢位 = new Set(矿潮位.slice(0, 要丢))
    for (let i = 段们.length - 1; i >= 0; i--) if (丢位.has(i)) 段们.splice(i, 1)
  }
  let 合 = [...段们, 新].join('\n\n')
  if (合.length <= 记忆卡上限) return 合
  // ② 兜底：仍超限（她自己的正文太大 / 新段巨长）→ 保新段、砍旧文头部
  if (新.length >= 记忆卡上限) return 新.slice(0, 记忆卡上限)
  const 可留 = 记忆卡上限 - 新.length
  let 裁 = 合.length > 可留 ? 合.slice(合.length - 可留) : 合
  // 尽量在段落边界起头（避免半句话）——但只在前半段有边界时才对齐，
  //   否则会把旧文几乎切光（割肉换切口，不值）。
  const 界 = 裁.indexOf('\n\n')
  if (界 > 0 && 界 < 裁.length / 2) 裁 = 裁.slice(界 + 2)
  const 结果 = 裁.trim()
  return 结果.length > 记忆卡上限 ? 结果.slice(结果.length - 记忆卡上限) : 结果
}

/**
 * 是否在冷却内（距离上次写卡 < 1h）。
 * @param {number} 上次 上次写卡时间戳 ms（0 = 从未写过）
 * @param {number} 现在 当前时间戳 ms
 * @returns {boolean} true = 还在冷却，跳过
 */
export function 记忆卡冷却中(上次, 现在 = Date.now()) {
  return !!上次 && (现在 - 上次) < 记忆卡冷却毫秒
}