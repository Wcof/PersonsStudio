//! v4.2 WP5：Studio 本地人工验收签收（human_signoff）。
//!
//! 这是人在本地工作台里的决定，不是 MCP 工具，也不改变 M4 机器验证状态；
//! 它使用独立 `pm/signoffs/<artifact_id>.json` 文件，并绑定签名时的产物摘要。

use crate::{
    contracts::{ChangeSet, FileChange, StudioError, StudioResult, digest, validate_id},
    delivery::ArtifactManifest,
    workspace::Workspace,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SignoffInput {
    pub artifact_id: String,
    /// artifact | check:<name> | rule:<id>
    pub scope: String,
    /// approved | rejected
    pub decision: String,
    #[serde(default)]
    pub comment: String,
    #[serde(default)]
    pub request_id: Option<String>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn signoff_path(workspace: &Workspace, artifact_id: &str) -> String {
    workspace.data_path(&format!("signoffs/{artifact_id}.json"))
}

fn validate_scope(scope: &str) -> StudioResult<()> {
    let valid = scope == "artifact"
        || (scope.starts_with("check:") && scope.len() > "check:".len())
        || (scope.starts_with("rule:") && scope.len() > "rule:".len());
    if !valid || scope.len() > 200 {
        return Err(StudioError::new(
            "INVALID_INPUT",
            "scope 必须是 artifact、check:<name> 或 rule:<id>",
            "使用 artifact | check:visual | check:business_review | rule:R01 等合法签收范围",
        ));
    }
    Ok(())
}

fn ensure_record(mut value: Value, artifact_id: &str) -> Value {
    if !value.is_object() {
        value = json!({});
    }
    let object = value.as_object_mut().expect("object");
    object.entry("schema_version").or_insert_with(|| json!(1));
    object
        .entry("artifact_id")
        .or_insert_with(|| json!(artifact_id));
    object.entry("artifact_digest").or_insert_with(|| json!(""));
    object
        .entry("verification_digest")
        .or_insert_with(|| json!(""));
    object.entry("overall").or_insert(Value::Null);
    object.entry("items").or_insert_with(|| json!([]));
    object.entry("history").or_insert_with(|| json!([]));
    value
}

/// 本地 UI 专用写入：同 scope 覆盖为最新决定，完整历史留在 history。
pub fn apply(root: &std::path::Path, input: &SignoffInput) -> StudioResult<Value> {
    validate_id(&input.artifact_id)?;
    validate_scope(&input.scope)?;
    if !matches!(input.decision.as_str(), "approved" | "rejected") {
        return Err(StudioError::new(
            "INVALID_INPUT",
            "decision 必须是 approved 或 rejected",
            "通过填 approved，打回填 rejected",
        ));
    }
    let comment = input.comment.trim();
    if input.decision == "rejected" && comment.is_empty() {
        return Err(StudioError::new(
            "INVALID_INPUT",
            "打回修改必须填写验收意见",
            "写明具体打回原因后再提交，便于自动生成针对性的修复派单",
        ));
    }

    let workspace = Workspace::open(root)?;
    let manifest = crate::delivery::read_manifest(&workspace, &input.artifact_id)?;
    let path = signoff_path(&workspace, &input.artifact_id);
    let existing = if workspace.exists(&path)? {
        serde_json::from_str(&workspace.read(&path)?).unwrap_or_else(|_| json!({}))
    } else {
        json!({})
    };
    let mut record = ensure_record(existing, &input.artifact_id);
    let at = now_ms();
    let entry = json!({
        "scope": input.scope,
        "decision": input.decision,
        "comment": comment,
        "request_id": input.request_id,
        "at": at,
        "artifact_digest": manifest.artifact_digest,
        "verification_digest": manifest.verification_digest,
    });
    if input.scope == "artifact" {
        record["overall"] = entry.clone();
    } else {
        let items = record["items"].as_array_mut().expect("items array");
        items.retain(|item| item["scope"].as_str() != Some(input.scope.as_str()));
        items.push(entry.clone());
    }
    if let Some(history) = record["history"].as_array_mut() {
        history.push(entry);
        if history.len() > 500 {
            let overflow = history.len() - 500;
            history.drain(0..overflow);
        }
    }
    record["schema_version"] = json!(1);
    record["artifact_id"] = json!(input.artifact_id);
    record["artifact_digest"] = json!(manifest.artifact_digest);
    record["verification_digest"] = json!(manifest.verification_digest);
    record["updated_at"] = json!(at);

    let content = serde_json::to_string_pretty(&record)? + "\n";
    let revision = workspace.snapshot()?.revision;
    let change = ChangeSet {
        operation_id: format!(
            "artifact-signoff-{}",
            &digest(
                format!(
                    "{}:{}:{}:{revision}",
                    input.artifact_id, input.scope, input.decision
                )
                .as_bytes()
            )[..20]
        ),
        expected_revision: revision,
        reason: "Studio 本地人工验收签收".into(),
        changes: vec![FileChange {
            path,
            content,
            encoding: None,
            deleted: false,
        }],
    };
    workspace.prepare(&change)?;
    let receipt = workspace.commit(change)?;
    Ok(json!({
        "artifact_id": input.artifact_id,
        "scope": input.scope,
        "decision": input.decision,
        "revision": receipt.revision,
    }))
}

fn mark_stale(mut entry: Value, current_digest: &str) -> Value {
    if entry.is_object() {
        let stale = entry["artifact_digest"].as_str() != Some(current_digest);
        entry["stale"] = json!(stale);
    }
    entry
}

/// 供 `studio.rs artifact()` 附加：缺失返回空结构；每项按自身签名时摘要判 stale。
pub fn view(workspace: &Workspace, manifest: &ArtifactManifest) -> StudioResult<Value> {
    let path = signoff_path(workspace, &manifest.id);
    if !workspace.exists(&path)? {
        return Ok(json!({
            "schema_version": 1,
            "exists": false,
            "stale": false,
            "overall": null,
            "items": [],
            "history": []
        }));
    }
    let stored: Value = serde_json::from_str(&workspace.read(&path)?)?;
    let current = manifest.artifact_digest.as_str();
    let overall = match stored.get("overall") {
        Some(value) if !value.is_null() => mark_stale(value.clone(), current),
        _ => Value::Null,
    };
    let mut stale = overall
        .get("stale")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let items: Vec<Value> = stored["items"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|entry| {
            let marked = mark_stale(entry, current);
            stale |= marked["stale"].as_bool().unwrap_or(false);
            marked
        })
        .collect();
    let history: Vec<Value> = stored["history"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|entry| mark_stale(entry, current))
        .collect();
    Ok(json!({
        "schema_version": 1,
        "exists": true,
        "artifact_id": manifest.id,
        "artifact_digest": stored["artifact_digest"],
        "verification_digest": stored["verification_digest"],
        "updated_at": stored["updated_at"],
        "stale": stale,
        "overall": overall,
        "items": items,
        "history": history,
    }))
}
