// v4.5 WP2：全局「评审变更篮」——全站异步修改的统一收口与结构化交接单入口。
import { api } from './client.mjs';
import { el, box, btn, small } from './elements.mjs';

export function announceReviewCartChange() {
  window.dispatchEvent(new Event('pm-review-cart-changed'));
}

export function createReviewCart(data, options = {}) {
  const root = el('div', 'review-cart-root');
  root.hidden = true;
  const button = el('button', { type: 'button', className: 'review-cart-button', 'aria-haspopup': 'dialog' });
  button.append(el('span', 'review-cart-button-label', '变更篮 (0)'));
  let state = { open: false, count: 0, items: [], groups: [], selected: new Set(), packed: null, error: '', busy: false };
  let disposed = false;
  let known = new Set();

  function updateButton() {
    button.querySelector('.review-cart-button-label').textContent = `变更篮 (${state.count})`;
    button.classList.toggle('has-items', state.count > 0);
    button.setAttribute('aria-label', `评审变更篮，共 ${state.count} 项`);
  }

  function applyResult(result) {
    state.count = result.count || 0;
    state.items = result.items || [];
    state.groups = result.groups || [];
    const ids = new Set(state.items.map((item) => item.id));
    state.selected = new Set([...state.selected].filter((id) => ids.has(id)));
    for (const id of ids) if (!known.has(id)) state.selected.add(id);
    known = ids;
    updateButton();
  }

  async function refresh() {
    if (disposed) return;
    try {
      const result = await api('review_cart_read', { key: data.key });
      if (disposed) return;
      state.error = '';
      applyResult(result);
    } catch (e) {
      if (!disposed) state.error = e.message;
    }
    if (!disposed) render();
  }

  async function removeItem(id) {
    if (state.busy) return;
    state.busy = true;
    try {
      const result = await api('review_cart_remove', { key: data.key, id });
      applyResult(result);
    } catch (e) { state.error = e.message; }
    state.busy = false;
    render();
  }

  async function pack() {
    if (state.busy) return;
    if (!state.selected.size) { state.error = '先勾选要同步给 AI 的条目'; render(); return; }
    state.busy = true;
    try {
      const result = await api('review_cart_pack', { key: data.key, ids: [...state.selected] });
      state.packed = result;
      state.error = '';
      const latest = await api('review_cart_read', { key: data.key });
      state.selected = new Set();
      known = new Set(latest.items.map((item) => item.id));
      applyResult(latest);
      options.onPacked?.(result);
    } catch (e) { state.error = e.message; }
    state.busy = false;
    render();
  }

  async function copyPrompt() {
    const text = state.packed?.prompt || '';
    try {
      await navigator.clipboard.writeText(text);
      options.notify?.('已复制交接指令');
    } catch {
      root.querySelector('.review-cart-prompt')?.select();
      options.notify?.('请按 ⌘C 复制交接指令');
    }
  }

  function render() {
    updateButton();
    if (!state.open) { root.hidden = true; return; }
    root.hidden = false;
    const panel = el('aside', { className: 'review-cart-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': '评审变更篮' });
    const close = btn('关闭变更篮', () => { state.open = false; render(); }, 'link review-cart-close');
    panel.append(el('div', 'review-cart-head',
      el('div', '', el('h2', '', '评审变更篮'), small('这里只收集你的判断与修改意见，不改写机器验收结果。')),
      close,
    ));
    if (state.error) panel.append(el('div', { className: 'notice recovery', role: 'alert' }, state.error));
    if (state.packed) {
      const packed = box('review-cart-packed');
      packed.append(
        el('strong', '', '交接单已生成'),
        el('p', '', '已打包为结构化交接单，复制下方口令发给 AI 即可按清单逐项处理。'),
        el('details', 'review-cart-handoff-path', el('summary', '', '查看交接单位置'), el('code', '', state.packed.handoff_file)),
        el('textarea', { className: 'review-cart-prompt', readOnly: true, rows: 3, 'aria-label': '一键复制交接指令' }, state.packed.prompt || ''),
        btn('一键复制交接指令', copyPrompt, 'button review-cart-copy'),
      );
      panel.append(packed);
    }
    const groups = state.groups.filter((group) => group.items?.length);
    if (!groups.length && !state.packed) panel.append(box('empty review-cart-empty', '还没有待同步的修改。批注、拍板、原型标注与验收意见都会收在这里。'));
    for (const group of groups) {
      const section = el('section', 'review-cart-group');
      section.dataset.group = group.key;
      section.append(el('h3', '', group.label, el('span', 'review-cart-count', String(group.items.length))));
      for (const item of group.items) {
        const row = el('article', 'review-cart-item');
        row.dataset.id = item.id;
        row.dataset.kind = item.kind;
        const check = el('input', { type: 'checkbox', 'aria-label': `勾选：${item.title || item.kind}` });
        check.checked = state.selected.has(item.id);
        check.onchange = () => {
          if (check.checked) state.selected.add(item.id); else state.selected.delete(item.id);
        };
        const copy = box('review-cart-item-copy',
          el('strong', '', item.title || item.kind),
          item.summary ? el('p', '', item.summary) : null,
        );
        if (item.doc_path && item.anchor) {
          copy.append(btn('直达来源', () => { state.open = false; render(); options.go?.('doc', item.doc_path, '', item.anchor); }, 'link review-cart-jump'));
        }
        row.append(check, copy, btn('删除', () => removeItem(item.id), 'link review-cart-remove', null, `删除 ${item.title || ''}`));
        if (item.kind === 'prd_diff' && item.diff) {
          const details = el('details', 'review-cart-diff');
          details.append(el('summary', '', `展开改动对照（+${item.diff.added_lines} −${item.diff.removed_lines} 行）`));
          const pre = el('pre', 'review-cart-diff-pre');
          pre.textContent = (item.diff.changed_sections || []).map((section) => {
            const hunks = (section.hunks || []).map((hunk) => `- 前：\n${hunk.before}\n+ 后：\n${hunk.after}`).join('\n');
            return `【${section.anchor || '章节'}】${section.title || ''}\n${hunks}`;
          }).join('\n\n');
          details.append(pre);
          row.append(details);
        }
        section.append(row);
      }
      panel.append(section);
    }
    const footer = box('review-cart-footer');
    footer.append(
      btn('打包同步给 AI（生成交接单）', pack, 'button review-cart-pack'),
      small('打包后自动推进文档基线并清空已打包条目；交接单包含定位、改动对照与决策理由。'),
    );
    if (state.packed) footer.append(small('已打包条目已从变更篮清空。'));
    panel.append(footer);
    root.replaceChildren(panel);
  }

  function open() { state.open = true; render(); refresh(); }
  button.onclick = () => { state.open = !state.open; render(); if (state.open) refresh(); };
  root.onclick = (event) => { if (event.target === root) { state.open = false; render(); } };
  document.body.append(root);
  const onChanged = () => refresh();
  window.addEventListener('pm-review-cart-changed', onChanged);
  refresh();
  return {
    button,
    refresh,
    open,
    dispose() {
      disposed = true;
      window.removeEventListener('pm-review-cart-changed', onChanged);
      root.remove();
    },
  };
}
