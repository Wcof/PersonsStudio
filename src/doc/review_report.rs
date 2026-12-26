//! v5.2 DSH-06：独立评审报告的最小结构校验。
pub fn validate_review_report_text(text: &str) -> Vec<String> {
    let mut issues = Vec::new();
    if super::document_template(text).as_deref() != Some("review-report") {
        issues.push("template 必须是 review-report".into());
    }
    for section in [
        "评审范围与版本",
        "关键预期与反例",
        "问题",
        "已审范围、限制与结果",
    ] {
        if !text
            .lines()
            .any(|line| line.trim_start_matches('#').trim().starts_with(section))
        {
            issues.push(format!("缺少章节：{section}"));
        }
    }
    issues
}
