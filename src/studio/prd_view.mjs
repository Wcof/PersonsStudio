import { api } from './client.mjs';
import { el, box, btn, small, markdown } from './elements.mjs';
import { openLightbox, closeLightbox } from './lightbox.mjs';
import { createPrdEditor } from './prd_editor.mjs';
import {
  RULE_FIELD_RE,
  RULE_ID_TOKEN,
  bundleCache,
  decisionShortTitle,
  findBoardByReference,
  headingChineseTitle,
  parseRuleFields,
  parsedBundle,
  quickOutline,
  resolveBoardForSection,
  screenshotEntriesFor,
  screenshotForBoard,
  sectionTree,
  statusLabel,
  statusTone,
  viewMemory,
} from './prd_model.mjs';
import { createPrdNavigation } from './prd_nav.mjs';
import { createPrdSections } from './prd_sections.mjs';
export { decisionShortTitle, headingChineseTitle, resolveBoardForSection, screenshotEntriesFor, screenshotForBoard };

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
      const heading = el('strong', '', `AI 审阅 · ${cp.steps?.length || 1} 步修改`);
      heading.title = '审阅批次：' + cp.group_id;
      heading.setAttribute('aria-label', `AI 审阅 · ${cp.steps?.length || 1} 步修改`);
      element.append(
        el(
          'div',
          'prd-review-bar',
          heading,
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
