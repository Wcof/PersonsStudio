import { api } from './client.mjs';
import { el, box, btn, small } from './elements.mjs';

// 单项目唯一画布：同一时刻最多渲染 1 个 .prototype-group 与 1 个 canvas 进程。
export function prototypeView(data, route, go) {
  const element = box('prototype-view');
  const designs = (data.designs || []).filter((design) => (design.boards || []).length);
  let activeDir = '';
  let current = null;
  let changed = false;
  let disposed = false;

  const norm = (value) => String(value || '').replace(/\\/g, '/').replace(/\/+$/, '');
  function manifestBoundDir() {
    for (const artifact of data.artifacts || []) {
      if (artifact.kind !== 'prototype') continue;
      for (const value of Object.values(artifact.pages || {})) {
        if (typeof value !== 'string') continue;
        const hit = designs.find((design) => norm(value) === norm(design.dir) || norm(value).startsWith(norm(design.dir) + '/'));
        if (hit) return hit.dir;
      }
    }
    return '';
  }
  function pickDir() {
    const dirs = designs.map((design) => design.dir);
    if (route?.id && dirs.includes(route.id)) return route.id;
    const wanted = norm(data.primary_prototype_dir);
    const hit = wanted && designs.find((design) => norm(design.dir) === wanted);
    if (hit) return hit.dir;
    return manifestBoundDir() || dirs[0] || '';
  }
  activeDir = pickDir();

  function updateCover() {
    if (current) current.cover.textContent = data.cover?.dir === current.dir ? '更新封面' : '生成封面';
  }
  function release(dir, owner) {
    if (owner) api('release', { key: data.key, dir, owner }).catch(() => {});
  }
  function unload(g) {
    if (!g) return;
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
      box('notice recovery', message, btn('重试', () => mount(g), 'link', 'refresh')),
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
    const active = Boolean(current && (current.view === 'demo' || current.view === 'trial'));
    current?.section.classList.toggle('immersive', active);
    document.body.classList.toggle('studio-immersive', active);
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
    const g = current;
    if (!g || !g.frame || event.origin !== g.origin || event.source !== g.frame.contentWindow) return;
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
    }
  }
  window.addEventListener('message', receive);

  function selectDesign(dir) {
    if (disposed || dir === activeDir) return;
    if (current) unload(current);
    activeDir = dir;
    build();
  }
  function build() {
    if (disposed) return;
    element.replaceChildren();
    current = null;
    if (!designs.length) {
      element.append(box('empty', data.warnings?.length ? '没有可显示的画板' : '此项目还没有原型'));
      return;
    }
    const design = designs.find((item) => item.dir === activeDir) || designs[0];
    activeDir = design.dir;
    const { dir, boards } = design;
    const first = boards.find((b) => /^index\.html?$/i.test(b.file)) || boards[0];
    const name = design.title === dir.split('/').at(-1) ? first.title : design.title;
    const host = box('canvas-host');
    const cover = btn('', () => go('cover', dir, first.id), 'link');
    let jump = null;
    if (designs.length > 1) {
      jump = el(
        'select',
        { className: 'canvas-jump', 'aria-label': '切换画布目录' },
        designs.map((item) =>
          el('option', { value: item.dir, selected: item.dir === dir }, item.dir + ' · ' + item.boards.length + ' 张'),
        ),
      );
      jump.onchange = () => selectDesign(jump.value);
    }
    const warning =
      designs.length > 1
        ? box(
            'notice canvas-multiple-warning',
            '检测到项目存在 ' + designs.length + ' 个画布目录，当前仅显示主画布；建议将旧画布归档以保持单画布',
          )
        : null;
    const section = el(
      'section',
      'prototype-group',
      box('canvas-heading', el('h2', { className: 'truncate', title: dir }, name), jump, cover),
      warning,
      host,
    );
    current = { section, host, dir, name, cover, view: 'overview', dirty: false, ready: false, request: null, timeout: null, owner: null, origin: '' };
    element.append(section);
    updateCover();
    mount(current);
  }
  build();
  return {
    element,
    dirty: () => Boolean(current?.dirty),
    changed: () => changed,
    updateCover,
    dispose() {
      disposed = true;
      window.removeEventListener('message', receive);
      document.body.classList.remove('studio-immersive');
      unload(current);
      current = null;
    },
  };
}
