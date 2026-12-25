#!/usr/bin/env node
// v5.1 WP0-A：运行态 Demo / 前端快照抓取。
// 仅允许回环 URL；所有输出严格位于 --root 内部且拒绝符号链接逃逸。
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const MAX_ROUTES = 20;
const ROUTE_TIMEOUT_MS = 20000;

function output(value, code = 0) {
  console.log(JSON.stringify(value, null, 2));
  process.exitCode = code;
}

function unavailable(hint) {
  output({ ok: false, code: 'CAPTURE_UNAVAILABLE', hint }, 1);
}

function isLoopbackUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(url.hostname);
  } catch {
    return false;
  }
}

/** 解析并校验工作区内的相对/绝对路径；逐级拒绝符号链接。 */
async function resolveInside(root, relative) {
  const canonicalRoot = await fs.realpath(root);
  const target = path.isAbsolute(relative)
    ? path.resolve(relative)
    : path.resolve(canonicalRoot, relative);
  const rel = path.relative(canonicalRoot, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('输出目录必须位于工作区根内部');
  let probe = canonicalRoot;
  for (const part of rel.split(path.sep).filter(Boolean)) {
    probe = path.join(probe, part);
    try {
      const stat = await fs.lstat(probe);
      if (stat.isSymbolicLink()) throw new Error('输出路径不能包含符号链接');
    } catch (error) {
      if (error?.code === 'ENOENT') break;
      throw error;
    }
  }
  return target;
}

function slugFor(route) {
  let pathname = route;
  try {
    pathname = new URL(route, 'http://localhost').pathname;
  } catch {
    /* 保留原始路由字符串 */
  }
  const slug = pathname
    .split('/')
    .filter(Boolean)
    .join('-')
    .replace(/[^A-Za-z0-9_\u4e00-\u9fa5-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
  return slug || 'index';
}

function withTimeout(promise, milliseconds, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), milliseconds);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function collectTokens(page) {
  return page.evaluate(() => {
    const maps = { colors: new Map(), backgrounds: new Map(), fonts: new Map(), font_sizes: new Map(), radii: new Map(), spacing: new Map() };
    const bump = (map, value) => {
      if (!value) return;
      const key = String(value).trim();
      if (!key || ['none', 'normal', '0px', 'rgba(0, 0, 0, 0)', 'transparent'].includes(key)) return;
      map.set(key, (map.get(key) || 0) + 1);
    };
    for (const node of document.querySelectorAll('body *')) {
      if (!(node instanceof Element)) continue;
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      bump(maps.colors, style.color);
      bump(maps.backgrounds, style.backgroundColor);
      bump(maps.fonts, style.fontFamily);
      bump(maps.font_sizes, style.fontSize);
      bump(maps.radii, style.borderRadius);
      const padding = [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].join(' ');
      if (!/^0(px)?( 0(px)?){3}$/.test(padding)) bump(maps.spacing, padding);
      if (style.gap && style.gap !== 'normal' && style.gap !== '0px') bump(maps.spacing, 'gap ' + style.gap);
    }
    return Object.fromEntries(Object.entries(maps).map(([key, map]) => [key, [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 24).map(([value, count]) => ({ value, count }))]));
  });
}

async function snapshotHtml(page) {
  return page.evaluate(() => {
    const clone = document.documentElement.cloneNode(true);
    const original = [...document.querySelectorAll('*')];
    const copy = [...clone.querySelectorAll('*')];
    const keys = ['display', 'color', 'background-color', 'font-family', 'font-size', 'font-weight', 'line-height', 'border-radius', 'padding', 'gap'];
    for (let index = 0; index < original.length && index < copy.length && index < 400; index++) {
      const computed = getComputedStyle(original[index]);
      const declaration = keys
        .map((key) => `${key}:${computed.getPropertyValue(key)}`)
        .filter((part) => !part.endsWith(':'))
        .join(';');
      if (declaration) {
        const existing = copy[index].getAttribute('style') || '';
        copy[index].setAttribute('style', existing ? `${existing};${declaration}` : declaration);
      }
    }
    clone.querySelectorAll('script, noscript, iframe, [data-pm-runtime], [data-runtime], [data-reactroot]').forEach((node) => node.remove());
    for (const element of clone.querySelectorAll('*')) {
      for (const attribute of [...element.attributes]) if (/^on/i.test(attribute.name)) element.removeAttribute(attribute.name);
      if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') {
        element.removeAttribute('value');
        element.textContent = '';
      }
    }
    return '<!doctype html>\n' + clone.outerHTML;
  });
}

function mergeTokens(total, pageTokens) {
  for (const [key, rows] of Object.entries(pageTokens || {})) {
    total[key] ??= new Map();
    for (const row of rows) total[key].set(row.value, (total[key].get(row.value) || 0) + row.count);
  }
}

function serialiseTokens(total) {
  return Object.fromEntries(Object.entries(total).map(([key, map]) => [key, [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 32).map(([value, count]) => ({ value, count }))]));
}

async function mergeCanvas(root, canvasDir, pages, viewport) {
  await fs.mkdir(canvasDir, { recursive: true });
  for (const page of pages) {
    if (!page.slug || page.error) continue;
    await fs.copyFile(path.join(page.outDir, page.html), path.join(canvasDir, page.slug + '.html'));
  }
  const canvasFile = path.join(canvasDir, 'canvas.json');
  let canvas = { version: 1, pages: [], links: [] };
  try {
    const existing = JSON.parse(await fs.readFile(canvasFile, 'utf8'));
    if (existing?.version === 1 && Array.isArray(existing.pages)) {
      canvas = { version: 1, title: existing.title || '抓取快照画布', pages: existing.pages, links: Array.isArray(existing.links) ? existing.links : [] };
    }
  } catch {
    /* 无旧 canvas.json 时新建 */
  }
  for (const page of pages) {
    if (!page.slug || page.error) continue;
    const file = page.slug + '.html';
    if (!canvas.pages.some((entry) => entry?.file === file)) {
      canvas.pages.push({
        file,
        title: String(page.title || file).slice(0, 120),
        size: [viewport.width, viewport.height],
      });
    }
  }
  await fs.writeFile(canvasFile, JSON.stringify(canvas, null, 2));
}

async function main() {
  const { values } = parseArgs({
    options: {
      root: { type: 'string' },
      url: { type: 'string' },
      routes: { type: 'string' },
      out: { type: 'string' },
      viewport: { type: 'string', default: '1920x1080' },
      'to-canvas': { type: 'string' },
      playwright: { type: 'string' },
      channel: { type: 'string' },
    },
  });
  if (!values.root || !values.url || !values.out) {
    output({ ok: false, code: 'INVALID_INPUT', hint: '需要 --root、--url 与 --out' }, 1);
    return;
  }
  if (!isLoopbackUrl(values.url)) {
    output({ ok: false, code: 'URL_REJECTED', hint: '--url 仅允许本机回环地址（http://127.0.0.1 或 http://localhost）' }, 1);
    return;
  }
  const viewportMatch = /^(\d{2,5})x(\d{2,5})$/i.exec(values.viewport.trim());
  if (!viewportMatch) {
    output({ ok: false, code: 'INVALID_VIEWPORT', hint: '--viewport 使用 1920x1080 格式' }, 1);
    return;
  }
  const viewport = { width: Number(viewportMatch[1]), height: Number(viewportMatch[2]) };
  let routes = (values.routes || '/').split(',').map((route) => route.trim()).filter(Boolean);
  if (!routes.length) routes = ['/'];
  if (routes.length > MAX_ROUTES) {
    output({ ok: false, code: 'TOO_MANY_ROUTES', hint: `一次最多抓取 ${MAX_ROUTES} 页` }, 1);
    return;
  }
  let outDir;
  let canvasDir = null;
  try {
    outDir = await resolveInside(values.root, values.out);
    if (values['to-canvas']) canvasDir = await resolveInside(values.root, values['to-canvas']);
  } catch (error) {
    output({ ok: false, code: 'PATH_REJECTED', hint: error.message }, 1);
    return;
  }
  let chromium;
  try {
    const loader = createRequire(path.join(await fs.realpath(values.root), 'package.json'));
    ({ chromium } = loader(values.playwright || process.env.PM_STUDIO_PLAYWRIGHT || 'playwright'));
  } catch (error) {
    unavailable('未找到 Playwright：设置 PM_STUDIO_PLAYWRIGHT 指向本机 playwright 模块目录后重试');
    return;
  }
  await fs.mkdir(path.join(outDir, 'screenshots'), { recursive: true });
  await fs.mkdir(path.join(outDir, 'pages'), { recursive: true });
  const channel = values.channel || process.env.PM_STUDIO_BROWSER || '';
  let browser;
  try {
    browser = await chromium.launch({ headless: true, ...(channel && channel !== 'chromium' ? { channel } : {}) });
  } catch (error) {
    output({ ok: false, code: 'CAPTURE_UNAVAILABLE', hint: `无法启动浏览器：${error.message}` }, 1);
    return;
  }
  const base = new URL(values.url);
  const pages = [];
  const tokensTotal = {};
  const usedSlugs = new Set();
  try {
    for (const route of routes) {
      let target;
      try {
        target = new URL(route, base).href;
      } catch {
        pages.push({ route, error: '路由无法解析' });
        continue;
      }
      if (!isLoopbackUrl(target) || new URL(target).origin !== base.origin) {
        pages.push({ route, error: '路由必须与 --url 同源且位于回环地址' });
        continue;
      }
      let slug = slugFor(route);
      let suffix = 2;
      while (usedSlugs.has(slug)) slug = `${slugFor(route)}-${suffix++}`;
      usedSlugs.add(slug);
      const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      try {
        await withTimeout(
          (async () => {
            await page.goto(target, { waitUntil: 'load', timeout: 15000 });
            await page.waitForTimeout(150);
            const title = await page.title();
            await page.screenshot({ path: path.join(outDir, 'screenshots', slug + '.png'), fullPage: true });
            const html = await snapshotHtml(page);
            const htmlPath = path.join(outDir, 'pages', slug + '.html');
            await fs.writeFile(htmlPath, html);
            const tokens = await collectTokens(page);
            mergeTokens(tokensTotal, tokens);
            pages.push({
              route,
              url: target,
              slug,
              title,
              screenshot: `screenshots/${slug}.png`,
              html: `pages/${slug}.html`,
              html_bytes: Buffer.byteLength(html),
              tokens,
              outDir,
            });
          })(),
          ROUTE_TIMEOUT_MS,
          `路由抓取超过 ${ROUTE_TIMEOUT_MS}ms 上限`,
        );
      } catch (error) {
        pages.push({ route, error: error.message });
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
  const failures = pages.filter((page) => page.error);
  if (canvasDir) await mergeCanvas(values.root, canvasDir, pages, viewport);
  const tokensFile = path.join(outDir, 'tokens.json');
  const tokens = serialiseTokens(tokensTotal);
  await fs.writeFile(tokensFile, JSON.stringify({ schema_version: 1, generated_at: new Date().toISOString(), viewport, tokens }, null, 2));
  const manifest = {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    source_url: values.url,
    viewport,
    routes,
    pages: pages.map(({ outDir: _outDir, ...rest }) => rest),
    tokens: 'tokens.json',
    ...(canvasDir ? { canvas_dir: path.relative(await fs.realpath(values.root), canvasDir).split(path.sep).join('/') } : {}),
  };
  const manifestFile = path.join(outDir, 'capture-manifest.json');
  await fs.writeFile(manifestFile, JSON.stringify(manifest, null, 2));
  output({
    ok: failures.length === 0,
    manifest: path.relative(await fs.realpath(values.root), manifestFile).split(path.sep).join('/'),
    pages: pages.filter((page) => !page.error).length,
    failures: failures.map((page) => ({ route: page.route, error: page.error })),
    tokens: 'tokens.json',
    ...(canvasDir ? { canvas_dir: manifest.canvas_dir } : {}),
  }, failures.length ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => output({ ok: false, code: 'CAPTURE_FAILED', hint: error.message }, 1));
}
