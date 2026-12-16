# Codex App Bridge

[English](README.md) · [版本下载](https://github.com/kks2385/codex-app-bridge/releases) · [更新记录](CHANGELOG.md) · [MIT 许可证](LICENSE)

**2.0.0 版**支持在 Antigravity 桌面端和本机 Codex 之间双向委派任务。你可以在 Antigravity 中发起任务，随即打开对应的 Codex 持久线程，并在控制台查看进度。也可以从 Codex 发起 Antigravity 桌面对话，在同一对话中继续讨论。两端分别保存自己的对话历史，由发起任务的一方安排后续轮次。

插件只使用 Node.js 内置模块。正向调用通过标准输入输出连接 Codex `app-server`。反向调用使用 Antigravity 桌面端的边车服务和随附的 `agentapi`。本仓库无需安装 npm 依赖或构建前端。

## 安装与升级

需要支持插件的 Antigravity 桌面端、Node.js 18 或更高版本（建议 20 以上），以及已在本机登录的 Codex CLI（`@openai/codex`）。隔离草稿需要 Git。控制台需要客户端支持 MCP Apps。要从链接打开线程，还需由 Codex 桌面应用注册相应的 URL 处理程序。

1. 从 [GitHub Releases](https://github.com/kks2385/codex-app-bridge/releases) 下载 `codex-app-bridge-2.0.0.zip`，或根据文末说明自行打包。在 `~/.gemini/config/plugins/` 下新建 `codex-app-bridge` 目录。Windows 对应的父目录为 `%USERPROFILE%\.gemini\config\plugins\`。
2. 将压缩包内容解压到该目录，确保 `plugin.json` 直接位于 `codex-app-bridge` 下。也可以将[项目仓库](https://github.com/kks2385/codex-app-bridge)克隆到该目录。升级前请先等待运行中的任务结束，保留插件数据，尤其是草稿和恢复文件。
3. 在 Antigravity 的 **Customizations / Plugins** 中启用插件，重新加载 Antigravity，然后进入插件目录执行以下命令。

```sh
node scripts/codex-app-mcp.mjs --version
node scripts/codex-app-mcp.mjs --doctor
node scripts/codex-app-mcp.mjs --doctor --json
```

诊断程序检查 CLI 路径、应用服务器连接、默认设置和模型列表。如果从图形界面启动时找不到 Codex，可在宿主环境中将 `CODEX_JS_PATH` 指向 CLI 的 JavaScript 入口，或将 `CODEX_BIN_PATH` 指向可执行文件。

**从 v1 升级时**，桥接服务会沿用原来的工作偏好，补齐高级设置默认值，在下次保存时写入版本 2 的配置格式。现在只有 `codex_app_wait` 在后台运行。取消任务使用 `codex_app_control(action="cancel")`。遇到写锁时，默认先询问用户是否创建分支。自定义过规则的用户可查阅[升级说明](CHANGELOG.md)。

## 首次使用和控制台

可以直接告诉 Antigravity：“请让 Codex 审查我尚未提交的修改，启动后立即把线程链接发给我。”一次性的只读查询可以使用临时线程。临时线程没有桌面链接。

从侧栏或侧面板的 **+** 菜单选择 **Codex App Bridge**，也可以在对话中说“打开 Codex App Bridge 控制台”。面板先显示本地信息，再异步查询诊断结果、默认模型、各时间窗口的剩余额度、重置时间和点数余额。服务端未提供的数据以短横线显示。点击**刷新**可重新查询。

- **任务选档**在每项新任务开始时询问模型、速度和推理强度，完成后显示用量摘要。**默认标准**沿用 Codex 本机设置并显示摘要，**默认精简**沿用同一设置并隐藏摘要。三种预设都要求写入前确认。单独调整复选框后，控制台会高亮匹配的预设，未匹配时显示“自定义”。
- **运行中和最近的任务**在面板可见且有任务运行时约每两秒刷新一次。空闲时降低频率，隐藏时暂停。点击**在 Codex 中打开**可查看已确认的持久线程。若剪贴板受限，点击**复制链接**后可手动复制选中的地址。
- 普通任务运行时可以**追加指令**。取消任务需要再点一次确认。关闭面板不会中断任务。若侧栏由另一个进程提供服务，它仍能显示任务摘要。需要追加指令或取消时，请回到发起任务的对话。
- **高级设置**默认折叠，可调整推理摘要、输出详略、联网搜索、写锁处理方式、草稿隔离、超时和反向桥接。选择“沿用 Codex 默认值”可清除对应的模型选项。切换工作预设时会保留高级设置。

## 任务如何运行

发起任务时，代理在前台调用启动工具，省略 `wait_seconds`。工具在收到启动确认后返回，最长先等待 15 秒。确认持久线程后，代理立即在对话中发出 `deep_link`，例如[在 Codex 中打开](codex://threads/01900000-0000-7000-8000-000000000001)。这里使用的是示例 ID。

若任务仍在启动或运行，代理只调用一次 `codex_app_wait(job_id=…)`，省略等待时长，随后结束本轮对话。宿主在后台任务完成后送回结果。启动较慢时可能先返回 `starting`，此时可以在前台查询任务进度。不要为了获取链接重复启动。对于同一次请求的传输重试，可在原进程中使用相同的 `client_request_key` 和相同的执行参数找回任务。

默认由第一个不限等待时长的请求负责取消。宿主取消该请求时，桥接服务会中断相应任务。只想观察进度时，可使用 `inspect` 或设置 `cancel_on_abort=false`。显式指定 `wait_seconds` 可限制等待时长，设为零则立即返回快照。宿主仍可能将该工具安排在后台。任务总超时默认为 43,200 秒，可设为 10 至 43,200 秒。空闲超时默认为 1,200 秒，可设为 60 至 7,200 秒。追加指令不会延长总时限。

### 桌面端占用线程时如何处理

返回 `locked` 表示本轮尚未启动。切换标签页后，桌面应用仍可能持有写锁。可以选择**重试原对话**，使用 `fork_policy="never"`，或选择**创建分支并继续**，使用 `"force"`，并在有 `last_turn_id` 时传入该值。创建分支后使用新链接。分支任务成功后，桥接服务会尝试归档由它创建的原线程。若归档暂时受阻，后续任务结束时会检查原线程是否空闲、历史是否保持不变，再决定是否重试。打开控制台或刷新进度不会触发归档。

偏好设置支持 `prompt`、`never_fork` 和 `auto_fork_and_archive`。单次调用可指定 `inherit`、`never`、`on_lock` 或 `force`。旧参数 `fork_on_lock` 仍可单独使用。返回 `busy` 表示已有操作或清理工作占用相关资源。

## 工具与权限

命令行等不支持图形界面的客户端可见九个正向工具。支持 MCP Apps 或 Antigravity UI 扩展的客户端还能使用 `codex_app_console`，传入 `{}` 即可打开面板。内置资源地址为 `ui://codex-app-bridge/console.html`。

| 工具 | 用途 |
| --- | --- |
| `codex_app_start` | 通过 `prompt` 发起任务，可指定工作目录和标题。 |
| `codex_app_continue` | 在指定 `thread_id` 上继续，沿用已绑定的草稿。 |
| `codex_app_wait` | 根据 `job_id` 等待并获取最终结果。 |
| `codex_app_control` | 用 `steer` 追加指令，或用 `cancel` 取消任务。 |
| `codex_app_review` | 在新线程、已有线程或草稿中发起原生代码审查。 |
| `codex_app_revert` | 预览并确认撤回最近一轮对话。 |
| `codex_app_draft` | 列出草稿、查看差异、应用或丢弃变更。 |
| `codex_app_inspect` | 查询 `jobs`、`doctor`、`reverse_status`、`reverse_models`、`models`、`rate_limits`、`threads` 或 `thread_read`。 |
| `codex_app_preferences` | 读取、设置、重置偏好，启用或停用反向桥接配置。 |

默认使用 `sandbox="read-only"` 和 `approval_policy="never"`。桥接服务会拒绝需要交互审批的请求。允许写入时必须显式传入 `sandbox="workspace-write"`。关闭工作流程中的写入确认不会改变沙箱权限。用量摘要会根据可用数据分别列出本轮、最近一次调用和线程累计的令牌用量，并显示额度和点数余额。

原生审查支持 `uncommitted`、带 `branch` 的 `base_branch`、带 `sha` 和可选 `title` 的 `commit`，以及带 `instructions` 的 `custom`。审查使用独立上下文。需要结合之前的讨论时，请使用普通的继续对话功能。

**撤回对话只改变对话历史，磁盘上的文件保持原样。** 对支持分页的空闲持久线程先执行预览，取得用户明确同意后，再传入预览返回的 `target_turn_id` 确认。如果最近一轮已经改变，需要重新预览。

## 隔离 Git 草稿

默认关闭自动隔离。可为单次任务指定 `draft_workspace=true`，或开启 `auto_on_write`。请求隔离后，仓库条件不满足时会停止启动。仓库须已有提交，索引正常，且没有正在进行的合并、变基等操作。暂不支持稀疏检出、子模块、链接和特殊文件。可见文件快照总量上限为 50 MiB。

1. 桥接服务在 `PLUGIN_DATA/drafts/<draft_id>/repo` 中创建独立的 Git 仓库。初始基线保留当前工作目录中可见的内容，包括已暂存和未暂存的修改、已跟踪文件的删除，以及未被忽略的新增文件。若任务从子目录发起，草稿中沿用相应的相对位置。请留意快照中是否含敏感文件。
2. 在原线程中继续，或提供对应的 `draft_id`。应用前查看**完整草稿差异**，其中包括新增文件和草稿仓库内已经提交的修改。只审查未提交的变更可能漏掉这些提交。
3. 点击**应用变更**查看差异，再次点击确认。桥接服务复核草稿快照和源目录中相关文件的原始内容，保存恢复副本，然后把补丁应用到工作目录。源仓库的暂存区保持原样，当前分支不会新增提交。
4. 如果源文件已被其他人修改，请保留草稿和补丁，检查冲突。草稿本身发生变化时要重新预览。如果出现恢复提示，请先检查恢复路径。存在被忽略的产物或额外提交时，可能需要手动清理。确认**丢弃**会删除该草稿目录及其中的恢复文件。仍需使用的副本应先另行保留。

## 可选的反向桥接

1. 在**高级设置**中确认**在 Codex config.toml 中启用**。桥接服务会在 `CODEX_HOME/config.toml`（默认 `~/.codex/config.toml`）中添加带标记的 `mcp_servers.antigravity_bridge` 配置块，并保留其他内容。若已有同名配置或托管配置块被修改，请先检查冲突。
2. 在 Antigravity 桌面端打开 **Automations / Sidecars**（`sidecar://dashboard`），启用 **Codex Reverse Bridge**。重新加载 Codex 客户端以读取 MCP 配置。
3. 通过 `antigravity_start` 发起对话，只需填写 `prompt`。用返回的 `job_id` 调用 `antigravity_wait` 获取回复。后续用同一 `conversation_id` 调用 `antigravity_continue`。

| 使用场景 | 工作区选择方式 |
|---|---|
| 通用讨论或写作 | 省略 `cwd` 和 `project_id`，请求创建无项目的独立对话。 |
| 从指定目录发起 | 用 `cwd` 传入已有目录的绝对路径。桥接会检查每个项目的普通文件夹和 Git 文件夹，优先选择包含该目录且层级最深的项目根目录。没有匹配项或项目登记目录不存在时，桥接会请求创建独立对话，并通过 `notices` 说明原因。 |
| 必须访问项目文件 | 设置 `require_project: true`。如果无法确定项目，桥接会在发送提示词之前停止。独立对话没有绑定项目工作区。 |
| 指定项目 | 用 `antigravity_inspect(action="projects")` 查询项目，可用 `cwd` 筛选，再把 `project_id` 传给启动工具。列表排除内部边车项目，并统计跳过的文件和资源。项目 ID 不存在、路径冲突或多个项目同级匹配时，需纠正参数或明确选择项目。 |

可通过 `conversation_scope`、`project_id`、`project_matched` 和 `project_resolution` 核对本次对话的项目归属。

`antigravity_inspect` 还支持 `status` 和 `conversations`。如果精简日志截短了最终正文，桥接会从完整日志中查找同一轮的对应步骤。回复超过 200,000 个字符时，返回 `reply_truncated: true`。若上一条消息是否送达尚不确定，下次续聊会先核查桌面端状态和上轮日志。无法确认结束时返回 `busy`，不会自动重发上一条消息。

`antigravity_control(action="cancel")` 只停止等待。要中断已经提交到桌面端的任务，请在 Antigravity 中停止该任务。

### 选择反向调用模型

在**高级设置 → 反向调用**中为新对话设置默认模型。选择**自动分配（未指定具体模型）**会保存 `advanced.reverse_model: null`，桥接向 Desktop 发送 `pro`，由服务端分配实际模型，不跟随桌面端界面当前选择。单次调用的 `model` 优先。续聊沿用原对话，不会重新设置模型。

常用模型包括 Gemini 4 Neon、Carbon、Hydrogen 和 Claude Opus 5.5、Sonnet 5.5。新对话首次请求具体 ID 并且最终回复报告相同 ID 时，桥接才标记“桥接已验证”。勾选**显示企业版及其他参考模型**即可在本地展开企业版型号、Orchestrator 和其他已发现的模型。目录只能提供候选，实际权限取决于账号、套餐和管理设置。详见 [Antigravity 模型说明](https://antigravity.google/docs/models.md)和[企业版型号及档位](https://antigravity.google/docs/business/models/)。

| `antigravity_start` 参数 | 发给 Desktop 的模型 |
|---|---|
| `"model": "Neon 超高"` 或 `"model": "Neon", "effort": "extra"` | `gemini-4-neon-xhigh` |
| `"model": "Carbon 高"` | `gemini-4-carbon-high`。Carbon 当前只列出低、中、高三档。 |
| `"model": "Claude Opus 5.5"` | `claude-opus-5-5-medium`。使用目录默认档时会写入 `notices`。 |
| `"model": "Sonnet", "effort": "高"` | `claude-sonnet-5-5-high` |
| 只传 `"effort": "低"` | 在已保存的系列中切换为低档。自动分配时需同时指定系列。 |

本次实测中，Desktop 为 Claude Opus 5.5 和 Sonnet 5.5 列出的可用档位均为低、中、高。随包目录提供这三档，默认选中档。解析器和控制台仍支持最大档 `max`，与超高档 `xhigh` 分开处理。只有目录中列出 `max` 的系列才会显示该选项。

请把模型要求放在 `model` 和 `effort` 字段里，桥接不会从任务正文猜选。遇到歧义会返回 `ambiguous_model` 和候选名称。未知系列请刷新清单或直接传完整 ID，省略 `effort`。API 也接受单独传入 `pro`、`flash` 或 `flash_lite`。若 Desktop 明确拒绝某个模型或档位，桥接可返回 `suggested_models`，不会自动改选或重发。

`antigravity_wait` 保留 `model_requested`、最终步骤的 `model_reported` 和本轮去重的 `models_observed`。用 `model_source` 区分本次指定、控制台默认和自动分配，用 `effort_source` 区分本次指定、控制台和目录默认档。续聊中的来源指创建对话时的选择。按 `model_match_status` 判断是否一致，`exact` 和 `mismatch` 对应 `model_match` 的真和假，`auto_routed` 与 `unreported` 对应 `null`。回执保留原始路由 ID。即使正文从完整日志补回，`usage` 仍只包含最终步骤报告的 `input_tokens`、`cache_read_tokens` 和 `output_tokens`。

### 更新模型清单

- `antigravity_inspect(action="models")` 默认返回常用和本机精确验证的新模型。加 `include_reference: true` 查看参考项。控制台通过 `codex_app_inspect(action="reverse_models")` 读取完整分组，边车离线时也能使用。打开控制台和发起任务只读本地目录。
- `refresh: true` 请求[仓库模型目录](https://github.com/kks2385/codex-app-bridge/blob/main/catalog/reverse-models.json)，若安装了 CLI，还会执行 `agy --output-format json models`，分别限时 5 秒。远端完整快照通过校验后保存在 `reverse-catalog.json`。桥接按修订号选用最新有效版本。GitHub Raw 不可达时会保留上次快照，没有快照时使用随包目录。维护者可用 `CODEX_BRIDGE_MODELS_CATALOG_URL` 指向可信的 HTTPS 副本。
- `scan_history: true` 读取最近最多 30 份桌面端精简日志，每份只读末尾 128 KiB。历史证据只保存模型 ID 和时间，存入 `reverse-models.json`。旧版确认记录按使用历史处理。内部路由变体不进入下拉或自然语言候选。
- 控制台的**刷新模型清单**同时执行这两项操作。CLI 账号可能与桌面端不同。反向对话始终由 Desktop 执行。

也可以在已安装的插件目录中执行以下命令。启用和停用命令会修改托管配置块。边车服务需在桌面端单独停用。

```sh
node scripts/codex-app-mcp.mjs --reverse-status --json
node scripts/codex-app-mcp.mjs --enable-reverse
node scripts/codex-app-mcp.mjs --disable-reverse
```

边车服务仅监听本机回环地址，使用随机令牌验证请求，并读取对应的桌面对话记录。无需单独安装 `agy`。收到带有 `[Codex Reverse Delegation]` 标记的任务时，代理应直接作答。正向调用启动的 Codex 子进程会停用反向工具。用户独立发起的对话可同时运行。

## 本地数据和故障排查

请妥善保管 `PLUGIN_DATA` 目录，其中包含偏好设置、线程归属记录、草稿、反向对话元数据，以及含本地令牌的连接文件。`jobs-snapshot.json` 在进程之间共享数量有限的任务摘要，包括标题、当前活动、任务 ID 和所属进程号。摘要中不保存任务提示词、回复正文或请求键。任务结束后，原进程通常保留结果 30 分钟。重启后可用 `thread_read` 查看持久对话历史。控制任务和获取完整结果需要原进程仍在运行。

若找不到控制台，请检查插件是否启用、客户端是否支持 MCP Apps。如果无法打开线程，可复制链接并检查 Codex 桌面应用的 URL 注册情况。反向连接失败时，请检查边车服务、项目注册和桌面端安装情况。只使用正向功能时可不启用反向桥接。

## 开发与验证

在源码目录中使用 Node.js 和 Git 执行以下命令。测试使用临时仓库、模拟的 Codex 和桌面服务，并用测试程序替代系统链接处理程序。发行包包含运行脚本、边车服务、控制台、示例、文档和许可证，排除测试、打包脚本和本地状态。

```sh
node --test
node scripts/pack-release.mjs --check
```

仓库工作流每周一、周四 UTC 02:17 巡检四个公开来源，也可手动触发。巡检只维护一条带固定标记的 Issue，由维护者审核后更新目录并递增 `revision`。在源码目录执行 `node scripts/check-reverse-models.mjs` 只读取公开资料并输出报告。发行包不包含巡检脚本和工作流。

打包检查会重新读取 `dist/codex-app-bridge-2.0.0.zip`，核对文件清单、内容、CRC32、配置文件和隐私信息。另见[协作示例](examples/pm-codex-workflow.zh-CN.md)和[代理规则](rules/AGENTS.md)。
