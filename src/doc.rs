//! 契约 C：单源双读 PRD 引擎（Markdown ↔ M4 rule_contract + doc_read / doc_edit）。
//!
//! Markdown 是唯一内容源：带 `[R01]` 锚点的规则条款由解析器确定性投影为
//! verify_rule_contract 能直接核对的 8 字段 JSON；侧车只保存锁、历史与批注，永不写 artifacts。

use crate::{
    contracts::{ChangeSet, FileChange, StudioError, StudioResult, digest, validate_id},
    workspace::{Workspace, checked_path},
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_DOC_BYTES: u64 = 2 * 1024 * 1024;
const HISTORY_LIMIT: usize = 40;
const CHECKPOINT_LIMIT: usize = 16;
const MAX_BATCH: usize = 32;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn invalid(message: impl Into<String>, action: &str) -> StudioError {
    StudioError::new("INVALID_INPUT", message, action)
}

fn norm(path: &str) -> String {
    path.replace('\\', "/")
}

fn checked_doc(root: &Path, path: &str) -> StudioResult<PathBuf> {
    if path.is_empty() || path.len() > 2048 || path.contains('\0') {
        return Err(StudioError::new(
            "PATH_REJECTED",
            path,
            "使用工作区内相对 Markdown 路径",
        ));
    }
    let file = checked_path(root, &norm(path))?;
    if file
        .extension()
        .and_then(|ext| ext.to_str())
        .is_none_or(|ext| !ext.eq_ignore_ascii_case("md"))
    {
        return Err(StudioError::new(
            "PATH_REJECTED",
            path,
            "doc_read/doc_edit 只接受 .md 文件",
        ));
    }
    let metadata = fs::metadata(&file)?;
    if !metadata.is_file() || metadata.len() > MAX_DOC_BYTES {
        return Err(StudioError::new("SIZE_LIMIT", path, "单文件上限 2 MiB"));
    }
    Ok(file)
}

fn read_doc_text(root: &Path, path: &str) -> StudioResult<(String, String)> {
    let file = checked_doc(root, path)?;
    let bytes = fs::read(&file)?;
    let text = String::from_utf8(bytes.clone())
        .map_err(|_| StudioError::new("INVALID_ENCODING", path, "PRD 必须是 UTF-8 文本"))?;
    Ok((text, digest(&bytes)))
}

fn sidecar_path(path: &str) -> String {
    format!(".pm-studio/docs/{}", &digest(norm(path).as_bytes())[..20])
}

pub(crate) fn history_path(path: &str) -> String {
    format!("{}/history.json", sidecar_path(path))
}

fn sidecar_dir(root: &Path, path: &str) -> StudioResult<PathBuf> {
    checked_path(root, &sidecar_path(path))
}

fn load_sidecar_json(dir: &Path, name: &str, default: Value) -> StudioResult<Value> {
    let path = dir.join(name);
    if !path.is_file() {
        return Ok(default);
    }
    let bytes = fs::read(&path)?;
    if bytes.len() > 8 * 1024 * 1024 {
        return Err(StudioError::new("SIZE_LIMIT", name, "侧车文件过大"));
    }
    Ok(serde_json::from_slice(&bytes)?)
}

fn save_sidecar_json(dir: &Path, name: &str, value: &Value) -> StudioResult<()> {
    fs::create_dir_all(dir)?;
    let path = dir.join(name);
    let temporary = dir.join(format!(".doc-sidecar-{name}-{}", now_ms()));
    let bytes = serde_json::to_vec_pretty(value)?;
    fs::write(&temporary, &bytes)?;
    fs::rename(&temporary, &path)?;
    Ok(())
}

// ─────────────────────────── Markdown parser ───────────────────────────

#[derive(Debug, Clone)]
struct ParsedSection {
    anchor: String,
    explicit: bool,
    level: usize,
    title: String,
    start: usize, // 0-based line index, inclusive
    end: usize,   // 0-based line index, exclusive
    parent: Option<usize>,
    locked: bool,
    effective_locked: bool,
    is_rule: bool,
    rule_status: Option<String>,
    rule: Option<Value>,
}

#[derive(Debug, Clone)]
struct ParsedDoc {
    lines: Vec<String>,
    frontmatter: Value,
    sections: Vec<ParsedSection>,
    rules: Vec<Value>,
    diagnostics: Vec<Value>,
}

fn parse_frontmatter(lines: &[String]) -> (Value, usize) {
    if lines
        .first()
        .is_some_and(|line| line.trim_end_matches('\r').trim() == "---")
    {
        for index in 1..lines.len() {
            if lines[index].trim_end_matches('\r').trim() == "---" {
                let raw = lines[1..index].join("\n");
                let value = serde_yaml_ng::from_str::<Value>(&raw).unwrap_or(Value::Null);
                let front = if value.is_object() { value } else { json!({}) };
                return (front, index + 1);
            }
        }
    }
    (json!({}), 0)
}

fn heading_parts(line: &str) -> Option<(usize, String)> {
    let line = line.trim_end_matches('\r').trim_start();
    let hashes = line.chars().take_while(|c| *c == '#').count();
    if hashes == 0 || hashes > 6 {
        return None;
    }
    if line.len() == hashes
        || !line
            .as_bytes()
            .get(hashes)
            .is_some_and(u8::is_ascii_whitespace)
    {
        return None;
    }
    Some((hashes, line[hashes..].trim().to_owned()))
}

fn split_anchor(raw: &str) -> (Option<String>, String) {
    let Some(open) = raw.find('[') else {
        return (None, raw.to_owned());
    };
    let Some(close_rel) = raw[open + 1..].find(']') else {
        return (None, raw.to_owned());
    };
    let inside = &raw[open + 1..open + 1 + close_rel];
    if !inside.is_empty()
        && inside.len() <= 100
        && inside
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        let mut rest = String::new();
        rest.push_str(&raw[..open]);
        rest.push_str(&raw[open + 1 + close_rel + 1..]);
        (Some(inside.to_owned()), rest)
    } else {
        (None, raw.to_owned())
    }
}

fn parse_rule_fields(lines: &[String], start: usize, end: usize) -> Option<Map<String, Value>> {
    let mut fields = Map::new();
    for line in lines.iter().take(end).skip(start) {
        let trimmed = line.trim_start();
        let Some(content) = trimmed
            .strip_prefix("- ")
            .or_else(|| trimmed.strip_prefix("* "))
        else {
            continue;
        };
        let content = content.trim_start();
        let (key, value) = if let Some(rest) = content.strip_prefix("**") {
            let Some(end_marker) = rest.find("**") else {
                continue;
            };
            let key = rest[..end_marker].trim();
            let after = rest[end_marker + 2..].trim_start();
            let Some(value) = after.strip_prefix(':').or_else(|| after.strip_prefix('：')) else {
                continue;
            };
            (key.to_owned(), value.trim().to_owned())
        } else if let Some(index) = content.find([':', '：']) {
            (
                content[..index].trim().to_owned(),
                content[index
                    + content[index..]
                        .chars()
                        .next()
                        .map(char::len_utf8)
                        .unwrap_or(1)..]
                    .trim()
                    .to_owned(),
            )
        } else {
            continue;
        };
        let key = key.to_ascii_lowercase();
        if matches!(
            key.as_str(),
            "status" | "source_refs" | "actor" | "precondition" | "decision" | "effect" | "failure"
        ) {
            fields.insert(key, Value::String(value));
        }
    }
    (!fields.is_empty()).then_some(fields)
}

#[allow(clippy::needless_range_loop)]
fn parse_doc(text: &str) -> ParsedDoc {
    let lines: Vec<String> = text.split('\n').map(str::to_owned).collect();
    let (frontmatter, body_start) = parse_frontmatter(&lines);
    let mut sections: Vec<ParsedSection> = Vec::new();
    let mut stack: Vec<usize> = Vec::new();
    let mut fence = false;
    for index in body_start..lines.len() {
        let rawline = lines[index].trim_end_matches('\r');
        let trimmed = rawline.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            fence = !fence;
            continue;
        }
        if fence {
            continue;
        }
        let Some((level, raw)) = heading_parts(&lines[index]) else {
            continue;
        };
        let (explicit_anchor, after_anchor) = split_anchor(&raw);
        let locked = after_anchor.contains("<!-- pm:locked -->");
        let title = after_anchor
            .replace("<!-- pm:locked -->", "")
            .trim()
            .trim_end_matches('#')
            .trim()
            .to_owned();
        while stack
            .last()
            .is_some_and(|last| sections[*last].level >= level)
        {
            stack.pop();
        }
        let parent = stack.last().copied();
        let index_section = sections.len();
        sections.push(ParsedSection {
            anchor: explicit_anchor.clone().unwrap_or_default(),
            explicit: explicit_anchor.is_some(),
            level,
            title: if title.is_empty() {
                "未命名章节".to_owned()
            } else {
                title
            },
            start: index,
            end: lines.len(),
            parent,
            locked,
            effective_locked: locked,
            is_rule: false,
            rule_status: None,
            rule: None,
        });
        stack.push(index_section);
    }
    for index in 0..sections.len() {
        let mut end = lines.len();
        for next in index + 1..sections.len() {
            if sections[next].level <= sections[index].level {
                end = sections[next].start;
                break;
            }
        }
        sections[index].end = end;
        sections[index].effective_locked = sections[index].locked;
    }
    // 两遍只读 `.locked` 计算 effective_locked：
    // 1) 向下传播：祖先带锁 → 所有子孙受保护（不误锁兄弟章节）；
    // 2) 向上传播：子孙带锁 → 祖先不可整段替换或删除。
    for index in 0..sections.len() {
        let mut ancestor = sections[index].parent;
        while let Some(parent) = ancestor {
            if sections[parent].locked {
                sections[index].effective_locked = true;
                break;
            }
            ancestor = sections[parent].parent;
        }
    }
    for index in 0..sections.len() {
        if sections[index].locked {
            let mut ancestor = sections[index].parent;
            while let Some(parent) = ancestor {
                sections[parent].effective_locked = true;
                ancestor = sections[parent].parent;
            }
        }
    }
    let mut used_anchor: BTreeSet<String> = BTreeSet::new();
    let mut paths = vec!["".to_owned(); sections.len()];
    for index in 0..sections.len() {
        let mut titles = vec![sections[index].title.clone()];
        let mut parent = sections[index].parent;
        while let Some(up) = parent {
            titles.push(sections[up].title.clone());
            parent = sections[up].parent;
        }
        titles.reverse();
        paths[index] = titles.join(" / ");
        if !sections[index].explicit {
            let mut base = format!("sec-{}", &digest(paths[index].as_bytes())[..10]);
            let mut attempt = 1;
            while used_anchor.contains(&base) {
                attempt += 1;
                base = format!("sec-{}-{attempt}", &digest(paths[index].as_bytes())[..10]);
            }
            sections[index].anchor = base;
        }
        used_anchor.insert(sections[index].anchor.clone());
    }
    let required = [
        "status",
        "source_refs",
        "actor",
        "precondition",
        "decision",
        "effect",
        "failure",
    ];
    let mut diagnostics: Vec<Value> = Vec::new();
    let mut rules: Vec<Value> = Vec::new();
    let mut seen: BTreeMap<String, usize> = BTreeMap::new();
    for index in 0..sections.len() {
        if !sections[index].explicit {
            continue;
        }
        let fields = parse_rule_fields(&lines, sections[index].start + 1, sections[index].end);
        let Some(fields) = fields else { continue };
        sections[index].is_rule = true;
        let rule_id = sections[index].anchor.clone();
        if seen.insert(rule_id.clone(), index).is_some() {
            diagnostics.push(json!({
                "code": "DUPLICATE_RULE_ID", "rule_id": rule_id,
                "message": format!("重复的业务规则 ID：[{rule_id}]"),
                "line": sections[index].start + 1,
            }));
        }
        for field in required {
            if !fields.contains_key(field) {
                diagnostics.push(json!({
                    "code": "MISSING_RULE_FIELD", "rule_id": rule_id, "field": field,
                    "message": format!("规则 [{rule_id}] 缺少必填字段 {field}"),
                    "line": sections[index].start + 1,
                }));
            }
        }
        let status = fields
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();
        sections[index].rule_status = Some(status.clone());
        if !["decided", "assumed", "unresolved"].contains(&status.as_str()) {
            diagnostics.push(json!({
                "code": "INVALID_RULE_STATUS", "rule_id": rule_id,
                "message": format!("规则 [{rule_id}] status 必须是 decided | assumed | unresolved"),
                "line": sections[index].start + 1,
            }));
            continue;
        }
        if required.iter().any(|field| !fields.contains_key(*field)) {
            continue;
        }
        if status == "unresolved" {
            diagnostics.push(json!({
                "code": "UNRESOLVED_RULE", "rule_id": rule_id, "severity": "warning",
                "message": format!("规则 [{rule_id}] 状态为 unresolved，进入 M4 交付前需人工拍板"),
                "line": sections[index].start + 1,
            }));
        }
        let source_refs = fields["source_refs"]
            .as_str()
            .unwrap_or("")
            .split([',', '，', '、'])
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(|text| Value::String(text.to_owned()))
            .collect::<Vec<_>>();
        let value = json!({
            "id": rule_id,
            "source_refs": source_refs,
            "decision": fields["decision"],
            "status": status,
            "actor": fields["actor"],
            "precondition": fields["precondition"],
            "effect": fields["effect"],
            "failure": fields["failure"],
        });
        sections[index].rule = Some(value.clone());
        rules.push(value);
    }
    ParsedDoc {
        lines,
        frontmatter,
        sections,
        rules,
        diagnostics,
    }
}

/// 读取 PRD frontmatter 的显式轻量模板名；缺省时返回 None（历史文档保持宽容）。
pub fn document_template(text: &str) -> Option<String> {
    parse_doc(text)
        .frontmatter
        .get("template")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

/// 显式标准 PRD 模板的 A 面结构体检：既有规则字段诊断 + 画板绑定完整度。
pub fn template_prd_diagnostics(
    workspace: &crate::workspace::Workspace,
    path: &str,
) -> StudioResult<Vec<Value>> {
    let text = workspace.read(path)?;
    let doc = parse_doc(&text);
    let mut diagnostics = doc.diagnostics.clone();
    if matches!(
        document_template(&text).as_deref(),
        Some("prd-feature" | "prd-full")
    ) {
        diagnostics.extend(crate::delivery::prd_template_diagnostics(workspace, path)?);
    }
    Ok(diagnostics)
}

pub fn template_prd_diagnostics_with_extra(
    workspace: &crate::workspace::Workspace,
    path: &str,
    extra: &crate::delivery::ArtifactManifest,
) -> StudioResult<Vec<Value>> {
    let text = workspace.read(path)?;
    let doc = parse_doc(&text);
    let mut diagnostics = doc.diagnostics.clone();
    if matches!(
        document_template(&text).as_deref(),
        Some("prd-feature" | "prd-full")
    ) {
        diagnostics.extend(crate::delivery::prd_template_diagnostics_with_extra(
            workspace, path, extra,
        )?);
    }
    Ok(diagnostics)
}

/// 提取 `<!-- pm:board=<file>.html -->` 显式画板绑定（只读注释，不触碰正文）。
pub fn board_bindings(text: &str) -> Vec<String> {
    let mut bindings = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("<!--") {
        let after = &rest[start + 4..];
        let Some(end) = after.find("-->") else { break };
        let comment = &after[..end];
        if let Some(index) = comment.find("pm:board") {
            let tail = &comment[index + "pm:board".len()..];
            if let Some(equal) = tail.find('=') {
                let value = tail[equal + 1..]
                    .split_whitespace()
                    .next()
                    .unwrap_or("")
                    .trim_matches(|character| character == '"' || character == '\'')
                    .trim_start_matches("./")
                    .to_ascii_lowercase();
                if !value.is_empty() {
                    bindings.push(value);
                }
            }
        }
        rest = &after[end + 3..];
    }
    bindings
}

// ─────────────────── 单源用户故事 × 多端功能清单 / Mermaid 流程图 ───────────────────

fn header_key(value: &str) -> String {
    value
        .chars()
        .filter(|character| {
            !character.is_whitespace() && !matches!(character, '（' | '）' | '(' | ')' | '：' | ':')
        })
        .collect::<String>()
        .to_lowercase()
}

fn column_index(headers: &[String], aliases: &[&str]) -> Option<usize> {
    let keys = headers
        .iter()
        .map(|header| header_key(header))
        .collect::<Vec<_>>();
    for alias in aliases {
        if let Some(index) = keys.iter().position(|key| key == alias) {
            return Some(index);
        }
    }
    for alias in aliases {
        if let Some(index) = keys.iter().position(|key| key.contains(alias)) {
            return Some(index);
        }
    }
    None
}

fn normalize_platform(value: &str) -> String {
    match value.trim().to_ascii_lowercase().as_str() {
        "web" | "desktop" => "Web".to_owned(),
        "h5" => "H5".to_owned(),
        "小程序" => "小程序".to_owned(),
        "app" => "App".to_owned(),
        "客户端" => "客户端".to_owned(),
        "shared" | "通用" => "通用".to_owned(),
        _ => value.trim().to_owned(),
    }
}

fn split_link_values(value: &str) -> Vec<String> {
    value
        .split([',', '，', '、'])
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(str::to_owned)
        .collect()
}

fn dependency_ref(value: &str) -> Value {
    let value = value.trim();
    if let Some((platform, feature_id)) = value.split_once(':') {
        json!({
            "platform": normalize_platform(platform),
            "feature_id": feature_id.trim(),
        })
    } else {
        json!({"platform": "", "feature_id": value})
    }
}

fn parse_feature_links(raw: &str) -> Value {
    let mut stories: Vec<String> = Vec::new();
    let mut boards: Vec<String> = Vec::new();
    let mut rules: Vec<String> = Vec::new();
    let mut prd_anchors: Vec<String> = Vec::new();
    let mut prev: Vec<Value> = Vec::new();
    let mut next: Vec<Value> = Vec::new();
    for chunk in raw.split([';', '；']) {
        for token in chunk.split_whitespace() {
            let Some((key, value)) = token.split_once(':') else {
                continue;
            };
            let key = key.trim().to_ascii_lowercase();
            match key.as_str() {
                "story" | "stories" => {
                    for item in split_link_values(value) {
                        if !stories.iter().any(|old| old.eq_ignore_ascii_case(&item)) {
                            stories.push(item);
                        }
                    }
                }
                "board" | "boards" => {
                    for item in split_link_values(value) {
                        let board = normalize_board_token(&item);
                        if !board.is_empty() && !boards.contains(&board) {
                            boards.push(board);
                        }
                    }
                }
                "rule" | "rules" => {
                    for item in split_link_values(value) {
                        if !rules.iter().any(|old| old.eq_ignore_ascii_case(&item)) {
                            rules.push(item);
                        }
                    }
                }
                "prd" | "anchor" | "anchors" => {
                    for item in split_link_values(value) {
                        let anchor = item.trim_start_matches('#').to_owned();
                        if !anchor.is_empty() && !prd_anchors.contains(&anchor) {
                            prd_anchors.push(anchor);
                        }
                    }
                }
                "prev" => {
                    for item in split_link_values(value) {
                        prev.push(dependency_ref(&item));
                    }
                }
                "next" => {
                    for item in split_link_values(value) {
                        next.push(dependency_ref(&item));
                    }
                }
                _ => {}
            }
        }
    }
    json!({
        "stories": stories,
        "boards": boards,
        "rules": rules,
        "prd_anchors": prd_anchors,
        "prev": prev,
        "next": next,
    })
}

#[derive(Debug, Default)]
struct FeatureTableDoc {
    stories: Vec<Value>,
    features: Vec<Value>,
    story_columns: Value,
    feature_columns: Value,
}

fn table_cell(row: &[String], index: Option<usize>) -> String {
    index
        .and_then(|index| row.get(index))
        .map(|value| value.trim().to_owned())
        .unwrap_or_default()
}

fn parse_feature_tables(doc: &ParsedDoc) -> FeatureTableDoc {
    let mut out = FeatureTableDoc::default();
    let mut story_columns_done = false;
    let mut feature_columns_done = false;
    let mut seen_block_starts: BTreeSet<usize> = BTreeSet::new();
    for section_index in 0..doc.sections.len() {
        let blocks = find_tables(doc, section_index);
        for block in blocks {
            if !seen_block_starts.insert(block.start) {
                continue;
            }
            let owner = (0..doc.sections.len())
                .filter(|index| {
                    doc.sections[*index].start <= block.start
                        && block.start < doc.sections[*index].end
                })
                .max_by_key(|index| doc.sections[*index].start)
                .unwrap_or(section_index);
            let table_index = find_tables(doc, owner)
                .iter()
                .position(|candidate| candidate.start == block.start)
                .unwrap_or(0);
            let anchor = doc.sections[owner].anchor.clone();
            let joined = block
                .header
                .iter()
                .map(|header| header_key(header))
                .collect::<Vec<_>>()
                .join("|");
            let is_story = joined.contains("用户故事")
                || joined.contains("验收标准")
                || joined.contains("userstory");
            let is_feature =
                joined.contains("端") || joined.contains("平台") || joined.contains("platform");
            if is_story && !story_columns_done {
                let ids = column_index(&block.header, &["故事id", "storyid", "故事编号", "story"]);
                let role = column_index(&block.header, &["角色", "role", "用户角色"]);
                let story = column_index(
                    &block.header,
                    &["用户故事", "userstory", "故事描述", "storytext"],
                );
                let acceptance = column_index(
                    &block.header,
                    &["验收标准ac", "验收标准", "acceptancecriteria", "ac"],
                );
                let priority = column_index(&block.header, &["优先级", "priority"]);
                let status = column_index(&block.header, &["状态", "status"]);
                out.story_columns = json!({
                    "id": ids, "role": role, "story": story,
                    "acceptance_criteria": acceptance, "priority": priority, "status": status,
                });
                story_columns_done = true;
                for (row_index, row) in block.rows.iter().enumerate() {
                    let id = table_cell(row, ids);
                    if id.is_empty() {
                        continue;
                    }
                    out.stories.push(json!({
                        "id": id,
                        "role": table_cell(row, role),
                        "story": table_cell(row, story),
                        "acceptance_criteria": table_cell(row, acceptance),
                        "priority": table_cell(row, priority),
                        "status": table_cell(row, status),
                        "feature_ids": [],
                        "row_index": row_index,
                        "table_index": table_index,
                        "anchor": anchor.clone(),
                    }));
                }
            }
            if is_feature
                && !is_story
                && !feature_columns_done
                && (joined.contains("功能") || joined.contains("feature"))
            {
                let ids = column_index(&block.header, &["id", "功能id", "featureid", "编号"]);
                let platform = column_index(&block.header, &["端", "终端", "平台", "platform"]);
                let module = column_index(&block.header, &["模块", "module"]);
                let name = column_index(
                    &block.header,
                    &["功能/子功能", "功能子功能", "功能", "feature", "子功能"],
                );
                let description = column_index(
                    &block.header,
                    &["一句话说明", "一句话描述", "说明", "描述", "description"],
                );
                let priority = column_index(&block.header, &["优先级", "priority"]);
                let links = column_index(
                    &block.header,
                    &["关联", "关联性", "关联关系", "links", "link"],
                );
                let status = column_index(&block.header, &["状态", "status"]);
                out.feature_columns = json!({
                    "id": ids, "platform": platform, "module": module, "name": name,
                    "description": description, "priority": priority, "links": links,
                    "status": status,
                });
                feature_columns_done = true;
                for (row_index, row) in block.rows.iter().enumerate() {
                    let id = table_cell(row, ids);
                    if id.is_empty() {
                        continue;
                    }
                    let module_value = table_cell(row, module);
                    let module_path = module_value
                        .split(['/', '／', '>'])
                        .map(str::trim)
                        .filter(|item| !item.is_empty())
                        .map(|item| Value::String(item.to_owned()))
                        .collect::<Vec<_>>();
                    let parent_id = id
                        .rsplit_once('.')
                        .map(|(parent, _)| parent.to_owned())
                        .unwrap_or_default();
                    out.features.push(json!({
                        "id": id,
                        "platform": normalize_platform(&table_cell(row, platform)),
                        "module": module_value,
                        "module_path": module_path,
                        "name": table_cell(row, name),
                        "description": table_cell(row, description),
                        "priority": table_cell(row, priority),
                        "status": table_cell(row, status),
                        "links": parse_feature_links(&table_cell(row, links)),
                        "is_subfeature": !parent_id.is_empty(),
                        "parent_id": if parent_id.is_empty() { Value::Null } else { json!(parent_id) },
                        "row_index": row_index,
                        "table_index": table_index,
                        "anchor": anchor.clone(),
                    }));
                }
            }
        }
    }
    if out.story_columns.is_null() {
        out.story_columns = json!({});
    }
    if out.feature_columns.is_null() {
        out.feature_columns = json!({});
    }
    let mut by_story: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for feature in &out.features {
        if let Some(stories) = feature["links"]["stories"].as_array() {
            for story in stories {
                if let Some(story_id) = story.as_str() {
                    by_story
                        .entry(story_id.to_ascii_uppercase())
                        .or_default()
                        .push(feature["id"].as_str().unwrap_or("").to_owned());
                }
            }
        }
    }
    for story in &mut out.stories {
        let key = story["id"].as_str().unwrap_or("").to_ascii_uppercase();
        story["feature_ids"] = json!(by_story.get(&key).cloned().unwrap_or_default());
    }
    out
}

fn feature_platform_totals(features: &[Value]) -> Value {
    let mut totals: BTreeMap<String, u64> = BTreeMap::new();
    for feature in features {
        let platform = feature["platform"].as_str().unwrap_or("未分类").to_owned();
        *totals.entry(platform).or_insert(0) += 1;
    }
    Value::Object(
        totals
            .into_iter()
            .map(|(key, value)| (key, Value::from(value)))
            .collect(),
    )
}

fn feature_matches_filter(feature: &Value, input: &DocReadInput) -> bool {
    if let Some(feature_id) = input.feature_id.as_deref()
        && !feature["id"]
            .as_str()
            .is_some_and(|value| value.eq_ignore_ascii_case(feature_id.trim()))
    {
        return false;
    }
    if let Some(story_id) = input.story_id.as_deref()
        && !feature["links"]["stories"].as_array().is_some_and(|items| {
            items.iter().any(|item| {
                item.as_str()
                    .is_some_and(|value| value.eq_ignore_ascii_case(story_id.trim()))
            })
        })
    {
        return false;
    }
    if let Some(platform) = input.platform.as_deref() {
        let wanted = normalize_platform(platform);
        let actual = feature["platform"].as_str().unwrap_or("");
        let shared = actual == "通用";
        if !(actual == wanted
            || (shared && input.include_shared.unwrap_or(true) && wanted != "通用"))
        {
            return false;
        }
    }
    if let Some(module) = input.module.as_deref() {
        let wanted = module.trim().to_lowercase();
        if !wanted.is_empty() {
            let haystack = feature["module"].as_str().unwrap_or("").to_lowercase();
            if !haystack.contains(&wanted) {
                return false;
            }
        }
    }
    if let Some(priority) = input.priority.as_deref()
        && !feature["priority"]
            .as_str()
            .is_some_and(|value| value.eq_ignore_ascii_case(priority.trim()))
    {
        return false;
    }
    true
}

fn doc_read_features(
    path: &str,
    file_digest: &str,
    doc: &ParsedDoc,
    input: &DocReadInput,
) -> Value {
    let parsed = parse_feature_tables(doc);
    let all_features = parsed.features;
    let all_stories = parsed.stories;
    let total_stories = all_stories.len();
    let total_features = all_features.len();
    let feature_table_index = all_features
        .first()
        .and_then(|feature| feature["table_index"].as_u64())
        .unwrap_or(0);
    let story_table_index = all_stories
        .first()
        .and_then(|story| story["table_index"].as_u64())
        .unwrap_or(0);
    let feature_anchor = all_features
        .first()
        .and_then(|feature| feature["anchor"].as_str())
        .unwrap_or("")
        .to_owned();
    let story_anchor = all_stories
        .first()
        .and_then(|story| story["anchor"].as_str())
        .unwrap_or("")
        .to_owned();
    let features = all_features
        .iter()
        .filter(|feature| feature_matches_filter(feature, input))
        .cloned()
        .collect::<Vec<_>>();
    let matched_ids = features
        .iter()
        .filter_map(|feature| feature["id"].as_str().map(|id| id.to_ascii_uppercase()))
        .collect::<BTreeSet<_>>();
    let stories = all_stories
        .into_iter()
        .filter(|story| {
            if let Some(story_id) = input.story_id.as_deref() {
                return story["id"]
                    .as_str()
                    .is_some_and(|value| value.eq_ignore_ascii_case(story_id.trim()));
            }
            if input.platform.is_some() || input.module.is_some() || input.priority.is_some() {
                return story["feature_ids"].as_array().is_some_and(|ids| {
                    ids.iter().any(|id| {
                        id.as_str()
                            .is_some_and(|value| matched_ids.contains(&value.to_ascii_uppercase()))
                    })
                });
            }
            true
        })
        .map(|mut story| {
            let matched = story["feature_ids"]
                .as_array()
                .map(|ids| {
                    ids.iter()
                        .filter(|id| {
                            id.as_str().is_some_and(|value| {
                                matched_ids.contains(&value.to_ascii_uppercase())
                            })
                        })
                        .cloned()
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            story["matched_feature_ids"] = json!(matched);
            story
        })
        .collect::<Vec<_>>();
    let mut modules = BTreeSet::new();
    let mut priorities = BTreeSet::new();
    for feature in &all_features {
        if let Some(module) = feature["module"].as_str()
            && !module.is_empty()
        {
            modules.insert(module.to_owned());
        }
        if let Some(priority) = feature["priority"].as_str()
            && !priority.is_empty()
        {
            priorities.insert(priority.to_owned());
        }
    }
    json!({
        "path": norm(path),
        "file_digest": file_digest,
        "mode": "features",
        "total_stories": total_stories,
        "total_features": total_features,
        "matched_features": features.len(),
        "by_platform": feature_platform_totals(&all_features),
        "modules": modules.into_iter().collect::<Vec<_>>(),
        "priorities": priorities.into_iter().collect::<Vec<_>>(),
        "stories": stories,
        "features": features,
        "columns": parsed.feature_columns,
        "story_columns": parsed.story_columns,
        "feature_table_index": feature_table_index,
        "story_table_index": story_table_index,
        "feature_anchor": feature_anchor,
        "story_anchor": story_anchor,
    })
}

/// `project_open` 的只读紧凑摘要：只返回计数与端分布，不含正文。
pub fn feature_list_summary(text: &str) -> Option<Value> {
    let doc = parse_doc(text);
    let parsed = parse_feature_tables(&doc);
    if parsed.stories.is_empty() && parsed.features.is_empty() {
        return None;
    }
    Some(json!({
        "total_stories": parsed.stories.len(),
        "total_features": parsed.features.len(),
        "by_platform": feature_platform_totals(&parsed.features),
    }))
}

/// frontmatter 的 doc_type（如 prd / feature-list / business-flow）。
pub fn document_doc_type(text: &str) -> Option<String> {
    parse_doc(text)
        .frontmatter
        .get("doc_type")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

fn mermaid_code_blocks(text: &str) -> Vec<(usize, usize, String)> {
    let lines = text.split('\n').collect::<Vec<_>>();
    let mut blocks = Vec::new();
    let mut index = 0usize;
    while index < lines.len() {
        let trimmed = lines[index].trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let fence = if trimmed.starts_with("```") {
                "```"
            } else {
                "~~~"
            };
            let info = trimmed
                .trim_start_matches(fence)
                .trim()
                .to_ascii_lowercase();
            if info.split_whitespace().next() == Some("mermaid") {
                let mut end = index + 1;
                while end < lines.len() && !lines[end].trim_start().starts_with(fence) {
                    end += 1;
                }
                if end < lines.len() {
                    blocks.push((index, end, lines[index + 1..end].join("\n")));
                    index = end + 1;
                    continue;
                }
            }
        }
        index += 1;
    }
    blocks
}

pub fn mermaid_block_count(text: &str) -> usize {
    mermaid_code_blocks(text).len()
}

fn comment_meta_values(text: &str, name: &str) -> Vec<String> {
    let needle = format!("pm:{name}=");
    let mut values = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("<!--") {
        let after = &rest[start + 4..];
        let Some(end) = after.find("-->") else { break };
        let comment = &after[..end];
        if let Some(position) = comment.find(&needle) {
            let tail = &comment[position + needle.len()..];
            let value = tail.split_whitespace().next().unwrap_or("");
            for item in value.split([',', '，', '、']) {
                let item = item
                    .trim()
                    .trim_matches(|character| character == '"' || character == '\'');
                if !item.is_empty() {
                    values.push(item.to_owned());
                }
            }
        }
        rest = &after[end + 3..];
    }
    values
}

fn flow_diagram_type(code: &str) -> (&'static str, &'static str) {
    let first = code
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && !line.starts_with("%%"))
        .unwrap_or("")
        .to_lowercase();
    if first.starts_with("flowchart") || first.starts_with("graph") {
        if code.to_lowercase().contains("subgraph") {
            ("swimlane", "泳道图")
        } else {
            ("flowchart", "业务流程图")
        }
    } else if first.starts_with("sequencediagram") {
        ("sequence", "时序图")
    } else if first.starts_with("statediagram") {
        ("state", "状态流转图")
    } else {
        ("unknown", "其他图")
    }
}

fn doc_read_flows(path: &str, file_digest: &str, text: &str, doc: &ParsedDoc) -> Value {
    let blocks = mermaid_code_blocks(text);
    let mut diagrams = Vec::new();
    for (index, (start, end, code)) in blocks.into_iter().enumerate() {
        let mut owner: Option<usize> = None;
        for (section_index, section) in doc.sections.iter().enumerate() {
            if section.start <= start
                && start < section.end
                && owner.is_none_or(|old| doc.sections[old].start < section.start)
            {
                owner = Some(section_index);
            }
        }
        let (title, anchor, heading_line, section_text_value) = match owner {
            Some(section_index) => (
                doc.sections[section_index].title.clone(),
                doc.sections[section_index].anchor.clone(),
                doc.sections[section_index].start + 1,
                section_text(doc, section_index),
            ),
            None => ("未命名流程图".to_owned(), String::new(), 0, String::new()),
        };
        let boards = comment_meta_values(&section_text_value, "boards")
            .into_iter()
            .chain(comment_meta_values(&section_text_value, "board"))
            .map(|board| normalize_board_token(&board))
            .filter(|board| !board.is_empty())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect::<Vec<_>>();
        let stories = comment_meta_values(&section_text_value, "stories")
            .into_iter()
            .chain(comment_meta_values(&section_text_value, "story"))
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect::<Vec<_>>();
        let (diagram_type, diagram_label) = flow_diagram_type(&code);
        diagrams.push(json!({
            "id": format!("flow-{}", index + 1),
            "index": index,
            "title": title,
            "anchor": anchor,
            "heading_line": heading_line,
            "line_start": start + 1,
            "line_end": end + 1,
            "diagram_type": diagram_type,
            "diagram_label": diagram_label,
            "code": code,
            "boards": boards,
            "stories": stories,
        }));
    }
    json!({
        "path": norm(path),
        "file_digest": file_digest,
        "mode": "flows",
        "total_diagrams": diagrams.len(),
        "diagrams": diagrams,
    })
}

fn section_text(doc: &ParsedDoc, index: usize) -> String {
    doc.lines[doc.sections[index].start..doc.sections[index].end].join("\n")
}

fn normalize_board_token(token: &str) -> String {
    let mut value = token
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim_start_matches("./")
        .to_ascii_lowercase();
    if !value.is_empty() && !value.contains('.') {
        value.push_str(".html");
    }
    value
}

fn requested_boards(input: &DocReadInput) -> StudioResult<Vec<String>> {
    let mut boards = Vec::new();
    if let Some(board) = input.board.as_deref() {
        let value = normalize_board_token(board);
        if !value.is_empty() {
            boards.push(value);
        }
    }
    if let Some(extra) = input.boards.as_ref() {
        for board in extra {
            let value = normalize_board_token(board);
            if !value.is_empty() && !boards.contains(&value) {
                boards.push(value);
            }
        }
    }
    if boards.len() > 16 {
        return Err(invalid("boards 最多 16 个", "按单页拆分查询"));
    }
    Ok(boards)
}

fn normalize_rule_token(token: &str) -> String {
    token
        .trim()
        .strip_prefix("rule:")
        .unwrap_or(token.trim())
        .to_ascii_lowercase()
}

fn rule_token_matches(rule_id: &str, token: &str) -> bool {
    let token = normalize_rule_token(token);
    let id = rule_id.to_ascii_lowercase();
    id == token || id.split('-').next() == Some(token.as_str())
}

fn contains_rule_token(text: &str, rule_id: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    let id = rule_id.to_ascii_lowercase();
    let short = id.split('-').next().unwrap_or(&id);
    [id.as_str(), short].into_iter().any(|token| {
        token.len() >= 3
            && lower.match_indices(token).any(|(start, _)| {
                let before = lower[..start].chars().next_back();
                let after = lower[start + token.len()..].chars().next();
                before.is_none_or(|c| !c.is_ascii_alphanumeric())
                    && after.is_none_or(|c| !c.is_ascii_alphanumeric())
            })
    })
}

fn explicit_board_bindings(text: &str) -> Vec<String> {
    let mut boards = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("<!--") && trimmed.ends_with("-->") && trimmed.contains("pm:board") {
            for board in board_bindings(trimmed) {
                if !boards.contains(&board) {
                    boards.push(board);
                }
            }
        }
    }
    boards
}

fn board_bound_sections(doc: &ParsedDoc) -> Vec<(usize, Vec<String>)> {
    (0..doc.sections.len())
        .filter(|index| doc.sections[*index].level == 2)
        .filter_map(|index| {
            let boards = explicit_board_bindings(&section_text(doc, index));
            (!boards.is_empty()).then_some((index, boards))
        })
        .collect()
}

fn available_boards(doc: &ParsedDoc) -> Vec<String> {
    let mut boards = Vec::new();
    for (_, found) in board_bound_sections(doc) {
        for board in found {
            if !boards.contains(&board) {
                boards.push(board);
            }
        }
    }
    boards
}

fn matched_rule_objects(doc: &ParsedDoc, ids: &BTreeSet<String>) -> Vec<Value> {
    doc.rules
        .iter()
        .filter(|rule| {
            rule["id"]
                .as_str()
                .is_some_and(|id| ids.contains(&id.to_ascii_lowercase()))
        })
        .cloned()
        .collect()
}

fn slice_section_value(
    doc: &ParsedDoc,
    index: usize,
    boards: &[String],
    matched_by: &str,
) -> Value {
    let content = section_text(doc, index);
    json!({
        "anchor": doc.sections[index].anchor,
        "title": doc.sections[index].title,
        "level": doc.sections[index].level,
        "line_start": doc.sections[index].start + 1,
        "line_end": doc.sections[index].end,
        "char_count": content.chars().count(),
        "content": content,
        "boards": boards,
        "matched_by": matched_by,
    })
}

fn global_section_slice(doc: &ParsedDoc) -> (Vec<Value>, bool) {
    // 给 JSON 包装留出余量，保证调用方按序列化串量也 ≤ 4,000 字符。
    const LIMIT: usize = 3_600;
    let candidates: Vec<usize> = (0..doc.sections.len())
        .filter(|index| doc.sections[*index].level == 2)
        .filter(|index| explicit_board_bindings(&section_text(doc, *index)).is_empty())
        .collect();
    let mut out = Vec::new();
    let mut used = 2usize;
    let mut truncated_any = false;
    for index in candidates {
        let full = section_text(doc, index);
        let total_chars = full.chars().count();
        let mut take = total_chars.min(320);
        loop {
            let preview: String = full.chars().take(take).collect();
            let value = json!({
                "anchor": doc.sections[index].anchor,
                "title": doc.sections[index].title,
                "line_start": doc.sections[index].start + 1,
                "line_end": doc.sections[index].end,
                "char_count": total_chars,
                "content": preview,
                "truncated": take < total_chars,
            });
            let bytes = serde_json::to_vec(&value).map_or(LIMIT + 1, |v| v.len());
            if used + bytes < LIMIT {
                used += bytes + 1;
                out.push(value);
                truncated_any |= take < total_chars;
                break;
            }
            if take == 0 {
                truncated_any = true;
                break;
            }
            take /= 2;
        }
        if used >= LIMIT {
            truncated_any = true;
            break;
        }
    }
    (out, truncated_any)
}

fn section_json(doc: &ParsedDoc, index: usize, comments: &Value, full: bool) -> Value {
    let section = &doc.sections[index];
    let content = doc.lines[section.start..section.end].join("\n");
    let comment_count = comments["comments"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|comment| comment["anchor"].as_str() == Some(section.anchor.as_str()))
        .count();
    if full {
        return json!({
            "anchor": section.anchor,
            "explicit": section.explicit,
            "level": section.level,
            "title": section.title,
            "locked": section.locked,
            "effective_locked": section.effective_locked,
            "is_rule": section.is_rule,
            "rule_status": section.rule_status,
            "line_start": section.start + 1,
            "line_end": section.end,
            "char_count": content.chars().count(),
            "comment_count": comment_count,
            "content": content,
            "tables": parse_tables(doc, index),
        });
    }
    let mut map = serde_json::Map::new();
    map.insert("anchor".into(), json!(section.anchor));
    map.insert("level".into(), json!(section.level));
    map.insert("title".into(), json!(section.title));
    map.insert("line_start".into(), json!(section.start + 1));
    map.insert("line_end".into(), json!(section.end));
    map.insert("char_count".into(), json!(content.chars().count()));
    if section.explicit != section.is_rule {
        map.insert("explicit".into(), json!(section.explicit));
    }
    if section.locked {
        map.insert("locked".into(), json!(true));
    }
    if section.effective_locked {
        map.insert("effective_locked".into(), json!(true));
    }
    if section.is_rule {
        map.insert("is_rule".into(), json!(true));
        if let Some(status) = &section.rule_status {
            map.insert("rule_status".into(), json!(status));
        }
    } else if let Some(status) = &section.rule_status {
        map.insert("rule_status".into(), json!(status));
    }
    if comment_count > 0 {
        map.insert("comment_count".into(), json!(comment_count));
    }
    Value::Object(map)
}

fn section_by_anchor(doc: &ParsedDoc, anchor: &str) -> Option<usize> {
    doc.sections
        .iter()
        .position(|section| section.anchor == anchor)
}

fn own_end(doc: &ParsedDoc, index: usize) -> usize {
    let section = &doc.sections[index];
    if let Some(next) = doc.sections.get(index + 1)
        && next.start < section.end
    {
        return next.start;
    }
    section.end
}

fn text_by_anchor(doc: &ParsedDoc, anchor: &str, own_only: bool) -> Option<String> {
    section_by_anchor(doc, anchor).map(|index| {
        let end = if own_only {
            own_end(doc, index)
        } else {
            doc.sections[index].end
        };
        doc.lines[doc.sections[index].start..end].join("\n")
    })
}

// ─────────────────────────── doc_read ───────────────────────────

#[derive(Debug, Clone, Default, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct DocReadInput {
    /// 项目内相对 Markdown 路径
    pub path: String,
    /// outline | section | slice | contract | comments | history
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub anchors: Option<Vec<String>>,
    #[serde(default)]
    pub anchor: Option<String>,
    /// [start, end] 行号（1-based，包含两端）
    #[serde(default)]
    pub line_range: Option<Vec<u64>>,
    /// 单个画板文件名（如 create.html）。mode=slice/contract 时可选过滤。
    #[serde(default)]
    pub board: Option<String>,
    /// 多个画板文件名；与 board 合并，最多 16 个。
    #[serde(default)]
    pub boards: Option<Vec<String>>,
    /// 目标规则 ID（支持 R05 或完整 R05-guide-mapping），与 board 关联规则取并集。
    #[serde(default)]
    pub rule_ids: Option<Vec<String>>,
    /// slice 是否带无页面绑定的全局摘要（默认 true）。
    #[serde(default)]
    pub include_global: Option<bool>,
    /// 按端过滤（如 "H5" / "Web"）。
    #[serde(default)]
    pub platform: Option<String>,
    /// mode=features 按端过滤时是否自动包含「通用」端（默认 true）。
    #[serde(default)]
    pub include_shared: Option<bool>,
    /// 按模块前缀/子串过滤。
    #[serde(default)]
    pub module: Option<String>,
    /// 按优先级过滤（如 "P0"）。
    #[serde(default)]
    pub priority: Option<String>,
    /// 按用户故事 ID 过滤（如 "US01"）。
    #[serde(default)]
    pub story_id: Option<String>,
    /// 按功能 ID 过滤（如 "F01"）。
    #[serde(default)]
    pub feature_id: Option<String>,
    /// mode=slice 时显式指定功能清单路径。
    #[serde(default)]
    pub feature_doc: Option<String>,
}

fn read_comments(dir: &Path) -> Value {
    load_sidecar_json(dir, "comments.json", json!({"version": 1, "comments": []}))
        .unwrap_or_else(|_| json!({"version": 1, "comments": []}))
}

fn read_history(dir: &Path) -> StudioResult<Value> {
    let history = load_sidecar_json(
        dir,
        "history.json",
        json!({"version": 1, "entries": [], "checkpoints": []}),
    )?;
    if !history.is_object()
        || ["entries", "checkpoints"]
            .iter()
            .any(|key| !history[*key].is_null() && !history[*key].is_array())
    {
        return Err(invalid("文档历史格式无效", "请保留原文件并核对编辑历史"));
    }
    Ok(history)
}

fn doc_read_slice(
    path: &str,
    file_digest: &str,
    text: &str,
    doc: &ParsedDoc,
    input: &DocReadInput,
) -> StudioResult<Value> {
    let targets = requested_boards(input)?;
    let rule_tokens = input.rule_ids.as_deref().unwrap_or(&[]);
    if rule_tokens.len() > 32 {
        return Err(invalid("rule_ids 最多 32 个", "按规则拆分查询"));
    }
    let bound = board_bound_sections(doc);
    let all_boards = available_boards(doc);
    let mut selected: BTreeMap<usize, BTreeSet<String>> = BTreeMap::new();
    let mut unmatched_boards = Vec::new();
    for board in &targets {
        let mut hit = false;
        for (index, bindings) in &bound {
            if bindings.iter().any(|candidate| candidate == board) {
                selected.entry(*index).or_default().insert("board".into());
                hit = true;
            }
        }
        if !hit {
            unmatched_boards.push(board.clone());
        }
    }
    let mut explicit_rule_ids: BTreeSet<String> = BTreeSet::new();
    for token in rule_tokens {
        for rule in &doc.rules {
            if rule["id"]
                .as_str()
                .is_some_and(|id| rule_token_matches(id, token))
            {
                explicit_rule_ids.insert(rule["id"].as_str().unwrap_or("").to_ascii_lowercase());
            }
        }
    }
    if !explicit_rule_ids.is_empty() {
        for (index, _) in &bound {
            let content = section_text(doc, *index);
            if doc.rules.iter().any(|rule| {
                rule["id"].as_str().is_some_and(|id| {
                    explicit_rule_ids.contains(&id.to_ascii_lowercase())
                        && contains_rule_token(&content, id)
                })
            }) {
                selected.entry(*index).or_default().insert("rule".into());
            }
        }
        for (index, section) in doc.sections.iter().enumerate() {
            if section.is_rule && explicit_rule_ids.contains(&section.anchor.to_ascii_lowercase()) {
                selected.entry(index).or_default().insert("rule".into());
            }
        }
    }
    let mut matched_rules: BTreeSet<String> = explicit_rule_ids.clone();
    let mut matched_sections = Vec::new();
    for (index, kinds) in &selected {
        let content = section_text(doc, *index);
        for rule in &doc.rules {
            if rule["id"]
                .as_str()
                .is_some_and(|id| contains_rule_token(&content, id))
            {
                matched_rules.insert(rule["id"].as_str().unwrap_or("").to_ascii_lowercase());
            }
        }
        let boards = explicit_board_bindings(&content);
        let matched_by = if kinds.len() == 2 {
            "board+rule"
        } else if kinds.contains("board") {
            "board"
        } else {
            "rule"
        };
        matched_sections.push(slice_section_value(doc, *index, &boards, matched_by));
    }
    let matched_rules = matched_rule_objects(doc, &matched_rules);
    let (global_sections, global_truncated) = if input.include_global.unwrap_or(true) {
        global_section_slice(doc)
    } else {
        (Vec::new(), false)
    };
    let matched_chars: usize = matched_sections
        .iter()
        .filter_map(|section| section["char_count"].as_u64())
        .map(|value| value as usize)
        .sum();
    let global_chars: usize = global_sections
        .iter()
        .filter_map(|section| section["content"].as_str())
        .map(|content| content.chars().count())
        .sum();
    Ok(json!({
        "path": norm(path),
        "file_digest": file_digest,
        "mode": "slice",
        "requested_boards": targets,
        "available_boards": all_boards,
        "unmatched_boards": unmatched_boards,
        "matched_sections": matched_sections,
        "matched_rules": matched_rules,
        "rule_count": matched_rules.len(),
        "total_rule_count": doc.rules.len(),
        "global_sections": global_sections,
        "global_truncated": global_truncated,
        "matched_chars": matched_chars,
        "global_chars": global_chars,
        "slice_chars": matched_chars + global_chars,
        "total_chars": text.chars().count(),
    }))
}

fn find_feature_doc_path(
    root: &Path,
    path: &str,
    input: &DocReadInput,
    current_is_feature: bool,
) -> Option<String> {
    if let Some(explicit) = input.feature_doc.as_deref() {
        let normalized = norm(explicit);
        if !normalized.is_empty() && checked_path(root, &normalized).is_ok() {
            return Some(normalized);
        }
        return None;
    }
    if current_is_feature {
        return Some(norm(path));
    }
    let normalized_path = norm(path);
    let path_value = Path::new(&normalized_path);
    let directory = path_value
        .parent()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_default();
    let candidate = if directory.is_empty() {
        "feature-list.md".to_owned()
    } else {
        format!("{directory}/feature-list.md")
    };
    if let Ok(full) = checked_path(root, &candidate)
        && full.is_file()
    {
        return Some(candidate);
    }
    for candidate_dir in [
        directory.clone(),
        Workspace::inspect(root)
            .map(|workspace| workspace.data_path("artifacts"))
            .unwrap_or_default(),
    ] {
        if candidate_dir.is_empty() {
            continue;
        }
        let Ok(entries) = fs::read_dir(root.join(&candidate_dir)) else {
            continue;
        };
        let mut names = entries
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().to_string_lossy().to_string();
                name.to_ascii_lowercase().ends_with(".md").then_some(name)
            })
            .collect::<Vec<_>>();
        names.sort();
        for name in names {
            let relative = format!("{candidate_dir}/{name}");
            if let Ok(full) = checked_path(root, &relative)
                && let Ok(text) = fs::read_to_string(full)
                && document_doc_type(&text).as_deref() == Some("feature-list")
            {
                return Some(relative);
            }
        }
    }
    None
}

fn doc_read_slice_feature(
    root: &Path,
    path: &str,
    file_digest: &str,
    text: &str,
    doc: &ParsedDoc,
    input: &DocReadInput,
) -> StudioResult<Value> {
    let current_table = parse_feature_tables(doc);
    let current_is_feature = document_doc_type(text).as_deref() == Some("feature-list")
        || !current_table.features.is_empty();
    let feature_path = find_feature_doc_path(root, path, input, current_is_feature);
    let (feature_doc_text, feature_doc_digest) = match feature_path.as_deref() {
        Some(feature_path) if norm(feature_path) != norm(path) => {
            match read_doc_text(root, feature_path) {
                Ok((body, digest)) => (body, digest),
                Err(_) => (String::new(), String::new()),
            }
        }
        Some(_) => (text.to_owned(), file_digest.to_owned()),
        None => (String::new(), String::new()),
    };
    let feature_doc = parse_doc(&feature_doc_text);
    let parsed = parse_feature_tables(&feature_doc);
    let all_features = parsed.features.clone();
    let matched_features = all_features
        .iter()
        .filter(|feature| feature_matches_filter(feature, input))
        .cloned()
        .collect::<Vec<_>>();
    let mut boards: Vec<String> = Vec::new();
    let mut anchors: Vec<String> = Vec::new();
    let mut rule_tokens: Vec<String> = Vec::new();
    for feature in &matched_features {
        if let Some(items) = feature["links"]["boards"].as_array() {
            for item in items {
                if let Some(value) = item.as_str()
                    && !boards.iter().any(|old| old == value)
                {
                    boards.push(value.to_owned());
                }
            }
        }
        if let Some(items) = feature["links"]["prd_anchors"].as_array() {
            for item in items {
                if let Some(value) = item.as_str()
                    && !anchors.iter().any(|old| old == value)
                {
                    anchors.push(value.to_owned());
                }
            }
        }
        if let Some(items) = feature["links"]["rules"].as_array() {
            for item in items {
                if let Some(value) = item.as_str()
                    && !rule_tokens
                        .iter()
                        .any(|old| old.eq_ignore_ascii_case(value))
                {
                    rule_tokens.push(value.to_owned());
                }
            }
        }
    }
    let bound = board_bound_sections(doc);
    let mut selected: BTreeMap<usize, BTreeSet<String>> = BTreeMap::new();
    for board in &boards {
        for (index, bindings) in &bound {
            if bindings.iter().any(|candidate| candidate == board) {
                selected.entry(*index).or_default().insert("board".into());
            }
        }
    }
    for anchor in &anchors {
        let anchor = anchor.trim_start_matches('#');
        if let Some(index) = section_by_anchor(doc, anchor) {
            selected.entry(index).or_default().insert("anchor".into());
        }
    }
    let mut explicit_rule_ids: BTreeSet<String> = BTreeSet::new();
    for token in &rule_tokens {
        for rule in &doc.rules {
            if rule["id"]
                .as_str()
                .is_some_and(|id| rule_token_matches(id, token))
            {
                explicit_rule_ids.insert(rule["id"].as_str().unwrap_or("").to_ascii_lowercase());
            }
        }
    }
    for (index, _kinds) in selected.clone() {
        let content = section_text(doc, index);
        for rule in &doc.rules {
            if containing_rule_id(rule, &content) {
                let id = rule["id"].as_str().unwrap_or("").to_ascii_lowercase();
                selected.entry(index).or_default().insert("rule".into());
                let _ = id;
            }
        }
    }
    let mut matched_rule_ids = explicit_rule_ids.clone();
    let mut index_warnings: Vec<Value> = Vec::new();
    let mut warning_rule_ids: BTreeSet<String> = BTreeSet::new();
    for (index, kinds) in &selected {
        let content = section_text(doc, *index);
        for rule in &doc.rules {
            if containing_rule_id(rule, &content) {
                let id = rule["id"].as_str().unwrap_or("").to_ascii_lowercase();
                matched_rule_ids.insert(id.clone());
                if kinds.contains("board")
                    && !explicit_rule_ids.contains(&id)
                    && warning_rule_ids.insert(id.clone())
                {
                    let board = explicit_board_bindings(&content)
                        .first()
                        .cloned()
                        .unwrap_or_default();
                    let feature_id = matched_features
                        .iter()
                        .find(|feature| {
                            feature["links"]["boards"].as_array().is_some_and(|items| {
                                items
                                    .iter()
                                    .any(|item| item.as_str() == Some(board.as_str()))
                            })
                        })
                        .and_then(|feature| feature["id"].as_str())
                        .unwrap_or("")
                        .to_owned();
                    index_warnings.push(json!({
                        "code": "MISSING_RULE_LINK",
                        "feature_id": feature_id,
                        "rule_id": rule["id"].as_str().unwrap_or(""),
                        "board": board,
                        "message": format!("功能清单漏记规则 {}，已按画板绑定自动补入", rule["id"].as_str().unwrap_or("")),
                    }));
                }
            }
        }
    }
    let matched_rules = matched_rule_objects(doc, &matched_rule_ids);
    let mut matched_sections = Vec::new();
    for (index, kinds) in &selected {
        let content = section_text(doc, *index);
        let boards_here = explicit_board_bindings(&content);
        let matched_by = if kinds.len() > 1 {
            kinds.iter().cloned().collect::<Vec<_>>().join("+")
        } else {
            kinds.iter().next().cloned().unwrap_or_default()
        };
        matched_sections.push(slice_section_value(doc, *index, &boards_here, &matched_by));
    }
    let (global_sections, global_truncated) = if input.include_global.unwrap_or(true) {
        global_section_slice(doc)
    } else {
        (Vec::new(), false)
    };
    let mut dependency_context = Vec::new();
    let mut seen_dependencies = BTreeSet::new();
    for feature in &matched_features {
        for direction in ["prev", "next"] {
            if let Some(items) = feature["links"][direction].as_array() {
                for item in items {
                    let dependency_id = item["feature_id"].as_str().unwrap_or("");
                    let dependency_platform = item["platform"].as_str().unwrap_or("");
                    let key = format!("{direction}|{dependency_platform}|{dependency_id}")
                        .to_ascii_lowercase();
                    if !seen_dependencies.insert(key) {
                        continue;
                    }
                    let target = all_features.iter().find(|candidate| {
                        candidate["id"]
                            .as_str()
                            .is_some_and(|id| id.eq_ignore_ascii_case(dependency_id))
                            && (dependency_platform.is_empty()
                                || candidate["platform"].as_str().is_some_and(|value| {
                                    value.eq_ignore_ascii_case(dependency_platform)
                                }))
                    });
                    if let Some(target) = target {
                        let rule_values = target["links"]["rules"]
                            .as_array()
                            .cloned()
                            .unwrap_or_default();
                        let rule_summaries = rule_values
                            .iter()
                            .filter_map(|token| token.as_str())
                            .filter_map(|token| {
                                doc.rules.iter().find(|rule| {
                                    rule["id"].as_str().is_some_and(|id| rule_token_matches(id, token))
                                })
                            })
                            .map(|rule| json!({
                                "id": rule["id"],
                                "decision": rule["decision"].as_str().unwrap_or("").chars().take(120).collect::<String>(),
                            }))
                            .collect::<Vec<_>>();
                        dependency_context.push(json!({
                            "direction": direction,
                            "from_feature_id": feature["id"],
                            "feature_id": target["id"],
                            "platform": target["platform"],
                            "module": target["module"],
                            "name": target["name"],
                            "description": target["description"],
                            "priority": target["priority"],
                            "status": target["status"],
                            "boards": target["links"]["boards"],
                            "rules": target["links"]["rules"],
                            "rule_summaries": rule_summaries,
                        }));
                    } else {
                        dependency_context.push(json!({
                            "direction": direction,
                            "from_feature_id": feature["id"],
                            "feature_id": dependency_id,
                            "platform": dependency_platform,
                            "missing": true,
                        }));
                    }
                }
            }
        }
    }
    let story = input.story_id.as_deref().and_then(|story_id| {
        parsed
            .stories
            .iter()
            .find(|story| {
                story["id"]
                    .as_str()
                    .is_some_and(|value| value.eq_ignore_ascii_case(story_id.trim()))
            })
            .cloned()
    });
    let matched_chars: usize = matched_sections
        .iter()
        .filter_map(|section| section["char_count"].as_u64())
        .map(|value| value as usize)
        .sum();
    let global_chars: usize = global_sections
        .iter()
        .filter_map(|section| section["content"].as_str())
        .map(|content| content.chars().count())
        .sum();
    Ok(json!({
        "path": norm(path),
        "file_digest": file_digest,
        "mode": "slice",
        "feature_doc": feature_path,
        "feature_doc_digest": feature_doc_digest,
        "requested_story_id": input.story_id,
        "requested_feature_id": input.feature_id,
        "requested_platform": input.platform,
        "story": story,
        "matched_features": matched_features,
        "matched_sections": matched_sections,
        "matched_rules": matched_rules,
        "rule_count": matched_rules.len(),
        "total_rule_count": doc.rules.len(),
        "global_sections": global_sections,
        "global_truncated": global_truncated,
        "matched_chars": matched_chars,
        "global_chars": global_chars,
        "slice_chars": matched_chars + global_chars,
        "total_chars": text.chars().count(),
        "available_boards": available_boards(doc),
        "dependency_context": dependency_context,
        "index_warnings": index_warnings,
    }))
}

fn containing_rule_id(rule: &Value, content: &str) -> bool {
    rule["id"]
        .as_str()
        .is_some_and(|id| contains_rule_token(content, id))
}

pub fn doc_read(root: &Path, input: &DocReadInput) -> StudioResult<Value> {
    let root = root.canonicalize()?;
    let (text, file_digest) = read_doc_text(&root, &input.path)?;
    let doc = parse_doc(&text);
    let dir = sidecar_dir(&root, &input.path)?;
    let comments = read_comments(&dir);
    let mode = input.mode.as_deref().unwrap_or("outline");
    match mode {
        "outline" => {
            let sections: Vec<Value> = (0..doc.sections.len())
                .map(|index| section_json(&doc, index, &comments, false))
                .collect();
            Ok(json!({
                "path": norm(&input.path),
                "file_digest": file_digest,
                "char_count": text.chars().count(),
                "frontmatter": doc.frontmatter,
                "doc_id": doc.frontmatter.get("doc_id").cloned().unwrap_or(Value::Null),
                "doc_type": doc.frontmatter.get("doc_type").cloned().unwrap_or(Value::Null),
                "sections": sections,
                "rule_count": doc.rules.len(),
                "diagnostics": doc.diagnostics,
            }))
        }
        "section" => {
            let mut anchors: Vec<String> = input.anchors.clone().unwrap_or_default();
            if let Some(anchor) = input.anchor.as_deref() {
                anchors.push(anchor.to_owned());
            }
            let range = input.line_range.as_ref();
            if anchors.is_empty() && range.is_none() {
                return Err(invalid(
                    "section 模式需要 anchors 或 line_range",
                    "传入 anchors 数组",
                ));
            }
            if anchors.len() > 16 {
                return Err(invalid("anchors 最多 16 个", "减少 anchors"));
            }
            let mut out_sections = Vec::new();
            let mut tables_all = Vec::new();
            for anchor in &anchors {
                let index = section_by_anchor(&doc, anchor).ok_or_else(|| {
                    StudioError::new("ANCHOR_NOT_FOUND", anchor, "先用 doc_read outline 查看锚点")
                })?;
                let value = section_json(&doc, index, &comments, true);
                tables_all.extend(value["tables"].as_array().cloned().unwrap_or_default());
                out_sections.push(value);
            }
            if let Some(range) = range {
                if range.len() != 2 || range[0] == 0 || range[1] < range[0] {
                    return Err(invalid(
                        "line_range 需要 [start, end] 两个 1-based 行号",
                        "传入合法区间",
                    ));
                }
                let start = (range[0] as usize).saturating_sub(1).min(doc.lines.len());
                let end = (range[1] as usize).min(doc.lines.len());
                let content = doc.lines[start.min(end)..end].join("\n");
                out_sections.push(json!({
                    "anchor": null, "line_start": start + 1, "line_end": end,
                    "content": content, "char_count": content.chars().count(),
                }));
            }
            Ok(json!({
                "path": norm(&input.path), "file_digest": file_digest,
                "sections": out_sections, "tables": tables_all,
            }))
        }
        "slice" => {
            if input.story_id.is_some()
                || input.feature_id.is_some()
                || input.platform.is_some()
                || input.feature_doc.is_some()
            {
                doc_read_slice_feature(&root, &input.path, &file_digest, &text, &doc, input)
            } else {
                doc_read_slice(&input.path, &file_digest, &text, &doc, input)
            }
        }
        "features" => Ok(doc_read_features(&input.path, &file_digest, &doc, input)),
        "flows" => Ok(doc_read_flows(&input.path, &file_digest, &text, &doc)),
        "contract" => {
            let filter_boards = requested_boards(input)?;
            let has_filter = !filter_boards.is_empty()
                || input
                    .rule_ids
                    .as_ref()
                    .is_some_and(|values| !values.is_empty());
            if !has_filter {
                return Ok(json!({
                    "path": norm(&input.path), "file_digest": file_digest,
                    "rules": doc.rules, "rule_count": doc.rules.len(), "diagnostics": doc.diagnostics,
                }));
            }
            if input
                .rule_ids
                .as_ref()
                .is_some_and(|values| values.len() > 32)
            {
                return Err(invalid("rule_ids 最多 32 个", "按规则拆分查询"));
            }
            let mut keep: BTreeSet<String> = BTreeSet::new();
            for token in input.rule_ids.as_deref().unwrap_or(&[]) {
                for rule in &doc.rules {
                    if rule["id"]
                        .as_str()
                        .is_some_and(|id| rule_token_matches(id, token))
                    {
                        keep.insert(rule["id"].as_str().unwrap_or("").to_ascii_lowercase());
                    }
                }
            }
            for board in &filter_boards {
                for (index, bindings) in board_bound_sections(&doc) {
                    if bindings.iter().any(|candidate| candidate == board) {
                        let content = section_text(&doc, index);
                        for rule in &doc.rules {
                            if rule["id"]
                                .as_str()
                                .is_some_and(|id| contains_rule_token(&content, id))
                            {
                                keep.insert(rule["id"].as_str().unwrap_or("").to_ascii_lowercase());
                            }
                        }
                    }
                }
            }
            let rules = doc
                .rules
                .iter()
                .filter(|rule| {
                    rule["id"]
                        .as_str()
                        .is_some_and(|id| keep.contains(&id.to_ascii_lowercase()))
                })
                .cloned()
                .collect::<Vec<_>>();
            Ok(json!({
                "path": norm(&input.path), "file_digest": file_digest,
                "rules": rules, "rule_count": rules.len(), "total_rule_count": doc.rules.len(),
                "available_boards": available_boards(&doc), "diagnostics": doc.diagnostics,
            }))
        }
        "comments" => {
            let items = comments["comments"].as_array().cloned().unwrap_or_default();
            let mut groups: BTreeMap<String, Vec<Value>> = BTreeMap::new();
            for comment in &items {
                let anchor = comment["anchor"].as_str().unwrap_or("").to_owned();
                groups.entry(anchor).or_default().push(comment.clone());
            }
            Ok(json!({
                "path": norm(&input.path), "file_digest": file_digest,
                "comments": items,
                "groups": groups.into_iter().map(|(anchor, items)| json!({"anchor": anchor, "comments": items})).collect::<Vec<_>>(),
            }))
        }
        "history" => {
            let history = read_history(&dir)?;
            let entries = history["entries"].as_array().cloned().unwrap_or_default();
            let checkpoints = history["checkpoints"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            let summary: Vec<Value> = entries
                .iter()
                .map(|entry| json!({
                    "id": entry["id"], "at": entry["at"], "owner": entry["owner"],
                    "actor_id": entry["actor_id"], "group_id": entry["group_id"],
                    "undone": entry["undone"], "summary": entry["summary"],
                    "anchors": entry.get("anchors").cloned().unwrap_or(json!([])),
                    "before_digest": entry["before_digest"], "after_digest": entry["after_digest"],
                }))
                .collect();
            Ok(json!({
                "path": norm(&input.path), "file_digest": file_digest,
                "history": summary, "entries": summary, "checkpoints": checkpoints,
                "undoable_human": entries.iter().filter(|entry| {
                    entry["owner"] == "human" && entry["undone"] != true
                }).count(),
            }))
        }
        other => Err(invalid(
            format!("未知 doc_read mode {other}"),
            "使用 outline、section、slice、features、flows、contract、comments 或 history",
        )),
    }
}

// ─────────────────────────── doc_compile_contract ───────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct DocCompileContractInput {
    pub path: String,
    /// true 时把确定性投影写入 rule_contract_path（默认同目录 <stem>.rules.json）
    #[serde(default)]
    pub write: Option<bool>,
    #[serde(default)]
    pub rule_contract_path: Option<String>,
}

fn fatal_diagnostics(diagnostics: &[Value]) -> bool {
    diagnostics.iter().any(|diagnostic| {
        matches!(
            diagnostic["code"].as_str(),
            Some(
                "DUPLICATE_RULE_ID"
                    | "MISSING_RULE_FIELD"
                    | "INVALID_RULE_STATUS"
                    | "PRD_BOARD_UNBOUND"
            )
        )
    })
}

fn default_rule_contract_path(path: &str) -> String {
    let normalized_path = norm(path);
    let path = Path::new(&normalized_path);
    let stem = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("prd");
    let parent = path
        .parent()
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default();
    if parent.is_empty() {
        format!("{stem}.rules.json")
    } else {
        format!("{parent}/{stem}.rules.json")
    }
}

pub fn doc_compile_contract(root: &Path, input: &DocCompileContractInput) -> StudioResult<Value> {
    let write = input.write.unwrap_or(false);
    let workspace = if write {
        Workspace::open(root)?
    } else {
        Workspace::inspect(root)?
    };
    let revision = if write {
        Some(workspace.snapshot()?.revision)
    } else {
        None
    };
    let (text, _) = read_doc_text(workspace.root(), &input.path)?;
    let (mut result, contract) = project_contract(&workspace, input, &text)?;
    if let Some(revision) = revision
        && result["fatal"] == false
    {
        workspace.commit(document_change_set(revision, vec![contract]))?;
        result["written"] = json!(true);
    }
    Ok(result)
}

// 使用待提交的正文做结构检查，避免在持有工作区写锁时重入读取或编译旧版本。
fn project_contract(
    workspace: &Workspace,
    input: &DocCompileContractInput,
    text: &str,
) -> StudioResult<(Value, FileChange)> {
    let doc = parse_doc(text);
    let front = &doc.frontmatter;
    let mut diagnostics = doc.diagnostics.clone();
    diagnostics.extend(crate::delivery::prd_template_diagnostics_for(
        workspace, text, None,
    )?);
    let default_path = default_rule_contract_path(&input.path);
    let target = input
        .rule_contract_path
        .clone()
        .or_else(|| {
            front
                .get("rule_contract_path")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .unwrap_or(default_path);
    let target_norm = norm(&target);
    checked_path(workspace.root(), &target_norm)?;
    if !target_norm.starts_with(&workspace.data_path("artifacts/"))
        || !target_norm.ends_with(".json")
    {
        return Err(StudioError::new(
            "PATH_REJECTED",
            target,
            "规则契约须为业务产物目录下的 JSON 文件",
        ));
    }
    let fatal = fatal_diagnostics(&diagnostics);
    let structure_warnings = if document_template(text).is_none() {
        json!(["未声明 template：按自由文档宽容处理，不触发 4 条模板门禁"])
    } else {
        json!([])
    };
    let rules_json = serde_json::to_string_pretty(&doc.rules)?;
    let bytes = format!("{rules_json}\n");
    let contract_digest = digest(bytes.as_bytes());
    let result = json!({
        "path": target_norm,
        "digest": contract_digest,
        "rule_count": doc.rules.len(),
        "diagnostics": diagnostics,
        "structure_warnings": structure_warnings,
        "fatal": fatal,
        "written": false,
        "source_digest": digest(text.as_bytes()),
        "rules": doc.rules,
    });
    Ok((result, text_change(target_norm, bytes)))
}

fn text_change(path: String, content: String) -> FileChange {
    FileChange {
        path,
        content,
        encoding: None,
        deleted: false,
    }
}

fn document_change_set(expected_revision: String, changes: Vec<FileChange>) -> ChangeSet {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    ChangeSet {
        operation_id: format!("doc-{}-{stamp}", std::process::id()),
        expected_revision,
        changes,
        reason: "保存文档及其关联记录".into(),
    }
}

fn no_contract_sync() -> Value {
    json!({"synced": false, "path": null, "rule_count": 0, "warning": null})
}

fn bounded_history(history: &mut Value) -> StudioResult<String> {
    loop {
        let content = serde_json::to_string(history)?;
        if content.len() as u64 <= crate::workspace::MAX_FILE_BYTES {
            return Ok(content);
        }
        // 同时限制条数和字节数。至少保留最近一次撤销记录与当前检查点。
        if let Some(entries) = history["entries"].as_array_mut()
            && entries.len() > 1
        {
            entries.remove(0);
        } else if let Some(checkpoints) = history["checkpoints"].as_array_mut()
            && checkpoints.len() > 1
        {
            checkpoints.remove(0);
        } else {
            return Err(StudioError::new(
                "SIZE_LIMIT",
                "单次编辑历史超过 4 MiB",
                "拆分文档后重试",
            ));
        }
    }
}

/// 结构诊断允许保留草稿。通过诊断后的契约与历史、正文一同提交和恢复。
fn save_document(
    workspace: &Workspace,
    revision: &str,
    path: &str,
    text: &str,
    history: &mut Value,
    sync: bool,
) -> StudioResult<Value> {
    if text.len() as u64 > MAX_DOC_BYTES {
        return Err(StudioError::new("SIZE_LIMIT", path, "单文件上限 2 MiB"));
    }
    let mut changes = vec![text_change(norm(path), text.to_owned())];
    let mut status = no_contract_sync();
    if sync {
        let input = DocCompileContractInput {
            path: path.to_owned(),
            write: None,
            rule_contract_path: None,
        };
        match project_contract(workspace, &input, text) {
            Ok((result, contract)) => {
                status["path"] = json!(contract.path);
                status["rule_count"] = result["rule_count"].clone();
                if result["rule_count"] != 0 || workspace.exists(&contract.path)? {
                    if result["fatal"] == true {
                        status["warning"] = json!("规则契约未同步，请检查规则字段和画板绑定");
                    } else {
                        changes.push(contract);
                        status["synced"] = json!(true);
                    }
                }
            }
            Err(error) if error.code == "PATH_REJECTED" => {
                status["warning"] = json!(format!("规则契约未同步，{}", error.next_action));
            }
            Err(error) => return Err(error),
        }
    }
    changes.push(text_change(history_path(path), bounded_history(history)?));
    workspace.commit_document(document_change_set(revision.to_owned(), changes))?;
    Ok(status)
}

// ─────────────────────────── 轻量快照基线与精准 Diff ───────────────────────────

fn read_sync_baseline(dir: &Path) -> Option<Value> {
    let value = load_sidecar_json(dir, "sync-baseline.json", Value::Null).ok()?;
    (value["schema_version"] == 1 && value["text"].is_string() && value["digest"].is_string())
        .then_some(value)
}

fn write_sync_baseline(dir: &Path, text: &str, file_digest: &str) -> StudioResult<Value> {
    let baseline = json!({
        "schema_version": 1,
        "captured_at": now_ms(),
        "digest": file_digest,
        "text": text,
    });
    save_sidecar_json(dir, "sync-baseline.json", &baseline)?;
    Ok(baseline)
}

fn line_change_counts(before: &str, after: &str) -> (usize, usize) {
    let left: Vec<&str> = before.lines().collect();
    let right: Vec<&str> = after.lines().collect();
    if left.len().saturating_mul(right.len()) <= 16_000_000 {
        let mut previous = vec![0usize; right.len() + 1];
        for a in &left {
            let mut current = vec![0usize; right.len() + 1];
            for (index, b) in right.iter().enumerate() {
                current[index + 1] = if a == b {
                    previous[index] + 1
                } else {
                    current[index].max(previous[index + 1])
                };
            }
            previous = current;
        }
        let common = previous[right.len()];
        return (left.len() - common, right.len() - common);
    }
    let mut counts: BTreeMap<&str, i32> = BTreeMap::new();
    for line in &left {
        *counts.entry(line).or_default() += 1;
    }
    let mut common = 0usize;
    for line in &right {
        if let Some(count) = counts.get_mut(line)
            && *count > 0
        {
            *count -= 1;
            common += 1;
        }
    }
    (left.len() - common, right.len() - common)
}

fn section_digest_map(doc: &ParsedDoc) -> BTreeMap<String, (String, String)> {
    let mut map = BTreeMap::new();
    for (index, section) in doc.sections.iter().enumerate() {
        let mut key = if section.anchor.is_empty() {
            format!("section-{index}")
        } else {
            section.anchor.clone()
        };
        if map.contains_key(&key) {
            key = format!("{key}-{index}");
        }
        map.insert(
            key,
            (
                section.title.clone(),
                doc.lines[section.start..section.end].join("\n"),
            ),
        );
    }
    map
}

pub fn studio_doc_diff(root: &Path, path: &str) -> StudioResult<Value> {
    let root = root.canonicalize()?;
    let (text, file_digest) = read_doc_text(&root, path)?;
    let dir = sidecar_dir(&root, path)?;
    let baseline = match read_sync_baseline(&dir) {
        Some(value) => value,
        None => {
            write_sync_baseline(&dir, &text, &file_digest)?;
            return Ok(json!({
                "path": norm(path), "changed_sections": [], "added_lines": 0, "removed_lines": 0,
                "has_diff": false, "baseline_created": true, "file_digest": file_digest,
            }));
        }
    };
    if baseline["digest"].as_str() == Some(file_digest.as_str()) {
        return Ok(json!({
            "path": norm(path), "changed_sections": [], "added_lines": 0, "removed_lines": 0,
            "has_diff": false, "file_digest": file_digest,
        }));
    }
    let old_text = baseline["text"].as_str().unwrap_or("");
    let old_doc = parse_doc(old_text);
    let new_doc = parse_doc(&text);
    let old_sections = section_digest_map(&old_doc);
    let new_sections = section_digest_map(&new_doc);
    let mut changed_sections = Vec::new();
    for (anchor, (title, after)) in &new_sections {
        let before = old_sections
            .get(anchor)
            .map(|(_, content)| content.as_str())
            .unwrap_or("");
        if before != after {
            changed_sections.push(json!({
                "anchor": anchor,
                "title": title,
                "hunks": [{"before": before, "after": after}],
            }));
        }
    }
    for (anchor, (title, before)) in &old_sections {
        if !new_sections.contains_key(anchor) {
            changed_sections.push(json!({
                "anchor": anchor,
                "title": title,
                "hunks": [{"before": before, "after": ""}],
            }));
        }
    }
    let (removed_lines, added_lines) = line_change_counts(old_text, &text);
    Ok(json!({
        "path": norm(path),
        "changed_sections": changed_sections,
        "added_lines": added_lines,
        "removed_lines": removed_lines,
        "has_diff": !changed_sections.is_empty() || added_lines > 0 || removed_lines > 0,
        "file_digest": file_digest,
    }))
}

/// Studio 内部 UI 单次聚合读取：一次子进程往返拿到 PRD 页面所需的全部只读数据。
/// 不新增共享 MCP 工具；任何 mode 的返回结构仍与独立 doc_read 命令一致。
pub fn studio_doc_bundle(root: &Path, path: &str) -> StudioResult<Value> {
    let root = root.canonicalize()?;
    let read = |mode: &str, anchors: Option<Vec<String>>| {
        doc_read(
            &root,
            &DocReadInput {
                path: path.to_owned(),
                mode: Some(mode.to_owned()),
                anchors,
                anchor: None,
                line_range: None,
                board: None,
                boards: None,
                rule_ids: None,
                include_global: None,
                ..Default::default()
            },
        )
    };
    let outline = read("outline", None)?;
    let file_digest = outline["file_digest"].clone();
    let anchors: Vec<String> = outline["sections"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|section| section["anchor"].as_str().map(str::to_owned))
        .filter(|anchor| !anchor.is_empty())
        .collect();
    let mut sections = Vec::new();
    for chunk in anchors.chunks(16) {
        let mut got = read("section", Some(chunk.to_vec()))?;
        sections.extend(
            got["sections"]
                .as_array_mut()
                .map(std::mem::take)
                .unwrap_or_default(),
        );
    }
    let contract = read("contract", None)?;
    let comments = read("comments", None)?;
    let history = read("history", None)?;
    let diff = studio_doc_diff(&root, path)?;
    Ok(json!({
        "path": norm(path),
        "file_digest": file_digest,
        "outline": outline,
        "sections": sections,
        "contract": contract,
        "comments": comments,
        "history": history,
        "diff": diff,
    }))
}

pub fn studio_doc_baseline_reset(root: &Path, path: &str) -> StudioResult<Value> {
    let root = root.canonicalize()?;
    let (text, file_digest) = read_doc_text(&root, path)?;
    let dir = sidecar_dir(&root, path)?;
    let baseline = write_sync_baseline(&dir, &text, &file_digest)?;
    Ok(json!({
        "reset": true,
        "path": norm(path),
        "digest": file_digest,
        "captured_at": baseline["captured_at"].clone(),
        "has_diff": false,
    }))
}

// ─────────────────────────── Markdown 表格解析与重建 ───────────────────────────

#[derive(Debug, Clone)]
struct TableBlock {
    start: usize,
    end: usize,
    header: Vec<String>,
    rows: Vec<Vec<String>>,
    separator: String,
}

fn split_table_row(line: &str) -> Vec<String> {
    let mut text = line.trim();
    if text.starts_with('|') {
        text = &text[1..];
    }
    if text.ends_with('|') {
        text = &text[..text.len() - 1];
    }
    text.split('|').map(|cell| cell.trim().to_owned()).collect()
}

fn is_table_separator(line: &str) -> bool {
    let compact: String = line.chars().filter(|c| !c.is_whitespace()).collect();
    compact.contains('|')
        && compact.chars().all(|c| c == '|' || c == '-' || c == ':')
        && compact.contains('-')
}

fn find_tables(doc: &ParsedDoc, index: usize) -> Vec<TableBlock> {
    let section = &doc.sections[index];
    let mut blocks = Vec::new();
    let mut i = section.start + 1;
    while i + 1 < section.end {
        if doc.lines[i].contains('|') && is_table_separator(&doc.lines[i + 1]) {
            let header = split_table_row(&doc.lines[i]);
            let separator = doc.lines[i + 1].clone();
            let mut rows = Vec::new();
            let mut j = i + 2;
            while j < section.end && doc.lines[j].contains('|') && !doc.lines[j].trim().is_empty() {
                rows.push(split_table_row(&doc.lines[j]));
                j += 1;
            }
            blocks.push(TableBlock {
                start: i,
                end: j,
                header,
                rows,
                separator,
            });
            i = j;
        } else {
            i += 1;
        }
    }
    blocks
}

fn parse_tables(doc: &ParsedDoc, index: usize) -> Vec<Value> {
    find_tables(doc, index)
        .into_iter()
        .enumerate()
        .map(|(table_index, block)| {
            json!({
                "table_index": table_index,
                "line_start": block.start + 1,
                "line_end": block.end,
                "headers": block.header,
                "columns": block.header,
                "rows": block.rows,
                "row_count": block.rows.len(),
            })
        })
        .collect()
}

fn format_table(block: &TableBlock) -> Vec<String> {
    let columns = block
        .header
        .len()
        .max(block.rows.iter().map(Vec::len).max().unwrap_or(0));
    let mut widths = vec![0usize; columns];
    for row in std::iter::once(&block.header).chain(block.rows.iter()) {
        for (index, cell) in row.iter().enumerate().take(columns) {
            widths[index] = widths[index].max(cell.chars().count()).max(3);
        }
    }
    let render = |row: &[String]| {
        let cells: Vec<String> = (0..columns)
            .map(|index| {
                let cell = row.get(index).cloned().unwrap_or_default();
                let pad = widths[index].saturating_sub(cell.chars().count());
                format!("{cell}{}", " ".repeat(pad))
            })
            .collect();
        format!("| {} |", cells.join(" | "))
    };
    let separator = block.separator.clone();
    std::iter::once(render(&block.header))
        .chain(std::iter::once(separator))
        .chain(block.rows.iter().map(|row| render(row)))
        .collect()
}

// ─────────────────────────── doc_edit ───────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct DocEditInput {
    /// 项目内相对 Markdown 路径
    #[serde(default)]
    pub path: String,
    /// replace_section | insert_section | delete_section | upsert_rule | edit_table_cell |
    /// upsert_table_row | delete_table_row | set_lock | comment_add | comment_resolve |
    /// comment_delete | batch | undo | redo | undo_group | accept_group
    pub action: String,
    #[serde(default)]
    pub anchor: Option<String>,
    #[serde(default)]
    pub new_anchor: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub level: Option<u32>,
    #[serde(default)]
    pub content: Option<String>,
    /// 仅替换本章节自身导语（到首个子标题之前），保留全部子章节。
    #[serde(default)]
    pub own_only: Option<bool>,
    #[serde(default)]
    pub position: Option<String>,
    #[serde(default)]
    pub relative_to: Option<String>,
    #[serde(default)]
    pub before: Option<String>,
    #[serde(default)]
    pub after: Option<String>,
    #[serde(default)]
    pub expected_digest: Option<String>,
    #[serde(default)]
    pub run_id: Option<String>,
    #[serde(default)]
    pub group_id: Option<String>,
    #[serde(default)]
    pub actor_id: Option<String>,
    #[serde(default)]
    pub owner: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub rule: Option<Value>,
    #[serde(default)]
    pub rule_id: Option<String>,
    #[serde(default)]
    pub source_refs: Option<Value>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub decision: Option<String>,
    #[serde(default)]
    pub actor: Option<String>,
    #[serde(default)]
    pub precondition: Option<String>,
    #[serde(default)]
    pub effect: Option<String>,
    #[serde(default)]
    pub failure: Option<String>,
    #[serde(default)]
    pub table_index: Option<u32>,
    #[serde(default)]
    pub row: Option<u32>,
    #[serde(default)]
    pub column: Option<u32>,
    #[serde(default)]
    pub value: Option<String>,
    #[serde(default)]
    pub values: Option<Vec<String>>,
    #[serde(default)]
    pub cells: Option<Vec<String>>,
    #[serde(default)]
    pub row_values: Option<Vec<String>>,
    #[serde(default)]
    pub locked: Option<bool>,
    #[serde(default)]
    pub comment_id: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub comment_text: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub ops: Option<Vec<Value>>,
    /// false 跳过文档变更后的 .rules.json 静默同步；默认自动同步。
    #[serde(default)]
    pub sync_contract: Option<bool>,
    /// action=compile_contract 时：true 把确定性投影写入 rule_contract_path。
    #[serde(default)]
    pub write: Option<bool>,
    /// action=compile_contract 时指定输出路径（默认同目录 <stem>.rules.json）。
    #[serde(default)]
    pub rule_contract_path: Option<String>,
}

fn require_anchor(input: &DocEditInput) -> StudioResult<&str> {
    input
        .anchor
        .as_deref()
        .filter(|anchor| !anchor.is_empty())
        .ok_or_else(|| invalid("缺少 anchor", "传入目标章节 anchor"))
}

fn require_section(doc: &ParsedDoc, anchor: &str) -> StudioResult<usize> {
    section_by_anchor(doc, anchor).ok_or_else(|| {
        StudioError::new("ANCHOR_NOT_FOUND", anchor, "先用 doc_read outline 查看锚点")
    })
}

fn clause_lock(doc: &ParsedDoc, index: usize, allow_locked: bool) -> StudioResult<()> {
    if doc.sections[index].effective_locked && !allow_locked {
        return Err(StudioError::new(
            "CLAUSE_LOCKED",
            doc.sections[index].anchor.clone(),
            "该章节被人工锁定（含子树或祖先锁），先用文档视图解锁",
        ));
    }
    Ok(())
}

fn build_heading(level: usize, anchor: Option<&str>, title: &str, locked: bool) -> String {
    let mut line = format!(
        "{} {}",
        "#".repeat(level.clamp(1, 6)),
        if let Some(anchor) = anchor {
            format!("[{anchor}] {title}")
        } else {
            title.to_owned()
        }
    );
    if locked {
        line.push_str(" <!-- pm:locked -->");
    }
    line.trim_end().to_owned()
}

/// 内容首行若已是刚生成的同级标题（含带 [anchor] 或剥离后的写法），不重复拼接。
fn strip_duplicate_heading(content: &str, heading: &str) -> String {
    let Some((level, raw)) = heading_parts(heading) else {
        return content.to_owned();
    };
    let raw = raw.trim_end_matches("<!-- pm:locked -->").trim();
    let (_, without_anchor) = split_anchor(raw);
    let candidates = [raw.to_owned(), without_anchor.trim().to_owned()];
    let mut lines = content.split('\n').collect::<Vec<_>>();
    let Some(index) = lines.iter().position(|line| !line.trim().is_empty()) else {
        return content.to_owned();
    };
    let Some((actual_level, actual_raw)) = heading_parts(lines[index]) else {
        return content.to_owned();
    };
    if actual_level == level
        && candidates
            .iter()
            .any(|candidate| candidate == actual_raw.trim())
    {
        lines.remove(index);
        let rest = lines.join("\n");
        let rest = rest.trim_start_matches('\n');
        return if rest.is_empty() {
            String::new()
        } else {
            format!("\n{rest}")
        };
    }
    content.to_owned()
}

fn end_insert_index(doc: &ParsedDoc) -> usize {
    if doc.lines.last().is_some_and(|line| line.is_empty()) {
        doc.lines.len() - 1
    } else {
        doc.lines.len()
    }
}

fn text_after_table_edit(
    doc: &ParsedDoc,
    index: usize,
    input: &DocEditInput,
) -> StudioResult<String> {
    let blocks = find_tables(doc, index);
    let table_index = input.table_index.unwrap_or(0) as usize;
    let block = blocks.get(table_index).cloned().ok_or_else(|| {
        StudioError::new(
            "TABLE_NOT_FOUND",
            table_index.to_string(),
            "先用 doc_read section 查看 tables",
        )
    })?;
    let mut block = block;
    match input.action.as_str() {
        "edit_table_cell" => {
            let row = input
                .row
                .ok_or_else(|| invalid("edit_table_cell 需要 row", "传入数据行索引"))?
                as usize;
            let column = input
                .column
                .ok_or_else(|| invalid("edit_table_cell 需要 column", "传入列索引"))?
                as usize;
            let value = input.value.clone().unwrap_or_default();
            let target = block.rows.get_mut(row).ok_or_else(|| {
                StudioError::new("TABLE_ROW_NOT_FOUND", row.to_string(), "核对行号")
            })?;
            if column >= target.len() {
                return Err(StudioError::new(
                    "TABLE_COLUMN_NOT_FOUND",
                    column.to_string(),
                    "核对列号",
                ));
            }
            target[column] = value;
        }
        "upsert_table_row" => {
            let row = input.row.unwrap_or(block.rows.len() as u32) as usize;
            let values = input
                .values
                .clone()
                .or_else(|| input.cells.clone())
                .or_else(|| input.row_values.clone())
                .unwrap_or_default();
            if row > block.rows.len() {
                return Err(StudioError::new(
                    "TABLE_ROW_NOT_FOUND",
                    row.to_string(),
                    "只能追加或更新已有数据行",
                ));
            }
            let mut new_row = vec![String::new(); block.header.len()];
            for (index, value) in values.into_iter().enumerate() {
                if index < new_row.len() {
                    new_row[index] = value;
                }
            }
            if row == block.rows.len() {
                block.rows.push(new_row);
            } else {
                block.rows[row] = new_row;
            }
        }
        "delete_table_row" => {
            let row = input
                .row
                .ok_or_else(|| invalid("delete_table_row 需要 row", "传入数据行索引"))?
                as usize;
            if row >= block.rows.len() {
                return Err(StudioError::new(
                    "TABLE_ROW_NOT_FOUND",
                    row.to_string(),
                    "核对行号",
                ));
            }
            block.rows.remove(row);
        }
        _ => unreachable!(),
    }
    let formatted = format_table(&block);
    let mut lines = doc.lines.clone();
    lines.splice(block.start..block.end, formatted);
    Ok(lines.join("\n"))
}

fn text_value(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(text)) => Some(text.trim().to_owned()),
        Some(Value::Array(items)) => Some(
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(", "),
        ),
        Some(Value::Null) | None => None,
        Some(other) => Some(other.to_string()),
    }
}

fn rule_block_from_input(
    op: &DocEditInput,
) -> StudioResult<(String, Option<String>, String, usize)> {
    let empty = Map::new();
    let object = op
        .rule
        .as_ref()
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let id = object
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or_else(|| op.rule_id.clone())
        .or_else(|| op.anchor.clone())
        .ok_or_else(|| invalid("upsert_rule 需要 rule.id / rule_id / anchor", "传入规则 id"))?;
    validate_id(&id)?;
    let pick = |key: &str, top: &Option<String>| -> Option<String> {
        object
            .get(key)
            .and_then(|value| text_value(Some(value)))
            .or_else(|| top.as_ref().map(|text| text.trim().to_owned()))
    };
    let source_refs = object
        .get("source_refs")
        .and_then(|value| text_value(Some(value)))
        .or_else(|| {
            op.source_refs
                .as_ref()
                .and_then(|value| text_value(Some(value)))
        })
        .unwrap_or_default();
    let status = pick("status", &op.status)
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !["decided", "assumed", "unresolved"].contains(&status.as_str()) {
        return Err(invalid(
            "upsert_rule status 必须是 decided | assumed | unresolved",
            "检查规则 status",
        ));
    }
    let fields = [
        ("decision", pick("decision", &op.decision)),
        ("actor", pick("actor", &op.actor)),
        ("precondition", pick("precondition", &op.precondition)),
        ("effect", pick("effect", &op.effect)),
        ("failure", pick("failure", &op.failure)),
    ];
    for (name, value) in &fields {
        if value.as_deref().is_none_or(|text| text.is_empty()) {
            return Err(invalid(
                format!("upsert_rule 缺少 {name}"),
                "补齐 8 个结构化规则字段",
            ));
        }
    }
    if source_refs.is_empty() {
        return Err(invalid(
            "upsert_rule 缺少 source_refs",
            "补齐 8 个结构化规则字段",
        ));
    }
    let clean = |text: &str| text.replace(['\n', '\r'], " ").trim().to_owned();
    let mut content = String::new();
    content.push_str(&format!("- **status**: {}\n", clean(&status)));
    content.push_str(&format!("- **source_refs**: {}\n", clean(&source_refs)));
    for (name, value) in fields {
        content.push_str(&format!(
            "- **{name}**: {}\n",
            clean(value.as_deref().unwrap_or(""))
        ));
    }
    let explicit_title = op
        .title
        .as_deref()
        .or_else(|| object.get("title").and_then(Value::as_str))
        .map(clean)
        .filter(|text| !text.is_empty());
    Ok((
        id,
        explicit_title,
        content.trim_end().to_owned(),
        op.level.unwrap_or(3) as usize,
    ))
}

fn apply_single_edit(text: &str, op: &DocEditInput, allow_locked: bool) -> StudioResult<String> {
    let doc = parse_doc(text);
    match op.action.as_str() {
        "replace_section" => {
            let index = require_section(&doc, require_anchor(op)?)?;
            clause_lock(&doc, index, allow_locked)?;
            let section = &doc.sections[index];
            let own_only = op.own_only.unwrap_or(false);
            let splice_end = if own_only {
                own_end(&doc, index)
            } else {
                section.end
            };
            let heading = if let Some(title) = op.title.as_deref() {
                build_heading(
                    section.level,
                    section.explicit.then_some(section.anchor.as_str()),
                    title,
                    section.locked,
                )
            } else {
                doc.lines[section.start].clone()
            };
            let content =
                strip_duplicate_heading(&op.content.clone().unwrap_or_default(), &heading);
            let mut replacement: Vec<String> = vec![heading];
            let trimmed = content.trim_end_matches('\n');
            if !trimmed.is_empty() {
                replacement.extend(trimmed.split('\n').map(str::to_owned));
            }
            if own_only && splice_end < section.end {
                replacement.push(String::new());
            }
            let mut lines = doc.lines.clone();
            lines.splice(section.start..splice_end, replacement);
            Ok(lines.join("\n"))
        }
        "insert_section" => {
            let new_anchor = op
                .new_anchor
                .clone()
                .or_else(|| op.anchor.clone())
                .ok_or_else(|| {
                    invalid(
                        "insert_section 需要新章节 anchor",
                        "传入 anchor 或 new_anchor",
                    )
                })?;
            validate_id(&new_anchor)?;
            if doc
                .sections
                .iter()
                .any(|section| section.anchor == new_anchor)
            {
                return Err(StudioError::new(
                    "DUPLICATE_ANCHOR",
                    new_anchor,
                    "显式锚点不能重复",
                ));
            }
            let target = op
                .relative_to
                .clone()
                .or_else(|| op.before.clone())
                .or_else(|| op.after.clone())
                .or_else(|| {
                    if op.new_anchor.is_some() {
                        op.anchor.clone()
                    } else {
                        None
                    }
                });
            let mut position = op.position.clone().unwrap_or_else(|| {
                if op.before.is_some() {
                    "before".into()
                } else if op.after.is_some() {
                    "after".into()
                } else {
                    "end".into()
                }
            });
            if op.before.is_some() {
                position = "before".into();
            }
            if op.after.is_some() {
                position = "after".into();
            }
            let level = op.level.unwrap_or(2).clamp(1, 6) as usize;
            let title = op.title.clone().unwrap_or_else(|| "新章节".to_owned());
            let heading = build_heading(level, Some(&new_anchor), &title, false);
            let content =
                strip_duplicate_heading(&op.content.clone().unwrap_or_default(), &heading);
            let block = format!("{heading}\n{}", content.trim_end_matches('\n'));
            let insert_at = match (target.as_deref(), position.as_str()) {
                (Some(target_anchor), "before") => doc
                    .sections
                    .get(require_section(&doc, target_anchor)?)
                    .map(|s| s.start)
                    .unwrap(),
                (Some(target_anchor), "after") => doc
                    .sections
                    .get(require_section(&doc, target_anchor)?)
                    .map(|s| s.end)
                    .unwrap(),
                _ => end_insert_index(&doc),
            };
            let mut lines = doc.lines.clone();
            lines.splice(insert_at..insert_at, block.split('\n').map(str::to_owned));
            Ok(lines.join("\n"))
        }
        "delete_section" => {
            let index = require_section(&doc, require_anchor(op)?)?;
            clause_lock(&doc, index, allow_locked)?;
            let section = &doc.sections[index];
            let mut lines = doc.lines.clone();
            lines.splice(section.start..section.end, std::iter::empty::<String>());
            Ok(lines.join("\n"))
        }
        "upsert_rule" => {
            let (id, explicit_title, block_content, level) = rule_block_from_input(op)?;
            let existing = section_by_anchor(&doc, &id);
            if let Some(index) = existing {
                clause_lock(&doc, index, allow_locked)?;
            }
            let (title, locked) = match existing {
                Some(index) => (
                    explicit_title.unwrap_or_else(|| doc.sections[index].title.clone()),
                    doc.sections[index].locked,
                ),
                None => (
                    explicit_title.unwrap_or_else(|| format!("规则 {id}")),
                    false,
                ),
            };
            let mut block = String::new();
            block.push_str(&build_heading(level, Some(&id), &title, locked));
            block.push('\n');
            block.push_str(&block_content);
            let mut lines = doc.lines.clone();
            match existing {
                Some(index) => {
                    let section = &doc.sections[index];
                    lines.splice(
                        section.start..section.end,
                        block.split('\n').map(str::to_owned),
                    );
                }
                None => {
                    let at = end_insert_index(&doc);
                    lines.splice(at..at, block.split('\n').map(str::to_owned));
                }
            }
            Ok(lines.join("\n"))
        }
        "edit_table_cell" | "upsert_table_row" | "delete_table_row" => {
            let index = require_section(&doc, require_anchor(op)?)?;
            clause_lock(&doc, index, allow_locked)?;
            text_after_table_edit(&doc, index, op)
        }
        "set_lock" => {
            if !allow_locked {
                return Err(StudioError::new(
                    "LOCK_HUMAN_ONLY",
                    "set_lock 只能由人工 UI 通道调用",
                    "在文档视图中点击锁定/解锁",
                ));
            }
            let index = require_section(&doc, require_anchor(op)?)?;
            let want = op.locked.unwrap_or(!doc.sections[index].locked);
            let mut lines = doc.lines.clone();
            let line = lines[doc.sections[index].start].trim_end().to_owned();
            let line = if want {
                if line.contains("<!-- pm:locked -->") {
                    line
                } else {
                    format!("{line} <!-- pm:locked -->")
                }
            } else {
                line.replace("<!-- pm:locked -->", "").trim_end().to_owned()
            };
            lines[doc.sections[index].start] = line;
            Ok(lines.join("\n"))
        }
        other => Err(invalid(
            format!("未知 doc_edit action：{other}"),
            "合法 action：replace_section / insert_section / delete_section / upsert_rule / edit_table_cell / upsert_table_row / delete_table_row / set_lock / comment_add / comment_resolve / comment_delete / batch / undo / redo / undo_group / accept_group；可调 pm_tool_search(names:[\"doc_edit\"], include_schema:true) 查看示例",
        )),
    }
}

fn history_entry(
    before: &str,
    after: &str,
    owner: &str,
    actor_id: &str,
    group_id: Option<&str>,
    summary: &str,
) -> Value {
    json!({
        "id": format!("entry-{}", &digest(format!("{}:{}:{}", now_ms(), before.len(), after.len()).as_bytes())[..16]),
        "at": now_ms(),
        "owner": owner,
        "actor_id": actor_id,
        "group_id": group_id,
        "undone": false,
        "before": before,
        "after": after,
        "before_digest": digest(before.as_bytes()),
        "after_digest": digest(after.as_bytes()),
        "summary": summary,
    })
}

#[allow(clippy::too_many_arguments)]
fn touch_checkpoint(
    history: &mut Value,
    group_id: &str,
    actor_id: &str,
    owner: &str,
    before: &str,
    after: &str,
    entry_id: &str,
    summary: &str,
) -> StudioResult<()> {
    let checkpoints = history["checkpoints"].as_array_mut().unwrap();
    let before_digest = digest(before.as_bytes());
    let after_digest = digest(after.as_bytes());
    if let Some(checkpoint) = checkpoints
        .iter_mut()
        .find(|item| item["group_id"] == group_id)
    {
        if checkpoint["actor_id"].as_str() != Some(actor_id)
            || checkpoint["owner"].as_str() != Some(owner)
        {
            return Err(StudioError::new(
                "GROUP_OWNERSHIP_MISMATCH",
                group_id,
                "同一 group_id 只能由首次创建的 actor_id 复用",
            ));
        }
        if checkpoint["interrupted"].as_bool() != Some(true)
            && checkpoint["after_digest"].as_str() != Some(before_digest.as_str())
        {
            checkpoint["interrupted"] = json!(true);
            checkpoint["interrupted_at"] = json!(now_ms());
        }
        checkpoint["after_digest"] = json!(after_digest);
        checkpoint["after"] = json!(after);
        checkpoint["updated_at"] = json!(now_ms());
        if let Some(steps) = checkpoint["steps"].as_array_mut() {
            steps.push(json!(entry_id));
        }
    } else {
        checkpoints.push(json!({
            "group_id": group_id,
            "owner": owner,
            "actor_id": actor_id,
            "created_at": now_ms(),
            "updated_at": now_ms(),
            "steps": [entry_id],
            "before": before,
            "after": after,
            "before_digest": before_digest,
            "after_digest": after_digest,
            "interrupted": false,
            "accepted": false,
            "summary": summary,
        }));
        while checkpoints.len() > CHECKPOINT_LIMIT {
            checkpoints.remove(0);
        }
    }
    Ok(())
}

fn history_snapshot_baseline(history: &Value, expected_digest: &str) -> Option<String> {
    let entries = history["entries"].as_array()?;
    for entry in entries.iter().rev() {
        if entry["after_digest"].as_str() == Some(expected_digest)
            && let Some(text) = entry["after"].as_str()
        {
            return Some(text.to_owned());
        }
        if entry["before_digest"].as_str() == Some(expected_digest)
            && let Some(text) = entry["before"].as_str()
        {
            return Some(text.to_owned());
        }
    }
    None
}

fn rebase_anchor(input: &DocEditInput) -> Option<String> {
    if input.anchor.is_some() {
        input.anchor.clone()
    } else if let Some(ops) = &input.ops {
        ops.iter()
            .find_map(|op| op.get("anchor").and_then(Value::as_str).map(str::to_owned))
    } else {
        None
    }
}

fn doc_edit_impl(root: &Path, input: &DocEditInput, ui: bool) -> StudioResult<Value> {
    let root = root.canonicalize()?;
    if input.path.is_empty() {
        return Err(StudioError::new(
            "PATH_REJECTED",
            "",
            "传入项目内相对 Markdown 路径",
        ));
    }
    let workspace = Workspace::open(&root)?;
    let dir = sidecar_dir(&root, &input.path)?;
    let result = doc_edit_locked(&workspace, &dir, input, ui);
    drop(workspace);
    if result.is_ok()
        && let Some(run_id) = input.run_id.as_deref()
    {
        let _ = crate::workbench::requests::renew_doc_lease_by_run(&root, run_id);
    }
    result
}

fn doc_edit_locked(
    workspace: &Workspace,
    dir: &Path,
    input: &DocEditInput,
    ui: bool,
) -> StudioResult<Value> {
    let root = workspace.root();
    let revision = workspace.snapshot()?.revision;
    let (text, file_digest) = read_doc_text(root, &input.path)?;
    let save = |content: &str, history: &mut Value| {
        save_document(
            workspace,
            &revision,
            &input.path,
            content,
            history,
            ui || input.sync_contract != Some(false),
        )
    };
    let mut history = read_history(dir)?;
    if history["entries"].is_null() {
        history["entries"] = json!([]);
    }
    if history["checkpoints"].is_null() {
        history["checkpoints"] = json!([]);
    }
    let action = input.action.as_str();
    let default_owner = if ui { "human" } else { "ai" };
    match action {
        "undo" | "redo" => {
            if !ui && input.owner.as_deref() == Some("human") {
                return Err(invalid(
                    "AI 通道不能撤销人工修改（owner=human）",
                    "仅工作台人工 UI 可撤销人工修改",
                ));
            }
            let owner = if ui {
                input.owner.as_deref().unwrap_or("human")
            } else {
                "ai"
            };
            if !matches!(owner, "human" | "ai") {
                return Err(invalid("owner 只能是 human 或 ai", "使用默认 owner"));
            }
            let entries = history["entries"].as_array_mut().unwrap();
            let index = if action == "undo" {
                entries
                    .iter()
                    .rposition(|entry| entry["owner"] == owner && entry["undone"] != true)
            } else {
                entries
                    .iter()
                    .rposition(|entry| entry["owner"] == owner && entry["undone"] == true)
            };
            let Some(index) = index else {
                return Ok(json!({"undone": false, "file_digest": file_digest}));
            };
            let entry = entries[index].clone();
            let expected = if action == "undo" {
                entry["after_digest"].as_str().unwrap_or("")
            } else {
                entry["before_digest"].as_str().unwrap_or("")
            };
            if expected != file_digest {
                return Err(StudioError::new(
                    "UNDO_CONFLICT",
                    "文档在撤销前已再次变化",
                    "重新读取后重试",
                ));
            }
            let target = if action == "undo" {
                entry["before"].as_str().unwrap_or("")
            } else {
                entry["after"].as_str().unwrap_or("")
            };
            entries[index]["undone"] = json!(action == "undo");
            let updated = entries[index].clone();
            let sync = save(target, &mut history)?;
            return Ok(
                json!({"changed":true, "contract_sync":sync, "undone": action == "undo", "redo": action == "redo", "entry": updated, "file_digest": digest(target.as_bytes())}),
            );
        }
        "undo_group" => {
            let group_id = input
                .group_id
                .as_deref()
                .ok_or_else(|| invalid("undo_group 需要 group_id", "传入 group_id"))?;
            let checkpoints = history["checkpoints"].as_array_mut().unwrap();
            let index = checkpoints
                .iter()
                .position(|item| item["group_id"] == group_id)
                .ok_or_else(|| StudioError::new("GROUP_NOT_FOUND", group_id, "没有对应检查点"))?;
            let checkpoint = &mut checkpoints[index];
            if let Some(actor) = input.actor_id.as_deref()
                && checkpoint["actor_id"].as_str() != Some(actor)
            {
                return Err(StudioError::new(
                    "GROUP_OWNERSHIP_MISMATCH",
                    group_id,
                    "group_id 不属于该 actor_id",
                ));
            }
            if checkpoint["interrupted"].as_bool() == Some(true) {
                return Err(StudioError::new(
                    "UNDO_CONFLICT",
                    group_id,
                    "该轮次中途被人类修改（interrupted），拒绝覆盖",
                ));
            }
            if checkpoint["after_digest"].as_str() != Some(file_digest.as_str()) {
                checkpoint["interrupted"] = json!(true);
                save_sidecar_json(dir, "history.json", &history)?;
                return Err(StudioError::new(
                    "UNDO_CONFLICT",
                    group_id,
                    "该轮次之后文档又发生变化，拒绝覆盖",
                ));
            }
            let before = checkpoint["before"].as_str().unwrap_or("").to_owned();
            checkpoint["undone"] = json!(true);
            for entry in history["entries"].as_array_mut().unwrap() {
                if entry["group_id"] == group_id {
                    entry["undone"] = json!(true);
                }
            }
            let sync = save(&before, &mut history)?;
            return Ok(
                json!({"changed":true, "contract_sync":sync, "undone_group": true, "group_id": group_id, "file_digest": digest(before.as_bytes())}),
            );
        }
        "accept_group" => {
            let group_id = input
                .group_id
                .as_deref()
                .ok_or_else(|| invalid("accept_group 需要 group_id", "传入 group_id"))?;
            let checkpoints = history["checkpoints"].as_array_mut().unwrap();
            let checkpoint = checkpoints
                .iter_mut()
                .find(|item| item["group_id"] == group_id)
                .ok_or_else(|| StudioError::new("GROUP_NOT_FOUND", group_id, "没有对应检查点"))?;
            checkpoint["accepted"] = json!(true);
            checkpoint["accepted_at"] = json!(now_ms());
            save_sidecar_json(dir, "history.json", &history)?;
            return Ok(json!({"accepted": true, "group_id": group_id, "file_digest": file_digest}));
        }
        "comment_add" | "comment_resolve" | "comment_delete" => {
            let mut comments = read_comments(dir);
            let items = comments["comments"].as_array_mut().unwrap();
            if action == "comment_add" {
                let anchor = require_anchor(input)?;
                require_section(&parse_doc(&text), anchor)?;
                let body = input
                    .text
                    .clone()
                    .or_else(|| input.comment_text.clone())
                    .or_else(|| input.content.clone())
                    .unwrap_or_default();
                if body.trim().is_empty() || body.chars().count() > 4000 {
                    return Err(invalid("批注内容需 1 至 4000 字符", "填写批注"));
                }
                let comment = json!({
                    "id": format!("comment-{}", &digest(format!("{}:{}:{}", anchor, body, now_ms()).as_bytes())[..12]),
                    "anchor": anchor,
                    "text": body,
                    "author": input.author.clone().unwrap_or_else(|| "human".into()),
                    "created_at": now_ms(),
                    "resolved": false,
                    "resolved_at": null,
                });
                items.push(comment.clone());
                save_sidecar_json(dir, "comments.json", &comments)?;
                return Ok(json!({"comment": comment, "file_digest": file_digest}));
            }
            let comment_id = input
                .comment_id
                .as_deref()
                .ok_or_else(|| invalid("需要 comment_id", "传入 comment_id"))?;
            let index = items
                .iter()
                .position(|item| item["id"] == comment_id)
                .ok_or_else(|| {
                    StudioError::new(
                        "COMMENT_NOT_FOUND",
                        comment_id,
                        "先用 doc_read comments 查看批注",
                    )
                })?;
            if action == "comment_resolve" {
                items[index]["resolved"] = json!(true);
                items[index]["resolved_at"] = json!(now_ms());
                let comment = items[index].clone();
                save_sidecar_json(dir, "comments.json", &comments)?;
                return Ok(json!({"comment": comment, "file_digest": file_digest}));
            }
            items.remove(index);
            save_sidecar_json(dir, "comments.json", &comments)?;
            return Ok(json!({"deleted": comment_id, "file_digest": file_digest}));
        }
        _ => {}
    }

    // expected_digest + 同文件跨章节自动 rebase。
    let mut rebased = false;
    if let Some(expected) = input.expected_digest.as_deref()
        && expected != file_digest
    {
        let baseline = history_snapshot_baseline(&history, expected).ok_or_else(|| {
            StudioError::new(
                "REVISION_CONFLICT",
                "expected_digest 已过期",
                "重新读取文档后再编辑",
            )
        })?;
        let old = parse_doc(&baseline);
        let now = parse_doc(&text);
        let anchor = rebase_anchor(input).ok_or_else(|| {
            StudioError::new(
                "REVISION_CONFLICT",
                "缺少可重定位的 anchor",
                "重新读取文档后再编辑",
            )
        })?;
        let own_only = input.own_only.unwrap_or(false);
        match (
            text_by_anchor(&old, &anchor, own_only),
            text_by_anchor(&now, &anchor, own_only),
        ) {
            (Some(old_text), Some(new_text)) if old_text == new_text => {}
            (Some(_), Some(_)) => {
                return Err(StudioError::new(
                    "REVISION_CONFLICT",
                    "目标章节已被并发修改",
                    "重新读取后再编辑",
                ));
            }
            (None, None) => {}
            _ => {
                return Err(StudioError::new(
                    "REVISION_CONFLICT",
                    "目标章节已被删除或新增",
                    "重新读取后再编辑",
                ));
            }
        }
        rebased = true;
    }

    if !ui && input.owner.as_deref() == Some("human") {
        return Err(invalid(
            "AI 通道不能伪造 owner=human",
            "CLI/MCP 调用请使用默认 owner=ai",
        ));
    }
    let owner = if ui {
        input.owner.as_deref().unwrap_or(default_owner)
    } else {
        "ai"
    };
    if !matches!(owner, "human" | "ai") {
        return Err(invalid("owner 只能是 human 或 ai", "使用默认 owner"));
    }
    let actor_id = input.actor_id.clone().unwrap_or_else(|| {
        if owner == "human" {
            "human".into()
        } else {
            "ai".into()
        }
    });
    let summary = input
        .summary
        .clone()
        .unwrap_or_else(|| input.action.clone());
    let (new_text, changed) = if action == "batch" {
        let ops = input.ops.clone().unwrap_or_default();
        if ops.is_empty() || ops.len() > MAX_BATCH {
            return Err(invalid("batch 需要 1 至 32 条操作", "传入 ops"));
        }
        let mut working = text.clone();
        for (index, op_value) in ops.iter().enumerate() {
            let mut op: DocEditInput =
                serde_json::from_value(op_value.clone()).map_err(|error| {
                    invalid(
                        format!("batch 第 {} 条无效：{error}", index + 1),
                        "检查 ops 内字段",
                    )
                })?;
            if op.path.is_empty() {
                op.path = input.path.clone();
            }
            if matches!(
                op.action.as_str(),
                "comment_add"
                    | "comment_resolve"
                    | "comment_delete"
                    | "set_lock"
                    | "undo"
                    | "redo"
                    | "undo_group"
                    | "accept_group"
                    | "batch"
            ) {
                return Err(invalid(
                    "batch 只接受内容编辑动作",
                    "拆出批注/锁/撤销等外层操作",
                ));
            }
            working = apply_single_edit(&working, &op, ui)?;
        }
        (working, true)
    } else {
        let new_text = apply_single_edit(&text, input, ui)?;
        let changed = new_text != text;
        (new_text, changed)
    };

    let contract_sync = if changed {
        let mut entry = history_entry(
            &text,
            &new_text,
            owner,
            &actor_id,
            input.group_id.as_deref(),
            &summary,
        );
        let mut anchors: Vec<String> = Vec::new();
        if let Some(anchor) = input.anchor.as_deref() {
            anchors.push(anchor.to_owned());
        }
        if let Some(ops) = input.ops.as_deref() {
            for op in ops {
                if let Some(anchor) = op.get("anchor").and_then(Value::as_str) {
                    anchors.push(anchor.to_owned());
                }
            }
        }
        entry["anchors"] = json!(anchors);
        let entry_id = entry["id"].as_str().unwrap_or("").to_owned();
        history["entries"].as_array_mut().unwrap().push(entry);
        while history["entries"].as_array().unwrap().len() > HISTORY_LIMIT {
            history["entries"].as_array_mut().unwrap().remove(0);
        }
        if owner == "ai"
            && let Some(group_id) = input.group_id.as_deref()
        {
            touch_checkpoint(
                &mut history,
                group_id,
                &actor_id,
                owner,
                &text,
                &new_text,
                &entry_id,
                &summary,
            )?;
        }
        save(&new_text, &mut history)?
    } else {
        no_contract_sync()
    };
    let final_digest = digest(new_text.as_bytes());
    Ok(json!({
        "path": norm(&input.path),
        "action": action,
        "file_digest": final_digest,
        "contract_sync": contract_sync,
        "changed": changed,
        "rebased": rebased,
        "owner": owner,
        "group_id": input.group_id,
        "summary": summary,
        "entry_count": history["entries"].as_array().map_or(0, Vec::len),
    }))
}

pub fn doc_edit(root: &Path, input: &DocEditInput) -> StudioResult<Value> {
    if input.action == "compile_contract" {
        return doc_compile_contract(
            root,
            &DocCompileContractInput {
                path: input.path.clone(),
                write: input.write,
                rule_contract_path: input.rule_contract_path.clone(),
            },
        );
    }
    doc_edit_impl(root, input, false)
}

/// 仅工作台人工编辑可以操作锁定章节，和 Agent 共用相同的 M1 事务。
pub fn doc_edit_ui(root: &Path, input: &DocEditInput) -> StudioResult<Value> {
    doc_edit_impl(root, input, true)
}

/// Studio「清单 / 流程」空态的一键标准骨架：走 M1 原子提交，已存在则绝不覆盖。
pub fn doc_create_scaffold(root: &Path, template: &str) -> StudioResult<Value> {
    let (file_name, content) = match template {
        "feature-list" => (
            "feature-list.md",
            include_str!("../.agents/skills/pm-studio/references/templates/feature-list.md"),
        ),
        "business-flow" => (
            "business-flow.md",
            include_str!("../.agents/skills/pm-studio/references/templates/business-flow.md"),
        ),
        other => {
            return Err(invalid(
                format!("未知骨架模板 {other}"),
                "template 使用 feature-list 或 business-flow",
            ));
        }
    };
    let workspace = crate::workspace::Workspace::open(root)?;
    let path = format!("{}/{}", workspace.data_path("artifacts"), file_name);
    let full = checked_path(workspace.root(), &path)?;
    if full.exists() {
        return Ok(json!({
            "created": false, "exists": true, "path": path, "template": template
        }));
    }
    let revision = workspace.snapshot()?.revision;
    let seed = digest(format!("{template}:{revision}:{}", std::process::id()).as_bytes());
    let mut operation_id = format!("doc-scaffold-{}-{}", template.replace('-', ""), &seed[..12]);
    let mut attempt = 0u32;
    while checked_path(
        workspace.root(),
        &format!(".pm-studio/transactions/{operation_id}.json"),
    )?
    .exists()
    {
        attempt += 1;
        operation_id = format!(
            "doc-scaffold-{}-{}-{attempt}",
            template.replace('-', ""),
            &seed[..12]
        );
    }
    let receipt = workspace.commit(crate::contracts::ChangeSet {
        operation_id,
        expected_revision: revision,
        reason: format!("创建 {template} 标准骨架"),
        changes: vec![crate::contracts::FileChange {
            path: path.clone(),
            content: content.to_owned(),
            encoding: None,
            deleted: false,
        }],
    })?;
    Ok(json!({
        "created": true,
        "exists": false,
        "path": path,
        "template": template,
        "bytes": content.len(),
        "revision": receipt.revision,
    }))
}
