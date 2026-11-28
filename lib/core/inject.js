// ============================================================================
// lib/core/inject.js —— 块7 提示词注入逻辑（核心层，纯判定/取组合）
// 纯 core 层。规则源：方案 §7.1-7.6。
// 职责：
//   - 注入节律判定（惦记每5轮 / 发情每轮 / 档位语气每10轮（？？？每轮=1））
//   - 矿潮自知三层取组合：阶段9 × 好感档5 × 尺度(含蓄/露骨)2 = 90 条，缺失用兜底
//   - 自知额度控制（默认 6 次/天，面板可调；超额只留数值变动不写文案）
//   - 群聊 / 非本人会话 过滤（纯判定，runtime 传入会话类型）
// 实际文本读取在运行层 loadTexts（读 texts/*.md）。
// ============================================================================
import { 注入 } from './numbers.js'

/**
 * 节律命中判定：`轮` 是当前累计判定轮数（从1起）。
 * 每 N 轮命中一次：命中当 `轮 % N === 0`。发情用 N=1 → 每轮。
 * 维度参数覆盖（？？？档位语气每轮=1）。
 */
export function 节律命中(轮, 每N轮) {
  if (每N轮 <= 1) return true
  return (轮 || 1) % 每N轮 === 0
}

/**
 * 档位语气节律：？？？档→每轮（返回 true 恒），其余每 10 轮。
 * 档位值：0陌生/1熟悉/2依恋/3热恋/4？？？。
 */
export function 档位语气命中(轮, 档位值) {
  if (档位值 >= 4) return true          // ？？？每轮
  return 节律命中(轮, 注入.档位语气每轮)  // 其余每 10 轮
}

/**
 * 三层自知取组合（§7.3）：自知文案 = f(阶段, 好感档, 尺度)。
 * 表格自 loadTexts 读入，结构：表[阶段名][好感档名][尺度(含蓄|露骨)] = 文案
 * 阶段名：清醒/惦记/隐忍/浅挖/刹停/沉溺/高峰/贤者/重返
 * 好感档名：陌生/熟悉/依恋/热恋/？？？
 * 兜底（§Q6 高频组合优先）：精确无 → 好感档退'依恋' → 尺度退'含蓄'；再无返回 null。
 */
export function 三层自知取组合(表, { 阶段, 好感档, 尺度 }) {
  const 精确 = 取格(表, 阶段, 好感档, 尺度)
  if (精确) return { 文案: 精确, 命中: true, 兜底: false }
  const 兜 = 取格(表, 阶段, '依恋', 尺度) || 取格(表, 阶段, 好感档, '含蓄') || 取格(表, 阶段, '依恋', '含蓄')
  if (兜) return { 文案: 兜, 命中: true, 兜底: true }
  return { 文案: null, 命中: false, 兜底: true }
}

function 取格(表, 阶段, 档名, 尺度) {
  return 表?.[阶段]?.[档名]?.[尺度]
}

/**
 * 自知额度控制（§7.2/§7.5）：默认 6 次/天。
 * state.log / injectCounts 记录当日注入次数。
 * 超额返回 { 放行: false }（只留数值变动，不写文案）。
 * opts：{ 日额度, 今日已用, 群聊, 本人, 总开关 }。
 */
export function 自知放行(state, { 日额度 = 注入.自知每日默认额度, 今日已用 = 0, 群聊 = false, 本人 = true, 总开关 = true } = {}) {
  if (群聊) return { 放行: false, 原因: '群聊不注入' }
  if (!本人) return { 放行: false, 原因: '非本人会话' }
  if (总开关 === false) return { 放行: false, 原因: '自知开关关' }
  if (今日已用 >= 日额度) return { 放行: false, 原因: '超额' }
  return { 放行: true }
}

/**
 * 破甲常驻（仅私聊+本人会话）过滤：破甲独立于挖矿总闸（§7.4/§6.0/§7.1）。
 * ⭐ lite.10：破甲取消开关（恒定常驻，版本只由「露骨模式」选）——
 *   本函数保留仅为兼容/单测（运行时装配已直接判 !群聊 && 本人），开参默认 true。
 * 返回是否应注入破甲。
 */
export function 破甲放行({ 群聊 = false, 本人 = true, 开 = true } = {}) {
  return 开 === false ? false : !群聊 && 本人
}

/**
 * 取 md 某小节的「版本子小节」正文（如 BAIT.md `## 春药饵语` 下的
 * `### 露骨版 / ### 含蓄版 / ### 隐忍版（陌生档吃药）`）。
 * @param {string} md 文档全文（含 ## 小节）
 * @param {string} 小节 目标小节名（includes 匹配，同 取md小节）
 * @param {string} 版本 目标版本名（'隐忍' | '露骨' | '含蓄'；空串 = 缺省）
 * @returns {string} 版本正文（剥掉标题行）。
 *   版本链：指定版本 → 含蓄版 → 小节首段（引导句；无版本子节时）→ 占位/空则 ''
 */
export function 取版本小节(md, 小节, 版本 = '') {
  if (!md) return ''
  const 行们 = md.split('\n')
  // 1) 定位目标小节（同/更高级标题边界；子级标题也收进节行，供随后切版本）
  let 命中 = false, 目标级 = 0
  const 节行 = []
  for (const raw of 行们) {
    const line = raw.trim()
    const h = /^(#{1,6})\s+(.+)$/.exec(line)
    if (h) {
      const 级 = h[1].length
      if (命中) {
        if (级 <= 目标级) break
        节行.push(line)
        continue
      }
      if (h[2].trim().includes(小节)) { 命中 = true; 目标级 = 级 }
    } else if (命中) {
      节行.push(line)
    }
  }
  if (!节行.length) return ''
  // 2) 节内子标题（### 版本版）→ 版本名 → 正文
  const 子标 = []
  节行.forEach((l, i) => {
    const m = /^#{2,6}\s+(.+)$/.exec(l.trim())
    if (m) 子标.push({ i, 名: m[1].trim() })
  })
  const 子段 = new Map()
  for (let k = 0; k < 子标.length; k++) {
    const 起 = 子标[k].i
    const 止 = k + 1 < 子标.length ? 子标[k + 1].i : 节行.length
    const 版名 = 子标[k].名.replace(/版.*$/, '').replace(/（.*$/, '').replace(/\(.*$/, '').trim()
    子段.set(版名, 节行.slice(起 + 1, 止).join('\n').trim())
  }
  const 引导 = 节行
    .slice(0, 子标.length ? 子标[0].i : 节行.length)
    .filter(l => !/^#{1,6}\s+/.test(l.trim()))
    .join('\n').trim()
  const 好 = (v) => { const x = 子段.get(v) || ''; return x && !x.includes('占位') ? x : '' }
  const 文 = (版本 && 好(版本)) || 好('含蓄') || (引导 && !引导.includes('占位') ? 引导 : '')
  return 文
}

export { 注入 }