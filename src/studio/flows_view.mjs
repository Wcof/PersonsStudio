// v4.9 WP3：B 面「流程」大屏工作台——自动汇集 business-flow 与 PRD 的 Mermaid，离线渲染、缩放平移、节点批注入变更篮。
import { api } from './client.mjs';
import { el, box, btn, small } from './elements.mjs';
import { renderMermaid } from './mermaid_lite.mjs';
import { openLightbox, closeLightbox } from './lightbox.mjs';

const TYPE_LABEL = {
  swimlane: '泳道图',
  flowchart: '业务流程图',
  sequence: '时序图',
  state: '状态流转图',
  unknown: '其他图',
};

export function flowsView(data, options = {}) {
  const root = el('section', 'flows-view');
  let diagrams = [];
  let activeUid = '';
  let loading = true;
  let error = '';
  let disposed = false;
  let scale = 1;
  let panX = 0;
  let panY = 0;

  const candidates = (data.docs || []).filter((doc) => doc.docType === 'business-flow' || (doc.flowCount || 0) > 0 || String(doc.body || '').includes('```mermaid'));

  async function load() {
    loading = true;
    error = '';
    render();
    const all = [];
    try {
      const meta = await api('studio-docs-meta', { key: data.key });
      for (const doc of candidates) {
        const result = meta.flows?.[doc.path];
        if (!result) continue;
        for (const item of result.diagrams || []) {
          all.push({ ...item, fileDigest: result.file_digest, uid: doc.path + '::' + item.id, docPath: doc.path, docTitle: doc.title || '流程文档' });
        }
      }
      diagrams = all;
      if (!activeUid || !diagrams.some((item) => item.uid === activeUid)) activeUid = diagrams[0]?.uid || '';
      loading = false;
      render();
    } catch (e) {
      loading = false;
      error = e.message;
      render();
    }
  }

  function active() {
    return diagrams.find((item) => item.uid === activeUid) || diagrams[0] || null;
  }

  function applyTransform() {
    const world = root.querySelector('.flow-world');
    const label = root.querySelector('.flow-zoom-label');
    if (world) world.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
    if (label) label.textContent = Math.round(scale * 100) + '%';
  }

  function setScale(next) {
    scale = Math.max(0.5, Math.min(2.5, next));
    applyTransform();
  }

  function fit() {
    const svg = root.querySelector('.flow-canvas .mermaid-svg');
    const view = root.querySelector('.flow-canvas');
    if (!svg || !view) return;
    const width = Number(svg.getAttribute('width')) || 600;
    const height = Number(svg.getAttribute('height')) || 300;
    const boxWidth = Math.max(200, view.clientWidth - 36);
    const boxHeight = Math.max(200, view.clientHeight - 36);
    scale = Math.max(0.5, Math.min(2.5, Math.min(boxWidth / width, boxHeight / height, 1.4)));
    panX = Math.max(0, (view.clientWidth - width * scale) / 2);
    panY = Math.max(0, (view.clientHeight - height * scale) / 2);
    applyTransform();
  }

  function fullPreview() {
    const current = active();
    const svg = root.querySelector('.flow-canvas .mermaid-svg');
    if (!current || !svg) return options.notify?.('当前流程暂无可预览的图形');
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    openLightbox({
      images: [{ src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.outerHTML), caption: current.title + ' · ' + (TYPE_LABEL[current.diagram_type] || '流程图'), alt: current.title }],
      title: '流程全屏预览 · ' + current.title,
    });
  }

  function annotationDialog(nodeLabel = '') {
    const current = active();
    if (!current) return;
    const dialog = el('dialog', 'flow-annotation-dialog');
    dialog.setAttribute('aria-label', '流程节点批注');
    const form = el('form', 'flow-annotation-form');
    const heading = nodeLabel ? '对「' + nodeLabel + '」提意见' : '对此流程提意见';
    form.append(el('h2', '', heading));
    form.append(el('p', 'flow-annotation-target', '所属流程：' + current.title + ' · ' + (current.docTitle || current.docPath)));
    const textarea = el('textarea', { 'aria-label': '流程批注内容', placeholder: '写下你对这个流程节点的修改意见…', rows: 3 });
    form.append(textarea);
    const err = el('p', 'flow-annotation-error');
    form.append(err, box('flow-annotation-actions', btn('取消', () => dialog.close(), 'button secondary'), el('button', { type: 'submit', className: 'button primary' }, '提交到变更篮')));
    form.onsubmit = async (event) => {
      event.preventDefault();
      const note = textarea.value.trim();
      if (!note) { err.textContent = '请写下意见'; return; }
      try {
        await api('review_cart_add', {
          key: data.key,
          kind: 'flow_note',
          title: nodeLabel ? '流程节点意见：' + nodeLabel : '流程意见：' + current.title,
          summary: note,
          text: note,
          comment: note,
          doc_path: current.docPath,
          anchor: current.anchor || '',
          page: 'flows',
          label: nodeLabel || current.title,
          source: 'flows_view',
          detail: { flow_title: current.title, node: nodeLabel || '', diagram_type: current.diagram_type, diagram_id: current.id },
        });
        window.dispatchEvent(new Event('pm-review-cart-changed'));
        dialog.close();
        options.notify?.('已加入评审变更篮');
      } catch (e) { err.textContent = e.message; }
    };
    dialog.append(form);
    root.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.showModal();
    textarea.focus();
  }

  async function saveSource(current, textarea, errorNode) {
    const code = textarea.value.replace(/\r\n/g, '\n').trim();
    if (!code) { errorNode.textContent = '源码不能为空'; return; }
    try {
      const section = await api('doc_read', { key: data.key, path: current.docPath, mode: 'section', anchors: [current.anchor] });
      if (!current.fileDigest || section.file_digest !== current.fileDigest) {
        throw Error('流程文档已变化，请保留草稿并刷新后重试');
      }
      const content = section.sections?.[0]?.content || '';
      const sectionStart = section.sections?.[0]?.line_start || 1;
      const lines = content.split('\n');
      const from = current.line_start - sectionStart;
      const to = current.line_end - sectionStart;
      if (from < 0 || to >= lines.length) throw Error('找不到 Mermaid 代码块，请刷新后重试');
      lines.splice(from, to - from + 1, '```mermaid', ...code.split('\n'), '```');
      await api('doc_edit', { key: data.key, path: current.docPath, expected_digest: current.fileDigest, action: 'replace_section', anchor: current.anchor, content: lines.join('\n') });
      options.notify?.('流程源码已保存');
      await load();
      const next = diagrams.find((item) => item.docPath === current.docPath && item.index === current.index);
      if (next) { activeUid = next.uid; render(); }
    } catch (e) { errorNode.textContent = e.message; }
  }

  function buildCanvas(current) {
    const canvas = box('flow-canvas');
    canvas.style.position = 'relative';
    const world = box('flow-world');
    world.style.transformOrigin = '0 0';
    let dragged = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let startPanX = 0;
    let startPanY = 0;
    const card = renderMermaid(current.code);
    world.append(card);
    canvas.append(world);
    canvas.onpointerdown = (event) => {
      if (event.button !== 0) return;
      dragged = true;
      moved = false;
      startX = event.clientX;
      startY = event.clientY;
      startPanX = panX;
      startPanY = panY;
    };
    canvas.onpointermove = (event) => {
      if (!dragged) return;
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
      if (moved) {
        canvas.setPointerCapture?.(event.pointerId);
        panX = startPanX + dx;
        panY = startPanY + dy;
        applyTransform();
      }
    };
    canvas.onpointerup = (event) => {
      dragged = false;
      canvas.releasePointerCapture?.(event.pointerId);
      setTimeout(() => { moved = false; }, 0);
    };
    canvas.onwheel = (event) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      setScale(scale * (event.deltaY < 0 ? 1.1 : 0.9));
    };
    for (const node of card.querySelectorAll('.mermaid-node, .node, .actor, .statediagram-state')) {
      node.style.cursor = 'pointer';
      node.addEventListener('click', (event) => {
        if (moved) return;
        event.stopPropagation();
        const label = (node.querySelector('title')?.textContent || node.textContent || '').trim().split('\n')[0];
        annotationDialog(label);
      });
    }
    return canvas;
  }

  function render() {
    if (disposed) return;
    root.replaceChildren();
    if (loading) { root.append(box('flow-loading', '正在读取项目流程图…')); return; }
    if (error) { root.append(box('flow-error', error)); return; }
    if (!diagrams.length) { root.append(emptyState()); return; }
    const current = active();
    root.append(
      box('flow-hero',
        el('div', 'flow-eyebrow', '业务流程'),
        el('h2', 'flow-title', '业务流程一张图'),
        el('p', 'flow-sub', '这里汇总了流程文档和需求文档中的流程图。按住 Ctrl 或 ⌘ 滚动可缩放，拖动画布可平移，点击节点可提交评审意见。'),
      ),
    );
    if (diagrams.length >= 2) {
      const list = box('flow-list');
      list.setAttribute('aria-label', '流程列表');
      for (const item of diagrams) {
        const card = btn('', () => { activeUid = item.uid; scale = 1; panX = 20; panY = 20; render(); }, 'flow-list-card' + (item.uid === current.uid ? ' active' : ''));
        card.append(el('strong', '', item.title || '未命名流程'), el('span', 'flow-list-doc', item.docTitle || item.docPath), el('span', 'flow-type-label', TYPE_LABEL[item.diagram_type] || '流程图'));
        list.append(card);
      }
      root.append(list);
    }
    const toolbar = box('flow-toolbar');
    const zoomOut = btn('−', () => { setScale(scale / 1.25); }, 'flow-tool', null, '缩小');
    const zoomLabel = el('span', 'flow-zoom-label', Math.round(scale * 100) + '%');
    const zoomIn = btn('+', () => { setScale(scale * 1.25); }, 'flow-tool', null, '放大');
    const fitBtn = btn('适应画布', () => fit(), 'flow-tool flow-fit');
    const fullBtn = btn('全屏预览', () => fullPreview(), 'flow-tool flow-full');
    const commentBtn = btn('对此流程提意见', () => annotationDialog(''), 'flow-tool flow-comment');
    toolbar.append(zoomOut, zoomLabel, zoomIn, el('i'), fitBtn, fullBtn, commentBtn);
    root.append(toolbar);
    root.append(small('当前：' + current.title + ' · ' + (TYPE_LABEL[current.diagram_type] || '流程图') + (current.stories?.length ? ' · 关联 ' + current.stories.join('、') : '')));
    root.append(buildCanvas(current));
    applyTransform();
    const details = el('details', 'flow-source-details');
    details.append(el('summary', '', '编辑源码'));
    const textarea = el('textarea', { className: 'flow-source-textarea', 'aria-label': 'Mermaid 源码', rows: 8 });
    textarea.value = current.code;
    const errorNode = el('p', 'flow-source-error');
    details.append(textarea, errorNode, btn('保存源码', () => saveSource(current, textarea, errorNode), 'button primary flow-source-save'));
    root.append(details);
    requestAnimationFrame(() => { if (root.isConnected) fit(); });
  }

  function emptyState() {
    const wrap = box('flow-empty');
    wrap.append(el('h2', '', '当前项目还没有业务流程图'));
    wrap.append(el('p', '', '创建流程文档后，可以在这里查看主要步骤、跨端协作和异常处理流程。'));
    wrap.append(box('flow-empty-actions',
      btn('一键创建标准业务流程图骨架', async () => {
        try { await api('doc_create_scaffold', { key: data.key, template: 'business-flow' }); options.notify?.('已创建业务流程图骨架'); await options.onRefresh?.(); } catch (e) { options.notify?.(e.message); }
      }, 'button primary flow-create-scaffold'),
      btn('复制生成指令给 AI', async () => {
        const text = '请阅读当前项目的 PRD 与原型，把主业务流程整理成 pm/artifacts/business-flow.md（doc_type: business-flow）。包含 ## 主业务流程图（Mermaid flowchart TD/LR 或跨端 subgraph Web端 / subgraph H5端 泳道）与 ## 异常与状态流转（Mermaid stateDiagram-v2 或 sequenceDiagram），章节可注明 <!-- pm:stories=US01 --> 和 <!-- pm:boards=create.html,h5-checkin.html -->。完成后用 doc_read(mode:"flows") 自检。';
        try { await navigator.clipboard.writeText(text); options.notify?.('已复制生成指令'); } catch { options.notify?.('复制失败，请手动复制'); }
      }, 'button secondary flow-copy-instruction'),
    ));
    return wrap;
  }

  load();
  return { element: root, dispose() { disposed = true; closeLightbox(); } };
}
