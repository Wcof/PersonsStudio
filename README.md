# Persons Studio

**Persons Studio** 是从原 `PMStudio` 拆分出来的 **B 面可视化工作台**（独立仓库：`https://github.com/Wcof/PersonsStudio`），用于产品的阅读、编辑、画布预览、评审变更篮、决策卡点与人工签收。

> **A 面核心（独立仓库）**：Rust 内核 `pm-studio`、MCP/CLI 协议、规则门禁、`methods/`、`.agents/skills/pm-studio/` 与宿主适配已拆分为独立仓库 **[PM Agent](https://github.com/Wcof/pm-agent)**（本地默认路径：`../Agent/PM`）。

## 目录结构

- `bin/persons-studio.mjs`：独立启动入口，自动查找并连接 PM Agent 的 `pm-studio` 二进制（支持 `PM_AGENT_BIN` 环境变量）。
- `src/studio/`：工作台前端界面（概览、调研、清单、流程、文档、原型、验收、评审变更篮、决策卡）与本机 Node 服务层。
- `src/canvas/`：内置原型画布工作台与预览服务。
- `adapters/dsh-workbench/`、`adapters/dsh-workbench-mcp/`：DeepSeek Harness 工作台适配器。
- `examples/workbench-plugins/`：工作台插件示例。
- `tests/project_studio*.mjs`、`tests/workbench.mjs`：工作台 Node 单元测试。
- `scripts/check_architecture_guard.mjs`：浏览器下发资产隔离与体量守卫脚本。

## 启动方式

```bash
# 默认自动查找 ../Agent/PM/target/{release,debug}/pm-studio 或 ~/.pm-studio/runtime/bin/pm-studio
npm start -- [PROJECT ...] --no-open

# 或显式指定 PM Agent 可执行文件路径
PM_AGENT_BIN=/path/to/pm-studio npm start -- [PROJECT ...]
```

## 校验

```bash
npm test
npm run guard
```
