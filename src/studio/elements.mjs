// 只有第二个参数可以设置属性。项目内容一律作为文本或已构造的节点追加。
import { renderMermaid } from './mermaid_lite.mjs';
export function el(tag, options, ...children) {
  const node = document.createElement(tag);
  if (typeof options === 'string') node.className = options;
  else
    for (const [key, value] of Object.entries(options ?? {})) {
      if (value == null) continue;
      if (key.startsWith('aria-')) {
        node.setAttribute(key, String(value));
        continue;
      }
      if (value === false) continue;
      if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
      else if (key === 'className') node.className = value;
      else node.setAttribute(key, value === true ? '' : String(value));
    }
  for (const value of children.flat(Infinity)) {
    if (value instanceof Node || typeof value === 'string' || typeof value === 'number') node.append(value);
  }
  return node;
}
const paths = {
  prev: 'M15 6l-6 6 6 6',
  layers: 'M12 3 2 8l10 5 10-5zM2 12l10 5 10-5M2 16l10 5 10-5',
  note: 'M4 4h16v13H9l-5 4zM8 9h8m-8 4h5',
  iteration: 'M6 7h10a5 5 0 0 1 0 10H6m4-4-4 4 4 4M9 3 5 7l4 4',

  home: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  tasks: 'M9 5H4v15h16V5h-5M9 3h6v4H9zM8 13l3 3 5-5',
  docs: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h5',
  designs: 'M4 7h16v11H4zM8 3v18M16 3v18M2 7h20M2 18h20',
  review: 'M12 2l8 3v6c0 5-4 9-8 11-4-2-8-6-8-11V5zM8 11l3 3 5-5',
  knowledge: 'M12 6Q8 3 3 5v14q5-2 9 1 4-3 9-1V5q-5-2-9 1v14',
  decisions: 'M6 4v12m0-4c0-4 12 2 12-5M3 18a3 3 0 1 0 6 0 3 3 0 1 0-6 0M15 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  events: 'M3 12h4l3-8 4 16 3-8h4',
  folder: 'M3 7V5h7l2 2h9v12H3zM3 10h18',
  search: 'M17 17l4 4M19 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0',
  plus: 'M12 5v14M5 12h14',
  refresh: 'M20 4v6h-6M4 20v-6h6M4 10a8 8 0 0 1 15-2l1 2M4 14l1 2a8 8 0 0 0 15-2',
  arrow: 'M9 6l6 6-6 6',
  expand: 'M6 18 18 6M7 6h11v11',
  down: 'M6 9l6 6 6-6',
  x: 'M6 6l12 12M18 6 6 18',
  ok: 'M5 12l5 5L20 7',
  copy: 'M8 8h12v13H8zM4 16V3h12',
  screen: 'M3 4h18v13H3zM12 17v4m-4 0h8',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5zM12 15v3',
};
export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg',
    svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', paths[name] || paths.folder);
  svg.append(p);
  return svg;
}
export function btn(text, fn, cls = 'button', symbol, label) {
  const b = el('button', cls, symbol && icon(symbol), text);
  b.type = 'button';
  b.onclick = fn;
  if (label) {
    b.title = label;
    b.setAttribute('aria-label', label);
  }
  return b;
}
export const box = (cls, ...kids) => el('div', cls, ...kids),
  small = (t) => el('span', 'small', t),
  chip = (text, tone = '') => el('span', 'chip ' + tone, text);
export function date(ts, full = false) {
  return ts
    ? new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        ...(full
          ? {
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
            }
          : {}),
        month: '2-digit',
        day: '2-digit',
      }).format(ts)
    : '—';
}
const names = {
  accepted: '已采纳',
  proposed: '待确认',
  constraint: '约束',
  observation: '观察',
  assumption: '假设',
  user_statement: '用户陈述',
  project_document: '项目资料',
  model_inference: '模型推断',
  external_observation: '外部资料',
  tool_call: '工具调用',
  ExplicitCheck: '验收检查',
  unknown: '未知',
  accessibility: '可访问性',
  layout: '页面布局',
  interaction: '交互',

  running: '进行中',
  waiting_input: '待补充信息',
  waiting_capability: '缺少能力',
  failed: '失败',
  error: '出错',
  skipped: '已跳过',
  unavailable: '不可用',
  completed: '已结束',
  cancelled: '已取消',
  verified: '已通过',
  pending: '待复验',
  unregistered: '未登记',
  unreadable: '无法读取',
  knowledge: '知识研究',
  context: '上下文',
  synthesis: '需求综合',
  delivery: '制作交付',
  validation: '验收',
  finish: '结束',
  source: '来源',
  decision: '决策',
  concept: '概念',
  requirement: '需求',
  document: '文档',
  prototype: '原型',
  business_content: '业务内容',
  business_review: '业务评审',
  visual: '视觉评审',
  browser_interaction: '浏览器交互',
  usage: '实际使用',
  verification: '验证',
  setup_probe: '安装探测',
  hook_check: '宿主检查',
  success: '成功',
  succeeded: '成功',
  ok: '成功',
  blocked: '已阻断',
  passed: '通过',
  pass: '通过',
  active: '生效中',
  superseded: '已替代',
};
export const label = (v) => (Object.hasOwn(names, v) ? names[v] : v || '未记录'),
  badge = (v) =>
    chip(
      label(v),
      ['verified', 'success', 'ok', 'succeeded', 'passed', 'pass'].includes(v)
        ? 'green'
        : ['failed', 'error', 'unreadable', 'blocked'].includes(v)
          ? 'red'
          : ['pending', 'waiting_input', 'waiting_capability'].includes(v)
            ? 'amber'
            : v === 'running'
              ? 'blue'
              : '',
    );
function safeLink(label, href) {
  const url = String(href || '').trim();
  if (/^https?:\/\//i.test(url) || url.startsWith('#')) {
    return el(
      'a',
      { href: url, target: '_blank', rel: 'noopener noreferrer' },
      inline(label),
    );
  }
  return `${label}（${url}）`;
}

function inline(line) {
  const text = String(line ?? '');
  const tokens = [
    { re: /`([^`]+)`/, make: (m) => el('code', '', m[1]) },
    { re: /\[([^\]]+)\]\(([^)\s]+)\)/, make: (m) => safeLink(m[1], m[2]) },
    { re: /\*\*([^*]+)\*\*/, make: (m) => el('strong', '', inline(m[1])) },
    { re: /~~([^~]+)~~/, make: (m) => el('del', '', inline(m[1])) },
    { re: /\*([^*\n]+)\*/, make: (m) => el('em', '', inline(m[1])) },
  ];
  const out = [];
  let rest = text;
  while (rest) {
    let best = null;
    for (const token of tokens) {
      const match = token.re.exec(rest);
      if (match && (!best || match.index < best.match.index)) {
        best = { token, match };
      }
    }
    if (!best) {
      out.push(rest);
      break;
    }
    if (best.match.index > 0) out.push(rest.slice(0, best.match.index));
    out.push(best.token.make(best.match));
    rest = rest.slice(best.match.index + best.match[0].length);
  }
  return out;
}

function listItemInfo(line) {
  const match = line.match(/^([ \t]*)([-*]|\d+\.)[ \t]+(.*)$/);
  if (!match) return null;
  return {
    indent: match[1].replace(/\t/g, '    ').length,
    ordered: /^\d+\.$/.test(match[2]),
    text: match[3],
  };
}

function parseList(lines, start) {
  const first = listItemInfo(lines[start]);
  const base = first.indent;
  const list = el(first.ordered ? 'ol' : 'ul');
  let index = start;
  while (index < lines.length) {
    const info = listItemInfo(lines[index]);
    if (!info || info.indent !== base || info.ordered !== first.ordered) break;
    const item = el('li', '', inline(info.text));
    index++;
    while (index < lines.length) {
      const nested = listItemInfo(lines[index]);
      if (!nested || nested.indent <= base) break;
      const child = parseList(lines, index);
      item.append(child.node);
      index = child.index;
    }
    list.append(item);
  }
  return { node: list, index };
}

/** 与 parseList 相同的游标推进，只算列表到哪里结束，不生成节点。 */
function listExtent(lines, start) {
  const first = listItemInfo(lines[start]);
  const base = first.indent;
  let index = start;
  while (index < lines.length) {
    const info = listItemInfo(lines[index]);
    if (!info || info.indent !== base || info.ordered !== first.ordered) break;
    index++;
    while (index < lines.length) {
      const nested = listItemInfo(lines[index]);
      if (!nested || nested.indent <= base) break;
      index = listExtent(lines, index).index;
    }
  }
  return { first, index };
}

/**
 * 正文里受保护的块（表格 / 代码块 / Mermaid）在源码中的位置。
 * 游标推进与 markdown() 一致，因此顺序和渲染出来的 table、.code-block、.mermaid-card 一一对应。
 */
export function protectedBlocks(body) {
  const lines = String(body ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (/^\s*<!--.*-->\s*$/.test(line)) {
      index++;
      continue;
    }
    const fence = line.match(/^\s*(```+|~~~+)\s*([^\s`]*)?.*$/);
    if (fence) {
      const marker = fence[1][0];
      const start = index;
      index++;
      while (
        index < lines.length &&
        !new RegExp('^\\s*' + (marker === '`' ? '`' : '~') + '{3,}').test(lines[index])
      )
        index++;
      if (index < lines.length) index++;
      blocks.push({
        kind: (fence[2] || '').toLowerCase() === 'mermaid' ? 'mermaid' : 'code',
        start,
        end: index,
      });
      continue;
    }
    if (line.trim().startsWith('|')) {
      const start = index;
      while (index < lines.length && lines[index].trim().startsWith('|')) index++;
      blocks.push({ kind: 'table', start, end: index });
      continue;
    }
    if (/^\s*>/.test(line)) {
      while (index < lines.length && /^\s*>/.test(lines[index])) index++;
      continue;
    }
    if (listItemInfo(line)) {
      index = listExtent(lines, index).index;
      continue;
    }
    index++;
  }
  return blocks;
}

function blockStart(line) {
  return (
    !line.trim() ||
    /^\s*(```|~~~)/.test(line) ||
    /^\s*\|/.test(line) ||
    /^\s*>/.test(line) ||
    /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line) ||
    /^#{1,6}\s/.test(line) ||
    Boolean(listItemInfo(line))
  );
}

function codeBlock(language, code) {
  const block = el('div', 'code-block');
  if (language) block.append(el('div', 'code-head', el('span', 'code-lang', language)));
  block.append(el('pre', '', el('code', { className: language ? 'language-' + language : '' }, code)));
  return block;
}

export function markdown(body) {
  const article = el('article', 'markdown');
  const lines = String(body ?? '').replace(/\r\n?/g, '\n').split('\n');
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (/^\s*<!--.*-->\s*$/.test(line)) {
      index++;
      continue;
    }
    const fence = line.match(/^\s*(```+|~~~+)\s*([^\s`]*)?.*$/);
    if (fence) {
      const marker = fence[1][0];
      const language = (fence[2] || '').toLowerCase();
      const code = [];
      index++;
      while (
        index < lines.length &&
        !new RegExp('^\\s*' + (marker === '`' ? '`' : '~') + '{3,}').test(lines[index])
      ) {
        code.push(lines[index]);
        index++;
      }
      if (index < lines.length) index++;
      const source = code.join('\n');
      if (language === 'mermaid') article.append(renderMermaid(source));
      else article.append(codeBlock(language, source));
      continue;
    }
    if (line.trim().startsWith('|')) {
      const table = el('table');
      const wrap = box('scroll', table);
      let row = 0;
      while (index < lines.length && lines[index].trim().startsWith('|')) {
        const tableLine = lines[index].trim();
        index++;
        if (/^\|?[\s:|-]*-{3,}[\s:|-]*\|?$/.test(tableLine)) continue;
        const cells = tableLine.replace(/^\||\|\s*$/g, '').split('|');
        table.append(
          el(
            'tr',
            '',
            cells.map((cell) => el(row === 0 ? 'th' : 'td', '', inline(cell.trim()))),
          ),
        );
        row++;
      }
      article.append(wrap);
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quoted = [];
      while (index < lines.length && /^\s*>/.test(lines[index])) {
        quoted.push(lines[index].replace(/^\s*>\s?/, ''));
        index++;
      }
      article.append(el('blockquote', '', el('p', '', inline(quoted.join('\n')))));
      continue;
    }
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      article.append(el('hr'));
      index++;
      continue;
    }
    if (listItemInfo(line)) {
      const list = parseList(lines, index);
      article.append(list.node);
      index = list.index;
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      article.append(el('h' + Math.min(heading[1].length + 1, 5), '', inline(heading[2])));
      index++;
      continue;
    }
    if (!line.trim()) {
      index++;
      continue;
    }
    const paragraph = [line.trim()];
    index++;
    while (index < lines.length && !blockStart(lines[index])) {
      paragraph.push(lines[index].trim());
      index++;
    }
    article.append(el('p', '', inline(paragraph.join(' '))));
  }
  return article;
}
