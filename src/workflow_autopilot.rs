//! v5.2 DSH-05c：自主交付 task_finish 的领域收尾关卡。

use crate::{
    contracts::{StudioError, StudioResult},
    workflow::Task,
    workspace::Workspace,
};

pub fn finish_gates(workspace: &Workspace, task: &Task) -> StudioResult<()> {
    if !task.contract.autopilot {
        return Ok(());
    }
    let run_id = task.contract.run_id.as_deref().unwrap_or(task.id.as_str());
    let path = crate::doc::run_report::run_report_path(workspace, run_id);
    if !workspace.exists(&path)? {
        return Err(StudioError::new(
            "AUTOPILOT_REPORT_MISSING",
            path.clone(),
            "自主交付收尾必须先在数据根的 deliveries/<run_id>.md 写 run-report（template: run-report）",
        ));
    }
    let issues = crate::doc::run_report::validate_run_report_text(&workspace.read(&path)?);
    if !issues.is_empty() {
        return Err(StudioError::new(
            "AUTOPILOT_REPORT_INVALID",
            issues.join("；"),
            "按 run-report 六节模板补齐本轮结论、交付物清单、待你拍板、不确定清单、评审结论、自检结果",
        ));
    }
    let inventory = crate::memory::records(workspace)?;
    let pending: Vec<String> = inventory
        .values()
        .filter_map(|hit| {
            hit.record
                .decision_card
                .as_ref()
                .filter(|card| card.needs_apply())
                .map(|_| hit.id.clone())
        })
        .collect();
    if !pending.is_empty() {
        return Err(StudioError::new(
            "AUTOPILOT_ANSWERS_UNAPPLIED",
            pending.join("、"),
            "先按 needs_apply 的已答卡写入 applied_at / applied_note 并复验，再 task_finish",
        ));
    }
    Ok(())
}
