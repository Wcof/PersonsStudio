// v4.9 WP3：B 面「清单」工作台——Scrum 用户故事 × 多端功能清单双视角、中文关联胶囊与 0-Token 直编。
import { api } from './client.mjs';
import { el, box, btn, small } from './elements.mjs';
import { screenshotForBoard } from './prd_view.mjs';
import { openLightbox, closeLightbox } from './lightbox.mjs';

const PLATFORMS = ['Web', 'H5', '小程序', 'App', '客户端', '通用'];

function upper(value) {
  return String(value || '').toUpperCase();
}

function short(text, limit = 36) {
  const value = String(text || '').trim();
  return value.length > limit ? value.slice(0, limit) + '…' : value;
}

function findBoard(data, token) {
  const target = String(token || '').replace(/^\.\//, '').split('/').pop().toLowerCase();
  if (!target) return null;
  for (const design of data.designs || []) {
    for (const board of design.boards || []) {
      if (String(board.file || '').toLowerCase() === target || String(board.id || '').toLowerCase() === target) {
        return { design, board };
      }
    }
  }
  return null;
}

function rowValues(columns, valuesByKey) {
  const entries = Object.entries(columns || {}).filter(([, index]) => Number.isInteger(index));
  const length = Math.max(0, ...entries.map(([, index]) => index)) + 1;
  const values = new Array(length).fill('');
  for (const [key, index] of entries) if (valuesByKey[key] !== undefined) values[index] = String(valuesByKey[key]);
  return values;
}

function nextRowId(items, prefix) {
  let max = 0;
  for (const item of items || []) {
    const id = String(item.id);
    const number = Number((prefix === 'F' ? id.split('.')[0] : id).replace(/\D/g, ''));
    if (number > max) max = number;
  }
  return prefix + String(max + 1).padStart(2, '0');
}

// 列位置、追加行号和修订摘要必须来自打开表单时的同一份清单。
function openRowForm(root, { title, label, fields, snapshot, table, save }) {
  const dialog = el('dialog', 'fv-dialog');
  dialog.setAttribute('aria-label', title);
  const form = el('form', 'fv-dialog-form');
  form.append(el('h2', '', title));
  const inputs = {};
  for (const [name, caption, value, required = false] of fields) {
    const input = typeof value === 'string'
      ? el('input', { name, value, required, 'aria-label': caption })
      : value;
    inputs[name] = input;
    form.append(el('label', 'fv-field', el('span', '', caption), input));
  }
  const err = el('p', 'fv-form-error');
  const submit = el('button', { type: 'submit', className: 'button primary' }, '保存' + label);
  form.append(err, box('fv-dialog-actions', btn('取消', () => dialog.close(), 'button secondary'), submit));
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      await save({
        path: snapshot.path,
        expected_digest: snapshot.file_digest,
        action: 'upsert_table_row',
        anchor: table.anchor,
        table_index: table.index,
        row: table.total,
        values: rowValues(table.columns, table.values(inputs)),
      });
      dialog.close();
    } catch (error) {
      err.textContent = error.message;
      submit.disabled = false;
    }
  };
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.append(form);
  root.append(dialog);
  dialog.showModal();
}

function storyForm(snapshot) {
  return {
    title: '新增用户故事', label: '用户故事', snapshot,
    fields: [
      ['storyId', '故事 ID', nextRowId(snapshot.stories, 'US'), true],
      ['role', '角色', '', true], ['story', '用户故事', '', true],
      ['ac', '验收标准（AC）', ''], ['priority', '优先级', 'P0'], ['status', '状态', '待开始'],
    ],
    table: {
      columns: snapshot.story_columns,
      anchor: snapshot.story_anchor || snapshot.stories?.[0]?.anchor || '',
      index: snapshot.story_table_index || 0,
      total: snapshot.total_stories,
      values: (inputs) => ({
        id: inputs.storyId.value.trim(), role: inputs.role.value.trim(), story: inputs.story.value.trim(),
        acceptance_criteria: inputs.ac.value.trim(), priority: inputs.priority.value.trim(), status: inputs.status.value.trim(),
      }),
    },
  };
}

function featureForm(snapshot, data, storyId) {
  const platform = el('select', { name: 'platform', 'aria-label': '端' });
  for (const name of PLATFORMS) platform.append(new Option(name, name));
  const storySelect = el('select', { name: 'story', 'aria-label': '所属用户故事' });
  storySelect.append(new Option('（不归属故事）', ''));
  for (const story of snapshot.stories || []) storySelect.append(new Option(story.id + ' · ' + short(story.story, 26), story.id));
  if (storyId) storySelect.value = storyId;
  const boardSelect = el('select', { name: 'board', 'aria-label': '关联页面' });
  boardSelect.append(new Option('（不关联页面）', ''));
  for (const design of data.designs || []) for (const board of design.boards || []) boardSelect.append(new Option(board.title || board.file, board.file));
  return {
    title: '新增功能 / 子功能', label: '功能', snapshot,
    fields: [
      ['id', 'ID', nextRowId(snapshot.features, 'F'), true], ['module', '模块', ''],
      ['name', '功能 / 子功能', '', true], ['description', '一句话说明', ''],
      ['priority', '优先级', 'P1'], ['status', '状态', '待开始'], ['rules', '关联规则（可选）', ''],
      ['platform', '端', platform], ['story', '所属用户故事', storySelect], ['board', '关联页面', boardSelect],
    ],
    table: {
      columns: snapshot.columns,
      anchor: snapshot.feature_anchor || snapshot.features?.[0]?.anchor || '',
      index: snapshot.feature_table_index || 0,
      total: snapshot.total_features,
      values(inputs) {
        const links = [];
        if (inputs.story.value) links.push('story:' + inputs.story.value);
        if (inputs.board.value) links.push('board:' + inputs.board.value);
        if (inputs.rules.value.trim()) links.push('rules:' + inputs.rules.value.trim().replace(/\s+/g, ','));
        return {
          id: inputs.id.value.trim(), platform: inputs.platform.value, module: inputs.module.value.trim(),
          name: inputs.name.value.trim(), description: inputs.description.value.trim(), priority: inputs.priority.value.trim(),
          links: links.join('; '), status: inputs.status.value.trim(),
        };
      },
    },
  };
}

export function featuresView(data, options = {}) {
  const root = el('section', 'features-view');
  let model = null;
  let docPath = '';
  let loading = false;
  let error = '';
  let state = { view: 'scrum', platform: '全部', module: '全部', priority: '全部', keyword: '' };
  let disposed = false;

  const candidates = [];
  for (const doc of data.docs || []) {
    if (doc.docType === 'feature-list' || String(doc.body || '').includes('## 功能清单') || String(doc.body || '').includes('## 用户故事')) {
      candidates.push({ path: doc.path, title: doc.title || '功能清单', docType: doc.docType || '' });
    }
  }
  if (candidates.length) docPath = candidates[0].path;

  function docTitle() {
    return candidates.find((item) => item.path === docPath)?.title || String(docPath).split('/').pop() || '';
  }

  function prdDocPath() {
    const found = (data.docs || []).find((doc) => doc.docType === 'prd' || /prd/i.test(String(doc.path || '')));
    return found?.path || docPath;
  }

  function boardLabel(token) {
    const found = findBoard(data, token);
    return found?.board?.title || String(token || '').replace(/\.html?$/i, '').replace(/[-_]+/g, ' ') || '页面';
  }

  function featureName(featureId, platform = '') {
    const hit = (model?.features || []).find(
      (item) => upper(item.id) === upper(featureId) && (!platform || item.platform === platform),
    ) || (model?.features || []).find((item) => upper(item.id) === upper(featureId));
    return hit?.name || featureId;
  }

  function openBoard(token) {
    const found = findBoard(data, token);
    if (!found) return options.notify?.('没有找到对应的原型页面');
    const shot = screenshotForBoard(found.design, found.board, data);
    const title = found.board.title || found.board.file;
    const src = shot
      ? '/shot/' + data.key + '/' + shot.hash
      : 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#eef2ff"/><text x="320" y="200" font-size="20" text-anchor="middle" fill="#334155">' + String(title).replace(/[<>&]/g, '') + ' · 暂无截图</text></svg>');
    const dialog = openLightbox({
      images: [{
        src,
        caption: title,
        alt: title,
        board: found.board,
        directory: found.design.dir,
      }],
      title: title || '原型页面',
      onEdit: () => options.go?.('designs', found.design.dir, found.board.id),
    });
    const editButton = dialog?.querySelector?.('.pm-lightbox-edit');
    if (editButton) editButton.textContent = '去画布编辑';
  }

  async function addCart(payload) {
    try {
      await api('review_cart_add', { key: data.key, kind: 'feature_note', ...payload });
      window.dispatchEvent(new Event('pm-review-cart-changed'));
      options.notify?.('已加入评审变更篮');
    } catch (e) {
      options.notify?.(e.message);
    }
  }

  function linkChips(feature, compact = false) {
    const links = feature.links || {};
    const wrap = box('fv-links' + (compact ? ' compact' : ''));
    for (const board of links.boards || []) {
      wrap.append(btn(boardLabel(board), () => openBoard(board), 'fv-chip fv-chip-board', null, '预览 ' + boardLabel(board)));
    }
    if ((links.rules || []).length) {
      wrap.append(btn((links.rules || []).length + ' 条规则', () => {
        const anchor = (links.prd_anchors || [])[0] || '';
        options.go?.('doc', prdDocPath(), '', anchor);
      }, 'fv-chip fv-chip-rule', null, '在 PRD 中查看关联规则'));
    }
    for (const edge of links.prev || []) {
      wrap.append(btn('← 上游：' + featureName(edge.feature_id, edge.platform), () => jumpFeature(edge.feature_id), 'fv-chip fv-chip-prev', null, '跳到上游功能'));
    }
    for (const edge of links.next || []) {
      wrap.append(btn('→ 下游：' + featureName(edge.feature_id, edge.platform), () => jumpFeature(edge.feature_id), 'fv-chip fv-chip-next', null, '跳到下游功能'));
    }
    if (!wrap.childNodes.length) wrap.append(el('span', 'fv-chip fv-chip-none', '暂无关联'));
    return wrap;
  }

  function jumpFeature(featureId) {
    const node = root.querySelector('[data-feature="' + String(featureId).replaceAll('"', '') + '"]');
    if (!node) return options.notify?.('该功能在当前筛选下不可见');
    node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    node.classList.add('fv-flash');
    setTimeout(() => node.classList.remove('fv-flash'), 1400);
  }

  function filterFeatures() {
    if (!model) return [];
    const keyword = state.keyword.trim().toLowerCase();
    return (model.features || []).filter((feature) => {
      if (state.platform !== '全部' && feature.platform !== state.platform) {
        if (!(feature.platform === '通用' && state.platform !== '通用')) return false;
      }
      if (state.module !== '全部' && feature.module !== state.module) return false;
      if (state.priority !== '全部' && feature.priority !== state.priority) return false;
      if (keyword) {
        const hay = [feature.id, feature.name, feature.description, feature.module, feature.platform, feature.priority, feature.status]
          .join(' ').toLowerCase();
        if (!hay.includes(keyword)) return false;
      }
      return true;
    });
  }

  async function saveCell(snapshot, feature, field, value) {
    const column = snapshot?.columns?.[field];
    if (!Number.isInteger(column)) return options.notify?.('这一列不支持原地编辑');
    try {
      await api('doc_edit', {
        key: data.key,
        path: snapshot.path,
        expected_digest: snapshot.file_digest,
        action: 'edit_table_cell',
        anchor: feature.anchor || snapshot.feature_anchor || '',
        table_index: feature.table_index,
        row: feature.row_index,
        column,
        value: String(value ?? '').trim(),
      });
      options.notify?.('已保存');
      await loadModel(false);
      await options.onRefresh?.();
    } catch (e) {
      options.notify?.(e.message);
      await loadModel(false);
    }
  }

  function inlineField(feature, field, text, className) {
    const snapshot = model;
    const control = el('button', { type: 'button', className: 'fv-cell ' + className, title: '点击原地修改' }, text || '—');
    control.dataset.editField = field;
    control.onclick = () => {
      if (control.dataset.editing) return;
      control.dataset.editing = '1';
      const input = el('input', { className: 'fv-inline-input', value: text === '—' ? '' : text || '', 'aria-label': '修改' + field });
      control.replaceWith(input);
      input.focus();
      input.select?.();
      let finished = false;
      const finish = async (save) => {
        if (finished) return;
        finished = true;
        if (save && input.value.trim() !== (text === '—' ? '' : text || '')) await saveCell(snapshot, feature, field, input.value);
        else render();
      };
      input.onkeydown = (event) => {
        if (event.key === 'Enter') { event.preventDefault(); finish(true); }
        if (event.key === 'Escape') { event.preventDefault(); finish(false); }
      };
      input.onblur = () => finish(true);
    };
    return control;
  }

  function storyCard(story, features) {
    const card = el('article', 'fv-story-card');
    card.dataset.story = story.id;
    const head = box('fv-story-head',
      el('span', 'fv-story-id', story.id),
      el('span', 'fv-role-tag', story.role || '未标注角色'),
      el('span', 'fv-prio fv-prio-' + (story.priority || '').toLowerCase(), story.priority || '—'),
      el('span', 'fv-status', story.status || '—'),
    );
    const main = el('p', 'fv-story-text', story.story || '（未填写用户故事）');
    const ac = el('p', 'fv-story-ac', '验收标准（AC）：' + (story.acceptance_criteria || '—'));
    const tools = box('fv-story-tools',
      btn('新增该故事功能', () => addRow(featureForm(model, data, story.id)), 'fv-link-button'),
      btn('加入变更篮', () => addCart({
        title: '用户故事 ' + story.id + ' · ' + short(story.story, 30),
        summary: story.story + '\nAC：' + (story.acceptance_criteria || ''),
        doc_path: docPath,
        label: story.id,
        text: story.story || '',
      }), 'fv-link-button'),
    );
    card.append(head, main, ac, tools);
    const grouped = box('fv-story-features');
    const platforms = [...new Set(features.map((feature) => feature.platform))];
    for (const platform of platforms) {
      const group = box('fv-platform-group');
      group.append(el('div', 'fv-platform-group-title', platform + '（' + features.filter((f) => f.platform === platform).length + '）'));
      for (const feature of features.filter((f) => f.platform === platform)) group.append(featureRow(feature));
      grouped.append(group);
    }
    if (!features.length) grouped.append(box('fv-empty-inline', '该故事下暂无功能'));
    card.append(grouped);
    return card;
  }

  function featureRow(feature) {
    const row = el('div', 'fv-feature-row');
    row.dataset.feature = feature.id;
    const top = box('fv-feature-main',
      el('span', 'fv-feature-id', feature.id),
      el('span', 'fv-platform-pill', feature.platform || '通用'),
      el('span', 'fv-module-name', feature.module || '未分模块'),
      el('strong', 'fv-feature-name', feature.name || '未命名功能'),
    );
    const desc = inlineField(feature, 'description', feature.description || '—', 'fv-desc');
    const priority = inlineField(feature, 'priority', feature.priority || '—', 'fv-priority');
    const status = inlineField(feature, 'status', feature.status || '—', 'fv-status');
    const action = btn('加入变更篮', () => addCart({
      title: '功能 ' + feature.id + ' · ' + feature.name,
      summary: (feature.description || '') + '\n端：' + feature.platform + ' · 模块：' + feature.module,
      doc_path: docPath,
      label: feature.id,
      text: feature.description || '',
    }), 'fv-link-button fv-add-cart', null, '加入变更篮');
    row.append(top, desc, box('fv-feature-meta', priority, status), linkChips(feature), action);
    return row;
  }

  function table(features) {
    const tableEl = el('table', 'fv-table');
    const thead = el('thead');
    const tr = el('tr');
    for (const title of ['ID', '端', '模块', '功能 / 子功能', '一句话说明', '优先级', '状态', '关联', '操作']) tr.append(el('th', '', title));
    thead.append(tr);
    const tbody = el('tbody');
    for (const feature of features) {
      const row = el('tr');
      row.dataset.feature = feature.id;
      row.append(
        el('td', 'fv-id-cell', feature.id),
        el('td', '', feature.platform),
        el('td', '', feature.module),
        el('td', 'fv-name-cell', feature.name),
        el('td', 'fv-desc-cell', inlineField(feature, 'description', feature.description || '—', 'fv-desc')),
        el('td', 'fv-priority-cell', inlineField(feature, 'priority', feature.priority || '—', 'fv-priority')),
        el('td', '', inlineField(feature, 'status', feature.status || '—', 'fv-status')),
        el('td', '', linkChips(feature, true)),
        el('td', '', btn('加入变更篮', () => addCart({
          title: '功能 ' + feature.id + ' · ' + feature.name,
          summary: feature.description || '',
          doc_path: docPath,
          label: feature.id,
        }), 'fv-link-button fv-add-cart')),
      );
      tbody.append(row);
    }
    tableEl.append(thead, tbody);
    return tableEl;
  }

  function filtersBar() {
    const bar = box('fv-filters');
    const platformWrap = box('fv-platform-chips');
    const all = ['全部', ...PLATFORMS];
    for (const name of all) {
      const count = name === '全部' ? model.total_features : (model.by_platform?.[name] || 0);
      const chip = btn([el('span', 'fv-platform-name', name), el('span', 'fv-platform-count', String(count))], () => { state.platform = name; render(); }, 'fv-platform-chip' + (state.platform === name ? ' active' : ''), null, name + ' ' + count);
      chip.setAttribute('aria-pressed', state.platform === name ? 'true' : 'false');
      chip.dataset.platform = name;
      platformWrap.append(chip);
    }
    bar.append(platformWrap);
    const selectWrap = box('fv-selects');
    const moduleSelect = el('select', { className: 'fv-module-select', 'aria-label': '模块筛选' });
    moduleSelect.append(new Option('全部模块', '全部'));
    for (const name of model.modules || []) moduleSelect.append(new Option(name, name));
    moduleSelect.value = state.module;
    moduleSelect.onchange = () => { state.module = moduleSelect.value; render(); };
    const prioritySelect = el('select', { className: 'fv-priority-select', 'aria-label': '优先级筛选' });
    prioritySelect.append(new Option('全部优先级', '全部'));
    for (const name of model.priorities || []) prioritySelect.append(new Option(name, name));
    prioritySelect.value = state.priority;
    prioritySelect.onchange = () => { state.priority = prioritySelect.value; render(); };
    const search = el('input', { className: 'fv-search-input', type: 'search', placeholder: '按关键词搜索功能…', 'aria-label': '关键词', value: state.keyword });
    search.oninput = () => { state.keyword = search.value; renderList(); };
    selectWrap.append(moduleSelect, prioritySelect, search);
    bar.append(selectWrap);
    return bar;
  }

  function topBar() {
    const top = box('fv-top');
    const toggle = box('fv-view-toggle');
    for (const [value, label] of [['scrum', '按用户故事（Scrum）'], ['table', '全部功能表']]) {
      const button = btn(label, () => { state.view = value; render(); }, 'fv-view-button' + (state.view === value ? ' active' : ''));
      button.setAttribute('aria-pressed', state.view === value ? 'true' : 'false');
      button.dataset.view = value;
      toggle.append(button);
    }
    top.append(toggle);
    if (candidates.length > 1) {
      const select = el('select', { className: 'fv-doc-select', 'aria-label': '清单文档' });
      for (const candidate of candidates) select.append(new Option(candidate.title, candidate.path));
      select.value = docPath;
      select.onchange = () => { docPath = select.value; loadModel(); };
      top.append(select);
    }
    return top;
  }

  function renderList() {
    if (!model) return;
    const host = root.querySelector('.fv-list');
    if (!host) return;
    const features = filterFeatures();
    host.replaceChildren();
    if (!features.length && !(state.keyword.trim() === '' && state.platform === '全部' && state.module === '全部' && state.priority === '全部')) {
      host.append(box('fv-nomatch', '没有符合筛选条件的功能'));
      return;
    }
    if (state.view === 'table') {
      host.append(table(features));
      return;
    }
    const known = new Set((model.stories || []).map((story) => upper(story.id)));
    const withStory = [];
    for (const story of model.stories || []) {
      const own = features.filter((feature) => (feature.links?.stories || []).some((id) => upper(id) === upper(story.id)));
      const activeFilter = state.platform !== '全部' || state.module !== '全部' || state.priority !== '全部' || state.keyword.trim();
      if (activeFilter && !own.length) continue;
      withStory.push(storyCard(story, own));
    }
    const orphan = features.filter((feature) => !(feature.links?.stories || []).some((id) => known.has(upper(id))));
    if (orphan.length) {
      const card = el('article', 'fv-story-card fv-orphan-card');
      card.append(el('h3', 'fv-orphan-title', '独立功能 / 公共能力'));
      for (const feature of orphan) card.append(featureRow(feature));
      withStory.push(card);
    }
    host.append(...withStory);
    if (!withStory.length && features.length) host.append(box('fv-nomatch', '没有符合筛选条件的功能'));
  }

  function render() {
    if (disposed) return;
    root.replaceChildren();
    if (loading) { root.append(box('fv-loading', '正在读取用户故事与功能清单…')); return; }
    if (error) { root.append(box('fv-error', error)); return; }
    if (!model) { root.append(emptyState()); return; }
    if (!model.total_stories && !model.total_features) { root.append(emptyState(true)); return; }
    const hero = box('fv-hero',
      box('fv-hero-copy', el('div', 'fv-eyebrow', '功能清单'), el('h2', 'fv-title', '用户故事 × 多端功能清单'), el('p', 'fv-sub', '按用户故事或平台查看功能。点击页面名预览原型，点击规则查看需求，点击上下游功能查看依赖。')),
      box('fv-stats', el('strong', '', String(model.total_stories)), el('span', '', ' 个用户故事'), el('strong', '', String(model.total_features)), el('span', '', ' 个功能')),
    );
    root.append(hero, topBar(), filtersBar());
    const actions = box('fv-actions', btn('新增用户故事', () => addRow(storyForm(model)), 'button secondary fv-add-story'), btn('新增功能 / 子功能', () => addRow(featureForm(model, data)), 'button secondary fv-add-feature'), small('点击优先级 / 状态 / 一句话说明可原地修改，保存后同步更新原文档'));
    root.append(actions);
    const list = box('fv-list');
    root.append(list);
    renderList();
  }

  function emptyState(isDocExists = false) {
    const wrap = box('fv-empty');
    wrap.append(el('h2', '', '当前项目还没有独立用户故事与功能清单'));
    wrap.append(el('p', '', '创建清单后，可以按用户故事或平台筛选功能，在清单中直接修改优先级和状态。'));
    const create = btn('一键创建标准骨架', async () => {
      try {
        await api('doc_create_scaffold', { key: data.key, template: 'feature-list' });
        options.notify?.('已创建用户故事与功能清单标准骨架');
        await options.onRefresh?.();
      } catch (e) { options.notify?.(e.message); }
    }, 'button primary fv-create-scaffold');
    const copy = btn('复制提炼指令给 AI', async () => {
      const text = '请读取当前项目的 PRD 与原型，把用户故事与多端功能整理成 pm/artifacts/feature-list.md（doc_type: feature-list）。必须包含 ## 用户故事（Scrum 6 列：故事 ID | 角色 | 用户故事 | 验收标准（AC） | 优先级 | 状态）和 ## 功能清单（8 列：ID | 端 | 模块 | 功能 / 子功能 | 一句话说明 | 优先级 | 关联 | 状态），端只取 Web / H5 / 小程序 / App / 客户端 / 通用，父子功能用 F01 / F01.1 编码。完成后调用 doc_read(mode:"features") 自检。';
      try { await navigator.clipboard.writeText(text); options.notify?.('已复制提炼指令'); } catch { options.notify?.('复制失败，请手动复制'); }
    }, 'button secondary fv-copy-instruction');
    wrap.append(box('fv-empty-actions', create, copy));
    if (isDocExists) wrap.append(small('已有清单文档但表中暂无数据，可直接编辑文档或继续使用骨架。'));
    return wrap;
  }

  function addRow(form) {
    openRowForm(root, {
      ...form,
      async save(change) {
        await api('doc_edit', { key: data.key, ...change });
        options.notify?.('已新增' + form.label);
        await loadModel(false);
        await options.onRefresh?.();
      },
    });
  }

  async function loadModel(showLoading = true) {
    if (!docPath) { loading = false; model = null; render(); return; }
    if (showLoading) { loading = true; error = ''; render(); }
    try {
      const result = await api('doc_read', { key: data.key, path: docPath, mode: 'features' });
      if (disposed) return;
      if (!result.file_digest || result.path !== docPath) throw Error('功能清单已变化，请刷新后重试');
      model = result;
      loading = false; error = '';
      render();
    } catch (e) {
      if (disposed) return;
      loading = false; error = e.message; model = null; render();
    }
  }

  if (!candidates.length) { loading = false; model = null; render(); }
  else loadModel();
  return { element: root, dispose() { disposed = true; closeLightbox(); } };
}
