// v5.1 WP0-B：新建 / 纳管项目双目录立项弹窗（纯浏览器模块，0 node:* 导入）。
import { el, box, btn, small, chip } from './elements.mjs';
import { api } from './client.mjs';

const KIND_LABELS = {
  html_prototype: '静态 HTML 原型',
  source: '前端 / 全栈工程',
  axure: 'Axure 原型',
  'pm-docs': '历史文档',
  unknown: '未识别的目录',
};

function labelOf(kind) {
  return KIND_LABELS[kind] || '待识别的目录';
}

function joinPath(base, child) {
  const separator = base.includes('\\') && !base.includes('/') ? '\\' : '/';
  return base.replace(/[\\/]+$/, '') + separator + child;
}

function splitPath(value) {
  const trimmed = String(value || '').trim().replace(/[\\/]+$/, '');
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (index < 0) return { parent: '', name: trimmed };
  return { parent: trimmed.slice(0, index) || '/', name: trimmed.slice(index + 1) };
}

export function onboardingPreviewText(preview) {
  if (!preview) return '';
  const parts = [`已识别：${labelOf(preview.detected_kind)}`];
  const summary = preview.summary || {};
  if (preview.detected_kind === 'source') {
    const libraries = [...(summary.frameworks || []), ...(summary.ui_libraries || [])];
    if (libraries.length) parts[0] += `（${libraries.join(' / ')}）`;
  }
  if (preview.page_count) parts.push(`${preview.page_count} 个页面`);
  if (preview.token_count) parts.push(`${preview.token_count} 个设计 Token`);
  if (preview.backend_clue_count) parts.push(`${preview.backend_clue_count} 条后端线索`);
  if (preview.external_dep_count) parts.push(`发现 ${preview.external_dep_count} 处外链资源提醒`);
  if (preview.codegraph_available) parts.push('检测到代码索引');
  if (preview.spa_risk) parts.push('单页应用，建议后续拆分');
  return parts.join(' · ');
}

export function onboardingView({ onCreated, onClose } = {}) {
  let mode = 'adopt';
  let preview = null;
  let previewToken = 0;
  let busy = false;
  let nameTouched = false;

  const sourceInput = el('input', {
    className: 'onboarding-source',
    type: 'text',
    placeholder: '粘贴源目录的绝对路径',
    'aria-label': '源目录',
  });
  const pickSource = btn('选择目录', () => void pick(sourceInput, 'source'), 'button secondary onboarding-pick-source', 'folder');
  const previewBox = box('onboarding-preview', small('选择源目录后自动识别类型与规模'));
  const sourceHint = small('只读纳管，绝不修改原目录任何文件');
  const sourceField = box(
    'field onboarding-field onboarding-source-field',
    '源目录',
    box('row', sourceInput, pickSource),
    sourceHint,
    previewBox,
  );

  const targetInput = el('input', {
    className: 'onboarding-target',
    type: 'text',
    placeholder: '粘贴目标目录的绝对路径',
    'aria-label': '目标目录',
  });
  const pickTarget = btn('选择目录', () => void pick(targetInput, 'target'), 'button secondary onboarding-pick-target', 'folder');
  const sameNote = box('notice onboarding-same-note');
  sameNote.hidden = true;
  const targetField = box(
    'field onboarding-field onboarding-target-field',
    '目标目录（纳管到哪里 / 存放在哪里）',
    box('row', targetInput, pickTarget),
    sameNote,
  );

  const nameInput = el('input', {
    className: 'onboarding-name',
    type: 'text',
    placeholder: '项目名称',
    'aria-label': '项目名称',
  });
  const nameField = box('field onboarding-field onboarding-name-field', '项目名称', nameInput);

  const ingestInput = el('input', { className: 'onboarding-ingest', type: 'checkbox' });
  ingestInput.checked = true;
  const ingestField = box(
    'label onboarding-ingest-field',
    ingestInput,
    el('span', '', '立项时自动原样收编到原型画布'),
  );
  ingestField.hidden = true;

  const errorBox = el('p', { className: 'onboarding-error', role: 'alert' });
  const submit = btn('确认立项并进入', () => void submitForm(), 'button primary onboarding-submit');
  const cancel = btn('取消', () => onClose?.(), 'button secondary onboarding-cancel');
  const actions = box('actions onboarding-actions', cancel, submit);

  const modes = [
    ['adopt', '纳管已有项目（HTML / Demo / 真实工程）'],
    ['new', '从 0 开始新建'],
  ].map(([key, label]) => {
    const button = btn(label, () => setMode(key), 'onboarding-mode');
    button.dataset.mode = key;
    return button;
  });

  const root = el(
    'div',
    'onboarding-view',
    el('div', 'onboarding-modes', ...modes),
    sourceField,
    targetField,
    nameField,
    ingestField,
    errorBox,
    actions,
  );

  function showError(message) {
    errorBox.textContent = message || '';
  }

  function setMode(next) {
    if (busy) return;
    mode = next;
    for (const button of modes) {
      const active = button.dataset.mode === mode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    sourceField.hidden = mode !== 'adopt';
    if (mode === 'new') ingestField.hidden = true;
    else if (preview?.detected_kind === 'html_prototype') ingestField.hidden = false;
    showError('');
    if (mode === 'adopt' && sourceInput.value.trim()) void refreshPreview();
  }

  function sameDirectory() {
    return (
      mode === 'adopt' &&
      sourceInput.value.trim() &&
      targetInput.value.trim() === sourceInput.value.trim()
    );
  }

  function updateSameNote() {
    sameNote.hidden = !sameDirectory();
    sameNote.textContent = sameDirectory() ? '仅在目录内写入 pm/ 与 .pm-studio/，不改业务源码' : '';
  }

  function autoTarget() {
    if (targetInput.value.trim()) return;
    const { parent, name } = splitPath(sourceInput.value);
    if (!parent || !name) return;
    targetInput.value = joinPath(parent, name + '-pm');
    updateSameNote();
  }

  async function refreshPreview() {
    const source = sourceInput.value.trim();
    const token = ++previewToken;
    preview = null;
    ingestField.hidden = true;
    if (!source) {
      previewBox.replaceChildren(small('选择源目录后自动识别类型与规模'));
      return;
    }
    previewBox.replaceChildren(small('正在只读识别目录…'));
    try {
      const result = await api('onboard_preview', { source_root: source });
      if (token !== previewToken) return;
      preview = result;
      previewBox.replaceChildren(chip(onboardingPreviewText(result), 'blue'));
      autoTarget();
      if (!nameTouched && !nameInput.value.trim()) nameInput.value = result.suggested_name || '';
      ingestField.hidden = result.detected_kind !== 'html_prototype';
      if (ingestField.hidden) ingestInput.checked = false;
    } catch (error) {
      if (token !== previewToken) return;
      preview = null;
      previewBox.replaceChildren(small(error.message || '目录识别失败'));
    }
  }

  async function pick(target, kind) {
    try {
      const result = await api('pick');
      if (!result?.path) return;
      target.value = result.path;
      if (kind === 'source') await refreshPreview();
      else {
        if (!nameTouched && !nameInput.value.trim()) {
          nameInput.value = splitPath(result.path).name || '';
        }
        updateSameNote();
      }
    } catch (error) {
      showError(error.message);
    }
  }

  async function submitForm() {
    if (busy) return;
    const target = targetInput.value.trim();
    const name = nameInput.value.trim();
    const source = sourceInput.value.trim();
    if (!target) return showError('请填写目标目录');
    if (mode === 'adopt' && !source) return showError('请填写源目录');
    if (!name) return showError('请填写项目名称');
    busy = true;
    submit.disabled = true;
    cancel.disabled = true;
    submit.textContent = '正在立项并进入…';
    showError('');
    try {
      const payload = {
        mode,
        name,
        target_root: target,
        hosts: 'codex,claude-code,deepseek-harness',
      };
      if (mode === 'adopt') {
        payload.source_root = source;
        payload.ingest_html = Boolean(ingestInput.checked);
      }
      const result = await api('onboard_create', payload);
      onCreated?.(result);
    } catch (error) {
      showError(error.message || '立项未完成，请稍后重试');
      busy = false;
      submit.disabled = false;
      cancel.disabled = false;
      submit.textContent = '确认立项并进入';
    }
  }

  sourceInput.addEventListener('change', () => {
    updateSameNote();
    void refreshPreview();
  });
  targetInput.addEventListener('change', updateSameNote);
  nameInput.addEventListener('input', () => {
    nameTouched = true;
  });
  setMode('adopt');
  return root;
}
