//! v5.2 DSH-07：项目内纠正记录与稳定关联检索。

use super::*;

/// 验收复盘回流（v5.2 DSH-07）：把用户在工作台提交的反馈记为候选纠正。
/// 来源是本次用户反馈本身（user_statement，captured_at 取当前时刻）；不再引用库存首项，
/// 也不使用固定日期。同文重复提交不重复建（稳定 id 去重）。候选不等于已采用。
pub fn retro_record(
    root: &std::path::Path,
    title: &str,
    body: &str,
) -> StudioResult<serde_json::Value> {
    retro_record_linked(root, title, body, None)
}

/// 同上，并按稳定关系把纠正绑定到 target（功能 / 规则记录 ID）。
pub fn retro_record_linked(
    root: &std::path::Path,
    title: &str,
    body: &str,
    target: Option<&str>,
) -> StudioResult<serde_json::Value> {
    let workspace = Workspace::open(root)?;
    let title = title.trim();
    let body = body.trim();
    if title.is_empty() || body.is_empty() {
        return Err(StudioError::new(
            "INVALID_INPUT",
            "复盘标题和内容不能为空",
            "填写这次的真实反馈或失败用例",
        ));
    }
    let inventory = records(&workspace)?;
    let fingerprint = digest(format!("{title}\n{body}").as_bytes());
    let id = format!("retro-{}", &fingerprint[..12]);
    if let Some(hit) = inventory.get(&id) {
        return Ok(serde_json::json!({
            "id": id, "title": title, "status": hit.record.status, "exists": true,
            "state": "已保存"
        }));
    }
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let source_id = format!("retro-source-{}", &fingerprint[..12]);
    let mut proposed = Vec::new();
    if !inventory.contains_key(&source_id) {
        proposed.push(KnowledgeRecord {
            schema_version: 1,
            id: source_id.clone(),
            title: format!("验收复盘反馈：{title}"),
            kind: RecordKind::Source,
            status: RecordStatus::Accepted,
            source_refs: Vec::new(),
            relations: Vec::new(),
            rationale: "用户在工作台验收复盘提交的原始反馈".into(),
            revisit_when: None,
            source: Some(SourceMetadata {
                kind: SourceKind::UserStatement,
                locator: format!("pm-studio://workbench/retro/{id}"),
                captured_at: format!("epoch_ms:{now_ms}"),
                published_at: None,
                access_status: AccessStatus::Obtained,
            }),
            body: body.to_owned(),
            domain: None,
            assets: Vec::new(),
            template: None,
            decision_card: None,
        });
    }
    let record = KnowledgeRecord {
        schema_version: 1,
        id: id.clone(),
        title: title.to_owned(),
        kind: RecordKind::Constraint,
        status: RecordStatus::Proposed,
        source_refs: vec![source_id.clone()],
        relations: {
            let mut items = vec![Relation {
                kind: RelationKind::DerivedFrom,
                target: source_id.clone(),
            }];
            if let Some(target) = target {
                items.push(Relation {
                    kind: RelationKind::References,
                    target: target.to_owned(),
                });
            }
            items
        },
        rationale: "工作台验收复盘反馈：候选纠正（已保存，不等于已采用）".into(),
        revisit_when: None,
        source: None,
        body: body.to_owned(),
        domain: None,
        assets: Vec::new(),
        template: None,
        decision_card: None,
    };
    proposed.push(record);
    let changes = prepare_records(&workspace, proposed)?;
    let revision = workspace.snapshot()?.revision;
    let operation_id = format!("retro-record-{}", &digest(id.as_bytes())[..12]);
    let change = crate::contracts::ChangeSet {
        operation_id: operation_id.clone(),
        expected_revision: revision,
        reason: "工作台验收复盘反馈：保存候选纠正".into(),
        changes,
    };
    workspace.prepare(&change)?;
    let receipt = workspace.commit(change)?;
    Ok(serde_json::json!({
        "id": id, "title": title, "status": "proposed", "exists": false,
        "source_ref": source_id, "revision": receipt.revision, "state": "已保存"
    }))
}

/// v5.2 DSH-07：按稳定 relation 找关联纠正（不以词面相似自动合并不同业务）。
pub fn linked_corrections(
    workspace: &Workspace,
    seeds: &[String],
) -> StudioResult<Vec<ContextHit>> {
    if seeds.is_empty() {
        return Ok(Vec::new());
    }
    let inventory = records(workspace)?;
    Ok(inventory
        .into_values()
        .filter(|hit| hit.id.starts_with("retro-"))
        .filter(|hit| {
            hit.record
                .relations
                .iter()
                .any(|relation| seeds.iter().any(|seed| seed == &relation.target))
                || hit
                    .record
                    .source_refs
                    .iter()
                    .any(|source| seeds.iter().any(|seed| seed == source))
        })
        .collect())
}

/// 把按稳定关系命中的纠正记录补入本轮 context（关键词只做补充发现）。
pub fn attach_linked_corrections(
    workspace: &Workspace,
    context: &mut ContextBundle,
    hits: &mut Vec<String>,
) -> StudioResult<()> {
    for hit in linked_corrections(workspace, hits)? {
        if !hits.contains(&hit.id) {
            hits.push(hit.id.clone());
            context.hits.push(hit);
        }
    }
    Ok(())
}
