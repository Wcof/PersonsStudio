import test from 'node:test';
import { projectStatus } from '../src/studio/status.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { spawn, spawnSync } from 'node:child_process';
import { FALLBACK_PROJECT_TABS, projectTabs, engineViews } from '../src/studio/slots.mjs';
import { handoffRequestId, handoffPrompt } from '../src/studio/handoff_bar.mjs';
import { resolveBoardForSection, screenshotForBoard } from '../src/studio/prd_view.mjs';
import { layoutMermaid, parseMermaid } from '../src/studio/mermaid_lite.mjs';
import { confidenceOf, domainOf, parseDecisionOptions, parseResearchRecord } from '../src/studio/discovery_view.mjs';
import { normalizeDecisionEntry, partitionDecisionEntries, levelBadge, shouldEnqueueCartOnAnswer, impactScopeText, answerDisplayText, parseDecisionOptions as parseDecisionOptionsFromCards } from '../src/studio/decision_cards.mjs';
import { evidenceAsset } from '../src/studio/evidence_asset.mjs';
import { deliveryLabel, reviewStatsFor } from '../src/studio/verify_model.mjs';
import { createPluginEnabledCache } from '../src/studio/plugin_cache.mjs';
import { onboardingPreviewText } from '../src/studio/onboarding_dialog.mjs';
import { bin, repo, write, call, install, start, fixtures } from './project_studio_fixture.mjs';

const agentRepo = process.env.PM_AGENT_DIR || path.resolve(repo, '../Agent/PM');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('v4.6 WP0: pluginEnabled cache dedupes concurrent reads, expires in 5s and invalidates', async () => {
  let clock = 1000;
  let calls = 0;
  let resolveLoad;
  const cache = createPluginEnabledCache(
    () => { calls++; return new Promise((resolve) => { resolveLoad = resolve; }); },
    { ttlMs: 5000, now: () => clock },
  );
  const first = cache.get('pm-prototypes');
  const second = cache.get('pm-prototypes');
  assert.equal(calls, 1);
  resolveLoad({ plugins: [{ id: 'pm-prototypes', enabled: true }] });
  assert.equal(await first, true);
  assert.equal(await second, true);
  clock += 1000;
  assert.equal(await cache.get('pm-prototypes'), true);
  assert.equal(calls, 1);
  cache.invalidate();
  const afterInvalidate = cache.get('pm-prototypes');
  assert.equal(calls, 2);
  resolveLoad({ plugins: [{ id: 'pm-prototypes', enabled: false }] });
  assert.equal(await afterInvalidate, false);
  cache.update({ plugins: [{ id: 'pm-prototypes', enabled: true }] });
  assert.equal(await cache.get('pm-prototypes'), true);
  assert.equal(calls, 2);
  clock += 5001;
  const expired = cache.get('pm-prototypes');
  assert.equal(calls, 3);
  resolveLoad({ plugins: [{ id: 'pm-prototypes', enabled: true }] });
  assert.equal(await expired, true);
});

test('v4.6 WP0: PRD open uses one doc_bundle request instead of serial doc_read calls', async (t) => {
  const { studio, root, post } = await start(t);
  install(root, '聚合读取测试');
  fs.mkdirSync(path.join(root, 'pm/artifacts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'pm/artifacts/prd.md'), '# 聚合读取\n\n## 背景\n\n这是一次读取。\n');
  const loaded = await post('open', { path: root });
  const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
  const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10000);
  const requests = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/')) requests.push(url.pathname);
  });
  await page.goto(studio + '#open=' + loaded.key);
  await page.locator('.project-name').filter({ hasText: '聚合读取测试' }).waitFor();
  requests.length = 0;
  await page.getByRole('button', { name: '文档', exact: true }).click();
  await page.locator('.prd-view[data-loaded="true"]').waitFor();
  assert.equal(requests.filter((name) => name === '/api/doc_bundle').length, 1);
  assert.equal(requests.filter((name) => name === '/api/doc_read').length, 0);
});

test('v4.6 WP3: research markdown, business/UI filters and M1 reference upload gallery', { timeout: 120000 }, async (t) => {
  const { studio, root, post } = await start(t);
  install(root, '调研图片项目');
  const record = (id, title, sourceKind, status, body, extra = {}) => ({
    schema_version: 1,
    id,
    title,
    kind: 'source',
    status,
    source_refs: [],
    relations: [],
    rationale: '',
    revisit_when: null,
    source: { kind: sourceKind, locator: 'https://example.test/' + id, captured_at: '2026-06-01', published_at: null, access_status: 'obtained' },
    body,
    ...extra,
  });
  const rev = call(root, 'project_open', {}).revision;
  call(root, 'changes_prepare', {
    operation_id: 'wp3-discovery', expected_revision: rev, reason: 'WP3 调研图片测试', artifacts: [],
    records: [
      record('rec-business', '用户原话：工作日可预约', 'user_statement', 'accepted', '用户确认工作日可预约。'),
      record('rec-ui', '组件规范：按钮与配色', 'project_document', 'accepted',
        '## 调研对象\n**Design System** 的 `Token` 体系\n\n## 核心结论\n- **复用** 现有按钮组件\n- 用 `var(--accent)` 表达主色\n\n## 本次做法\n**复用**：复用现有设计系统并只改配色\n', { domain: 'ui' }),
      record('rec-ui-legacy', 'Carbon Design System 组件规范', 'project_document', 'accepted', '样式参考：保持密度与排版一致。'),
      record('rec-infer', '模型推断：高峰时段加价', 'model_inference', 'proposed', '基于历史流量的推断。'),
    ],
  });
  call(root, 'changes_apply', { operation_id: 'wp3-discovery-apply', expected_revision: rev, input: { id: 'wp3-discovery' } });
  assert.equal(domainOf({ title: 'Carbon Design System 组件规范', body: '样式' }), 'ui');
  assert.equal(domainOf({ title: '用户原话：工作日可预约', body: '业务规则' }), 'business');
  const loaded = await post('open', { path: root });
  const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
  const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(studio + '#open=' + loaded.key);
  await page.locator('.project-name').filter({ hasText: '调研图片项目' }).waitFor();
  await page.getByRole('button', { name: '调研', exact: true }).click();
  await page.locator('.discovery-cards').waitFor();
  assert.deepEqual(await page.locator('.discovery-filter').allInnerTexts(), ['全部', '业务调研 (2)', 'UI 与样式 (2)', '待拍板 (1)']);
  assert.equal(await page.locator('.discovery-card[data-record-id="rec-ui"] .discovery-domain').innerText(), 'UI 样式');
  assert.equal(await page.locator('.discovery-card[data-record-id="rec-business"] .discovery-domain').innerText(), '业务');
  const uiCard = page.locator('.discovery-card[data-record-id="rec-ui"]');
  assert.equal((await uiCard.innerText()).includes('**'), false, '调研 Markdown 不得裸露星号');
  assert.ok((await uiCard.locator('.discovery-conclusions strong').count()) >= 1);
  await page.locator('.discovery-filter').filter({ hasText: 'UI 与样式 (2)' }).click();
  assert.equal(await page.locator('.discovery-card').count(), 2);
  await page.locator('.discovery-filter').filter({ hasText: '业务调研 (2)' }).click();
  assert.equal(await page.locator('.discovery-card').count(), 2);
  await page.locator('.discovery-filter').filter({ hasText: '全部' }).click();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  await uiCard.locator('.discovery-upload-input').setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: png });
  await uiCard.locator('.discovery-asset-open img').waitFor();
  await page.waitForFunction(() => document.querySelector('.discovery-card[data-record-id="rec-ui"] .discovery-asset-open img')?.naturalWidth > 0);
  const uploaded = call(root, 'context_read', { id: 'rec-ui' }).record.assets;
  assert.equal(uploaded.length, 1);
  assert.match(uploaded[0], /^pm\/sources\/assets\/rec-ui\/.+\.png$/);
  assert.ok(fs.existsSync(path.join(root, uploaded[0])));
  await uiCard.locator('.discovery-asset-open').click();
  await page.locator('.pm-lightbox[open]').waitFor();
  assert.match(await page.locator('.pm-lightbox').innerText(), /调研参考图/);
  await page.locator('.pm-lightbox-close').click();
  await uiCard.locator('.discovery-asset-remove').click();
  await page.waitForFunction(() => !document.querySelector('.discovery-card[data-record-id="rec-ui"] .discovery-asset-open'));
  assert.equal(call(root, 'context_read', { id: 'rec-ui' }).record.assets, undefined);
  assert.equal(fs.existsSync(path.join(root, uploaded[0])), false);
  await assert.rejects(() => post('source_asset_upload', { key: loaded.key, record_id: 'rec-ui', filename: 'evil.svg', data: png.toString('base64') }), /SVG|参考图|INVALID_ASSET/);
  assert.deepEqual(errors, []);
});

test('v4.6 WP6: cold-start overview shows dual-path guidance and generates host instructions', { timeout: 60000 }, async (t) => {
  const { studio, root, post } = await start(t);
  install(root, '冷启动空项目');
  const loaded = await post('open', { path: root });
  const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
  const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(studio + '#open=' + loaded.key);
  await page.locator('.project-name').filter({ hasText: '冷启动空项目' }).waitFor();
  const card = page.locator('.overview-coldstart');
  await card.waitFor();
  assert.match(await card.innerText(), /路径 A/);
  assert.match(await card.innerText(), /路径 B/);
  assert.match(await card.innerText(), /5 分钟轻量扫描并建立现状档案/);
  assert.equal((await card.innerText()).includes('project_adopt_scan'), false);
  await card.locator('.overview-coldstart-new .overview-cold-input').fill('做一个团队请假应用');
  assert.match(await card.locator('.overview-coldstart-new .overview-coldstart-instruction').inputValue(), /团队请假应用/);
  assert.match(await card.locator('.overview-coldstart-new .overview-coldstart-instruction').inputValue(), /从 0 到 1/);
  await card.locator('.overview-coldstart-copy-a').click();
  await page.locator('.overview-notice').waitFor();
  await card.locator('.overview-coldstart-adopt .overview-cold-input').fill('legacy-web');
  assert.match(await card.locator('.overview-coldstart-adopt .overview-coldstart-instruction').inputValue(), /project_adopt_scan/);
  assert.match(await card.locator('.overview-coldstart-adopt .overview-coldstart-instruction').inputValue(), /legacy-web/);
  await card.locator('.overview-coldstart-copy-b').click();
  assert.deepEqual(errors, []);
});

test('v4.2 WP1: four human tabs stay in project-tab and engine views are separated', () => {
  assert.deepEqual(
    FALLBACK_PROJECT_TABS.map((tab) => tab.title),
    ['概览', '调研', '清单', '流程', '文档', '原型', '验收'],
  );
  const plugins = [
    {
      id: 'builtin',
      enabled: true,
      contributes: {
        views: [
          { id: 'tasks', title: '引擎任务', slot: 'project-engine', entry: 'builtin:pm-tasks', order: 90 },
          { id: 'docs', title: '文档', slot: 'project-tab', entry: 'builtin:pm-documents', order: 20 },
          { id: 'discovery', title: '调研', slot: 'project-tab', entry: 'builtin:pm-discovery', order: 10 },
        ],
      },
    },
  ];
  assert.deepEqual(projectTabs(plugins).map((tab) => tab.title), ['调研', '文档']);
  assert.deepEqual(engineViews(plugins).map((tab) => tab.page), ['tasks']);
  assert.equal(handoffRequestId({ request: { id: 'req-a' } }), 'req-a');
  assert.equal(handoffRequestId({ id: 'req-b' }), 'req-b');
  assert.match(handoffPrompt('req-a', '文档 · 预约'), /workbench_requests.*req-a.*文档 · 预约/);
});

test('v4.2 WP2: section resolves to board by explicit binding, title match, rule page, or public chapter', () => {
  const board = (id, file, title, group = '现场端') => ({ id, file, title, group, state: null });
  const data = {
    designs: [
      {
        dir: 'pm/artifacts/proto',
        title: '作业看护',
        boards: [
          board('map-view.html', 'map-view.html', '作业看护地图'),
          board('confirm-view.html', 'confirm-view.html', '现场确认画板'),
          board('dashboard.html', 'dashboard.html', '驾驶舱总览'),
        ],
      },
    ],
    artifacts: [
      {
        cases: [
          {
            covers: ['rule:R01', 'page:confirm-view.html'],
            steps: [{ action: 'open', page: 'confirm-view.html' }],
          },
        ],
        pages: {},
      },
    ],
  };
  const explicit = resolveBoardForSection(
    { title: '地图页', content: '<!-- pm:board=map-view.html -->' },
    data,
  );
  assert.equal(explicit.reason, 'explicit');
  assert.equal(explicit.board.file, 'map-view.html');
  assert.equal(resolveBoardForSection({ title: '驾驶舱总览', content: '' }, data).reason, 'title');
  const byRule = resolveBoardForSection(
    { title: '家长确认规则', anchor: 'R01', is_rule: true, explicit: true, content: '' },
    data,
  );
  assert.equal(byRule.reason, 'rule');
  assert.equal(byRule.board.file, 'confirm-view.html');
  assert.equal(resolveBoardForSection({ title: '背景与目标', content: '' }, data), null);
});

test('v4.2 WP3: confidence groups classify by source type before status', () => {
  assert.equal(confidenceOf({ source: { kind: 'model_inference' }, status: 'accepted' }), 'inference');
  assert.equal(confidenceOf({ source: { kind: 'external_observation' }, status: 'accepted' }), 'external');
  assert.equal(confidenceOf({ source: { kind: 'user_statement' }, status: 'proposed' }), 'confirmed');
  assert.equal(confidenceOf({ kind: 'decision', status: 'accepted' }), 'confirmed');
  assert.equal(confidenceOf({ source: { kind: 'something_else' }, status: 'proposed' }), 'other');
});

test('v4.2 WP2 fix: cyclic Mermaid layouts terminate with back edges (demo 7.1 and two-way loop)', () => {
  const demo71 = `stateDiagram-v2
    [*] --> 待处理
    待处理 --> 前往等待点: 调度成功/抢占成功
    待处理 --> 已终止: 无资源超时/人工取消
    前往等待点 --> 等待接应: 抵达等待点并停稳
    前往等待点 --> 失败: 导航不可达
    等待接应 --> 引导跟随建图中: 接应人唤醒引导模式
    等待接应 --> 已暂停: 接应超时/人工暂停
    引导跟随建图中 --> 待确认看护点位: 抵达 B 区/引导结束
    引导跟随建图中 --> 已暂停: 暂停引导
    引导跟随建图中 --> 失败: 建图失败且不可继续
    待确认看护点位 --> 看护中: 点位与路线确认
    看护中 --> 看护中: 循环导航/暂停继续
    看护中 --> 返航中: 作业票结束/人工结束/低电(P1)
    看护中 --> 已暂停: 人工接管
    看护中 --> 失败: 导航失败不可恢复
    返航中 --> 已完成: 抵达充电点并开始充电
    返航中 --> 失败: 路径不可达且人工接管失败
    已暂停 --> 前往等待点: 恢复（保护期规则）
    已暂停 --> 已终止: 人工终止
    失败 --> 已终止: 人工确认终止
    已完成 --> [*]
    已终止 --> [*]`;
  const twoWay = `stateDiagram-v2
    [*] --> 甲
    甲 --> 乙: 去
    乙 --> 甲: 回
    乙 --> 乙: 自环
    乙 --> [*]`;
  for (const source of [demo71, twoWay]) {
    const started = performance.now();
    const layout = layoutMermaid(source);
    const elapsed = performance.now() - started;
    assert.ok(layout, '含环的 stateDiagram 必须仍被支持');
    assert.ok(layout.nodeCount > 3);
    assert.ok(layout.backEdgeCount > 0, '应识别至少一条回边');
    assert.ok(elapsed < 1000, `cyclic layout took ${elapsed}ms`);
    assert.ok(layout.width < 10000 && layout.height < 10000);
    assert.ok(layout.levels >= 2, '分层布局仍要跨多层，不能全部压到一层');
  }
});

test('v4.2 WP2 fix: screenshotForBoard follows artifact.pages to migrated .evidence / visual-evidence thumbnails', () => {
  const design = { dir: 'pm/artifacts/proto' };
  const board = { id: 'map-view.html', file: 'map-view.html', title: '作业看护地图' };
  const hash = (c) => c.repeat(64);
  const external = {
    id: 'proto-a',
    pages: { 'map-view': 'pm/artifacts/proto/map-view.html' },
    screenshots: [['pm/artifacts/visual-evidence-4-1/map-view-desktop.png', hash('a')]],
  };
  assert.deepEqual(screenshotForBoard(design, board, { artifacts: [external] }), {
    path: 'pm/artifacts/visual-evidence-4-1/map-view-desktop.png',
    hash: hash('a'),
  });
  const evidence = {
    id: 'proto-a',
    pages: { 'map-view': 'pm/artifacts/proto/map-view.html' },
    screenshots: [['pm/artifacts/.evidence/proto/map-view-desktop.png', hash('b')]],
  };
  assert.deepEqual(screenshotForBoard(design, board, { artifacts: [evidence] }), {
    path: 'pm/artifacts/.evidence/proto/map-view-desktop.png',
    hash: hash('b'),
  });
  const fallback = screenshotForBoard(design, board, {
    artifacts: [{ id: 'other', pages: { x: 'pm/artifacts/other/x.html' }, screenshots: [['pm/artifacts/other/map-view-desktop.png', hash('c')]] }],
  });
  assert.equal(fallback?.hash, hash('c'), '未命中归属 artifact 时可回退其他 artifact');
});

test('v4.5 WP0: .evidence screenshot route accepts PNG and rejects traversal and other hidden dirs', async (t) => {
  const { studio, post, root } = await start(t);
  install(root);
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const shot = 'pm/artifacts/.evidence/proto-evidence/shot.png';
  fs.mkdirSync(path.dirname(path.join(root, shot)), { recursive: true });
  fs.writeFileSync(path.join(root, shot), png);
  fs.writeFileSync(path.join(root, 'pm/artifacts/proto-evidence.html'), '<!doctype html><title>证据页</title>');
  const invalid = [
    ['pm/artifacts/.git/escape.png', 'git'],
    ['pm/artifacts/.cache/cache.png', 'cache'],
    ['pm/artifacts/../outside.png', 'parent'],
  ];
  const digests = { [shot]: createHash('sha256').update(png).digest('hex') };
  write(
    path.join(root, 'pm/manifests/proto-evidence.json'),
    {
      schema_version: 1,
      id: 'proto-evidence',
      kind: 'prototype',
      path: 'pm/artifacts/proto-evidence.html',
      input_digests: {},
      artifact_digest: 'old',
      required_checks: [],
      prototype_pages: { home: 'pm/artifacts/proto-evidence.html' },
      reports: [
        {
          target_digest: 'old',
          executor: 'browser',
          check: 'visual',
          status: 'passed',
          evidence: [],
          limitations: [],
          evidence_digests: digests,
        },
      ],
    },
  );
  const { key, artifacts, warnings } = await post('open', { path: root });
  assert.ok(
    artifacts.some((artifact) => artifact.screenshots?.some(([name]) => name === shot)),
    JSON.stringify({ warnings, shots: artifacts.map((a) => [a.id, a.screenshots]) }),
  );
  const good = await fetch(studio + 'shot/' + key + '/' + digests[shot], {
    headers: { 'Sec-Fetch-Site': 'same-origin' },
  });
  assert.equal(good.status, 200, await good.clone().text());
  assert.equal(good.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await good.arrayBuffer()), png);
  for (const [name] of invalid) {
    assert.throws(() => evidenceAsset(root, name, 'pm'), name);
  }
});

test('v4.5 WP0: recent list drops .tmp residue while keeping real project paths', async (t) => {
  const { post, root, home } = await start(t);
  install(root);
  const tempRoot = path.join(repo, '.tmp', 'v45-wp0-recent-' + randomUUID());
  fs.mkdirSync(tempRoot, { recursive: true });
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  install(tempRoot, '临时夹具');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'recent.json'), JSON.stringify({ version: 1, paths: [tempRoot, root] }));
  const listing = await post('list');
  assert.deepEqual(listing.paths.map((p) => p.path), [root]);
  await post('open', { path: tempRoot });
  assert.deepEqual(read(path.join(home, 'recent.json')).paths, [root]);
});

test('v4.5 WP3: old research records are cleaned and structured decision options are parsed', () => {
  const old = {
    title: '外部实证：Ant Design Table 组件规范（结构化数据展示）',
    body: '经 web_fetch 实际打开 https://example.test/table（HTTP 200）。原文要点：表格用于结构化数据；支持排序与筛选；提供固定列。适配本产品：调度台采用固定操作列与状态徽标，避免装饰卡片。',
    rationale: '用于核对调度台列表模式。',
  };
  const parsed = parseResearchRecord(old);
  assert.match(parsed.subject, /Ant Design Table 组件规范/);
  assert.ok(parsed.conclusions.length >= 2);
  assert.equal(JSON.stringify([parsed.conclusions, parsed.approach]).includes('web_fetch'), false);
  assert.match(parsed.approach, /固定操作列/);
  const structured = parseResearchRecord({
    title: '调研',
    body: '## 调研对象\nAnt Design Table\n## 核心结论\n- 表头应支持排序\n- 行操作固定\n## 本次做法（复用/创新及理由）\n复用选择能力\n## 原始依据\n完整原文',
    rationale: '',
  });
  assert.equal(structured.subject, 'Ant Design Table');
  assert.equal(structured.conclusions.length, 2);
  assert.match(structured.approach, /复用选择能力/);
  const options = parseDecisionOptions({ body: '可选方案（方案 A / 方案 B）\n- 方案 A：保持单列布局，学习成本低\n- 方案 B：分成两栏，信息压缩\n推荐方案：方案 B。推荐理由：信息密度更高。' });
  assert.equal(options.length, 2);
  assert.equal(options.find((item) => item.recommended)?.value, 'B');
});

test('v5.0 WP0.1: decision-card 模板的括号推荐与无推荐兜底都由 parseDecisionOptions 正确解析', () => {
  const template = fs.readFileSync(
    path.join(agentRepo, '.agents/skills/pm-studio/references/templates/decision-card.md'),
    'utf8',
  );
  const parsed = parseDecisionOptions({ body: template });
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed.map((item) => item.value), ['A', 'B']);
  assert.equal(parsed[0].recommended, true);
  assert.equal(parsed[1].recommended, false);
  assert.ok(parsed[0].description.length > 0 && parsed[1].description.length > 0);

  // 括号标注优先于正文：描述里提到「方案 B」也不能把推荐改成 B。
  const disturb = parseDecisionOptions({
    body: '## 可选方案\n- 方案 A（推荐）：比方案 B 更稳，学习成本低\n- 方案 B：信息密度更高\n',
  });
  assert.equal(disturb.find((item) => item.recommended)?.value, 'A');

  const missing = parseDecisionOptions({
    body: '## 可选方案\n- 方案 A：保留单列布局\n- 方案 B：分成两栏\n推荐方案：方案 C\n',
  });
  assert.equal(missing.length, 2);
  assert.equal(missing.some((item) => item.recommended), false);
});

test('v5.0 WP0.3: business-flow 模板的全部 mermaid 块都被 parseMermaid 与 layoutMermaid 原样支持', () => {
  const template = fs.readFileSync(
    path.join(agentRepo, '.agents/skills/pm-studio/references/templates/business-flow.md'),
    'utf8',
  );
  const blocks = [...template.matchAll(/```mermaid\s*\n([\s\S]*?)```/g)].map((match) => match[1].trim());
  assert.ok(blocks.length >= 2, `expected mermaid blocks, got ${blocks.length}`);
  const kinds = new Set();
  for (const code of blocks) {
    const parsed = parseMermaid(code);
    assert.equal(parsed.supported, true, code.slice(0, 80));
    assert.ok(['flowchart', 'state'].includes(parsed.kind), String(parsed.kind));
    kinds.add(parsed.kind);
    const layout = layoutMermaid(code);
    assert.ok(layout && layout.nodeCount > 0, code.slice(0, 80));
    assert.ok(layout.edgeCount > 0, code.slice(0, 80));
  }
  assert.deepEqual([...kinds].sort(), ['flowchart', 'state']);
  const flowText = fs.readFileSync(path.join(repo, 'src/studio/flows_view.mjs'), 'utf8');
  assert.ok(flowText.includes('sequenceDiagram'));
});

test('v5.0 WP1: sequenceDiagram 的 parseMermaid 与 layoutMermaid 支持参与者、箭头、Note 与分组', () => {
  const source = [
    'sequenceDiagram',
    '  participant U as 用户',
    '  actor S as 系统',
    '  U->>S: 提交申请',
    '  S-->>U: 返回结果',
    '  Note over S: 校验资料',
    '  loop 重试',
    '    U->S: 再次提交',
    '  end',
  ].join('\n');
  const parsed = parseMermaid(source);
  assert.equal(parsed.supported, true);
  assert.equal(parsed.kind, 'sequence');
  assert.deepEqual(parsed.participants.map((item) => item.label), ['用户', '系统']);
  assert.equal(parsed.participants[1].actor, true);
  assert.equal(parsed.messages.length, 3);
  assert.equal(parsed.notes.length, 1);
  assert.equal(parsed.groups.length, 1);
  const layout = layoutMermaid(source);
  assert.equal(layout.nodeCount, 2);
  assert.equal(layout.edgeCount, 3);
  assert.equal(layout.backEdgeCount, 0);
  assert.ok(layout.width > 0 && layout.height > 0);
  assert.equal(parseMermaid('sequenceDiagram\n  participant U as 用户').supported, false);
});

test('v5.0 WP1: 单一 activeView、overview 快捷打回与全站 handoffPrompt 的契约守卫', () => {
  const app = fs.readFileSync(path.join(repo, 'src/studio/app.mjs'), 'utf8');
  assert.match(app, /  activeView = null,/);
  assert.match(app, /function disposeActiveView\(\) \{\n  activeView\?\.dispose\?\.\(\);/);
  assert.equal(app.includes('prdViewInstance'), false);
  const overview = fs.readFileSync(path.join(repo, 'src/studio/overview_view.mjs'), 'utf8');
  assert.match(overview, /const REJECT_TAGS = \['布局\/间距不对'/);
  assert.match(overview, /function openRejectDialog\(artifact\)/);
  assert.match(overview, /kind: 'verify_reject'/);
  assert.match(overview, /tags: \[\.\.\.tags\]/);
  assert.equal(overview.includes(`comment: approve ? '概览页一键通过' : '需要修改'`), false);
  assert.match(handoffPrompt('req-x', '目标', { handoffFile: '.pm-studio/handoffs/h.md' }), /req-x.*\.pm-studio\/handoffs\/h\.md.*完整评审变更单/);
  const workbench = fs.readFileSync(path.join(repo, 'src/studio/workbench.mjs'), 'utf8');
  assert.equal(workbench.includes('action=claim'), false);
  assert.equal(workbench.includes('run_id=<你的 run id>'), false);
});

test('v5.0 WP1: runCoreInput 默认 30s 超时与 32MiB maxBuffer 均有终止与槽位释放守卫', () => {
  const source = fs.readFileSync(path.join(repo, 'src/studio/projects.mjs'), 'utf8');
  assert.match(source, /CORE_INPUT_LIMITS = \{ timeout: 30000, maxBuffer: 32 \* 1024 \* 1024 \}/);
  assert.match(source, /export function runCoreInput\(args, input, timeout = CORE_INPUT_LIMITS.timeout\)/);
  assert.match(source, /child\.kill\('SIGKILL'\)/);
  assert.match(source, /clearTimeout\(timer\)/);
  assert.match(source, /running\.delete\(child\)/);
  assert.match(source, /bytes > CORE_INPUT_LIMITS\.maxBuffer/);
});

test('v4.5 WP1: review cart projections add, read, pack handoff and reset doc baseline', async (t) => {
  const { post, root } = await start(t);
  install(root, '变更篮测试');
  const docPath = 'pm/artifacts/v45-cart.md';
  write(
    path.join(root, docPath),
    '# 变更篮 PRD\n\n## [R01] 审批顺序\n- **status**: decided\n- **source_refs**: rec-1\n- **actor**: 审批人\n- **precondition**: 有待审批单\n- **decision**: 先主管审批\n- **effect**: 流转到下一节点\n- **failure**: 驳回则退回\n',
  );
  const loaded = await post('open', { path: root });
  const firstDiff = await post('studio-doc-diff', { key: loaded.key, path: docPath });
  assert.equal(firstDiff.baseline_created, true);
  await post('doc_edit', { key: loaded.key, path: docPath, action: 'replace_section', anchor: 'R01', content: '- **status**: decided\n- **source_refs**: rec-1\n- **actor**: 审批人\n- **precondition**: 有待审批单\n- **decision**: 先主管审批，再财务复核\n- **effect**: 流转到下一节点\n- **failure**: 驳回则退回', owner: 'human' });
  await post('review_cart_add', { key: loaded.key, kind: 'prd_comment', title: '批注：审批顺序', summary: '需要补充代理审批场景', doc_path: docPath, anchor: 'R01' });
  await post('review_cart_add', { key: loaded.key, kind: 'decision_choice', title: '已拍板：审批顺序', summary: '采用两级审批', rationale: '控制风险' });
  await post('review_cart_add', { key: loaded.key, kind: 'prototype_note', title: '标注：审批状态', summary: '状态徽标需加粗', board: 'approval.html' });
  await post('review_cart_add', { key: loaded.key, kind: 'verify_reject', title: '验收修改意见：审批顺序', summary: '缺少驳回态', tags: ['缺少交互状态'], rule_id: 'R01' });
  await post('review_cart_add', { key: loaded.key, kind: 'decision_choice', action: 'research', title: '待补研：代理审批', summary: '缺代审批场景' });
  const cart = await post('review_cart_read', { key: loaded.key });
  assert.equal(cart.count, 6);
  assert.ok(cart.groups.some((group) => group.label === 'PRD 改动与批注' && group.items.some((item) => item.kind === 'prd_diff')));
  assert.ok(cart.groups.some((group) => group.label === '待补研问题'));
  const ids = cart.items.map((item) => item.id);
  const beforeRequests = call(root, 'workbench_requests', { action: 'list', scope: 'project' }).requests.length;
  const packed = await post('review_cart_pack', { key: loaded.key, ids });
  assert.ok(packed.request?.id);
  assert.match(packed.handoff_file, /^\.pm-studio\/handoffs\/handoff-.+\.md$/);
  assert.match(packed.prompt, /workbench_requests/);
  const handoff = fs.readFileSync(path.join(root, packed.handoff_file), 'utf8');
  assert.match(handoff, /已拍板决策/);
  assert.match(handoff, /PRD 改动与批注/);
  assert.match(handoff, /原型标注/);
  assert.match(handoff, /验收修改意见/);
  assert.match(handoff, /待补研问题/);
  assert.match(handoff, /diff/);
  const requests = call(root, 'workbench_requests', { action: 'list', scope: 'project' }).requests;
  assert.equal(requests.length, beforeRequests + 1);
  const request = requests.find((item) => item.id === packed.request.id);
  assert.equal(request.kind, 'workbench');
  assert.equal(request.source_plugin, 'pm-workbench');
  assert.equal(request.target.file, packed.handoff_file);
  assert.match(request.target.snippet, /评审变更篮/);
  assert.equal((await post('studio-doc-diff', { key: loaded.key, path: docPath })).has_diff, false);
  assert.equal((await post('review_cart_read', { key: loaded.key })).count, 0);
});

function digest(root) {
  const h = createHash('sha256');
  for (const name of fs.readdirSync(root, { recursive: true }).sort()) {
    h.update(name);
    const file = path.join(root, name);
    if (fs.statSync(file).isFile()) h.update(fs.readFileSync(file));
  }
  return h.digest('hex');
}

function discussion(root, revision, goal = '讨论预约范围') {
  const id = 'req-' + randomUUID();
  call(root, 'task_start', {
    expected_revision: revision,
    operation_id: 'start-' + randomUUID(),
    input: {
      id,
      contract: {
        goal,
        interaction: 'discuss',
        scope: 'project',
        strategy: 'model_first',
        artifacts: [],
        acceptance: ['明确时区', '明确用户角色'],
        parent_id: null,
        authorization_basis: '用户在宿主中提出预约讨论',
      },
    },
  });
  return id;
}

test('running workspace survives removal and replacement of the launch binary', async (t) => {
  const { post, root, other, launcher } = await start(t, true);
  install(root);
  install(other, '第二个项目', 'demo');
  const { key, revision } = await post('open', { path: root });
  const before = digest(root);
  fs.renameSync(launcher, launcher + '.old');
  assert.equal((await post('refresh', { key })).revision, revision);
  assert.equal(digest(root), before);
  fs.writeFileSync(launcher, 'replaced', { flag: 'wx' });
  await post('open', { path: other });
  assert.equal((await post('open', { path: root })).key, key);
  assert.equal(digest(root), before);
});

test('missing session executable reports a runtime problem and preserves the project', async (t) => {
  const { post, root, launcher } = await start(t, true);
  install(root);
  const { key } = await post('open', { path: root });
  const before = digest(root);
  const dir = path.dirname(launcher);
  const exeName = process.platform === 'win32' ? 'pm-studio.exe' : 'pm-studio';
  const session = fs.readdirSync(dir).find((name) => {
    if (!name.startsWith('persons-studio-') && !name.startsWith('pm-studio-')) return false;
    const candidate = path.join(dir, name);
    return (
      fs.statSync(candidate).isDirectory() &&
      fs.existsSync(path.join(candidate, exeName))
    );
  });
  assert.ok(session, '应存在独立运行期快照目录');
  const program = path.join(dir, session, exeName);
  fs.renameSync(program, program + '.old');
  assert.match((await post('refresh', { key }, 400)).error, /核心程序已丢失，请重新启动/);
  assert.equal(digest(root), before);
});

test(
  'home survives unavailable modules, list, project and refresh requests',
  { timeout: 40000 },
  async (t) => {
    const { studio, root, other, post } = await start(t);
    install(root, '第一个项目');
    install(other, '另一个项目');
    const loaded = await post('open', { path: root });
    await post('open', { path: other });
    const before = digest(root);
    const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 390, height: 840 } });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const button = (name) => page.getByRole('button', { name, exact: true });
    const home = page.getByRole('heading', { name: '工作台' });
    const project = (path) => page.locator('.project-entry:visible').filter({ hasText: path });
    const issue = page.getByRole('alert');
    await page.route('**/app.mjs', (route) => route.abort());
    await page.goto(studio);
    await home.waitFor();
    await page.getByRole('link', { name: '重新加载' }).waitFor();
    await page.unroute('**/app.mjs');
    await page.route('**/api/workbench', (route) => route.abort());
    await page.reload();
    await issue.waitFor();
    assert.ok(await home.isVisible());
    await page.unroute('**/api/workbench');
    await button('重试').click();
    await page.getByRole('heading', { name: '我的待办' }).waitFor();
    await page.route('**/api/list', (route) => route.abort());
    await button('项目').click();
    await page.getByRole('heading', { name: '我的项目' }).waitFor();
    await issue.waitFor();
    await button('打开本地项目').click();
    await button('取消').click();
    await page.unroute('**/api/list');
    await button('重试').click();
    await project(root).dblclick();
    await page.locator('.project-name').filter({ hasText: '第一个项目' }).waitFor();
    await page.route('**/api/open', (route) =>
      route.request().postDataJSON().path === root
        ? route.fulfill({ status: 400, json: { error: '原项目暂不可用' } })
        : route.continue(),
    );
    await page.reload();
    await issue.getByText(/原项目暂不可用/).waitFor();
    assert.ok(await page.getByRole('heading', { name: '我的项目' }).isVisible());
    assert.equal(await page.locator('dialog[open]').count(), 0);
    await project(root).dblclick();
    await issue.getByText(/原项目暂不可用/).waitFor();
    assert.equal(await page.locator('.project-entry').count(), 2);
    await project(other).dblclick();
    const current = page.locator('.project-name').filter({ hasText: '另一个项目' });
    await current.waitFor();
    await button('原型').click();
    await page.getByText('此项目还没有原型').waitFor();
    await page.locator('.engine-entry').click();
    await page.locator('.engine-debug-note').waitFor();
    await page.route('**/api/refresh', (route) => route.fulfill({ status: 200, body: 'invalid' }));
    await button('刷新').click();
    await issue.getByText(/上次/).waitFor();
    assert.ok(await current.isVisible());
    await button('文档').click();
    assert.ok(await issue.isVisible());
    await page.unroute('**/api/refresh');
    await button('重试').click();
    await issue.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.primary-nav [aria-current=page]:visible').innerText(), '文档');
    assert.equal(digest(root), before);
    assert.deepEqual(errors, []);
  },
);

function launchStudio(t, home, args, { binary = bin, env = {} } = {}) {
  const parent = path.dirname(home);
  const child = spawn(binary, ['studio', ...args, '--no-open'], {
    cwd: parent,
    env: {
      ...process.env,
      HOME: parent,
      USERPROFILE: parent,
      CODEX_HOME: path.join(parent, '.codex'),
      CLAUDE_CONFIG_DIR: path.join(parent, '.claude'),
      PM_STUDIO_HOME: home,
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (data) => (stderr += data));
  const lines = createInterface({ input: child.stdout });
  const first = new Promise((resolve, reject) => {
    lines.once('line', (line) => {
      try {
        resolve(JSON.parse(line));
      } catch (error) {
        reject(error);
      }
    });
    child.once('exit', (code) => reject(new Error(`studio exited ${code}: ${stderr}`)));
  });
  const exit = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await exit;
    }
  });
  return { child, first, exit, stderr: () => stderr };
}
test('v4.1 WP1: studio singleton reuses one instance and takes over by version in place', { timeout: 120000 }, async (t) => {
  fs.mkdirSync(fixtures, { recursive: true });
  const dir = fs.mkdtempSync(path.join(fixtures, 'singleton-case-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const a = path.join(dir, 'A项目');
  const b = path.join(dir, 'B项目');
  fs.mkdirSync(a, { recursive: true });
  fs.mkdirSync(b, { recursive: true });
  install(a, '单例甲');
  install(b, '单例乙');
  const postJson = async (origin, method, body = {}) => {
    const response = await fetch(origin + '/api/' + method, {
      method: 'POST',
      headers: { origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, value: await response.json() };
  };

  const first = launchStudio(t, home, [a]);
  const firstLine = await first.first;
  assert.match(firstLine.studio, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.notEqual(firstLine.reused, true);
  const origin = firstLine.studio.slice(0, -1);
  const instanceFile = path.join(home, 'workbench/studio-instance.json');
  const record = JSON.parse(fs.readFileSync(instanceFile, 'utf8'));
  assert.equal(record.pid, first.child.pid);
  assert.equal(record.origin, origin);
  assert.equal(record.schema_version, 1);
  assert.match(record.binary_sha256, /^[a-f0-9]{64}$/);
  assert.match(record.instance_token, /^[a-f0-9]{32}$/);
  assert.equal(fs.statSync(instanceFile).mode & 0o777, 0o600);

  const healthResponse = await fetch(origin + '/api/health');
  const health = await healthResponse.json();
  assert.deepEqual(Object.keys(health).sort(), ['binary_sha256', 'ok', 'origin', 'pid', 'version']);
  assert.equal(health.ok, true);
  assert.equal(health.pid, first.child.pid);
  assert.equal(health.origin, origin);
  assert.ok(!JSON.stringify(health).includes(record.instance_token));

  // 没有实例令牌的跨站式调用不能登记项目。
  const denied = await postJson(origin, 'register_roots', { roots: [b] });
  assert.equal(denied.status, 403);
  const noToken = await fetch(origin + '/api/register_roots', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roots: [b] }),
  });
  assert.equal(noToken.status, 403);

  const second = launchStudio(t, home, [b]);
  const secondLine = await second.first;
  assert.equal(secondLine.reused, true);
  assert.equal(secondLine.pid, first.child.pid);
  assert.equal(secondLine.studio, firstLine.studio);
  assert.equal((await second.exit).code, 0);
  const listing = await postJson(origin, 'list');
  assert.ok(listing.value.paths.some((p) => p.path === b && p.name === '单例乙'));
  assert.ok(JSON.parse(fs.readFileSync(path.join(home, 'recent.json'), 'utf8')).paths.includes(b));
  // 复用后没有留下第二个常驻进程：记录仍指向首个 pid。
  assert.equal(JSON.parse(fs.readFileSync(instanceFile, 'utf8')).pid, first.child.pid);

  // 不同 binary_sha256 的“升级构建”启动：原地接管同一端口并终止旧进程。
  const upgraded = path.join(dir, 'pm-studio-upgraded');
  fs.copyFileSync(bin, upgraded);
  fs.appendFileSync(upgraded, '\0');
  fs.chmodSync(upgraded, 0o755);
  const next = launchStudio(t, home, [b], { binary: upgraded });
  const nextLine = await next.first;
  assert.equal(nextLine.studio, firstLine.studio);
  assert.notEqual(nextLine.reused, true);
  const oldExit = await Promise.race([
    first.exit,
    new Promise((_, reject) => setTimeout(() => reject(new Error('旧实例未被终止')), 5000)),
  ]);
  assert.ok(oldExit.code !== null || oldExit.signal === 'SIGTERM' || oldExit.signal === 'SIGKILL');
  const nextRecord = JSON.parse(fs.readFileSync(instanceFile, 'utf8'));
  assert.equal(nextRecord.pid, next.child.pid);
  assert.equal(nextRecord.port, Number(new URL(origin).port));
  const nextHealth = await (await fetch(origin + '/api/health')).json();
  assert.equal(nextHealth.pid, next.child.pid);
  assert.equal(nextHealth.binary_sha256, createHash('sha256').update(fs.readFileSync(upgraded)).digest('hex'));

  // 残留死 PID 的登记与锁：启动时自动回收并正常登记新实例。
  const deadHome = path.join(dir, 'dead-home');
  fs.mkdirSync(path.join(deadHome, 'workbench'), { recursive: true });
  fs.writeFileSync(
    path.join(deadHome, 'workbench/studio-instance.json'),
    JSON.stringify({
      schema_version: 1,
      pid: 999999,
      port: 59999,
      origin: 'http://127.0.0.1:59999',
      version: '4.0.0',
      binary_sha256: 'a'.repeat(64),
      instance_token: 'b'.repeat(32),
      started_at: Date.now(),
    }),
  );
  fs.writeFileSync(path.join(deadHome, 'workbench/studio-instance.lock'), '999999');
  const c = path.join(dir, 'C项目');
  fs.mkdirSync(c, { recursive: true });
  install(c, '单例丙');
  const reclaimed = launchStudio(t, deadHome, [c]);
  const reclaimedLine = await reclaimed.first;
  assert.notEqual(reclaimedLine.reused, true);
  assert.notEqual(reclaimedLine.studio, firstLine.studio);
  const reclaimedRecord = JSON.parse(
    fs.readFileSync(path.join(deadHome, 'workbench/studio-instance.json'), 'utf8'),
  );
  assert.equal(reclaimedRecord.pid, reclaimed.child.pid);
  assert.equal(reclaimedRecord.port, Number(new URL(reclaimedLine.studio).port));
});

test('v4.1 WP1: #open=<project_key> opens that project directly', { timeout: 60000 }, async (t) => {
  const { studio, root, post } = await start(t);
  install(root, '直达项目');
  const { key } = await post('open', { path: root });
  const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
  const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(studio + '#open=' + key);
  await page.locator('.project-name').filter({ hasText: '直达项目' }).waitFor();
});

test('v4.7 WP4.5: URL Hash routing persists active project tab across reload', { timeout: 60000 }, async (t) => {
  const { studio, root, post } = await start(t);
  install(root, '路由项目');
  const { key } = await post('open', { path: root });
  const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
  const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(studio);
  await page.waitForFunction(() => location.hash === '#/workbench');
  await page.goto(studio + '#open=' + key);
  await page.locator('.project-name').filter({ hasText: '路由项目' }).waitFor();
  await page.waitForFunction((k) => location.hash.startsWith(`#/p/${k}/`), key);
  await page.locator('.primary-nav').getByRole('button', { name: '调研', exact: true }).click();
  await page.waitForFunction((k) => location.hash === `#/p/${k}/discovery`, key);
  await page.reload();
  await page.locator('.project-name').filter({ hasText: '路由项目' }).waitFor();
  await page.locator('.discovery-view').waitFor();
  assert.equal(new URL(page.url()).hash, `#/p/${key}/discovery`);
  await page.locator('.primary-nav').getByRole('button', { name: '验收', exact: true }).click();
  await page.waitForFunction((k) => location.hash === `#/p/${k}/verify`, key);
  await page.reload();
  await page.locator('.verify-view').waitFor();
  assert.equal(new URL(page.url()).hash, `#/p/${key}/verify`);
  assert.ok(!page.url().includes(root));
});

test('local projects keep separate revisions, recent paths and pending transactions', async (t) => {
  const { post, root, other, home } = await start(t);
  await post('list', {}, 403, 'https://example.invalid');
  await post('open', { path: 'relative' }, 400);
  assert.deepEqual(fs.readdirSync(root), []);
  await post('create', { path: root }, 400);
  install(root);
  const data = await post('open', { path: root });
  await post('canvas', { key: data.key, dir: 'pm' }, 400);
  await post('cover', { key: data.key, dir: 'pm', id: 'index.html' }, 400);
  const config = path.join(root, '.pm-studio/project.json');
  const filename = path.join(other, 'private.md');
  fs.writeFileSync(filename, 'personal content only 45732');
  fs.writeFileSync(config, JSON.stringify({ ...read(config), personal_roots: [other] }));
  const before = digest(root);
  const { key, revision, ...details } = await post('refresh', { key: data.key });
  assert.equal(before, digest(root));
  assert.doesNotMatch(JSON.stringify(details), /personal content only 45732/);
  await post('task', { key, revision }, 400);
  assert.equal(before, digest(root));
  discussion(root, revision);
  const next = await post('refresh', { key });
  assert.equal(next.tasks.length, 1);
  assert.ok(next.events.some((e) => e.host === 'cli' && e.purpose === 'usage'));
  assert.ok(!next.events.some((e) => e.run === 'foreign' || e.host === 'workbuddy'));
  assert.deepEqual(read(path.join(home, 'recent.json')), { version: 1, paths: [root] });
  const transactions = path.join(root, '.pm-studio/transactions');
  const file = path.join(
    transactions,
    fs.readdirSync(transactions).find((f) => f.endsWith('.json')),
  );
  fs.writeFileSync(file, JSON.stringify({ ...read(file), receipt: null }));
  const incomplete = digest(root);
  assert.match((await post('open', { path: root }, 400)).error, /未完成提交/);
  assert.equal(digest(root), incomplete);
});

test('project list reads only registered, unchanged covers without opening a project', async (t) => {
  const { studio, root, other, home, post } = await start(t);
  install(root);
  install(other, '会议室');
  fs.mkdirSync(home, { recursive: true });
  const recent = path.join(home, 'recent.json');
  fs.writeFileSync(recent, JSON.stringify({ version: 1, paths: [root, other] }));
  const dir = path.join(other, 'pm');
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'manifests'), { recursive: true });
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const file = 'pm/artifacts/shot-1-home.png';
  const entry = 'pm/artifacts/index.html';
  fs.writeFileSync(path.join(other, file), png);
  fs.writeFileSync(path.join(other, entry), '<h1>会议室</h1>');
  fs.writeFileSync(
    path.join(dir, 'manifests/rooms.json'),
    JSON.stringify({
      schema_version: 1,
      id: 'rooms',
      kind: 'prototype',
      path: entry,
      input_digests: {},
      artifact_digest: 'old',
      required_checks: [],
      prototype_pages: { home: entry },
      reports: [
        {
          target_digest: 'old',
          executor: 'browser',
          check: 'visual',
          status: 'failed',
          evidence: [],
          limitations: [],
          evidence_digests: { [file]: createHash('sha256').update(png).digest('hex') },
        },
      ],
    }),
  );
  const before = digest(other);
  const { key } = (await post('list')).paths[1];
  const cover = () => fetch(studio + 'cover/' + key, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
  const result = await cover();
  assert.equal(result.status, 200);
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), png);
  await post('refresh', { key }, 400);
  assert.equal(digest(other), before);
  assert.deepEqual(read(recent), { version: 1, paths: [root, other] });
  fs.appendFileSync(path.join(other, file), 'changed');
  assert.equal((await cover()).status, 204);
});

test(
  'filter installed projects, read tasks and files, edit boards and return to the gallery',
  { timeout: 90000 },
  async (t) => {
    const { studio, root, other, post } = await start(t);
    const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const button = (name) => page.getByRole('button', { name, exact: true });
    const click = (name) => button(name).click();
    const field = (name) => page.getByLabel(name, { exact: true });
    const alert = page.locator('[role=alert]');
    await page.goto(studio);
    await click('项目');
    await click('打开本地项目');
    await field('项目目录').fill(other);
    fs.writeFileSync(path.join(other, 'existing.txt'), '保留');
    await click('打开项目');
    await alert.waitFor();
    assert.match(await alert.innerText(), /安装/);
    assert.deepEqual(fs.readdirSync(other), ['existing.txt']);
    await click('取消');
    install(root, '预约');
    const projectData = await post('open', { path: root });
    discussion(root, projectData.revision);
    const dir = path.join(root, 'pm/artifacts');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'prd.md'),
      '# 预约文档\n\n用户可以预约\n<script>document.title="错误"</script>\n\n## 预约范围\n\n预约范围说明\n\n### 约束\n\n限制说明',
    );
    fs.cpSync(path.join(agentRepo, 'examples/room-booking'), path.join(dir, 'demo'), { recursive: true });
    await click('刷新项目');
    const entry = page.locator('.project-entry');
    await entry.locator('.chip').filter({ hasText: '进行中' }).waitFor();
    await click('已完成');
    assert.equal(await entry.count(), 0);
    await click('进行中');
    await field('搜索项目或目录').fill('不存在');
    assert.equal(await entry.count(), 0);
    await field('搜索项目或目录').fill('预约');
    await entry.click();
    assert.equal(await entry.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.project-bar').count(), 0);
    await entry.dblclick();
    await page.locator('.project-name').filter({ hasText: '预约' }).waitFor();
    assert.deepEqual(await page.locator('.primary-nav button').allInnerTexts(), ['概览', '调研', '清单', '流程', '文档', '原型', '验收']);
    assert.equal(await page.locator('.primary-nav [aria-current=page]:visible').innerText(), '概览');
    await page.locator('.overview-view').waitFor();
    // v4.2 WP1：任务状态机退居顶栏右侧「引擎 / 调试」入口，并保留任务详情兼容路由。
    assert.equal(await page.locator('.primary-nav').getByRole('button', { name: '任务', exact: true }).count(), 0);
    await page.locator('.engine-entry').click();
    await page.locator('.engine-debug-note').waitFor();
    assert.match(await page.locator('.engine-debug-note').innerText(), /主要面向 AI 宿主与排错/);
    assert.equal(await page.locator('.engine-entry').getAttribute('aria-current'), 'page');
    await page.locator('.task-card').first().click();
    assert.equal(await page.locator('.acceptance-list li').count(), 2);
    assert.ok(await page.locator('.task-timeline [aria-current=step]').isVisible());
    await page.getByText('AI 执行流程').waitFor();
    await page.locator('.task-log').waitFor();
    assert.deepEqual(await page.locator('.primary-nav button').allInnerTexts(), ['概览', '调研', '清单', '流程', '文档', '原型', '验收']);
    assert.equal(await page.locator('.task-nav').count(), 0);
    assert.match(await page.locator('.task-brief').innerText(), /调研结论/);
    assert.equal(await page.getByRole('button', { name: /切换项目/ }).count(), 0);
    assert.equal(await page.getByText(/新建需求|新建项目|新建迭代|复制 AI 指令/).count(), 0);
    const before = digest(root);
    await click('搜索项目');
    await field('关键词').fill('预约范围');
    await page.keyboard.press('Escape');
    await page.locator('dialog').waitFor({ state: 'hidden' });
    await click('文档');
    await page.locator('.prd-view[data-loaded="true"]').waitFor();
    assert.equal(await page.locator('.primary-nav [aria-current=page]:visible').innerText(), '文档');
    assert.equal(await page.locator('.task-nav').count(), 0);
    assert.equal(await page.locator('article script').count(), 0);
    assert.match((await page.locator('article').allInnerTexts()).join('\n'), /<script>/);
    assert.deepEqual(await page.locator('.doc-toc-link').allInnerTexts(), ['预约文档', '预约范围', '约束']);
    await page.locator('.doc-toc-link').nth(1).click();
    assert.equal(await page.locator('#doc-section-1').isVisible(), true);
    assert.equal(await page.locator('.doc-toc-link').nth(1).getAttribute('aria-current'), 'true');
    await page.goBack();
    await page.locator('.task-brief').waitFor();
    await page.locator('.engine-entry').click();
    await page.locator('.engine-debug-note').waitFor();
    assert.equal(await page.locator('.task-nav').count(), 0);
    await page.locator('.task-card').first().click();
    await page.locator('.task-brief').waitFor();
    await page.locator('.task-diagnostics > summary').click();
    assert.equal(await page.locator('.task-diagnostics').evaluate((el) => el.open), true);
    await page.route('**/api/canvas', (r) => r.abort(), { times: 1 });
    await click('原型');
    await page.locator('.canvas-host .notice').waitFor();
    await click('重试');
    const frame = page.frameLocator('.canvas-frame');
    const boards = frame.locator('.board:visible');
    await boards.nth(3).waitFor();
    await frame.locator('iframe[data-ready]').nth(3).waitFor({ state: 'attached' });
    assert.equal(await boards.count(), 4);
    assert.equal(page.context().pages().length, 1);
    assert.equal(await page.locator('.primary-nav [aria-current]').innerText(), '原型');
    assert.equal(await page.locator('.task-nav').count(), 0);
    assert.equal(await frame.locator('#sidebar-toggle').getAttribute('aria-pressed'), 'true');
    assert.ok(await frame.locator('#layers').isVisible());
    assert.ok(await frame.locator('#boards-head').isVisible());
    assert.ok(await frame.locator('#element-dock').isHidden());
    assert.equal(await frame.locator('#home-edit').count(), 0);
    const shot = page.waitForResponse((res) => res.url().endsWith('/api/cover'), { timeout: 25000 });
    await click('生成封面');
    const coverRes = await shot;
    assert.equal(coverRes.status(), 200, await coverRes.text());
    await button('更新封面').waitFor();
    for (const [width, host] of [
      [1920, 0],
      [1440, 560],
      [1440, 940],
      [320, 0],
      [1440, 0],
    ]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((margin) => {
        document.body.style.marginLeft = margin + 'px';
      }, host);
      await frame.locator('#fit').click();
      const { left, right, overflow } = await page.evaluate(() => {
        const root = document.querySelector('#app').getBoundingClientRect();
        const surface = document.querySelector('.canvas-frame').getBoundingClientRect();
        return {
          left: surface.left - root.left,
          right: root.right - surface.right,
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      });
      assert.deepEqual([left, right, overflow], [0, 0, false], `width=${width} host=${host}`);
      assert.equal(await boards.count(), 4);
      assert.ok(
        await boards.evaluateAll((items) =>
          items.every((b) => {
            const r = b.getBoundingClientRect();
            return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
          }),
        ),
      );
    }
    const target = boards.nth(2);
    const expected = await target.getAttribute('data-id');
    await target.click();
    assert.equal(await boards.count(), 4);
    await frame.locator('#minus').click();
    const transform = () => frame.locator('#world').evaluate((n) => n.style.transform);
    const camera = await transform();
    await target.dblclick();
    await frame.locator('#single[aria-pressed=true]').waitFor();
    await frame.locator('#pick[aria-pressed=true]').waitFor();
    assert.equal(await boards.count(), 1);
    assert.equal(await frame.locator('#page').inputValue(), expected);
    await frame.locator('#overview').click();
    assert.equal(await boards.count(), 4);
    assert.equal(await transform(), camera);
    await boards.first().dblclick();
    await frame.locator('#single[aria-pressed=true]').waitFor();
    await frame.locator('#pick[aria-pressed=true]').waitFor();
    await frame.frameLocator('.board:visible iframe').locator('.app-name').first().click();
    await frame.getByLabel('文字内容').fill('未保存的文字');
    await page.locator('.engine-entry').click();
    await page.locator('#toast').filter({ hasText: '请先保存' }).waitFor();
    assert.equal(await frame.getByLabel('文字内容').inputValue(), '未保存的文字');
    await frame.locator('#close').click();
    await page.keyboard.press('Escape');
    await boards.nth(3).waitFor();
    assert.equal(digest(root), before);
    const second = path.join(other, 'new');
    fs.mkdirSync(second);
    install(second, '第二个项目', 'demo');
    await post('open', { path: second });
    await page.setViewportSize({ width: 390, height: 844 });
    await click('返回我的项目');
    await click('全部');
    await field('搜索项目或目录').fill('');
    const firstProject = page.locator('.project-entry').filter({ hasText: root });
    const image = firstProject.locator('img');
    await image.waitFor();
    assert.equal(
      await image.evaluate(async (img) => {
        await img.decode();
        return img.naturalWidth;
      }),
      640,
    );
    assert.equal((await fetch(new URL(await image.getAttribute('src'), studio))).status, 403);
    await page.locator('.project-entry').filter({ hasText: second }).press('Enter');
    await page.locator('.project-name').filter({ hasText: '第二个项目' }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await click('返回我的项目');
    await firstProject.hover();
    await click('从最近项目移除 预约');
    await firstProject.waitFor({ state: 'detached' });
    assert.equal(digest(root), before);
    assert.deepEqual(errors, []);
  },
);

test(
  'multiple prototype directories retain independent layouts and edited sources',
  { timeout: 60000 },
  async (t) => {
    const { studio, root, post } = await start(t);
    install(root, '双画布');
    const dirs = ['first', 'second'].map((name) => path.join(root, 'pm/artifacts', name));
    for (const dir of dirs) fs.cpSync(path.join(agentRepo, 'examples/room-booking'), dir, { recursive: true });
    const firstFile = path.join(dirs[0], 'index.html');
    const untouched = digest(dirs[1]),
      original = fs.readFileSync(firstFile, 'utf8');
    const { key } = await post('open', { path: root });
    const input = { key, dir: 'pm/artifacts/first', embedded: true };
    await post('canvas', { ...input, embedded: 'yes' }, 400);
    const tab = await post('canvas', input),
      other = await post('canvas', input);
    assert.equal(tab.url, other.url);
    assert.notEqual(tab.owner, other.owner);
    await post('release', { key, dir: input.dir, owner: tab.owner });
    const response = await fetch(other.url);
    assert.ok(
      response.headers
        .get('content-security-policy')
        .includes('frame-ancestors ' + new URL(studio).origin + ';'),
    );
    await post('release', { key, dir: input.dir, owner: other.owner });
    const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1360, height: 920 }, hasTouch: true });
    page.setDefaultTimeout(8000);
    await page.goto(studio);
    await page.getByRole('button', { name: '项目', exact: true }).click();
    await page.locator('.project-entry').tap();
    await page.getByRole('button', { name: '原型', exact: true }).click();
    const group = page.locator('.prototype-group');
    const frame = group.frameLocator('iframe.canvas-frame');
    await frame.locator('.board:visible').nth(3).waitFor();
    assert.equal(await group.count(), 1);
    assert.equal(await page.locator('iframe.canvas-frame').count(), 1);
    const warning = page.locator('.canvas-multiple-warning');
    await warning.waitFor();
    assert.match(await warning.innerText(), /检测到项目存在 2 个画布目录，当前仅显示主画布/);
    const jump = page.locator('select.canvas-jump');
    await jump.waitFor();
    assert.equal(await jump.inputValue(), 'pm/artifacts/first');
    const target = frame.locator('.board').nth(2);
    const pos = () => target.evaluate((n) => [n.style.left, n.style.top]);
    const initial = await pos();
    const r = await target.locator('.label').boundingBox();
    const saved = () => page.waitForResponse((res) => res.url().endsWith('/save'));
    const moved = saved();
    await page.mouse.move(r.x + 24, r.y + r.height / 2);
    await page.mouse.down();
    await page.mouse.move(r.x + 42, r.y + r.height / 2 + 15, { steps: 5 });
    await page.mouse.up();
    assert.equal((await moved).status(), 200);
    const changed = await pos();
    assert.notDeepEqual(initial, changed);
    assert.equal(fs.readFileSync(firstFile, 'utf8'), original);
    await page.reload();
    await frame.locator('.board:visible').nth(3).waitFor();
    assert.deepEqual(await pos(), changed);
    await frame.locator('.board').first().dblclick();
    await frame.locator('#single[aria-pressed=true]').waitFor();
    await frame.locator('#pick[aria-pressed=true]').waitFor();
    await frame.frameLocator('.board:visible iframe').locator('.app-name').first().click();
    const edited = saved();
    await frame.getByLabel('文字内容').fill('隔离会议室');
    assert.equal((await edited).status(), 200);
    assert.match(fs.readFileSync(firstFile, 'utf8'), /隔离会议室/);
    const undone = saved();
    await frame.locator('#undo').click();
    assert.equal((await undone).status(), 200);
    assert.equal(fs.readFileSync(firstFile, 'utf8'), original);
    assert.equal(digest(dirs[1]), untouched);
    await jump.selectOption('pm/artifacts/second');
    await page.waitForFunction(() => document.querySelectorAll('iframe.canvas-frame').length === 1);
    await frame.locator('.board:visible').nth(3).waitFor();
    assert.equal(await group.count(), 1);
    assert.equal(await page.locator('iframe.canvas-frame').count(), 1);
    assert.equal(await jump.inputValue(), 'pm/artifacts/second');
    assert.equal(digest(dirs[1]), untouched);
    await jump.selectOption('pm/artifacts/first');
    await frame.locator('.board:visible').nth(3).waitFor();
    assert.equal(await page.locator('iframe.canvas-frame').count(), 1);
    assert.deepEqual(await pos(), changed);
  },
);

test('six local session sources deduplicate installed roots and exclude unrelated and stale records', async (t) => {
  const { post, root, other, dir, home, studio } = await start(t);
  install(root, '预约');
  install(other, '未安装');
  const receipt = path.join(other, '.pm-studio/setup.json');
  fs.renameSync(receipt, receipt + '.old');
  const nested = path.join(root, 'src');
  fs.mkdirSync(nested);
  const decoy = path.join(dir, 'archived');
  fs.mkdirSync(decoy);
  install(decoy, '已归档');
  const repoInside = path.join(nested, 'other-repository');
  fs.mkdirSync(path.join(repoInside, '.git'), { recursive: true });
  write(path.join(dir, '.atomcode/sessions/two/nested.meta'), {
    working_dir: repoInside,
    updated_at: 8000000000000,
  });
  const secret = 'sensitive-session-message';
  function table(file, schema, rows) {
    const name = path.join(dir, file);
    fs.mkdirSync(path.dirname(name), { recursive: true });
    const db = new DatabaseSync(name);
    db.exec('CREATE TABLE ' + schema);
    for (const row of rows)
      db.prepare(
        'INSERT INTO ' + schema.split('(')[0] + ' VALUES (' + row.map(() => '?').join(',') + ')',
      ).run(...row);
    db.close();
  }
  table('.codex/state_5.sqlite', 'threads(cwd,updated_at,archived,title)', [
    [nested, 1797000000, 0, secret],
    [root, 1797000001, 0, secret],
    [other, 1797000002, 0, secret],
    [decoy, 1797000003, 1, secret],
  ]);
  table('.zcode/v2/tasks-index.sqlite', 'tasks(workspace_path,updated_at,host_id,archived,deleted)', [
    [root, 1797000002000, 'local', 0, 0],
    [decoy, 1797000002000, 'remote', 0, 0],
    [decoy, 1797000002000, 'local', 1, 0],
  ]);
  table('.workbuddy/workbuddy.db', 'sessions(cwd,updated_at,deleted_at)', [
    [root, 1797000003000, null],
    [decoy, 1797000004000, 42],
  ]);
  write(
    path.join(dir, '.claude/projects/a/session.jsonl'),
    'broken\n' +
      JSON.stringify({ message: { cwd: decoy } }) +
      '\n' +
      JSON.stringify({ cwd: root, message: secret }),
  );
  write(path.join(dir, '.dsh/storages/session_projcache/sessions/record.json'), {
    record: { identity: { cwd: root, createdAt: 1797000005000 }, rows: { message: secret } },
  });
  write(path.join(dir, '.atomcode/sessions/one/session.meta'), {
    working_dir: root,
    updated_at: 1797000006000,
    name: secret,
  });
  write(path.join(dir, '.atomcode/sessions/one/invalid.meta'), '{');
  write(path.join(home, 'recent.json'), { version: 1, paths: [other, root] });
  const before = digest(root);
  const list = await post('list');
  assert.equal(list.warning, '');
  assert.equal(list.paths.length, 1);
  const [{ hosts, key }] = list.paths;
  assert.deepEqual(hosts, ['Codex', 'Claude Code', 'DeepSeek Harness', 'ZCode', 'WorkBuddy', 'AtomCode']);
  assert.equal(list.paths[0].path, root);
  assert.ok(list.paths[0].updated < 8000000000000);
  assert.doesNotMatch(JSON.stringify(list), /sensitive-session-message|未安装|已归档/);
  assert.deepEqual(Object.keys(await post('summary', { key })).sort(), ['status', 'updated']);
  assert.equal((await post('summary', { key })).status, 'idle');
  await post('open', { path: other }, 400);
  assert.equal(digest(root), before);
  await post('open', { path: root });
  fs.copyFileSync(path.join(root, '.pm-studio/setup.json'), receipt);
  await post('open', { path: other }, 400);
  const { binary } = read(path.join(root, '.pm-studio/setup.json'));
  write(binary, 'broken');
  await post('open', { path: root }, 400);
  write(binary, 'project-local-binary');
  await post('open', { path: root });
  fs.renameSync(path.join(root, '.agents/skills/pm-studio/SKILL.md'), path.join(root, 'removed-skill.md'));
  await post('summary', { key }, 400);
  await post('refresh', { key }, 400);
  await post('open', { path: root }, 400);
  assert.equal(
    (await fetch(studio + 'cover/' + key, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status,
    400,
  );
  assert.deepEqual((await post('list')).paths, []);
});

test('bad host index and broken project do not hide a healthy project', async (t) => {
  const { post, root, other, dir, home } = await start(t);
  install(root);
  install(other);
  write(path.join(dir, '.zcode/v2/tasks-index.sqlite'), 'broken');
  write(path.join(home, 'recent.json'), { version: 1, paths: [root, other] });
  write(path.join(root, '.pm-studio/transactions/bad.json'), '{');
  const { paths, warning } = await post('list');
  assert.match(warning, /ZCode/);
  assert.equal(paths.length, 2);
  await post('summary', { key: paths[0].key }, 400);
  assert.equal((await post('summary', { key: paths[1].key })).status, 'idle');
  assert.equal((await post('open', { path: other })).key, paths[1].key);
});

test(
  'offline fallback after first visit caches only static home and stylesheet',
  { timeout: 30000 },
  async (t) => {
    const { studio, root, post, child } = await start(t);
    install(root, '项目不应缓存');
    await post('open', { path: root });
    const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(studio);
    await page.getByRole('button', { name: '项目', exact: true }).click();
    await page.locator('.project-entry .chip').waitFor();
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    assert.deepEqual(
      await page.evaluate(async () =>
        (await (await caches.open((await caches.keys())[0])).keys())
          .map((req) => new URL(req.url).pathname)
          .sort(),
      ),
      ['/', '/studio.css'],
    );
    const exit = once(child, 'exit');
    child.kill();
    await exit;
    await page.reload();
    await page.getByRole('link', { name: '重新加载' }).waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(), /项目不应缓存/);
  },
);

test('project state requires current tasks and evidence independently of session recency', () => {
  const done = { status: 'completed', contract: { artifacts: ['prd'] }, stale: [], issues: [] };
  const state = (tasks, progress = 'verified') =>
    projectStatus({ tasks, warnings: [], artifacts: [{ id: 'prd', progress: { state: progress } }] });
  assert.equal(state([]), 'idle');
  assert.equal(state([done]), 'completed');
  assert.equal(state([done, { status: 'running' }]), 'running');
  assert.equal(state([done, { status: 'waiting_input' }]), 'waiting');
  assert.equal(state([{ status: 'failed' }]), 'blocked');
  assert.equal(state([{ status: 'cancelled' }]), 'cancelled');
  assert.equal(state([done], 'pending'), 'review');
  assert.equal(state([done], 'unregistered'), 'review');
  assert.equal(state([{ ...done, stale: ['changed'] }]), 'review');
  assert.equal(state([{ ...done, issues: ['invalid'] }]), 'review');
});

await import('./project_studio_views.mjs');


test('v5.1 WP1: decision_cards 分级排序、L1 折叠日志与 3A 入篮判定', () => {
  assert.equal(parseDecisionOptionsFromCards, parseDecisionOptions);
  const card = (id, level, extra = {}) => ({
    record: {
      id, title: '决策 ' + id, kind: 'source', status: 'proposed', rationale: '', body: '',
      source: { kind: 'model_inference', locator: 'model://decision-card', captured_at: '2026-12-25', access_status: 'obtained' },
      decision_card: {
        level, question: '问题 ' + id,
        options: [{ id: 'A', label: '方案 A', summary: '说明 A' }, { id: 'B', label: '方案 B', summary: '说明 B' }],
        recommended: 'A', rationale: '推荐理由', proceeded_with: level === 'L3' ? null : 'A',
        blocking: level === 'L3', status: level === 'L1' ? 'logged' : 'open',
        ...extra,
      },
    },
  });
  const l3 = normalizeDecisionEntry(card('d3', 'L3'));
  const l2 = normalizeDecisionEntry(card('d2', 'L2'));
  const l1 = normalizeDecisionEntry(card('d1', 'L1'));
  assert.equal(l3.blocking, true);
  assert.equal(l2.proceededWith, 'A');
  assert.equal(l1.status, 'logged');
  assert.equal(levelBadge(l3).text, '需要你拍板 · 已暂停该分支');
  assert.equal(levelBadge(l3).tone, 'red');
  assert.equal(levelBadge(l2).text, '已按推荐推进 · 待你确认');
  assert.equal(levelBadge(l1).text, 'AI 已自决 · 可随时推翻');
  for (const badge of [levelBadge(l3), levelBadge(l2), levelBadge(l1)]) assert.equal(/L[123]/.test(badge.text), false);
  assert.equal(levelBadge({ level: 'L2', status: 'answered' }).text, '你已拍板');
  assert.equal(impactScopeText({ pages: ['p1', 'p2'], sections: ['s1'], rules: ['R01'] }), '影响 2 个页面 · 1 个章节 · 1 条规则');
  assert.equal(impactScopeText({}), '');

  const parts = partitionDecisionEntries([card('d1', 'L1'), card('d2', 'L2'), card('d3', 'L3')].map((e) => e));
  assert.deepEqual(parts.open.map((e) => e.record.id), ['d3', 'd2']);
  assert.deepEqual(parts.l1Logs.map((e) => e.record.id), ['d1']);
  assert.equal(parts.answered.length, 0);

  // 3A：L2 与 proceeded_with 一致 → 不入篮；改选/自定义 → 入篮；L3 任一作答 → 入篮；L1 认可 false、推翻 true
  assert.equal(shouldEnqueueCartOnAnswer(l2, 'A'), false);
  assert.equal(shouldEnqueueCartOnAnswer(l2, 'B'), true);
  assert.equal(shouldEnqueueCartOnAnswer(l2, 'custom'), true);
  assert.equal(shouldEnqueueCartOnAnswer(l3, 'A'), true);
  assert.equal(shouldEnqueueCartOnAnswer(l3, 'custom'), true);
  assert.equal(shouldEnqueueCartOnAnswer(l1, 'A'), false);
  assert.equal(shouldEnqueueCartOnAnswer(l1, 'B'), true);

  // 已作答的人类可读文本：不把内部 token custom / accept 裸露到 L1。
  assert.equal(answerDisplayText({ answer: 'custom' }), '自定义方案');
  assert.equal(answerDisplayText({ answer: 'custom', answerNote: '改成底部筛选条' }), '自定义方案：改成底部筛选条');
  assert.equal(answerDisplayText({ answer: 'accept' }), '已认可当前方案');
  assert.equal(answerDisplayText({ answer: 'B', options: [{ id: 'A', label: '方案 A' }, { id: 'B', label: '方案 B' }] }), '方案 B');
  for (const raw of ['custom', 'accept']) assert.equal(answerDisplayText({ answer: raw }).includes(raw), false);

  // 已作答 L2 改选：answered + diverged
  const answered = normalizeDecisionEntry(card('d2', 'L2', { status: 'answered', answer: 'B', answered_by: 'human', answered_at: 1 }));
  assert.equal(answered.diverged, true);
  assert.equal(levelBadge(answered).text, '你已拍板');
  assert.equal(partitionDecisionEntries([card('d2', 'L2', { status: 'answered', answer: 'B' })]).answered.length, 1);

  // 老项目无 decision_card 降级兼容：模型推断 still 待拍板；普通来源草稿不再误入。
  const legacy = normalizeDecisionEntry({ record: { id: 'legacy', status: 'proposed', title: '旧推断', body: '可选方案\n- 方案 A（推荐）：保持单列布局，学习成本低\n- 方案 B：分成两栏，信息压缩更高', rationale: '', source: { kind: 'model_inference' } } });
  assert.equal(legacy.structured, false);
  assert.equal(legacy.level, 'L2');
  assert.ok(legacy.options.length >= 1);
  assert.equal(normalizeDecisionEntry({ record: { id: 'plain', status: 'proposed', title: '普通', body: '普通草稿', rationale: '', source: { kind: 'project_document' } } }), null);
  assert.deepEqual(partitionDecisionEntries([{ record: { id: 'plain', status: 'proposed', title: '普通', body: '普通', rationale: '', source: { kind: 'project_document' } } }]).open.length, 0);
});

test('v5.1 WP0-B: onboarding preview text is human Chinese without internal kind tokens', () => {
  const html = onboardingPreviewText({ detected_kind: 'html_prototype', page_count: 6, token_count: 18, external_dep_count: 2, spa_risk: false, codegraph_available: false, backend_clue_count: 0, summary: {} });
  assert.equal(html, '已识别：静态 HTML 原型 · 6 个页面 · 18 个设计 Token · 发现 2 处外链资源提醒');
  assert.equal(html.includes('html_prototype'), false);
  const source = onboardingPreviewText({ detected_kind: 'source', page_count: 18, token_count: 4, backend_clue_count: 12, external_dep_count: 0, spa_risk: false, codegraph_available: true, summary: { frameworks: ['React'], ui_libraries: ['Tailwind CSS'] } });
  assert.equal(source, '已识别：前端 / 全栈工程（React / Tailwind CSS） · 18 个页面 · 4 个设计 Token · 12 条后端线索 · 检测到代码索引');
});


test('v5.2 R2: capture-snapshot writes through M1 changes_prepare and skips locked pages', async (t) => {
  fs.mkdirSync(fixtures, { recursive: true });
  const dir = fs.mkdtempSync(path.join(fixtures, 'capture-r2-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, '项目');
  fs.mkdirSync(root, { recursive: true });
  install(root, '抓取测试');
  const before = call(root, 'project_open', {})['revision'];

  const fakePlaywright = path.join(dir, 'fake-playwright');
  write(path.join(fakePlaywright, 'package.json'), JSON.stringify({ name: 'playwright', version: '0.0.0', main: 'index.js' }));
  write(path.join(fakePlaywright, 'index.js'), [
    "const PAGE_HTML = {",
    "  '/': '<!doctype html><html><head><title>首页</title></head><body><h1>首页</h1></body></html>',",
    "  '/locked': '<!doctype html><html><head><title>锁页</title></head><body style=\"--pm-locked:1\"><h1>锁页</h1></body></html>',",
    "};",
    "exports.chromium = { async launch() {",
    "  return { async newContext() { return { async newPage() {",
    "    let evalCount = 0;",
    "    const page = {",
    "      url: '',",
    "      setDefaultTimeout() {},",
    "      async goto(url) { this.url = url; },",
    "      async waitForTimeout() {},",
    "      async title() { return new URL(this.url).pathname === '/locked' ? '锁页' : '首页'; },",
    "      async screenshot() { return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); },",
    "      async evaluate() { evalCount += 1; return evalCount === 1 ? PAGE_HTML[new URL(this.url).pathname] : {}; },",
    "    };",
    "    return page;",
    "  }, async close() {} }; }, async close() {} };",
    "} };",
  ].join('\n'));

  const script = path.join(agentRepo, '.agents/skills/pm-studio/scripts/capture-snapshot.mjs');
  const result = spawnSync(process.execPath, [
    script, '--root', root, '--url', 'http://127.0.0.1:9/', '--routes', '/,/locked',
    '--to-canvas', 'pm/artifacts/prototype', '--playwright', fakePlaywright, '--binary', bin,
  ], { cwd: repo, encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
  assert.equal(result.status, 0, JSON.stringify({ stderr: result.stderr, stdout: result.stdout }).slice(0, 2000));
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, true);
  assert.equal(output.pages, 2);
  assert.deepEqual(output.skipped_locked, [{ route: '/locked', slug: 'locked' }]);
  assert.deepEqual(output.skipped_oversize, []);
  assert.ok(output.operation_id.startsWith('capture-snapshot-'));
  assert.notEqual(call(root, 'project_open', {})['revision'], before);

  const captured = path.join(root, 'pm/sources/captured');
  assert.ok(fs.existsSync(path.join(captured, 'screenshots/index.png')));
  assert.ok(fs.existsSync(path.join(captured, 'pages/index.html')));
  assert.ok(fs.existsSync(path.join(captured, 'pages/locked.html')));
  assert.ok(fs.existsSync(path.join(captured, 'tokens.json')));
  const manifest = JSON.parse(fs.readFileSync(path.join(captured, 'capture-manifest.json'), 'utf8'));
  assert.deepEqual(manifest.skipped_locked, [{ route: '/locked', slug: 'locked' }]);

  assert.ok(fs.existsSync(path.join(root, 'pm/artifacts/prototype/index.html')));
  assert.equal(fs.existsSync(path.join(root, 'pm/artifacts/prototype/locked.html')), false);
  const canvas = JSON.parse(fs.readFileSync(path.join(root, 'pm/artifacts/prototype/canvas.json'), 'utf8'));
  assert.deepEqual(canvas.pages.map((entry) => entry.file), ['index.html']);

  const journal = JSON.parse(fs.readFileSync(path.join(root, `.pm-studio/transactions/${output.operation_id}.json`), 'utf8'));
  assert.equal(journal.request.operation_id, output.operation_id);
  assert.ok(journal.receipt && journal.receipt.paths.includes('pm/sources/captured/screenshots/index.png'));
  assert.ok(journal.receipt.paths.includes('pm/artifacts/prototype/index.html'));
  assert.ok(journal.receipt.paths.includes('pm/sources/captured/tokens.json'));
  assert.equal(journal.receipt.paths.includes('pm/artifacts/prototype/locked.html'), false);
});

test('v5.2 R3: decision_cards marks L1 overturn as diverged and exposes applied state', () => {
  const entry = (card) =>
    normalizeDecisionEntry({
      record: {
        id: 'r3-card', title: '决策', kind: 'source', status: 'accepted', rationale: '', body: '',
        source: { kind: 'model_inference' },
        decision_card: { question: '问题', rationale: '理由', blocking: false, ...card },
      },
    });
  const overturned = entry({
    level: 'L1', options: [{ id: 'A', label: 'A' }, { id: 'B', label: 'B' }], recommended: 'A', proceeded_with: 'A',
    status: 'answered', answer: 'B', answered_by: 'human', answered_at: 1,
  });
  assert.equal(overturned.diverged, true);
  assert.equal(overturned.needsApply, true);
  const same = entry({
    level: 'L1', options: [{ id: 'A', label: 'A' }, { id: 'B', label: 'B' }], recommended: 'A', proceeded_with: 'A',
    status: 'answered', answer: 'A', answered_by: 'human', answered_at: 1,
  });
  assert.equal(same.diverged, false);
  assert.equal(same.needsApply, false);
  const applied = entry({
    level: 'L1', options: [{ id: 'A', label: 'A' }, { id: 'B', label: 'B' }], recommended: 'A', proceeded_with: 'A',
    status: 'answered', answer: 'B', answered_by: 'human', answered_at: 1, applied_at: 123, applied_note: '已改',
  });
  assert.equal(applied.diverged, true);
  assert.equal(applied.needsApply, false);
  assert.equal(applied.appliedAt, 123);
  assert.equal(applied.appliedNote, '已改');
  const l3 = entry({
    level: 'L3', options: [{ id: 'A', label: 'A' }, { id: 'B', label: 'B' }], blocking: true,
    status: 'answered', answer: 'A', answered_by: 'human', answered_at: 1,
  });
  assert.equal(l3.needsApply, true);
});

function v52WriteFakePlaywright(dir) {
  const fakePlaywright = path.join(dir, 'fake-playwright');
  write(path.join(fakePlaywright, 'package.json'), JSON.stringify({ name: 'playwright', version: '0.0.0', main: 'index.js' }));
  write(path.join(fakePlaywright, 'index.js'), [
    "const PAGE_HTML = '<!doctype html><html><head><title>页</title></head><body><h1>页</h1></body></html>';",
    "exports.chromium = { async launch() {",
    "  return { async newContext() { return { async newPage() {",
    "    let evalCount = 0;",
    "    const page = {",
    "      url: '', setDefaultTimeout() {},",
    "      async goto(url) { this.url = url; },",
    "      async waitForTimeout() {},",
    "      async title() { return '页'; },",
    "      async screenshot() {",
    "        if (process.env.V52_01_MUTATE) require('node:fs').writeFileSync(process.env.V52_01_MUTATE, 'mutated');",
    "        return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);",
    "      },",
    "      async evaluate() { evalCount += 1; return evalCount === 1 ? PAGE_HTML : {}; },",
    "    };",
    "    return page;",
    "  }, async close() {} }; }, async close() {} };",
    "} };",
  ].join('\n'));
  return fakePlaywright;
}

test('v5.2 DSH 01: capture-snapshot skips signed page and refuses broken canvas', async (t) => {
  fs.mkdirSync(fixtures, { recursive: true });
  const dir = fs.mkdtempSync(path.join(fixtures, 'capture-01-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, '项目');
  fs.mkdirSync(root, { recursive: true });
  install(root, '快照边界');
  const fakePlaywright = v52WriteFakePlaywright(dir);
  const script = path.join(agentRepo, '.agents/skills/pm-studio/scripts/capture-snapshot.mjs');

  write(path.join(root, 'pm/manifests/signed.json'), JSON.stringify({
    artifact_digest: 'signed-digest', path: 'pm/artifacts/prototype/index.html', file_digests: {}, prototype_pages: {},
  }));
  write(path.join(root, 'pm/signoffs/signed.json'), JSON.stringify({
    artifact_digest: 'signed-digest', overall: { decision: 'approved', artifact_digest: 'signed-digest' }, items: [],
  }));
  const result = spawnSync(process.execPath, [
    script, '--root', root, '--url', 'http://127.0.0.1:9/', '--routes', '/,/new',
    '--to-canvas', 'pm/artifacts/prototype', '--playwright', fakePlaywright, '--binary', bin,
  ], { cwd: repo, encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.deepEqual(output.skipped_signed, [{ route: '/', slug: 'index' }, { route: '/new', slug: 'new' }]);
  assert.equal(output.skipped_signed_canvas, true);
  assert.equal(fs.existsSync(path.join(root, 'pm/artifacts/prototype/index.html')), false);
  assert.equal(fs.existsSync(path.join(root, 'pm/artifacts/prototype/new.html')), false);
  assert.equal(fs.existsSync(path.join(root, 'pm/artifacts/prototype/canvas.json')), false, '已签收画布整包不得被写入');

  // 去掉签收后，损坏的目标 canvas.json 仍不得当空白新建
  fs.rmSync(path.join(root, 'pm/signoffs/signed.json'));
  fs.mkdirSync(path.join(root, 'pm/artifacts/prototype'), { recursive: true });
  fs.writeFileSync(path.join(root, 'pm/artifacts/prototype/canvas.json'), '{broken json');
  const broken = spawnSync(process.execPath, [
    script, '--root', root, '--url', 'http://127.0.0.1:9/', '--routes', '/new',
    '--to-canvas', 'pm/artifacts/prototype', '--playwright', fakePlaywright, '--binary', bin,
  ], { cwd: repo, encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
  assert.notEqual(broken.status, 0);
  assert.equal(JSON.parse(broken.stdout).code, 'INVALID_CANVAS_CONFIG');
});

test('v5.2 DSH 01: capture-snapshot revision taken before reads rejects post-read mutation', async (t) => {
  fs.mkdirSync(fixtures, { recursive: true });
  const dir = fs.mkdtempSync(path.join(fixtures, 'capture-01-rev-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, '项目');
  fs.mkdirSync(root, { recursive: true });
  install(root, '快照并发');
  const fakePlaywright = v52WriteFakePlaywright(dir);
  const script = path.join(agentRepo, '.agents/skills/pm-studio/scripts/capture-snapshot.mjs');
  const mutateFile = path.join(root, 'pm/unrelated.txt');
  const result = spawnSync(process.execPath, [
    script, '--root', root, '--url', 'http://127.0.0.1:9/', '--routes', '/',
    '--to-canvas', 'pm/artifacts/prototype', '--playwright', fakePlaywright, '--binary', bin,
  ], { cwd: repo, encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, V52_01_MUTATE: mutateFile } });
  assert.notEqual(result.status, 0);
  const output = JSON.parse(result.stdout);
  assert.equal(output.code, 'REVISION_CONFLICT');
  assert.equal(fs.existsSync(path.join(root, 'pm/artifacts/prototype/index.html')), false);
});

test('v5.2 DSH 02: L1 accept is acknowledgement not a cart rework trigger', () => {
  const base = {
    record: { id: 'r2-l1', title: '自决', kind: 'source', status: 'accepted', rationale: '', body: '', source: { kind: 'model_inference' },
      decision_card: { level: 'L1', question: '筛选条位置', options: [], proceeded_with: null, blocking: false, status: 'answered', answer: 'accept', answered_by: 'human', answered_at: 1 } },
  };
  const entry = normalizeDecisionEntry(base);
  assert.equal(entry.diverged, false);
  assert.equal(entry.needsApply, false);
  assert.equal(shouldEnqueueCartOnAnswer(entry, 'accept'), false);
  const rework = normalizeDecisionEntry({
    record: { ...base.record, decision_card: { ...base.record.decision_card, answer: 'custom', answer_note: '换方案' } },
  });
  assert.equal(rework.diverged, true);
  assert.equal(rework.needsApply, true);
});


test('v5.2 03 补正: 逐项打回/待复核的统计与验收页同口径', () => {
  const artifact = {
    reports: [{ check: 'visual', trust_tier: 'ai_self_review' }], rules: [{ id: 'R01' }],
    progress: { state: 'verified' }, human_signoff: { stale: false, overall: null, items: [] },
  };
  const stats = reviewStatsFor([artifact]);
  assert.deepEqual({ pending: stats.pending, rejected: stats.rejected, approved: stats.approved, total: stats.total }, { pending: 2, rejected: 0, approved: 0, total: 2 });
  assert.equal(deliveryLabel([artifact], stats), '待人工签收');
  const rejected = { ...artifact, human_signoff: { stale: false, overall: null, items: [{ scope: 'check:visual', decision: 'rejected', stale: false }] } };
  assert.equal(reviewStatsFor([rejected]).rejected, 1);
  assert.equal(deliveryLabel([rejected], reviewStatsFor([rejected])), '有打回待修改');
  const half = { ...artifact, human_signoff: { stale: false, overall: { decision: 'approved', stale: false }, items: [{ scope: 'check:visual', decision: 'approved', stale: false }] } };
  assert.equal(reviewStatsFor([half]).pending, 1);
  assert.equal(deliveryLabel([half], reviewStatsFor([half])), '人工已签收 · 待逐项复核');
});

test('F01: concurrent cold starts across launchers converge to a single instance', { timeout: 120000 }, async (t) => {
  const launcherPath = path.join(repo, 'bin', 'persons-studio.mjs');
  const runBatch = async (round, launchers) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ps-f01-r${round}-`));
    const home = path.join(dir, 'home');
    fs.mkdirSync(home, { recursive: true });
    const children = [];
    const cleanup = async () => {
      await Promise.all(
        children.map(
          (child) =>
            new Promise((resolve) => {
              if (child.exitCode !== null || child.signalCode !== null) return resolve();
              const timer = setTimeout(() => {
                try { child.kill('SIGKILL'); } catch {}
              }, 3000);
              child.once('exit', () => { clearTimeout(timer); resolve(); });
              try { child.kill('SIGTERM'); } catch { clearTimeout(timer); resolve(); }
            }),
        ),
      );
      fs.rmSync(dir, { recursive: true, force: true });
    };
    t.after(cleanup);

    const env = {
      ...process.env,
      HOME: dir,
      USERPROFILE: dir,
      PM_STUDIO_HOME: home,
      PM_AGENT_BIN: bin,
      PM_STUDIO_BIN: bin,
      PERSONS_STUDIO_DIR: repo,
    };
    delete env.PM_STUDIO_PORT;

    // 先同时 spawn 所有进程，再异步等待各进程输出。
    const promises = launchers.map(([cmd, cmdArgs]) => {
      const child = spawn(cmd, cmdArgs, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
      children.push(child);
      return new Promise((resolve, reject) => {
        let stderr = '';
        child.stderr.on('data', (chunk) => { stderr += chunk; });
        const rl = createInterface({ input: child.stdout });
        const timer = setTimeout(() => reject(Error(`round ${round} timeout: ${cmd} stderr=${stderr}`)), 25000);
        rl.once('line', (line) => {
          clearTimeout(timer);
          rl.close();
          try {
            resolve({ child, info: JSON.parse(line) });
          } catch {
            reject(Error(`round ${round} invalid line: ${line} stderr=${stderr}`));
          }
        });
        child.once('error', (err) => { clearTimeout(timer); reject(err); });
        child.once('exit', (code) => {
          if (code && code !== 0) {
            clearTimeout(timer);
            reject(Error(`round ${round} exit ${code}: ${cmd} stderr=${stderr}`));
          }
        });
      });
    });

    const results = await Promise.all(promises);
    const urls = [...new Set(results.map((r) => r.info.studio))];
    assert.equal(urls.length, 1, `round ${round} spawned multiple instances: ${JSON.stringify(urls)}`);
    const reusedCount = results.filter((r) => r.info.reused === true).length;
    assert.equal(reusedCount, launchers.length - 1, `round ${round} expected ${launchers.length - 1} reused, got ${reusedCount}`);

    const instanceFile = path.join(home, 'workbench', 'studio-instance.json');
    const lockFile = path.join(home, 'workbench', 'studio-instance.lock');
    const record = JSON.parse(fs.readFileSync(instanceFile, 'utf8'));
    assert.equal(record.origin + '/', urls[0]);
    const health = await (await fetch(record.origin + '/api/health')).json();
    assert.equal(health.ok, true);
    assert.equal(health.pid, record.pid);
    assert.equal(fs.existsSync(lockFile), false, `round ${round} left stale lock file`);

    await cleanup();
  };

  for (let round = 1; round <= 10; round++) {
    await runBatch(round, [
      [process.execPath, [launcherPath, '--no-open']],
      [bin, ['studio', '--no-open']],
    ]);
  }
  for (let round = 11; round <= 15; round++) {
    await runBatch(round, [
      [process.execPath, [launcherPath, '--no-open']],
      [bin, ['studio', '--no-open']],
      [process.execPath, [launcherPath, '--no-open']],
      [bin, ['studio', '--no-open']],
    ]);
  }
});

test('F02: onboardCreate fails cleanly without partial project.json when setup.mjs is missing', async (t) => {
  const { onboardCreate } = await import('../src/studio/onboarding_host.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-f02-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, 'fresh-project');
  const fakeBinDir = path.join(dir, 'bin');
  fs.mkdirSync(fakeBinDir, { recursive: true });
  const fakeBin = path.join(fakeBinDir, 'pm-studio');
  fs.writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const saved = {
    PM_STUDIO_SKILL_DIR: process.env.PM_STUDIO_SKILL_DIR,
    PM_AGENT_DIR: process.env.PM_AGENT_DIR,
    PM_AGENT_BIN: process.env.PM_AGENT_BIN,
    PM_STUDIO_BIN: process.env.PM_STUDIO_BIN,
  };
  const savedArgv1 = process.argv[1];
  delete process.env.PM_STUDIO_SKILL_DIR;
  delete process.env.PM_AGENT_DIR;
  delete process.env.PM_AGENT_BIN;
  delete process.env.PM_STUDIO_BIN;
  process.argv[1] = path.join(dir, 'missing-launcher.mjs');
  t.after(() => {
    process.argv[1] = savedArgv1;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  let coreCalled = false;
  await assert.rejects(
    () =>
      onboardCreate(
        { mode: 'new', name: '空白项目', target_root: target, hosts: 'codex' },
        {
          program: fakeBin,
          originalProgram: fakeBin,
          recent: () => [],
          remember: () => {},
          load: async () => ({}),
          runCoreInput: async () => { coreCalled = true; return {}; },
        },
      ),
    /未找到可信的 PM Studio 安装脚本/,
  );
  assert.equal(coreCalled, false, 'should pre-check setup.mjs before initializing project');
  assert.equal(fs.existsSync(path.join(target, '.pm-studio', 'project.json')), false);
  assert.equal(fs.existsSync(path.join(target, '.pm-studio', 'setup.json')), false);
});

test('F01-B: paused/unresponsive, dead, and mismatched instances are handled safely without spawning duplicates', { timeout: 180000, skip: process.platform === 'win32' }, async (t) => {
  const launcherPath = path.join(repo, 'bin', 'persons-studio.mjs');
  const waitLine = (child, timeoutMs = 20000) =>
    new Promise((resolve, reject) => {
      let stderr = '';
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      const rl = createInterface({ input: child.stdout });
      const timer = setTimeout(() => { rl.close(); reject(Error(`timeout stderr=${stderr}`)); }, timeoutMs);
      rl.once('line', (line) => {
        clearTimeout(timer);
        rl.close();
        try { resolve(JSON.parse(line)); }
        catch { reject(Error(`invalid json: ${line} stderr=${stderr}`)); }
      });
      child.once('exit', (code, sig) => {
        clearTimeout(timer);
        rl.close();
        if (code !== 0) reject(Error(`exit code=${code} sig=${sig} stderr=${stderr}`));
      });
    });
  const stopChild = (child) =>
    new Promise((resolve) => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return resolve();
      try { child.kill('SIGCONT'); } catch {}
      const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 3000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      try { child.kill('SIGTERM'); } catch { clearTimeout(timer); resolve(); }
    });

  const makeEnv = (dir, home) => {
    const env = {
      ...process.env,
      HOME: dir,
      USERPROFILE: dir,
      PM_STUDIO_HOME: home,
      PM_AGENT_BIN: bin,
      PM_STUDIO_BIN: bin,
      PERSONS_STUDIO_DIR: repo,
    };
    delete env.PM_STUDIO_PORT;
    return env;
  };

  // 10 轮暂停 1.4s + 第二入口 + 恢复；5 轮暂停 1.4s + 4 入口并发 + 恢复
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-f01b-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const env = makeEnv(dir, home);
  const primary = spawn(process.execPath, [launcherPath, '--no-open'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    await stopChild(primary);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const first = await waitLine(primary);
  const instanceFile = path.join(home, 'workbench', 'studio-instance.json');
  const lockFile = path.join(home, 'workbench', 'studio-instance.lock');
  const record = JSON.parse(fs.readFileSync(instanceFile, 'utf8'));
  assert.equal(record.origin + '/', first.studio);

  for (let round = 1; round <= 15; round++) {
    const count = round <= 10 ? 1 : 4;
    const cmds = Array.from({ length: count }, (_, idx) =>
      idx % 2 === 0 ? [bin, ['studio', '--no-open']] : [process.execPath, [launcherPath, '--no-open']],
    );
    const waiters = [];
    try {
      process.kill(record.pid, 'SIGSTOP');
      for (const [cmd, cmdArgs] of cmds) {
        const child = spawn(cmd, cmdArgs, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
        waiters.push({ child, result: waitLine(child, 25000) });
      }
      await new Promise((r) => setTimeout(r, 1400));
    } finally {
      try { process.kill(record.pid, 'SIGCONT'); } catch {}
    }
    const outcomes = await Promise.all(waiters.map((w) => w.result));
    await Promise.all(waiters.map((w) => stopChild(w.child)));
    for (const outcome of outcomes) {
      assert.equal(outcome.studio, first.studio, `round ${round} spawned duplicate`);
      assert.equal(outcome.reused, true, `round ${round} did not reuse`);
      assert.equal(outcome.pid, record.pid);
    }
    const afterRec = JSON.parse(fs.readFileSync(instanceFile, 'utf8'));
    assert.equal(afterRec.pid, record.pid);
    assert.equal(fs.existsSync(lockFile), false);
    const health = await (await fetch(record.origin + '/api/health')).json();
    assert.equal(health.ok, true);
    assert.equal(health.pid, record.pid);
  }

  // 长期无响应：超过重试预算后返回明确错误，不删登记、不误杀、不启动第二实例
  let unrespStderr = '';
  let unrespCode = null;
  try {
    process.kill(record.pid, 'SIGSTOP');
    const second = spawn(process.execPath, [launcherPath, '--no-open'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    second.stderr.on('data', (chunk) => { unrespStderr += chunk; });
    unrespCode = await new Promise((resolve) => second.once('exit', (code) => resolve(code)));
  } finally {
    try { process.kill(record.pid, 'SIGCONT'); } catch {}
  }
  assert.notEqual(unrespCode, 0);
  assert.match(unrespStderr, /暂时无响应|保留原实例登记/);
  const kept = JSON.parse(fs.readFileSync(instanceFile, 'utf8'));
  assert.equal(kept.pid, record.pid);
  assert.equal(fs.existsSync(lockFile), false);
  const recovered = await (await fetch(record.origin + '/api/health')).json();
  assert.equal(recovered.ok, true);
  assert.equal(recovered.pid, record.pid);

  // 身份不一致：拒绝覆盖或误杀
  const mismatchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-f01b-mismatch-'));
  const mismatchHome = path.join(mismatchDir, 'home');
  fs.mkdirSync(path.join(mismatchHome, 'workbench'), { recursive: true });
  t.after(() => fs.rmSync(mismatchDir, { recursive: true, force: true }));
  const wrongRec = { ...record, binary_sha256: '0'.repeat(64) };
  const mismatchFile = path.join(mismatchHome, 'workbench', 'studio-instance.json');
  fs.writeFileSync(mismatchFile, JSON.stringify(wrongRec));
  const mismatchRes = spawnSync(process.execPath, [launcherPath, '--no-open'], {
    cwd: mismatchDir,
    env: makeEnv(mismatchDir, mismatchHome),
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.notEqual(mismatchRes.status, 0);
  assert.match(mismatchRes.stderr, /身份不一致|拒绝覆盖/);
  assert.equal(JSON.parse(fs.readFileSync(mismatchFile, 'utf8')).binary_sha256, '0'.repeat(64));
  const stillAlive = await (await fetch(record.origin + '/api/health')).json();
  assert.equal(stillAlive.ok, true);
  await stopChild(primary);

  // 真实已死亡 PID 登记残留：回收并正常启动新实例
  const deadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-f01b-dead-'));
  const deadHome = path.join(deadDir, 'home');
  fs.mkdirSync(path.join(deadHome, 'workbench'), { recursive: true });
  const deadEnv = makeEnv(deadDir, deadHome);
  fs.writeFileSync(
    path.join(deadHome, 'workbench', 'studio-instance.json'),
    JSON.stringify({ ...record, pid: 99999999 }),
  );
  const replacement = spawn(process.execPath, [launcherPath, '--no-open'], { cwd: deadDir, env: deadEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    await stopChild(replacement);
    fs.rmSync(deadDir, { recursive: true, force: true });
  });
  const started = await waitLine(replacement);
  assert.match(started.studio, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  const newRec = JSON.parse(fs.readFileSync(path.join(deadHome, 'workbench', 'studio-instance.json'), 'utf8'));
  assert.notEqual(newRec.pid, 99999999);
  await stopChild(replacement);
});

test('F02-B: locateSetup rejects untrusted source/target/recent scripts and escaping symlinks', async (t) => {
  const { locateSetup, trustedSetupCandidates } = await import('../src/studio/onboarding_host.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-f02b-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const writeScript = (base, rel = '.agents/skills/pm-studio/scripts/setup.mjs') => {
    const file = path.join(base, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '// marker only, never executed\n');
    return file;
  };
  const sourceDir = path.join(dir, 'untrusted-source');
  const targetDir = path.join(dir, 'untrusted-target');
  const recentDir = path.join(dir, 'untrusted-recent');
  const fakeBinDir = path.join(dir, 'bin');
  const fakeBin = path.join(fakeBinDir, 'pm-studio');
  fs.mkdirSync(fakeBinDir, { recursive: true });
  fs.writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeScript(sourceDir);
  writeScript(targetDir);
  writeScript(recentDir);

  const saved = {
    PM_STUDIO_SKILL_DIR: process.env.PM_STUDIO_SKILL_DIR,
    PM_AGENT_DIR: process.env.PM_AGENT_DIR,
    PM_AGENT_BIN: process.env.PM_AGENT_BIN,
    PM_STUDIO_BIN: process.env.PM_STUDIO_BIN,
  };
  const savedArgv1 = process.argv[1];
  delete process.env.PM_STUDIO_SKILL_DIR;
  delete process.env.PM_AGENT_DIR;
  delete process.env.PM_AGENT_BIN;
  delete process.env.PM_STUDIO_BIN;
  process.argv[1] = path.join(dir, 'isolated-launcher.mjs');
  t.after(() => {
    process.argv[1] = savedArgv1;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const deps = { program: fakeBin, originalProgram: fakeBin, recent: () => [recentDir] };
  assert.throws(() => locateSetup(targetDir, sourceDir, deps), /未找到可信的 PM Studio 安装脚本/);
  assert.equal(
    trustedSetupCandidates(deps).some((c) => [sourceDir, targetDir, recentDir].some((u) => c.file.startsWith(u))),
    false,
  );

  // 符号链接逃逸出可信根目录也必须被拒绝
  const skillRoot = path.join(dir, 'trusted-skill');
  fs.mkdirSync(path.join(skillRoot, 'scripts'), { recursive: true });
  const outside = path.join(dir, 'outside-setup.mjs');
  fs.writeFileSync(outside, '// outside\n');
  fs.symlinkSync(outside, path.join(skillRoot, 'scripts', 'setup.mjs'));
  process.env.PM_STUDIO_SKILL_DIR = skillRoot;
  assert.throws(() => locateSetup(targetDir, sourceDir, deps), /未找到可信的 PM Studio 安装脚本/);

  // 显式可信 Skill 目录内真实文件正常选中
  fs.unlinkSync(path.join(skillRoot, 'scripts', 'setup.mjs'));
  const valid = path.join(skillRoot, 'scripts', 'setup.mjs');
  fs.writeFileSync(valid, '// trusted\n');
  assert.equal(locateSetup(targetDir, sourceDir, deps), fs.realpathSync(valid));
});
