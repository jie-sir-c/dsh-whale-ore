// ============================================================================
// lib/index.js —— dsh-whale-ore 块入口（块12 引擎块：driver 把全部核心串联）
// 组装：config 仓库 → 状态仓库 → 槽位管理器 → diag → 引擎驱动(机制切片+后台+钩子)
//       → 注入装配(texts/*.md → 系统提示段落) → 路由。
// 铁律：core ← runtime 单向；判语境/判官由 driver 注入引擎，core 不 import judge。
// 应用引擎不碰 core 内部：driver 是运行层唯一入口（后台 3s tick / inbox / turn）。
// ============================================================================
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { 存储目录 } from './core/config.js'
import { 建配置仓库 } from './core/config.js'
import { 建状态仓库 } from './core/state.js'
import { 建槽位管理器 } from './runtime/slot.js'
import { 建路由 } from './runtime/routes.js'
import { 建diag } from './runtime/diag.js'
import { 建驱动 } from './runtime/driver.js'
import { 建注入装配 } from './runtime/inject-assembly.js'

export const name = 'dsh-whale-ore'
export const version = '2.2.0-lite.35'
// ⭐ 2026-11-20 浮窗消失修复（v2.1.1）：绝不能声明 using/inject 服务依赖！
//   `using=['web']`（等价对象级 inject）会把整个 apply() 推迟到 'web' 服务就绪之后；
//   而桌面端注入表是宿主启动时一次性收集的（collectIndexInjections → IPC → 渲染层），
//   订阅一旦晚于那次收集，注入行永远进不了表 = 页面没有内联 script = 浮窗永不出现
//   （dsh-whale-widget v758 注释同款结论，issue #152/#153 竞态）。
//   删掉 using 后 apply() 立即同步执行，启动() 第一件事就是注册注入行（不依赖任何服务），
//   路由/驱动需要的服务统一走 ctx.get 探测 + ctx.inject 局部等待，同样不会崩。

// 磁盘 IO（runtime 层）：readFile / writeFile / appendFile / rename / mkdir
function 建磁盘IO() {
  return {
    readFile(p) { try { return fs.readFileSync(p, 'utf8') } catch { return null } },
    writeFile(p, s) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s, 'utf8') },
    // ⭐ v2.1.3：diag 追加专用（diag.js 已改「永远追加」，防止覆盖写抹掉证据链）
    appendFile(p, s) { try { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.appendFileSync(p, s, 'utf8') } catch {} },
    rename(from, to) { try { fs.renameSync(from, to) } catch { fs.writeFileSync(to, fs.readFileSync(from)); try { fs.unlinkSync(from) } catch {} } },
  }
}

// 供 selftest / 重做前离线验证 apply 用的统一入口
// mockCtx = { get, effect, webServer:{register}, llm:{listProviders,listModels} }
export function 启动(ctx, 覆盖 = {}) {
  const 目录 = 覆盖.目录 || 存储目录(process.env)
  const io = 覆盖.io || 建磁盘IO()
  const diag = 覆盖.diag || 建diag(覆盖.日志路径 || path.join(目录, 'diag.log'), io)

  // ⭐ 桌面端前端注入（2026-11-19 修"浮窗/面板/设置全空"）：
  //   desktop 壳只认 `webserver/index-inject` 注入表（宿主启动时一次性收集 → 页面侧逐行应用），
  //   `dsh.client` 是 web 形态通道，桌面壳不消费 → 前端脚本从未进页面（宿主半区活着、客户端半区从未被请求）。
  //   仿 dsh-whale-widget：apply 开头就注册注入行（不依赖任何服务），行＝内联 script 自加载
  //   （吞 onerror，路由在就加载，不在就静默失败，绝不因 404 卡死宿主——issue #154 教训）。
  //   离在线（mock ctx）无 on/emit，静默跳过绝不崩。
  // ⭐ 2026-11-21 v2.1.2「浮窗消失」真凶定位（铁证链）：
  //   - 宿主 collectIndexInjections() 每次调用全新 emit（types/update.js），谁订阅谁进表，时序不背锅；
  //   - 活样板 whale-widget 今天仍活着（其 dshw-last-seq 键 1801→1805 递增 = 它的行被页面执行），
  //     说明注入通道/页面解释器/script 加载全链通；它 apply 里是**无条件** root.on(...)；
  //   - 咱们的 diag 今天零浏览器请求（widget.js 从未被请求）→ 咱们的行没进表；
  //   - 唯一结构差异：旧守卫 `typeof ctx.on==='function' && typeof ctx.effect==='function'`——
  //     cordis 的 ctx 是 Proxy，裸读未注入属性会抛 "cannot get property X without inject"
  //     （routes.js 取服务() 同款坑），守卫一抛错就被外层 catch 静默吞掉 = 订阅从未注册。
  //   修复：去掉 effect 守卫，无条件尝试 ctx.on，且每个环节打点，重启后 diag.log 直接写明订阅成败。
  try {
    // ⭐ v2.1.4 对齐活样板 dsh-whale-widget（L644-647 同款结构）：
    //   DESKTOP_WIDGET_ROW_TEXT = inline IIFE 自建 <script src="/dsh-whale/widget.js">
    //   —— 只注入**一个** script！咱们旧版塞了 widget.js + client.js 两个：
    //     · widget.js（浮窗贴纸+面板）走 webserver 路由 → 桌面端唯一能生效的通道；
    //     · client.js（设置面板）走 window.__ModuleLoader__（web 壳的模块加载器），
    //       桌面壳页面根本没有 __ModuleLoader__ → 那个 script 直接 ReferenceError，
    //       若页面脚本解释器因此对整行/整表判负，或浏览器并行加载出错，浮窗永不出现。
    //   现在只注入 widget.js（浮窗本体），client.js 不再塞进注入行（设置面板另走
    //   dsh.client 通道，桌面端本来就不消费它）——与金样逐字符对齐。
    const 注入行 =
      '(function(){try{var d=document.body||document.head||document.documentElement;if(!d)return;' +
      'var s=document.createElement("script");s.src="/dsh-whale-ore/widget.js";' +
      's.onerror=function(){};d.appendChild(s)}catch(e){}})()'
    // ⭐ v2.1.3 证据链：所有关键打点改「双参数」绕开 diag 5s 节流（否则单字符串会被吞），
    //   diag 本身已改追加式（绝不再覆盖写）。并加 5s 复查探针，一次重启即可定罪：
    //   回调没来 = 晚于宿主一次性收集；回调来了且表里有咱们行但浮窗仍无 = 断点在渲染/脚本加载。
    diag('注入', '起始 ctx.on=' + typeof ctx.on + ' ctx.effect=' + typeof ctx.effect + ' ctx.get=' + typeof ctx.get + ' ctx.inject=' + typeof ctx.inject)
    let 表引用 = null
    let 回调过 = false
    const 订阅 = (表) => {
      回调过 = true
      try {
        if (!Array.isArray(表)) { diag('注入回调', '表非数组 type=' + typeof 表) ; return }
        表引用 = 表
        // ⭐ v2.1.4 对齐金样 dedupe 顺序（dsh-whale-widget L664-669）：
        //   先查旧版 script-src 行（src 精确相等），再查 script 内联行（text 含路径），
        //   命中即视为已推入 → 不重复；否则推入当前行。
        for (const row of 表) {
          if (!row) continue
          if (row.kind === 'script-src' && row.src === '/dsh-whale-ore/widget.js') {
            diag('注入回调', '已有旧版 script-src 行，不重复 表行数=' + 表.length)
            return
          }
          if (row.kind === 'script' && typeof row.text === 'string' && row.text.indexOf('/dsh-whale-ore/widget.js') >= 0) {
            diag('注入回调', '已有内联行，不重复 表行数=' + 表.length)
            return
          }
        }
        表.push({ kind: 'script', placement: 'body', text: 注入行 })
        diag('注入回调', '行已推入注入表 表行数=' + 表.length)
      } catch (e) { diag('注入回调出错', '忽略 ' + String(e && e.message || e)) }
    }
    let 订阅成功 = false
    try {
      if (typeof ctx.on === 'function') {
        ctx.on('webserver/index-inject', 订阅)
        订阅成功 = true
      } else if (ctx && typeof ctx.on !== 'function' && typeof ctx.emit === 'function') {
        // 极少数宿主把事件接口放在别处：退化为直接检查当前表（尽力而为，不崩）
        diag('注入', 'ctx.on 缺失（ctx.emit=' + typeof ctx.emit + '），静默跳过')
      }
    } catch (e) {
      diag('注入订阅抛错', '忽略 ' + String(e && e.message || e))
    }
    diag('注入订阅', 订阅成功 ? '已注册（等宿主收集回调）' : '未注册')
    // ⭐ 定罪探针：宿主在启动瞬间 collectIndexInjections() 一次性收集 → 若本插件 apply 晚于
    //   那次收集，回调永远不会来。5 秒后复查即可分辨「没进表」还是「进了表但页面没执行」。
    if (typeof globalThis.setTimeout === 'function') {
      globalThis.setTimeout(() => {
        try {
          if (!回调过) {
            diag('注入复查', '5秒内未收到 webserver/index-inject 回调 —— 疑似晚于宿主一次性收集')
          } else if (Array.isArray(表引用)) {
            const 有 = 表引用.some(row => row && row.kind === 'script' && typeof row.text === 'string' && row.text.indexOf('/dsh-whale-ore/widget.js') >= 0)
            diag('注入复查', '表行数=' + 表引用.length + ' 有咱们行=' + 有)
          }
        } catch (e) {}
      }, 5000)
    }
  } catch (e) {
    try { diag('注入注册异常', '忽略 ' + String(e && e.message || e)) } catch {}
  }

  const cfg = 建配置仓库(目录, io)
  const 状态 = 建状态仓库(目录, io)
  const 槽 = 建槽位管理器(cfg, 状态)

  // ⭐ 注入装配：texts/*.md → 系统提示段落（使用者改文案即生效）；只读加载，绝不崩
  //   必须先于驱动创建（驱动挂载时注入同一实例做常驻动态注入）
  //   ⭐ 2026-11-19 使用者「提示词出不来」真因：原来读的是「存储目录」的 texts/，
  //     真机 store（~/.dsh/whale-ore）下根本没有 texts 子目录 → 所有注入段静默为空
  //     （好感说话方式/喂药/挖矿读秒全没）。texts/*.md 是插件自带的提交文件 →
  //     改为「插件根 texts 为准，存储目录有 texts 则覆盖」（使用者可放自己的副本）。
  const 插件根 = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
  const 存储texts = path.join(目录, 'texts')
  const 注入目录 = fs.existsSync(存储texts) ? 存储texts : path.join(插件根, 'texts')
  const 注入 = 建注入装配({ 目录: 注入目录, cfg })
  // ⭐ 块12 引擎驱动：机制切片（heal/aphrodisiac/intimacy/state）+ 后台 + 宿主钩子
  const 驱动 = 建驱动(ctx, { cfg, 状态, 槽, diag, 注入 })

  const 机制 = 覆盖.机制 || 驱动.机制
  // 路由的 models/sessions 会异步取宿主，但注册本身同步；异步结果在 handler 内 await。
  // ⭐ 崩机修复 2026-11-19：建路由 是 async 函数，绝不能裸调用不 await——
  //   register 内任何同步抛错（如 webServer 尚未提供）会变成没人接的 rejected Promise
  //   → unhandledRejection → Node 崩溃 → DSH 装上重启必炸。注册侧已改为
  //   get 探测 + inject 等待 + try/catch 全程不抛；这里再加 .catch 双保险，
  //   就算未来注册再抛也只进 diag，永不上抛。
  try {
    const p = 建路由(ctx, { cfg, 状态, 槽, diag, 机制 })
    if (p && typeof p.catch === 'function') p.catch((e) => { try { diag('建路由 异步失败（忽略）：', String(e && e.message || e)) } catch {} })
  } catch (e) {
    try { diag('建路由 同步失败（忽略）：', String(e && e.message || e)) } catch {}
  }

  // ⭐ 2026-11-19 使用者「喂药不涨欲/读秒不刷新」真因：真机宿主 ctx 上没有 interval/
  //   setInterval API（onebot-qq 注入表无 interval）→ 旧 gate 永远 false → 后台 3s
  //   循环从不启动，春药读秒(+2/s)/读秒推进/面板刷新全靠它。driver.启动() 现内置
  //   globalThis.setInterval 兜底，完全无间隔来源时自身安静降级（只跑一遍），
  //   这里无条件拉起即可（空槽位/离线由 启动() 内部保护）。
  try { 驱动.后台.启动() } catch {}

  // ⭐ 真实宿主有 agents 列表 → 自动把 inbox/turn 钩子挂到每个 agent.ctx
  //   （离线/mock 无 agents → 静默跳过，绝不炸；钩子仍可手动调用）
  const 挂载Promise = Promise.resolve().then(async () => {
    try { await 驱动.全挂载() } catch {}
  })

  return {
    cfg, 状态, 槽, diag, 目录, io,
    驱动,      // { 机制, 后台, 钩子, 面板, 挂载, 全挂载 }——宿主可挂 agent.ctx.on 钩子 / 手动启停
    注入,      // { load, 一轮注入, 组装系统提示 }
    钩子: 驱动.钩子, // inbox(agent,payload) / turn(agent)，宿主按 agent.ctx.on 挂载
    挂载好的: 挂载Promise,
    dispose() {
      try { 驱动.后台.停() } catch {}
    },
  }
}

export function apply(ctx) {
  // DSH 插件 apply 同步入口：同步组装全部依赖 + 同步注册路由。
  // 必须同步，否则 effect 在挂载点后才执行，路由/清理都会错位（方案 §块10 时序）。
  return 启动(ctx)
}