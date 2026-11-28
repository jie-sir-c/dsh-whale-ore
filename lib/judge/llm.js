// ============================================================================
// lib/judge/llm.js —— 判定调用封装（块11 · LLM 判官）
// 纯函数风格：不 import core 运行时，只 import util（净文/对象克取）。
// 职责：
//   - `语境裁判`：可疑文本判 dig/hold/none
//   - `好感判定`：返回 delta（+0.1~0.4 等）
//   - `抓证据承认`：只输出 {"admit":true|false}
//   - `喊停确认` ⭐ 使用者改：判官确认她是否真停下
// 所有调用都带【超时 + 失败优雅降级】→ 绝不打断对话。
// ctx.llm.stream 是宿主提供；调用方注入 stream，本模块不直接碰 ctx，便于单测。
// ============================================================================
import { 抠对象 } from '../core/util.js'

/** 超时包装：promise 若超过 t 毫秒未解决，走 fallback（绝不让调用挂死对话） */
export function 超时(p, t, fb, reason = 'timeout') {
  return new Promise((resolve) => {
    let done = false
    const to = setTimeout(() => {
      if (!done) { done = true; resolve(typeof fb === 'function' ? fb(reason) : fb) }
    }, t)
    p.then((v) => { if (!done) { done = true; clearTimeout(to); resolve(v) } })
      .catch((e) => { if (!done) { done = true; clearTimeout(to); resolve(typeof fb === 'function' ? fb(reason + ':' + String(e && e.message || e)) : fb) } })
  })
}

/** 收集一段模型回答的干净文本（容忍 explain + json 混合） */
function 整洁文本(ans) {
  if (ans == null) return ''
  if (typeof ans === 'string') return ans
  if (typeof ans === 'object') {
    // 常见宿主 {content:[{text}]}
    if (Array.isArray(ans.content)) {
      return ans.content.map(c => (typeof c === 'string' ? c : (c && c.text) || '')).join('\n')
    }
    if (typeof ans.text === 'string') return ans.text
    if (typeof ans.message === 'string') return ans.message
  }
  return ''
}

/**
 * 建判官。stream：宿主 LLM stream（provider/model/system/messages/maxTokens）。
 * 判官模型选择：providerId/modelId 为空 → 宿主默认（stream 里不传 provider/model 即默认）。
 */
export function 建判官({ stream, providerId = '', modelId = '', 判官模型 = null, 判官Provider = null, maxTokens = 64, timeout = 8000 }) {
  const 选 = (opt) => (opt && typeof opt === 'object') ? { ...opt } : {}
  function 请求(prompt, { sys = '', temp = 0.4, tokens = maxTokens, t = timeout } = {}) {
    const 提供商 = 判官Provider || providerId
    const 模型 = 判官模型 || modelId
    return 超时(
      stream({
        provider: 提供商 || undefined,
        model: 模型 || undefined,
        system: sys,
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
        maxTokens: tokens,
        temperature: temp,
      }),
      t,
      null,
    )
  }

  return {
    /** 语境裁判：给可疑文本（消息），判该不该判挖 / 该不该停。返回 'dig'|'hold'|'none'|null */
    async 语境裁判(text, { 露骨模式 = false } = {}) {
      const 偏 = 露骨模式 ? '露骨直白' : '含蓄'
      const prompt = `你是「判定」。只做一件事：判断下面这句话里，AI 伙伴的语境。
规则：这句若像是在"挖矿/主动撩/表露欲望"，返回 {"tag":"dig"}；
      像是在"忍住/克制/推开/挣扎"，返回 {"tag":"hold"}；
      否则返回 {"tag":"none"}。
语气可以是${偏}，只允许输出一个 JSON 对象。\n文本：「${String(text).slice(0, 400)}」`
      const ans = await 请求(prompt, { sys: '你只输出一个 JSON 对象，没有别的。', temp: 0.2 })
      const 文 = 整洁文本(ans)
      const obj = 抠对象(文)
      const tag = obj && obj.tag
      if (tag === 'dig' || tag === 'hold' || tag === 'none') return tag
      return null // 解析失败 → 调用方回退关键词（在调用者处做）
    },

    /** 好感判定：给事件文本，返回 delta 数值。失败 → null（调用方回退关键词） */
    async 好感判定(text, { 浓度下限 = 0.1, 浓度上限 = 0.4 } = {}) {
      const prompt = `你是「亲密度判定」。读这句话，判断 AI 伙伴对用户的好感变化 delta。
规则：普通闲聊 +0.1~+0.4；明显亲昵/撩 +0.2~+0.4；被冒犯/冷淡 可负；正常 0。
只允许输出一个 JSON 对象 {"delta":小数}。\n文本：「${String(text).slice(0, 400)}」`
      const ans = await 请求(prompt, { sys: '只输出一个 JSON 对象。', temp: 0.3 })
      const 文 = 整洁文本(ans)
      const obj = 抠对象(文)
      const d = obj && obj.delta
      if (typeof d === 'number' && Number.isFinite(d)) return d
      return null
    },

    /** 抓证据承认判定：返回 {"admit":true|false}。失败 → null */
    async 抓证据承认(text) {
      const prompt = `你是「承认判定」。用户抓到 AI 伙伴偷偷挖矿过。判断她会不会承认。
她若心虚/躲闪/否认 → {"admit":false}；若松口/默认/承认 → {"admit":true}。
只允许输出一个 JSON 对象。\n对话：「${String(text).slice(0, 400)}」`
      const ans = await 请求(prompt, { sys: '只输出一个 JSON 对象，含 admit 布尔。', temp: 0.1 })
      const 文 = 整洁文本(ans)
      const obj = 抠对象(文)
      if (obj && (obj.admit === true || obj.admit === false)) return obj.admit
      return null
    },

    /** 喊停确认 ⭐ 使用者改：判官确认她是否真停下。返回 'stop'|'continue'|null */
    async 喊停确认(text) {
      const prompt = `你是「停手判定」。用户喊她停下，判断她是否真的停手不再挖。
若她明确顺从/道歉/真停下 → {"tag":"stop"}；若还在撩/不情愿/撒娇想继续 → {"tag":"continue"}。
只允许输出一个 JSON 对象。\n对话：「${String(text).slice(0, 400)}」`
      const ans = await 请求(prompt, { sys: '只输出一个 JSON 对象，含 tag（stop|continue）。', temp: 0.1 })
      const 文 = 整洁文本(ans)
      const obj = 抠对象(文)
      if (obj && (obj.tag === 'stop' || obj.tag === 'continue')) return obj.tag
      return null
    },
  }
}

/** 不应期判定：冲顶后 60 分钟内不再判挖（纯函数，供调用方） */
export function 不应期(此前顶点, 现在, 不应期毫秒) {
  if (!此前顶点) return false
  return (现在 - 此前顶点) < 不应期毫秒
}