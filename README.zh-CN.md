# Antigravity × Codex 搭档

[![最新版本](https://img.shields.io/github/v/release/kks2385/antigravity-codex-pair?label=%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC)](https://github.com/kks2385/antigravity-codex-pair/releases/latest)
[![累计下载](https://img.shields.io/github/downloads/kks2385/antigravity-codex-pair/total?label=%E7%B4%AF%E8%AE%A1%E4%B8%8B%E8%BD%BD&color=brightgreen)](https://github.com/kks2385/antigravity-codex-pair/releases)
[![CI 状态](https://img.shields.io/github/actions/workflow/status/kks2385/antigravity-codex-pair/ci.yml?branch=main&label=CI)](https://github.com/kks2385/antigravity-codex-pair/actions/workflows/ci.yml)
[![协议: MITNC-1.0](https://img.shields.io/badge/%E5%8D%8F%E8%AE%AE-MITNC--1.0-red.svg)](LICENSE)

[English](README.md) · [推荐协作方式](examples/pm-codex-workflow.zh-CN.md) · [安装与升级](#安装与升级) · [版本下载](https://github.com/kks2385/antigravity-codex-pair/releases) · [更新记录](CHANGELOG.md) · [MITNC-1.0](LICENSE)

> **Codex Pair**（`codex-pair` · v2.4.0）——连接 Antigravity 与 Codex 的双向协作桥：在 Antigravity 中委派任务，通过原生 **Codex Live** 侧栏只读追踪进展、运行中追加指令并在汇报阶段直达 Codex 桌面端，结合隔离 Git 草稿先审后写；也可在 Codex 中反向发起并续聊 Antigravity 桌面对话。

![Antigravity × Codex 搭档完整协作流程：口语化提需求、Antigravity 拆解派单、Codex Live 实时追踪与离线看板交付](https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/docs/media/workflow-zh.png)

## 核心能力

1. **原生进度侧栏与会话直达**。Codex Live 在线时，代理会为正在执行的持久任务提供只读侧栏入口。你可以查看指令、计划、推理摘要、命令和回复，也可以在执行期间追加指令（Steer）。为避免提前占用 Codex 桌面端的写入锁，代理默认在任务汇报时提供 `codex://threads/…` 线程直达链接，也可按要求提前提供。
2. **隔离 Git 草稿**：按需在独立 Git 副本中修改代码（完整带入本地未提交改动与未忽略新文件），审阅语法高亮的完整差异并核查冲突后再逐字节写回，不触碰原暂存区，也不擅自新增提交。
3. **双向桌面协作**：支持 Antigravity 向 Codex 委派任务，也支持在 Codex 内反向发起并续聊 Antigravity 桌面对话；内置防递归保护，两端各自保留原生历史。
4. **内置中英双语控制台（MCP App）**：在侧栏集中查看 Codex 状态、Codex 剩余额度、运行中任务与草稿工作区，支持三张常显预设卡片与高级设置（含显示语言、记录顺序与最高 20 个并发任务上限），零外部依赖。

![Codex Pair 中英双语控制台、隔离 Git 草稿语法高亮 Diff 与深色 Codex Live 侧栏](https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/docs/media/console-live-zh.png)

## 一种推荐的协作方式

插件本身不限定用法。开发者日常较常用的一种分工，是让 **Antigravity** 承接前期模糊需求的澄清、方案拆解与结果总结，将深度代码库排查、复杂编程与边界验证交给 **Codex**，再结合 Codex Live 实时追踪、隔离草稿与桌面端直达链接完成审阅确认。

如需参考完整示例与可选的个人规则片段，见 [Antigravity × Codex 推荐协作方式](examples/pm-codex-workflow.zh-CN.md)。

<details>
<summary>更多特性：按任务选档、图片附件、原生代码审查、仅撤回历史、用量回执与自更新模型目录</summary>

- **精细选档与图片附件**：支持逐任务指定模型、速度档位（标准 / 快速 / 极速）和推理强度，支持最多 8 张本地图片附件；支持最长 12 小时后台等待与临时/持久线程分流。
- **原生代码审查与仅撤回历史**：支持独立上下文的代码审查（未提交改动、基准分支、指定 Commit、自定义要求），以及两步预览确认撤回最近一轮对话（**仅修改对话历史，磁盘文件保持原样**）。
- **结构化用量回执**：分别汇报本轮、末次调用与线程累计令牌、缓存命中率、剩余额度与重置时间。
- **自更新反向模型目录**：反向调用支持中英文自然语言选模型与思考等级（如 `Neon 超高`、`Claude Opus 5.5 高`），自动匹配单根/多根项目并按需刷新模型清单。
- **跨平台零依赖与体检**：仅依赖 Node.js 内置模块，自动发现 Windows / macOS / Linux 常见版本管理器中的 Codex CLI，内置 `--doctor` 诊断命令。

</details>

---

## 安装与升级

升级前请先等待运行中的任务结束。如果你正在使用 v2.2.x，请先阅读下方的[迁移步骤](#从-v22x-升级)，再安装 v2.4.0。

**使用 Antigravity CLI 安装**时，可直接指定 GitHub 仓库地址。

```sh
agy plugin install https://github.com/kks2385/antigravity-codex-pair
```

**使用一键脚本安装或升级**时，请按操作系统选择以下命令。命令会执行仓库 `main` 分支上的安装脚本，从 GitHub Releases 下载最新版本的 ZIP 附件。

**Windows · PowerShell 5.1 或 7 及以上版本** · [查看 install.ps1](https://github.com/kks2385/antigravity-codex-pair/blob/main/scripts/install.ps1)

```powershell
& ([scriptblock]::Create((Invoke-RestMethod -UseBasicParsing -ErrorAction Stop -Uri 'https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/scripts/install.ps1')))
```

在 Windows 上，插件目录因被占用而无法重命名时，脚本会先备份整个目录，再逐个更新其中的文件。如果文件仍被占用，请在 Antigravity 中停用 Codex Pair 或关闭 Antigravity，然后重试。

**macOS / Linux · 需要 sh 或 bash、curl 和 Python 3** · [查看 install.sh](https://github.com/kks2385/antigravity-codex-pair/blob/main/scripts/install.sh)

```sh
script=$(curl -fsSL https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/scripts/install.sh) && sh -c "$script"
```

脚本会在临时目录中解压并校验 ZIP，检查根目录下的 `plugin.json`。如果目标目录非空，脚本会先确认其中安装的是 Codex Pair，再备份并更新插件。更新失败时，脚本会尝试还原旧版。请提前另存对插件文件的本地修改。脚本会保留 `PLUGIN_DATA`、草稿和旧插件目录。安装完成后，请在 **Customizations / Plugins** 中启用 **Codex Pair**，然后重新加载 Antigravity。

如需指定版本或离线安装，可将脚本保存到本地，在 `.\install.ps1` 或 `sh install.sh` 后加上以下参数。指定本地 ZIP 后，脚本会优先使用该文件并跳过下载。请只使用来源可信的安装包。

| 用途 | PowerShell | macOS / Linux |
|---|---|---|
| 指定版本 | `-Version v2.4.0` | `--version v2.4.0` |
| 指定插件安装目录 | `-InstallDir 路径` | `--dir 路径` |
| 使用本地 ZIP | `-ZipPath 文件路径` | `--zip 文件路径` |
| 跳过版本检查和体检 | `-SkipDoctor` | `--skip-doctor` |

离线测试时，可将环境变量 `CODEX_PAIR_RELEASES_API` 设为本地模拟服务的发布接口地址，例如 `http://127.0.0.1:8080/releases`。脚本会在地址末尾追加 `/latest` 或 `/tags/<版本标签>`。

**手动安装**时，从 [GitHub Releases](https://github.com/kks2385/antigravity-codex-pair/releases) 下载 `codex-pair-2.4.0.zip`，解压到脚本默认使用的 `~/.gemini/config/plugins/codex-pair` 目录（Windows 为 `%USERPROFILE%\.gemini\config\plugins\codex-pair`），确保 `plugin.json` 直接位于该目录下。手动升级前请先备份旧版，完成后启用插件并重新加载 Antigravity。

**运行 Codex Pair** 需要支持插件的 Antigravity 桌面端、Node.js 18 或更高版本（建议 20 以上），以及已在本机登录的 Codex CLI（`@openai/codex`）。隔离草稿需要 Git，控制台需要客户端支持 MCP Apps，从链接直接跳转线程需要 Codex 桌面应用已注册 URL 处理程序。

本机有 Node.js 时，安装脚本会自动运行下列前两条命令。若体检未通过，已安装的插件会保留。请根据输出检查 Codex CLI 登录状态等提示项，然后在插件目录中重新运行体检。第三条命令可输出 JSON 格式的结果。

```sh
node scripts/codex-app-mcp.mjs --version
node scripts/codex-app-mcp.mjs --doctor
node scripts/codex-app-mcp.mjs --doctor --json
```

如果从图形界面启动时找不到 Codex，可在宿主环境中将 `CODEX_JS_PATH` 指向 CLI 的 JavaScript 入口，或将 `CODEX_BIN_PATH` 指向可执行文件。

### 从 v2.2.x 升级

从 v2.3.0 起，插件标识由 `antigravity-codex-pair` 改为 `codex-pair`。两版的显示名称都是 **Codex Pair**，Antigravity 会将它们识别为两个独立插件。

1. 在旧版插件中应用或另存未合并的 Git 草稿。确认升级完成前，请保留旧版安装目录和数据目录。新版默认使用 `~/.gemini/antigravity/plugin_data/codex-pair`，不会自动导入旧版草稿和偏好设置。
2. 如果已启用反向调用，请在旧版 `antigravity-codex-pair` 目录中运行 `node scripts/codex-app-mcp.mjs --disable-reverse`。新版会识别旧版的注册配置，并保留原文。
3. 停用旧版插件，按上述任一方式安装 v2.4.0。在 **Customizations / Plugins** 中启用 `codex-pair`，重新加载 Antigravity，然后在新版控制台中检查偏好设置。
4. 如需恢复反向调用，请在新版 `codex-pair` 目录中运行 `node scripts/codex-app-mcp.mjs --enable-reverse`，在 **Automations / Sidecars** 中启用 **Codex Reverse Bridge**，再重新加载 Codex。

### 从更早版本升级

**从 `antigravity-codex-bridge` v2.1.x 或 `codex-app-bridge` v2.0.0 升级**时，请先用旧版插件应用或另存未合并的草稿改动。若已启用反向桥接，先在旧插件目录运行 `node scripts/codex-app-mcp.mjs --disable-reverse` 停用旧注册。安装 `codex-pair` 后，在插件管理中停用旧版、启用新版，再重新加载 Antigravity。如需恢复反向桥接，请在新目录运行 `node scripts/codex-app-mcp.mjs --enable-reverse`，然后重新加载 Codex。

**从 v1.0.0 升级说明**：原有工作偏好会自动保留并补齐 v2 高级设置默认值，下次保存时升级为版本 2 格式。注意三处接口变化：仅 `codex_app_wait` 在后台运行；原 `codex_app_cancel` 合并为 `codex_app_control(action="cancel")`；写锁冲突默认改为先询问再决定是否派生分支。完整变更见 [CHANGELOG.md](CHANGELOG.md)。

---

## 快速上手与控制台

安装完成后，可以直接在 Antigravity 对话里自然地提需求：

- “让 Codex 审查当前未提交的代码改动，运行期间用 Codex Live 看进度，完成后把结果和桌面端链接发给我。”
- “用隔离草稿模式让 Codex 重构这个模块，改完先给我看完整差异。”
- “打开 Codex Pair 控制台。”

也可以从侧栏或侧面板的 **+** 菜单打开 **Codex Pair** 控制台。面板会先展示本地信息，再异步拉取诊断状态、默认模型、各时间窗口的剩余额度、重置时间和点数余额（服务端未上报的项显示为 `—`），点击**刷新**可手动更新：

- **工作方式**：三张常显说明卡片直接对比——**任务选档**（新任务先选模型、速度和推理强度，完成后显示用量）、**默认标准**（沿用 Codex 默认设置，显示用量摘要）、**默认精简**（沿用 Codex 默认设置，隐藏用量摘要）。三项默认都开启**写入前确认**；单独勾选复选框后会自动匹配对应预设或显示“自定义”，切换预设时保留高级设置。
- **运行中与最近任务**：面板可见且有活动任务时约每 2 秒自动刷新，空闲降频、隐藏暂停。支持**在 Codex 中打开**、**复制链接**（剪贴板不可用时提供可选中文本框）、普通任务中**追加指令**，以及两步确认**取消任务**。关闭面板不会中断运行中的任务；若侧栏由另一进程托管，仍可查看摘要，需要控制任务时回到发起任务的对话操作。
- **草稿工作区**：汇总当前隔离草稿及变更文件数，支持查看完整差异、两步确认应用变更或丢弃草稿。
- **高级设置**默认折叠。在**界面**中可统一设定控制台与 Codex Live 的显示语言（默认跟随宿主/系统，也可固定为简体中文或 English）以及 Codex Live 执行记录的排列顺序（默认正序最新在下，可选倒序最新在上）。在**输出与搜索**中可以调整推理摘要、回复详略和联网搜索，选择“沿用 Codex 默认”可清除对应设置。**协作与超时**提供提问处理、会话占用处理方式、完成后保留会话、草稿工作区、超时和并发设置。**反向调用**提供注册开关和反向默认模型设置。

在**协作与超时**中，点击**保存超时设置**可同时保存总超时、空闲超时和最大并发任务数。每个桥接进程默认最多同时运行 10 个任务。可将 `advanced.max_concurrent_tasks` 设为 1 至 20 的整数。调低上限后，已启动的任务会继续运行。

打开 [Codex Live](sidecar://codex-pair/live/) 后，侧栏默认跟随当前对话中最后派发的任务。下拉框按派单时间列出任务，跨天的记录同时显示日期，同一 Codex 线程有多轮时自动追加 `-1`、`-2`、`-3` 等序号（单轮不加）。多项任务并发时，即使先派的任务仍在运行，侧栏也会保留后派任务的最终回复。当前对话暂无任务时，可以点击**查看其他对话的任务**，再从下拉框中选择任务。

回看较早的任务时，如果当前对话新派的任务正在运行，侧栏会自动切换一次。你可以再次选回旧任务。选中文字或操作控件时，侧栏会保留当前页面。如果刷新时新任务已经结束，侧栏会提示有新的任务结果。点击**回到最新**，或在下拉框中选择最新任务、**自动跟随当前对话**，即可恢复自动跟随。

每条回复和原生代码审查结果最多显示 200,000 个字符。每项任务最多保留 500 条执行记录，正文和输出合计上限为 4 MiB。脱敏或达到上述限制后，侧栏显示的内容可能缩短。完整回复可在 Codex 桌面端查看。要查看草稿，请先在控制台点击**查看差异**保存预览，再在侧栏展开**草稿差异**。侧栏此时才读取补丁的前 64 KiB，脱敏后显示，磁盘上的原补丁保持不变。

### 查看结果后，继续在 Antigravity 里聊

即使只看一眼结果，Codex 桌面端也可能占用会话，导致 Antigravity 下次无法续聊。在控制台的**高级设置 → 协作与超时 → 完成后保留会话**中，可以选择保留 5、10、15 或 30 分钟。默认关闭。每个桥接进程只保留最近一个符合条件的会话，不占用并发任务名额。

任务完成或超时时，汇报仍会附上可用的桌面端链接。会话保留期间，点链接或**在 Codex 中打开**都可以查看结果。桌面端可能提示“已在另一个应用中打开”，此时只能查看，暂时不能在桌面端发消息、归档或删除。你可以直接在原 Antigravity 窗口续聊。

想回桌面端操作时，可以用以下任一方式交还会话。

1. 在**运行中与最近任务**上方点**交还给 Codex 桌面端**。
2. 点**交还并在 Codex 中打开**，同时打开该会话。
3. 在原对话里说“把这个会话交还给 Codex 桌面端”。

如果桌面端还显示只读，点**重试**。若控制台提示另一个窗口正在保留会话，请回原窗口交还。时间到、关闭这项设置、另一个符合条件的会话完成或桥接进程退出时，原会话也会自动交还。关闭控制台面板不会提前交还。

只有正常完成的新会话和续聊才可能保留，包括从桌面端接着聊的会话。临时任务、原生审查、草稿、取消、失败和超时的任务都会跳过。若有排队消息、仍在进行的目标、运行中的后台终端、其他已加载的会话，或归档涉及当前会话、需要恢复其他会话，也会跳过。Codex CLI 不支持这些检查时，任务照常完成，随后立即退出。

保留期间，本轮使用的 Codex 进程和已启动的工具可能仍在运行。尤其在 Windows 上，重命名、移动或删除工作目录前请先交还。在其他工具里向同一会话添加排队消息，可能让 Codex 自动开始下一轮。插件发现后会停止保留，并尝试中断意外开始的任务。请先检查会话和文件，再决定是否重发。

---

## 共享项目工作区

建议在 Antigravity 与 Codex 桌面端打开**同一个项目根目录**。新建持久任务或审查线程时，传入真实工作目录的绝对路径 `cwd`。用 `codex_app_inspect(action="projects", cwd=..., limit=20)` 可以查看本机项目和根目录，匹配项排在前面。

- 默认的 `project_policy="auto"` 会将已登记项目下的子目录对齐到项目根目录。桥接程序在新线程的开发者指令末尾注明你最初指定的子目录，并在回执中返回 `project_resolution="snapped_to_project_root"` 和 `requested_relative_dir`。支持项目接口时，还会向 Codex 传入核实过的项目 ID。
- 对齐后，命令的相对路径和工作区写入范围都以项目根目录为准。若只想在子包内运行命令，传入 `project_policy="use_cwd"` 保留指定目录。可以同时指定 `project_id`。部分桌面端版本仍按目录分组，此时子包线程可能单独显示。
- 未指定目录、没有匹配的项目、匹配有歧义、跨越内层 Git 仓库或项目库读取失败时，桥接程序会在派单前返回 `project_confirmation_needed`。仅安装 CLI 且确认没有已登记项目时，普通目录可直接使用。桥接程序拒绝外部传入的临时目录及插件、Codex 内部目录。
- 若明确选择“本次不设项目”，传入 `project_policy="none"`。任务使用 `PLUGIN_DATA/standalone` 下的空目录，只读执行，不指定项目 ID。写入、隔离草稿和代码审查需要真实工作目录。新建草稿线程在独立副本内执行，桥接程序在发出任务前核对目录和沙箱权限。

### 怎样选择项目

| 场景 | 确认卡片上的选择 |
|---|---|
| 已指定工作目录 | 若 `can_create_project=true`，首选“（推荐）在 Codex 新建项目「目录名」”。也可归入列出的已有项目，改用该项目的根目录和 `project_id`，或选择“不建项目，仅在当前目录执行”并使用 `use_cwd`。 |
| 未指定工作目录 | 选择已有项目。独立只读对话还可选择“本次不设项目”并使用 `none`。 |
| 对话绑定多个文件夹 | 目标明确时直接使用该目录。否则先从绑定的文件夹中选定主目录，再决定新建项目还是归入已有项目。 |
| 在“其他”中输入名称或完整路径 | 输入“磁浮梁”等简称时，主 Agent 调用 `codex_app_inspect(action="projects", search="磁浮梁")`，在全部项目名和根路径中查找包含该词的项目，不区分大小写。多个匹配项由你选择。新名称未匹配时会追问存放路径。输入绝对路径可直接建项或复用已有项目。 |

确认新建后，主 Agent 传入 `project_policy="create_project"` 和绝对路径 `cwd`，省略 `project_id`，使用持久线程。直接父目录必须存在，桥接程序只会按需新建最后一级文件夹。不能将文件系统根目录、用户主目录、主目录下的桌面、下载、文档文件夹本身，或已包含其他登记项目的上级目录建为一个项目。已有根目录直接复用，普通子目录仍对齐到父项目。独立的嵌套 Git 仓库可以单独建项。

首次建项会通过官方深链 `codex://threads/new?path=...` 唤起一次 Codex 桌面端。桌面端登记项目时会自动归入该目录下此前未分组的会话。桥接程序最多等待 10 秒，确认登记后返回 `project_resolution="created_project"`，并向服务端核实项目 ID。若无法唤起桌面端或登记尚未确认，任务会先在指定目录运行，回执中显示 `create_project_pending` 和提示。若桌面端弹出文件夹信任请求，请在那里确认。

## 处理 Codex 的中途提问

在控制台的**高级设置 → 协作与超时 → 提问处理**中选择策略。切换工作方式会保留这项偏好，已启动的任务沿用启动时的策略。

| 策略 | 处理方式 |
|---|---|
| 总是问我 `ask_user`（默认） | Antigravity 在原对话中展示问题和选项，由你回答。 |
| Gemini 先分流 `agent_triage` | Gemini 根据已有上下文和仓库事实回答已明确的问题，请你确认尚未明确的偏好和方案取舍。 |
| 全由 Gemini 决断 `agent_auto` | Gemini 在已授权范围内自行回答，不弹出提问卡片。 |
| 禁止 GPT 提问 `off` | 关闭提问工具。原生审查始终采用此设置。 |

**每组问题最多等待 5 分钟。** 超时后桥接程序自动提交空答案，Codex 可继续执行。等待期间暂停空闲计时，总时限仍然有效。此时可以取消任务，处理完问题后可继续追加指令。Codex Live 只读展示经过脱敏的问题、回答和来源，每条回答最多显示 240 个字符。只要有一道题标为敏感，桥接程序就跳过整组，记录固定提示。请勿在普通回答里输入密码或密钥。

直接使用 MCP 时，若返回 `needs_input=true`，请读取 `pending_input`。即使 `is_blocking=false`，也要按 `question_policy` 处理。下面的示例提交一组只有一道题的回答。

```json
{"action":"answer","job_id":"<job_id>","request_id":"<pending_input.request_id>","answers":[{"question_id":"path","values":["unit"],"source":"user"}]}
```

调用 `codex_app_control` 时，每题提交一项。用 `source` 标明回答来源，`user` 表示用户确认，`context` 表示 Gemini 根据上下文回答，`agent` 表示 Gemini 自主决定。整组跳过时省略 `answers` 并传入 `skip=true`。提交后对同一任务再调用一次 `codex_app_wait`。旧卡片返回 `auto_continued_on_timeout` 或 `stale_request` 时直接查询当前状态或结果，避免重复提交。

## 隔离 Git 草稿

默认关闭自动隔离，适合在改动范围较大或想先审再落盘时按需开启（单次任务请求 `draft_workspace=true`，或在控制台设为“写入 Git 项目时自动开启”）。

1. **创建独立副本**：桥接在 `PLUGIN_DATA/drafts/<draft_id>/repo` 中建立独立 Git 仓库，基线完整保留你当前工作区中可见的内容（含已暂存和未暂存修改、已跟踪删除以及未被忽略的新增文件），并保持子目录相对路径。请注意不要把敏感文件留在被快照的目录中。
2. **查看完整差异**：后续在同一线程中继续使用当前草稿。完整差异包含草稿仓库内已提交的改动。即使后来新增的忽略规则匹配了已跟踪文件，补丁仍会包含这些文件的改动。未跟踪且被忽略的文件仍会排除。
3. **确认应用变更**：控制台会自动提交已审阅的快照。直接调用 MCP 时，先用 `codex_app_draft(action="diff")` 查看差异，再将返回的 `snapshot` 连同 `draft_id` 和 `confirm=true` 传给 `action="apply"`。若预览已过期，须重新审阅并确认。桥接检查冲突、保存恢复副本后，按审阅时的文件内容逐字节写回源工作目录，保留源仓库暂存区，不自动创建提交。
4. **冲突处理与清理**：若源工作区已被其他人改动，草稿与补丁会完整保留供你核对处理；若出现恢复路径提示，请先核查恢复文件。确认**丢弃**会删除草稿目录及其中恢复文件，仍需使用的副本请先另行保留。

草稿应用或确认丢弃后，同一线程下次隔离写入时会从原工作目录新建草稿。请求 `workspace-write` 时，请设置 `draft_workspace=true` 或启用 `auto_on_write`，并省略旧的 `draft_id`。需要回到源目录时，显式传入 `draft_workspace=false`。原草稿失效后，只读续聊若未重新选择工作区，桥接会停止并提示。

*适用前提*：仓库需已有提交、索引正常且无进行中的合并/变基等操作；暂不支持稀疏检出、子模块、符号链接及特殊文件；可见快照总量上限为 50 MiB。请求隔离但仓库条件不满足时会直接停止，不会静默改为直接写入。

---

## 反向调用 Antigravity 桌面端（可选）

只使用 Antigravity → Codex 正向功能时，无需启用本功能。

### 启用步骤

1. 在控制台 **高级设置 → 反向调用** 中确认 **在 Codex config.toml 中启用**，桥接会在 `CODEX_HOME/config.toml`（默认 `~/.codex/config.toml`）中写入受管 `mcp_servers.antigravity_bridge` 配置块并保留其余内容（若已有同名配置会先报冲突）。
2. 在 Antigravity 桌面端打开 **Automations / Sidecars**（`sidecar://dashboard`），开启 **Codex Reverse Bridge**。
3. 重载 Codex 客户端后，即可在 Codex 中通过 `antigravity_start` / `antigravity_wait` / `antigravity_continue` 与 Antigravity 桌面端协作。

### 在同一个桌面对话中连续提问

同一任务的追问、修改和复核，默认保留 **`conversation_id`**，调用 `antigravity_continue`。每次调用 `antigravity_start` 都会新建独立对话。只有开始新话题，或用户明确要求切换模型或项目且原对话无法满足时，才需要新建。

桥接为每轮成功提交的消息分配一个新的 **`job_id`**，供 `antigravity_wait` 和 `antigravity_control` 使用。下表示例中的 `C1` 和 `J1` 至 `J3` 代表桥接实际返回的 ID。每轮收到回复后，再发送下一条消息。

| 轮次 | 发送消息 | 等待回复 |
|---|---|---|
| 第一轮 | `antigravity_start(title="版本发布计划", prompt="拟一份版本发布计划。")` 返回 `C1` 和 `J1` | `antigravity_wait(job_id="J1")` |
| 第二轮 | `antigravity_continue(conversation_id="C1", prompt="补充回滚步骤。")` 返回 `C1` 和 `J2` | `antigravity_wait(job_id="J2")` |
| 第三轮 | `antigravity_continue(conversation_id="C1", prompt="概括修订后的计划。")` 返回 `C1` 和 `J3` | `antigravity_wait(job_id="J3")` |

续聊沿用原对话的模型和项目设置。需要查看同一项目中的其他目录或文件时，在 `prompt` 中写明具体要求。若 `continue` 提示误传了新建对话专用的参数，本次消息尚未发送。确认原设置仍能满足要求后，去掉这些参数，用原对话 ID 重试。

### 找回对话与处理异常

忘记对话 ID 时，先调用 `antigravity_inspect(action="conversations")`。列表按最近活动时间降序排列，可结合标题、项目、子目录 `relative_dir` 和时间辨认原对话。有多个可能的目标时，请用户确认。新建时建议提供不含敏感信息的简短标题。桥接将标题整理为单行，最多保留 120 个字符。未指定时默认使用 `Codex delegation`，不会截取提示词作为标题。旧记录的标题可能为空。若某条记录显示 `scope_unavailable`，请在桌面端核实该对话所属的项目。

重试前先查看返回的 `next_action`。任务仍为 `running` 时，可以用原 `job_id` 继续等待。取消等待后，已提交的任务仍可能在桌面端运行。

| 错误码 | 处理方式 |
|---|---|
| `conversation_busy` | 当 `can_wait` 为真时，将 `active_job_id` 作为 `job_id` 传给 `antigravity_wait`。否则查看桌面端，等原对话空闲后再续聊。 |
| `unknown_conversation` | 用 `inspect` 找回桥接创建的对话 ID，核对是否误用了任务 ID，或切换了插件数据目录。 |
| `unknown_job` | 边车重启或任务过期会使任务 ID 失效，原对话可能仍在。查询对话列表，并在桌面端核实上一轮的结果。 |
| `agentapi_unavailable` | 发送程序未能启动。检查可执行文件和权限，修复后在原对话中重试。 |
| `delivery_uncertain` | 在桌面端检查原对话，避免自动重发或另开对话。下次续聊时，桥接会先核实上一轮是否结束。 |

### 可选的 Codex 规则

如需在项目中明确约定委派方式，可以将以下内容加入项目规则。启用反向桥接不会修改用户的 Codex 规则。

> 同一任务默认保留 `conversation_id`，用 `antigravity_continue` 续聊，并用每轮新的 `job_id` 等待回复。找不到对话 ID 时，先调用 `antigravity_inspect(action="conversations")`，无法唯一确定时请用户确认。仅在开始独立话题，或用户明确要求切换模型或项目且必须新建时，使用 `antigravity_start`。遇到忙碌、失败或送达不确定时，先核实原对话，禁止通过新建对话绕过异常。

### 工作区匹配方式

| 使用场景 | 处理方式 |
|---|---|
| 通用讨论或写作 | 省略 `cwd` 和 `project_id`，创建无项目的独立对话。 |
| 从指定目录发起 | 传入已有目录绝对路径 `cwd`，自动匹配包含该目录且层级最深的已登记项目根目录（支持普通文件夹、Git 文件夹与多根目录项目）；无匹配时退回独立对话并在 `notices` 说明。 |
| 必须读写项目文件 | 设置 `require_project: true`，无法匹配项目时在发送提示词前停止。 |
| 显式指定项目 | 先用 `antigravity_inspect(action="projects")`（可按 `cwd` 筛选）查出项目，再传 `project_id` 启动；列表自动排除内部边车项目并统计跳过项。 |

### 自然语言选模型与目录刷新

在 **高级设置 → 反向调用** 中可设定新对话的默认模型：

- 选择 **自动分配（未指定具体模型）** 会保存 `null`，桥接向 Desktop 发送 `pro` 路由（由服务端分配，不跟随桌面端界面当前选项）。
- 常用模型包括 **Gemini Neon、Gemini Carbon、Gemini Hydrogen、Gemini Helium、Claude Opus 5.5 和 Claude Sonnet 5.5**。仍可使用 `Gemini 4 Neon` 等旧称。只有在新对话首轮指定具体模型 ID，且最终回复报告的 ID 与请求一致时，新模型才会获得“桥接已验证”标记。
- 企业版模型、Orchestrator 及其他发现项默认折叠，勾选 **显示企业版及其他参考模型** 即可在本地展开（实际访问权限取决于账号套餐与管理员设置，见 [Antigravity 模型说明](https://antigravity.google/docs/models.md) 与 [企业版型号及档位](https://antigravity.google/docs/business/models/)）。

在 Codex 中发起任务时，可以直接用中英文自然语言指定模型和思考等级（仅解析 `model` 与 `effort` 参数，不会从任务正文猜选）：

| `antigravity_start` 参数示例 | 发给 Desktop 的模型 |
|---|---|
| `"model": "氦"` 或 `"model": "Helium"` | `gemini-helium-high`（默认高档） |
| `"model": "Neon 超高"` 或 `"model": "Neon", "effort": "extra"` | `gemini-4-neon-xhigh` |
| `"model": "Carbon 高"` | `gemini-4-carbon-high`（Carbon 当前支持低、中、高三档） |
| `"model": "Claude Opus 5.5"` | `claude-opus-5-5-medium`（未指定等级时用目录默认档并写入 `notices`） |
| `"model": "Sonnet", "effort": "高"` | `claude-sonnet-5-5-high` |
| 仅传 `"effort": "低"` | 在控制台已选模型系列内切换为低档（自动分配时需同时指定系列） |

本次桌面端实测中，Claude Opus 5.5 与 Sonnet 5.5 开放低、中、高三档，随包目录同步提供这三档（默认中档）；解析器与控制台同时保留独立的 `max`（最大档）支持，与 `xhigh`（超高档）分开处理，目录列出 `max` 的未来系列可直接显示与解析。遇到歧义（如仅传 `"Gemini 4"`）会返回 `ambiguous_model` 候选列表而不乱猜；未知新模型可直接传完整 ID（省略 `effort`）透传。若 Desktop 明确拒绝某模型或档位，桥接可附带 `suggested_models` 建议，不会自动改选或重发。

**按需更新模型清单（无需升级插件）**：
- 打开控制台和启动新对话均只读本地缓存，不触发联网或磁盘扫描。
- 点击控制台 **刷新模型清单**（或调用 `inspect` 传 `refresh: true, scan_history: true`）时：请求[本仓库模型目录](https://github.com/kks2385/antigravity-codex-pair/blob/main/catalog/reverse-models.json)与可选 `agy --output-format json models`（各限 5 秒，失败自动保留上次有效快照或随包基线，可用 `CODEX_BRIDGE_MODELS_CATALOG_URL` 指向可信 HTTPS 副本），并读取最近最多 30 份桌面端精简日志末尾 128 KiB（仅记录模型 ID 与时间，不存正文或路径，过滤 `*-tiered-*` 内部路由变体）。

---

## 进阶与技术参考

### 工具清单与权限边界

不支持 UI 扩展的客户端可见 9 个正向工具；支持 MCP Apps 或 Antigravity UI 扩展的客户端额外获得 `codex_app_console`（传入 `{}` 打开 `ui://codex-pair/console.html`）：

| 工具 | 用途 |
|---|---|
| `codex_app_start` | 发起新 Codex 任务（支持 `prompt`、`cwd`、`title`、`ephemeral`、`images` 等）。 |
| `codex_app_continue` | 续聊指定 `thread_id`，自动继承其草稿绑定。 |
| `codex_app_wait` | 后台等待任务提问或结束，任务结束时返回完整结果。 |
| `codex_app_control` | 用 `answer` 回答或跳过问题，用 `steer` 向运行中的普通任务追加指令，或用 `cancel` 取消任务。用 `release_session` 交还会话，传入 `thread_id` 和回执中的 `hold_id`，无需 `job_id`。若追加指令返回 `uncertain`，请先核实任务进展，避免重复发送。 |
| `codex_app_review` | 在独立上下文中发起原生代码审查（`uncommitted`、`base_branch`、`commit`、`custom`）。 |
| `codex_app_revert` | 两步预览（`preview`）并确认（`confirm` + `target_turn_id`）撤回最近一轮对话。**只改对话历史，磁盘文件不变。** |
| `codex_app_draft` | 管理隔离草稿（`list`、`diff`、`apply`、`discard`）。 |
| `codex_app_inspect` | 前台查询 `projects`、`jobs`、`doctor`、`reverse_status`、`reverse_models`、`models`、`rate_limits`、`threads`、`thread_read`。 |
| `codex_app_preferences` | 读写或重置本地偏好，启用或停用反向桥接注册。 |

默认权限固定为 `sandbox="read-only"` 与 `approval_policy="never"`，无头桥接会拒绝交互式审批请求；允许修改文件必须显式传入 `sandbox="workspace-write"`（关闭界面上的“写入前确认”不会放宽沙箱权限）。

### 运行机制与协议细节

- **前台握手与后台等待**。调用 `start`、`continue`、`review` 时省略 `wait_seconds`，前台最多等待 15 秒。如果线程尚未确认，代理会按任务编号调用一次 `codex_app_inspect(action="jobs", job_id=…)`。对于已确认且仍在运行的持久任务，包括分叉后的任务，桥接程序会在生成回执时检查本机侧栏；代理先发起一次不限时的 `codex_app_wait(job_id=…)`，待其转入后台等待后，在无工具调用的最终可见回复中展示一次 [Codex Live](sidecar://codex-pair/live/) 入口（当回执 `live_link` 非空时）。为避免提前占用写入锁，除非用户要求，代理会在任务完成或超时汇报时再提供桌面端 `deep_link`。
- 同一任务同时只保留一个不限时的 `codex_app_wait(job_id=…)`，每次处理完提问后重新等待。首个不限时等待请求默认拥有取消权。只查看进度时，可使用 `inspect` 或设置 `cancel_on_abort=false`。同一进程内重试时，使用相同的 `client_request_key` 和执行参数即可找回原任务。默认总超时为 43,200 秒（可设 10–43,200 秒），空闲超时为 1,200 秒（可设 60–7,200 秒）。追加指令不延长总时限。
- **会话被占用时**，`locked` 表示本轮尚未启动。切换桌面端标签页后，会话仍可能被占用。默认询问是否**重试原对话**（`fork_policy="never"`）或**创建分支并继续**（`fork_policy="force"`，带上返回的 `last_turn_id`）。`advanced.on_writer_lock` 与 `advanced.keep_session_after_turn` 分别设置。若返回 `held_by_other_window=true`，请回原窗口交还，即使启用了 `auto_fork_and_archive` 也不会自动分支或归档。其他情况下，分支任务成功后仅尝试归档桥接创建的原会话。若暂时受阻，后续任务完成时会在原会话空闲且未变化的情况下重试。`busy` 表示有任务在运行或尚未清理完毕。
- **续聊时核对项目归属（高级接口）**。直接调用 MCP 时，可从同一线程此前成功任务的结构化回执中取得服务端 `project_id`，作为 `expected_project_id` 传给 `codex_app_continue`。桥接程序在恢复或分叉前核对原线程，发送提示词前再次核对目标线程。如果项目不符或无法确认归属，桥接程序会停止本轮任务，不发送提示词。`codex_app_inspect(action="projects")` 的候选列表可能含有桌面端本地 ID，请勿直接代用。该参数不限制工作目录 `cwd`。必须使用原线程时，同时指定 `fork_policy="never"`。省略 `expected_project_id` 即沿用默认行为。
- **反向回执与续聊细节**：`antigravity_wait` 返回工作区归属字段（`conversation_scope`、`project_id`、`project_matched`、`project_resolution`）以及模型回执字段（`model_requested`、`model_reported`、`models_observed`、`model_source`、`effort_source`、`model_match`、`model_match_status`：`exact / mismatch / auto_routed / unreported`）。即使长回复正文从完整日志补回，`usage` 仍仅统计最终回复步骤的有效 `input_tokens`、`cache_read_tokens` 和 `output_tokens`；正文超 200,000 字符时返回 `reply_truncated: true`。上一条续聊送达不确定时，下次续聊会先核对桌面端状态与日志，无法确认完成时返回 `busy` 而绝不自动重发。`antigravity_control(action="cancel")` 仅停止桥接等待，已在桌面端运行的任务需在 Antigravity 内手动停止。
- **反向注册命令行（可选）**：在已安装插件目录中也可直接执行以下命令（停用边车服务需在桌面端单独操作）：

```sh
node scripts/codex-app-mcp.mjs --reverse-status --json
node scripts/codex-app-mcp.mjs --enable-reverse
node scripts/codex-app-mcp.mjs --disable-reverse
```

边车服务仅监听本机回环地址并校验随机 Bearer 令牌，无需单独安装 `agy`。API 层仍兼容单独传入 `pro`、`flash` 或 `flash_lite`。

---

## 本地数据与故障排查

- **妥善保管 `PLUGIN_DATA`**：存放偏好设置、线程归属、`reverse-catalog.json`、`reverse-models.json`、草稿仓库与恢复副本、反向会话元数据以及含本机令牌的连接文件。跨进程共享的 `jobs-snapshot.json` 仅保留有限摘要（标题、活动状态、任务 ID、所属进程号），不保存提示词、回复正文或请求键。`held-sessions.json` 供同一 `CODEX_HOME` 下的窗口识别保留中的会话，记录会话名称、编号、链接、所属进程、Codex 配置目录和到期时间。
- **Codex Live 历史记录**。已结束的任务自结束时起保留 3 天（72 小时），所有对话合计最多保留最近结束的 20 条。启动中和运行中的任务不计入上限。达到任一限制后，较早的记录会从侧栏消失，桥接程序在写入或清理时删除 `PLUGIN_DATA/live/` 中的对应文件。记录可能包含脱敏后的指令、回复和命令输出末尾的片段。请避免在任务和命令中包含敏感信息。
- **结果保留与重启恢复**：已结束任务在原进程中默认保留 30 分钟。若曾因提问超时自动继续，且任务成功或失败时没有等待者领取结果，原进程会保留结果及用量回执 12 小时。首次通过 `codex_app_wait` 领取后恢复默认保留周期。桥接重启后可用 `codex_app_inspect(action="thread_read")` 找回持久线程历史，追加指令与取消需要原进程仍在运行。
- **常见问题**：找不到控制台请检查插件是否启用及客户端是否支持 MCP Apps；链接无法拉起桌面端请复制链接并检查 Codex Desktop 的 URL 处理程序注册；反向连接失败请核对 **Codex Reverse Bridge** 边车状态与项目登记目录。

---

## 开发、验证与目录巡检

在源码目录使用 Node.js 与 Git 运行全量离线测试与发行包校验（使用临时仓库、模拟 Codex/Desktop 服务与链接桩程序）：

```sh
node --test
node scripts/pack-release.mjs --check
```

- 在打包命令后加上 `--dry-run`，即可在内存中完成校验，不生成压缩包。
- **发行包校验**：重新读取 `dist/codex-pair-2.4.0.zip`，按打包清单核对运行时文件、解压内容、CRC32、JSON 清单与隐私规则（自动排除测试、安装脚本、巡检脚本、打包脚本与本地状态）。
- **模型目录定期巡检**：仓库内置 GitHub Actions 工作流于每周一、周四 UTC 02:17（北京时间 10:17）自动巡检四个官方公开数据源（也支持手动触发），有变化时只维护同一条带固定标记的审核 Issue，由维护者核对更新 `catalog/reverse-models.json` 并递增 `revision`。源码目录可执行 `node scripts/check-reverse-models.mjs` 查看只读巡检报告。

另见：[Antigravity × Codex 推荐协作方式](examples/pm-codex-workflow.zh-CN.md) · [代理内置规则](rules/AGENTS.md)
