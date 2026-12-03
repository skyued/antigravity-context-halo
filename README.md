# Context Halo

极简 **Antigravity** 桌面端上下文占比光环插件：在输入框旁悬浮显示当前对话的上下文占用百分比，悬停或点击即可查看 6 大类 Token 构成详情，帮助你随时把握上下文水位并决定何时执行 `/compact`。

## 核心特性

- **极简悬浮光环**：贴合 Antigravity 输入框，实时展示当前对话的上下文窗口占用比例与剩余空间。
- **6 大类 Token 拆解**：基于模型 API 返回的真实 Token 数据与动态权重归一化，清晰展示：
  - 系统提示词（System Prompt）
  - 规则 / 技能 / MCP（Customizations）
  - 用户消息（User Messages）
  - 模型回复与思考（Assistant）
  - 工具调用与输出（Tool I/O）
  - 系统消息与压缩摘要（System Messages）
- **辅助面板视图**：支持在 Antigravity 侧边辅助面板中打开完整视图。
- **零外部依赖**：纯 Node.js ESM 实现，轻量无负担。

## 安装方式

### 环境要求

- Antigravity 桌面端
- Node.js 18+

### 安装步骤

将本仓库克隆到 Antigravity 的本地插件目录即可：

```bash
git clone https://github.com/skyued/antigravity-context-halo.git ~/.gemini/config/plugins/context-halo
```

然后重启或重载 Antigravity，并在插件管理中启用 **Context Halo**。

## 目录结构

```text
.
├── assets/
│   └── logo.svg                 # 插件图标
├── plugin.json                  # Antigravity 插件清单
├── sidecars/
│   └── context_ring/
│       ├── main.mjs             # Sidecar 入口服务
│       ├── analyzer.mjs         # 上下文 Token 分析与分类拆解
│       ├── cdp.mjs              # 桌面端页面通信模块
│       ├── overlay.mjs          # 输入框悬浮光环与详情卡片注入
│       ├── index.html           # 辅助面板 Web UI
│       ├── package.json
│       └── sidecar.json
├── LICENSE
└── README.md
```

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
