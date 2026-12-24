use serde_json::{Value, json};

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
        "workbench_todo" => vec![
            json!({"action": "create", "title": "核对结算边界", "priority": "high"}),
            json!({"action": "update", "id": "todo-1", "status": "done"}),
        ],
        "workbench_inbox" => vec![
            json!({"action": "add", "title": "新版本待评审", "summary": "请查看最新 PRD"}),
            json!({"action": "read", "id": "local-messages:msg-1"}),
        ],
        "v1_import" => vec![json!({"action": "discover"})],
        "workbench_plugin_manage" => vec![json!({"action": "list"})],
        "workbench_plugin_use" => vec![json!({"action": "tools", "plugin": "local-todos"})],
        _ => Vec::new(),
    }
}
