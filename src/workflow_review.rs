//! v5.2 DSH-06：独立评审原件的轮次读取、越权与作者处置状态机。
//!
//! 原件位置：`<data>/artifacts/reviews/<run_id>-r<n>.md`（经 M1，`template: review-report`）。
//! 作者不得改写原件，只能在 run-report 的「评审结论」一节逐项引用问题 ID 处置。

use crate::{
    contracts::{StudioError, StudioResult},
    doc::review_report::{
        Disposition, ReviewIssue, parse_dispositions, parse_review_issues,
        validate_review_report_for,
    },
    workflow::Task,
    workspace::Workspace,
};

#[derive(Debug, Clone)]
pub struct ReviewRound {
    pub round: u32,
    pub path: String,
    pub text: String,
}

/// 读取同一 run 的评审原件（按轮次排序）。文件名必须是 `<run_id>-r<n>.md`。
pub fn review_rounds(workspace: &Workspace, run_id: &str) -> StudioResult<Vec<ReviewRound>> {
    let directory = workspace.data_path("artifacts/reviews");
    let prefix = format!("{run_id}-r");
    let mut rounds = Vec::new();
    for path in workspace.files(&directory)? {
        let Some(name) = path.rsplit('/').next() else {
            continue;
        };
        let Some(middle) = name
            .strip_prefix(&prefix)
            .and_then(|rest| rest.strip_suffix(".md"))
        else {
            continue;
        };
        let Ok(round) = middle.parse::<u32>() else {
            continue;
        };
        rounds.push(ReviewRound {
            round,
            path: path.clone(),
            text: workspace.read(&path)?,
        });
    }
    rounds.sort_by_key(|round| round.round);
    Ok(rounds)
}

fn disposition<'a>(
    dispositions: &'a [Disposition],
    round: u32,
    issue_id: &str,
) -> Option<&'a Disposition> {
    dispositions
        .iter()
        .find(|item| item.round == round && item.issue_id == issue_id)
}

/// 逐项判断问题是否已解除。返回（未解除的问题 ID，说明）。
pub fn unresolved_issues(
    rounds: &[ReviewRound],
    dispositions: &[Disposition],
) -> Vec<(String, String)> {
    let mut unresolved = Vec::new();
    for round in rounds {
        for issue in parse_review_issues(&round.text) {
            let key = format!("r{}/{}", round.round, issue.id);
            if issue.severity == "minor" {
                // 轻微项须「明确去向」：有处置即可，不阻断通过；没有处置只提示。
                continue;
            }
            match disposition(dispositions, round.round, &issue.id) {
                None => unresolved.push((key, "没有作者处置".into())),
                Some(item) if item.kind == "fixed" => {
                    if item.evidence.is_empty() {
                        unresolved.push((key, "fixed 未附复验证据".into()));
                    }
                }
                Some(item) if item.kind == "to_decision" => {
                    unresolved.push((key, format!("已转决策待解决：{}", item.detail)));
                }
                Some(item) if item.kind == "rebutted" => {
                    unresolved.push((key, "作者反驳需独立复核或人裁定".into()));
                }
                Some(_) => unresolved.push((key, "处置无效".into())),
            }
        }
    }
    unresolved
}

/// 06 起强制的本轮评审关卡。05c 的收尾门禁在报告校验之后调用。
pub fn gate(workspace: &Workspace, task: &Task, report_text: &str) -> StudioResult<()> {
    let run_id = crate::workflow_autopilot::run_id_of(task);
    let rounds = review_rounds(workspace, run_id)?;
    if rounds.is_empty() {
        return Err(StudioError::new(
            "AUTOPILOT_REVIEW_MISSING",
            run_id,
            "本轮尚无独立评审原件（artifacts/reviews/<run_id>-r1.md，template: review-report）",
        ));
    }
    let max_round = rounds.iter().map(|item| item.round).max().unwrap_or(0);
    if max_round > 2 {
        return Err(StudioError::new(
            "AUTOPILOT_REVIEW_ROUND_LIMIT",
            format!("{run_id}: r{max_round}"),
            "最多两轮独立评审；仍有争议交给人裁定，不得循环发起第三轮",
        ));
    }
    for round in &rounds {
        let issues = validate_review_report_for(&round.text, run_id, Some(round.round));
        if !issues.is_empty() {
            return Err(StudioError::new(
                "AUTOPILOT_REVIEW_INVALID",
                format!("{}：{}", round.path, issues.join("；")),
                "评审原件须使用 template: review-report 四节结构，run_id/round 与文件名一致，问题逐项给 severity 与依据",
            ));
        }
    }
    if max_round >= 2 && !rounds.iter().any(|item| item.round == 1) {
        return Err(StudioError::new(
            "AUTOPILOT_REVIEW_INVALID",
            format!("{run_id}: 缺第 1 轮原件"),
            "评审轮次须从 r1 起连续",
        ));
    }
    let dispositions = parse_dispositions(report_text);
    let unresolved = unresolved_issues(&rounds, &dispositions);
    if !unresolved.is_empty() {
        let detail = unresolved
            .iter()
            .map(|(id, why)| format!("{id}（{why}）"))
            .collect::<Vec<_>>()
            .join("；");
        let code = if max_round >= 2 {
            "AUTOPILOT_REVIEW_ESCALATED"
        } else {
            "AUTOPILOT_REVIEW_UNRESOLVED"
        };
        return Err(StudioError::new(
            code,
            detail,
            if max_round >= 2 {
                "两轮评审已用完仍有未结问题：交给人裁定，不得继续发起第三轮"
            } else {
                "逐项在 run-report 的「评审结论」一节回写处置：fixed + evidence / to_decision: <card_id> / rebutted: <理由>"
            },
        ));
    }
    Ok(())
}

pub fn view(workspace: &Workspace, task: &Task) -> serde_json::Value {
    let run_id = crate::workflow_autopilot::run_id_of(task);
    let Ok(rounds) = review_rounds(workspace, run_id) else {
        return serde_json::json!({"state": "error"});
    };
    if rounds.is_empty() {
        return serde_json::json!({"state": "missing", "rounds": []});
    }
    let mut invalid = Vec::new();
    for round in &rounds {
        invalid.extend(validate_review_report_for(
            &round.text,
            run_id,
            Some(round.round),
        ));
    }
    let issues: Vec<ReviewIssue> = rounds
        .iter()
        .flat_map(|round| parse_review_issues(&round.text))
        .collect();
    serde_json::json!({
        "state": if invalid.is_empty() { "recorded" } else { "invalid" },
        "rounds": rounds.iter().map(|item| item.round).collect::<Vec<_>>(),
        "issue_count": issues.len(),
        "invalid": invalid,
    })
}

/// changes_prepare 的 artifacts 入口对评审原件的校验：结构/轮次 + 历史原件不可覆盖。
pub fn guard_artifact_change(
    workspace: &Workspace,
    artifact: &crate::contracts::FileChange,
) -> StudioResult<()> {
    let stem = artifact
        .path
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .trim_end_matches(".md");
    let Some((run_id, round_text)) = stem.rsplit_once("-r") else {
        return Err(StudioError::new(
            "AUTOPILOT_REVIEW_INVALID",
            artifact.path.clone(),
            "评审原件文件名须为 <run_id>-r<n>.md",
        ));
    };
    let issues =
        validate_review_report_for(&artifact.content, run_id, round_text.parse::<u32>().ok());
    if !issues.is_empty() {
        return Err(StudioError::new(
            "AUTOPILOT_REVIEW_INVALID",
            format!("{}：{}", artifact.path, issues.join("；")),
            "评审原件须用 template: review-report 四节结构，run_id/round 与文件名一致，问题逐项给 severity 与依据",
        ));
    }
    if artifact.deleted
        || (workspace.exists(&artifact.path)?
            && workspace.read(&artifact.path)? != artifact.content)
    {
        return Err(StudioError::new(
            "REVIEW_IMMUTABLE",
            artifact.path.clone(),
            "评审原件不可覆盖或删除；作者只能在 run-report 的评审结论一节逐项答复",
        ));
    }
    Ok(())
}
