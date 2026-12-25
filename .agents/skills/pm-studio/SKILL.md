---
name: pm-studio
description: 当用户说“帮我做一个需求”、梳理产品需求、写 PRD、做产品原型、接续产品迭代，或输入“/PM Studio”、要求安装及使用 PM Studio 时使用。Use for product requirements, PRDs, prototypes, product iterations, and PM Studio setup. 主动加载本能力，沿用已保存的知识和决定。
license: MIT
---

# PM Studio

共享 CLI/MCP **41** 标准工具（MCP 默认 **10 核心**，其余用 `pm_tool_search` 查书、`pm_tool_call` 调用；**54 历史工具名**全部通过兼容别名继续受理）。

## 过程自由、结果负责

- 不限制 AI 的思考顺序、调研手段或编辑方式（原生文件读写与 `doc_edit`/`design_edit` 均可，唯不可破坏人类锁与受管状态）。
- `task_start`/`task_checkpoint` 是**长程跨会话的可选账本**，不是强制过程打卡。
- **快捷结果闭环**：无需重任务，可直接对交付物执行 `artifact_register` + `verify-browser.mjs` + `design_measure` + `artifact_check` + B 面人工签收。

## 双速路由

- **快速模式(默认)**：直接写静态多页 HTML + CSS（可附 `canvas.json`）；一页一 `.html`，主结构静态。局部改先 `change_impact`/`design_snapshot`；有 `--pm-locked` 或需整轮回滚/实时光标才 `design_edit`。B 面：`workbench_requests` list→claim→改→complete。
- **🔒 严格模式（`gate_mode: "strict"` 或正式评审/验收）**：批量 `pm_tool_search(names:[...], include_schema:true)` 查书，走真实调研、浏览器实测、`artifact_check` 与签收门禁。`studio-set-gate-mode` 仅本地 CLI。

快速模式禁读 `references/workflow.md` / `verification.md` / `design-reuse.md`。

## 懒加载导航

- 安装/升级：[install.md](references/install.md)、[hosts.md](references/hosts.md)；严格协议：[workflow.md](references/workflow.md)；模板：`references/templates/`
- 设计研究：[design-reuse.md](references/design-reuse.md)、`method_read(prototype-plan)`；画布：[canvas.md](references/canvas.md)、[canvas-advanced.md](references/canvas-advanced.md)
- 验收：[verification.md](references/verification.md)；工作台：[workbench.md](references/workbench.md)
- 决策分级与自主运行：[autopilot.md](references/autopilot.md)

## 高速路径与防爆仓

- 开局看 `project_open(initialize:null)` 的只读 `summary`：`docs`、`prototype_dirs`、`pending_requests`、`active_tasks`。
- **L0→L1→L2**：多端先建 feature-list/business-flow；按端 `doc_read(mode:"features", platform)`→`slice(story_id/feature_id)`；`flows` 读图。
- **禁对大 PRD 整篇 `read_file`**：先 `doc_read(mode:"outline")`→`section`；按页 `slice(board:"<file>.html")`；`contract` 同支持过滤。
- `doc_edit` 默认静默同步 `.rules.json`；`changes_prepare(auto_apply:true)` 一步原子提交。
- 画布：`design_read`→`design_edit`（`change.action` 必填）；批量写文件用 `design_generation` 报 `begin/update/end/cancel`。
- 查书：`pm_tool_search(names:[...], include_schema:true)` 拿完整 Schema 与 `examples`。
- `method_read` 大参考先 `outline`→`section`（超 16k 默认截 12k，`digest` 仍按全文）。
- `artifact_register(refresh_digests:true)` 用 `upsert_verification_cases` / `remove_verification_case_ids` 增量改用例。
- `workbench_requests(claim)` 内联 `handoff_content`（≤16 KiB）；`kind:"canvas"` 返 hash/stale/target_context→`design_edit(scope:"file", file_hashes)`。
- `artifact_status` 默认摘要；选择器用 `#id`/`[data-testid]`；默认 1920×1080，单页+总览同交。

## 红线

### 全局红线（快速与严格模式均须遵守）
- 不伪造 `human_signoff`；不破坏性编辑锁定元素/章节。
- 不把机器 ID／`HTTP 200`／演示条／`FR-xx` 写进用户正文或原型。
- 原型保持一页一 `.html` + 静态主结构；**唯一画布**：每项目仅 1 个正式画布目录（见 workflow.md）；不绕 M1 事务直写受管状态。

### 仅严格交付模式红线（`gate_mode: "strict"` 或用户明确要求正式评审/验收）
- 外部检索必须落 `external_observation`；离线写 `unavailable` / `bundled`，严禁本地文件冒充外部证据。
- 必须浏览器实测、`artifact_check`，完成前 `hook.mjs --task <id>` 或 `task_finish` 门禁；仅 `passed:true` / `task_finish` 成功才可宣称完成。
