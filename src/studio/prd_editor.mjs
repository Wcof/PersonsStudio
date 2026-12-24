import { api } from './client.mjs';
import { el, box, btn, small, protectedBlocks } from './elements.mjs';
import { showHandoffBar } from './handoff_bar.mjs';
import { announceReviewCartChange } from './review_cart.mjs';

export function createPrdEditor({
  state, data, doc, draw, element, humanTitle, load, memory, options, setEditing, setPendingEdit,
  settled, sourceBody,
}) {
  function showNotice(text) {
    state.notice = text;
    if (state.toolbar) {
      let node = state.toolbar.querySelector('.prd-notice');
      if (!node) state.toolbar.append((node = box('notice prd-notice', text)));
      else node.textContent = text;
    }
    memory.notice = text;
    clearTimeout(state.noticeTimer);
    state.noticeTimer = window.setTimeout(() => dismissNotice(text), 3200);
  }

  function dismissNotice(text) {
    if (state.notice !== text) return;
    state.notice = '';
    memory.notice = '';
    state.toolbar?.querySelector('.prd-notice')?.remove();
  }

  async function afterSave(text = '已保存') {
    showNotice(text);
    await load();
  }

  // 同步结果绑定保存时的文件摘要：文档之后又变过就不再沿用旧结论。
  function setSync(result) {
    state.syncState = result?.contract_sync ? { ...result.contract_sync, digest: result.file_digest || '' } : null;
    memory.sync = state.syncState;
  }

  function syncStatus() {
    const count = state.contract?.rule_count ?? state.contract?.rules?.length ?? state.outline?.rule_count ?? 0;
    const sync = state.syncState && (!state.syncState.digest || state.syncState.digest === state.outline?.file_digest) ? state.syncState : null;
    if (sync?.synced) return { text: `规则契约已自动同步 · ${sync.rule_count ?? count} 条规则`, tone: 'ok' };
    if (sync?.warning) return { text: '已保存 · 规则契约待修复', tone: 'warn', title: sync.warning };
    if (count || (data.artifacts || []).some((item) => item.path === doc.path && item.rule_contract))
      return { text: `规则契约 ${count} 条 · 保存后自动同步`, tone: 'quiet' };
    return { text: '未绑定规则契约 · 仅保存文档', tone: 'quiet' };
  }

  // 没保存成功时给编辑区的一句话：不把错误码和字段名摆到正文里，原始信息放进悬停提示备查。
  function saveFailure(e) {
    const raw = String(e?.message || e || '保存失败');
    const conflict = /digest|已过期|REVISION_CONFLICT|冲突/i.test(raw);
    return {
      raw,
      text: conflict
        ? '这一段刚被别处更新过，这次没有保存。你的输入还留在编辑区，可以复制后重新点击这一段再改。'
        : '这次没有保存成功，输入已保留在编辑区，可以再按 ⌘S 重试。',
    };
  }

  async function saveEdit() {
    const current = state.editing;
    if (!current || state.busy) return;
    state.busy = true;
    let savedMessage = '已保存';
    try {
      await settled();
      if ((current.value || '').trim() !== (current.original || '').trim()) {
        const result = await api('doc_edit', {
          key: data.key,
          path: doc.path,
          action: 'replace_section',
          anchor: current.anchor,
          content: current.value,
          own_only: true,
          expected_digest: current.digest || state.outline?.file_digest,
          owner: 'human',
          actor_id: 'human',
          summary: '0-Token 原位编辑 ' + current.anchor,
        });
        if (state.outline && result?.file_digest) state.outline.file_digest = result.file_digest;
        const sync = result.contract_sync;
        setSync(result);
        if (sync?.synced) savedMessage = `已保存 · 规则契约已自动同步 · ${sync.rule_count ?? 0} 条规则`;
        else if (sync?.warning) savedMessage = `已保存 · ${sync.warning}`;
        announceReviewCartChange();
      }
      setEditing(null);
      await afterSave(savedMessage);
      continuePendingEdit();
      await options.onRefresh?.();
    } catch (e) {
      // 保留编辑区和已输入的内容：冲突或临时故障都能核对后再试，不静默丢字。
      setEditing({ ...current, failure: saveFailure(e) });
      setPendingEdit(null);
      draw();
    } finally {
      state.busy = false;
    }
  }

  // 保存成功后、应用重建视图之前接上排队的下一块：新实例会接续暂存的编辑态。
  function continuePendingEdit() {
    const next = state.pendingEditAnchor;
    setPendingEdit(null);
    if (!next || state.editing) return;
    const target = (state.outline?.sections || []).find((item) => item.anchor === next);
    if (target) openEditor(target);
  }

  function beginEdit(section) {
    // 上一块还在保存或大纲仍在刷新：记下意图，等最新文件摘要就绪后再进入这一块。
    if (state.busy || state.loadTask) {
      setPendingEdit(section.anchor);
      return;
    }
    // 正文已先行排出但服务器大纲未到：此时没有文件摘要可作编辑基准，载入后自动进入这一块。
    if (!state.outline?.file_digest) {
      setPendingEdit(section.anchor);
      void load();
      return;
    }
    openEditor(section);
  }

  function openEditor(section) {
    setEditing({ anchor: section.anchor, original: sourceBody(section), value: sourceBody(section), digest: state.outline?.file_digest });
    memory.focusEditor = true;
    draw();
  }

  function editingKeydown(event) {
    if (!state.editing) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void saveEdit();
    } else if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void saveEdit();
    }
  }

  async function setLock(section) {
    if (state.busy) return;
    state.busy = true;
    try {
      await api('doc_edit', {
        key: data.key,
        path: doc.path,
        action: 'set_lock',
        anchor: section.anchor,
        locked: !section.locked,
        owner: 'human',
        actor_id: 'human',
      });
      await afterSave(section.locked ? '已解锁条款' : '已锁定条款');
    } catch (e) {
      state.error = e.message;
      draw();
    } finally {
      state.busy = false;
    }
  }

  function protectedDialog() {
    let node = element.querySelector('dialog.prd-protected-dialog');
    if (!node) {
      node = el('dialog', { className: 'prd-protected-dialog', 'aria-label': '受保护块编辑区' });
      node.onclose = () => {
        state.protectedEdit = null;
      };
      element.append(node);
    }
    return node;
  }

  function showProtectedError(dialog, text) {
    if (!dialog) return;
    dialog.querySelector('.prd-protected-error')?.remove();
    dialog.append(el('p', { className: 'notice recovery prd-protected-error', role: 'alert' }, text));
  }

  // 表格 / Mermaid / 代码块：定位被点中的块在源码中的行区间，交给独立小编辑区。
  function openProtectedEditor(section, target) {
    const article = target.closest('.prd-section-body');
    if (!article) return;
    const body = sourceBody(section);
    const blocks = protectedBlocks(body);
    const index = [...article.querySelectorAll('table, .code-block, .mermaid-card')].indexOf(target);
    const block = blocks[index];
    if (!block) return;
    const source = body.split('\n').slice(block.start, block.end).join('\n');
    const label = block.kind === 'table' ? '表格' : block.kind === 'mermaid' ? '流程图' : '代码块';
    const hint =
      block.kind === 'table'
        ? '按 Markdown 源码整块编辑：每行以 | 分隔并保留第二行分隔行；也可以直接单击单元格改单个值。'
        : block.kind === 'mermaid'
          ? '按 Mermaid 源码编辑，保存后自动重新出图；语法有误时保留源码。'
          : '按原样保存，不做格式化。';
    const dialog = protectedDialog();
    const area = el('textarea', {
      className: 'prd-protected-source',
      rows: Math.min(18, Math.max(6, source.split('\n').length + 1)),
      'aria-label': label + '源码',
      spellcheck: 'false',
    });
    area.value = source;
    state.protectedEdit = { anchor: section.anchor, index, kind: block.kind, value: source, digest: state.outline?.file_digest };
    area.oninput = () => {
      if (state.protectedEdit) state.protectedEdit.value = area.value;
    };
    area.onkeydown = (event) => {
      if ((event.metaKey || event.ctrlKey) && (event.key.toLowerCase() === 's' || event.key === 'Enter')) {
        event.preventDefault();
        void saveProtected();
      }
    };
    const cancel = btn('取消', () => dialog.close(), 'button secondary');
    cancel.onmousedown = (event) => event.preventDefault();
    dialog.replaceChildren(
      el('div', 'prd-protected-head', el('strong', '', label + ' · 受保护编辑区'), small('⌘S 保存')),
      small(hint),
      area,
      box('actions', cancel, btn('保存', () => void saveProtected(), 'button primary prd-protected-save')),
    );
    if (!dialog.open) dialog.showModal();
    area.focus();
  }

  async function saveProtected() {
    const current = state.protectedEdit;
    if (!current || state.busy) return;
    const dialog = element.querySelector('dialog.prd-protected-dialog');
    const nextBlock = String(current.value || '').replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
    if (current.kind === 'table' && !nextBlock.split('\n').some((line) => line.trim().startsWith('|'))) {
      showProtectedError(dialog, '表格源码需保留以 | 分隔的行，本次未保存。');
      return;
    }
    if (current.kind === 'mermaid' && !nextBlock.trim()) {
      showProtectedError(dialog, '流程图源码不能为空，本次未保存。');
      return;
    }
    state.busy = true;
    try {
      // 正文可能先于服务器大纲排出：等读取结束再取这一节的源码，按最新内容定位被编辑的块。
      await settled();
      const lines = sourceBody(state.sections.get(current.anchor) || {}).split('\n');
      const block = protectedBlocks(lines.join('\n'))[current.index];
      if (!block) {
        dialog?.close();
        showNotice('未找到对应的块，请刷新后重试');
        return;
      }
      if (nextBlock === lines.slice(block.start, block.end).join('\n')) {
        dialog?.close();
        return;
      }
      const result = await api('doc_edit', {
        key: data.key,
        path: doc.path,
        action: 'replace_section',
        anchor: current.anchor,
        content: [...lines.slice(0, block.start), ...nextBlock.split('\n'), ...lines.slice(block.end)].join('\n'),
        own_only: true,
        expected_digest: current.digest || state.outline?.file_digest,
        owner: 'human',
        actor_id: 'human',
        summary: '0-Token 编辑受保护块 ' + current.anchor,
      });
      if (state.outline && result?.file_digest) state.outline.file_digest = result.file_digest;
      setSync(result);
      announceReviewCartChange();
      dialog?.close();
      await afterSave('已保存');
      continuePendingEdit();
      await options.onRefresh?.();
    } catch (e) {
      showProtectedError(dialog, e.message);
    } finally {
      state.busy = false;
    }
  }

  async function saveCell(section, tableIndex, row, column, input) {
    state.busy = true;
    try {
      await settled();
      const result = await api('doc_edit', {
        key: data.key,
        path: doc.path,
        action: 'edit_table_cell',
        anchor: section.anchor,
        table_index: tableIndex,
        row,
        column,
        value: input.value,
        expected_digest: state.outline?.file_digest,
        owner: 'human',
        actor_id: 'human',
      });
      if (state.outline && result?.file_digest) state.outline.file_digest = result.file_digest;
      setSync(result);
      await afterSave('表格已保存');
      continuePendingEdit();
      await options.onRefresh?.();
    } catch (e) {
      state.error = e.message;
      draw();
    } finally {
      state.busy = false;
    }
  }

  async function saveComment(text) {
    if (!state.commentFor || !text.trim() || state.busy) return;
    const anchor = state.commentFor;
    state.busy = true;
    try {
      await api('doc_edit', {
        key: data.key,
        path: doc.path,
        action: 'comment_add',
        anchor,
        text: text.trim(),
        author: 'human',
      });
      try {
        const section = (state.outline?.sections || []).find((item) => item.anchor === anchor);
        await api('review_cart_add', {
          key: data.key,
          kind: 'prd_comment',
          title: 'PRD 批注：' + humanTitle(section || { anchor }),
          summary: text.trim(),
          anchor,
          doc_path: doc.path,
          text: text.trim(),
        });
        announceReviewCartChange();
      } catch {}
      state.commentFor = null;
      await afterSave('已添加批注，并计入右上角变更篮');
    } catch (e) {
      state.error = e.message;
      draw();
    } finally {
      state.busy = false;
    }
  }

  function requestDialog() {
    if (!state.requestEl) {
      state.requestEl = el('dialog', 'prd-request-dialog');
      element.append(state.requestEl);
    } else if (!state.requestEl.isConnected) element.append(state.requestEl);
    return state.requestEl;
  }

  function openRequest(section) {
    const dialog = requestDialog();
    const area = el('textarea', {
      className: 'prd-request-prompt',
      rows: 3,
      placeholder: '告诉 AI 要怎么改这一段…',
      'aria-label': '派单指令',
    });
    const submit = el('button', { type: 'submit', className: 'button' }, '发送派单');
    const cancel = btn('取消', () => dialog.close(), 'button secondary');
    const form = el(
      'form',
      'stack',
      el('h2', '', `⌘I 派单给 AI · [${section.anchor}] ${humanTitle(section)}`),
      small('自动携带章节定位与文档摘要，进入统一派单总线。'),
      area,
      box('actions', cancel, submit),
    );
    form.onsubmit = async (event) => {
      event.preventDefault();
      const prompt = area.value.trim();
      if (!prompt || state.busy) return;
      state.busy = true;
      try {
        const result = await api('workbench_action', {
          tool: 'workbench_requests',
          input: {
            action: 'create',
            scope: 'project',
            project_root: data.root,
            kind: 'doc',
            prompt,
            target: {
              file: doc.path,
              anchor: section.anchor,
              digest: state.outline.file_digest,
              snippet: (state.sections.get(section.anchor)?.content || section.title).slice(0, 2048),
              selectors: [],
            },
            source_plugin: 'pm-documents',
          },
        });
        dialog.close();
        showNotice('已向 Agent 派单，可在首页 Agent 任务查看');
        showHandoffBar(result, { targetSummary: `${doc.path} · ${humanTitle(section)}` });
      } catch (e) {
        state.error = e.message;
        draw();
      } finally {
        state.busy = false;
      }
    };
    dialog.replaceChildren(form);
    dialog.showModal();
    area.focus();
  }

  async function doUndo(redo = false) {
    if (state.busy) return;
    state.busy = true;
    try {
      const result = await api('doc_edit', {
        key: data.key,
        path: doc.path,
        action: redo ? 'redo' : 'undo',
        owner: 'human',
      });
      await afterSave(result.undone || result.redo ? (redo ? '已重做' : '已撤销') : '没有可撤销的人工修改');
      await options.onRefresh?.();
    } catch (e) {
      state.error = e.message;
      draw();
    } finally {
      state.busy = false;
    }
  }

  async function acceptGroup(groupId) {
    try {
      await api('doc_edit', { key: data.key, path: doc.path, action: 'accept_group', group_id: groupId });
      await afterSave('已采纳并清除审阅态');
    } catch (e) {
      state.error = e.message;
      draw();
    }
  }

  async function undoGroup(checkpoint) {
    try {
      await api('doc_edit', {
        key: data.key,
        path: doc.path,
        action: 'undo_group',
        group_id: checkpoint.group_id,
        actor_id: checkpoint.actor_id,
        owner: 'ai',
      });
      await afterSave('整轮撤回成功');
      await options.onRefresh?.();
    } catch (e) {
      state.error = e.message;
      draw();
    }
  }
  return {
    acceptGroup, beginEdit, dismissNotice, doUndo, editingKeydown, openEditor, openProtectedEditor,
    openRequest, saveCell, saveComment, saveEdit, setLock, showNotice, syncStatus, undoGroup,
  };
}
