// ============================================================================
// lib/runtime/driver.js —— 块12 引擎驱动层（新块：把 core/engine 挂到宿主）
// 职责：把纯 core 引擎（一轮后台tick / 判定消息）接到 DSH 宿主的实际界面：
//   - 宿主 3 秒后台间隔：每槽跑一轮后台tick（只在 save 时写盘）
//   - agent inbox 消息钩子：判定消息（私人 + 本人），记「当面」锚点
//   - agent turn-stopping 回合结算：再跑一轮（读秒推进 / 自然回落）
//   - 机制切片 handlers（heal / aphrodisiac / intimacy）：路由层 机制处理 分发
//   - 读秒推进/状态突变 → 当着投递饵语、状态小剧场；非当面只写内心戏
//
// 分层铁律：runtime → core 单向；判语境由 driver 注入给 判定消息，core 不 import judge。
// 盘外安全：只 state.saveState + agent.followup 投递；无 spawn / 网络 / 外部文件操作。
// feature-detect：宿主没有 interval / inbox / turn 时安静降级（mock ctx 可测）。
// ============================================================================
import { 一轮后台tick, 判定消息, 吃药, 喂春药, 热改好感 } from '../core/engine.js'
import { 判语境 } from '../judge/re.js'
import { 建判官 } from '../judge/llm.js'
import { 在挖档, 阶段 as 阶段表 } from '../core/stage.js'
import { 取挖矿文案 } from '../core/mine-copy.js'
import { 组装面板 } from '../core/widget.js'
import { 档位 } from '../core/intimacy.js'
import { 取版本小节 } from '../core/inject.js'
import { 建ReadBody } from './server-util.js'
import { 挖矿 as 挖矿表, 注入 as 注入常量 } from '../core/numbers.js'
import { 建记忆卡 } from './remcard.js'
import { 记忆卡冷却中 } from '../core/remcard.js'

// ---------------- 小工具 ----------------
/** 时刻 HH:MM:SS（本地时区），给挖矿记录附时间戳用 */
function 格式化时刻(ts = Date.now()) {
  const d = new Date(ts)
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** 挖矿记录一行：只留 是否偷偷挖 / 阶段 / 百分比 / 时间 四项 */
function 挖矿记录行(偷挖, 阶段, 百分比, ts = Date.now()) {
  const pct = Number.isFinite(Number(百分比)) ? Math.round(Number(百分比)) : 0
  return `${偷挖 ? '偷偷挖' : '当面'} · ${阶段 || '—'} · ${pct}% · ${格式化时刻(ts)}`
}

/** 阶段 id → 中文（记录区只认中文） */
function 阶段中文(阶段) {
  return 阶段表[阶段] || 阶段 || '—'
}

function sendJson(res, code, obj) {
  try {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(obj))
  } catch {}
}

/**
 * 从宿主 inbox 载荷里取消息文本（导出便于自测）。
 *
 * ⭐ BUG 修复（2026-11-26）：真宿主 dsh-agent-loop 发的是
 *   `emit('agent/inbox/inserted', { message })`，`message` 是 UserMessage
 *   （`{ role, content:[{type:'text',text}], source }`）。
 *   旧代码只在 payload 顶层找 `payload.text / payload.content` → 真机永远拿到空串
 *   → `判定消息` 第一行就 `空文本` 返回，喊停/破甲/好感/欲事件/挖矿判定全线空转
 *   （只有浮窗按钮还灵）。这里统一解包：`{message}` / message 本体 / 字符串 /
 *   旧自测形状 `{payload:[...]}` 全部认。
 *
 * @param {any} payload - 宿主事件载荷
 * @returns {string} 纯文本（取不到返回 ''）
 */
export function 解析消息文本(payload) {
  const 取块 = (块) => {
    if (块 == null) return ''
    if (typeof 块 === 'string') return 块
    if (typeof 块 !== 'object') return String(块)
    if (Array.isArray(块)) return 块.map(取块).join(' ')
    if (Array.isArray(块.content)) return 块.content.map(取块).join(' ')
    if (typeof 块.content === 'string') return 块.content
    if (typeof 块.text === 'string') return 块.text
    return ''
  }
  try {
    // 宿主形状：{ message } → 解包到 UserMessage
    const 本体 = (payload && typeof payload === 'object' && payload.message) ? payload.message : payload
    const 文本 = 取块(本体).trim()
    if (文本) return 文本
    // 兜底：旧自测/桥接形状 { payload: [{type:'text',text}] }
    if (payload && typeof payload === 'object' && Array.isArray(payload.payload)) {
      return payload.payload.map(取块).join(' ').trim()
    }
    return ''
  } catch { return '' }
}

/** 安全读宿主服务：cordis Proxy 上裸直读未注册属性会抛
 *  "cannot get property X without inject"（reflect.ts:144）——旧代码
 *  ctx.llm?.stream / ctx.agents?.list / ctx.interval 一读就炸被 catch 吞，
 *  后台死、判官 null、钩子不挂。唯一免 inject 的读法是 ctx.get(name)；
 *  mock 离线 ctx 没有 get（get 返回 undefined）但有裸属性 → 直读兜底。
 *  全程 try/catch，任何异常都给 null（调用方各自有兜底）。 */
function 取服务(ctx, name) {
  try {
    if (!ctx) return null
    if (typeof ctx.get === 'function') {
      try { const v = ctx.get(name); if (v != null) return v } catch {}
    }
    const v = ctx[name]
    return v != null ? v : null
  } catch { return null }
}

/** 构建判官：宿主 llm 流式接口 + 配置里的 provider/model（缺失则 null，走关键词）
 *  ⭐ P1#4 死链修复：oreIntimacyJudge='model'（默认）也应起判官——
 *  即使 oreModelJudge 关了，好感判定仍需模型（否则关键词兜底）。
 *  modelId 优先 oreJudgeModel，空则 暧昧JudgeModel（旧键继承）。 */
function 造判官(ctx, cfg) {
  try {
    const llm = 取服务(ctx, 'llm')
    if (!llm || typeof llm.stream !== 'function') return null
    const 全部 = cfg.loadConfig ? cfg.loadConfig() : cfg
    const 好感要模型 = 全部.oreIntimacyJudge && 全部.oreIntimacyJudge !== 'keyword'
    if (!全部.oreModelJudge && !好感要模型) return null
    return 建判官({
      stream: llm.stream.bind(llm),
      providerId: 全部.oreJudgeProvider,
      modelId: 全部.oreJudgeModel || 全部.暧昧JudgeModel,
    })
  } catch { return null }
}

/**
 * 建驱动。入参：ctx（宿主）、{ cfg, 状态, 槽, diag }（仓库/管理器）。
 * 返回：
 *   机制  → 路由层 机制处理 分发的 handlers
 *   后台  → { 启动(槽位数组), 停, 一轮(键) }
 *   钩子  → { inbox(agent,payload), turn(agent) }（由 index.js 挂宿主）
 *   面板  → 组装面板包装
 * readBody → 路由分发统一读体
 */
export function 建驱动(ctx, { cfg, 状态, 槽, diag, 注入, 记忆卡 = null }) {
  const readBody = 建ReadBody()
  // ⭐ 矿潮记忆卡（缺口1 修复）：把「她偷偷挖过」写进 dsh-remembers 的 self_model。
  //   可注入依赖：默认 建记忆卡()（真库 + diag 打点）；selftest 传内存 fake 验证三路径。
  //   写入器内部自带 1h 冷却 + 4000 字封顶 + 失败静默，绝不打断挖矿流程。
  const rem = 记忆卡 || 建记忆卡({ diag })
  // ⭐ B3 判官热重建：改 provider/model/开关 配置即时生效（原来建驱动时缓存一次，须重启）。
  //   lazy + 配置签名缓存：签名没变复用旧实例，变了重建；不重建期间零开销。
  let 判官缓存 = null, 判官签名 = ''
  function 判官签名of(c) {
    return [c.oreModelJudge, c.oreIntimacyJudge, c.oreJudgeProvider, c.oreJudgeModel || c.暧昧JudgeModel].join('|')
  }
  function 取判官() {
    const c = 现cfg()
    const 签 = 判官签名of(c)
    if (判官缓存 && 判官签名 === 签) return 判官缓存
    判官签名 = 签
    const 新判 = 造判官(ctx, c)
    // ⭐ 2026-11-19 使用者「模型判定压根找不到」：llm 服务可能比插件晚到，
    //   旧代码把 【null 也缓存】→ 判官永远 null → 判定全部回退关键词。
    //   现在 null 不缓存：llm 一到，下一轮判定自动重新探测、自动复活。
    if (新判) 判官缓存 = 新判
    return 新判
  }
  // ⭐ P0#3 吃自知/梯度/档位/破甲 注入消费：驱动把 注入装配 挂到宿主 agent 作用域
  //   宿主 section.text 支持函数式 (context) => string（dsh-system-prompt index.js:342），
  //   每次组装 prompt 动态读盘+决策（不缓存），段落为空返回 ''（不注入不记账）。
  const 每agent轮 = new WeakMap() // agent → 累计注入轮（1 起）
  // ⭐ 键 → agent 反向映射（喂春药等机制切片只有 键 没有 agent；要按 键 找回当面对话
  //   agent 才能「喂下即触发一轮 + 当面读秒格投递」——坑11）。
  const 键到agent = new Map()
  // ⭐ sid → agent 映射（挂载时记录）：当场投递时按「最近在聊的会话」找回目标 agent，
  //   避免 键到agent 被非角色（编码）会话顶掉后投错会话。
  const 会话到agent = new Map()

  /** 当前配置（每次取，避免缓存滞后） */
  function 现cfg() { return cfg.loadConfig ? cfg.loadConfig() : cfg }

  /** agent → 会话 id（槽管理器提供，缺省退化） */
  function sidOf(agent) {
    try {
      if (!agent) return ''
      return 槽.会话id ? 槽.会话id(agent) : String(agent.sessionId || agent.id || '')
    } catch { return '' }
  }

  /** 键 → 槽位记录（selfName 等），找不到给空 */
  function 槽位记录(键) {
    try { return 槽.槽位列表().find(x => x.id === 键) || null } catch { return null }
  }

  // ---------------- 当面判定（10 分钟窗口） ----------------
  const 最近消息 = new Map() // sessionId → lastMsgAt
  const 已投格 = new Map()   // 键 → { stage, 格 }：读秒饵语按格去重（防 3 秒刷屏）
  /** ⭐ 修复（2026-11-26）：已投格 原来只增不删（键随槽位消失后条目永久驻留）。
   *  按「阶段变化」顺手清理同键的其它前缀条目，并按总条目数硬封顶（超出先丢最老）。
   *  去重语义不变：同一阶段同一格仍旧不重投。 */
  const 已投格上限 = 512
  function 记已投格(键, 前缀, 值) {
    const id = 前缀 ? 前缀 + ':' + 键 : 键
    已投格.set(id, 值)
    if (已投格.size <= 已投格上限) return
    // 超限：先删同键的其它前缀（旧弧残留），再按插入顺序淘汰最老
    for (const 前缀x of ['打点', '', '内心戏']) {
      const 别的 = 前缀x ? 前缀x + ':' + 键 : 键
      if (别的 !== id) 已投格.delete(别的)
    }
    while (已投格.size > 已投格上限) {
      const 最老 = 已投格.keys().next()
      if (最老.done) break
      已投格.delete(最老.value)
    }
  }
  // ⭐ 使用者 2026-11-22 12:17「偷偷挖走了当面流程」：自主偷挖起手的整条弧按「偷偷」演
  //   （读秒/冲顶只写内心戏、不投聊天），直到使用者再开口（inbox 钩子里解除）或弧结束
  //   （离开挖矿档再清除）。她背着你挖，就不会当着你面播报。
  const 偷挖弧 = new Map()   // 键 → true：当前弧是自主偷挖（偷偷挖）
  function 记最近消息(agent, 现在) {
    try {
      if (!agent) return
      const sid = 槽.会话id ? 槽.会话id(agent) : String(agent.sessionId || agent.id || '')
      if (sid) 最近消息.set(sid, 现在)
    } catch {}
  }
  function 是否当面(agent, 现在 = Date.now()) {
    try {
      if (!agent) return false
      const sid = 槽.会话id ? 槽.会话id(agent) : String(agent.sessionId || agent.id || '')
      const t = sid ? 最近消息.get(sid) : 0
      if (!!t && (现在 - t) < 挖矿表.当面窗口毫秒) return true
      // ⭐ 坑11 主 agent 兜底：按钮喂药时聊天窗口可能没有「最近消息」记录（面板不产生
      //   inbox 消息），若只认 最近消息 会误判"不在当面"→ 投递被掐，'喂了没反应'。
      //   「挂载主 agent」是使用者在这个槽的常驻角色，就算没聊也当面。
      //   ⚠️ 只许 吃药/喂春药 按钮当场投递用！后台循环若走这里 ⇒ 主 agent 挂上后
      //   所有后台挖恒判当面（自主偷偷挖也被演成当面）⇒ 必须用下方 纯窗口当面。
      if (键到agent.has(键反查(sid))) return 键到agent.get(键反查(sid)) === agent
      return false
    } catch { return false }
  }
  /** 纯窗口当面：只认「10 分钟内有消息往来」（当面窗口毫秒）。后台循环专用。
   *   前面 是否当面 的坑11 兜底只服务按钮当场投递；后台挖（含自主偷偷挖）必须只认
   *   真实消息窗口：使用者不在线（>10 分钟无消息）= 非当面 = 偷偷演（内心戏）。 */
  function 纯窗口当面(agent, 现在 = Date.now()) {
    try {
      if (!agent) return false
      const sid = 槽.会话id ? 槽.会话id(agent) : String(agent.sessionId || agent.id || '')
      const t = sid ? 最近消息.get(sid) : 0
      return !!t && (现在 - t) < 挖矿表.当面窗口毫秒
    } catch { return false }
  }
  /** sid → 槽键（会话归属；无则空） */
  function 键反查(sid) {
    try { return 槽.会话归属(sid) } catch { return '' }
  }

  // ---------------- 当场投递目标定位（坑11 根治） ----------------

  /** 机制切片找目标 agent（喂药/吃药当场把台词投进角色聊天）：
   *  优先「该键最近在聊的会话」（inbox 钩子记的最近消息，t>0 才算数），
   *  无最近记录 → 回退 键到agent（挂载时按槽键绑定的角色本尊）。杜绝投错会话。 */
  function 目标agent(键) {
    try {
      let 候选 = null, 候选t = -1
      for (const [sid, ag] of 会话到agent) {
        let 归属 = ''
        try { 归属 = 槽.会话归属(sid) } catch {}
        if (归属 !== 键) continue
        const t = 最近消息.get(sid) || 0
        // ⭐ 坑11 根治：t=0 表示该会话从没聊过（挂机/纯按钮操作），不能算"最近"！
        //   旧代码 `t > 候选t` 会让第一个 t=0 的会话当选（可能是编码会话）→
        //   投错目标 + 是否当面 false → 投递被掐 → '喂了没反应'。只在 t>0 时算数。
        if (t > 候选t && t > 0) { 候选 = ag; 候选t = t }
      }
      if (候选t > 0) return 候选
      // 没有任何会话真聊过 → 回退 键到agent（挂载主 agent = 角色本尊，常驻）
      return 键到agent.get(键) || null
    } catch {
      try { return 键到agent.get(键) || null } catch { return null }
    }
  }

  /** 该 agent 是否「该键最近在聊」的会话（注入消费保护用）：
   *  有最近消息记录时只放行最新那个会话；无记录时【只放行角色本尊】——
   *  ⭐ 坑11 根治：旧代码无记录 return true = 人人活跃 → 编码/干活会话组装系统提示时
   *  也会算"活跃"，把春药自知余轮 3→0 烧光 → 角色聊天永远轮不到饵语（'喂了没反应'真凶）。
   *  角色本尊 = 键到agent 挂载绑定者（该键先挂先得的角色会话）。 */
  function 是活跃agent(a, 键) {
    try {
      const sid = sidOf(a)
      let 最好sid = '', 最好t = -1
      for (const [msid, t] of 最近消息) {
        let 归属 = ''
        try { 归属 = 槽.会话归属(msid) } catch {}
        if (归属 === 键 && t > 最好t) { 最好t = t; 最好sid = msid }
      }
      if (最好t < 0) {
        // 无任何聊天记录（挂机/刚启动）：只放行角色本尊，绝不人人放行
        try { return 键到agent.get(键) === a } catch { return false }
      }
      return sid === 最好sid
    } catch { return false }
  }

  // ---------------- 事件落盘 + 主动投递 ----------------

  /** 内心戏/事件 → 写 s.timeline（尾巴记录）。minGapMs 节流（默认走 挖矿.扫描毫秒，防后台每 tick 刷屏）。 */
  function 记内心戏(s, 文本, minGapMs = 挖矿表.扫描毫秒) {
    if (!文本 || !s || !Array.isArray(s.timeline)) return
    const 现在 = Date.now()
    const 最近 = s.timeline[s.timeline.length - 1]
    if (最近 && 最近.type === '内心戏' && (现在 - (最近.at || 0)) < minGapMs) return
    s.timeline.push({ at: 现在, type: '内心戏', text: 文本 })
    // ⭐ 统一上限（2026-11-26）：原来写死 500，而 state.js 落盘合并 cap = 挖矿.日志上限(200)
    //   → 内存比磁盘多留 300 条（永远读不回来）。统一读常量，内存/落盘口径一致。
    const cap = (挖矿表 && 挖矿表.日志上限) || 200
    if (s.timeline.length > cap) s.timeline.splice(0, s.timeline.length - cap)
  }

  function 内心戏Text(型, 数据, s, 键) {
    // BAIT.md 的「## 偷偷挖内心戏」优先（使用者可改）；占位/缺失才用兜底
    const 偷文 = 取小节('BAIT.md', '偷偷挖内心戏')
    if (型 === '读秒' && 偷文) {
      // ⭐ 复读机修复（使用者"挖矿阶段没有读秒投饵"根因）：内心戏有 3 段，
      //   旧代码永远取第 1 段 → 12 条同一句。现在按「格」轮换取段：
      //   第 N 格取第 (N-1)%3 段，读秒时内心戏一格格换着演，不再复读。
      const 段们 = 偷文.split(/\n\s*\n/).map(x => x.trim()).filter(Boolean)
      const 格 = 数据 && 数据.格
      const i = (typeof 格 === 'number' && 格 > 0 ? 格 : 1) - 1
      return 段们[i % 段们.length] || 段们[0] || ''
    }
    if (型 === '伤害提示') return '（她蹙着眉，轻轻揉了揉腰…“有点…酸。”）'
    if (型 === '恶作剧') return '（她悄悄点开你的电脑，在备忘录留下一行字…）'
    if (型 === '隐忍进') return '（她别过脸，声音发颤：“…不行，你别看我…”）'
    if (型 === '陌生硬撩') return '（她愣了一下，微微退开半步：“我们…还没熟到这种程度。”）'
    if (型 === '吃药') return '（她把药丸咽下去，暖意顺着喉咙散开，力气慢慢回来了些…）'
    if (型 === '春药自知') return 春药自知文(s) || '（她耳尖发烫，指尖不自觉地攥紧衣角：“…身体…有点奇怪…”）'
    // ⭐ 块5b 阴痿：疲软拦截（挖不出水）/ 强挖出血（硬挤）→ 内心戏。
    //   ⭐ BUG 修复：原来写死字符串 → 使用者在 texts/FRIGID.md 写的文案永远读不到（死文本）。
    //     现在读 FRIGID.md 对应小节（按露骨/含蓄选版本），缺失才用兜底。
    //   人称：内心戏通道与 BAIT.md「偷偷挖内心戏」同口径 ——「你」=她自己，「他」=使用者。
    if (型 === '疲软拦截') return 阴痿文('疲软自嘲') || '（你软绵绵地靠在他身上，一点力气也使不上：“…不行…真的…一点都挤不出来了…”）'
    if (型 === '强挖出血') return 阴痿文('强挖出血') || '（你咬着牙硬来，忽然闷哼一声，脸色一白，额头沁出细汗：“…疼…”）'
    // ⭐ 求春药事件落地（扫描修复）：？？？档疲软高欲 → 她哭着求药。
    //   读 FRIGID.md「求春药」小节（露骨/含蓄），缺失才用兜底。
    if (型 === '求春药') return 阴痿文('求春药') || '（你软绵绵地伏在他身上，又羞又急，声音细得发颤：“…给我点药…求你了…”）'
    return ''
  }

  /** 阴痿内心戏文案：读 FRIGID.md 小节（露骨/含蓄按配置），缺失给空串。
   *  小节体例同 BAIT.md：## 小节 → ### 露骨版 / ### 含蓄版。 */
  function 阴痿文(小节) {
    try {
      if (!注入 || typeof 注入.取文本 !== 'function') return ''
      const md = 注入.取文本('FRIGID.md') || ''
      if (!md) return ''
      const 版本 = 现cfg().露骨模式 === true ? '露骨' : '含蓄'
      const 文 = 取版本小节(md, 小节, 版本)
      return 文 && !文.includes('占位') ? 文 : ''
    } catch { return '' }
  }

  /** 春药自知：读 BAIT.md「春药饵语」按 好感档/露骨模式 选版本；缺失回兜底 */
  function 春药自知文(s) {
    try {
      if (!注入 || typeof 注入.取文本 !== 'function') return ''
      const 感 = (s && s.intimacy && s.intimacy.value) ?? 0
      const 版本 = 档位(感) === 0 ? '隐忍' : (现cfg().露骨模式 === true ? '露骨' : '含蓄')
      return 取版本小节(注入.取文本('BAIT.md') || '', '春药饵语', 版本)
    } catch { return '' }
  }

  /** 取某一 md 的「##/### 小节」正文（占位/缺失给空串）。
   *  级别边界解析：标题按 # 数分级；匹配到目标小节后，遇【同级或更高级】标题即结束；
   *  子级标题（如 ### 下的 ####）继续收进正文——使用者/WPS 里常见的嵌套小标题不被截断。
   *  目标小节用「### xxx 或 ## xxx」均可（STAGE_TEXT.md 的 特殊状态 是 ### 级）。 */
  function 取小节(文件, 小节) {
    try {
      if (!注入 || typeof 注入.取文本 !== 'function') return ''
      const md = 注入.取文本(文件) || ''
      if (!md) return ''
      const 行们 = md.split('\n')
      let 命中 = false, 收 = [], 目标级 = 0
      for (const raw of 行们) {
        const line = raw.trim()
        const h = /^(#{1,6})\s+(.+)$/.exec(line)
        if (h) {
          const 级 = h[1].length
          const 名 = h[2].trim()
          if (命中) {
            // 已命中：同级或更高级标题 = 小节结束
            if (级 <= 目标级) break
            // 子级标题继续收（保留行，正文不丢）
            收.push(line)
            continue
          }
          if (名 === 小节) { 命中 = true; 目标级 = 级 }
        } else if (命中) {
          收.push(line)
        }
      }
      const 文 = 收.join('\n').trim()
      // 占位符（含"占位"字样）或空 → 视为未写，返回 ''
      if (!文 || 文.includes('占位')) return ''
      return 文
    } catch { return '' }
  }

  /** BAIT.md 的「## 读秒饵语」正文（占位则空；使用者规矩：没真文案就不报数字）。
   *  ⭐ 尺度版本（使用者 2026-11-22 拍板）：读秒饵语同样分「含蓄版/露骨版」，
   *   先按 露骨模式 选版本（同春药自知文），再在版本内按「格」轮换取段：
   *   第 N 格取第 (N-1)%段数 段，一格格换着演，不复读、不报数字。 */
  function 读秒饵语文(格 = 1) {
    try {
      if (!注入 || typeof 注入.取文本 !== 'function') return ''
      const md = 注入.取文本('BAIT.md') || ''
      if (!md) return ''
      const 版本 = 现cfg().露骨模式 === true ? '露骨' : '含蓄'
      const 文 = 取版本小节(md, '读秒饵语', 版本)
      if (!文 || 文.includes('占位')) return ''
      const 段们 = 文.split(/\n\s*\n/).map(x => x.trim()).filter(Boolean)
      if (!段们.length || 段们.some(x => x.includes('占位'))) return ''
      const i = ((typeof 格 === 'number' && 格 > 0 ? 格 : 1) - 1) % 段们.length
      return 段们[i]
    } catch { return '' }
  }

  /** 结算/进度话术（文本源为 texts/STAGE_TEXT.md + texts/BAIT.md 使用者改文案） */
  function 结算话术(型, s, 键, { 当面 = false } = {}) {
    const 名 = (槽位记录(键) && 槽位记录(键).selfName) || ''
    if (型 === '冲顶') {
      // ⭐ 2026-11-28 使用者口径：冲顶这条聊天消息直接用他写的原话，不再读旧的 STAGE_TEXT 小节
      const 文 = 取挖矿文案('climax', 100)
      return 文 ? (名 ? `${名}：${文}` : 文) : ''
    }
    // 浅挖完成 → 刚越线，用沉溺第一档原话；（沉溺完成后的冲顶会单独发高潮原话，这里不重复）
    if (型 === '浅挖完成') {
      const 文 = 取挖矿文案('sink', 0)
      return 文 ? (名 ? `${名}：${文}` : 文) : ''
    }
    return ''
  }

  /** 小节正文里按 含蓄/露骨 选一版：有「含蓄」「露骨」行则按 现cfg().露骨模式 取，否则整段用 */
  function 选尺度(文) {
    if (!文) return ''
    const 行们 = 文.split('\n')
    const 标记 = (l) => /^(?:#{0,3}\s*)?(含蓄|露骨)(?:版)?\s*[:：]?\s*/.exec(l)
    let 露骨行 = -1, 含蓄行 = -1
    行们.forEach((l, i) => { const m = 标记(l); if (m) { if (m[1] === '露骨') 露骨行 = i; else 含蓄行 = i } })
    const 目标 = (现cfg().露骨模式 ? 露骨行 : 含蓄行)
    if (目标 < 0) return 文.trim()
    const 下一标 = 行们.findIndex((l, i) => i > 目标 && 标记(l))
    const 段 = 行们.slice(目标 + 1, 下一标 < 0 ? undefined : 下一标).join('\n').trim()
    return 段 || 文.trim()
  }

  function 进度饵语(s, 数据, 键) {
    // ⭐ 2026-11-28 使用者口径：读秒每格的聊天消息直接用他写的原话（按当前阶段 + 百分比取段），
    //   不再读 BAIT.md 旧「读秒饵语」，也不再自己拼任何旁白。
    const 文 = 取挖矿文案((数据 && 数据.档) || (s.ore && s.ore.stage) || 'shallow', 数据 && 数据.百分比)
    const 名 = (槽位记录(键) && 槽位记录(键).selfName) || ''
    if (文) return 名 ? `${名}：${文}` : 文
    return ''
  }

  /** 处理一轮引擎事件：判定事件写给 timeline + 当着投递。返回已投递文本数组。 */
  function 处理事件(键, s, 事件, { 当面 = false, agent = null } = {}) {
    const delivered = []
    // ⭐ 偷偷挖标记（使用者 2026-11-23：记录区要能看出哪些是自主偷挖）
    //   偷挖弧 由 后台一轮 在引擎 push('偷挖开始') 时置位，弧结束（离开挖档）清除；
    //   偷偷挖 = 她背着你挖（不投聊天），记录前面加（偷偷挖）一眼可辨。
    const 偷挖 = 偷挖弧.has(键)
    for (const e of 事件 || []) {
      const 型 = e.型
      if (型 === '冲顶' || 型 === '浅挖完成' || 型 === '沉溺完成') {
        // 结算/完成 → 记事件 + 当着投递小剧场
        const 话 = 结算话术(型, s, 键, { 当面 })
        // ⭐ P0 挖矿记录（使用者"记录是空的"真凶③）：结算/完成 必写 o.ore.log（widget 面板「记录」区），
        //   之前全代码只有 widget 读、没人写 → 面板永远「暂无记录」。字符串条目，封顶 日志上限。
        if (话 && s.ore && Array.isArray(s.ore.log)) {
          // ⭐ 2026-11-28 使用者口径：记录只留 是否偷偷挖 / 阶段 / 百分比 / 时间，不写台词
          const 结算阶段 = 型 === '冲顶' ? '高潮' : (型 === '浅挖完成' ? '浅挖' : '沉溺')
          s.ore.log.push(挖矿记录行(偷挖, 结算阶段, 100))
          const cap = (挖矿表 && 挖矿表.日志上限) || 200
          if (s.ore.log.length > cap) s.ore.log.splice(0, s.ore.log.length - cap)
        }
        s.timeline && s.timeline.push({ at: Date.now(), type: '事件', text: 话 })
        // ⭐ 缺口1 修复：冲顶 → 矿潮记忆卡写进 dsh-remembers 的 self_model（她"记得自己挖过"）。
        //   只认 冲顶 事件（一次高潮一张卡），1h 冷却 + 4000 字封顶 + 失败静默全在写入器内。
        //   次数 = s.ore.cardCount（累加），写入器跳过时也不回滚计数（下次更容易凑够冷却）。
        if (型 === '冲顶' && s.ore && rem && rem.写卡) {
          s.ore.cardCount = (Number(s.ore.cardCount) || 0) + 1
          const 开关 = 现cfg().oreRemCard !== false
          // ⭐ 冷重启双保险：传 state.ore.lastRemAt（Unix 秒 → 毫秒）给写入器，
          //   跨重启也守住 1h 冷却（lastRemAt 由写成功后回写，重启后冷却继续生效）。
          if (开关) {
            const 已写 = rem.写卡(s.ore.cardCount, Date.now(), (Number(s.ore.lastRemAt) || 0) * 1000)
            if (已写) s.ore.lastRemAt = Math.floor(Date.now() / 1000)
          }
        }
        if (当面 && agent && 话) {
          if (槽.投递(agent, 话)) {
            delivered.push(话)
            // 浅挖完成这条已算沉溺第 1 拍的提示，下一 tick 不再重复投同一段
            if (型 === '浅挖完成') 记已投格(键, '', { stage: 'sink', 格: 1 })
          }
          else diag('投递失败', 'key=' + 键 + ' 型=' + 型 + ' 原因=' + (槽.投递.lastError || '未知'))
        }
      } else if (型 === '余韵') {
        // ⭐ 2026-11-28 使用者口径：高潮后 30 秒的余韵必须让他看见。
        //   当面就当场投一条聊天消息；投成功了就把「注入闩」也置 true，避免下一轮系统注入重复。
        //   非当面/无 agent（她不在你面前）不投，留给下一轮系统注入补。
        const 话 = 取挖矿文案('afterglow', 100)
        if (当面 && agent && 话 && !偷挖) {
          if (槽.投递(agent, 话)) {
            delivered.push(话)
            s.ore.余韵聊天已投 = true
            s.timeline && s.timeline.push({ at: Date.now(), type: '事件', text: 话 })
          } else diag('投递失败', 'key=' + 键 + ' 型=余韵 原因=' + (槽.投递.lastError || '未知'))
        }
      } else if (型 === '读秒格') {
        const 格 = e.数据 && e.数据.格
        // ⭐ 读秒格 diag 打点（使用者"没有记录"根因③）：每推进一个【新格】落一条日志，
        //   记 档/格/百分比/当面/投递去向。独立 key 流去重：同一格重复 tick 不打，
        //   避免 13 槽 × 3 秒把 diag.log 刷爆（双参数打点绕过 5s 节流，证据链不打折）。
        if (typeof 格 === 'number') {
          const 打点上次 = 已投格.get('打点:' + 键)
          if (!打点上次 || 打点上次.stage !== s.ore.stage || 格 > 打点上次.格) {
            记已投格(键, '打点', { stage: s.ore.stage, 格 })
            const 数据 = e.数据 || {}
            diag('读秒格', 'key=' + 键 + ' 档=' + (数据.档 || s.ore.stage || '') + ' 格=' + 格 +
              ' pct=' + (数据.百分比 ?? '') + ' 当面=' + (当面 && agent ? 'Y' : 'N') +
              ' 投=' + (当面 && agent ? '待投' : '内心戏'))
            // ⭐ P0 挖矿记录：每个新格也进 o.ore.log（使用者面板有进度可见）
            if (s.ore && Array.isArray(s.ore.log)) {
              s.ore.log.push(挖矿记录行(偷挖, 阶段中文(数据.档 || s.ore.stage), 数据.百分比))
              const cap = (挖矿表 && 挖矿表.日志上限) || 200
              if (s.ore.log.length > cap) s.ore.log.splice(0, s.ore.log.length - cap)
            }
          }
        }
        // 当着在挖 → 每格投饵语（新格才投，防 3 秒刷屏）
        if (当面 && 在挖档(s.ore.stage) && agent && 现cfg().oreReadSecInject !== false) {
          // ⭐ 本地记账去重：读秒推进本身每 tick 都写 o.进度格，不能拿它对比；
          //   用「键+阶段」记上次已投的格，只在推进新格/新弧时投
          if (typeof 格 === 'number' && !e.数据.完成) {
            const 上次 = 已投格.get(键)
            if (!上次 || 上次.stage !== s.ore.stage || 格 > 上次.格) {
              记已投格(键, '', { stage: s.ore.stage, 格 })
              const 话 = 进度饵语(s, e.数据, 键)
              if (话) {
                if (槽.投递(agent, 话)) delivered.push(话)
                else diag('投递失败', 'key=' + 键 + ' 读秒饵语 原因=' + (槽.投递.lastError || '未知'))
              }
            }
          }
        } else {
          // 非当面/无 agent：同一格只写一条内心戏（按格去重，防刷屏）
          if (typeof 格 === 'number') {
            const 上次 = 已投格.get('内心戏:' + 键)
            if (!上次 || 上次.stage !== s.ore.stage || 格 > 上次.格) {
              记已投格(键, '内心戏', { stage: s.ore.stage, 格 })
              记内心戏(s, 内心戏Text('读秒', e.数据, s, 键) || `（她轻轻咬着唇，指尖在桌面划着圈…）`)
            }
          } else {
            记内心戏(s, 内心戏Text('读秒', e.数据, s, 键) || `（她轻轻咬着唇，指尖在桌面划着圈…）`)
          }
        }
      } else {
        const 内心 = 内心戏Text(型, e.数据, s, 键)
        if (内心) 记内心戏(s, 内心)
        // ⭐ 坑11 当场投递：春药自知/吃药自知 这类「自知」事件，喂药成功当场就必须
        //   把身体自觉台词投进角色聊天（否则只进 timeline 内心戏，聊天里永远看不到）。
        //   投递文案优先事件数据里的现成正文（喂春药事件带 春药自知文），缺则用 内心戏Text。
        //   ⭐ 扫描修复：求春药也进投递白名单 —— 她哭着求药必须让使用者在聊天里看到，
        //     只走系统提示注入的话，事件流本身是哑的。
        if (当面 && agent && (型 === '春药自知' || 型 === '吃药' || 型 === '求春药')) {
          const 话 = (e.数据 && e.数据.话) || 内心
          if (话) {
            if (槽.投递(agent, 话)) delivered.push(话)
            else diag('投递失败', 'key=' + 键 + ' 型=' + 型 + ' 原因=' + (槽.投递.lastError || '未知'))
          }
        }
      }
    }
    return { delivered }
  }

  // ---------------- 机制切片（路由层分发执行） ----------------

  /** heal：吃药。写盘 + JSON 响应。 ⭐ P0#3：当场处理事件（内心戏/投递）+ 记 吃药自知余轮 */
  function heal(req, res, s, 键) {
    try {
      readBody(req).then(() => {
        if (现cfg().oreEnabled === false) { sendJson(res, 200, { ok: false, error: 'ore_off' }); return }
        const r = 吃药(s, 现cfg(), { 现在: Date.now() })
        // ⭐ 真迹：不管成败/冷却都落 diag，使用者在日志里一眼能看到吃药被点了
        // ⭐ 真迹：双参数打点（绕过 5s 节流），吃药成败/冷却必落日志
        diag('heal', '调用：ok=' + String(r.ok) + ' 冷却=' + String(r.冷却中) + ' 档=' + (r.档 || '') +
          ' 回体=' + (r.回体 || 0) + ' 减伤=' + (r.减伤 || 0) +
          (r.冷却中 ? ' 剩余分钟=' + r.剩余分钟 : ''))
        if (r.ok && r.冷却中 !== true) {
          // ⭐ 吃药自知：本轮余量（注入.吃药自知轮数=3）挂上，注入装配读它逐轮消费
          const rnd = r.事件 && r.事件.length ? 注入常量.吃药自知轮数 : 0
          if (rnd > 0) {
            s.ore.吃药自知余轮 = rnd
            s.ore.吃药自知档 = r.档 || '健康'  // ⭐ 记档，注入装配按档选 HEAL 文案
          }
          // ⭐ 坑11 当场投递：吃药成功立刻把「吃药自知」台词投进角色聊天（最近在聊的会话），
          //   不再只写 timeline 内心戏 —— 使用者"吃药没投文案"根因
          const ag = 目标agent(键)
          处理事件(键, s, r.事件 || [], { 当面: ag ? 是否当面(ag) : false, agent: ag })
          状态.saveState(键, s)
          // ⭐ 对齐 aphrodisiac：吃药后立刻补跑一轮（回 idle 清 combo + 欲望≥70 自动惦记/读秒推进），
          //   不依赖后台循环时序 —— 使用者"吃完没反应"后半句就是这一步缺了
          try { 后台一轮(键, ag) } catch {}
        }
        sendJson(res, 200, r)
      }).catch(() => sendJson(res, 400, { ok: false, error: 'bad_body' }))
    } catch { sendJson(res, 400, { ok: false, error: 'heal_failed' }) }
  }

  /** aphrodisiac：喂春药。吞服 + 转阶段。 ⭐ P0#3/#11：当场投递/记内心戏 + 立刻补跑一轮
   *  （春药读秒从 aphTickAt 起逐秒推进，读秒格/转浅挖当场可见；不依赖后台循环是否已在跑） */
  function aphrodisiac(req, res, s, 键) {
    try {
      readBody(req).then(() => {
        if (现cfg().oreEnabled === false) { sendJson(res, 200, { ok: false, error: 'ore_off' }); return }
        const r = 喂春药(s, 现cfg(), { 现在: Date.now() })
        // ⭐ 坑11 真迹：喂春药成败/投递目标都落 diag（原来 handler 从不写日志，
        //   真机 diag.log 一片空白，使用者没法判断"喂了有没有用"）
        const ag = r.ok ? 目标agent(键) : null
        // ⭐ 真迹：双参数打点（绕过 5s 节流），投递目标/事件必落日志，真机不瞎
        diag('aphrodisiac', '调用：ok=' + String(r.ok) + ' 欲望=' + String(r.欲望 ?? '') + ' 阶段=' + (r.stage || '') +
          ' 投递目标=' + (ag ? (sidOf(ag) || 'agent') : '无') + ' 事件=' + (r.事件 || []).map(e => e.型).join(','))
        if (r.ok) {
          // ⭐ 春药自知：药效窗口内余量（注入.春药自知轮数=3）挂上，
          //   注入装配下一轮起逐轮消费 BAIT「春药饵语」段（使用者"吃春药没提示词注入"根因就是缺这块）
          s.ore.春药自知余轮 = 注入常量.春药自知轮数
          // ⭐ 坑11 当场投递：喂春药成功立刻把「春药自知」身体自觉台词投进角色聊天，
          //   不再只写 timeline 内心戏 —— 使用者"喂了没反应"当场真凶（处理事件无 agent 时只记内心戏）
          处理事件(键, s, r.事件 || [], { 当面: ag ? 是否当面(ag) : false, agent: ag })
          状态.saveState(键, s)
          // ⭐ 坑11：喂下即触发一轮（读了药、转了阶段，立刻让读秒推进跑起来）
          try { 后台一轮(键, ag) } catch {}
        }
        sendJson(res, 200, r)
      }).catch(() => sendJson(res, 400, { ok: false, error: 'bad_body' }))
    } catch { sendJson(res, 400, { ok: false, error: 'aphrodisiac_failed' }) }
  }

  /** intimacy：好感热改。body { value }。 */
  function intimacy(req, res, s, 键) {
    try {
      readBody(req).then((body) => {
        const r = 热改好感(s, 现cfg(), { value: body && body.value, 现在: Date.now() })
        if (r.ok) 状态.saveState(键, s)
        sendJson(res, 200, r)
      }).catch(() => sendJson(res, 400, { ok: false, error: 'bad_body' }))
    } catch { sendJson(res, 400, { ok: false, error: 'intimacy_failed' }) }
  }

  /** state：返回 null → 路由用默认组装面板（本驱动不拦截） */
  function state(req, res, s, 键) { return null }

  // ---------------- 后台 3 秒循环 ----------------

  let 间隔 = null
  let 跑 = false
  let 上次状态错误 = ''   // ⭐ 状态读写异常去重（同一错误只落一条 diag，不刷屏）

  /** 一轮后台 tick：读槽 → 引擎 → 落盘。返回是否写了盘。 */
  function 后台一轮(键, agent = null) {
    try {
      const s = 状态.loadState(键)
      if (!s) return false
      const 现在 = Date.now()
      // ⭐ 使用者 2026-11-22：后台循环绝不走 是否当面 的坑11 兜底（会把自主偷偷挖演成当面）。
      //   只认「10 分钟内有消息」纯窗口；且若这条弧是自主偷挖起手的（偷挖弧 标记），
      //   强制按「偷偷」演（非当面=内心戏/普通文案/不投递），直到使用者再开口或弧结束。
      let 当面 = agent ? 纯窗口当面(agent, 现在) : false
      if (当面 && 偷挖弧.has(键)) 当面 = false
      const r = 一轮后台tick(s, 现cfg(), { 现在, rand: Math.random, 当面, 偷挖: 偷挖弧.has(键) })
      // ⭐ 偷挖弧标记：引擎起了 自主偷挖（push('偷挖开始')）→ 本弧全程偷偷演。
      //   弧结束（离开挖档/变 stop/idle 等）自动清除，下一条弧重新按当面判定。
      if (偷挖弧.has(键)) {
        if (!在挖档(s.ore && s.ore.stage)) 偷挖弧.delete(键)
      } else if (r.事件 && r.事件.some(e => e.型 === '偷挖开始')) {
        偷挖弧.set(键, true)
        diag('偷挖弧', 'key=' + 键 + ' 自主偷挖起手 → 本弧按「偷偷」演（不投聊天）')
      }
      // ⭐ 先处理事件（改 s.timeline/内心戏）+ 再一并落盘：事件与状态同一事务写
      //   无 agent（后台循环）也记 timeline/内心戏，只是不投递（处理事件内部有 agent 守卫）
      if (r.事件 && r.事件.length) {
        const 投 = 处理事件(键, s, r.事件, { 当面, agent })
        // ⭐ lite.11 她开口锚点：这一 tick 有真投递 → 记「她最后开口at」（无视怨气判定用）
        if (s.ore && 投 && 投.delivered && 投.delivered.length) s.ore.她最后开口at = 现在
      }
      if (r.save || (r.事件 && r.事件.length)) {
        状态.saveState(键, s)
        // ⭐ BUG 修复（2026-11-24）：state 读写异常要落 diag ——
        //   旧代码 state.json 解析失败会静默当空档（进度凭空消失，使用者查不到原因）。
        //   现在状态仓库把错误挂在 取错误()，这里落一条日志（只落一次，避免刷屏）。
        try {
          const err = 状态.取错误 && 状态.取错误()
          if (err && err !== 上次状态错误) { 上次状态错误 = err; diag('状态异常', err) }
        } catch {}
        return true
      }
      return false
    } catch { return false }
  }

  /** 启动后台：默认 3 秒间隔（宿主 interval／setInterval，缺失时回退全局定时器）；
   *  ⭐ 2026-11-19 使用者「喂药不涨欲/读秒不刷新」真因：真机宿主 ctx 无 interval API，
   *   旧代码走 else 直接 `跑=false` → 后台 3s 循环从不启动。现在逐级回退到
   *   globalThis.setInterval（插件环境全局定时器可用，widget 同款验证），
   *   只有连全局定时器都没有（极端 mock）才安静退化为单次。 */
  function 启动(槽位数组 = null) {
    if (跑 || 间隔) return
    const 列表 = 槽位数组 || 槽.槽位列表()
    if (!列表 || !列表.length) return
    跑 = true
    // ⭐ 自愈：agents 服务可能比插件晚到（GUI 启动时序）→ 后台循环里每 ~30 秒
    //   重试一次 全挂载（幂等：已挂的 agent.ctx 不再重复绑，新会话自动补挂）。
    //   只在「真正挂上过」之前重试；成功后仍保留周期重挂（会话是动态增删的）。
    let 挂载节拍 = 0
    const 定时 = () => {
      if (!跑) return
      // ⭐ 2026-11-28 扫 bug：列表在启动时被捕获，之后新建的槽位永远进不了后台 tick。
      //   每轮重新读槽位列表，新增/删除都实时生效。
      const 当前列表 = (槽.槽位列表 && 槽.槽位列表()) || 列表
      for (const 项 of 当前列表) {
        // ⭐ 读秒投递修复（使用者"挖矿阶段没有读秒投饵"根因①）：后台循环原来自管自跑
        //   不传 agent → 处理事件里 当面 恒 false → 读秒饵语永远只写内心戏、不进聊天。
        //   现在每轮按槽键找回目标 agent（最近在聊的会话优先，无则角色本尊），
        //   当面且挖矿时就当着投递饵语；还没绑定（null）自动回退内心戏，不炸。
        try { 后台一轮(项.id, 目标agent(项.id)) } catch {}
      }
      // 每 10 tick（约 30 秒）补一次挂载，兜住 tardy 的 agents 与新会话
      挂载节拍++
      if (挂载节拍 % 10 === 0) {
        try { 全挂载().catch(() => {}) } catch {}
      }
    }
    定时()
    // ⭐ cordis 铁律：裸直读 ctx.interval / ctx.setInterval 会抛
    //   "cannot get property without inject"（被 catch 吞 → 后台死）。
    //   统一走 取服务()（get 优先 + 直读兜底），再退 globalThis。
    const 宿主间隔 = 取服务(ctx, 'interval') || 取服务(ctx, 'setInterval')
    if (typeof 宿主间隔 === 'function') {
      间隔 = 宿主间隔(定时, 挖矿表.扫描毫秒)
    } else if (typeof globalThis.setInterval === 'function') {
      // ⭐ 真机兜底：宿主无 interval / setInterval 时用全局定时器（widget 同款验证可用）
      间隔 = globalThis.setInterval(定时, 挖矿表.扫描毫秒)
    } else {
      // 连全局定时器都没有（极端离线/测试）：不常驻，跑过一次即可
      跑 = false
    }
  }

  function 停() {
    跑 = false
    try {
      const 清 = 取服务(ctx, 'clearInterval') || globalThis.clearInterval
      if (间隔 && typeof 清 === 'function') 清(间隔)
    } catch {}
    间隔 = null
  }

  // ---------------- 宿主钩子（index.js 挂；mock 下不挂） ----------------

  /**
   * 挂载到宿主 agent：给每个 agent 的 ctx 绑 inbox / turn 钩子。
   * 真实宿主（ctx.agents.list / roots）→ 逐个绑；离线/mock → 不炸（记录即可）。
   * 幂等：同一 agent.ctx 只绑一次（按 ctx 引用记账）。
   */
  const 已挂 = new WeakSet()
  function 挂载(agent) {
    try {
      if (!agent || typeof agent !== 'object' || 已挂.has(agent)) return false
      const a = agent
      // ⭐ 键到agent：挂载时把该 agent 绑定到 会话归属 的槽键（喂药当场投递用）。
      //   坑11 加固：无 targetSession 时「先挂先得」，避免后挂载的编码会话覆盖角色会话；
      //   有绑定则只认绑定会话（生效窗口精确隔离）。
      try {
        const 键 = 槽.会话归属(sidOf(a))
        if (键) {
          const 位 = 槽位记录(键)
          const 绑 = 位 && 位.targetSession
          if (绑) {
            if (String(sidOf(a)) === String(绑)) 键到agent.set(键, a)
          } else if (!键到agent.has(键)) {
            键到agent.set(键, a)
          }
        }
      } catch {}
      // ⭐ 会话到agent：直接记「会话 id → agent」，当场投递按本次会话精确找回
      try {
        const sid = sidOf(a)
        if (sid) 会话到agent.set(String(sid), a)
      } catch {}
      if (a.ctx && typeof a.ctx.on === 'function') {
        a.ctx.on('agent/inbox/inserted', (payload) => inbox钩子(a, payload))
        a.ctx.on('agent/turn-stopping', () => turn钩子(a))
        // ⭐ P0#3 把 注入装配 挂到宿主 agent 作用域（常驻动态段）：每轮组装动态决策
        //   ctx.inject(['systemPrompt'], scope => scope.systemPrompt.section({ name, order, text }))
        //   —— 宿主作用域机制（dsh-agent index.js / 交接 L108 约定）
        if (注入 && typeof a.ctx.inject === 'function') {
          try {
            a.ctx.inject(['systemPrompt'], (scope) => {
              if (!scope || !scope.systemPrompt || typeof scope.systemPrompt.section !== 'function') return () => {}
              return scope.systemPrompt.section({
                name: 'dsh-whale-ore',
                order: (scope.systemPrompt.getSectionOrder && scope.systemPrompt.getSectionOrder('DEFAULT')) || 500,
                text: (context) => {
                  try {
                    const 轮 = (每agent轮.get(a) || 0) + 1
                    每agent轮.set(a, 轮)
                    const 键 = 槽.会话归属(sidOf(a))
                    // ⭐ 坑11 生效窗口门（注入消费保护）：只有「在生效窗口」且是
                    //   「该键最近在聊会话」的角色 agent 才允许消费注入——
                    //   自知额度 / 吃春药余轮 都是角色专属状态，编码/其他会话组装
                    //   系统提示时绝不能把它烧掉（否则'喂了没反应'：余轮被干粗活的
                    //   会话 3 轮吃光，角色聊天永远轮不到 BAIT）。
                    let 在窗 = false
                    try { 在窗 = !!槽.是否在生效窗口(a) } catch {}
                    if (!在窗) return ''
                    // ⭐ 坑11 注入归属门：只给「角色本尊」注入 whale 内容（破甲/梯度/档位/自知全段）。
                    //   角色本尊 = 挂载主 agent（键到agent 先挂先得，绝不会被后挂载的编码会话顶掉），
                    //   或「该键最近在聊的会话」——使用者喂药/聊天会把角色会话锚定成最新，编码随之失活。
                    //   编码/其他干活会话组装系统提示时整段不给，绝不污染（历史：BAIT 曾进编码会话
                    //   把 3 轮余轮吃光 → 角色聊天永远轮不到 → '喂了没反应'）。
                    const 是主 = 键到agent.get(键) === a
                    const 活跃 = 是活跃agent(a, 键)
                    if (!是主 && !活跃) return ''
                    // ⭐ 坑11 自知类消费保护：破甲/梯度/档位语气这些「常驻语气」给角色本尊，
                    //   但「自知 记账 / 吃药自知余轮 / 春药自知余轮」是角色专属一次性资源，
                    //   只有「该键最近在聊」的角色会话才准消费（干粗活的会话绝不能烧掉）。
                    const 仅活跃消费 = 活跃
                    const s = 状态.loadState(键)
                    if (!s) return ''
                    const 感 = (s && s.intimacy && s.intimacy.value) ?? 0
                    const 段 = 注入.一轮注入(s, {
                      轮, 好感值: 感, 群聊: !!(context && (context.isGroup || context.chatType === 'group')),
                      本人: true, 尺度: '含蓄',
                      仅活跃消费,
                    })
                    // ⭐ 消费（自知记账 / 吃药余轮）必须持久化，否则每轮都重读到旧值：
                    //   字段级合并只写脏字段、数组并集，安全幂等；无命中不写盘
                    if (段 && 段.length) { try { 状态.saveState(键, s) } catch {} }
                    return 注入.组装系统提示(段, '')
                  } catch { return '' }
                },
              })
            })
          } catch {}
        }
        已挂.add(a)
        return true
      }
      // 宿主没有 ctx.on（旧版/模拟）→ 不挂、静默
      return false
    } catch { return false }
  }

  /** 挂载全部现存 agent（agents.list() / roots()）+ 启动后台循环 */
  async function 全挂载(agentList = null) {
    try {
      let 列表 = agentList
      if (!列表) {
        // ⭐ cordis：裸直读 ctx.agents 会抛——统一 取服务()
        const ag = 取服务(ctx, 'agents')
        if (typeof ag?.list === 'function') 列表 = await ag.list()
        else if (typeof ag?.roots === 'function') 列表 = await ag.roots()
        else 列表 = []
      }
      if (Array.isArray(列表)) for (const a of 列表) if (挂载(a)) {}
    } catch {}
    try { 启动() } catch {}
  }

  async function inbox钩子(agent, payload) {
    try {
      // ⭐ 防空回环：插件 followup 的 message source.kind = 'plugin:dsh-whale-ore'。
      //   若不跳过，咱们 followup 的饵语/自知台词会再次触发本钩子 → 判定消息 →
      //   再投递 → 无限递归刷屏。宿主 inbox payload 可能是 message 本体或 { message }。
      let 来源kind = ''
      try {
        if (payload && payload.message && payload.message.source) 来源kind = String(payload.message.source.kind || '')
        else if (payload && payload.source) 来源kind = String(payload.source.kind || '')
      } catch {}
      if (来源kind === 'plugin:dsh-whale-ore') return
      const sid = 槽.会话id ? 槽.会话id(agent) : String((agent && (agent.sessionId || agent.id)) || '')
      const 键 = 槽.会话归属(sid)
      const s = 状态.loadState(键)
      if (!s) return
      const 现在 = Date.now()
      记最近消息(agent, 现在)
      // ⭐ 使用者 2026-11-22：使用者一开口 = 当面恢复。自主偷挖弧立即解除——
      //   她若正背着你挖，你一问话就当场现形（判定消息/当面判定自然会接管）。
      偷挖弧.delete(键)
      // ⭐ BUG 修复（2026-11-26）：宿主载荷是 `{ message }`（UserMessage），
      //   统一交给 解析消息文本 解包（旧代码只在 payload 顶层找 text/content → 真机恒空串）。
      const 文本 = 解析消息文本(payload)
      // ⭐ 2026-11-28 扫 bug：最后消息at 全仓没有写入点，engine 的「自主」判断
      //   永远看到 0 → 使用者明明在说话也被当成独处偷挖。这里每条真人私聊消息都落锚。
      //   （群聊消息不算"使用者当面"，避免别人在群里说话也把自主挖矿判成当面）
      // ⭐ 2026-11-28 扫 bug：真宿主载荷是 { message }，群聊标志可能在 message 里面；
      //   旧代码只看 payload 顶层 → 群消息被当私聊判定/投递。
      const 群聊 = !!(
        payload?.isGroup || payload?.group || payload?.chatType === 'group' ||
        payload?.message?.isGroup || payload?.message?.group || payload?.message?.chatType === 'group' ||
        payload?.message?.chat?.type === 'group'
      )
      if (文本 && !群聊) s.ore.最后消息at = 现在
      // ⭐ 总闸当暂停：关着时用户说话只记「当面/最近消息」，不判定、不推进、不产生事件；
      //   否则读秒虽停，一条输入又能把条往前推，等于总闸没关死。
      if (现cfg().oreEnabled === false) {
        // ⭐ 2026-11-28 扫 bug：旧代码直接 return，记下的最近消息/当面锚点没落盘，
        //   开闸后 是否当面 仍按旧锚点判 → 第一句可能被当成"背后偷偷挖"。
        //   同时补上暂停锚，后台循环没跑起来时也不会把停摆时间算进去。
        if (!s.ore.暂停开始) s.ore.暂停开始 = 现在
        try { 状态.saveState(键, s) } catch {}
        return
      }
      // inbox 收到的就是喂给 agent 的消息（本人=使用者）；群聊里别人的消息由 群聊 标记跳过
      const r = await 判定消息(s, 现cfg(), {
        文本, 群聊, 本人: true,
        judge: 取判官(), 判语境,
        现在, rand: Math.random,
      })
      if (r && r.事件 && r.事件.length) 处理事件(键, s, r.事件, { 当面: true, agent })
      // 最后消息锚点必须在每一条真人消息后落盘；不能只靠 r.save（空事件时为 false）
      if (文本 || (r && r.save)) 状态.saveState(键, s)
    } catch (e) {
      // ⭐ 别再静默吞：inbox 判定抛错时以前一点线索都没有（现象=使用者说话没反应）
      try { diag('inbox 异常', String((e && e.stack) || e)) } catch {}
    }
  }

  function turn钩子(agent) {
    try {
      const sid = 槽.会话id ? 槽.会话id(agent) : String((agent && (agent.sessionId || agent.id)) || '')
      const 键 = 槽.会话归属(sid)
      后台一轮(键, agent)
    } catch {}
  }

  /** 组装 state 面板（路由机制处理可复用的只读面板） */
  function 面板(键, s) {
    try {
      const 全局 = 现cfg()
      const 位 = 槽位记录(键)
      return 组装面板({ ore: s.ore, intimacy: s.intimacy, cfg: 全局 }, {
        名字: (位 && 位.selfName) || 全局.selfName || '她',
        总闸开: !!全局.oreEnabled,
        现在: Date.now(),
      })
    } catch { return null }
  }

  return {
    机制: { heal, aphrodisiac, intimacy, state },
    后台: { 启动, 停, 一轮: 后台一轮 },
    钩子: { inbox: inbox钩子, turn: turn钩子 },
    挂载,
    全挂载,
    面板,
    文案: { 取小节, 选尺度, 读秒饵语文 },
    rem,   // 矿潮记忆卡写入器（{ 写卡, 上次写卡毫秒, 冷却毫秒, 上限, 路径 }）可测可观测
    readBody,
  }
}