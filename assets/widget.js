/* ============================================================================
 * dsh-whale-ore 浮窗（块1）—— 前端脚本
 *
 * 只有两个状态（使用者 2026-11-19 定）：
 *   ① 收起 = 屏幕上只剩小鲸鱼娘贴纸，别的什么都没有
 *   ② 展开 = 贴纸 + 状态面板（面板浮在贴纸上方）
 * 点贴纸 → 开；再点贴纸 → 收回去。拖贴纸 → 换位置（记 localStorage）。
 *
 * 数据只走 GET /dsh-whale-ore/state（§1.3）。
 * 刷新节律：面板开着 1 秒、收起 2 秒。
 * 本文件只做浏览器端渲染与交互，不含任何系统级操作。
 * ========================================================================= */
(() => {
  'use strict'
  // ⭐ 防重（对齐活样板 dsh-whale-widget 第一行）：注入脚本可能被同一页面执行多次
  if (window.__dshWhaleOreWidget) return
  window.__dshWhaleOreWidget = true
  const NS = 'dsh-whale-ore-widget'
  const statePath = '/dsh-whale-ore/state'
  // ⭐ safeLS（v2.1.5）：个别上下文读 window.localStorage 会抛 SecurityError，
  //   绝不能让它崩掉整个浮窗 —— 一律 try/catch + 纯内存兜底（最坏只是不持久化）
  let LS = null
  try { LS = window.localStorage || null } catch {}
  if (!LS) {
    const m = {}
    LS = {
      getItem(k) { return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null },
      setItem(k, v) { m[k] = String(v) },
      removeItem(k) { delete m[k] },
    }
  }

  let root = null
  let 面板开 = false          // ← 唯一状态：false=只有贴纸，true=贴纸+面板
  let 记录开 = false          // 记录区展开态（使用者 QA①：刷新重渲染不得回收，直到手动再点收起）
  let 记录滚动顶 = 0          // 使用者 QA①续：记录滚动位置跨重渲染保持（看更早记录不弹回最新）
  let 春药中 = false
  let key = ''

  // 当前槽位 key：①localStorage（设置面板切槽时写入，key 约定 NS+':key'）②URL ?key= ③默认 ''
  function 取key() {
    try {
      const ls = LS.getItem(NS + ':key')
      if (ls && typeof ls === 'string') { key = ls; return }
    } catch {}
    try {
      const q = new URL(location.href).searchParams.get('key')
      if (q) { key = q; return }
    } catch {}
    key = ''
  }

  // ⭐ 修复（2026-11-26）：拉取间隔不再写死 —— numbers.js 面板.* 是唯一来源，
  //   后端 /state 的 panel.刷新毫秒 带下来；后端没给时才用同值兜底。
  let 展拉ms = 1000, 平拉ms = 2000, 春药展拉ms = 1000, 春药平拉ms = 2000
  function 应用刷新间隔(panel) {
    const m = panel && panel.刷新毫秒
    if (!m || typeof m !== 'object') return
    if (Number.isFinite(m.展开)) 展拉ms = m.展开
    if (Number.isFinite(m.收起)) 平拉ms = m.收起
    if (Number.isFinite(m.春药展开)) 春药展拉ms = m.春药展开
    if (Number.isFinite(m.春药收起)) 春药平拉ms = m.春药收起
  }
  const 阶段色 = {
    清醒: '#3b82f6', 惦记: '#8b5cf6', 隐忍: '#b45309', 浅挖: '#10b981',
    刹停: '#64748b', 沉溺: '#f97316', 高峰: '#ef4444', 贤者: '#14b8a6',
    重返: '#f59e0b',
  }

  function 存位置(x, y) { try { LS.setItem(NS + ':pos', JSON.stringify({ x, y })) } catch {} }
  function 取位置() { try { return JSON.parse(LS.getItem(NS + ':pos') || '{}') } catch { return {} } }
  function 存缩放(s) { try { LS.setItem(NS + ':scale', String(s)) } catch {} }
  // ⭐ BUG 修复（2026-11-24）：本文件唯一一个没包 try/catch 的 localStorage 读取 ——
  //   而作者自己在别处写了「个别上下文读 localStorage 会抛 SecurityError，绝不能让它崩掉整个浮窗」。
  //   这里一抛 → 建根() 挂掉 → 贴纸和面板永不上屏（使用者只看到「浮窗不见了」）。
  function 取缩放() {
    try {
      const v = parseFloat(LS.getItem(NS + ':scale'))
      return (v >= 0.5 && v <= 1.8) ? v : 1
    } catch { return 1 }
  }
  function 存面板开(v) { try { LS.setItem(NS + ':open', v ? '1' : '0') } catch {} }
  function 取面板开() { try { return LS.getItem(NS + ':open') === '1' } catch { return false } }

  // ⭐ BUG 修复（2026-11-24）：HTML 转义 ——
  //   面板内容整块用 innerHTML 拼接，而其中 记录/标题/档名 等含【后端/模型生成的文案】
  //   （如 ore.log 里的台词）。一旦文本里出现 <img src=x onerror=...>，
  //   就会在宿主页面上下文执行脚本（插件注入页 = 宿主页面，权限等同宿主）。
  //   现在所有插入值统一先转义（& < > " '）。
  function 转义(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
  }

  // ⭐ 缩放只作用于贴纸本身（使用者 2026-11-19「反人类了」）：
  //    旧做法是 root 上加 transform:scale()，结果面板跟着一起放大、字都糊了。
  //    现在改成直接改 <img> 的宽高——容器尺寸跟着贴纸走，
  //    面板锚在 bottom:100% 自动贴在贴纸上方，**面板永远是 100% 原始大小**。
  const 贴纸基准 = 96 // scale=1 时的边长(px)
  function 应用缩放(v) {
    const img = root && root.querySelector('#wo-maid')
    const fb = root && root.querySelector('#wo-fallback')
    const 边 = Math.round(贴纸基准 * v)
    if (img) { img.style.width = 边 + 'px'; img.style.height = 边 + 'px' }
    if (fb) { fb.style.width = 边 + 'px'; fb.style.height = 边 + 'px'; fb.style.lineHeight = 边 + 'px'; fb.style.fontSize = Math.round(边 * 0.5) + 'px' }
  }

  // ⭐ 使用者 QA②（正解）：面板「竖直恒钉贴纸顶上方、横向开面板时定格像素」。
  //    · 竖直：保留 bottom:calc(100% + 8px)。100% = root 高度 = 贴纸高度；
  //      root底 −(100%+8) = root顶 −8 —— 贴纸缩放时高度变化与 100% 恰好抵消，
  //      面板底边永远钉在贴纸顶边上方 8px（垂直永不跳，内容变高也只是向上长）。
  //    · 横向：旧 right:0 面板右缘跟着贴纸右缘滑（贴纸一缩放面板就左右窜 = 使用者说的"跳"）。
  //      改成开面板那一刻量一次 right 缘对齐贴纸 right 缘的像素 left（定格），
  //      此后缩放只改贴纸宽高、不碰这个像素 → 面板横向也纹丝不动。
  //    · 拖动贴纸时 root 整体移动 → 面板（absolute 子元素）自动跟随（已有功能保留）；
  //      刷新重渲染只换 innerHTML、不碰面板 style → 不跳。
  let 面板位 = { left: 0 } // 兜底：right 缘先按贴纸宽排
  function 定位面板() {
    const p = root && root.querySelector('#wo-panel')
    if (!p || p.style.display === 'none') { 面板位 = null; return }
    const 贴 = root.querySelector('#wo-maid')
    const 贴a = (贴 && 贴.offsetWidth) ? 贴 : root.querySelector('#wo-fallback')
    const 贴宽 = (贴a && 贴a.offsetWidth) || 贴纸基准
    const 宽 = p.offsetWidth || 220
    // right 缘对齐贴纸 right 缘（保留旧 right:0 外观；贴纸比面板宽时 left 可为负）
    面板位 = { left: 贴宽 - 宽 }
    p.style.position = 'absolute'
    p.style.left = 面板位.left + 'px'
    p.style.right = 'auto'
    p.style.top = 'auto'
    p.style.bottom = 'calc(100% + 8px)'
  }

  // ===================== 建根 =====================
  function 建根() {
    if (root) return root
    root = document.createElement('div')
    root.id = 'whale-ore-widget'
    root.style.cssText =
      'position:fixed;z-index:99999;font-family:sans-serif;' +
      '-webkit-user-select:none;user-select:none;' +
      'cursor:move;touch-action:none;'
    const p = 取位置()
    // ⭐ v2.1.5「浮窗活了但看不见」真凶（像素级铁证）：
    //   旧 LS 位置是窗口全屏时拖到右边的残值（如 x=1814），而 DSH 窗口只有 1296px 宽
    //   → 启动直接当 left 用 = 浮窗被画在窗口外面 500px+（boot=done、state 每秒轮询全正常，
    //   但人眼看不到）。之前只有「拖动松开」才夹视口，启动读旧位置从不夹 → 窗口一变
    //   小就飘出去。修法：启动定位同样夹回视口（留 20px 边距，尽量不盖住右下角聊天输入）。
    let 左 = (p.x != null ? p.x : window.innerWidth - 180)
    let 上 = (p.y != null ? p.y : window.innerHeight - 160)
    左 = Math.max(4, Math.min(左, window.innerWidth - 贴纸基准 - 8))
    上 = Math.max(4, Math.min(上, window.innerHeight - 贴纸基准 - 8))
    if (p.x != null && (左 !== p.x || 上 !== p.y)) { try { 存位置(左, 上) } catch {} }
    root.style.left = 左 + 'px'
    root.style.top = 上 + 'px'
    // ⚠️ 不在 root 上加 transform:scale —— 那会把面板一起放大。
    //    缩放只改贴纸宽高（见 应用缩放），面板始终 100%。

    // 结构极简：一张贴纸 + 一个浮在贴纸上方/左侧的面板。
    // 没有"徽章按钮"、没有"圆形数字徽章"——收起时页面上就只有这张图。
    root.innerHTML = `
      <img id="wo-maid" alt="小鲸鱼娘" draggable="false"
        style="display:block;width:${贴纸基准}px;height:${贴纸基准}px;cursor:pointer;
               -webkit-user-drag:none;user-select:none;">
      <div id="wo-panel" style="display:none;position:absolute;left:0;top:0;
        width:220px;max-height:60vh;overflow-y:auto;box-sizing:border-box;
        background:#fff;border:1px solid #ddd;border-radius:12px;
        box-shadow:0 6px 24px #0002;padding:10px;color:#333;cursor:default;
        font-size:12px;line-height:1.5;"></div>`

    document.body.appendChild(root)
    // 首屏兜底：贴图立刻有 src（不等 /state），面板先画骨架（绝不留空白方块）
    const img = root.querySelector('#wo-maid')
    if (img) img.src = '/dsh-whale-ore/maid.png'
    应用缩放(取缩放())
    骨架('读取中…')
    绑定拖拽()
    绑定贴纸点击()
    return root
  }

  /** 骨架：面板先有内容；数据到了由 渲染() 覆盖；出错就把原因写在这里 */
  function 骨架(msg) {
    const p = root && root.querySelector('#wo-panel')
    if (!p) return
    p.innerHTML =
      '<div style="font-weight:700;font-size:14px;">挖矿引擎</div>' +
      '<div style="color:#999;margin-top:6px;">' + 转义(msg || '读取中…') + '</div>'
  }

  // ===================== 开 / 关 =====================
  function 设置面板(开) {
    面板开 = !!开
    const p = root && root.querySelector('#wo-panel')
    if (p) {
      p.style.display = 面板开 ? 'block' : 'none'
      // ⭐ 使用者 QA②：开面板那一刻把位置定格（相对 root 的像素）——之后缩放/刷新都不动它
      if (面板开) {
        定位面板()
        // ⭐ 使用者 QA①续：面板收起期间恢复被跳过（隐藏节点 scrollTop 无效），
        //    展开的这一刻把记录滚动位置重新放回
        if (记录开) {
          const sc = p.querySelector('[data-role=scroll]')
          if (sc) sc.scrollTop = 记录滚动顶
        }
      }
    }
    存面板开(面板开)
  }

  function 绑定贴纸点击() {
    // ⚠️ 使用者 2026-11-19「点了也不出面板」真因：
    //    拖拽里调了 root.setPointerCapture()，一旦捕获指针，浏览器会把后续 pointer 事件
    //    **连同 click 的目标都重定向到 root**，绑在 img.onclick 上的处理器永远收不到这次点击。
    //    （无头测试的 DOM 桩不模拟这个重定向，所以测出来"全过"——真机才暴露。）
    //    修法：开关面板改由 pointerup「没拖动 = 点一下」判定（见 绑定拖拽 的 松开），
    //    这条路径不受指针捕获影响；这里只留贴纸加载失败的兜底。
    const img = root.querySelector('#wo-maid')
    if (!img) return
    img.onerror = () => {
      img.style.display = 'none'
      if (!root.querySelector('#wo-fallback')) {
        const d = document.createElement('div')
        d.id = 'wo-fallback'
        d.textContent = '🐋'
        d.style.cssText = 'width:96px;height:96px;line-height:96px;text-align:center;' +
          'font-size:48px;background:#e8f2ff;border-radius:16px;cursor:pointer;'
        root.appendChild(d)
      }
    }
  }

  // ===================== 拖拽 =====================
  // pointer 事件 + 3px 阈值：拖动记位置，微动当点击；面板内控件不参与拖拽。
  // ⭐ 缩放只改贴纸宽高、root 上不再有 transform，
  //    所以鼠标位移 = 布局位移，不需要再除以缩放（旧代码那层换算已删除）。
  const 拖动阈值 = 3
  let 标记拖过 = 0
  function 绑定拖拽() {
    let 按下 = null
    // 只有「面板里的交互控件」不参与拖拽与开关；贴纸/兜底块/面板空白处都算拖拽区
    const 非拖区 = 'button, input, textarea, select, a, [data-role="scroll"]'
    const 可拖 = (t) => {
      try { return t && t.closest ? !t.closest(非拖区) : true } catch { return true }
    }
    // 这次按下的是不是「贴纸/兜底块」——只有点它才开关面板（点面板空白处不该关）
    const 是贴纸 = (t) => {
      try { return !!t && (t.id === 'wo-maid' || t.id === 'wo-fallback') } catch { return false }
    }

    root.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      if (!可拖(e.target)) return
      // 用 style 的 left/top（未缩放布局坐标）当基准，避免 getBoundingClientRect
      // 在 transform/合成层下读到旧值导致跳位
      const 基准左 = parseFloat(root.style.left)
      const 基准上 = parseFloat(root.style.top)
      按下 = {
        x: e.clientX, y: e.clientY,
        left: Number.isFinite(基准左) ? 基准左 : 0,
        top: Number.isFinite(基准上) ? 基准上 : 0,
        动了: false, 末左: 0, 末上: 0,
        点贴纸: 是贴纸(e.target),
      }
      try { root.setPointerCapture(e.pointerId) } catch {}
    })

    root.addEventListener('pointermove', (e) => {
      if (!按下) return
      const dx = e.clientX - 按下.x
      const dy = e.clientY - 按下.y
      if (!按下.动了 && Math.abs(dx) < 拖动阈值 && Math.abs(dy) < 拖动阈值) return
      按下.动了 = true
      const 左 = 按下.left + dx
      const 上 = 按下.top + dy
      按下.末左 = 左
      按下.末上 = 上
      root.style.left = 左 + 'px'
      root.style.top = 上 + 'px'
      root.style.right = 'auto'
      root.style.bottom = 'auto'
      e.preventDefault()
    })

    const 松开 = (e) => {
      if (!按下) return
      const 真的拖了 = 按下.动了
      const 点贴纸 = 按下.点贴纸
      const 末左 = 按下.末左
      const 末上 = 按下.末上
      按下 = null
      try { root.releasePointerCapture(e.pointerId) } catch {}
      if (真的拖了) {
        // 夹在视口内，别拖丢
        const 左 = Math.max(0, Math.min(末左, window.innerWidth - 40))
        const 上 = Math.max(0, Math.min(末上, window.innerHeight - 40))
        root.style.left = 左 + 'px'
        root.style.top = 上 + 'px'
        存位置(Math.round(左), Math.round(上))
        标记拖过 = Date.now()
        return
      }
      // ⭐ 没拖动 = 点了一下。只有点「贴纸」才开关面板。
      //    必须在这里判、不能依赖 img.onclick：setPointerCapture 会把 click 的目标
      //    重定向到 root，绑在 img 上的 onclick 在真机上永远收不到（"点了没反应"根因）。
      if (点贴纸) 设置面板(!面板开)
    }
    root.addEventListener('pointerup', 松开)
    root.addEventListener('pointercancel', 松开)
    // 注：不需要额外的 click 兜底。面板内按钮/滑杆在 pointerdown 就被 非拖区 拦下
    // （不设 按下），所以冒泡到这里的 pointerup 会因 按下===null 直接返回，不会误关面板。
  }

  // 贴纸 src 随好感档切换（后端 panel.图标URL 带 tier，缺图后端自动回退）
  function 贴图标(d) {
    const img = root.querySelector('#wo-maid')
    if (!img || img.style.display === 'none') return
    const url = d && d.图标URL
    if (url && img.getAttribute('src') !== url) img.src = url
  }

  // 横条（2.2.0-lite.6）：色点 + 名称在左、数值在右、胶囊轨道 + 渐变填充
  function bar(label, pct, color, extra) {
    const v = Math.max(0, Math.min(100, Number(pct) || 0))
    const 值 = (extra === null || extra === undefined) ? '' : String(extra)
    return '<div style="margin:7px 0;">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;line-height:1.2;">' +
        '<span style="display:flex;align-items:center;gap:5px;color:#334155;white-space:nowrap;flex:none;">' +
          '<i style="width:6px;height:6px;border-radius:50%;background:' + color + ';display:inline-block;flex:none;"></i>' +
          label +
        '</span>' +
        '<span style="color:#64748b;font-variant-numeric:tabular-nums;">' + 转义(值) + '</span>' +
      '</div>' +
      '<div style="height:9px;background:#eef2f7;border-radius:999px;overflow:hidden;margin-top:3px;">' +
        '<div style="width:' + v + '%;height:100%;border-radius:999px;background:linear-gradient(90deg,' + color + 'b3,' + color + ');transition:width .25s ease;"></div>' +
      '</div></div>'
  }

  // ⭐ lite.11 挖矿分段条：一格一格亮起；冻结=冰块色，潮流色随档变化
  function 分段条(label, 条) {
    if (!条 || !条.在挖) return ''
    const 格数 = Math.max(1, Number(条.格数) || 1)
    const 格 = Math.max(0, Math.min(格数, Number(条.格) || 1))
    const 冻结 = !!条.冻结
    const 主色 = 冻结 ? '#60a5fa' : (条.stage === 'sink' ? '#a855f7' : (条.stage === 'climax' ? '#ec4899' : '#10b981'))
    let 块 = ''
    for (let i = 1; i <= 格数; i++) {
      const 亮 = i <= 格
      块 += '<i style="flex:1;height:100%;border-radius:3px;background:' + (亮 ? 主色 : '#e5e7eb') + ';opacity:' + (亮 ? (0.55 + 0.45 * i / 格数) : 1) + ';transition:background .2s;"></i>'
    }
    return '<div style="margin:7px 0;">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;">' +
        '<span style="display:flex;align-items:center;gap:5px;color:#334155;white-space:nowrap;">' +
          '<i style="width:6px;height:6px;border-radius:50%;background:' + 主色 + ';display:inline-block;"></i>' + label +
          (冻结 ? '<span style="color:#60a5fa;font-size:10px;">冻结</span>' : '') +
        '</span>' +
        '<span style="color:#64748b;font-variant-numeric:tabular-nums;">' + 格 + '/' + 格数 + '</span>' +
      '</div>' +
      '<div style="display:flex;gap:3px;height:11px;margin-top:3px;">' + 块 + '</div></div>'
  }

  // ===================== 渲染 =====================
  // ⚠️ 面板内容始终渲染（哪怕收起），这样点开是瞬间的，不用等一次请求。
  function 渲染(d) {
    if (!d) return
    try {
      贴图标(d)
      const p = root.querySelector('#wo-panel')
      if (!p) return
      // ⭐ 使用者 QA①续：只在面板可见时同步滚动顶 —— display:none 祖先下 scrollTop 恒为 0，
      //    拿它覆盖会把已存的滚动位置清零（收起期间渲染仍在跑，必须跳过）
      const 旧滚 = p.querySelector('[data-role=scroll]')
      if (旧滚 && 面板开 && 记录开) 记录滚动顶 = 旧滚.scrollTop
      const 条 = d.横条 || {}
      const 闸关 = d.总闸开 === false
      const 伤 = 条.伤积 || 0
      const 伤色 = 伤 > 40 ? '#dc2626' : '#b45309'
      const 体色 = 条.体力负 ? '#ef4444' : '#3b82f6'
      // ⭐ 扫描修复：阴痿横条（块5b）。0~100，颜色按档：正常蓝 / 压制橙 / 疲软红。
      const 痿 = 条.阴痿 || 0
      const 痿色 = 痿 >= 60 ? '#dc2626' : (痿 >= 30 ? '#f59e0b' : '#0d9488')
      const 缩放 = 取缩放()
      p.innerHTML =
        '<div style="font-weight:700;font-size:14px;">' +
          转义(d.标题 || '挖矿') + ' · ' + 转义(d.档名 || '陌生') + '</div>' +
        '<div style="font-size:20px;font-weight:800;color:' + (阶段色[d.阶段] || '#333') + ';">' +
          转义(d.大数字 || '待命') + '</div>' +
        '<div style="font-size:11px;color:#999;margin:2px 0 4px;">情动＝当下身体反应 · 欲望＝主动想挖 · 底欲＝慢基线</div>' +
        bar('欲望', 条.想爽 || 0, '#f59e0b', 条.想爽值 ?? '') +
        bar('情动', 条.欲望 || 0, '#ef4444', d.欲望 || 0) +
        bar('底欲', 条.底欲 || 0, '#8b5cf6', 条.底欲值 ?? '') +
        bar('快感', 条.爽感 || 0, '#ec4899', 条.爽感值 ?? '') +
        分段条('挖矿', d.挖矿条) +
        bar('体力', 条.体力 || 0, 体色, 条.体力值 || 0) +
        bar('伤积', 伤, 伤色, 条.伤积值 ?? '') +
        bar('肾虚', 痿, 痿色, 条.阴痿值 ?? '') +
        '<div style="display:flex;gap:6px;margin:6px 0;">' +
          '<button data-act="heal" ' + (闸关 ? 'disabled ' : '') + 'style="flex:1;background:' + (闸关 ? '#b9c6d4' : '#4a90d9') + ';color:#fff;border:0;border-radius:8px;padding:6px;cursor:' + (闸关 ? 'not-allowed' : 'pointer') + ';">💊 药丸</button>' +
          '<button data-act="aphro" ' + (闸关 ? 'disabled ' : '') + 'style="flex:1;background:' + (闸关 ? '#d9b3c4' : '#e84393') + ';color:#fff;border:0;border-radius:8px;padding:6px;cursor:' + (闸关 ? 'not-allowed' : 'pointer') + ';">🌹 媚药</button>' +
        '</div>' +
        (闸关 ? '<div style="color:#999;margin:2px 0 4px;">总闸关着（暂停中）：药丸/媚药不生效，开闸后接着上次进度。</div>' : '') +
        (d.春药倒计时 != null ? '<div style="color:#e84393;margin:4px 0;">🌹 春药剩余 ' + 转义(d.春药倒计时) + 's</div>' : '') +
        '<div style="margin:4px 0;">挖矿总闸 <input type="checkbox" data-act="总闸" ' + (d.总闸开 ? 'checked' : '') + '></div>' +
        '<button data-act="记录" style="width:100%;background:#f5f5f5;border:1px solid #ddd;border-radius:8px;padding:4px;cursor:pointer;">' +
          转义(d.记录按钮 || '记录') + '</button>' +
        // ⭐ 使用者 QA①：记录展开态提成模块级 记录开，重渲染按它写 display → 刷新不再把它收回
        '<div data-role="scroll" style="display:' + (记录开 ? 'block' : 'none') + ';max-height:120px;overflow-y:auto;color:#555;margin-top:4px;">' +
          ((d.记录 || []).map((x) => '<div>· ' + 转义(x) + '</div>').join('') || '<div style="color:#bbb">暂无记录</div>') +
        '</div>' +
        '<div style="margin-top:6px;color:#888;">大小 ' +
          '<input type="range" data-act="scale" min="0.5" max="1.8" step="0.1" value="' + 缩放 + '" style="vertical-align:middle;width:90px;">' +
          ' <span data-role="scale-num">' + Math.round(缩放 * 100) + '%</span>' +
        '</div>' +
        '<div data-role="status" style="margin-top:6px;font-size:12px;color:#888;min-height:14px;">' +
          (状态条.textContent || '') + '</div>'

      // ⭐ 使用者 QA①续：新滚动节点放回上次位置，并持续记录滚动顶（节点每次重建，监听随旧节点释放）
      if (记录开 && 面板开) {
        const sc = p.querySelector('[data-role=scroll]')
        if (sc) {
          sc.scrollTop = 记录滚动顶
          try { sc.addEventListener('scroll', () => { 记录滚动顶 = sc.scrollTop }, { passive: true }) } catch {}
        }
      }

      const 记 = p.querySelector('[data-act=记录]')
      if (记) 记.onclick = () => {
        记录开 = !记录开
        const sc = p.querySelector('[data-role=scroll]')
        if (sc) {
          sc.style.display = 记录开 ? 'block' : 'none'
          if (记录开) sc.scrollTop = 记录滚动顶
        }
      }
      const 滑 = p.querySelector('[data-act=scale]')
      if (滑) {
        // ⭐ 使用者 QA②：面板位置已在开面板时定格（定位面板），贴纸缩放改的是贴纸自身宽高，
        //    root 顶/左缘不动、面板像素不走 → 缩放期间面板纹丝不动，无需再临时锁 fixed。
        滑.oninput = (e) => {
          const v = parseFloat(e.target.value)
          存缩放(v)
          // ⭐ 只缩放贴纸，不碰 root 的 transform —— 面板必须保持 100%
          应用缩放(v)
          const num = p.querySelector('[data-role=scale-num]')
          if (num) num.textContent = Math.round(v * 100) + '%'
        }
      }
      const 药 = p.querySelector('[data-act=heal]')
      if (药) 药.onclick = () => 动作('heal')
      const 春 = p.querySelector('[data-act=aphro]')
      if (春) 春.onclick = () => 动作('aphrodisiac')
      const 总闸 = p.querySelector('[data-act=总闸]')
      if (总闸) 总闸.onchange = (e) => {
        fetch('/dsh-whale-ore/config', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ config: { oreEnabled: !!e.target.checked } }),
        }).catch(() => {})
      }
    } catch (e) {
      // 渲染失败绝不静默：把错因写在面板上，使用者一眼能看到
      骨架('渲染出错：' + String((e && e.message) || e))
    }
  }

  // ===================== 动作 =====================
  // ⭐ 2026-11-20 修"吃药/媚药点了没反应"：原来 .catch(()=>{}) 静默吞错，
  //   任何失败（401/网络/后端崩）面板都不吭声，使用者以为没效果。
  //   现在把结果/错误写到面板内嵌状态条（渲染时保留），一眼可见。
  const 状态条 = document.createElement('div')
  状态条.setAttribute('data-role', 'status')
  状态条.style.cssText = 'margin-top:6px;font-size:12px;color:#888;min-height:14px;'
  function 状态(msg, color) {
    try {
      状态条.textContent = msg || ''
      状态条.style.color = color || '#888'
      // 面板每次 innerHTML 会重建 DOM——若已存在则同步内容，否则由渲染段内嵌
      const p = root.querySelector('#wo-panel')
      const cur = p && p.querySelector('[data-role=status]')
      if (cur) { cur.textContent = msg || ''; cur.style.color = color || '#888' }
    } catch (e) {}
  }
  // ⭐ BUG 修复（2026-11-24）：临时提示计时器不清理 ——
  //   旧代码每次调用都新建 setTimeout 且从不 clearTimeout：连点几次药丸会叠加多个计时器，
  //   先触发的那个把后一条提示清掉（使用者看到提示一闪就没）。
  //   现在用模块级 timer id：新的临时状态先清掉上一个，保证"最后一条说了算"。
  let 状态计时器 = null
  function 临时状态(msg, color, ms) {
    状态(msg, color)
    if (状态计时器) { try { clearTimeout(状态计时器) } catch {} 状态计时器 = null }
    if (ms) {
      状态计时器 = setTimeout(() => {
        状态计时器 = null
        if (状态条.textContent === msg) 状态('')
      }, ms)
    }
  }
  function 动作(path) {
    const btn = root.querySelector('#wo-panel [data-act=' + (path === 'heal' ? 'heal' : 'aphro') + ']')
    const 原 = btn ? btn.textContent : ''
    if (btn && btn.disabled) { 临时状态('总闸关着（暂停中），先开闸再喂', '#888', 4000); return }
    if (btn) btn.textContent = (path === 'heal' ? '💊 吃药中…' : '🌹 喂药中…')
    状态('处理中…', '#888')
    fetch('/dsh-whale-ore/' + path + '?key=' + encodeURIComponent(key), { method: 'POST' })
      .then(async (r) => {
        let j = null
        try { j = await r.json() } catch (e) {}
        if (btn) btn.textContent = 原
        if (!r.ok) { 临时状态('失败 HTTP ' + r.status + '：' + ((j && j.error) || '未知'), '#c0392b', 5000); return }
        if (!j || j.ok === false) { 临时状态('后端返回异常：' + ((j && j.error) || '未知'), '#c0392b', 5000); return }
        // 成功反馈：优先用后端给的档/回体/冷却信息
        if (j.冷却中) { 临时状态('⏳ 药还在冷却：剩 ' + j.剩余分钟 + ' 分钟', '#888', 5000); 拉(); return }
        if (j.回体 != null) 临时状态('✅ ' + (path === 'heal' ? '吃药' : '媚药') + '成功：回体+' + j.回体 + '，减伤-' + (j.减伤 || 0) + (j.档 ? '（' + j.档 + '）' : ''), '#27ae60', 6000)
        else 临时状态('✅ ' + (path === 'heal' ? '吃药' : '媚药') + '成功' + ((j.欲望 != null) ? '：欲望 ' + j.欲望 : ''), '#27ae60', 6000)
        拉()
      })
      .catch((e) => {
        if (btn) btn.textContent = 原
        状态('⚠️ 请求失败：' + String((e && e.message) || e) + '（检查插件是否已重载）', '#c0392b')
        拉()
      })
  }

  // ===================== 拉数据 =====================
  // ⭐ BUG 修复（2026-11-24）：轮询无并发去重 + 无请求序号 ——
  //   旧代码 刷新() 直接 拉() 且不 await、不判断"上一次是否还没回来"：
  //   · 后端 /state 慢于拉取间隔时，pending fetch 无限堆积；
  //   · 多个响应乱序到达 → 旧数据覆盖新数据 → 面板上的数字会「倒退」；
  //   · 动作()（吃药/喂药后）还会额外拉一次，更容易撞上。
  //   现在：同一时刻只允许一个请求在飞（拉中标志）+ 请求序号，迟到的旧响应直接丢弃。
  let 拉中 = false
  let 请求序号 = 0
  async function 拉() {
    if (拉中) return
    拉中 = true
    const 我的序号 = ++请求序号
    try {
      取key()
      const r = await fetch(statePath + '?key=' + encodeURIComponent(key), {
        headers: { 'cache-control': 'no-cache' },
      })
      if (!r.ok) { 骨架('接口 ' + r.status + '，未取到数据'); return }
      const j = await r.json()
      if (!j || j.ok === false) { 骨架('后端返回异常：' + ((j && j.error) || '未知')); return }
      // ⭐ 迟到的旧响应：直接丢弃，别让旧数据覆盖新数据
      if (我的序号 < 请求序号) return
      if (j.ore) 春药中 = !!j.ore.aphrodisiacAt
      // 后端 /state 已用 core/widget.组装面板() 组好完整 panel，优先用它
      const panel = j.panel || j
      if (!panel) { 骨架('面板数据为空'); return }
      应用刷新间隔(panel)
      渲染(panel)
    } catch (e) {
      骨架('连接失败：' + String((e && e.message) || e))
    } finally {
      拉中 = false
    }
  }

  // ⭐ 自检补漏：浮窗开着 = 使用者在场（判定落跑/怨气靠这个锚点）。
  //   原来只上了后端 /ping 接口，前端从没调过 → 使用者开着浮窗不说话，她照样判"跑了"。
  let 心跳路径 = ''
  try { 心跳路径 = String(statePath).replace(/\/state(\?.*)?$/, '/ping') } catch {}
  function 心跳() {
    try {
      if (!心跳路径 || !key) return
      if (typeof document !== 'undefined' && document.hidden) return
      fetch(心跳路径 + '?key=' + encodeURIComponent(key) + '&kind=ping', { headers: { 'cache-control': 'no-cache' } }).catch(function () {})
    } catch {}
  }
  if (心跳路径) { 心跳(); setInterval(心跳, 15000) }

  function 刷新() {
    拉()
    const 节 = 面板开 ? 展拉ms : 平拉ms
    // ⭐ 春药期间单独节奏（数值表 面板.春药收起/春药展开），四个值全部来自后端
    setTimeout(刷新, 春药中 ? (面板开 ? 春药展拉ms : 春药平拉ms) : 节)
  }

  // ===================== 启动 =====================
  // ⭐ v2.1.5「浮窗还是不出来」真凶（铁证链）：
  //   注入行在页面 head 解析期执行 → widget.js 本地秒加载，但桌面壳大 bundle 同步解析
  //   阻塞 → widget.js 执行时 <body> 还没解析出来 = null → 旧代码立即 建根() →
  //   document.body.appendChild(root) → TypeError 当场崩 → LS 键 0 写入、state 0 轮询
  //   （而金样 dshw 此刻活着，其 dshw-last-seq 在涨）。
  //   修复：对齐金样 dshw 开头 —— 绝不提前碰 body，无限等 DOM 就绪（MutationObserver
  //   优先 + 低频轮询兜底），找到即启动；启动只一次（防重）。
  //   并加 boot 上报键（NS+':boot'），重启后 leveldb 直读「脚本执行到哪一步」：
  //   'page-start'（IIFE 跑起来）→ 'init'（body 就绪，开始建根）→ 'done'（建根+刷新启动）。
  //   只读 localStorage 也会在 leveldb 留下痕迹 → 下一轮直接定罪。
  const BOOT_KEY = NS + ':boot'
  function 上报(item) {
    try {
      LS.setItem(BOOT_KEY, item)
      // 顺手把读也做了：一些浏览器 leveldb 写入有延迟/合并，读一下确保 op 落地可见
      LS.getItem(BOOT_KEY)
    } catch {}
  }
  try { 上报('page-start') } catch {}

  function 启动() {
    if (window.__dshWhaleOreStarted) return
    window.__dshWhaleOreStarted = true
    try {
      建根()
      设置面板(取面板开())   // 记住上次开/关；默认收起 = 只有贴纸
      刷新()
      上报('done')
    } catch (e) {
      上报('fail:' + String((e && e.name) || e))
    }
  }

  // body 就绪判定：document.body 存在即视为可建根。注入脚本可能在 head 解析期执行
  //（桌面壳大 bundle 阻塞），此时 body 为 null —— 绝不能立刻 appendChild（历史真机坑：
  // 浮窗脚本当场 TypeError，贴纸永不出现）。无限等待：MutationObserver 优先，轮询兜底。
  function body就绪() {
    try { return !!document.body } catch { return false }
  }
  let 启动过 = false
  function 尝试启动() {
    if (启动过) return
    if (!body就绪()) return
    启动过 = true
    启动()
  }

  // MutationObserver 优先：DOM 一变就查，最贴近就绪瞬间
  let ob = null
  try {
    if (typeof MutationObserver === 'function') {
      ob = new MutationObserver(() => {
        尝试启动()
        if (启动过 && ob) { try { ob.disconnect() } catch {} }
      })
      ob.observe(document.documentElement || document.body, { childList: true, subtree: true })
    }
  } catch {}

  // 轮询兜底：观察者不可用 / DOM 无变化时低频轮询（不设上限，找到即停——金样 v739 教训）
  try {
    const 轮询 = setInterval(() => {
      尝试启动()
      if (启动过) { clearInterval(轮询); try { if (ob) ob.disconnect() } catch {} }
    }, 200)
    // 别让定时器绑死页面
    if (typeof 轮询 === 'object' && 轮询 && typeof 轮询.unref === 'function') { try { 轮询.unref() } catch {} }
  } catch {}

  // 首查（body 已就绪则立即启动，不经观察者延迟）
  尝试启动()
})()

