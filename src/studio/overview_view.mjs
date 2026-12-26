// v4.5 WP2：项目首屏——本轮简报、待我拍板、待你验收与页面快捷地图。
import { api } from './client.mjs';
import { el, box, btn, small, chip } from './elements.mjs';
import { parseResearchRecord } from './discovery_view.mjs';
import {
  parseDecisionOptions,
  partitionDecisionEntries,
  levelBadge,
  shouldEnqueueCartOnAnswer,
  impactScopeText,
  answerDisplayText,
  answerCartItemId,
} from './decision_cards.mjs';
import { screenshotForBoard } from './prd_view.mjs';
import { screenshotEntriesFor } from './prd_model.mjs';
import { deliveryLabel, reviewStatsFor, trustTier } from './verify_model.mjs';
import { openLightbox, closeLightbox } from './lightbox.mjs';
import { announceReviewCartChange } from './review_cart.mjs';

const REJECT_TAGS = ['布局/间距不对', '文案/字段不符 PRD', '缺少交互状态', '视觉风格偏离', '功能缺失'];

function cleanTitle(text) {
  return String(text || '')
    .replace(/^#+\s*/, '')
    .replace(/^\[[^\]]+\]\s*/, '')
    .trim();
}

function artifactTitle(data, artifact) {
  const doc = (data.docs || []).find((item) => item.path === artifact.path);
  if (doc?.title) return doc.title;
  const design = (data.designs || []).find((item) => String(artifact.path || '').startsWith(String(item.dir || '') + '/'));
  if (design?.title) return design.title;
  if (artifact.kind === 'document') return (data.docs || [])[0]?.title || '产品需求文档';
  return '交互原型';
}

function allBoardEntries(data) {
  return (data.designs || []).flatMap((design) =>
    (design.boards || []).filter((board) => !board.state).map((board) => ({ design, board })),
  );
}

export function isColdStartOverview(data) {
  const hasDocs = (data?.docs || []).length > 0;
  const hasBoards = allBoardEntries(data).length > 0;
  const hasArtifacts = (data?.artifacts || []).some((artifact) => artifact.kind);
  return !hasDocs && !hasBoards && !hasArtifacts;
}

function boardShots(data) {
  const seen = new Set();
  const result = [];
  for (const { design, board } of allBoardEntries(data)) {
    const shot = screenshotForBoard(design, board, data);
    if (!shot || seen.has(shot.hash)) continue;
    seen.add(shot.hash);
    result.push({
      src: '/shot/' + data.key + '/' + shot.hash,
      caption: board.title || board.file,
      alt: board.title || board.file,
      board,
      design,
    });
  }
  return result;
}

function anchorForBoard(data, file) {
  const docs = data.docs || [];
  for (const doc of docs) {
    const lines = String(doc.body || '').split('\n');
    let found = -1;
    for (let index = 0; index < lines.length; index++) {
      if (lines[index].includes('pm:board=') && lines[index].includes(file)) { found = index; break; }
    }
    if (found < 0) continue;
    for (let index = found; index >= 0; index--) {
      const heading = /^(#{1,6})\s+(.+)$/.exec(lines[index].trimStart());
      if (!heading) continue;
      const anchor = /\[([A-Za-z0-9_-]+)\]/.exec(heading[2])?.[1] || '';
      return { path: doc.path, anchor };
    }
    return { path: doc.path, anchor: '' };
  }
  return docs[0] ? { path: docs[0].path, anchor: '' } : null;
}

export function overviewView(data, options = {}) {
  const element = box('overview-view');
  let notice = '';
  let error = '';
  let diffs = [];
  let altFor = null;
  let altText = '';
  let busy = false;
  let coldPrompt = '';
  let coldSubdir = '';
  let logOpen = false;
  const PENDING_KEY = 'pm-studio-answer-enqueue:' + data.key;
  let pendingEnqueues = {};
  try {
    const stored = JSON.parse(localStorage.getItem(PENDING_KEY) || 'null');
    if (stored && typeof stored === 'object') pendingEnqueues = typeof stored.recordId === 'string' ? { [stored.recordId]: stored } : stored;
  } catch { pendingEnqueues = {}; }
  if (Object.keys(pendingEnqueues).length) notice = '已记录你的选择，加入变更篮失败';
  function savePendingEnqueues(value) {
    pendingEnqueues = value;
    try { if (Object.keys(value).length) localStorage.setItem(PENDING_KEY, JSON.stringify(value)); else localStorage.removeItem(PENDING_KEY); } catch {}
  }
  function setPending(value) { savePendingEnqueues({ ...pendingEnqueues, [value.recordId]: value }); }
  function clearPending(recordId) { const next = { ...pendingEnqueues }; delete next[recordId]; savePendingEnqueues(next); }

  const records = data.records || [];
  const decisionParts = partitionDecisionEntries(records);
  const pendingDecisions = decisionParts.open;
  const l1Logs = decisionParts.l1Logs;
  const blockingDecisions = pendingDecisions.filter((entry) => entry.level === 'L3' && entry.blocking).length;
  const confirmingDecisions = pendingDecisions.filter((entry) => entry.level === 'L2').length;
  const allRules = new Set();
  const coveredRules = new Set();
  for (const artifact of data.artifacts || []) {
    for (const rule of artifact.rules || []) if (rule?.id) allRules.add(rule.id);
    for (const item of artifact.cases || []) {
      for (const cover of item.covers || []) if (String(cover).startsWith('rule:')) coveredRules.add(String(cover).slice(5));
    }
  }
  const covered = [...allRules].filter((id) => coveredRules.has(id)).length;
  const boards = allBoardEntries(data);
  const signoffState = (artifact) => deliveryLabel([artifact], reviewStatsFor([artifact]));
  const signed = (data.artifacts || []).filter((a) => signoffState(a).startsWith('人工已')).length;
  const pendingSign = Math.max(0, (data.artifacts || []).filter((a) => a.kind).length - signed);
  const allReports = (data.artifacts || []).flatMap((a) => a.reports || []);
  const machineReports = allReports.filter((report) => trustTier(report) === 'machine');
  const machinePassed = machineReports.filter((report) => report.status === 'passed').length;
  const machineFailed = machineReports.filter((report) => report.status === 'failed').length;
  const aiReviewPassed = allReports.filter((report) => trustTier(report) === 'ai_self_review' && report.status === 'passed').length;

  function redrawNotice() {
    if (notice) {
      const noticeBox = box('notice overview-notice', notice);
      for (const [recordId, pending] of Object.entries(pendingEnqueues)) {
        const button = btn('重试加入变更篮：' + String(pending.question || recordId).slice(0, 24), () => retryPendingEnqueue(recordId), 'link overview-retry-cart');
        button.dataset.recordId = recordId;
        noticeBox.append(button);
      }
      element.prepend(noticeBox);
    }
    if (error) element.prepend(el('div', { className: 'notice recovery', role: 'alert' }, error));
  }

  async function decide(record, decision, rationale) {
    if (busy) return;
    busy = true;
    try {
      await api('record_decide', { key: data.key, id: record.id, decision, rationale });
      notice = decision === 'accept' ? '已记下你的拍板：采纳当前方案' : '已记下你的拍板：改用新方案';
      await options.onRefresh?.();
    } catch (e) { error = e.message; render(); }
    busy = false;
  }

  async function addResearch(record) {
    if (busy) return;
    busy = true;
    try {
      await api('review_cart_add', {
        key: data.key, kind: 'decision_choice', action: 'research',
        title: '待补研：' + String(record.title || '').replace(/^模型推断[^：:]*[：:]\s*/, ''),
        summary: record.revisit_when || record.rationale || record.title,
        record_id: record.id, source_ref: record.id,
      });
      announceReviewCartChange();
      notice = '已加入「待补研问题」：下次同步给 AI 时联网补研';
      render();
    } catch (e) { error = e.message; render(); }
    busy = false;
  }

  async function saveAlternative(record) {
    if (!altText.trim() || busy) return;
    busy = true;
    try {
      const rationale = altText.trim();
      await api('record_decide', { key: data.key, id: record.id, decision: 'supersede', rationale });
      await api('review_cart_add', { key: data.key, kind: 'decision_choice', title: '已拍板：' + record.title, summary: rationale, rationale, decision: 'supersede', record_id: record.id, source_ref: record.id });
      announceReviewCartChange();
      notice = '已记下你的新方案，并自动加入变更篮';
      await options.onRefresh?.();
    } catch (e) { error = e.message; render(); }
    busy = false;
  }

  function optionLabel(entry, id) {
    return entry.options.find((item) => item.id === id)?.label || id || '';
  }

  function enqueuePayload(entry, chosenId, note, answeredAt, itemId) {
    return {
      key: data.key, id: itemId, kind: 'decision_choice', title: '已拍板：' + entry.question,
      summary: note || entry.rationale || entry.question, record_id: entry.record.id, source_ref: entry.record.id,
      choice: chosenId, proceeded_with: entry.proceededWith, impact_scope: entry.impactScope,
      meta: { answer_version: answeredAt, operation_id: itemId },
    };
  }

  async function answerStructured(entry, chosenId, note) {
    if (busy) return;
    busy = true;
    try {
      const decided = await api('record_decide', { key: data.key, id: entry.record.id, decision: 'answer', answer: chosenId, rationale: note });
      const enqueue = shouldEnqueueCartOnAnswer(entry, chosenId);
      if (enqueue) {
        const answeredAt = decided?.decision_card?.answered_at ?? null;
        const itemId = answerCartItemId(entry.record.id, chosenId, answeredAt);
        setPending({
          recordId: entry.record.id, question: entry.question, chosenId, note: note || '',
          answeredAt, itemId, proceededWith: entry.proceededWith || '', impactScope: entry.impactScope || {},
          rationale: entry.rationale || '',
        });
        try {
          await api('review_cart_add', enqueuePayload(entry, chosenId, note, answeredAt, itemId));
          clearPending(entry.record.id);
          announceReviewCartChange();
        } catch (e) {
          notice = '已记录你的选择，加入变更篮失败';
          error = '';
          render();
          busy = false;
          return;
        }
      }
      notice = enqueue ? '已记下你的选择，并自动加入变更篮' : '已记下你的选择：按推荐继续推进';
      await options.onRefresh?.();
    } catch (e) { error = e.message; render(); }
    busy = false;
  }

  async function retryPendingEnqueue(recordId = Object.keys(pendingEnqueues)[0]) {
    const pending = pendingEnqueues[recordId];
    if (busy || !pending) return;
    busy = true;
    try {
      let latest;
      try { latest = await api('refresh', { key: data.key }); } catch (e) {
        // 刷新失败只是暂时不可判；绝不能因此清掉待重试的作答/入篮记录。
        error = '刷新失败，已保留你的选择，请稍后重试';
        render();
        busy = false;
        return;
      }
      const wrapper = (latest?.records || []).find((item) => (item.record?.id || item.id) === pending.recordId);
      const current = wrapper?.record?.decision_card || wrapper?.decision_card;
      if (!current || current.answered_at !== pending.answeredAt || current.answer !== pending.chosenId) {
        clearPending(recordId);
        notice = Object.keys(pendingEnqueues).length ? '已记录你的选择，加入变更篮失败' : '旧答案已被新选择替代，未加入变更篮';
        render();
        busy = false;
        return;
      }
      const entry = { record: { id: pending.recordId }, question: pending.question,
        rationale: pending.rationale, proceededWith: pending.proceededWith, impactScope: pending.impactScope };
      await api('review_cart_add', enqueuePayload(entry, pending.chosenId, pending.note, pending.answeredAt, pending.itemId));
      clearPending(recordId);
      announceReviewCartChange();
      notice = Object.keys(pendingEnqueues).length ? '已记录你的选择，加入变更篮失败' : '已记下你的选择，并自动加入变更篮';
      await options.onRefresh?.();
    } catch (e) { error = e.message; render(); }
    busy = false;
  }

  async function acknowledgeL1(entry) {
    if (busy) return;
    busy = true;
    try {
      await api('record_decide', { key: data.key, id: entry.record.id, decision: 'accept', rationale: '认可该自决' });
      notice = '已认可该自决';
      await options.onRefresh?.();
    } catch (e) { error = e.message; render(); }
    busy = false;
  }

  function scopeDetails(scope) {
    const parts = [...(scope?.pages || []), ...(scope?.sections || []), ...(scope?.rules || [])];
    if (!parts.length) return null;
    const details = el('details', 'overview-decision-scope');
    details.append(el('summary', '', '查看影响范围原项'), el('p', '', parts.join(' · ')));
    return details;
  }

  function structuredDecisionCard(entry) {
    const badge = levelBadge(entry);
    const card = el('article', 'overview-decision-card' + (entry.level === 'L3' ? ' is-blocking' : ''));
    card.dataset.recordId = entry.record.id;
    card.dataset.level = entry.level;
    card.append(el('div', 'overview-decision-head', el('h3', '', entry.question), chip(badge.text, badge.tone)));
    if (entry.rationale) card.append(el('p', 'overview-decision-summary', '推荐理由：' + entry.rationale));
    const meta = box('overview-decision-meta');
    if (entry.level === 'L3') meta.append(el('span', '', '该分支已暂停；其他无关分支可继续'));
    if (entry.level === 'L2' && entry.proceededWith) meta.append(el('span', '', '当前已按【' + optionLabel(entry, entry.proceededWith) + '】继续推进'));
    const impact = impactScopeText(entry.impactScope);
    if (impact) meta.append(el('span', 'overview-decision-impact', impact));
    if (meta.childNodes.length) card.append(meta);
    const choices = box('overview-choices');
    for (const option of entry.options) {
      const button = btn('', () => answerStructured(entry, option.id), 'overview-choice' + (option.recommended ? ' recommended' : ''));
      button.append(el('strong', '', option.label), el('span', '', option.summary), option.recommended ? chip('AI 推荐', 'amber') : null);
      choices.append(button);
    }
    choices.append(btn('改用其他方案', () => { altFor = entry.record.id; altText = ''; render(); }, 'overview-choice overview-choice-alt'));
    if (altFor === entry.record.id) {
      const area = el('textarea', { className: 'overview-alt-text', rows: 2, placeholder: '写下你希望采用的方案与理由', 'aria-label': '其他方案' });
      area.value = altText;
      area.oninput = () => (altText = area.value);
      choices.append(box('overview-alt-form', area, btn('确认我的方案', () => { if (altText.trim()) answerStructured(entry, 'custom', altText.trim()); }, 'button primary'), btn('取消', () => { altFor = null; render(); }, 'link')));
    }
    card.append(choices);
    const details = scopeDetails(entry.impactScope);
    if (details) card.append(details);
    return card;
  }

  function l1LogItem(entry) {
    const row = box('overview-decision-log-item');
    row.dataset.recordId = entry.record.id;
    row.append(el('strong', '', entry.question));
    const adopted = optionLabel(entry, entry.proceededWith) || entry.proceededWith || '';
    row.append(small('采用：' + adopted + (entry.rationale ? ' · ' + entry.rationale : '')));
    row.append(chip(levelBadge(entry).text, levelBadge(entry).tone));
    if (entry.status === 'answered') {
      row.append(small('你已拍板：' + answerDisplayText(entry)));
      if (entry.answerNote) row.append(small('备注：' + entry.answerNote));
      return row;
    }
    const actions = box('overview-decision-log-actions');
    actions.append(btn('认可', () => acknowledgeL1(entry), 'link overview-decision-ack'), btn('推翻并改选', () => { altFor = entry.record.id; altText = ''; render(); }, 'link overview-decision-overturn'));
    row.append(actions);
    if (altFor === entry.record.id) {
      const options = box('overview-decision-log-options');
      for (const option of entry.options) options.append(btn(option.label, () => answerStructured(entry, option.id), 'overview-choice'));
      const area = el('textarea', { className: 'overview-alt-text', rows: 2, placeholder: '写下你希望采用的方案与理由', 'aria-label': '其他方案' });
      area.value = altText;
      area.oninput = () => (altText = area.value);
      options.append(box('overview-alt-form', area, btn('确认我的方案', () => { if (altText.trim()) answerStructured(entry, 'custom', altText.trim()); }, 'button primary'), btn('取消', () => { altFor = null; render(); }, 'link')));
      row.append(options);
    }
    return row;
  }

  function decisionLog() {
    const details = el('details', 'overview-decision-log');
    details.open = logOpen;
    details.ontoggle = () => { logOpen = details.open; };
    details.append(el('summary', '', `AI 自决决策日志（${l1Logs.length} 项）`));
    const list = box('overview-decision-log-list');
    for (const entry of l1Logs) list.append(l1LogItem(entry));
    details.append(list);
    return details;
  }

  function decisionCard(entry) {
    if (entry.structured) return structuredDecisionCard(entry);
    const record = entry.record;
    const parsed = parseResearchRecord(record);
    const card = el('article', 'overview-decision-card');
    card.dataset.recordId = record.id;
    card.append(
      el('div', 'overview-decision-head', el('h3', '', parsed.subject), chip('AI 推断 · 待拍板', 'amber')),
      el('p', 'overview-decision-summary', parsed.conclusions.slice(0, 2).join('；') || String(record.body || '').slice(0, 160)),
    );
    const preset = parseDecisionOptions(record);
    const choices = box('overview-choices');
    if (preset.length) {
      for (const option of preset) {
        const button = btn('', () => decide(record, option.recommended ? 'accept' : 'supersede', `选择${option.title}：${option.description}`), 'overview-choice' + (option.recommended ? ' recommended' : ''));
        button.append(el('strong', '', option.title), el('span', '', option.description), option.recommended ? chip('AI 推荐', 'amber') : null);
        choices.append(button);
      }
    } else {
      choices.append(
        btn('采纳当前推荐方案', () => decide(record, 'accept', '用户在概览页确认采纳当前推荐方案'), 'overview-choice overview-choice-accept'),
        btn('改用其他方案', () => { altFor = record.id; altText = ''; render(); }, 'overview-choice overview-choice-alt'),
        btn('暂不拍板，加入下轮补研清单', () => addResearch(record), 'overview-choice overview-choice-research'),
      );
    }
    if (altFor === record.id) {
      const area = el('textarea', { className: 'overview-alt-text', rows: 2, placeholder: '写下你希望采用的方案与理由', 'aria-label': '其他方案' });
      area.value = altText;
      area.oninput = () => (altText = area.value);
      choices.append(box('overview-alt-form', area, btn('确认我的方案', () => saveAlternative(record), 'button primary'), btn('取消', () => { altFor = null; render(); }, 'link')));
    }
    card.append(choices);
    return card;
  }

  function artifactShots(artifact) {
    return screenshotEntriesFor(artifact).map((entry, index) => ({
      src: '/shot/' + data.key + '/' + entry.hash,
      caption: entry.path ? String(entry.path).split('/').pop() : '实拍截图 ' + (index + 1),
      alt: '实拍截图',
    }));
  }

  function signoffQueue() {
    const section = el('section', 'overview-section overview-signoff');
    section.append(el('div', 'overview-section-head', el('h2', '', '待你验收'), small('点缩略图放大审阅，可原地通过或提意见')));
    const artifacts = (data.artifacts || []).filter((a) => a.kind);
    if (!artifacts.length) { section.append(box('empty', '当前没有待验收的交付物')); return section; }
    const grid = box('overview-signoff-grid');
    for (const artifact of artifacts) {
      const title = artifactTitle(data, artifact);
      const state = signoffState(artifact);
      const ok = state.startsWith('人工已');
      const shotList = artifactShots(artifact);
      const card = el('article', 'overview-signoff-card');
      card.dataset.artifactId = artifact.id;
      const thumb = shotList[0] || null;
      const imageBox = box('overview-signoff-thumb');
      if (thumb) {
        const img = el('img', { src: thumb.src, alt: title, loading: 'lazy' });
        const button = el('button', { type: 'button', className: 'overview-thumb-button', 'aria-label': '放大审阅：' + title });
        button.append(img);
        button.onclick = () => openLightbox({ images: shotList, index: 0, title: '原型截图审阅', onApprove: () => openArtifactSignoff(artifact), onReject: () => { closeLightbox(); openRejectDialog(artifact); }, onEdit: () => closeLightbox() });
        imageBox.append(button);
      } else imageBox.append(small('暂无实拍截图'));
      const shotNote = artifact.kind === 'prototype'
        ? boardCountForArtifact(artifact, data) + ' 个页面 · ' + (shotList.length ? `已实拍 ${shotList.length} 张` : '暂无实拍截图')
        : '文档交付物';
      const action = el('button', { type: 'button', className: 'button secondary overview-signoff-action' }, ok ? '已签收' : '签收并通过');
      action.disabled = ok;
      action.onclick = () => openArtifactSignoff(artifact);
      card.append(imageBox, el('div', 'overview-signoff-copy', el('h3', '', title), small(shotNote), chip(ok ? '已签收' : (state === '待人工签收' ? '待签收' : state), ok ? 'green' : 'amber'), action));
      grid.append(card);
    }
    section.append(grid);
    return section;
  }

  function boardCountForArtifact(artifact, data) {
    return Object.keys(artifact.pages || {}).length || (data.designs || []).reduce((sum, d) => sum + (d.boards || []).length, 0);
  }

  async function openArtifactSignoff(artifact) {
    try {
      await api('artifact_signoff', { key: data.key, artifact_id: artifact.id, scope: 'artifact', decision: 'approved', comment: '概览页一键通过', expected_artifact_digest: artifact.artifact_digest, expected_verification_digest: artifact.verification_digest });
      notice = '已签收：' + artifactTitle(data, artifact);
      await options.onRefresh?.();
    } catch (e) { error = e.message; render(); }
  }

  function openRejectDialog(artifact) {
    const dialog = el('dialog', 'overview-reject-dialog verify-reject-form');
    dialog.setAttribute('aria-label', '打回修改');
    const form = el('form', 'verify-reject-form');
    form.append(el('h2', '', '打回修改：' + artifactTitle(data, artifact)));
    const tagBox = box('verify-reject-tags');
    tagBox.append(small('快捷问题标签（可多选）'));
    const tags = new Set();
    for (const tag of REJECT_TAGS) {
      const input = el('input', { type: 'checkbox', value: tag });
      input.onchange = () => { if (input.checked) tags.add(tag); else tags.delete(tag); };
      tagBox.append(el('label', 'verify-reject-tag', input, el('span', '', tag)));
    }
    const area = el('textarea', { className: 'verify-reject-reason', rows: 2, placeholder: '必填：写明打回原因与修改意见…', 'aria-label': '打回原因' });
    const err = el('p', 'verify-reject-error');
    form.append(tagBox, area, err, box('verify-reject-actions',
      el('button', { type: 'submit', className: 'button verify-reject-submit' }, '确认打回并入篮'),
      btn('取消', () => dialog.close(), 'link'),
    ));
    form.onsubmit = async (event) => {
      event.preventDefault();
      const comment = area.value.trim();
      if (!comment) { err.textContent = '打回修改必须填写具体原因'; return; }
      try {
        await api('artifact_signoff', { key: data.key, artifact_id: artifact.id, scope: 'artifact', decision: 'rejected', comment, expected_artifact_digest: artifact.artifact_digest, expected_verification_digest: artifact.verification_digest });
        try {
          await api('review_cart_add', {
            key: data.key, kind: 'verify_reject', title: '验收修改意见：' + artifactTitle(data, artifact),
            summary: comment, comment, tags: [...tags], artifact_id: artifact.id,
          });
          announceReviewCartChange();
        } catch {}
        dialog.close();
        notice = '已打回「' + artifactTitle(data, artifact) + '」，并自动加入右上角变更篮';
        await options.onRefresh?.();
      } catch (e) { err.textContent = e.message; }
    };
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.append(form);
    document.body.append(dialog);
    dialog.showModal();
    area.focus();
  }

  function pageStrip() {
    const section = el('section', 'overview-section overview-pages');
    section.append(el('div', 'overview-section-head', el('h2', '', '页面快捷地图'), small('从页面直接去对应的 PRD 章节，或打开画布继续微调')));
    const strip = box('overview-page-strip');
    for (const { design, board } of boards) {
      const shot = screenshotForBoard(design, board, data);
      const card = el('article', 'overview-page-card');
      const shotBox = box('overview-page-shot');
      if (shot) shotBox.append(el('img', { src: '/shot/' + data.key + '/' + shot.hash, alt: board.title || board.file, loading: 'lazy' }));
      else shotBox.append(small('待补截图'));
      const target = anchorForBoard(data, board.file);
      const openPrd = btn('看这页 PRD', () => { if (target) options.go?.('doc', target.path, '', target.anchor); }, 'link overview-page-prd');
      const openBoard = btn('打开画布', () => options.go?.('designs', design.dir, board.id || board.file), 'link overview-page-canvas');
      card.append(shotBox, el('h3', '', board.title || board.file), el('div', 'overview-page-actions', openPrd, openBoard));
      strip.append(card);
    }
    if (!boards.length) strip.append(box('empty', '还没有页面画板'));
    section.append(strip);
    return section;
  }

  function briefing() {
    const rate = allRules.size ? Math.round((covered / allRules.size) * 100) : 0;
    const section = el('section', 'overview-brief panel');
    section.append(
      el('div', 'overview-brief-kicker', '本轮简报'),
      el('h2', '', '3 秒看懂这一轮交付'),
      el('p', 'overview-brief-line', `调研结论 ${records.length} 条，待拍板 ${pendingDecisions.length} 项（阻塞待拍板 ${blockingDecisions} 项 · 待确认 ${confirmingDecisions} 项）· 规则关联用例 ${covered}/${allRules.size}（${rate}%）· 原型页面 ${boards.length} 个 · 待签收 ${pendingSign} 项 · 机器实测通过 ${machinePassed}/${machineReports.length} 项（未通过 ${machineFailed} 项）· AI 自评通过待复核 ${aiReviewPassed} 项`),
    );
    const metrics = box('overview-metrics');
    for (const [labelText, value, note] of [
      ['调研结论', String(records.length), `待拍板 ${pendingDecisions.length} 项`],
      ['PRD 规则用例关联', `${covered}/${allRules.size}`, `${rate}% 有对应用例，不代表通过`],
      ['原型页面', String(boards.length), '真实页面缩略图'],
      ['验收签收', `${signed}/${signed + pendingSign}`, '人工签收独立于机器结果'],
    ]) metrics.append(box('overview-metric', el('span', 'overview-metric-label', labelText), el('strong', '', value), small(note)));
    section.append(metrics);
    if (diffs.length) {
      section.append(el('div', 'overview-change-callout', el('strong', '', `本轮变更提示：${diffs.length} 份文档有未同步改动`), btn('查看本轮变更', () => options.openReviewCart?.(), 'button secondary overview-change-button')));
    } else {
      section.append(el('div', 'overview-change-callout quiet', el('span', '', '相对上次同步：暂无未同步变更')));
    }
    return section;
  }

  const ADOPTION_KINDS = { html_prototype: 'HTML 原型', source: '源码工程', axure: 'Axure 原型', 'pm-docs': '历史文档' };
  const ADOPTION_STAGES = { bound: '已纳管待理解', baseline_ingested: '画布基线已收编', reverse_drafted: '已完成现状反推', verified: '已验收' };
  function adoptionInstruction(adoption) {
    const extras = [];
    if (adoption.external_dep_warnings) extras.push(`先处理 ${adoption.external_dep_warnings} 处外链资源`);
    if (adoption.source_drifted) extras.push('先调 project_adopt_scan(action:"check_drift") 只增量刷新上游变动');
    return `请读取 PM Studio 的逆向与存量接入协议 references/reverse.md，基于 project_open(initialize:null).summary.adoption 继续：${extras.length ? extras.join('，') + '，再' : ''}产出产品现状地图、存量设计 Token 基线与缺口决策卡（三态分离、按 L2/L3 分级），不要重画不改的老页面。`;
  }
  function adoptionBar() {
    const adoption = data.adoption;
    if (!adoption || typeof adoption !== 'object') return null;
    const kind = ADOPTION_KINDS[adoption.detected_kind] || '待识别目录';
    const stage = ADOPTION_STAGES[adoption.stage] || '已纳管';
    const section = el('section', 'overview-section overview-adoption panel');
    section.append(
      el('div', 'overview-adoption-head',
        el('div', '', el('div', 'overview-brief-kicker', '纳管状态'), el('h2', '', `${kind} · ${stage}`)),
        chip(`已收编 ${adoption.ingested_boards || 0} 页`, adoption.ingested_boards ? 'green' : ''),
      ),
      small(`已识别 ${adoption.page_count || 0} 页${adoption.canvas_dir ? ' · 画布已收编' : ' · 尚未收编到画布'}`),
    );
    if (adoption.source_drifted) section.append(box('notice overview-adoption-drift', '上游源目录有新变动，建议同步给 AI 做增量刷新'));
    if (adoption.external_dep_warnings > 0) section.append(box('notice overview-adoption-external', `发现 ${adoption.external_dep_warnings} 处外链资源，建议离线化处理以防验收白屏`));
    section.append(box('overview-adoption-actions', btn('复制给 AI 的逆向建档指令', () => void copyCold(adoptionInstruction(adoption), '已复制逆向建档指令'), 'button secondary overview-adoption-copy')));
    const details = el('details', 'overview-adoption-details', el('summary', '', '查看纳管来源明细'));
    details.append(el('p', 'overview-adoption-source', '来源目录：' + (adoption.source_root || '—')));
    if (adoption.source_exists === false) details.append(small('源目录当前不可用，可能已移动或删除。'));
    for (const warning of (adoption.external_dep_items || []).slice(0, 20)) {
      details.append(small(`${warning.file}:${warning.line} · ${warning.url}`));
    }
    details.append(small('画布目录：' + (adoption.canvas_dir || '尚未收编')));
    section.append(details);
    return section;
  }
  function coldStartInstruction(kind) {
    if (kind === 'new') {
      const idea = coldPrompt.trim() || '一句话描述你想做的产品';
      return `请作为 PM Studio 的产品经理，从 0 到 1 启动新产品：${idea}。先按 PM Studio 工作流完成调研、PRD、原型与验收。`;
    }
    const subdir = coldSubdir.trim();
    return `请先读 PM Studio 的 references/reverse.md，按逆向与存量接入协议接手已有项目：用 project_adopt_scan(action:"bind") 只读纳管${subdir ? '（项目内相对子目录：' + subdir + '）' : '（外部源目录请传绝对路径 source_root）'}，按识别结果 ingest_html 无损收编或只建轻量现状底座，产出产品现状地图、存量设计 Token 基线与缺口决策卡（三态分离、L2/L3 分级），不要全量重写老 PRD 或重画不改的老页面。`;
  }

  async function copyCold(text, message) {
    try {
      await navigator.clipboard.writeText(text);
      notice = message || '已复制给外部宿主的开局指令';
    } catch {
      notice = '请选中下方指令文字后手动复制';
    }
    render();
  }

  function coldStartCard() {
    const card = el('section', 'overview-coldstart panel');
    card.append(
      el('div', 'overview-brief-kicker', '新项目从这里开始'),
      el('h2', '', '先定方向，或先读懂已有的项目'),
      small('还没有 PRD 和原型。选择一条路径，一键复制给外部宿主 Agent 开局。'),
    );
    const pathA = box('overview-coldstart-path overview-coldstart-new');
    const inputA = el('input', { className: 'overview-cold-input', placeholder: '一句话说说你想做的产品…', 'aria-label': '一句话描述你的新产品' });
    inputA.value = coldPrompt;
    const previewA = el('textarea', { className: 'overview-coldstart-instruction', readOnly: true, rows: 2, 'aria-label': '新产品开局指令' });
    previewA.value = coldStartInstruction('new');
    previewA.textContent = previewA.value;
    inputA.oninput = () => { coldPrompt = inputA.value; previewA.value = coldStartInstruction('new'); previewA.textContent = previewA.value; };
    pathA.append(
      el('h3', '', '路径 A · 从 0 到 1 启动新产品'),
      small('一句话输入需求，一键复制给外部宿主的开局指令。'),
      inputA,
      box('overview-cold-actions', btn('复制开局指令', () => void copyCold(previewA.value, '已复制新产品开局指令'), 'button primary overview-coldstart-copy-a')),
      previewA,
    );
    const pathB = box('overview-coldstart-path overview-coldstart-adopt');
    const inputB = el('input', { className: 'overview-cold-input', placeholder: '存量项目相对子目录（可留空）', 'aria-label': '存量项目相对子目录（可留空）' });
    inputB.value = coldSubdir;
    const previewB = el('textarea', { className: 'overview-coldstart-instruction', readOnly: true, rows: 2, 'aria-label': '存量项目接入指令' });
    previewB.value = coldStartInstruction('adopt');
    previewB.textContent = previewB.value;
    inputB.oninput = () => { coldSubdir = inputB.value; previewB.value = coldStartInstruction('adopt'); previewB.textContent = previewB.value; };
    pathB.append(
      el('h3', '', '路径 B · 接入已有项目（AI 画的 HTML / Demo 项目 / 真实工程 / 历史文档）'),
      small('一键复制 5 分钟轻量扫描并建立现状档案的指令；可填相对子目录，或直接选择源目录与目标目录。'),
      inputB,
      box('overview-cold-actions',
        btn('复制存量接入指令', () => void copyCold(previewB.value, '已复制存量项目接入指令'), 'button secondary overview-coldstart-copy-b'),
        btn('新建 / 纳管项目', () => options.openOnboarding?.(), 'button primary overview-coldstart-onboarding'),
      ),
      previewB,
    );
    card.append(box('overview-coldstart-grid', pathA, pathB));
    return card;
  }

  function render() {
    if (!element.isConnected && element.childNodes.length) return;
    element.replaceChildren();
    const adoption = adoptionBar();
    if (adoption) element.append(adoption);
    if (isColdStartOverview(data)) element.append(coldStartCard());
    element.append(briefing());
    redrawNotice();
    const decision = el('section', 'overview-section overview-decisions');
    decision.append(el('div', 'overview-section-head', el('h2', '', '待你拍板'), small('选择题决策卡：点一项就能拍板，或加入下轮补研清单')));
    if (pendingDecisions.length) decision.append(box('overview-decision-grid', pendingDecisions.map(decisionCard)));
    else decision.append(box('empty', '没有待你拍板的开放分歧'));
    if (l1Logs.length) decision.append(decisionLog());
    element.append(decision);
    element.append(signoffQueue());
    element.append(pageStrip());
  }

  render();
  api('review_cart_read', { key: data.key })
    .then((cart) => {
      diffs = (cart.items || []).filter((item) => item.kind === 'prd_diff' && item.diff).map((item) => item.diff);
      if (diffs.length) render();
    })
    .catch(() => {});
  return { element, dispose() { closeLightbox(); } };
}
