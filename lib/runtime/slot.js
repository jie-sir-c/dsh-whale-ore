// ============================================================================
// lib/runtime/slot.js —— 槽位（角色）归属 / 会话挂载 / 投递回调
// 块10 基础层 · 运行时半边（允许碰宿主 ctx；core 不许 import 这里）。
//
// 槽位 = 一个"角色"：有自己的名字、你的称呼、绑定的会话。
// config.slots: [{ id, label, selfName, ownerName, targetSession }]
// 状态按槽位 id 分键存 state.json（块10 state.js）。
// ============================================================================
import { 默认槽位 } from '../core/numbers.js'

/** 从宿主 agents 列表里取会话 id（不同宿主版本字段名不一，全兼容一遍） */
function 会话id(agent) {
  if (!agent) return ''
  return String(agent.sessionId || agent.session_id || agent.id || agent.rootId || '')
}

/** 归属识别：这条消息/这个 agent 属于哪个槽位？
 *  优先级：绑定 targetSession 精确命中 → 会话 id 恰好等于槽位 id → 唯一槽位 → 默认槽位。
 *  mode='all' 时任何会话都归"最近在聊"的槽位（多角色先不细分）。 */
export function 建槽位管理器(cfg仓库, 状态仓库) {
  /** 当前槽位列表（带兜底默认槽，绝不返回空） */
  function 槽位列表() {
    const cfg = cfg仓库.loadConfig ? cfg仓库.loadConfig() : cfg仓库()
    let list = Array.isArray(cfg.slots) ? cfg.slots.slice() : []
    list = list.filter((s) => s && s.id)
    if (!list.some((s) => s.id === 默认槽位)) {
      list.unshift({
        id: 默认槽位,
        label: '默认（伙伴）',
        selfName: cfg.selfName || '伙伴',
        ownerName: cfg.ownerName || '用户',
        targetSession: cfg.生效窗口 === 'session' ? (cfg.targetSession || '') : '',
        isDefault: true,
      })
    }
    // 补 isDefault 标记（旧 config 里默认槽没标；前端据此禁删）
    return list.map((s) => ({ ...s, isDefault: s.id === 默认槽位 }))
  }
  /** 把槽位增删结果写回 config（patchConfig 只动 slots 字段） */
  function 写槽位(list) {
    cfg仓库.patchConfig({ slots: list })
  }
  /** 新建槽位（至少留一个，不许删空） */
  function 新建槽位({ id, label, selfName, ownerName, targetSession }) {
    const list = 槽位列表()
    if (!id) return { ok: false, error: '槽位 id 不能空' }
    if (list.some((s) => s.id === id)) return { ok: false, error: '槽位已存在' }
    list.push({ id: String(id), label: String(label || id), selfName: String(selfName || ''), ownerName: String(ownerName || ''), targetSession: String(targetSession || '') })
    写槽位(list)
    return { ok: true, slots: list }
  }
  /** 删除槽位：默认槽不可删；至少保留一个（⏳Q11） */
  function 删除槽位(id) {
    if (String(id) === 默认槽位) return { ok: false, error: '默认槽不可删除' }
    const list = 槽位列表().filter((s) => s.id !== String(id))
    if (list.length < 1) return { ok: false, error: '至少保留一个槽位' }
    写槽位(list)
    return { ok: true, slots: list }
  }

  /** 按请求键归一槽位 id：槽位 id 直取；否则找绑定该会话的槽位；再退回最近在聊；再默认 */
  function 归一键(请求键) {
    const list = 槽位列表()
    const k = String(请求键 || '')
    if (k && list.some((s) => s.id === k)) return k
    if (k) {
      const 绑 = list.find((s) => s.targetSession && s.targetSession === k)
      if (绑) return 绑.id
    }
    // 最近在聊（state.json 顶层 lastActive）
    try {
      const 全 = 状态仓库.读全档()
      if (全.lastActive && 全.lastActive !== '' && list.some((s) => s.id === 全.lastActive)) return 全.lastActive
    } catch {}
    if (k) {
      // 来的键是会话 id 且没有任何槽绑它：落到默认槽
      return 默认槽位
    }
    return 默认槽位
  }

  /** 会话 → 槽位（消息到达时用）：绑定优先，其次默认 */
  function 会话归属(sessionId) {
    const list = 槽位列表()
    const sid = String(sessionId || '')
    const 绑 = list.find((s) => s.targetSession && s.targetSession === sid)
    if (绑) return 绑.id
    const 直 = list.find((s) => s.id === sid)
    if (直) return 直.id
    return 默认槽位
  }

  /** 生效窗口判定：这个 agent 要不要挂钩子/注入（块2 A「生效窗口」+ 块7 §7.4 红线）。
   *  all → 全部会话；session → 只认绑定会话（默认槽没绑 = 最近活跃由挂载处兜底）。 */
  function 是否在生效窗口(agent) {
    const cfg = cfg仓库.loadConfig ? cfg仓库.loadConfig() : cfg仓库()
    if (cfg.生效窗口 === 'all') return true
    const sid = 会话id(agent)
    if (!sid) return false
    const s = 槽位列表().find((x) => x.id === 会话归属(sid))
    if (!s) return false
    // 槽位显式绑定了别的会话 → 不生效；没绑定（默认槽）→ 生效（会话 id 命中槽 id 或就是其会话）
    if (s.targetSession) return s.targetSession === sid
    return true
  }

  /** 投递回调：拿到 agent 就 followup（把台词作为插件消息投进角色聊天）。
   *  消息结构与宿主 createUserMessage 产物对齐（UUID id + role:user + content 数组 +
   *  source kind 带 plugin: 前缀），但【不 import @deepseek-ai/dsh-llm】——
   *  ⭐ 坑12：whale-ore 挂载在 junction（profiles/<profile>/node_modules/dsh-whale-ore →
   *  实际插件目录），Node ESM 按真实路径上溯找 node_modules 找不到
   *  dsh-llm，静态 import 会启动即炸（onebot 是真实目录才能 import）。所以纯运行时构造，
   *  不依赖任何宿主包；id 用标准 UUID（旧代码 'whale-ore-'+Date.now() 非法，
   *  宿主 MessageId 校验直接拒收 → 静默吞 → 喂了没反应）。
   *  ⭐ BUG 修复（2026-11-24）：投递失败原本 catch 成静默 false ——
   *    宿主 followup 抛错（消息体不合规/会话已关/agent 掉线）时，使用者看到的现象是
   *    「喂了没反应」且【日志里一点线索都没有】，最难查的一类问题。
   *    现在：失败原因记进 lastError（调用方可读），并把原始错误挂到返回值上；
   *    成功也把原因清空，避免旧错误误导。 */
  function 投递(agent, text, { id } = {}) {
    try {
      if (!agent || typeof agent.followup !== 'function') {
        投递.lastError = 'no_agent_or_followup'
        return false
      }
      // 标准 UUID 消息 id：跟宿主 brandString(randomUUID()) 同款格式
      let 消息id = id
      if (!消息id) {
        try { 消息id = globalThis.crypto.randomUUID() } catch { 消息id = 'p-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10) }
      }
      const 消息 = {
        id: 消息id,
        role: 'user',
        content: [{ type: 'text', text: String(text) }],
        source: { kind: 'plugin:dsh-whale-ore' },
      }
      // 浅冻结对齐宿主 createMessage 的 deepFreeze（零成本，防宿主改消息报错）
      try { Object.freeze(消息); Object.freeze(消息.content[0]); Object.freeze(消息.source) } catch {}
      agent.followup(消息)
      投递.lastError = ''
      return true
    } catch (e) {
      // ⭐ 别再静默吞：留痕给调用方（driver 处理事件/投递路径会把 lastError 落 diag）
      投递.lastError = String((e && e.message) || e)
      return false
    }
  }
  /** 最近一次投递失败原因（空串 = 上次成功或还没投过） */
  投递.lastError = ''

  /** 安全读宿主服务（cordis Proxy 裸直读会抛 "cannot get property without inject"） */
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

  /** 取一个会话的「会话名」：宿主 sessionTitle 服务（ctx.sessionTitle.get(session)），
   *  从事件日志折出标题快照 { title }；无标题事件 → 空串。
   *  ⭐ 坑13 别用 a.title / a.name 猜字段：Agent 对象上根本没这些字段，
   *  全是 undefined → 之前回退成裸 session-xxx（使用者看不懂）。 */
  function 会话名(ctx, a) {
    try {
      if (!a || !a.session) return ''
      const st = 取服务(ctx, 'sessionTitle')
      if (st && typeof st.get === 'function') {
        const snap = st.get(a.session)
        if (snap && snap.title) return String(snap.title)
      }
    } catch {}
    return ''
  }

  /** 列出宿主会话（给设置面板下拉；/sessions 路由用）。
   *  每项：{ id, name: 会话名（无则''）, short: id 前 8 位, label: 展示名 }。 */
  async function 会话清单(ctx) {
    try {
      const ag = 取服务(ctx, 'agents')
      const roots = ag && typeof ag.roots === 'function' ? await ag.roots() : null
      const list = roots || (ag && typeof ag.list === 'function' ? await ag.list() : [])
      return (Array.isArray(list) ? list : []).map((a) => {
        const id = 会话id(a)
        const name = 会话名(ctx, a)
        const short = String(id).slice(0, 8)
        return { id, name, short, label: name || ('会话 ' + short) }
      }).filter((x) => x.id)
    } catch { return [] }
  }

  /** 改绑槽位绑定的会话（F 区每行下拉）。 */
  function 改绑会话(id, targetSession) {
    const list = 槽位列表()
    const s = list.find((x) => x.id === String(id))
    if (!s) return { ok: false, error: '槽位不存在' }
    s.targetSession = String(targetSession || '')
    写槽位(list)
    return { ok: true, slots: list }
  }

  return { 槽位列表, 新建槽位, 删除槽位, 改绑会话, 归一键, 会话归属, 是否在生效窗口, 投递, 会话清单, 会话id }
}
