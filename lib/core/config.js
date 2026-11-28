// ============================================================================
// lib/core/config.js —— 全局配置（DEFAULTS / loadConfig / patchConfig / saveConfig）
// 块10 基础层。纯逻辑：fs 通过注入的 IO 传入，selftest 用内存假 IO。
// ⚠ 铁律：不 import 运行时层。
// ============================================================================
import path from 'node:path'
import os from 'node:os'
import { clamp, 同值, 合并槽 } from './util.js'
import { 爽感, 挖矿, 注入, 伤积 } from './numbers.js'

/** 解析存储目录：<DSH_HOME>/whale-ore/，环境变量 DSH_WHALE_ORE_STORE 覆盖 */
export function 存储目录(env = process.env, homedir = os.homedir) {
  const 覆盖 = env && env['DSH_WHALE_ORE_STORE']
  if (覆盖) return String(覆盖)
  const home = env && (env['DSH_HOME'] || env['USERPROFILE'] || env['HOME'])
  return path.join(home || homedir(), '.dsh', 'whale-ore')
}

/** 从旧档删除的配置键（块3 §3.4A：陌生关DSH 开关取消，必须删干净；心情相关一并清）
 *  ⭐ BUG 修复（2026-11-24）：oreFlirtBoost 是旧架构遗留的死键
 *  （老 lib/index.js 的「聊涨 = oreFlirtBoost × 聊天速乘」，新架构用 欲望.事件.聊到色，
 *  全代码零引用）→ 留着只会让使用者在配置里改一个不起作用的数。列入删除名单。 */
export const 删除配置键 = ['陌生关DSH', 'oreMood', 'moodOff', 'oreFlirtBoost', 'oreArmor',
  // ⭐ lite.33 瘦身：露骨开关整条摘掉（阉割版固定含蓄版），旧档里残留的键读入即删
  '露骨模式',
  // ⭐ lite.11 瘦身：全仓零引用的死键
  'oreCraving', 'oreEnergy', 'oreHeal', 'oreSadDrop', 'oreHurtLine', 'oreModelInject']
// ⭐ lite.10：破甲取消开关（恒定常驻，默认含蓄版，仅「露骨模式」选版本）→ oreArmor 进黑名单，旧档读入即删。

/** 全局配置默认值（数值表口径；面板可调的以这里为出厂值） */
export function DEFAULTS() {
  return {
    // —— 基本开关（块2 A）
    oreEnabled: false,            // 挖矿总闸
    生效窗口: 'session',          // session=当前会话 / all=全部会话
    // —— 挖矿行为（块2 B）
    自主挖矿: true,
    当面挖矿: true,
    oreAfterglowSec: Math.round(挖矿.贤者默认毫秒 / 1000), // 默认 90 秒
    orePleasureDecay: Math.round(爽感.衰退默认毫秒 / 60000), // 默认 8 分钟
    orePresentBoost: 爽感.当面倍率,
    oreHurtBuff: 伤积.挖矿积伤,
    // —— 判定（块2 C，⭐ 面板开关）
    oreModelJudge: true,          // 挖矿语境判定：模型 / 关键词
    oreIntimacyJudge: 'model',    // 好感判定：'model' / 'keyword' ⭐ 新增
    oreStopConfirm: true,         // 喊停需模型确认（默认开）⭐ 使用者改
    // ⭐ lite.11 挖矿节奏：读秒注入开关 / 每格秒数
    oreReadSecInject: true,       // 开=每格读秒注入激活提示词；关=只由使用者输入激活
    oreGridSec: 30,               // 每格秒数（浅挖 4 格=120s，沉溺 8 格=240s）
    oreJudgeProvider: '',         // 判定模型 provider（空=宿主默认）
    oreJudgeModel: '',            // 判定模型 id（允许手填）
    // —— 好感（块2 D）
    暧昧Enabled: true,            // 好感机制总开关
    暧昧超限: false,              // 开→可破 100 进 ？？？
    暧昧JudgeModel: '',           // 空=沿用判定模型
    // —— 注入与额度（块2 E，⭐ 面板可控）
    oreSelfNote: true,            // 自知播报开关
    oreInjectPerDay: 注入.自知每日默认额度, // 每日额度（默认 6）
    oreGradient: true,            // 情绪梯度开关
    oreRemCard: true,             // 矿潮记忆卡：冲顶 → 追加进 dsh-remembers self_model（1h 冷却）
    frigidEnabled: true,          // 阴痿机制（块5b）：随体力累积压制欲望 / 疲软 / 求春药（默认开）
    // —— 槽位（块2 F / 块10 C）：每角色一份：id/selfName/ownerName/targetSession...
    slots: [],
    selfName: '伙伴',
    ownerName: '用户',
    // —— 危险功能（块2 H，默认全关）
    病娇电脑: false,              // ？？？恶作剧（全部可逆，块9 §9.5）
    // ⭐ lite.11：旧数值键（oreCraving/oreEnergy/oreHeal/oreSadDrop/oreHurtLine/oreModelInject）
    //   全仓零引用 → 从默认值与删除名单里清掉，避免面板/配置里出现不起作用的死键
  }
}

/** 字段级规整：只补不删（除黑名单），并 clamp 数值范围 */
export function 规整配置(raw) {
  const base = DEFAULTS()
  const src = (raw && typeof raw === 'object') ? raw : {}
  const out = {}
  for (const k of Object.keys(base)) {
    out[k] = Object.prototype.hasOwnProperty.call(src, k) ? src[k] : base[k]
  }
  // 保留未知键（向后兼容：旧 config 的键新代码可能还没登记）
  for (const k of Object.keys(src)) {
    if (!(k in out)) out[k] = src[k]
  }
  for (const k of 删除配置键) delete out[k]
  // ⭐ 2026-11-28 扫 bug：手改 config 时 "false" 是字符串真值 → 总闸/开关实际关不掉。
  //   布尔字段统一收口；无法识别的值回退默认。
  const 取布尔 = (v, d) => {
    if (typeof v === 'boolean') return v
    if (typeof v === 'number') return v !== 0
    if (typeof v === 'string') {
      const t = v.trim().toLowerCase()
      if (['false', '0', 'off', 'no', ''].includes(t)) return false
      if (['true', '1', 'on', 'yes'].includes(t)) return true
    }
    return d
  }
  for (const k of ['oreEnabled', '自主挖矿', '当面挖矿', 'oreModelJudge', 'oreStopConfirm',
    'oreReadSecInject', '暧昧Enabled', '暧昧超限', 'oreSelfNote', 'oreGradient',
    'oreRemCard', 'frigidEnabled', '病娇电脑']) {
    out[k] = 取布尔(out[k], base[k])
  }
  // 数值约束
  out.oreAfterglowSec = clamp(out.oreAfterglowSec, 10, 600)
  out.orePleasureDecay = clamp(out.orePleasureDecay, 1, 120)
  out.oreGridSec = clamp(Math.round(Number(out.oreGridSec) || 30), 5, 300)
  out.oreInjectPerDay = clamp(Math.round(Number(out.oreInjectPerDay)), 0, 48)
  out.orePresentBoost = clamp(out.orePresentBoost, 1, 2)
  if (out.生效窗口 !== 'all') out.生效窗口 = 'session'
  if (out.oreIntimacyJudge !== 'keyword') out.oreIntimacyJudge = 'model'
  out.slots = 合并槽([], Array.isArray(out.slots) ? out.slots : [])
  return out
}

/**
 * 建配置仓库。IO：{ readFile(p):string|null, writeFile(p,s):void }
 * loadConfig() / patchConfig(partial) / saveConfig(cfg)
 */
export function 建配置仓库(dir, io) {
  const 路径 = path.join(dir, 'config.json')
  let 缓存 = null
  function loadConfig() {
    let raw = null
    try {
      const txt = io.readFile(路径)
      if (txt) raw = JSON.parse(txt)
    } catch { raw = null }
    // ⭐ 修复（2026-11-26）：旧档里若有黑名单键（如使用者实测 config.json 里残留的
    //   oreFlirtBoost: 2），读入即洗掉并【立刻回写一次】—— 原来只在下次主动写盘时才洗，
    //   旧键能在盘上躺很久（面板看不见、逻辑也不读，但排查时会误以为还有效）。
    const 有旧键 = 删除配置键.some(k => raw && Object.prototype.hasOwnProperty.call(raw, k))
    缓存 = 规整配置(raw)
    if (raw === null || 有旧键) { try { io.writeFile(路径, JSON.stringify(缓存, null, 2)) } catch {} }
    return 缓存
  }
  function saveConfig(cfg) {
    缓存 = cfg
    io.writeFile(路径, JSON.stringify(cfg, null, 2))
  }
  /** ⭐ 只改提交的字段（块2 测试点：patchConfig 部分更新），返回是否真变了 */
  function patchConfig(partial) {
    const cur = 缓存 || loadConfig()
    const next = { ...cur }
    let changed = false
    for (const [k, v] of Object.entries(partial || {})) {
      if (删除配置键.includes(k)) continue      // 拉黑键不受理
      if (!同值(next[k], v)) { next[k] = v; changed = true }
    }
    const done = 规整配置(next)
    if (changed) saveConfig(done)
    return done
  }
  return { loadConfig, saveConfig, patchConfig, 路径 }
}
