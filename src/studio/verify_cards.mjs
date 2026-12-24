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

export function acceptanceViews({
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

