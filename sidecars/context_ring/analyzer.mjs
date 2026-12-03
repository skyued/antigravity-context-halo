/**
 * analyzer.mjs — Antigravity 对话上下文 Token 分析与分类拆解模块
 *
 * 数据来源（纯本地只读，零进程扫描、零网络请求）：
 *   ~/.gemini/antigravity/brain/<conversationId>/.system_generated/logs/transcript_full.jsonl
 *   （若不存在则自动回退读取 transcript.jsonl）
 *
 * 统计原理：
 *   1. 总上下文占用直接取模型 API 真实返回的 `input_tokens + cache_read_tokens + output_tokens`；
 *   2. 利用对话首轮 `PLANNER_RESPONSE` 的真实 `input_tokens` 减去首条用户消息估算值，
 *      锚定准确的“系统基础开销”（系统提示词 + 内置工具 + Rules/Skills/MCP）；
 *   3. 扫描本地官方配置目录中实际加载的 Rules / Skills 描述 / MCP 配置体积，
 *      将基础开销细分为「系统提示词 & 内置工具」与「规则 / Skills / MCP」两类；
 *   4. 对话动态部分按各步骤类型估算权重并严格归一化到真实动态 Token 总量，
 *      保证所有分类之和 100% 等于真实上下文占用量，并自动识别 `/compact` 压缩检查点。
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Antigravity 桌面端默认应用数据目录 */
const APP_DATA_DIR = join(homedir(), '.gemini', 'antigravity');
const BRAIN_DIR = join(APP_DATA_DIR, 'brain');
const ANNOTATIONS_DIR = join(APP_DATA_DIR, 'annotations');
const CONFIG_DIR = join(homedir(), '.gemini', 'config');

/** UUID 格式校验正则，防止路径穿越 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 各模型系列的上下文窗口上限映射表（同时兼容日志模型 ID 与界面显示名，单位：tokens） */
const MODEL_WINDOW_RULES = [
  // Gemini 4 系列
  { match: /gemini[\s_-]*4[\s._-]*neon/i, limit: 512_000, label: 'Gemini 4 Neon' },
  { match: /gemini[\s_-]*4[\s._-]*carbon/i, limit: 512_000, label: 'Gemini 4 Carbon' },
  { match: /gemini[\s_-]*4[\s._-]*argon/i, limit: 512_000, label: 'Gemini 4 Argon' },
  { match: /gemini[\s_-]*4[\s._-]*hydrogen/i, limit: 512_000, label: 'Gemini 4 Hydrogen' },
  { match: /gemini[\s_-]*4/i, limit: 512_000, label: 'Gemini 4' },
  // Gemini 3 / 2.5 系列（1M 上下文）
  { match: /gemini[\s_-]*3(?:\.\d+)?[\s_-]*pro/i, limit: 1_000_000, label: 'Gemini 3 Pro' },
  { match: /gemini[\s_-]*3(?:\.\d+)?[\s_-]*flash/i, limit: 1_000_000, label: 'Gemini 3 Flash' },
  { match: /gemini[\s_-]*3/i, limit: 1_000_000, label: 'Gemini 3' },
  { match: /gemini[\s_-]*2\.5/i, limit: 1_000_000, label: 'Gemini 2.5' },
  // Claude 系列（若名称显式标注 1M 则按 1M，否则默认 200k）
  { match: /claude.*1m\b/i, limit: 1_000_000, label: null },
  { match: /claude[\s_-]*opus/i, limit: 200_000, label: 'Claude Opus' },
  { match: /claude[\s_-]*sonnet/i, limit: 200_000, label: 'Claude Sonnet' },
  { match: /claude[\s_-]*haiku/i, limit: 200_000, label: 'Claude Haiku' },
  { match: /claude/i, limit: 200_000, label: 'Claude' },
  // GPT / OpenAI 系列
  { match: /gpt[\s_-]*5/i, limit: 400_000, label: 'GPT-5' },
  { match: /gpt[\s_-]*4\.1/i, limit: 1_000_000, label: 'GPT-4.1' },
  { match: /gpt[\s_-]*oss/i, limit: 128_000, label: 'GPT-OSS' },
  { match: /gpt[\s_-]*/i, limit: 128_000, label: 'GPT' },
  // DeepSeek 系列
  { match: /deepseek/i, limit: 128_000, label: 'DeepSeek' },
];

/** 6 大分类的视觉配色与展示名称（Codex / DeepSeek Harness 风格） */
const CATEGORY_META = [
  { key: 'system_prompt', label: '系统提示词 & 内置工具', color: '#38bdf8' },
  { key: 'customizations', label: '规则 / Skills / MCP', color: '#a78bfa' },
  { key: 'user_messages', label: '用户消息', color: '#34d399' },
  { key: 'assistant', label: '模型回复 & 思考', color: '#fb923c' },
  { key: 'tool_io', label: '工具调用与结果', color: '#facc15' },
  { key: 'system_messages', label: '系统消息 / 压缩摘要', color: '#94a3b8' },
];

/** 单对话解析结果缓存：conversationId -> { mtimeMs, size, result } */
const transcriptCache = new Map();

/** 本地 Rules/Skills/MCP 开销估算缓存（30 秒刷新一次，避免频繁扫盘） */
let customizationsCache = { ts: 0, tokens: 0 };
const CUSTOMIZATIONS_TTL_MS = 30_000;

/** 本地对话标题与最后查看时间索引缓存（2 秒刷新一次） */
let annotationsIndexCache = { ts: 0, items: [] };
const ANNOTATIONS_TTL_MS = 2_000;

/**
 * 解码 protobuf text 格式的字符串值（兼容直接 UTF-8、\" 转义及 \ooo 八进制字节序列）
 * @param {string} raw
 * @returns {string}
 */
function decodePbtxtString(raw) {
  if (!raw) return '';
  if (!raw.includes('\\')) return raw;
  const bytes = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\' && i + 1 < raw.length) {
      const oct = raw.slice(i + 1, i + 4);
      if (/^[0-7]{3}$/.test(oct)) {
        bytes.push(parseInt(oct, 8));
        i += 3;
        continue;
      }
      const next = raw[i + 1];
      const map = { n: 10, r: 13, t: 9, '"': 34, "'": 39, '\\': 92 };
      if (map[next] !== undefined) {
        bytes.push(map[next]);
        i += 1;
        continue;
      }
    }
    const buf = Buffer.from(raw[i], 'utf-8');
    for (const b of buf) bytes.push(b);
  }
  return Buffer.from(bytes).toString('utf-8');
}

/**
 * 读取 ~/.gemini/antigravity/annotations/*.pbtxt 构建对话标题与最近查看时间索引
 * @returns {Array<{ conversationId: string, title: string, lastViewedSec: number }>}
 */
function loadAnnotationsIndex() {
  const now = Date.now();
  if (now - annotationsIndexCache.ts < ANNOTATIONS_TTL_MS && annotationsIndexCache.items.length > 0) {
    return annotationsIndexCache.items;
  }

  const items = [];
  try {
    if (existsSync(ANNOTATIONS_DIR)) {
      for (const name of readdirSync(ANNOTATIONS_DIR)) {
        if (!name.endsWith('.pbtxt')) continue;
        const convId = name.slice(0, -6);
        if (!UUID_RE.test(convId)) continue;
        try {
          const raw = readFileSync(join(ANNOTATIONS_DIR, name), 'utf-8');
          const titleMatch = raw.match(/\btitle\s*:\s*"((?:[^"\\]|\\.)*)"/);
          const viewMatch = raw.match(/last_user_view_time\s*:\s*\{[^}]*seconds\s*:\s*(\d+)/);
          const title = titleMatch ? decodePbtxtString(titleMatch[1]).trim() : '';
          const lastViewedSec = viewMatch ? Number(viewMatch[1]) : 0;
          items.push({ conversationId: convId, title, lastViewedSec });
        } catch { /* 忽略单文件读取错误 */ }
      }
    }
  } catch { /* 忽略目录读取错误 */ }

  items.sort((a, b) => b.lastViewedSec - a.lastViewedSec);
  annotationsIndexCache = { ts: now, items };
  return items;
}

/**
 * 根据桌面端顶部栏显示的当前对话标题，精确反查对应的对话 UUID
 * 支持完整匹配与窄屏省略号截断前缀匹配；若有重名优先取最近查看（last_user_view_time 最大）的对话
 * @param {string | null} headerTitle
 * @returns {string | null}
 */
export function resolveConversationIdByTitle(headerTitle) {
  const raw = String(headerTitle || '').replace(/\s+/g, ' ').trim();
  if (!raw || raw.length < 2) return null;
  if (/^(new conversation|new chat|antigravity|新对话|新建对话)$/i.test(raw)) return null;

  const items = loadAnnotationsIndex();
  if (!items.length) return null;

  // 1. 精确标题匹配（已按 lastViewedSec 倒序）
  for (const item of items) {
    if (item.title && item.title === raw) {
      return item.conversationId;
    }
  }

  // 2. 去掉窄屏截断省略号后的前缀匹配（长度 >= 4 才匹配，避免误命中）
  const stripped = raw.replace(/(?:\.\.\.|…)+$/, '').trim();
  if (stripped.length >= 4) {
    for (const item of items) {
      if (item.title && (item.title.startsWith(stripped) || stripped.startsWith(item.title))) {
        return item.conversationId;
      }
    }
  }

  return null;
}

/**
 * 获取用户最近实际查看过且本地有日志文件的对话（比按 transcript mtime 更防后台运行任务串台）
 * @returns {{ conversationId: string, filePath: string } | null}
 */
function findMostRecentlyViewedConversation() {
  const items = loadAnnotationsIndex();
  for (const item of items) {
    if (!item.lastViewedSec) continue;
    const fp = findTranscriptPath(item.conversationId);
    if (fp) {
      return { conversationId: item.conversationId, filePath: fp };
    }
  }
  return null;
}

/**
 * 清洗从 UI 模型选择器读取的展示文本（去除 Orchestrator 前缀、换行、多余空白与思考强度后缀）
 * @param {string} raw
 * @returns {string}
 */
function formatUiModelLabel(raw) {
  let cleaned = String(raw || '').replace(/\s+/g, ' ').trim();
  // 去掉 Antigravity 编排模式按钮前缀（如 "Orchestrator Gemini 4 Neon High"）
  cleaned = cleaned.replace(/^orchestrator\s+(?=.+)/i, '');
  // 去掉尾部括号或空格形式的推理强度后缀，避免徽章过长被截断
  cleaned = cleaned
    .replace(/\s*\((?:high|medium|low|minimal|thinking|fast|auto|default)\)\s*$/i, '')
    .replace(/\s+(?:high|medium|low|minimal|thinking)\s*$/i, '')
    .trim();
  return cleaned;
}

/**
 * 根据模型 ID 或 UI 展示文本解析人类可读名称与上下文窗口上限
 * @param {string} modelIdOrText
 * @param {boolean} preferRawLabel 是否优先保留 UI 按钮上的精确显示名（如 Claude Opus 4.6）
 * @returns {{ label: string, limit: number }}
 */
export function resolveModelMeta(modelIdOrText, preferRawLabel = false) {
  const raw = String(modelIdOrText || '').trim();
  if (!raw) return { label: '默认模型', limit: 512_000 };
  const uiLabel = preferRawLabel ? formatUiModelLabel(raw) : '';
  for (const rule of MODEL_WINDOW_RULES) {
    if (rule.match.test(raw)) {
      return {
        label: uiLabel || rule.label || formatUiModelLabel(raw),
        limit: rule.limit,
      };
    }
  }
  return { label: uiLabel || formatUiModelLabel(raw), limit: 512_000 };
}

/**
 * 将用户在界面中刚切换的模型名称与上下文窗口上限实时套用到快照上
 * （无需等待发出新消息，立即按新模型的窗口上限重算占比与剩余空间）
 * @param {object} snapshot
 * @param {string | null} overrideModel
 * @returns {object}
 */
function applyModelOverride(snapshot, overrideModel) {
  const raw = String(overrideModel || '').trim();
  if (!raw) return snapshot;

  const { label: modelLabel, limit: windowLimit } = resolveModelMeta(raw, true);
  const usedTokens = Number(snapshot.usedTokens || 0);
  const freeTokens = Math.max(0, windowLimit - usedTokens);
  const percent = windowLimit > 0 ? Math.min(100, Number(((usedTokens / windowLimit) * 100).toFixed(1))) : 0;
  const categories = (snapshot.categories || []).map((c) => ({
    ...c,
    percentOfWindow: windowLimit > 0 ? Number(((Number(c.tokens || 0) / windowLimit) * 100).toFixed(1)) : 0,
  }));

  return {
    ...snapshot,
    model: raw,
    modelLabel,
    windowLimit,
    freeTokens,
    percent,
    categories,
  };
}

/**
 * 估算文本的大致 Token 数量（针对中英混排和代码做加权）
 * 仅用于同类间权重归一化，不影响总 Token 数的真实准确性
 * @param {string} text
 * @returns {number}
 */
function estimateTokens(text) {
  if (!text || typeof text !== 'string') return 0;
  let cjkCount = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // 常见中日韩统一表意文字及全角标点区间
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)) {
      cjkCount++;
    }
  }
  const otherCount = text.length - cjkCount;
  // 中文单字约 1.3~1.6 tokens，英文/代码约 3.6 字符 = 1 token
  return Math.max(1, Math.round(cjkCount * 1.45 + otherCount / 3.6));
}

/**
 * 估算当前本地加载的全局规则、Skills 描述、MCP 配置占用的静态上下文 Token 数
 * @returns {number}
 */
function estimateLocalCustomizationsTokens() {
  const now = Date.now();
  if (now - customizationsCache.ts < CUSTOMIZATIONS_TTL_MS) {
    return customizationsCache.tokens;
  }

  let total = 0;

  // 1. 全局规则文件（~/.gemini/GEMINI.md 及 ~/.gemini/config/rules/*）
  const singleRuleFiles = [
    join(homedir(), '.gemini', 'GEMINI.md'),
    join(CONFIG_DIR, 'AGENTS.md'),
  ];
  for (const filePath of singleRuleFiles) {
    try {
      if (existsSync(filePath)) {
        total += estimateTokens(readFileSync(filePath, 'utf-8'));
      }
    } catch { /* 忽略不可读文件 */ }
  }

  const rulesDir = join(CONFIG_DIR, 'rules');
  try {
    if (existsSync(rulesDir)) {
      for (const name of readdirSync(rulesDir)) {
        const p = join(rulesDir, name);
        if (statSync(p).isFile()) {
          total += estimateTokens(readFileSync(p, 'utf-8'));
        }
      }
    }
  } catch { /* 忽略 */ }

  // 2. Skills 元数据摘要（Antigravity 在系统提示中仅注入 Skill 名称 + description）
  const skillRoots = [
    join(CONFIG_DIR, 'skills'),
    join(APP_DATA_DIR, 'builtin', 'skills'),
  ];
  for (const root of skillRoots) {
    try {
      if (!existsSync(root)) continue;
      for (const entry of readdirSync(root)) {
        const skillMd = join(root, entry, 'SKILL.md');
        if (!existsSync(skillMd)) continue;
        // 仅取前 1200 字符提取 YAML frontmatter（名称 + 描述），不加载正文
        const head = readFileSync(skillMd, 'utf-8').slice(0, 1200);
        const fmMatch = head.match(/^---\s*\n([\s\S]*?)\n---/);
        if (fmMatch) {
          total += estimateTokens(fmMatch[1]);
        } else {
          total += 40;
        }
      }
    } catch { /* 忽略 */ }
  }

  // 3. MCP 服务器配置（Antigravity 默认懒加载工具 schema，只占工具名列表开销）
  const mcpFiles = [join(CONFIG_DIR, 'mcp_config.json')];
  const pluginsDir = join(CONFIG_DIR, 'plugins');
  try {
    if (existsSync(pluginsDir)) {
      for (const pluginDir of readdirSync(pluginsDir)) {
        const pMcp = join(pluginsDir, pluginDir, 'mcp_config.json');
        if (existsSync(pMcp)) mcpFiles.push(pMcp);
        const pRules = join(pluginsDir, pluginDir, 'rules', 'AGENTS.md');
        if (existsSync(pRules)) {
          total += estimateTokens(readFileSync(pRules, 'utf-8'));
        }
      }
    }
  } catch { /* 忽略 */ }

  for (const mcpFile of mcpFiles) {
    try {
      if (!existsSync(mcpFile)) continue;
      const cfg = JSON.parse(readFileSync(mcpFile, 'utf-8'));
      const serverCount = cfg?.mcpServers ? Object.keys(cfg.mcpServers).length : 0;
      // 每个 MCP server 懒加载索引约 150 tokens
      total += serverCount * 150;
    } catch { /* 忽略 */ }
  }

  customizationsCache = { ts: now, tokens: total };
  return total;
}

/**
 * 查找指定对话的 transcript 文件路径（优先 transcript_full.jsonl）
 * @param {string} conversationId
 * @returns {string | null}
 */
function findTranscriptPath(conversationId) {
  if (!conversationId || !UUID_RE.test(conversationId)) return null;
  const logsDir = join(BRAIN_DIR, conversationId, '.system_generated', 'logs');
  const fullPath = join(logsDir, 'transcript_full.jsonl');
  if (existsSync(fullPath)) return fullPath;
  const compactPath = join(logsDir, 'transcript.jsonl');
  if (existsSync(compactPath)) return compactPath;
  return null;
}

/**
 * 获取最近活跃的对话列表（按 transcript 文件最后修改时间倒序）
 * @param {number} limit
 * @returns {Array<{ conversationId: string, mtimeMs: number, filePath: string }>}
 */
export function listRecentConversations(limit = 12) {
  const results = [];
  try {
    if (!existsSync(BRAIN_DIR)) return results;
    for (const entry of readdirSync(BRAIN_DIR)) {
      if (!UUID_RE.test(entry)) continue;
      const filePath = findTranscriptPath(entry);
      if (!filePath) continue;
      try {
        const st = statSync(filePath);
        if (st.size > 0) {
          results.push({ conversationId: entry, mtimeMs: st.mtimeMs, filePath });
        }
      } catch { /* 忽略 */ }
    }
  } catch { /* 忽略 */ }

  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results.slice(0, limit);
}

/**
 * 构造一个空对话快照（用于新对话尚未发送消息时展示 0%）
 * @param {string | null} conversationId
 * @param {string | null} overrideModel
 * @returns {object}
 */
export function createEmptySnapshot(conversationId = null, overrideModel = null) {
  const hasOverride = Boolean(String(overrideModel || '').trim());
  const { label: modelLabel, limit: windowLimit } = hasOverride
    ? resolveModelMeta(overrideModel, true)
    : { label: '等待对话开始', limit: 512_000 };

  return {
    conversationId,
    shortId: conversationId ? conversationId.slice(0, 8) : 'new',
    hasData: false,
    model: hasOverride ? String(overrideModel).trim() : '',
    modelLabel,
    windowLimit,
    usedTokens: 0,
    promptTokens: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    freeTokens: windowLimit,
    percent: 0,
    cacheHitRate: 0,
    stepCount: 0,
    compacted: false,
    categories: CATEGORY_META.map((c) => ({
      ...c,
      tokens: 0,
      percentOfWindow: 0,
      percentOfUsed: 0,
    })),
    updatedAt: Date.now(),
  };
}

/**
 * 分析指定对话的上下文占用量与 6 大分类构成
 * 若未传入 conversationId，默认允许自动选取最近活跃对话；
 * 若传入 allowFallbackRecent = false（例如桌面端已明确检测到空白新对话），
 * 则直接返回 0% 空快照，绝不串台读取后台正在运行的其他任务日志。
 * @param {string | null} requestedId
 * @param {string | null} overrideModel
 * @param {{ allowFallbackRecent?: boolean }} [options]
 * @returns {object}
 */
export function analyzeConversation(requestedId = null, overrideModel = null, options = {}) {
  const allowFallbackRecent = options?.allowFallbackRecent !== false;
  const headerTitle = options?.headerTitle || null;
  let conversationId = requestedId && UUID_RE.test(requestedId) ? requestedId : null;

  // 若未直接拿到 UUID，先尝试通过当前窗口顶栏的对话标题精准反查本地 annotations 索引
  if (!conversationId && headerTitle) {
    conversationId = resolveConversationIdByTitle(headerTitle);
  }

  let filePath = conversationId ? findTranscriptPath(conversationId) : null;

  if (!filePath) {
    // 如果明确指定了某个 UUID 但尚未生成日志，或当前已明确处于空白新对话，直接返回 0% 空快照
    if (conversationId || !allowFallbackRecent) {
      return createEmptySnapshot(conversationId, overrideModel);
    }
    // 优先取用户最近查看过的对话（last_user_view_time），避免后台运行中任务写日志把视角抢走
    const viewed = findMostRecentlyViewedConversation();
    if (viewed) {
      conversationId = viewed.conversationId;
      filePath = viewed.filePath;
    } else {
      const recent = listRecentConversations(1);
      if (!recent.length) {
        return createEmptySnapshot(null, overrideModel);
      }
      conversationId = recent[0].conversationId;
      filePath = recent[0].filePath;
    }
  }

  let st;
  try {
    st = statSync(filePath);
  } catch {
    return createEmptySnapshot(conversationId, overrideModel);
  }

  // 命中文件级缓存时直接复用基础解析结果，再实时套用当前 UI 选中的模型覆盖
  const cached = transcriptCache.get(conversationId);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return applyModelOverride(cached.result, overrideModel);
  }

  // 解析 JSONL 每一行记录
  const records = [];
  try {
    const raw = readFileSync(filePath, 'utf-8');
    const lines = raw.split('\n');
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        records.push(JSON.parse(line));
      } catch {
        // 忽略正在写入过程中的半行
      }
    }
  } catch {
    return createEmptySnapshot(conversationId, overrideModel);
  }

  // 找到所有带真实 Token 统计的 PLANNER_RESPONSE 步骤，以及所有已完成的历史压缩检查点 CHECKPOINT
  const plannerIndices = [];
  const checkpointIndices = [];
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (!r) continue;
    if (r.type === 'PLANNER_RESPONSE' && (typeof r.input_tokens === 'number' || typeof r.cache_read_tokens === 'number')) {
      plannerIndices.push(i);
    } else if (r.type === 'CHECKPOINT' && r.status !== 'ERROR' && r.status !== 'CANCELLED') {
      checkpointIndices.push(i);
    }
  }

  if (!plannerIndices.length) {
    return createEmptySnapshot(conversationId, overrideModel);
  }

  const firstPlannerIdx = plannerIndices[0];
  const lastPlannerIdx = plannerIndices[plannerIndices.length - 1];
  const lastCheckpointIdx = checkpointIndices.length ? checkpointIndices[checkpointIndices.length - 1] : -1;
  const firstPlanner = records[firstPlannerIdx];
  const lastPlanner = records[lastPlannerIdx];
  const isPostCheckpointPending = lastCheckpointIdx > lastPlannerIdx;

  const modelId = lastPlanner.model || firstPlanner.model || '';
  const { label: modelLabel, limit: windowLimit } = resolveModelMeta(modelId);

  // 第一步：利用首轮真实 promptTokens 锚定静态系统基础开销（系统提示 + 内置工具 + Rules/Skills/MCP）
  const firstPrompt = Number(firstPlanner.input_tokens || 0) + Number(firstPlanner.cache_read_tokens || 0);
  let preFirstUserEst = 0;
  for (let i = 0; i < firstPlannerIdx; i++) {
    const r = records[i];
    if (r?.type === 'USER_INPUT' || r?.type === 'SYSTEM_MESSAGE') {
      preFirstUserEst += estimateTokens(String(r.content || ''));
    }
  }
  const rawBaseOverhead = Math.max(0, firstPrompt - preFirstUserEst);

  // 第二步：检测历史中是否发生过上下文压缩（手动 /compact 或自动压缩）
  // 优先识别官方 CHECKPOINT 检查点，同时保留 promptTokens 突降启发式作为兜底
  let activeStartIdx = 0;
  let compacted = false;
  if (lastCheckpointIdx >= 0) {
    activeStartIdx = lastCheckpointIdx;
    compacted = true;
  }
  let prevPrompt = firstPrompt;
  for (let k = 1; k < plannerIndices.length; k++) {
    const idx = plannerIndices[k];
    const rec = records[idx];
    const curPrompt = Number(rec.input_tokens || 0) + Number(rec.cache_read_tokens || 0);
    if (prevPrompt > 30_000 && curPrompt < prevPrompt * 0.65 && (prevPrompt - curPrompt) > 15_000) {
      if (idx > activeStartIdx) {
        activeStartIdx = idx;
      }
      compacted = true;
    }
    prevPrompt = curPrompt;
  }

  // 第三步：计算当前上下文占用量与待送入增量
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let promptTokens = 0;
  let confirmedUsedTokens = 0;
  let cacheHitRate = 0;
  let baseOverhead = 0;
  let checkpointSummaryTokens = 0;

  // 统计最近一个锚点（最新 PLANNER_RESPONSE 或最新 CHECKPOINT）之后刚写入的待送入增量
  const pendingStartIdx = isPostCheckpointPending ? (lastCheckpointIdx + 1) : (lastPlannerIdx + 1);
  let pendingUserTokens = 0;
  let pendingToolTokens = 0;
  let pendingSysTokens = 0;
  for (let i = pendingStartIdx; i < records.length; i++) {
    const r = records[i];
    if (!r) continue;
    if (r.type === 'USER_INPUT') {
      pendingUserTokens += estimateTokens(String(r.content || ''));
    } else if (r.type === 'SYSTEM_MESSAGE') {
      pendingSysTokens += estimateTokens(String(r.content || ''));
    } else if (r.type === 'GENERIC') {
      pendingToolTokens += estimateTokens(String(r.content || ''));
    }
  }
  const pendingDelta = pendingUserTokens + pendingToolTokens + pendingSysTokens;

  if (isPostCheckpointPending) {
    // 刚完成手动 /compact 或自动压缩，尚未发出下一轮模型调用：
    // 真实上下文 = 静态系统基础开销 + 压缩生成的摘要正文（优先取 CHECKPOINT 真实 output_tokens）
    const cp = records[lastCheckpointIdx];
    const cpOut = Number(cp?.output_tokens || 0);
    checkpointSummaryTokens = cpOut > 0 ? cpOut : estimateTokens(String(cp?.content || ''));
    baseOverhead = rawBaseOverhead;
    confirmedUsedTokens = baseOverhead + checkpointSummaryTokens;
    promptTokens = confirmedUsedTokens;
    inputTokens = confirmedUsedTokens;
    cacheReadTokens = 0;
    outputTokens = 0;
    cacheHitRate = 0;
  } else {
    // 正常对话阶段或压缩后已产生新的 PLANNER_RESPONSE：直接采用最新一轮模型 API 返回的真实 Token 指标
    inputTokens = Number(lastPlanner.input_tokens || 0);
    cacheReadTokens = Number(lastPlanner.cache_read_tokens || 0);
    outputTokens = Number(lastPlanner.output_tokens || 0);
    promptTokens = inputTokens + cacheReadTokens;
    confirmedUsedTokens = promptTokens + outputTokens;
    cacheHitRate = promptTokens > 0 ? Math.round((cacheReadTokens / promptTokens) * 100) : 0;
    baseOverhead = Math.min(confirmedUsedTokens, rawBaseOverhead);
  }

  // 将静态系统开销进一步拆分为「规则/Skills/MCP」与「系统提示词 & 内置工具」
  const localCustomEst = estimateLocalCustomizationsTokens();
  const customizationsTokens = Math.min(Math.round(baseOverhead * 0.65), localCustomEst);
  const systemPromptTokens = Math.max(0, baseOverhead - customizationsTokens);

  const usedTokens = confirmedUsedTokens + pendingDelta;
  const freeTokens = Math.max(0, windowLimit - usedTokens);
  const percent = windowLimit > 0 ? Math.min(100, Number(((usedTokens / windowLimit) * 100).toFixed(1))) : 0;

  // 第四步：拆解动态对话内容（4 大分类）
  let userTokens = 0;
  let assistantTokens = 0;
  let toolIoTokens = 0;
  let systemMsgTokens = 0;

  if (isPostCheckpointPending) {
    // 刚压缩完时，历史动态内容已被折叠为单一压缩摘要，直接归入「系统消息」（含压缩摘要）
    systemMsgTokens = checkpointSummaryTokens;
  } else {
    // 统计活跃区段（自最近压缩点起至 lastPlannerIdx）内 4 类已确认动态内容估算权重
    let rawUser = 0;
    let rawAssistant = 0;
    let rawToolIo = 0;
    let rawSystemMsg = 0;

    for (let i = activeStartIdx; i <= lastPlannerIdx; i++) {
      const r = records[i];
      if (!r) continue;
      if (r.type === 'USER_INPUT') {
        rawUser += estimateTokens(String(r.content || ''));
      } else if (r.type === 'SYSTEM_MESSAGE') {
        rawSystemMsg += estimateTokens(String(r.content || ''));
      } else if (r.type === 'CHECKPOINT') {
        const cpOut = Number(r.output_tokens || 0);
        rawSystemMsg += cpOut > 0 ? cpOut : estimateTokens(String(r.content || ''));
      } else if (r.type === 'PLANNER_RESPONSE') {
        rawAssistant += estimateTokens(String(r.content || '')) + estimateTokens(String(r.thinking || ''));
        if (Array.isArray(r.tool_calls) && r.tool_calls.length > 0) {
          rawToolIo += estimateTokens(JSON.stringify(r.tool_calls));
        }
      } else if (r.type === 'GENERIC') {
        // GENERIC 主要是各类工具调用的返回结果
        rawToolIo += estimateTokens(String(r.content || ''));
      }
    }

    // 将 4 类已确认动态权重严格归一化到真实的已确认动态 Token 总量，确保总和严丝合缝
    const dynamicTotal = Math.max(0, confirmedUsedTokens - baseOverhead);
    const rawDynamicSum = rawUser + rawAssistant + rawToolIo + rawSystemMsg;

    if (dynamicTotal > 0 && rawDynamicSum > 0) {
      userTokens = Math.round((dynamicTotal * rawUser) / rawDynamicSum);
      assistantTokens = Math.round((dynamicTotal * rawAssistant) / rawDynamicSum);
      toolIoTokens = Math.round((dynamicTotal * rawToolIo) / rawDynamicSum);
      systemMsgTokens = Math.round((dynamicTotal * rawSystemMsg) / rawDynamicSum);

      // 将四舍五入的 1~2 token 误差归入占比最大的动态项，确保总和严丝合缝
      const allocated = userTokens + assistantTokens + toolIoTokens + systemMsgTokens;
      const diff = dynamicTotal - allocated;
      if (diff !== 0) {
        const pairs = [
          ['tool', toolIoTokens],
          ['assistant', assistantTokens],
          ['user', userTokens],
          ['sys', systemMsgTokens],
        ].sort((a, b) => b[1] - a[1]);
        const topKey = pairs[0][0];
        if (topKey === 'tool') toolIoTokens = Math.max(0, toolIoTokens + diff);
        else if (topKey === 'assistant') assistantTokens = Math.max(0, assistantTokens + diff);
        else if (topKey === 'user') userTokens = Math.max(0, userTokens + diff);
        else systemMsgTokens = Math.max(0, systemMsgTokens + diff);
      }
    }
  }

  // 叠加最近锚点之后刚产生的新用户输入 / 工具输出增量
  userTokens += pendingUserTokens;
  toolIoTokens += pendingToolTokens;
  systemMsgTokens += pendingSysTokens;

  const tokenMap = {
    system_prompt: systemPromptTokens,
    customizations: customizationsTokens,
    user_messages: userTokens,
    assistant: assistantTokens,
    tool_io: toolIoTokens,
    system_messages: systemMsgTokens,
  };

  const categories = CATEGORY_META.map((meta) => {
    const tokens = tokenMap[meta.key] || 0;
    return {
      ...meta,
      tokens,
      percentOfWindow: windowLimit > 0 ? Number(((tokens / windowLimit) * 100).toFixed(1)) : 0,
      percentOfUsed: usedTokens > 0 ? Number(((tokens / usedTokens) * 100).toFixed(1)) : 0,
    };
  });

  const result = {
    conversationId,
    shortId: conversationId.slice(0, 8),
    hasData: true,
    model: modelId,
    modelLabel,
    windowLimit,
    usedTokens,
    promptTokens,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    freeTokens,
    percent,
    cacheHitRate,
    stepCount: records.length,
    compacted,
    categories,
    updatedAt: st.mtimeMs,
  };

  // 控制缓存大小，避免长期运行内存增长
  if (transcriptCache.size > 40) {
    const oldestKey = transcriptCache.keys().next().value;
    transcriptCache.delete(oldestKey);
  }
  transcriptCache.set(conversationId, { mtimeMs: st.mtimeMs, size: st.size, result });
  return applyModelOverride(result, overrideModel);
}
