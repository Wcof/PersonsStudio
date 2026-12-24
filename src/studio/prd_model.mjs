// v4.5 WP4：0-Token PRD 轻直操（挂载于 builtin:pm-documents）。
// 左侧可折叠目录树（H2 > H3，画板图标与未同步圆点）；H2 容器内嵌 H3/H4；
// 点击正文原地编辑并自动保存；表格 / Mermaid 走受保护编辑区；右侧「当前页面联动」与分屏活原型。
import { api } from './client.mjs';
import { el, box, btn, small, markdown } from './elements.mjs';
import { openLightbox, closeLightbox } from './lightbox.mjs';
import { createPrdEditor } from './prd_editor.mjs';

export const statusTone = { decided: 'green', assumed: 'amber', unresolved: 'red' };
export const statusLabel = { decided: '已定', assumed: '假设', unresolved: '待定' };

function normalizeBoardText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[`"'“”‘’\s_\-—–|/\\·:：,，、.。()（）[\]【】]+/g, '');
}

export function boardEntries(data) {
  return (data.designs || []).flatMap((design) =>
    (design.boards || []).map((board) => ({ design, board })),
  );
}

export function findBoardByReference(reference, data) {
  const ref = String(reference || '').trim();
  if (!ref) return null;
  const target = ref.split('/').pop().toLowerCase();
  for (const entry of boardEntries(data)) {
    const board = entry.board;
    if (
      board.id === ref ||
      board.file === ref ||
      board.file.toLowerCase() === ref.toLowerCase() ||
      board.file.split('/').pop().toLowerCase() === target
    ) {
      return entry;
    }
  }
  for (const artifact of data.artifacts || []) {
    const pages = artifact.pages || {};
    let path = pages[ref];
    if (!path) {
      path = Object.values(pages).find((value) => String(value).endsWith('/' + ref) || String(value) === ref);
    }
    if (!path) continue;
    const slash = String(path).lastIndexOf('/');
    const dir = slash >= 0 ? String(path).slice(0, slash) : '';
    const file = slash >= 0 ? String(path).slice(slash + 1) : String(path);
    const design = (data.designs || []).find((item) => item.dir === dir);
    const board = design?.boards?.find((item) => item.file === file && !item.state) ||
      design?.boards?.find((item) => item.file === file);
    if (design && board) return { design, board };
  }
  return null;
}

function boardMatchScore(title, board) {
  if (!title) return 0;
  const names = [board.title, String(board.file || '').replace(/\.html?$/i, ''), String(board.id || '').replace(/\?.*$/, '')];
  let score = 0;
  for (const name of names) {
    const normalized = normalizeBoardText(name);
    if (!normalized) continue;
    if (title === normalized) score = Math.max(score, 100 + normalized.length);
    else if (normalized.length >= 2 && title.includes(normalized)) score = Math.max(score, 50 + normalized.length);
    else if (title.length >= 2 && normalized.includes(title)) score = Math.max(score, 40 + title.length);
    for (const segment of String(name).split(/[\s_\-—–|/\\·:：,，、（）()]+/)) {
      const part = normalizeBoardText(segment);
      if (part.length >= 2 && title.includes(part)) score += part.length * 2;
    }
    const grams = new Set();
    for (let index = 0; index < normalized.length - 1; index++) grams.add(normalized.slice(index, index + 2));
    for (const gram of grams) if (title.includes(gram)) score++;
  }
  return score;
}

// v4.2 WP2：PRD 章节 → 画板解析（纯函数）。优先级：显式 board 注释 → 页面名匹配 → 规则用例 page → 公共章节。
function rulePageReferences(section, data) {
  const pageRefs = [];
  for (const artifact of data.artifacts || []) {
    for (const item of artifact.cases || []) {
      const covers = item.covers || [];
      if (!covers.some((value) => value === 'rule:' + section.anchor || value === section.anchor)) continue;
      for (const cover of covers) if (String(cover).startsWith('page:')) pageRefs.push(String(cover).slice(5));
      for (const step of item.steps || []) {
        if (step?.action === 'open' && step.page) pageRefs.push(step.page);
      }
    }
  }
  return pageRefs;
}

export function resolveBoardForSection(section, data) {
  if (!section) return null;
  const text = [section.title || '', section.content || '', section.body || ''].join('\n');
  const explicit =
    text.match(/<!--\s*pm:board\s*=\s*([^\s>]+?\.html?)\s*-->/i)?.[1] ||
    text.match(/(?:^|\s)board\s*[:：]\s*[`"']?([^\s`"'<>]+?\.html?)/i)?.[1];
  if (explicit) {
    const found = findBoardByReference(explicit, data);
    if (found) return { ...found, reason: 'explicit' };
  }
  const title = normalizeBoardText(section.title);
  if (title) {
    const scored = boardEntries(data)
      .map((entry) => ({ ...entry, score: boardMatchScore(title, entry.board) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score);
    const threshold = Math.max(4, Math.ceil(title.length * 0.6));
    if (
      scored.length &&
      scored[0].score >= threshold &&
      (scored.length === 1 || scored[0].score > scored[1].score)
    ) {
      return { design: scored[0].design, board: scored[0].board, reason: 'title' };
    }
  }
  if (section.is_rule || section.explicit || /^R[A-Za-z0-9_-]+/.test(section.anchor || '')) {
    const pageRefs = rulePageReferences(section, data);
    const matches = [];
    for (const ref of pageRefs) {
      const found = findBoardByReference(ref, data);
      if (found && !matches.some((entry) => entry.design.dir === found.design.dir && entry.board.id === found.board.id)) {
        matches.push(found);
      }
    }
    if (matches.length) {
      const ranked = matches
        .map((entry) => ({ ...entry, score: boardMatchScore(title, entry.board) }))
        .sort((a, b) => b.score - a.score);
      return { design: ranked[0].design, board: ranked[0].board, reason: 'rule' };
    }
  }
  return null;
}

export function screenshotEntriesFor(artifact) {
  const pairs = [];
  const seen = new Set();
  const push = (entry) => {
    const path = Array.isArray(entry) ? entry[0] : entry?.path;
    const hash = Array.isArray(entry) ? entry[1] : entry?.hash;
    if (!path || !hash) return;
    const key = String(path) + '\0' + String(hash);
    if (seen.has(key)) return;
    seen.add(key);
    pairs.push({ artifact, path: String(path), hash: String(hash) });
  };
  for (const entry of artifact.screenshots || []) push(entry);
  // studio 的 screenshots 只带最多 12 条；报告里的 evidence_digests 有完整实拍（含 .evidence）。
  for (const report of artifact.reports || []) {
    for (const [path, hash] of Object.entries(report.evidence_digests || {})) {
      if (String(path).toLowerCase().endsWith('.png')) push([path, hash]);
    }
  }
  return pairs;
}

/**
 * 优先按 artifact.pages 的路径前缀认领 design.dir，再在它的 screenshots 里按
 * board.file / stem 的边界词匹配；未命中才回退到其他 artifact 的截图。
 * 视觉实拍常在 visual-evidence-* 或 pm/artifacts/.evidence/<id>/ 下，不再强求 path.includes(dir)。
 */
export function screenshotForBoard(design, board, data) {
  const artifacts = data?.artifacts || [];
  const normalize = (value) => String(value || '').replace(/\\/g, '/').toLowerCase();
  const dir = normalize(design?.dir).replace(/^\.\//, '').replace(/\/+$/, '');
  const file = normalize(board?.file || board?.id || '').split(/[?#]/)[0].replace(/\\/g, '/');
  const base = file.split('/').pop();
  const stem = base.replace(/\.html?$/i, '');
  if (!stem) return null;
  const alias = stem.replace(/[-_]?(?:view|page)$/i, '') || stem;
  const variants = [...new Set([stem, alias].filter(Boolean))];
  const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const scoresName = (value) => {
    const name = normalize(value).split('/').pop();
    const noext = name.replace(/\.(?:png|jpe?g|webp)$/i, '');
    if (name === base || noext === stem) return 100;
    let best = 0;
    for (const word of variants) {
      const boundary = new RegExp('(^|[-_.\\s])' + escapeRe(word) + '($|[-_.\\s])');
      if (boundary.test(noext)) best = Math.max(best, 80);
      else if (noext.includes(word)) best = Math.max(best, 60);
    }
    return best;
  };
  const all = artifacts.flatMap((artifact) => screenshotEntriesFor(artifact));
  const belongs = (artifact) => {
    if (!dir) return false;
    return Object.values(artifact?.pages || {}).some((value) => {
      if (typeof value !== 'string') return false;
      const normalized = normalize(value).replace(/^\.\//, '');
      return normalized === dir || normalized.startsWith(dir + '/');
    });
  };
  const owners = new Set(artifacts.filter(belongs));
  const pick = (pool) => {
    const scored = pool
      .map((entry) => {
        const nameScore = scoresName(entry.path);
        if (!nameScore) return null;
        const path = normalize(entry.path);
        const hiddenPenalty = path.split('/').some((part) => part.startsWith('.') && part !== '.evidence') ? 20 : 0;
        const evidenceBonus = path.includes('/.evidence/') ? 20 : path.includes('visual-evidence') ? 10 : 0;
        return { ...entry, score: nameScore + evidenceBonus - hiddenPenalty };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);
    return scored[0] ? { path: scored[0].path, hash: scored[0].hash } : null;
  };
  return pick(all.filter((entry) => owners.has(entry.artifact))) || pick(all);
}

export const RULE_FIELD_RE = /^\s*[-*]\s+(?:\*\*)?(status|source_refs|actor|precondition|decision|effect|failure)(?:\*\*)?\s*[:：]\s*(.*)$/i;

// 机器编号形态：R01 / R01-new-task-scene / FR-23。
export const RULE_ID_TOKEN = /\bR\d{1,3}(?:-[A-Za-z0-9_]+)*\b|\b[A-Z]{2,5}-\d{1,3}(?:-[A-Za-z0-9_]+)*\b/g;

/** 规则中文短标题的第 ② 顺位：业务决定的首个完整短句，超过 24 字截断。 */
export function decisionShortTitle(decision) {
  const text = String(decision || '').replace(/\*\*/g, '').trim();
  if (!text || /^(?:未填写|暂无|待补|TBD|N\/?A)$/i.test(text)) return '';
  let out = '';
  for (const clause of text.split(/[。；;，,\n]/)) {
    const part = clause.trim();
    if (!out && part.length < 6) continue;
    if ((out + part).length > 24) {
      out ||= part.slice(0, 24) + '…';
      break;
    }
    out += part;
  }
  return out || text.slice(0, 24);
}

/**
 * 规则中文短标题的第 ① 顺位：标题行去掉 [Rxx] 与机器编号后的中文。
 * 只剩「规则」这类占位词或没有中文时返回空串，交给调用方走 ② / ③。
 */
export function headingChineseTitle(raw, anchor = '') {
  let text = String(raw || '')
    .replace(/<!--.*?-->/g, '')
    .trim()
    .replace(/^\s*\[[^\]]+\]\s*/, '')
    .trim();
  if (anchor && text.includes(anchor)) text = text.split(anchor).join(' ');
  text = text.replace(RULE_ID_TOKEN, ' ').replace(/^[\s:：·—-]+|[\s:：·—-]+$/g, '').replace(/\s{2,}/g, ' ').trim();
  return text && !/^(?:规则|业务规则|条款|需求|rule)$/i.test(text) ? text : '';
}

export function parseRuleFields(text) {
  const fields = {};
  const rest = [];
  for (const line of String(text || '').split('\n')) {
    const match = line.match(RULE_FIELD_RE);
    if (match) fields[match[1].toLowerCase()] = match[2].trim();
    else rest.push(line);
  }
  return { fields, rest: rest.join('\n').trim(), has: Object.keys(fields).length > 0 };
}

export function quickOutline(text) {
  const lines = String(text || '').split('\n');
  const found = [];
  let fence = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trimStart();
    if (line.startsWith('```') || line.startsWith('~~~')) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const match = line.match(/^(#{1,6})\s+(.+)$/);
    if (!match) continue;
    let raw = match[2].trim();
    const anchorMatch = raw.match(/\[([A-Za-z0-9_-]{1,100})\]/);
    const anchor = anchorMatch ? anchorMatch[1] : 'sec-quick-' + index;
    if (anchorMatch) raw = raw.replace(anchorMatch[0], '');
    const locked = raw.includes('<!-- pm:locked -->');
    raw = raw.replace('<!-- pm:locked -->', '').trim();
    found.push({
      anchor,
      level: match[1].length,
      title: raw,
      start: index,
      end: lines.length,
      locked,
      effective_locked: locked,
      is_rule: Boolean(anchorMatch),
      explicit: Boolean(anchorMatch),
      rule_status: null,
      comment_count: 0,
    });
  }
  for (let i = 0; i < found.length; i++) {
    for (let j = i + 1; j < found.length; j++) {
      if (found[j].level <= found[i].level) {
        found[i].end = found[j].start;
        break;
      }
    }
  }
  const sections = found.map((section) => ({
    ...section,
    content: lines.slice(section.start, section.end).join('\n'),
  }));
  return { file_digest: '', sections };
}

// 标题级别 → 树：每个节点挂到最近的更高级别标题之下。
export function sectionTree(list) {
  const roots = [];
  const stack = [];
  for (const section of list) {
    const node = { section, children: [] };
    while (stack.length && stack[stack.length - 1].section.level >= section.level) stack.pop();
    if (stack.length) stack[stack.length - 1].children.push(node);
    else roots.push(node);
    stack.push(node);
  }
  return roots;
}

// 应用在每次保存后会整体重绘并重建本视图。只对当前文档有意义的轻状态按文档路径暂存，
// 重建时接续：保存提示、规则契约同步结果、目录折叠、当前章节与分屏不会在保存瞬间被重置。
export const viewMemory = new Map();
export const bundleCache = new Map();

export function parsedBundle(bundle, cacheKey) {
  const digest = bundle.file_digest || bundle.outline?.file_digest || '';
  const cached = bundleCache.get(cacheKey);
  let nextOutline;
  let loaded;
  if (cached && digest && cached.file_digest === digest) {
    // 同一文件摘要直接复用已解析的大纲/章节；评论、历史、Diff 仍取本次最新响应。
    nextOutline = cached.outline;
    loaded = new Map(cached.sections);
  } else {
    nextOutline = bundle.outline || { file_digest: digest, sections: [] };
    loaded = new Map((bundle.sections || []).filter((section) => section.anchor).map((section) => [section.anchor, section]));
    if (digest) bundleCache.set(cacheKey, { file_digest: digest, outline: nextOutline, sections: [...loaded.entries()] });
  }
  return { nextOutline, loaded };
}

