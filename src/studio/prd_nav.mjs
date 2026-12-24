import { api } from './client.mjs';
import { el, box, btn, small, markdown } from './elements.mjs';
import { openLightbox, closeLightbox } from './lightbox.mjs';
import { createPrdEditor } from './prd_editor.mjs';
import {
  RULE_FIELD_RE,
  RULE_ID_TOKEN,
  boardEntries,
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

export function createPrdNavigation({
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

