/**
 * cdp.mjs — 极简零依赖 Electron CDP 桥接模块
 *
 * 作用：
 *   1. 读取标准 Electron 写入的 DevToolsActivePort 文件获取本地 CDP 端口；
 *   2. 使用 Node.js 原生内置 WebSocket 连接到 Antigravity App 的主渲染窗口；
 *   3. 将极简的输入框悬浮圆环脚本注入页面，并通过 Runtime.evaluate 定期推送
 *      最新上下文快照 JSON（完全绕开页面 CSP / CORS 限制，零额外 HTTP 服务）；
 *   4. 支持实时探测页面当前聚焦的对话 ID，以及随时一键挂载/卸载悬浮组件。
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { OVERLAY_SCRIPT_VERSION, buildOverlayBootstrapScript } from './overlay.mjs';

/**
 * 枚举各平台标准 Electron DevToolsActivePort 文件候选路径
 * @returns {string[]}
 */
function getDevToolsPortCandidates() {
  const home = homedir();
  if (process.platform === 'darwin') {
    return [
      join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'),
      join(home, '.gemini', 'antigravity', 'DevToolsActivePort'),
    ];
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || join(home, 'AppData', 'Roaming');
    return [
      join(appData, 'Antigravity', 'DevToolsActivePort'),
      join(home, '.gemini', 'antigravity', 'DevToolsActivePort'),
    ];
  }
  return [
    join(home, '.config', 'Antigravity', 'DevToolsActivePort'),
    join(home, '.gemini', 'antigravity', 'DevToolsActivePort'),
  ];
}

/**
 * 读取本地 Electron 写入的 CDP 监听端口
 * @returns {{ port: number, source: string } | null}
 */
export function discoverCdpPort() {
  for (const filePath of getDevToolsPortCandidates()) {
    try {
      if (!existsSync(filePath)) continue;
      const firstLine = readFileSync(filePath, 'utf-8').split(/\r?\n/)[0]?.trim();
      const port = Number(firstLine);
      if (Number.isInteger(port) && port > 0 && port <= 65535) {
        return { port, source: filePath };
      }
    } catch {
      // 忽略读取失败，尝试下一个候选
    }
  }
  return null;
}

/**
 * 单个 Electron 窗口页面的轻量 CDP WebSocket 会话封装
 */
class PageCdpClient {
  /**
   * @param {string} targetId
   * @param {string} wsUrl
   */
  constructor(targetId, wsUrl) {
    this.targetId = targetId;
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.connected = false;
    this.injectedVersion = '';
  }

  /**
   * 建立原生 WebSocket 连接
   * @returns {Promise<void>}
   */
  connect() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { ws.close(); } catch { /* 忽略 */ }
          reject(new Error('CDP WebSocket connect timeout'));
        }
      }, 3000);

      ws.addEventListener('open', () => {
        clearTimeout(timer);
        this.connected = true;
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      ws.addEventListener('message', (event) => {
        try {
          const msg = JSON.parse(String(event.data));
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve: res, reject: rej, timeout } = this.pending.get(msg.id);
            clearTimeout(timeout);
            this.pending.delete(msg.id);
            if (msg.error) {
              rej(new Error(msg.error.message || 'CDP RPC error'));
            } else {
              res(msg.result);
            }
          }
        } catch {
          // 忽略非 JSON 或通知消息
        }
      });

      ws.addEventListener('close', () => {
        clearTimeout(timer);
        this.connected = false;
        this.injectedVersion = '';
        for (const { reject: rej, timeout } of this.pending.values()) {
          clearTimeout(timeout);
          rej(new Error('CDP socket closed'));
        }
        this.pending.clear();
        if (!settled) {
          settled = true;
          reject(new Error('CDP socket closed before open'));
        }
      });

      ws.addEventListener('error', () => {
        clearTimeout(timer);
        this.connected = false;
        if (!settled) {
          settled = true;
          reject(new Error('CDP WebSocket error'));
        }
      });
    });
  }

  /**
   * 发送一条 CDP JSON-RPC 指令并等待响应
   * @param {string} method
   * @param {object} params
   * @returns {Promise<any>}
   */
  send(method, params = {}) {
    if (!this.connected || !this.ws) {
      return Promise.reject(new Error('CDP not connected'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 3500);
      this.pending.set(id, { resolve, reject, timeout });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  /**
   * 在目标页面执行 JS 表达式并返回序列化值
   * @param {string} expression
   * @returns {Promise<any>}
   */
  async evalValue(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: false,
    });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'Page evaluation exception');
    }
    return res?.result?.value;
  }

  /** 关闭底层连接 */
  close() {
    this.connected = false;
    try {
      this.ws?.close();
    } catch { /* 忽略 */ }
    this.ws = null;
  }
}

/**
 * 多窗口 CDP 悬浮圆环管理器
 */
export class CdpOverlayBridge {
  /**
   * @param {{
   *   getSnapshot: (conversationId: string | null, selectedModel?: string | null) => object,
   *   onQuotaUpdate?: (quota: object) => void
   * }} options
   */
  constructor({ getSnapshot, onQuotaUpdate }) {
    this.getSnapshot = getSnapshot;
    this.onQuotaUpdate = typeof onQuotaUpdate === 'function' ? onQuotaUpdate : null;
    this.enabled = true;
    this.clients = new Map(); // targetId -> PageCdpClient
    this.timer = null;
    this.ticking = false;
    this.status = {
      cdpAvailable: false,
      port: null,
      attachedPages: 0,
      lastConversationId: null,
      lastHeaderTitle: null,
      lastConvSource: null,
      isBlankNewChat: false,
      lastSelectedModel: null,
      lastError: null,
      updatedAt: Date.now(),
    };
  }

  /** 启动后台轻量同步循环（每 1.5 秒同步一次） */
  start() {
    if (this.timer) return;
    this.tick().catch(() => {});
    this.timer = setInterval(() => {
      this.tick().catch(() => {});
    }, 1500);
  }

  /** 停止后台同步并关闭连接 */
  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const client of this.clients.values()) {
      client.close();
    }
    this.clients.clear();
  }

  /**
   * 开关输入框悬浮圆环（关闭时会立即从所有已连接窗口卸载 DOM）
   * @param {boolean} flag
   */
  async setEnabled(flag) {
    this.enabled = Boolean(flag);
    if (!this.enabled) {
      for (const client of this.clients.values()) {
        if (client.connected) {
          try {
            await client.evalValue('window.__AGY_CTX_RING_UNMOUNT__ && window.__AGY_CTX_RING_UNMOUNT__()');
            client.injectedVersion = '';
          } catch { /* 忽略 */ }
        }
      }
      this.status.attachedPages = 0;
      this.status.updatedAt = Date.now();
    } else {
      await this.tick();
    }
  }

  /** 获取当前连接状态供侧边栏展示 */
  getStatus() {
    return {
      ...this.status,
      enabled: this.enabled,
    };
  }

  /**
   * 筛选出需要注入的 Antigravity 主应用窗口目标
   * @param {number} port
   * @returns {Promise<Array<{ id: string, webSocketDebuggerUrl: string, title: string, url: string }>>}
   */
  async listMainPages(port) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: controller.signal });
      if (!resp.ok) return [];
      const list = await resp.json();
      if (!Array.isArray(list)) return [];
      return list.filter((t) => {
        if (!t || t.type !== 'page' || !t.webSocketDebuggerUrl) return false;
        const url = String(t.url || '');
        const title = String(t.title || '');
        // 排除 DevTools 自身、空白页与独立浏览器/Sidecar 视图
        if (url.startsWith('devtools://') || url.startsWith('chrome-extension://') || url === 'about:blank') {
          return false;
        }
        // Antigravity 主窗口通常由 app/file/https 本地资源加载
        if (title.toLowerCase().includes('devtools')) return false;
        return true;
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /** 执行一次完整的发现 -> 注入 -> 探测当前对话 -> 推送快照周期 */
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const discovered = discoverCdpPort();
      if (!discovered) {
        // 未检测到 CDP 端口，释放旧连接
        for (const client of this.clients.values()) client.close();
        this.clients.clear();
        this.status = {
          cdpAvailable: false,
          port: null,
          attachedPages: 0,
          lastConversationId: this.status.lastConversationId,
          lastError: null,
          updatedAt: Date.now(),
        };
        return;
      }

      const pages = await this.listMainPages(discovered.port);
      const validIds = new Set(pages.map((p) => p.id));

      // 清理已关闭窗口的旧连接
      for (const [id, client] of this.clients.entries()) {
        if (!validIds.has(id) || !client.connected) {
          client.close();
          this.clients.delete(id);
        }
      }

      if (!this.enabled) {
        this.status = {
          cdpAvailable: true,
          port: discovered.port,
          attachedPages: 0,
          lastConversationId: this.status.lastConversationId,
          lastError: null,
          updatedAt: Date.now(),
        };
        return;
      }

      let attachedCount = 0;
      const bootstrapCode = buildOverlayBootstrapScript();

      for (const page of pages) {
        let client = this.clients.get(page.id);
        if (!client || !client.connected) {
          client = new PageCdpClient(page.id, page.webSocketDebuggerUrl);
          try {
            await client.connect();
            this.clients.set(page.id, client);
          } catch {
            continue;
          }
        }

        try {
          // 检测页面是否已注入最新版悬浮圆环脚本
          const currentVer = await client.evalValue('window.__AGY_CTX_RING_VERSION__ || ""');
          if (currentVer !== OVERLAY_SCRIPT_VERSION) {
            await client.evalValue(bootstrapCode);
            client.injectedVersion = OVERLAY_SCRIPT_VERSION;
          }

          // 探测该窗口当前可见对话 ID、顶栏标题、挂载状态、是否处于空白新对话、界面当前选中的模型及设置页额度
          const probe = await client.evalValue(
            'window.__AGY_CTX_RING_PROBE__ ? window.__AGY_CTX_RING_PROBE__() : null'
          );

          const isMountedPage = Boolean(probe?.mounted);
          const detectedConvId = probe?.conversationId || null;
          const detectedHeaderTitle = probe?.headerTitle || null;
          const isBlankNewChat = Boolean(probe?.isBlankNewChat);
          const detectedModel = probe?.selectedModel || null;

          // 只有真正挂载了聊天输入框的主窗口才更新全局状态，防止辅助页面覆盖主窗口状态
          if (isMountedPage) {
            this.status.lastConvSource = probe?.convSource || null;
            this.status.lastHeaderTitle = detectedHeaderTitle;
            this.status.isBlankNewChat = isBlankNewChat;
            if (isBlankNewChat) {
              this.status.lastConversationId = null;
            } else if (detectedConvId) {
              this.status.lastConversationId = detectedConvId;
            } else if (detectedHeaderTitle) {
              // 若通过标题反查到了新对话，由 snapshot.conversationId 在下方回填
              this.status.lastConversationId = null;
            }
            if (detectedModel) {
              this.status.lastSelectedModel = detectedModel;
            }
          }
          if (probe?.quota && this.onQuotaUpdate) {
            this.onQuotaUpdate(probe.quota);
          }

          // 计算最新上下文快照并推送给页面悬浮圆环（空白新对话强制不回退最近活跃日志）
          const snapshot = this.getSnapshot(detectedConvId, detectedModel, isBlankNewChat, detectedHeaderTitle);
          if (isMountedPage && !isBlankNewChat && snapshot?.conversationId) {
            this.status.lastConversationId = snapshot.conversationId;
          }
          const payload = JSON.stringify(snapshot);
          await client.evalValue(
            `window.__AGY_CTX_RING_UPDATE__ && window.__AGY_CTX_RING_UPDATE__(${payload})`
          );

          if (isMountedPage) {
            attachedCount++;
          }
        } catch {
          // 页面重载或瞬时切换时静默重试
          client.injectedVersion = '';
        }
      }

      this.status = {
        cdpAvailable: true,
        port: discovered.port,
        attachedPages: attachedCount,
        lastConversationId: this.status.lastConversationId,
        lastHeaderTitle: this.status.lastHeaderTitle,
        lastConvSource: this.status.lastConvSource,
        isBlankNewChat: this.status.isBlankNewChat,
        lastSelectedModel: this.status.lastSelectedModel,
        lastError: null,
        updatedAt: Date.now(),
      };
    } catch (err) {
      this.status = {
        ...this.status,
        cdpAvailable: false,
        attachedPages: 0,
        lastError: err instanceof Error ? err.message : String(err),
        updatedAt: Date.now(),
      };
    } finally {
      this.ticking = false;
    }
  }
}
