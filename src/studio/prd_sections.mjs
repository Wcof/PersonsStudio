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

export function createPrdSections({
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

