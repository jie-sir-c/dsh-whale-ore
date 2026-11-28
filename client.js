/* ============================================================================
 * dsh-whale-ore 设置面板（块2）—— 客户端前端
 * 注册：DSH 设置左侧「挖矿引擎」独立分区。
 * 方式：window.__ModuleLoader__.load({ id, factory }) → ctx.slots.inject('settings.section')。
 * 只依赖宿主自带 react / react-dom，无构建步骤（用 React.createElement，不写 JSX）。
 * 数据走 /dsh-whale-ore/{config,state,cycle,mood,urge,slots,sessions,models}。
 * ⚠ 本文件只做浏览器端渲染与开关回写，不含任何系统级操作。
 * 阉割版面板：只保留挖矿 / 周期 / 情绪 / 欲望三态（好感与？？？相关控件已拆）。
 * 键型与后端 规整配置 对齐：
 *   生效窗口 / oreModelJudge → 下拉（勿用复选框，会被钳成默认值成死控件）
 *   oreModelJudge / oreStopConfirm / 暧昧Enabled 等 → 布尔（复选框）
 * ========================================================================= */
window.__ModuleLoader__.load({
  id: 'dsh-whale-ore',
  factory(module) {
    // ⭐ 2026-11-19 兼容两种 ModuleLoader.factory 签名：
    //   宿主 web 壳 / 动态包(dsh-cordis-client-runner)传的是 *require 函数*，
    //   部分静态 client 传带 .require 的 module 对象 —— 两种都要吃得下，
    //   否则 React 拿不到 → 设置面板静默挂空（「设置全空」根因候选之一）。
    const require_ = (typeof module === 'function')
      ? module
      : (module && typeof module.require === 'function' ? module.require.bind(module) : null)
    const React = require_ ? (() => { try { return require_('react') } catch { return null } })() : window.React
    if (!React) { console.warn('[whale-ore] react 不可用，设置面板未挂载'); return () => {} }
    const { useState, useEffect, useRef, createElement: h } = React

    const CONFIG_URL = '/dsh-whale-ore/config'
    const STATE_URL = '/dsh-whale-ore/state'
    const SLOTS_URL = '/dsh-whale-ore/slots'
    const SESSIONS_URL = '/dsh-whale-ore/sessions'
    const MODELS_URL = '/dsh-whale-ore/models'
// —— 阉割版新增：周期 / 情绪（可读可调）
const CYCLE_URL = '/dsh-whale-ore/cycle'
const MOOD_URL = '/dsh-whale-ore/mood'
const URGE_URL = '/dsh-whale-ore/urge'
const RESET_URL = '/dsh-whale-ore/reset'

    // 阉割版：无危险开关（病娇电脑等已删除）
    const 危险键 = new Set()
    const 标签 = {
      oreEnabled: '挖矿总闸', 生效窗口: '生效窗口',
      自主挖矿: '自主挖矿',
      oreAfterglowSec: '贤者时长(秒)', orePleasureDecay: '爽感衰退(分钟)',
      oreModelJudge: '判定方式', oreJudgeProvider: '判定模型(提供方)', oreJudgeModel: '判定模型 id',
      oreStopConfirm: '喊停需模型确认',
      oreSelfNote: '自知播报', oreInjectPerDay: '每日自知额度', oreGradient: '情绪梯度',
      oreRemCard: '矿潮记忆卡(冲顶→自我认知)',
    }

    function Section() {
      const [cfg, setCfg] = useState(null)
      const [st, setSt] = useState(null)
      const [cyc, setCyc] = useState(null)   // 阉割版：周期
      const [md, setMd] = useState(null)     // 阉割版：情绪
      const [slots, setSlots] = useState([])
      const [sessions, setSessions] = useState([])
      const [models, setModels] = useState([])
      const [cur, setCur] = useState('')
      const [err, setErr] = useState('')
      const [okmsg, setOkmsg] = useState('')
      const [确认重置, set确认重置] = useState(false)
      const [确认, set确认] = useState(null)
      const [新槽, set新槽] = useState({ id: '', label: '', selfName: '', ownerName: '', targetSession: '' })

      // ⭐ 当前查看槽位 id 用 ref 存：setInterval 轮询读到的是挂载时旧值，
      //   切槽后若不更新会打回默认槽（块2 F「切换查看角色 → 面板跟着切」）。
      const curRef = useRef('')
      const setCur2 = (id) => { curRef.current = id; setCur(id) }
      const 当前键 = () => curRef.current || ''

      const qs = (k) => { const key = k || 当前键(); return key ? ('?key=' + encodeURIComponent(key)) : '' }

      useEffect(() => {
        初始化()
        const t = setInterval(() => { 拉状态(); 拉会话() }, 2500)
        return () => clearInterval(t)
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      async function 初始化() {
        try {
          const [c, sl, ss, mm] = await Promise.all([
            fetch(CONFIG_URL).then(r => r.json()),
            fetch(SLOTS_URL).then(r => r.json()),
            fetch(SESSIONS_URL).then(r => r.json()),
            fetch(MODELS_URL).then(r => r.json()),
          ])
          if (c && c.ok) setCfg(c.config)
          if (sl && sl.ok) setSlots(sl.slots)
          if (ss && ss.ok) setSessions(ss.sessions)
          if (mm && mm.ok) setModels(mm.providers)
        } catch (e) { setErr('初始化拉取失败（宿主未就绪时忽略）') }
        拉状态()
      }

      async function 拉状态(键) {
        try {
          const r = await fetch(STATE_URL + qs(键)).then(r => r.json())
          if (r && r.ok) {
            setSt(r)
            if (!curRef.current && r.key) setCur2(r.key)
          }
        } catch (e) { /* 宿主未就绪忽略 */ }
        // 阉割版：周期 / 情绪 同步拉取（面板 D 区实时用）
        try {
          const [c, m] = await Promise.all([
            fetch(CYCLE_URL + qs(键)).then(r => r.json()),
            fetch(MOOD_URL + qs(键)).then(r => r.json()),
          ])
          if (c && c.ok) setCyc(c)
          if (m && m.ok) setMd(m)
        } catch (e) { /* 忽略 */ }
      }

      // 阉割版：调周期 / 调情绪（POST 后立刻回拉）
      async function 调周期(patch) {
        try {
          const r = await fetch(CYCLE_URL + qs(), {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch || {}),
          })
          const j = await r.json()
          if (j && j.ok) { setCyc(j); setOkmsg('周期已改') } else setErr((j && j.error) || '周期修改失败')
          拉状态()
        } catch (e) { setErr('周期修改失败：' + (e && e.message)) }
      }
      // v3：手动刺激 / 意图（聊色·画面·意淫·点单）
      async function 调欲望(patch) {
        try {
          const r = await fetch(URGE_URL + qs(), {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch || {}),
          })
          const j = await r.json()
          if (j && j.ok) setOkmsg('已施加：情动 ' + j.欲望 + ' / 欲望 ' + j.想爽)
          else setErr((j && j.error) || '施加失败')
          拉状态()
        } catch (e) { setErr('施加失败：' + (e && e.message)) }
      }
      async function 调情绪(patch) {
        try {
          const r = await fetch(MOOD_URL + qs(), {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch || {}),
          })
          const j = await r.json()
          if (j && j.ok) { setMd(j); setOkmsg('情绪已改') } else setErr((j && j.error) || '情绪修改失败')
          拉状态()
        } catch (e) { setErr('情绪修改失败：' + (e && e.message)) }
      }

      // ⭐ 坑13 修复：会话清单轮询刷新（使用者要的）——新会话/改名自动进下拉，不用刷页面
      async function 拉会话() {
        try {
          const r = await fetch(SESSIONS_URL).then(r => r.json())
          if (r && r.ok && r.sessions) setSessions(r.sessions)
        } catch (e) { /* 宿主未就绪忽略 */ }
      }

      async function 改配置(patch) {
        try {
          const r = await fetch(CONFIG_URL, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ config: patch }),
          })
          const j = await r.json()
          if (j && j.ok) { setCfg(j.config); setOkmsg('已保存') }
          else setErr((j && j.error) || '保存失败')
        } catch (e) { setErr('保存失败：' + (e && e.message)) }
      }

      function 改(k, v) {
        if (危险键.has(k) && !确认) {
          set确认({ k, v, 文案: `「${标签[k] || k}」是可逆行为：不会删文件/不关机/不改系统设置。开启后可从面板关闭还原。继续吗？` })
          return
        }
        set确认(null)
        改配置({ [k]: v })
      }

      // 相位快切用：按当前周期长度算四个相位的首日（与 core/cycle.js 的 18/39/57% 边界对齐）
      //   首日 = 满足 (d-1)/L >= 边界 的最小 d，所以用 ceil 不是 floor（28 天：1 / 7 / 12 / 17）
      const 相位首日 = (i, L) => {
        const n = Math.min(35, Math.max(21, Math.round(Number(L) || 28)))
        return [1, Math.ceil(0.18 * n) + 1, Math.ceil(0.39 * n) + 1, Math.ceil(0.57 * n) + 1][i]
      }
      // ══ 面板视觉基线（阉割版 2.2.0-lite.5：卡片化 / 统一控件） ══
      const UI = {
        卡: { background: '#fff', border: '1px solid #e9edf2', borderRadius: 12, padding: '12px 14px', marginBottom: 10, boxShadow: '0 1px 2px rgba(16,24,40,.03)' },
        头: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 },
        号: { width: 18, height: 18, borderRadius: 6, background: '#eef4ff', color: '#3b6fe0', fontSize: 11, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' },
        题: { fontSize: 13, fontWeight: 700, color: '#1f2937' },
        副: { fontSize: 11, color: '#98a2b3', marginLeft: 2 },
        行: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '6px 0', borderBottom: '1px dashed #f2f4f7' },
        标: { fontSize: 12.5, color: '#475467' },
        注: { fontSize: 10.5, color: '#98a2b3', marginTop: 2 },
        钮: { border: '1px solid #dfe4ec', background: '#f7f9fc', borderRadius: 8, padding: '4px 10px', fontSize: 12, cursor: 'pointer', color: '#344054', lineHeight: 1.4 },
        钮主: { border: '1px solid #b8ccff', background: '#eef4ff', borderRadius: 8, padding: '4px 10px', fontSize: 12, cursor: 'pointer', color: '#2f5bd7', lineHeight: 1.4, fontWeight: 600 },
        钮选: { border: '1px solid #3b6fe0', background: '#e8f0ff', borderRadius: 8, padding: '4px 10px', fontSize: 12, cursor: 'pointer', color: '#2f5bd7', lineHeight: 1.4, fontWeight: 600 },
        输: { border: '1px solid #dfe4ec', borderRadius: 8, padding: '3px 8px', fontSize: 12, outline: 'none', background: '#fff' },
        片: { display: 'inline-block', padding: '3px 9px', borderRadius: 999, background: '#f4f6fa', color: '#475467', fontSize: 11.5, margin: '2px 6px 2px 0' },
        片热: { display: 'inline-block', padding: '3px 9px', borderRadius: 999, background: '#fff4e8', color: '#b45309', fontSize: 11.5, margin: '2px 6px 2px 0' },
      }
      const 小钮 = (text, onClick, kind, k) => h('button', {
        key: k || text,
        onClick,
        style: kind === '选' ? UI.钮选 : (kind === '主' ? UI.钮主 : UI.钮),
        onMouseEnter: (e) => { e.currentTarget.style.filter = 'brightness(.96)' },
        onMouseLeave: (e) => { e.currentTarget.style.filter = '' },
      }, text)
      function 行(title, node, hint) {
        return h('div', { key: title, style: UI.行 },
          h('div', { style: { display: 'flex', flexDirection: 'column', minWidth: 0 } },
            h('span', { style: UI.标 }, title),
            hint ? h('span', { style: UI.注 }, hint) : null),
          node)
      }
      function 卡(号, 题, 副, ...内容) {
        return h('div', { key: 'card-' + 号, style: UI.卡 },
          h('div', { style: UI.头 },
            h('span', { style: UI.号 }, 号),
            h('span', { style: UI.题 }, 题),
            副 ? h('span', { style: UI.副 }, 副) : null),
          ...内容)
      }
      function 复选框(k) {
        return h('input', { type: 'checkbox', checked: !!cfg[k], style: { width: 16, height: 16, accentColor: '#3b6fe0', cursor: 'pointer' }, onChange: (e) => 改(k, e.target.checked) })
      }
      function 数字框(k) {
        // 非受控 + key 随 cfg 刷新：输入中不打断（不会每键发请求），blur 才提交
        return h('input', { type: 'number', style: { ...UI.输, width: 70 }, key: k + ':' + String(cfg[k] ?? ''),
          defaultValue: String(cfg[k] ?? ''), onBlur: (e) => { const n = Number(e.target.value); if (!Number.isNaN(n)) 改(k, n) } })
      }
      function 文本框(k, ph) {
        return h('input', { type: 'text', style: { ...UI.输, width: 130 }, key: k + ':' + String(cfg[k] ?? ''),
          defaultValue: String(cfg[k] ?? ''), placeholder: ph || '', onBlur: (e) => 改(k, e.target.value.trim()) })
      }
      function 下拉(值, opts, onChange, k) {
        return h('select', { key: k || '', value: String(值 ?? ''), style: { ...UI.输, maxWidth: 160, cursor: 'pointer' }, onChange: (e) => onChange(e.target.value) },
          opts.map(o => h('option', { key: String(o.v), value: String(o.v) }, o.t)))
      }

      if (!cfg) return h('div', null, '加载中…')

      // —— 实时状态（块2 G，只读） ——
      const pnl = st && st.panel
      const 实时项 = [
        pnl && ('阶段 ' + pnl.阶段),
        pnl && ('情动 ' + pnl.欲望 + ' / 底欲 ' + ((pnl.横条 && pnl.横条.底欲值) ?? '—') + ' / 欲望 ' + ((pnl.横条 && pnl.横条.想爽值) ?? '—')),
        pnl && pnl.横条 && ('体力 ' + pnl.横条.体力值),
        pnl && pnl.横条 && ('伤积 ' + pnl.横条.伤积),
        pnl && pnl.横条 && ('爽感 ' + pnl.横条.爽感),
        pnl && pnl.横条 && ('肾虚 ' + pnl.横条.阴痿),
        '档位 依恋（固定 55）',
        (cyc && cyc.描述) && ('周期 ' + cyc.描述),
        (md && md.情绪) && ('情绪 ' + md.情绪.标签),
        (pnl && pnl.春药倒计时 != null) && ('春药 ' + pnl.春药倒计时 + 's'),
        (pnl && pnl.药丸冷却剩余分钟 != null) && ('药丸冷却 ' + pnl.药丸冷却剩余分钟 + ' 分'),
      ].filter(Boolean)

      // —— 判定模型（块2 C ⭐：provider 下拉 + 该 provider 的模型下拉；列表即选，绝不手填） ——
      const 判定模型组 = (() => {
        const 全模 = (models || []).reduce((a, m) => a.concat((m.models || []).map(x => ({ p: m.provider, id: x }))), [])
        const 选中p = cfg.oreJudgeProvider || ''
        const 该p模型 = (models || []).find(m => m.provider === 选中p)
        return h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
          // provider 下拉（含「（默认）」）
          (models || []).length === 0
            ? h('span', { style: { color: '#999', fontSize: 12 } }, '（无可用模型，请检查宿主 LLM 配置）')
            : 下拉(cfg.oreJudgeProvider || '', [{ v: '', t: '（默认）' }].concat((models || []).map(m => ({ v: m.provider, t: m.label || m.provider }))),
              v => 改配置({ oreJudgeProvider: v || '' })),
          // 该 provider 的模型下拉；无 provider 选中时列出全部 model（默认也要有得选）
          下拉(cfg.oreJudgeModel || '', (该p模型 ? (该p模型.models || []).map(x => ({ v: x, t: x })) : 全模.map(x => ({ v: x.id, t: x.id }))),
            v => 改配置({ oreJudgeModel: v || '' })))
      })()

      // —— 槽位管理（块2 F） ——
      const 槽位行 = (s0, i) => h('div', { key: s0.id || i, style: { display: 'flex', gap: 6, alignItems: 'center', padding: '2px 0' } },
        h('button', {
          onClick: () => 切槽(s0.id),
          style: { background: cur === s0.id ? '#4a90d9' : '#f0f0f0', color: cur === s0.id ? '#fff' : '#333', border: '1px solid #ccc', borderRadius: 6, padding: '2px 8px' },
        }, (s0.isDefault ? '⭐ ' : '') + (s0.label || s0.id)),
        h('span', { style: { fontSize: 11, color: '#666' } }, s0.selfName || ''),
        // ⭐ 坑13 修复：每行一个「绑定会话」下拉（显示会话名），改绑不用重造槽位
        下拉(s0.targetSession || '', [{ v: '', t: '未绑定' }].concat((sessions || []).map(s => ({ v: s.id, t: s.label || s.id }))),
          v => 改绑(s0.id, v)),
        s0.isDefault ? null : h('button', { onClick: () => 删槽(s0.id), style: { color: '#c0392b', border: 0, background: 'transparent', cursor: 'pointer' } }, '删'))

      const 新建槽行 = h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 6 } },
        h('input', { style: { width: 70 }, placeholder: 'id', value: 新槽.id, onChange: (e) => set新槽({ ...新槽, id: e.target.value }) }),
        h('input', { style: { width: 80 }, placeholder: '称呼', value: 新槽.label, onChange: (e) => set新槽({ ...新槽, label: e.target.value }) }),
        h('input', { style: { width: 70 }, placeholder: '她的名', value: 新槽.selfName, onChange: (e) => set新槽({ ...新槽, selfName: e.target.value }) }),
        h('input', { style: { width: 70 }, placeholder: '你的名', value: 新槽.ownerName, onChange: (e) => set新槽({ ...新槽, ownerName: e.target.value }) }),
        下拉(新槽.targetSession, (sessions || []).map(s => ({ v: s.id, t: s.label || s.id })), v => set新槽({ ...新槽, targetSession: v })),
        h('button', { onClick: 新建槽 }, '新建'))

      function 切槽(id) {
        setCur2(id); setSt(null); 拉状态(id)
        // ⭐ 浮窗跟随：把当前槽位 id 写 localStorage（widget 约定的 NS+':key'），浮窗下次拉取跟随
        try { window.localStorage.setItem('dsh-whale-ore-widget:key', id || '') } catch {}
      }

      async function 删槽(id) {
        try {
          const r = await fetch(SLOTS_URL, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'del', id }),
          })
          const j = await r.json()
          if (j && j.ok) {
            setSlots(j.slots)
            if (当前键() === id) { setCur2(''); setSt(null); 拉状态('') }
            setOkmsg('已删除槽位')
          } else setErr((j && j.error) || '删除失败')
        } catch (e) { setErr('删除槽位失败') }
      }

      async function 新建槽() {
        if (!新槽.id.trim()) { setErr('槽位 id 不能空'); return }
        try {
          const r = await fetch(SLOTS_URL, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'new', ...新槽 }),
          })
          const j = await r.json()
          if (j && j.ok) {
            setSlots(j.slots); setOkmsg('已新建槽位')
            set新槽({ id: '', label: '', selfName: '', ownerName: '', targetSession: '' })
          } else setErr((j && j.error) || '新建失败')
        } catch (e) { setErr('新建槽位失败') }
      }

      // ⭐ 坑13 修复：每行「绑定会话」下拉 → 改绑会话（不用重造槽位）
      async function 改绑(id, targetSession) {
        try {
          const r = await fetch(SLOTS_URL, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'bind', id, targetSession }),
          })
          const j = await r.json()
          if (j && j.ok) {
            setSlots(j.slots); setOkmsg('已绑定会话')
          } else setErr((j && j.error) || '绑定失败')
        } catch (e) { setErr('绑定会话失败') }
      }

      // —— 阉割版面板（2.2.0-lite.5）：卡片化重排；已拆除 好感判定 / 当面挖矿 / 病娇电脑 等不存在项 ——
      const 周期按钮 = ['经期', '卵泡', '排卵', '黄体'].map((p, i) => 小钮(p,
        () => 调周期({ 天数: 相位首日(i, (cyc && cyc.周期 && cyc.周期.长度) || 28) }),
        (cyc && cyc.相位) === p ? '选' : undefined, 'cyc-' + p))

      const 情绪按钮 = ['冲顶', '被安抚', '道别', '高欲', '低体力'].map(t => 小钮(t,
        () => 调情绪({ 事件: t }), undefined, 'md-' + t))

      const 刺激按钮 = [['聊色', '聊色'], ['画面', '画面'], ['意淫', '意淫'], ['点单', '点单']].map(([k, t]) => 小钮(t,
        () => 调欲望({ 类型: t }), undefined, 'urge-' + k))

      const 实时片 = 实时项.map(s => h('span', { key: s, style: UI.片 }, s))

      const 重置钮 = 确认重置
        ? h('div', { style: { display: 'flex', gap: 4 } }, 小钮('确认重置', 重置到基线, '主', 'reset-yes'), 小钮('取消', () => set确认重置(false), undefined, 'reset-no'))
        : 小钮('重置', () => set确认重置(true), undefined, 'reset')

      async function 重置到基线() {
        try {
          const r = await fetch(RESET_URL + qs(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
          const j = await r.json()
          if (j && j.ok) { setOkmsg('已重置到基线：情动 ' + j.craving + ' / 体力 ' + j.energy + ' / 肾虚 ' + j.frigid); 拉状态() } else setErr((j && j.error) || '重置失败')
        } catch (e) { setErr('重置失败：' + (e && e.message)) }
        set确认重置(false)
      }

      const 分区 = [
        卡('1', '总开关', '破甲常驻',
          行('挖矿总闸', 复选框('oreEnabled'), '整块引擎的注入与计时'),
          行('生效窗口', 下拉(cfg.生效窗口, [{ v: 'session', t: '当前会话' }, { v: 'all', t: '全部会话' }], v => 改配置({ 生效窗口: v }), 'window'),
            '只在本会话生效 / 所有会话都生效'),
          行('重置到基线', 重置钮, '情动回到底欲、快感/伤积/肾虚/次数清零、体力回满；周期与情绪不动')),
        // 重置按钮本体（两步确认，避免误触）

        卡('2', '挖矿行为', '节奏与贤者',
          行('自主挖矿', 复选框('自主挖矿'), '独处且有效欲望达标时自己开始'),
          行('贤者时长（秒）', 数字框('oreAfterglowSec'), '冲顶后不应期的默认长度'),
          行('爽感衰退（分钟）', 数字框('orePleasureDecay'), '完事后爽感线性退尽的时间'),
          行('读秒注入', 复选框('oreReadSecInject'), '开 → 每 30 秒一格自动注入激活；关 → 只靠你说话推进'),
          行('每格秒数', 数字框('oreGridSec'), '浅挖 4 格 / 沉溺 8 格，默认 30s → 120s / 240s')),

        卡('3', '判定', '文本意图识别',
          行('判定方式', 下拉(cfg.oreModelJudge, [{ v: 'true', t: '模型' }, { v: 'false', t: '关键词' }], v => 改配置({ oreModelJudge: v === 'true' }), 'judge'),
            '模型更准，关键词更快'),
          行('判定模型', 判定模型组, '只影响判定，不影响角色本体'),
          行('喊停需模型确认', 复选框('oreStopConfirm'), '关 → 命中喊停词立刻停')),

        卡('4', '生理周期', '只读 + 可调',
          行('当前周期', h('span', { style: { color: '#667085', fontSize: 12 } }, (cyc && cyc.描述) ? (cyc.描述 + '（' + ((cyc.周期 && cyc.周期.长度) || 28) + ' 天）') : '—')),
          行('周期长度（天）', h('input', {
            key: 'len' + ((cyc && cyc.周期 && cyc.周期.长度) || 28),
            type: 'number', min: 21, max: 35, defaultValue: (cyc && cyc.周期 && cyc.周期.长度) || 28,
            style: { ...UI.输, width: 70 }, onBlur: (e) => 调周期({ 长度: Number(e.target.value) }),
          }), '21–35，默认 28'),
          行('相位快切', h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' } }, 周期按钮), '直接跳到该相位首日'),
          行('重置周期', 小钮('从今天第 1 天算', () => 调周期({ 重置: true }), '主', 'cyc-reset'))),

        卡('5', '情绪与欲望', '可读可推',
          行('当前情绪', h('span', { style: { color: '#667085', fontSize: 12 } }, (md && md.情绪) ? (md.情绪.标签 + '（V ' + Number(md.情绪.V).toFixed(2) + ' / A ' + Number(md.情绪.A).toFixed(2) + '）') : '—')),
          行('效价 V', h('input', {
            key: 'v' + ((md && md.情绪) ? Number(md.情绪.V).toFixed(2) : '0'),
            type: 'number', step: 0.05, min: -1, max: 1, defaultValue: (md && md.情绪) ? Number(md.情绪.V).toFixed(2) : 0,
            style: { ...UI.输, width: 70 }, onBlur: (e) => 调情绪({ V: Number(e.target.value) }),
          }), '−1 难过 ~ +1 开心'),
          行('唤醒 A', h('input', {
            key: 'a' + ((md && md.情绪) ? Number(md.情绪.A).toFixed(2) : '0.30'),
            type: 'number', step: 0.05, min: 0, max: 1, defaultValue: (md && md.情绪) ? Number(md.情绪.A).toFixed(2) : 0.3,
            style: { ...UI.输, width: 70 }, onBlur: (e) => 调情绪({ A: Number(e.target.value) }),
          }), '0 平静 ~ 1 激动'),
          行('情绪事件', h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' } }, 情绪按钮), '一次性施加，不常驻'),
          行('欲望 / 情动 / 底欲', h('span', { style: { color: '#667085', fontSize: 12 } },
            (pnl && pnl.横条) ? ('欲望 ' + (pnl.横条.想爽值 ?? '—') + ' · 情动 ' + (pnl.横条.欲望 ?? '—') + ' · 底欲 ' + (pnl.横条.底欲值 ?? '—')) : '—')),
          行('手动刺激', h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' } }, 刺激按钮), '聊色 / 画面 / 意淫 走火花；点单直给欲望'),
          行('解除欲望锁定', 小钮('解锁', () => 调欲望({ 解锁想爽: true }), '主', 'urge-unlock'), '清掉不应期与三次后的锁')),

        卡('6', '注入与额度', '',
          行('自知播报', 复选框('oreSelfNote'), '她主动说自己的身体状态'),
          行('每日自知额度', 数字框('oreInjectPerDay'), '每天最多几次自知播报'),
          行('矿潮记忆卡', 复选框('oreRemCard'), '冲顶后写入自我认知（1h 冷却）'),
          行('肾虚机制', 复选框('frigidEnabled'), '挖多 → 情动被压制 → 疲软 → 求春药'),
          行('情绪梯度', 复选框('oreGradient'), '欲 70+ 惦记、85+ 发情')),

        卡('7', '多角色槽位', '',
          h('div', { style: { marginBottom: 6 } }, (slots && slots.length ? slots.map(槽位行) : h('div', { style: { color: '#98a2b3', fontSize: 12 } }, '暂无槽位'))),
          新建槽行),

        卡('8', '实时状态', '只读',
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 0 } }, 实时片.length ? 实时片 : h('span', { style: { color: '#98a2b3', fontSize: 12 } }, '加载中…'))),
      ]

      return h('div', { style: { padding: 8, fontFamily: 'inherit' } },
        err ? h('div', { style: { color: '#c0392b', marginBottom: 8 } }, err) : null,
        okmsg ? h('div', { style: { color: '#27ae60', marginBottom: 8 } }, okmsg) : null,
        分区,
        确认 ? h('div', { style: { position: 'fixed', inset: 0, background: '#0008', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 99999 } },
          h('div', { style: { background: '#fff', padding: 16, borderRadius: 8, maxWidth: 360, color: '#333' } },
            h('b', null, '二次确认'),
            h('p', { style: { fontSize: 13 } }, 确认.文案),
            h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
              h('button', { onClick: () => set确认(null) }, '取消'),
              h('button', { onClick: () => 改(确认.k, 确认.v), style: { background: '#c0392b', color: '#fff', border: 0, padding: '4px 10px', borderRadius: 6 } }, '确认开启')))) : null)
    }

    // ⭐ 2026-11-19 修正：宿主 client 契约 = { inject:['slots'], apply(ctx) }，
    //   settings.section 是 list 槽，必须 inject(名, () => register({name,id,order,label}, 组件))。
    //   此前返回裸函数 + 直接 inject 裸对象，宿主 slots 不认 → 设置面板永远不出现（「设置全空」根因）。
    return {
      inject: ['slots'],
      apply(ctx) {
        const slots = (typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || ctx.slots
        if (!slots) {
          console.warn('[whale-ore] 无 slots 服务，设置面板未挂载')
          return () => {}
        }
        slots.inject('settings.section', () => slots.register(
          { name: 'settings.section', id: 'dsh-whale-ore', order: 60, label: '挖矿引擎' },
          () => h(Section),
        ))
        return () => {}
      },
    }
  },
})



