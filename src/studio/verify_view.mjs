// v4.5 WP5：产品经理视角的人类可读「验收」三层视图。
// L1 一行健康摘要 + 内联 PRD 片段与实拍缩略图的验收卡片（Lightbox 放大、直接签收或提意见入篮）；
// L2 验收总览与业务规则白话覆盖矩阵；L3 折叠的机器审计与原始技术证据。
import { api } from './client.mjs';
import { el, box, btn, small, chip, date, label } from './elements.mjs';
import { decisionShortTitle, headingChineseTitle, screenshotEntriesFor, screenshotForBoard } from './prd_view.mjs';
import { openLightbox, closeLightbox } from './lightbox.mjs';
import { announceReviewCartChange } from './review_cart.mjs';

const REJECT_TAGS = ['布局/间距不对', '文案/字段不符 PRD', '缺少交互状态', '视觉风格偏离', '功能缺失'];

const CHECK_TEXT = {
  content: '内容',
  browser_interaction: '交互',
  layout: '布局',
  accessibility: '无障碍',
  business_content: '业务内容',
  business_review: '业务审阅',
  visual: '视觉自评',
  runtime_test: '运行测试',
};
const checkName = (check) => CHECK_TEXT[check] || label(check);
const trustTier = (report) => (report.trust_tier === 'machine' ? 'machine' : 'ai_self_review');
const STATUS_TEXT = { passed: '通过', failed: '未通过', pending: '待复核', unavailable: '未能执行', skipped: '已跳过', running: '进行中' };
const PROGRESS_TEXT = { verified: '验收通过', passed: '验收通过', failed: '验收未通过', pending: '待复核', unavailable: '未能执行', skipped: '已跳过', running: '验收进行中' };
// 报告状态与进度是机器枚举值：L1 只出现中文业务说法，原值留在折叠的技术证据里。
const statusName = (value) => STATUS_TEXT[value] || (value ? '待复核' : '未登记');
const progressName = (state) => PROGRESS_TEXT[state] || (state ? '待复核' : '未登记');
const executorText = (report) => (trustTier(report) === 'machine' ? 'Studio 机器执行器实测' : 'AI 自评');

// 人工决定绑定登记摘要。M4 的进度还核对磁盘原稿、来源和验收证据。
export function deliveryLabel(artifacts, stats) {
  const anyStale = artifacts.some((artifact) => artifact.human_signoff?.stale === true);
  if (anyStale) return '已过期需重验';
  const overallRejected = artifacts.some(
    (artifact) =>
      artifact.human_signoff?.overall?.decision === 'rejected' &&
      !artifact.human_signoff.overall.stale,
  );
  if (stats.rejected > 0 || overallRejected) return '有打回待修改';
  const allApproved =
    artifacts.length > 0 &&
    artifacts.every(
      (artifact) =>
        artifact.human_signoff?.overall?.decision === 'approved' &&
        !artifact.human_signoff.overall.stale,
  );
  if (!allApproved) return '待人工签收';
  const staleArtifacts = artifacts.filter((item) => item.progress?.stale_inputs?.length);
  if (staleArtifacts.length) {
    const evidenceOnly = staleArtifacts.every((item) => {
      const evidencePaths = new Set(
        (item.reports || []).flatMap((report) => Object.keys(report.evidence_digests || {})),
      );
      return item.progress.stale_inputs.every((path) => evidencePaths.has(path));
    });
    return evidenceOnly ? '验收证据已变更 · 需复验' : '原稿或来源已变更 · 需重新登记';
  }
  if (!artifacts.every((item) => item.progress?.state === 'verified')) return '人工已签收 · 待复验';
  if (stats.pending > 0) return '人工已签收 · 待逐项复核';
  return '人工已验收 · 可交付';
}

function verificationModel({ state, artifacts, data, designs, draw }) {
  // 规则 → PRD 的精准匹配：先按 [rule.id] 锚点，旧格式无锚点时回退到共享 rule_contract 的文档产物。
  function documentForRule(rule) {
    const direct = (data.docs || []).find((doc) => (doc.body || '').includes('[' + rule.id + ']'));
    if (direct) return { doc: direct, anchored: true };
    const contracts = new Set();
    for (const artifact of artifacts) {
      if (artifact.rule_contract && ((artifact.rules || []).some((r) => r.id === rule.id) || artifact.id === rule.artifactId))
        contracts.add(artifact.rule_contract);
    }
    if (rule.rule_contract) contracts.add(rule.rule_contract);
    for (const artifact of artifacts) {
      if (artifact.kind !== 'document' || !artifact.rule_contract || !contracts.has(artifact.rule_contract)) continue;
      const doc = (data.docs || []).find((item) => item.path === artifact.path);
      if (doc) return { doc, anchored: false };
    }
    return null;
  }

  // 规则中文短标题：① PRD 中 [Rxx] 所在标题行的中文；② 没有可用中文时取业务决定首句（≤ 24 字）；③ 才回退编号。
  function ruleChineseTitle(rule) {
    for (const doc of data.docs || []) {
      for (const line of String(doc.body || '').split('\n')) {
        if (!line.includes('[' + rule.id + ']')) continue;
        const heading = /^#{1,6}\s+(.+)$/.exec(line.trim());
        const title = heading ? headingChineseTitle(heading[1], rule.id) : '';
        if (title) return title.length <= 24 ? title : title.slice(0, 24) + '…';
      }
    }
    return decisionShortTitle(rule.decision || rule.title) || rule.id;
  }

  function scopeLabel(artifact, scope) {
    if (scope === 'artifact') return artifact ? artifactDisplayName(artifact) : '整个交付物';
    if (scope.startsWith('rule:')) {
      const rule = state.rules.find((item) => item.id === scope.slice(5));
      return rule ? ruleChineseTitle(rule) : '业务规则';
    }
    if (scope.startsWith('check:')) return checkName(scope.slice(6));
    return '验收项';
  }

  function artifactDisplayName(artifact) {
    const doc = (data.docs || []).find((item) => item.path === artifact.path);
    if (doc?.title) return doc.title;
    const design = (data.designs || []).find((item) => String(artifact.path || '').startsWith(String(item.dir || '') + '/'));
    if (design?.title) return design.title;
    return artifact.kind === 'prototype' ? '交互原型' : artifact.kind === 'document' ? '需求文档' : '交付物';
  }

  function prdSnippet(rule) {
    const match = documentForRule(rule);
    if (!match) return '尚未关联 PRD 规格片段';
    const lines = String(match.doc.body || '').split('\n');
    const index = lines.findIndex((line) => line.includes('[' + rule.id + ']'));
    if (index < 0) return [rule.decision || '', rule.effect ? '结果：' + rule.effect : ''].filter(Boolean).join('。');
    const chunk = [lines[index]];
    for (let next = index + 1; next < lines.length; next++) {
      if (/^#{1,6}\s/.test(lines[next].trim())) break;
      if (lines[next].trim() && !/^\s*[-*]\s+\*\*(?:status|source_refs|actor|precondition|decision|effect|failure)\*\*/.test(lines[next])) chunk.push(lines[next]);
      if (chunk.join('\n').length > 420) break;
    }
    const text = chunk.join('\n').replace(/^#+\s*/, '').replace(/\[[^\]]+\]\s*/, '').trim();
    return text.slice(0, 500) || rule.decision || '';
  }

  function targetFromPageRef(artifact, pageRef) {
    const ref = String(pageRef || '').trim();
    if (!ref) return null;
    const mapped = artifact.pages?.[ref];
    const pathText = String(mapped || Object.values(artifact.pages || {}).find((value) => String(value).endsWith('/' + ref) || String(value) === ref) || ref);
    const slash = pathText.lastIndexOf('/');
    const directory = slash >= 0 ? pathText.slice(0, slash) : null;
    const base = pathText.split('/').pop();
    for (const design of designs) {
      const inDir = directory && design.dir === directory;
      for (const board of design.boards || []) {
        if (
          board.id === ref ||
          board.file === ref ||
          board.file === pathText ||
          board.file.split('/').pop() === base ||
          (inDir && (board.id === base || board.file.split('/').pop() === base))
        ) {
          return { directory: design.dir, board: board.id };
        }
      }
    }
    return null;
  }

  // v4.2 WP5：规则 → 具体画板。先取命中用例 page，再按 rule.id / decision 关键词匹配，最后回退首板。
  function matchingPage(artifact, rule) {
    const pageRefs = [];
    for (const item of state.allCases.filter((entry) => entry.artifactId === artifact.id && (entry.covers || []).some((value) => value === rule.id || value === 'rule:' + rule.id))) {
      for (const cover of item.covers || []) {
        if (String(cover).startsWith('page:')) pageRefs.push(String(cover).slice(5));
      }
      for (const step of item.steps || []) {
        if (step?.action === 'open' && step.page) pageRefs.push(step.page);
      }
    }
    for (const pageRef of pageRefs) {
      const target = targetFromPageRef(artifact, pageRef);
      if (target) return target;
    }
    return null;
  }

  function closestBoard(artifact, rule) {
    const probes = [rule.id, rule.decision, rule.title].filter(Boolean).map((value) => String(value).toLowerCase());
    let best = null;
    for (const pageId of Object.keys(artifact.pages || {})) {
      const target = targetFromPageRef(artifact, pageId);
      if (!target) continue;
      const board = designs.find((design) => design.dir === target.directory)?.boards?.find((item) => item.id === target.board);
      const haystack = [pageId, artifact.pages[pageId], board?.title || '', board?.file || ''].join(' ').toLowerCase();
      let score = 0;
      for (const probe of probes) {
        if (probe.length >= 2 && haystack.includes(probe)) score += probe.length * 2;
        for (const word of probe.split(/[\s，。；、,/]/).filter((part) => part.length >= 2)) {
          if (haystack.includes(word) || haystack.includes(word.slice(0, 2))) score += 1;
        }
      }
      if (!best || score > best.score) best = { target, score };
    }
    if (best && best.score > 0) return best.target;
    return null;
  }

  function prototypeTargetFor(artifact, rule = null) {
    if (!artifact) return null;
    if (rule) {
      const target = matchingPage(artifact, rule) || closestBoard(artifact, rule);
      if (target) return target;
    }
    for (const pageId of Object.keys(artifact.pages || {})) {
      const target = targetFromPageRef(artifact, pageId);
      if (target) return target;
    }
    for (const design of designs) {
      const board = design.boards?.[0];
      if (board) return { directory: design.dir, board: board.id || board.file || '' };
    }
    return null;
  }

  async function load() {
    state.loaded = false;
    try {
      const map = new Map();
      for (const artifact of artifacts) {
        for (const rule of artifact.rules || []) {
          if (!rule?.id) continue;
          map.set(rule.id, { ...(map.get(rule.id) || {}), ...rule, artifactId: artifact.id, rule_contract: artifact.rule_contract });
        }
      }
      for (const doc of data.docs || []) {
        try {
          const contract = await api('doc_read', { key: data.key, path: doc.path, mode: 'contract' });
          for (const rule of contract.rules || []) {
            map.set(rule.id, { ...(map.get(rule.id) || {}), ...rule, docPath: doc.path });
          }
        } catch {
          /* 非 Markdown 规则契约的文档忽略 */
        }
      }
      state.rules = [...map.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)));
      state.allCases = artifacts.flatMap((artifact) => (artifact.cases || []).map((item) => ({ ...item, artifactId: artifact.id })));
      state.allCaseResults = artifacts.flatMap((artifact) => (artifact.case_results || []).map((item) => ({ ...item, artifactId: artifact.id })));
      state.measure = (data.events || []).find((event) => event.tool === 'design_measure') || null;
    } catch (e) {
      state.error = e.message;
    }
    state.loaded = true;
    draw();
  }

  function ruleArtifact(rule) {
    const matching = artifacts.filter(
      (artifact) =>
        (artifact.rules || []).some((item) => item.id === rule.id) ||
        (artifact.cases || []).some((item) =>
          (item.covers || []).some((value) => value === rule.id || value === 'rule:' + rule.id),
        ),
    );
    return matching.find((artifact) => artifact.kind === 'prototype') || matching[0] || null;
  }

  function signoffItem(artifact, scope) {
    return (artifact?.human_signoff?.items || []).find((item) => item.scope === scope) || null;
  }

  function aiReviewTargets() {
    return artifacts.flatMap((artifact) =>
      (artifact.reports || [])
        .filter((report) => trustTier(report) === 'ai_self_review')
        .map((report) => ({ artifact, report, scope: 'check:' + report.check })),
    );
  }

  function reviewStats() {
    const targets = [
      ...aiReviewTargets().map((target) => ({ artifact: target.artifact, scope: target.scope })),
      ...state.rules.map((rule) => ({ artifact: ruleArtifact(rule), scope: 'rule:' + rule.id })),
    ];
    let pending = 0;
    let approved = 0;
    let rejected = 0;
    for (const target of targets) {
      const signoff = target.artifact ? signoffItem(target.artifact, target.scope) : null;
      if (!signoff || signoff.stale) pending++;
      else if (signoff.decision === 'approved') approved++;
      else if (signoff.decision === 'rejected') rejected++;
      else pending++;
    }
    return { pending, approved, rejected, total: targets.length };
  }

  function machineStats() {
    const reports = artifacts.flatMap((artifact) =>
      (artifact.reports || [])
        .filter((report) => trustTier(report) === 'machine')
        .map((report) => ({ artifact, report })),
    );
    return {
      total: reports.length,
      passed: reports.filter(({ report }) => report.status === 'passed').length,
      failed: reports.filter(({ report }) => report.status === 'failed').length,
      unavailable: reports.filter(({ report }) => report.status === 'unavailable').length,
    };
  }

  function overallState() {
    return deliveryLabel(artifacts, reviewStats());
  }
  return {
    aiReviewTargets, artifactDisplayName, documentForRule, load, machineStats, overallState,
    prdSnippet, prototypeTargetFor, reviewStats, ruleArtifact, ruleChineseTitle, scopeLabel,
    signoffItem,
  };
}

function signoffActions({
  state, aiReviewTargets, artifacts, data, designs, documentForRule, draw, machineStats, options,
  overallState, reviewStats, ruleArtifact, ruleChineseTitle, scopeLabel, signoffItem,
}) {
  function humanReviewBox(artifact, scope, context = {}) {
    const wrap = box('verify-human-review');
    wrap.dataset.scope = scope;
    if (artifact) wrap.dataset.artifactId = artifact.id;
    wrap.append(
      box(
        'verify-review-what',
        el('strong', '', '验什么'),
        el('span', '', context.what || '按登记的验收用例人工复核'),
      ),
    );
    const where = box('verify-review-where', el('strong', '', '看哪里'));
    if (context.docPath)
      where.append(
        btn('查看 PRD', () => options.go('doc', context.docPath, '', context.anchor || ''), 'link verify-review-doc-link'),
      );
    if (context.directory)
      where.append(
        btn(
          '查看对应画板',
          () => options.go('designs', context.directory, context.board || ''),
          'link verify-review-board-link',
        ),
      );
    if (where.children.length === 1) where.append(small('未定位到直达链接'));
    wrap.append(where);
    const judge = box('verify-review-judge', el('strong', '', '我来判'));
    if (!artifact) {
      judge.append(small('未找到对应产物登记，暂不能签收'));
      wrap.append(judge);
      return wrap;
    }
    const signoff = signoffItem(artifact, scope);
    if (signoff) {
      if (signoff.stale) {
        judge.append(chip('已过期 · 产物已改', ''));
        judge.append(small('产物已变更，旧签收已失效，请重新复核'));
      } else if (signoff.decision === 'approved') judge.append(chip('人工已通过', 'green'));
      else judge.append(chip('已打回 · 修改意见已入变更篮', 'red'));
      if (signoff.comment) judge.append(small(`意见：${signoff.comment}`));
      if (signoff.at) judge.append(small(`签收时间：${date(signoff.at, true)}`));
    } else judge.append(chip('待你复核', 'amber'));
    judge.append(
      btn('✓ 通过', () => approveSignoff(artifact, scope), 'button secondary verify-signoff-pass'),
      btn(
        '✗ 打回修改',
        () => {
          state.rejecting = { artifact, scope, context };
          state.rejectDraft = '';
          state.rejectTags = new Set();
          draw();
        },
        'link verify-signoff-reject',
      ),
    );
    wrap.append(judge);
    if (state.rejecting && state.rejecting.artifact.id === artifact.id && state.rejecting.scope === scope) {
      const area = el('textarea', {
        className: 'verify-reject-reason',
        rows: 2,
        placeholder: '必填：写明打回原因与修改意见…',
        'aria-label': '打回原因',
      });
      area.value = state.rejectDraft;
      area.oninput = () => (state.rejectDraft = area.value);
      const tagBox = box('verify-reject-tags');
      tagBox.append(small('快捷问题标签（可多选）'));
      for (const tag of REJECT_TAGS) {
        const input = el('input', { type: 'checkbox', value: tag });
        input.checked = state.rejectTags.has(tag);
        input.onchange = () => { if (input.checked) state.rejectTags.add(tag); else state.rejectTags.delete(tag); };
        tagBox.append(el('label', 'verify-reject-tag', input, el('span', '', tag)));
      }
      wrap.append(
        box(
          'verify-reject-form',
          tagBox,
          area,
          box(
            'verify-reject-actions',
            btn('确认打回并入篮', () => rejectTarget(artifact, scope, context, area.value, [...state.rejectTags]), 'button verify-reject-submit'),
            btn('取消', () => { state.rejecting = null; state.rejectDraft = ''; state.rejectTags = new Set(); draw(); }, 'link'),
          ),
        ),
      );
    }
    return wrap;
  }

  async function approveSignoff(artifact, scope) {
    if (state.busy) return;
    state.busy = true;
    try {
      await api('artifact_signoff', {
        key: data.key,
        artifact_id: artifact.id,
        scope,
        decision: 'approved',
        comment: '',
      });
      state.notice = `已登记人工通过：${scopeLabel(artifact, scope)}`;
      await options.onRefresh?.();
    } catch (e) {
      state.error = e.message;
      draw();
    } finally {
      state.busy = false;
    }
  }

  async function rejectTarget(artifact, scope, context, rawComment, tags = []) {
    if (state.busy) return;
    const comment = String(rawComment || '').trim();
    if (!comment) {
      state.error = '打回修改必须填写具体原因';
      draw();
      return;
    }
    state.busy = true;
    try {
      await api('artifact_signoff', {
        key: data.key,
        artifact_id: artifact.id,
        scope,
        decision: 'rejected',
        comment,
      });
      const what = context.rule ? ruleChineseTitle(context.rule) : checkName(context.report?.check || '检查');
      try {
        await api('review_cart_add', {
          key: data.key,
          kind: 'verify_reject',
          title: '验收修改意见：' + what,
          summary: comment,
          comment,
          tags,
          artifact_id: artifact.id,
          rule_id: context.rule?.id || '',
          doc_path: context.docPath || '',
          anchor: context.anchor || '',
          board: context.board || '',
          page: context.board || '',
        });
        announceReviewCartChange();
      } catch {
        /* 人工签收已成功；变更篮侧车失败不回滚签收。 */
      }
      state.rejecting = null;
      state.rejectDraft = '';
      state.rejectTags = new Set();
      state.notice = `已打回「${what}」，并自动加入右上角变更篮`;
      await options.onRefresh?.();
    } catch (e) {
      state.error = e.message;
      draw();
    } finally {
      state.busy = false;
    }
  }

  async function approveOverall() {
    if (state.busy || !artifacts.length) return;
    const machine = machineStats();
    const stats = reviewStats();
    if (
      (machine.failed > 0 || stats.rejected > 0) &&
      !window.confirm('存在未处理的机器失败或已打回项，确定仍要确认整包人工签收吗？')
    )
      return;
    state.busy = true;
    try {
      for (const artifact of artifacts) {
        await api('artifact_signoff', {
          key: data.key,
          artifact_id: artifact.id,
          scope: 'artifact',
          decision: 'approved',
          comment: '人工总签收：确认整包验收通过',
        });
      }
      state.notice = '已记录人工签收，交付状态请查看验收进度';
      await options.onRefresh?.();
    } catch (e) {
      state.error = e.message;
      draw();
    } finally {
      state.busy = false;
    }
  }

  function appendReviewResults(lines) {
    lines.push('', '## 人工复核结论');
    const humanRows = [
      ...aiReviewTargets().map((target) => ({
        artifact: target.artifact,
        scope: target.scope,
        signoff: signoffItem(target.artifact, target.scope),
      })),
      ...state.rules.map((rule) => ({
        artifact: ruleArtifact(rule),
        scope: 'rule:' + rule.id,
        signoff: ruleArtifact(rule) ? signoffItem(ruleArtifact(rule), 'rule:' + rule.id) : null,
      })),
    ];
    if (!humanRows.length) lines.push('- 暂无待人工复核项');
    for (const row of humanRows) {
      const text = !row.signoff || row.signoff.stale
        ? '待复核'
        : row.signoff.decision === 'approved'
          ? '人工已通过'
          : '已打回';
      lines.push(`- ${row.artifact?.id || '—'} · ${row.scope}：${text}${row.signoff?.comment ? '；' + row.signoff.comment : ''}`);
    }
    lines.push('', '## 打回意见');
    const rejected = artifacts.flatMap((artifact) =>
      (artifact.human_signoff?.items || [])
        .filter((item) => item.decision === 'rejected' && !item.stale)
        .map((item) => ({ artifact, item })),
    );
    if (!rejected.length) lines.push('- 无');
    for (const { artifact, item } of rejected) {
      lines.push(`- ${artifact.id} · ${item.scope}：${item.comment || ''}（派单 ${item.request_id || '—'}）`);
    }
  }

  function signoffMarkdown() {
    const lines = [
      '# 交付验收单',
      '',
      `- 项目：${data.name || data.key || ''}`,
      `- 生成时间：${date(Date.now(), true)}`,
      `- 总签收状态：${overallState()}`,
      '',
      '## 机器实测结果',
    ];
    const machine = artifacts.flatMap((artifact) =>
      (artifact.reports || [])
        .filter((report) => trustTier(report) === 'machine')
        .map((report) => ({ artifact, report })),
    );
    if (!machine.length) lines.push('- 暂无机器实测记录');
    for (const { artifact, report } of machine) {
      const status = report.status === 'passed' ? '通过' : report.status === 'failed' ? '失败' : report.status;
      lines.push(`- ${artifact.id} · ${checkName(report.check)}：${status}（${report.executor}）`);
    }
    appendReviewResults(lines);
    lines.push('', '## 实拍截图清单');
    let shotCount = 0;
    for (const artifact of artifacts) {
      for (const entry of artifact.screenshots || []) {
        const [path, hash] = Array.isArray(entry) ? entry : [entry?.path, entry?.hash];
        if (!hash) continue;
        shotCount++;
        lines.push(`- ${path}（sha256 ${hash}）`);
      }
    }
    if (!shotCount) lines.push('- 暂无');
    lines.push('', '## 文档／原型路径');
    for (const doc of data.docs || []) lines.push(`- 文档：${doc.path}`);
    for (const design of designs) lines.push(`- 原型：${design.dir}`);
    for (const artifact of artifacts) lines.push(`- 产物：${artifact.id} · ${artifact.path}`);
    return lines.join('\n');
  }

  async function exportSignoff() {
    const text = signoffMarkdown();
    if (options.copy) await options.copy(text, '已复制交付验收单');
    else {
      try {
        await navigator.clipboard.writeText(text);
        state.notice = '已复制交付验收单';
      } catch {
        state.notice = '当前环境不能访问剪贴板，请允许复制后重试';
      }
      draw();
    }
  }

  function signoffBanner() {
    const machine = machineStats();
    const stats = reviewStats();
    const labelText = overallState();
    const tone = labelText === '人工已验收 · 可交付' ? 'green' : labelText === '有打回待修改' ? 'red' : labelText === '已过期需重验' ? '' : 'amber';
    const banner = box('verify-signoff-banner panel');
    banner.append(
      box(
        'verify-signoff-head',
        el('h2', '', '交付验收进度条与人工总签收'),
        chip(labelText, tone),
      ),
    );
    const step = (number, title, text, note, cls) =>
      box(
        'verify-signoff-step ' + cls,
        el('span', 'verify-step-no', String(number)),
        el('div', 'verify-step-copy', el('strong', '', title), el('p', '', text), small(note)),
      );
    banner.append(
      box(
        'verify-signoff-steps',
        step(1, '机器实测', `通过 ${machine.passed} 项 · 失败 ${machine.failed} 项`, 'Studio 机器执行器产出，不可由人手改', 'verify-step-machine'),
        step(2, '人工复核', `待复核 ${stats.pending} 项 · 已通过 ${stats.approved} 项 · 已打回 ${stats.rejected} 项`, '统计全部 AI 自评报告与业务规则', 'verify-step-human'),
        step(3, '交付签收', labelText, '人工签收独立存储，不覆盖 M4 机器验证状态', 'verify-step-overall'),
      ),
    );
    const overall = artifacts.map((artifact) => artifact.human_signoff?.overall).find(Boolean);
    if (overall) {
      banner.append(
        box(
          'verify-overall-history',
          small(
            `上次总签收：${overall.decision === 'approved' ? '人工已通过' : '已打回'}${overall.stale ? '（已过期）' : ''}${overall.comment ? ' · ' + overall.comment : ''}${overall.at ? ' · ' + date(overall.at, true) : ''}`,
          ),
        ),
      );
    }
    banner.append(
      box(
        'verify-signoff-actions',
        btn('确认整包人工签收', approveOverall, 'button verify-approve-overall'),
        btn('导出交付验收单（复制 Markdown）', exportSignoff, 'button secondary verify-export-signoff'),
      ),
    );
    return banner;
  }

  async function repair(rule) {
    if (state.busy) return;
    state.busy = true;
    try {
      await api('review_cart_add', {
        key: data.key,
        kind: 'verify_reject',
        title: '验收修改意见：' + ruleChineseTitle(rule),
        summary: `请修复验收缺口：${rule.decision || rule.title || ''} 尚未被原型覆盖或验收失败。`,
        rule_id: rule.id,
        doc_path: documentForRule(rule)?.doc?.path || '',
        anchor: rule.id,
      });
      announceReviewCartChange();
      state.notice = `已加入变更篮：「${ruleChineseTitle(rule)}」验收缺口`;
      draw();
    } catch (e) {
      state.error = e.message;
      draw();
    } finally {
      state.busy = false;
    }
  }

  async function saveRetro(title, body) {
    if (state.busy) return;
    if (!title.trim() || !body.trim()) {
      state.error = '请填写复盘标题和复盘内容';
      draw();
      return;
    }
    state.busy = true;
    try {
      await api('retro_record', { key: data.key, title: title.trim(), body: body.trim() });
      state.notice = '已沉淀为可复用经验，可在知识库与 context_search 检索';
      draw();
    } catch (e) {
      state.error = e.message;
      draw();
    } finally {
      state.busy = false;
    }
  }
  return { approveSignoff, humanReviewBox, rejectTarget, repair, saveRetro, signoffBanner };
}

function acceptanceViews({
  state, approveSignoff, artifactDisplayName, artifacts, data, designs, draw, options, prdSnippet,
  rejectTarget,
}) {
  function designForArtifact(artifact) {
    const pages = Object.values(artifact?.pages || {}).filter((value) => typeof value === 'string');
    const prefix = String(artifact?.path || '').replace(/\/[^/]*$/, '');
    return (
      designs.find((design) =>
        pages.some((value) => value.replace(/^\.\//, '') === design.dir || value.replace(/^\.\//, '').startsWith(design.dir + '/')) ||
        (design.dir && prefix === design.dir),
      ) || null
    );
  }

  // 缩略图统一走 .evidence/ 通道：先按画板认领（标题用画板中文名），其余实拍只按序号标注。
  function artifactImages(artifact) {
    const images = [];
    const seen = new Set();
    const design = designForArtifact(artifact);
    for (const board of design?.boards || []) {
      if (board.state) continue;
      const shot = screenshotForBoard(design, board, data);
      if (!shot || seen.has(shot.hash)) continue;
      seen.add(shot.hash);
      images.push({
        src: '/shot/' + data.key + '/' + shot.hash,
        caption: board.title || '页面截图',
        alt: board.title || '页面截图',
        board,
        directory: design.dir,
        artifact,
      });
    }
    for (const entry of screenshotEntriesFor(artifact)) {
      if (seen.has(entry.hash)) continue;
      seen.add(entry.hash);
      images.push({ src: '/shot/' + data.key + '/' + entry.hash, caption: `实拍截图 ${images.length + 1}`, alt: '实拍截图', artifact });
    }
    return images;
  }

  function showArtifactLightbox(artifact, index = 0) {
    const images = artifactImages(artifact);
    if (!images.length) return;
    openLightbox({
      images,
      index,
      title: artifactDisplayName(artifact) + ' · 原型截图审阅',
      onApprove: async () => { closeLightbox(); await approveSignoff(artifact, 'artifact'); },
      onReject: (image) => {
        closeLightbox();
        const board = image.board || null;
        state.rejecting = {
          artifact,
          scope: 'artifact',
          context: {
            what: board ? `检查页面「${board.title || board.file}」：对照 PRD 是否一致` : '对照 PRD 检查整个交付物',
            board: board?.id || '',
            directory: image.directory || designForArtifact(artifact)?.dir || '',
          },
        };
        state.rejectDraft = '';
        state.rejectTags = new Set();
        draw();
      },
      onEdit: (image) => {
        closeLightbox();
        const design = designs.find((item) => item.dir === (image.directory || designForArtifact(artifact)?.dir));
        if (design) options.go('designs', design.dir, image.board?.id || design.boards?.[0]?.id || '');
      },
    });
  }

  function screenshotGallery() {
    const gallery = box('verify-gallery');
    let count = 0;
    for (const artifact of artifacts) {
      artifactImages(artifact).forEach((image, index) => {
        count++;
        const button = el('button', { type: 'button', className: 'verify-shot', 'aria-label': '放大查看：' + image.caption, title: image.caption });
        button.append(el('img', { src: image.src, alt: image.alt }), small(image.caption));
        button.onclick = () => showArtifactLightbox(artifact, index);
        gallery.append(button);
      });
    }
    if (!count) gallery.append(small('暂无实拍截图'));
    return gallery;
  }

  // 健康摘要只统计机器执行器的实测报告：全部通过才给 ✓，缺项或未通过如实标出。
  function healthSummary() {
    const reports = artifacts.flatMap((artifact) => artifact.reports || []);
    const machine = reports.filter((report) => trustTier(report) === 'machine');
    const bar = box('verify-health-summary');
    const lines = [
      ['layout', '布局无溢出 ✓', '布局未通过'],
      ['accessibility', '无障碍检查 ✓', '无障碍未通过'],
      ['browser_interaction', '交互链路', '交互链路未通过'],
      ['visual', '视觉反作弊 ✓', '视觉审计未通过'],
    ];
    let shown = 0;
    for (const [check, okText, badText] of lines) {
      const items = machine.filter((report) => report.check === check);
      if (!items.length) continue;
      shown++;
      const passed = items.filter((report) => report.status === 'passed').length;
      bar.append(
        passed === items.length
          ? chip(check === 'browser_interaction' ? `${okText} ${passed}/${items.length} ✓` : okText, 'green')
          : chip(`${badText} ${passed}/${items.length}`, 'red'),
      );
    }
    if (!shown) bar.append(chip('暂无机器实测 · 待复核', 'amber'));
    if (reports.some((report) => report.check === 'visual' && trustTier(report) !== 'machine'))
      bar.append(chip('视觉 AI 自评 · 待你复核', 'amber'));
    const detail = el('details', 'verify-health-detail');
    detail.append(el('summary', '', '查看机器审计与用例详情'));
    for (const report of reports)
      detail.append(
        small(`${checkName(report.check)} · ${executorText(report)} · ${statusName(report.status)}`),
        el('span', 'verify-tech-tag', `${report.check} · ${report.executor || '—'} · ${report.status || '—'}`),
      );
    bar.append(detail);
    return bar;
  }

  function rejectFormNode(artifact, scope, context) {
    const area = el('textarea', {
      className: 'verify-reject-reason',
      rows: 2,
      placeholder: '必填：写明打回原因与修改意见…',
      'aria-label': '打回原因',
    });
    area.value = state.rejectDraft;
    area.oninput = () => (state.rejectDraft = area.value);
    const tagBox = box('verify-reject-tags');
    tagBox.append(small('快捷问题标签（可多选）'));
    for (const tag of REJECT_TAGS) {
      const input = el('input', { type: 'checkbox', value: tag });
      input.checked = state.rejectTags.has(tag);
      input.onchange = () => { if (input.checked) state.rejectTags.add(tag); else state.rejectTags.delete(tag); };
      tagBox.append(el('label', 'verify-reject-tag', input, el('span', '', tag)));
    }
    return box(
      'verify-reject-form',
      tagBox,
      area,
      box(
        'verify-reject-actions',
        btn('确认打回并入篮', () => rejectTarget(artifact, scope, context, area.value, [...state.rejectTags]), 'button verify-reject-submit'),
        btn('取消', () => { state.rejecting = null; state.rejectDraft = ''; state.rejectTags = new Set(); draw(); }, 'link'),
      ),
    );
  }

  // 页面 → PRD 章节：按章节里的画板标注（<!-- pm:board=xxx.html -->）回溯到所属标题及正文。
  function pagePrdSnippet(board) {
    const file = String(board?.file || '').split('/').pop();
    if (!file) return null;
    for (const doc of data.docs || []) {
      const lines = String(doc.body || '').split('\n');
      const at = lines.findIndex((line) => line.includes('pm:board=') && line.includes(file));
      if (at < 0) continue;
      let start = at;
      for (let index = at; index >= 0; index--) {
        if (/^#{1,6}\s/.test(lines[index])) {
          start = index;
          break;
        }
      }
      const level = (/^(#{1,6})/.exec(lines[start]) || ['', ''])[1].length;
      let end = lines.length;
      for (let index = start + 1; index < lines.length; index++) {
        const heading = /^(#{1,6})\s/.exec(lines[index]);
        if (heading && heading[1].length <= level) {
          end = index;
          break;
        }
      }
      const text = lines
        .slice(start, end)
        .filter((line) => !/^\s*<!--/.test(line))
        .join('\n')
        .replace(/^#+\s*/, '')
        .replace(/\[[^\]]+\]\s*/, '')
        .trim();
      return { text: text.slice(0, 500) || 'PRD 章节暂无正文', path: doc.path };
    }
    return null;
  }

  function acceptanceActions(artifact, context, approveClass, rejectClass) {
    return box(
      'verify-card-actions',
      btn('确认通过（签收）', () => void approveSignoff(artifact, 'artifact'), 'button ' + approveClass),
      btn('有问题，提意见', () => {
        state.rejecting = { artifact, scope: 'artifact', context };
        state.rejectDraft = '';
        state.rejectTags = new Set();
        draw();
      }, 'button secondary ' + rejectClass),
    );
  }

  function inlineSnippet(labelText, text) {
    return box('verify-inline-prd', el('span', 'verify-snippet-label', labelText), el('p', '', text));
  }

  function acceptanceCards() {
    const wrap = box('verify-acceptance-cards');
    wrap.append(el('div', 'verify-section-head', el('h2', '', '交付了什么，对照 PRD 对不对'), small('每张卡片内联 PRD 片段与真实实拍；点图放大审阅，或直接签收、提意见。')));
    for (const artifact of artifacts.filter((item) => item.kind)) {
      const title = artifactDisplayName(artifact);
      const design = designForArtifact(artifact);
      const boards = (design?.boards || []).filter((board) => !board.state);
      if (artifact.kind === 'prototype' && boards.length) {
        const images = artifactImages(artifact);
        const block = el('section', 'verify-prototype-block');
        block.dataset.artifactId = artifact.id;
        block.append(
          el('div', 'verify-prototype-head', el('h3', '', title), small(`${boards.length} 个页面 · 签收与打回按整个原型登记`)),
          acceptanceActions(artifact, { what: '对照 PRD 检查整个原型' }, 'verify-card-approve', 'verify-card-reject'),
        );
        if (state.rejecting && state.rejecting.artifact.id === artifact.id && state.rejecting.scope === 'artifact')
          block.append(rejectFormNode(artifact, 'artifact', state.rejecting.context));
        const grid = box('verify-page-grid');
        for (const board of boards) {
          const image = images.find((item) => item.board && (item.board.id === board.id || item.board.file === board.file));
          const pageName = board.title || '未命名页面';
          const card = el('article', 'verify-page-card');
          card.dataset.artifactId = artifact.id;
          card.dataset.boardId = board.id || board.file;
          const shotBox = box('verify-page-shot');
          if (image) {
            const button = el('button', { type: 'button', className: 'verify-page-shot-button', 'aria-label': '放大审阅：' + pageName });
            button.append(el('img', { src: image.src, alt: pageName, loading: 'lazy' }));
            button.onclick = () => showArtifactLightbox(artifact, images.indexOf(image));
            shotBox.append(button);
          } else shotBox.append(small('暂无实拍截图'));
          const snippet = pagePrdSnippet(board);
          card.append(
            shotBox,
            el('h4', '', pageName),
            board.group ? small(board.group) : null,
            inlineSnippet('关联 PRD 规格片段', snippet ? snippet.text : 'PRD 里还没有标注这个页面；在对应章节写明画板后，这里会自动带上规格原文。'),
            acceptanceActions(
              artifact,
              { what: `检查页面「${pageName}」：对照 PRD 是否一致`, board: board.id || board.file, directory: design.dir, docPath: snippet?.path || null },
              'verify-page-approve',
              'verify-page-reject',
            ),
          );
          grid.append(card);
        }
        block.append(grid);
        wrap.append(block);
        continue;
      }
      const rule = (artifact.rules || [])[0] || state.rules[0] || null;
      const card = el('article', 'verify-acceptance-card');
      card.dataset.artifactId = artifact.id;
      const images = artifactImages(artifact);
      const gallery = box('verify-card-shots');
      if (images.length) {
        images.slice(0, 4).forEach((image, index) => {
          const button = el('button', { type: 'button', className: 'verify-card-shot', 'aria-label': '放大查看：' + image.caption });
          button.append(el('img', { src: image.src, alt: image.alt, loading: 'lazy' }));
          button.onclick = () => showArtifactLightbox(artifact, index);
          gallery.append(button);
        });
      } else gallery.append(small('文档类交付物，详见下方规则与原句。'));
      card.append(
        el('h3', '', title),
        inlineSnippet('关联 PRD 规格片段', rule ? prdSnippet(rule) : '尚未关联业务规则'),
        gallery,
        acceptanceActions(artifact, { what: '对照 PRD 检查整个交付物' }, 'verify-card-approve', 'verify-card-reject'),
      );
      if (state.rejecting && state.rejecting.artifact.id === artifact.id && state.rejecting.scope === 'artifact')
        card.append(rejectFormNode(artifact, 'artifact', state.rejecting.context));
      wrap.append(card);
    }
    return wrap;
  }
  return { acceptanceCards, healthSummary, screenshotGallery };
}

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
      const titleCell = box('verify-rule-title-cell', idButton, el('span', 'verify-tech-tag', `[${rule.id}]`));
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
    const form = el(
      'form',
      'verify-retro-form stack',
      el('h3', '', '沉淀为可复用经验'),
      small('提交后写入项目知识库（context_search 可检索），供下一轮向内调研直接命中。'),
      title,
      body,
      el('button', { className: 'button', type: 'submit' }, '沉淀为可复用经验'),
    );
    form.onsubmit = (event) => {
      event.preventDefault();
      saveRetro(title.value, body.value);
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
