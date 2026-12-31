# 更新日志

[English](CHANGELOG.en.md) · [简体中文说明](README.md) · [发版与更新日志规范](https://github.com/kks2385/antigravity-codex-pair/blob/main/docs/RELEASING.md)

本文件记录 **Codex Pair**（`codex-pair`）的所有重要变更。

## [2.6.1] - 2027-01-01

### 修复

- 修复 macOS 上通过 `sips` 生成内联监控卡片缩略图与高清预览时的兼容性问题：移除未搭配 `-p` 的 `--padColor` 参数，按已核验的 MIME 类型补充临时输入文件后缀与 `.jpg` 输出后缀，防止小图被 `-Z` 放大，增加备用长轴缩放编码并在验证输出尺寸后再写入缓存，同时将确定性编码失败改为返回 `unavailable` 而非误判 `retry_later`。
- 统一 macOS 与 Windows 的缩略图解码超时为 10 秒，并改用标准 JPEG 分段解析读取宽高，避免被 EXIF 内嵌缩略图或渐进式帧头误判。

### 升级指引

- Windows 运行 `.\scripts\install.ps1`（或指定 `-Version v2.6.1`），macOS / Linux 运行 `sh scripts/install.sh`（或指定 `--version v2.6.1`），启用插件并重载 Antigravity。建议 macOS 用户直接升级至 v2.6.1。

### 发行包与验证

- `codex-pair-2.6.1.zip` 包含 38 个文件，其中包括中英文 README 和更新日志。已通过 `node --test`、`node scripts/pack-release.mjs --check` 与 `agy plugin validate --strict`，修复已在 GitHub Actions `macos-latest`、Windows 与 Ubuntu 上验证通过。

## [2.6.0] - 2027-01-01

### 新增

- **对话内监控卡片**跟随宿主主题，显示任务标题、实际用时和最新进展。有原生计划时，卡片用 2 像素高的分段线标示进度。没有计划时，阶段文字以微光提示任务仍在运行。任务结束后，卡片自动收起为约 44 像素高的单行。线程可用时，点击**在 Codex 中打开**即可查看会话。
- **过程图片**仅来自本轮的 `imageView` 或 `ImageView` 事件。卡片最多显示 4 张缩略图，点击缩略图或 `+N` 可翻看最近 20 张图。高清预览按需加载，工具栏显示分辨率。可滚动查看长图，点击图片可在适配窗口与实际大小之间切换。每个任务最多保留 48 MiB 私有快照，随任务清理。Codex Live 读取原图时须验证令牌，单张上限为 16 MiB。
- 点击卡片底部的命令数可展开**命令明细**。抽屉最多显示最近 5 条记录，有失败记录时可切换“全部”和“失败”。点击改动数可查看文件列表。长摘要可展开阅读，刷新时保留阅读位置。宿主支持时，可通过 `↗` 打开经核验的工作区文件。

### 改进

- 新建持久任务时，插件保留调用方的指令和定位项目所需的相对子目录，不额外添加要求 Codex 制订计划的提示词。收到 `turn/plan/updated` 后，卡片和 Codex Live 显示原生计划步数。没有计划时，卡片显示阶段、用时、命令数和改动数，Codex Live 按实际汇报次数显示“第 N 次进展”。
- 卡片收到回执后立即显示标题、阶段和计数，随后加载摘要和缩略图。底部标明模型和推理强度。摘要最多显示 3 行，长回复更新时在最新文字上方保留上一段的末行。切换进展时，原摘要向上淡出，新摘要从下方淡入。
- 单条命令连续 45 秒无新输出并进入 `waiting_command` 后，卡片和 Codex Live 显示琥珀色呼吸灯和无输出时长。开启“减少动态效果”时，指示灯保持静止。`waiting_command_seconds` 在此阶段返回完整的无输出秒数，其他阶段返回 0。
- 通过控制台追加的指令在 Codex Live 时间轴上单独显示。每条指令带有箭头和“追加指令”标签，正文用细边框和浅底色标出。长指令默认折叠，展开后在进展刷新时保持展开。
- 将鼠标移入卡片或用键盘选中停止按钮时，计时器旁的实心方块会变得清晰。点击后可选择**停止**或**继续**。确认令牌仅限当前任务使用一次，10 秒后失效。

### 变更

- **Codex Live** 跟随宿主主题。顶部固定的两行信息栏可切换任务和“简报 / 明细”视图，同时显示项目、进度、用时和本轮令牌数。任务指令可在原处展开。
- 简报时间轴用小图标和细竖线标示各条进展，相关图片显示在对应进展下方。点击缩略图或“阶段记录”旁的图片数可打开全屏画廊。任务完成后，简报默认收起执行过程，按原顺序显示完整结论。回看历史时保留阅读位置。
- 明细合并显示连续的看图记录。每条命令默认显示一行，点击可查看完整命令和输出。
- 安装指南提供可直接发给 Antigravity 的安装和体检请求。

### 修复

- 当相邻目录的名称以工作区目录名开头时，插件不再把该目录下的文件误显示为工作区内的相对路径。脱敏后保留行内代码两侧的反引号，侧栏能正确显示加粗句中的行内代码。

### 兼容性说明

- 不支持 UI 的客户端仍使用原有 9 个正向工具。临时任务不显示监控卡片。
- 派发回执显示 `inline_card_recommended: true` 或 `next_action` 要求挂载卡片时，在 `codex_app_wait` 前调用一次 `codex_app_monitor_card(job_id=…)`。同一任务只挂载一张卡片。`codex_app_monitor_action` 仅供应用调用，模型不可见。
- 控制台的**高级设置 → 界面 → 对话内监控卡片**对应 `advanced.inline_monitor_card`，默认开启。关闭后，新任务保留文字回复和可用的 Codex Live 链接，不插入空框。切换工作方式预设会保留此设置。

### 升级指引

1. 等待运行中的任务结束，备份自行修改的插件文件。从 v2.2.x 或更早版本升级时，先按 [旧版迁移说明](https://github.com/kks2385/antigravity-codex-pair/blob/main/README.md#安装与升级) 处理草稿和反向调用。
2. 在仓库根目录，Windows 用户运行 `.\scripts\install.ps1 -Version v2.6.0`，macOS 或 Linux 用户运行 `sh scripts/install.sh --version v2.6.0`。也可将发行包解压到 `~/.gemini/config/plugins/codex-pair`，确保 `plugin.json` 直接位于该目录下。
3. 启用 Codex Pair 并重载 Antigravity。在插件目录中运行 `node scripts/codex-app-mcp.mjs --version` 和 `node scripts/codex-app-mcp.mjs --doctor`，核对版本与连接状态。

### 发行包与验证

- `codex-pair-2.6.0.zip` 包含 38 个文件，其中包括中英文 README 和更新日志。首页图片和动图从仓库加载，不随发行包分发。
- 已通过 `node --test`、`node scripts/pack-release.mjs --check` 和 `agy plugin validate --strict`。

## [2.5.0] - 2026-12-30

### 新增

- **可选任务完成后保留会话与桌面端交还（`advanced.keep_session_after_turn`）**：支持在最新一条符合条件的 Codex 任务完成后将连接保持 `5m`、`10m`、`15m` 或 `30m`（默认 `off`），便于在 Codex 桌面端只读查看结果而不抢走 Antigravity 的写入锁。包含保留前的空闲与安全资格核查；在恢复保留线程续聊、发起审查、确认撤回或应用/丢弃关联草稿时自动交还；提供跨窗口锁与防自动分叉/归档保护（`held_by_other_window`）、控制台**交还给 Codex 桌面端**与**交还并在 Codex 中打开**按钮，以及 `codex_app_control(action="release_session", thread_id=..., hold_id=...)`。
- **可选续聊项目归属核对（`expected_project_id`）**：直接调用 MCP 时，可将此前同一线程成功回执中的服务端 `project_id` 传入 `codex_app_continue`，在交还保留会话、恢复或分叉前先核对原线程项目归属，并在发送提示词前再次核对目标线程（由 `@sslkl` 在 [#2](https://github.com/kks2385/antigravity-codex-pair/pull/2) 贡献，进一步完善了前置 `thread/read` 核验、空白规范化、失败提示对齐与未提交 Live 轨迹清理）。

### 变更

- **文档改版与简体中文默认首页**：将仓库默认首页（`README.md`）切换为简体中文，英文文档迁至 `README.en.md`（替代 `README.zh-CN.md`）。围绕双向协作、Antigravity 内实时进度、按任务选型、项目匹配与可选中途提问重排核心能力；突出 Antigravity + Codex 反复争辩与严谨兜底的协作方式；折叠旧版迁移步骤；将日常使用与进阶 MCP 技术参考分层；同步更新 `examples/pm-codex-workflow.zh-CN.md`、`examples/pm-codex-workflow.md` 以及 v2.5.0 双语 4K 控制台与 Codex Live 截图（`docs/media/console-live-zh.png`、`docs/media/console-live-en.png`）。

## [2.4.0] - 2026-12-26

### 新增

- **4 档中途提问接力（`advanced.question_policy`）**：Codex 执行中可通过 `item/tool/requestUserInput` 提出结构化问题，控制台**协作与超时**中提供 `ask_user`（默认）、`agent_triage`、`agent_auto` 与 `off` 四档策略（原生代码审查始终关闭）。待答问题会唤醒当前 `codex_app_wait` 并通过 `codex_app_control(action="answer", ...)` 提交回答或跳过，只读 **Codex Live** 侧栏展示脱敏后的问题、回答与来源标记；包含敏感标记的整组问题会自动跳过。
- **5 分钟未答自动继续与 12 小时结果保留**：每组中途问题超过 5 分钟无人作答时自动向 Codex 返回空答复以继续执行，避免长任务停滞；此类任务若产生无人领取的完成或失败结果，原桥接进程保留 12 小时直至被 `codex_app_wait` 领取。
- **Codex 桌面端项目对齐与项目查询（`codex_app_inspect(action="projects")`）**：新建持久任务与无线程原生代码审查在启动前先查本机项目登记库。默认 `project_policy="auto"` 将子目录对齐到已登记项目根目录并在可用时传入已核实的服务端项目 ID；`use_cwd` 保持在精确目录运行；`none` 使用托管空目录执行独立只读任务。
- **一键在 Codex 桌面端新建项目（`project_policy="create_project"`）**：支持补建最后一级目录并通过 `codex://threads/new?path=...` 唤起 Codex 桌面端登记新项目，桌面端会自动归拢该目录此前未归属的对话；已有根目录直接复用，独立嵌套 Git 仓库可单独登记；超时未确认时返回 `create_project_pending` 并在指定目录继续。
- **分场景项目确认与「其他」快捷搜索**：通过 `can_create_project` 仅对合格目录推荐建项；无工作目录时只读用户可选独立模式；多目录工作区可指定主目录；**其他**选项支持输入完整路径或项目简称，通过 `codex_app_inspect(action="projects", search=...)` 不区分大小写匹配名称与根路径。

### 变更

- **工作区路径规则与隔离草稿信任记录清理**：持久任务须提供真实绝对工作区路径或显式选择独立只读模式，收到 `project_confirmation_needed` 后须确认再重试；确认无登记项目时允许直接使用普通目录。新建隔离 Git 草稿线程继承其隔离工作目录，并在启动前校验有效 `cwd` 与沙箱权限，在支持的 Codex 版本上避免向 `~/.codex/config.toml` 写入临时草稿路径信任条目。
- **共享工作区文档**：在双语 README 与 `examples/pm-codex-workflow*.md` 中补充 Antigravity 与 Codex 桌面端共用项目目录的建议。

## [2.3.2] - 2026-12-24

### 改进

- **派单时稳定提供 Codex Live 入口**：`sidecars/live/main.mjs` 在携带有效令牌监听后写入单次运行态记录（`live-sidecar.json`，仅含 `pid`、`port`、`instance_id` 与 `started_at`，不存 UI 令牌）并暴露轻量 `GET /healthz` 探针，`/api/live` 与 `/api/live/diff` 继续严格校验 POST 与令牌。`scripts/codex-app-mcp.mjs` 对确认活动的持久派单按需核验实例存活，在文本与 `structuredContent` 中返回 `live_link`，并通过 `next_action` 与 `rules/AGENTS.md` 引导代理在调用 `codex_app_wait` 后把 `[Codex Live](sidecar://codex-pair/live/)` 放到最终面向用户的等待回复中，而非只停留在折叠的工具调用步骤内。
- **统一 Codex Live 3 天 / 20 条保留规则**：将 Codex Live 轨迹保留周期与 30 分钟 MCP 内存结果缓存解耦。已结束轨迹自 `finished_at` 起保留 72 小时，全对话合计最多保留最近结束的 20 条（活动任务不计入上限，排除临时任务与无轨迹摘要）。磁盘清理、列表读取与草稿差异预览共用同一保留规则，侧栏空状态与页脚同步注明。
- **200,000 字符回复与 4 MiB 单任务预算**：将 `agentMessage` 与原生审查展示上限由 16,000 字符提升至 200,000 字符，单任务事件预算由 1 MiB 提升至 4 MiB。预算裁剪时保护最新最终回复与审查结论，保留已流式输出的增长前缀而非清空内容，跨截断边界保护脱敏逻辑，并加入增量字节/字符计数、轨迹摘要缓存与仅任务列表变化时的 DOM 复用。
- **多派单自动跟随与同线程轮次编号**：当前对话任务严格按 `started_at` 倒序排列，较新的并发任务结束时不再跳回更早的运行中任务。修复 `conversationJobIds()` 负匹配缓存，将冷启动日志回溯扩大至 8 MiB，支持分叉回执与分叉标题继承。新增本地开始时间（跨日显示日期、同分钟冲突显示秒数）、同对话内同线程多轮 `-1` / `-2` / `-3` 编号（单轮线程不加后缀）、当前对话计数、浏览早期任务或收到快速完成时的行内**回到最新**提示、可见态 2 秒空闲轮询与失焦面板焦点防滞留处理。

### 修复

- **Windows 安装脚本目录占用回退**：升级期间若 Antigravity 占用插件目录导致无法重命名，`scripts/install.ps1` 自动回退为带临时暂存与失败回滚的原地文件更新。

## [2.3.1] - 2026-12-21

### 变更

- **派单进度展示与避免桌面端抢占写入锁**：更新 `rules/AGENTS.md`、`plugin.json`、双语 README 与协作示例——每次派发活动中的持久任务（含分叉后），在 sidecar 运行时于派单阶段提供只读的 `[Codex Live](sidecar://codex-pair/live/)` 入口；默认将 `codex://threads/…` 桌面端线程链接延后至完成或超时汇报时给出（用户明确提前要求时仍立即提供），避免中途打开桌面端意外占用写入锁。临时只读检查两类链接均省略。

## [2.3.0] - 2026-12-21

### 变更

- **面向 Antigravity Marketplace 重命名为 `codex-pair`**：插件标识由 `antigravity-codex-pair` 精简为 `codex-pair`，MCP 前缀变为 `mcp_codex-pair_codex-app_`，为每个工具名留足 39 字符余量（通过 `agy plugin validate --strict`，0 错误 0 警告）。显示名（**Codex Pair**）、`codex-app` 服务键、工具名与 GitHub 仓库不变。
- **补齐官方市场清单字段**：在 `plugin.json` 中补充 `$schema`、`license`（`LicenseRef-MITNC-1.0`）、`keywords` 及精简版市场卡片简介；发行压缩包命名变为 `codex-pair-2.3.0.zip`。
- **更新插件 URI**：控制台地址更新为 `ui://codex-pair/console.html`，Codex Live 入口更新为 `sidecar://codex-pair/live/`；Codex Live 仍兼容识别对话日志中的旧服务名。

### 新增

- **跨平台一键安装脚本与 CLI 安装**：新增 PowerShell（`scripts/install.ps1`）与 POSIX Shell（`scripts/install.sh`）安装脚本，支持拉取 GitHub Release 资产或使用本地 ZIP，替换前校验清单、失败时还原备份、保留旧版插件目录并自动执行 `--doctor` 体检；同时支持 `agy plugin install https://github.com/kks2385/antigravity-codex-pair`。
- **反向模型目录新增 Gemini Helium（`revision: 2`）**：新增 **Gemini Helium**（四档推理强度，默认 `high`，支持 `Helium` / `氦` 别名）；Gemini Neon、Carbon、Hydrogen 与 Argon 保留原 Gemini 4 别名及既有接口 ID。

### 从 `antigravity-codex-pair` 2.2.x 升级

1. 用旧版插件等待活动任务结束，并应用或另存未处理的隔离 Git 草稿；保留旧数据目录（新版数据独立存放于 `~/.gemini/antigravity/plugin_data/codex-pair`）。
2. 如曾启用反向调用，先在旧版插件目录运行 `node scripts/codex-app-mcp.mjs --disable-reverse`（新版会检测旧注册而不主动改写）。
3. 停用旧版插件，安装并启用 `codex-pair`，重载 Antigravity 后在控制台确认偏好设置。如需恢复反向调用，在新目录运行 `node scripts/codex-app-mcp.mjs --enable-reverse`，在 **Automations / Sidecars** 中启用 **Codex Reverse Bridge** 并重载 Codex。

## [2.2.1] - 2026-12-18

### 改进

- **Codex Live 完成态过程折叠与内联推理摘要**：在双向去重中保留 `agentMessage.phase`（`commentary`、`partial_answer`、`final_answer`）与独立的 `review` 标记；非空公开推理摘要以柔和次级样式内联展示；任务以明确最终结果结束后，将中间步骤与已完成计划折叠为最终回复上方的可展开摘要栏（**执行过程 · 用时 … / Worked for …**），同时保持已编辑文件与草稿差异独立展示。
- **阅读与滚动位置保护**：实时跟随任务至完成时自动折叠过程并滚至最终回复开头；若用户正在翻阅早期步骤，则保持展开并保留滚动位置、焦点与文本选中状态；手动展开/折叠状态在轮询刷新期间保持不变。
- **长历史可展开折叠与事件保留**：不再写入空的已完成 `reasoning` / `plan` 占位项，命令完成后释放原始输出缓存，单任务轨迹保留提升至 `500` 条真实事件 / `1 MiB`（超限时优先回收最早的命令输出再淘汰步骤），并将长运行态不可点击的省略提示替换为可点击的**展开/收起更早 N 条**折叠块（与完成态过程折叠互斥）。
- **多轮切换与轮次标签**：同标题任务改用按时间排序的轮次与本地开始时间（`标题（第 1 轮 · HH:MM）` / `Title (Turn 1 · HH:MM)`）替代 8 位任务 ID；当前对话新启动活动轮次时自动切换一次而不干扰用户手动回看旧轮次；存在多条任务时始终显示任务切换器。

### 修复

- **真实 Antigravity 对话日志绑定**：正确解码精简版 `transcript.jsonl` 中逐字段 JSON 编码的 `ToolName`、`ServerName` 与 `Arguments`，严格按规划器步骤槽位与受信任服务名配对匿名 `GENERIC` 派单回执及后台 `codex_app_wait` 记录（排除 shell `exit_code` 输出与提示词引用），对大于 `512 KiB` 的日志在冷启动时向前回溯最多 `4 MiB`。
- **下拉框箭头间距样式**：为 Codex Live 与 MCP App 控制台中的全部 10 个 `<select>` 控件统一包裹 CSP 安全的纯 CSS `.select-wrap`（右内缩 `13px` 箭头、`34px` 文本留白、禁用态透明度及同步 `#jobsWrap` 显隐）。

## [2.2.0] - 2026-12-17

### 新增

- **原生只读 Codex Live 侧栏边车（`sidecars/live/`）**：由有界本地轨迹（`scripts/lib/live-trace.mjs`）驱动，可在 Antigravity 内实时只读追踪当前对话的派单指令、计划、推理摘要、可折叠命令输出、追加指令、回复、修改文件与已保存草稿差异，无需抢占 Codex 桌面端写入锁。
- **控制台与 Live 共享高级偏好**：在 MCP 偏好模式与控制台**高级设置**中新增 `advanced.max_concurrent_tasks`（整数 `1–20`，默认 `10`，此前固定为 `3`）、`advanced.ui_language`（`null` 自动 / `"zh-CN"` / `"en"`）与 `advanced.live_order`（默认 `"chronological"` 正序或 `"newest_first"` 倒序），控制台与 **Codex Live** 共用界面偏好。

### 变更

- **统一品牌与标识为 `antigravity-codex-pair` / Codex Pair**：统一插件包名、仓库、默认安装目录、默认数据目录、草稿归属者、控制台 URI（`ui://antigravity-codex-pair/console.html`）、在线模型目录地址、反向 MCP 托管块标记与模型巡检 Issue 标记；发行包为 `antigravity-codex-pair-2.2.0.zip`。
- **更新展示名称**：市场显示名 `displayName`、控制台标题与 MCP 客户端标题统一为 **Codex Pair**（`plugin.json` 描述同步体现 Antigravity/Gemini 与 Codex/GPT 双向搭档）；`codex-app` 服务键及所有 `codex_app_*` / `antigravity_*` 工具名保持不变。
- **重绘插件图标与双语控制台**：在浅色与深色主题下重设计 `assets/logo.svg` 与 `assets/console.html`，为草稿差异加入语法着色，并将配额标题明确为**Codex 剩余额度** / **Codex quota remaining**。
- **重构双语 README 与推荐协作指南**：围绕四大核心能力与可选推荐协作流程重写 `README.md` 与 `README.zh-CN.md` 顶部结构，并重写 `examples/pm-codex-workflow.md` 与 `examples/pm-codex-workflow.zh-CN.md`（含分工、端到端示例与可复制规则片段）。

### 修复

- Codex Live 默认仅跟随当前对话直至用户主动切换任务；两个 POST 接口均通过 sidecar SDK 鉴权，草稿预览仅按需脱敏读取。
- 公开回复与原生审查以稳定步骤号流式写入有界轨迹；临时线程不留 Live 历史，撤回线程会跨桥接进程清理对应轨迹。
- 切换界面语言或动态顺序不再跳过首次引导设置；控制台忽略过期的偏好读取响应，仅保存用户修改过的超时与并发项。
- 双语 README 统一使用仓库四张配图的绝对链接，保持发行 ZIP 精简。
- 在 Windows 上克隆隔离 Git 草稿时启用仓库级 `core.longpaths=true`，避免深层路径触发 `MAX_PATH` 失败。

### 从 `antigravity-codex-bridge` 2.1.x 升级

1. 等待活动任务结束，并在旧版 `antigravity-codex-bridge` 中应用或另存未处理的隔离 Git 草稿（新版会核验 `antigravity-codex-pair` 为草稿归属者）。
2. 如曾启用反向桥接，先在旧插件目录运行 `node scripts/codex-app-mcp.mjs --disable-reverse`。
3. 将 `antigravity-codex-pair` 安装至 `~/.gemini/config/plugins/antigravity-codex-pair`，停用旧插件并启用新插件，然后重载 Antigravity。如需恢复反向调用，在新目录运行 `node scripts/codex-app-mcp.mjs --enable-reverse`，确认 **Automations / Sidecars** 中已启用 **Codex Reverse Bridge** 并重载 Codex。

## [2.1.2] - 2026-12-16

### 兼容性说明

- `codex_app_draft(action="apply")` 现要求传入经核阅的 `diff` 返回的 `snapshot`，与 `draft_id` 及 `confirm=true` 一并校验。直接调用 MCP 且此前未传 `snapshot` 的调用方需更新参数；内置控制台已自动携带。返回 `stale_preview` 时需重新查看差异并再次确认。

### 修复

- **隔离草稿续建与安全边界**：草稿应用、清理或确认丢弃后，隔离写入可在原工作目录开启新草稿；过期的草稿 ID 或未解决的恢复状态仍会阻断操作；只读续聊不会隐式切换工作区。
- **换行符、忽略规则与 POSIX 文件权限**：草稿补丁跨源文件换行规则保持经核阅的字节内容，纳入被后续 `.gitignore` 规则匹配的已跟踪新增文件、排除被忽略的未跟踪文件，并在 POSIX 系统上保留既有文件的读写权限。
- **反向等待中断与恢复**：桌面端中断会干净结束当前反向等待，不暴露未确认回复也不阻塞后续轮次；日志恢复与全日志查询严格限定在标记轮次内，最终规划器报错会清空早期候选回答。
- **线程历史与归档重试**：`thread_read` 现包含原生代码审查结果；失败的归档尝试移至重试队列末尾。
- **运行中追加指令确认**：追加指令最多等待 10 秒确认，超时或轮次不匹配时返回 `uncertain`；控制台补充了避免重复发指令的提示。
- **插件清单合规**：`plugin.json` 的 `repository` 字段改为字符串 URL 以匹配 Antigravity 插件模式。

### 变更

- 精简常驻桥接规则（`rules/AGENTS.md`），完整保留协作流程、权限确认与回执汇报要求。

## [2.1.1] - 2026-12-16

### 变更

- 反向 MCP 说明、工具描述与 `next_action` 明确引导 Codex 在续聊时复用 `conversation_id` 并按每轮 `job_id` 等待回复；递归保护触发时会连同工具一并隐藏反向说明。
- 反向会话历史记录简短标题并按最近活动倒序排列（可用时附带项目子目录），无法核验的旧项目记录不再阻塞其余列表展示。

### 修复

- `antigravity_continue` 在发消息前一次性汇总报告所有仅限新建会话的参数；忙碌对话仅在边车确认任务运行中时才返回可等待的 `job_id`。
- 确认启动 `agentapi` 失败时恢复既有对话记录，同时对送达状态不确定的请求维持防自动重发保护；未知任务与未知对话现给出区分明确的恢复指引。

## [2.1.0] - 2026-12-16

### 变更

- **更名为 `antigravity-codex-bridge`（Antigravity Codex Bridge）**：插件标识与[仓库](https://github.com/kks2385/antigravity-codex-bridge)切换为 `antigravity-codex-bridge`，发行压缩包为 `antigravity-codex-bridge-2.1.0.zip`。
- **更新路径与托管标记**：插件安装路径为 `~/.gemini/config/plugins/antigravity-codex-bridge`，未设 `PLUGIN_DATA` 时默认数据目录为 `~/.gemini/antigravity/plugin_data/antigravity-codex-bridge`，新建 Git 草稿归属者记录为 `antigravity-codex-bridge`。
- **更新控制台 URI**：MCP App 控制台地址更新为 `ui://antigravity-codex-bridge/console.html`；`codex-app` 服务键与全部正向/反向工具名保持不变。
- **更新反向配置与巡检标记**：Codex 中 `mcp_servers.antigravity_bridge` 托管块标记更新为 `# BEGIN antigravity-codex-bridge managed reverse MCP` / `# END antigravity-codex-bridge managed reverse MCP`，模型巡检审核 Issue 标记同步更新。
- **默认在线模型目录地址**：按需刷新模型默认读取新仓库路径下的 [在线目录](https://raw.githubusercontent.com/kks2385/antigravity-codex-bridge/main/catalog/reverse-models.json)。
- **重构双语 README**：开篇提炼八大核心能力，先讲安装与日常使用，后半部分集中收纳高级设置与技术参考。

### 从 `codex-app-bridge` 2.0.0 升级

1. 等待活动任务结束并备份插件数据与恢复文件；在旧版插件中应用或另存未处理的草稿（新版会检查新草稿归属者）。
2. 如曾启用反向桥接，替换前先在旧目录运行 `node scripts/codex-app-mcp.mjs --disable-reverse`。
3. 以 `antigravity-codex-bridge` 替换旧插件目录，启用新版插件并重载 Antigravity。如需恢复反向调用，在新目录运行 `node scripts/codex-app-mcp.mjs --enable-reverse`，在 **Automations / Sidecars** 中启用 **Codex Reverse Bridge** 并重载 Codex。

## [2.0.0] - 2026-12-15

### 从 1.0.0 升级

- 启动、续聊与原生审查改为在握手完成或启动窗口后即于前台返回，立即提供已确认的桌面端链接；对仍在运行的任务附加一次后台 `codex_app_wait` 并结束当前轮次（省略 `wait_seconds` 即等待至结束）。
- 将 `codex_app_cancel` 替换为 `codex_app_control(action="cancel", job_id=…)`，前台查状态改用 `codex_app_inspect(action="jobs")`，默认由主无限等待方拥有取消权。
- 遇到写入锁默认先询问选择重试或分叉；设置 `on_writer_lock` 为 `auto_fork_and_archive` 可恢复自动处理，新调用支持 `fork_policy`；被锁或状态不确定的归档会在后续任务完成后且原线程仍合格时重试。
- 原有工作流选择会自动加载并补齐 v2 高级默认项，下次更新偏好时升级为 Schema v2；隔离写入与反向注册默认保持关闭，按需开启。

### 新增

- **独立中英双语 MCP App 控制台**：集设置、诊断、配额、任务进度、任务控制与 Git 草稿管理于一体；支持 UI 的客户端除九个核心工具外自动获得控制台。
- **跨进程任务摘要与原生链接校验**：本机进程间以原子方式共享有界任务摘要，发起进程负责追加指令、取消与完整结果返回，原生打开器校验持久线程归属。
- **原生代码审查、运行中追加指令与仅撤回历史**：支持原生内联审查、运行中 Steer 与两步预览确认撤回最近一轮对话（**撤回只改对话历史，磁盘文件保持原样**）。
- **隔离 Git 草稿**：捕获可见本地改动，基于私有基线对比差异，应用前检查冲突并在集成期间保护恢复副本与原有暂存区。
- **可选双向反向调用（Codex → Antigravity）**：通过 **Codex Reverse Bridge** 边车、托管 Codex 注册与防递归保护，实现在 Codex 中发起与续聊 Antigravity 桌面端对话；取消反向等待后，已提交至桌面端的工作仍由桌面端继续。
- **反向工作区匹配与项目检查**：支持独立对话、普通/Git 目录、多根项目匹配、显式选项目与 `require_project` 必选项目模式；项目巡检报告跳过项，回复标明会话范围与请求模型。
- **三张工作流预设卡片**：选定前清晰对比**按任务选择**、**标准默认**与**精简默认**三档差异。
- **自然语言选模型与结构化回执**：新桌面对话支持中英文模型名与思考等级、显式 ID 及 API 别名（自动选择走 Desktop Pro 路由）；回执标明选型来源、精确匹配/不匹配/自动路由/未上报状态、实测模型与末步令牌数。
- **Claude 5.5 思考等级支持**：内置 Claude Opus 5.5 与 Sonnet 5.5 选项匹配桌面端实测的 Low / Medium（默认）/ High，解析器与控制台同时保留对 `max` 与 `xhigh` 的独立支持。
- **更清晰的桌面端报错透传**：边车识别分号分隔的未知模型错误，保留最多 1,200 字符脱敏报错信息（含可用模型 ID）。
- **独立可刷新的版本化模型目录**：控制台与两类检查工具共用版本化模型家族目录，显式刷新时检查仓库快照与可选 CLI，有界历史扫描默认按需开启；仅首轮精确回复校验新模型，较早确认降为观察项，参考模型默认折叠、内部路由不入选择器。
- **每周两次模型目录巡检工作流**：内置 GitHub Actions 定期巡检四个公开数据源并维护单条审核 Issue，插件本身不依赖该工作流独立读取经审核的 JSON 目录。
- **反向续聊保护与长回复补回**：桌面端续聊使用目标项目环境并在继续前核实不确定送达；从匹配的全量日志步骤补回被截断的最终回复，跨检查点保留回答并标记超过 200,000 字符的截断。
- **全套离线测试与发行包校验**：覆盖协议、UI、多进程、Git 集成与发行压缩包测试，校验打包运行时文件、清单与隐私约束。

## [1.0.0] - 2026-12-14

Codex Pair 首次开源发布，前身为 `codex-bridge`。

### 新增

- **首次使用偏好引导（`codex_app_preferences`）**：无需启动 Codex 的纯本地 JSON 偏好持久化（`${PLUGIN_DATA}/preferences.json`），支持 `interactive`、`default_fast`、`minimal` 与自定义预设（`tier_prompt`、`receipt_card`、`confirm_before_write`）。
- **一键环境诊断（`--doctor`）**：运行 `node scripts/codex-app-mcp.mjs --doctor` 检查 Node.js 运行环境、解析到的 Codex CLI 路径、`codex app-server` 握手、当前默认项与模型目录可用性。
- **扩展跨平台 CLI 探测**：在 npm、PATH 与 Homebrew 之外，新增 `nvm`、`fnm`、`volta`、`mise` 与 `asdf` 自动路径识别。
- **中英双语文档与可选协作模板**：提供英文（`README.md`）与简体中文（`README.zh-CN.md`）文档、插件矢量图标（`assets/logo.svg`）以及 `examples/` 下的可选 PM—Codex 协作模板。
- **自动化测试套件、发行打包器与 CI**：新增零依赖模拟 `codex app-server` 回归测试（`tests/`）、纯净发行打包脚本（`scripts/pack-release.mjs`）以及覆盖 Windows、macOS 与 Linux 的 GitHub Actions 工作流。

### 变更

- 公开插件与仓库更名为 `codex-app-bridge`（**Codex App Bridge**），避免命名冲突并体现直连 `codex app-server` 协议的定位。
- 将 MCP 工具描述、参数 Schema 与诊断错误提示统一精简为英文。
- 将个人业务技能与宿主专属偏好从核心桥接插件中拆分剥离。

---

## 早期版本（`codex-bridge` v1.0.0–v1.6.0）

- **v1.6.0**：新增三段式任务超时管理（启动握手 120 秒、无活动空闲超时 60–7200 秒默认 1200 秒、总超时最长 43200 秒）、进度追踪，以及取消/关闭时的整棵进程树清理。
- **v1.5.0**：新增 `service_tier`（`default` / `priority` / `ultrafast`）、前台 `codex_app_inspect`（`models`、`rate_limits`、`threads`、`thread_read`）、单行持久线程 `title`、本地 `images` 图片附件及结构化用量与配额回执。
- **v1.4.0–v1.4.1**：将 `codex_app_start` 与 `codex_app_continue` 迁移至 Antigravity 原生后台工具（`background: "always"`），并改用 `${PLUGIN_ROOT}` / `${PLUGIN_DATA}` 跨平台便携路径布局。
- **v1.3.0–v1.3.1**：新增混合 `wait_seconds`、`codex_app_wait`、`codex_app_cancel`、`client_request_key` 幂等保护、取消解耦与原子状态文件锁。
- **v1.0.0–v1.2.0**：以零依赖 Node.js ESM MCP 服务替代 `codex mcp-server`，直连官方 `codex app-server --listen stdio://`，加入临时与持久线程分流、`codex://threads/<id>` 直达链接、写入锁冲突自动 `thread/fork` 与仅限桥接自有线程的安全归档。
