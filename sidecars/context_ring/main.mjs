/**
 * main.mjs — Context Halo 极简上下文占比插件 Sidecar 入口
 *
 * 功能定位：
 *   1. 使用 Antigravity 官方 `sidecar_sdk` 提供极简右侧边栏状态页（AUX_PANE）；
 *   2. 后台启动轻量 CdpOverlayBridge，当 Antigravity App 以 `--remote-debugging-port=0`
 *      启动时，自动在聊天输入框旁挂载极简圆环 + Hover 分类详情浮卡；
 *   3. 零外部 npm 依赖、零进程扫描、零 `app.asar` 修改，配置持久化保存在 Sidecar 专属数据目录。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp } from 'sidecar_sdk';
import { analyzeConversation } from './analyzer.mjs';
import { CdpOverlayBridge } from './cdp.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Sidecar 持久化设置与额度缓存文件路径（位于官方分配的 ANTIGRAVITY_EXECUTABLE_DATA_DIR 下） */
const DATA_DIR = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || join(__dirname, '.data');
const PREFS_PATH = join(DATA_DIR, 'prefs.json');
const QUOTA_PATH = join(DATA_DIR, 'quota.json');

/** 默认快捷键（macOS 为 Cmd+Shift+U，其他平台为 Ctrl+Shift+U） */
const DEFAULT_SHORTCUT = 'Mod+Shift+U';

/** 读取用户开关与快捷键偏好 */
function loadPrefs() {
  try {
    if (existsSync(PREFS_PATH)) {
      const parsed = JSON.parse(readFileSync(PREFS_PATH, 'utf-8'));
      return {
        overlayEnabled: parsed?.overlayEnabled !== false,
        shortcutEnabled: parsed?.shortcutEnabled !== false,
        shortcut: typeof parsed?.shortcut === 'string' && parsed.shortcut.trim()
          ? parsed.shortcut.trim()
          : DEFAULT_SHORTCUT,
      };
    }
  } catch { /* 忽略损坏文件 */ }
  return {
    overlayEnabled: true,
    shortcutEnabled: true,
    shortcut: DEFAULT_SHORTCUT,
  };
}

/** 保存用户开关与快捷键偏好 */
function savePrefs(nextPrefs) {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(PREFS_PATH, JSON.stringify(nextPrefs, null, 2) + '\n', 'utf-8');
  } catch { /* 忽略写盘异常 */ }
}

/** 读取本地缓存的官方设置页额度数据（由前端从 Settings -> Models DOM 捕获） */
function loadQuotaCache() {
  try {
    if (existsSync(QUOTA_PATH)) {
      const parsed = JSON.parse(readFileSync(QUOTA_PATH, 'utf-8'));
      if (parsed && typeof parsed === 'object' && parsed.capturedAt) {
        return parsed;
      }
    }
  } catch { /* 忽略损坏缓存 */ }
  return null;
}

/** 持久化保存额度缓存（仅在捕获时间更新时落盘） */
function saveQuotaCache(quota) {
  if (!quota || typeof quota !== 'object' || !quota.capturedAt) return;
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(QUOTA_PATH, JSON.stringify(quota, null, 2) + '\n', 'utf-8');
  } catch { /* 忽略写盘异常 */ }
}

const prefs = loadPrefs();
let quotaCache = loadQuotaCache();
const app = new SidecarApp();

/** 合并并持久化前端新捕获到的设置页额度快照 */
function handleQuotaUpdate(incoming) {
  if (!incoming || typeof incoming !== 'object' || !incoming.capturedAt) return;
  if (!quotaCache || Number(incoming.capturedAt) > Number(quotaCache.capturedAt || 0)) {
    quotaCache = incoming;
    saveQuotaCache(quotaCache);
  }
}

/**
 * 根据当前上下文、顶栏标题与空白对话标记构造分析结果
 * @param {string | null} requestedConvId
 * @param {string | null} selectedModel
 * @param {boolean} isBlankNewChat
 * @param {string | null} headerTitle
 * @param {boolean} allowFallbackRecent 仅在非 CDP 独立侧边栏降级模式下允许回退最近活跃对话
 */
function buildContextForRequest(requestedConvId, selectedModel, isBlankNewChat, headerTitle = null, allowFallbackRecent = false) {
  if (isBlankNewChat) {
    return analyzeConversation(null, selectedModel || null, { allowFallbackRecent: false });
  }
  const effectiveId = requestedConvId || (allowFallbackRecent ? (app.config?.conversationId || null) : null);
  return analyzeConversation(effectiveId, selectedModel || null, {
    allowFallbackRecent,
    headerTitle: headerTitle || null,
  });
}

/** 创建 CDP 悬浮圆环桥接器：每 1.5 秒将最新上下文构成、额度缓存与快捷键配置推送到输入框旁 */
const bridge = new CdpOverlayBridge({
  getSnapshot: (conversationId, selectedModel, isBlankNewChat, headerTitle) => {
    // 桌面端 CDP 模式：严格只展示当前页面锁定的对话；无 UUID 且标题未匹配真实对话时直接归零 0%，绝不串台后台任务
    const context = buildContextForRequest(conversationId, selectedModel, isBlankNewChat, headerTitle, false);
    return {
      ...context,
      quota: quotaCache,
      shortcutEnabled: prefs.shortcutEnabled,
      shortcut: prefs.shortcut,
    };
  },
  onQuotaUpdate: handleQuotaUpdate,
});
bridge.enabled = prefs.overlayEnabled;

// 注册极简右侧边栏页面
app.page('/', () => readFileSync(join(__dirname, 'index.html'), 'utf-8'));

// 查询当前对话上下文构成、官方设置页缓存额度、快捷键偏好与 CDP 悬浮状态
app.api('/api/status', (data) => {
  const cdpStatus = bridge.getStatus();
  const cdpAttached = Boolean(cdpStatus.cdpAvailable && cdpStatus.attachedPages > 0);
  const useBlank = !data?.conversationId && Boolean(cdpStatus.isBlankNewChat);
  const convId = data?.conversationId || (useBlank ? null : (cdpStatus.lastConversationId || (!cdpAttached ? (app.config?.conversationId || null) : null)));
  return {
    context: buildContextForRequest(convId, cdpStatus.lastSelectedModel || null, useBlank, cdpStatus.lastHeaderTitle || null, !cdpAttached),
    quota: quotaCache,
    prefs,
    cdp: cdpStatus,
  };
}, 'GET');

// 切换输入框悬浮圆环开关
app.api('/api/toggle', async (data) => {
  const next = data?.enabled === '1' || data?.enabled === 'true' || data?.enabled === true;
  prefs.overlayEnabled = next;
  savePrefs(prefs);
  await bridge.setEnabled(next);
  const cdpStatus = bridge.getStatus();
  const cdpAttached = Boolean(cdpStatus.cdpAvailable && cdpStatus.attachedPages > 0);
  const useBlank = !data?.conversationId && Boolean(cdpStatus.isBlankNewChat);
  const convId = data?.conversationId || (useBlank ? null : (cdpStatus.lastConversationId || (!cdpAttached ? (app.config?.conversationId || null) : null)));
  return {
    context: buildContextForRequest(convId, cdpStatus.lastSelectedModel || null, useBlank, cdpStatus.lastHeaderTitle || null, !cdpAttached),
    quota: quotaCache,
    prefs,
    cdp: cdpStatus,
  };
}, 'GET');

// 更新状态面板快捷键配置（支持开关或更换组合键）
app.api('/api/shortcut', async (data) => {
  if (data?.enabled !== undefined) {
    prefs.shortcutEnabled = data.enabled === '1' || data.enabled === 'true' || data.enabled === true;
  }
  if (typeof data?.shortcut === 'string' && data.shortcut.trim()) {
    prefs.shortcut = data.shortcut.trim();
  }
  savePrefs(prefs);
  await bridge.tick();
  const cdpStatus = bridge.getStatus();
  const cdpAttached = Boolean(cdpStatus.cdpAvailable && cdpStatus.attachedPages > 0);
  const useBlank = !data?.conversationId && Boolean(cdpStatus.isBlankNewChat);
  const convId = data?.conversationId || (useBlank ? null : (cdpStatus.lastConversationId || (!cdpAttached ? (app.config?.conversationId || null) : null)));
  return {
    context: buildContextForRequest(convId, cdpStatus.lastSelectedModel || null, useBlank, cdpStatus.lastHeaderTitle || null, !cdpAttached),
    quota: quotaCache,
    prefs,
    cdp: cdpStatus,
  };
}, 'GET');

// 退出时优雅释放 WebSocket 资源
process.on('SIGINT', () => { bridge.stop(); process.exit(0); });
process.on('SIGTERM', () => { bridge.stop(); process.exit(0); });

// 启动后台 CDP 守护与官方 Sidecar HTTP 服务
bridge.start();
app.run();
