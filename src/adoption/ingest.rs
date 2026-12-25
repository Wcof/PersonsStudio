//! v5.1 WP0-A：HTML 0-Token 无损收编到唯一画布。
//!
//! 调用方已持有工作区独占写锁；源目录 100% 只读，绝不往 source_root 写一字节。
use super::{
    ExternalDepWarning, IngestedBoard, ProjectAdoptScanInput, read_record, skip_top_for, utc_now,
    write_record,
};
use crate::contracts::{StudioError, StudioResult, digest};
use crate::workspace::{Workspace, checked_path};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

const ALLOWED: &[&str] = &[
    "html", "htm", "css", "js", "mjs", "json", "png", "jpg", "jpeg", "webp", "gif", "avif", "svg",
    "woff", "woff2", "ttf", "otf",
];
const MAX_FILES: usize = 200;
const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 64 * 1024 * 1024;

fn allowed(file: &str) -> bool {
    let lower = file.to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(&lower);
    if name.starts_with('.') {
        return false;
    }
    lower
        .rsplit_once('.')
        .is_some_and(|(_, extension)| ALLOWED.contains(&extension))
}

fn has_html(directory: &Path) -> bool {
    if !directory.is_dir() {
        return false;
    }
    super::scan::collect_files(directory, 300, &[])
        .files
        .iter()
        .any(|file| super::html::is_html(file))
}

fn validate_target(root: &Path, relative: &str, artifacts: &str) -> StudioResult<()> {
    if relative.contains('\\') || relative.contains('\0') {
        return Err(StudioError::new(
            "PATH_REJECTED",
            relative,
            "target_dir 使用项目内普通相对路径",
        ));
    }
    let prefix = format!("{artifacts}/");
    if !relative.starts_with(&prefix) || relative.len() == prefix.len() {
        return Err(StudioError::new(
            "PATH_REJECTED",
            relative,
            "target_dir 必须位于项目 artifacts/ 下的独立子目录",
        ));
    }
    checked_path(root, relative)?;
    Ok(())
}

fn canvas_is_valid(text: &str, top_html: &[String]) -> Option<Value> {
    let value: Value = serde_json::from_str(text).ok()?;
    if value.get("version")?.as_u64()? != 1 {
        return None;
    }
    let pages = value.get("pages")?.as_array()?;
    if pages.is_empty() {
        return None;
    }
    let mut board_ids = Vec::new();
    for page in pages {
        let file = page.get("file")?.as_str()?;
        if !top_html.iter().any(|name| name == file) {
            return None;
        }
        if let Some(size) = page.get("size") {
            let size = size.as_array()?;
            if size.len() != 2
                || size.iter().any(|value| {
                    !value
                        .as_u64()
                        .is_some_and(|number| (100..=8000).contains(&number))
                })
            {
                return None;
            }
        }
        if let Some(states) = page.get("states")
            && !states.is_object()
        {
            return None;
        }
        board_ids.push(file.to_string());
        if let Some(states) = page.get("states").and_then(Value::as_object) {
            for key in states.keys() {
                board_ids.push(format!("{file}?state={key}"));
            }
        }
    }
    if let Some(links) = value.get("links") {
        let links = links.as_array()?;
        for pair in links {
            let pair = pair.as_array()?;
            if pair.len() != 2 {
                return None;
            }
            for id in pair {
                let id = id.as_str()?;
                if !board_ids.iter().any(|known| known == id) {
                    return None;
                }
            }
        }
    }
    Some(value)
}

fn generated_canvas(root: &Path, top_html: &[String], texts: &[(String, String)]) -> Value {
    let mut pages = Vec::new();
    let mut links = Vec::new();
    for file in top_html {
        let text = texts
            .iter()
            .find(|(name, _)| name == file)
            .map(|(_, text)| text.as_str())
            .unwrap_or("");
        let title = super::html::title_text(text)
            .filter(|value| value.chars().count() <= 160)
            .unwrap_or_else(|| file.clone());
        pages.push(json!({"file": file, "title": title, "size": [1920, 1080]}));
        for href in
            super::html::attribute_values(&super::html::strip_blocks(text, "script"), "href")
        {
            let clean = href
                .split(['?', '#'])
                .next()
                .unwrap_or("")
                .trim_start_matches("./");
            if clean == file || !top_html.iter().any(|name| name == clean) {
                continue;
            }
            let pair = json!([file, clean]);
            if !links.contains(&pair) {
                links.push(pair);
            }
        }
    }
    let title = fs::read_to_string(root.join(".pm-studio/project.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| value["name"].as_str().map(str::to_string))
        .filter(|name| !name.trim().is_empty() && name.chars().count() <= 160)
        .unwrap_or_else(|| "原型画布".into());
    json!({"version": 1, "title": title, "pages": pages, "links": links})
}

fn staging_path(root: &Path) -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    root.join(format!(
        ".pm-studio/tmp/adoption-ingest-{}-{nanos}",
        std::process::id()
    ))
}

fn copy_tree(
    staging: &Path,
    source: &Path,
    files: &[String],
    top_html: &[String],
) -> StudioResult<(usize, usize, bool, Vec<Value>)> {
    let mut total: u64 = 0;
    let mut copied = 0usize;
    let mut texts: Vec<(String, String)> = Vec::new();
    for file in files {
        let from = source.join(file);
        let metadata = fs::metadata(&from)?;
        if metadata.len() > MAX_FILE_BYTES {
            return Err(StudioError::new(
                "INGEST_LIMIT_EXCEEDED",
                format!("{file} 超过单文件 4 MiB 上限"),
                "排除大文件后重试，或只收编本轮要改的页面",
            ));
        }
        total += metadata.len();
        if total > MAX_TOTAL_BYTES {
            return Err(StudioError::new(
                "INGEST_LIMIT_EXCEEDED",
                "收编资源超过 64 MiB 上限",
                "排除大文件后重试，或只收编本轮要改的页面",
            ));
        }
        let to = staging.join(file);
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(&from, &to)?;
        copied += 1;
        let lower = file.to_ascii_lowercase();
        if (lower.ends_with(".html") || lower.ends_with(".htm") || lower.ends_with(".css"))
            && let Ok(text) = fs::read_to_string(&from)
        {
            texts.push((file.clone(), text));
        }
    }
    let mut generated = false;
    let mut board_values = Vec::new();
    let source_canvas = fs::read_to_string(source.join("canvas.json")).ok();
    let valid = source_canvas
        .as_deref()
        .and_then(|text| canvas_is_valid(text, top_html));
    if valid.is_none() {
        let canvas = generated_canvas(&source.join(".."), top_html, &texts);
        fs::write(
            staging.join("canvas.json"),
            serde_json::to_vec_pretty(&canvas)?,
        )?;
        generated = true;
    }
    for file in top_html {
        let text = texts
            .iter()
            .find(|(name, _)| name == file)
            .map(|(_, text)| text.as_str())
            .unwrap_or("");
        let bytes = fs::read(source.join(file))?;
        board_values.push(json!({
            "board_file": file,
            "source_file": file,
            "source_sha256": digest(&bytes),
            "title": super::html::title_text(text).unwrap_or_else(|| file.clone()),
        }));
    }
    Ok((copied, total as usize, generated, board_values))
}

fn replace_target(staging: &Path, target: &Path, tmp: &Path) -> StudioResult<()> {
    let backup = tmp.join(format!("adoption-backup-{}", std::process::id()));
    let had_target = target.exists();
    if had_target {
        fs::rename(target, &backup)?;
    }
    if let Err(error) = fs::rename(staging, target) {
        if had_target {
            let _ = fs::rename(&backup, target);
        }
        return Err(error.into());
    }
    if had_target {
        let _ = fs::remove_dir_all(&backup);
    }
    Ok(())
}

/// ingest_html：读取已绑定源目录，白名单复制到暂存目录，全量校验后原子替换目标画布。
pub fn ingest_html(
    workspace: &mut Workspace,
    input: &ProjectAdoptScanInput,
) -> StudioResult<Value> {
    let root = workspace.root().to_path_buf();
    let mut record = read_record(&root).ok_or_else(|| {
        StudioError::new(
            "ADOPTION_REQUIRED",
            "尚未绑定纳管源目录",
            "先调用 project_adopt_scan(action:\"bind\", source_root:\"...\")",
        )
    })?;
    if record.detected_kind != "html_prototype" {
        return Err(StudioError::new(
            "ADOPTION_KIND_MISMATCH",
            format!("当前纳管类型为 {}", record.detected_kind),
            "只有 html_prototype 支持 ingest_html；其它类型按 reverse.md 产出轻量现状底座",
        ));
    }
    let source = PathBuf::from(&record.source_root);
    if !source.is_dir() {
        return Err(StudioError::new(
            "PATH_REJECTED",
            &record.source_root,
            "源目录已不存在，无法收编",
        ));
    }
    let artifacts = workspace.data_path("artifacts");
    let target_rel = input
        .target_dir
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| workspace.data_path("artifacts/prototype"));
    validate_target(&root, &target_rel, &artifacts)?;
    let target = checked_path(&root, &target_rel)?;
    if !input.overwrite.unwrap_or(false) && has_html(&target) {
        return Err(StudioError::new(
            "CANVAS_NOT_EMPTY",
            target_rel.clone(),
            "先归档旧画布或传 overwrite: true",
        ));
    }

    let mut skip = skip_top_for(&root, record.same_directory);
    let source_canonical = source.canonicalize()?;
    if let Ok(relative_target) = target.strip_prefix(&source_canonical) {
        let overlap = relative_target.to_string_lossy().replace('\\', "/");
        if !overlap.is_empty() {
            skip.push(overlap);
        }
    }
    let walk = super::scan::collect_files(&source_canonical, 5000, &skip);
    let mut files: Vec<String> = walk
        .files
        .into_iter()
        .filter(|file| allowed(file))
        .collect();
    files.sort();
    let limit = input.max_files.unwrap_or(MAX_FILES).min(MAX_FILES);
    if files.len() > limit {
        return Err(StudioError::new(
            "INGEST_LIMIT_EXCEEDED",
            format!("待收编静态资源 {} 个，超过上限 {limit} 个", files.len()),
            "排除无关资源或分批收编本轮要改的页面",
        ));
    }
    let top_html: Vec<String> = files
        .iter()
        .filter(|file| !file.contains('/') && super::html::is_html(file))
        .cloned()
        .collect();
    if top_html.is_empty() {
        return Err(StudioError::new(
            "NO_HTML_PAGES",
            source.display().to_string(),
            "源目录顶层没有 .html 页面；仅顶层 HTML 可成为画布页面",
        ));
    }
    if files.is_empty() {
        return Err(StudioError::new(
            "INVALID_INPUT",
            "没有可收编的静态原型资源",
            "检查源目录是否为 HTML 原型",
        ));
    }

    let tmp = checked_path(&root, ".pm-studio/tmp")?;
    fs::create_dir_all(&tmp)?;
    let staging = staging_path(&root);
    fs::create_dir_all(&staging)?;
    let outcome = (|| -> StudioResult<(usize, usize, bool, Vec<Value>)> {
        let (copied, total, generated, boards) =
            copy_tree(&staging, &source_canonical, &files, &top_html)?;
        if let Some(text) = fs::read_to_string(staging.join("canvas.json")).ok()
            && canvas_is_valid(&text, &top_html).is_none()
        {
            return Err(StudioError::new(
                "INVALID_CANVAS_CONFIG",
                "canvas.json 无效且无法自动生成",
                "检查源目录 canvas.json 或删除后重试",
            ));
        }
        Ok((copied, total, generated, boards))
    })();
    let (copied, total, generated, boards) = match outcome {
        Ok(values) => values,
        Err(error) => {
            let _ = fs::remove_dir_all(&staging);
            return Err(error);
        }
    };

    let scan_input = ProjectAdoptScanInput {
        action: None,
        path: None,
        source_root: None,
        mode: Some("html_prototype".into()),
        target_dir: None,
        overwrite: None,
        max_pages: input.max_pages,
        max_files: input.max_files,
    };
    let scanned = match super::scan::scan_target(
        &source_canonical,
        record.same_directory,
        &root,
        &scan_input,
    ) {
        Ok(value) => value,
        Err(error) => {
            let _ = fs::remove_dir_all(&staging);
            return Err(error);
        }
    };
    let mut warnings: Vec<ExternalDepWarning> = scanned.external_dep_warnings.clone();
    warnings.sort_by(|a, b| {
        a.file
            .cmp(&b.file)
            .then(a.line.cmp(&b.line))
            .then(a.url.cmp(&b.url))
    });
    let mut ingested: Vec<IngestedBoard> = boards
        .into_iter()
        .map(|board| IngestedBoard {
            board_file: board["board_file"].as_str().unwrap_or("").to_string(),
            source_file: board["source_file"].as_str().unwrap_or("").to_string(),
            source_sha256: board["source_sha256"].as_str().unwrap_or("").to_string(),
            title: board["title"].as_str().unwrap_or("").to_string(),
            external_dep_count: warnings
                .iter()
                .filter(|warning| warning.file == board["source_file"].as_str().unwrap_or(""))
                .count(),
        })
        .collect();
    ingested.sort_by(|a, b| a.board_file.cmp(&b.board_file));

    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    if let Err(error) = replace_target(&staging, &target, &tmp) {
        let _ = fs::remove_dir_all(&staging);
        return Err(error);
    }
    record.stage = "baseline_ingested".into();
    record.canvas_dir = Some(target_rel.clone());
    record.ingested_boards = ingested;
    record.external_dep_warnings = warnings;
    record.summary = scanned.summary;
    record.source_digest = scanned.source_digest;
    record.last_scanned_at = utc_now();
    record.file_fingerprints = scanned.file_fingerprints;
    write_record(&root, &record)?;

    Ok(json!({
        "action": "ingest_html",
        "ok": true,
        "canvas_dir": target_rel,
        "canvas_generated": generated,
        "ingested_boards": record.ingested_boards,
        "external_dep_warnings": record.external_dep_warnings,
        "external_dep_count": record.external_dep_warnings.len(),
        "spa_risk": record.summary.spa_risk,
        "stage": record.stage,
        "source_digest": record.source_digest,
        "files_copied": copied,
        "bytes_copied": total,
    }))
}
