import { api } from './client.mjs';
import { el, box, btn, small, chip, date, label } from './elements.mjs';
import { decisionShortTitle, headingChineseTitle, screenshotEntriesFor, screenshotForBoard } from './prd_model.mjs';
import { openLightbox, closeLightbox } from './lightbox.mjs';
import { announceReviewCartChange } from './review_cart.mjs';
import {
  CHECK_TEXT,
  PROGRESS_TEXT,
  REJECT_TAGS,
  STATUS_TEXT,
  checkName,
  deliveryLabel,
  executorText,
  progressName,
  statusName,
  trustTier,
  verificationModel,
} from './verify_model.mjs';
import { signoffActions } from './verify_signoff.mjs';
import { acceptanceViews } from './verify_cards.mjs';
export { deliveryLabel };

export function verifyView(data, options = {}) {
  const element = box('verify-view');
  const state = {
    rules: [],
    allCases: [],
    allCaseResults: [],
    measure: null,
    notice: '',
    error: '',
    busy: false,
    loaded: false,
    rejecting: null,
    rejectDraft: '',
    rejectTags: new Set(),
  };

  const artifacts = data.artifacts || [];
  const designs = data.designs || [];

  const {
    aiReviewTargets, artifactDisplayName, documentForRule, load, machineStats, overallState,
    prdSnippet, prototypeTargetFor, reviewStats, ruleArtifact, ruleChineseTitle, scopeLabel,
    signoffItem,
  } = verificationModel({ state, artifacts, data, designs, draw });
  const { approveSignoff, humanReviewBox, rejectTarget, repair, saveRetro, signoffBanner } = signoffActions({
    state, aiReviewTargets, artifacts, data, designs, documentForRule, draw, machineStats, options,
    overallState, reviewStats, ruleArtifact, ruleChineseTitle, scopeLabel, signoffItem,
  });
  const { acceptanceCards, healthSummary, screenshotGallery } = acceptanceViews({
    state, approveSignoff, artifactDisplayName, artifacts, data, designs, draw, options, prdSnippet,
    rejectTarget,
  });

  function appendAiReviews(card) {
    const aiTargets = aiReviewTargets();
    if (aiTargets.length) {
      const list = box('verify-ai-review-list');
      for (const { artifact, report, scope } of aiTargets) {
        const ruleForArtifact = (artifact.rules || [])[0] || null;
        const docMatch = ruleForArtifact ? documentForRule(ruleForArtifact) : null;
        const doc = (data.docs || []).find((item) => item.path === artifact.path) || docMatch?.doc || null;
        const target = artifact.kind === 'prototype' || (artifact.pages && Object.keys(artifact.pages).length)
          ? prototypeTargetFor(artifact, ruleForArtifact)
          : null;
        const what = report.check === 'visual'
          ? '逐屏看实际截图：信息层级、信息密度、组件对齐与可读性是否符合已选设计方向'
          : report.check === 'business_review'
            ? '对照 PRD 与登记用例逐条读：业务决定、异常兜底与承诺是否完整、无歧义'
            : `人工复核 ${checkName(report.check)} 的 AI 自评依据与限制`;
        list.append(
          box(
            'verify-ai-review-item',
            el('strong', '', `${checkName(report.check)} · ${artifactDisplayName(artifact)}`),
            small(`${executorText(report)} · ${statusName(report.status)}${report.limitations?.length ? ' · ' + report.limitations.join('；') : ''}`),
            humanReviewBox(artifact, scope, {
              what: `${what}${report.limitations?.length ? '（限制：' + report.limitations.join('；') + '）' : ''}`,
              docPath: doc?.path || null,
              anchor: ruleForArtifact?.id || null,
              directory: target?.directory || null,
              board: target?.board || null,
              report,
            }),
          ),
        );
      }
      card.append(box('verify-ai-item-section', el('h3', '', '逐项人工复核（AI 自评）'), list));
    }
  }

  function overview() {
    const card = box('panel verify-overview');
    card.append(
      el('h2', '', '验收总览'),
      small('先看机器实测，再人工确认 AI 自评；AI 自评不是用户验收。'),
    );
    const reports = artifacts.flatMap((artifact) => (artifact.reports || []).map((report) => ({ ...report, artifactId: artifact.id })));
    const machine = reports.filter((report) => trustTier(report) === 'machine');
    const ai = reports.filter((report) => trustTier(report) === 'ai_self_review');
    const grouped = (list) => {
      const groups = new Map();
      for (const report of list) {
        if (!groups.has(report.check)) groups.set(report.check, []);
        groups.get(report.check).push(report);
      }
      return [...groups].map(([check, items]) =>
        box(
          'verify-report-row',
          el('strong', '', checkName(check)),
          small(items.length + ' 份报告'),
          trustTier(items[0]) === 'machine'
            ? chip(items.every((item) => item.status === 'passed') ? '机器实测 · 通过' : '机器实测 · 有未通过', items.every((item) => item.status === 'passed') ? 'green' : 'red')
            : chip('AI 自评 · 待你复核', 'amber'),
        ),
      );
    };
    card.append(
      box(
        'verify-tier verify-tier-machine',
        el('h3', '', '机器实测项（内容 / 交互 / 布局 / 无障碍）'),
        small('由 Studio 自带执行器实际测量；可复算的机器证据。'),
        machine.length ? grouped(machine) : small('暂无机器实测记录'),
      ),
      box(
        'verify-tier verify-tier-ai',
        el('h3', '', 'AI 自评项（待人工复核：业务审阅 / 视觉自评）'),
        small('AI 自己的审阅与自评，绝不当作最终通过；请人工复核确认。'),
        ai.length ? grouped(ai) : small('暂无 AI 自评记录'),
      ),
    );
    appendAiReviews(card);
    card.append(el('h3', '', '实拍截图画廊'), screenshotGallery());
    const inventory = box('verify-artifacts');
    for (const artifact of artifacts.filter((item) => item.kind)) {
      const block = box('verify-artifact');
      block.dataset.artifactId = artifact.id;
      block.append(
        el('strong', '', artifactDisplayName(artifact)),
        small([artifact.kind === 'prototype' ? '原型' : artifact.kind === 'document' ? '文档' : '交付物', progressName(artifact.progress?.state)].join(' · ')),
      );
      inventory.append(block);
    }
    card.append(inventory);
    if (state.measure) {
      card.append(
        small(
          `最新画板空间自检：${state.measure.outcome === 'success' ? '已执行' : '未通过'} · ${date(state.measure.time, true)} · 耗时 ${state.measure.duration ?? 0} 毫秒`,
        ),
      );
    }
    return card;
  }

  function caseCell(rule) {
    const cell = el('td', 'verify-evidence');
    const cases = state.allCases.filter((item) => (item.covers || []).some((value) => value === 'rule:' + rule.id || value === rule.id));
    if (!cases.length) cell.append(small('暂无验收集用例'));
    for (const item of cases) {
      const result = state.allCaseResults.find((entry) => entry.case_id === item.id && entry.check === item.check);
      const status = result
        ? trustTier(result) === 'machine'
          ? chip(result.passed ? '机器实测 · 通过' : '机器实测 · 未通过', result.passed ? 'green' : 'red')
          : chip('AI 自评 · 待你复核', 'amber')
        : chip('未验收', 'amber');
      cell.append(
        box(
          'verify-case',
          el('strong', '', item.procedure || item.id),
          small([checkName(item.check), item.step_count ? item.step_count + ' 步' : null].filter(Boolean).join(' · ')),
          status,
          result?.quotes?.length ? el('blockquote', 'verify-quote', result.quotes[0]) : null,
        ),
      );
    }
    if ((rule.source_refs || []).length) {
      const sources = box('verify-sources');
      sources.append(small('需求来源：'));
      for (const sourceId of rule.source_refs) {
        const record = (data.records || []).find((entry) => entry.record.id === sourceId)?.record;
        sources.append(btn(record?.title || sourceId, () => options.go('record', sourceId), 'link verify-source'));
      }
      cell.append(sources);
    }
    return cell;
  }

  function ruleCoverage(rule) {
    const ruleArtifacts = artifacts.filter(
      (item) =>
        (item.rules || []).some((r) => r.id === rule.id) ||
        (item.cases || []).some((entry) =>
          (entry.covers || []).some((value) => value === rule.id || value === 'rule:' + rule.id),
        ),
    );
    const artifact = ruleArtifacts.find((item) => item.kind === 'prototype') || ruleArtifacts[0] || null;
    const covered = ruleArtifacts.length > 0;
    const failed = ruleArtifacts
      .flatMap((item) => item.reports || [])
      .filter((report) => report.status === 'failed').length;
    return { artifact, covered, failed };
  }

  function ruleLinks(rule, match, artifact) {
    const docCell = match
      ? match.anchored
        ? btn('查看 PRD', () => options.go('doc', match.doc.path, '', rule.id), 'link')
        : btn('查看 PRD（待补锚点）', () => options.go('doc', match.doc.path, '', rule.id), 'link')
      : small('未找到 PRD 章节');
    if (match && !match.anchored) docCell.title = '旧格式 PRD 未标 [R01] 锚点，已按共享 rule_contract 回退关联';
    const fallback = designs.length ? { directory: designs[0].dir, board: designs[0].boards?.[0]?.id || '' } : null;
    const target = (artifact ? prototypeTargetFor(artifact, rule) : null) || fallback;
    const protoCell = target
      ? btn('查看原型', () => options.go('designs', target.directory, target.board), 'link')
      : small('无原型关联');
    if (target) protoCell.dataset.boardId = target.board;
    return { docCell, protoCell, target };
  }

  function matrix() {
    const matrix = el('table', 'verify-matrix');
    const thead = el('thead', '', el('tr', '', ['合规主题', '白话业务决定', '关联 PRD 规格片段', 'PRD 定位', '原型定位', '验了什么 & 依据', '状态与修复'].map((text) => el('th', '', text))));
    const tbody = el('tbody');
    if (!state.rules.length) {
      tbody.append(el('tr', '', el('td', { colSpan: 7, className: 'empty' }, '尚无已同步的业务规则，保存含规则条款的 PRD 后将自动同步。')));
    }
    for (const rule of state.rules) {
      const { artifact, covered, failed } = ruleCoverage(rule);
      const match = documentForRule(rule);
      const row = el('tr', 'verify-rule-row');
      row.dataset.rule = rule.id;
      const idButton = btn(ruleChineseTitle(rule), () => {
        if (match) options.go('doc', match.doc.path, '', rule.id);
      }, 'link verify-rule-link');
      const titleCell = box('verify-rule-title-cell', idButton);
      titleCell.title = '规则编号：[' + rule.id + ']';
      const snippet = box('verify-prd-snippet', el('span', 'verify-snippet-label', 'PRD 原句'), el('p', '', prdSnippet(rule)));
      const { docCell, protoCell, target } = ruleLinks(rule, match, artifact);
      const reportCell = artifact
        ? chip(progressName(artifact.progress?.state), artifact.progress?.state === 'verified' ? 'green' : artifact.progress?.state === 'pending' ? 'amber' : '')
        : small('未登记验收');
      const statusCell = covered && failed === 0 ? chip('已覆盖', 'green') : chip(failed ? '验收获缺' : '未覆盖', 'amber');
      const repairButton = btn('记入变更篮：需补验收', () => void repair(rule), 'link verify-repair');
      const relatedCases = state.allCases.filter((entry) =>
        (entry.covers || []).some((value) => value === rule.id || value === 'rule:' + rule.id),
      );
      const what = [rule.decision || rule.title || '', ...relatedCases.map((entry) => entry.procedure || '').filter(Boolean)].join('；');
      const human = humanReviewBox(artifact, 'rule:' + rule.id, {
        what,
        docPath: match?.doc?.path || null,
        anchor: rule.id,
        directory: target?.directory || null,
        board: target?.board || null,
        rule,
      });
      const statusWrap = box('verify-status-wrap', reportCell, failed ? small(`${failed} 项失败`) : null, statusCell, covered ? null : repairButton, human);
      row.append(
        el('td', '', titleCell),
        el('td', '', rule.decision || rule.title || ''),
        el('td', '', snippet),
        el('td', '', docCell),
        el('td', '', protoCell),
        caseCell(rule),
        el('td', '', statusWrap),
      );
      tbody.append(row);
    }
    matrix.append(thead, tbody);
    return el('div', 'verify-table-wrap', matrix);
  }

  function technical() {
    const details = el('details', 'fold verify-technical');
    details.append(el('summary', '', '技术证据（原始 JSON 路径与 SHA-256 摘要）'));
    for (const artifact of artifacts) {
      for (const report of artifact.reports || []) {
        details.append(
          el('p', '', `${artifact.id} · ${report.check} · ${report.executor} · ${report.status}`),
          small((report.evidence || []).join(' ; ')),
        );
        const digests = report.evidence_digests || {};
        for (const [path, digest] of Object.entries(digests)) details.append(small(`${path} · sha256 ${digest}`));
      }
      for (const entry of artifact.screenshots || []) {
        const [path, hash] = Array.isArray(entry) ? entry : [entry?.path, entry?.hash];
        if (hash) details.append(small(`${path} · sha256 ${hash}`));
      }
    }
    if (!details.children.length || details.children.length === 1) details.append(small('暂无原始证据'));
    return details;
  }

  function draw() {
    element.replaceChildren();
    element.append(
      box(
        'verify-toolbar',
        el('h2', '', '验收 · 交付成果与签收'),
        small('先看交付了什么、对照 PRD 对不对，再确认通过或提意见。人工签收独立存储，不覆盖机器实测。'),
      ),
    );
    if (state.notice) element.append(box('notice verify-notice', state.notice));
    if (state.error) element.append(el('div', { className: 'notice recovery', role: 'alert' }, state.error));
    if (!state.loaded) {
      element.append(box('empty', '正在读取验收矩阵…'));
      return;
    }
    element.append(healthSummary());
    element.append(signoffBanner());
    element.append(acceptanceCards());
    element.append(overview());
    element.append(matrix());
    const title = el('input', { type: 'text', placeholder: '一句话结论，如“登录锁定规则需明确异常恢复”', 'aria-label': '复盘标题' });
    const body = el('textarea', { rows: 3, placeholder: '这次踩了什么坑、下次设计怎么做', 'aria-label': '复盘内容' });
    const targetSelect = el('select', { 'aria-label': '复盘关联对象' });
    targetSelect.append(el('option', { value: '' }, '关联对象：暂不指定（通用候选）'));
    for (const artifact of artifacts) {
      if (artifact?.id) targetSelect.append(el('option', { value: artifact.id }, `关联产物：${artifactDisplayName(artifact)}`));
    }
    for (const rule of state.rules || []) {
      if (rule?.id) targetSelect.append(el('option', { value: rule.id }, `关联规则：${ruleChineseTitle(rule)}`));
    }
    const form = el(
      'form',
      'verify-retro-form stack',
      el('h3', '', '沉淀为可复用经验'),
      small('提交后保存为候选纠正（已保存 ≠ 已采用），并绑定到所选产物或规则；下次按稳定关联取回并复验。'),
      targetSelect,
      title,
      body,
      el('button', { className: 'button', type: 'submit' }, '沉淀为可复用经验'),
    );
    form.onsubmit = (event) => {
      event.preventDefault();
      saveRetro(title.value, body.value, targetSelect.value);
    };
    element.append(box('verify-retro', form));
    element.append(technical());
    const anchor = options.route?.anchor;
    if (anchor) {
      const target = element.querySelector(`[data-artifact-id="${CSS.escape(anchor)}"]`);
      if (target) target.scrollIntoView({ block: 'start' });
      element.dataset.anchor = anchor;
    }
  }

  draw();
  load();
  return { element, dispose() { closeLightbox(); } };
}
