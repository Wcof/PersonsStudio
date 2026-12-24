//! WP5：存量项目只读前置扫描。纯文件读取，不执行任何扫描项目的脚本。
use crate::{contracts::StudioResult, workspace::checked_path};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeSet, fs, path::Path};

#[derive(Debug, Clone, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ProjectAdoptScanInput {
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub max_pages: Option<usize>,
    #[serde(default)]
    pub max_files: Option<usize>,
}

const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".cache",
    ".pm-studio",
    ".tmp",
];

fn is_image(name: &str) -> bool {
    [".png", ".jpg", ".jpeg", ".webp"]
        .iter()
        .any(|extension| name.to_ascii_lowercase().ends_with(extension))
}

fn is_doc(name: &str) -> bool {
    [".md", ".txt"]
        .iter()
        .any(|extension| name.to_ascii_lowercase().ends_with(extension))
}

fn is_binary_doc(name: &str) -> bool {
    [".docx", ".pdf", ".xlsx"]
        .iter()
        .any(|extension| name.to_ascii_lowercase().ends_with(extension))
}

struct Walk {
    files: Vec<String>,
    limit: usize,
    truncated: bool,
}

impl Walk {
    fn visit(&mut self, base: &Path, dir: &Path, depth: usize) {
        if self.files.len() >= self.limit || depth > 16 {
            self.truncated = true;
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        let mut items: Vec<_> = entries.filter_map(Result::ok).collect();
        items.sort_by_key(|entry| entry.file_name());
        for entry in items {
            if self.files.len() >= self.limit {
                self.truncated = true;
                return;
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if kind.is_dir() {
                if SKIP_DIRS.contains(&name.as_str()) || name.starts_with(".pm-studio-write-") {
                    continue;
                }
                self.visit(base, &entry.path(), depth + 1);
            } else if kind.is_file()
                && let Ok(relative) = entry.path().strip_prefix(base)
            {
                self.files
                    .push(relative.to_string_lossy().replace('\\', "/"));
            }
        }
    }
}

fn read_text(path: &Path) -> Option<String> {
    let metadata = fs::metadata(path).ok()?;
    if metadata.len() > 2 * 1024 * 1024 {
        return None;
    }
    fs::read_to_string(path).ok()
}

fn detect_kind(files: &[String]) -> &'static str {
    let has_axure = files.iter().any(|file| {
        file.ends_with("data/document.js") || file.contains("resources/scripts/axure/")
    });
    if has_axure {
        return "axure";
    }
    let has_source = files.iter().any(|file| {
        file == "package.json"
            || file.starts_with("src/pages/")
            || file.starts_with("src/views/")
            || file.starts_with("src/router")
            || file.starts_with("src/routes")
    });
    if has_source {
        return "source";
    }
    if files
        .iter()
        .any(|file| is_doc(file) || is_image(file) || is_binary_doc(file))
    {
        return "pm-docs";
    }
    "unknown"
}

fn package_names(text: &str) -> BTreeSet<String> {
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        return BTreeSet::new();
    };
    let mut names = BTreeSet::new();
    for field in ["dependencies", "devDependencies", "peerDependencies"] {
        if let Some(object) = value[field].as_object() {
            for name in object.keys() {
                names.insert(name.to_ascii_lowercase());
            }
        }
    }
    names
}

fn has_prefix(names: &BTreeSet<String>, prefix: &str) -> bool {
    names.iter().any(|name| {
        name == prefix
            || name.starts_with(&format!("{prefix}-"))
            || name.starts_with(&format!("{prefix}/"))
    })
}

fn source_frameworks(names: &BTreeSet<String>) -> (Vec<String>, Vec<String>) {
    let mut frameworks = Vec::new();
    let mut ui = Vec::new();
    if names.contains("vue") || has_prefix(names, "@vue") {
        frameworks.push("Vue".to_string());
    }
    if names.contains("react") || names.contains("react-dom") {
        frameworks.push("React".to_string());
    }
    if names.contains("next") {
        frameworks.push("Next.js".to_string());
    }
    if names.contains("nuxt") {
        frameworks.push("Nuxt".to_string());
    }
    if names.contains("svelte") {
        frameworks.push("Svelte".to_string());
    }
    if names.contains("antd")
        || names.contains("ant-design-vue")
        || has_prefix(names, "@ant-design")
    {
        ui.push("Ant Design".to_string());
    }
    if names.contains("element-plus") || names.contains("element-ui") {
        ui.push("Element Plus".to_string());
    }
    if names.contains("@carbon/react") || names.contains("carbon-components-react") {
        ui.push("Carbon".to_string());
    }
    if names.contains("tailwindcss") {
        ui.push("Tailwind CSS".to_string());
    }
    (frameworks, ui)
}

fn extract_route_paths(text: &str) -> Vec<String> {
    let bytes = text.as_bytes();
    let mut routes = Vec::new();
    let mut index = 0;
    while index + 4 <= bytes.len() {
        if &bytes[index..index + 4] != b"path" {
            index += 1;
            continue;
        }
        let before_ok = index == 0 || !bytes[index - 1].is_ascii_alphanumeric();
        let mut cursor = index + 4;
        while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
            cursor += 1;
        }
        if !before_ok || cursor >= bytes.len() || bytes[cursor] != b':' {
            index += 1;
            continue;
        }
        cursor += 1;
        while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
            cursor += 1;
        }
        if cursor >= bytes.len() || !matches!(bytes[cursor], b'\'' | b'"' | b'`') {
            index += 1;
            continue;
        }
        let quote = bytes[cursor];
        cursor += 1;
        let start = cursor;
        while cursor < bytes.len() && bytes[cursor] != quote {
            cursor += 1;
        }
        if cursor > start
            && cursor - start < 200
            && let Ok(value) = std::str::from_utf8(&bytes[start..cursor])
        {
            let value = value.trim();
            if !value.is_empty() && !value.contains(char::is_whitespace) {
                routes.push(if value.starts_with('/') {
                    value.to_string()
                } else {
                    format!("/{value}")
                });
            }
        }
        index = cursor.saturating_add(1);
    }
    routes
}

fn page_route_from_file(file: &str) -> Option<String> {
    let prefixes = ["src/pages/", "src/views/", "app/", "src/app/"];
    let prefix = prefixes.iter().find(|prefix| file.starts_with(**prefix))?;
    let mut rest = &file[prefix.len()..];
    for extension in [".vue", ".tsx", ".jsx", ".ts", ".js", ".html"] {
        if rest.to_ascii_lowercase().ends_with(extension) {
            rest = &rest[..rest.len() - extension.len()];
            break;
        }
    }
    if rest.ends_with("/index") {
        rest = &rest[..rest.len() - "/index".len()];
    }
    let route = rest.trim_matches('/').to_string();
    Some(if route.is_empty() {
        "/".into()
    } else {
        format!("/{route}")
    })
}

type SourceScan = (
    Vec<Value>,
    Vec<(String, String, String)>,
    Vec<String>,
    Vec<String>,
);

fn scan_source(root: &Path, files: &[String], page_limit: usize) -> SourceScan {
    let mut frameworks = Vec::new();
    let mut ui_libraries = Vec::new();
    for file in ["package.json"] {
        if let Some(text) = read_text(&root.join(file)) {
            let names = package_names(&text);
            let (f, u) = source_frameworks(&names);
            frameworks = f;
            ui_libraries = u;
        }
    }
    let mut pages = Vec::new();
    let mut seen_routes = BTreeSet::new();
    for file in files {
        if (file.contains("router") || file.contains("routes"))
            && let Some(text) = read_text(&root.join(file))
        {
            for route in extract_route_paths(&text) {
                if seen_routes.insert(route.clone()) {
                    let name = route
                        .trim_start_matches('/')
                        .split('/')
                        .next()
                        .unwrap_or("home");
                    pages.push(json!({"name": if name.is_empty() { "首页" } else { name }, "route": route, "file": file, "source": "router", "level": 0}));
                }
            }
        }
    }
    for file in files {
        if let Some(route) = page_route_from_file(file) {
            let stem = file
                .rsplit('/')
                .next()
                .unwrap_or(file)
                .split('.')
                .next()
                .unwrap_or(file);
            pages.push(json!({"name": stem, "route": route, "file": file, "source": "page_dir", "level": 0}));
            seen_routes.insert(route);
        }
    }
    pages.sort_by_key(|page| page["route"].as_str().unwrap_or("").to_string());
    pages.truncate(page_limit);
    let mut tokens = Vec::new();
    let mut seen_tokens = BTreeSet::new();
    for file in files {
        let lower = file.to_ascii_lowercase();
        if lower.ends_with(".css")
            || lower.ends_with(".scss")
            || lower.ends_with(".less")
            || lower.ends_with(".vue")
        {
            let Some(text) = read_text(&root.join(file)) else {
                continue;
            };
            let bytes = text.as_bytes();
            let mut index = 0;
            while index + 2 < bytes.len() {
                if &bytes[index..index + 2] == b"--" {
                    let start = index;
                    index += 2;
                    while index < bytes.len()
                        && (bytes[index].is_ascii_alphanumeric()
                            || bytes[index] == b'-'
                            || bytes[index] == b'_')
                    {
                        index += 1;
                    }
                    let name = text[start..index].to_string();
                    let mut cursor = index;
                    while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
                        cursor += 1;
                    }
                    if cursor < bytes.len() && bytes[cursor] == b':' {
                        cursor += 1;
                        let value_start = cursor;
                        while cursor < bytes.len() && !matches!(bytes[cursor], b';' | b'\n' | b'}')
                        {
                            cursor += 1;
                        }
                        let value = text[value_start..cursor]
                            .trim()
                            .trim_end_matches(',')
                            .trim()
                            .to_string();
                        if !value.is_empty()
                            && value.len() < 160
                            && seen_tokens.insert(format!("{name}={value}"))
                        {
                            tokens.push((name, value, file.clone()));
                        }
                    }
                    index = index.max(cursor);
                } else {
                    index += 1;
                }
            }
        }
    }
    tokens.truncate(80);
    (pages, tokens, frameworks, ui_libraries)
}

fn strip_blocks(text: &str, tag: &str) -> String {
    let lower = text.to_ascii_lowercase();
    let start_token = format!("<{tag}");
    let end_token = format!("</{tag}>");
    let mut output = String::new();
    let mut cursor = 0;
    while let Some(relative) = lower[cursor..].find(&start_token) {
        let start = cursor + relative;
        output.push_str(&text[cursor..start]);
        if let Some(end) = lower[start..].find(&end_token) {
            cursor = start + end + end_token.len();
        } else {
            cursor = text.len();
            break;
        }
    }
    output.push_str(&text[cursor..]);
    output
}

fn attribute_values(html: &str, attribute: &str) -> Vec<String> {
    let lower = html.to_ascii_lowercase();
    let needle = format!("{}=", attribute.to_ascii_lowercase());
    let mut values = Vec::new();
    let mut cursor = 0;
    while let Some(relative) = lower[cursor..].find(&needle) {
        let start = cursor + relative + needle.len();
        let bytes = html.as_bytes();
        let mut pos = start;
        while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
            pos += 1;
        }
        if pos >= bytes.len() {
            break;
        }
        let quote = bytes[pos];
        if quote == b'"' || quote == b'\'' {
            pos += 1;
            let value_start = pos;
            while pos < bytes.len() && bytes[pos] != quote {
                pos += 1;
            }
            if pos > value_start {
                values.push(html[value_start..pos].to_string());
            }
            cursor = pos.saturating_add(1);
        } else {
            cursor = start;
        }
    }
    values
}

fn title_text(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let start = lower.find("<title>")? + 7;
    let end = lower[start..].find("</title>")? + start;
    Some(html[start..end].trim().to_string()).filter(|value| !value.is_empty())
}

fn flatten_axure(node: &Value, depth: usize, parent: &str, out: &mut Vec<Value>) {
    let name = node["pageName"]
        .as_str()
        .or_else(|| node["name"].as_str())
        .unwrap_or("");
    let file = node["page"]["url"]
        .as_str()
        .or_else(|| node["url"].as_str())
        .or_else(|| node["file"].as_str())
        .unwrap_or("");
    if !name.is_empty() || !file.is_empty() {
        out.push(json!({"name": name, "file": file, "level": depth, "parent": parent}));
    }
    if let Some(children) = node["children"].as_array() {
        for child in children {
            flatten_axure(child, depth + 1, name, out);
        }
    }
}

fn find_root_nodes(value: &Value) -> Option<&Vec<Value>> {
    match value {
        Value::Object(object) => {
            if let Some(array) = object.get("rootNodes").and_then(Value::as_array) {
                return Some(array);
            }
            for child in object.values() {
                if let Some(found) = find_root_nodes(child) {
                    return Some(found);
                }
            }
            None
        }
        Value::Array(items) => items.iter().find_map(find_root_nodes),
        _ => None,
    }
}

fn scan_axure(root: &Path, files: &[String], page_limit: usize) -> (Vec<Value>, String) {
    let mut pages = Vec::new();
    if let Some(file) = files.iter().find(|file| file.ends_with("data/document.js"))
        && let Some(text) = read_text(&root.join(file))
        && let (Some(start), Some(end)) = (text.find('{'), text.rfind('}'))
        && let Ok(value) = serde_json::from_str::<Value>(&text[start..=end])
        && let Some(roots) = find_root_nodes(&value)
    {
        for node in roots {
            flatten_axure(node, 0, "", &mut pages);
        }
    }
    for page in pages.iter_mut() {
        let file = page["file"].as_str().unwrap_or("").to_string();
        if let Some(text) = read_text(&root.join(&file)) {
            let clean = strip_blocks(&strip_blocks(&text, "script"), "style");
            let labels = attribute_values(&clean, "data-label");
            let mut titles = Vec::new();
            if let Some(title) = title_text(&text) {
                titles.push(title);
            }
            let hrefs: Vec<String> = attribute_values(&clean, "href")
                .into_iter()
                .filter(|value| value.to_ascii_lowercase().contains(".html"))
                .collect();
            page["labels"] = json!(labels);
            page["titles"] = json!(titles);
            page["links"] = json!(hrefs);
        }
    }
    pages.truncate(page_limit);
    let summary = format!("Axure HTML 原型包：{} 个页面节点", pages.len());
    (pages, summary)
}

fn scan_docs(root: &Path, files: &[String], page_limit: usize) -> Vec<Value> {
    let mut docs = Vec::new();
    for file in files {
        if is_doc(file) {
            let Some(text) = read_text(&root.join(file)) else {
                continue;
            };
            let mut outline = Vec::new();
            for line in text.lines() {
                let trimmed = line.trim();
                let level = trimmed.chars().take_while(|c| *c == '#').count();
                if level > 0 && level <= 2 && trimmed[level..].starts_with(' ') {
                    outline.push(trimmed.to_string());
                }
            }
            docs.push(json!({"path": file, "name": file.rsplit('/').next().unwrap_or(file), "chars": text.chars().count(), "outline": outline, "kind": "document"}));
        } else if is_binary_doc(file) {
            docs.push(json!({"path": file, "name": file.rsplit('/').next().unwrap_or(file), "note": "需由宿主转换或读取", "kind": "binary"}));
        }
        if docs.len() >= page_limit {
            break;
        }
    }
    docs
}

pub fn scan(root: &Path, input: &ProjectAdoptScanInput) -> StudioResult<Value> {
    let root = root
        .canonicalize()
        .map_err(crate::contracts::StudioError::from)?;
    let target = match input.path.as_deref().unwrap_or("").trim() {
        "" | "." => root.clone(),
        relative => checked_path(&root, relative)?,
    };
    if !target.is_dir() {
        return Err(crate::contracts::StudioError::new(
            "PATH_REJECTED",
            input.path.clone().unwrap_or_default(),
            "只扫描项目内已存在的目录",
        ));
    }
    let page_limit = input.max_pages.unwrap_or(80).min(500);
    let file_limit = input.max_files.unwrap_or(2000).min(10000);
    let mut walk = Walk {
        files: Vec::new(),
        limit: file_limit,
        truncated: false,
    };
    walk.visit(&target, &target, 0);
    let files = walk.files;
    let detected = match input.mode.as_deref().unwrap_or("auto") {
        "auto" => detect_kind(&files).to_string(),
        mode @ ("source" | "axure" | "pm-docs") => mode.to_string(),
        other => {
            return Err(crate::contracts::StudioError::new(
                "INVALID_INPUT",
                other,
                "mode 使用 auto / source / axure / pm-docs",
            ));
        }
    };
    let codegraph_available =
        root.join(".codegraph").is_dir() || target.join(".codegraph").is_dir();
    let mut pages = Vec::new();
    let mut design_tokens = Vec::new();
    let mut docs_outline = Vec::new();
    let mut frameworks: Vec<String> = Vec::new();
    let mut ui_libraries: Vec<String> = Vec::new();
    let kind_summary: String;
    match detected.as_str() {
        "source" => {
            let (source_pages, tokens, fw, ui) = scan_source(&target, &files, page_limit);
            pages = source_pages;
            design_tokens = tokens
                .into_iter()
                .map(|(name, value, file)| json!({"name": name, "value": value, "file": file}))
                .collect();
            frameworks = fw;
            ui_libraries = ui;
            kind_summary = format!(
                "前端源码项目：{} 个页面，{} 个设计 Token",
                pages.len(),
                design_tokens.len()
            );
        }
        "axure" => {
            let (axure_pages, summary) = scan_axure(&target, &files, page_limit);
            pages = axure_pages;
            kind_summary = summary;
        }
        "pm-docs" => {
            docs_outline = scan_docs(&target, &files, page_limit);
            kind_summary = format!("纯 PM 文档目录：{} 个文档", docs_outline.len());
        }
        _ => kind_summary = "未识别到源码、Axure 或 PM 文档特征".into(),
    }
    if docs_outline.is_empty() && detected != "pm-docs" {
        docs_outline = scan_docs(&target, &files, 20.min(page_limit));
    }
    let screenshots: Vec<String> = files
        .iter()
        .filter(|file| is_image(file))
        .cloned()
        .collect();
    let mut suggested: Vec<String> = Vec::new();
    if codegraph_available {
        suggested.push(
            "检测到 .codegraph：优先用 `codegraph explore` 查看路由入口与页面目录的符号依赖".into(),
        );
    }
    match detected.as_str() {
        "source" => suggested.push("按 package.json 的框架与 UI 组件库，读取 1–2 个路由入口和页面组件后再产出轻量现状地图".into()),
        "axure" => suggested.push("读取 data/document.js 的页面树与 data-label，仅提取中文页面名和控件语义，忽略 u123 定位噪声".into()),
        "pm-docs" => suggested.push(".docx/.pdf/.xlsx 需交给宿主转换或读取，再生成产品现状地图与设计 Token 基线".into()),
        _ => {}
    }
    suggested.push(
        "之后仅产出产品现状地图、存量设计 Token 基线（0–3 张冲突拍板卡），不要全量重写老 PRD"
            .into(),
    );
    Ok(json!({
        "detected_kind": detected,
        "codegraph_available": codegraph_available,
        "summary": {"text": kind_summary, "frameworks": frameworks, "ui_libraries": ui_libraries, "files_scanned": files.len(), "files_truncated": walk.truncated, "page_count": pages.len(), "token_count": design_tokens.len(), "doc_count": docs_outline.len(), "screenshot_count": screenshots.len()},
        "pages": pages,
        "design_tokens": design_tokens,
        "docs_outline": docs_outline,
        "screenshots": screenshots,
        "suggested_next_steps": suggested
    }))
}
