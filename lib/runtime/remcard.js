// ============================================================================
// lib/runtime/remcard.js —— 矿潮记忆卡（运行层：写 dsh-remembers 记忆库）
// 职责：把「她偷偷挖过」这件事，追加进 dsh-remembers 的 self_model。
//   —— 用 node:sqlite（Node 内置模块，junction 挂载下安全；不 import 宿主包）。
//   —— 只动 self_model 列，绝不动 constitution / self_image / identity。
//   —— 追加式 + 4000 字符封顶 + 1 小时冷却 + 失败静默（绝不打断挖矿流程）。
//   —— 冷却状态记在进程内变量 + 可传 状态.ore.lastRemAt 双保险；
//      DB 路径由环境变量 DSH_REMEMBERS_DB 提供；未配置时自动跳过写卡，不会探测本地绝对路径。
// 可测性：库句柄通过构造入参注入，selftest 用内存 fake（实现 prepare/close），
//   无需真库也能验证「追加写 / 冷跳过 / 失败静默」三条路径。
// ============================================================================
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { 矿潮记忆段, 追加矿潮记忆, 记忆卡冷却毫秒, 记忆卡上限 } from '../core/remcard.js'

/** 默认记忆库路径（dsh-remembers 的 SQLite）；必须由 DSH_REMEMBERS_DB 显式提供 */
export const 默认记忆库 = process.env.DSH_REMEMBERS_DB || ''

/**
 * 建矿潮记忆卡写入器。
 * @param {object} 入参
 * @param {string} [入参.dbPath] 记忆库路径（缺省 默认记忆库）
 * @param {Function} [入参.建库] 建库工厂：() => { prepare(sql).get()/run(), close() }；
 *   缺省用 node:sqlite DatabaseSync。测试传内存 fake。
 * @param {Function} [入参.diag] 日志函数（(tag, msg) => void），缺省静默
 * @returns {{ 写卡(次数, 现在?), 上次写卡毫秒, 冷却毫秒, 路径 }}
 */
export function 建记忆卡({ dbPath = 默认记忆库, 建库 = null, diag = () => {} } = {}) {
  let 上次写卡 = 0   // 进程内冷却锚点（防多槽连写刷爆；独立于 state 持久化）

  /** 读当前 self_model 全文（失败给 null，调用方兜底）。 */
  function 读旧文(库) {
    try {
      const r = 库.prepare('SELECT self_model FROM persona WHERE id=1').get()
      return String((r && r.self_model) || '').trim()
    } catch { return null }
  }

  /** 写 self_model 并刷 self_updated_at（秒级时间戳，dsh-remembers 服务端同款）。 */
  function 写新文(库, 新文) {
    库.prepare('UPDATE persona SET self_model = ?, self_updated_at = ? WHERE id=1').run(新文, Date.now() / 1000)
  }

  /**
   * 写一张矿潮记忆卡。幂等：冷却内直接跳过；任何异常都静默（不打断挖矿）。
   * 冷却 = 进程内 上次写卡（重启丢）∪ 传入的 状态.ore.lastRemAt（跨重启双保险）。
   * @param {number} 次数 第几次冲顶（cardCount）
   * @param {number} [现在] 当前时间戳 ms（测试注入）
   * @param {number} [lastRem] 上次写卡毫秒（来自 state.ore.lastRemAt；0/缺省 = 从未）
   * @returns {boolean} true=已写入 false=跳过/失败
   */
  function 写卡(次数, 现在 = Date.now(), lastRem = 0) {
    try {
      const 上次 = Math.max(上次写卡, Number(lastRem) || 0)
      if (现在 - 上次 < 记忆卡冷却毫秒) { diag('矿潮记忆卡', '冷却内跳过（距上次 ' + Math.round((现在 - 上次) / 60000) + ' 分钟）') ; return false }
      // 未配置记忆库 → 静默跳过（不探测、不建库）
      if (!dbPath) { diag('矿潮记忆卡', '未配置 DSH_REMEMBERS_DB，跳过') ; return false }
      // 库文件不存在 → 静默跳过（不建库：那是 dsh-remembers 的地盘）
      if (!existsSync(dbPath)) { diag('矿潮记忆卡', '记忆库不存在，跳过：' + dbPath) ; return false }
      const 库 = 建库 ? 建库() : new DatabaseSync(dbPath, { timeout: 3000 })
      try {
        const 旧文 = 读旧文(库)
        if (旧文 === null) { diag('矿潮记忆卡', '读 self_model 失败，跳过') ; return false }
        const 段 = 矿潮记忆段(次数, 现在)
        const 新文 = 追加矿潮记忆(旧文, 段)
        写新文(库, 新文)
        上次写卡 = 现在
        diag('矿潮记忆卡', '已往 self_model 追加矿潮记忆（第' + 次数 + '次），新长度 ' + 新文.length)
        return true
      } finally {
        try { 库.close() } catch {}
      }
    } catch (e) {
      try { diag('矿潮记忆卡', '写卡失败（静默）：' + String(e && e.message || e)) } catch {}
      return false
    }
  }

  return { 写卡, 上次写卡毫秒: () => 上次写卡, 冷却毫秒: 记忆卡冷却毫秒, 上限: 记忆卡上限, 路径: dbPath }
}