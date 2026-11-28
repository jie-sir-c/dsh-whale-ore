// ============================================================================
// lib/core/util.js —— 通用工具（纯函数，零依赖，可单测）
// 块10 基础层。铁律：本文件不许 import 运行时层。
// ============================================================================

/** 夹到 [lo, hi]；非数字按 lo 处理 */
export function clamp(v, lo, hi) {
  const n = Number(v)
  if (!Number.isFinite(n)) return lo
  return n < lo ? lo : n > hi ? hi : n
}

/** JSON 深拷贝（状态都是 JSON-safe 的，够用且比 structuredClone 兼容性好） */
export function 深拷(o) {
  return o === undefined ? undefined : JSON.parse(JSON.stringify(o))
}

/** 浅比较两个值是否"同值"（对象/数组按 JSON 序列化比；NaN!==NaN 之外都相等） */
export function 同值(a, b) {
  if (a === b) return true
  if (typeof a === 'number' && typeof b === 'number') {
    return Number.isNaN(a) && Number.isNaN(b)
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  try { return JSON.stringify(a) === JSON.stringify(b) } catch { return false }
}

/**
 * 数组"只增不减并集"：按 keyOf 元素（默认取 .at）做去重合并，
 * 结果按 key 升序，封顶 cap（留最新的 cap 条）。
 * 历史坑（方案 0.5）：log/timeline/injectCounts 并发写，必须并集，不许覆盖。
 */
export function 并数组(a, b, { keyOf = (x) => x && x.at, cap = Infinity } = {}) {
  const seen = new Map()
  for (const arr of [a, b]) {
    if (!Array.isArray(arr)) continue
    for (const it of arr) {
      const k = keyOf(it)
      const id = k === undefined || k === null ? JSON.stringify(it) : String(k)
      if (!seen.has(id)) seen.set(id, it)
    }
  }
  const out = [...seen.values()]
  out.sort((x, y) => {
    const kx = Number(keyOf(x)) || 0
    const ky = Number(keyOf(y)) || 0
    return kx - ky
  })
  return out.length > cap ? out.slice(out.length - cap) : out
}

/**
 * 合并槽位列表（数组，元素含 id）：以新列表为准，保住旧列表里新列表没有的项（只增不减），
 * 同 id 以新为准；cap 上限。
 */
export function 合并槽(oldList, newList, { idOf = (x) => x && x.id, cap = 64 } = {}) {
  const map = new Map()
  for (const it of (Array.isArray(oldList) ? oldList : [])) {
    const id = idOf(it); if (id != null) map.set(String(id), it)
  }
  for (const it of (Array.isArray(newList) ? newList : [])) {
    const id = idOf(it); if (id != null) map.set(String(id), it)
  }
  const out = [...map.values()]
  return out.length > cap ? out.slice(out.length - cap) : out
}

// ------------------------------------------------------------------ 时间工具

/** 今天（本地时区）的日期键 'YYYY-MM-DD' */
export function 日期键(ts = Date.now()) {
  const d = new Date(ts)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 今天本地 0 点的时间戳 */
export function 今天零点(ts = Date.now()) {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** 当前时间的小时（本地） */
export function 小时(ts = Date.now()) { return new Date(ts).getHours() }
export function 分钟(ts = Date.now()) { return new Date(ts).getMinutes() }

/** 时刻是否在 [startH:startM, endH:endM) 的钟表窗口内（支持跨零点：start > end） */
export function 在窗口内(h, m, [sh, sm], [eh, em]) {
  const t = h * 60 + m
  const s = sh * 60 + sm
  const e = eh * 60 + em
  return s <= e ? (t >= s && t < e) : (t >= s || t < e)
}

/** 两个时间戳是否同一个本地自然日 */
export function 同一天(a, b) { return 日期键(a) === 日期键(b) }

/** 距今多少分钟（可为负） */
export function 距今分钟(ts, now = Date.now()) { return (now - (Number(ts) || 0)) / 60000 }

// ------------------------------------------------------------------ 文本工具

/** 安全转字符串并截断 */
export function 截文本(s, n = 200) {
  const t = String(s == null ? '' : s)
  return t.length > n ? t.slice(0, n) : t
}

/** 判定文本去掉空白和常见标点，给关键词匹配用 */
export function 净文(s) {
  return String(s == null ? '' : s).replace(/[\s\p{P}]+/gu, '')
}

/** 从一段 JSON 文本里抠出第一个 {...} 对象（模型返回夹杂解释时用） */
export function 抠对象(s) {
  const t = String(s == null ? '' : s)
  const i = t.indexOf('{')
  if (i < 0) return null
  let depth = 0
  for (let j = i; j < t.length; j++) {
    const c = t[j]
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) {
        try { return JSON.parse(t.slice(i, j + 1)) } catch { return null }
      }
    }
  }
  return null
}

/** 概率闸：p 过不过（rand 注入以便单测确定性） */
export function 过闸(p, rand = Math.random) {
  const q = Number(p)
  if (!Number.isFinite(q) || q <= 0) return false
  if (q >= 1) return true
  return rand() < q
}
