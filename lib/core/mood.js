// ============================================================================
// lib/core/mood.js —— 情绪变化（阉割版新增）
// 二维：V 效价 −1..1、A 唤醒 0..1。指数衰减 + 惯性限速 + 标签。
// 本版不接好感，情绪只由「身体状态 + 周期 + 挖矿事件」驱动。
// ============================================================================

export const 情绪常量 = {
  半衰期毫秒: 3 * 60 * 60 * 1000,   // 3 小时
  惯性每tick: 0.05,                 // 每个 tick 最多移动 ±0.05
  回落A: 0.30,                      // 唤醒向 0.30 回落
  V下限: -1, V上限: 1,
  A下限: 0, A上限: 1,
}

/** 事件表：型 → {V, A} */
export const 情绪事件 = {
  冲顶: { V: 0.30, A: -0.15 },
  出血: { V: -0.35, A: 0.20 },
  痛: { V: -0.20, A: 0.15 },
  被安抚: { V: 0.20, A: -0.05 },
  高欲: { V: 0.10, A: 0.20 },
  低体力: { V: -0.15, A: -0.10 },
  经期: { V: -0.10, A: 0.10 },
  春药: { V: 0.05, A: 0.25 },
  愧: { V: -0.15, A: -0.10 },       // 挖到一半自己停手（v3 自悔）
  道别: { V: 0.10, A: -0.10 },
}

export function 新情绪() {
  return { V: 0, A: 0.30, 标签: '平稳', 更新At: 0 }
}

function clamp(v, lo, hi) { const n = Number(v); if (!Number.isFinite(n)) return lo; return Math.min(hi, Math.max(lo, n)) }

/** 施加一个事件（带惯性限速） */
export function 事件(情绪, 型, 倍数 = 1) {
  const e = 情绪事件[型]
  if (!e) return false
  const dV = e.V * 倍数
  const dA = e.A * 倍数
  const 限 = 情绪常量.惯性每tick
  情绪.V = clamp(情绪.V + clamp(dV, -限 * 2, 限 * 2), 情绪常量.V下限, 情绪常量.V上限)
  情绪.A = clamp(情绪.A + clamp(dA, -限 * 2, 限 * 2), 情绪常量.A下限, 情绪常量.A上限)
  return true
}

/** 指数衰减：ΔV 按半衰期，A 向 0.30 回落 */
export function 衰减(情绪, { 现在 = Date.now() } = {}) {
  if (!情绪) return false
  if (!情绪.更新At) { 情绪.更新At = 现在; return false }
  const dt = Math.max(0, 现在 - 情绪.更新At)
  情绪.更新At = 现在
  if (dt <= 0) return false
  const 半衰 = 情绪常量.半衰期毫秒
  const k = Math.pow(0.5, Math.min(dt, 30 * 24 * 3600 * 1000) / 半衰)
  const 前V = 情绪.V, 前A = 情绪.A
  情绪.V = clamp(情绪.V * k, 情绪常量.V下限, 情绪常量.V上限)
  情绪.A = clamp(情绪常量.回落A + (情绪.A - 情绪常量.回落A) * k, 情绪常量.A下限, 情绪常量.A上限)
  return Math.abs(情绪.V - 前V) > 1e-6 || Math.abs(情绪.A - 前A) > 1e-6
}

/**
 * 由身体与周期算标签（优先级从高到低）。
 * 只看：V、A、体力、欲望、阶段、相位。
 */
export function 标签(情绪, o = {}, 相 = '', 现在 = 0) {
  const V = Number(情绪.V) || 0
  const A = Number(情绪.A) || 0
  const 体力 = Number(o.energy) || 0
  const 欲 = Number(o.craving) || 0
  const 在挖 = o.stage === 'shallow' || o.stage === 'sink' || o.stage === 'climax' || o.stage === '浅挖' || o.stage === '沉溺' || o.stage === '冲顶'

  // v3：自悔后 10 分钟内固定显「愧」（优先级最高，别被 V 拉走）
  if (o.停类型 === '自悔' && Number(o.自悔At) && 现在 && (现在 - o.自悔At) < 10 * 60 * 1000) return '愧'
  if (体力 < 20) return '倦'
  if (相 === '经期' && V < -0.05) return '烦躁'
  if (V <= -0.30 && A >= 0.50) return '烦躁'
  if (V <= -0.30) return '委屈'
  if (V < -0.05 && 在挖) return '怕'
  if (V >= 0.20 && A >= 0.50) return '兴奋'
  if (V >= 0.20) return '满足'
  if (欲 >= 85 && A >= 0.40) return '羞'
  if (体力 < 45) return '倦'
  return '平稳'
}

/** 一轮更新：衰减 → 周期基线 → 标签 */
export function 更新(情绪, o = {}, { 现在 = Date.now(), 相 = '', 基线 = 0 } = {}) {
  const 变 = 衰减(情绪, { 现在 })
  // 周期基线：只做缓慢牵引（每 tick 1%），不抢事件
  if (基线) {
    const 目标 = Math.max(-0.4, Math.min(0.4, 基线))
    const 差 = 目标 - 情绪.V
    if (Math.abs(差) > 0.01) 情绪.V = clamp(情绪.V + 差 * 0.01, 情绪常量.V下限, 情绪常量.V上限)
  }
  const 新标 = 标签(情绪, o, 相, 现在)
  const 标变 = 新标 !== 情绪.标签
  if (标变) 情绪.标签 = 新标
  return 变 || 标变
}


