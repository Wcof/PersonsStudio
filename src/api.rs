//! CLI 与 MCP 共用的类型化请求边界和操作去重。

use crate::{
    capabilities::{self, HostCapability},
    contracts::{ChangeSet, FileChange, StudioError, StudioResult, digest, validate_id},
    delivery::{self, CheckReport},
    memory::{self, KnowledgeRecord},
    workflow::{self, Stage, StageResult, TaskContract, TaskStatus},
    workspace::{ProjectConfig, Workspace},
};
use rmcp::{
    model::Tool,
    schemars::{self, JsonSchema},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::OnceLock;

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Empty {}

/// 单次执行的声明关联；不替代任务身份、修订或授权。
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RunTrace {
    pub task_id: String,
    pub run_id: String,
}

/// 统一校验工具参数中的观测信封，未知字段和非法 ID 在业务执行前拒绝。
pub fn trace_context(arguments: &Value) -> StudioResult<Option<RunTrace>> {
    let Some(value) = arguments.get("_trace") else {
        return Ok(None);
    };
    let trace: RunTrace = serde_json::from_value(value.clone())?;
    validate_id(&trace.task_id)?;
    validate_id(&trace.run_id)?;
    Ok(Some(trace))
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct OpenInput {
    pub initialize: Option<ProjectConfig>,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SearchInput {
    pub query: String,
    pub limit: usize,
    pub budget: usize,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct IdInput {
    pub id: String,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct MethodSearch {
    pub query: String,
    pub limit: usize,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct MethodRead {
    pub id: String,
    pub version: Option<String>,
    pub reference: Option<String>,
    /// full | outline | section（默认 full）。
    #[serde(default)]
    pub mode: Option<String>,
    /// mode=section 时按标题模糊/前缀取节。
    #[serde(default)]
    pub heading: Option<String>,
    /// mode=section 时按 [start, end] 的 1-based 行号取节。
    #[serde(default)]
    pub line_range: Option<Vec<u64>>,
    /// 显式截断上限（按 Unicode 字符计）；超大全文默认安全截断至 12,000 字符。
    #[serde(default)]
    pub max_chars: Option<usize>,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Mutation<T> {
    pub operation_id: String,
    pub expected_revision: String,
    pub input: T,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct StartInput {
    pub id: String,
    pub contract: TaskContract,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CheckpointInput {
    pub id: String,
    pub task_revision: u64,
    pub stage: Stage,
    pub result: StageResult,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ReviseInput {
    pub id: String,
    pub task_revision: u64,
    pub contract: TaskContract,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct StatusInput {
    pub id: String,
    pub task_revision: u64,
    pub status: TaskStatus,
    pub reason: String,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct FinishInput {
    pub id: String,
    pub task_revision: u64,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ChangesInput {
    pub operation_id: String,
    pub expected_revision: String,
    pub reason: String,
    pub records: Vec<KnowledgeRecord>,
    pub artifacts: Vec<FileChange>,
    /// true 时直接走 M1 事务原子提交，不残留 prepared 文件；默认 false 保持两步兼容。
    #[serde(default)]
    pub auto_apply: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CheckInput {
    pub id: String,
    pub reports: Vec<CheckReport>,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ArtifactStatusInput {
    pub id: String,
    #[serde(default)]
    pub verbose: bool,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ImpactInput {
    pub changed: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CapabilityInput {
    pub needs: Vec<String>,
    pub available: Vec<HostCapability>,
    #[serde(default)]
    pub setup_plans: Vec<capabilities::SetupPlan>,
}

/// 搜索完整工具目录：按工具名、中文描述或分类关键词匹配。
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ToolSearchInput {
    /// 一次批量查书的工具名（最多 12 个；命中即返回完整 Schema 与 examples）。
    #[serde(default)]
    pub names: Option<Vec<String>>,
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub include_schema: Option<bool>,
    #[serde(default)]
    pub limit: Option<usize>,
}

/// 目录按名调用入口：name 为目标共享工具名，arguments 为原工具参数。
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ToolCallInput {
    pub name: String,
    #[serde(default)]
    pub arguments: Option<Value>,
}

/// MCP tools/list 的暴露档位：默认只直出核心 11 个，full 暴露全部 54 个。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpProfile {
    Core,
    Full,
}

impl McpProfile {
    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "core" => Some(Self::Core),
            "full" => Some(Self::Full),
            _ => None,
        }
    }

    /// 默认 Core；只有显式 PM_STUDIO_MCP_PROFILE=full 才全量暴露。
    pub fn from_env() -> Self {
        std::env::var("PM_STUDIO_MCP_PROFILE")
            .ok()
            .as_deref()
            .and_then(Self::parse)
            .unwrap_or(Self::Core)
    }
}

/// 首屏直出的 11 个高频核心工具（顺序即 tools/list 顺序）。
pub const CORE_TOOL_NAMES: [&str; 11] = [
    "project_open",
    "change_impact",
    "workbench_requests",
    "doc_read",
    "doc_edit",
    "design_snapshot",
    "design_read",
    "design_edit",
    "design_generation",
    "pm_tool_search",
    "pm_tool_call",
];

/// Schema 与分发从同一个请求枚举生成，避免两份接口定义漂移。
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(
    tag = "tool",
    content = "arguments",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum Request {
    /// 只读设计概览（画板、连线、资源、指纹、未处理反馈）。
    DesignSnapshot(crate::design::DesignInput),
    /// 只读查询 HTML 原稿元素树、选择器、样式与主题变量。
    DesignRead(crate::design::DesignReadInput),
    /// 原子编辑画板与元素（支持最多 32 步 batch 事务）。
    DesignEdit(crate::design::DesignEditInput),
    /// 报告多 Agent 绘制状态（begin/update/end/cancel）。
    DesignGeneration(crate::design::GenerationInput),
    /// Playwright 实测原型视口、溢出、几何与版式问题。
    DesignMeasure(crate::design::DesignMeasureInput),
    /// 画布指令队列：list/claim/renew/release/complete/reject/cancel。
    DesignRequests(crate::design::DesignRequestsInput),
    /// 只读核对项目、任务与单次执行的运行诊断探针。
    RuntimeDiagnostics(crate::observability::DiagnosticsInput),
    /// 校验规格条款对应的代码位置与测试报告。
    AlignmentCheck(delivery::alignment::AlignmentInput),
    /// 为个人知识库准备经验沉淀计划。
    ExperiencePrepare(Mutation<memory::experience::ExperienceInput>),
    /// 提交已准备的跨库经验沉淀计划。
    ExperienceApply(IdInput),
    /// 只读发现 V1 配置、产物与字段并生成导入批次。
    ImportDiscover(crate::workspace::migration::discovery::DiscoverInput),
    /// 读取 V1 文本并生成可审阅导入计划。
    ImportPrepare(crate::workspace::migration::ImportInput),
    /// 核对意图与假设，将 Demo 工作区转为持续项目。
    ProjectPromote(Mutation<crate::workspace::migration::PromoteInput>),
    /// 打开本地工作区（首次传 initialize，已有项目传 null）。
    ProjectOpen(OpenInput),
    /// 按目标检索项目与个人知识。
    ContextSearch(SearchInput),
    /// 按稳定 ID 读取完整知识与来源。
    ContextRead(IdInput),
    /// 按目标搜索方法摘要。
    MethodSearch(MethodSearch),
    /// 读取指定方法及固定版本材料。
    MethodRead(MethodRead),
    /// 创建任务并检索内部知识，随后 task_resume。
    TaskStart(Mutation<StartInput>),
    /// 读取任务、过期输入与逐项交付状态。
    TaskResume(IdInput),
    /// 列出持久任务，换会话时按稳定 ID 接续。
    TaskList(Empty),
    /// 保存当前阶段真实结果与综合结构。
    TaskCheckpoint(Mutation<CheckpointInput>),
    /// 修订目标或范围并使旧阶段失效。
    TaskRevise(Mutation<ReviseInput>),
    /// 更新等待、失败、取消或恢复状态。
    TaskStatus(Mutation<StatusInput>),
    /// 所有阶段、验收与产物检查通过后完成任务。
    TaskFinish(Mutation<FinishInput>),
    /// 准备知识与产物变更并返回预览。
    ChangesPrepare(ChangesInput),
    /// 应用已审阅的变更预览（input.id 为准备操作 ID）。
    ChangesApply(Mutation<IdInput>),
    /// 为产物登记来源摘要与必跑检查。
    ArtifactRegister(Mutation<delivery::RegisterInput>),
    /// 校验文件并保存实际执行证据。
    ArtifactCheck(Mutation<CheckInput>),
    /// 查询产物状态与缺失检查（默认摘要，verbose=true 全量）。
    ArtifactStatus(ArtifactStatusInput),
    /// 计算变更影响到的知识与产物。
    Impact(ImpactInput),
    /// 只读分析目标页面、PRD 章节、规则、上下游页与受影响验证用例，并推荐变更分级。
    ChangeImpact(crate::change_impact::ChangeImpactInput),
    /// 检查知识格式、断链、替代与冲突。
    KnowledgeHealth(Empty),
    /// 匹配当前可用工具与缺失能力。
    CapabilityMatch(CapabilityInput),
    /// 读取工作台首页：消息、待办、任务、指标与插件。
    WorkbenchHome(crate::workbench::WorkbenchHomeInput),
    /// 列出内置与已安装工作台插件及工具。
    WorkbenchPlugins(crate::workbench::WorkbenchEmpty),
    /// 安装本地工作台插件目录并校验清单。
    WorkbenchPluginInstall(crate::workbench::WorkbenchPluginInstallInput),
    /// 启用或禁用工作台插件。
    WorkbenchPluginSetEnabled(crate::workbench::WorkbenchPluginToggleInput),
    /// 移除第三方工作台插件（内置插件仅可禁用）。
    WorkbenchPluginRemove(crate::workbench::WorkbenchPluginRemoveInput),
    /// 调用进程插件声明的工具。
    WorkbenchPluginCall(crate::workbench::WorkbenchPluginCallInput),
    /// 懒启动并返回插件工具列表。
    WorkbenchPluginTools(crate::workbench::WorkbenchPluginToolsInput),
    /// 按需读取插件 SKILL.md 或 references 文件。
    WorkbenchPluginSkillRead(crate::workbench::WorkbenchPluginSkillReadInput),
    /// 统一工作台派单队列操作（list/create/claim/complete 等）。
    WorkbenchRequests(crate::workbench::requests::WorkbenchRequestsInput),
    /// 有界切片读取 PRD：outline/section/contract/comments/history。
    DocRead(crate::doc::DocReadInput),
    /// 原子编辑 PRD：章节/规则/表格/批注/撤销/锁护栏。
    DocEdit(Box<crate::doc::DocEditInput>),
    /// 由 Markdown 确定性编译 rule_contract JSON。
    DocCompileContract(crate::doc::DocCompileContractInput),
    /// 创建人的待办（不改变 Agent 任务）。
    WorkbenchTodoCreate(crate::workbench::WorkbenchTodoCreateInput),
    /// 更新或完成人的待办。
    WorkbenchTodoUpdate(crate::workbench::WorkbenchTodoUpdateInput),
    /// 标记通知已读、未读或归档。
    WorkbenchNotificationAction(crate::workbench::WorkbenchNotificationActionInput),
    /// 向本地消息插件添加消息。
    WorkbenchMessageAdd(crate::workbench::WorkbenchMessageAddInput),
    /// 读取工作台插件协议与快速接入说明。
    WorkbenchProtocol(crate::workbench::WorkbenchEmpty),
    /// 只读扫描存量项目结构地图（零写入、不执行脚本）。
    ProjectAdoptScan(crate::adoption::ProjectAdoptScanInput),
    /// 按工具名、中文描述或分类搜索完整工具目录（默认只直出 11 个核心工具，其余按需查书）。
    PmToolSearch(ToolSearchInput),
    /// 按名调用目录中的任意共享工具（arguments 为原工具参数，可自动透传 _trace）。
    PmToolCall(ToolCallInput),
}

const DOC_READ_MODES: &[&str] = &[
    "outline", "section", "slice", "features", "flows", "contract", "comments", "history",
];
const DOC_EDIT_ACTIONS: &[&str] = &[
    "replace_section",
    "insert_section",
    "delete_section",
    "upsert_rule",
    "edit_table_cell",
    "upsert_table_row",
    "delete_table_row",
    "set_lock",
    "comment_add",
    "comment_resolve",
    "comment_delete",
    "batch",
    "undo",
    "redo",
    "undo_group",
    "accept_group",
];
const WORKBENCH_REQUEST_ACTIONS: &[&str] = &[
    "list",
    "create",
    "claim",
    "renew",
    "release",
    "force_release",
    "complete",
    "reject",
    "cancel",
];
const WORKBENCH_REQUEST_KINDS: &[&str] = &["workbench", "project", "doc", "canvas"];
const WORKBENCH_REQUEST_SCOPES: &[&str] = &["project", "personal", "all"];
const WORKBENCH_REQUEST_STATUSES: &[&str] =
    &["pending", "claimed", "done", "rejected", "cancelled"];
const DESIGN_EDIT_SCOPES: &[&str] = &["global", "file"];
const DESIGN_CHANGE_ACTIONS: &[&str] = &[
    "edit",
    "insert",
    "delete",
    "duplicate",
    "override",
    "deleteOverride",
    "color",
    "editToken",
    "editRule",
    "deleteRule",
    "syncComponent",
    "reorder",
    "reparent",
    "group",
    "ungroup",
    "addBoard",
    "updateBoard",
    "deleteBoard",
    "batch",
    "layout",
    "reset",
    "undo",
    "redo",
    "undoGroup",
    "restore",
    "note",
    "resolve",
];
const TOOL_SEARCH_CATEGORIES: &[&str] = &[
    "all",
    "core",
    "delivery",
    "knowledge",
    "design",
    "workbench",
];
const METHOD_READ_MODES: &[&str] = &["full", "outline", "section"];

fn set_property_enum(input: &mut Value, property: &str, values: &[&str]) {
    if let Some(schema) = input
        .get_mut("properties")
        .and_then(|properties| properties.get_mut(property))
        .and_then(Value::as_object_mut)
    {
        schema.insert("type".into(), json!("string"));
        schema.insert("enum".into(), json!(values));
    }
}

/// 针对手写 `String` 字段补上运行时真实接受的枚举，保持 serde 反序列化不变。
fn apply_schema_contracts(name: &str, input: &mut Value) {
    match name {
        "doc_read" => set_property_enum(input, "mode", DOC_READ_MODES),
        "doc_edit" => set_property_enum(input, "action", DOC_EDIT_ACTIONS),
        "workbench_requests" => {
            set_property_enum(input, "action", WORKBENCH_REQUEST_ACTIONS);
            set_property_enum(input, "kind", WORKBENCH_REQUEST_KINDS);
            set_property_enum(input, "scope", WORKBENCH_REQUEST_SCOPES);
            set_property_enum(input, "status", WORKBENCH_REQUEST_STATUSES);
        }
        "design_edit" => {
            set_property_enum(input, "scope", DESIGN_EDIT_SCOPES);
            if let Some(properties) = input.get_mut("properties").and_then(Value::as_object_mut) {
                properties.insert(
                    "change".into(),
                    json!({
                        "type": "object",
                        "description": "change 为对象，必填 change.action；合法值见 enum（action 之外可有该动作自己的字段）",
                        "required": ["action"],
                        "properties": {
                            "action": {"type": "string", "enum": DESIGN_CHANGE_ACTIONS}
                        }
                    }),
                );
                if let Some(version) = properties
                    .get_mut("schema_version")
                    .and_then(Value::as_object_mut)
                {
                    version.insert("default".into(), json!(1));
                }
            }
        }
        "pm_tool_search" => set_property_enum(input, "category", TOOL_SEARCH_CATEGORIES),
        "method_read" => set_property_enum(input, "mode", METHOD_READ_MODES),
        _ => {}
    }
}

static RAW_TOOLS_CACHE: OnceLock<Vec<Tool>> = OnceLock::new();
static TOOLS_CACHE: OnceLock<Vec<Tool>> = OnceLock::new();
static KNOWN_TOOL_NAMES: OnceLock<std::collections::HashSet<String>> = OnceLock::new();

/// 静态工具名查表：首次初始化后零分配，不再为一次判断重建整份 schema。
pub fn is_known_tool(name: &str) -> bool {
    KNOWN_TOOL_NAMES
        .get_or_init(|| {
            tools()
                .map(|tools| {
                    tools
                        .into_iter()
                        .map(|tool| tool.name.to_string())
                        .collect()
                })
                .unwrap_or_default()
        })
        .contains(name)
}

/// 返回与实际反序列化入口一致的 MCP schemas（紧凑展示，合法性不折损）。
pub fn tools() -> StudioResult<Vec<Tool>> {
    if let Some(cached) = TOOLS_CACHE.get() {
        return Ok(cached.clone());
    }
    let built = build_tools()?;
    Ok(TOOLS_CACHE.get_or_init(|| built).clone())
}

fn build_tools() -> StudioResult<Vec<Tool>> {
    raw_tools()?
        .into_iter()
        .map(|tool| {
            let mut input = Value::Object(tool.input_schema.as_ref().clone());
            compact_schema(&mut input);
            restore_compact_schema_hints(tool.name.as_ref(), &mut input);
            let object = input
                .as_object()
                .ok_or_else(|| {
                    StudioError::new("SCHEMA_ERROR", tool.name.as_ref(), "输入 schema 必须为对象")
                })?
                .clone();
            let description = compact_tool_description(tool.name.as_ref())
                .map(str::to_owned)
                .unwrap_or_else(|| tool.description.as_deref().unwrap_or("").to_owned());
            Ok(Tool::new(tool.name.to_string(), description, object))
        })
        .collect()
}

fn compact_tool_description(name: &str) -> Option<&'static str> {
    Some(match name {
        "project_open" => "打开工作区（initialize/null）。",
        "change_impact" => "只读变更影响与分级。",
        "workbench_requests" => "工作台派单队列操作。",
        "doc_read" => "PRD 切片/分节读取。",
        "doc_edit" => "原子编辑 PRD。",
        "design_snapshot" => "只读设计概览。",
        "design_read" => "只读 HTML 原稿元素与样式。",
        "design_edit" => "原子编辑画板与元素。",
        "design_generation" => "报告多 Agent 绘制状态。",
        "pm_tool_search" => "搜索完整工具目录与 Schema。",
        "pm_tool_call" => "按名调用共享工具。",
        _ => return None,
    })
}

/// `pm_tool_search(include_schema:true)` 的查书专用完整 Schema。
/// 保留完整字段与 `$defs`，仅去展示冗余键；绝不把嵌套结构或枚举折叠为空 object。
pub fn tool_full_schema(name: &str) -> StudioResult<Value> {
    let tool = raw_tools()?
        .into_iter()
        .find(|tool| tool.name.as_ref() == name)
        .ok_or_else(|| StudioError::new("UNKNOWN_TOOL", name, "先用 pm_tool_search 查工具名"))?;
    let mut schema = Value::Object(tool.input_schema.as_ref().clone());
    strip_full_schema_noise(&mut schema);
    let definitions = schema
        .get("$defs")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    if !definitions.is_empty()
        && let Some(object) = schema.as_object_mut()
    {
        object.remove("$defs");
    }
    expand_full_schema_refs(&mut schema, &definitions, 0);
    if !definitions.is_empty()
        && let Some(object) = schema.as_object_mut()
    {
        object.insert("$defs".into(), Value::Object(definitions));
    }
    Ok(schema)
}

fn expand_full_schema_refs(
    value: &mut Value,
    definitions: &serde_json::Map<String, Value>,
    depth: usize,
) {
    if depth > 32 {
        return;
    }
    if let Some(reference) = value.get("$ref").and_then(Value::as_str)
        && let Some(definition) = reference
            .strip_prefix("#/$defs/")
            .and_then(|key| definitions.get(key))
    {
        let mut expanded = definition.clone();
        expand_full_schema_refs(&mut expanded, definitions, depth + 1);
        *value = expanded;
        return;
    }
    match value {
        Value::Object(map) => {
            for child in map.values_mut() {
                expand_full_schema_refs(child, definitions, depth + 1);
            }
        }
        Value::Array(items) => {
            for item in items {
                expand_full_schema_refs(item, definitions, depth + 1);
            }
        }
        _ => {}
    }
}

fn raw_tools() -> StudioResult<Vec<Tool>> {
    if let Some(cached) = RAW_TOOLS_CACHE.get() {
        return Ok(cached.clone());
    }
    let built = build_raw_tools()?;
    Ok(RAW_TOOLS_CACHE.get_or_init(|| built).clone())
}

fn build_raw_tools() -> StudioResult<Vec<Tool>> {
    let schema = serde_json::to_value(schemars::schema_for!(Request))?;
    let variants = schema["oneOf"]
        .as_array()
        .ok_or_else(|| StudioError::new("SCHEMA_ERROR", "缺少请求分支", "检查 schema 生成器"))?;
    let mut tools = Vec::new();
    for variant in variants {
        let name = variant["properties"]["tool"]["const"]
            .as_str()
            .ok_or_else(|| StudioError::new("SCHEMA_ERROR", "缺少工具名", "检查 schema 生成器"))?;
        let mut input = variant["properties"]["arguments"].clone();
        if let Some(reference) = input["$ref"].as_str() {
            let key = reference.strip_prefix("#/$defs/").ok_or_else(|| {
                StudioError::new("SCHEMA_ERROR", reference, "仅支持本地 schema 引用")
            })?;
            input = schema["$defs"][key].clone();
        }
        input["properties"]["_trace"] = json!({
            "type": "object",
            "properties": {
                "task_id": { "type": "string" },
                "run_id": { "type": "string" }
            }
        });
        let mut definitions = serde_json::Map::new();
        let mut pending = schema_references(&input);
        while let Some(key) = pending.pop() {
            if definitions.contains_key(&key) {
                continue;
            }
            let definition = schema["$defs"]
                .get(&key)
                .ok_or_else(|| StudioError::new("SCHEMA_ERROR", &key, "修复缺失的 schema 引用"))?
                .clone();
            pending.extend(schema_references(&definition));
            definitions.insert(key, definition);
        }
        if !definitions.is_empty() {
            input["$defs"] = Value::Object(definitions);
        }
        apply_schema_contracts(name, &mut input);
        let object = input
            .as_object()
            .ok_or_else(|| StudioError::new("SCHEMA_ERROR", name, "输入 schema 必须为对象"))?
            .clone();
        tools.push(Tool::new(
            name.to_owned(),
            variant["description"].as_str().unwrap_or(name).to_owned(),
            object,
        ));
    }
    Ok(tools)
}

fn strip_full_schema_noise(value: &mut Value) {
    match value {
        Value::Object(map) => {
            map.remove("$schema");
            map.remove("title");
            map.remove("additionalProperties");
            for child in map.values_mut() {
                strip_full_schema_noise(child);
            }
        }
        Value::Array(items) => {
            for item in items {
                strip_full_schema_noise(item);
            }
        }
        _ => {}
    }
}

/// 按 MCP 档位返回 tools/list：Core 只直出 11 个核心工具，Full 暴露全部 54 个。
/// tools/call 不受档位限制，仍原生受理全部 54 个工具名。
pub fn mcp_tools(profile: McpProfile) -> StudioResult<Vec<Tool>> {
    let all = tools()?;
    match profile {
        McpProfile::Full => Ok(all),
        McpProfile::Core => CORE_TOOL_NAMES
            .iter()
            .map(|name| {
                all.iter()
                    .find(|tool| tool.name.as_ref() == *name)
                    .cloned()
                    .ok_or_else(|| {
                        StudioError::new("SCHEMA_ERROR", *name, "核心工具缺少 schema 定义")
                    })
            })
            .collect(),
    }
}

/// 静态分类表：供 pm_tool_search 检索与 Core/Catalog 划分测试。
pub fn tool_category(name: &str) -> &'static str {
    if CORE_TOOL_NAMES.contains(&name) {
        return "core";
    }
    match name {
        "task_start" | "task_resume" | "task_list" | "task_checkpoint" | "task_revise"
        | "task_status" | "task_finish" | "artifact_register" | "artifact_check"
        | "artifact_status" | "alignment_check" => "delivery",
        "context_search" | "context_read" | "method_search" | "method_read" | "changes_prepare"
        | "changes_apply" | "impact" | "knowledge_health" | "capability_match"
        | "experience_prepare" | "experience_apply" | "import_discover" | "import_prepare"
        | "project_promote" | "project_adopt_scan" => "knowledge",
        "design_measure" | "design_requests" | "doc_compile_contract" => "design",
        "runtime_diagnostics"
        | "workbench_home"
        | "workbench_plugins"
        | "workbench_plugin_install"
        | "workbench_plugin_set_enabled"
        | "workbench_plugin_remove"
        | "workbench_plugin_call"
        | "workbench_plugin_tools"
        | "workbench_plugin_skill_read"
        | "workbench_todo_create"
        | "workbench_todo_update"
        | "workbench_notification_action"
        | "workbench_message_add"
        | "workbench_protocol" => "workbench",
        _ => "unknown",
    }
}

pub fn tool_tier(name: &str) -> &'static str {
    if CORE_TOOL_NAMES.contains(&name) {
        "core"
    } else {
        "catalog"
    }
}

/// 高频/复杂工具的最小合法 JSON 参数样例；由集成测试逐条经 Request 反序列化锁死。
pub fn tool_examples(name: &str) -> Vec<Value> {
    match name {
        "doc_read" => vec![
            json!({"path": "pm/artifacts/feature-list.md", "mode": "features", "platform": "H5"}),
            json!({"path": "pm/artifacts/prd.md", "mode": "slice", "story_id": "US01"}),
            json!({"path": "pm/artifacts/prd.md", "mode": "slice", "feature_id": "F01", "platform": "H5"}),
            json!({"path": "pm/artifacts/business-flow.md", "mode": "flows"}),
        ],
        "design_edit" => vec![json!({
            "directory": "pm/artifacts/proto",
            "scope": "file",
            "file_hashes": {"index.html": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"},
            "change": {"action": "edit", "selector": "#headline", "property": "text", "value": "新的标题"}
        })],
        "doc_edit" => vec![json!({
            "path": "pm/artifacts/prd.md",
            "action": "replace_section",
            "anchor": "sec-overview",
            "content": "## 概述\n\n新的正文。",
            "sync_contract": true
        })],
        "design_generation" => vec![json!({
            "directory": "pm/artifacts/proto",
            "run_id": "draw-1",
            "phase": "begin",
            "files": ["index.html"],
            "label": "开始绘制",
            "action": "create"
        })],
        "workbench_requests" => vec![
            json!({"action": "list", "scope": "project"}),
            json!({"action": "claim", "id": "req-20261222-12345678", "actor": "agent-a", "run_id": "run-1"}),
        ],
        "change_impact" => vec![json!({
            "target_pages": ["create"],
            "change_kind": "interaction"
        })],
        "task_start" => vec![json!({
            "operation_id": "start-task-1",
            "expected_revision": "<project_revision>",
            "input": {
                "id": "task-1",
                "contract": {
                    "goal": "完善结算规则",
                    "interaction": "discuss",
                    "scope": "project",
                    "strategy": "model_first",
                    "artifacts": [],
                    "acceptance": ["明确结算边界"],
                    "authorization_basis": "用户请求"
                }
            }
        })],
        "task_checkpoint" => vec![json!({
            "operation_id": "checkpoint-1",
            "expected_revision": "<project_revision>",
            "input": {
                "id": "task-1",
                "task_revision": 3,
                "stage": "delivery",
                "result": {"summary": "已完成交付", "source_refs": ["model"], "evidence": [], "unresolved": []}
            }
        })],
        "artifact_register" => vec![
            json!({
                "operation_id": "register-1",
                "expected_revision": "<project_revision>",
                "input": {
                    "id": "spec",
                    "kind": "document",
                    "path": "pm/artifacts/spec.md",
                    "inputs": ["user"],
                    "checks": ["business_review"],
                    "input_digests": {"user": "<sha256>"}
                }
            }),
            json!({
                "operation_id": "refresh-1",
                "expected_revision": "<project_revision>",
                "input": {
                    "id": "spec",
                    "refresh_digests": true,
                    "upsert_verification_cases": [{"id": "case-1", "check": "business_review", "procedure": "审核文档正文", "expected": {"value": true}, "covers": ["acceptance:明确结算边界"]}],
                    "remove_verification_case_ids": ["case-old"]
                }
            }),
        ],
        "artifact_check" => vec![json!({
            "operation_id": "check-1",
            "expected_revision": "<project_revision>",
            "input": {
                "id": "spec",
                "reports": [{
                    "target_digest": "<artifact_digest>",
                    "executor": "pm-studio-browser",
                    "check": "business_review",
                    "status": "passed",
                    "evidence": ["pm/artifacts/.evidence/spec/business_review.json"],
                    "limitations": []
                }]
            }
        })],
        "changes_prepare" => vec![json!({
            "operation_id": "record-decision-1",
            "expected_revision": "<project_revision>",
            "reason": "记录已确认的结算规则",
            "records": [],
            "artifacts": [{"path": "pm/artifacts/decision.md", "content": "# 结算规则\n\n已确认。"}],
            "auto_apply": true
        })],
        _ => Vec::new(),
    }
}

/// 通用工具目录查书：空查询只返回分类统计与单行工具名清单（≤1.5 KB）。
pub fn tool_search(input: &ToolSearchInput) -> StudioResult<Value> {
    let category = input.category.as_deref().unwrap_or("all");
    if !TOOL_SEARCH_CATEGORIES.contains(&category) {
        return Err(StudioError::new(
            "INVALID_INPUT",
            format!("未知工具分类：{category}"),
            "category 使用 all、core、delivery、knowledge、design 或 workbench",
        ));
    }
    let all = tools()?;
    let mut counts = serde_json::Map::new();
    counts.insert("core".into(), json!(CORE_TOOL_NAMES.len()));
    for bucket in ["delivery", "knowledge", "design", "workbench"] {
        counts.insert(
            bucket.into(),
            json!(
                all.iter()
                    .filter(|tool| tool_category(tool.name.as_ref()) == bucket)
                    .count()
            ),
        );
    }
    if let Some(names) = input.names.as_ref() {
        if names.is_empty() || names.len() > 12 {
            return Err(StudioError::new(
                "INVALID_INPUT",
                "names 须为 1 至 12 个工具名",
                "传入精确工具名，例如 [\"task_start\",\"task_checkpoint\"]",
            ));
        }
        let mut unknown = Vec::new();
        let mut tools = Vec::new();
        let mut seen = std::collections::BTreeSet::new();
        for name in names {
            if !seen.insert(name.as_str()) {
                continue;
            }
            let Some(tool) = all.iter().find(|tool| tool.name.as_ref() == name.as_str()) else {
                unknown.push(name.clone());
                continue;
            };
            let mut item = json!({
                "name": tool.name.as_ref(),
                "category": tool_category(tool.name.as_ref()),
                "tier": tool_tier(tool.name.as_ref()),
                "description": tool.description.as_deref().unwrap_or(""),
                "input_schema": tool_full_schema(tool.name.as_ref())?,
            });
            let examples = tool_examples(tool.name.as_ref());
            if !examples.is_empty() {
                item["examples"] = json!(examples);
            }
            tools.push(item);
        }
        if !unknown.is_empty() {
            return Err(StudioError::new(
                "INVALID_INPUT",
                format!("未知工具：{}", unknown.join(", ")),
                "names 使用 pm_tool_search 返回的精确工具名（最多 12 个）",
            ));
        }
        return Ok(json!({
            "profile":"core","total_tools":all.len(),"matched":tools.len(),
            "categories":counts,"tools":tools
        }));
    }
    let query = input.query.as_deref().unwrap_or("").trim().to_lowercase();
    let selected = |name: &str| category == "all" || tool_category(name) == category;
    if query.is_empty() && input.include_schema != Some(true) {
        let names = all
            .iter()
            .filter(|tool| selected(tool.name.as_ref()))
            .map(|tool| tool.name.to_string())
            .collect::<Vec<_>>();
        let size = serde_json::to_vec(&json!({
            "profile":"core","total_tools":all.len(),"matched":names.len(),
            "categories":counts,"names":names.join(" ")
        }))?
        .len();
        if size > 1500 {
            return Err(StudioError::new(
                "SIZE_LIMIT",
                format!("空查询清单超过 1.5 KB：{size}"),
                "使用 category 过滤",
            ));
        }
        return Ok(json!({
            "profile":"core","total_tools":all.len(),"matched":names.len(),
            "categories":counts,"names":names.join(" ")
        }));
    }
    let terms = query.split_whitespace().collect::<Vec<_>>();
    let mut matched = all
        .iter()
        .filter(|tool| selected(tool.name.as_ref()))
        .filter(|tool| {
            let description = tool.description.as_deref().unwrap_or("").to_lowercase();
            let haystack = format!(
                "{} {} {}",
                tool.name.to_lowercase(),
                description,
                tool_category(tool.name.as_ref())
            );
            terms.iter().any(|term| haystack.contains(term))
        })
        .collect::<Vec<_>>();
    matched.sort_by(|left, right| {
        let left_exact = left.name.as_ref().eq_ignore_ascii_case(&query);
        let right_exact = right.name.as_ref().eq_ignore_ascii_case(&query);
        right_exact
            .cmp(&left_exact)
            .then_with(|| left.name.as_ref().cmp(right.name.as_ref()))
    });
    let total = matched.len();
    let limit = input.limit.unwrap_or(12).min(54);
    let exact = matched
        .iter()
        .any(|tool| tool.name.as_ref().eq_ignore_ascii_case(&query));
    let with_schema = input.include_schema == Some(true) || exact || total <= 3;
    matched.truncate(limit);
    let tools = matched
        .iter()
        .map(|tool| -> StudioResult<Value> {
            let mut item = json!({
                "name": tool.name.as_ref(),
                "category": tool_category(tool.name.as_ref()),
                "tier": tool_tier(tool.name.as_ref()),
                "description": tool.description.as_deref().unwrap_or(""),
            });
            if with_schema {
                item["input_schema"] = tool_full_schema(tool.name.as_ref())?;
                let examples = tool_examples(tool.name.as_ref());
                if !examples.is_empty() {
                    item["examples"] = json!(examples);
                }
            }
            Ok(item)
        })
        .collect::<StudioResult<Vec<_>>>()?;
    Ok(json!({
        "profile":"core","total_tools":all.len(),"matched":total,
        "categories":counts,"tools":tools
    }))
}

/// 解包 pm_tool_call：返回真实工具名与透传后的参数。非法输入一律 INVALID_INPUT。
pub fn resolve_tool_call(arguments: &Value) -> StudioResult<(String, Value)> {
    let mut payload = arguments.clone();
    let outer_trace = payload
        .as_object_mut()
        .and_then(|object| object.remove("_trace"));
    let input: ToolCallInput = serde_json::from_value(payload)?;
    if input.name == "pm_tool_call" {
        return Err(StudioError::new(
            "INVALID_INPUT",
            "pm_tool_call 不能递归调用自身",
            "直接传入目标工具名",
        ));
    }
    if !is_known_tool(input.name.as_str()) {
        return Err(StudioError::new(
            "INVALID_INPUT",
            format!("未知工具：{}", input.name),
            "先用 pm_tool_search 查找可用工具名",
        ));
    }
    let mut inner = input.arguments.unwrap_or_else(|| json!({}));
    if !inner.is_object() {
        return Err(StudioError::new(
            "INVALID_INPUT",
            "arguments 必须是 JSON 对象",
            "传入目标工具的参数对象",
        ));
    }
    if let Some(trace) = outer_trace
        && inner.get("_trace").is_none()
        && let Some(object) = inner.as_object_mut()
    {
        object.insert("_trace".into(), trace);
    }
    Ok((input.name, inner))
}

/// 精简对外输出的 JSON Schema 元数据，不改变 Rust 端 serde 运行时严格校验。
fn compact_schema(value: &mut Value) {
    strip_schema_noise(value);
    // 对嵌套过深的大 Schema（如 artifact_register / task_checkpoint / changes_prepare），
    // 内联顶层 input 后将次级子对象引用折叠为 {"type":"object"}，避免每轮重复消耗数万 Token；
    // 完整字段与类型仍由 Rust serde 严格校验，细节以方法/参考文档为准。
    let compact_len = serde_json::to_string(value).map(|s| s.len()).unwrap_or(0);
    if compact_len <= 1500 {
        return;
    }
    let Some(obj) = value.as_object_mut() else {
        return;
    };
    let Some(Value::Object(defs)) = obj.remove("$defs") else {
        return;
    };
    if let Some(Value::Object(props)) = obj.get_mut("properties") {
        if let Some(input_val) = props.get("input").cloned()
            && let Some(key) = input_val
                .get("$ref")
                .and_then(Value::as_str)
                .and_then(|r| r.strip_prefix("#/$defs/"))
            && let Some(def) = defs.get(key)
        {
            let mut inlined = def.clone();
            compact_schema_refs(&mut inlined, &defs, 0);
            props.insert("input".into(), inlined);
        }
        for (name, prop) in props.iter_mut() {
            if name != "input" {
                compact_schema_refs(prop, &defs, 0);
            }
        }
    }
    // 所有层级（anyOf/oneOf/allOf/items/properties）均走同一解析器；若仍有引用，
    // 说明 schema 构建时漏收集了定义源，必须直接暴露而不是静默折叠。
    debug_assert!(
        schema_references(value).is_empty(),
        "compact_schema left dangling references: {:?}",
        schema_references(value)
    );
}

fn strip_schema_noise(value: &mut Value) {
    match value {
        Value::Object(map) => {
            map.remove("$schema");
            map.remove("title");
            map.remove("additionalProperties");
            map.remove("default");
            map.remove("description");
            let is_integer = matches!(map.get("type"), Some(Value::String(t)) if t == "integer")
                || matches!(map.get("type"), Some(Value::Array(arr)) if arr.iter().any(|v| v.as_str() == Some("integer")));
            if is_integer {
                if matches!(
                    map.get("format").and_then(Value::as_str),
                    Some(
                        "uint"
                            | "uint8"
                            | "uint16"
                            | "uint32"
                            | "uint64"
                            | "int"
                            | "int8"
                            | "int16"
                            | "int32"
                            | "int64"
                    )
                ) {
                    map.remove("format");
                }
                if map.get("minimum").and_then(Value::as_u64) == Some(0) {
                    map.remove("minimum");
                }
            }
            if let Some(Value::Array(types)) = map.get("type") {
                let non_null: Vec<Value> = types
                    .iter()
                    .filter(|v| v.as_str() != Some("null"))
                    .cloned()
                    .collect();
                if non_null.len() == 1 {
                    map.insert("type".into(), non_null[0].clone());
                }
            }
            for child in map.values_mut() {
                strip_schema_noise(child);
            }
        }
        Value::Array(items) => {
            for item in items {
                strip_schema_noise(item);
            }
        }
        _ => {}
    }
}

fn schema_definition_is_enum(definition: &Value) -> bool {
    definition.get("enum").is_some_and(Value::is_array) || definition.get("const").is_some()
}

/// 大 Schema 的紧凑化边界：
/// 1. 枚举定义与 ≤240 B 的小定义原地内联，真实 enum 永不被折叠成 object；
/// 2. 只有仍会被引用的超大对象折叠成 {"type":"object"}；
/// 3. 递归覆盖任何层级，顶层 `$defs` 移除后整棵树零悬空 `$ref`。
fn compact_schema_refs(value: &mut Value, defs: &serde_json::Map<String, Value>, depth: usize) {
    if depth > 32 {
        *value = json!({"type": "object"});
        return;
    }
    if let Some(reference) = value.get("$ref").and_then(Value::as_str) {
        let key = reference.strip_prefix("#/$defs/").unwrap_or("");
        let replacement = defs.get(key).and_then(|definition| {
            let small = serde_json::to_vec(definition)
                .map(|bytes| bytes.len() <= 240)
                .unwrap_or(false);
            if schema_definition_is_enum(definition) || small {
                Some(definition.clone())
            } else {
                None
            }
        });
        if let Some(mut inlined) = replacement {
            compact_schema_refs(&mut inlined, defs, depth + 1);
            *value = inlined;
        } else {
            *value = json!({"type": "object"});
        }
        return;
    }
    match value {
        Value::Object(map) => {
            for child in map.values_mut() {
                compact_schema_refs(child, defs, depth + 1);
            }
        }
        Value::Array(items) => {
            for item in items {
                compact_schema_refs(item, defs, depth + 1);
            }
        }
        _ => {}
    }
}

fn restore_compact_schema_hints(name: &str, value: &mut Value) {
    let Some(properties) = value.get_mut("properties").and_then(Value::as_object_mut) else {
        return;
    };
    if name == "design_edit" {
        if let Some(change) = properties.get_mut("change").and_then(Value::as_object_mut) {
            change.insert(
                "description".into(),
                json!("change 为对象，必填 change.action；合法值见 enum，其余字段随 action。"),
            );
        }
        if let Some(version) = properties
            .get_mut("schema_version")
            .and_then(Value::as_object_mut)
        {
            version.insert("default".into(), json!(1));
        }
    }
}

fn schema_references(value: &Value) -> Vec<String> {
    match value {
        Value::Object(object) => object
            .iter()
            .flat_map(|(key, value)| {
                if key == "$ref" {
                    value
                        .as_str()
                        .and_then(|value| value.strip_prefix("#/$defs/"))
                        .map(str::to_owned)
                        .into_iter()
                        .collect()
                } else {
                    schema_references(value)
                }
            })
            .collect(),
        Value::Array(items) => items.iter().flat_map(schema_references).collect(),
        _ => Vec::new(),
    }
}

fn project_open_summary(workspace: &Workspace) -> StudioResult<Value> {
    let artifact_root = workspace.data_path("artifacts");
    let prefix = format!("{artifact_root}/");
    let mut docs = Vec::new();
    let mut prototype_dirs = std::collections::BTreeSet::new();
    let mut features_summary: Option<Value> = None;
    let mut flow_docs: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    let mut total_diagrams = 0usize;
    for path in workspace.files(&artifact_root)? {
        let Some(relative) = path.strip_prefix(&prefix) else {
            continue;
        };
        let parts = relative.split('/').collect::<Vec<_>>();
        if parts
            .iter()
            .any(|part| matches!(*part, ".evidence" | ".cache" | "node_modules"))
        {
            continue;
        }
        if path.to_ascii_lowercase().ends_with(".md") && docs.len() < 12 {
            docs.push(path.clone());
        }
        let small_markdown = path.to_ascii_lowercase().ends_with(".md")
            && std::fs::metadata(workspace.root().join(&path))
                .is_ok_and(|meta| meta.len() <= 512 * 1024);
        if small_markdown && let Ok(text) = workspace.read(&path) {
            if features_summary.is_none()
                && let Some(mut stats) = crate::doc::feature_list_summary(&text)
            {
                stats["doc"] = json!(path);
                features_summary = Some(stats);
            }
            let diagrams = crate::doc::mermaid_block_count(&text);
            if diagrams > 0 {
                flow_docs.insert(path.clone());
                total_diagrams += diagrams;
            }
        }
        if let Some(directory) = parts.first().filter(|_| parts.len() > 1) {
            let lower = relative.to_ascii_lowercase();
            if lower.ends_with(".html") || lower.ends_with("/canvas.json") || lower == "canvas.json"
            {
                prototype_dirs.insert(format!("{artifact_root}/{directory}"));
            }
        }
    }
    let pending_requests = workspace
        .exists(".pm-studio/workbench/requests.json")?
        .then(|| workspace.read(".pm-studio/workbench/requests.json").ok())
        .flatten()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|state| {
            state["requests"].as_array().map(|items| {
                items
                    .iter()
                    .filter(|item| item["status"] == "pending")
                    .count()
            })
        })
        .unwrap_or(0);
    let mut active_tasks = Vec::new();
    for path in workspace.files(".pm-studio/runs")? {
        if active_tasks.len() >= 8 {
            break;
        }
        if !path.ends_with(".json") {
            continue;
        }
        let Ok(text) = workspace.read(&path) else {
            continue;
        };
        let Ok(task) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        if task["status"] != "running" {
            continue;
        }
        active_tasks.push(json!({
            "id": task["id"],
            "stage": task["stage"],
            "change_tier": task["contract"].get("change_tier").and_then(Value::as_str).unwrap_or("full_delivery"),
        }));
    }
    let mut summary = json!({
        "docs": docs,
        "prototype_dirs": prototype_dirs.into_iter().take(8).collect::<Vec<_>>(),
        "pending_requests": pending_requests,
        "active_tasks": active_tasks,
    });
    if let Some(features) = features_summary {
        summary["features"] = features;
    }
    if !flow_docs.is_empty() {
        summary["flows"] = json!({
            "docs": flow_docs.into_iter().collect::<Vec<_>>(),
            "total_diagrams": total_diagrams,
        });
    }
    Ok(summary)
}

/// 边界先解析所有类型和未知字段，再打开工作区产生副作用。
pub fn execute(root: &Path, name: &str, mut arguments: Value) -> StudioResult<Value> {
    if serde_json::to_vec(&arguments)?.len() > 8 * 1024 * 1024 {
        return Err(StudioError::new("SIZE_LIMIT", "请求超过 8 MiB", "拆分输入"));
    }
    let trace = trace_context(&arguments)?;
    if let Some(object) = arguments.as_object_mut() {
        object.remove("_trace");
    }
    let request: Request = serde_json::from_value(json!({"tool":name,"arguments":arguments}))
        .map_err(|error| {
            let valid_tool = is_known_tool(name);
            if valid_tool {
                StudioError::new(
                    "INVALID_INPUT",
                    error.to_string(),
                    &format!(
                        "核对参数类型与枚举值，或调 pm_tool_search(names:[\"{name}\"], include_schema:true) 获取完整 Schema 与 JSON 示例"
                    ),
                )
            } else {
                error.into()
            }
        })?;
    match &request {
        Request::WorkbenchHome(input) => {
            return crate::workbench::home(root, input);
        }
        Request::WorkbenchPlugins(_) => return crate::workbench::plugins(),
        Request::WorkbenchPluginInstall(input) => {
            return crate::workbench::install_plugin(input);
        }
        Request::WorkbenchPluginSetEnabled(input) => {
            return crate::workbench::set_plugin_enabled(input);
        }
        Request::WorkbenchPluginRemove(input) => {
            return crate::workbench::remove_plugin(input);
        }
        Request::WorkbenchPluginCall(input) => {
            return crate::workbench::plugin_call(input);
        }
        Request::WorkbenchPluginTools(input) => {
            return crate::workbench::plugin_tools(input);
        }
        Request::WorkbenchPluginSkillRead(input) => {
            return crate::workbench::plugin_skill_read(input);
        }
        Request::WorkbenchRequests(input) => {
            return crate::workbench::requests::handle(root, input);
        }
        Request::DocRead(input) => return crate::doc::doc_read(root, input),
        Request::DocEdit(input) => return crate::doc::doc_edit(root, input),
        Request::DocCompileContract(input) => return crate::doc::doc_compile_contract(root, input),
        Request::WorkbenchTodoCreate(input) => {
            return crate::workbench::todo_create(input);
        }
        Request::WorkbenchTodoUpdate(input) => {
            return crate::workbench::todo_update(input);
        }
        Request::WorkbenchNotificationAction(input) => {
            return crate::workbench::notification_action(input);
        }
        Request::WorkbenchMessageAdd(input) => {
            return crate::workbench::message_add(input);
        }
        Request::WorkbenchProtocol(_) => return Ok(crate::workbench::protocol()),
        Request::ProjectAdoptScan(input) => return crate::adoption::scan(root, input),
        _ => {}
    }
    if let Request::RuntimeDiagnostics(input) = request {
        return crate::observability::diagnostics_for(root, input);
    }
    if let Request::PmToolSearch(input) = &request {
        return tool_search(input);
    }
    if let Request::PmToolCall(input) = &request {
        return dispatch_tool_call(root, input, trace.as_ref());
    }
    if let Some(trace) = trace {
        let target = arguments
            .pointer("/input/id")
            .or_else(|| arguments.get("id"))
            .and_then(Value::as_str);
        if name.starts_with("task_") && name != "task_list" && target != Some(&trace.task_id) {
            return Err(StudioError::new(
                "INVALID_TRACE",
                "任务关联与调用目标不一致",
                "使用当前调用的 task_id",
            ));
        }
        if name != "task_start" {
            let workspace = Workspace::open_readonly(root)?;
            let task = workflow::read_task(&workspace, &trace.task_id)?;
            if name.starts_with("artifact_")
                && !task
                    .contract
                    .artifacts
                    .iter()
                    .any(|id| Some(id.as_str()) == target)
            {
                return Err(StudioError::new(
                    "INVALID_TRACE",
                    "产物不属于关联任务",
                    "核对 task_id 与任务交付集合",
                ));
            }
        }
    }
    match request {
        Request::DesignSnapshot(input) => return crate::design::snapshot(root, input),
        Request::DesignRead(input) => {
            return crate::design::interact(root, serde_json::to_value(input)?, false);
        }
        Request::DesignEdit(input) => {
            return crate::design::interact(root, serde_json::to_value(input)?, true);
        }
        Request::DesignGeneration(input) => return crate::design::generation(root, input),
        Request::DesignMeasure(input) => return crate::design::measure(root, input),
        Request::DesignRequests(input) => return crate::design::design_requests(root, input),
        Request::MethodSearch(input) => return capabilities::search(&input.query, input.limit),
        Request::MethodRead(input) => {
            return capabilities::read_sliced(
                &input.id,
                input.version.as_deref(),
                input.reference.as_deref(),
                input.mode.as_deref(),
                input.heading.as_deref(),
                input.line_range.as_deref(),
                input.max_chars,
            );
        }
        Request::CapabilityMatch(input) => {
            return capabilities::match_tools(input.needs, input.available, input.setup_plans);
        }
        Request::ProjectOpen(input) => {
            return match input.initialize {
                Some(config) => Ok(serde_json::to_value(Workspace::initialize(root, config)?)?),
                None => {
                    let workspace = Workspace::open_readonly(root)?;
                    let mut snapshot = serde_json::to_value(workspace.snapshot()?)?;
                    snapshot["summary"] = project_open_summary(&workspace)?;
                    Ok(snapshot)
                }
            };
        }
        Request::ExperienceApply(input) => return memory::experience::apply(root, &input.id),
        _ => {}
    }
    // 纯读接口共享读锁：并发检索和浏览互不阻塞；写接口仍走独占写锁。
    let readonly = matches!(
        &request,
        Request::AlignmentCheck(_)
            | Request::ContextSearch(_)
            | Request::ContextRead(_)
            | Request::TaskList(_)
            | Request::TaskResume(_)
            | Request::ArtifactStatus(_)
            | Request::ChangeImpact(_)
    );
    let mut workspace = if readonly {
        Workspace::open_readonly(root)?
    } else {
        Workspace::open(root)?
    };
    match request {
        Request::AlignmentCheck(input) => delivery::alignment::check(&workspace, input),
        Request::ExperiencePrepare(input) => {
            mutate(&mut workspace, name, input, memory::experience::prepare)
        }
        Request::ImportPrepare(input) => crate::workspace::migration::prepare(&workspace, input),
        Request::ImportDiscover(input) => {
            crate::workspace::migration::discovery::discover(&workspace, input)
        }
        Request::ProjectPromote(input) => mutate(
            &mut workspace,
            name,
            input,
            crate::workspace::migration::promote,
        ),
        Request::ContextSearch(input) => Ok(serde_json::to_value(memory::retrieve(
            &workspace,
            &input.query,
            input.limit,
            input.budget,
        )?)?),
        Request::ContextRead(input) => {
            let hit = memory::records(&workspace)?
                .remove(&input.id)
                .ok_or_else(|| {
                    StudioError::new(
                        "RECORD_NOT_FOUND",
                        input.id,
                        "先用 context_search 查询可用记录",
                    )
                })?;
            Ok(serde_json::to_value(hit)?)
        }
        Request::TaskResume(input) => workflow::resume(&workspace, &input.id),
        Request::TaskList(_) => {
            let mut tasks = Vec::new();
            for path in workspace.files(".pm-studio/runs")? {
                if path.ends_with(".json") {
                    let task: workflow::Task = serde_json::from_str(&workspace.read(&path)?)?;
                    tasks.push(json!({"id":task.id,"goal":task.contract.goal,"status":task.status,"stage":task.stage,"revision":task.revision}));
                }
            }
            Ok(json!({"tasks":tasks}))
        }
        Request::TaskStart(input) => mutate(
            &mut workspace,
            name,
            input,
            |workspace, input, operation| {
                workflow::start(workspace, &input.id, input.contract, operation)
            },
        ),
        Request::TaskCheckpoint(input) => mutate(
            &mut workspace,
            name,
            input,
            |workspace, input, operation| {
                workflow::checkpoint(
                    workspace,
                    &input.id,
                    input.task_revision,
                    input.stage,
                    input.result,
                    operation,
                )
            },
        ),
        Request::TaskRevise(input) => mutate(
            &mut workspace,
            name,
            input,
            |workspace, input, operation| {
                workflow::revise(
                    workspace,
                    &input.id,
                    input.task_revision,
                    input.contract,
                    operation,
                )
            },
        ),
        Request::TaskStatus(input) => mutate(
            &mut workspace,
            name,
            input,
            |workspace, input, operation| {
                workflow::set_status(
                    workspace,
                    &input.id,
                    input.task_revision,
                    input.status,
                    input.reason,
                    operation,
                )
            },
        ),
        Request::TaskFinish(input) => mutate(
            &mut workspace,
            name,
            input,
            |workspace, input, operation| {
                workflow::finish(workspace, &input.id, input.task_revision, operation)
            },
        ),
        Request::ChangesPrepare(input) => {
            let structure_warnings = memory::record_structure_warnings(&input.records);
            let auto_apply = input.auto_apply.unwrap_or(false);
            let mut changes = memory::prepare_records(&workspace, input.records)?;
            for artifact in input.artifacts {
                if !artifact
                    .path
                    .starts_with(&workspace.data_path("artifacts/"))
                {
                    return Err(StudioError::new(
                        "PATH_REJECTED",
                        artifact.path,
                        "公开文件变更仅接受 artifacts 目录下产物",
                    ));
                }
                changes.push(artifact);
            }
            let change = ChangeSet {
                operation_id: input.operation_id,
                expected_revision: input.expected_revision,
                reason: input.reason,
                changes,
            };
            if auto_apply {
                let receipt = workspace.commit(change)?;
                let revision = receipt.revision.clone();
                return Ok(json!({
                    "applied": true,
                    "receipt": serde_json::to_value(&receipt)?,
                    "revision": revision,
                    "structure_warnings": structure_warnings,
                }));
            }
            let mut prepared = workspace.prepare(&change)?;
            if let Some(object) = prepared.as_object_mut() {
                object.insert(
                    "structure_warnings".into(),
                    serde_json::to_value(structure_warnings)?,
                );
            }
            Ok(prepared)
        }
        Request::ChangesApply(input) => mutate(
            &mut workspace,
            name,
            input,
            |workspace, input, operation| {
                crate::contracts::validate_id(&input.id)?;
                let mut change: ChangeSet = serde_json::from_str(
                    &workspace.read(&format!(".pm-studio/prepared/{}.json", input.id))?,
                )?;
                change.operation_id = operation.into();
                Ok(serde_json::to_value(workspace.commit(change)?)?)
            },
        ),
        Request::ArtifactRegister(input) => mutate(&mut workspace, name, input, delivery::register),
        Request::ArtifactCheck(input) => mutate(
            &mut workspace,
            name,
            input,
            |workspace, input, operation| {
                delivery::check(workspace, &input.id, input.reports, operation)
            },
        ),
        Request::ArtifactStatus(input) => {
            delivery::status_with_options(&workspace, &input.id, input.verbose)
        }
        Request::Impact(input) => delivery::impact(&workspace, input.changed),
        Request::ChangeImpact(input) => crate::change_impact::analyze(&workspace, &input),
        Request::KnowledgeHealth(_) => memory::health(&workspace),
        _ => Err(StudioError::new(
            "UNKNOWN_TOOL",
            name,
            "使用 tools 查看支持接口",
        )),
    }
}

fn mutate<T: Serialize>(
    workspace: &mut Workspace,
    tool: &str,
    request: Mutation<T>,
    operation: impl FnOnce(&Workspace, T, &str) -> StudioResult<Value>,
) -> StudioResult<Value> {
    let fingerprint = digest(&serde_json::to_vec(
        &json!({"tool":tool,"request":request}),
    )?);
    if let Some(receipt) = workspace.begin_operation(
        &request.operation_id,
        fingerprint,
        &request.expected_revision,
    )? {
        return Ok(serde_json::to_value(receipt)?);
    }
    operation(workspace, request.input, &request.operation_id)?;
    Ok(serde_json::to_value(
        workspace.receipt(&request.operation_id)?,
    )?)
}

/// pm_tool_call 直接走 api::execute 时的分发；真实观测由 observability::execute 边界统一记账。
fn dispatch_tool_call(
    root: &Path,
    input: &ToolCallInput,
    trace: Option<&RunTrace>,
) -> StudioResult<Value> {
    if input.name == "pm_tool_call" {
        return Err(StudioError::new(
            "INVALID_INPUT",
            "pm_tool_call 不能递归调用自身",
            "直接传入目标工具名",
        ));
    }
    if !is_known_tool(input.name.as_str()) {
        return Err(StudioError::new(
            "INVALID_INPUT",
            format!("未知工具：{}", input.name),
            "先用 pm_tool_search 查找可用工具名",
        ));
    }
    let mut arguments = input.arguments.clone().unwrap_or_else(|| json!({}));
    if !arguments.is_object() {
        return Err(StudioError::new(
            "INVALID_INPUT",
            "arguments 必须是 JSON 对象",
            "传入目标工具的参数对象",
        ));
    }
    if let Some(trace) = trace
        && arguments.get("_trace").is_none()
        && let Some(object) = arguments.as_object_mut()
    {
        object.insert("_trace".into(), serde_json::to_value(trace)?);
    }
    execute(root, &input.name, arguments)
}

#[cfg(test)]
mod wp1_tool_cache_tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn v50_wp1_tools_are_cached_and_is_known_tool_uses_static_set() {
        let cold = Instant::now();
        let first = tools().unwrap();
        let cold_elapsed = cold.elapsed();
        assert_eq!(first.len(), 54);
        assert!(TOOLS_CACHE.get().is_some());
        assert!(RAW_TOOLS_CACHE.get().is_some());
        for tool in &first {
            assert!(is_known_tool(tool.name.as_ref()), "{}", tool.name);
        }
        assert!(!is_known_tool("definitely_not_a_registered_tool"));
        let warm = Instant::now();
        for _ in 0..100 {
            assert!(tools().unwrap().len() == first.len());
        }
        let warm_elapsed = warm.elapsed();
        let lookup = Instant::now();
        for _ in 0..1000 {
            assert!(is_known_tool("doc_read"));
        }
        let lookup_elapsed = lookup.elapsed();
        let rebuild = Instant::now();
        let _ = build_raw_tools().unwrap();
        let rebuild_elapsed = rebuild.elapsed();
        eprintln!(
            "WP1_TOOL_CACHE cold={:?} warm_x100={:?} lookup_x1000={:?} rebuild_raw={:?}",
            cold_elapsed, warm_elapsed, lookup_elapsed, rebuild_elapsed
        );
    }
}
