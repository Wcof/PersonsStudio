# PM Studio 维护进度

## 当前状态

当前源码与本机调试构建为 5.0.0（v5.1 工作包进行中：WP1 决策分级、单一实用默认模式与 WP0-A 已完成）：MCP 默认直出 **10 核心工具**（紧凑 JSON **7,471 B** ≤ 7,500 B），标准 Catalog **41 工具** + **18 隐藏兼容别名**（全部 54 个历史工具名 100% 受理），0 悬空 `$ref`、0 枚举损坏；`pm_tool_search` 升级为完整描述 + 中文同义词分词排序（15/15 Top-1 命中）；`SKILL.md` 3,991 B + `workflow.md` 10,647 B = **14,638 B**（≤ 15,000 B），确立“过程自由、结果强校验”；巨型模块 `src/api` / `src/doc` / `src/workbench` 拆目录并下沉带 PID 锁的 `review_cart.rs`；Studio 前后端硬隔离（浏览器资产 0 处 `node:*` 导入）并拆分 `prd_view` / `verify_view` / `studio.css`；新增常驻 `studio-worker` IPC（`studio-project-summary` **4.9×**、`studio-review-cart read` **19.4×**）；上线 `scripts/check_architecture_guard.mjs` 架构守卫。详见 [v5.0 实施方案](docs/pm-studio-v5-0-decoupling-and-autonomy-plan.md)。

用 `./target/debug/pm-studio studio` 打开工作台，从「项目」进入已安装的项目。人的待办、Agent 任务和派单分别记录进度。工作台通过插件提供概览、调研、清单、流程、文档、原型和验收入口，执行记录在「引擎 / 调试」。详见 [工作台与插件协议](.agents/skills/pm-studio/references/workbench.md)。

原 2.6.0 项目浏览、任务、文档、原型与自研画布能力保留；项目格式与旧任务约定不变。按 [8 项用户目标](docs/implementation.md#2026-12-13-目标复核) 继续验收。[会议室预约](examples/room-booking/README.md) 已复核 PRD、可运行原型和自研画布的四个状态。原型统一由自研内置画布承载，外部 Penpot 通道及手册已移除；AtomCode 保留安装适配与本地会话发现，不再列入验收范围。原 Demo 和 plan 的 2.3.2 安装保持原状。本轮 [跨模型研究](docs/pm-studio-harness-research.md) 发现简化材料不能保证规则应用正确，已补上失败断言定位及样例验收漏项。真实多模型交付仍待验证。

[2.0 完整设计 D2](docs/pm-studio-v2-design.md) 是已确认的历史设计基线，对应开发起点 `4e87e95cf15355561a84b108ea9ebae860437ee7`。产品与仓库沿用 PM Studio 和 PMStudio 名称。

Rust 本地核心已经提供八个模块（新增 `workbench`，见 [3.0 工作台设计](docs/pm-studio-v3-design.md)）、CLI 与 stdio MCP 共享的 54 个工具、52 项方法和 113 份参考（含设计研究、规范、许可与自研画布）；前置 Skill 另含工作台协议参考。支持持久任务、内部知识检索、内求与外求的来源和综合契约、决定替代、产物验证、增量影响、个人经验及 V1 文本导入；3.0 新增工作台首页、插件宿主与双向宿主适配。用户从现有 Agent 宿主进入，方法按需读取。当前仍处于实施验收阶段，P2 至 P4 的真实模型、完整迁移和质量协议验收存在待完成项。

通用前置 Skill 位于 `.agents/skills/pm-studio/`，通过 `npx skills add Wcof/PMStudio --skill pm-studio` 分发，随包携带安装、宿主和任务协议。宿主按工具能力选择 CLI 或 MCP，模型提供方与宿主分别识别。体验版本 `bb96c1e` 已推送至 GitHub `main`，远端 CI、Skill 安装、远端源码构建及 CLI 接续均已通过。

当前工作区已修复首次接入及重装缺口，覆盖七种宿主配置与双启动入口。WorkBuddy 桌面已在原生 MCP 管理中显示服务与信任按钮；DeepSeek 的默认 profile 已补入 MCP 管理器注册，当前安装包无 Hook 桥接插件，使用显式 CLI 检查。`plan` 已在此前版本重装并通过只读核验；本轮尚未提交或推送，GitHub 安装入口仍为此前版本。宿主真实模型调用、自然语言触发和 Hook 事件继续单独验收。

`plan` 最近安装的 2.3.2 已修复共享规则契约、纯布尔证据放行、缺执行步骤及无引文审阅漏洞；此前 PRD／Demo 在新核心下均未通过，原案例保留。本地 MCP／CLI、Hook 和交付门禁探针已修复旧任务缺文件中断 Hook 起点、Buddy 拒绝输出未触发阻断的问题；当前源码继续增强运行关联。继承研究、离线设计、按需求确定页数及默认桌面 1920×1080。详见 [生成质量修复记录](docs/pm-studio-generation-quality.md) 与 [运行观测说明](docs/pm-studio-runtime-observation.md)。

原型通过 `design_generation` 接收 MCP 明确报告的绘制活动：仅在实际绘制时显示目标高亮与轻粒子，随文件落盘增量刷新，保留镜头与未变化画板的运行状态。宿主模型是否按协议自动续报仍需真实会话验收。

原型统一使用 [PM Studio 内置画布](.agents/skills/pm-studio/references/canvas.md)。从仓库运行 `./target/debug/pm-studio canvas examples/room-booking`，安装后使用项目内程序和实际原型目录。单页、总览、演示与试用使用同一套 HTML、CSS 与脚本。工作台与预览仅监听本机，未引入外部设计插件。M2 接续提供独立原型目录，M7 的 `design_snapshot` 返回画板、流程、原稿指纹与反馈。M4 复核独立目录内支持的资源，旧共享 `artifacts/` 根目录沿用显式文件与同层清单。

[使用与构建](README.md) · [安装和宿主配置](INSTALL.md) · [实施清单与 A01 至 A15 证据](docs/implementation.md) · [A 面与 B 面架构](docs/pm-studio-architecture.html#architecture) · [2.0 迁移方案](docs/pm-studio-upgrade-plan.html)

## 进行中与阻塞

- 3.0 工作台已完成核心、首页、插件协议、示例、AI 接入与 DSH 适配 bundle；插件市场/远程插件、进程插件强隔离、首页卡片自定义布局和 DSH 桌面真实安装后的槽位渲染/工具调用仍待后续验收。
- 2.5.0 接入静态 HTML 与本地资源。旧版安装器未完整留存，隔离升级使用实际 2.4.0 程序与模拟版本 1 工作区。候选核验后多文件配置写入中断的恢复仍待验证。任意动态组件反向编辑、外部设计包互导、开发服务器接入和全插件等价性未完成。真实宿主跨模型交付与视觉盲评尚缺。

- 2.3.4 运行关联、2.3.3 视觉证据及此前 Hook／共享规则门禁已完成对应自动化，真实宿主加载新探针与完整续跑仍待验收。内置设计与离线协议保留禁网及分发证据。真实模型从一句话生成到外部研究、原型视觉与业务闭环的完整效果尚未重新验收，H5／小程序／App 目标环境实测也未完成。机器验证不能证明宿主诚实浏览或独立判断审美，旧开放平台任务保持待复核状态。本轮未提交／推送，远端 Skill 安装仍不能获得本地改动。

- 通用入口真实会话仍未全部验收。`plan` 的 Claude Code 等待批准，Codex 原生命令仍未发现项目服务。2026-12-05 WorkBuddy 会话已实际加载 Skill 并执行 60 次 MCP 调用；原生 Hook 因旧任务缺文件而失败。新 Hook 已通过本机发行包解析器验证（blocking=true）和标记为 verification 的手动回放；尚未观察重装后完整宿主续跑，diagnostics 不将安装／回放视为真实使用。ZCode／DeepSeek 界面与其他宿主模型触发、Hook 事件待验收；Carnis 身份待确认。详见 `plan/.pm-studio/ACCEPTANCE.md` 及运行观测说明。
- 跨宿主、跨模型实测受环境阻塞。Codex 探针已启动服务并发现工具，但实际调用返回 `MCP tool call requires approval, but approval policy is never`。Claude Code 返回 `401 Invalid API key`。A08 的两个真实模型独立会话接续尚未通过。探针证据位于 `.tmp/pm-studio-development/`。
- 旧能力完整迁移继续按设计推进。52 项方法及参考已打包，V1 配置发现和字段映射已通过真实材料导入。旧 Python 原型检查、Pencil／Scaffold 全量等价行为和真实模型效果尚未全部完成。179 个场景已用 2.0 方法检索实际调用，尚缺各自端到端交付。旧 `skills/`、`hooks/` 与 `evals/` 保留为迁移基线，当前分发入口为 Rust 程序。
- Codex 桌面仍登记旧目录，需要从 `/Users/ldh/Downloads/project/PMStudio` 重新打开项目。
- 默认编译器为 rustc 1.96.0。2.3.6 另用临时 RUSTUP_HOME、禁用自更新的 1.89.0 环境做最低版本检查，保留日志，已清理本轮隔离编译副本。此前 rustup 自更新记录见实施清单。

## 最近完成

- 2026-12-25 15:20 PM Studio v5.1 WP0-A A 面双目录纳管与全路径逆向底座：`src/adoption.rs`（634 行）拆为 `src/adoption/{mod,scan,source,html,ingest,summary}.rs`；`project_adopt_scan` 扩展 `action`（scan 只读 / bind 独占锁 / ingest_html 独占锁 / check_drift 只读共享锁）、`source_root` 外部只读源目录（拒 `/`、主目录根、符号链接）、`target_dir`、`overwrite`；4 类识别新增 `html_prototype`（页面标题/h1/表单控件/页间链接/内联与本地 CSS Token/外链依赖体检/单文件 SPA 风险）与 `source` Monorepo package.json + `backend_clues`（OpenAPI / Prisma / SQL / 路由模型，≤40 条），保留 axure / pm-docs；同目录自动跳过 data_root / .pm-studio / .agents 防自循环；确定性 `source_digest` + `file_fingerprints`（≤2000）；`ingest_html` 白名单静态资源、200 文件 / 单文件 4 MiB / 总计 64 MiB 上限、暂存目录原子替换、`CANVAS_NOT_EMPTY` 防误覆盖、`canvas.json` 自动生成或保留、`ingested_boards[].source_sha256`；`.pm-studio/adoption.json` 契约 + `project_open(initialize:null).summary.adoption`（阶段智能推断 / source_drifted / next_action）与 `studio.rs` 透出；新增 `scripts/capture-snapshot.mjs`（回环 URL、20s/页、20 页、截图 + tokens + 去脚本静态 DOM + canvas.json，回环外拒绝、缺 Playwright 优雅返回）与 `references/reverse.md`（5,166 B），`setup.mjs` 注册分发并把 `adoption.json` 加入 localState `.gitignore`；`api/schema.rs` 补 action/mode 枚举，`api/examples.rs` 增 bind / ingest_html / check_drift 3 例。0 新增工具、0 新增 studio-* 命令；Core 10 仍 7,471 B，Full 41 26,880 B。A-to-A 实测见 `.tmp/v5-1-verify/wp0/a2a/README.md`。
- 2026-12-25 15:05 PM Studio v5.1 Milestone 1 单一实用模式融合：`SKILL.md` 删除「双速路由 / 仅严格交付模式红线」并合并为「工作方式与底线」（过程自由 + 权责安全、轻量物理真实性、诚实与结构整洁三条底线），`workflow.md` 的 `## 0.` 改为统一工作契约并在开局补存量/逆向路由指针，`mcp.rs` 说明改为单一实用模式并修正「首屏 10 个核心工具」；`hosts.md` 同步 Hook 说明。`hook.mjs` 默认不再读取 `project.json` 的 `gate_mode`（老 strict 项目不再重阻塞），统一 `[PM Studio]` 轻提示与轻量 Stop 检查；显式 `--task` 始终完整核验，仅 `PM_STUDIO_STRICT_HOOK=1` 保留旧式全量基线回归分支。B 面移除顶栏双模式胶囊与 `gate_mode` 请求入口（`app.mjs` / `projects.mjs` / `studio_verify.css`），Rust `ProjectConfig.gate_mode` 与 `studio-set-gate-mode` 保留静默兼容。`SKILL.md + workflow.md` 14,575 B（≤15,000），0 新增工具 / 0 新增命令。
- 2026-12-25 13:20 PM Studio v5.1 WP1 决策分级协议与决策卡数据：新增 `src/memory/decision.rs` 的 `DecisionCard`/`DecisionLevel`/`DecisionCardStatus`/`DecisionOption`/`DecisionImpactScope` 与 `validate_decision_card`（L1 `logged`；L2 `open` + `recommended` + `proceeded_with`；L3 `blocking:true` 且无 `proceeded_with`）与 `record_decide_with_answer`（`decision:"answer"` 与 accept/supersede/reject 兼容），`KnowledgeRecord.decision_card` 可选字段（serde 默认，老记录不写空字段）；`project_open(initialize:null).summary.decisions` 计数与排序（open_l3→open_l2→diverged→answered→L1 logged→superseded）；`api/examples.rs` 的 changes_prepare 新增 L2 决策卡示例；`studio-record-decide` 读可选 `answer`；新增 `src/studio/decision_cards.mjs` 公共视图模型（normalizeDecisionEntry / partitionDecisionEntries / levelBadge / shouldEnqueueCartOnAnswer / impactScopeText）供 overview_view 与 discovery_view 共用，概览 L3 置顶标红「需要你拍板 · 已暂停该分支」、L2「已按推荐推进 · 待你确认」、L1「AI 自决决策日志（N 项）」默认折叠可认可或推翻，按 3A 精准入变更篮；新增 `references/autopilot.md` 并加入 setup.mjs skillFiles、更新 decision-card 模板、SKILL 指针（SKILL+workflow 14997 B，Core 7471 B / Full 26648 B 不变）。0 新增工具、0 新增 studio-* 命令。
- 2026-12-24 13:30 PM Studio v5.0 WP1 B 面性能止血、生命周期闭环与 L1 净度净化：`api::tools/raw_tools` OnceLock 缓存与 `is_known_tool` 静态查表、`project_open_summary` 跳过 >512KiB 文档、`runCoreInput` 30s 超时/32MiB 缓冲守卫；新增 `studio-project-summary`/`studio-doc-diffs`/`studio-docs-meta` 批量 IPC；统一 `activeView` dispose 生命周期，修 flow dialog 泄漏与 features 文档同步，overview 快捷标签打回，`feature_note`/`flow_note` 分组，统一 `handoffPrompt` 与选区气泡，清理 L1 术语并新增离线 `sequenceDiagram`。
- 2026-12-24 12:35 PM Studio v5.0 WP0 P0 硬伤止血：`parseDecisionOptions` 支持 `方案 A（推荐）：` 括号标注并移除 `options[0]` 静默兜底；`prd_template_diagnostics_for` 同 id 清单去重覆盖、大小写统一与按页别名匹配；`business-flow.md` 与 `flows_view.mjs` 收口 `flowchart`/`stateDiagram-v2`；`hook.mjs` fast 模式按 `{status, revision, stage}` 语义快照只查本轮新建/变化 `full_delivery` 任务并在静默轮原子写回；`workbench.mjs` 删除 `mockPanel()` 假数据并调匀 `wb-grid`。新增 8 项回归用例，全部验证通过。
- 2026-12-23 20:00 完成同基线质量整改：静态 Critical / Error / Warning 清零，普通存量债务清零；验收页按 M4 当前状态区分原稿或来源变更与验收证据变更，补齐真实登记、原文修改、复验与证据变化的回归。审计报告见本机 `.tmp/quality-fix/final-audit.md`。
- 2026-12-23 13:55 校准 [架构与工作流](docs/pm-studio-architecture.html#architecture)、术语、工作台入口及实施清单，明确文档与画布的写入职责、评审变更篮与选区派单、交付检查与人工签收的依据。随包任务协议与中英文使用说明已同步签收过期条件。仓库和随包安装说明已补充 4.2.0 最低版本、工具目录探测和画布资源来源。
- 2026-12-23 13:15 工程文件按源码、随包 Skill 与本机状态分开管理，评测输出归入 `.tmp/evals/`。文档正文、可同步规则与编辑历史经 M1 事务提交，清单与流程保存核对打开时的文件摘要。
- 2026-12-16 22:22 MCP 绘制实时反馈已接通：新增共享 CLI／MCP 的 `design_generation`（begin／update／end／cancel），仅由宿主明确报告的绘制活动触发目标元素描边、柔光、轻粒子与画板标签；按文件摘要增量刷新并保留镜头、选中画板和未变化 iframe 状态，共享资源变化刷新全部画板。用户操作隐藏当前批次，并行运行独立清除，活动 60 秒无更新过期，支持减少动态效果。普通文件修改只刷新内容。协议、前置 Skill、安装探针及中英文使用说明已同步，工具共 40 个；原有文件变化推断生成态方案已替换。
- 2026-12-16 17:55 画布源码从隐藏的 `.agents/skills/pm-studio/canvas/` 迁到工程源码目录 `src/canvas/`：`build.rs` 从 `src/canvas` 编入 `studio.json`，`src/design.rs` 直接读取内嵌画布资源（仓库内未安装 Skill 也可 `pm-studio canvas`），安装器 `setup.mjs` 改从程序的 `studio-assets` 落盘到用户项目 `.agents/skills/pm-studio/canvas`；`verify-editability.mjs` 同时兼容源码目录和安装目录。分发仍由程序内嵌资源保障。
- 2026-12-16 17:41 画布新增「新增画板」：左侧画板列表旁的按钮可新建顶层空白 HTML 原稿（名称、宽度、高度，默认 1920×1080），创建后直接进入单页编辑并用「矩形」「文字」工具手动画；新画板自动进入 `canvas.json`、总览、演示、试用、导出与 `design_snapshot`。底层为 `project.save` 新增 `addBoard` 动作：校验名称与尺寸，找 `board-N.html` 无障碍文件名，写 HTML 模板和配置，失败回滚。
- 2026-12-16 17:34 画布在「演示」旁新增「试用」视图：直接以整窗 iframe 打开当前画板的原稿 HTML（同一预览源、同一份 HTML/CSS/脚本，不生成截图或转译），可像真实用户一样点击、输入和跳转链接，不按画板顺序翻页；底部提供「重新开始」和「退出试用」。复用画布画板/状态模型与保留的 iframe 实例，单页、演示与试用切换不丢状态。
- 2026-12-16 17:23 按用户要求将可编辑性工具改为提示型：`verify-editability.mjs` 去掉 passed 判定和失败退出码，只输出统计与 findings 提醒；规范文字改为可选提示、非硬性要求，保留 AI 自由发挥。
- 2026-12-16 17:19 新增随包 `verify-editability.mjs` 可编辑性提示工具：真实浏览器逐画板统计 visible/anchored/text/editableText/unbackedText 与 findings（仅提醒）。
- 2026-12-16 17:10 画布可编辑性前移到生成提示：prototype-plan 方法、任务协议与 canvas 手册以非硬性提示形式补充可编辑性要点，不设生成限制。
- 2026-12-16 17:03 脚本生成元素也可删除：原先 Delete 对无 `data-pm-source` 的元素只给“暂不支持删除”，现按稳定路径选择器写入 `data-pm-overrides` 的 `display:none` 覆盖项并持久化（可撤销），新增 `deleteOverride` 源码函数与 JSON 动作。
- 2026-12-16 16:50 画布未保存修改的退出路径：保存失败后可 Ctrl/Command+Z 撤回未保存修改；切换画板/视图时弹「未保存的修改」确认，确认「不保存，撤回并离开」会先撤回草稿再切换，不再卡住。
- 2026-12-16 16:45 修复画布「无法访问文件，请检查路径、权限和并发修改」误导提示：复现为 61907 服务受 workspace-write 沙箱限制，保存 demo 时创建 `.pm-studio/canvas` 抛 EPERM；以完整权限重启 61907 恢复保存，server 错误映射按 EACCES/EPERM、ENOENT、EEXIST 区分显示具体原因。
- 2026-12-16 16:20 单页编辑新增左侧常驻「图层」悬浮窗：显示当前画板元素层级并可按缩进浏览，点击选中元素、悬停预览定位；顶部「图层」按钮与悬浮窗关闭按钮可收起/展开。
- 2026-12-16 16:10 画布属性面板补充：右侧新增不透明度（0–1）与旋转（deg）字段，写入 style 白名单；数字输入允许小数。
- 2026-12-16 16:05 画布拖动对齐参考线：拖动元素时对同级元素的边缘与中线自动吸附，显示粉色对齐线；不改原稿 HTML，只在预览层生效。
- 2026-12-16 16:00 画布新增元素图层面板与元素复制：单页「图层」按钮在右侧按缩进列出当前画板元素（标签、名称），点击图层选中对应元素、悬停预览；选中元素可「复制元素」或 Ctrl/Command+D 生成偏移 16px 的副本并自动选中，新增 `duplicate` JSON 动作与源码函数。
- 2026-12-16 15:05 画布编辑改为 Figma 式直接操作：工具栏新增「矩形」「文字」绘制工具，拖动或单击直接画出元素并进入输入；选框 8 个控制点、Delete 删除；脚本生成的动态元素通过稳定选择器写入 `data-pm-overrides` 样式块，可拖动、缩放和改样式；保留自动保存与 AI 原生 JSON 动作。
- 2026-12-16 14:42 同一项目只保留一个本地工作台服务：启动前复用已运行实例，更新代码或界面后在同一端口原地重启；清理重复的 54747 服务，仅保留项目原有 61907。
- 2026-12-16 14:35 项目页合并为单行顶栏：品牌、工作台/项目入口、返回与项目名、任务/原型/文档主入口及搜索刷新合并到同一行；窄屏自动收起次级入口并保留返回按钮。工作台支持 `PM_STUDIO_PORT` 固定端口，重启保持同一地址。
- 2026-12-15 19:30 文档详情右侧增加悬浮目录，按 Markdown 标题生成链接并高亮当前项。单页元素编辑改为自动保存：文字、拖动、尺寸与样式改动短暂停顿后直接写入原稿，切换元素先自动保存当前修改；所有静态元素（含 SVG/按钮）均可拖动，重载后按元素路径恢复选择。新增、改字、拖动与样式编辑无需保存按钮。

## 最近验证

- 2026-12-25 15:20 v5.1 WP0-A 验证：Rust 单测新增 4 项（HTML 外链体检/SPA 风险、Monorepo+后端线索、bind→ingest→summary.adoption→check_drift→防误覆盖、同目录自循环跳过）；`cargo fmt --check`、`cargo clippy --locked --all-targets -- -D warnings` 通过；`node scripts/check_architecture_guard.mjs` PASS；真实 A-to-A 跨会话接力（HTML 纳管→零上下文接续→改动漂移、源码 Monorepo 纳管、capture-snapshot Chrome 实拍）证据 `.tmp/v5-1-verify/wp0/a2a/`；Core 7,471 B / Full 26,880 B；`SKILL.md + workflow.md` 14,638 B。
- 2026-12-25 15:05 v5.1 Milestone 1 同基线验证：`cargo fmt --check`、`cargo check --locked`、`cargo clippy --locked --all-targets -- -D warnings` 退出码 0；`cargo test --locked -- --test-threads=1` 168 项通过（lib 5 / doc 21 / setup 32 / studio 100 / workbench 10）；`node scripts/check_architecture_guard.mjs` PASS；Chrome 实测顶栏无双模式胶囊、老项目 `gate_mode:"strict"` 正常打开且 390px 无溢出。证据 `.tmp/v5-1-verify/wp0/m1/`。
- 2026-12-25 13:20 v5.1 WP1 同基线验证：`cargo fmt --check`、`cargo check --locked`、`cargo clippy --locked --all-targets -- -D warnings` 与 `cargo test --locked -- --test-threads=1` 退出码 0，167 项通过；Python V1 `unittest` 35 项通过；`node scripts/check_architecture_guard.mjs` PASS（30 browser assets、16 ratchet ceilings）；`wc -c` SKILL.md 4427 + workflow.md 10570 = 14997 B（≤15000）；`node --test tests/project_studio.mjs tests/project_studio_views.mjs tests/workbench.mjs` 72 项通过（失败 0）；RQG 同基线 18ed6ad `verify --profile quality-guard-profile` ACCEPT，静态 0 / 0 / 0 / 742，semantic 13。
- 2026-12-24 13:30 v5.0 WP1 同基线验证：Rust 格式化、检查、Clippy 与 `cargo test --locked -- --test-threads=1` 退出码 0，161 项通过；Python V1 35 项通过；Node/Chrome 113 项通过；RQG `verify --profile quality-guard-profile` ACCEPT，静态 0 / 0 / 0 / 729；`api::tools()` 缓存热调用约 11.7µs/次，较重建 raw_tools 10.09ms 下降约 860 倍；5 文档打开概览+变更篮/验收/流程子进程 20 → 4 次。
- 2026-12-24 12:35 v5.0 WP0 同基线验证：Rust 格式化、检查、Clippy 与 `cargo test --locked -- --test-threads=1` 退出码 0，158 项通过；Python V1 `unittest` 35 项通过；Node/Chrome 108 项通过（`--test-concurrency=2`，默认并发首轮 2 项既有 canvas/PRD 时序超时，逐项复跑通过）；RQG `verify --profile quality-guard-profile` ACCEPT，静态 0 / 0 / 0 / 725。
- 2026-12-23 20:00 同基线 RQG `verify --profile quality-guard-profile` 通过（ACCEPT，退出码 0），364 个受保护文件完整，静态 Critical / Error / Warning 为 0 / 0 / 0，普通债务增量为 0。Rust 串行 153 项、Node 与 Chrome 105 项通过。
- 2026-12-23 14:31 同基线运行 RQG 审计和 `verify`，364 个受保护文件完整。`verify` 返回 `REJECT`（退出码 1），完整工作区有 9 项严重、38 项错误、55 项警告。50 项语义审查中有 6 项阻断。对照 `setup.mjs` 和旧版本拒绝测试核对两处安装说明。解析 11 份文档，304 个本地链接与 27 个锚点均有效。Skill 入口与任务协议合计 14,999 字节，符合 15,000 字节上限。Chrome 与 CLI 对照签收、修改正文、重新登记三个阶段，复现总签收文案与 M4 当前版本不一致。架构页在 1440×900 和 390×844 下通过 7 个模块、2 种研究策略和 6 个场景的交互检查。日志见本机 `.tmp/engineering-review/architecture-review.log`。
- 2026-12-23 13:15 复用同一工作区回归。Rust 并行测试中快速 Stop 用时 107 ms，超过 100 ms 阈值。原阈值下 `cargo test --locked -- --test-threads=1` 通过 153 项。格式、编译检查、全目标 Clippy、Node 与 Chrome 103 项和 Python 35 项通过。
- 2026-12-16 22:22 绘制反馈：`cargo fmt --check`、`cargo check --locked`、全目标 Clippy（`-D warnings`）、Rust 全量 80 项、Python 35 项、Node／Chrome 31 项通过（画布 16／项目工作台 11／工作台 4）。新增真实 stdio MCP → 浏览器用例覆盖无绘制、连续写入、三种元素定位、用户操作退让、并行结束／取消、共享 CSS、新增画板、单页与演示、减少动态效果、镜头与其他画板草稿保留；另测活动过期、损坏／符号链接状态及无效输入。7 份受影响随包画布资源与源码一致；手册调整后独立复查可移植链接通过。`RQG audit`／`verify` 同基线 `ef4539916f578847200aced4d2ceefb74e4d1e95` 均因既有 `mappingproxy` dataclass 启动错误退出 1，未生成当前 C／E／W 或有效审计结论。截图与日志见 `.tmp/canvas-drawing/`；实际模型宿主自动续报仍待真实会话验收。
- 2026-12-16 18:20 生成态提示后：`tests/canvas.mjs` 15 项通过（新增浏览器用例验证外部写文件后画板出现临时高亮、内容同步、约 2.4 秒自动消失以及用户操作立即清除）；三个画布源码文件 `node --check` 通过。只改画布 JS、手册与进度，未改 Rust；`cargo build --locked` 已重建一次并确认新资源编入 `studio.json`。
- 2026-12-16 17:55 画布源码迁移后：`cargo fmt --check`、`cargo clippy --locked --all-targets -- -D warnings`、`cargo test --locked` 79 项、`tests/canvas.mjs` 14 项、`tests/project_studio.mjs`/`tests/workbench.mjs` 15 项通过；仓库内 `./target/debug/pm-studio canvas examples/room-booking --no-open` 由内嵌资源直接启动成功。
- 2026-12-16 17:41 新增画板后：`tests/canvas.mjs` 14 项通过（新增 addBoard 单元用例与 new board dialog 浏览器用例：填名称/1280×720 创建、进入单页 pick、画板列表 5 块、iframe 1280×720、矩形拖画写入 `data-pm-added`）；`cargo test --locked` 79 项与 `cargo fmt --check` 通过。
- 2026-12-16 17:34 试用视图后：`tests/canvas.mjs` 12 项通过（含 installed studio 用例的 #trial 进入、header 隐藏、Trial 工具条可见、在试用 iframe 内点击「新建预约」、重新开始清掉弹窗、退出回到总览）；`cargo test --locked` 79 项与 `cargo fmt --check` 通过。
- 2026-12-16 17:23 提示型调整后：`tests/canvas.mjs` 12 项通过；editability 用例改为检查 findings（静态空、脚本生成非空）与 notes 非门禁。
- 2026-12-16 17:19 可编辑性工具后：`tests/canvas.mjs` 12 项通过。
- 2026-12-16 17:10 可编辑性生成约束后：方法与协议文档已同步（prototype-plan 方法、task workflow、canvas 手册）。
- 2026-12-16 17:03 动态元素删除后：`tests/canvas.mjs` single-page 用例通过（`#dyn` 按 Delete 写入 `display:none!important` 并隐藏，Undo 后恢复可见）；`deleteOverride` 单测通过。
- 2026-12-16 16:50 未保存修改退出后：`tests/canvas.mjs` single-page 浏览器用例通过（`/save` 400 → 切换弹确认 → 继续编辑 → Ctrl+Z 撤回 → 再次失败 → 「不保存，撤回并离开」后回到总览且原稿未变）。
- 2026-12-16 16:45 权限修复后：61907 上改 demo 字号 `/save` 返回 200、文件写入成功，随后恢复 demo 原文件并清理测试生成的 `.pm-studio/canvas`；`node --check` 通过。
- 2026-12-16 16:20 左侧图层面板后：`cargo build --locked`、`cargo test --locked`（79 项）通过；`tests/canvas.mjs` 11 项、`tests/project_studio.mjs` 11 项、`tests/workbench.mjs` 4 项通过（含默认可见的 `#element-dock`、折叠切换、元素行选中）。
- 2026-12-16 16:10 画布属性补充后：single-page 浏览器用例通过（字号/不透明度/旋转自动保存写回且 `font-size:19px`、`opacity:0.5`、`rotate:15deg` 匹配）。
- 2026-12-16 16:05 画布对齐参考线后：single-page 浏览器用例通过（拖动吸附到同级元素中线并显示 `data-pm-guides` 参考线）。
- 2026-12-16 16:00 画布图层面板与复制后：`cargo fmt --check`、`cargo build --locked`、`cargo test --locked`（79 项）通过；`tests/canvas.mjs` 11 项通过（新增元素图层列表选中与复制元素、duplicate 单元用例），`tests/project_studio.mjs` 11 项、`tests/workbench.mjs` 4 项通过。
- 2026-12-16 15:05 画布 Figma 式操作后：`cargo build --locked`、`cargo test --locked`（79 项）通过；`tests/canvas.mjs` 10 项通过（矩形/文字绘制、8 控制点、动态元素 override、删除），`tests/project_studio.mjs` 11 项、`tests/workbench.mjs` 4 项通过。
- 2026-12-15 19:30 文档目录与自动保存后：`cargo build --locked` 增量通过，`cargo test --locked` 75 项通过；`node --test tests/canvas.mjs` 9 项通过（自动保存、改字后未等待立即切换元素、拖动按钮、新增元素、插入路径重选），`node --test tests/project_studio.mjs` 11 项通过（含文档目录跳转）。
- 2026-12-15 18:55 文档一级入口与新增元素后：`cargo build --locked` 增量检查通过，`cargo test --locked` 75 项通过；`node --test tests/canvas.mjs` 9 项通过（新增 insertElement 及保存后自动选中、改字用例），`node --test tests/project_studio.mjs` 11 项通过。

## 历史版本

按原始日期保留版本记录。实施入口见 [实施清单](docs/implementation.md)、[画布交互方案](docs/pm-studio-ai-native-figma-plan.md) 和 [4.6.1 用量优化方案](docs/pm-studio-v4-6-1-token-efficiency-plan.md)。

<details>
<summary>3.0 至 4.9 的实施与验证记录</summary>

- 2026-12-22 PM Studio 4.9.0 Scrum 用户故事 × 多端功能清单、独立流程视图与画布选区直改（WP0→WP5）：`doc_read(mode:"features")` 按端/模块/优先级/story_id 过滤，`mode:"slice"` 带 `dependency_context` 与 `index_warnings`，`mode:"flows"` 提取 Mermaid；`project_open.summary.features/flows` 紧凑摘要；`pm-documents` contributes.views 增「清单」order 14/「流程」order 17（7 个 2 字 Tab）；`features_view.mjs` / `flows_view.mjs` 双视角/大屏缩放/节点批注直入变更篮；画布选区浮出气泡；canvas claim 附 `current_file_hash`/`stale`/`target_context`；Schema 核心 11 9,138 B / 全量 54 30,807 B；全量门禁与 4 张截图见 `.tmp/v4-9-verify/README.md`。
- 2026-12-22 PM Studio 4.8.1 A 面自解释契约、JSON 化查书与调用链路压缩（WP0→WP5）：`compact_schema()` 修复悬空 `$ref`/枚举损坏，核心 11 紧凑 JSON 8,906 B（≤9,000）与全量 54 30,575 B（≤33,000），核心真实 enum 补齐、`design_edit.schema_version` 默认 1；`pm_tool_search` `names` 批量查书 + 完整 Schema + 10 工具 `examples` 反序列化单测；`design_edit`/`doc_edit`/serde 报错一步纠偏；9 条链路（summary/doc_edit 自动同步/handoff/changes auto_apply/doc slice/method slice/增量验证用例）与 3 个文档预算达标；Rust 145 + Node/Chrome 99 测试通过；demo 原地升级、61907 单实例。验收见 `.tmp/v4-8-1-verify/README.md`。
- 2026-12-21 PM Studio 4.8.0 渐进披露、MCP 工具目录与双速工作流（WP0→WP6）：MCP 默认 `tools/list` 11 核心工具（7,449 B）vs 全量 54（28,512 B），`pm_tool_search` / `pm_tool_call` 与 observability 解包不双记；`ProjectConfig.gate_mode` 默认 `fast`、`studio-set-gate-mode` 经 M1 事务写入、顶栏「快速迭代 / 严格交付」胶囊（1440×900、390×844 无溢出）；`hook.mjs` 四层渐进披露（fast 第 2 轮 0 子进程 <100ms、首轮一行轻指针、strict/--task 完整门禁、L3 Top 3）；`setup.mjs` 双口径探测；`SKILL.md` 4,185 B、`SKILL.md + workflow.md` 14,977 B；Rust 134 + Node/Chrome 99 测试通过；demo 原地升级、61907 单实例。验收见 `.tmp/v4-8-verify/README.md`。
- 2026-12-21 PM Studio 4.7.0 精准影响域与三档变更分流（WP0→WP6）：`change_impact` 第 52 个只读工具；`TaskContract.change_tier` 的 `ui_local` / `scoped_change` / `full_delivery` 分流；`verify-browser --preview --page` 与 `observe` count>1 警告；`artifact_check` 拒收 preview、`artifact_register(refresh_digests:true)`、`doc_edit` 重复标题去重；`task_resume` 5.45s→<0.8s、`hook.mjs` 一次退出 0；全量门禁与 `demo` 原地升级、61907 单实例。验收见 `.tmp/v4-7-verify/README.md`。
- 2026-12-21 PM Studio 4.6.0 极速丝滑 B 面、轻量骨架门禁与存量项目接入（WP0→WP8）：`studio-doc-bundle` 单次聚合读取与 `pluginEnabled` 5 秒轻量缓存；画布 `inPlace` 零闪烁 + `syncOffsets` 偏移回填与中文图层树；PRD 正文内嵌预览卡、可折叠目录、50/50 真双屏；调研 Markdown、业务/UI 分区与 M1 参考图上传；3 PRD + 2 调研骨架与 4 条显式 `template:` 结构门禁；第 51 个只读工具 `project_adopt_scan`；概览冷启动双路径。验收见 `.tmp/v4-6-verify/README.md`。
- 2026-12-19 PM Studio 4.5.0 B 面产品经理工作台与空间治理（WP0→WP7）：`setup.mjs` 的 `--binary` 优先、clean 源码共享版本缓存、共享 `CARGO_TARGET_DIR` 与升级后清理 `runtime/source`；`.evidence/` 截图通道上限 128 与截图路径白名单；recent/discovery 过滤临时夹具；`doc_edit_ui` 保存后静默同步规则契约、`studio-doc-diff`/baseline 侧车、`review-cart.json` 与 `review_cart_pack`；默认概览页、待拍板选择题卡、变更篮抽屉、调研决策卡、层级化点击块编辑 PRD、分屏活原型、共享可缩放 Lightbox 与验收快捷标签打回。50 个共享工具签名零破坏，未在用户项目 git init。见 [4.5 实施方案](docs/pm-studio-v4-5-b-side-workbench-plan.md)。
- 2026-12-19 PM Studio 4.2 人机分层、原型净化与人工验收闭环（WP0→WP7）：4 个业务主 Tab + 右上「引擎 / 调试」入口与统一派单唤醒条；PRD 阅读/AI 契约双视图、完整安全 Markdown、离线 Mermaid、页面联动悬浮卡；调研三栏按来源类型归类与人机权限门禁；design_measure 新警告、35% 留白阈值、视觉自评反作弊；独立 human_signoff 人工签收、逐项通过/打回派单、总签收与交付验收单；verify-browser 证据目录隔离、`--all` summary、自解释 Rust 报错。旧 `.tmp/v4-2-verify` 临时证据已按 v4.5 WP0 空间治理清理。
- 2026-12-18 PM Studio 4.1 质量与单实例（WP0→WP6）：全系统单实例 `pm-studio studio`（`studio-instance.json` 复用 / 异版本同端口原地接管 / 死 PID 回收 / `register_roots` + `#open=<project_key>`）；`Workspace::open_readonly` 共享读锁与 15ms×400ms 有界重试；多页原型防作弊硬门禁 `SINGLE_BOARD_COLLAPSE` / `INVALID_DESIGN_PLAN` / `DUPLICATE_PAGE_SCREENSHOTS` 与 `design_measure.design_warnings[]`；演示/试用全屏沉浸态（外层 `studio-immersive`，无双 title）；人类可读验收三层视图（机器实测 vs AI 自评待人工复核、规则白话矩阵、旧 PRD 回退关联「查看 PRD（待补锚点）」）、五个一级 Tab 收口与任务运行诊断；`setup.mjs` 4.1 无损原地升级 + `setup.lock` 死 PID 回收 + 设计反模式红线与既有原型增量拆页修复协议。完整计划见 `docs/pm-studio-v4-1-quality-and-singleton-plan.md`。
- 2026-12-17 PM Studio 4.0 标准产品经理工作台与开放插槽内核（WP0→WP7）：插件协议 v2（标准 MCP 懒启动/连接池、Skill 渐进披露、contributes 插槽视图、沙箱 iframe + postMessage 白名单）、统一派单总线 `workbench_requests`、pm-prototypes 三态解耦与通用 slots 宿主、单源双读 PRD 引擎 `doc_read`/`doc_edit`/`doc_compile_contract`、0-Token PRD 与三级置信度调研视图、验收矩阵与复盘回流、`weekly-brief` 与 `mcp-reference` 模板。工具 44→50；6 张真实 Chrome 截图与证据见 `.tmp/standard-workbench-verify/verification.md`。
- 2026-12-17 AI 原生画布 v3：按 docs/pm-studio-ai-native-figma-plan.md 的 WP0→WP6 实施——统一工具栏与嵌入态侧栏默认收起；非阻塞并发锁（saveAsync/Atomics.wait、死 PID 回收）、scope:file 与 canvas.json 条目级合并、同页 selector 重放、人/AI 隔离撤销、group_id 轮次检查点与 interrupted 防覆盖、锁定子树护栏、6 类 Token/editRule/syncComponent；design_measure 空间自检、design_requests 指令队列与 pm-tasks 工作台插件贡献；0-Token 快捷元件/光栅上传/蓝线 reorder/防跳位绝对定位/多选对齐/粘贴/图层拖拽；总览原地直编与进阶属性；声明式 data-pm-goto/toggle/tab/toast 与 ZIP 离线解释器。验收：cargo test --locked 全绿、三套 Node/Chrome 全量、4 张真实 Chrome 截图见 .tmp/ai-native-figma-verify/。
- 2026-12-16 统一工作台顶栏与精简首页：`工作台 / 项目` 全局 Tab 在首页、项目列表、项目页持续可见，项目页同时保留任务/原型/文档导航；工作台首页收敛为 4 项核心指标、消息与通知、我的待办、Agent 任务、项目、示例自定义区域，全部指标与插件管理折叠展示。Node 工作台 4 项、项目工作台 11 项通过，Chrome 验证 1440/390 宽度与跨页面 Tab 往返。
- 2026-12-16 3.0.0 工作台升级：默认首页改为工作台；实现 `src/workbench.rs` 核心（个人作用域、插件清单/协议、声明式与进程插件、人的待办/Agent 任务分离、通知展示状态、指标与首页聚合）、11 个 `workbench_*` 工具与 `workbench-data` / `workbench-action` CLI；前端新增工作台首页与插件管理，项目列表下沉为「项目」入口；新增示例插件、AI 接入参考与 DSH Host/Client + MCP 适配 bundle。保留原有 28 个工具、项目格式与项目页面。
- 2026-12-16 3.0.0 工作台：`cargo fmt --check`、`cargo clippy --locked --all-targets -- -D warnings`、`cargo test --locked`（79 项：1 单元／21 安装与 Hook／53 集成／4 工作台）通过；Node 测试 38 项中工作台 4 项、项目工作台 11 项及画布/浏览器回归通过（两项既有自动保存/画布时序用例在并发整组运行时偶发超时，单独复跑通过，按既有测试时序竞争记录）。Chrome 实测工作台默认首页、人的待办新增/完成、消息通知已读/归档、Agent 任务打开、插件安装/禁用/移除、390 与 1440 宽度无横向溢出；DSH Host 工具 schema 用安装版 `assertSupportedJsonSchema` 校验通过，Host 工具/同源路由与 Client 主面板/侧栏槽位用 mock Cordis/ModuleLoader 验证通过。DSH 桌面真实安装与槽位渲染、跨宿主实际工具调用仍待单独验收。

</details>
