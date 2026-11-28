// ============================================================================
// lib/runtime/routes.js —— 后端路由（块10 基础层·运行时半边）
// 路由表（方案 §块10 + 块2 F）：state / config / heal / aphrodisiac / intimacy /
//                       models / sessions / slots / widget.js / maid.png
//  - 鉴权 `只认本人`（requestRejection → 401/403）
//  - readBody 缓存（同一 req 只读一次，防二次读流卡死 —— 历史坑1）
//  - 机制块（heal/aphrodisiac/intimacy/state）由 S12 驱动切片实装，
//    分发表缺失时返回明确 not_implemented，不碰其余路由。
// ============================================================================
import { 建ReadBody } from './server-util.js'
import { widgetScript, maidPng, clientScript } from './widget.js'
import { 组装面板 } from '../core/widget.js'
import { 档位名 } from '../core/intimacy.js'
import { 截文本 } from '../core/util.js'
import { 挖矿, 体力 } from '../core/numbers.js'
import { 条状态, 清条 } from '../core/mining.js'
import { 记录心跳, 记录输入中, 怨气档 } from '../core/absent.js'
// —— 阉割版新增：周期 / 情绪（可读可调，权限与 config 同级）
import { 推进 as 周期推进, 系数 as 周期系数, 相位描述, 相位 as 取相位, 周期常量 } from '../core/cycle.js'
import { 事件 as 情绪事件, 更新 as 情绪更新, 新情绪 } from '../core/mood.js'
import { 加火花, 加想爽, 兜底 as 欲望兜底 } from '../core/urge.js'

/** 安全读宿主服务：cordis Proxy 裸直读未注册属性会抛
 *  "cannot get property X without inject"（reflect.ts:144）——统一走 ctx.get
 *  （唯一免 inject 读法），mock/离线 ctx 无 get 则直读兜底；任何异常返回 null。 */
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

/** 把一个路由键归一：请求键（会话id / 槽位id / 空）→ 槽位 id */
function 归一(槽, raw) {
  const 键 = String(raw || '')
  if (!键) return 槽.归一键('')
  return 槽.归一键(键)
}

/**
 * 建全套路由。ctx：宿主上下文；cfg：配置仓库；状态：状态仓库；槽：槽位管理器；
 * diag：日志函数；支线切片（机制块后期注入，现在为空对象）。
 */
export async function 建路由(ctx, { cfg, 状态, 槽, diag, 机制 }) {
  const 只认本人 = (handler) => async (req, res) => {
    try {
      const 连接 = ctx.get('connection')
      const 拒 = 连接 && typeof 连接.requestRejection === 'function' ? 连接.requestRejection(req) : undefined
      if (拒 === 401 || 拒 === 403) {
        diag('外来请求被拒（' + 拒 + '）：' + String((req && req.url) || ''))
        try {
          res.writeHead(拒, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: false, error: 拒 === 401 ? 'authentication_required' : 'management_forbidden' }))
        } catch (e2) {}
        return
      }
    } catch (e) {}
    return handler(req, res)
  }

  const readBody = 建ReadBody()
  const sendJson = (res, code, obj) => {
    try {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(obj))
    } catch (e) {}
  }
  const 键参数 = (req) => {
    try { return new URL(req.url, 'http://x').searchParams.get('key') || '' } catch { return '' }
  }

  /** 机制块路由的分发表：键名 → 处理函数；缺失 = not_implemented */
  function 机制处理(名, req, res, s, 键) {
    if (机制 && typeof 机制[名] === 'function') return 机制[名](req, res, s, 键)
    return null
  }

  /**
   * 注册一条后端路由。⭐ 真机铁律（崩机修复 2026-11-19）：
   *   desktop host 上 webServer 服务在 apply 时可能还没提供（dsh-whale-widget
   *   同款认知：宿主服务晚到，必须等）——直接 `ctx.webServer.register(...)`
   *   会触发 cordis Proxy 抛 `cannot get property "webServer" without inject`；
   *   而 建路由 是 async 裸调用不 await，抛错变成没人接的 rejected Promise
   *   → unhandledRejection → Node 崩溃 → DSH 装上重启必炸（老问题！）。
   *   修复：先用 ctx.get('webServer') 探测（拿不到返回 undefined，不抛）；
   *   已提供 → 直接 effect 注册；未提供 → ctx.inject(['webServer']) 等服务到了再注册；
   *   全程 try/catch，任何注册错误只写 diag，绝不崩 apply。
   */
  const register = (path, handler, kind = 'exact') => {
    const done = handler
    const 挂 = (ws) => {
      try {
        ctx.effect(() => ws.register({ kind, path, handler: done }))
      } catch (e) {
        diag && diag('路由注册失败（忽略）：', path, String(e && e.message || e))
      }
    }
    try {
      const ws = ctx.get('webServer')
      if (ws && typeof ws.register === 'function') { 挂(ws); return }
    } catch (e) {
      diag && diag('路由探测 webServer 失败：', String(e && e.message || e))
    }
    // mock/离线 ctx：webServer 是普通属性（get 拿不到但直读有）→ 直读兜底
    //   真 cordis 上直读会抛（被这里接住），不会漏；有 inject 的走下面等。
    try {
      const ws = ctx.webServer
      if (ws && typeof ws.register === 'function') { 挂(ws); return }
    } catch {}
    try {
      if (typeof ctx.inject === 'function') {
        ctx.inject(['webServer'], (c) => {
          const ws = c && c.webServer
          if (ws && typeof ws.register === 'function') 挂(ws)
          return () => {}
        })
      } else {
        diag && diag('webServer 未就绪且无 inject（路由暂不注册）：', path)
      }
    } catch (e) {
      diag && diag('路由等待注册失败（忽略）：', path, String(e && e.message || e))
    }
  }

  // ---------- 状态 ----------
  // ⭐ lite.11 前端在场上报（浮窗/面板活着 = 她眼里使用者在）：GET ?键=xx&kind=ping|typing
  register('/dsh-whale-ore/ping', 只认本人(async (req, res) => {
    try {
      const 键 = 归一(槽, 键参数(req))
      const s = 状态.loadState(键)
      if (!s || !s.ore) return sendJson(res, 200, { ok: true, 在场: false })
      const 类 = (req.query && req.query.kind) || 'ping'
      if (类 === 'typing') 记录输入中(s.ore, { 现在: Date.now() })
      else 记录心跳(s.ore, { 现在: Date.now() })
      状态.saveState(键, s)
      return sendJson(res, 200, { ok: true, 在场: true })
    } catch (e) { sendJson(res, 500, { ok: false, error: 'ping_failed' }) }
  }))

  register('/dsh-whale-ore/state', 只认本人(async (req, res) => {
    try {
      // ⭐ v2.1.5 证据链补全：widget.js 活着就会立刻轮询 /state ——
      //   有这行 = widget.js 执行成功进入轮询（浮窗必然已建根）；没有 = 脚本仍没活过来
      diag('请求', 'state 被请求 ' + String((req && req.url) || ''))
      const 键 = 归一(槽, 键参数(req))
      const s = 状态.loadState(键)
      const r = 机制处理('state', req, res, s, 键)
      if (r !== null) return
      const 全局 = cfg.loadConfig()
      const 槽位 = 槽.槽位列表().find(x => x.id === 键) || null
      // 服务端组装面板（前端直接渲染；含档位图标URL，随好感档切换）
      let panel = null
      try {
        panel = 组装面板({ ore: s.ore, intimacy: s.intimacy, cfg: 全局 }, {
          名字: (槽位 && 槽位.selfName) || 全局.selfName || '她',
          总闸开: !!全局.oreEnabled,
          现在: Date.now(),
        })
      } catch (e) { diag && diag('panel 组装失败：', e) }
      sendJson(res, 200, {
        ok: true,
        key: 键,
        slot: 槽位,
        ore: s.ore,
        intimacy: s.intimacy,
        timeline: s.timeline,
        // ⭐ 修复（2026-11-26）：oreNote 出口按 numbers.挖矿.文案封顶长 截断
        //   （该常量原来只声明、全仓没人用 → 两条备注并存时可无限长，一路带进前端）。
        note: 截文本(s.oreNote, 挖矿.文案封顶长),
        tag: s.oreTag,
        // ⭐ lite.11：挖矿条 / 怨气（浮窗与面板共用）
        mine: (() => { try { return 条状态(s.ore, { 现在: Date.now(), 每格毫秒: (Number(全局.oreGridSec) || 30) * 1000 }) } catch { return { 在挖: false } } })(),
        resent: (s.ore && s.ore.resent) || 0,
        怨气档: (() => { try { return 怨气档(s.ore) } catch { return '' } })(),
        updatedAt: s.updatedAt,
        panel,
      })
    } catch (e) {
      diag('state 出错：', e)
      sendJson(res, 500, { ok: false, error: 'state_read_failed', message: String(e && e.message || e) })
    }
  }))

  // ---------- 配置 ----------
  register('/dsh-whale-ore/config', 只认本人(async (req, res) => {
    try {
      if (req.method === 'GET') {
        sendJson(res, 200, { ok: true, config: cfg.loadConfig() })
        return
      }
      const body = await readBody(req)
      const 结果 = cfg.patchConfig(body && body.config)
      sendJson(res, 200, { ok: true, config: 结果 })
    } catch (e) {
      sendJson(res, 400, { ok: false, error: 'config_write_failed', message: String(e && e.message || e) })
    }
  }))

  // ---------- 吃药（机制块，返回占位） ----------
  register('/dsh-whale-ore/heal', 只认本人(async (req, res) => {
    const 键 = 归一(槽, 键参数(req))
    const s = 状态.loadState(键)
    const r = 机制处理('heal', req, res, s, 键)
    if (r === null) sendJson(res, 501, { ok: false, error: 'not_implemented_yet', block: 'heal' })
  }))

  // ---------- 春药（机制块，返回占位） ----------
  register('/dsh-whale-ore/aphrodisiac', 只认本人(async (req, res) => {
    const 键 = 归一(槽, 键参数(req))
    const s = 状态.loadState(键)
    const r = 机制处理('aphrodisiac', req, res, s, 键)
    if (r === null) sendJson(res, 501, { ok: false, error: 'not_implemented_yet', block: 'aphrodisiac' })
  }))

  // ---------- 重置到基线（阉割版新增） ----------
  //   POST { 范围?: 'body' } → 身体数值回到基线：
  //     情动 = 当前底欲 / 快感 0 / 伤积 0 / 肾虚 0 / 体力回满 /
  //     想爽 0 及积压清零 / 当日挖次数 0 / 各类锚点与春药·药丸倒计时清空
  //   周期与情绪不动（它们各有自己的重置入口）。
  register('/dsh-whale-ore/reset', 只认本人(async (req, res) => {
    try {
      if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'post_only' }); return }
      const 键 = 归一(槽, 键参数(req))
      const s = 状态.loadState(键)
      const o = s.ore || (s.ore = {})
      const 现在 = Date.now()
      const 基线欲 = Number.isFinite(Number(o.底欲)) ? Number(o.底欲) : 35
      o.stage = 'idle'
      o.stageSince = 现在
      o.craving = 基线欲
      o.energy = 体力.上限
      o.pleasure = 0
      o.hurt = 0
      o.combo = 0
      o.struggle = 0
      o.frigid = 0
      o.已结力 = 0
      o.sinkDoneAt = 0
      清条(o)
      o.想爽 = 0
      o.想爽积压 = 0
      o.想爽锁至 = 0
      o.当日挖次数 = 0
      o.挖日键 = ''
      o.本局已自悔 = false
      o.自悔At = 0
      o.自悔已掷 = ''
      o.反悔掷过 = false
      o.停类型 = ''
      o.求春药自知余轮 = 0
      o.求春药已求 = false
      o.吃药自知余轮 = 0
      o.春药自知余轮 = 0
      o.lastDigAt = 0
      o.lastClimaxAt = 0
      o.aphrodisiacAt = 0
      o.aphroTickAt = 0
      o.healAt = 0
      o.hangover = 0
      o.hangoverStage = ''
      o.rebaseAt = 0
      o.rebaseFrom = 0
      // ⭐ 2026-11-28 扫 bug：重置必须清暂停锚和一次性注入闩，
      //   否则暂停中重置 → 开闸时结算暂停把刚重置的锚点整体后移；
      //   上一弧的「高潮已注/余韵已注」也会把新弧的固定注入吞掉。
      o.暂停开始 = 0
      o.高潮待注 = 0
      o.高潮已注 = false
      o.余韵已注 = false
      o.余韵已投 = false
      o.余韵聊天已投 = false
      o.last底欲At = 现在
      o.last想爽At = 现在
      o.lastFrigidDecayAt = 现在
      o.pleasureAt = 现在
      o.hurtSince = 0
      s.oreNote = ''
      s.updatedAt = 现在
      状态.saveState(键, s)
      sendJson(res, 200, {
        ok: true,
        key: 键,
        已重置: ['情动→底欲', '快感', '伤积', '肾虚', '体力', '欲望及积压', '当日次数', '药丸冷却', '春药'],
        craving: o.craving, energy: o.energy, frigid: o.frigid,
      })
    } catch (e) {
      sendJson(res, 500, { ok: false, error: 'reset_failed', message: String(e && e.message || e) })
    }
  }))

  // ---------- 好感（机制块，返回占位） ----------
  register('/dsh-whale-ore/intimacy', 只认本人(async (req, res) => {
    const 键 = 归一(槽, 键参数(req))
    const s = 状态.loadState(键)
    const r = 机制处理('intimacy', req, res, s, 键)
    if (r === null) {
      sendJson(res, 200, { ok: true, value: s.intimacy.value, tier: 档位名(s.intimacy.value) })
    }
  }))

  // ---------- 生理周期（阉割版新增：只读 + 可调） ----------
  //   GET  → 当前天数/相位/长度/系数
  //   POST { 长度?, 天数?, 重置? } → 改周期（权能：能看也能调）
  register('/dsh-whale-ore/cycle', 只认本人(async (req, res) => {
    try {
      const 键 = 归一(槽, 键参数(req))
      const s = 状态.loadState(键)
      if (req.method === 'POST') {
        const body = (await readBody(req)) || {}
        if (!s.ore.周期) s.ore.周期 = { 起算At: Date.now(), 长度: 28, 天数: 1, 相位: '经期', 上次跨日At: 0 }
        if (body.长度 != null) {
          s.ore.周期.长度 = Math.min(周期常量.最长, Math.max(周期常量.最短, Math.round(Number(body.长度) || 28)))
          // 长度变了相位可能变（天数不变也要重算），否则面板会显示旧相位
          s.ore.周期.相位 = 取相位(s.ore.周期.天数 || 1, s.ore.周期.长度)
        }
        if (body.天数 != null) {
          const 天 = Math.min(s.ore.周期.长度, Math.max(1, Math.floor(Number(body.天数) || 1)))
          s.ore.周期.天数 = 天
          s.ore.周期.相位 = 取相位(天, s.ore.周期.长度)
          // 天数反向对齐起算时间，否则下一 tick 会被真实时间覆盖回去
          s.ore.周期.起算At = Date.now() - (天 - 1) * 周期常量.一日毫秒
        }
        if (body.重置 === true) { s.ore.周期.起算At = Date.now(); s.ore.周期.天数 = 1; s.ore.周期.相位 = '经期' }
        状态.saveState(键, s)
      }
      const 相 = s.ore.周期 && s.ore.周期.相位 || '经期'
      sendJson(res, 200, { ok: true, 周期: s.ore.周期, 相位: 相, 描述: 相位描述(s.ore.周期), 系数: 周期系数(相) })
    } catch (e) {
      sendJson(res, 400, { ok: false, error: 'cycle_failed', message: String(e && e.message || e) })
    }
  }))

  // ---------- 情绪（阉割版新增：只读 + 可调） ----------
  //   GET  → V/A/标签
  //   POST { V?, A?, 事件? } → 直接改值 or 施加一个标准事件
  register('/dsh-whale-ore/mood', 只认本人(async (req, res) => {
    try {
      const 键 = 归一(槽, 键参数(req))
      const s = 状态.loadState(键)
      if (!s.ore.情绪) s.ore.情绪 = 新情绪()
      if (req.method === 'POST') {
        const body = (await readBody(req)) || {}
        if (body.V != null) s.ore.情绪.V = Math.min(1, Math.max(-1, Number(body.V) || 0))
        if (body.A != null) s.ore.情绪.A = Math.min(1, Math.max(0, Number(body.A) || 0))
        if (body.事件) 情绪事件(s.ore.情绪, String(body.事件), Number(body.倍数) || 1)
        情绪更新(s.ore.情绪, s.ore, { 现在: Date.now(), 相: (s.ore.周期 && s.ore.周期.相位) || '' })
        状态.saveState(键, s)
      }
      sendJson(res, 200, { ok: true, 情绪: s.ore.情绪 })
    } catch (e) {
      sendJson(res, 400, { ok: false, error: 'mood_failed', message: String(e && e.message || e) })
    }
  }))

  // ---------- 欲望（v3：底欲 / 当前欲 / 想爽，可读可调可刺激） ----------
  //   GET → { 底欲, 欲望, 想爽, 锁至 }
  //   POST { 类型: '聊色'|'画面'|'意淫'|'当面'|'被夸'|'冷落'|'想你'|'无聊'|'点单'|'夜里' }
  //        → 施加一次刺激 / 意图（权能：能看也能调）
  register('/dsh-whale-ore/urge', 只认本人(async (req, res) => {
    try {
      const 键 = 归一(槽, 键参数(req))
      const s = 状态.loadState(键)
      欲望兜底(s.ore, Date.now())
      if (req.method === 'POST') {
        const body = (await readBody(req)) || {}
        const 类型 = String(body.类型 || '')
        const 火花型 = ['聊色', '画面', '意淫', '当面', '被夸', '冷落', '想你']
        const 想爽型 = ['无聊', '点单', '夜里', '被夸']
        // ⭐ 2026-11-28 扫 bug：被夸同时在火花型和想爽型里，旧 if/else 只会加火花，
        //   想爽那 8 点永远拿不到。两个表独立判断。
        if (火花型.includes(类型)) 加火花(s.ore, 类型, { 倍率: Number(body.倍率) || 1 })
        if (想爽型.includes(类型)) 加想爽(s.ore, 类型)
        if (body.底欲 != null) {
          s.ore.底欲 = Math.min(75, Math.max(15, Number(body.底欲) || 0))
          s.ore.last底欲At = Date.now()
        }
        if (body.想爽 != null) {
          s.ore.想爽 = Math.min(100, Math.max(0, Number(body.想爽) || 0))
          s.ore.last想爽At = Date.now()
        }
        if (body.欲望 != null) {
          s.ore.craving = Math.min(100, Math.max(0, Number(body.欲望) || 0))
          s.ore.lastCravingAt = Date.now()
        }
        if (body.解锁想爽 === true) {
          s.ore.想爽锁至 = 0
          // ⭐ 2026-11-28 扫 bug：按钮副标题写「清掉不应期与三次后的锁」，
          //   但旧实现只清想爽锁，lastClimaxAt 的 60/90 分钟判定不应期还在。
          //   这里同步清掉不应期和上一弧的固定注入排队，按钮行为与文案一致。
          s.ore.lastClimaxAt = 0
          s.ore.余韵已注 = true
          s.ore.余韵已投 = true
          s.ore.余韵聊天已投 = false
          s.ore.高潮待注 = 0
          s.ore.高潮已注 = false
        }
        状态.saveState(键, s)
      }
      sendJson(res, 200, {
        ok: true,
        底欲: Math.round(s.ore.底欲 * 10) / 10,
        欲望: Math.round(s.ore.craving * 10) / 10,
        想爽: Math.round(((Number(s.ore.想爽) || 0) + (Number(s.ore.想爽积压) || 0)) * 10) / 10,
        锁至: s.ore.想爽锁至 || 0,
      })
    } catch (e) {
      sendJson(res, 400, { ok: false, error: 'urge_failed', message: String(e && e.message || e) })
    }
  }))

  // ---------- 判定模型列表 ----------
  // ⭐ 2026-11-19 使用者「下拉看不到模型列表」真因：宿主 listProviders() 返回
  //    **平铺数组** [{...provider}]（直接带 .id），旧代码按 p.provider?.id 解析
  //    → 永远 undefined → 每个 provider 都被 continue 跳过 → 下拉空白。
  //    无头测试的 mock 用 { provider:{id} } 包装结构，所以测出来全绿（又是
  //    "测试桩与真机结构不一致"，与 pointer-capture 同款坑）。
  //    兼容两种结构：p.provider?.id || p.id；并保留 listModels 的对象/字符串双解。
  //    宿主 listModels(pid) 返回 [{provider,id,name}] 对象数组 → 映射成字符串 id，
  //    前端下拉 value / 保存 直接用 id，绝不让 [object Object] 混进 <option>。
  //    ⭐ 2026-11-19 追加：ctx.llm 裸直读在 cordis Proxy 上抛 "cannot get
  //    property "llm" without inject" → 整个 models 路由 500。统一走 取服务()。
  //    完全无 llm（或未就绪）→ 退回内置清单，下拉至少有的选。
  const FALLBACK_MODELS = [
    { provider: 'deepseek-official', models: ['deepseek-chat', 'deepseek-reasoner'] },
    { provider: 'deepseek-flash', models: ['deepseek-flash'] },
  ]
  register('/dsh-whale-ore/models', 只认本人(async (req, res) => {
    try {
      const llm = 取服务(ctx, 'llm')
      let providers = llm && typeof llm.listProviders === 'function'
        ? await llm.listProviders()
        : []
      // 宿主没给任何 provider（如 llm 服务暂未就绪）→ 退回内置清单，
      // 设置页下拉至少有的选、不会一片空白
      if (!Array.isArray(providers) || providers.length === 0) providers = FALLBACK_MODELS
      const out = []
      for (const p of providers) {
        // ⭐ 双结构兼容：宿主 listProviders() 返回平铺 [{...provider}]（带 .id），
        //    测试 mock 用 { provider:{id} } 包装 → 取 p.provider?.id || p.id
        const pid = (p && ((p.provider && p.provider.id) || p.id)) || ''
        if (!pid) continue
        try {
          const models = llm && typeof llm.listModels === 'function'
            ? await llm.listModels(pid)
            : []
          out.push({
            provider: pid,
            label: String((p && (p.displayName || p.name)) || pid),
            models: Array.isArray(models)
              ? models.map((m) => (m && (m.id || (m.provider && m.provider.id))) || m).filter(Boolean)
              : [],
          })
        } catch { out.push({ provider: pid, label: String((p && (p.displayName || p.name)) || pid), models: [] }) }
      }
      sendJson(res, 200, { ok: true, providers: out })
    } catch (e) {
      sendJson(res, 500, { ok: false, error: 'models_failed', message: String(e && e.message || e) })
    }
  }))

  // ---------- 会话清单 ----------
  register('/dsh-whale-ore/sessions', 只认本人(async (req, res) => {
    try {
      const list = await 槽.会话清单(ctx)
      sendJson(res, 200, { ok: true, sessions: list })
    } catch (e) {
      sendJson(res, 500, { ok: false, error: 'sessions_failed', message: String(e && e.message || e) })
    }
  }))

  // ---------- 浮窗 JS（块1 实装：读 assets/widget.js，缺则回退壳） ----------
  // ⭐ BUG 修复（2026-11-26）：静态前端资源**不套 只认本人** ——
  //   浏览器 <script src="/dsh-whale-ore/widget.js"> 加载时不一定带本站凭证头，
  //   被 401 拒 → onerror 静默吞 → 浮窗人间蒸发（设置面板走 fetch 带凭证所以正常）。
  //   实证：diag 里 2026-11-24T03:53:37 真有一条 `外来请求被拒（401）：/dsh-whale-ore/widget.js`。
  //   活样板 dsh-whale-widget 的 /dsh-whale/widget.js 就是裸挂 200。
  //   ⚠ 仅这三个静态资源（widget.js / client.js / maid.png）放行；
  //     state / config / heal / aphrodisiac / intimacy / models / sessions / slots 仍全部鉴权。
  register('/dsh-whale-ore/widget.js', async (req, res) => {
    try { diag && diag('请求', 'widget.js 被请求 ' + String((req && req.url) || '')) } catch {}
    const js = widgetScript()
    res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' })
    res.end(js)
  })

  // ---------- 设置面板 JS（桌面端自加载入口；读插件根 client.js） ----------
  // 同 widget.js：静态资源裸挂，不套鉴权（否则桌面端自加载会被 401 掐掉）
  register('/dsh-whale-ore/client.js', async (req, res) => {
    const js = clientScript()
    res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' })
    res.end(js)
  })

  // ---------- 浮窗图标（按好感档切换；档专属缺→通用→旧maid.png→1x1，绝不崩） ----------
  // 同 widget.js：贴图是公开静态资源，裸挂（否则 <img src> 401 → 贴纸不显示）
  register('/dsh-whale-ore/maid.png', async (req, res) => {
    try {
      let 档 = ''
      try { 档 = new URL(req.url, 'http://x').searchParams.get('tier') || '' } catch {}
      // tier 允许传档名（陌生/熟悉/依恋/热恋/？？？）或好感数值（自动转档名）
      if (档 && /^-?\d+(\.\d+)?$/.test(档)) 档 = 档位名(Number(档))
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=300' })
      res.end(maidPng(档 || null))
    } catch (e) {
      sendJson(res, 500, { ok: false, error: 'maid_failed' })
    }
  })

  // 好感档位名（收敛自 core/intimacy.js，唯一来源 numbers.js 档位表）
  //（routes.js 不再自造魔法数组；数值全部走 intimacy 档位名）

  // ---------- 槽位管理（块2 F 多角色 UI） ----------
  register('/dsh-whale-ore/slots', 只认本人(async (req, res) => {
    try {
      if (req.method === 'GET') {
        const list = 槽.槽位列表()
        sendJson(res, 200, { ok: true, slots: list })
        return
      }
      const body = await readBody(req)
      const action = body && body.action
      const id = String((body && body.id) || '')
      if (action === 'new') {
        const r = 槽.新建槽位({
          id,
          label: (body && body.label) || id,
          selfName: (body && body.selfName) || '',
          ownerName: (body && body.ownerName) || '',
          targetSession: (body && body.targetSession) || '',
        })
        if (!r.ok) { sendJson(res, 400, { ok: false, error: r.error }); return }
        sendJson(res, 200, { ok: true, slots: r.slots })
        return
      }
      if (action === 'del') {
        const r = 槽.删除槽位(id)
        if (!r.ok) { sendJson(res, 400, { ok: false, error: r.error }); return }
        sendJson(res, 200, { ok: true, slots: r.slots })
        return
      }
      if (action === 'bind') {
        const r = 槽.改绑会话(id, (body && body.targetSession) || '')
        if (!r.ok) { sendJson(res, 400, { ok: false, error: r.error }); return }
        sendJson(res, 200, { ok: true, slots: r.slots })
        return
      }
      sendJson(res, 400, { ok: false, error: 'bad_action' })
    } catch (e) {
      sendJson(res, 500, { ok: false, error: 'slots_failed', message: String(e && e.message || e) })
    }
  }))

  return { 只认本人, readBody }
}

