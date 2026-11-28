// ============================================================================
// lib/runtime/diag.js —— diag.log 日志写入（块10 基础层·运行时半边）
// 可直接写绝对路径；IO 注入便于单测。环。0 长度调用 = 不写。
// ============================================================================
import fs from 'node:fs'
import { 挖矿 } from '../core/numbers.js'

export function 建diag(日志路径, io = null) {
  // ⭐ 2026-11-21 v2.1.3：**永远追加，绝不覆盖写**！
  //   旧实现 `io ? io.writeFile : appendFileSync` —— 语言层 io 的 writeFile 是覆盖写
  //   （writeFileSync 整个文件重写），每次 diag 调用把文件抹掉只剩最后一行 →
  //   订阅成败的证据被自己摧毁（之前 diag.log 永远只有一行，就是这个原因）。
  //   现在统一追加：io 提供 appendFile 用它，否则 fs.appendFileSync（真机必走这条）。
  //   ⚠️ 节流只对「单参数纯字符串」生效；关键事件打点请传两个参数（diag('注入','已注册')）
  //      即可绕过节流、每次必写 —— 证据链不打折。
  const 写 = (p, s) => {
    try {
      if (io && typeof io.appendFile === 'function') { io.appendFile(p, s); return }
      fs.appendFileSync(p, s, 'utf8')
    } catch { /* 不因日志挂掉 */ }
  }
  let 上次 = 0
  // ⭐ 修复（2026-11-26）：diag.log 原来没有体积上限 —— 真机 4499 行里 4183 行是
  //   「请求 state」面板轮询噪声（1 秒一次），文件只增不减。现在超过阈值就轮转成
  //   diag.log.1（只留一份旧档，别把盘吃满）；阈值走 numbers.挖矿.日志体积上限字节。
  let 已轮转 = false
  function 轮转(p) {
    if (已轮转) return
    const 上限 = 挖矿.日志体积上限字节
    try {
      const st = fs.statSync(p)
      if (st.size < 上限) return
    } catch { return }   // 文件不存在：无需轮转
    已轮转 = true
    try { fs.renameSync(p, p + '.1') } catch {}
  }
  return function diag(...parts) {
    try {
      const now = Date.now()
      const line = `[${new Date(now).toISOString()}] ${parts.filter(p => p != null).map(p => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}\n`
      // 节流：同一行内容 5 秒内只写一次首条（防后台 3 秒读秒刷爆日志）
      if (now - 上次 < 5000 && parts.length === 1 && typeof parts[0] === 'string') return
      // 轮转只在真机 fs 路径做（注入 io 的离线测试不碰盘）
      if (!io && !已轮转) 轮转(日志路径)
      写(日志路径, line)
      上次 = now
    } catch { /* 忽略 */ }
  }
}