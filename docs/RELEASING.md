# 发版与更新日志规范

本文档约定 **Codex Pair**（`codex-pair`）的更新日志写法与发版核对流程，适用于维护者与参与仓库维护的 AI 代理（Antigravity / Codex）。

> 面向终端用户的插件运行规则位于 [`rules/AGENTS.md`](../rules/AGENTS.md)，请勿将仓库维护或发版流程写入其中；同时避免在仓库根目录新增 `AGENTS.md`（因根目录含 `plugin.json`，`agy plugin validate --strict` 会将其判为未加载警告）。

---

## 一、双语组织原则

| 载体 | 语言组织方式 | 说明 |
|---|---|---|
| **GitHub Releases** | 单页双语：**简体中文在前，English 在后** | 与仓库中文默认首页（`README.md`）一致；顶部附锚点跳转，中英文内容对称完整 |
| **仓库更新记录** | 分文件双语：`CHANGELOG.md`（简体中文）+ `CHANGELOG.en.md`（English） | 与 `README.md` / `README.en.md` 同构；从对应语言 README 进入零跳转，两文件顶部互挂切换链接 |

---

## 二、GitHub Releases 写法规范

### 1. 标题格式

统一使用 `<产品显示名> vX.Y.Z`：

- v2.2.0 起统一为 `Codex Pair vX.Y.Z`（例如 `Codex Pair v2.6.0`）
- 历史版本保留发布当时的正式产品名（`Codex App Bridge v1.0.0` / `v2.0.0`、`Antigravity Codex Bridge v2.1.0` / `v2.1.2`）

### 2. 正文结构与模板

每个 Release 正文必须包含顶部语言导航、完整的 `## 简体中文`、水平分割线 `---` 与对称完整的 `## English`。禁止只写单语、禁止中文缩略成简短摘要或遗漏升级步骤、禁止中英混排标题。

按该版本实际变更选用对应小节（无内容的小节直接省略，不留空节）：

| 简体中文小节 | English 小节 | 用途 |
|---|---|---|
| `### 新增` | `### Added` | 新功能、新工具参数、新配置项 |
| `### 改进` | `### Improved` | 现有能力增强、体验或性能优化 |
| `### 变更` | `### Changed` | 行为调整、结构重构、命名或文档改版 |
| `### 修复` | `### Fixed` | 缺陷修复与边界加固 |
| `### 兼容性说明` | `### Compatibility` | 破坏性变更、协议调整或调用方适配要求 |
| `### 升级指引` | `### Upgrading` | 升级、迁移或安装说明 |
| `### 发行包与验证` | `### Release Asset` | 发行 ZIP 名称、文件数及实际执行过的验证项 |

可直接复制以下模板填写：

```markdown
[简体中文](#简体中文) · [English](#english)

## 简体中文

### 新增

- **能力名称（相关参数或键名）**：用平实语言说明解决什么问题、包含哪些关键行为与边界。

### 改进

- **改进项**：说明改进前后的具体变化。

### 变更

- **变更项**：说明调整内容与影响范围。

### 修复

- **修复项**：说明具体问题与修复后的表现。

### 兼容性说明

- 如有接口或行为不兼容变化，写明影响对象与适配做法。

### 升级指引

- 如有迁移步骤，按序号写出可执行操作。

### 发行包与验证

- `codex-pair-X.Y.Z.zip`（N 个运行时文件，已通过 `node scripts/pack-release.mjs --check`、`agy plugin validate --strict` 与 `node --test` 验证）

---

## English

### Added

- **Feature name (`key_or_param`)**: Concise, factual description of what it does, key behavior, and boundaries.

### Improved

- **Improvement**: What changed and the concrete effect.

### Changed

- **Change**: What changed and who or what is affected.

### Fixed

- **Fix**: What was broken and how it now behaves.

### Compatibility

- Document any breaking changes or caller adjustments required.

### Upgrading

- Provide numbered, actionable migration steps when applicable.

### Release Asset

- `codex-pair-X.Y.Z.zip` (N runtime files, verified with `node scripts/pack-release.mjs --check`, `agy plugin validate --strict`, and `node --test`)
```

### 3. 内容与提交要求

- **忠于实测与历史事实**：只写该版本真实包含的改动与实际跑过的验证，不提前预告未落地内容，也不把后期功能回填到历史版本。
- **克制措辞**：用平实直接的陈述说明事实与边界，不写入内部开发过程、版本讨论经过或夸张修饰词。
- **强制通过 `--notes-file` 提交**：发布或修改 GitHub Release 时，先将正文写成 UTF-8 Markdown 文件，再执行 `gh release create ... --notes-file <file>` 或 `gh release edit ... --notes-file <file>`。禁止在 shell 双引号参数中直接拼接正文，避免 `$schema` 等带 `$` 的符号或反引号被终端误展开。

---

## 三、仓库 `CHANGELOG.md` 与 `CHANGELOG.en.md` 规范

1. **同步更新**：每次发版同步在 [`CHANGELOG.md`](../CHANGELOG.md)（简体中文）与 [`CHANGELOG.en.md`](../CHANGELOG.en.md)（English）顶部插入对应版本段落，内容与 GitHub Release 保持一致。
2. **版本标题**：统一采用 `## [X.Y.Z] - YYYY-MM-DD`（日期以发版当天为准）。
3. **分类标题**：与上表中文/英文小节名一致（旧版本定向升级小节可写 `### 从 <旧版本> 升级` / `### Upgrading from <old-version>`）。
4. **打包清单**：两份更新记录均随插件发行，改动文件名或路径时同步检查 [`scripts/pack-release.mjs`](../scripts/pack-release.mjs) 与 [`tests/install.test.mjs`](../tests/install.test.mjs)。

---

## 四、发版前核对清单

1. 核对 `plugin.json`、`assets/console.html`、`scripts/codex-app-mcp.mjs`、`scripts/antigravity-mcp.mjs`、`README.md`、`README.en.md` 中的版本号一致。
2. 同步更新 `CHANGELOG.md` 与 `CHANGELOG.en.md`。
3. 运行全量校验：
   ```sh
   node --test
   node scripts/pack-release.mjs --check
   agy plugin validate --strict
   ```
4. 编写符合本文档模板的 UTF-8 Release Notes 文件，打 tag 并通过 `gh release create vX.Y.Z dist/codex-pair-X.Y.Z.zip --title "Codex Pair vX.Y.Z" --notes-file <file>` 发布。
5. 发布后执行 `gh release view vX.Y.Z` 抽查标题、锚点、符号（如 `$schema`）与附件是否完整。
