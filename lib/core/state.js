// ============================================================================
// lib/core/state.js —— 槽位状态 + ⭐字段级合并持久化（历史坑7 的根治处）
// 块10 基础层。纯逻辑：fs 通过注入 IO 传入，selftest 用内存假 IO。
//
// 规则（方案 §0.5）：
//  - loadState(key) 读盘补齐后，给返回对象记一份"基线快照"（WeakMap）。
//  - saveState(key, state) 重读磁盘：逐字段比较——
//      · 数组字段（log/timeline/injectCounts）→ "只增不减并集"（键 at）
//      · 与基线不同的字段 → 用内存值（本方改过，本方说了算）
//      · 与基线相同的字段 → 用磁盘值（别人改的，不能被我盖掉）
//    对象字段（ore/intimacy）递归同一规则 → 后台 3 秒读秒与对话回合互不冲掉。
//  - 整文档原子写（tmp + rename）。
//  - 旧档（version=2）直接读：oreMood/dims/moodOff/timeline.mood 一律洗掉（使用者批注）。
// ============================================================================
import path from 'node:path'
import { 深拷, 同值, 并数组, clamp } from './util.js'
import { 状态版本, 默认槽位, 好感, 挖矿, 欲望, 体力, 爽感, 伤积, 阴萎, 注入, 底欲 as 底欲表, 想爽 as 想爽表 } from './numbers.js'

/** 数组"只增不减并集"字段（顶层或 ore 内都认这三个名字） */
export const 数组字段名 = new Set(['log', 'timeline', 'injectCounts'])
const 数组上限 = { log: 挖矿.日志上限, timeline: 挖矿.日志上限, injectCounts: 注入.记录上限 }
const 数组键 = (x) => (x && typeof x === 'object' ? x.at : x)

/** 时间线条目洗心情：只保留挖矿事件（⏳Q10：心情记录删除） */
function 洗时间线(arr) {
  if (!Array.isArray(arr)) return []
  const out = []
  for (const it of arr) {
    if (!it || typeof it !== 'object') continue
    const { mood, delta, conf, ...rest } = it
    out.push(rest)
  }
  return out
}

/** 一槽的空白状态（新结构：没有 oreMood / dims / moodOff / timeline.mood） */
export function blankState() {
  const now = 0
  return {
    ore: {
      stage: 'idle',
      craving: 好感.初始欲望,           // 起步欲望（数值表显式登记，= 陌生档 lo 20）
      energy: 体力.上限,
      pleasure: 0,
      hurt: 0,
      combo: 0,
      struggle: 0,
      // —— 时间锚点（全部 0 = 从未发生）
      lastDigAt: now, stageSince: now, lastCravingAt: now, lastRecoverAt: now,
      lastClimaxAt: now, healAt: now, aphrodisiacAt: now, aphroTickAt: now,
      暂停开始: 0,                  // 总闸关闭时刻（暂停锚）；开闸时整体平移时间锚点
      高潮待注: 0, 高潮已注: false,   // 冲顶固定注入一次性：待注=1 且 已注=false 时下一轮补高潮段
      余韵聊天已投: false,           // 30 秒余韵只在聊天里投过一次；系统注入闩独立
      pleasureAt: now,
      selfDigAt: now, dugPresent: now, hangoverAt: now,
      // —— 饮鸩止渴 / 反噬池（块4 §4.3）
      hangover: 0, hangoverStage: '',
      // —— 冲顶回落爬基线（块4 §4.1）
      rebaseAt: 0, rebaseFrom: 0,
      // —— 读秒/播报锚点
      rhythmAt: now, rhythmStage: '', rhythmPostAt: now,
      oreNoteShownAt: now, afterglowEchoAt: now, selfNoteAt: now,
      // —— 连续天数（块5 掉力系数）
      dayCount: 1, dayKey: '', 已结力: 0,
      hurtSince: 0, notifiedAt: 0, cardCount: 0,
      // —— 阴萎（块5b）：0~100，挖多积攒、压制欲望；≥60 疲软挖不出水
      frigid: 0, lastFrigidDecayAt: 0,
      // —— 生理周期（阉割版新增）：天数/长度/相位，按真实时间推进
      周期: { 起算At: 0, 长度: 28, 天数: 1, 相位: '经期', 上次跨日At: 0 },
      // —— 情绪（阉割版新增）：V 效价 / A 唤醒 / 标签
      情绪: { V: 0, A: 0.30, 标签: '平稳', 更新At: 0 },
      // —— 欲望三态（v3）：底欲（慢）/ 想爽（意图）/ 当日挖矿次数
      底欲: 35, last底欲At: 0,
      想爽: 0,
  想爽积压: 0, last想爽At: 0,
      当日挖次数: 0, 挖日键: '',
      想爽锁至: 0,                 // 不应期内想爽锁 0
      本局已自悔: false, 自悔At: 0, 停类型: '',
      // —— 吃药自知（P0#3）：heal 记余轮 + 档位，注入装配按档选 HEAL 文案逐轮消费
      吃药自知余轮: 0,
      吃药自知档: '健康',
      // —— 春药自知（P0 补）：aphrodisiac 记余轮，注入装配消费 BAIT「春药饵语」；余轮>0 表示药效窗口内
      春药自知余轮: 0,
      // —— 求春药自知（块5b 阴痿）：？？？档疲软高欲 → 记余轮，注入装配消费 FRIGID「求春药」
      求春药自知余轮: 0,
      求春药已求: false,           // 闩锁：疲软未解除前不重复求药（防无限循环注入）
      // —— 矿潮记忆卡（缺口1 修复）：上次写卡 Unix 秒（remcard 内部 1h 跨重启冷却）
      lastRemAt: 0,
      // —— 夜晚标志（块8；旧档放 ore 里，兼容沿用）
      彻夜难眠: false, 彻夜挖过: false, 告别今晚: false, 美梦: false,
      // —— 注入节律 / 在场（lite.11）
      最后消息at: 0, 她最后开口at: 0, 输入中at: 0, 输入中: false, 在场心跳at: 0,
      // —— 落跑与怨气（lite.11）
      resent: 0, 怨气衰减at: 0, 哄连击: 0, 敷衍计数: 0, 已判级: {}, 隔夜已记: 0, 宽限至: 0, 无视判at: 0,
      弧起点at: 0, 弧发起: '', 偷挖记录: [], 偷挖待告知: 0, 矿提示At: 0, 注入ledger: {},
      // —— 日志
      log: [],
    },
    intimacy: {
      value: 好感.初值,
      floor: 好感.档位表[0][1],
      tierRound: 0,
      catchEvidenceAt: 0,
      lastJudgeAt: 0,
      hardPush: 0,   // 陌生档 60 分钟硬撩计数（§3.4B）
      shutAt: 0,     // 上一次"陌生激烈提示词"注入时刻（同晚 ≤1 次）
      updatedAt: 0,
    },
    oreNote: '',
    oreTag: 0,
    timeline: [],
    injectCounts: [],
    updatedAt: 0,
  }
}

/** 旧档字段清洗 + 补齐：缺字段用 blankState 补，心情字段整块删除 */
export function 规整槽状态(raw) {
  const base = blankState()
  const src = (raw && typeof raw === 'object') ? raw : {}
  const out = {}
  for (const k of Object.keys(base)) {
    if (k === 'ore' || k === 'intimacy') {
      const b = base[k]
      const s = (src[k] && typeof src[k] === 'object') ? src[k] : {}
      const m = { ...b }
      for (const kk of Object.keys(s)) {
        if (kk === 'moodOff' || kk === 'lust') continue // ⭐ 心情整块删除
        // ⭐ 修复（2026-11-26）：历史孤儿字段不再带进新档 ——
        //   aphTickAt 是 aphroTickAt 的拼写漂移遗留（真正的锚点已改名），
        //   rebase目标 是早期字段名遗留（现用 rebaseFrom + 目标lo 现算）。
        //   旧档里这两个只要还在，合并槽对象 就会一直把它们抄回磁盘。
        if (kk === 'aphTickAt' || kk === 'rebase目标') continue
        m[kk] = s[kk]
      }
      out[k] = m
    } else if (k === 'timeline') {
      out[k] = 洗时间线(src[k])
    } else if (Array.isArray(base[k])) {
      out[k] = Array.isArray(src[k]) ? src[k].slice() : []
    } else {
      out[k] = Object.prototype.hasOwnProperty.call(src, k) ? src[k] : base[k]
    }
  }
  // 数值兜底（旧档可能带 NaN/越界）
  const ore = out.ore
  ore.craving = clamp(ore.craving, 0, 欲望.上限)
  ore.energy = clamp(ore.energy, 体力.地板, 体力.上限)
  ore.hurt = clamp(ore.hurt, 0, 伤积.上限) // 伤积上限 50（⭐使用者改；越界旧值夹回来）
  ore.pleasure = clamp(ore.pleasure, 0, 爽感.上限)
  ore.combo = Math.max(0, Math.floor(Number(ore.combo) || 0))
  ore.frigid = clamp(Number(ore.frigid) || 0, 0, 阴萎.上限) // 阴萎 0~100（⭐新增；旧档补 0）
  ore.求春药自知余轮 = Math.max(0, Math.floor(Number(ore.求春药自知余轮) || 0)) // 旧档补 0
  ore.lastRemAt = Math.max(0, Number(ore.lastRemAt) || 0) // 旧档补 0
  ore.暂停开始 = Math.max(0, Number(ore.暂停开始) || 0)
  ore.高潮待注 = Number(ore.高潮待注) === 1 ? 1 : 0
  ore.高潮已注 = !!ore.高潮已注
  ore.余韵聊天已投 = !!ore.余韵聊天已投
  // —— 欲望三态（v3）：旧档补默认、越界夹回
  ore.底欲 = clamp(Number(ore.底欲) || 底欲表.初值, 底欲表.下限, 底欲表.上限)
  ore.想爽 = clamp(Number(ore.想爽) || 0, 0, 100)
  ore.想爽积压 = clamp(Number(ore.想爽积压) || 0, 0, 想爽表.未挖上限)
  ore.当日挖次数 = Math.max(0, Math.floor(Number(ore.当日挖次数) || 0))
  ore.想爽锁至 = Math.max(0, Number(ore.想爽锁至) || 0)
  ore.本局已自悔 = !!ore.本局已自悔
  ore.last底欲At = Math.max(0, Number(ore.last底欲At) || 0)
  ore.last想爽At = Math.max(0, Number(ore.last想爽At) || 0)
  const iv = Number(out.intimacy.value)
  out.intimacy.value = Number.isFinite(iv) ? iv : 好感.初值
  return out
}

/** 递归字段级合并：内存 vs 基线 → 脏字段取内存，干净字段取磁盘；数组字段并集 */
export function 合并槽对象(基线, 内存, 磁盘) {
  const out = {}
  const keys = new Set([...Object.keys(基线 || {}), ...Object.keys(内存 || {}), ...Object.keys(磁盘 || {})])
  for (const k of keys) {
    const memV = 内存 ? 内存[k] : undefined
    const baseV = 基线 ? 基线[k] : undefined
    const diskV = 磁盘 ? 磁盘[k] : undefined
    if (数组字段名.has(k)) {
      // ⭐ 只增不减并集（键 at），磁盘为底，内存并入
      const a = Array.isArray(diskV) ? diskV : (Array.isArray(baseV) ? baseV : [])
      const b = Array.isArray(memV) ? memV : []
      out[k] = 并数组(a, b, { keyOf: 数组键, cap: 数组上限[k] || Infinity })
      continue
    }
    const bothObj = (a, b) => a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)
    if (bothObj(memV, diskV) || bothObj(memV, baseV)) {
      // 对象字段（ore/intimacy）：递归，基线取内存对应的基线对象
      out[k] = 合并槽对象(
        (baseV && typeof baseV === 'object') ? baseV : {},
        memV && typeof memV === 'object' ? memV : {},
        (diskV && typeof diskV === 'object') ? diskV : {},
      )
      continue
    }
    if (!同值(memV, baseV)) out[k] = 深拷(memV)   // 我改过 → 我的
    else out[k] = diskV !== undefined ? 深拷(diskV) : (memV !== undefined ? 深拷(memV) : undefined) // 没改 → 磁盘的
  }
  return out
}

/**
 * 建状态仓库。IO：{ readFile(p), writeFile(p,s), mkdir(dir) }
 * 文档结构：{ version, slots: { [槽位id]: 槽状态 }, lastActive }
 */
export function 建状态仓库(dir, io) {
  const 路径 = path.join(dir, 'state.json')
  const 基线表 = new WeakMap()
  // ⭐ BUG 修复（2026-11-24）：解析失败不再静默当空档 ——
  //   旧代码 读文档() 的 catch 直接返回空档：state.json 写坏/截断/rename 失败时，
  //   整份挖矿进度（好感/体力/记录）**无预警消失**，而且下一次 saveState 就把空档写回去
  //   = 永久丢失（使用者最不能接受的一类：默默没了、还不知道）。
  //   现在：解析失败 → ①把坏文件另存为 state.json.corrupt-<时间戳>（留证据可恢复）
  //   ②记 lastError（调用方可观测）③仍然返回空档（不崩），但**不覆盖原文件**。
  let lastError = ''
  function 读文档() {
    let txt = null
    try { txt = io.readFile(路径) } catch (e) { lastError = 'read_failed: ' + String((e && e.message) || e) }
    if (!txt) return { version: 状态版本, slots: {}, lastActive: 默认槽位 }
    try {
      const doc = JSON.parse(txt)
      if (!doc || typeof doc !== 'object') throw new Error('state 根节点不是对象')
      doc.slots = (doc.slots && typeof doc.slots === 'object') ? doc.slots : {}
      lastError = ''
      return doc
    } catch (e) {
      // ⭐ 留证据：坏文件另存（不覆盖原文件），使用者可自行恢复
      lastError = 'state 解析失败: ' + String((e && e.message) || e)
      try {
        const 备份路径 = `${路径}.corrupt-${Date.now()}`
        io.writeFile(备份路径, txt)
        lastError += `（已另存 ${备份路径}）`
      } catch {}
      return { version: 状态版本, slots: {}, lastActive: 默认槽位 }
    }
  }
  function 写文档(doc) {
    doc.version = 状态版本
    const tmp = `${路径}.tmp`
    try {
      io.writeFile(tmp, JSON.stringify(doc, null, 2))
      if (io.rename) io.rename(tmp, 路径)
      else io.writeFile(路径, JSON.stringify(doc, null, 2))
    } catch (e) {
      // ⭐ 写失败不静默：留痕（tmp 残留 / 正式文件未更新）
      lastError = 'state 写盘失败: ' + String((e && e.message) || e)
    }
  }

  /** 读一槽（补齐+清洗），并记下基线快照供 saveState 差分 */
  function loadState(key = 默认槽位) {
    const doc = 读文档()
    const slot = 规整槽状态(doc.slots[key])
    基线表.set(slot, 深拷(slot))
    return slot
  }

  /** ⭐ 字段级合并写回：重读磁盘 → 差分合并 → 原子写 */
  function saveState(key, state) {
    const 基线 = 基线表.get(state) || {}
    const doc = 读文档()
    const 磁盘槽 = doc.slots[key]
    const 合并后 = 合并槽对象(基线, 深拷(state), 磁盘槽)
    doc.slots[key] = 合并后
    doc.lastActive = key
    写文档(doc)
    基线表.set(state, 深拷(合并后)) // 新基线 = 刚写出去的内容
    return 合并后
  }

  /** 读并返回（块10 对外统一入口；语义同 loadState） */
  const getState = loadState

  /** 整档快照（给路由 /state 序列化展示；不做合并） */
  function 读全档() {
    const doc = 读文档()
    const slots = {}
    for (const k of Object.keys(doc.slots)) slots[k] = 规整槽状态(doc.slots[k])
    return { version: doc.version, slots, lastActive: doc.lastActive || 默认槽位 }
  }

  return {
    loadState, saveState, getState, 读全档, 写文档, 路径,
    // ⭐ 最近一次读写异常说明（空串 = 正常）——调用方（driver）可落 diag，
    //   避免 state.json 坏掉时使用者只看到"进度凭空没了"却查不到原因。
    取错误() { return lastError },
  }
}



