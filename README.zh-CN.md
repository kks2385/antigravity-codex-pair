# Codex App Bridge

[English](README.md) | **简体中文**

[![CI](https://github.com/kks2385/codex-app-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/kks2385/codex-app-bridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

一款**零第三方依赖**的 Antigravity 插件：通过官方 `codex app-server --listen stdio://` 协议桥接本机 OpenAI Codex，支持 Antigravity 原生后台长任务、与 Codex Desktop App 共享会话、锁冲突自动分叉续聊、首次使用自选工作流以及结构化用量与额度回执。

---

## 为什么做 Codex App Bridge？

直接使用默认的 `codex mcp-server` 常会遇到几个痛点：派发给 Codex 的会话在 Codex Desktop App 侧边栏里看不到、长任务受限于同步调用超时、缺少速度档位/额度查询手段，以及同时在 Desktop App 查看线程时容易撞 writer 锁。

**Codex App Bridge** 用单个零依赖 Node.js ESM 脚本（`scripts/codex-app-mcp.mjs`）直连官方 `codex app-server`：

- **单文件、零外部 npm 依赖**：只用 Node.js 标准库；自动跨平台探测 Codex CLI（覆盖 npm、PATH、Homebrew、`nvm`、`fnm`、`volta`、`mise`、`asdf`；Windows 下优先直启 `node + codex.js`，避开多余的 `cmd.exe` 包装层）。
- **与 Codex Desktop App 深度共生**：
  - **临时线程与正式线程分流**：一次性只读快查走 `ephemeral: true` 不刷屏侧边栏；开发/审查/多轮任务走持久化线程，汇报时附带 `codex://threads/<thread_id>` 一键直达链接。
  - **撞锁自动分叉续聊**：你在 Codex Desktop App 中打开查看原线程导致 writer 锁冲突时，桥接器自动通过 `thread/fork` 继承完整上下文续聊，且仅尝试归档由桥接器自身登记的旧分叉线程，不误动手动创建的线程。
- **适配 Antigravity 原生后台长任务**：
  - `codex_app_start` 与 `codex_app_continue` 配置 `background: "always"`（宿主超时 `43260s`），派单后等待系统通知即可，主对话无需循环轮询刷屏。
  - **三段式超时 + 子进程树回收**：启动握手（`120s`）、无活动静默检测（`60–7200s`，默认 `1200s`）、总时长上限（最高 `43200s` / 12 小时），配合 `codex_app_cancel` 发送 `turn/interrupt` 并清理子进程树。
- **细粒度档位控制与多模态输入**：支持指定 `model`、`service_tier`（`default` / `priority` / `ultrafast`）、`effort` 推理深度、持久化线程标题 `title`、本地图片 `images` 传参，以及 `client_request_key` 幂等找回。
- **首次使用自选模式并持久化**：首次派单前弹一次引导卡让用户自选默认工作流，保存在 `${PLUGIN_DATA}/preferences.json`，跨对话自动沿用、不重复打扰。
- **一条命令本机环境自检（`--doctor`）**：快速核验 Node.js、Codex CLI 路径、`app-server` 握手、默认配置与可用模型数量。

---

## 架构示意

```mermaid
flowchart LR
    U[Antigravity 中的用户] --> AG[Antigravity 宿主与主代理]
    AG -->|MCP stdio + 原生后台任务| MCP[codex-app-mcp.mjs]
    MCP -->|纯本地 JSON 读写| PREF[preferences.json 与 bridge-state.json]
    MCP -->|codex app-server --listen stdio://| CLI[本机 OpenAI Codex CLI]
    CLI -->|共享本机配置与持久化会话| APP[Codex Desktop App]
    APP -.->|codex://threads/id 直达链接| U
```

---

## 环境要求

- **Google Antigravity**（2.0+，支持插件系统与 `${PLUGIN_ROOT}` / `${PLUGIN_DATA}`）
- **Node.js 18+**（推荐 Node.js 20+ 或 22+）
- 本机已安装并登录 **OpenAI Codex CLI**（`@openai/codex`，可通过 `codex --version` 验证）

---

## 安装方式

### 方式一：下载 GitHub Release 压缩包（推荐）

1. 前往 [GitHub Releases](https://github.com/kks2385/codex-app-bridge/releases) 下载 `codex-app-bridge-<version>.zip`。
2. 解压到 Antigravity 插件目录：
   - **Windows**：`%USERPROFILE%\.gemini\config\plugins\codex-app-bridge\`
   - **macOS / Linux**：`~/.gemini/config/plugins/codex-app-bridge/`
3. 在 Antigravity 的 **Customizations / Plugins** 页面确认插件已启用。

### 方式二：直接克隆仓库

**Windows（PowerShell）：**
```powershell
git clone https://github.com/kks2385/codex-app-bridge.git "$env:USERPROFILE\.gemini\config\plugins\codex-app-bridge"
```

**macOS / Linux：**
```bash
git clone https://github.com/kks2385/codex-app-bridge.git ~/.gemini/config/plugins/codex-app-bridge
```

### 运行自检（`--doctor`）

安装后可直接运行自检命令，核验 Node.js、Codex CLI 探测路径及 `app-server` 握手：

```bash
node ~/.gemini/config/plugins/codex-app-bridge/scripts/codex-app-mcp.mjs --doctor
```

> Windows PowerShell 下执行：
> `node "$env:USERPROFILE\.gemini\config\plugins\codex-app-bridge\scripts\codex-app-mcp.mjs" --doctor`

如 Codex 安装在非标准路径，可通过环境变量 `CODEX_JS_PATH`（指向 `@openai/codex/bin/codex.js`）或 `CODEX_BIN_PATH`（指向 `codex` 可执行文件）显式指定。

---

## 首次使用引导与偏好记忆

首次准备通过本插件调用 Codex 时，主代理会检查本地偏好并弹出一张单题引导卡，选定后写入 `${PLUGIN_DATA}/preferences.json`，后续所有新对话自动沿用、不再重复弹窗：

| 预设模式 | 选档卡片 | 写入前确认 | 用量与额度回执卡片 |
|---|---|---|---|
| **`interactive`**（推荐） | 新任务首轮弹卡，同阶段续聊自动沿用 | 开启 | 精炼引用卡片 |
| **`default_fast`** | 跳过（始终跟随 `~/.codex/config.toml`） | 开启 | 精炼引用卡片 |
| **`minimal`** | 跳过 | 开启 | 关闭（仅输出简洁结果与线程链接） |

使用中随时可在对话里一句话修改或重置偏好（例如：“把 Codex App Bridge 切到默认直跑模式”或“关掉选档卡片”）。

### 用量与额度回执卡片示例

> **Codex 执行回执** · 项目 `my-app` · [在 Codex App 中打开此对话](codex://threads/01900000-0000-7000-8000-000000000001)
> - **档位**：`gpt-6.3-astra` · 推理 `high` · 速度 `priority`（耗时 42.8s）
> - **消耗**：本轮 **48,920**（输入 42,100，缓存命中 78.4%，输出 3,420，推理 3,400）｜最近调用 16,200 · 线程累计 112,450
> - **额度**：周额度剩余 **84%**（已用 16%，周一 09:00 重置）

---

## MCP 工具清单

| 工具名 | 运行方式 | 用途说明 |
|---|---|---|
| `codex_app_start` | 原生后台（`always`） | 创建新的持久化或 `ephemeral` 临时 Codex 线程并执行一轮任务（支持 `model`、`service_tier`、`effort`、`sandbox`、`title`、`images`、`client_request_key` 与三段超时参数）。 |
| `codex_app_continue` | 原生后台（`always`） | 在已有持久化 `thread_id` 上继续对话；遇到 Codex Desktop App 占用 writer 锁时默认自动 `thread/fork` 续聊，并在完成后安全归档由桥接器创建的旧线程。 |
| `codex_app_inspect` | 前台同步（只读） | 只读查询本机 Codex：`models`（CLI、默认配置、模型能力及偏好状态）、`rate_limits`（套餐额度）、`threads`（按项目或标题分页检索）、`thread_read`（跨重启找回近期对话正文）。 |
| `codex_app_wait` | 前台同步 | 查看任务状态快照（`list_jobs: true` / `wait_seconds: 0`）、在桥接进程仍存活时按 `client_request_key` 找回断连任务或取回终态（内存注册表保留 30 分钟，最多 100 条，不跨桥接进程重启保留）。 |
| `codex_app_cancel` | 前台同步 | 显式中止运行中的任务（发送 `turn/interrupt` 并回收子进程树）；对已结束任务幂等。 |
| `codex_app_preferences` | 前台同步（纯本地） | 毫秒级 `get` / `set` / `reset` 本地偏好文件（`${PLUGIN_DATA}/preferences.json`），不拉起 Codex 子进程。 |

---

## 安全与权限边界

- **默认只读**：省略权限参数时固定使用 `sandbox: "read-only"` 与 `approval_policy: "never"`。
- **无头安全保护**：`codex app-server` 发出的交互式审批请求会被自动拒绝；工具 schema 有意不开放 `danger-full-access`。
- **显式授权写入**：只有经过用户确认的写入任务才会显式传入 `sandbox: "workspace-write"`（限定在目标工作区目录内）。
- **安全归档范围**：撞锁自动分叉后的旧线程归档仅作用于桥接器自己在 `bridge-state.json` 中登记的线程，不会误操作用户在 Codex Desktop App 中手动创建的对话。

---

## 可选进阶协作模板

如果你希望在通用桥接规则之上叠加“用户（拍板）— 主代理（产品经理与验收）— 本机 Codex（执行工程师）”的分工约定，可参考 [`examples/`](examples/) 中的模板按需复制：

- 中文版：[`examples/pm-codex-workflow.zh-CN.md`](examples/pm-codex-workflow.zh-CN.md)
- English：[`examples/pm-codex-workflow.md`](examples/pm-codex-workflow.md)

---

## 本地开发、测试与打包发布

运行零依赖自动化回归测试（使用本地 mock `codex app-server`，无需登录 OpenAI 账号）：

```bash
node --test tests/bridge.test.mjs
```

打包干净的发布压缩包至 `dist/`（自动剔除 `tests/`、`.git/` 与运行态文件）：

```bash
node scripts/pack-release.mjs
```

---

## 常见问题

- **Antigravity 启动后提示找不到 Codex CLI**：先运行 `--doctor` 检查解析结果；如果 Node/Codex 装在非常规路径，设置环境变量 `CODEX_JS_PATH` 或 `CODEX_BIN_PATH` 即可。
- **提示模型或速度档位不支持**：调用 `codex_app_inspect(action="models")` 查看各模型具体支持的速度档位（如 `ultrafast`）与推理深度，或运行 `--doctor` 核对当前 `@openai/codex` 版本、默认配置与模型数量；升级全局 `@openai/codex` 通常可解决旧模型目录报错。
- **在 Codex Desktop App 中查看线程时发生撞锁**：保持默认的 `fork_on_lock: true`，桥接器会自动分叉续聊，后续轮次使用返回的新 `thread_id` 即可。

---

## Roadmap

- 可选 Antigravity MCP App 侧边栏状态面板（v1.0.0 保持零依赖单文件轻量定位，视后续反馈决定是否单独引入）。
- 更多预设模板与按项目覆盖默认档位的配置能力。

---

## 开源协议

[MIT](LICENSE) © 2026 kks2385
