// v4.2 WP2：零依赖、纯本地离线 Mermaid 子集渲染。
// 只解析 PRD 高频的 flowchart/graph 与 stateDiagram；所有 SVG/文本都用 DOM API 构造，
// 不读取远程资源、不注入 HTML 字符串；无法解析的图优雅降级为源码。
const NS = 'http://www.w3.org/2000/svg';
let markerSeq = 0;

function svgEl(tag, attrs = {}, text = null) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value != null) node.setAttribute(key, String(value));
  }
  if (text != null) node.textContent = text;
  return node;
}

function cleanLabel(value) {
  let text = String(value ?? '').trim();
  if (
    text.length >= 2 &&
    ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))
  ) {
    text = text.slice(1, -1);
  }
  return text.replace(/<br\s*\/?>/gi, '\n').replace(/&quot;/g, '"').trim();
}

function visualWidth(text, fontSize = 13) {
  let width = 0;
  for (const ch of String(text)) {
    if (/[\u2e80-\uffff]/.test(ch)) width += fontSize;
    else if (/\s/.test(ch)) width += fontSize * 0.35;
    else width += fontSize * 0.58;
  }
  return width;
}

function wrapLabel(text, maxWidth = 176, fontSize = 13) {
  const lines = [];
  for (const paragraph of String(text || '').split('\n')) {
    const trimmed = paragraph.trim();
    if (!trimmed) continue;
    let line = '';
    let width = 0;
    for (const ch of trimmed) {
      const w = visualWidth(ch, fontSize);
      if (line && width + w > maxWidth) {
        lines.push(line);
        line = '';
        width = 0;
      }
      line += ch;
      width += w;
    }
    if (line) lines.push(line);
  }
  return lines.length ? lines : [''];
}

function parseNodeExpression(raw) {
  const text = raw.trim().replace(/:::[A-Za-z0-9_-]+$/, '');
  const patterns = [
    { re: /^([^\s[\]{}()]+)\(\[(.*)\]\)$/s, shape: 'stadium' },
    { re: /^([^\s[\]{}()]+)\[(.*)\]$/s, shape: 'rect' },
    { re: /^([^\s[\]{}()]+)\{(.*)\}$/s, shape: 'diamond' },
    { re: /^([^\s[\]{}()]+)\((.*)\)$/s, shape: 'round' },
  ];
  for (const { re, shape } of patterns) {
    const match = text.match(re);
    if (match) return { id: match[1], label: cleanLabel(match[2]) || match[1], shape };
  }
  const id = text.replace(/^[\[\]{}()]+|[\[\]{}()]+$/g, '').trim();
  return { id, label: cleanLabel(id), shape: 'rect' };
}

function edgeLabel(raw) {
  let text = cleanLabel(raw);
  if (text.startsWith('|') && text.endsWith('|')) text = text.slice(1, -1).trim();
  return cleanLabel(text);
}

// 匹配 -->、-.->、-->|标签| 以及 -- 标签 --> / -. 标签 .->。
const FLOW_EDGE = /\s*(?:--\s+([^>\n][^\n]*?)\s*-->|-->\s*\|([^|]*)\||-\.\s+([^\n]+?)\s*\.->|-\.->\s*\|([^|]*)\||-->|-\.->)\s*/g;
const FLOW_EDGE_SOURCE = '(?:--\\s+[^>\\n][^\\n]*?\\s*-->|-->\\s*\\|[^|]*\\||-\\.\\s+[^\\n]+?\\s*\\.->|-\\.->\\s*\\|[^|]*\\||-->|-\\.->)';

function parseFlowchart(source) {
  const header = source.match(/^(flowchart|graph)\s+(TD|TB|LR|RL|BT)?\b[^\n]*$/im);
  if (!header) return null;
  const rawDirection = (header[2] || 'TD').toUpperCase();
  const direction = rawDirection === 'TB' ? 'TD' : rawDirection;
  const nodes = new Map();
  const edges = [];
  const groups = [];
  let currentGroup = null;
  const touch = (raw) => {
    const parsed = parseNodeExpression(raw);
    if (!parsed.id) return null;
    const existing = nodes.get(parsed.id);
    if (existing) {
      if (parsed.label !== parsed.id || existing.label === existing.id) existing.label = parsed.label;
      if (parsed.shape !== 'rect' || existing.shape === 'rect') existing.shape = parsed.shape;
    } else {
      nodes.set(parsed.id, { ...parsed, group: currentGroup?.id || null });
    }
    if (currentGroup && !currentGroup.members.includes(parsed.id)) currentGroup.members.push(parsed.id);
    return parsed.id;
  };
  for (const rawLine of source.split('\n').slice(1)) {
    const line = rawLine.replace(/\s*%%.*$/, '').trim();
    if (!line) continue;
    if (/^subgraph\b/i.test(line)) {
      const rest = line.replace(/^subgraph\b/i, '').trim();
      let id = 'group-' + (groups.length + 1);
      let title = rest;
      const bracket = rest.match(/^([A-Za-z0-9_-]+)\s*\[(.*)\]$/);
      if (bracket) {
        id = bracket[1];
        title = bracket[2];
      }
      const group = { id, title: cleanLabel(title || id), members: [] };
      groups.push(group);
      currentGroup = group;
      continue;
    }
    if (/^end\s*$/i.test(line)) {
      currentGroup = null;
      continue;
    }
    if (/^(classDef|class|style|click|linkStyle|direction)\b/i.test(line)) continue;
    FLOW_EDGE.lastIndex = 0;
    const matches = [...line.matchAll(FLOW_EDGE)];
    if (!matches.length) {
      // 独立节点声明也要进入图中。
      touch(line);
      continue;
    }
    let cursor = 0;
    let previous = null;
    for (const match of matches) {
      const before = line.slice(cursor, match.index).trim();
      if (before) previous = touch(before);
      const label = edgeLabel(match[1] ?? match[2] ?? match[3] ?? match[4] ?? '');
      const dotted = match[0].includes('-.'); 
      cursor = match.index + match[0].length;
      const after = line.slice(cursor);
      // 找到下一个边之前的节点表达式；若是链式边，下一轮会自然覆盖。
      const next = after.search(new RegExp(FLOW_EDGE_SOURCE));
      const nodeText = (next >= 0 ? after.slice(0, next) : after).trim();
      if (!nodeText) continue;
      const target = touch(nodeText);
      if (previous && target) edges.push({ from: previous, to: target, label, dotted });
      previous = target;
      if (next < 0) cursor = line.length;
    }
  }
  return { kind: 'flowchart', direction, nodes, edges, groups };
}

function parseStateDiagram(source) {
  if (!/^stateDiagram(?:-v2)?\b/i.test(source.trim())) return null;
  const nodes = new Map();
  const edges = [];
  const labels = new Map();
  const ensure = (id, role = 'state') => {
    if (!nodes.has(id)) {
      const shape = id === '__start' ? 'start' : id === '__end' ? 'end' : 'state';
      nodes.set(id, { id, label: labels.get(id) || id, shape });
    }
    return id;
  };
  for (const rawLine of source.split('\n').slice(1)) {
    const line = rawLine.replace(/\s*%%.*$/, '').trim();
    if (!line) continue;
    if (/^state\s+"(.*)"\s+as\s+(\S+)/.test(line)) {
      const match = line.match(/^state\s+"(.*)"\s+as\s+(\S+)/);
      labels.set(match[2], cleanLabel(match[1]));
      continue;
    }
    if (/^(direction|note|classDef|class|style|click)\b/i.test(line)) continue;
    const arrow = line.indexOf('-->');
    if (arrow < 0) continue;
    const left = line.slice(0, arrow).trim();
    let rest = line.slice(arrow + 3).trim();
    let right = rest;
    let label = '';
    const colon = rest.indexOf(':');
    if (colon >= 0) {
      right = rest.slice(0, colon).trim();
      label = rest.slice(colon + 1).trim();
    }
    if (!left || !right) continue;
    const from = left === '[*]' ? ensure('__start') : ensure(left);
    const to = right === '[*]' ? ensure('__end') : ensure(right);
    edges.push({ from, to, label: cleanLabel(label), dotted: false });
  }
  return { kind: 'state', direction: 'TD', nodes, edges, groups: [] };
}

export function parseSequenceDiagram(source) {
  const text = String(source ?? '').replace(/\r\n/g, '\n').trim();
  if (!/^sequenceDiagram\b/i.test(text)) return null;
  const participants = [];
  const byId = new Map();
  const messages = [];
  const notes = [];
  const groups = [];
  const stack = [];
  const ensure = (id, label = '', actor = false) => {
    let person = byId.get(id);
    if (!person) {
      person = { id, label: cleanLabel(label) || id, actor };
      byId.set(id, person);
      participants.push(person);
    } else if (label) person.label = cleanLabel(label) || person.label;
    if (actor) person.actor = true;
    return id;
  };
  for (const rawLine of text.split('\n').slice(1)) {
    const line = rawLine.replace(/\s*%%.*$/, '').trim();
    if (!line) continue;
    const declared = /^(participant|actor)\s+(\S+)(?:\s+as\s+(.+))?$/i.exec(line);
    if (declared) { ensure(declared[2], declared[3] || declared[2], declared[1].toLowerCase() === 'actor'); continue; }
    const note = /^note\s+(over|left of|right of)\s+([^:]+?)\s*:\s*(.*)$/i.exec(line);
    if (note) {
      const ids = note[2].split(',').map((value) => ensure(value.trim())).filter(Boolean);
      notes.push({ position: note[1].toLowerCase(), ids, text: cleanLabel(note[3]) });
      continue;
    }
    const groupStart = /^(loop|alt|opt|par|break|critical|rect)\b\s*(.*)$/i.exec(line);
    if (groupStart) { stack.push({ type: groupStart[1].toLowerCase(), label: cleanLabel(groupStart[2]), start: messages.length }); continue; }
    if (/^(else|and)\b/i.test(line)) continue;
    if (/^end\b/i.test(line)) {
      const top = stack.pop();
      if (top) groups.push({ ...top, end: messages.length });
      continue;
    }
    if (/^(autonumber|hide|show|title|box|activation|deactivate|activate)\b/i.test(line)) continue;
    const message = /^(.+?)\s*(-->>|->>|-->|->)\s*(.+?)\s*:\s*(.*)$/.exec(line);
    if (message) {
      const from = ensure(message[1].trim());
      const to = ensure(message[3].trim());
      messages.push({ from, to, arrow: message[2], text: cleanLabel(message[4]) });
    }
  }
  return { kind: 'sequence', participants, messages, notes, groups };
}

function sequenceSize(parsed) {
  const count = Math.max(1, parsed.participants.length);
  const columns = Math.max(120, Math.min(240, Math.floor(1000 / count)));
  const width = Math.max(520, 80 + columns * count);
  const height = Math.max(220, 130 + parsed.messages.length * 46 + parsed.notes.length * 36);
  return { width, height, columns };
}

function sequenceX(parsed, index) {
  const { columns } = sequenceSize(parsed);
  return 40 + columns * index + columns / 2;
}

/** 轻量离线时序图：participant/actor、消息箭头、Note 与基础分组；纯 SVG DOM。 */
export function drawSequence(parsed) {
  const { width, height, columns } = sequenceSize(parsed);
  const svg = svgEl('svg', { class: 'mermaid-svg mermaid-sequence', width, height, viewBox: `0 0 ${width} ${height}`, role: 'img' });
  const marker = `seq-arrow-${++markerSeq}`;
  const defs = svgEl('defs');
  const arrow = svgEl('marker', { id: marker, markerWidth: 8, markerHeight: 8, refX: 7, refY: 4, orient: 'auto', markerUnits: 'strokeWidth' });
  arrow.append(svgEl('path', { d: 'M0,0 L8,4 L0,8 z', fill: '#64748b' }));
  defs.append(arrow);
  svg.append(defs);
  for (const [index, person] of parsed.participants.entries()) {
    const x = sequenceX(parsed, index);
    const group = svgEl('g', { class: 'actor' + (person.actor ? ' actor-person' : '') });
    group.dataset.id = person.id;
    group.append(svgEl('title', {}, person.label));
    group.append(svgEl('rect', { class: 'actor-box', x: x - columns / 2 + 8, y: 12, width: columns - 16, height: 36, rx: 8 }));
    group.append(svgEl('text', { class: 'mermaid-label', x, y: 35, 'text-anchor': 'middle' }, person.label));
    group.append(svgEl('line', { class: 'actor-life', x1: x, y1: 48, x2: x, y2: height - 16, stroke: '#94a3b8', 'stroke-dasharray': '4 4' }));
    svg.append(group);
  }
  const firstY = 96;
  for (const [index, message] of parsed.messages.entries()) {
    const y = firstY + index * 46;
    const from = parsed.participants.findIndex((person) => person.id === message.from);
    const to = parsed.participants.findIndex((person) => person.id === message.to);
    if (from < 0 || to < 0) continue;
    const x1 = sequenceX(parsed, from), x2 = sequenceX(parsed, to);
    const edge = svgEl('line', { class: 'mermaid-edge' + (message.arrow.includes('--') ? ' mermaid-edge-dotted' : ''), x1, y1: y, x2, y2: y, stroke: '#64748b', 'marker-end': `url(#${marker})` });
    if (message.arrow.includes('--')) edge.setAttribute('stroke-dasharray', '5 4');
    svg.append(edge);
    svg.append(svgEl('text', { class: 'mermaid-edge-label', x: (x1 + x2) / 2, y: y - 8, 'text-anchor': 'middle' }, message.text));
  }
  let noteY = firstY + parsed.messages.length * 46;
  for (const note of parsed.notes) {
    const index = Math.max(0, parsed.participants.findIndex((person) => note.ids.includes(person.id)));
    const x = sequenceX(parsed, index);
    svg.append(svgEl('rect', { class: 'sequence-note', x: x - columns / 2 + 12, y: noteY - 14, width: columns - 24, height: 30, rx: 4 }));
    svg.append(svgEl('text', { class: 'mermaid-label', x, y: noteY + 6, 'text-anchor': 'middle' }, note.text));
    noteY += 36;
  }
  for (const group of parsed.groups) {
    const startY = firstY + group.start * 46 - 24;
    const endY = firstY + Math.max(group.start + 1, group.end) * 46 - 14;
    svg.insertBefore(svgEl('rect', { class: 'sequence-group', x: 8, y: startY, width: width - 16, height: endY - startY, rx: 6, stroke: '#94a3b8', 'stroke-dasharray': '5 4', fill: 'none' }), svg.children[1] || null);
    svg.append(svgEl('text', { class: 'mermaid-edge-label sequence-group-label', x: 16, y: startY + 16 }, group.type + (group.label ? ' ' + group.label : '')));
  }
  return svg;
}

export function parseMermaid(source) {
  const text = String(source ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return { supported: false, reason: '未支持的 Mermaid 图类型，已显示源码', kind: 'empty' };
  const flow = parseFlowchart(text);
  if (flow) return flow.edges.length ? { supported: true, ...flow } : { supported: false, reason: '未解析到有效边，已显示源码', kind: flow.kind };
  const state = parseStateDiagram(text);
  if (state) return state.edges.length ? { supported: true, ...state } : { supported: false, reason: '未解析到有效边，已显示源码', kind: state.kind };
  const sequence = parseSequenceDiagram(text);
  if (sequence) return sequence.messages.length ? { supported: true, ...sequence } : { supported: false, reason: '未解析到有效消息，已显示源码', kind: sequence.kind };
  const type = text.split('\n')[0].trim().split(/\s+/)[0] || 'Mermaid';
  return { supported: false, kind: type, reason: '未支持的 Mermaid 图类型，已显示源码' };
}

function measureNode(node) {
  if (node.shape === 'start' || node.shape === 'end') return { lines: [], width: 26, height: 26 };
  const lines = wrapLabel(node.label || node.id, node.shape === 'diamond' ? 150 : 176, 13);
  const textWidth = Math.max(24, ...lines.map((line) => visualWidth(line, 13)));
  const width = Math.ceil(
    node.shape === 'diamond'
      ? Math.max(150, textWidth * 1.5 + 42)
      : Math.max(112, textWidth + (node.shape === 'stadium' ? 46 : 30)),
  );
  const lineHeight = 20;
  const height = Math.ceil(Math.max(node.shape === 'diamond' ? 66 : 44, lines.length * lineHeight + (node.shape === 'diamond' ? 40 : 26)));
  return { lines, width, height };
}

function findBackEdges(nodes, outgoingEdges, edgeList) {
  // 先用 DFS 三色标记识别回边；回边不参与分层，只作为虚线回指绘制。
  // 没有这一步时，带环的 stateDiagram（如 demo 7.1）会把 BFS 层数无限抬高。
  const color = new Map(nodes.map((node) => [node.id, 0]));
  const backEdges = new Set();
  for (const start of nodes) {
    if (color.get(start.id) !== 0) continue;
    const stack = [{ id: start.id, next: 0 }];
    color.set(start.id, 1);
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const edges = outgoingEdges.get(frame.id) || [];
      if (frame.next >= edges.length) {
        color.set(frame.id, 2);
        stack.pop();
        continue;
      }
      const edgeIndex = edges[frame.next++];
      const edge = edgeList[edgeIndex];
      const nextColor = color.get(edge.to);
      if (nextColor === 1) {
        backEdges.add(edgeIndex);
        edge.back = true;
      } else if (nextColor === 0) {
        color.set(edge.to, 1);
        stack.push({ id: edge.to, next: 0 });
      }
    }
  }
  return backEdges;
}

function assignLayers(nodes, outgoingEdges, edgeList, backEdges) {
  const indegree = new Map(nodes.map((node) => [node.id, 0]));
  for (let edgeIndex = 0; edgeIndex < edgeList.length; edgeIndex++) {
    if (backEdges.has(edgeIndex)) continue;
    const edge = edgeList[edgeIndex];
    if (edge.from === edge.to || !indegree.has(edge.to)) continue;
    indegree.set(edge.to, indegree.get(edge.to) + 1);
  }
  const layer = new Map(nodes.map((node) => [node.id, 0]));
  let queue = nodes.filter((node) => indegree.get(node.id) === 0).map((node) => node.id);
  if (!queue.length && nodes.length) queue.push(nodes[0].id);
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor];
    for (const edgeIndex of outgoingEdges.get(id) || []) {
      if (backEdges.has(edgeIndex)) continue;
      const next = edgeList[edgeIndex].to;
      const candidate = layer.get(id) + 1;
      // 严格上限：层数不会超过节点数，且只在层数真实增大时更新。
      if (candidate < nodes.length && layer.get(next) < candidate) layer.set(next, candidate);
      indegree.set(next, indegree.get(next) - 1);
      if (indegree.get(next) === 0) queue.push(next);
    }
  }
  return layer;
}

function layeredLayout(graph) {
  const nodes = [...graph.nodes.values()];
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const edgeList = graph.edges || [];
  const outgoingEdges = new Map(nodes.map((node) => [node.id, []]));
  edgeList.forEach((edge, edgeIndex) => {
    if (edge.from === edge.to) return;
    if (!outgoingEdges.has(edge.from) || !outgoingEdges.has(edge.to)) return;
    outgoingEdges.get(edge.from).push(edgeIndex);
  });

  const backEdges = findBackEdges(nodes, outgoingEdges, edgeList);
  const layer = assignLayers(nodes, outgoingEdges, edgeList, backEdges);

  const layerGroups = new Map();
  for (const node of nodes) {
    const level = layer.get(node.id) || 0;
    if (!layerGroups.has(level)) layerGroups.set(level, []);
    layerGroups.get(level).push(node);
  }
  for (const items of layerGroups.values()) items.sort((a, b) => index.get(a.id) - index.get(b.id));
  const measured = new Map(nodes.map((node) => [node.id, measureNode(node)]));
  const horizontal = ['LR', 'RL'].includes(graph.direction);
  const gapMain = 54;
  const gapCross = 30;
  const levels = [...layerGroups.keys()].sort((a, b) => a - b);
  let main = 24;
  for (const level of levels) {
    const items = layerGroups.get(level);
    const mainSize = Math.max(...items.map((node) => horizontal ? measured.get(node.id).width : measured.get(node.id).height));
    const crossSizes = items.map((node) => horizontal ? measured.get(node.id).height : measured.get(node.id).width);
    const crossTotal = crossSizes.reduce((sum, value) => sum + value, 0) + gapCross * Math.max(0, items.length - 1);
    let cross = -crossTotal / 2;
    for (let i = 0; i < items.length; i++) {
      const node = items[i];
      const size = measured.get(node.id);
      if (horizontal) {
        node.x = main + size.width / 2;
        node.y = cross + size.height / 2;
      } else {
        node.x = cross + size.width / 2;
        node.y = main + size.height / 2;
      }
      cross += crossSizes[i] + gapCross;
    }
    main += mainSize + gapMain;
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const node of nodes) {
    const size = measured.get(node.id);
    minX = Math.min(minX, node.x - size.width / 2);
    minY = Math.min(minY, node.y - size.height / 2);
    maxX = Math.max(maxX, node.x + size.width / 2);
    maxY = Math.max(maxY, node.y + size.height / 2);
  }
  if (!nodes.length) return { nodes, width: 300, height: 100, horizontal };
  const padding = 26;
  for (const node of nodes) {
    node.x += padding - minX;
    node.y += padding - minY;
  }
  const width = Math.ceil(maxX - minX + padding * 2);
  const height = Math.ceil(maxY - minY + padding * 2);
  if (graph.direction === 'RL') for (const node of nodes) node.x = width - node.x;
  if (graph.direction === 'BT') for (const node of nodes) node.y = height - node.y;
  return { nodes, width, height, horizontal };
}

function boundaryPoint(node, size, towardX, towardY, vertical) {
  const dx = towardX - node.x;
  const dy = towardY - node.y;
  if (vertical) {
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return { x: node.x + size.width / 2, y: node.y };
    if (Math.abs(dy) < size.height / 2 + 20) {
      const side = dx >= 0 ? 1 : -1;
      return { x: node.x + side * size.width / 2, y: node.y };
    }
    return { x: node.x, y: node.y + (dy >= 0 ? 1 : -1) * size.height / 2 };
  }
  if (Math.abs(dy) < size.height / 2 + 16) {
    return { x: node.x, y: node.y + (dy >= 0 ? 1 : -1) * size.height / 2 };
  }
  return { x: node.x + (dx >= 0 ? 1 : -1) * size.width / 2, y: node.y };
}

function pathForEdge(edge, from, to, measured, layout, markerId) {
  const fs = measured.get(from.id);
  const ts = measured.get(to.id);
  const self = from.id === to.id;
  let d;
  let lx, ly;
  if (edge.back) {
    const startX = from.x + fs.width / 2;
    const endX = to.x + ts.width / 2;
    const bulge = 20;
    d = `M ${startX} ${from.y} C ${startX + bulge} ${from.y}, ${endX + bulge} ${to.y}, ${endX} ${to.y}`;
    lx = Math.max(startX, endX) + bulge * 0.7;
    ly = (from.y + to.y) / 2;
  } else if (self) {
    const x = from.x + fs.width / 2;
    const y = from.y;
    d = `M ${x} ${y} C ${x + 44} ${y - 26}, ${x + 44} ${y + 30}, ${x} ${y + 18}`;
    lx = x + 54;
    ly = y - 2;
  } else {
    const start = boundaryPoint(from, fs, to.x, to.y, !layout.horizontal);
    const end = boundaryPoint(to, ts, from.x, from.y, !layout.horizontal);
    if (layout.horizontal) {
      const midX = (start.x + end.x) / 2;
      d = `M ${start.x} ${start.y} C ${midX} ${start.y}, ${midX} ${end.y}, ${end.x} ${end.y}`;
      lx = midX;
      ly = (start.y + end.y) / 2 - 7;
    } else {
      const midY = (start.y + end.y) / 2;
      d = `M ${start.x} ${start.y} C ${start.x} ${midY}, ${end.x} ${midY}, ${end.x} ${end.y}`;
      lx = (start.x + end.x) / 2;
      ly = midY - 6;
    }
  }
  const path = svgEl('path', {
    d,
    class: 'mermaid-edge' + (edge.dotted ? ' dotted' : '') + (edge.back ? ' back-edge' : ''),
    'marker-end': `url(#${markerId})`,
  });
  const title = svgEl('title', {}, `${from.label} → ${to.label}${edge.label ? '：' + edge.label : ''}`);
  path.append(title);
  const parts = [path];
  if (edge.label) {
    const textWidth = Math.min(240, Math.max(24, visualWidth(edge.label, 11) + 10));
    parts.push(svgEl('rect', {
      x: lx - textWidth / 2,
      y: ly - 13,
      width: textWidth,
      height: 19,
      rx: 5,
      class: 'mermaid-edge-label-bg',
    }));
    parts.push(svgEl('text', { x: lx, y: ly + 1, class: 'mermaid-edge-label', 'text-anchor': 'middle' }, edge.label));
  }
  return parts;
}

function drawGraph(graph) {
  const layout = layeredLayout(graph);
  const measured = new Map(layout.nodes.map((node) => [node.id, measureNode(node)]));
  const markerId = `pm-mermaid-arrow-${++markerSeq}`;
  const svg = svgEl('svg', {
    class: 'mermaid-svg',
    viewBox: `0 0 ${layout.width} ${layout.height}`,
    width: layout.width,
    height: layout.height,
    role: 'img',
    'aria-label': graph.kind === 'state' ? 'Mermaid 状态机图' : 'Mermaid 流程图',
  });
  const defs = svgEl('defs');
  const marker = svgEl('marker', {
    id: markerId,
    viewBox: '0 0 10 10',
    refX: 9,
    refY: 5,
    markerWidth: 7,
    markerHeight: 7,
    orient: 'auto-start-reverse',
  });
  marker.append(svgEl('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: '#64748b' }));
  defs.append(marker);
  svg.append(defs);
  // subgraph 分组背景（位于节点和边下面）。
  for (const group of graph.groups || []) {
    const members = layout.nodes.filter((node) => group.members.includes(node.id));
    if (!members.length) continue;
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const node of members) {
      const size = measured.get(node.id);
      x1 = Math.min(x1, node.x - size.width / 2 - 16);
      y1 = Math.min(y1, node.y - size.height / 2 - 26);
      x2 = Math.max(x2, node.x + size.width / 2 + 16);
      y2 = Math.max(y2, node.y + size.height / 2 + 16);
    }
    svg.append(svgEl('rect', { x: x1, y: y1, width: x2 - x1, height: y2 - y1, rx: 12, class: 'mermaid-subgraph' }));
    svg.append(svgEl('text', { x: x1 + 10, y: y1 + 17, class: 'mermaid-subgraph-title' }, group.title));
  }
  for (const edge of graph.edges) {
    const from = layout.nodes.find((node) => node.id === edge.from);
    const to = layout.nodes.find((node) => node.id === edge.to);
    if (!from || !to) continue;
    svg.append(...pathForEdge(edge, from, to, measured, layout, markerId));
  }
  for (const node of layout.nodes) {
    const size = measured.get(node.id);
    const group = svgEl('g', { class: 'mermaid-node shape-' + node.shape, 'data-node': node.id });
    const title = svgEl('title', {}, node.label || node.id);
    group.append(title);
    if (node.shape === 'start' || node.shape === 'end') {
      group.append(svgEl('circle', {
        cx: node.x,
        cy: node.y,
        r: 11,
        class: node.shape === 'start' ? 'mermaid-start' : 'mermaid-end',
      }));
      if (node.shape === 'end') group.append(svgEl('circle', { cx: node.x, cy: node.y, r: 6, class: 'mermaid-end-inner' }));
      svg.append(group);
      continue;
    }
    if (node.shape === 'diamond') {
      group.append(svgEl('polygon', {
        points: `${node.x},${node.y - size.height / 2} ${node.x + size.width / 2},${node.y} ${node.x},${node.y + size.height / 2} ${node.x - size.width / 2},${node.y}`,
        class: 'mermaid-shape',
      }));
    } else {
      const radius = node.shape === 'stadium' ? size.height / 2 : node.shape === 'round' ? 18 : 8;
      group.append(svgEl('rect', {
        x: node.x - size.width / 2,
        y: node.y - size.height / 2,
        width: size.width,
        height: size.height,
        rx: radius,
        ry: radius,
        class: 'mermaid-shape',
      }));
    }
    const lineHeight = 20;
    const startY = node.y - ((size.lines.length - 1) * lineHeight) / 2 + 4;
    const text = svgEl('text', { x: node.x, y: startY, class: 'mermaid-label', 'text-anchor': 'middle' });
    size.lines.forEach((line, index) => {
      text.append(svgEl('tspan', { x: node.x, dy: index === 0 ? 0 : lineHeight }, line));
    });
    group.append(text);
    svg.append(group);
  }
  return svg;
}

export function renderMermaid(source) {
  const text = String(source ?? '').replace(/\r\n/g, '\n').trim();
  const parsed = parseMermaid(text);
  const card = document.createElement('div');
  card.className = 'mermaid-card';
  const head = document.createElement('div');
  head.className = 'mermaid-head';
  const kind = parsed.supported
    ? parsed.kind === 'state' ? '状态机' : parsed.kind === 'sequence' ? '时序图' : '流程图'
    : 'Mermaid';
  const badge = document.createElement('span');
  badge.className = 'mermaid-kind';
  badge.textContent = kind;
  head.append(badge);
  card.append(head);
  const sourcePre = document.createElement('pre');
  sourcePre.className = 'mermaid-source';
  sourcePre.textContent = text;
  if (!parsed.supported) {
    const note = document.createElement('p');
    note.className = 'mermaid-fallback-note';
    note.textContent = parsed.reason;
    card.append(note, sourcePre);
    return card;
  }
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'link mermaid-toggle';
  toggle.textContent = '查看源码';
  const body = document.createElement('div');
  body.className = 'mermaid-body';
  const scroll = document.createElement('div');
  scroll.className = 'mermaid-scroll';
  try {
    scroll.append(parsed.kind === 'sequence' ? drawSequence(parsed) : drawGraph(parsed));
  } catch {
    const note = document.createElement('p');
    note.className = 'mermaid-fallback-note';
    note.textContent = '图形渲染失败，已显示源码';
    card.append(note, sourcePre);
    return card;
  }
  body.append(scroll);
  sourcePre.hidden = true;
  toggle.onclick = () => {
    const showingSource = !sourcePre.hidden;
    sourcePre.hidden = showingSource;
    scroll.hidden = !showingSource;
    toggle.textContent = showingSource ? '查看源码' : '返回图形';
  };
  head.append(toggle);
  card.append(body, sourcePre);
  return card;
}

/** 单测用：返回分层统计，不接触 DOM；含环图应该在毫秒级完成并产生回边。 */
export function layoutMermaid(source) {
  const parsed = parseMermaid(source);
  if (!parsed.supported) return null;
  if (parsed.kind === 'sequence') {
    const size = sequenceSize(parsed);
    return { nodeCount: parsed.participants.length, edgeCount: parsed.messages.length, backEdgeCount: 0, width: size.width, height: size.height, levels: parsed.participants.length };
  }
  const layout = layeredLayout(parsed);
  return {
    nodeCount: layout.nodes.length,
    edgeCount: parsed.edges.length,
    backEdgeCount: parsed.edges.filter((edge) => edge.back).length,
    width: layout.width,
    height: layout.height,
    levels: new Set(layout.nodes.map((node) => node.y)).size,
  };
}
