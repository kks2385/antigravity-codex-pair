# Antigravity 与 Codex 协作示例

在这个示例中，Antigravity 负责明确需求、协调实施和验收，Codex 负责按约定修改代码。用户决定是否把草稿中的变更应用到工作目录。

## 一、明确需求和修改范围

假设用户希望导出的 CSV 文件保留编号开头的零。先确认哪些列是编号，并商定一组验收样例。用 `codex_app_preferences(action="get")` 查看用户偏好。如果用户想查看额度或调整工作方式，且客户端支持图形界面，调用 `codex_app_console({})` 打开控制台。

确认可以在隔离草稿中修改哪些文件。向 Codex 提供实际仓库目录和验收条件，应用变更时避免多人同时编辑相关文件。

## 二、启动任务并立即分享链接

1. 在前台调用 `codex_app_start`，填写简短标题和任务说明，设置 `sandbox="workspace-write"` 和 `draft_workspace=true`，省略 `wait_seconds`。记下返回的任务、线程和草稿 ID。
2. 收到 `deep_link` 后，**立即在对话中发出链接**。例如 `[在 Codex 中打开](codex://threads/01900000-0000-7000-8000-000000000001)`。实际操作时使用工具返回的地址。若状态为 `starting` 且尚无链接，可调用一次 `codex_app_inspect(action="jobs", job_id=…)` 查看线程 ID 是否已经生成。
3. 任务仍在启动或运行时，调用后台工具 `codex_app_wait(job_id=…)`，然后结束本轮对话。任务已经完成时直接验收。调用 `codex_app_continue` 或 `codex_app_review` 后也按此顺序处理。
4. 普通任务运行期间，用 `codex_app_control(action="steer", job_id=…, prompt=…)` 追加指令。需要停止时，在发起任务的对话中使用 `action="cancel"`。侧栏可以显示其他进程的任务进度，控制操作仍由原对话执行。

## 三、处理线程占用并验收草稿

继续对话时如果返回 `locked`，本轮任务尚未启动。向用户提供两个选择。使用 `fork_policy="never"` 可重试原线程。使用 `fork_policy="force"` 和返回的 `last_turn_id` 可从指定位置创建分支。按用户的选择重新调用时使用新的请求键。分支任务成功后，桥接服务会尝试归档由它创建的原线程。若归档仍在等待，应向用户说明。

用 `codex_app_review(target="uncommitted", draft_id=…)` 独立审查未提交的修改，再用 `codex_app_draft(action="diff", draft_id=…)` 查看完整差异。核对编号样例，检查其他列是否保持原样。向用户汇报验证结果，并按偏好提供用量摘要。

用户明确批准后，用 `action="apply"`、已审阅的 `snapshot` 和 `confirm=true` 应用变更。用户决定丢弃时，使用 `action="discard"` 和 `confirm=true`。若应用时发生冲突，保留草稿和补丁。

## 四、区分对话历史和文件变更

用户要求撤回最近一轮对话时，先调用 `codex_app_revert(action="preview", thread_id=…)`。说明**磁盘上的文件保持不变**。取得同意后，用 `action="confirm"` 和预览中的 `target_turn_id` 确认。若预览已失效，重新预览并请用户确认。

收到以 `[Codex Reverse Delegation]` 开头的请求时，直接答复 Codex。本轮不得调用任何 `codex_app_*` 工具。
