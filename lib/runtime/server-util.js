// ============================================================================
// lib/runtime/server-util.js —— 后端底座共用件（块10 基础层·运行时半边）
//  - readBody：请求体读取 + 缓存（同一 req 只解一次，防二次读流卡死 —— 历史坑1）
//  - 鉴权/JSON 响应等由 routes.js 各路由内自含。
// ============================================================================

/** ⭐ readBody 带缓存：同一 req 只读一次流，结果挂 req.__bodyP。
 *   返回 Promise<object>（解不出 JSON 给 {}）。 */
export function 建ReadBody(max = 65536) {
  const cacheKey = Symbol.for('dsh-whale-ore.__bodyP')
  return function readBody(req) {
    if (req && req[cacheKey]) return req[cacheKey]
    const p = new Promise((resolve) => {
      if (!req) { resolve({}); return }
      // end 已触发 → 没有更多数据，给 {} 而不是重读（否则第二次会卡在等 end）
      if (req.readableEnded) { resolve({}); return }
      let raw = ''
      let done = false
      const finish = () => { if (done) return; done = true; try { resolve(raw ? JSON.parse(raw) : {}) } catch { resolve({}) } }
      const onData = (c) => { raw += c; if (raw.length > max) raw = raw.slice(0, max) }
      const onEnd = () => finish()
      const onErr = () => { done = true; resolve({}) }
      req.on('data', onData)
      req.on('end', onEnd)
      req.on('error', onErr)
      // 已经 null（流已用完）也能兜底
      if (req.destroyed) finish()
    })
    if (req) req[cacheKey] = p
    return p
  }
}