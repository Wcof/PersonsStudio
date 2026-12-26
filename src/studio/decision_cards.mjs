// v5.1 WP1：决策分级协议 B 面公共视图模型（纯浏览器模块，0 node:* 导入）。
// 只做 record → 展示模型与 3A 变更篮判定，不直接读写文件。

/** 记录置信度（原 discovery_view 导出，迁入后仍由 discovery_view re-export）。 */
export function confidenceOf(record) {
  const kind = record.source?.kind;
  if (kind === 'external_observation') return 'external';
  if (kind === 'model_inference') return 'inference';
  if (
    ['user_statement', 'project_document', 'implementation_evidence'].includes(kind) ||
    record.kind === 'decision' ||
    record.status === 'accepted'
  ) {
    return 'confirmed';
  }
  return 'other';
}

/** 解析旧格式正文里的 `方案 A（推荐）：...` 选项；无预设选项时返回空数组。 */
export function parseDecisionOptions(record) {
  const body = String(record.body || '').replace(/\r\n/g, '\n').replaceAll('**', '');
  const lines = body.split('\n');
  const options = [];
  for (const raw of lines) {
    const line = raw.replace(/^[\s>*#-]+/, '').trim();
    const match = /^(?:方案\s*)?([A-D])(?:\s*[（(]([^）)]*)[）)])?\s*[：:、.\）)]\s*(.+)$/.exec(line);
    if (match && match[3].trim().length > 1) {
      options.push({
        value: match[1],
        title: `方案 ${match[1]}`,
        description: match[3].trim(),
        recommended: Boolean(match[2]?.includes('推荐')),
      });
    }
  }
  if (options.some((option) => option.recommended)) return options;
  let recommended = '';
  const rec = /推荐(?:方案|选项)?[^\n]{0,16}?方案\s*([A-D])/.exec(body);
  if (rec) recommended = rec[1];
  else {
    const line = lines.find((item) => item.includes('推荐') && /方案\s*[A-D]/.test(item));
    recommended = line?.match(/方案\s*([A-D])/)?.[1] || '';
  }
  for (const option of options) option.recommended = option.value === recommended;
  return options;
}

const asText = (value) => (typeof value === 'string' ? value : '');
const asList = (value) => (Array.isArray(value) ? value.map(String) : []);
function firstText(...values) {
  return values.find((value) => typeof value === 'string' && value.length > 0) || '';
}

function normalizeStructuredOption(option, recommended) {
  const id = asText(option.id);
  return {
    id,
    label: firstText(option.label, id),
    summary: asText(option.summary),
    recommended: id === recommended && Boolean(recommended),
  };
}

function normalizeStructuredDecision(record, card) {
  const recommended = asText(card.recommended);
  const proceededWith = asText(card.proceeded_with);
  const answer = asText(card.answer);
  const status = firstText(card.status, card.level === 'L1' ? 'logged' : 'open');
  const options = Array.isArray(card.options) ? card.options : [];
  return {
    record,
    structured: true,
    level: ['L1', 'L2', 'L3'].includes(card.level) ? card.level : 'L2',
    status,
    blocking: card.blocking === true,
    question: firstText(card.question, record.title, record.id),
    rationale: asText(card.rationale),
    options: options.map((option) => normalizeStructuredOption(option, recommended)),
    recommended,
    proceededWith,
    answer,
    answerNote: asText(card.answer_note),
    diverged:
      (card.level === 'L2' || card.level === 'L1') && status === 'answered'
      && !(card.level === 'L1' && options.length === 0 && answer === 'accept')
      && answer !== proceededWith,
    appliedAt: card.applied_at ?? null,
    appliedNote: asText(card.applied_note),
    needsApply:
      status === 'answered' &&
      card.applied_at == null &&
      (card.level === 'L3' ||
        ((card.level === 'L2' || card.level === 'L1')
          && !(card.level === 'L1' && options.length === 0 && answer === 'accept')
          && answer !== proceededWith)),
    impactScope: {
      pages: asList(card.impact_scope?.pages),
      sections: asList(card.impact_scope?.sections),
      rules: asList(card.impact_scope?.rules),
    },
  };
}

function normalizeLegacyDecision(record) {
  const options = parseDecisionOptions(record).map((option) => ({
    id: option.value,
    label: option.title,
    summary: option.description,
    recommended: option.recommended,
  }));
  return {
    record,
    structured: false,
    level: 'L2',
    status: 'open',
    blocking: false,
    question: firstText(record.title, record.id),
    rationale: asText(record.rationale),
    options,
    recommended: options.find((option) => option.recommended)?.id || '',
    proceededWith: '',
    answer: '',
    answerNote: '',
    diverged: false,
    appliedAt: null,
    appliedNote: '',
    needsApply: false,
    impactScope: { pages: [], sections: [], rules: [] },
  };
}

/** 统一视图模型：structured=true 走 decision_card；否则仅老格式待拍板记录返回兼容模型。 */
export function normalizeDecisionEntry(entry) {
  const record = entry?.record || entry;
  if (!record) return null;
  const card = record.decision_card && typeof record.decision_card === 'object' ? record.decision_card : null;
  if (card) return normalizeStructuredDecision(record, card);
  if (record.status !== 'proposed') return null;
  if (!(confidenceOf(record) === 'inference' || record.kind === 'decision')) return null;
  return normalizeLegacyDecision(record);
}

/** 概览「待你拍板」排序：L3 阻塞 → L2 → 老格式兼容。 */
export function partitionDecisionEntries(records) {
  const entries = (records || []).map(normalizeDecisionEntry).filter(Boolean);
  const open = entries.filter((entry) => entry.status === 'open' || entry.structured === false);
  const rank = (entry) => (entry.structured ? (entry.level === 'L3' ? 0 : entry.level === 'L2' ? 1 : 3) : 2);
  open.sort((a, b) => rank(a) - rank(b));
  const l1Logs = entries.filter((entry) => entry.structured && entry.level === 'L1' && entry.status !== 'superseded');
  const answered = entries.filter((entry) => entry.structured && entry.level !== 'L1' && entry.status === 'answered');
  return { open, l1Logs, answered };
}

/** 全中文级别提示，不出现 L1/L2/L3 字样。 */
export function levelBadge(card) {
  const level = card?.level;
  const status = card?.status;
  if (status === 'answered') return { text: '你已拍板', tone: 'green' };
  if (level === 'L3' && status === 'open') return { text: '需要你拍板 · 已暂停该分支', tone: 'red' };
  if (level === 'L2' && status === 'open') return { text: '已按推荐推进 · 待你确认', tone: 'amber' };
  if (level === 'L1' && status === 'logged') return { text: 'AI 已自决 · 可随时推翻', tone: '' };
  if (status === 'superseded') return { text: '已归档替代', tone: '' };
  return { text: '待你确认', tone: 'amber' };
}

/** 已作答的人类可读文本：绝不把内部 token（custom / accept）裸露到 L1 界面。 */
export function answerDisplayText(entry) {
  const answer = entry?.answer || '';
  if (answer === 'custom') return entry.answerNote ? '自定义方案：' + entry.answerNote : '自定义方案';
  if (answer === 'accept') return '已认可当前方案';
  const matched = (entry?.options || []).find((option) => option.id === answer);
  return matched?.label || answer || '';
}

/** 3A：作答是否入变更篮（L2 选 proceeded_with → false 直接落盘；其余改选/阻塞/推翻 → true）。 */
export function shouldEnqueueCartOnAnswer(card, chosenId) {
  const level = card?.level;
  const proceeded = card?.proceededWith ?? '';
  const choice = chosenId == null ? '' : String(chosenId);
  if (!choice) return false;
  if (level === 'L3') return true;
  const optionless = !Array.isArray(card?.options) || card.options.length === 0;
  if (level === 'L1' && optionless && choice === 'accept') return false;
  if (level === 'L2' || level === 'L1') return choice !== proceeded;
  return false;
}

/** 只给中文友好摘要，不裸露原始锚点 ID 或路径。 */
export function impactScopeText(scope) {
  const parts = [];
  if (scope?.pages?.length) parts.push(`${scope.pages.length} 个页面`);
  if (scope?.sections?.length) parts.push(`${scope.sections.length} 个章节`);
  if (scope?.rules?.length) parts.push(`${scope.rules.length} 条规则`);
  return parts.length ? '影响 ' + parts.join(' · ') : '';
}

/** 答案版本去重 id：同卡片+所选+作答时序恒定，跨页/刷新重试一致（v5.2 02 补正）。 */
export function answerCartItemId(recordId, chosenId, answeredAt) {
  const raw = `${recordId}|${chosenId}|${answeredAt ?? ''}`;
  let hash = 2166136261;
  for (let index = 0; index < raw.length; index += 1) hash = Math.imul(hash ^ raw.charCodeAt(index), 16777619) >>> 0;
  return 'decision-choice-' + hash.toString(16) + '-' + String(answeredAt ?? 'na');
}

/** 作答-入篮的跨页待重试存储（按卡片 id）。概览/调研共用，刷新失败不清，旧单对象兼容。 */
export function createAnswerEnqueueStore(dataKey) {
  const storageKey = 'pm-studio-answer-enqueue:' + dataKey;
  let values = {};
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (stored && typeof stored === 'object') values = typeof stored.recordId === 'string' ? { [stored.recordId]: stored } : stored;
  } catch { values = {}; }
  const save = () => {
    try { if (Object.keys(values).length) localStorage.setItem(storageKey, JSON.stringify(values)); else localStorage.removeItem(storageKey); } catch {}
  };
  return {
    values: () => values,
    set(value) { values = { ...values, [value.recordId]: value }; save(); },
    clear(recordId) { const next = { ...values }; delete next[recordId]; values = next; save(); },
  };
}

/** 统一的重试判定：先刷新核当前作答版本，再只补入篮；返回 outcome 供两个视图共用文案。 */
export async function retryAnswerEnqueue({ api, dataKey, pendingStore, recordId, payloadFor }) {
  const pending = pendingStore.values()[recordId];
  if (!pending) return { outcome: 'none' };
  let latest;
  try { latest = await api('refresh', { key: dataKey }); } catch { return { outcome: 'refresh_failed' }; }
  const wrapper = (latest?.records || []).find((item) => (item.record?.id || item.id) === pending.recordId);
  const current = wrapper?.record?.decision_card || wrapper?.decision_card;
  if (!current || current.answered_at !== pending.answeredAt || current.answer !== pending.chosenId) {
    pendingStore.clear(recordId);
    return { outcome: 'stale', remaining: Object.keys(pendingStore.values()).length };
  }
  const record = wrapper?.record || wrapper;
  await api('review_cart_add', payloadFor(record, pending));
  pendingStore.clear(recordId);
  return { outcome: 'ok', remaining: Object.keys(pendingStore.values()).length };
}
