// v4.5 WP5：全屏可缩放原型截图审阅浮层，被验收页与 PRD 联动卡共用。
import { el, btn } from './elements.mjs';

let active = null;

export function closeLightbox() {
  if (!active) return;
  const current = active;
  active = null;
  current.close();
}

/**
 * images: [{src, caption, alt, board?, directory?}]
 * onApprove/onReject/onEdit 可选，关闭直接返回。
 */
export function openLightbox(options = {}) {
  closeLightbox();
  const images = Array.isArray(options.images) ? options.images.filter((item) => item?.src) : [];
  if (!images.length) return null;
  let index = Math.min(Math.max(Number(options.index) || 0, 0), images.length - 1);
  let zoom = 'fit';
  const dialog = el('dialog', 'pm-lightbox verify-lightbox');
  dialog.setAttribute('aria-label', options.title || '原型截图审阅');
  const image = el('img', 'pm-lightbox-image');
  const caption = el('p', 'pm-lightbox-caption');
  const counter = el('span', 'pm-lightbox-counter');
  const controls = el('div', 'pm-lightbox-zoom');
  const stage = el('div', 'pm-lightbox-stage');
  const canvas = el('div', 'pm-lightbox-canvas');
  canvas.append(image);
  stage.append(canvas);
  const buttons = new Map();
  for (const [value, text] of [['0.5', '50%'], ['1', '100%'], ['1.5', '150%'], ['fit', '适应屏幕']]) {
    const button = btn(text, () => { zoom = value; applyZoom(); }, 'pm-lightbox-zoom-button', null, text);
    button.dataset.zoom = value;
    buttons.set(value, button);
    controls.append(button);
  }
  const prev = btn('← 上一张', () => go(index - 1), 'button secondary pm-lightbox-prev');
  const next = btn('下一张 →', () => go(index + 1), 'button secondary pm-lightbox-next');
  const close = btn('关闭', () => closeOwn(), 'button secondary pm-lightbox-close');
  const footer = el('div', 'pm-lightbox-actions');
  if (options.onApprove) footer.append(btn('通过', () => options.onApprove(images[index]), 'button pm-lightbox-approve'));
  if (options.onReject) footer.append(btn('有问题，提意见', () => options.onReject(images[index]), 'button secondary pm-lightbox-reject'));
  if (options.onEdit) footer.append(btn('在画布中微调（0-Token 精修）', () => options.onEdit(images[index]), 'button secondary pm-lightbox-edit'));

  function applyZoom() {
    for (const [value, button] of buttons) {
      button.classList.toggle('active', value === zoom);
      button.setAttribute('aria-pressed', value === zoom);
    }
    // 缩放按图片实际宽度设置：放大后超出舞台可以滚动查看，而不是被裁掉。
    const scale = zoom === 'fit' ? fitScale() : Number(zoom);
    image.style.maxWidth = 'none';
    image.style.maxHeight = 'none';
    image.style.transform = 'none';
    if (image.naturalWidth) image.style.width = Math.max(1, Math.round(image.naturalWidth * scale)) + 'px';
    else image.style.maxWidth = '100%';
  }
  function fitScale() {
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height) return 1;
    return Math.max(0.05, Math.min(1, (stage.clientWidth - 4) / width, (stage.clientHeight - 24) / height));
  }
  function onResize() {
    if (zoom === 'fit') applyZoom();
  }
  image.addEventListener('load', applyZoom);
  window.addEventListener('resize', onResize);
  function show() {
    const item = images[index];
    image.src = item.src;
    image.alt = item.alt || item.caption || '原型截图';
    caption.textContent = item.caption || item.alt || '';
    counter.textContent = `${index + 1} / ${images.length}`;
    prev.disabled = images.length < 2;
    next.disabled = images.length < 2;
    zoom = 'fit';
    applyZoom();
  }
  function go(nextIndex) {
    if (images.length < 2) return;
    index = (nextIndex + images.length) % images.length;
    show();
  }
  function onKey(event) {
    if (!dialog.open) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); go(index - 1); }
    if (event.key === 'ArrowRight') { event.preventDefault(); go(index + 1); }
    if (event.key === 'Escape') { event.preventDefault(); closeOwn(); }
  }
  function onWheel(event) {
    event.preventDefault();
    const order = ['0.5', '1', '1.5'];
    if (zoom === 'fit') zoom = '1';
    let at = order.indexOf(zoom);
    if (at < 0) at = 1;
    zoom = order[Math.max(0, Math.min(order.length - 1, at + (event.deltaY < 0 ? 1 : -1)))];
    applyZoom();
  }
  let closed = false;
  function closeOwn() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    if (dialog.open) dialog.close();
    dialog.remove();
    if (active?.dialog === dialog) active = null;
    options.onClose?.();
  }
  dialog.append(
    el('div', 'pm-lightbox-head',
      el('strong', '', options.title || '原型截图审阅'),
      el('div', 'pm-lightbox-nav', prev, counter, next, close),
    ),
    controls,
    stage,
    caption,
    footer,
  );
  dialog.addEventListener('close', closeOwn);
  dialog.addEventListener('wheel', (event) => { event.preventDefault(); onWheel(event); }, { passive: false });
  document.addEventListener('keydown', onKey);
  document.body.append(dialog);
  dialog.showModal();
  show();
  active = { dialog, close: closeOwn };
  return dialog;
}
