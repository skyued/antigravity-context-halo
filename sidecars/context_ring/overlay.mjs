/**
 * overlay.mjs — Antigravity 桌面端上下文占比圆环 + 独立双层水球额度入口
 *
 * 交互与视觉架构（v1.8.0）：
 *   1. 输入框旁并排两个职责完全独立的极简入口（挂载在同一 Shadow DOM 宿主中，零原生 title 浮层）：
 *      - 与原生工具栏统一 28px 按钮高度、16px 视觉外径与 12.5px 字体，默认采用克制中性色，达到警示/告急阈值时切为橙/红色；
 *      - 左侧「上下文圆环（◯ 4%）」：纯上下文窗口，悬停查看 6 大类 Token 构成，点击可固定/收起详情卡；
 *      - 右侧「双层水球额度图标（16px 视觉外径，不带数字）」：外圈圆环 = 7 天周额度，间隙 + 内圆液体波浪 = 5 小时额度，
 *        自动跟随当前选中模型组（Gemini / Claude & GPT），满额仍保留优雅顶部液面，悬停或刷新时前后双波浪错速流动；
 *   2. 统一精简纯额度小浮层：
 *      - 顶栏左侧显示刷新时间与同排弱化提示（如「3 分钟前刷新 · 点击固定刷新」，固定态悬停刷新按钮时淡入），右侧配刷新与关闭图标；
 *      - 次行分段 Tab 切换「Gemini / Claude & GPT」（默认跟随当前模型）；
 *      - 主体展示 5 小时 / 7 天限额与对应重置时间；
 *   3. 全程零 innerHTML（纯 DOM API + SVG NS），零私有后端 RPC，额度数据采集自官方 Settings → Models。
 */

/** 注入脚本版本号（用于 Sidecar 检测是否需要热更新注入脚本） */
export const OVERLAY_SCRIPT_VERSION = '1.15.0';

/**
 * 构建自包含的页面注入 IIFE 脚本字符串
 * @returns {string}
 */
export function buildOverlayBootstrapScript() {
  const versionLiteral = JSON.stringify(OVERLAY_SCRIPT_VERSION);
  return `(() => {
  const VERSION = ${versionLiteral};
  const HOST_ID = 'agy-ctx-ring-host';
  const POPOVER_ID = 'agy-ctx-ring-popover-host';
  const QUOTA_POPOVER_ID = 'agy-ctx-ring-quota-popover-host';
  const QUOTA_STORAGE_KEY = 'agy_ctx_ring_quota_v1';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  const IS_MAC = /mac/i.test(navigator.platform || navigator.userAgent || '');

  // 若旧版本已挂载，先干净卸载再挂载新版本
  if (typeof window.__AGY_CTX_RING_UNMOUNT__ === 'function') {
    try { window.__AGY_CTX_RING_UNMOUNT__(); } catch (_) {}
  }

  let latestData = null;
  let hostEl = null;
  let popHostEl = null;
  let quotaPopHostEl = null;
  let ringShadow = null;
  let popShadow = null;
  let quotaPopShadow = null;
  let popoverEl = null;
  let quotaPopEl = null;
  let observer = null;
  let ensureTimer = null;
  let modelCheckTimer = null;
  let hideCtxTimer = null;
  let hideQuotaTimer = null;
  let isHoveringCtx = false;
  let isCtxPinned = false;
  let isHoveringQuota = false;
  let isQuotaPinned = false;
  let isSyncingQuota = false;
  let suppressOutsideCloseUntil = 0;
  let stealthStyleEl = null;
  let stealthObserver = null;
  let stealthSafetyTimer = null;
  let stealthNodes = new Set();
  let stealthRoots = new Set();
  let preexistingNodes = new Set();
  let quotaSyncNote = '';
  let lastUiModel = null;
  let lastSeenUsedTokens = null;
  let lastAutoQuotaSyncAt = 0;
  let autoQuotaSyncTimer = null;
  let selectedQuotaGroup = 'auto'; // 'auto' | 'gemini' | 'claudeGpt'
  let shortcutEnabled = true;
  let shortcutSpec = 'Mod+Shift+U';
  let cachedQuota = loadStoredQuota();

  // 各组件动态 DOM 引用
  const refs = {};

  /** 前端本地模型窗口映射表（与后端 analyzer.mjs 保持一致，实现切模型零等待重算） */
  const UI_MODEL_RULES = [
    { match: /gemini[\\s_-]*4[\\s._-]*neon/i, limit: 512000, label: 'Gemini 4 Neon' },
    { match: /gemini[\\s_-]*4[\\s._-]*carbon/i, limit: 512000, label: 'Gemini 4 Carbon' },
    { match: /gemini[\\s_-]*4[\\s._-]*argon/i, limit: 512000, label: 'Gemini 4 Argon' },
    { match: /gemini[\\s_-]*4[\\s._-]*hydrogen/i, limit: 512000, label: 'Gemini 4 Hydrogen' },
    { match: /gemini[\\s_-]*4/i, limit: 512000, label: 'Gemini 4' },
    { match: /gemini[\\s_-]*3(?:\\.\\d+)?[\\s_-]*pro/i, limit: 1000000, label: 'Gemini 3 Pro' },
    { match: /gemini[\\s_-]*3(?:\\.\\d+)?[\\s_-]*flash/i, limit: 1000000, label: 'Gemini 3 Flash' },
    { match: /gemini[\\s_-]*3/i, limit: 1000000, label: 'Gemini 3' },
    { match: /gemini[\\s_-]*2\\.5/i, limit: 1000000, label: 'Gemini 2.5' },
    { match: /claude.*1m\\b/i, limit: 1000000, label: null },
    { match: /claude[\\s_-]*opus/i, limit: 200000, label: 'Claude Opus' },
    { match: /claude[\\s_-]*sonnet/i, limit: 200000, label: 'Claude Sonnet' },
    { match: /claude[\\s_-]*haiku/i, limit: 200000, label: 'Claude Haiku' },
    { match: /claude/i, limit: 200000, label: 'Claude' },
    { match: /gpt[\\s_-]*5/i, limit: 400000, label: 'GPT-5' },
    { match: /gpt[\\s_-]*4\\.1/i, limit: 1000000, label: 'GPT-4.1' },
    { match: /gpt[\\s_-]*oss/i, limit: 128000, label: 'GPT-OSS' },
    { match: /gpt[\\s_-]*/i, limit: 128000, label: 'GPT' },
    { match: /deepseek/i, limit: 128000, label: 'DeepSeek' },
  ];

  const MODEL_TEXT_RE = /\\b(gemini|claude|gpt|deepseek|opus|sonnet|haiku|neon|carbon|argon|hydrogen|o[134])\\b/i;

  /** 读取本地持久化缓存的设置页额度 */
  function loadStoredQuota() {
    try {
      const raw = localStorage.getItem(QUOTA_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.capturedAt) {
        return parsed;
      }
    } catch (_) {}
    return null;
  }

  /** 保存设置页额度到本地 localStorage */
  function saveStoredQuota(q) {
    if (!q || !q.capturedAt) return;
    try {
      localStorage.setItem(QUOTA_STORAGE_KEY, JSON.stringify(q));
    } catch (_) {}
  }

  /** 合并本地与 Sidecar 同步来的额度缓存，保留更新时间最新的一份 */
  function mergeQuota(incoming) {
    if (!incoming || typeof incoming !== 'object' || !incoming.capturedAt) return;
    if (!cachedQuota || Number(incoming.capturedAt) > Number(cachedQuota.capturedAt || 0)) {
      cachedQuota = incoming;
      saveStoredQuota(cachedQuota);
    }
  }

  /** 清洗界面模型按钮展示文本（去除 Orchestrator 前缀及推理强度后缀） */
  function formatUiModelLabel(raw) {
    let cleaned = String(raw || '').replace(/\\s+/g, ' ').trim();
    cleaned = cleaned.replace(/^orchestrator\\s+(?=.+)/i, '');
    cleaned = cleaned
      .replace(/\\s*\\((?:high|medium|low|minimal|thinking|fast|auto|default)\\)\\s*$/i, '')
      .replace(/\\s+(?:high|medium|low|minimal|thinking)\\s*$/i, '')
      .trim();
    return cleaned;
  }

  /** 根据界面模型文本解析展示名与上下文窗口上限 */
  function resolveUiModelMeta(raw) {
    const text = String(raw || '').trim();
    if (!text) return null;
    const cleaned = formatUiModelLabel(text);
    for (const rule of UI_MODEL_RULES) {
      if (rule.match.test(text)) {
        return { label: cleaned || rule.label || text, limit: rule.limit };
      }
    }
    return { label: cleaned || text, limit: 512000 };
  }

  /** 基于前端实时探测到的模型名称，立即重算快照的窗口上限、剩余量与占比 */
  function applyLocalModelOverride(data, uiModel) {
    if (!data) return data;
    const meta = resolveUiModelMeta(uiModel);
    if (!meta) return data;
    const used = Number(data.usedTokens || 0);
    const limit = meta.limit;
    const freeTokens = Math.max(0, limit - used);
    const percent = limit > 0 ? Math.min(100, Number(((used / limit) * 100).toFixed(1))) : 0;
    const categories = Array.isArray(data.categories)
      ? data.categories.map((c) => ({
          ...c,
          percentOfWindow: limit > 0 ? Number(((Number(c.tokens || 0) / limit) * 100).toFixed(1)) : 0,
        }))
      : [];
    return {
      ...data,
      modelLabel: meta.label,
      windowLimit: limit,
      freeTokens,
      percent,
      categories,
    };
  }

  /** 格式化 Token 数值（如 129748 -> 129.7k，512000 -> 512k） */
  function fmtTokens(n) {
    const num = Number(n || 0);
    if (num >= 1000000) return (num / 1000000).toFixed(2).replace(/\\.00$/, '') + 'M';
    if (num >= 100000) return Math.round(num / 1000) + 'k';
    if (num >= 1000) return (num / 1000).toFixed(1).replace(/\\.0$/, '') + 'k';
    return String(Math.round(num));
  }

  /** 格式化快捷键显示文本 */
  function fmtShortcutDisplay(spec) {
    const parts = String(spec || 'Mod+Shift+U').split('+').map((p) => p.trim()).filter(Boolean);
    if (IS_MAC) {
      return parts.map((p) => {
        const low = p.toLowerCase();
        if (low === 'mod' || low === 'meta' || low === 'cmd') return '⌘';
        if (low === 'shift') return '⇧';
        if (low === 'alt' || low === 'option') return '⌥';
        if (low === 'ctrl' || low === 'control') return '⌃';
        return p.toUpperCase();
      }).join('');
    }
    return parts.map((p) => (p.toLowerCase() === 'mod' ? 'Ctrl' : p)).join('+');
  }

  /** 判断键盘事件是否匹配当前配置的快捷键 */
  function matchesShortcut(e, spec) {
    if (!shortcutEnabled || !spec) return false;
    const parts = String(spec).split('+').map((p) => p.trim().toLowerCase()).filter(Boolean);
    if (parts.length < 2) return false;
    const keyPart = parts[parts.length - 1];
    const mods = new Set(parts.slice(0, -1));

    const wantMeta = mods.has('meta') || mods.has('cmd') || (mods.has('mod') && IS_MAC);
    const wantCtrl = mods.has('ctrl') || mods.has('control') || (mods.has('mod') && !IS_MAC);
    const wantShift = mods.has('shift');
    const wantAlt = mods.has('alt') || mods.has('option');

    if (Boolean(e.metaKey) !== wantMeta) return false;
    if (Boolean(e.ctrlKey) !== wantCtrl) return false;
    if (Boolean(e.shiftKey) !== wantShift) return false;
    if (Boolean(e.altKey) !== wantAlt) return false;

    const evKey = String(e.key || '').toLowerCase();
    const evCode = String(e.code || '').toLowerCase();
    return evKey === keyPart || evCode === 'key' + keyPart;
  }

  /** 根据上下文占用比返回语义色（默认柔和中性色，达警示/告急阈值时切橙/红） */
  function getRingColor(percent) {
    if (percent >= 80) return '#ef4444';
    if (percent >= 60) return '#f59e0b';
    return 'var(--accent-neutral, #8a8f99)';
  }

  /** 根据剩余额度百分比返回统一语义色（默认柔和中性色，低额度时切橙/红） */
  function getQuotaColor(remaining) {
    if (remaining <= 10) return '#ef4444';
    if (remaining <= 25) return '#f59e0b';
    return 'var(--accent-neutral, #8a8f99)';
  }

  /** 根据剩余额度返回内圆液体浅色次波浪填充色 */
  function getQuotaWaveBackColor(remaining) {
    if (remaining <= 10) return 'rgba(239, 68, 68, 0.34)';
    if (remaining <= 25) return 'rgba(245, 158, 11, 0.34)';
    return 'var(--accent-neutral-soft, rgba(138, 143, 153, 0.24))';
  }

  /** 根据剩余额度返回 hover 层叠流体渐变配色（与圆环颜色体系一致） */
  function getQuotaGradientPalette(remaining) {
    if (remaining <= 10) {
      return {
        c1: '#fb7185', c2: '#ef4444', c3: '#dc2626',
        ribbon: '#fecdd3',
      };
    }
    if (remaining <= 25) {
      return {
        c1: '#fcd34d', c2: '#f59e0b', c3: '#ea580c',
        ribbon: '#fef08a',
      };
    }
    return {
      c1: '#60a5fa', c2: '#6366f1', c3: '#38bdf8',
      ribbon: '#bfdbfe',
    };
  }

  /** 自动检测当前 Antigravity 页面是深色还是浅色主题 */
  function detectDarkTheme() {
    try {
      const htmlClass = (document.documentElement.className || '') + ' ' + (document.body?.className || '');
      if (/\\bdark\\b/i.test(htmlClass)) return true;
      if (/\\blight\\b/i.test(htmlClass)) return false;
      const bg = getComputedStyle(document.body || document.documentElement).backgroundColor;
      const m = bg && bg.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/i);
      if (m) {
        const lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
        return lum < 128;
      }
    } catch (_) {}
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  /** 判断元素是否在屏幕中可见 */
  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || '1') > 0;
  }

  /** 判断元素是否已参与页面布局（允许隐身同步期间 opacity 为 0） */
  function isInLayout(el, allowStealth = false) {
    if (!allowStealth) return isVisible(el);
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  }

  /** 创建普通 HTML 元素辅助函数（零 innerHTML） */
  function h(tag, attrs, text) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'className') el.className = v;
        else el.setAttribute(k, String(v));
      }
    }
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  /** 创建 SVG 元素辅助函数 */
  function s(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        el.setAttribute(k, String(v));
      }
    }
    return el;
  }

  /** 创建 Antigravity 风格 13px 刷新图标 SVG */
  function createRefreshIcon() {
    const svg = s('svg', { class: 'icon-svg', viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    svg.appendChild(s('path', { d: 'M13.2 8a5.2 5.2 0 1 1-1.3-3.45' }));
    svg.appendChild(s('path', { d: 'M13.2 2.8v2.7h-2.7' }));
    return svg;
  }

  /** 创建 Antigravity 原生风格 13px 关闭 × 图标 SVG */
  function createCloseIcon() {
    const svg = s('svg', { class: 'icon-svg', viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round' });
    svg.appendChild(s('path', { d: 'M4 4l8 8' }));
    svg.appendChild(s('path', { d: 'M12 4l-8 8' }));
    return svg;
  }

  /** 创建 13px 问号提示图标 SVG */
  function createHelpIcon() {
    const svg = s('svg', { class: 'help-svg', viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    svg.appendChild(s('circle', { cx: '8', cy: '8', r: '6.2' }));
    svg.appendChild(s('path', { d: 'M6.3 6.3a1.75 1.75 0 0 1 3.35.65c0 1.05-1.65 1.35-1.65 2.25' }));
    svg.appendChild(s('circle', { cx: '8', cy: '11.4', r: '0.6', fill: 'currentColor', stroke: 'none' }));
    return svg;
  }

  /** 创建 13px 图钉固定图标 SVG（未固定为斜角描边，固定后旋转为竖直实心） */
  function createPinIcon() {
    const svg = s('svg', { class: 'icon-svg pin-svg', viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.45', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    svg.appendChild(s('path', { class: 'pin-body', d: 'M9.8 2.6l3.6 3.6-1.4 1.4-1.2-.3-2.5 2.5.4 1.7-1.1 1.1-4.4-4.4 1.1-1.1 1.7.4 2.5-2.5-.3-1.2 1.6-1.4z' }));
    svg.appendChild(s('path', { d: 'M5.4 10.6L2.6 13.4' }));
    return svg;
  }

  /** 创建 Antigravity 设置页同款 20px 绿色环形进度 SVG */
  function createQuotaRingSvg(remaining) {
    const svg = s('svg', { class: 'q-ring', viewBox: '0 0 24 24' });
    const r = 9.2;
    const circ = 2 * Math.PI * r;
    const pct = Math.max(0, Math.min(100, Number(remaining || 0)));
    const offset = circ * (1 - pct / 100);
    svg.appendChild(s('circle', { class: 'q-ring-track', cx: '12', cy: '12', r: String(r) }));
    svg.appendChild(s('circle', {
      class: 'q-ring-fill',
      cx: '12',
      cy: '12',
      r: String(r),
      stroke: getQuotaColor(pct),
      'stroke-dasharray': circ.toFixed(2),
      'stroke-dashoffset': offset.toFixed(2),
      transform: 'rotate(-90 12 12)',
    }));
    return svg;
  }

  /** 生成内圆液体波浪的无缝循环贝塞尔路径（周期 14，3 周期总宽 42，彻底避免左移 -14px 时右边缘露空抖动） */
  function buildWavePath(levelY, amp) {
    const y = levelY.toFixed(2);
    const up = (levelY - amp).toFixed(2);
    return (
      'M 0 ' + y +
      ' Q 3.5 ' + up + ' 7 ' + y +
      ' T 14 ' + y +
      ' T 21 ' + y +
      ' T 28 ' + y +
      ' T 35 ' + y +
      ' T 42 ' + y +
      ' L 42 22 L 0 22 Z'
    );
  }

  /** 生成液面顶部的开放丝带高光曲线（周期 14，总宽 42，用于 hover 时呈现层叠流体折光感） */
  function buildWaveRibbonPath(levelY, amp) {
    const y = levelY.toFixed(2);
    const up = (levelY - amp).toFixed(2);
    return (
      'M 0 ' + y +
      ' Q 3.5 ' + up + ' 7 ' + y +
      ' T 14 ' + y +
      ' T 21 ' + y +
      ' T 28 ' + y +
      ' T 35 ' + y +
      ' T 42 ' + y
    );
  }

  /** 将英文/中文倒计时文本解析为毫秒数 */
  function parseDurationMs(text) {
    if (!text) return 0;
    const str = String(text).trim();
    if (/less\\s+than\\s+(?:a|1)\\s*min|不到\\s*1\\s*分钟|<\\s*1\\s*(?:min|m\\b|分钟)/i.test(str)) {
      return 60000;
    }
    let totalMs = 0;
    const dMatch = str.match(/(\\d+)\\s*(?:days?|d\\b|天)/i);
    const hMatch = str.match(/(\\d+)\\s*(?:hours?|hrs?|h\\b|小时)/i);
    const mMatch = str.match(/(\\d+)\\s*(?:minutes?|mins?|m\\b|分钟)/i);
    const sMatch = str.match(/(\\d+)\\s*(?:seconds?|secs?|s\\b|秒)/i);
    if (dMatch) totalMs += Number(dMatch[1]) * 86400000;
    if (hMatch) totalMs += Number(hMatch[1]) * 3600000;
    if (mMatch) totalMs += Number(mMatch[1]) * 60000;
    if (sMatch && totalMs === 0) totalMs += Number(sMatch[1]) * 1000;
    return totalMs;
  }

  /** 将绝对重置时间戳格式化为友好重置时间 */
  function formatResetLabel(entry, isWeekly) {
    if (!entry) return '';
    if (entry.resetAt) {
      const diff = entry.resetAt - Date.now();
      if (diff <= 0) return '即将重置';
      const dt = new Date(entry.resetAt);
      const hh = String(dt.getHours()).padStart(2, '0');
      const mm = String(dt.getMinutes()).padStart(2, '0');
      if (isWeekly || diff > 24 * 3600000) {
        return (dt.getMonth() + 1) + '月' + dt.getDate() + '日 ' + hh + ':' + mm;
      }
      const now = new Date();
      const isToday =
        dt.getFullYear() === now.getFullYear() &&
        dt.getMonth() === now.getMonth() &&
        dt.getDate() === now.getDate();
      return (isToday ? '今日 ' : '明日 ') + hh + ':' + mm;
    }
    return entry.resetText || '';
  }

  /** 格式化相对刷新时间（语义自然不重复） */
  function formatSyncLabel(ts) {
    if (!ts) return '尚未刷新';
    const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (sec < 30) return '刚刚刷新';
    if (sec < 3600) return Math.floor(sec / 60) + ' 分钟前刷新';
    if (sec < 86400) return Math.floor(sec / 3600) + ' 小时前刷新';
    return Math.floor(sec / 86400) + ' 天前刷新';
  }

  /** 从单个限额段落文本中提取剩余百分比与重置时间 */
  function parseLimitEntry(chunk, capturedAt) {
    if (!chunk) return null;
    const pctMatch = chunk.match(/(\\d{1,3})\\s*%/);
    if (!pctMatch) return null;
    const remaining = Math.max(0, Math.min(100, Number(pctMatch[1])));

    let resetText = '';
    let resetAt = null;

    // 1. 英文相对倒计时：Refreshes in ... / Resets in ...
    const inMatch = chunk.match(/(?:refresh(?:es)?|reset(?:s)?)\\s+in\\s+([^.\\n]+)/i);
    if (inMatch) {
      resetText = inMatch[1].trim();
      const durationMs = parseDurationMs(resetText);
      if (durationMs > 0) resetAt = capturedAt + durationMs;
    }

    // 2. 英文绝对时间：Refreshes at/on ... / Resets at/on ...
    if (!resetText) {
      const atMatch = chunk.match(/(?:refresh(?:es)?|reset(?:s)?)\\s+(?:at|on)\\s+([^.\\n]+)/i);
      if (atMatch) {
        resetText = atMatch[1].trim();
        const parsed = Date.parse(resetText);
        if (!Number.isNaN(parsed) && parsed > capturedAt - 60000) {
          resetAt = parsed;
        }
      }
    }

    // 3. 中文倒计时或重置时间：X 小时后重置 / 重置时间：...
    if (!resetText) {
      const zhRelMatch = chunk.match(/(\\d+\\s*(?:天|小时|分钟)[^.\\n，,]{0,16})\\s*后(?:重置|刷新)/);
      if (zhRelMatch) {
        resetText = zhRelMatch[1].trim();
        const durationMs = parseDurationMs(resetText);
        if (durationMs > 0) resetAt = capturedAt + durationMs;
      } else {
        const zhAbsMatch = chunk.match(/(?:重置|刷新)(?:时间)?\\s*[：:]\\s*([^\\n]+)/);
        if (zhAbsMatch) {
          resetText = zhAbsMatch[1].trim();
        }
      }
    }

    return {
      remaining,
      resetText,
      resetAt,
    };
  }

  /** 从模型分组区块文本中解析周限额与 5 小时限额 */
  function parseGroupQuota(sectionText, capturedAt) {
    if (!sectionText) return null;
    const weeklyIdx = sectionText.search(/Weekly\\s+Limit\\s+Remaining/i);
    const fiveIdx = sectionText.search(/Five\\s+Hour\\s+Limit\\s+Remaining/i);
    if (weeklyIdx === -1 && fiveIdx === -1) return null;

    let weeklyChunk = '';
    let fiveChunk = '';
    if (weeklyIdx !== -1 && fiveIdx !== -1) {
      if (weeklyIdx < fiveIdx) {
        weeklyChunk = sectionText.slice(weeklyIdx, fiveIdx);
        fiveChunk = sectionText.slice(fiveIdx);
      } else {
        fiveChunk = sectionText.slice(fiveIdx, weeklyIdx);
        weeklyChunk = sectionText.slice(weeklyIdx);
      }
    } else if (weeklyIdx !== -1) {
      weeklyChunk = sectionText.slice(weeklyIdx);
    } else {
      fiveChunk = sectionText.slice(fiveIdx);
    }

    const weekly = parseLimitEntry(weeklyChunk, capturedAt);
    const fiveHour = parseLimitEntry(fiveChunk, capturedAt);
    if (!weekly && !fiveHour) return null;
    return { weekly, fiveHour };
  }

  /** 读取节点文本（隐身裁剪模式下优先 textContent 兜底） */
  function readNodeText(el, allowStealth = false) {
    if (!el) return '';
    if (!allowStealth) return el.innerText || el.textContent || '';
    const inner = el.innerText || '';
    return inner.trim() ? inner : (el.textContent || '');
  }

  /** 被动扫描当前页面中已打开的「Settings → Models」可见 DOM，提取官方 5h / 周限额 */
  function scrapeQuotaFromSettingsDom(allowStealth = false) {
    const candidates = [];
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"]')).filter((el) => isInLayout(el, allowStealth));
    candidates.push(...dialogs);
    if (allowStealth) {
      const stealthExtra = Array.from(
        document.querySelectorAll(
          '[data-agy-stealth-root="1"] > :not([data-agy-preexisting="1"]):not(#agy-ctx-ring-host):not(#agy-ctx-ring-popover-host):not(#agy-ctx-ring-quota-popover-host)'
        )
      );
      candidates.push(...stealthExtra);
    }
    const roots = candidates.length > 0 ? candidates : [document.body];

    for (const root of roots) {
      if (!root) continue;
      const text = readNodeText(root, allowStealth);
      if (!/Weekly\\s+Limit\\s+Remaining|Five\\s+Hour\\s+Limit\\s+Remaining/i.test(text)) continue;

      const capturedAt = Date.now();
      const geminiIdx = text.search(/Gemini\\s+Models/i);
      const claudeIdx = text.search(/Claude\\s+and\\s+GPT\\s+models/i);

      let geminiText = '';
      let claudeText = '';

      if (geminiIdx !== -1 && claudeIdx !== -1) {
        if (geminiIdx < claudeIdx) {
          geminiText = text.slice(geminiIdx, claudeIdx);
          claudeText = text.slice(claudeIdx);
        } else {
          claudeText = text.slice(claudeIdx, geminiIdx);
          geminiText = text.slice(geminiIdx);
        }
      } else if (geminiIdx !== -1) {
        geminiText = text.slice(geminiIdx);
      } else if (claudeIdx !== -1) {
        claudeText = text.slice(claudeIdx);
      } else {
        geminiText = text;
      }

      const gemini = parseGroupQuota(geminiText, capturedAt);
      const claudeGpt = parseGroupQuota(claudeText, capturedAt);

      if (gemini || claudeGpt) {
        return {
          source: 'settings-models-dom',
          capturedAt,
          gemini,
          claudeGpt,
        };
      }
    }
    return null;
  }

  /** 判断当前页面是否正打开着 Antigravity 设置弹窗 */
  function findVisibleSettingsDialog(allowStealth = false) {
    const seen = new Set();
    const candidates = [];
    for (const el of document.querySelectorAll('[role="dialog"], [aria-modal="true"]')) {
      if (!seen.has(el) && isInLayout(el, allowStealth)) {
        seen.add(el);
        candidates.push(el);
      }
    }
    if (allowStealth) {
      const extras = document.querySelectorAll(
        '[data-agy-stealth-root="1"] > :not([data-agy-preexisting="1"]):not(#agy-ctx-ring-host):not(#agy-ctx-ring-popover-host):not(#agy-ctx-ring-quota-popover-host)'
      );
      for (const el of extras) {
        if (!seen.has(el)) {
          seen.add(el);
          candidates.push(el);
        }
      }
    }
    for (const d of candidates) {
      if (d === hostEl || d === popHostEl || d === quotaPopHostEl) continue;
      const t = readNodeText(d, allowStealth);
      if (/\\bSettings\\b|\\bGeneral\\b|\\bModels\\b|\\bShortcuts\\b|Weekly\\s+Limit\\s+Remaining|Five\\s+Hour\\s+Limit\\s+Remaining/i.test(t)) {
        return d;
      }
    }
    return null;
  }

  /** 查找页面中的 Settings 触发按钮（兼容可见与侧边栏折叠隐藏态） */
  function findSettingsTriggerButton() {
    const nodes = Array.from(document.querySelectorAll('button, [role="button"], a, [data-testid*="setting" i]'));
    let hiddenFallback = null;

    for (const el of nodes) {
      if (hostEl && (el === hostEl || hostEl.contains(el))) continue;
      if (quotaPopHostEl && (el === quotaPopHostEl || quotaPopHostEl.contains(el))) continue;
      const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      const attr = (
        (el.getAttribute('aria-label') || '') +
        ' ' +
        (el.getAttribute('title') || '') +
        ' ' +
        (el.getAttribute('data-testid') || '')
      ).toLowerCase();

      const matchText = /^(settings|设置)(\\s*\\d+)?$/i.test(txt);
      const matchAttr = /(^|[^a-z])settings([^a-z]|$)/.test(attr) || attr.includes('设置');
      if (!matchText && !matchAttr) continue;

      if (isInLayout(el, true)) {
        const rect = el.getBoundingClientRect();
        if (rect.height <= 64 && rect.width <= 320) {
          return el;
        }
      } else if (!hiddenFallback) {
        hiddenFallback = el;
      }
    }
    return hiddenFallback;
  }

  /** 在指定容器内按文本精确查找可点击元素 */
  function findClickableByText(root, pattern, allowStealth = false) {
    if (!root) return null;
    const nodes = Array.from(root.querySelectorAll('button, [role="button"], [role="tab"], [role="menuitem"], a, div, span'));
    let best = null;
    for (const el of nodes) {
      if (!isInLayout(el, allowStealth)) continue;
      if (hostEl && (el === hostEl || hostEl.contains(el))) continue;
      if (quotaPopHostEl && (el === quotaPopHostEl || quotaPopHostEl.contains(el))) continue;
      const txt = readNodeText(el, allowStealth).replace(/\\s+/g, ' ').trim();
      if (!pattern.test(txt)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.height > 56 || rect.width > 280) continue;
      if (el.matches('button, [role="button"], [role="tab"], [role="menuitem"], a')) {
        return el;
      }
      best = el;
    }
    return best;
  }

  /** 查找设置弹窗右上角的关闭按钮（×） */
  function findSettingsCloseButton(dialog, allowStealth = false) {
    if (!dialog) return null;
    const explicit = dialog.querySelector(
      'button[aria-label*="Close" i], button[aria-label*="关闭"], [role="button"][aria-label*="Close" i]'
    );
    if (explicit && isInLayout(explicit, allowStealth)) return explicit;

    const dRect = dialog.getBoundingClientRect();
    const btns = Array.from(dialog.querySelectorAll('button, [role="button"]')).filter((el) => isInLayout(el, allowStealth));
    for (const b of btns) {
      const r = b.getBoundingClientRect();
      const nearRight = dRect.right - r.right < 64;
      const nearTop = r.top - dRect.top < 80;
      const compact = r.width <= 44 && r.height <= 44;
      if (nearRight && nearTop && compact) {
        return b;
      }
    }
    return null;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** 标记单个节点为隐身（严格保护主聊天界面与插件自身浮层） */
  function safeMarkStealthNode(el) {
    if (!el || el.nodeType !== 1) return;
    if (el === document.body || el === document.documentElement) return;
    if (el === hostEl || el === popHostEl || el === quotaPopHostEl) return;
    if (hostEl && el.contains(hostEl)) return;
    if (popHostEl && el.contains(popHostEl)) return;
    if (quotaPopHostEl && el.contains(quotaPopHostEl)) return;
    if (!stealthNodes.has(el)) {
      el.setAttribute('data-agy-stealth', '1');
      stealthNodes.add(el);
    }
  }

  /** 判断元素是否为覆盖屏幕大部分区域的背景遮罩层 */
  function isBackdropLike(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el === document.body || el === document.documentElement) return false;
    if (hostEl && el.contains(hostEl)) return false;
    if (quotaPopHostEl && el.contains(quotaPopHostEl)) return false;
    try {
      const st = getComputedStyle(el);
      if (st.position !== 'fixed' && st.position !== 'absolute') return false;
      const r = el.getBoundingClientRect();
      return r.width >= window.innerWidth * 0.75 && r.height >= window.innerHeight * 0.75;
    } catch (_) {
      return false;
    }
  }

  /** 标记新挂载的设置弹窗与全屏遮罩层为视觉隐身 */
  function markStealthOverlays(baselineBodyChildren) {
    if (baselineBodyChildren && document.body) {
      for (const child of Array.from(document.body.children)) {
        if (!baselineBodyChildren.has(child)) {
          safeMarkStealthNode(child);
        }
      }
    }

    const modals = document.querySelectorAll('[role="dialog"], [aria-modal="true"], [data-radix-dialog-overlay], [data-slot="dialog-overlay"]');
    for (const m of modals) {
      let topWrapper = m;
      let cur = m.parentElement;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if ((hostEl && cur.contains(hostEl)) || (quotaPopHostEl && cur.contains(quotaPopHostEl))) {
          break;
        }
        topWrapper = cur;
        cur = cur.parentElement;
      }
      safeMarkStealthNode(topWrapper);

      const parent = topWrapper.parentElement;
      if (parent) {
        for (const sib of Array.from(parent.children)) {
          if (sib === topWrapper) continue;
          if (isBackdropLike(sib)) {
            safeMarkStealthNode(sib);
          }
        }
      }
    }
  }

  /** 开启纯 CSS 零延迟无感隐身采集模式 */
  function beginStealthCapture() {
    endStealthCapture();

    const candidateRoots = [];
    if (document.body) candidateRoots.push(document.body);
    if (hostEl) {
      const chain = [];
      let cur = hostEl.parentElement;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        chain.push(cur);
        cur = cur.parentElement;
      }
      for (const rootEl of chain.slice(-3)) {
        candidateRoots.push(rootEl);
      }
    }

    for (const root of candidateRoots) {
      root.setAttribute('data-agy-stealth-root', '1');
      stealthRoots.add(root);
      for (const child of Array.from(root.children)) {
        child.setAttribute('data-agy-preexisting', '1');
        preexistingNodes.add(child);
      }
    }

    const baselineBodyChildren = new Set(document.body ? Array.from(document.body.children) : []);

    const bodyStyle = document.body ? getComputedStyle(document.body) : null;
    const origPadRight = bodyStyle ? bodyStyle.paddingRight : '0px';
    const origMarginRight = bodyStyle ? bodyStyle.marginRight : '0px';

    stealthStyleEl = document.createElement('style');
    stealthStyleEl.id = 'agy-ctx-ring-stealth-style';
    stealthStyleEl.textContent = [
      'html, body {',
      '  padding-right: ' + origPadRight + ' !important;',
      '  margin-right: ' + origMarginRight + ' !important;',
      '}',
      '[data-agy-stealth-root="1"] > :not([data-agy-preexisting="1"]):not(#agy-ctx-ring-host):not(#agy-ctx-ring-popover-host):not(#agy-ctx-ring-quota-popover-host),',
      '[data-agy-stealth-root="1"] > :not([data-agy-preexisting="1"]):not(#agy-ctx-ring-host):not(#agy-ctx-ring-popover-host):not(#agy-ctx-ring-quota-popover-host) *,',
      '[data-agy-stealth="1"], [data-agy-stealth="1"] *,',
      '[data-agy-stealth="1"]::backdrop,',
      '[role="dialog"]:not(#agy-ctx-ring-quota-popover-host),',
      '[role="dialog"]:not(#agy-ctx-ring-quota-popover-host)::backdrop,',
      '[aria-modal="true"]:not(#agy-ctx-ring-quota-popover-host),',
      '[aria-modal="true"]:not(#agy-ctx-ring-quota-popover-host)::backdrop,',
      'dialog::backdrop,',
      '[data-radix-dialog-overlay],',
      '[data-slot="dialog-overlay"] {',
      '  opacity: 0 !important;',
      '  clip-path: inset(100%) !important;',
      '  -webkit-clip-path: inset(100%) !important;',
      '  background: transparent !important;',
      '  backdrop-filter: none !important;',
      '  -webkit-backdrop-filter: none !important;',
      '  box-shadow: none !important;',
      '  pointer-events: none !important;',
      '  transition: none !important;',
      '  animation: none !important;',
      '}',
    ].join('\\n');
    (document.head || document.documentElement).appendChild(stealthStyleEl);

    stealthObserver = new MutationObserver((mutations) => {
      for (const mut of mutations) {
        if (mut.type === 'childList') {
          for (const node of mut.addedNodes) {
            if (node.nodeType === 1) {
              safeMarkStealthNode(node);
            }
          }
        } else if (mut.type === 'attributes' && mut.target && mut.target.nodeType === 1) {
          if (isBackdropLike(mut.target)) {
            safeMarkStealthNode(mut.target);
          }
        }
      }
      markStealthOverlays(baselineBodyChildren);
    });
    if (document.body) {
      stealthObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'data-state', 'hidden', 'aria-hidden'],
      });
    }

    stealthSafetyTimer = setTimeout(() => {
      endStealthCapture();
    }, 6500);

    return baselineBodyChildren;
  }

  /** 结束无感隐身采集模式并彻底清理临时样式与标记 */
  function endStealthCapture() {
    if (stealthSafetyTimer) {
      clearTimeout(stealthSafetyTimer);
      stealthSafetyTimer = null;
    }
    if (stealthObserver) {
      stealthObserver.disconnect();
      stealthObserver = null;
    }
    for (const el of stealthNodes) {
      try { el.removeAttribute('data-agy-stealth'); } catch (_) {}
    }
    stealthNodes.clear();
    for (const el of stealthRoots) {
      try { el.removeAttribute('data-agy-stealth-root'); } catch (_) {}
    }
    stealthRoots.clear();
    for (const el of preexistingNodes) {
      try { el.removeAttribute('data-agy-preexisting'); } catch (_) {}
    }
    preexistingNodes.clear();
    if (stealthStyleEl) {
      try { stealthStyleEl.remove(); } catch (_) {}
      stealthStyleEl = null;
    }
  }

  /** 刷新额度双层水球图标与精简额度浮层 */
  function refreshAllQuotaViews() {
    renderQuotaOrb();
    if (isHoveringQuota || isQuotaPinned) renderQuotaPopover();
  }

  /** 查找侧边栏中的「新建对话 / New Conversation」按钮（用于在刷新额度后恢复空白新对话状态） */
  function findNewConversationButton() {
    const nodes = Array.from(document.querySelectorAll('button, [role="button"], a'));
    for (const el of nodes) {
      if (hostEl && (el === hostEl || hostEl.contains(el))) continue;
      if (quotaPopHostEl && (el === quotaPopHostEl || quotaPopHostEl.contains(el))) continue;
      if (!isInLayout(el, true)) continue;
      const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      const attr = (
        (el.getAttribute('aria-label') || '') +
        ' ' +
        (el.getAttribute('title') || '') +
        ' ' +
        (el.getAttribute('data-testid') || '')
      ).toLowerCase();
      const matchText = /^(new\s+conversation|new\s+chat|新对话|新建对话)$/i.test(txt);
      const matchAttr = /new[\s_-]*(conversation|chat)|新对话|新建对话/.test(attr);
      if (!matchText && !matchAttr) continue;
      const rect = el.getBoundingClientRect();
      if (rect.height <= 64 && rect.width <= 320) {
        return el;
      }
    }
    return null;
  }

  /**
   * 主动从官方「Settings → Models」界面无感抓取最新额度并自动关闭设置弹窗
   * @param {boolean} force 是否强制刷新
   */
  async function syncQuotaFromSettingsUi(force = false) {
    if (isSyncingQuota) return;
    if (!force && cachedQuota && Date.now() - Number(cachedQuota.capturedAt || 0) < 2500) {
      return;
    }

    isSyncingQuota = true;
    suppressOutsideCloseUntil = Date.now() + 6500;
    quotaSyncNote = '';
    refreshAllQuotaViews();

    let openedByUs = false;
    let stealthActive = false;
    const prevFocused = document.activeElement;
    const prevConv = detectActiveConversation();
    const prevHeader = detectHeaderTitle();
    const wasBlankNewChat = detectBlankNewChat(prevConv.id, prevHeader);

    // 若当前焦点在插件浮层内部，先释放焦点，避免 Top-Layer 浮层拦截 Settings 弹窗或快捷键
    try {
      if (prevFocused && typeof prevFocused.blur === 'function') {
        if (
          (quotaPopHostEl && (prevFocused === quotaPopHostEl || quotaPopHostEl.contains(prevFocused))) ||
          (hostEl && (prevFocused === hostEl || hostEl.contains(prevFocused)))
        ) {
          prevFocused.blur();
        }
      }
    } catch (_) {}

    try {
      const immediate = scrapeQuotaFromSettingsDom(false);
      if (immediate) {
        mergeQuota(immediate);
        return;
      }

      let dialog = findVisibleSettingsDialog(false);
      let foundSettingsBtn = false;
      if (!dialog) {
        const baseline = beginStealthCapture();
        stealthActive = true;

        const dispatchSettingsShortcut = () => {
          document.dispatchEvent(new KeyboardEvent('keydown', {
            key: ',',
            code: 'Comma',
            metaKey: IS_MAC,
            ctrlKey: !IS_MAC,
            bubbles: true,
            cancelable: true,
          }));
        };

        const settingsBtn = findSettingsTriggerButton() || findClickableByText(document.body, /^(Settings|设置)$/i, true);
        if (settingsBtn) {
          foundSettingsBtn = true;
          settingsBtn.click();
          openedByUs = true;
        } else {
          dispatchSettingsShortcut();
          openedByUs = true;
        }

        let triedShortcutFallback = !foundSettingsBtn;
        for (let i = 0; i < 36; i++) {
          await sleep(70);
          markStealthOverlays(baseline);
          dialog = findVisibleSettingsDialog(true);
          if (dialog) break;
          // 若点击按钮 700ms 仍未拉起设置弹窗，自动回退一次快捷键 ⌘, / Ctrl+,
          if (!triedShortcutFallback && i === 9) {
            triedShortcutFallback = true;
            dispatchSettingsShortcut();
          }
        }
      }

      if (!dialog) {
        quotaSyncNote = foundSettingsBtn
          ? '设置页加载超时，请稍后点刷新重试'
          : '左侧边栏已收起，请展开侧边栏或按 ⌘, 打开一次 Models';
        return;
      }

      const modelsTab = findClickableByText(dialog, /^(Models|模型)$/i, true);
      if (modelsTab) {
        modelsTab.click();
      }

      let scraped = null;
      for (let i = 0; i < 36; i++) {
        await sleep(90);
        scraped = scrapeQuotaFromSettingsDom(true);
        if (scraped) break;
      }

      if (scraped) {
        mergeQuota(scraped);
        quotaSyncNote = '';
      } else {
        quotaSyncNote = '暂未读到限额，请打开 Settings → Models 自动捕获';
      }

      if (openedByUs) {
        const closeBtn = findSettingsCloseButton(dialog, true);
        if (closeBtn) {
          closeBtn.click();
        } else {
          document.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Escape',
            code: 'Escape',
            bubbles: true,
            cancelable: true,
          }));
        }
        for (let i = 0; i < 16; i++) {
          await sleep(45);
          const stillHasModal = Boolean(findVisibleSettingsDialog(true));
          const stillHasExtra = Boolean(
            document.querySelector(
              '[data-agy-stealth-root="1"] > :not([data-agy-preexisting="1"]):not(#agy-ctx-ring-host):not(#agy-ctx-ring-popover-host):not(#agy-ctx-ring-quota-popover-host)'
            )
          );
          if (!stillHasModal && !stillHasExtra) break;
        }
        await sleep(220);

        // 修复：若刷新前处于「新开空白对话」，关闭 Settings 后若宿主误跳到了历史会话，自动恢复回新对话
        if (wasBlankNewChat) {
          const afterConv = detectActiveConversation();
          const afterHeader = detectHeaderTitle();
          if (!detectBlankNewChat(afterConv.id, afterHeader)) {
            const newChatBtn = findNewConversationButton();
            if (newChatBtn) {
              newChatBtn.click();
              await sleep(120);
            }
          }
        }
      }
    } catch (_) {
      quotaSyncNote = '同步失败，请打开 Settings → Models 自动捕获';
    } finally {
      if (stealthActive) {
        endStealthCapture();
      }
      try {
        if (
          prevFocused &&
          prevFocused.isConnected &&
          prevFocused.matches &&
          prevFocused.matches('[contenteditable="true"], textarea, input') &&
          typeof prevFocused.focus === 'function'
        ) {
          prevFocused.focus({ preventScroll: true });
        }
      } catch (_) {}
      isSyncingQuota = false;
      suppressOutsideCloseUntil = Date.now() + 260;
      refreshAllQuotaViews();
      if (isHoveringQuota || isQuotaPinned) {
        requestAnimationFrame(positionQuotaPopover);
      }
    }
  }

  /** 构建输入框双入口（左上下文圆环 + 右双层水球额度）及 2 个独立极简 Top-Layer 浮层 */
  function ensureRingElements() {
    if (hostEl && ringShadow && popHostEl && popShadow && quotaPopHostEl && quotaPopShadow) {
      return;
    }

    // 1. 输入框工具栏双入口容器
    hostEl = document.createElement('span');
    hostEl.id = HOST_ID;
    hostEl.style.display = 'inline-flex';
    hostEl.style.alignItems = 'center';
    hostEl.style.flexShrink = '0';
    hostEl.style.marginRight = '8px';
    hostEl.style.verticalAlign = 'middle';

    ringShadow = hostEl.attachShadow({ mode: 'open' });
    const ringStyle = h('style', null, [
      ':host { display: inline-flex; align-items: center; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif; }',
      '@keyframes agyWaveFlow { from { transform: translateX(0px); } to { transform: translateX(-14px); } }',
      '@keyframes agyWaveFlowReverse { from { transform: translateX(-14px); } to { transform: translateX(0px); } }',
      '.toolbar-group { display: inline-flex; align-items: center; gap: 8px; }',
      /* 左侧：上下文圆环胶囊（与输入框原生工具栏按钮字号、字重与高度对齐） */
      '.pill {',
      '  display: inline-flex; align-items: center; gap: 5px;',
      '  height: 28px; padding: 0 7px 0 6px; border-radius: 999px;',
      '  cursor: pointer; user-select: none; transition: background-color 140ms ease, color 140ms ease;',
      '  background: transparent; color: var(--fg, rgba(226, 232, 240, 0.78));',
      '  font-size: var(--pill-font-size, 12px); font-weight: var(--pill-font-weight, 400); font-variant-numeric: tabular-nums; line-height: 1;',
      '}',
      '.pill:hover, .pill.active { background: var(--hover-bg, rgba(148, 163, 184, 0.14)); color: var(--fg-strong, #f8fafc); }',
      '.ring-svg { width: 18px; height: 18px; display: block; flex-shrink: 0; }',
      '.ring-track { fill: none; stroke: var(--track, rgba(148, 163, 184, 0.28)); stroke-width: 1.9; }',
      '.ring-fill { fill: none; stroke-width: 1.9; stroke-linecap: round; transition: stroke-dashoffset 280ms ease, stroke 240ms ease; }',
      /* 右侧：独立双层水球额度按钮（统一 28×28 触控区、16px 视觉外径，与上下文圆环完全等大） */
      '.quota-btn {',
      '  display: inline-flex; align-items: center; justify-content: center;',
      '  width: 28px; height: 28px; padding: 0; border: none; border-radius: 999px;',
      '  background: transparent; cursor: pointer; user-select: none;',
      '  transition: background-color 140ms ease, transform 140ms ease;',
      '}',
      '.quota-btn:hover, .quota-btn.active { background: var(--hover-bg, rgba(148, 163, 184, 0.14)); }',
      '.quota-svg { width: 19.5px; height: 19.5px; display: block; flex-shrink: 0; }',
      '.q-outer-track { fill: none; stroke: var(--track, rgba(148, 163, 184, 0.28)); stroke-width: 1.85; }',
      '.q-outer-fill { fill: none; stroke-width: 1.85; stroke-linecap: round; transition: stroke-dashoffset 280ms ease, stroke 220ms ease; }',
      '.q-inner-bg { fill: var(--q-inner-bg, rgba(148, 163, 184, 0.14)); }',
      '.q-inner-rim { fill: none; stroke: var(--q-inner-rim, rgba(148, 163, 184, 0.2)); stroke-width: 0.6; }',
      '.wave-front { transform: translateX(-1.5px); transition: fill 220ms ease, opacity 220ms ease; }',
      '.wave-back { transform: translateX(-8.5px); transition: fill 220ms ease, opacity 220ms ease; }',
      '.wave-mid { transform: translateX(-5px); opacity: 0; transition: opacity 240ms ease; }',
      '.wave-ribbon { fill: none; stroke-width: 0.9; stroke-linecap: round; transform: translateX(-3px); opacity: 0; transition: opacity 240ms ease; }',
      '.quota-btn:hover .wave-front, .quota-btn.active .wave-front, .quota-btn.syncing .wave-front { fill: url(#agy-q-grad-front); animation: agyWaveFlow 1.35s linear infinite; }',
      '.quota-btn:hover .wave-mid, .quota-btn.active .wave-mid, .quota-btn.syncing .wave-mid { opacity: 0.68; animation: agyWaveFlowReverse 1.75s linear infinite; }',
      '.quota-btn:hover .wave-back, .quota-btn.active .wave-back, .quota-btn.syncing .wave-back { fill: url(#agy-q-grad-back); opacity: 0.55; animation: agyWaveFlow 2.2s linear infinite; }',
      '.quota-btn:hover .wave-ribbon, .quota-btn.active .wave-ribbon, .quota-btn.syncing .wave-ribbon { opacity: 0.85; animation: agyWaveFlowReverse 1.55s linear infinite; }',
    ].join('\\n'));

    const group = h('div', { className: 'toolbar-group' });

    // 1A. 上下文圆环胶囊（不设 title 属性，避免触发浏览器原生悬停提示；外径 15.93px ≈ 16px）
    const pill = h('div', {
      className: 'pill',
      role: 'button',
      tabindex: '0',
      'aria-label': '上下文窗口占用（悬停查看详情，点击固定或收起）',
    });
    const svg = s('svg', { class: 'ring-svg', viewBox: '0 0 20 20' });
    const r = 7.9;
    const circ = 2 * Math.PI * r;
    const track = s('circle', { class: 'ring-track', cx: '10', cy: '10', r: String(r) });
    const fill = s('circle', {
      class: 'ring-fill',
      cx: '10',
      cy: '10',
      r: String(r),
      'stroke-dasharray': circ.toFixed(2),
      'stroke-dashoffset': circ.toFixed(2),
      transform: 'rotate(-90 10 10)',
    });
    svg.appendChild(track);
    svg.appendChild(fill);

    const pctLabel = h('span', { className: 'pct' }, '0%');
    pill.appendChild(svg);
    pill.appendChild(pctLabel);

    // 1B. 独立双层水球额度入口（外圈 7 天圆环 + 间隙 + 内圆 5h 液体波浪；外径 15.93px ≈ 16px，与上下文圆环一致）
    const quotaBtn = h('button', {
      className: 'quota-btn',
      type: 'button',
      'aria-label': '模型额度（外圈为周额度，内圆为 5 小时额度，悬停看缓存，点击定住并刷新）',
    });
    const qSvg = s('svg', { class: 'quota-svg', viewBox: '0 0 20 20' });
    const qDefs = s('defs');
    const qClip = s('clipPath', { id: 'agy-quota-wave-clip' });
    qClip.appendChild(s('circle', { cx: '10', cy: '10', r: '5.95' }));
    qDefs.appendChild(qClip);

    // 3 组层叠流体渐变（hover / 固定 / 刷新时启用，颜色随当前额度动态切换）
    const makeLinearGrad = (id, x1, y1, x2, y2, stops) => {
      const g = s('linearGradient', { id, x1, y1, x2, y2 });
      const stopEls = stops.map(([offset, color, opacity]) => {
        const st = s('stop', { offset, 'stop-color': color, 'stop-opacity': String(opacity) });
        g.appendChild(st);
        return st;
      });
      qDefs.appendChild(g);
      return stopEls;
    };
    const qGradFrontStops = makeLinearGrad('agy-q-grad-front', '0%', '0%', '100%', '100%', [
      ['0%', '#60a5fa', 0.92],
      ['52%', '#6366f1', 0.88],
      ['100%', '#38bdf8', 0.92],
    ]);
    const qGradMidStops = makeLinearGrad('agy-q-grad-mid', '100%', '0%', '0%', '100%', [
      ['0%', '#38bdf8', 0.72],
      ['50%', '#60a5fa', 0.56],
      ['100%', '#6366f1', 0.78],
    ]);
    const qGradBackStops = makeLinearGrad('agy-q-grad-back', '0%', '100%', '100%', '0%', [
      ['0%', '#6366f1', 0.42],
      ['100%', '#38bdf8', 0.58],
    ]);
    qSvg.appendChild(qDefs);

    const qOuterR = 8.15;
    const qOuterCirc = 2 * Math.PI * qOuterR;
    const qOuterTrack = s('circle', { class: 'q-outer-track', cx: '10', cy: '10', r: String(qOuterR) });
    const qOuterFill = s('circle', {
      class: 'q-outer-fill',
      cx: '10',
      cy: '10',
      r: String(qOuterR),
      stroke: 'var(--accent-neutral, #8a8f99)',
      'stroke-dasharray': qOuterCirc.toFixed(2),
      'stroke-dashoffset': qOuterCirc.toFixed(2),
      transform: 'rotate(-90 10 10)',
    });

    const qInnerBg = s('circle', { class: 'q-inner-bg', cx: '10', cy: '10', r: '5.95' });
    const qWaveGroup = s('g', { 'clip-path': 'url(#agy-quota-wave-clip)' });
    const qWaveBack = s('path', { class: 'wave-back', d: buildWavePath(16.2, 2.2), fill: 'var(--accent-neutral-soft, rgba(138, 143, 153, 0.24))' });
    const qWaveMid = s('path', { class: 'wave-mid', d: buildWavePath(16.0, 2.4), fill: 'url(#agy-q-grad-mid)' });
    const qWaveFront = s('path', { class: 'wave-front', d: buildWavePath(16.2, 2.6), fill: 'var(--accent-neutral, #8a8f99)' });
    const qWaveRibbon = s('path', { class: 'wave-ribbon', d: buildWaveRibbonPath(16.1, 2.5), stroke: '#bfdbfe' });
    qWaveGroup.appendChild(qWaveBack);
    qWaveGroup.appendChild(qWaveMid);
    qWaveGroup.appendChild(qWaveFront);
    qWaveGroup.appendChild(qWaveRibbon);
    const qInnerRim = s('circle', { class: 'q-inner-rim', cx: '10', cy: '10', r: '5.95' });

    qSvg.appendChild(qOuterTrack);
    qSvg.appendChild(qOuterFill);
    qSvg.appendChild(qInnerBg);
    qSvg.appendChild(qWaveGroup);
    qSvg.appendChild(qInnerRim);
    quotaBtn.appendChild(qSvg);

    group.appendChild(pill);
    group.appendChild(quotaBtn);
    ringShadow.appendChild(ringStyle);
    ringShadow.appendChild(group);

    refs.pill = pill;
    refs.ringFill = fill;
    refs.ringCirc = circ;
    refs.pctLabel = pctLabel;
    refs.quotaBtn = quotaBtn;
    refs.qOuterFill = qOuterFill;
    refs.qOuterCirc = qOuterCirc;
    refs.qWaveFront = qWaveFront;
    refs.qWaveMid = qWaveMid;
    refs.qWaveBack = qWaveBack;
    refs.qWaveRibbon = qWaveRibbon;
    refs.qGradFrontStops = qGradFrontStops;
    refs.qGradMidStops = qGradMidStops;
    refs.qGradBackStops = qGradBackStops;

    // 2. 上下文 6 大类详情浮卡宿主（纯上下文）
    popHostEl = document.createElement('div');
    popHostEl.id = POPOVER_ID;
    popShadow = popHostEl.attachShadow({ mode: 'open' });

    const popStyle = h('style', null, [
      ':host { all: initial; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif; }',
      '.card {',
      '  position: fixed; inset: auto; margin: 0; padding: 12px 14px;',
      '  width: 292px; box-sizing: border-box; border-radius: 14px;',
      '  background: var(--card-bg, #1e1f22); color: var(--card-fg, #e5e7eb);',
      '  border: 1px solid var(--card-border, rgba(255, 255, 255, 0.09));',
      '  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.22), 0 2px 6px rgba(0, 0, 0, 0.1);',
      '  font-size: 12px; line-height: 1.45; font-variant-numeric: tabular-nums;',
      '  opacity: 0; transform: translateY(4px); transition: opacity 120ms ease, transform 120ms ease;',
      '}',
      '.card.open { opacity: 1; transform: translateY(0); }',
      '.card::backdrop { display: none; }',
      '.header { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }',
      '.title { font-size: 12px; font-weight: 600; color: var(--card-fg-strong, #f8fafc); }',
      '.model-badge { font-size: 10.5px; padding: 1.5px 7px; border-radius: 999px; background: var(--badge-bg, rgba(148, 163, 184, 0.14)); color: var(--card-muted, #94a3b8); max-width: 145px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.hero { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 7px; }',
      '.hero-pct { font-size: 20px; font-weight: 650; letter-spacing: -0.02em; color: var(--card-fg-strong, #f8fafc); }',
      '.hero-nums { font-size: 11.5px; color: var(--card-muted, #94a3b8); }',
      '.bar { display: flex; width: 100%; height: 6px; border-radius: 999px; overflow: hidden; background: var(--bar-bg, rgba(148, 163, 184, 0.16)); margin-bottom: 11px; gap: 1px; }',
      '.bar-seg { height: 100%; transition: width 260ms ease; min-width: 0; }',
      '.list { display: flex; flex-direction: column; gap: 5px; }',
      '.row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }',
      '.row.zero { opacity: 0.42; }',
      '.row-left { display: flex; align-items: center; gap: 7px; min-width: 0; }',
      '.dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }',
      '.row-label { color: var(--card-fg, #e5e7eb); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 11.5px; }',
      '.row-val { display: flex; align-items: baseline; gap: 5px; flex-shrink: 0; font-size: 11.5px; }',
      '.row-tok { color: var(--card-fg-strong, #f8fafc); font-weight: 500; }',
      '.row-pct { color: var(--card-muted, #94a3b8); font-size: 10.5px; width: 38px; text-align: right; }',
      '.footer { margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--card-divider, rgba(255, 255, 255, 0.08)); display: flex; align-items: center; justify-content: space-between; font-size: 10.5px; color: var(--card-muted, #94a3b8); }',
      '.warn { margin-top: 7px; padding: 5px 8px; border-radius: 7px; background: rgba(245, 158, 11, 0.13); color: #f59e0b; font-size: 10.5px; display: none; }',
      '.warn.show { display: block; }',
    ].join('\\n'));

    popoverEl = h('div', { className: 'card', popover: 'manual' });

    const header = h('div', { className: 'header' });
    const titleEl = h('span', { className: 'title' }, '上下文窗口占用');
    const modelEl = h('span', { className: 'model-badge' }, '等待对话');
    header.appendChild(titleEl);
    header.appendChild(modelEl);

    const hero = h('div', { className: 'hero' });
    const heroPct = h('span', { className: 'hero-pct' }, '0%');
    const heroNums = h('span', { className: 'hero-nums' }, '0 / 512k');
    hero.appendChild(heroPct);
    hero.appendChild(heroNums);

    const barEl = h('div', { className: 'bar' });
    const listEl = h('div', { className: 'list' });

    const footer = h('div', { className: 'footer' });
    const footerLeft = h('span', null, '剩余 512k');
    const footerRight = h('span', null, '缓存命中 --');
    footer.appendChild(footerLeft);
    footer.appendChild(footerRight);

    const warnEl = h('div', { className: 'warn' }, '上下文占用较高，建议发送 /compact 压缩历史');

    popoverEl.appendChild(header);
    popoverEl.appendChild(hero);
    popoverEl.appendChild(barEl);
    popoverEl.appendChild(listEl);
    popoverEl.appendChild(footer);
    popoverEl.appendChild(warnEl);

    popShadow.appendChild(popStyle);
    popShadow.appendChild(popoverEl);

    refs.modelEl = modelEl;
    refs.heroPct = heroPct;
    refs.heroNums = heroNums;
    refs.barEl = barEl;
    refs.listEl = listEl;
    refs.footerLeft = footerLeft;
    refs.footerRight = footerRight;
    refs.warnEl = warnEl;

    // 3. 统一精简纯额度小浮层（顶栏展示刷新时间与同排弱化提示，次行分段 Tab 切换）
    quotaPopHostEl = document.createElement('div');
    quotaPopHostEl.id = QUOTA_POPOVER_ID;
    quotaPopShadow = quotaPopHostEl.attachShadow({ mode: 'open' });

    const qPopStyle = h('style', null, [
      ':host { all: initial; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif; }',
      '@keyframes agySpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }',
      '@keyframes agyPulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }',
      '.qpop {',
      '  position: fixed; inset: auto; margin: 0; padding: 10px 13px 12px;',
      '  width: 284px; box-sizing: border-box; border-radius: 14px; overflow: visible;',
      '  background: var(--qp-bg, #ffffff); color: var(--qp-fg, #374151);',
      '  border: 1px solid var(--qp-border, rgba(0, 0, 0, 0.09));',
      '  box-shadow: var(--qp-shadow, 0 10px 28px rgba(0, 0, 0, 0.11), 0 2px 6px rgba(0, 0, 0, 0.05));',
      '  font-size: 12px; line-height: 1.4; font-variant-numeric: tabular-nums;',
      '  opacity: 0; transform: translateY(4px); transition: opacity 130ms ease, transform 130ms ease;',
      '}',
      '.qpop.open { opacity: 1; transform: translateY(0); }',
      '.qpop::backdrop { display: none; }',
      /* 顶栏：左侧刷新时间 + 问号悬停提示，右侧刷新/关闭图标 */
      '.qp-topbar { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 7px; min-height: 22px; }',
      '.qp-sync { display: inline-flex; align-items: center; gap: 5px; min-width: 0; flex: 1; font-size: 11px; color: var(--qp-muted, #6b7280); overflow: visible; }',
      '.qp-sync-dot { width: 5px; height: 5px; border-radius: 50%; flex-shrink: 0; background: var(--qp-muted, #9ca3af); opacity: 0.5; transition: background-color 160ms ease, opacity 160ms ease; }',
      '.qp-sync-dot.fresh { background: var(--qp-dot-fresh, #8a8f99); opacity: 0.85; }',
      '.qp-sync-dot.syncing { background: var(--accent-neutral, #8a8f99); opacity: 1; animation: agyPulse 1.1s ease-in-out infinite; }',
      '.qp-sync-text { white-space: nowrap; flex-shrink: 0; }',
      '.qp-help-wrap { position: relative; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }',
      '.qp-help-icon {',
      '  display: inline-flex; align-items: center; justify-content: center;',
      '  width: 15px; height: 15px; border-radius: 999px;',
      '  color: var(--qp-muted, #9ca3af); opacity: 0.72; cursor: default;',
      '  transition: opacity 120ms ease, color 120ms ease;',
      '}',
      '.help-svg { width: 12.5px; height: 12.5px; display: block; }',
      '.qp-help-wrap:hover .qp-help-icon { opacity: 1; color: var(--qp-fg-strong, #111827); }',
      '.qp-help-tip {',
      '  position: absolute; left: 50%; bottom: calc(100% + 6px);',
      '  transform: translateX(-50%) translateY(2px);',
      '  padding: 4px 8px; border-radius: 7px;',
      '  background: var(--qp-fg-strong, #111827); color: var(--qp-bg, #ffffff);',
      '  font-size: 10.5px; line-height: 1.3; white-space: nowrap;',
      '  pointer-events: none; opacity: 0;',
      '  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.18);',
      '  transition: opacity 120ms ease, transform 120ms ease; z-index: 10;',
      '}',
      '.qp-help-wrap:hover .qp-help-tip { opacity: 1; transform: translateX(-50%) translateY(0); }',
      '.qp-actions { display: inline-flex; align-items: center; gap: 2px; flex-shrink: 0; }',
      '.qp-icon-btn {',
      '  position: relative;',
      '  display: inline-flex; align-items: center; justify-content: center;',
      '  width: 22px; height: 22px; padding: 0; border: none; border-radius: 6px;',
      '  background: transparent; color: var(--qp-muted, #6b7280); cursor: pointer;',
      '  transition: background-color 120ms ease, color 120ms ease, opacity 120ms ease;',
      '}',
      '.qp-icon-btn:hover { background: var(--qp-hover, rgba(0, 0, 0, 0.05)); color: var(--qp-fg-strong, #111827); }',
      '.qp-icon-btn:disabled { opacity: 0.55; cursor: wait; }',
      '.icon-svg { width: 13px; height: 13px; display: block; }',
      '.qp-icon-btn.spinning .icon-svg { animation: agySpin 0.85s linear infinite; }',
      '.pin-svg { transition: transform 160ms ease; }',
      '.qp-pin-btn.active { background: var(--qp-hover, rgba(0, 0, 0, 0.07)); color: var(--qp-fg-strong, #111827); }',
      '.qp-pin-btn.active .pin-svg { transform: rotate(-45deg); }',
      '.qp-pin-btn.active .pin-body { fill: currentColor; }',
      /* 分段 Tab 栏 */
      '.qp-tabs { display: flex; align-items: center; gap: 2px; padding: 2px; margin-bottom: 9px; border-radius: 9px; background: var(--qp-subtle, #f3f4f6); border: 1px solid var(--qp-border-soft, rgba(0, 0, 0, 0.05)); }',
      '.qp-tab { flex: 1; text-align: center; border: none; background: transparent; color: var(--qp-muted, #6b7280); font-size: 11px; font-weight: 500; padding: 3.5px 8px; border-radius: 7px; cursor: pointer; transition: all 120ms ease; white-space: nowrap; }',
      '.qp-tab:hover { color: var(--qp-fg-strong, #111827); }',
      '.qp-tab.active { background: var(--qp-tab-active, #ffffff); color: var(--qp-fg-strong, #111827); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08); }',
      /* 主体：展示当前 Tab 的 5h 与 7 天两张清爽微卡 */
      '.qp-body { display: flex; flex-direction: column; gap: 7px; }',
      '.qp-item {',
      '  display: flex; align-items: center; justify-content: space-between; gap: 10px;',
      '  padding: 8px 11px; border-radius: 10px;',
      '  background: var(--qp-subcard, #f8f9fa); border: 1px solid var(--qp-border-soft, rgba(0, 0, 0, 0.05));',
      '}',
      '.qp-item-left { min-width: 0; flex: 1; }',
      '.qp-item-k { font-size: 12px; font-weight: 550; color: var(--qp-fg-strong, #111827); line-height: 1.25; }',
      '.qp-item-sub { font-size: 10.5px; color: var(--qp-muted, #6b7280); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
      '.qp-item-right { display: flex; align-items: center; gap: 7px; flex-shrink: 0; }',
      '.qp-item-pct { font-size: 13px; font-weight: 600; color: var(--qp-fg-strong, #111827); min-width: 32px; text-align: right; }',
      '.q-ring { width: 20px; height: 20px; display: block; flex-shrink: 0; }',
      '.q-ring-track { fill: none; stroke: var(--qp-track, rgba(0, 0, 0, 0.09)); stroke-width: 2.4; }',
      '.q-ring-fill { fill: none; stroke-width: 2.4; stroke-linecap: round; transition: stroke-dashoffset 260ms ease, stroke 200ms ease; }',
      '.qp-empty { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 9px 10px; border-radius: 10px; background: var(--qp-subcard, #f8f9fa); font-size: 11.5px; color: var(--qp-muted, #6b7280); }',
      '.qp-sync-cta { border: none; border-radius: 999px; padding: 4px 10px; background: var(--qp-fg-strong, #111827); color: var(--qp-bg, #ffffff); font-size: 11px; font-weight: 500; cursor: pointer; flex-shrink: 0; }',
      '.qp-sync-cta:hover { opacity: 0.88; }',
      '.qp-note { margin-top: 6px; font-size: 10.5px; color: #d97706; display: none; }',
      '.qp-note.show { display: block; }',
    ].join('\\n'));

    quotaPopEl = h('div', { className: 'qpop', popover: 'manual', role: 'dialog', 'aria-label': '模型剩余额度' });

    const qpTopbar = h('div', { className: 'qp-topbar' });
    const qpSync = h('div', { className: 'qp-sync' });
    const qpSyncDot = h('span', { className: 'qp-sync-dot' });
    const qpSyncText = h('span', { className: 'qp-sync-text' }, '尚未刷新');
    const qpHelpWrap = h('span', { className: 'qp-help-wrap' });
    const qpHelpIcon = h('span', { className: 'qp-help-icon', 'aria-label': '悬停查看，点额度图标可以手动刷新' });
    qpHelpIcon.appendChild(createHelpIcon());
    const qpHelpTip = h('span', { className: 'qp-help-tip', role: 'tooltip' }, '悬停查看，点额度图标可以手动刷新');
    qpHelpWrap.appendChild(qpHelpIcon);
    qpHelpWrap.appendChild(qpHelpTip);
    qpSync.appendChild(qpSyncDot);
    qpSync.appendChild(qpSyncText);
    qpSync.appendChild(qpHelpWrap);

    const qpActions = h('div', { className: 'qp-actions' });
    const qpPinBtn = h('button', {
      className: 'qp-icon-btn qp-pin-btn',
      type: 'button',
      'aria-label': '固定浮层',
    });
    qpPinBtn.appendChild(createPinIcon());
    const qpRefreshBtn = h('button', {
      className: 'qp-icon-btn',
      type: 'button',
      'aria-label': '刷新额度',
    });
    qpRefreshBtn.appendChild(createRefreshIcon());
    qpActions.appendChild(qpPinBtn);
    qpActions.appendChild(qpRefreshBtn);

    qpTopbar.appendChild(qpSync);
    qpTopbar.appendChild(qpActions);

    const qpTabs = h('div', { className: 'qp-tabs' });
    const tabGemini = h('button', { className: 'qp-tab active', type: 'button' }, 'Gemini');
    const tabClaude = h('button', { className: 'qp-tab', type: 'button' }, 'Claude & GPT');
    qpTabs.appendChild(tabGemini);
    qpTabs.appendChild(tabClaude);

    const qpBody = h('div', { className: 'qp-body' });
    const qpNote = h('div', { className: 'qp-note' }, '');

    quotaPopEl.appendChild(qpTopbar);
    quotaPopEl.appendChild(qpTabs);
    quotaPopEl.appendChild(qpBody);
    quotaPopEl.appendChild(qpNote);

    quotaPopShadow.appendChild(qPopStyle);
    quotaPopShadow.appendChild(quotaPopEl);

    refs.qpTopbar = qpTopbar;
    refs.qpSyncDot = qpSyncDot;
    refs.qpSyncText = qpSyncText;
    refs.tabGemini = tabGemini;
    refs.tabClaude = tabClaude;
    refs.qpPinBtn = qpPinBtn;
    refs.qpRefreshBtn = qpRefreshBtn;
    refs.qpBody = qpBody;
    refs.qpNote = qpNote;

    // 绑定额度浮层内交互（仅点击图钉图标才固定/取消固定）
    qpPinBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      isQuotaPinned = !isQuotaPinned;
      renderQuotaOrb();
      renderQuotaPopover();
    });
    tabGemini.addEventListener('click', (e) => {
      e.stopPropagation();
      selectedQuotaGroup = 'gemini';
      renderQuotaOrb();
      renderQuotaPopover();
    });
    tabClaude.addEventListener('click', (e) => {
      e.stopPropagation();
      selectedQuotaGroup = 'claudeGpt';
      renderQuotaOrb();
      renderQuotaPopover();
    });
    qpRefreshBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      renderQuotaOrb();
      syncQuotaFromSettingsUi(true);
    });

    // 绑定上下文圆环事件（纯上下文：Hover 预览，Click 固定/收起）
    const openCtxPopover = () => {
      clearTimeout(hideCtxTimer);
      if (!isQuotaPinned) hideQuotaPopover();
      isHoveringCtx = true;
      showCtxPopover();
    };
    const scheduleCloseCtx = () => {
      clearTimeout(hideCtxTimer);
      hideCtxTimer = setTimeout(() => {
        isHoveringCtx = false;
        if (!isCtxPinned) {
          hideCtxPopover();
        }
      }, 160);
    };

    pill.addEventListener('mouseenter', openCtxPopover);
    pill.addEventListener('mouseleave', scheduleCloseCtx);
    pill.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!isQuotaPinned) hideQuotaPopover();
      isCtxPinned = !isCtxPinned;
      pill.classList.toggle('active', isCtxPinned);
      if (isCtxPinned) {
        showCtxPopover();
      } else {
        hideCtxPopover();
      }
    });
    popoverEl.addEventListener('mouseenter', () => {
      clearTimeout(hideCtxTimer);
      isHoveringCtx = true;
    });
    popoverEl.addEventListener('mouseleave', scheduleCloseCtx);

    // 绑定独立双层水球额度入口事件（Hover 秒出缓存小浮层，Click 定住该浮层并自动刷新）
    const openQuotaOnHover = () => {
      clearTimeout(hideQuotaTimer);
      if (!isCtxPinned) hideCtxPopover();
      isHoveringQuota = true;
      if (!isQuotaPinned) {
        selectedQuotaGroup = 'auto';
      }
      showQuotaPopover();
    };
    const scheduleCloseQuota = () => {
      clearTimeout(hideQuotaTimer);
      hideQuotaTimer = setTimeout(() => {
        isHoveringQuota = false;
        if (!isQuotaPinned) {
          hideQuotaPopover();
        }
      }, 160);
    };

    quotaBtn.addEventListener('mouseenter', openQuotaOnHover);
    quotaBtn.addEventListener('mouseleave', scheduleCloseQuota);
    quotaBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      togglePinnedQuotaPopover();
    });
    quotaPopEl.addEventListener('mouseenter', () => {
      clearTimeout(hideQuotaTimer);
      isHoveringQuota = true;
    });
    quotaPopEl.addEventListener('mouseleave', scheduleCloseQuota);
  }

  /** 应用 Antigravity 深浅主题变量 */
  function applyTheme() {
    if (!hostEl || !popHostEl || !quotaPopHostEl) return;
    const dark = detectDarkTheme();
    if (dark) {
      hostEl.style.setProperty('--fg', 'rgba(226, 232, 240, 0.78)');
      hostEl.style.setProperty('--fg-strong', '#f8fafc');
      hostEl.style.setProperty('--hover-bg', 'rgba(148, 163, 184, 0.16)');
      hostEl.style.setProperty('--track', 'rgba(161, 161, 170, 0.20)');
      hostEl.style.setProperty('--accent-neutral', '#8d929c');
      hostEl.style.setProperty('--accent-neutral-soft', 'rgba(141, 146, 156, 0.26)');
      hostEl.style.setProperty('--q-inner-bg', 'rgba(161, 161, 170, 0.10)');
      hostEl.style.setProperty('--q-inner-rim', 'rgba(255, 255, 255, 0.10)');

      popHostEl.style.setProperty('--card-bg', '#1e1f22');
      popHostEl.style.setProperty('--card-fg', '#d1d5db');
      popHostEl.style.setProperty('--card-fg-strong', '#f8fafc');
      popHostEl.style.setProperty('--card-muted', '#94a3b8');
      popHostEl.style.setProperty('--card-border', 'rgba(255, 255, 255, 0.09)');
      popHostEl.style.setProperty('--card-divider', 'rgba(255, 255, 255, 0.08)');
      popHostEl.style.setProperty('--badge-bg', 'rgba(255, 255, 255, 0.08)');
      popHostEl.style.setProperty('--bar-bg', 'rgba(255, 255, 255, 0.12)');

      quotaPopHostEl.style.setProperty('--qp-bg', '#1e1f22');
      quotaPopHostEl.style.setProperty('--qp-subcard', '#26272b');
      quotaPopHostEl.style.setProperty('--qp-subtle', '#2b2d31');
      quotaPopHostEl.style.setProperty('--qp-tab-active', '#3a3c42');
      quotaPopHostEl.style.setProperty('--qp-fg', '#d1d5db');
      quotaPopHostEl.style.setProperty('--qp-fg-strong', '#f3f4f6');
      quotaPopHostEl.style.setProperty('--qp-muted', '#9ca3af');
      quotaPopHostEl.style.setProperty('--qp-border', 'rgba(255, 255, 255, 0.1)');
      quotaPopHostEl.style.setProperty('--qp-border-soft', 'rgba(255, 255, 255, 0.06)');
      quotaPopHostEl.style.setProperty('--qp-divider', 'rgba(255, 255, 255, 0.08)');
      quotaPopHostEl.style.setProperty('--qp-hover', 'rgba(255, 255, 255, 0.08)');
      quotaPopHostEl.style.setProperty('--qp-track', 'rgba(255, 255, 255, 0.11)');
      quotaPopHostEl.style.setProperty('--accent-neutral', '#8d929c');
      quotaPopHostEl.style.setProperty('--qp-dot-fresh', '#8d929c');
      quotaPopHostEl.style.setProperty('--qp-shadow', '0 10px 30px rgba(0, 0, 0, 0.4), 0 2px 6px rgba(0, 0, 0, 0.2)');
    } else {
      hostEl.style.setProperty('--fg', '#52525b');
      hostEl.style.setProperty('--fg-strong', '#18181b');
      hostEl.style.setProperty('--hover-bg', 'rgba(15, 23, 42, 0.07)');
      hostEl.style.setProperty('--track', 'rgba(24, 24, 27, 0.10)');
      hostEl.style.setProperty('--accent-neutral', '#8a8f99');
      hostEl.style.setProperty('--accent-neutral-soft', 'rgba(138, 143, 153, 0.24)');
      hostEl.style.setProperty('--q-inner-bg', 'rgba(24, 24, 27, 0.04)');
      hostEl.style.setProperty('--q-inner-rim', 'rgba(24, 24, 27, 0.09)');

      popHostEl.style.setProperty('--card-bg', '#ffffff');
      popHostEl.style.setProperty('--card-fg', '#374151');
      popHostEl.style.setProperty('--card-fg-strong', '#111827');
      popHostEl.style.setProperty('--card-muted', '#6b7280');
      popHostEl.style.setProperty('--card-border', 'rgba(0, 0, 0, 0.09)');
      popHostEl.style.setProperty('--card-divider', 'rgba(0, 0, 0, 0.06)');
      popHostEl.style.setProperty('--badge-bg', '#f3f4f6');
      popHostEl.style.setProperty('--bar-bg', 'rgba(0, 0, 0, 0.08)');

      quotaPopHostEl.style.setProperty('--qp-bg', '#ffffff');
      quotaPopHostEl.style.setProperty('--qp-subcard', '#f8f9fa');
      quotaPopHostEl.style.setProperty('--qp-subtle', '#f3f4f6');
      quotaPopHostEl.style.setProperty('--qp-tab-active', '#ffffff');
      quotaPopHostEl.style.setProperty('--qp-fg', '#374151');
      quotaPopHostEl.style.setProperty('--qp-fg-strong', '#111827');
      quotaPopHostEl.style.setProperty('--qp-muted', '#6b7280');
      quotaPopHostEl.style.setProperty('--qp-border', 'rgba(0, 0, 0, 0.09)');
      quotaPopHostEl.style.setProperty('--qp-border-soft', 'rgba(0, 0, 0, 0.06)');
      quotaPopHostEl.style.setProperty('--qp-divider', 'rgba(0, 0, 0, 0.06)');
      quotaPopHostEl.style.setProperty('--qp-hover', 'rgba(0, 0, 0, 0.05)');
      quotaPopHostEl.style.setProperty('--qp-track', 'rgba(0, 0, 0, 0.07)');
      quotaPopHostEl.style.setProperty('--accent-neutral', '#8a8f99');
      quotaPopHostEl.style.setProperty('--qp-dot-fresh', '#8a8f99');
      quotaPopHostEl.style.setProperty('--qp-shadow', '0 10px 28px rgba(0, 0, 0, 0.11), 0 2px 6px rgba(0, 0, 0, 0.05)');
    }
  }

  /** 将浮卡定位在指定锚点元素的正上方并防溢出夹紧 */
  function positionCardAbove(anchorEl, cardEl, fallbackW, fallbackH) {
    if (!anchorEl || !cardEl || !hostEl || !hostEl.isConnected) return;
    const anchor = anchorEl.getBoundingClientRect();
    const cardW = cardEl.offsetWidth || fallbackW;
    const cardH = cardEl.offsetHeight || fallbackH;
    const margin = 10;

    let left = anchor.left + anchor.width / 2 - cardW / 2;
    left = Math.max(margin, Math.min(window.innerWidth - cardW - margin, left));

    let top = anchor.top - cardH - 10;
    if (top < margin) {
      top = Math.min(window.innerHeight - cardH - margin, anchor.bottom + 10);
    }

    cardEl.style.left = Math.round(left) + 'px';
    cardEl.style.top = Math.round(top) + 'px';
  }

  function positionCtxPopover() {
    positionCardAbove(refs.pill || hostEl, popoverEl, 292, 260);
  }

  function positionQuotaPopover() {
    positionCardAbove(refs.quotaBtn || hostEl, quotaPopEl, 284, 178);
  }

  /** 定位聊天输入框外框矩形（供空白新对话居中检测使用） */
  function findComposerBoxRect() {
    if (!hostEl || !hostEl.isConnected) return null;
    let cur = hostEl.parentElement;
    let fallbackRect = null;
    const maxW = window.innerWidth - 16;

    for (let depth = 0; depth < 8 && cur && cur !== document.body; depth++, cur = cur.parentElement) {
      const r = cur.getBoundingClientRect();
      if (r.width < 260 || r.width > maxW || r.height < 42 || r.height > 420) continue;

      const hasEditor = Boolean(cur.querySelector('[contenteditable="true"], textarea'));
      if (hasEditor) {
        fallbackRect = fallbackRect || r;
        const st = getComputedStyle(cur);
        const radius = parseFloat(st.borderTopLeftRadius || '0');
        const hasBorder = parseFloat(st.borderTopWidth || '0') >= 0.5 || st.boxShadow !== 'none';
        const hasBg = st.backgroundColor && st.backgroundColor !== 'rgba(0, 0, 0, 0)' && st.backgroundColor !== 'transparent';
        if (radius >= 10 && (hasBorder || hasBg)) {
          return r;
        }
      }
    }
    return fallbackRect || hostEl.getBoundingClientRect();
  }

  function showCtxPopover() {
    if (!popoverEl || !popHostEl) return;
    if (!popHostEl.isConnected && document.body) {
      document.body.appendChild(popHostEl);
    }
    applyTheme();
    try {
      if (!popoverEl.matches(':popover-open')) {
        popoverEl.showPopover();
      }
    } catch (_) {
      popoverEl.style.display = 'block';
    }
    positionCtxPopover();
    requestAnimationFrame(() => {
      positionCtxPopover();
      popoverEl.classList.add('open');
    });
  }

  function hideCtxPopover() {
    if (!popoverEl) return;
    popoverEl.classList.remove('open');
    try {
      if (popoverEl.matches(':popover-open')) {
        popoverEl.hidePopover();
      }
    } catch (_) {
      popoverEl.style.display = 'none';
    }
  }

  function showQuotaPopover() {
    if (!quotaPopEl || !quotaPopHostEl) return;
    if (!quotaPopHostEl.isConnected && document.body) {
      document.body.appendChild(quotaPopHostEl);
    }
    renderQuotaPopover();
    try {
      if (!quotaPopEl.matches(':popover-open')) {
        quotaPopEl.showPopover();
      }
    } catch (_) {
      quotaPopEl.style.display = 'block';
    }
    positionQuotaPopover();
    requestAnimationFrame(() => {
      positionQuotaPopover();
      quotaPopEl.classList.add('open');
    });
  }

  function hideQuotaPopover() {
    if (!quotaPopEl) return;
    quotaPopEl.classList.remove('open');
    try {
      if (quotaPopEl.matches(':popover-open')) {
        quotaPopEl.hidePopover();
      }
    } catch (_) {
      quotaPopEl.style.display = 'none';
    }
  }

  /** 彻底关闭额度浮层（同时解除定住态） */
  function closeQuotaPopover() {
    isQuotaPinned = false;
    isHoveringQuota = false;
    renderQuotaOrb();
    hideQuotaPopover();
  }

  /** 点击水球图标或按快捷键：展开浮层并刷新额度（不自动固定，需点浮层内图钉固定）；若已固定则收起 */
  function togglePinnedQuotaPopover() {
    ensureRingElements();
    if (isQuotaPinned) {
      closeQuotaPopover();
      return;
    }
    if (!isCtxPinned) hideCtxPopover();
    selectedQuotaGroup = 'auto';
    renderQuotaOrb();
    showQuotaPopover();
    syncQuotaFromSettingsUi(false);
  }

  /** 根据当前选中的模型决定默认优先展示 Gemini 还是 Claude/GPT 配额池 */
  function resolveModelQuotaGroup() {
    const modelStr = String(lastUiModel || (latestData && latestData.modelLabel) || '');
    if (/claude|gpt|opus|sonnet|haiku|o[134]/i.test(modelStr)) {
      return 'claudeGpt';
    }
    return 'gemini';
  }

  function resolveActiveTabGroup() {
    if (selectedQuotaGroup === 'gemini' || selectedQuotaGroup === 'claudeGpt') {
      return selectedQuotaGroup;
    }
    return resolveModelQuotaGroup();
  }

  /** 渲染输入框旁的双层水球额度图标（外圈 7 天环 + 间隙 + 内圆 5h 液体波浪） */
  function renderQuotaOrb() {
    if (!refs.quotaBtn || !refs.qOuterFill || !refs.qWaveFront || !refs.qWaveBack) return;
    refs.quotaBtn.classList.toggle('syncing', isSyncingQuota);
    refs.quotaBtn.classList.toggle('active', isQuotaPinned);

    const groupKey = resolveModelQuotaGroup();
    const groupData = cachedQuota ? (cachedQuota[groupKey] || cachedQuota.gemini || cachedQuota.claudeGpt) : null;

    if (!groupData || (!groupData.weekly && !groupData.fiveHour)) {
      refs.qOuterFill.setAttribute('stroke', 'var(--accent-neutral, #8a8f99)');
      refs.qOuterFill.setAttribute('stroke-dasharray', '2.5 3');
      refs.qOuterFill.setAttribute('stroke-dashoffset', '0');
      refs.qWaveFront.setAttribute('d', buildWavePath(11.4, 2.2));
      refs.qWaveFront.setAttribute('fill', 'var(--accent-neutral-soft, rgba(138, 143, 153, 0.24))');
      refs.qWaveBack.setAttribute('d', buildWavePath(11.8, 1.9));
      refs.qWaveBack.setAttribute('fill', 'var(--q-inner-bg, rgba(138, 143, 153, 0.12))');
      refs.quotaBtn.removeAttribute('title');
      refs.quotaBtn.setAttribute('aria-label', '模型额度（未同步），点击定住并刷新');
      return;
    }

    const weeklyRem = groupData.weekly ? Math.max(0, Math.min(100, Number(groupData.weekly.remaining))) : 0;
    const fiveRem = groupData.fiveHour ? Math.max(0, Math.min(100, Number(groupData.fiveHour.remaining))) : 0;

    // 1. 外圈：7 天周额度圆环
    const outerColor = getQuotaColor(weeklyRem);
    const outerOffset = refs.qOuterCirc * (1 - weeklyRem / 100);
    refs.qOuterFill.setAttribute('stroke', outerColor);
    refs.qOuterFill.setAttribute('stroke-dasharray', refs.qOuterCirc.toFixed(2));
    refs.qOuterFill.setAttribute('stroke-dashoffset', outerOffset.toFixed(2));

    // 2. 内圆：5 小时液体波浪水位（viewBox 20×20，内圆 y∈[4.2, 15.8]；满额亦留 ~18% 顶部呼吸区使液面波浪清晰可见）
    let levelY;
    if (fiveRem >= 99) levelY = 6.3;
    else if (fiveRem <= 1) levelY = 16.2;
    else levelY = 14.6 - (fiveRem / 100) * 8.2;

    const ampFront = fiveRem <= 1 ? 0.6 : 2.6;
    const ampBack = fiveRem <= 1 ? 0.45 : 2.2;

    refs.qWaveFront.setAttribute('d', buildWavePath(levelY, ampFront));
    refs.qWaveFront.setAttribute('fill', getQuotaColor(fiveRem));
    refs.qWaveBack.setAttribute('d', buildWavePath(levelY + 0.45, ampBack));
    refs.qWaveBack.setAttribute('fill', getQuotaWaveBackColor(fiveRem));

    // 更新 hover 层叠流体渐变色与中层/高光丝带路径（跟随 5h 额度对应色系）
    const pal = getQuotaGradientPalette(fiveRem);
    if (refs.qGradFrontStops) {
      refs.qGradFrontStops[0].setAttribute('stop-color', pal.c1);
      refs.qGradFrontStops[1].setAttribute('stop-color', pal.c2);
      refs.qGradFrontStops[2].setAttribute('stop-color', pal.c3);
    }
    if (refs.qGradMidStops) {
      refs.qGradMidStops[0].setAttribute('stop-color', pal.c3);
      refs.qGradMidStops[1].setAttribute('stop-color', pal.c1);
      refs.qGradMidStops[2].setAttribute('stop-color', pal.c2);
    }
    if (refs.qGradBackStops) {
      refs.qGradBackStops[0].setAttribute('stop-color', pal.c2);
      refs.qGradBackStops[1].setAttribute('stop-color', pal.c3);
    }
    if (refs.qWaveMid) {
      refs.qWaveMid.setAttribute('d', buildWavePath(levelY + 0.15, Math.max(0.5, ampFront * 0.92)));
    }
    if (refs.qWaveRibbon) {
      refs.qWaveRibbon.setAttribute('d', buildWaveRibbonPath(levelY - 0.1, Math.max(0.45, ampFront * 0.96)));
      refs.qWaveRibbon.setAttribute('stroke', pal.ribbon);
    }

    const groupName = groupKey === 'gemini' ? 'Gemini' : 'Claude & GPT';
    refs.quotaBtn.removeAttribute('title');
    refs.quotaBtn.setAttribute(
      'aria-label',
      groupName + ' 额度：5 小时剩余 ' + fiveRem + '%，7 天剩余 ' + weeklyRem + '%（点击定住并刷新）'
    );
  }

  /** 渲染统一精简纯额度浮层（Hover 与 Click 定住共用） */
  function renderQuotaPopover() {
    if (!quotaPopEl || !refs.qpBody) return;
    applyTheme();

    quotaPopEl.classList.toggle('pinned', isQuotaPinned);
    if (refs.qpPinBtn) {
      refs.qpPinBtn.classList.toggle('active', isQuotaPinned);
      refs.qpPinBtn.setAttribute('aria-label', isQuotaPinned ? '取消固定' : '固定浮层');
    }
    const activeGroup = resolveActiveTabGroup();
    refs.tabGemini.classList.toggle('active', activeGroup === 'gemini');
    refs.tabClaude.classList.toggle('active', activeGroup === 'claudeGpt');
    refs.qpRefreshBtn.disabled = isSyncingQuota;
    refs.qpRefreshBtn.classList.toggle('spinning', isSyncingQuota);

    // 顶栏刷新时间与状态点
    if (refs.qpSyncText) {
      refs.qpSyncText.textContent = isSyncingQuota
        ? '正在刷新额度...'
        : formatSyncLabel(cachedQuota?.capturedAt);
    }
    if (refs.qpSyncDot) {
      refs.qpSyncDot.classList.toggle('syncing', isSyncingQuota);
      refs.qpSyncDot.classList.toggle('fresh', !isSyncingQuota && Boolean(cachedQuota?.capturedAt));
    }

    refs.qpRefreshBtn.setAttribute(
      'aria-label',
      isSyncingQuota ? '正在刷新额度' : '刷新额度'
    );

    refs.qpBody.replaceChildren();
    const groupData = cachedQuota ? (cachedQuota[activeGroup] || cachedQuota.gemini || cachedQuota.claudeGpt) : null;

    if (groupData && (groupData.fiveHour || groupData.weekly)) {
      const appendItem = (label, entry, isWeekly) => {
        const item = h('div', { className: 'qp-item' });
        const left = h('div', { className: 'qp-item-left' });
        left.appendChild(h('div', { className: 'qp-item-k' }, label));
        const resetLbl = formatResetLabel(entry, isWeekly);
        const sub = !entry
          ? '重置时间：--'
          : (resetLbl
              ? '重置时间：' + resetLbl
              : (Number(entry.remaining) >= 100 ? '重置时间：使用后开始计时' : '重置时间：--'));
        left.appendChild(h('div', { className: 'qp-item-sub' }, sub));

        const right = h('div', { className: 'qp-item-right' });
        const rem = entry ? Math.max(0, Math.min(100, Number(entry.remaining))) : 0;
        right.appendChild(h('span', { className: 'qp-item-pct' }, entry ? (rem + '%') : '--'));
        right.appendChild(createQuotaRingSvg(rem));

        item.appendChild(left);
        item.appendChild(right);
        refs.qpBody.appendChild(item);
      };

      appendItem('5 小时剩余限额', groupData.fiveHour, false);
      appendItem('7 天剩余限额', groupData.weekly, true);
    } else {
      const emptyBox = h('div', { className: 'qp-empty' });
      emptyBox.appendChild(h('span', null, isSyncingQuota ? '正在同步官方额度...' : '暂无缓存额度'));
      const cta = h('button', { className: 'qp-sync-cta', type: 'button' }, isSyncingQuota ? '同步中...' : '同步额度');
      cta.disabled = isSyncingQuota;
      cta.addEventListener('click', (e) => {
        e.stopPropagation();
        isQuotaPinned = true;
        renderQuotaOrb();
        syncQuotaFromSettingsUi(true);
      });
      emptyBox.appendChild(cta);
      refs.qpBody.appendChild(emptyBox);
    }

    if (quotaSyncNote) {
      refs.qpNote.textContent = quotaSyncNote;
      refs.qpNote.classList.add('show');
    } else {
      refs.qpNote.classList.remove('show');
    }

    if (isHoveringQuota || isQuotaPinned) {
      requestAnimationFrame(positionQuotaPopover);
    }
  }

  /** 将最新上下文快照渲染到上下文圆环与详情卡，并同步刷新额度水球图标 */
  function renderData(data) {
    if (!data || !refs.ringFill) return;
    applyTheme();

    const pct = Math.max(0, Math.min(100, Number(data.percent || 0)));
    const color = getRingColor(pct);
    const offset = refs.ringCirc * (1 - pct / 100);

    refs.ringFill.setAttribute('stroke', color);
    refs.ringFill.setAttribute('stroke-dashoffset', offset.toFixed(2));
    refs.pctLabel.textContent = (pct >= 10 ? Math.round(pct) : pct.toFixed(pct > 0 && pct < 1 ? 1 : 0)) + '%';

    refs.modelEl.textContent = data.modelLabel || '等待对话';
    refs.heroPct.textContent = pct.toFixed(1) + '%';
    refs.heroPct.style.color = pct >= 60 ? color : '';
    refs.heroNums.textContent = fmtTokens(data.usedTokens) + ' / ' + fmtTokens(data.windowLimit) + ' tokens';

    refs.barEl.replaceChildren();
    const cats = Array.isArray(data.categories) ? data.categories : [];
    for (const c of cats) {
      const w = Number(c.percentOfWindow || 0);
      if (w <= 0) continue;
      const seg = h('div', { className: 'bar-seg' });
      seg.style.width = Math.max(0.8, w) + '%';
      seg.style.backgroundColor = c.color || '#38bdf8';
      refs.barEl.appendChild(seg);
    }

    refs.listEl.replaceChildren();
    for (const c of cats) {
      const tok = Number(c.tokens || 0);
      const row = h('div', { className: tok > 0 ? 'row' : 'row zero' });
      const left = h('div', { className: 'row-left' });
      const dot = h('span', { className: 'dot' });
      dot.style.backgroundColor = c.color || '#94a3b8';
      const label = h('span', { className: 'row-label' }, c.label);
      left.appendChild(dot);
      left.appendChild(label);

      const val = h('div', { className: 'row-val' });
      const tokSpan = h('span', { className: 'row-tok' }, fmtTokens(tok));
      const pctSpan = h('span', { className: 'row-pct' }, Number(c.percentOfWindow || 0).toFixed(1) + '%');
      val.appendChild(tokSpan);
      val.appendChild(pctSpan);

      row.appendChild(left);
      row.appendChild(val);
      refs.listEl.appendChild(row);
    }

    refs.footerLeft.textContent = '剩余 ' + fmtTokens(data.freeTokens) + (data.compacted ? ' · 已压缩' : '');
    refs.footerRight.textContent = data.hasData ? ('缓存命中 ' + (data.cacheHitRate || 0) + '%') : '新对话';

    if (pct >= 75) refs.warnEl.classList.add('show');
    else refs.warnEl.classList.remove('show');

    if (isHoveringCtx || isCtxPinned) positionCtxPopover();
    refreshAllQuotaViews();

    // 当检测到上下文消耗发生变化时，自动防抖静默刷新一次额度（60 秒冷却，避免频繁拉起设置页）
    const curUsed = Number(data.usedTokens || 0);
    if (lastSeenUsedTokens !== null && curUsed > 0 && curUsed !== lastSeenUsedTokens) {
      const now = Date.now();
      if (!isSyncingQuota && now - lastAutoQuotaSyncAt > 60000 && !findVisibleSettingsDialog(false)) {
        clearTimeout(autoQuotaSyncTimer);
        autoQuotaSyncTimer = setTimeout(() => {
          autoQuotaSyncTimer = null;
          if (!isSyncingQuota && !findVisibleSettingsDialog(false)) {
            lastAutoQuotaSyncAt = Date.now();
            syncQuotaFromSettingsUi(false);
          }
        }, 1500);
      }
    }
    if (curUsed > 0) {
      lastSeenUsedTokens = curUsed;
    }
  }

  /** 寻找聊天输入框底部锚点 */
  function findComposerAnchor() {
    const permBtns = Array.from(document.querySelectorAll('[data-testid="permissions-selector-trigger"]'));
    const validPerm = permBtns.filter((el) => {
      if (!isVisible(el)) return false;
      if (el.closest('[data-testid="input-box-bottom-toolbar"]')) return false;
      return true;
    });
    if (validPerm.length > 0) {
      const active = document.activeElement;
      const focusedMatch = active && validPerm.find((b) => {
        const form = b.closest('form, [role="region"], section, main');
        return form && form.contains(active);
      });
      const target = focusedMatch || validPerm[validPerm.length - 1];
      return { parent: target.parentElement, before: target };
    }

    const editors = Array.from(document.querySelectorAll('[contenteditable="true"], textarea')).filter((el) => {
      if (!isVisible(el)) return false;
      const r = el.getBoundingClientRect();
      return r.top > 120 && r.width > 180;
    });
    if (editors.length > 0) {
      const editor = editors[editors.length - 1];
      let container = editor.parentElement;
      for (let depth = 0; depth < 6 && container; depth++, container = container.parentElement) {
        const sendBtn = container.querySelector(
          'button[type="submit"], button[aria-label*="Send" i], button[aria-label*="发送"], button[aria-label*="Stop" i], button[aria-label*="停止"]'
        );
        if (sendBtn && isVisible(sendBtn) && sendBtn.parentElement && !sendBtn.closest('[data-testid="input-box-bottom-toolbar"]')) {
          return { parent: sendBtn.parentElement, before: sendBtn };
        }
      }
    }

    return null;
  }

  /** 确保双入口始终正确挂载在当前活跃聊天输入框旁 */
  function ensureMounted() {
    ensureRingElements();
    if (!popHostEl.isConnected && document.body) {
      document.body.appendChild(popHostEl);
    }
    if (!quotaPopHostEl.isConnected && document.body) {
      document.body.appendChild(quotaPopHostEl);
    }

    const anchor = findComposerAnchor();
    if (!anchor || !anchor.parent) return false;

    if (hostEl.parentElement !== anchor.parent || hostEl.nextSibling !== anchor.before) {
      try {
        anchor.parent.insertBefore(hostEl, anchor.before);
      } catch (_) {
        return false;
      }
    }
    // 自动同步右侧原生按钮的字号与字重，使百分比文字与输入框内其他文字完全一致
    try {
      if (anchor.before && anchor.before.nodeType === 1) {
        const refStyle = getComputedStyle(anchor.before);
        if (refStyle.fontSize) hostEl.style.setProperty('--pill-font-size', refStyle.fontSize);
        if (refStyle.fontWeight) hostEl.style.setProperty('--pill-font-weight', refStyle.fontWeight);
      }
    } catch (_) {}
    applyTheme();
    return true;
  }

  /** 精准探测当前窗口主聊天画布正在展示的对话 UUID 及来源 */
  function detectActiveConversation() {
    const fromUrl = (location.href || '').match(UUID_RE);
    if (fromUrl) return { id: fromUrl[0], source: 'url' };

    let cur = (hostEl && hostEl.isConnected && hostEl.parentElement) || findComposerAnchor()?.parent || null;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (cur.matches && cur.matches('aside, nav')) break;
      const v =
        cur.getAttribute?.('data-conversation-id') ||
        cur.getAttribute?.('data-active-conversation-id') ||
        '';
      const m = v.match(UUID_RE);
      if (m) return { id: m[0], source: 'composer-ancestor' };
      cur = cur.parentElement;
    }

    const mainRoots = document.querySelectorAll('main, [role="main"]');
    for (const root of mainRoots) {
      if (!isVisible(root)) continue;
      const els = root.querySelectorAll('[data-conversation-id], [data-active-conversation-id]');
      for (const el of els) {
        if (!isVisible(el)) continue;
        if (el.closest('aside, nav')) continue;
        const v = el.getAttribute('data-conversation-id') || el.getAttribute('data-active-conversation-id') || '';
        const m = v.match(UUID_RE);
        if (m) return { id: m[0], source: 'main-canvas' };
      }
    }

    const activeNavs = document.querySelectorAll(
      '[aria-current="page"], [data-active="true"], [aria-selected="true"]'
    );
    for (const el of activeNavs) {
      if (!isVisible(el)) continue;
      const v =
        el.getAttribute('data-conversation-id') ||
        el.getAttribute('href') ||
        el.querySelector?.('[href], [data-conversation-id]')?.getAttribute?.('href') ||
        el.querySelector?.('[data-conversation-id]')?.getAttribute?.('data-conversation-id') ||
        '';
      const m = v.match(UUID_RE);
      if (m) return { id: m[0], source: 'sidebar-active' };
    }

    return { id: null, source: 'blank-new' };
  }

  /** 探测主窗口顶部标题栏中的当前对话标题 */
  function detectHeaderTitle() {
    let sidebarRight = 0;
    const aside = document.querySelector('aside, [data-testid*="sidebar" i]');
    if (aside && isVisible(aside)) {
      const ar = aside.getBoundingClientRect();
      if (ar.left <= 20 && ar.width >= 140 && ar.width <= 460) {
        sidebarRight = ar.right;
      }
    }

    const IGNORE_HEADER_RE = /^(open ide|open|ide|new conversation|new chat|automations|customizations|settings|antigravity|this computer|search|back|forward|share|close|menu|more|history|projects|pinned conversations|not in project|conversations|新对话|新建对话|设置)$/i;

    const candidates = [];
    const nodes = document.querySelectorAll('header *, [role="banner"] *, h1, h2, h3, span, div, button, p');
    for (const el of nodes) {
      if (!isVisible(el)) continue;
      if (hostEl && (el === hostEl || hostEl.contains(el))) continue;
      if (quotaPopHostEl && (el === quotaPopHostEl || quotaPopHostEl.contains(el))) continue;
      if (el.closest('aside, nav, [role="dialog"], [aria-modal="true"]')) continue;

      const r = el.getBoundingClientRect();
      if (r.top < 0 || r.bottom > 66 || r.height > 40 || r.height < 12) continue;
      if (r.left < sidebarRight - 4 || r.right > window.innerWidth - 80) continue;
      if (r.width < 16 || r.width > 680) continue;
      if (el.children.length > 2) continue;

      const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (txt.length < 2 || txt.length > 90) continue;
      if (IGNORE_HEADER_RE.test(txt)) continue;
      if (/^[\\s\\W_]+$/.test(txt) || /^[\\d.,]+\\s*[kKmMbB%]?$/.test(txt)) continue;

      candidates.push({ txt, left: r.left, depth: el.children.length });
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => (a.depth - b.depth) || (a.left - b.left));
      return candidates[0].txt;
    }

    const docTitle = String(document.title || '').replace(/\\s+/g, ' ').trim();
    if (docTitle && docTitle.length >= 2 && !IGNORE_HEADER_RE.test(docTitle)) {
      return docTitle.replace(/\\s*[-—|]\\s*Antigravity\\s*$/i, '').trim() || null;
    }
    return null;
  }

  /** 判定当前聊天窗口是否处于新建空白对话 */
  function detectBlankNewChat(convId, headerTitle) {
    const box = findComposerBoxRect();
    const isCenteredComposer = Boolean(
      box &&
      box.height >= 40 &&
      window.innerHeight >= 480 &&
      (window.innerHeight - box.bottom) > 140
    );
    if (isCenteredComposer) return true;

    if (convId) return false;

    const cleanTitle = String(headerTitle || '').trim();
    if (!cleanTitle || /^(new conversation|new chat|start a new conversation|新对话|新建对话)$/i.test(cleanTitle)) {
      return true;
    }
    return false;
  }

  /** 探测聊天输入框工具栏中当前选中的模型名称 */
  function detectSelectedModel() {
    const startParent = (hostEl && hostEl.isConnected && hostEl.parentElement) || findComposerAnchor()?.parent || null;

    const inspectContainer = (root) => {
      if (!root) return null;
      const btns = Array.from(root.querySelectorAll('button, [role="button"], [role="combobox"]'));
      let fallbackMatch = null;
      for (const el of btns) {
        if (!isVisible(el)) continue;
        if (hostEl && (el === hostEl || hostEl.contains(el))) continue;
        if (el.matches('[data-testid="permissions-selector-trigger"]')) continue;
        if (el.closest('[data-testid="input-box-bottom-toolbar"]')) continue;

        const rect = el.getBoundingClientRect();
        if (rect.height > 48 || rect.width > 340) continue;

        const text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
        if (text.length < 3 || text.length > 64) continue;

        const metaAttr = (
          (el.getAttribute('data-testid') || '') +
          ' ' +
          (el.getAttribute('aria-label') || '') +
          ' ' +
          (el.getAttribute('title') || '')
        ).toLowerCase();

        const isModelAttr = metaAttr.includes('model') || metaAttr.includes('模型');
        const isModelText = MODEL_TEXT_RE.test(text);

        if (isModelAttr && isModelText) return text;
        if (isModelAttr && !/^(model|models|模型|选择模型)$/i.test(text)) {
          fallbackMatch = fallbackMatch || text;
        } else if (isModelText) {
          fallbackMatch = fallbackMatch || text;
        }
      }
      return fallbackMatch;
    };

    let container = startParent;
    for (let depth = 0; depth < 5 && container && container !== document.body; depth++, container = container.parentElement) {
      const rect = container.getBoundingClientRect();
      if (rect.height > 420) break;
      const found = inspectContainer(container);
      if (found) return found;
    }

    const explicitBtns = Array.from(
      document.querySelectorAll('[data-testid*="model" i], [aria-label*="model" i], [aria-label*="模型"]')
    );
    for (let i = explicitBtns.length - 1; i >= 0; i--) {
      const el = explicitBtns[i];
      if (!isVisible(el)) continue;
      if (hostEl && (el === hostEl || hostEl.contains(el))) continue;
      const rect = el.getBoundingClientRect();
      if (rect.top < 100 || rect.height > 48) continue;
      const text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (text.length >= 3 && text.length <= 64 && MODEL_TEXT_RE.test(text)) {
        return text;
      }
    }

    return null;
  }

  /** 检测界面模型切换与被动捕获 Settings → Models 额度 */
  function syncModelAndQuotaFromUi() {
    const uiModel = detectSelectedModel();
    if (uiModel && uiModel !== lastUiModel) {
      lastUiModel = uiModel;
      if (latestData) {
        renderData(applyLocalModelOverride(latestData, uiModel));
      } else {
        refreshAllQuotaViews();
      }
    }

    const scraped = scrapeQuotaFromSettingsDom(false);
    if (scraped) {
      const prevTs = Number(cachedQuota?.capturedAt || 0);
      const prevSig = cachedQuota ? JSON.stringify([cachedQuota.gemini, cachedQuota.claudeGpt]) : '';
      const nextSig = JSON.stringify([scraped.gemini, scraped.claudeGpt]);
      if (prevSig !== nextSig || Date.now() - prevTs > 15000) {
        mergeQuota(scraped);
        quotaSyncNote = '';
        refreshAllQuotaViews();
      }
    }

    return uiModel;
  }

  // 监听页面 DOM 与文本变化
  const scheduleEnsure = () => {
    if (ensureTimer) return;
    ensureTimer = setTimeout(() => {
      ensureTimer = null;
      ensureMounted();
      syncModelAndQuotaFromUi();
      if (isHoveringQuota || isQuotaPinned) positionQuotaPopover();
    }, 180);
  };

  // 点击页面空白处收起已定住的额度浮层或上下文浮卡
  const onDocumentClick = (e) => {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const clickedInsideHost = hostEl && (path.includes(hostEl) || hostEl.contains(e.target));
    const clickedInsideCtx = popHostEl && (path.includes(popHostEl) || popHostEl.contains(e.target));
    const clickedInsideQuota = quotaPopHostEl && (path.includes(quotaPopHostEl) || quotaPopHostEl.contains(e.target));

    if (isCtxPinned && !clickedInsideHost && !clickedInsideCtx) {
      isCtxPinned = false;
      refs.pill?.classList.remove('active');
      hideCtxPopover();
    }

    // 额度浮层处于图钉固定态时，点击外部不自动关闭（保持常驻；可通过再次点击图钉、点击水球或按 Esc 关闭）
    if (
      !isQuotaPinned &&
      !isSyncingQuota &&
      Date.now() > suppressOutsideCloseUntil &&
      !clickedInsideHost &&
      !clickedInsideQuota
    ) {
      hideQuotaPopover();
    }

    clearTimeout(modelCheckTimer);
    modelCheckTimer = setTimeout(() => {
      syncModelAndQuotaFromUi();
    }, 120);
  };

  // 监听全局快捷键（默认 Cmd+Shift+U / Ctrl+Shift+U）以及 Esc 关闭浮层
  const onKeyDown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (matchesShortcut(e, shortcutSpec)) {
      e.preventDefault();
      e.stopPropagation();
      togglePinnedQuotaPopover();
      return;
    }
    if (e.key === 'Escape' && !isSyncingQuota && !findVisibleSettingsDialog(false)) {
      if (isQuotaPinned) {
        e.preventDefault();
        closeQuotaPopover();
      } else if (isCtxPinned) {
        e.preventDefault();
        isCtxPinned = false;
        refs.pill?.classList.remove('active');
        hideCtxPopover();
      }
    }
  };

  const onResize = () => {
    if (isHoveringCtx || isCtxPinned) positionCtxPopover();
    if (isHoveringQuota || isQuotaPinned) positionQuotaPopover();
  };

  observer = new MutationObserver(scheduleEnsure);
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    document.addEventListener('click', onDocumentClick, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
  }

  // 暴露给 Sidecar 通过 CDP 调用的轻量接口
  window.__AGY_CTX_RING_VERSION__ = VERSION;

  window.__AGY_CTX_RING_PROBE__ = () => {
    const mounted = ensureMounted();
    const selectedModel = syncModelAndQuotaFromUi();
    const conv = detectActiveConversation();
    const headerTitle = mounted ? detectHeaderTitle() : null;
    const isBlankNewChat = mounted ? detectBlankNewChat(conv.id, headerTitle) : false;
    return {
      version: VERSION,
      mounted: Boolean(mounted && hostEl && hostEl.isConnected),
      conversationId: conv.id,
      headerTitle,
      convSource: isBlankNewChat ? 'blank-new' : (conv.id ? conv.source : (headerTitle ? 'header-title' : 'fallback')),
      isBlankNewChat,
      selectedModel: selectedModel || lastUiModel || null,
      quota: cachedQuota || null,
    };
  };

  window.__AGY_CTX_RING_UPDATE__ = (data) => {
    if (data && typeof data === 'object') {
      if (data.quota) mergeQuota(data.quota);
      if (data.shortcutEnabled !== undefined) shortcutEnabled = Boolean(data.shortcutEnabled);
      if (typeof data.shortcut === 'string' && data.shortcut.trim()) shortcutSpec = data.shortcut.trim();
    }
    latestData = data;
    ensureMounted();
    const uiModel = detectSelectedModel() || lastUiModel;
    if (uiModel) lastUiModel = uiModel;
    renderData(uiModel ? applyLocalModelOverride(data, uiModel) : data);
  };

  window.__AGY_CTX_RING_UNMOUNT__ = () => {
    endStealthCapture();
    clearTimeout(ensureTimer);
    clearTimeout(modelCheckTimer);
    clearTimeout(hideCtxTimer);
    clearTimeout(hideQuotaTimer);
    clearTimeout(autoQuotaSyncTimer);
    document.removeEventListener('click', onDocumentClick, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('resize', onResize);
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    try { hideCtxPopover(); } catch (_) {}
    try { closeQuotaPopover(); } catch (_) {}
    try { hostEl?.remove(); } catch (_) {}
    try { popHostEl?.remove(); } catch (_) {}
    try { quotaPopHostEl?.remove(); } catch (_) {}
    // 清理旧版本可能残留的 DOM 节点
    try { document.getElementById('agy-ctx-ring-status-host')?.remove(); } catch (_) {}
    try { document.getElementById('agy-ctx-ring-quota-hover-host')?.remove(); } catch (_) {}
    hostEl = null;
    popHostEl = null;
    quotaPopHostEl = null;
    ringShadow = null;
    popShadow = null;
    quotaPopShadow = null;
    popoverEl = null;
    quotaPopEl = null;
    window.__AGY_CTX_RING_VERSION__ = '';
  };

  ensureMounted();
  syncModelAndQuotaFromUi();
  refreshAllQuotaViews();
  if (latestData) renderData(lastUiModel ? applyLocalModelOverride(latestData, lastUiModel) : latestData);
})();`;
}
