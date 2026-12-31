# Antigravity × Codex 搭档

[![最新版本](https://img.shields.io/github/v/release/kks2385/antigravity-codex-pair?label=%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC)](https://github.com/kks2385/antigravity-codex-pair/releases/latest)
[![累计下载](https://img.shields.io/github/downloads/kks2385/antigravity-codex-pair/total?label=%E7%B4%AF%E8%AE%A1%E4%B8%8B%E8%BD%BD&color=brightgreen)](https://github.com/kks2385/antigravity-codex-pair/releases)
[![CI 状态](https://img.shields.io/github/actions/workflow/status/kks2385/antigravity-codex-pair/ci.yml?branch=main&label=CI)](https://github.com/kks2385/antigravity-codex-pair/actions/workflows/ci.yml)
[![协议: MITNC-1.0](https://img.shields.io/badge/%E5%8D%8F%E8%AE%AE-MITNC--1.0-red.svg)](LICENSE)
[![Mentioned in Awesome Antigravity Plugins](https://img.shields.io/badge/Awesome-Antigravity%20Plugins-6366f1?logo=google&logoColor=white)](https://github.com/biTQ-m/awesome-antigravity-plugins)
[![Glama MCP 服务器](https://glama.ai/mcp/servers/kks2385/antigravity-codex-pair/badges/score.svg)](https://glama.ai/mcp/servers/kks2385/antigravity-codex-pair)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-kks2385-antigravity-codex-pair-af8b6d75/badge.svg)](https://www.tensorblock.co/mcp/servers/github-kks2385-antigravity-codex-pair-af8b6d75)


[English](README.en.md) · [推荐协作方式](examples/pm-codex-workflow.zh-CN.md) · [安装与升级](#安装与升级) · [日常使用](#日常使用) · [进阶与技术参考](#进阶与技术参考) · [版本下载](https://github.com/kks2385/antigravity-codex-pair/releases) · [更新记录](CHANGELOG.md)

> **Codex Pair**（`codex-pair` · v2.6.0）让你在 Antigravity 对话中向 Codex 派发任务、查看进度、追加指令和接收结果。你也可以从 Codex 发起或继续 Antigravity 桌面对话。

![对话内的监控卡片展开命令抽屉，随后显示高清图表。用户从控制台追加指令，要求按日期列出退款。任务完成后卡片收起，Codex Live 显示退款明细。](https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/docs/media/demo-zh.gif)

## 核心能力

1. **双向协作**时，Antigravity 和 Codex 各自保留原生会话历史。插件会阻止同一任务在两端递归调用。
2. **对话内监控卡片**显示原生计划步数、已用时间和最新一条进展。打开 **Codex Live** 可查看本轮结论、过程图片和分阶段的执行记录。
3. 你可以**按任务选择模型、速度档位和推理强度**（`effort`），附加最多 8 张本地图片，并在任务结束后查看用量与剩余额度。反向调用也可用中英文指定模型和思考等级。
4. 插件会根据工作目录**匹配已登记的 Codex 项目**。你可以按简称搜索、在多个目录中选择、新建项目，也可以指定子目录或在项目外执行只读任务。
5. 对于**执行中的提问**，可选择由你回答、由 Gemini 先回答已知事实、由 Gemini 在授权范围内决定，或关闭提问。每组问题 5 分钟内无人回答时，任务自动继续。
6. 可让 Codex 在**隔离的 Git 草稿**中修改文件，核对差异后再写回。会话被占用时可以重试或分叉，任务结束后也可按需保留会话。

![左侧控制台显示剩余额度和任务。中间上方是隔离 Git 草稿的差异预览，下方的监控卡片已展开命令抽屉。右侧 Codex Live 时间轴显示追加指令和图表缩略图。](https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/docs/media/console-live-zh.png)

## 协作示例

假设你要把三份账单汇总成第四季度支出看板。先请 Antigravity 整理核对规则，明确如何剔除信用卡还款、扣除退款。确认规则后，让 Codex 在隔离的 Git 草稿中编写汇总脚本，生成可离线查看的月度支出图表。

Codex 找出三笔退款后，你可以在控制台中追加“请按交易日期单列这三笔退款”，并在 Codex Live 中查看图表。任务结束后，核对净支出和退款明细，在控制台查看差异，再决定是否应用草稿。

![Antigravity 拆解三份账单的核对任务，Codex Live 记录核对过程和追加指令。离线看板列出月度支出和对账结果，第四季度净支出为 ¥12,806.90。](https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/docs/media/workflow-zh.png)

更多示例和可选规则见 [Antigravity × Codex 推荐协作方式](examples/pm-codex-workflow.zh-CN.md)。

<details>
<summary>更多特性：原生代码审查、仅撤回历史、结构化用量回执与跨平台支持</summary>

- **原生代码审查与仅撤回历史**：支持在独立上下文中审查未提交改动、基准分支、指定 Commit 或自定义目标；支持两步预览确认撤回最近一轮对话（**只改对话历史，磁盘文件保持原样**）。
- **结构化用量回执**：分别汇报本轮、末次调用与线程累计令牌、缓存命中率、剩余额度与重置时间。
- **后台长任务与线程分流**：支持最长 12 小时后台等待，一次性只读检查与持久任务自动分流，不污染桌面端侧栏历史。
- **跨平台无 npm 依赖与体检**：MCP 服务仅使用 Node.js 内置模块，侧栏基于 Antigravity 提供的运行环境，自动识别 Windows / macOS / Linux 常见版本管理器中的 Codex CLI，内置 `--doctor` 诊断命令。

</details>

---

## 安装与升级

请先安装支持插件的 Antigravity 桌面端和 Node.js 18 或更高版本，并在本机登录 Codex CLI（`@openai/codex`）。建议使用 Node.js 22.13+ 或 24+，以便直接读取新版 Codex 的 SQLite 项目库。隔离草稿需要 Git。

升级前，请等待运行中的任务结束，另存对插件文件的本地修改。**从 v2.2.x 或更早版本升级时，请先阅读下方的旧版迁移步骤。**

### 方式一　在 Antigravity 对话中自动安装

将下面这句话发送给 Antigravity。

> 请检查 https://github.com/kks2385/antigravity-codex-pair 的 main 分支中适用于本机的安装脚本（Windows 用 `scripts/install.ps1`，macOS 或 Linux 用 `scripts/install.sh`），运行该脚本将 Codex Pair 安装或升级到最新正式版，并报告插件目录中 `node scripts/codex-app-mcp.mjs --version` 和 `node scripts/codex-app-mcp.mjs --doctor` 的结果。

如果 Antigravity 请求执行权限，请核对脚本来源和安装目录后再授权。安装完成后，在插件管理中启用 **Codex Pair** 并重载 Antigravity。

### 方式二　使用 Antigravity CLI 安装

```sh
agy plugin install https://github.com/kks2385/antigravity-codex-pair
```

### 方式三　手动运行安装脚本

以下命令使用与方式一相同的脚本。脚本从 GitHub Releases 下载最新正式版 ZIP，核对清单并临时备份当前安装。更新失败时会尝试还原，成功后会清理临时备份。外置的 `PLUGIN_DATA`、草稿和其他旧版插件目录会保留。安装完成后，请启用插件并重载 Antigravity。

**Windows（PowerShell 5.1 或 7+）** · [查看 install.ps1](https://github.com/kks2385/antigravity-codex-pair/blob/main/scripts/install.ps1)

```powershell
& ([scriptblock]::Create((Invoke-RestMethod -UseBasicParsing -ErrorAction Stop -Uri 'https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/scripts/install.ps1')))
```

> Windows 上若插件目录因被占用无法重命名，脚本会临时备份并原地更新文件；如个别文件仍被锁定，请先在 Antigravity 中停用插件或关闭 Antigravity 后重试。

**macOS / Linux（需要 sh/bash、curl 和 Python 3）** · [查看 install.sh](https://github.com/kks2385/antigravity-codex-pair/blob/main/scripts/install.sh)

```sh
script=$(curl -fsSL https://raw.githubusercontent.com/kks2385/antigravity-codex-pair/main/scripts/install.sh) && sh -c "$script"
```

### 安装后检查

本机有 Node.js 时，安装脚本会自动执行前两条命令。若体检未通过，脚本会保留已安装的插件并列出诊断信息。你也可以在插件目录中手动检查，第三条命令以 JSON 格式输出结果。

```sh
node scripts/codex-app-mcp.mjs --version
node scripts/codex-app-mcp.mjs --doctor
node scripts/codex-app-mcp.mjs --doctor --json
```

> 如果从图形界面启动时找不到 Codex，可在宿主环境变量中将 `CODEX_JS_PATH` 指向 CLI 的 JavaScript 入口，或将 `CODEX_BIN_PATH` 指向可执行文件。

<details>
<summary>离线安装、指定版本与手动解压</summary>

如需指定版本或离线安装，可将脚本保存到本地并传入参数（指定本地 ZIP 时优先使用该文件，请只使用可信来源的安装包）：

| 用途 | PowerShell（`.\install.ps1`） | macOS / Linux（`sh install.sh`） |
|---|---|---|
| 指定版本 | `-Version v2.6.0` | `--version v2.6.0` |
| 指定安装目录 | `-InstallDir 路径` | `--dir 路径` |
| 使用本地 ZIP | `-ZipPath 文件路径` | `--zip 文件路径` |
| 跳过版本与体检 | `-SkipDoctor` | `--skip-doctor` |

**手动安装**：从 [GitHub Releases](https://github.com/kks2385/antigravity-codex-pair/releases) 下载 `codex-pair-2.6.0.zip`，备份旧版后解压到 `~/.gemini/config/plugins/codex-pair`（Windows 为 `%USERPROFILE%\.gemini\config\plugins\codex-pair`），确保 `plugin.json` 直接位于该目录下，随后启用插件并重载 Antigravity。

</details>

<details>
<summary>从旧版本（v2.2.x 及更早）升级</summary>

**从 v2.2.x（`antigravity-codex-pair`）升级**：v2.3.0 起插件标识改为 `codex-pair`，新旧版本显示名称均为 **Codex Pair**，Antigravity 会按插件标识将它们视为两个独立插件。新版默认数据目录为 `~/.gemini/antigravity/plugin_data/codex-pair`，不会自动导入旧版草稿和偏好设置。

1. 先用旧版插件应用或另存未合并的 Git 草稿；确认升级完成前同时保留旧版安装目录和数据目录。
2. 如曾启用反向调用，先在旧版 `antigravity-codex-pair` 目录运行 `node scripts/codex-app-mcp.mjs --disable-reverse`（新版会识别旧版注册并保留原文，需由旧版解除）。
3. 停用旧版插件，按上方任一方式安装 v2.6.0，启用 `codex-pair` 并重载 Antigravity，随后在新控制台中确认偏好设置。
4. 如需恢复反向调用，在新版 `codex-pair` 目录运行 `node scripts/codex-app-mcp.mjs --enable-reverse`，确认 Antigravity 中的 **Codex Reverse Bridge** 边车已启用并重载 Codex。

**从更早版本（`antigravity-codex-bridge` v2.1.x / `codex-app-bridge` v2.0.0 / v1.0.0）升级**：先处理完旧版草稿并按需执行 `--disable-reverse`，停用旧插件后再安装启用 `codex-pair` 并按需恢复反向桥接。从 v1.0.0 升级时原有偏好会自动保留并补齐 v2 默认项，但注意协议变化：仅 `codex_app_wait` 在后台运行、取消合并为 `codex_app_control(action="cancel")`、写锁冲突默认先询问再分叉；当前桌面端链接展示规则以本页[进阶与技术参考](#进阶与技术参考)为准，完整历史变更见 [CHANGELOG.md](CHANGELOG.md)。

</details>

---

## 日常使用

### 在对话中使用 Codex 和控制台

安装启用后，在 Antigravity 对话里用日常语言提需求即可：

- “先和 Codex 讨论一下这个重构方案，我们确认后再让它用隔离草稿改代码。”
- “让 Codex 审查当前未提交的代码改动，运行期间用 Codex Live 看进度，完成后把结果和桌面端链接发给我。”
- “打开 Codex Pair 控制台。”

也可以从侧栏或侧面板的 **+** 菜单打开 **Codex Pair** 控制台，集中查看连接诊断、默认模型、Codex 剩余额度、重置时间与点数余额（未上报项显示 `—`，点**刷新**可手动更新）：

- **工作方式与自主选档**：三张常显卡片直接对比——**任务选档**（每次新任务弹出卡片，自由选择 Codex 模型、速度档位与推理强度 `effort`，完成后显示用量回执）、**默认标准**（沿用 Codex 默认档位，显示用量回执）、**默认精简**（沿用默认档位，隐藏用量回执）。三项默认均开启**写入前确认**，切换预设时保留高级设置。
- **运行中与最近任务**：实时展示任务状态，支持**在 Codex 中打开**、**复制链接**、普通任务运行期间**追加指令（Steer）**（等待回答问题时请先完成本组回答；原生审查不支持追加指令），以及两步确认**取消任务**。关闭面板不会中断任务。
- **草稿工作区**：汇总当前隔离草稿与变更文件数，任务结束后可查看差异预览（超长时会给出完整补丁路径），两步确认应用变更或丢弃草稿。
- **高级设置**默认折叠。可调整界面语言、对话内监控卡片和 Codex Live 显示顺序，也可配置推理摘要、回复详略、联网搜索、提问策略、会话占用处理、会话保留时长、自动隔离草稿、超时、并发任务上限（默认 10，最高 20）以及反向调用和默认模型。

### 对话内监控卡片

支持 MCP Apps 的宿主默认在当前对话中显示持久任务卡片。卡片背景透明，边框和文字随宿主主题变化。卡片预留显示空间，收到任务回执后立即显示标题、阶段和计数，再在后台加载最新摘要和缩略图。任务启动或运行时，卡片在可见期间约每 2 秒刷新一次。

- **进度与摘要**　有原生计划时，`3 / 4` 表示 4 步中已完成 3 步，分步线旁显示当前步骤。摘要最多显示 3 行。点击未显示完整的摘要，可展开阅读最近一条进展，最多 4,000 字符。阅读期间文字保持不动，收起后恢复更新。琥珀色呼吸灯表示正在等待命令返回或等待你在主对话中回答问题。开启“减少动态效果”后，状态点保持静止。
- **命令和改动**　点击命令数或失败数，查看最近 5 条命令或失败记录。失败记录附有输出的最后一行。点击改动数，查看编辑次数、涉及的文件数和最多 20 条相对路径。
- **图片预览**　卡片最多显示 4 张缩略图。点击缩略图可加载高清预览，点击 `+N` 可查看较早的图片。用左右方向键在最近 20 张图中翻页。长图默认适应宽度，可在图内上下滚动。点击图片可切换到实际大小，再次点击恢复适配。按 Esc 关闭预览或收起明细。
- **停止任务**　将鼠标移入卡片，或用键盘聚焦耗时旁的实心方块。点击方块后，在 10 秒内选择**停止**确认，或选择**继续**返回。按 Esc 也可退出确认。要追加指令，请使用控制台。
- **任务结束后**，卡片停止刷新，自动收起为约 44px 高的单行，显示任务标题、计划步数、用时和图片数。线程可用时，点击**在 Codex 中打开**即可查看会话。完整回复可在主对话和 Codex Live 中阅读。重新打开历史对话时，卡片读取留存的 Live 记录。记录过期后，卡片只显示一行提示。

可在控制台的**高级设置 → 界面 → 对话内监控卡片**关闭此功能。之后派发的任务保留文字回复和可用的 Codex Live 链接，不会插入空框。已有卡片仍可查看，切换工作方式预设也会保留这一设置。

### 在 Codex Live 侧栏查看执行过程

持久任务已确认且本地 Live 边车在线时，点击 Antigravity 对话中的 [Codex Live](sidecar://codex-pair/live/) 链接即可打开只读侧栏。顶部第一行可切换任务和视图，第二行显示项目名、原生计划步数、已用时间和本轮令牌数。没有计划时，侧栏按本轮阶段汇报显示“第 N 次进展”。同一条汇报分多次传输只计一次。较早记录已超出保留上限时，侧栏仅统计仍可查看的汇报。

- **简报**默认用一行预览指令。点击**展开**可在原处阅读全文。阶段记录下方显示当前阶段，活动图标随任务状态变化。命令长时间没有新输出时，这里会显示已等待的时长。
- **阶段记录**按时间串联各条汇报。点击正文上方的命令或改动计数可展开对应明细。相关图片紧跟正文，每组最多预览 3 张；看图瞬间会为本任务留存私有快照（单任务上限 48 MiB，随任务自动清理），覆盖或删掉临时截图后仍可回看当时画面。点击缩略图或阶段记录旁的图片总数可全屏浏览原图，用左右方向键翻页，按 Esc 关闭。
- **追加指令**用箭头和同名标签标识，正文显示在带浅色底的细框内。短指令直接显示全文，长指令默认折叠。点击**展开**后，刷新时仍可继续阅读。
- **明细**将连续查看的图片归为一组。命令组默认展开，单条命令先显示摘要和失败时的退出码或状态。点击该行可查看命令全文和输出。这里还会显示文件修改、推理摘要、提问和回答。
- **任务结束后**，简报默认收起执行过程，直接展示完整结论。倒序只改变执行记录的顺序，多段结论仍按原文顺序排列。阅读历史时，当前展开的记录会保留。
- **自动跟随当前对话**　侧栏随宿主主题调整配色，默认跟随当前对话最新派发的任务。同一 Codex 线程有多轮时，标题会追加 `-1`、`-2`、`-3` 序号。当前对话暂无任务时，可点击**查看其他对话的任务**手动浏览。
- **阅读位置**　正序时跟随底部，倒序时跟随顶部。回看历史、选中文字或查看图片时，侧栏会保留当前位置。点击**回到最新**即可切回。
- **长回复与草稿预览**：单条回复和原生审查结果最多展示 20 万字符（超长内容可点桌面端链接看全文）。在控制台点**查看差异**后，也可在 Codex Live 中展开查看脱敏后的草稿预览（前 64 KiB）。

### 选择与匹配项目工作区

建议让 Antigravity 与 Codex 桌面端打开**同一个项目根目录**。发起新的持久任务或代码审查时，插件会自动匹配本机已登记的 Codex 项目，并在需要确认时弹出选择卡片：

| 常见场景 | 插件的处理方式 |
|---|---|
| 打开了工作目录 | 若目录尚未登记且符合条件，首选推荐“在 Codex 新建同名项目”；也可归入已有项目，或选择不建项目、仅在当前目录运行。子目录默认对齐到所属项目根目录，同时告知 Codex 你关注的子目录。 |
| 未打开任何目录 | 列出已有项目供选择；如果是独立只读任务，也可选择“本次不设项目”，在内置空目录中安全只读运行。 |
| 同时打开了多个文件夹 | 目标明确时直接使用；否则先请你选定主目录，再决定新建还是归入已有项目。 |
| 在卡片“其他”中输入简称或路径 | 输入简称（如“磁浮梁”）会自动按名称和根路径模糊搜索已有项目；输入完整绝对路径可直接复用已有项目，或在父目录存在时自动新建最后一级文件夹。 |

> 注意：如果当前目录属于已登记项目，Codex 默认在**项目根目录**运行命令，允许写入的工作区也会相应对齐到根目录；需要将操作限定在当前子目录时，请选择“仅在当前目录运行”。

确认在 Codex 新建项目后，首次建项会唤起一次 Codex 桌面端完成登记；桌面端确认登记后，会自动归入该目录下此前未分组的历史会话（若桌面端弹出文件夹信任提示，在桌面端确认即可）。

### 处理 Codex 的中途提问（可选）

Codex 在排查或实现过程中遇到需要拍板的问题时，可以中途向你提问。在控制台的**高级设置 → 协作与超时 → 提问处理**中按需选择策略（切换工作方式预设不会重置它；已启动的任务沿用启动时的策略）：

| 策略 | 处理方式 |
|---|---|
| **总是问我**（默认） | Antigravity 在原对话中直接展示问题和选项，由你拍板回答。 |
| **Gemini 先分流** | Gemini 先根据已有上下文和仓库事实回答明确的问题，只把尚未确定的偏好和取舍留给你。 |
| **全由 Gemini 决断** | Gemini 在已授权范围内自行回答，不弹出提问卡片。 |
| **禁止 GPT 提问** | 关闭中途提问工具（原生代码审查始终关闭提问）。 |

**每组问题最多等待 5 分钟**；超时未答会自动提交空响应让 Codex 继续执行，避免长任务因等待回答而一直停滞。等待回答期间可以取消任务，但暂时不能追加指令。Codex Live 会只读展示脱敏后的问题、回答和来源；标为敏感信息的提问会自动整组跳过，日常回答中也请避免输入密码或密钥。

### 隔离 Git 草稿（可选）

适合改动面较大、想先审完再决定要不要落盘的任务。默认关闭，可在派单时口头要求开启，或在控制台设为“写入 Git 项目时自动开启”。

1. **建立独立副本**：基于当前 Git 仓库生成独立草稿副本，带入本地已暂存/未暂存的修改与未忽略的新文件，原工作目录保持不动。
2. **审阅差异与完整补丁**：同一会话内的后续修改继续落在当前草稿中；任务结束后可在控制台查看按增删行着色的差异预览（包含草稿内提交的改动）。若改动超过预览上限，控制台会提示已截断并提供完整补丁的本地路径，请确认完整补丁后再应用。
3. **确认写回原目录**：确认无误后在控制台点应用，插件会核对原仓库 `HEAD` 与补丁涉及文件是否被外部改动、自动保存恢复副本，再按审阅时的内容逐字节写回，不动暂存区，也不擅自新增提交。
4. **冲突保护与清理**：如果期间相关文件或 `HEAD` 已被外部改动，草稿与补丁会完整保留供你核对，不会强行覆盖；确认**丢弃**会删除草稿目录及其恢复副本，如有需要请先留存。

> 使用前提：源目录需为已有提交、索引正常且没有未解决冲突或进行中合并/变基等操作的 Git 仓库（允许工作区已有本地修改；暂不支持子模块、稀疏检出、符号链接、特殊文件及超过 50 MiB 的可见快照）。条件不满足时会明确停止，不会静默改为直接写原目录。

### 会话占用与桌面端交还（可选进阶保障）

如果同一条会话正在 Codex 桌面端打开，回到 Antigravity 续聊时可能会提示会话被占用——此时默认会询问你是**重试原对话**，还是**分叉（fork）出新分支继续**（也可在高级设置中调整冲突处理策略）。

如果你习惯先点开 Codex 桌面端看完整结果、再回 Antigravity 接着聊，可以在控制台的**高级设置 → 协作与超时 → 完成后保留会话**里开启 **5、10、15 或 30 分钟**保留（默认关闭，仅适用于未使用草稿的正常完成持久任务）：

- 保留期间打开桌面端链接可正常查看结果，桌面端处于只读状态（可能提示“已在另一个应用中打开”），不抢占写入锁，回原 Antigravity 窗口即可直接续聊。
- 想切回 Codex 桌面端发消息、归档或删除时，点控制台的**交还给 Codex 桌面端** / **交还并在 Codex 中打开**，或在原对话里直接说“把这个会话交还给 Codex 桌面端”即可；到期、关闭设置、同窗口有下一条符合条件的会话完成或桥接退出时也会自动交还，关闭控制台面板不会提前交还（若桌面端仍显示只读，在桌面端点一下**重试**）。
- 保留期间，本轮使用的 Codex 进程与已启动的工具可能仍在运行；尤其在 Windows 上，重命名、移动或删除工作目录前请先交还会话。详细跳过条件与跨窗口规则见下方[进阶与技术参考](#进阶与技术参考)。

---

## 反向调用 Antigravity 桌面端（可选）

如果只从 Antigravity 派单给 Codex，可以跳过这一节。

### 启用步骤

1. 在 Antigravity 桌面端启用 **Codex Pair**，并在插件详情的 **Automations** 页面确认 **Codex Reverse Bridge** 正在运行（部分旧版界面可从 **Customizations** 或 **Automations / Sidecars** 进入）。
2. 在控制台 **高级设置 → 反向调用** 确认 **在 Codex config.toml 中启用**（自动写入 `CODEX_HOME/config.toml` 的受管 `[mcp_servers.antigravity_bridge]` 配置块，保留其余内容，冲突时先报错）。
3. 重新加载 Codex 后，即可在 Codex 中直接发起并继续 Antigravity 桌面对话。

### 用自然语言选择模型

在控制台 **高级设置 → 反向调用** 可设定新对话的默认模型（选择“自动分配”时保存 `null` 并向 Desktop 发送 `pro` 路由，不跟随桌面端界面当前选中的模型；常用列表涵盖 **Gemini Neon、Gemini Carbon、Gemini Hydrogen、Gemini Helium、Claude Opus 5.5、Claude Sonnet 5.5**，企业版与其他参考模型默认折叠，可按需勾选展开）。

在 Codex 中发起反向任务时，可直接用中英文指定模型和思考等级（仅解析 `model` 与 `effort` 参数，不会从任务正文猜选）：

| `antigravity_start` 参数示例 | 实际发给 Desktop 的模型 |
|---|---|
| `"model": "氦"` 或 `"model": "Helium"` | `gemini-helium-high`（默认高档） |
| `"model": "Neon 超高"` 或 `"model": "Neon", "effort": "extra"` | `gemini-4-neon-xhigh` |
| `"model": "Carbon 高"` | `gemini-4-carbon-high`（Carbon 支持低、中、高三档） |
| `"model": "Claude Opus 5.5"` | `claude-opus-5-5-medium`（未指定等级时用目录默认档并写入 `notices`） |
| `"model": "Sonnet", "effort": "高"` | `claude-sonnet-5-5-high` |
| 仅传 `"effort": "低"` | 在控制台已选模型系列内切换为低档（自动分配时需同时指定系列） |

控制台读取反向模型清单以及为新任务选模型时，默认使用本地缓存，不会自动下载在线目录或扫描桌面端历史；需要同步最新模型清单时，在控制台点**刷新模型清单**即可，无需升级插件。

---

## 进阶与技术参考

### 工具清单与权限边界

不支持 UI 扩展的客户端使用下表前 9 个正向工具。支持 MCP Apps 或 Antigravity UI 扩展的客户端还提供控制台和监控卡片。卡片回调仅供应用调用。

| 工具 | 用途 |
|---|---|
| `codex_app_start` | 发起新 Codex 任务（支持 `prompt`、`cwd`、`title`、`ephemeral`、`images`、`project_policy`、`project_id` 等）。 |
| `codex_app_continue` | 续聊指定 `thread_id`，自动继承其草稿绑定；支持可选的 `expected_project_id`、`fork_policy` 与 `last_turn_id`。 |
| `codex_app_wait` | 后台等待任务提问或结束，返回任务最终状态与结果（正文及审查结果上限 200,000 字符）。 |
| `codex_app_control` | 用 `answer` 回答或跳过问题，用 `steer` 向运行中的普通任务追加指令，用 `cancel` 取消任务，或用 `release_session`（必填 `thread_id`，可选推荐传当前 `hold_id`，拒绝 `job_id`）交还会话。追加指令返回 `uncertain` 时请先核实进展；交还须确认 `released=true`。 |
| `codex_app_review` | 在独立上下文中发起原生代码审查（`uncommitted`、`base_branch`、`commit`、`custom`）。 |
| `codex_app_revert` | 两步预览（`preview`，有效期 10 分钟）并确认（`confirm` + `target_turn_id`）撤回最近一轮对话。**只改对话历史，磁盘文件不变。** |
| `codex_app_draft` | 管理隔离草稿（`list`、`diff`、`apply`、`discard`）。 |
| `codex_app_inspect` | 前台查询 `projects`、`jobs`、`doctor`、`reverse_status`、`reverse_models`、`models`、`rate_limits`、`threads`、`thread_read`。 |
| `codex_app_preferences` | 读写或重置本地偏好，启用或停用反向桥接注册。 |
| `codex_app_console` | 仅支持 UI 的宿主可用。传入 `{}` 打开 `ui://codex-pair/console.html`。 |
| `codex_app_monitor_card` | 仅在宿主支持 UI 且 `advanced.inline_monitor_card=true`（默认）时对模型可见。传入持久任务的 `job_id`，打开 `ui://codex-pair/monitor-card.html`。首帧状态只放在应用可读的 `_meta.initial_snapshot` 中。模型收到的结构化回执仅含 `job_id`、`status` 和 `ui_language`。 |
| `codex_app_monitor_action` | 仅供应用调用（`visibility: ["app"]`），模型不可见。服务端用 `job_id` 和卡片回执 `_meta` 中的 `view_id` 校验任务归属。`snapshot` 读取进度，`image` 和 `image_preview` 按 `image_id` 分别读取缩略图和高清预览。`details` 按 `section` 读取命令（`commands`）、失败记录（`failures`）、文件改动（`changes`）或最新进展（`summary`）。另支持 `prepare_cancel`、`cancel` 和 `open_in_codex`。 |

启动时默认使用 `sandbox="read-only"` 与 `approval_policy="never"`，无头桥接会拒绝交互式审批请求；允许修改文件必须显式传入 `sandbox="workspace-write"`（关闭界面上的“写入前确认”不会放宽沙箱权限）。图片附件 `images` 接受最多 8 个本地绝对路径（支持 PNG / JPEG / WebP / GIF / BMP，单张 ≤ 20 MiB，合计 ≤ 40 MiB）。

### 运行机制与协议细节

#### 前台握手、后台等待、超时与控制台

- 调用 `codex_app_start`、`codex_app_continue` 或 `codex_app_review` 时省略 `wait_seconds`，前台握手最多等待 15 秒。若线程尚未确认，调用一次 `codex_app_inspect(action="jobs", job_id=…)` 核实原任务。
- 派发回执显示 `inline_card_recommended: true`，或 `next_action` 要求调用 `codex_app_monitor_card` 时，先调用一次 `codex_app_monitor_card(job_id=…)`，再调用一次不限时的 `codex_app_wait(job_id=…)`。卡片不可用时直接等待。重试或继续等待同一任务时不重复创建卡片。关闭 `advanced.inline_monitor_card` 后，派发结果返回 `inline_card_recommended=false`。
- 已确认且运行中的持久任务（含分叉任务）在 Live 边车在线时返回 `live_link`。转入后台等待后，代理在对话中展示该 [Codex Live](sidecar://codex-pair/live/) 链接。默认在完成或超时汇报中提供桌面端 `deep_link`，以免提前占用会话。临时任务不显示卡片，也不返回这两个链接。
- 同一任务同时只保留一个不限时的 `codex_app_wait`（默认拥有取消权，观察者可用 `inspect` 或 `cancel_on_abort=false`）。同一进程内用相同 `client_request_key` 与完全相同的执行参数可做传输重试并找回原任务；修改参数必须换新键。
- 默认总超时 43,200 秒（10–43,200 秒），空闲超时 1,200 秒（60–7,200 秒），追加指令不延长总时限；每进程并发上限 `advanced.max_concurrent_tasks` 默认 10（1–20），调低不影响已启动任务。控制台默认界面语言跟随宿主/系统、Live 默认正序，可见且有活动任务时约每 2 秒刷新、空闲降频、隐藏暂停；单独勾选预设复选框会匹配预设或显示“自定义”，选择“沿用 Codex 默认”可清除对应高级覆盖；控制任务需回到发起任务的原对话与进程。

#### 任务进度与计时

新建持久 `start` 任务时，插件不添加计划提示词。调用方显式传入的 `developer_instructions` 会保留。仅当工作目录对齐到项目根目录时，插件才按需补充原请求的相对子目录。

任务快照的 `progress` 用 `phase_code` 标识当前阶段，`elapsed_seconds` 记录实际用时。`plan_done`、`plan_total` 和 `plan_current` 来自 `turn/plan/updated`，分别表示已完成步数、总步数和进行中的步骤标题。没有计划时，步数为 0，标题为空。`command_count`、`failed_command_count` 和 `edit_count` 分别统计执行的命令、失败命令和已完成的文件修改操作。任务结束时保留计划最后一次上报的步数。

单条运行中的命令连续至少 45 秒没有新输出，且任务未在等待回答或收尾时，`phase_code` 才进入 `waiting_command`。此时 `waiting_command_seconds` 从该命令启动或最近一次输出起计算，达到阈值时为 45。多条命令并行时分别计时，显示其中最长的无输出时长。其他阶段该字段一律为 0。

#### 过程图片的读取范围

仅记录本轮 Codex 通过 `imageView` 或 `ImageView` 实际查看过的本地图片。插件不扫描项目中的其他图片。Codex Live 只读取通过路径、文件类型和文件头检查的常规文件，支持 PNG、JPEG、WebP、GIF 和 BMP，单张上限为 16 MiB。这一限制与派发时的 `images` 附件限制相互独立。

Live 的 `POST /api/image` 需要宿主令牌，返回通过校验的原图。服务端核对任务、对话、图片编号、看图事件和文件身份。调用方不能指定路径。卡片通过应用专用回调按需读取图片，每次命中缓存仍须重新校验。

缩略图上限为 180 KiB。超过该大小时，Windows 使用 PowerShell 和 .NET `System.Drawing`，macOS 使用 `sips`，生成长边不超过 480 像素的 JPEG 缩略图。高清预览单张上限为 640 KiB。限额内的 PNG、JPEG、WebP 和 GIF 直接显示原图。较大的图片优先缩放为 PNG，超限时再尝试 JPEG。系统繁忙时可保留缩略图并重试。Linux 可直接显示各自限额内的网页图片。

宿主支持文件查看器时，点击 `↗` 可打开当前任务工作区内的文件。只有运行任务的桥接进程可以提供该入口。图片原件被覆盖或删除后，仍可预览已留存的私有快照，但卡片不再提供打开原件的入口。

#### 项目对齐、建项与续聊项目核对

新建持久任务和无线程原生代码审查需要提供真实绝对路径 `cwd`（拒绝外部临时目录及 `.gemini`、`plugin_data`、`.codex` 等内部路径）；仅独立的普通只读任务可显式选择 `project_policy="none"`。直接读取 Codex 的 SQLite 项目登记库需要 Node.js 22.13+ / 23.4+ / 24+，较低版本仅回退读取兼容 JSON 文件。可用 `codex_app_inspect(action="projects", cwd=..., search=..., limit=20)` 在全量项目名和根路径中不区分大小写子串搜索。

| `project_policy` | 适用任务 | 行为与约束 |
|---|---|---|
| `auto`（默认） | 新建持久任务 / 审查 | 将已登记项目下的子目录对齐到根目录（命令相对路径与写入范围同步以根目录为准），在开发者指令末尾注明原相对目录并返回 `project_resolution="snapped_to_project_root"`、`requested_relative_dir` 及服务端项目 ID；仅安装 CLI 且确认无登记项目时可直接使用普通目录。缺少目录、未匹配、有歧义、跨越嵌套 Git 或项目库不可读时返回 `project_confirmation_needed` 与 `can_create_project`。 |
| `use_cwd` | 新建持久任务 / 审查 | 保持在指定目录执行，可同时传 `project_id`（部分按目录分组的桌面端版本可能单独展示子包线程）。 |
| `create_project` | 新建持久任务 / 审查 | 须传绝对路径 `cwd` 且省略 `project_id`；父目录存在时可建最后一级文件夹，拒绝文件系统根目录、用户主目录、顶层桌面/下载/文档目录、内部/临时路径及已含子项目的上级目录；已有根直接复用，嵌套 Git 可单独建项。首次建项唤起 `codex://threads/new?path=...` 最多等 10 秒，确认后返回 `created_project`，否则返回 `create_project_pending` 并在指定目录继续。 |
| `none` | 仅独立普通只读任务 | 使用 `PLUGIN_DATA/standalone` 空目录只读运行且省略项目 ID；**禁止**搭配 `project_id`、`workspace-write`、草稿或代码审查。 |

- **续聊时核对项目归属（高级接口）**：直接调用 MCP 时，可从同一线程此前成功任务的结构化回执中取得服务端 `project_id`，作为 `expected_project_id` 传给 `codex_app_continue`。桥接程序在交还保留会话、恢复或分叉前先核对原线程，发送提示词前再次核对目标线程；如果项目不符或无法确认归属，本轮停止且不发送提示词。`codex_app_inspect(action="projects")` 的候选列表可能含有桌面端本地 ID，请勿直接代用。该参数不限制工作目录 `cwd`。必须使用原线程时，同时指定 `fork_policy="never"`；省略即沿用默认行为。

#### 中途提问协议（直接 MCP 调用）

返回 `needs_input=true` 时读取 `pending_input`（即使 `is_blocking=false` 亦按 `question_policy` 处理）。回答期间暂停空闲计时而保留总时限，须在原会话中通过 `codex_app_control` 提交回答（不得借回答扩大原授权范围），提交后对同一任务再次调用 `codex_app_wait`；收到 `auto_continued_on_timeout` 或 `stale_request` 时直接查询当前状态勿重发。Codex Live 侧栏每条回答最多展示 240 字符。

| `question_policy` | 允许的 `source` | 说明 |
|---|---|---|
| `ask_user`（默认） | `user` | 展示原始问题和选项由用户确认 |
| `agent_triage` | `user`、`context` | 已知上下文事实用 `context`，用户决定用 `user` |
| `agent_auto` | `agent`、`context` | 在已授权范围内决定用 `agent`，已知事实用 `context` |
| `off` / 原生审查 | 不启用 | 关闭中途提问（原生审查始终为 `off`） |

整组跳过时省略 `answers` 并设 `skip=true`。单题回答示例：

```json
{"action":"answer","job_id":"<job_id>","request_id":"<pending_input.request_id>","answers":[{"question_id":"path","values":["unit"],"source":"user"}]}
```

#### 隔离 Git 草稿、会话占用与保留会话

- **草稿差异与安全边界**：草稿位于 `PLUGIN_DATA/drafts/<draft_id>/repo`（可见快照上限 50 MiB；注意快照可能复制未提交的敏感文件，建立前请核查；已跟踪文件即使后来被忽略规则匹配仍可能进入补丁，未跟踪且被忽略文件排除）。`codex_app_draft(action="diff")` 返回最多前 **100,000 字节**预览，超长时设 `truncated: true` 并在 `patchPath` 给出完整补丁路径；草稿运行期间存在占用锁，需待任务结束后操作。直接 MCP 调用 `action="apply"` 须传 `diff` 返回的 `snapshot`、`draft_id` 与 `confirm=true`（过期返回 `stale_preview`）；`action="discard"` 同样需要 `confirm=true`。若返回 `recovery_required` 须先核查恢复副本和源工作区；`cleanup_pending` 表示应用后仍有清理事项。应用或确认丢弃后，下次隔离写入省略旧 `draft_id` 即新建草稿；回到源目录请显式设 `draft_workspace=false`；旧草稿失效后未重选工作区的只读续聊会停止并提示。
- **写锁、并发、保留与归档恢复**：

| 状态 / 字段 | 含义与处理 |
|---|---|
| `locked`（普通占用） | 本轮未启动。重试原对话请用新 `client_request_key` + `fork_policy="never"`；经用户同意分叉请用新 `client_request_key` + `fork_policy="force"`（如有 `last_turn_id` 一并传入）。 |
| `held_by_other_window=true` | 另一窗口正在保留该会话；请回原窗口交还，即使开启 `auto_fork_and_archive` 也不会自动分叉或归档。 |
| `busy` | 原线程有活动任务/正在清理，或已达进程并发上限；等待完成后重试。 |
| `archive_status="pending"` | 原桥接会话归档暂未完成，后续任务完成且原会话空闲未变时会自动重试。 |
| `session_held=true` | 已保留会话，回执同时返回 `hold_id` 与 `hold_expires_at`。调用 `codex_app_control(action="release_session", thread_id=..., hold_id=...)`（控制台同时校验两项）并确认 `released=true` 才算交还成功（失败可能返回 `busy` 或 `not_held`）。 |

- **保留会话资格与跳过边界**：`advanced.keep_session_after_turn` 与 `advanced.on_writer_lock` 各自独立。仅正常完成且已确认、无草稿绑定的持久 `start` / `continue`（含续聊桌面端会话）可能保留，每进程最多保留最新 1 条且不占并发名额。临时任务、原生审查、草稿、取消、失败、超时均跳过；存在排队消息、活跃目标、运行中后台终端、其他已加载会话或归档涉及当前会话/需恢复其他会话时亦跳过；Codex CLI 不支持相关检查时正常退出。若保留期间其他工具向同一会话添加排队消息触发新轮次，桥接会停止保留并尝试中断意外开始的轮次，重发前请核查会话与文件。

### 反向调用协议、工作区与排错

- **延续原对话与参数约束**：同一任务保留 `conversation_id` 并调用 `antigravity_continue`，每轮分配新的 `job_id` 供 `antigravity_wait` 与 `antigravity_control` 使用（`antigravity_continue` 仅接受 `conversation_id`、`prompt`、`timeout_seconds`，拒绝 `model`/`effort`/`cwd`/`project_id`/`require_project`/`title`；误传时消息未发出，去掉后用原 `conversation_id` 重试即可）。重试前先看 `next_action`，仍为 `running` 时用原 `job_id` 继续等待。忘记 ID 时用 `antigravity_inspect(action="conversations")` 结合标题、项目、`relative_dir` 与时间辨认（标题单行最多 120 字符，默认 `Codex delegation`，避免含敏感信息，不复制提示词，旧记录标题可能为空；`scope_unavailable` 需在桌面端核实项目）。`antigravity_control(action="cancel")` 仅停止桥接等待，已在桌面端运行的任务需在 Antigravity 内手动停止。

| 轮次 | 发送消息 | 等待回复 |
|---|---|---|
| 第一轮 | `antigravity_start(title="版本发布计划", prompt="拟一份版本发布计划。")` 返回 `C1` 与 `J1` | `antigravity_wait(job_id="J1")` |
| 第二轮 | `antigravity_continue(conversation_id="C1", prompt="补充回滚步骤。")` 返回 `C1` 与 `J2` | `antigravity_wait(job_id="J2")` |
| 第三轮 | `antigravity_continue(conversation_id="C1", prompt="概括修订后的计划。")` 返回 `C1` 与 `J3` | `antigravity_wait(job_id="J3")` |

- **工作区匹配**：省略 `cwd` 与 `project_id` 创建独立对话；传绝对路径 `cwd` 自动匹配包含该目录且层级最深的已登记项目根（支持普通、Git 与多根项目，无匹配退回独立对话并写入 `notices`）；设 `require_project: true` 时无匹配将在发送前停止；也可通过 `antigravity_inspect(action="projects", cwd=...)` 筛选查询后显式传 `project_id`（自动排除内部边车项目并统计跳过项）。
- **错误码处理**：

| 错误码 | 处理方式 |
|---|---|
| `conversation_busy` | `can_wait` 为真时用 `active_job_id` 调 `antigravity_wait`；否则在桌面端等待原对话空闲后再续聊。 |
| `unknown_conversation` | 用 `antigravity_inspect(action="conversations")` 找回对话 ID，核对是否误传 `job_id` 或切换了数据目录。 |
| `unknown_job` | 边车重启或任务过期会使 `job_id` 失效，原对话可能仍在；查询对话列表并在桌面端核实上一轮结果。 |
| `agentapi_unavailable` | 发送程序未启动，检查可执行文件与权限后在原对话重试。 |
| `delivery_uncertain` | 在桌面端核实原对话，勿自动重发或另开对话；下次续聊前桥接会核对桌面端状态与日志，无法确认时返回 `busy`（可附 `delivery_uncertain`）。 |

- **回执字段、模型目录刷新与 CLI**：
  - `antigravity_wait` 返回工作区字段（`conversation_scope`、`project_id`、`project_matched`、`project_resolution`）、模型字段（`model_requested`、`model_reported`、`models_observed`、`model_source`、`effort_source`、`model_match`、`model_match_status`：`exact / mismatch / auto_routed / unreported`）及末次回复步骤用量 `usage.input_tokens`、`usage.cache_read_tokens`、`usage.output_tokens`（即使长回复从 `transcript_full.jsonl` 补回亦保持该口径；超 200,000 字符设 `reply_truncated: true`）。
  - 实测中 Claude Opus 5.5 与 Sonnet 5.5 支持 `low` / `medium`（默认）/ `high`，解析器同时保留独立的 `max` 支持（与 `xhigh` 区分）。仅当新对话首轮明确指定具体 ID 且最终报告 ID 一致时，新模型才获得本机“桥接已验证”标记。歧义名称返回 `ambiguous_model`；尚未收录且格式有效的完整模型 ID（非内部路由或已停用型号）可省略 `effort` 尝试透传；Desktop 拒绝模型时可附带 `suggested_models` 而不自动改选。实际可用性取决于账号套餐与管理员策略，参考 [Antigravity 模型说明](https://antigravity.google/docs/models.md) 与 [企业版型号及档位](https://antigravity.google/docs/business/models/)。
  - 在用户明确要求刷新或点击控制台**刷新模型清单**时（对应 `codex_app_inspect(action="reverse_models", refresh=true, scan_history=true)` 或 `antigravity_inspect(action="models", refresh=true, scan_history=true)`，两项标志可分别控制）：请求[仓库模型目录](https://github.com/kks2385/antigravity-codex-pair/blob/main/catalog/reverse-models.json)（可用可信 HTTPS 或本机回环 HTTP 地址 `CODEX_BRIDGE_MODELS_CATALOG_URL` 覆盖）与可选 `agy --output-format json models`（各限 5 秒，失败自动回退到上次有效快照或随包基线），并读取最近最多 30 份桌面端精简日志末尾 128 KiB（仅存模型 ID 与时间，不存正文或路径，过滤 `*-tiered-*`）。
  - 反向注册 CLI（写入 `CODEX_HOME/config.toml` 的 `[mcp_servers.antigravity_bridge]`；边车仅监听本机回环并校验随机 Bearer 令牌，无需单独安装 `agy`，API 兼容 `pro` / `flash` / `flash_lite`；停用边车需在 Antigravity 桌面端操作）：
    ```sh
    node scripts/codex-app-mcp.mjs --reverse-status --json
    node scripts/codex-app-mcp.mjs --enable-reverse
    node scripts/codex-app-mcp.mjs --disable-reverse
    ```
  - 可选 Codex 项目规则片段（启用反向桥接不会改动你的 Codex 规则）：
    > 同一任务默认保留 `conversation_id`，用 `antigravity_continue` 续聊，并用每轮新的 `job_id` 等待回复。找不到对话 ID 时，先调用 `antigravity_inspect(action="conversations")`，无法唯一确定时请用户确认。仅在开始独立话题，或用户明确要求切换模型或项目且必须新建时，使用 `antigravity_start`。遇到忙碌、失败或送达不确定时，先核实原对话，禁止通过新建对话绕过异常。

---

## 本地数据与故障排查

- **妥善保管 `PLUGIN_DATA`**：存放偏好设置、线程归属、`reverse-catalog.json`、`reverse-models.json`、草稿仓库与恢复副本、反向会话元数据以及含本机令牌的连接文件（直接手动运行 MCP 脚本且未注入 `PLUGIN_DATA` 时，部分偏好与桥接状态会回退到 `scripts/.bridge-preferences.json` 与 `scripts/.bridge-state.json`）。跨进程共享的 `jobs-snapshot.json` 仅存有限摘要（标题、活动状态、任务 ID、所属进程号），不存提示词、回复正文或请求键。跨窗口会话识别同时依赖共享的 `PLUGIN_DATA/held-sessions.json` 与相同的 `CODEX_HOME`，记录会话名称、编号、链接、所属进程、Codex 配置目录与到期时间。
- **Codex Live 历史记录**：已结束任务自结束起保留 3 天（72 小时），所有对话合计最多保留最近结束的 20 条（启动中和运行中不计入），单任务上限 500 条事件与 4 MiB 文本/输出（草稿预览按需读取前 64 KiB 并脱敏）。超限时在写入或清理期间移除 `PLUGIN_DATA/live/` 中的旧文件。记录可能含脱敏后的指令、回复与命令末尾输出，请勿在任务和命令中放入敏感信息。
- `PLUGIN_DATA/live-images/` 保存任务和图片编号对应的**本机图片路径**，不在此目录保存图片副本。插件在清理 Live 记录时一并删除相应的路径映射。公开的图片事件只提供编号、脱敏文件名、查看时间和可用状态。请勿分享此目录。原图移动、改写或删除后，旧记录中的图片可能无法再打开。
- **结果保留与重启恢复**：已结束普通任务在原进程中默认保留 30 分钟且每进程上限 100 条；若曾因提问超时自动继续、最终为 `completed` 或 `failed` 且结果无人领取，原进程保留 12 小时（取消任务不适用），首次通过 `codex_app_wait` 领取后恢复默认周期。桥接重启后可用 `codex_app_inspect(action="thread_read")` 找回持久线程历史，追加指令与取消需要原进程仍在运行。
- **找不到卡片时**，请确认宿主支持 MCP Apps、任务为持久任务且已开启对话内监控卡片。若画廊也无法显示图片，请检查原图位置、文件是否改动，以及格式和大小是否符合要求。
- **找不到控制台时**，请检查插件启用状态和宿主的 UI 支持。桌面端链接无法打开时，可复制链接并检查 Codex Desktop 的 URL 处理程序注册。反向连接失败时，请核对插件详情中的 **Codex Reverse Bridge** 边车状态和项目登记目录。

---

## 开发、验证与目录巡检

在源码目录运行以下命令。离线测试使用临时仓库、模拟服务和链接打开程序的替代实现。前两项需要 Node.js 与 Git，最后一项需要 Antigravity CLI（`agy`）。

```sh
node --test
node scripts/pack-release.mjs --check
agy plugin validate --strict
```

- 在打包命令后加 `--dry-run` 可仅在内存中校验，不写入压缩包。离线测试安装脚本时可将 `CODEX_PAIR_RELEASES_API` 指向本地模拟服务地址（脚本会追加 `/latest` 或 `/tags/<版本标签>`）。
- **发行包校验**会核对服务、界面、双语说明和更新日志中的版本，检查 README 引用的仓库图片是否存在，并重新读取 `dist/codex-pair-2.6.0.zip`，验证文件清单、解压内容、CRC32、JSON 格式和隐私规则。测试、安装、巡检和打包脚本、CI 配置及本地状态不随包分发。
- **模型目录定期巡检**：仓库内置 GitHub Actions 工作流于每周一、周四 UTC 02:17（北京时间 10:17）自动巡检四个官方公开数据源（支持手动触发），有变化时维护同一条带固定标记的审核 Issue，由维护者核对更新 `catalog/reverse-models.json` 并递增 `revision`。本地可执行 `node scripts/check-reverse-models.mjs` 查看只读巡检报告。
- **发版与更新日志规范**：发版或修改更新日志须遵循 [docs/RELEASING.md](https://github.com/kks2385/antigravity-codex-pair/blob/main/docs/RELEASING.md)——GitHub Releases 固定采用“简体中文在前、English 在后”的对称双语模板并通过 `--notes-file` 提交，仓库内同步维护 [CHANGELOG.md](CHANGELOG.md)（简体中文）与 [CHANGELOG.en.md](CHANGELOG.en.md)（English）。

另见：[Antigravity × Codex 推荐协作方式](examples/pm-codex-workflow.zh-CN.md) · [English README](README.en.md) · [发版与更新日志规范](https://github.com/kks2385/antigravity-codex-pair/blob/main/docs/RELEASING.md) · [代理内置规则](rules/AGENTS.md)
