import { api } from './client.mjs';
import { el, box, btn, small } from './elements.mjs';

// 目录布局、版本与草稿归 M7 管理。项目页只管理嵌入视图的生命周期。
export function prototypeView(data, route, go) {
  const element = box('prototype-view');
  const groups = new Map();
  let changed = false;
  const dirty = () => [...groups.values()].some((g) => g.dirty);
  function updateCover() {
    for (const group of groups.values())
      group.cover.textContent = data.cover?.dir === group.dir ? '更新封面' : '生成封面';
  }
  function release(dir, owner) {
    if (owner) api('release', { key: data.key, dir, owner }).catch(() => {});
  }
  function unload(g) {
    clearTimeout(g.timeout);
    g.request = null;
    g.frame?.remove();
    g.frame = null;
    g.ready = false;
    release(g.dir, g.owner);
    g.owner = null;
  }
  function failed(g, message) {
    unload(g);
    g.host.replaceChildren(
      box(
        'notice recovery',
        message,
        btn('重试', () => mount(g), 'link', 'refresh'),
      ),
    );
  }
  async function mount(g) {
    const request = (g.request = api('canvas', { key: data.key, dir: g.dir, embedded: true }));
    g.host.replaceChildren(small('正在加载画板…'));
    try {
      const { url, owner } = await request;
      if (request !== g.request) return release(g.dir, owner);
      g.owner = owner;
      if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/$/.test(url) || !owner) throw Error('画布地址无效');
      const params = new URLSearchParams({ studio: location.origin });
      if (route.id === g.dir && route.board) params.set('board', route.board);
      g.origin = new URL(url).origin;
      g.frame = el('iframe', {
        className: 'canvas-frame',
        title: g.name + ' · 原型画布',
        src: url + '#' + params,
      });
      g.host.append(g.frame);
      g.timeout = setTimeout(() => failed(g, '画布暂时无法连接'), 35000);
    } catch (e) {
      if (request === g.request) failed(g, e.message);
    }
  }
  function syncImmersive() {
    const active = [...groups.values()].find((item) => item.view === 'demo' || item.view === 'trial');
    for (const item of groups.values()) item.section.classList.toggle('immersive', item === active);
    document.body.classList.toggle('studio-immersive', Boolean(active));
  }
  function addCanvasReview(g, msg) {
    const payload = msg.payload && typeof msg.payload === 'object' ? msg.payload : {};
    api('review_cart_add', {
      key: data.key,
      kind: 'prototype_note',
      title: String(payload.title || '画布选区意见').slice(0, 200),
      summary: String(payload.summary || '').slice(0, 2000),
      text: String(payload.text || payload.summary || '').slice(0, 2000),
      comment: String(payload.comment || payload.summary || '').slice(0, 2000),
      label: String(payload.label || '').slice(0, 200),
      selector: String(payload.selector || '').slice(0, 512),
      board: String(payload.board || g.name || '').slice(0, 200),
      page: 'designs',
      source: 'canvas-selection',
      detail: { ...(payload.detail || {}), directory: g.dir },
    })
      .then(() => window.dispatchEvent(new Event('pm-review-cart-changed')))
      .catch(() => {});
  }
  function receive(event) {
    const msg = event.data;
    const g = [...groups.values()].find((group) =>
      group.frame && event.origin === group.origin && event.source === group.frame.contentWindow,
    );
    if (!g) return;
    if (msg?.type === 'pm-studio-review-cart') return addCanvasReview(g, msg);
    if (msg?.type !== 'pm-studio-canvas' || typeof msg.dirty !== 'boolean') return;
    clearTimeout(g.timeout);
    if (msg.error && !g.ready) return failed(g, msg.error);
    g.ready = true;
    g.dirty = msg.dirty;
    if (msg.changed) changed = true;
    g.host.querySelector('.small')?.remove();
    if (msg.view !== g.view) {
      g.view = msg.view;
      g.section.classList.toggle('focused', g.view !== 'overview');
      syncImmersive();
      if (groups.size > 1 && g.view !== 'overview') g.section.scrollIntoView({ block: 'start' });
    }
  }
  // 只启动视口附近的画布，保留正在编辑的页面。
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const g = groups.get(entry.target);
        if (entry.isIntersecting && !g.request) mount(g);
        else if (!entry.isIntersecting && groups.size > 4 && !g.dirty && g.view === 'overview') unload(g);
      }
    },
    { rootMargin: '250px' },
  );
  window.addEventListener('message', receive);
  const designs = data.designs.toSorted((a, b) => Number(b.dir === route.id) - Number(a.dir === route.id));
  if (!designs.length)
    element.append(box('empty', data.warnings.length ? '没有可显示的画板' : '此项目还没有原型'));
  for (const design of designs) {
    const { dir, boards } = design;
    const first = boards.find((b) => /^index\.html?$/i.test(b.file)) || boards[0];
    if (!first) continue;
    const name = design.title === dir.split('/').at(-1) ? first.title : design.title;
    const host = box('canvas-host');
    const jump =
      designs.length > 1 &&
      el(
        'select',
        { className: 'canvas-jump', 'aria-label': '定位原型目录' },
        designs.map((d) =>
          el('option', { value: d.dir, selected: dir === d.dir }, d.dir + ' · ' + d.boards.length + ' 张'),
        ),
      );
    if (jump)
      jump.onchange = () => {
        const selected = [...groups.values()].find((g) => g.dir === jump.value);
        selected?.section.scrollIntoView({ block: 'start' });
        jump.value = dir;
      };
    const cover = btn('', () => go('cover', dir, first.id), 'link');
    const section = el(
      'section',
      'prototype-group',
      box('canvas-heading', el('h2', { className: 'truncate', title: dir }, name), jump, cover),
      host,
    );
    groups.set(section, { section, host, dir, name, cover, view: 'overview' });
    element.append(section);
    observer.observe(section);
  }
  updateCover();
  return {
    element,
    dirty,
    changed: () => changed,
    updateCover,
    dispose() {
      observer.disconnect();
      window.removeEventListener('message', receive);
      document.body.classList.remove('studio-immersive');
      for (const group of groups.values()) unload(group);
    },
  };
}
