//! v5.2 DSH-05b：自主交付 run-report 的集中解析与结构校验。

pub const RUN_REPORT_SECTIONS: [&str; 6] = [
    "本轮结论",
    "交付物清单",
    "待你拍板",
    "不确定清单",
    "评审结论",
    "自检结果",
];

pub fn validate_run_report_text(text: &str) -> Vec<String> {
    let mut issues = Vec::new();
    let template = super::document_template(text);
    if template.as_deref() != Some("run-report") {
        issues.push("template 必须是 run-report".into());
    }
    for section in RUN_REPORT_SECTIONS {
        if !text
            .lines()
            .any(|line| line.trim_start_matches('#').trim().starts_with(section))
        {
            issues.push(format!("缺少章节：{section}"));
        }
    }
    issues
}

pub fn run_report_path(workspace: &crate::workspace::Workspace, run_id: &str) -> String {
    workspace.data_path(&format!("deliveries/{run_id}.md"))
}
