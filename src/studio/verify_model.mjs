// v4.5 WP5：产品经理视角的人类可读「验收」三层视图。
// L1 一行健康摘要 + 内联 PRD 片段与实拍缩略图的验收卡片（Lightbox 放大、直接签收或提意见入篮）；
// L2 验收总览与业务规则白话覆盖矩阵；L3 折叠的机器审计与原始技术证据。
import { api } from './client.mjs';
import { el, box, btn, small, chip, date, label } from './elements.mjs';
import { decisionShortTitle, headingChineseTitle, screenshotEntriesFor, screenshotForBoard } from './prd_model.mjs';
import { openLightbox, closeLightbox } from './lightbox.mjs';
import { announceReviewCartChange } from './review_cart.mjs';

export const REJECT_TAGS = ['布局/间距不对', '文案/字段不符 PRD', '缺少交互状态', '视觉风格偏离', '功能缺失'];

export const CHECK_TEXT = {
  content: '内容',
  browser_interaction: '交互',
  layout: '布局',
  accessibility: '无障碍',
  business_content: '业务内容',
  business_review: '业务审阅',
  visual: '视觉自评',
  runtime_test: '运行测试',
};
export const checkName = (check) => CHECK_TEXT[check] || label(check);
export const trustTier = (report) => (report.trust_tier === 'machine' ? 'machine' : 'ai_self_review');
export const STATUS_TEXT = { passed: '通过', failed: '未通过', pending: '待复核', unavailable: '未能执行', skipped: '已跳过', running: '进行中' };
export const PROGRESS_TEXT = { verified: '验收通过', passed: '验收通过', failed: '验收未通过', pending: '待复核', unavailable: '未能执行', skipped: '已跳过', running: '验收进行中' };
// 报告状态与进度是机器枚举值：L1 只出现中文业务说法，原值留在折叠的技术证据里。
export const statusName = (value) => STATUS_TEXT[value] || (value ? '待复核' : '未登记');
export const progressName = (state) => PROGRESS_TEXT[state] || (state ? '待复核' : '未登记');
export const executorText = (report) => (trustTier(report) === 'machine' ? 'Studio 机器执行器实测' : 'AI 自评');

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

export function verificationModel({ state, artifacts, data, designs, draw }) {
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
      const meta = await api('studio-docs-meta', { key: data.key });
      for (const doc of data.docs || []) {
        const contract = meta.contracts?.[doc.path];
        if (!contract) continue;
        for (const rule of contract.rules || []) {
          map.set(rule.id, { ...(map.get(rule.id) || {}), ...rule, docPath: doc.path });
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


/**
 * 逐项复核统计的唯一口径（v5.2 DSH 03 补正）：AI 自评项的 check:<name> 与每条规则的
 * rule:<id> 都看同一条 human_signoff item；未答/过期算待复核，而非只看 overall。
 */
export function reviewStatsFor(artifacts = []) {
  let pending = 0;
  let approved = 0;
  let rejected = 0;
  let total = 0;
  for (const artifact of artifacts) {
    const scopes = [
      ...(artifact.reports || [])
        .filter((report) => trustTier(report) === 'ai_self_review')
        .map((report) => 'check:' + report.check),
      ...(artifact.rules || []).map((rule) => 'rule:' + rule.id),
    ];
    for (const scope of scopes) {
      total += 1;
      const signoff = (artifact.human_signoff?.items || []).find((item) => item.scope === scope) || null;
      if (!signoff || signoff.stale) pending += 1;
      else if (signoff.decision === 'approved') approved += 1;
      else if (signoff.decision === 'rejected') rejected += 1;
      else pending += 1;
    }
  }
  return { pending, approved, rejected, total };
}
