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

export function signoffActions({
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
        expected_artifact_digest: artifact.artifact_digest,
        expected_verification_digest: artifact.verification_digest,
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
        expected_artifact_digest: artifact.artifact_digest,
        expected_verification_digest: artifact.verification_digest,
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
          expected_artifact_digest: artifact.artifact_digest,
          expected_verification_digest: artifact.verification_digest,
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

  async function saveRetro(title, body, target) {
    if (state.busy) return;
    if (!title.trim() || !body.trim()) {
      state.error = '请填写复盘标题和复盘内容';
      draw();
      return;
    }
    state.busy = true;
    try {
      await api('retro_record', { key: data.key, title: title.trim(), body: body.trim(), ...(target ? { target } : {}) });
      state.notice = '已保存为候选纠正（已保存 ≠ 已采用）；下次按关联取回，仍需复验';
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

