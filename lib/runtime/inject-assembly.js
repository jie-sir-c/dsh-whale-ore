// ============================================================================
// lib/runtime/inject-assembly.js —— 块12 引擎注入装配（运行层）
// 职责：把 texts/*.md（使用者改文案）按引擎轮次/状态决策成系统提示段落：
//   破甲（ARMOR，常驻私聊本人；无开关，默认含蓄版）→ 档位语气（TIERS）→ 梯度惦记/发情（GRADIENT）
//   → 三层自知（SELF_AWARE，受日额度控制）。
// 使用：
//   const 注入 = 建注入装配({ 目录: join(根, 'texts') })
//   注入.load()                        // 幂等读 texts
//   注入.一轮注入(s, {轮, 好感值, 群聊, 本人}) → [{name, order, text}]
//   注入.组装系统提示(段落)            → 合并文本（给 systemPrompt.context）
// 设计：段落提取宽松——md 占位符也给全文，使用者填真文案后自然生效；
//   三层自知解析只认「### 阶段 ↓ 表格」结构，占位符无表则跳过（不注入不记账）。
// ============================================================================
import { join } from 'node:path'
import { loadTexts } from './texts.js'
import {
  节律命中, 档位语气命中, 三层自知取组合, 自知放行, 取版本小节,
} from '../core/inject.js'
import { 注入 as 注入常量 } from '../core/numbers.js'
import { 日期键 } from '../core/util.js'
import { 档位, 档位名 } from '../core/intimacy.js'
import { 阶段 as 阶段表, 在挖档 } from '../core/stage.js'
import { 条状态, 结算暂停 } from '../core/mining.js'
import { 读秒文, 输入文, 偷挖文, 落跑文, 高潮文, 余韵文, 事后自知文 } from '../core/mine-prompt.js'
import { 取偷挖待告知, 标记偷挖, 怨气档 } from '../core/absent.js'

/**
 * 建注入装配。
 * @param {{目录?: string, cfg?: object}} 入参 目录 = texts/ 绝对路径（缺省则注入全部空转）
 */
export function 建注入装配({ 目录 = '', cfg = {} } = {}) {
  let 缓存 = null
  function load() {
    if (!缓存) 缓存 = 目录 ? loadTexts(目录) : { 内容: {}, warning: [], 已读: [] }
    return 缓存
  }
  /** 当前 texts 内容表（文件名 → md 全文） */
  function 内容表() { return load().内容 || {} }

  // ---------------- 自知日额度记账（injectCounts） ----------------

  /** 今日已注入自知次数（injectCounts 按 at 归属当日）
   *  ⭐ 修复（2026-11-26）：日期口径统一走 core/util.日期键（本地 YYYY-MM-DD），
   *    不再自造 new Date().toDateString()（英文格式、"Wed Nov 26 2026" 无常量、
   *    且跨时区/语言环境影响）—— 全仓一个日期口径，方便和 log/timeline 对齐排查。 */
  function 今日已用(s) {
    if (!s || !Array.isArray(s.injectCounts)) return 0
    const 今日 = 日期键()
    let n = 0
    for (const x of s.injectCounts) {
      try { if (日期键(x.at) === 今日 && x.type === '自知') n++ } catch {}
    }
    return n
  }

  /** 记一条注入（type: 自知 | 梯度 | 档位 | 破甲）。只增不减，上限走 numbers.注入.记录上限。 */
  function 记账(s, type) {
    if (!s) return
    if (!Array.isArray(s.injectCounts)) s.injectCounts = []
    s.injectCounts.push({ at: Date.now(), type })
    const 上限 = 注入常量.记录上限
    if (s.injectCounts.length > 上限) s.injectCounts.splice(0, s.injectCounts.length - 上限)
  }

  // ---------------- 段落提取 ----------------

  /** 取一个 md 全文（缺失给空串） */
  function 段(name) { return 内容表()[name] || '' }

  /** SELF_AWARE.md 的三层表解析（阶段 × 好感档 × 尺度）——宽松：无表给 {} */
  function 自知表() {
    const md = 段('SELF_AWARE.md')
    if (!md) return {}
    const 表 = {}
    let 当前阶段 = null
    for (const raw of md.split('\n')) {
      const line = raw.trim()
      if (!line) continue
      const h = /^#{2,3}\s+(.+)$/.exec(line)
      if (h) { 当前阶段 = h[1].trim(); 表[当前阶段] = 表[当前阶段] || {}; continue }
      // 表格行：| 阶段 | 档 | 尺度 | 文案 |（阶段列可为空 → 用当前 H2/H3 阶段标题兜底；
      // 修复：旧正则第一格 [^|]+ 必非空，SELF_AWARE 数据行 ||档|尺度|文案| 全部漏解析）
      const row = /^\|\s*([^|]*?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|$/.exec(line)
      if (row && row[1] !== '阶段' && row[2] && row[2] !== '-') {
        const 阶段 = (row[1] || 当前阶段 || '').trim()
        if (!阶段) continue
        const 档 = row[2].trim()
        const 尺度 = row[3].trim()
        表[阶段] = 表[阶段] || {}
        表[阶段][档] = 表[阶段][档] || {}
        表[阶段][档][尺度] = row[4].trim()
      }
    }
    return 表
  }

  /** SCALE.md 按欲望/阶段取"这轮尺度指令"小节正文（占位/缺失给 ''，不注入不记账）。
   *  小节名：惦记（欲望 70-85）/ 发情（欲望 85+）/ 巅峰/冲顶。
   *  规则：阶段 高峰/沉溺 或 欲望≥85 → 发情；欲望≥70 → 惦记；其余（低欲）→ 不注入。
   */
  function 矿潮尺度文(md, 欲, 阶段) {
    if (!md || 欲 < 70) return ''
    const 冲顶中 = 阶段 === 'climax' || 阶段 === 'sink'
    const 名 = 冲顶中 ? '巅峰/冲顶' : (欲 >= 85 ? '发情' : '惦记')
    return 取md小节(md, 名)
  }

  /** 宽松取 md 某小节正文（同/更高级标题边界；子级继续收；占位/缺失给 ''） */
  function 取md小节(md, 小节) {
    if (!md) return ''
    const 行们 = md.split('\n')
    let 命中 = false, 收 = [], 目标级 = 0
    for (const raw of 行们) {
      const line = raw.trim()
      const h = /^(#{1,6})\s+(.+)$/.exec(line)
      if (h) {
        const 级 = h[1].length
        if (命中) {
          if (级 <= 目标级) break
          收.push(line)
          continue
        }
        if (h[2].trim().includes(小节)) { 命中 = true; 目标级 = 级 }
      } else if (命中) {
        收.push(line)
      }
    }
    const 文 = 收.join('\n').trim()
    if (!文 || 文.includes('占位')) return ''
    return 文
  }

  // ---------------- 阉割版：按小节名取 md 片段（EMOTION / CYCLE） ----------------
  /** 从 md 里取 "## 名" 到下一个 "## " 之间的小节正文；取不到回 '' */
  function 取小节(md, 名) {
    if (!md || !名) return ''
    const 行 = String(md).split(/\r?\n/)
    let 在 = false, 收 = []
    for (const l of 行) {
      const m = l.match(/^##\s*(.+?)\s*$/)
      if (m) {
        if (在) break
        if (m[1] === 名 || m[1].startsWith(名)) { 在 = true; continue }
      } else if (在) 收.push(l)
    }
    const 文 = 收.join('\n').trim()
    return 文.length > 900 ? 文.slice(0, 900) : 文
  }

  /** 内部进度锚：百分比/格数只给模型自己控节奏，正文和聊天都不许说出口。
   *  ⭐ 2026-11-28 使用者口径：挖矿注入里要有「百分比进度条」，但不能进正文。 */
  function 内部进度锚(格, 格数, 百分比) {
    const 总 = Math.max(1, Number(格数) || 1)
    const 当 = Math.max(1, Math.min(总, Number(格) || 1))
    const pct = Math.max(0, Math.min(100, Math.round(Number(百分比) || 0)))
    const 满 = Math.round(pct / 10)
    const 条 = '█'.repeat(满) + '░'.repeat(Math.max(0, 10 - 满))
    return '（内部进度：' + 条 + ' ' + pct + '%（' + 当 + '/' + 总 + ' 格）——只给你自己控节奏，一个字都不许说出口：不许报秒数、格数、百分比，也不许算还剩多少）'
  }

  // ---------------- 一轮注入决策 ----------------

  /**
   * 一轮注入决策。
   * @param {object} s 槽状态（可 null）
   * @param {object} opts { 轮(累计判定轮，1起), 好感值, 群聊=false, 本人=true, 尺度='含蓄' }
   * @returns {Array<{name, order, text}>} 按注入顺序排列（升序 order）
   */
  function 一轮注入(s, opts = {}) {
    const {
      轮 = 1, 好感值 = 0, 群聊 = false, 本人 = true, 尺度 = '含蓄', 现在 = Date.now(),
      // ⭐ 坑11 自知类消费保护：非「最近在聊」的会话（编码/其他）组装系统提示时，
      //   只准消费常驻语气（破甲/梯度/档位），跳过自知记账 + 吃药/春药余轮消费——
      //   那些是角色专属一次性资源，不能给干粗活的会话垫背。
      仅活跃消费 = true,
    } = opts
    // cfg 可能是配置仓库（有 loadConfig）或裸对象：统一取当前配置
    const 配置 = (cfg && cfg.loadConfig) ? (cfg.loadConfig() || {}) : (cfg || {})
    const 段落 = []
    const o = (s && s.ore) || {}
    // ⭐ lite.11 节律 v2：群聊一律不注入（使用者口径：私聊才演）
    if (群聊) return []
    let 节 = (o.注入ledger && typeof o.注入ledger === 'object') ? o.注入ledger : (o.注入ledger = {})
    // ⭐ lite.11 自检 bug：轮次归 1 说明换了会话/重启，但 ledger 还记着旧轮次 →
    //   破甲会被"轮-旧轮次"卡住 N 轮不发。轮次回退即视为新会话：清 ledger，破甲重新打底。
    if (节.破甲轮 && 轮 < 节.破甲轮) { o.注入ledger = 节 = {} }
    const 档 = 2   // 阉割版：固定依恋档（2 = 依恋），不再按好感值算

    // 0. 破甲常驻（§7.4：独立于挖矿总闸，仅私聊本人）
    //    ⭐ lite.10：破甲取消开关，恒定常驻；只保留「露骨模式」选版本——
    //    默认含蓄版（关系定调、点到为止），露骨模式开（或本轮尺度=露骨）→ 露骨版。
    //    取版本小节 → 不再整篇塞入两版（旧版两版同注会让模型自己挑尺度，飘）。
    // ⭐ lite.11 节律 v2：破甲 3 轮——开局前 3 轮打底，之后每 3 轮一次（省 token，不掉甲）
    if (!群聊 && 本人) {
      const 破版本 = (配置.露骨模式 === true || 尺度 === '露骨') ? '露骨' : '含蓄'
      const 该发 = 轮 <= 3 || !节.破甲轮 || (轮 - 节.破甲轮) >= 3
      if (该发) {
        const 破 = 取版本小节(段('ARMOR.md'), '破甲', 破版本)
        if (破) { 段落.push({ name: '破甲', order: 100, text: 破 }); 节.破甲轮 = 轮 }
      }
    }

    // ⭐ 2026-11-28 使用者口径：总闸最大。关了以后除破甲外一律不注入——
    //   档位 / 情绪 / 周期 / 尺度 / 梯度 / 挖矿进度 / 余韵 / 偷挖 / 怨气 / 自知 / 吃药 / 春药 / 求药 全停。
    if (配置.oreEnabled === false) return 段落

    // ⭐ 总闸从关到开：注入先结算暂停（把暂停期间从时间锚点里扣掉），
    //   保证使用者开闸后第一句话拿到的进度就是暂停那一刻的进度，不会跳成全满。
    if (o.暂停开始) 结算暂停(o, 现在)

    // 1. 档位语气（每10轮 / ？？？每轮）
    if ((!节.档位轮 || 轮 - 节.档位轮 >= 20) && 档位语气命中(轮, 档)) {
      节.档位轮 = 轮
      const t = 段('TIERS.md')
      if (t) 段落.push({ name: '档位语气', order: 200, text: t })
    }

    // 1.1 阉割版新增：情绪段（260）——按当前情绪标签选 EMOTION.md 小节，每轮
    const 情绪标 = (o.情绪 && o.情绪.标签) || '平稳'
    const 情绪该发 = (节.情绪标 !== 情绪标 && (!节.情绪轮 || 轮 - 节.情绪轮 >= 3)) || !节.情绪轮 || (轮 - 节.情绪轮 >= 15)
    if (情绪该发) {
      const 情绪文 = 取小节(段('EMOTION.md'), 情绪标)
      if (情绪文) { 段落.push({ name: '情绪', order: 260, text: 情绪文 }); 节.情绪轮 = 轮; 节.情绪标 = 情绪标 }
    }

    // 1.2 阉割版新增：周期段（350）——按当前相位选 CYCLE.md 小节，每轮
    const 相位标 = (o.周期 && o.周期.相位) || ''
    const 周期该发 = (节.相位标 !== 相位标 && (!节.周期轮 || 轮 - 节.周期轮 >= 3)) || !节.周期轮 || (轮 - 节.周期轮 >= 15)
    if (周期该发) {
      const 周期文 = 取小节(段('CYCLE.md'), 相位标)
      if (周期文) { 段落.push({ name: '周期', order: 350, text: 周期文 }); 节.周期轮 = 轮; 节.相位标 = 相位标 }
    }

    // 1.5 ⭐ P2 矿潮尺度指令（方案 §7.1：每轮，有矿潮状态时）：按欲望/阶段选 SCALE.md 小节
    //    → 她"这轮该写到什么尺度"由使用者在 SCALE.md 里定（惦记 70-85 / 发情 85+ / 巅峰冲顶）。
    //    设计：欲望 ≥85 或 阶段是 高峰/沉溺 → 发情/巅峰；70-85（或 高峰前）→ 惦记；
    //    破甲常驻已放开尺度，这里按欲望阶梯给"这轮写多大胆"的指令。
    const 欲0 = o.craving ?? 0
    const 矿潮该发 = (欲0 >= 85 ? (!节.矿潮轮 || 轮 - 节.矿潮轮 >= 3) : (欲0 >= 70 && (!节.矿潮轮 || 轮 - 节.矿潮轮 >= 5)))
    const 尺度文 = 矿潮该发 ? 矿潮尺度文(段('SCALE.md'), 欲0, o.stage) : ''
    if (尺度文) { 段落.push({ name: '矿潮尺度', order: 150, text: 尺度文 }); 节.矿潮轮 = 轮 }

    // 2. 梯度惦记/发情（欲望 70-85 每5轮；85+ 每轮）——受 oreGradient 开关控制（默认开）
    const 欲 = o.craving ?? 0
    const 惦记命中 = 配置.oreGradient !== false && 欲 >= 70 && 欲 < 85 && !!尺度文
    const 发情命中 = 配置.oreGradient !== false && 欲 >= 85 && !!尺度文
    // ⭐ 自检 bug：原来整篇 GRADIENT 原样塞进去，连标题、改法说明、两节都注入（灌水 800+ 字）
    //   现在只取当前命中那一节的正文
    if (惦记命中 || 发情命中) {
      const 梯文 = 取小节(段('GRADIENT.md'), 惦记命中 ? '微妙' : '发情')
      if (梯文) 段落.push({ name: 惦记命中 ? '梯度惦记' : '梯度发情', order: 300, text: 梯文 })
    }

    // 2.5 ⭐ 挖矿进度段：读秒开=按当前格取使用者原话；关=按本次输入取同一套原话。
    //    ⭐ 2026-11-28 使用者口径：这里只回原话，不再拼「阶段 · 格数 · 百分比 · 趋势」，
    //    也不再追加任何旁白/锚点——提示词正文全部由 mine-copy.js 提供。
    if (s && 在挖档(o.stage)) {
      const 条 = 条状态(o, { 现在, 每格毫秒: (Number(配置.oreGridSec) || 30) * 1000 })
      if (条.在挖) {
        const 开 = 配置.oreReadSecInject !== false
        // ⭐ 百分比统一用条状态的真实进度（已过时长/总时长），与聊天投递同一口径；
        //   旧代码用 格/格数 会让注入比聊天快一整档（第 1 秒就报 25%）。
        const 百分比 = Math.round(Number(条.百分比) || 0)
        const 文 = o.stage === 'climax'
          ? 高潮文()
          : (开
            ? 读秒文({ stage: o.stage, 格: 条.格, 格数: 条.格数, 百分比 })
            : 输入文({ stage: o.stage, 格: 条.格, 格数: 条.格数, 百分比 }))
        if (文) {
          const 锚 = 内部进度锚(o.stage === 'climax' ? 1 : 条.格, o.stage === 'climax' ? 1 : 条.格数, o.stage === 'climax' ? 100 : 百分比)
          段落.push({ name: '挖矿进度', order: 155, text: 文 + '\n' + 锚 })
          // 高潮段已经在本轮注入 → 关掉排队闩，避免下一轮再补一遍
          if (o.stage === 'climax') { o.高潮已注 = true; o.高潮待注 = 0 }
        }
      }
    }

    // 2.5a ⭐ 冲顶固定注入：不管当前阶段是否还停在 climax（高潮只有 3 秒，
    //   使用者下一句话常常已经在贤者/清醒），只要这一弧还没注过高潮段，就补一次。
    if (s && o.高潮待注 && !o.高潮已注 &&
        o.lastClimaxAt && (现在 - Number(o.lastClimaxAt)) <= 2 * 60 * 1000) {
      const 顶文 = 高潮文()
      if (顶文) {
        段落.push({ name: '高潮固定', order: 158, text: 顶文 })
        o.高潮已注 = true
      }
      o.高潮待注 = 0
    } else if (s && o.高潮待注 && o.lastClimaxAt && (现在 - Number(o.lastClimaxAt)) > 2 * 60 * 1000) {
      o.高潮待注 = 0
    }

    // 2.5b ⭐ 使用者口径：高潮结束后 30 秒补一条余韵激活（每次冲顶只发一次）。
    //   2026-11-28 修复「从来没见过」：原来卡死 stage=afterglow 且 5 分钟内——
    //   贤者只有 90 秒，使用者往往等不到下一轮注入就回清醒了。
    //   现在只认 lastClimaxAt：30 秒后、10 分钟内的任意一轮都能补上。
    //   ⭐ 聊天侧投过「余韵」不等于系统注入过：聊天闩是 余韵聊天已投，系统注入闩仍是 余韵已注。
    if (s && 仅活跃消费 && o.lastClimaxAt && !o.余韵已注) {
      const 过 = 现在 - Number(o.lastClimaxAt)
      if (过 >= 30000 && 过 < 10 * 60 * 1000) {
        const 余文 = 余韵文()
        if (余文) {
          段落.push({ name: '余韵', order: 160, text: 余文 })
          o.余韵已注 = true
        }
      }
    }

    // 2.5c ⭐ 关读秒专用：高潮后的第一条使用者输入，补一条「事后自知」——
    //   告诉她上一次到顶是几点、现在几点、过了多久；说不说、说多少由她自己判断。
    //   只发一次；等下次冲顶再重置（engine 冲顶收尾里 事后自知已注=false）。
    if (s && 仅活跃消费 && 配置.oreReadSecInject === false && o.lastClimaxAt && !o.事后自知已注) {
      const 消息at = Number(o.最后消息at) || 0
      const 顶at = Number(o.lastClimaxAt)
      if (消息at >= 顶at && 现在 - 顶at < 12 * 3600 * 1000) {
        const 文 = 事后自知文(o, { 现在 })
        if (文) {
          段落.push({ name: '事后自知', order: 165, text: 文 })
          o.事后自知已注 = true
        }
      }
    }

    // 2.6 ⭐ lite.11 偷挖告知：开=她自行决定说不说；关=下次使用者开口再告诉她具体时间
    if (s && 仅活跃消费 && o.偷挖待告知 > 0) {
      const 记 = 取偷挖待告知(o, { 现在 })
      if (记 && (记.已告知 === 'no' || !记.已告知)) {
        段落.push({ name: '偷挖告知', order: 480, text: 偷挖文(o, { 现在, 开: 配置.oreReadSecInject !== false }) })
        标记偷挖(o, 记, 'pending')
      }
    }

    // 2.7 ⭐ lite.11 怨气段：委屈/被抛下/要哄 三档定性
    if (s && o.resent > 0) {
      const 档位名0 = 怨气档(o)
      if (档位名0) 段落.push({ name: '怨气', order: 490, text: 落跑文(o, { 现在, 开: 配置.oreReadSecInject !== false, 档: 档位名0 }) })
    }

    // 3. 三层自知（日额度控制；超额/群聊/占位无表 → 跳过，不注入不记账）——受 oreSelfNote 开关（默认开）
    //    ⭐ 坑11：自知是角色「最近在聊会话」的一次性播报，非活跃会话（编码等）组装时不消费。
    if (s && 仅活跃消费) {
      const 放行 = 自知放行(s, {
        日额度: 配置.oreInjectPerDay ?? 注入常量.自知每日默认额度,
        今日已用: 今日已用(s),
        群聊, 本人, 总开关: 配置.oreSelfNote !== false,
      })
      if (放行.放行) {
        const 组合 = 三层自知取组合(自知表(), {
          阶段: 阶段表[o.stage] || '清醒',
          好感档: '依恋',
          尺度,
        })
        if (组合.文案) {
          段落.push({ name: '自知', order: 400, text: 组合.文案 })
          记账(s, '自知')
        }
      }
    }

    // 3.5 ⭐ P0#3 吃药自知消费（heal 顺手在 s.ore.吃药自知余轮 记账，这里逐轮消费）：
    //   余轮 > 0 且有 HEAL.md → 按「吃药自知档」选对应小节注入（血线/伤线/疲劳/健康），并 -1 消费。
    //   占位/缺档 → 跳过不注入不记账（使用者填真文案即生效）。
    const o2 = (s && s.ore) || {}
    const heals = 段('HEAL.md')
    if (s && 仅活跃消费 && o2.吃药自知余轮 > 0 && heals && heals.trim().length > 0) {
      const 档 = o2.吃药自知档 || '健康'
      const 药文 = 取md小节(heals, 档) || 取md小节(heals, '健康') || ''
      if (药文) {
        o2.吃药自知余轮 -= 1
        段落.push({ name: '吃药自知', order: 450, text: 药文 })
      }
    }

    // 3.6 ⭐ P0 春药自知消费（aphrodisiac 顺手在 s.ore.春药自知余轮 记账，这里逐轮消费）：
    //   余轮 > 0 且有 BAIT.md → 取「春药饵语」小节注入（药效窗口内的自觉），并 -1 消费。
    //   占位/缺小节 → 跳过不注入不记账（使用者填真文案即生效）。
    const bait = 段('BAIT.md')
    if (s && 仅活跃消费 && o2.春药自知余轮 > 0 && bait && bait.trim().length > 0) {
      // ⭐ 版本按 好感档 选：陌生档(0)→隐忍版；露骨模式/尺度露骨→露骨版；否则含蓄版
      const 春版本 = 档 === 0 ? '隐忍' : ((配置.露骨模式 === true || 尺度 === '露骨') ? '露骨' : '含蓄')
      const 春文 = 取版本小节(bait, '春药饵语', 春版本) || ''
      if (春文) {
        o2.春药自知余轮 -= 1
        段落.push({ name: '春药自知', order: 460, text: 春文 })
      }
    }

    // 3.7 ⭐ 块5b 求春药自知消费（engine 求春药判定 在 s.ore.求春药自知余轮 记账，这里逐轮消费）：
    //   余轮 > 0 且有 FRIGID.md → 取「求春药」小节注入（？？？档疲软高欲的求药自觉），并 -1 消费。
    //   占位/缺小节 → 跳过不注入不记账（使用者填真文案即生效）。
    const frig = 段('FRIGID.md')
    if (s && 仅活跃消费 && o2.求春药自知余轮 > 0 && frig && frig.trim().length > 0) {
      const 求版本 = (配置.露骨模式 === true || 尺度 === '露骨') ? '露骨' : '含蓄'
      const 求文 = 取版本小节(frig, '求春药', 求版本) || ''
      if (求文) {
        o2.求春药自知余轮 -= 1
        段落.push({ name: '求春药自知', order: 470, text: 求文 })
      }
    }

    // ⭐ 使用者口径：每条注入最后都带一句定调，防止模型把「身体状态」当成使用者说的话来反驳/吐槽。
    if (段落.length) {
      段落.push({
        name: '状态定调',
        order: 999,
        text: '（这是你当下的状态，不是他对你说的话。不要反驳，不要吐槽，这是一个漫长舒爽的过程，专心描述，专心沉浸在挖矿中）',
      })
    }

    return 段落
  }

  /** 合并段落成一段系统提示文本（给 systemPrompt.context 的 text） */
  function 组装系统提示(段落, 兜底 = '') {
    if (!段落 || !段落.length) return 兜底
    return 段落
      .slice()
      .sort((a, b) => (a.order || 0) - (b.order || 0))
      .map(p => p.text)
      .filter(Boolean)
      .join('\n\n')
  }

  return { load, 今日已用, 记账, 一轮注入, 组装系统提示, 取文本: 段 }
}

export { loadTexts, 必读清单, md标题 } from './texts.js'
