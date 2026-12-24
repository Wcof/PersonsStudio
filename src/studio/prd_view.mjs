// v4.5 WP4：0-Token PRD 轻直操（挂载于 builtin:pm-documents）。
// 左侧可折叠目录树（H2 > H3，画板图标与未同步圆点）；H2 容器内嵌 H3/H4；
// 点击正文原地编辑并自动保存；表格 / Mermaid 走受保护编辑区；右侧「当前页面联动」与分屏活原型。
import { api } from './client.mjs';
import { el, box, btn, small, markdown } from './elements.mjs';
import { openLightbox, closeLightbox } from './lightbox.mjs';
import { createPrdEditor } from './prd_editor.mjs';

const statusTone = { decided: 'green', assumed: 'amber', unresolved: 'red' };
const statusLabel = { decided: '已定', assumed: '假设', unresolved: '待定' };

function normalizeBoardText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[`"'“”‘’\s_\-—–|/\\·:：,，、.。()（）[\]【】]+/g, '');
}

function boardEntries(data) {
  return (data.designs || []).flatMap((design) =>
    (design.boards || []).map((board) => ({ design, board })),
  );
}

function findBoardByReference(reference, data) {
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

const RULE_FIELD_RE = /^\s*[-*]\s+(?:\*\*)?(status|source_refs|actor|precondition|decision|effect|failure)(?:\*\*)?\s*[:：]\s*(.*)$/i;

// 机器编号形态：R01 / R01-new-task-scene / FR-23。
const RULE_ID_TOKEN = /\bR\d{1,3}(?:-[A-Za-z0-9_]+)*\b|\b[A-Z]{2,5}-\d{1,3}(?:-[A-Za-z0-9_]+)*\b/g;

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

function parseRuleFields(text) {
  const fields = {};
  const rest = [];
  for (const line of String(text || '').split('\n')) {
    const match = line.match(RULE_FIELD_RE);
    if (match) fields[match[1].toLowerCase()] = match[2].trim();
    else rest.push(line);
  }
  return { fields, rest: rest.join('\n').trim(), has: Object.keys(fields).length > 0 };
}

function quickOutline(text) {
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
function sectionTree(list) {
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
const viewMemory = new Map();
const bundleCache = new Map();

function parsedBundle(bundle, cacheKey) {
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

function createPrdNavigation({
  state, activeBoard, boardFor, data, draw, humanTitle, memory, options, tocToggle, treeOf,
}) {
  function galleryForBoard(match) {
    const images = [];
    for (const entry of boardEntries(data)) {
      if (entry.design.dir !== match.design.dir) continue;
      const shot = screenshotForBoard(entry.design, entry.board, data);
      if (!shot) continue;
      images.push({
        src: '/shot/' + data.key + '/' + shot.hash,
        caption: entry.board.title || entry.board.file,
        alt: entry.board.title || entry.board.file,
        board: entry.board,
        design: entry.design,
      });
    }
    return images;
  }

  function openShotLightbox(match) {
    const images = galleryForBoard(match);
    if (!images.length) return;
    const index = Math.max(0, images.findIndex((item) => item.board.id === match.board.id));
    openLightbox({
      images,
      index,
      title: '原型截图审阅 · ' + (match.design.title || ''),
      onEdit: (image) => {
        closeLightbox();
        options.go('designs', image.design.dir, image.board.id);
      },
    });
  }

  function splitUrlFor(preview, board) {
    if (!preview) return '';
    try {
      const url = new URL(preview);
      const base = url.origin + url.pathname.slice(0, url.pathname.lastIndexOf('/') + 1);
      const suffix = board.state ? '?state=' + encodeURIComponent(board.state) : '';
      return base + encodeURIComponent(board.file.split('/').pop() || board.file) + suffix;
    } catch {
      return '';
    }
  }

  async function releaseSplit() {
    const owner = state.splitOwner;
    const dir = state.splitDir;
    state.splitOwner = null;
    state.splitUrl = '';
    state.splitLoading = false;
    if (owner) await api('release', { key: data.key, dir, owner }).catch(() => {});
  }

  async function ensureSplit(match) {
    if (!match) return;
    if (
      state.splitDir === match.design.dir &&
      state.splitBoard === match.board.file &&
      (state.splitLoading || (state.splitOwner && state.splitUrl))
    ) {
      renderSplit();
      return;
    }
    const seq = ++state.splitSeq;
    if (state.splitOwner && (state.splitDir !== match.design.dir || state.splitBoard !== match.board.file)) await releaseSplit();
    if (seq !== state.splitSeq || state.disposed) return;
    state.splitDir = match.design.dir;
    state.splitBoard = match.board.file;
    state.splitLoading = true;
    state.splitError = '';
    renderFloat();
    renderSplit();
    try {
      const got = await api('canvas', { key: data.key, dir: state.splitDir, embedded: true });
      if (seq !== state.splitSeq || state.disposed) {
        if (got?.owner) api('release', { key: data.key, dir: state.splitDir, owner: got.owner }).catch(() => {});
        return;
      }
      state.splitOwner = got.owner;
      state.splitUrl = splitUrlFor(got.preview, match.board);
      if (!state.splitUrl) throw Error('未取得纯页面预览地址');
      state.splitLoading = false;
    } catch (e) {
      state.splitLoading = false;
      state.splitError = e.message;
    }
    renderFloat();
    renderSplit();
  }

  function toggleSplit(match) {
    if (state.splitOn) {
      state.splitOn = false;
      memory.splitOn = false;
      if (memory.tocBeforeSplit !== undefined) {
        state.tocCollapsed = Boolean(memory.tocBeforeSplit);
        delete memory.tocBeforeSplit;
      } else state.tocCollapsed = Boolean(memory.tocCollapsed);
      memory.tocCollapsed = state.tocCollapsed;
      state.splitSeq++;
      void releaseSplit();
      draw();
      return;
    }
    if (!match) return;
    memory.tocBeforeSplit = state.tocCollapsed;
    state.tocCollapsed = true;
    state.splitOn = true;
    memory.splitOn = true;
    draw();
    void ensureSplit(match);
  }

  function toggleToc() {
    // 分屏下点击「展开目录」先退出分屏，恢复进入分屏前的目录展开态。
    if (state.splitOn) {
      toggleSplit(null);
      return;
    }
    state.tocCollapsed = !state.tocCollapsed;
    memory.tocCollapsed = state.tocCollapsed;
    draw();
  }

  function splitResizer() {
    const handle = el('div', {
      className: 'prd-split-resizer',
      role: 'separator',
      'aria-orientation': 'vertical',
      'aria-label': '调整分屏宽度',
      tabindex: '0',
    });
    const setWidth = (width) => {
      const rect = state.layoutEl.getBoundingClientRect();
      const min = Math.min(300, rect.width * 0.25);
      const max = Math.max(min + 40, rect.width * 0.62);
      state.layoutEl.style.setProperty('--prd-split', Math.round(Math.min(max, Math.max(min, width))) + 'px');
    };
    handle.onpointerdown = (event) => {
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      const startX = event.clientX;
      const startWidth = state.layoutEl.querySelector('.prd-live-preview')?.offsetWidth || 0;
      const move = (e) => setWidth(startWidth + (startX - e.clientX));
      handle.onpointermove = move;
      handle.onpointerup = handle.onpointercancel = () => {
        handle.onpointermove = null;
      };
    };
    handle.onkeydown = (event) => {
      const current = state.layoutEl.querySelector('.prd-live-preview')?.offsetWidth || 0;
      if (event.key === 'ArrowLeft') setWidth(current + 24);
      else if (event.key === 'ArrowRight') setWidth(current - 24);
      else return;
      event.preventDefault();
    };
    return handle;
  }

  function renderSplit() {
    const pane = state.layoutEl?.querySelector('.prd-live-preview');
    if (!pane) return;
    pane.replaceChildren(
      el(
        'div',
        'prd-live-head',
        el('strong', '', '活原型对照'),
        small('纯页面预览 · 可交互'),
        btn('收起分屏', () => toggleSplit(null), 'link prd-split-close', 'x', '收起分屏'),
      ),
      state.splitLoading
        ? small('正在连接纯页面预览…')
        : state.splitUrl
          ? el('iframe', { className: 'prd-split-frame', title: '分屏活原型预览', src: state.splitUrl })
          : small(state.splitError || '选择页面章节后即可分屏查看'),
    );
  }

  // 联动卡只展示画板中文名与所属分组，不泄露目录与文件路径。
  function renderFloat() {
    if (!state.floatCard) return;
    state.floatCard.replaceChildren();
    const expanded = state.floatCard.classList.contains('expanded');
    const toggle = btn(
      expanded ? '收起' : '展开',
      () => {
        state.floatCard.classList.toggle('expanded');
        toggle.textContent = state.floatCard.classList.contains('expanded') ? '收起' : '展开';
      },
      'link prd-float-toggle',
    );
    const body = box('prd-float-body');
    const match = activeBoard();
    if (match) {
      const name = match.board.title || match.board.file;
      const shot = screenshotForBoard(match.design, match.board, data);
      body.append(el('span', 'prd-float-kicker', '对应画板'), el('strong', 'prd-float-title', name));
      const context = [match.design.title, match.board.group].filter(Boolean).join(' · ');
      if (context) body.append(small(context));
      if (shot) body.append(box('prd-float-shot', el('img', { src: '/shot/' + data.key + '/' + shot.hash, alt: name })));
      else body.append(box('prd-float-placeholder', '去画布查看'));
      body.append(
        box(
          'prd-float-actions',
          btn('打开该画板', () => options.go('designs', match.design.dir, match.board.id), 'button'),
          btn('放大预览', () => openShotLightbox(match), 'button secondary prd-float-lightbox'),
          btn(state.splitOn ? '收起分屏' : '分屏看原型', () => toggleSplit(match), 'button secondary prd-split-toggle'),
        ),
      );
    } else {
      const entries = boardEntries(data);
      body.append(
        el('span', 'prd-float-kicker', '公共章节'),
        el('strong', 'prd-float-title', `公共章节 · 关联全部 ${entries.length} 个画板`),
      );
      if (entries.length) {
        const chips = box('prd-float-chips');
        for (const entry of entries) {
          chips.append(
            btn(
              entry.board.title || entry.board.file,
              () => options.go('designs', entry.design.dir, entry.board.id),
              'prd-float-chip',
              null,
              `打开画板 ${entry.board.title || entry.board.file}`,
            ),
          );
        }
        body.append(chips);
      } else {
        body.append(small('当前项目还没有画板'));
      }
    }
    state.floatCard.append(el('div', 'prd-float-head', el('strong', '', '当前页面联动'), toggle), body);
  }

  function isAncestor(node, anchor) {
    return Boolean(anchor) && node.children.some((child) => child.section.anchor === anchor || isAncestor(child, anchor));
  }

  function tocIsOpen(node) {
    if (!node.children?.length) return false;
    const override = tocToggle.get(node.section.anchor);
    if (override !== undefined) return override;
    if (node.section.anchor === state.activeAnchor || isAncestor(node, state.activeAnchor)) return true;
    return node.depth <= 0 && node.children.length <= 8;
  }

  function tocNode(node) {
    const section = node.section;
    const open = tocIsOpen(node);
    const item = el('div', { className: 'doc-toc-node depth-' + Math.max(0, node.depth) + (open ? ' open' : '') });
    item.dataset.anchor = section.anchor;
    const row = el('div', 'doc-toc-row');
    if (node.children.length) {
      const toggle = el('button', {
        type: 'button',
        className: 'doc-toc-toggle-node',
        'aria-expanded': open ? 'true' : 'false',
        'aria-label': (open ? '折叠' : '展开') + '：' + humanTitle(section),
      });
      toggle.onclick = (event) => {
        event.preventDefault();
        event.stopPropagation();
        tocToggle.set(section.anchor, !tocIsOpen(node));
        renderToc();
      };
      row.append(toggle);
    } else row.append(el('span', 'doc-toc-toggle-spacer'));
    const link = el('a', { href: '#doc-section-' + node.index, className: 'doc-toc-link' });
    link.dataset.anchor = section.anchor;
    if (section.anchor === state.activeAnchor) link.setAttribute('aria-current', 'true');
    if (boardFor(section)) link.classList.add('has-board');
    if (state.changedSet.has(section.anchor)) link.classList.add('has-change');
    link.append(
      el('span', { className: 'doc-toc-board', 'aria-hidden': 'true' }),
      el('span', { className: 'doc-toc-dot', 'aria-hidden': 'true' }),
      el('span', 'doc-toc-text', humanTitle(section)),
    );
    link.onclick = (event) => {
      event.preventDefault();
      state.tocNavigationUntil = Date.now() + 900;
      syncActive(section.anchor);
      document.getElementById('doc-section-' + node.index)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    row.append(link);
    item.append(row);
    if (node.children.length) {
      const kids = box('doc-toc-children');
      for (const child of node.children) kids.append(tocNode(child));
      item.append(kids);
    }
    return item;
  }

  function renderToc() {
    if (!state.tocTree) return;
    const tree = treeOf();
    const items = [];
    // 唯一的 H1 作为目录首行，其后章节同级展开，避免整棵树多缩进一层。
    if (tree.preamble) items.push(tocNode({ ...tree.preamble, children: [] }));
    for (const node of tree.nodes.filter((item) => item.depth === 0)) items.push(tocNode(node));
    state.tocTree.replaceChildren(...items);
  }

  function followToc() {
    const link = state.tocEl?.querySelector('.doc-toc-link[aria-current]');
    if (!link || state.tocEl.scrollHeight <= state.tocEl.clientHeight + 2) return;
    const top = link.offsetTop;
    if (top < state.tocEl.scrollTop + 44 || top + link.offsetHeight > state.tocEl.scrollTop + state.tocEl.clientHeight - 10)
      state.tocEl.scrollTop = Math.max(0, top - state.tocEl.clientHeight / 2);
  }

  function syncActive(anchor) {
    state.activeAnchor = anchor;
    memory.activeAnchor = anchor;
    let expand = false;
    for (const node of treeOf().nodes) {
      if (node.children.length && !tocIsOpen(node) && isAncestor(node, anchor)) {
        tocToggle.set(node.section.anchor, true);
        expand = true;
      }
    }
    if (expand) renderToc();
    state.tocEl?.querySelectorAll('.doc-toc-link').forEach((link) => {
      if (link.dataset.anchor === anchor) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    });
    followToc();
    renderFloat();
    if (state.splitOn) {
      const match = activeBoard();
      if (match) void ensureSplit(match);
    }
  }

  function setupObserver(main) {
    state.activeObserver?.disconnect();
    state.activeObserver = null;
    if (typeof IntersectionObserver === 'undefined') return;
    const visible = new Map();
    state.activeObserver = new IntersectionObserver(
      (entries) => {
        if (Date.now() < state.tocNavigationUntil) return;
        for (const entry of entries) {
          if (entry.isIntersecting) visible.set(entry.target, entry.boundingClientRect.top);
          else visible.delete(entry.target);
        }
        if (!visible.size) return;
        let best = null;
        for (const [target, top] of visible) {
          // 嵌套章节同时可见时取最内层：命中阅读线者优先，其次层级更深者。
          const score = Math.abs(top - 110) - Number(target.dataset.depth || 0) * 0.5;
          if (!best || score < best.score) best = { anchor: target.dataset.anchor, score };
        }
        if (best && best.anchor !== state.activeAnchor) syncActive(best.anchor);
      },
      { rootMargin: '-70px 0px -55% 0px', threshold: [0, 0.01] },
    );
    for (const node of main.querySelectorAll('.prd-section')) state.activeObserver.observe(node);
  }
  return {
    ensureSplit, followToc, openShotLightbox, renderSplit, renderToc, setupObserver, splitResizer,
    syncActive, toggleSplit, toggleToc,
  };
}

function createPrdSections({
  state, beginEdit, boardFor, bodyOf, data, doc, draw, editingKeydown, humanTitle, memory,
  openProtectedEditor, openShotLightbox, options, ruleCard, saveCell, saveComment, saveEdit,
  setEditing, setLock, showNotice, sourceRefsFor, syncActive, toggleSplit,
}) {
  function contractMeta() {
    const artifact = (data.artifacts || []).find((item) => item.path === doc.path);
    const contractPath = artifact?.rule_contract || doc.path.replace(/\.md$/i, '.rules.json');
    const lockedCount = (state.outline?.sections || []).filter((section) => section.effective_locked).length;
    const meta = box('prd-contract-meta');
    meta.append(el('h3', '', 'AI 契约元信息'));
    const list = el('dl', 'prd-contract-meta-list');
    const values = [
      ['path', doc.path],
      ['file_digest', state.outline?.file_digest || state.contract?.file_digest || ''],
      ['rule_contract', contractPath],
      ['已提取规则数', String(state.contract?.rule_count ?? state.contract?.rules?.length ?? state.outline?.rule_count ?? 0)],
      ['已锁定章节数', String(lockedCount)],
    ];
    for (const [key, value] of values) {
      list.append(el('dt', '', key), el('dd', '', el('code', '', value)));
    }
    meta.append(list);
    return meta;
  }

  function contractPreview() {
    const json = JSON.stringify(state.contract || {}, null, 2);
    const details = el('details', 'prd-contract-json');
    details.append(
      el('summary', '', `编译规则契约 JSON 预览（${state.contract?.rule_count ?? state.contract?.rules?.length ?? 0} 条规则）`),
    );
    const copy = btn(
      '一键复制 JSON',
      async () => {
        if (options.copy) await options.copy(json, '已复制规则契约 JSON');
        else {
          try {
            await navigator.clipboard.writeText(json);
            showNotice('已复制规则契约 JSON');
          } catch {
            showNotice('请手动选择下方 JSON 复制');
          }
        }
      },
      'link prd-contract-copy',
    );
    details.append(
      box('prd-contract-json-body', box('prd-contract-json-head', small('doc_read · mode=contract'), copy), el('pre', 'prd-contract-pre', json)),
    );
    return details;
  }

  function modeSwitch() {
    const switcher = el('div', { className: 'prd-mode-switch', role: 'group', 'aria-label': 'PRD 视图' });
    for (const [value, text] of [['human', '阅读视图'], ['ai', 'AI 契约视图']]) {
      const button = el(
        'button',
        { type: 'button', className: 'prd-mode-button', 'data-mode': value, 'aria-pressed': state.mode === value },
        text,
      );
      button.onclick = () => {
        if (state.mode === value) return;
        state.mode = value;
        draw();
      };
      switcher.append(button);
    }
    return switcher;
  }

  function inlineBoardMatch(node) {
    const direct = boardFor(node.section);
    if (direct && direct.reason !== 'rule') return direct;
    if (node.depth === 0 && node.pageLevel) {
      for (const child of node.children) {
        const match = boardFor(child.section);
        if (match && match.reason !== 'rule') return match;
      }
    }
    return null;
  }

  function inlineBoardCard(match) {
    const name = match.board.title || match.board.file;
    const shot = screenshotForBoard(match.design, match.board, data);
    const thumb = shot
      ? btn(
          el('img', { src: '/shot/' + data.key + '/' + shot.hash, alt: name, loading: 'lazy' }),
          (event) => {
            event.stopPropagation();
            openShotLightbox(match);
          },
          'prd-inline-board-thumb',
          null,
          '放大预览：' + name,
        )
      : box('prd-inline-board-thumb prd-inline-board-placeholder', '暂无实拍缩略图');
    if (shot) {
      thumb.type = 'button';
      thumb.append(el('span', 'prd-inline-board-zoom', '点击放大'));
    }
    const context = [match.design.title, match.board.group].filter(Boolean).join(' · ');
    const card = box(
      'prd-inline-board-card',
      thumb,
      box(
        'prd-inline-board-copy',
        el('strong', 'prd-inline-board-title', name),
        context ? el('span', 'prd-inline-board-context', context) : null,
        box(
          'prd-inline-board-actions',
          btn('分屏看活原型', () => toggleSplit(match), 'button secondary prd-inline-board-split'),
          btn('去画布微调', () => options.go('designs', match.design.dir, match.board.id), 'button prd-inline-board-edit'),
        ),
      ),
    );
    card.onclick = (event) => event.stopPropagation();
    return card;
  }

  function appendHeading(nodeEl, section, level, bodyText) {
    const head = el('div', 'prd-section-head');
    const title = humanTitle(section);
    head.append(el('h' + level, 'prd-section-title', title));
    const isRule = section.is_rule || section.explicit || /^R\d/.test(String(section.anchor || ''));
    if (state.mode === 'ai' && isRule) {
      head.append(el('span', 'prd-rule-badge ' + (statusTone[section.rule_status] || ''), `[${section.anchor}]`));
    } else if (isRule && !title.includes(String(section.anchor))) {
      // 机器编号退为灰色技术角标，供验收与 AI 核对时引用。
      head.append(el('code', { className: 'prd-rule-id', title: '规则编号（验收与 AI 核对时引用）' }, String(section.anchor)));
    }
    if (section.rule_status) {
      head.append(
        el('span', 'prd-rule-status ' + (statusTone[section.rule_status] || ''), statusLabel[section.rule_status] || section.rule_status),
      );
    }
    if (section.locked) head.append(el('span', 'prd-lock', '🔒 已锁定'));
    else if (section.effective_locked) head.append(el('span', 'prd-lock inherited', '🔒 含锁定内容'));
    if (section.comment_count > 0) head.append(el('span', 'prd-comment-count', `${section.comment_count} 条批注`));
    if (state.mode === 'ai') {
      const refs = sourceRefsFor(section, bodyText);
      head.append(
        el(
          'div',
          'prd-ai-meta',
          el('code', 'prd-ai-anchor', `#${section.anchor}`),
          el('span', 'prd-ai-field', `level: ${section.level}`),
          el('span', 'prd-ai-field', `effective_locked: ${section.effective_locked === true}`),
          el('span', 'prd-ai-field', `rule_status: ${section.rule_status || 'null'}`),
          el('span', 'prd-ai-field', `source_refs: ${refs.length ? refs.join(', ') : '[]'}`),
        ),
      );
    }
    nodeEl.append(head);
  }

  function appendComments(nodeEl, section) {
    const tools = box('prd-section-tools');
    tools.append(
      btn('加批注', () => { state.commentFor = state.commentFor === section.anchor ? null : section.anchor; draw(); }, 'prd-mini-action prd-action-comment', 'note'),
      btn(section.locked ? '解锁条款' : '锁定（禁止 AI 改写）', () => void setLock(section), 'prd-mini-action prd-action-lock', 'lock'),
    );
    nodeEl.append(tools);

    if (state.commentFor === section.anchor) {
      const input = el('textarea', { className: 'prd-comment-input', rows: 2, placeholder: '写下对这个章节的批注…', 'aria-label': '批注内容' });
      input.onkeydown = (event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
          event.preventDefault();
          void saveComment(input.value);
        }
      };
      nodeEl.append(box('prd-comment-form', input, btn('保存批注', () => void saveComment(input.value), 'button secondary')));
    }
    const sectionComments = state.comments.filter((c) => c.anchor === section.anchor);
    if (sectionComments.length) {
      nodeEl.append(
        el(
          'div',
          'prd-comments',
          sectionComments.map((comment) =>
            el('div', 'prd-comment ' + (comment.resolved ? 'resolved' : ''),
              el('strong', '', '批注'),
              el('span', '', ' ' + comment.text),
              comment.resolved ? small('已解决') : null,
            ),
          ),
        ),
      );
    }
  }

  function sectionNode(node) {
    const section = node.section;
    const full = state.sections.get(section.anchor) || {};
    const bodyText = bodyOf(full);
    const isEditing = state.editing?.anchor === section.anchor;
    // depth -1 = 文档导语（H1）；0 = 章节容器（H2）；其后依次为 H3、H4 …
    const level = node.depth < 0 ? 1 : node.depth === 0 ? 2 : Math.min(6, node.depth + 2);
    const nodeEl = el('section', {
      className:
        'prd-section prd-level-' + level + ' prd-depth-' + Math.max(0, node.depth) +
        (section.effective_locked ? ' prd-locked' : '') + (node.depth < 0 ? ' prd-preamble' : ''),
      id: 'doc-section-' + node.index,
    });
    nodeEl.dataset.anchor = section.anchor;
    nodeEl.dataset.level = String(level);
    nodeEl.dataset.depth = String(Math.max(0, node.depth));
    if (state.changedSet.has(section.anchor)) nodeEl.classList.add('prd-has-diff');
    if (isEditing) nodeEl.classList.add('prd-inline-editing');

    appendHeading(nodeEl, section, level, bodyText);
    const inlineMatch = inlineBoardMatch(node);
    if (inlineMatch) nodeEl.append(inlineBoardCard(inlineMatch));
    if (state.changedSet.has(section.anchor)) {
      nodeEl.append(el('span', { className: 'prd-diff-gutter', 'aria-label': '未同步修改' }, ''));
    }

    if (isEditing) {
      const area = el('textarea', { className: 'prd-editor', rows: 8, 'aria-label': '编辑本节正文' });
      area.value = state.editing.value;
      area.oninput = () => {
        state.editing.value = area.value;
        // 继续输入就收起上一次的保存提示。
        if (state.editing.failure) {
          state.editing.failure = null;
          nodeEl.querySelector('.prd-editor-error')?.remove();
        }
      };
      area.onkeydown = editingKeydown;
      area.onblur = () => void saveEdit();
      const save = btn('保存', () => void saveEdit(), 'button prd-editor-save');
      const cancel = btn('取消', () => { setEditing(null); draw(); }, 'button secondary');
      cancel.onmousedown = (event) => event.preventDefault();
      nodeEl.append(
        area,
        ...(state.editing.failure
          ? [el('p', { className: 'notice recovery prd-editor-error', role: 'alert', title: state.editing.failure.raw || '' }, state.editing.failure.text)]
          : []),
        box('prd-editor-actions', small('⌘S 或点击正文外自动保存'), box('actions', cancel, save)),
      );
      // 视图重建或保存失败后重绘都要回到编辑区，接着输入不用再点一次。
      if (memory.focusEditor) {
        area.focus();
        area.setSelectionRange?.(area.value.length, area.value.length);
      }
    } else {
      const ruleFields = state.mode === 'human' ? parseRuleFields(bodyText) : { has: false };
      const article = markdown(ruleFields.has ? ruleFields.rest : bodyText);
      article.classList.add('prd-section-body');
      if (ruleFields.has) article.prepend(ruleCard(ruleFields.fields));
      article.onclick = (event) => {
        if (event.target?.closest?.('a,button,input,textarea,select,summary,details')) return;
        // 表格 / Mermaid / 代码块受保护：进入独立小编辑区，不整段改写。
        const guard = event.target?.closest?.('table,.mermaid-card,.code-block');
        if (guard) {
          openProtectedEditor(section, guard);
          return;
        }
        beginEdit(section);
      };
      // 表格：单击单元格原地改值；悬停可整表按源码编辑。
      for (const [tableIndex, table] of [...article.querySelectorAll('table')].entries()) {
        // markdown() 把表格放在 .scroll 横向滚动容器里；外再包一层放整表源码入口。
        const scroll = table.parentElement;
        const wrap = box('prd-table-wrap');
        scroll.replaceWith(wrap);
        wrap.append(scroll, btn('编辑表格源码', (event) => { event.stopPropagation(); openProtectedEditor(section, table); }, 'link prd-table-source'));
        [...table.querySelectorAll('tr')].forEach((tr, rowIndex) => {
          if (rowIndex === 0) return;
          [...tr.querySelectorAll('td')].forEach((td, columnIndex) => {
            td.classList.add('prd-cell');
            td.title = '单击改值';
            td.onclick = (event) => {
              event.stopPropagation();
              if (state.busy || td.querySelector('input')) return;
              const before = td.textContent.trim();
              const input = el('input', { className: 'prd-cell-input', 'aria-label': '表格单元格' });
              input.value = before;
              td.replaceChildren(input);
              input.focus();
              input.select?.();
              let done = false;
              const commit = () => {
                if (done) return;
                done = true;
                if (input.value.trim() === before) {
                  td.textContent = before;
                  return;
                }
                void saveCell(section, tableIndex, rowIndex - 1, columnIndex, input);
              };
              input.onblur = commit;
              input.onkeydown = (e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commit();
                } else if (e.key === 'Escape') {
                  done = true;
                  td.textContent = before;
                }
              };
            };
          });
        });
      }
      // 代码与 Mermaid 卡片：点击正文进入源码编辑区。
      nodeEl.append(article);
    }

    appendComments(nodeEl, section);
    // 正文嵌套时点击会冒泡：只把最内层章节记为当前章节。
    nodeEl.onclick = (event) => {
      const deepest = event.target.closest?.('.prd-section');
      const anchor = deepest?.dataset?.anchor || section.anchor;
      if (state.activeAnchor !== anchor) syncActive(anchor);
    };
    if (node.children.length) {
      const kids = box('prd-children');
      for (const child of node.children) kids.append(sectionNode(child));
      nodeEl.append(kids);
    }
    return nodeEl;
  }

  function zoneDivider(pageLevel) {
    return el(
      'div',
      'prd-zone',
      el('span', 'prd-zone-label', pageLevel ? '页面级规格' : '全局业务与规则'),
      el('span', 'prd-zone-line'),
    );
  }
  return { contractMeta, contractPreview, modeSwitch, sectionNode, zoneDivider };
}

export function prdView(data, doc, options = {}) {
  const element = box('prd-view');
  const memory = viewMemory.get(doc.path) || {};
  viewMemory.set(doc.path, memory);
  const initialOutline = doc.body ? quickOutline(doc.body) : null;
  const initialSplit = Boolean(memory.splitOn);
  const state = {
    outline: initialOutline,
    sections: new Map((initialOutline?.sections || []).map((section) => [section.anchor, section])),
    comments: [],
    history: { entries: [], checkpoints: [] },
    // 编辑态带着打开时的文件摘要，保存时原样交给服务器核对：这一段在别处变过会被拒绝，不会盖掉别人的修改。
    editing: memory.editing || null,
    pendingEditAnchor: memory.pendingEditAnchor || null,
    // 正在编辑的块与排队的下一块同样放进按文档暂存的轻状态：应用保存后重建视图时接着编辑，不丢输入。
    protectedEdit: null,
    commentFor: null,
    notice: memory.notice || '',
    noticeTimer: 0,
    error: '',
    busy: false,
    activeAnchor: memory.activeAnchor || null,
    tocNavigationUntil: 0,
    disposed: false,
    requestEl: null,
    mode: 'human',
    contract: null,
    syncState: memory.sync || null,
    activeObserver: null,
    floatCard: null,
    toolbar: null,
    tocEl: null,
    tocTree: null,
    layoutEl: null,
    dataLoaded: false,
    loadSeq: 0,
    diff: null,
    splitOn: initialSplit,
    tocCollapsed: initialSplit ? true : Boolean(memory.tocCollapsed),
    splitOwner: null,
    splitDir: '',
    splitBoard: '',
    splitUrl: '',
    splitLoading: false,
    splitError: '',
    splitSeq: 0,
    changedSet: new Set(),
    loadTask: null,
  };
  function setEditing(next) {
    state.editing = next;
    memory.editing = next;
  }
  function setPendingEdit(anchor) {
    state.pendingEditAnchor = anchor;
    memory.pendingEditAnchor = anchor;
  }
  const tocToggle = memory.tocToggle || new Map();
  memory.tocToggle = tocToggle;
  const boardByAnchor = new Map();

  function bodyOf(section) {
    const lines = (section?.content || '').split('\n');
    // 第一行是标题行；只取本章节自身正文，子章节由各自的卡片展示，避免重复渲染。
    let end = lines.length;
    for (let index = 1; index < lines.length; index++) {
      if (/^#{1,6}\s/.test(lines[index].trimStart())) {
        end = index;
        break;
      }
    }
    return lines.slice(1, end).join('\n').replace(/^\n+/, '').trimEnd();
  }

  function sourceBody(section) {
    return bodyOf(state.sections.get(section.anchor) || section).replace(/\r\n?/g, '\n');
  }

  function changedAnchors() {
    return new Set((state.diff?.changed_sections || []).map((item) => item.anchor));
  }

  // 唯一的 H1 作为文档导语；其余节点 depth 从 0 起（H2 容器 → H3 → H4 …）。
  function treeOf() {
    const roots = sectionTree(state.outline?.sections || []);
    const preamble = roots.length === 1 && roots[0].section.level === 1 ? roots[0] : null;
    const nodes = [];
    const walk = (node, depth, parent) => {
      node.depth = depth;
      node.parent = parent;
      node.index = nodes.length + (preamble ? 1 : 0);
      nodes.push(node);
      for (const child of node.children) walk(child, depth + 1, node);
    };
    for (const root of preamble ? preamble.children : roots) walk(root, 0, null);
    if (preamble) {
      preamble.depth = -1;
      preamble.index = 0;
    }
    return { preamble, nodes };
  }

  function boardFor(section) {
    if (!section) return null;
    if (!boardByAnchor.has(section.anchor)) {
      // 目录树里传进来的是大纲条目（不带正文）：按锚点取完整章节，才能看到 pm:board 绑定。
      const full = state.sections.get(section.anchor) || section;
      boardByAnchor.set(section.anchor, resolveBoardForSection({ ...full, content: bodyOf(full), body: '' }, data));
    }
    return boardByAnchor.get(section.anchor);
  }

  function activeBoard() {
    const tree = treeOf();
    let node =
      tree.nodes.find((item) => item.section.anchor === state.activeAnchor) ||
      (tree.preamble?.section.anchor === state.activeAnchor ? tree.preamble : null);
    while (node) {
      const match = boardFor(node.section);
      if (match) return match;
      node = node.parent;
    }
    return null;
  }

  // 只有章节级（H2）参与分区：页面章节 = 自身绑定画板，或半数以上子节绑定画板。
  function chapterIsPageLevel(node) {
    const own = boardFor(node.section);
    if (own && own.reason !== 'rule') return true;
    const bound = node.children.filter((child) => {
      const match = boardFor(child.section);
      return match && match.reason !== 'rule';
    }).length;
    if (node.children.length && bound >= Math.ceil(node.children.length / 2)) return true;
    return bound > 0 && /页面|交互|界面|原型|画板/i.test(String(node.section.title || ''));
  }

  function humanTitle(section) {
    const bare = String(section?.title || '')
      .replace(/<!--\s*pm:locked\s*-->/g, '')
      .trim()
      .replace(/^\s*\[[^\]]+\]\s*/, '')
      .trim();
    const anchor = String(section?.anchor || '');
    return (
      headingChineseTitle(section?.title, anchor) ||
      decisionShortTitle(parseRuleFields(bodyOf(state.sections.get(anchor) || section)).fields.decision) ||
      bare ||
      anchor ||
      '未命名章节'
    );
  }

  // 应用保存后会重建视图：新实例先用文档正文快速排版，带文件摘要的服务器大纲稍后才到。
  // 读取进度在这里记账，保存表格与受保护块之前先等它结束，摘要才取得到最新值。
  function load() {
    const task = loadNow();
    state.loadTask = task;
    task
      .finally(() => {
        if (state.loadTask === task) state.loadTask = null;
      })
      .catch(() => {});
    return task;
  }
  async function settled() {
    while (state.loadTask) await state.loadTask.catch(() => {});
  }

  function resumeDocument() {
    // 保存后应用重建了本视图：排队的下一块接着进入编辑，分屏保持打开并按当前章节重新取纯页面预览。
    if (!state.editing && state.pendingEditAnchor && !state.busy && state.outline?.file_digest) {
      const next = state.pendingEditAnchor;
      setPendingEdit(null);
      const target = (state.outline?.sections || []).find((item) => item.anchor === next);
      if (target) openEditor(target);
    }
    if (state.splitOn && !state.splitUrl && !state.splitOwner && !state.splitLoading) {
      const match = activeBoard();
      if (match) void ensureSplit(match);
      else {
        state.splitOn = false;
        memory.splitOn = false;
        draw();
      }
    }
  }
  async function loadNow() {
    const seq = ++state.loadSeq;
    try {
      const cacheKey = data.key + ':' + doc.path;
      const bundle = await api('doc_bundle', { key: data.key, path: doc.path });
      const { nextOutline, loaded } = parsedBundle(bundle, cacheKey);
      const nextContract = bundle.contract || { rules: [], diagnostics: [] };
      const nextComments = bundle.comments || { comments: [] };
      const nextHistory = bundle.history || { entries: [], checkpoints: [] };
      const nextDiff = bundle.diff || null;
      if (state.disposed || seq !== state.loadSeq) return;
      state.outline = nextOutline;
      state.sections = loaded;
      boardByAnchor.clear();
      state.contract = nextContract;
      state.comments = nextComments.comments || [];
      state.history = nextHistory;
      if (nextDiff) state.diff = nextDiff;
      // 批注是 sidecar，不改变 file_digest；复用的 outline/sections 仍要按最新 comments 重算计数。
      const commentCounts = new Map();
      for (const comment of state.comments) {
        commentCounts.set(comment.anchor, (commentCounts.get(comment.anchor) || 0) + 1);
      }
      for (const section of state.outline?.sections || []) {
        section.comment_count = commentCounts.get(section.anchor) || 0;
      }
      for (const section of loaded.values()) {
        section.comment_count = commentCounts.get(section.anchor) || 0;
      }
      state.error = '';
      state.dataLoaded = true;
      draw();
      resumeDocument();
    } catch (e) {
      if (seq !== state.loadSeq) return;
      state.error = e.message;
      state.dataLoaded = true;
      draw();
    }
  }

  // 提示只更新顶栏状态行，不重绘正文（分屏里的活原型不因此重新加载）。
  function sourceRefsFor(section, bodyText) {
    const fromContract = (state.contract?.rules || []).find((rule) => rule.id === section.anchor)?.source_refs;
    if (Array.isArray(fromContract)) return fromContract;
    const raw = parseRuleFields(bodyText).fields.source_refs || '';
    return raw.split(/[,，、]/).map((value) => value.trim()).filter(Boolean);
  }

  function ruleCard(fields) {
    const card = box('prd-rule-card');
    const rows = [
      ['decision', '业务决定'],
      ['actor', '适用角色'],
      ['precondition', '前提'],
      ['effect', '结果'],
      ['failure', '异常兜底'],
    ];
    for (const [key, text] of rows) {
      card.append(
        el(
          'div',
          'prd-rule-row',
          el('span', 'prd-rule-key', text),
          el('p', 'prd-rule-value', fields[key] || '未填写'),
        ),
      );
    }
    if (fields.source_refs) {
      const details = el('details', 'prd-rule-sources');
      details.append(
        el('summary', '', '来源引用'),
        el('code', '', fields.source_refs),
      );
      card.append(details);
    }
    return card;
  }

  const {
    acceptGroup, beginEdit, dismissNotice, doUndo, editingKeydown, openEditor, openProtectedEditor,
    openRequest, saveCell, saveComment, saveEdit, setLock, showNotice, syncStatus, undoGroup,
  } = createPrdEditor({
    state, data, doc, draw, element, humanTitle, load, memory, options, setEditing, setPendingEdit,
    settled, sourceBody,
  });
  const {
    ensureSplit, followToc, openShotLightbox, renderSplit, renderToc, setupObserver, splitResizer,
    syncActive, toggleSplit, toggleToc,
  } = createPrdNavigation({
    state, activeBoard, boardFor, data, draw, humanTitle, memory, options, tocToggle, treeOf,
  });
  const { contractMeta, contractPreview, modeSwitch, sectionNode, zoneDivider } = createPrdSections({
    state, beginEdit, boardFor, bodyOf, data, doc, draw, editingKeydown, humanTitle, memory,
    openProtectedEditor, openShotLightbox, options, ruleCard, saveCell, saveComment, saveEdit,
    setEditing, setLock, showNotice, sourceRefsFor, syncActive, toggleSplit,
  });

  function renderToolbar(tocHidden) {
    const docs = data.docs || [];
    const docSwitcher =
      docs.length > 1
        ? (() => {
            const select = el('select', { className: 'prd-doc-select', 'aria-label': '切换文档' });
            for (const item of docs) {
              const option = el('option', { value: item.path }, item.title || item.path);
              if (item.path === doc.path) option.selected = true;
              select.append(option);
            }
            select.onchange = () => options.go('doc', select.value);
            return box(
              'prd-doc-switch',
              el('span', '', `切换文档 (${docs.length})`),
              select,
              btn('查看全部文档', () => options.go('docs', '__all__'), 'link prd-doc-all'),
            );
          })()
        : null;
    const status = syncStatus();
    state.toolbar = box(
      'prd-toolbar',
      docSwitcher,
      el('strong', '', doc.title || doc.path),
      btn(tocHidden ? '展开目录' : '收起目录', toggleToc, 'button secondary prd-toc-collapse', 'layers', '展开或收起文档目录'),
      small('点击任意正文即可原地编辑 · 修改自动保存'),
      el('span', { className: 'small prd-contract-sync-status ' + status.tone, title: status.title || '' }, status.text),
      modeSwitch(),
      box(
        'prd-toolbar-actions',
        btn('⌘Z 撤销', () => void doUndo(false), 'button secondary'),
        btn('⇧⌘Z 重做', () => void doUndo(true), 'button secondary'),
      ),
    );
    if (state.notice) state.toolbar.append(box('notice prd-notice', state.notice));
    element.append(state.toolbar);
  }

  function highlightReview(main) {
    // 从验收矩阵跳转：高亮并滚动到规则所在章节。
    if (options.route?.anchor) {
      const hit = [...main.querySelectorAll('.prd-section')].find(
        (node) => node.dataset.anchor === options.route.anchor,
      );
      if (hit) {
        hit.classList.add('prd-jump-target');
        window.setTimeout(() => hit.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30);
      }
    }

    // AI 审阅浮条：未审阅的 AI group_id 检查点。
    const pending = (state.history.checkpoints || []).filter((cp) => cp.accepted !== true && cp.undone !== true);
    if (pending.length) {
      const cp = pending[pending.length - 1];
      const anchors = new Set(
        (state.history.entries || [])
          .filter((entry) => entry.group_id === cp.group_id)
          .flatMap((entry) => entry.anchors || []),
      );
      for (const node of main.querySelectorAll('.prd-section')) {
        if (anchors.has(node.dataset.anchor)) node.classList.add('prd-ai-review');
      }
      const accept = btn('采纳（清除审阅态）', () => void acceptGroup(cp.group_id), 'button secondary');
      const undo = btn('整轮撤回', () => void undoGroup(cp), 'button');
      if (cp.interrupted) {
        undo.disabled = true;
        undo.title = '该轮次中途被人工修改（interrupted），不能整轮撤回';
      }
      const batchTag = el('span', 'verify-tech-tag', '');
      batchTag.title = '审阅批次：' + cp.group_id;
      batchTag.setAttribute('aria-label', '审阅批次');
      element.append(
        el(
          'div',
          'prd-review-bar',
          el('strong', '', 'AI 审阅 · ', batchTag, ` · ${cp.steps?.length || 1} 步修改`),
          cp.interrupted ? small('该轮次中途被人类修改，已保护人类改动，整轮撤回不可用。') : small('可采纳清除审阅态，或整轮撤回本轮 AI 改动。'),
          box('prd-review-actions', accept, undo),
        ),
      );
    }
  }

  function restoreAnchor() {
    if (!state.activeAnchor || !(state.outline.sections || []).some((section) => section.anchor === state.activeAnchor)) {
      const wanted = options.route?.anchor;
      state.activeAnchor =
        (wanted && (state.outline.sections || []).some((section) => section.anchor === wanted) ? wanted : null) ||
        state.activeAnchor ||
        state.outline.sections?.[0]?.anchor ||
        null;
    }
  }

  function draw() {
    if (state.disposed) return;
    const previousScroll = scrollY;
    state.changedSet = changedAnchors();
    element.replaceChildren();
    element.dataset.loaded = state.dataLoaded ? 'true' : 'false';
    if (state.error) {
      element.append(
        box('notice recovery', state.error, btn('重试', () => void load(), 'link', 'refresh')),
      );
    }
    if (!state.outline) {
      if (!state.error) element.append(box('empty', '正在读取 PRD…'));
      return;
    }
    const tocHidden = state.tocCollapsed || state.splitOn;
    renderToolbar(tocHidden);

    const tree = treeOf();
    for (const node of tree.nodes) if (node.depth === 0) node.pageLevel = chapterIsPageLevel(node);
    const showZones = tree.nodes.some((node) => node.pageLevel);
    restoreAnchor();

    state.tocEl = el('nav', { className: 'doc-toc prd-toc' + (tocHidden ? '' : ' open'), 'aria-label': '文档目录' });
    state.tocTree = box('doc-toc-tree');
    state.tocEl.append(
      el(
        'div',
        'doc-toc-title',
        el('span', '', '目录'),
        btn(tocHidden ? '展开目录' : '收起目录', toggleToc, 'prd-toc-toggle', 'layers', '展开或收起文档目录'),
      ),
      state.tocTree,
    );
    const main = box('prd-main');
    if (state.mode === 'ai') main.append(contractMeta(), contractPreview());
    // 文档只有单个一级标题时它是引言，章节仍平铺在顶层；这里只渲染引言自身，不带子章节。
    if (tree.preamble) main.append(sectionNode({ ...tree.preamble, children: [] }));
    let lastZone = null;
    for (const node of tree.nodes) {
      if (node.depth !== 0) continue;
      if (showZones && node.pageLevel !== lastZone) {
        main.append(zoneDivider(node.pageLevel));
        lastZone = node.pageLevel;
      }
      main.append(sectionNode(node));
    }
    state.floatCard = null;
    state.layoutEl = el(
      'div',
      'doc-layout prd-layout' + (state.splitOn ? ' prd-split-open' : '') + (tocHidden ? ' toc-collapsed' : ''),
      state.tocEl,
      main,
    );
    if (state.splitOn) {
      state.layoutEl.append(splitResizer(), el('section', 'prd-live-preview'));
      renderSplit();
    }
    element.append(state.layoutEl);
    renderToc();
    followToc();

    highlightReview(main);
    setupObserver(main);
    scrollTo(0, previousScroll);
  }

  function onKey(event) {
    if (state.disposed) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'i') {
      const target = event.target?.closest?.('.prd-section');
      const anchor = state.activeAnchor || target?.dataset?.anchor;
      if (!anchor) return;
      const section = state.outline?.sections?.find((item) => item.anchor === anchor);
      if (section) {
        event.preventDefault();
        openRequest(section);
      }
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
      if (event.target?.closest?.('textarea,input')) return;
      event.preventDefault();
      void doUndo(event.shiftKey);
    }
  }
  document.addEventListener('keydown', onKey);

  if (state.outline) draw();
  // 保存后重建时接续上一实例的提示，并稍后自动收起。
  if (state.notice) state.noticeTimer = window.setTimeout(() => dismissNotice(state.notice), 1600);
  void load();
  return {
    element,
    dispose() {
      state.disposed = true;
      state.splitSeq++;
      clearTimeout(state.noticeTimer);
      if (state.splitOwner) {
        const owner = state.splitOwner;
        const dir = state.splitDir;
        state.splitOwner = null;
        api('release', { key: data.key, dir, owner }).catch(() => {});
      }
      closeLightbox();
      state.activeObserver?.disconnect();
      state.activeObserver = null;
      document.removeEventListener('keydown', onKey);
    },
  };
}
