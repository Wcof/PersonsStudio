// v4.5 WP3：调研与设计决策卡。B 面只展示调研对象 → 核心结论 → 本次做法；
// 原始抓取日志、URL 与校验证据默认折叠进论文脚注式 L3 抽屉。
import { api } from './client.mjs';
import { el, box, btn, small, chip, label, markdown } from './elements.mjs';
import { openLightbox, closeLightbox } from './lightbox.mjs';
import { confidenceOf, parseDecisionOptions, normalizeDecisionEntry, partitionDecisionEntries, levelBadge, shouldEnqueueCartOnAnswer, impactScopeText, answerDisplayText, answerCartItemId } from './decision_cards.mjs';
export { confidenceOf, parseDecisionOptions } from './decision_cards.mjs';

const UI_DOMAIN_PATTERN = /design\s*system|ant\s*design|carbon|组件规范|样式|配色|\btoken\b|\bui\b|布局/i;

/** 旧记录没有 domain 时，按关键词启发式归类为 business / ui（只影响 B 面分组，不改写 A 面记录）。 */
export function domainOf(record) {
  if (record?.domain === 'ui' || record?.domain === 'business') return record.domain;
  const text = [record?.title, record?.body, record?.rationale].filter(Boolean).join('\n');
  return UI_DOMAIN_PATTERN.test(text) ? 'ui' : 'business';
}

function textOf(value) {
  return String(value || '').replace(/\r\n/g, '\n');
}

function cleanTitle(record) {
  let title = textOf(record.title || record.id).replace(/^#+\s*/, '').trim();
  title = title.replace(/^(?:外部实证|外部资料|外部输入|模型推断[^：:]*|调研)[：:]\s*/, '');
  return title.replace(/^[：:]\s*/, '').trim() || textOf(record.id);
}

// L1 清洗只作用于默认卡片；原始正文完整保留在脚注抽屉里。
const URL_CHARS = '[^\\s（）()《》「」『』【】“”‘’，。；、！？：]';
const MACHINE_LEAD = new RegExp(
  '^\\s*经\\s*web_fetch\\s*(?:实际|成功)?\\s*(?:打开|访问|抓取|获取|读取|请求)?\\s*(?:https?:\\/\\/' + URL_CHARS + '+\\s*)?(?:[（(]\\s*HTTP\\s*\\d{3}\\s*[)）]\\s*)*[。.,，]?\\s*',
  'i',
);
const URL_ANY = new RegExp('https?:\\/\\/' + URL_CHARS + '+', 'gi');
const META_SENTENCE =
  /^(?:以上|上述|所有|本段|该结论)(?:均|都|内容|推断|结论|说法|为)?[^。；]{0,24}?(?:模型推断|AI\s*推断|待(?:人|您|用户)确认|不写成已确认|不改变既有)/;
const GENERIC_LEAD = /^(?:外部|模型推断|调研|结论|资料|输入)/;

/** 老数据智能清洗：去掉抓取前缀、裸 URL、HTTP 状态、机器记录 ID 与自述性尾句。 */
export function sanitizeForHumans(value) {
  let text = textOf(value).replace(/\r/g, '').trim();
  text = text.replace(MACHINE_LEAD, '');
  text = text.replace(URL_ANY, '');
  text = text
    .replace(/[（(]\s*(?:HTTP\s*\d{3}|web_fetch[^)）]*)\s*[)）]/gi, '')
    .replace(/\bHTTP\s*[\d.]*\s*\d{3}\b/gi, '')
    .replace(/\bweb_fetch\b/gi, '')
    .replace(/(?:^|[\s。.；;，,])详见\s*[`'“"]?[A-Za-z0-9][\w.\-/]*[。.]?/g, '')
    .replace(/不改变既有\s*R\d{1,3}\s*[–\-—~～至到]\s*R\d{1,3}\s*(?:业务)?规则[。.]?/g, '')
    .replace(/\bR\d{1,3}(?:\s*[–\-—~～至到]\s*R\d{1,3})?\b/g, '')
    .replace(/\bproposed\b/gi, '待拍板')
    .replace(/\baccepted\b/gi, '已采纳')
    .replace(/\bcomparisons\s*引用的/gi, '对比引用的')
    .replace(/[（(]\s*[)）]/g, '')
    .replace(/^\s*原文要点[：:]\s*/, '')
    .replace(/[，,]?\s*见\s*(?=[；;。，,])/g, '')
    .replace(/[^\S\n]{2,}/g, ' ')
    .replace(/^[，,、；;\s]+|[，,、；;\s]+$/g, '');
  return text.trim();
}

function headOf(value, max = 140) {
  const flat = value.replace(/\s+/g, ' ').replace(/^[，,、；;\s]+/, '').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const stop = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('；'), cut.lastIndexOf('，'));
  return (stop >= max * 0.5 ? cut.slice(0, stop) : cut).trim() + '…';
}

function splitSentences(text) {
  return textOf(text)
    .replace(/\*\*/g, '')
    .split(/[；;。]\s*|\n+/)
    .map((item) => item.replace(/^(?:模型推断|推断|结论)[^：:]{0,24}[：:]\s*/, '').trim())
    .filter((item) => item.length >= 4 && !META_SENTENCE.test(item));
}

const NUMBERED = /(?=(?:推断|结论|要点|建议)\s*[一二三四五六七八九十]\s*[：:])/;
const POINTER_LEAD = /^(?:来源|出处|原记录|参见|详见|原始记录)\s*[:：]?\s*\S/;
const PATH_LIKE = /[/\\]|\.(?:md|json|ya?ml|ts|js|toml|txt)\b|@[0-9a-f]{7,}/i;
const isPointer = (item) => POINTER_LEAD.test(item) && PATH_LIKE.test(item);
const stripMeta = (item) =>
  item
    .split(/(?<=[。；])/)
    .filter((sentence) => !META_SENTENCE.test(sentence.trim()))
    .join('')
    .replace(/[，,、；;\s]+$/, '');

/** 多段落取各段首句；项目符号取各条；带「推断一 / 推断二」标记的整条保留；单段自由文本按句切分。 */
function conclusionUnits(text) {
  const entries = [];
  const push = (item, bullet = false) => entries.push({ item: headOf(stripMeta(item)), bullet });
  for (const paragraph of text.split(/\n\s*\n/).map((item) => item.trim()).filter(Boolean)) {
    const numbered = paragraph.split(NUMBERED).filter(Boolean);
    if (numbered.length >= 2) {
      for (const item of numbered) push(item);
      continue;
    }
    const bulletStart = paragraph.search(/(?:^|\n)\s*[-*+]\s+/);
    if (bulletStart >= 0) {
      const lead = paragraph.slice(0, bulletStart).replace(/\s*\n\s*/g, ' ').trim();
      if (lead) push(lead);
      for (const match of paragraph.matchAll(/(?:^|\n)\s*[-*+]\s+(.+)/g)) push(match[1], true);
      continue;
    }
    const flat = paragraph.replace(/\s*\n\s*/g, ' ');
    if (/\n\s*\n/.test(text.trim())) push(flat);
    else for (const item of splitSentences(flat)) push(item);
  }
  // 「…如下：」这类引导句只是列表的帽子，不单独占一条结论。
  const firstBullet = entries.findIndex((entry) => entry.bullet);
  if (firstBullet > 0 && /[：:]$/.test(entries[firstBullet - 1].item)) entries.splice(firstBullet - 1, 1);
  return entries.map((entry) => entry.item).filter((item) => item && !isPointer(item));
}

/** 调研对象：标题里冒号或括号前的主体；前缀只是「外部实证」这类归类词时取其后的对象名。 */
function subjectFromTitle(record) {
  const title = cleanTitle(record);
  const [lead, ...rest] = title.split(/[：:]/);
  let subject = (!GENERIC_LEAD.test(lead) || !rest.length ? lead : rest.join('：')).trim();
  subject = subject.split(/[（(]/)[0].trim();
  return subject || title;
}

const APPROACH_MARKS = ['适配本产品：', '适配本产品', '落地到本产品：', '本次做法：', '用于本产品：'];
function approachOf(text) {
  let index = -1;
  let mark = '';
  for (const candidate of APPROACH_MARKS) {
    const found = text.indexOf(candidate);
    if (found >= 0 && (index < 0 || found < index)) {
      index = found;
      mark = candidate;
    }
  }
  if (index < 0) return { conclusions: text, approach: '' };
  return {
    conclusions: text.slice(0, index).trim(),
    approach: text.slice(index + mark.length).replace(/\s*\n\s*/g, ' ').trim(),
  };
}

function headingSection(body, words) {
  const lines = textOf(body).split('\n');
  let start = -1;
  let level = 0;
  for (let index = 0; index < lines.length; index++) {
    const match = /^\s*(#{1,6})\s+(.+?)\s*$/.exec(lines[index]);
    if (!match) continue;
    if (start >= 0 && match[1].length <= level) return lines.slice(start + 1, index).join('\n').trim();
    if (start < 0 && words.some((word) => match[2].includes(word))) {
      start = index;
      level = match[1].length;
    }
  }
  return start >= 0 ? lines.slice(start + 1).join('\n').trim() : '';
}

function bulletLines(text) {
  return textOf(text)
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)、])\s*/, '').trim())
    .filter(Boolean);
}

/** 兼容两种来源：WP6 推荐的小标题结构，以及 v4.2 旧 web_fetch 流水记录。 */
export function parseResearchRecord(record) {
  const body = textOf(record.body);
  const structuredSubject = headingSection(body, ['调研对象']);
  const structuredConclusions = headingSection(body, ['核心结论', '关键结论']);
  const structuredApproach = headingSection(body, ['本次做法', '复用/创新', '复用 / 创新']);
  const structuredOriginal = headingSection(body, ['原始依据']);
  if (structuredSubject || structuredConclusions || structuredApproach || structuredOriginal) {
    return {
      title: cleanTitle(record),
      subject: structuredSubject || cleanTitle(record),
      conclusions: structuredConclusions
        ? bulletLines(structuredConclusions).length
          ? bulletLines(structuredConclusions)
          : splitSentences(structuredConclusions)
        : [],
      approach: structuredApproach || record.rationale || '',
      rationale: record.rationale || '',
      original: structuredOriginal || body,
      structured: true,
    };
  }
  const cleaned = sanitizeForHumans(body);
  const { conclusions: conclusionsPart, approach: ownApproach } = approachOf(cleaned);
  const conclusions = conclusionUnits(conclusionsPart).slice(0, 4);
  return {
    title: cleanTitle(record),
    subject: subjectFromTitle(record),
    conclusions,
    approach: headOf(ownApproach || sanitizeForHumans(record.rationale) || '', 200),
    rationale: record.rationale || '',
    original: body,
    structured: false,
  };
}

function confidenceBadge(group, record) {
  if (record.kind === 'decision') {
    if (record.status === 'proposed') return chip('待拍板决策', 'amber');
    if (record.status === 'superseded') return chip('已被取代的决策', '');
    return chip('已拍板决策', 'green');
  }
  if (group === 'confirmed') return chip('已确认事实', 'green');
  if (group === 'external') return chip('参考外部规范', 'blue');
  if (group === 'inference') {
    if (record.status === 'proposed') return chip('AI 推断 · 待拍板', 'amber');
    return record.status === 'accepted' ? chip('AI 推断 · 已采纳', 'green') : chip('AI 推断 · 未采纳', '');
  }
  return chip('待复核', '');
}

const ACCESS_LABEL = { obtained: '已获取原文', unavailable: '未能获取原文' };
const accessLabel = (value) => ACCESS_LABEL[String(value || '').toLowerCase()] || String(value || '未记录');

export function discoveryView(data, options = {}) {
  const element = box('discovery-view');
  let notice = '';
  let error = '';
  let busy = false;
  let filter = 'all';
  let alternativeFor = null;
  let alternativeText = '';
  const openedFootnotes = new Set();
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

  function assetUrl(record, asset) {
    const filename = String(asset).split('/').pop();
    return '/source-asset/' + data.key + '/' + encodeURIComponent(record.id) + '/' + encodeURIComponent(filename);
  }

  function assetImages(record) {
    return (record.assets || []).map((asset, index) => ({
      src: assetUrl(record, asset),
      caption: cleanTitle(record) + ' · 参考图 ' + (index + 1),
      alt: cleanTitle(record) + ' 参考图 ' + (index + 1),
      asset,
    }));
  }

  function linkedPrototypeImages(record) {
    const needle = JSON.stringify(record.id);
    const images = [];
    for (const artifact of data.artifacts || []) {
      let related = false;
      try { related = JSON.stringify(artifact).includes(needle); } catch {}
      if (!related) continue;
      for (const entry of artifact.screenshots || []) {
        const hash = Array.isArray(entry) ? entry[1] : entry?.hash;
        if (!hash || images.some((item) => item.hash === hash)) continue;
        images.push({
          src: '/shot/' + data.key + '/' + hash,
          hash,
          caption: cleanTitle(record) + ' · 关联原型实拍（落地示意）',
          alt: cleanTitle(record) + ' 关联原型实拍',
        });
        if (images.length >= 3) return images;
      }
    }
    return images;
  }

  function showReferenceImages(record, images, index) {
    if (!images.length) return;
    openLightbox({
      images,
      index,
      title: '调研参考图 · ' + cleanTitle(record),
    });
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
      reader.onerror = () => reject(Error('读取图片失败'));
      reader.readAsDataURL(file);
    });
  }

  async function uploadFiles(record, files) {
    const list = [...files].filter(Boolean);
    if (!list.length || busy) return;
    busy = true;
    error = '';
    try {
      for (const file of list) {
        if (!/\.(?:png|jpe?g|webp)$/i.test(file.name || '')) {
          throw Error('参考图仅支持 PNG/JPG/WebP，禁止 SVG');
        }
        if (file.size > 4 * 1024 * 1024) throw Error('单张参考图不得超过 4 MiB');
        const data64 = await fileToBase64(file);
        await api('source_asset_upload', {
          key: data.key,
          record_id: record.id,
          filename: file.name,
          data: data64,
        });
      }
      notice = '已上传参考图，并记入调研记录';
      await options.onRefresh?.();
    } catch (e) {
      error = e.message;
      draw();
    } finally {
      busy = false;
    }
  }

  async function removeAsset(record, asset) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      await api('source_asset_remove', { key: data.key, record_id: record.id, asset });
      notice = '已移除参考图，并同步调研记录';
      await options.onRefresh?.();
    } catch (e) {
      error = e.message;
      draw();
    } finally {
      busy = false;
    }
  }

  function referenceGallery(record) {
    const section = box('discovery-references');
    const images = assetImages(record);
    const fallback = images.length ? [] : linkedPrototypeImages(record);
    if (images.length) {
      section.append(el('span', 'discovery-kicker', '参考图'));
      const gallery = box('discovery-assets');
      images.forEach((image, index) => {
        const tile = box('discovery-asset');
        const open = btn('', () => showReferenceImages(record, images, index), 'discovery-asset-open', null, '放大参考图 ' + (index + 1));
        open.append(el('img', { src: image.src, alt: image.alt, loading: 'lazy' }));
        const remove = btn('移除', () => void removeAsset(record, image.asset), 'discovery-asset-remove', null, '移除参考图 ' + (index + 1));
        tile.append(open, remove);
        gallery.append(tile);
      });
      section.append(gallery);
    } else if (fallback.length) {
      section.append(el('span', 'discovery-kicker', '关联原型实拍 · 落地示意'));
      const gallery = box('discovery-fallback-assets');
      fallback.forEach((image, index) => {
        const open = btn('', () => showReferenceImages(record, fallback, index), 'discovery-fallback-open', null, '放大关联原型实拍 ' + (index + 1));
        open.append(el('img', { src: image.src, alt: image.alt, loading: 'lazy' }));
        gallery.append(open);
      });
      section.append(gallery);
    }
    const upload = box('discovery-upload');
    const input = el('input', { type: 'file', className: 'discovery-upload-input', accept: 'image/png,image/jpeg,image/webp' });
    input.multiple = true;
    input.setAttribute('aria-label', '上传参考图');
    input.onchange = () => {
      const files = [...input.files];
      input.value = '';
      void uploadFiles(record, files);
    };
    const trigger = btn('+ 粘贴 / 上传参考图', () => input.click(), 'discovery-upload-trigger', 'plus', '上传参考图');
    const paste = el(
      'div',
      { className: 'discovery-upload-paste', tabindex: '0', 'aria-label': '选中后按 Ctrl 或 Command V 粘贴截图' },
      '或选中此处后 Ctrl/⌘+V 粘贴截图',
    );
    paste.onpaste = (event) => {
      const files = [...(event.clipboardData?.files || [])];
      if (!files.length) {
        for (const item of event.clipboardData?.items || []) {
          if (item.kind !== 'file') continue;
          const file = item.getAsFile?.();
          if (file) files.push(file);
        }
      }
      if (files.length) {
        event.preventDefault();
        void uploadFiles(record, files);
      }
    };
    upload.append(input, trigger, paste);
    section.append(upload);
    return section;
  }

  async function reload(message) {
    notice = message || notice;
    await options.onRefresh?.();
  }

  function announce() {
    window.dispatchEvent(new Event('pm-review-cart-changed'));
  }

  async function decide(record, decision, rationale) {
    if (busy) return;
    busy = true;
    try {
      await api('record_decide', {
        key: data.key,
        id: record.id,
        decision,
        rationale: rationale || (decision === 'accept' ? '用户在工作台确认采纳该模型推断为事实' : '用户在工作台标记驳回 / 替代该模型推断'),
      });
      notice = decision === 'accept' ? '已确认采纳为事实' : '已记录改用方案';
      await reload(notice);
    } catch (e) {
      error = e.message;
      draw();
    } finally {
      busy = false;
    }
  }

  async function addResearchChoice(record, summary) {
    if (busy) return;
    busy = true;
    try {
      await api('review_cart_add', {
        key: data.key,
        kind: 'decision_choice',
        action: 'research',
        title: '待补研：' + cleanTitle(record),
        summary: summary || record.revisit_when || record.title,
        record_id: record.id,
        source_ref: record.id,
      });
      announce();
      notice = '已加入「待补研问题」：下次同步给 AI 时联网补研';
      draw();
      await options.onRefresh?.();
    } catch (e) {
      error = e.message;
      draw();
    } finally {
      busy = false;
    }
  }

  function chooseOption(record, option) {
    if (option.recommended) {
      decide(record, 'accept', `采纳推荐方案 ${option.value}：${option.description}`);
      return;
    }
    const rationale = `改用方案 ${option.value}：${option.description}`;
    return decide(record, 'supersede', rationale).then(async () => {
      try {
        await api('review_cart_add', {
          key: data.key,
          kind: 'decision_choice',
          title: `已拍板：${cleanTitle(record)}`,
          summary: rationale,
          decision: 'supersede',
          rationale,
          record_id: record.id,
          source_ref: record.id,
          choice: option.value,
        });
        announce();
      } catch {}
    });
  }

  function answerEnqueuePayload(record, entry, chosenId, note, answeredAt, itemId) {
    return {
      key: data.key, id: itemId, kind: 'decision_choice', title: '已拍板：' + entry.question,
      summary: note || entry.rationale || entry.question, record_id: record.id, source_ref: record.id,
      choice: chosenId, proceeded_with: entry.proceededWith, impact_scope: entry.impactScope,
      meta: { answer_version: answeredAt, operation_id: itemId },
    };
  }

  async function answerStructured(record, chosenId, note) {
    if (busy) return;
    busy = true;
    try {
      const entry = normalizeDecisionEntry({ record });
      const decided = await api('record_decide', { key: data.key, id: record.id, decision: 'answer', answer: chosenId, rationale: note });
      const enqueue = shouldEnqueueCartOnAnswer(entry, chosenId);
      if (enqueue) {
        const answeredAt = decided?.decision_card?.answered_at ?? null;
        const itemId = answerCartItemId(record.id, chosenId, answeredAt);
        setPending({ recordId: record.id, question: entry.question, chosenId, note: note || '',
          answeredAt, itemId, proceededWith: entry.proceededWith || '', impactScope: entry.impactScope || {},
          rationale: entry.rationale || '' });
        try {
          await api('review_cart_add', answerEnqueuePayload(record, entry, chosenId, note, answeredAt, itemId));
          clearPending(record.id);
          announce();
        } catch (e) {
          notice = '已记录你的选择，加入变更篮失败';
          error = '';
          draw();
          busy = false;
          return;
        }
      }
      notice = enqueue ? '已记下你的选择，并自动加入变更篮' : '已记下你的选择';
      await reload(notice);
    } catch (e) {
      error = e.message;
      draw();
    } finally {
      busy = false;
    }
  }

  async function retryPendingEnqueue(recordId = Object.keys(pendingEnqueues)[0]) {
    const pending = pendingEnqueues[recordId];
    if (busy || !pending) return;
    busy = true;
    try {
      let latest;
      try { latest = await api('refresh', { key: data.key }); } catch (e) {
        error = '刷新失败，已保留你的选择，请稍后重试';
        draw();
        busy = false;
        return;
      }
      const wrapper = (latest?.records || []).find((item) => (item.record?.id || item.id) === pending.recordId);
      const current = wrapper?.record?.decision_card || wrapper?.decision_card;
      if (!current || current.answered_at !== pending.answeredAt || current.answer !== pending.chosenId) {
        clearPending(recordId);
        notice = Object.keys(pendingEnqueues).length ? '已记录你的选择，加入变更篮失败' : '旧答案已被新选择替代，未加入变更篮';
        draw();
        busy = false;
        return;
      }
      const record = wrapper?.record || wrapper;
      const entry = normalizeDecisionEntry({ record });
      await api('review_cart_add', answerEnqueuePayload(record, entry, pending.chosenId, pending.note, pending.answeredAt, pending.itemId));
      clearPending(recordId);
      announce();
      notice = Object.keys(pendingEnqueues).length ? '已记录你的选择，加入变更篮失败' : '已记下你的选择，并自动加入变更篮';
      await reload(notice);
    } catch (e) { error = e.message; draw(); }
    busy = false;
  }

  function structuredDecisionArea(record) {
    const entry = normalizeDecisionEntry({ record });
    const wrap = box('discovery-decision-options');
    const badge = levelBadge(entry);
    wrap.append(el('h4', '', '这一项，等你拍板'), chip(badge.text, badge.tone));
    if (entry.rationale) wrap.append(small(entry.rationale));
    if (entry.level === 'L2' && entry.proceededWith) {
      const chosen = entry.options.find((option) => option.id === entry.proceededWith);
      wrap.append(small('已按「' + (chosen?.label || entry.proceededWith) + '」先行推进'));
    }
    for (const option of entry.options) {
      const button = btn('', () => answerStructured(record, option.id), 'decision-option' + (option.recommended ? ' recommended' : ''));
      button.append(el('strong', '', option.label), el('span', '', option.summary), option.recommended ? chip('AI 推荐', 'amber') : null);
      wrap.append(button);
    }
    wrap.append(btn('改用其他方案', () => { alternativeFor = record.id; alternativeText = ''; draw(); }, 'condition-option alternative-option'));
    if (alternativeFor === record.id) {
      const area = el('textarea', { className: 'discovery-alternative', rows: 2, placeholder: '写下你的方案与理由', 'aria-label': '改用其他方案的理由' });
      area.value = alternativeText;
      area.oninput = () => (alternativeText = area.value);
      wrap.append(box('discovery-alternative-form', area, btn('确认我的方案', async () => {
        if (!alternativeText.trim()) { error = '请写明你的替代方案与理由'; draw(); return; }
        await answerStructured(record, 'custom', alternativeText.trim());
      }, 'button primary'), btn('取消', () => { alternativeFor = null; draw(); }, 'link')));
    }
    return wrap;
  }

  function decisionArea(record) {
    if (record.decision_card && typeof record.decision_card === 'object') return structuredDecisionArea(record);
    const wrap = box('discovery-decision-options');
    wrap.append(el('h4', '', '这一项，等你拍板'));
    const preset = parseDecisionOptions(record);
    if (preset.length) {
      for (const option of preset) {
        const button = btn('', () => chooseOption(record, option), 'decision-option' + (option.recommended ? ' recommended' : ''));
        button.append(
          el('strong', '', option.title),
          el('span', '', option.description),
          option.recommended ? chip('AI 推荐', 'amber') : null,
        );
        wrap.append(button);
      }
    } else {
      wrap.append(
        btn('采纳当前推荐方案', () => decide(record, 'accept'), 'condition-option accepted-option'),
        btn('改用其他方案', () => { alternativeFor = record.id; alternativeText = ''; draw(); }, 'condition-option alternative-option'),
        btn('暂不拍板，加入下轮补研清单', () => addResearchChoice(record, record.revisit_when || record.rationale || record.title), 'condition-option research-option'),
      );
    }
    if (alternativeFor === record.id) {
      const area = el('textarea', { className: 'discovery-alternative', rows: 2, placeholder: '写下你的方案与理由，会直接标记为改用新方案', 'aria-label': '改用其他方案的理由' });
      area.value = alternativeText;
      area.oninput = () => (alternativeText = area.value);
      wrap.append(box('discovery-alternative-form', area, btn('确认我的方案', async () => {
        if (!alternativeText.trim()) { error = '请写明你的替代方案与理由'; draw(); return; }
        const rationale = alternativeText.trim();
        await decide(record, 'supersede', rationale);
        try {
          await api('review_cart_add', { key: data.key, kind: 'decision_choice', title: `已拍板：${cleanTitle(record)}`, summary: rationale, decision: 'supersede', rationale, record_id: record.id, source_ref: record.id });
          announce();
        } catch {}
      }, 'button primary'), btn('取消', () => { alternativeFor = null; draw(); }, 'link')));
    }
    return wrap;
  }

  function appendDecisionArea(card, record, group) {
    const structured = record.decision_card && typeof record.decision_card === 'object' ? record.decision_card : null;
    if (structured) {
      if (structured.status === 'open') card.append(decisionArea(record));
      else if (structured.status === 'answered') {
        const answered = normalizeDecisionEntry({ record });
        card.append(box('discovery-decided', '你已拍板：' + answerDisplayText(answered), answered.answerNote ? small(answered.answerNote) : null));
      }
      return;
    }
    if (group === 'inference' && record.status === 'proposed') card.append(decisionArea(record));
  }

  function recordCard(entry) {
    const record = entry.record;
    const group = confidenceOf(record);
    const domain = domainOf(record);
    const parsed = parseResearchRecord(record);
    const card = el('article', 'discovery-card research-card ' + 'discovery-' + group);
    card.dataset.recordId = record.id;
    card.dataset.confidence = group;
    card.dataset.domain = domain;
    card.classList.add('discovery-domain-' + domain);
    const domainBadge = chip(domain === 'ui' ? 'UI 样式' : '业务', (domain === 'ui' ? 'blue' : 'green') + ' discovery-domain');
    const decisionView = record.decision_card ? normalizeDecisionEntry({ record }) : null;
    const headBadge = decisionView ? levelBadge(decisionView) : null;
    const head = box(
      'discovery-card-head',
      domainBadge,
      el('h3', 'discovery-title', parsed.title),
      headBadge ? chip(headBadge.text, headBadge.tone) : confidenceBadge(group, record),
    );
    if (!decisionView && record.kind !== 'decision') {
      if (group === 'inference' && record.status === 'proposed') head.append(chip('待你拍板', 'amber'));
      else if (record.status === 'superseded') head.append(chip('已被取代', ''));
    }
    card.append(head);

    const subject = box('discovery-subject-block');
    const subjectBody = markdown(parsed.subject || '未填写调研对象');
    subjectBody.classList.add('discovery-subject');
    subject.append(el('span', 'discovery-kicker', '调研对象'), subjectBody);
    card.append(subject);

    const conclusions = box('discovery-conclusions');
    conclusions.append(el('span', 'discovery-kicker', '核心结论'));
    const list = el('ul');
    for (const item of parsed.conclusions.slice(0, 4)) {
      const li = el('li');
      const itemMd = markdown(item);
      itemMd.classList.add('discovery-conclusion-md');
      li.append(itemMd);
      list.append(li);
    }
    if (!list.children.length) list.append(el('li', '', '暂无提炼结论，可展开原始依据阅读全文。'));
    conclusions.append(list);
    card.append(conclusions);

    const approach = box('discovery-approach');
    approach.append(el('span', 'discovery-kicker', '本次做法（复用 / 创新与理由）'));
    const approachBody = markdown(parsed.approach || '暂无取舍说明');
    approachBody.classList.add('discovery-approach-md');
    approach.append(approachBody);
    if (record.rationale && record.rationale !== parsed.approach) {
      approach.append(small('判断依据：' + String(record.rationale).replaceAll('**', '')));
    }
    card.append(approach);
    if (domain === 'ui') card.append(referenceGallery(record));

    appendDecisionArea(card, record, group);

    const source = record.source || {};
    const footnote = el('details', 'discovery-footnote');
    if (openedFootnotes.has(record.id)) footnote.open = true;
    footnote.append(el('summary', '', '查看原始依据（来源链接与抓取校验）'));
    const raw = box('discovery-raw');
    if (source.locator) {
      if (/^https?:\/\//i.test(source.locator)) raw.append(el('p', 'discovery-source-link', el('span', '', '来源：'), el('a', { href: source.locator, target: '_blank', rel: 'noopener noreferrer' }, source.locator)));
      else raw.append(el('p', 'discovery-source-link', '来源：' + source.locator));
    }
    raw.append(el('p', 'discovery-capture', `采集时间：${source.captured_at || '未记录'} · ${accessLabel(source.access_status)}`));
    raw.append(el('pre', 'discovery-original', parsed.original));
    footnote.append(raw);
    footnote.ontoggle = () => { if (footnote.open) openedFootnotes.add(record.id); else openedFootnotes.delete(record.id); };
    card.append(footnote);
    card.append(box('discovery-card-foot', btn('查看完整记录', () => options.go('record', record.id), 'link discovery-record-link')));
    return card;
  }

  function draw() {
    element.replaceChildren();
    const records = data.records || [];
    const pendingIds = new Set(partitionDecisionEntries(records).open.map((entry) => entry.record.id));
    const isPending = (record) => pendingIds.has(record.id);
    const pending = pendingIds.size;
    const business = records.filter(({ record }) => domainOf(record) === 'business').length;
    const ui = records.filter(({ record }) => domainOf(record) === 'ui').length;
    const top = box('discovery-toolbar');
    top.append(el('h2', '', '调研与设计决策'));
    top.append(small('先看调研对象与核心结论，再看本项目的复用 / 创新取舍；原始依据收进脚注，不打扰阅读。'));
    const filters = box('discovery-filters');
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', '调研筛选');
    for (const [value, text] of [
      ['all', '全部'],
      ['business', `业务调研 (${business})`],
      ['ui', `UI 与样式 (${ui})`],
      ['pending', `待拍板 (${pending})`],
    ]) {
      const button = el('button', { type: 'button', className: 'discovery-filter' + (filter === value ? ' active' : ''), 'aria-pressed': filter === value }, text);
      button.onclick = () => { filter = value; draw(); };
      filters.append(button);
    }
    top.append(filters);
    if (notice) {
      const noticeBox = box('notice', notice);
      for (const [recordId, pending] of Object.entries(pendingEnqueues)) {
        const button = btn('重试加入变更篮：' + String(pending.question || recordId).slice(0, 24), () => retryPendingEnqueue(recordId), 'link discovery-retry-cart');
        button.dataset.recordId = recordId;
        noticeBox.append(button);
      }
      top.append(noticeBox);
    }
    if (error) top.append(el('div', { class: 'notice recovery', role: 'alert' }, error));
    element.append(top);
    let visible = records.map((entry) => entry);
    if (filter === 'pending') visible = visible.filter(({ record }) => isPending(record));
    if (filter === 'business') visible = visible.filter(({ record }) => domainOf(record) === 'business');
    if (filter === 'ui') visible = visible.filter(({ record }) => domainOf(record) === 'ui');
    visible.sort((a, b) => {
      const score = (entry) => (confidenceOf(entry.record) === 'inference' && entry.record.status === 'proposed' ? 0 : confidenceOf(entry.record) === 'external' ? 1 : 2);
      return score(a) - score(b) || String(a.record.title || '').localeCompare(String(b.record.title || ''), 'zh-CN');
    });
    element.append(visible.length ? box('discovery-cards', visible.map(recordCard)) : box('empty', '没有符合这个筛选的调研结论'));
  }

  draw();
  return { element, dispose() { closeLightbox(); } };
}
