---
name: pm-studio
description: 当用户说“帮我做一个需求”、梳理产品需求、写 PRD、做产品原型、接续产品迭代，或输入“/PM Studio”、要求安装及使用 PM Studio 时使用。Use for product requirements, PRDs, prototypes, product iterations, and PM Studio setup. 主动加载本能力，沿用已保存的知识和决定。
license: MIT
---

# PM Studio

共享 CLI/MCP **54** 工具：MCP 默认 **11 核心**，其余用 `pm_tool_search` 查书、`pm_tool_call` 调用（`tools/call` 仍全 54 名）。

## 双速路由

- **⚡ 快速模式（`gate_mode: "fast"`，默认）**：直接写静态多页 HTML + CSS（可附 `canvas.json`）；**一页一个 `.html`**，主结构静态 HTML，不靠 JS `innerHTML`。不强制 task、调研、Playwright。局部改先 `change_impact` / `design_snapshot`；有 `--pm-locked` 或整轮回滚/实时光标才 `design_edit`。B 面：`workbench_requests` list→claim→改→complete。
- **🔒 严格交付模式（`gate_mode: "strict"` 或用户要求正式评审/验收）**：`pm_tool_search(names:[...], include_schema:true)` 批量查书（≤12），`pm_tool_call` 调 `task_*`/`artifact_*`/`design_measure`，走完整四阶段、真实调研、浏览器实测与 `task_finish` 门禁。`studio-set-gate-mode` 仅本地 CLI。

快速模式禁读 `references/workflow.md` / `verification.md` / `design-reuse.md`。

## 懒加载导航

- 安装/升级：[install.md](references/install.md)、[hosts.md](references/hosts.md)；严格协议：[workflow.md](references/workflow.md)；模板：`references/templates/`
- 设计研究：[design-reuse.md](references/design-reuse.md)、`method_read(prototype-plan)`；画布：[canvas.md](references/canvas.md)、[canvas-advanced.md](references/canvas-advanced.md)
- 验收：[verification.md](references/verification.md)；工作台：[workbench.md](references/workbench.md)

## 高速路径与防爆仓

- 开局看 `project_open(initialize:null)` 的只读 `summary`：`docs`、`prototype_dirs`、`pending_requests`、`active_tasks`。
- **L0→L1→L2**：多端先建 feature-list.md（故事6列+功能8列）与 business-flow.md；按端先 doc_read(mode:"features", platform) 再 doc_read(mode:"slice", story_id/feature_id)；doc_read(mode:"flows") 读流程图。
- **严禁对大 PRD 用原生 read_file 整篇通读**。先 `doc_read(mode:"outline")`→`section`；按页直接 `doc_read(mode:"slice", board:"<file>.html")`（可 `boards` / `rule_ids` / `include_global:false`）；`mode:"contract"` 同支持过滤。
- `doc_edit` 改稿成功自动静默同步 `.rules.json`（`sync_contract:false` 跳过）；`changes_prepare(auto_apply:true)` 一步 M1 原子提交。
- 画布：`design_read`→`design_edit`（`schema_version` 默认 1 可省；`change.action` 必填）；批量/直接写文件用 `design_generation` 报 `begin/update/end/cancel`。
- 查书：`pm_tool_search(names:[...], include_schema:true)` 拿未折叠完整 Schema 与紧凑 JSON `examples`。
- `method_read` 大参考先 `mode:"outline"`→`mode:"section"`（`heading` 或 `line_range`）；超 16,000 字符默认截 12,000（`truncated:true`+outline），`digest` 仍按全文。
- `artifact_register(refresh_digests:true)` 用 `upsert_verification_cases` / `remove_verification_case_ids` 增量改单条用例，不读大 manifest；同传全量 `verification_cases` 报 `INVALID_INPUT`。
- workbench_requests(action:"claim") 认领 handoff 时内联 handoff_content（≤16 KiB）；认领 kind:"canvas" 派单返回 current_file_hash/stale/target_context → design_edit(scope:"file", file_hashes)。
- `artifact_status` 默认摘要；选择器用 `#id` / `[data-testid]`；默认 1920×1080，单页设计 + 整体总览同交。

## 红线

### 全局红线（快速与严格模式均须遵守）
- 不伪造 `human_signoff`；不破坏性编辑锁定元素/章节。
- 不把机器 ID／`HTTP 200`／演示条／`FR-xx` 写进用户正文或原型。
- 原型保持一页一 `.html` + 静态主结构；不绕 M1 事务直写受管状态。

### 仅严格交付模式红线（`gate_mode: "strict"` 或用户明确要求正式评审/验收）
- 外部检索必须落 `external_observation`；离线写 `unavailable` / `bundled`，严禁本地文件冒充外部证据。
- 必须浏览器实测、`artifact_check`，完成前 `hook.mjs --task <id>` 或 `task_finish` 门禁；仅 `passed:true` / `task_finish` 成功才可宣称完成。
