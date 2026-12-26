import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { bin, repo, call, install, start } from './project_studio_fixture.mjs';
import { deliveryLabel } from '../src/studio/verify_view.mjs';

test(
  'v4 WP3: pm-prototypes three-state slot host, third-party project tab and standalone canvas',
  { timeout: 120000 },
  async (t) => {
    const { studio, root, home, post, dir } = await start(t);
    install(root, '三态项目');
    const proto = path.join(root, 'pm/artifacts/proto');
    fs.mkdirSync(proto, { recursive: true });
    fs.writeFileSync(path.join(proto, 'index.html'), '<!doctype html><h1 id="hero">三态画布</h1>');
    const source = path.join(dir, 'slot-tab-plugin');
    fs.mkdirSync(path.join(source, 'ui'), { recursive: true });
    fs.writeFileSync(
      path.join(source, 'plugin.json'),
      JSON.stringify({
        protocol: 2,
        id: 'ext-slot',
        name: '外部插槽',
        version: '1.0.0',
        scope: 'project',
        pack: 'community',
        runtime: { kind: 'slot' },
        contributes: {
          views: [
            { id: 'panel', title: '外部面板', slot: 'project-tab', entry: 'ui/tab.html', order: 50, standalone: false },
          ],
        },
      }),
    );
    fs.writeFileSync(path.join(source, 'ui/tab.html'), '<!doctype html><p>外部项目面板 就绪</p>');
    await post('workbench_action', { tool: 'workbench_plugin_install', input: { source } });
    const opened = await post('open', { path: root });
    const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(studio);
    await page.getByRole('heading', { name: '工作台' }).waitFor();
    await page.locator('.wb-project-row').first().click();
    await page.locator('.project-name').filter({ hasText: '三态项目' }).waitFor();
    let names = await page.locator('.primary-nav button').allInnerTexts();
    assert.deepEqual(names, ['概览', '调研', '清单', '流程', '文档', '原型', '验收', '外部面板']);
    await page.getByRole('button', { name: '原型', exact: true }).click();
    await page.locator('.canvas-host iframe.canvas-frame').first().waitFor({ timeout: 20000 });
    await page.getByRole('button', { name: '外部面板', exact: true }).click();
    const externalFrame = page.locator('.slot-tab iframe').first();
    await externalFrame.waitFor();
    assert.equal(await externalFrame.getAttribute('sandbox'), 'allow-scripts allow-forms');
    await page.frameLocator('.slot-tab iframe').getByText('外部项目面板 就绪').waitFor();
    await page.locator('.engine-entry').click();
    await page.locator('.engine-debug-note').waitFor();

    await post('workbench_action', {
      tool: 'workbench_plugin_set_enabled',
      input: { id: 'pm-prototypes', enabled: false },
    });
    await page.reload();
    await page.locator('.project-name').filter({ hasText: '三态项目' }).waitFor();
    await page.waitForFunction(() => ![...document.querySelectorAll('.primary-nav button')].some((b) => b.textContent === '原型'));
    names = await page.locator('.primary-nav button').allInnerTexts();
    assert.equal(names.includes('原型'), false);
    assert.deepEqual(names, ['概览', '调研', '清单', '流程', '文档', '验收', '外部面板']);
    const denied = await post('canvas', { key: opened.key, dir: 'pm/artifacts/proto', embedded: true }, 400);
    assert.match(denied.error, /PLUGIN_DISABLED|已禁用/);
    await page.getByRole('button', { name: '文档', exact: true }).click();
    await page.locator('.primary-nav [aria-current=page]').waitFor();

    await post('workbench_action', {
      tool: 'workbench_plugin_set_enabled',
      input: { id: 'pm-prototypes', enabled: true },
    });
    await page.reload();
    await page.locator('.project-name').filter({ hasText: '三态项目' }).waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('.primary-nav button')].some((b) => b.textContent === '原型'));

    // 独立态：即使工作台禁用了 pm-prototypes，独立 `pm-studio canvas` 仍正常启动。
    await post('workbench_action', {
      tool: 'workbench_plugin_set_enabled',
      input: { id: 'pm-prototypes', enabled: false },
    });
    const child = spawn(bin, ['--root', root, 'canvas', 'pm/artifacts/proto', '--no-open'], {
      env: { ...process.env, PM_STUDIO_HOME: home, PM_STUDIO_HOST: 'cli' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    t.after(() => child.kill());
    const [line] = await once(createInterface({ input: child.stdout }), 'line');
    const started = JSON.parse(line);
    assert.match(started.canvas, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.ok(started.boards >= 1);
    child.kill();
    assert.deepEqual(errors, []);
  },
);

test(
  'v4 WP5: PRD 0-token edit, lock, comment pin, command dispatch and AI review bar; discovery confidence board',
  { timeout: 120000 },
  async (t) => {
    const { studio, root, post } = await start(t);
    install(root, '调研项目');
    const docPath = 'pm/artifacts/prd.md';
    fs.mkdirSync(path.join(root, 'pm/artifacts'), { recursive: true });
    fs.writeFileSync(
      path.join(root, docPath),
      '# 预约规则\n\n## [R01] 预约时段\n- **status**: decided\n- **source_refs**: rec-confirmed\n- **actor**: 用户\n- **precondition**: 已登录\n- **decision**: 可预约 9:00-18:00\n- **effect**: 选定时间段\n- **failure**: 未选时间不能提交\n\n## [R02] 取消规则\n取消需提前 1 小时，原说明保持可读。\n\n## 预约范围\n| 时段 | 可预约 |\n| --- | --- |\n| 09:00-12:00 | 是 |\n\n### 约束\n单次预约不超过 2 小时。\n',
    );
    const record = (id, title, sourceKind, status, body) => ({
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
    });
    const rev = call(root, 'project_open', {}).revision;
    call(root, 'changes_prepare', {
      operation_id: 'seed-discovery', expected_revision: rev, reason: '调研看板测试数据', artifacts: [],
      records: [
        record('rec-confirmed', '用户原话：工作日可预约', 'user_statement', 'accepted', '用户确认工作日可预约。'),
        record('rec-external', '外部观察：竞品预约限制', 'external_observation', 'proposed', '竞品要求在 24 小时前取消。'),
        record('rec-infer', '模型推断：高峰时段加价', 'model_inference', 'proposed', '基于历史流量的推断。'),
        record('rec-infer2', '模型推断：短信提醒', 'model_inference', 'proposed', '可能需要短信提醒。'),
      ],
    });
    call(root, 'changes_apply', { operation_id: 'seed-discovery-apply', expected_revision: rev, input: { id: 'seed-discovery' } });
    const revAfterSeed = call(root, 'project_open', {}).revision;
    await post('open', { path: root });

    const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(studio);
    await page.getByRole('heading', { name: '工作台' }).waitFor();
    await page.locator('.wb-project-row').first().click();
    await page.locator('.project-name').filter({ hasText: '调研项目' }).waitFor();

    // 调研视图：三级置信度分栏、确认采纳、派单补研。
    await page.getByRole('button', { name: '调研', exact: true }).click();
    await page.locator('.discovery-cards').waitFor();
    assert.match(await page.locator('.discovery-card[data-record-id="rec-confirmed"]').innerText(), /已确认事实/);
    assert.match(await page.locator('.discovery-card[data-record-id="rec-confirmed"]').innerText(), /工作日可预约/);
    assert.equal(await page.locator('.discovery-card.discovery-confirmed[data-record-id="rec-infer"]').count(), 0);
    const externalColumn = page.locator('.discovery-card.discovery-external[data-record-id="rec-external"]');
    assert.match(await externalColumn.innerText(), /参考外部规范/);
    assert.equal(await externalColumn.locator('a[href="https://example.test/rec-external"]').count(), 1);
    assert.equal((await page.locator('.discovery-view').innerText()).includes('web_fetch HTTP 200'), false);
    const inferCard = page.locator('.discovery-card[data-record-id="rec-infer"]');
    assert.match(await inferCard.innerText(), /AI 推断 · 待拍板/);
    await inferCard.getByRole('button', { name: '采纳当前推荐方案', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.discovery-card[data-record-id="rec-infer"]')?.textContent.includes('已采纳'));
    const accepted = call(root, 'context_read', { id: 'rec-infer' });
    assert.equal(accepted.record.status, 'accepted');
    assert.notEqual(call(root, 'project_open', {}).revision, revAfterSeed);
    const infer2 = page.locator('.discovery-card[data-record-id="rec-infer2"]');
    await infer2.getByRole('button', { name: '暂不拍板，加入下轮补研清单', exact: true }).click();
    await page.waitForTimeout(600);
    const cartAfterResearch = await post('review_cart_read', { key: (await post('open', { path: root })).key });
    assert.ok(cartAfterResearch.items.some((item) => item.kind === 'decision_choice' && item.action === 'research' && item.record_id === 'rec-infer2'));
    assert.equal(await page.locator('.handoff-wake-bar').count(), 0);
    await infer2.getByRole('button', { name: '改用其他方案', exact: true }).click();
    await page.locator('.discovery-alternative').fill('改为短信加应用内推送');
    await page.getByRole('button', { name: '确认我的方案', exact: true }).click();
      assert.equal(call(root, 'context_read', { id: 'rec-infer2' }).record.status, 'superseded');
    assert.equal(await page.locator('.discovery-ledger').count(), 0);

    // PRD 视图：规则徽章、双击编辑自动保存、锁定、批注、⌘I 派单、AI 审阅浮条。
    await page.getByRole('button', { name: '文档', exact: true }).click();
    await page.locator('.prd-view .prd-section').first().waitFor();
    await page.locator('.prd-view[data-loaded="true"]').waitFor();
    const humanRule = page.locator('.prd-section[data-anchor="R01"] .prd-rule-card');
    await humanRule.waitFor();
    assert.match(await humanRule.innerText(), /业务决定/);
    assert.match(await humanRule.innerText(), /可预约 9:00-18:00/);
    assert.equal(await page.locator('.prd-section[data-anchor="R01"] .prd-rule-badge').count(), 0);

    // v4.5 WP4：默认阅读态只用中文业务标题，机器编号退为灰色角标；每节只剩「加批注 / 锁定」两个轻操作。
    assert.equal(await page.locator('.prd-section[data-anchor="R01"] .prd-section-head > .prd-section-title').innerText(), '预约时段');
    assert.equal(await page.locator('.prd-section[data-anchor="R01"] .prd-rule-id').innerText(), 'R01');
    assert.equal(await page.locator('.prd-section-title').filter({ hasText: /R0\d/ }).count(), 0);
    assert.deepEqual(
      await page.locator('.prd-section[data-anchor="R01"] .prd-section-tools button').allInnerTexts(),
      ['加批注', '锁定（禁止 AI 改写）'],
    );
    assert.deepEqual(await page.locator('.prd-toc .doc-toc-text').allTextContents(), ['预约规则', '预约时段', '取消规则', '预约范围', '约束']);
    assert.equal(await page.locator('.prd-section[data-anchor="R02"] .prd-section-title').innerText(), '取消规则');
    assert.equal(await page.locator('.prd-contract-sync-status').innerText(), '规则契约 1 条 · 保存后自动同步');
    assert.equal(fs.existsSync(path.join(root, 'pm/artifacts/prd.rules.json')), false);

    // v4.5 WP4：H3 嵌在所属 H2 容器里；表格受保护——单击单元格原地改值，整表走独立源码编辑区。
    const scopeSection = page.locator('.prd-section[data-level="2"]').filter({ has: page.getByRole('heading', { name: '预约范围', exact: true }) });
    assert.equal(await scopeSection.locator(':scope > .prd-children > .prd-section > .prd-section-head > .prd-section-title').innerText(), '约束');
    const firstCell = scopeSection.locator('table > tr').nth(1).locator('td').first();
    await firstCell.click();
    await scopeSection.locator('input.prd-cell-input').fill('10:00-12:00');
    await scopeSection.locator('input.prd-cell-input').press('Enter');
    await scopeSection.locator('table > tr').nth(1).locator('td').first().filter({ hasText: '10:00-12:00' }).waitFor();
    // 单元格保存后表格会按列宽重新对齐，按单元格内容而不是原空格断言。
    assert.match(fs.readFileSync(path.join(root, docPath), 'utf8'), /\|\s*10:00-12:00\s*\|\s*是\s*\|/);
    assert.equal(fs.readFileSync(path.join(root, docPath), 'utf8').includes('09:00-12:00'), false);
    await scopeSection.locator('.prd-table-wrap').hover();
    await scopeSection.getByRole('button', { name: '编辑表格源码', exact: true }).click();
    const sourceDialog = page.locator('dialog.prd-protected-dialog[open]');
    await sourceDialog.waitFor();
    await sourceDialog.locator('textarea.prd-protected-source').fill('| 时段 | 可预约 |\n| --- | --- |\n| 10:00-12:00 | 是 |\n| 14:00-18:00 | 是 |');
    await sourceDialog.getByRole('button', { name: '保存', exact: true }).click();
    await sourceDialog.waitFor({ state: 'detached' });
    await scopeSection.locator('table > tr').nth(2).locator('td').first().filter({ hasText: '14:00-18:00' }).waitFor();
    assert.match(fs.readFileSync(path.join(root, docPath), 'utf8'), /\|\s*14:00-18:00\s*\|\s*是\s*\|/);
    assert.ok(fs.readFileSync(path.join(root, docPath), 'utf8').includes('### 约束\n单次预约不超过 2 小时。'));

    // v4.5 WP4：改动章节出现左侧变更竖条并计入右上角变更篮；保存后规则契约静默同步并落盘。
    await page.locator('.prd-section[data-anchor="R02"] .prd-section-body').click();
    await page.locator('textarea.prd-editor').fill('取消需提前 1 小时，原说明保持可读。节假日不可预约。');
    await page.locator('textarea.prd-editor').press('Control+Enter');
    await page.locator('.prd-section[data-anchor="R02"].prd-has-diff').waitFor();
    await page.locator('.doc-toc-link[data-anchor="R02"].has-change').waitFor();
    await page.locator('.prd-section[data-anchor="R02"] > .prd-diff-gutter').waitFor();
    assert.equal(await page.locator('.prd-section[data-anchor="R02"] > .prd-diff-gutter').count(), 1);
    assert.equal(await page.locator('.prd-contract-sync-status').innerText(), '规则契约已自动同步 · 1 条规则');
    assert.ok(JSON.stringify(JSON.parse(fs.readFileSync(path.join(root, 'pm/artifacts/prd.rules.json'), 'utf8'))).includes('R01'));
    const cartAfterPrd = await post('review_cart_read', { key: (await post('open', { path: root })).key });
    const prdDiffItem = cartAfterPrd.items.find((item) => item.id === `prd_diff:${docPath}`);
    assert.ok(prdDiffItem?.diff?.changed_sections?.some((section) => section.anchor === 'R02'));
    await page.waitForFunction(
      (expected) => document.querySelector('.review-cart-button-label')?.textContent === expected,
      `变更篮 (${cartAfterPrd.count})`,
    );

    const body = page.locator('.prd-section[data-anchor="R01"] .prd-section-body');
    await body.click();
    await page.locator('textarea.prd-editor').fill('新的预约时段说明：09:00-18:00 可预约');
    await page.locator('textarea.prd-editor').press('Control+Enter');
    await page.waitForFunction(() => document.querySelector('.prd-section[data-anchor="R01"]')?.textContent.includes('新的预约时段说明'));
    await page.reload();
    await page.locator('.prd-view .prd-section').first().waitFor();
    await page.waitForFunction(() => document.querySelector('.prd-section[data-anchor="R01"]')?.textContent.includes('新的预约时段说明'));
    await page.locator('.prd-view[data-loaded="true"]').waitFor();
    const diskAfterParentEdit = fs.readFileSync(path.join(root, docPath), 'utf8');
    assert.ok(diskAfterParentEdit.includes('新的预约时段说明'));
    assert.ok(diskAfterParentEdit.includes('## [R01] 预约时段') && diskAfterParentEdit.includes('## [R02] 取消规则'));
    await page.locator('.prd-section[data-anchor="R01"]').getByRole('button', { name: '锁定（禁止 AI 改写）', exact: true }).click();
    await page.locator('.prd-section[data-anchor="R01"] .prd-lock').waitFor();
    let blocked;
    try {
      call(root, 'doc_edit', { path: docPath, action: 'replace_section', anchor: 'R01', content: 'AI 不应写入' });
    } catch (e) {
      blocked = JSON.parse(e.stderr.toString());
    }
    assert.equal(blocked?.code, 'CLAUSE_LOCKED');
    await page.locator('.prd-section[data-anchor="R01"]').getByRole('button', { name: '加批注', exact: true }).click();
    await page.getByLabel('批注内容').fill('这里需要确认时段边界');
    await page.getByRole('button', { name: '保存批注', exact: true }).click();
    await page.locator('.prd-section[data-anchor="R01"] .prd-comment-count').waitFor();
    assert.match(await page.locator('.prd-section[data-anchor="R01"] .prd-comments').innerText(), /这里需要确认时段边界/);
    await page.locator('.doc-toc-link').filter({ hasText: '预约时段' }).first().click();
    await page.keyboard.press('Meta+i');
    await page.locator('.prd-request-dialog[open]').waitFor();
    await page.getByLabel('派单指令').fill('把预约时段边界写清楚');
    await page.getByRole('button', { name: '发送派单', exact: true }).click();
    await page.waitForTimeout(500);
    const afterDispatch = call(root, 'workbench_requests', { action: 'list', scope: 'project' });
    assert.ok(afterDispatch.requests.some((item) => item.kind === 'doc' && item.target?.anchor === 'R01' && (item.prompt || '').includes('把预约时段边界写清楚')));
    const docWake = page.locator('.handoff-wake-bar');
    await docWake.waitFor();
    assert.match(await docWake.innerText(), /prd\.md · 预约时段/);
    await docWake.getByRole('button', { name: '关闭', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '一键生成/更新规则契约', exact: true }).count(), 0);
    // 上面的编辑把唯一一条规则条款改成了普通说明：没有可同步的规则时如实显示未绑定，不再固定显示「已同步」。
    assert.equal(await page.locator('.prd-contract-sync-status').innerText(), '未绑定规则契约 · 仅保存文档');
    assert.equal(await page.locator('.doc-toc-link[data-anchor="R01"].has-change').count(), 1);

    // 外部模拟 AI 用 group_id 改未锁定 R02 -> 审阅浮条出现 -> 整轮撤回恢复原稿且保留人类已编辑 R01。
    const beforeGroup = fs.readFileSync(path.join(root, docPath), 'utf8');
    call(root, 'doc_edit', {
      path: docPath, action: 'replace_section', anchor: 'R02',
      content: 'AI 整轮改的取消规则', owner: 'ai', actor_id: 'agent-review', group_id: 'g-review',
    });
    await page.reload();
    await page.locator('.prd-review-bar').waitFor();
    assert.equal((await page.locator('.prd-review-bar').innerText()).includes('g-review'), false);
    assert.equal(await page.locator('.prd-review-bar .verify-tech-tag').count(), 0);
    assert.match(await page.locator('.prd-review-bar strong').getAttribute('title'), /g-review/);
    await page.getByRole('button', { name: '整轮撤回', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.prd-section[data-anchor="R02"]')?.textContent.includes('取消需提前 1 小时'));
    assert.match(await page.locator('.prd-section[data-anchor="R01"]').innerText(), /新的预约时段说明/);
    assert.equal(await page.locator('.prd-review-bar').count(), 0);
    assert.ok(beforeGroup.includes('取消需提前 1 小时'));

    // 第二轮：采纳只清审阅态，不撤回内容。
    call(root, 'doc_edit', {
      path: docPath, action: 'replace_section', anchor: 'R02',
      content: '采纳后保留的 AI 修改', owner: 'ai', actor_id: 'agent-review-2', group_id: 'g-review-2',
    });
    await page.reload();
    await page.locator('.prd-review-bar').waitFor();
    await page.getByRole('button', { name: '采纳（清除审阅态）', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.prd-review-bar'));
    assert.match(await page.locator('.prd-section[data-anchor="R02"]').innerText(), /采纳后保留的 AI 修改/);
    assert.deepEqual(errors, []);
  },
);

test(
  'v4 WP6: verify matrix, rule jump, prototype jump and retro record into context_search',
  { timeout: 120000 },
  async (t) => {
    const { studio, root, post } = await start(t);
    install(root, '验收项目');
    fs.mkdirSync(path.join(root, 'pm/artifacts'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'pm/artifacts/verify-prd.md'),
      '# 验收规则\n\n## [R01] 锁定期限\n- **status**: decided\n- **source_refs**: user\n- **actor**: 用户\n- **precondition**: 连续失败\n- **decision**: 锁定 30 分钟\n- **effect**: 拒绝登录\n- **failure**: 未达阈值不锁\n',
    );
    const proto = path.join(root, 'pm/artifacts/proto');
    fs.mkdirSync(proto, { recursive: true });
    fs.writeFileSync(path.join(proto, 'index.html'), '<!doctype html><h1 data-trace-ref="R01">验收原型</h1>');
    const loaded = await post('open', { path: root });

    const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(studio);
    await page.getByRole('heading', { name: '工作台' }).waitFor();
    await page.locator('.wb-project-row').first().click();
    await page.locator('.project-name').filter({ hasText: '验收项目' }).waitFor();
    await page.getByRole('button', { name: '验收', exact: true }).click();
    await page.locator('.verify-view .verify-matrix').waitFor();
    const row = page.locator('.verify-rule-row[data-rule="R01"]');
    await row.waitFor();
    assert.equal((await row.innerText()).includes('[R01]'), false);
    assert.match(await row.locator('.verify-rule-title-cell').getAttribute('title'), /\[R01\]/);
    assert.match(await row.innerText(), /锁定 30 分钟/);
    await row.locator('.verify-rule-link').click();
    await page.locator('.prd-section[data-anchor="R01"].prd-jump-target').waitFor();
    assert.equal(await page.locator('.primary-nav [aria-current]').innerText(), '文档');
    await page.getByRole('button', { name: '验收', exact: true }).click();
    await page.locator('.verify-rule-row[data-rule="R01"]').waitFor();
    await page.locator('.verify-rule-row[data-rule="R01"]').getByRole('button', { name: '查看原型', exact: true }).click();
    await page.locator('.prototype-view').waitFor();
    await page.getByRole('button', { name: '验收', exact: true }).click();
    await page.locator('.verify-rule-row[data-rule="R01"]').waitFor();
    await page.getByLabel('复盘标题').fill('登录锁定复盘');
    await page.getByLabel('复盘内容').fill('登录锁定复盘：先明确定义失败阈值，再写异常恢复流程。');
    await page.getByRole('button', { name: '沉淀为可复用经验', exact: true }).click();
    await page.locator('.verify-notice').waitFor();
    const found = call(root, 'context_search', { query: '登录锁定复盘', limit: 10, budget: 4000 });
    assert.ok(JSON.stringify(found).includes('登录锁定复盘'), JSON.stringify(found).slice(0, 500));
    await page.locator('.verify-rule-row[data-rule="R01"]').getByRole('button', { name: '记入变更篮：需补验收', exact: true }).click();
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.handoff-wake-bar').count(), 0);
    const repairCart = await post('review_cart_read', { key: loaded.key });
    assert.ok(repairCart.items.some((item) => item.kind === 'verify_reject' && item.rule_id === 'R01'));
    assert.deepEqual(errors, []);
  },
);

test(
  'v4.1 WP3: demo and trial enter a fullscreen immersive stage without double titles',
  { timeout: 120000 },
  async (t) => {
    const { studio, root, post } = await start(t);
    install(root, '沉浸演示项目');
    const dir = path.join(root, 'pm/artifacts/demo');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      '<!doctype html><html><head><meta charset="utf-8"><title>演示页</title></head><body><h1>员工看板</h1></body></html>',
    );
    const data = await post('open', { path: root });
    const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(studio + '#open=' + data.key);
    await page.locator('.project-name').filter({ hasText: '沉浸演示项目' }).waitFor();
    await page.getByRole('button', { name: '原型', exact: true }).click();
    const frame = page.frameLocator('.canvas-frame');
    await frame.locator('#demo').waitFor();
    const immersive = async () => {
      await page.waitForFunction(() => document.body.classList.contains('studio-immersive'));
      assert.equal(await page.locator('.app-header').isVisible(), false);
      assert.equal(await page.locator('.canvas-heading').isVisible(), false);
      const box = await page.locator('.canvas-frame').first().boundingBox();
      assert.ok(box.y <= 1, JSON.stringify(box));
      assert.ok(box.height >= 890, JSON.stringify(box));
    };
    const restored = async () => {
      await page.waitForFunction(() => !document.body.classList.contains('studio-immersive'));
      assert.ok(await page.locator('.app-header').isVisible());
      assert.ok(await page.locator('.canvas-heading').first().isVisible());
    };
    await frame.locator('#demo').click();
    await immersive();
    await page.keyboard.press('Escape');
    await restored();
    await frame.locator('#demo').click();
    await immersive();
    await frame.locator('#leave').click();
    await restored();
    await frame.locator('#trial').click();
    await immersive();
    await frame.locator('#trial-exit').click();
    await restored();
    assert.deepEqual(errors, []);
  },
);

test(
  'v4.1 WP4: human-readable verify view, five primary tabs, discovery decisions and task diagnostics',
  { timeout: 120000 },
  async (t) => {
    const { studio, root, post } = await start(t);
    install(root, '作业看护');
    const art = path.join(root, 'pm/artifacts');
    fs.mkdirSync(art, { recursive: true });
    const sha = (data) => createHash('sha256').update(data).digest('hex');
    const zeros = '0'.repeat(64);
    const prd = '# 作业看护 PRD\n\n## 家长确认\n\n学生离校需要家长确认。\n';
    fs.writeFileSync(path.join(art, 'work-watch-prd.md'), prd);
    const rule = {
      id: 'R01',
      source_refs: ['rec-watch'],
      decision: '学生离校前必须由家长确认',
      status: 'decided',
      actor: '家长',
      precondition: '学生提交离校申请',
      effect: '家长收到确认通知',
      failure: '家长拒绝或超时则不放学',
      success_case: 'case-confirm',
      failure_case: null,
      no_failure_reason: null,
    };
    fs.writeFileSync(path.join(art, 'work-watch.rules.json'), JSON.stringify([rule]));
    const shot = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    fs.writeFileSync(path.join(art, 'work-watch-shot.png'), shot);
    const shotHash = sha(shot);
    const protoDir = path.join(art, 'work-watch-prototype');
    fs.mkdirSync(protoDir, { recursive: true });
    fs.writeFileSync(
      path.join(protoDir, 'index.html'),
      '<!doctype html><html><head><meta charset="utf-8"><title>作业看护</title></head><body><h1>作业看护列表</h1><button>家长确认</button></body></html>',
    );
    const obs = (name, executor, check, caseId, citations = []) => {
      const obsName = name.replace('.json', '-obs.json');
      fs.writeFileSync(
        path.join(art, obsName),
        JSON.stringify({
          schema_version: 1,
          target_digest: zeros,
          verification_digest: '',
          executor,
          case_id: caseId,
          observations: { value: true, citations, rationale: 'AI 自评观察' },
          errors: [],
          attachments: check === 'visual' ? ['pm/artifacts/work-watch-shot.png'] : [],
        }),
      );
      fs.writeFileSync(
        path.join(art, name),
        JSON.stringify({
          schema_version: 2,
          target_digest: zeros,
          verification_digest: '',
          executor,
          check,
          results: [{ case_id: caseId, actual: { value: true }, evidence: ['pm/artifacts/' + obsName] }],
        }),
      );
      return ['pm/artifacts/' + name];
    };
    const confirmEvidence = obs('work-watch-confirm.json', 'pm-studio-browser', 'browser_interaction', 'case-confirm');
    const visualEvidence = obs('work-watch-visual.json', 'lead-model-self-review', 'visual', 'case-visual');
    const prdEvidence = obs('work-watch-prd-review.json', 'lead-model-self-review', 'business_review', 'case-prd');
    const caseOf = (id, check, procedure) => ({
      id,
      check,
      procedure,
      expected: { value: true },
      covers: ['rule:R01'],
      assertions: [],
      steps: [],
    });
    const docManifest = {
      schema_version: 3,
      id: 'work-watch-prd',
      kind: 'document',
      path: 'pm/artifacts/work-watch-prd.md',
      input_digests: {},
      artifact_digest: zeros,
      verification_digest: '',
      file_digests: { 'pm/artifacts/work-watch-prd.md': sha(prd) },
      prototype_pages: {},
      required_checks: ['content', 'business_review'],
      reports: [
        { target_digest: zeros, executor: 'pm-studio', check: 'content', status: 'passed', evidence: [], limitations: ['结构检查覆盖内容存在性'], evidence_digests: {} },
        { target_digest: zeros, executor: 'lead-model-self-review', check: 'business_review', status: 'passed', evidence: prdEvidence, limitations: ['AI 自评，未经用户确认'], evidence_digests: {} },
      ],
      verification_cases: [caseOf('case-prd', 'business_review', '逐条阅读 PRD 的家长确认要求并引用原文')],
      business_rules: [rule],
      rule_contract: 'pm/artifacts/work-watch.rules.json',
    };
    const protoManifest = {
      schema_version: 3,
      id: 'work-watch-proto',
      kind: 'prototype',
      path: 'pm/artifacts/work-watch-prototype/index.html',
      input_digests: {},
      artifact_digest: zeros,
      verification_digest: '',
      file_digests: { 'pm/artifacts/work-watch-prototype/index.html': sha(fs.readFileSync(path.join(protoDir, 'index.html'))) },
      prototype_pages: { 'board-1': 'pm/artifacts/work-watch-prototype/index.html' },
      required_checks: ['content', 'browser_interaction', 'layout', 'accessibility', 'visual'],
      reports: [
        { target_digest: zeros, executor: 'pm-studio', check: 'content', status: 'passed', evidence: [], limitations: [], evidence_digests: {} },
        { target_digest: zeros, executor: 'pm-studio-browser', check: 'browser_interaction', status: 'passed', evidence: confirmEvidence, limitations: ['只证明登记步骤'], evidence_digests: {} },
        { target_digest: zeros, executor: 'pm-studio-browser', check: 'layout', status: 'passed', evidence: [], limitations: [], evidence_digests: {} },
        { target_digest: zeros, executor: 'pm-studio-browser', check: 'accessibility', status: 'passed', evidence: [], limitations: [], evidence_digests: {} },
        { target_digest: zeros, executor: 'lead-model-self-review', check: 'visual', status: 'passed', evidence: visualEvidence, limitations: ['AI 自评，未经用户确认'], evidence_digests: { 'pm/artifacts/work-watch-shot.png': shotHash } },
      ],
      verification_cases: [
        caseOf('case-confirm', 'browser_interaction', '打开作业看护列表，确认家长确认按钮与提示文案可见'),
        caseOf('case-visual', 'visual', '逐屏审阅视觉层级与对比度'),
      ],
      business_rules: [rule],
      rule_contract: 'pm/artifacts/work-watch.rules.json',
    };
    fs.mkdirSync(path.join(root, 'pm/manifests'), { recursive: true });
    fs.writeFileSync(path.join(root, 'pm/manifests/work-watch-prd.json'), JSON.stringify(docManifest));
    fs.writeFileSync(path.join(root, 'pm/manifests/work-watch-proto.json'), JSON.stringify(protoManifest));

    const record = (id, title, kind, status, body, sourceRefs = []) => ({
      schema_version: 1,
      id,
      title,
      kind,
      status,
      source_refs: sourceRefs,
      relations: [],
      rationale: '',
      revisit_when: null,
      source: kind === 'source' ? { kind: 'user_statement', locator: 'session/' + id, captured_at: '2026-06-01', published_at: null, access_status: 'obtained' } : null,
      body,
    });
    const rev = call(root, 'project_open', {}).revision;
    call(root, 'changes_prepare', {
      operation_id: 'wp4-seed',
      expected_revision: rev,
      reason: 'WP4 验收视图测试数据',
      artifacts: [],
      records: [
        record('rec-watch', '用户原话：家长确认', 'source', 'accepted', '家长需要确认学生离校申请。'),
        { ...record('dec-watch', '已拍板：家长确认后放学', 'decision', 'accepted', '采用家长确认规则。', ['rec-watch']), rationale: '用户确认：家长确认后放学' },
      ],
    });
    call(root, 'changes_apply', { operation_id: 'wp4-seed-apply', expected_revision: rev, input: { id: 'wp4-seed' } });
    const afterSeed = call(root, 'project_open', {}).revision;
    call(root, 'task_start', {
      operation_id: 'wp4-task-start',
      expected_revision: afterSeed,
      input: {
        id: 'task-watch',
        contract: {
          goal: '作业看护需求',
          interaction: 'deliver',
          scope: 'project',
          strategy: 'model_first',
          artifacts: ['work-watch-prd', 'work-watch-proto'],
          acceptance: ['家长能够确认学生离校'],
          parent_id: null,
          authorization_basis: '用户提出作业看护需求',
        },
      },
    });
    const loaded = await post('open', { path: root });

    const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(studio + '#open=' + loaded.key);
    await page.locator('.project-name').filter({ hasText: '作业看护' }).waitFor();
    assert.deepEqual(await page.locator('.primary-nav button').allInnerTexts(), ['概览', '调研', '清单', '流程', '文档', '原型', '验收']);
    assert.equal(await page.locator('.task-nav').count(), 0);

    await page.getByRole('button', { name: '验收', exact: true }).click();
    await page.locator('.verify-view .verify-matrix').waitFor();
    await page.locator('.verify-overview').waitFor();
    assert.match(await page.locator('.verify-tier-machine').innerText(), /机器实测项（内容 \/ 交互 \/ 布局 \/ 无障碍）/);
    assert.match(await page.locator('.verify-tier-ai').innerText(), /AI 自评项（待人工复核：业务审阅 \/ 视觉自评）/);
    assert.doesNotMatch(await page.locator('.verify-tier-ai').innerText(), /lead-model-self-review|browser-/);
    assert.match(await page.locator('.verify-health-detail').textContent(), /lead-model-self-review/);
    assert.equal(await page.locator('.verify-health-detail').getAttribute('open'), null);
    assert.match(await page.locator('.verify-tier-ai').innerText(), /AI 自评 · 待你复核/);
    assert.equal(await page.locator('.verify-tier-ai .chip.green').count(), 0);
    const row = page.locator('.verify-rule-row[data-rule="R01"]');
    await row.waitFor();
    assert.match(await row.innerText(), /学生离校前必须由家长确认/);
    assert.match(await row.innerText(), /打开作业看护列表/);
    assert.match(await row.innerText(), /机器实测 · 通过/);
    assert.match(await row.innerText(), /AI 自评 · 待你复核/);
    const gallery = page.locator('.verify-shot');
    assert.ok((await gallery.count()) >= 1);
    await gallery.first().click();
    await page.locator('.verify-lightbox[open]').waitFor();
    await page.locator('.verify-lightbox').getByRole('button', { name: '关闭' }).click();
    const fallback = row.getByRole('button', { name: '查看 PRD（待补锚点）', exact: true });
    await fallback.waitFor();
    await fallback.click();
    await page.locator('.doc-layout').waitFor();
    assert.match(await page.locator('.doc-layout').innerText(), /学生离校需要家长确认/);
    await page.getByRole('button', { name: '验收', exact: true }).click();
    await page.locator('.verify-rule-row[data-rule="R01"]').waitFor();

    await page.getByRole('button', { name: '调研', exact: true }).click();
    await page.locator('.discovery-cards').waitFor();
    const decision = page.locator('.discovery-card[data-record-id="dec-watch"]');
    await decision.waitFor();
    await decision.getByRole('button', { name: '查看完整记录', exact: true }).click();
    await page.locator('.content .prose h2').filter({ hasText: '已拍板：家长确认后放学' }).waitFor();
    await page.locator('.engine-entry').click();
    await page.locator('.engine-debug-note').waitFor();
    await page.locator('.task-card').first().click();
    await page.locator('.task-brief').waitFor();
    assert.match(await page.locator('.task-brief').innerText(), /调研结论/);
    assert.match(await page.locator('.task-brief').innerText(), /PRD/);
    assert.match(await page.locator('.task-brief').innerText(), /原型画板/);
    assert.match(await page.locator('.task-brief').innerText(), /验收摘要/);
    assert.match(await page.locator('.task-brief').innerText(), /待确认项/);
    const diagnostics = page.locator('.task-diagnostics');
    await diagnostics.waitFor();
    assert.equal(await diagnostics.evaluate((el) => el.open), false);
    await diagnostics.locator(':scope > summary').click();
    assert.equal(await diagnostics.evaluate((el) => el.open), true);
    assert.deepEqual(errors, []);
  },
);

test(
  'v4.2 WP2: full Markdown, offline Mermaid, PRD dual view and page-linked float card',
  { timeout: 120000 },
  async (t) => {
    const { studio, root, post } = await start(t);
    install(root, 'PRD 升级');
    const proto = path.join(root, 'pm/artifacts/proto');
    fs.mkdirSync(proto, { recursive: true });
    fs.writeFileSync(
      path.join(proto, 'canvas.json'),
      JSON.stringify({
        version: 1,
        title: '作业看护原型',
        pages: [
          { file: 'map-view.html', title: '作业看护地图', group: '现场端', states: {} },
          { file: 'confirm-view.html', title: '家长确认页', group: '家长端', states: {} },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(proto, 'map-view.html'),
      '<!doctype html><html><head><title>作业看护地图</title></head><body><h1>地图</h1></body></html>',
    );
    fs.writeFileSync(
      path.join(proto, 'confirm-view.html'),
      '<!doctype html><html><head><title>家长确认页</title></head><body><h1>确认</h1></body></html>',
    );
    const prd = [
      '# 作业看护 PRD',
      '',
      '## 背景',
      '> 引用第一行',
      '> 引用第二行',
      '',
      '1. 第一项',
      '   - 嵌套项 A',
      '   - 嵌套项 B',
      '2. 第二项',
      '',
      '---',
      '',
      '### 格式与安全',
      '正常链接 [公开文档](https://example.test/docs) 与 [非法链接](javascript:alert(1))。',
      '**粗体** *斜体* ~~删除~~ `inline code`',
      '```json',
      '{"ok":true}',
      '```',
      '',
      '### 地图视图',
      '<!-- pm:board=map-view.html -->',
      '地图视图章节：现场地图。',
      '',
      '## [R01] 家长确认',
      '- **status**: decided',
      '- **source_refs**: rec-user',
      '- **actor**: 家长',
      '- **precondition**: 学生申请离校',
      '- **decision**: 离校前必须家长确认',
      '- **effect**: 进入待确认',
      '- **failure**: 超时视为拒绝',
      '',
      '### 主流程',
      '```mermaid',
      'flowchart TD',
      '    A["提交申请"] --> B{"是否住校？"}',
      '    B -- 否 --> C(["家长确认"])',
      '    B -->|是| D(宿舍登记)',
      '    subgraph 审核流程',
      '      A --> D',
      '    end',
      '```',
      '',
      '### 状态流转',
      '```mermaid',
      'stateDiagram-v2',
      '    [*] --> 待处理',
      '    待处理 --> 完成: 家长确认',
      '    完成 --> [*]',
      '```',
      '',
      '```mermaid',
      'sequenceDiagram',
      '    participant U as 用户',
      '    actor S as 系统',
      '    U->>S: 提交申请',
      '    S-->>U: 返回结果',
      '    Note over S: 校验资料',
      '    loop 重试',
      '      U->>S: 再次提交',
      '    end',
      '```',
      '',
      '### 未支持图',
      '```mermaid',
      'gantt',
      '    title 示例甘特图',
      '```',
    ].join('\n');
    fs.writeFileSync(path.join(root, 'pm/artifacts/prd-v42.md'), prd);
    // 已迁出原型目录的实拍证据：.evidence 下的缩略图必须被悬浮卡认领并渲染 <img>。
    const previewShot = 'pm/artifacts/.evidence/prd-v42-proto/map-view-desktop.png';
    const previewShotBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    fs.mkdirSync(path.join(root, path.dirname(previewShot)), { recursive: true });
    fs.writeFileSync(path.join(root, previewShot), previewShotBytes);
    fs.mkdirSync(path.join(root, 'pm/manifests'), { recursive: true });
    fs.writeFileSync(path.join(root, 'pm/manifests/prd-v42-proto.json'), JSON.stringify({
      schema_version: 3, id: 'prd-v42-proto', kind: 'prototype', path: 'pm/artifacts/proto/map-view.html',
      input_digests: {}, artifact_digest: '0'.repeat(64), verification_digest: '',
      file_digests: {
        'pm/artifacts/proto/map-view.html': createHash('sha256').update(fs.readFileSync(path.join(proto, 'map-view.html'))).digest('hex'),
        'pm/artifacts/proto/confirm-view.html': createHash('sha256').update(fs.readFileSync(path.join(proto, 'confirm-view.html'))).digest('hex'),
      },
      prototype_pages: { 'map-view': 'pm/artifacts/proto/map-view.html', 'confirm-view': 'pm/artifacts/proto/confirm-view.html' },
      required_checks: ['visual'], reports: [{
        target_digest: '0'.repeat(64), executor: 'lead-model-self-review', check: 'visual', status: 'passed', evidence: [],
        limitations: ['AI 自评，未经用户确认'], evidence_digests: { [previewShot]: createHash('sha256').update(previewShotBytes).digest('hex') },
      }], verification_cases: [], business_rules: [], rule_contract: null,
    }));
    await post('open', { path: root });

    const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(studio);
    await page.getByRole('heading', { name: '工作台' }).waitFor();
    await page.locator('.wb-project-row').first().click();
    await page.locator('.project-name').filter({ hasText: 'PRD 升级' }).waitFor();
    await page.getByRole('button', { name: '文档', exact: true }).click();
    await page.locator('.prd-view .prd-section').first().waitFor();

    // 阅读视图是默认态；规则结构化字段渲染成业务卡片，原始 source_refs 折叠。
    assert.equal(await page.locator('.prd-mode-button[data-mode="human"]').getAttribute('aria-pressed'), 'true');
    const r01 = page.locator('.prd-section[data-anchor="R01"]');
    const ruleCard = r01.locator('.prd-rule-card');
    await ruleCard.waitFor();
    assert.match(await ruleCard.innerText(), /业务决定/);
    assert.match(await ruleCard.innerText(), /离校前必须家长确认/);
    assert.match(await ruleCard.innerText(), /异常兜底/);
    assert.equal(await r01.locator('.prd-rule-badge').count(), 0);
    assert.equal(await r01.locator('.prd-rule-status').innerText(), '已定');
    assert.equal(await ruleCard.locator('details.prd-rule-sources summary').innerText(), '来源引用');
    assert.equal((await ruleCard.innerText()).includes('rec-user'), false);

    // v4.5 WP4：H2 是容器，H3 嵌在其中；目录树 H2 > H3，章节可折叠，画板与变更标记各有位置。
    assert.deepEqual(await page.locator('.prd-main > .prd-section > .prd-section-head > .prd-section-title').allInnerTexts(), ['作业看护 PRD', '背景', '家长确认']);
    assert.equal(await page.locator('.prd-main > .prd-section[data-anchor="R01"] > .prd-children > .prd-section').count(), 3);
    assert.equal(await page.locator('.prd-main > .prd-section > .prd-children > .prd-section .prd-section-head > .prd-section-title').first().innerText(), '格式与安全');
    assert.deepEqual(
      await page.locator('.doc-toc-tree > .doc-toc-node.depth-0 > .doc-toc-row > .doc-toc-link .doc-toc-text').allInnerTexts(),
      ['作业看护 PRD', '背景', '家长确认'],
    );
    assert.equal(await page.locator('.doc-toc-tree > .doc-toc-node.depth-0 .doc-toc-toggle-node[aria-expanded="true"]').count(), 2);
    assert.equal(await page.locator('.doc-toc-children .doc-toc-link').count(), 5);
    assert.equal(await page.locator('.doc-toc-link.has-board').filter({ hasText: '地图视图' }).count(), 1);
    await page.locator('.doc-toc-toggle-node[aria-label="折叠：背景"]').click();
    assert.equal(await page.locator('.doc-toc-toggle-node[aria-label="展开：背景"]').count(), 1);
    assert.equal(await page.locator('.doc-toc-children .doc-toc-link').filter({ hasText: '地图视图' }).isVisible(), false);
    await page.locator('.doc-toc-toggle-node[aria-label="展开：背景"]').click();
    await page.locator('.doc-toc-children .doc-toc-link').filter({ hasText: '地图视图' }).waitFor({ state: 'visible' });
    // Markdown：有序列表、两层嵌套、引用、分隔线、安全链接、代码语言与离线 Mermaid。
    const background = page.locator('.prd-section').filter({ has: page.getByRole('heading', { name: '背景', exact: true }) });
    assert.equal(await background.locator('ol > li').count(), 2);
    assert.equal(await background.locator('ol li ul li').count(), 2);
    assert.match(await background.locator('blockquote').innerText(), /引用第一行[\s\S]*引用第二行/);
    assert.equal(await background.locator('hr').count(), 1);
    // H3 嵌在 H2 里：按标题定位时取最内层章节。
    const safe = page.locator('.prd-section').filter({ has: page.getByRole('heading', { name: '格式与安全', exact: true }) }).last();
    assert.equal(await safe.locator('a').count(), 1);
    assert.equal(await safe.locator('a').getAttribute('href'), 'https://example.test/docs');
    assert.equal(await safe.locator('a').getAttribute('target'), '_blank');
    assert.match(await safe.locator('a').getAttribute('rel'), /noopener/);
    assert.equal(await safe.locator('a[href^="javascript"]').count(), 0);
    assert.match(await safe.innerText(), /javascript:alert\(1/);
    assert.equal(await safe.locator('.code-lang').innerText(), 'json');
    assert.match(await safe.locator('pre code').innerText(), /"ok":true/);
    const flowCard = page.locator('.mermaid-card').filter({ has: page.locator('.mermaid-kind', { hasText: '流程图' }) });
    await flowCard.locator('.mermaid-svg').waitFor();
    assert.equal(await flowCard.locator('.mermaid-node').count(), 4);
    assert.equal(await flowCard.locator('.mermaid-edge').count(), 4);
    assert.equal(await flowCard.locator('.mermaid-subgraph').count(), 1);
    assert.match(await flowCard.locator('.mermaid-node[data-node="A"]').textContent(), /提交申请/);
    await flowCard.getByRole('button', { name: '查看源码', exact: true }).click();
    await flowCard.locator('.mermaid-source').waitFor({ state: 'visible' });
    assert.match(await flowCard.locator('.mermaid-source').innerText(), /flowchart TD/);
    await flowCard.getByRole('button', { name: '返回图形', exact: true }).click();
    await flowCard.locator('.mermaid-source').waitFor({ state: 'hidden' });
    const stateCard = page.locator('.mermaid-card').filter({ has: page.locator('.mermaid-kind', { hasText: '状态机' }) });
    assert.equal(await stateCard.locator('.mermaid-start').count(), 1);
    assert.equal(await stateCard.locator('.mermaid-end').count(), 1);
    assert.match(await stateCard.locator('.mermaid-node[data-node="待处理"]').textContent(), /待处理/);
    const sequenceCard = page.locator('.mermaid-card').filter({ has: page.locator('.mermaid-kind', { hasText: '时序图' }) });
    await sequenceCard.locator('.mermaid-svg').waitFor();
    assert.equal(await sequenceCard.locator('.actor').count(), 2);
    assert.match(await sequenceCard.locator('.actor').first().textContent(), /用户/);
    assert.equal(await sequenceCard.locator('.mermaid-edge').count(), 3);
    assert.equal(await sequenceCard.locator('.sequence-note').count(), 1);
    const fallback = page.locator('.mermaid-card').filter({ hasText: '未支持的 Mermaid 图类型，已显示源码' });
    assert.equal(await fallback.locator('.mermaid-svg').count(), 0);
    assert.match(await fallback.locator('.mermaid-source').innerText(), /gantt/);
    const sourceChecks = ['src/studio/mermaid_lite.mjs', 'src/studio/elements.mjs'].map((file) =>
      fs.readFileSync(path.join(repo, file), 'utf8'),
    );
    for (const source of sourceChecks) {
      assert.equal(source.includes('innerHTML'), false);
      const withoutSvgNamespace = source.replaceAll('http://www.w3.org/2000/svg', '');
      assert.equal(/https?:\/\//.test(withoutSvgNamespace), false);
    }

    // 回归（P0）：含恢复环路的 demo 7.1 stateDiagram-v2 必须毫秒级出 .mermaid-svg，不能 RangeError 降级。
    const cycleSource = ['stateDiagram-v2', '    [*] --> 待处理', '    待处理 --> 前往等待点: 调度成功/抢占成功',
      '    前往等待点 --> 等待接应: 抵达等待点并停稳', '    等待接应 --> 已暂停: 接应超时/人工暂停',
      '    已暂停 --> 前往等待点: 恢复（保护期规则）', '    已暂停 --> [*]'].join('\n');
    const cycleProbe = await page.evaluate(async (source) => {
      const { renderMermaid } = await import('/mermaid_lite.mjs');
      const host = document.createElement('div');
      host.id = 'mermaid-cycle-probe';
      host.style.display = 'none';
      document.body.append(host);
      const started = performance.now();
      const card = renderMermaid(source);
      const elapsed = performance.now() - started;
      host.append(card);
      const result = {
        elapsed, svg: card.querySelectorAll('.mermaid-svg').length, fallback: card.querySelectorAll('.mermaid-fallback-note').length,
        nodes: card.querySelectorAll('.mermaid-node').length, edges: card.querySelectorAll('.mermaid-edge').length,
        backEdges: card.querySelectorAll('.mermaid-edge.back-edge').length,
      };
      host.remove();
      return result;
    }, cycleSource);
    assert.equal(cycleProbe.svg, 1);
    assert.equal(cycleProbe.fallback, 0);
    assert.ok(cycleProbe.nodes > 3 && cycleProbe.edges >= cycleProbe.nodes);
    assert.ok(cycleProbe.backEdges > 0);
    assert.ok(cycleProbe.elapsed < 1000, `cyclic mermaid took ${cycleProbe.elapsed}ms`);

    // AI 契约视图：锚点、锁态、digest、规则契约元信息与可折叠 JSON。
    await page.getByRole('button', { name: 'AI 契约视图', exact: true }).click();
    await page.locator('.prd-contract-meta').waitFor();
    assert.equal(await page.locator('.prd-mode-button[data-mode="ai"]').getAttribute('aria-pressed'), 'true');
    const metaText = await page.locator('.prd-contract-meta').innerText();
    assert.match(metaText, /prd-v42\.md/);
    assert.match(metaText, /[a-f0-9]{64}/);
    assert.match(metaText, /prd-v42\.rules\.json/);
    assert.match(metaText, /已提取规则数/);
    assert.match(metaText, /已锁定章节数/);
    assert.equal(await r01.locator('.prd-rule-badge').innerText(), '[R01]');
    // H3 嵌在 R01 容器里：只读 R01 自己的元信息。
    const aiMeta = await r01.locator(':scope > .prd-section-head .prd-ai-meta').innerText();
    for (const fragment of ['#R01', 'level: 2', 'effective_locked: false', 'rule_status: decided', 'source_refs: rec-user']) {
      assert.match(aiMeta, new RegExp(fragment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
    await page.locator('.prd-contract-json summary').click();
    await page.locator('.prd-contract-pre').waitFor({ state: 'visible' });
    assert.match(await page.locator('.prd-contract-pre').innerText(), /"id": "R01"/);
    assert.ok(await page.locator('.prd-contract-copy').isVisible());
    await page.getByRole('button', { name: '阅读视图', exact: true }).click();
    await page.locator('.prd-rule-card').waitFor();

    // WP2：页面级章节在正文标题下直接内嵌预览卡；不再有右侧常驻联动栏。
    await page.locator('.doc-toc-link').filter({ hasText: '地图视图' }).click();
    const inlineCard = page.locator('.prd-inline-board-card').first();
    await inlineCard.locator('.prd-inline-board-title').filter({ hasText: '作业看护地图' }).waitFor();
    assert.doesNotMatch(await inlineCard.innerText(), /\.html|artifacts\//);
    assert.equal(await page.locator('.prd-side').count(), 0, '右侧常驻联动栏已移除');
    const inlineShot = inlineCard.locator('.prd-inline-board-thumb img');
    await inlineShot.waitFor();
    assert.match(await inlineShot.getAttribute('src'), /^\/shot\/[a-f0-9]{24}\/[a-f0-9]{64}$/);
    await page.waitForFunction(() => document.querySelector('.prd-inline-board-thumb img')?.naturalWidth > 0);
    await inlineCard.locator('.prd-inline-board-thumb').click();
    await page.locator('.pm-lightbox[open]').waitFor();
    assert.match(await page.locator('.pm-lightbox').innerText(), /作业看护地图/);
    await page.locator('.pm-lightbox .pm-lightbox-image').waitFor();
    for (const label of ['50%', '100%', '150%', '适应屏幕']) {
      assert.equal(await page.locator('.pm-lightbox').getByRole('button', { name: label, exact: true }).count(), 1);
    }
    // v4.5 WP5：缩放按图片实际宽度生效（放大后舞台可滚动），不再是会把画面裁掉的 transform 缩放。
    await page.waitForFunction(() => document.querySelector('.pm-lightbox-image')?.naturalWidth > 0);
    const imageBox = () => page.locator('.pm-lightbox-image').evaluate((node) => node.getBoundingClientRect().width);
    const fitWidth = await imageBox();
    await page.locator('.pm-lightbox').getByRole('button', { name: '150%', exact: true }).click();
    assert.equal(await page.locator('.pm-lightbox-zoom-button[aria-pressed="true"]').innerText(), '150%');
    assert.ok(Math.abs((await imageBox()) - fitWidth * 1.5) < 2);
    assert.equal(await page.locator('.pm-lightbox-image').evaluate((node) => node.style.transform), 'none');
    await page.locator('.pm-lightbox').getByRole('button', { name: '关闭', exact: true }).click();
    await inlineCard.getByRole('button', { name: '去画布微调', exact: true }).click();
    await page.locator('.prototype-view').waitFor();
    const state = await page.evaluate(() => history.state);
    assert.equal(state.page, 'designs');
    assert.equal(state.id, 'pm/artifacts/proto');
    assert.equal(state.board, 'map-view.html');
    await page.getByRole('button', { name: '文档', exact: true }).click();
    await page.locator('.prd-view .prd-section').first().waitFor();
    await page.locator('.prd-section[data-anchor="R01"] .prd-rule-status').waitFor();
    // WP2：目录可折叠；进入分屏自动收起目录，退出分屏恢复用户先前展开态。
    const tocCollapse = page.locator('.prd-toolbar .prd-toc-collapse');
    assert.equal(await tocCollapse.innerText(), '收起目录');
    await tocCollapse.click();
    await page.locator('.prd-layout.toc-collapsed').waitFor();
    assert.equal(await page.locator('.prd-toc').isVisible(), false);
    assert.equal(await tocCollapse.innerText(), '展开目录');
    await tocCollapse.click();
    await page.locator('.prd-toc').waitFor({ state: 'visible' });
    assert.equal(await tocCollapse.innerText(), '收起目录');
    await page.locator('.prd-inline-board-card').first().locator('.prd-inline-board-split').click();
    await page.locator('.prd-layout.prd-split-open.toc-collapsed').waitFor();
    assert.equal(await page.locator('.prd-toc').isVisible(), false);
    const splitFrame = page.locator('.prd-split-frame');
    await splitFrame.waitFor();
    assert.match(await splitFrame.getAttribute('src'), /map-view\.html/);
    await page.frameLocator('.prd-split-frame').locator('h1').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth), true);
    await page.locator('.prd-split-close').click();
    await page.locator('.prd-toc').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.prd-layout.prd-split-open').count(), 0);
    assert.deepEqual(errors, []);
  },
);

test('签收保留人工决定，只有当前版本复验通过且无待复核项时可交付', () => {
  const signoff = { overall: { decision: 'approved', stale: false }, stale: false };
  const evidence = 'pm/artifacts/.evidence/spec/observation.json';
  const artifact = {
    human_signoff: signoff,
    reports: [{ evidence_digests: { [evidence]: 'digest' } }],
    progress: { state: 'pending', stale_inputs: [] },
  };
  const status = (pending = 0) => deliveryLabel([artifact], { pending, rejected: 0 });
  assert.equal(status(), '人工已签收 · 待复验');
  artifact.progress.stale_inputs.push('pm/artifacts/spec.md');
  assert.equal(status(), '原稿或来源已变更 · 需重新登记');
  artifact.progress.stale_inputs = [evidence];
  assert.equal(status(), '验收证据已变更 · 需复验');
  artifact.progress.stale_inputs = [];
  signoff.stale = signoff.overall.stale = true;
  assert.equal(status(), '已过期需重验');
  artifact.progress.state = 'verified';
  assert.equal(status(), '已过期需重验');
  signoff.stale = signoff.overall.stale = false;
  assert.equal(status(1), '人工已签收 · 待逐项复核');
  assert.equal(status(), '人工已验收 · 可交付');
  assert.equal(deliveryLabel([artifact], { pending: 0, rejected: 1 }), '有打回待修改');
  assert.equal(deliveryLabel([{ human_signoff: signoff }], { pending: 0, rejected: 0 }), '人工已签收 · 待复验');
});

function seedSignoffSource(root) {
  const rec = {
    schema_version: 1, id: 'rec-sign', title: '用户原话：家长确认', kind: 'source', status: 'accepted', source_refs: [],
    relations: [], rationale: '', revisit_when: null,
    source: { kind: 'user_statement', locator: 'session/rec-sign', captured_at: '2026-06-01', published_at: null, access_status: 'obtained' },
    body: '家长需要确认学生离校申请。',
  };
  const revision = call(root, 'project_open', {}).revision;
  call(root, 'changes_prepare', { operation_id: 'wp5-seed', expected_revision: revision, reason: 'WP5 签收测试', records: [rec], artifacts: [] });
  call(root, 'changes_apply', { operation_id: 'wp5-seed-apply', expected_revision: revision, input: { id: 'wp5-seed' } });
}

test('真实登记、原稿修改和复验后，验收页与导出单同用当前交付状态', { timeout: 90000 }, async (t) => {
  const { studio, root, post } = await start(t);
  install(root, '版本签收');
  seedSignoffSource(root);
  const doc = 'pm/artifacts/spec.md';
  const rules = 'pm/artifacts/spec.rules.json';
  const decision = '学生离校前必须家长确认';
  const rule = {
    id: 'R01', source_refs: ['rec-sign'], decision, status: 'decided', actor: '家长',
    precondition: '学生申请离校', effect: '家长确认后允许离校', failure: '超时拒绝离校',
  };
  const first = '# 离校规则\n\n' + decision;
  const revised = first + '。超时拒绝离校。';
  fs.mkdirSync(path.dirname(path.join(root, doc)), { recursive: true });
  fs.writeFileSync(path.join(root, doc), first);
  fs.writeFileSync(path.join(root, rules), JSON.stringify([rule]));
  let sequence = 0;
  const submit = (tool, input) => call(root, tool, {
    operation_id: 'version-' + ++sequence, expected_revision: call(root, 'project_open', {}).revision, input,
  });
  const status = () => call(root, 'artifact_status', { id: 'spec' });
  const register = (expected) => submit('artifact_register', {
    id: 'spec', kind: 'document', path: doc, checks: ['business_review'], inputs: ['rec-sign'],
    input_digests: { 'rec-sign': call(root, 'context_read', { id: 'rec-sign' }).digest },
    rule_contract: rules,
    business_rules: [{ ...rule, success_case: 'consent', failure_case: null, no_failure_reason: '固定文本核对，失败由独立门禁用例覆盖' }],
    verification_cases: [{
      id: 'consent', check: 'business_review', covers: ['rule:R01'], procedure: '核对离校规则全文与确认条件',
      expected: { value: true }, assertions: [{ id: 'value', pointer: '/value', operator: 'equal', operand: { kind: 'literal', value: expected } }],
    }],
  });
  register(first);
  const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
  const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.addInitScript(() => {
    navigator.clipboard.writeText = async (value) => { window.copied = value; };
  });
  const { key } = await post('open', { path: root });
  await page.goto(studio + '#open=' + key);
  await page.getByRole('button', { name: '验收', exact: true }).click();
  const check = async (current, passed, label) => {
    const result = status();
    assert.deepEqual([result.current, result.passed], [current, passed]);
    await page.locator('.verify-signoff-head').getByText(label, { exact: true }).waitFor();
    await page.evaluate(() => { window.copied = ''; });
    await page.locator('.verify-export-signoff').click();
    await page.waitForFunction(() => Boolean(window.copied));
    const line = await page.evaluate(() => window.copied.split('\n').find((row) => row.startsWith('- 总签收状态')));
    assert.equal(line, '- 总签收状态：' + label);
  };
  await page.locator('.verify-approve-overall').click();
  await check(true, false, '人工已签收 · 待复验');
  fs.writeFileSync(path.join(root, doc), revised);
  await page.reload();
  await check(false, false, '原稿或来源已变更 · 需重新登记');
  register(revised);
  await page.reload();
  await check(true, false, '已过期需重验');

  const { artifact_digest, verification_digest } = status().manifest;
  const report = 'pm/artifacts/.evidence/spec/business_review.json';
  const log = 'pm/artifacts/.evidence/spec/observation.json';
  fs.mkdirSync(path.dirname(path.join(root, log)), { recursive: true });
  const stamps = { executor: 'fixture-observer', target_digest: artifact_digest, verification_digest };
  const value = fs.readFileSync(path.join(root, doc), 'utf8');
  assert.equal(value, revised);
  fs.writeFileSync(path.join(root, log), JSON.stringify({
    ...stamps, schema_version: 1, case_id: 'consent', errors: [], attachments: [],
    observations: { value, citations: [{ path: doc, quote: value }], rationale: '文档全文要求家长确认，且明确超时后拒绝离校。' },
  }));
  fs.writeFileSync(path.join(root, report), JSON.stringify({
    ...stamps, schema_version: 2, check: 'business_review', results: [{ case_id: 'consent', actual: { value: true }, evidence: [log] }],
  }));
  submit('artifact_check', { id: 'spec', reports: [{
    executor: stamps.executor, target_digest: artifact_digest, check: 'business_review', status: 'passed',
    evidence: [report], limitations: ['仅用于签收协议回归'],
  }] });
  await page.reload();
  await check(true, true, '已过期需重验');
  await page.locator('.verify-approve-overall').click();
  await check(true, true, '人工已签收 · 待逐项复核');
  await page.locator('.verify-rule-row .verify-signoff-pass').click();
  await page.locator('.verify-signoff-banner').getByText(/待复核 1 项/).waitFor();
  await page.locator('.verify-ai-review-item .verify-signoff-pass').click();
  await check(true, true, '人工已验收 · 可交付');
  fs.appendFileSync(path.join(root, log), ' ');
  await page.reload();
  await check(false, false, '验收证据已变更 · 需复验');
});

test(
  'v4.2 WP5: human signoff approve/reject loop, scoped failure count and precise board jump',
  { timeout: 120000 },
  async (t) => {
    const { studio, root, post } = await start(t);
    install(root, '签收测试');
    const art = path.join(root, 'pm/artifacts');
    fs.mkdirSync(art, { recursive: true });
    const sha = (data) => createHash('sha256').update(data).digest('hex');
    const zeros = '0'.repeat(64);
    const prd = [
      '# 签收 PRD',
      '',
      '## [R01] 家长确认',
      '- **status**: decided',
      '- **source_refs**: rec-sign',
      '- **actor**: 家长',
      '- **precondition**: 学生申请离校',
      '- **decision**: 学生离校前必须家长确认',
      '- **effect**: 进入家长确认',
      '- **failure**: 超时视为拒绝',
    ].join('\n');
    fs.writeFileSync(path.join(art, 'signoff-prd.md'), prd);
    fs.writeFileSync(path.join(art, 'unrelated.md'), '# 无关产物\n\n这个产物有一个失败报告，但不属于 R01。');
    const proto = path.join(art, 'signoff-proto');
    fs.mkdirSync(proto, { recursive: true });
    fs.writeFileSync(
      path.join(proto, 'canvas.json'),
      JSON.stringify({
        version: 1,
        title: '签收原型',
        pages: [
          { file: 'home.html', title: '任务列表', group: '现场端', states: {} },
          { file: 'confirm.html', title: '确认详情', group: '现场端', states: {} },
        ],
      }),
    );
    for (const file of ['home.html', 'confirm.html']) {
      fs.writeFileSync(path.join(proto, file), `<!doctype html><html><head><title>${file}</title></head><body><h1>${file}</h1></body></html>`);
    }
    const shot = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    const shotRel = 'pm/artifacts/signoff-proto/home.html-very-long-screenshot-path-for-friendly-title.png';
    fs.writeFileSync(path.join(root, shotRel), shot);
    const shotHash = sha(shot);
    const rule = {
      id: 'R01', source_refs: ['rec-sign'], decision: '学生离校前必须家长确认', status: 'decided', actor: '家长',
      precondition: '学生申请离校', effect: '进入家长确认', failure: '超时视为拒绝', success_case: 'case-confirm',
      failure_case: null, no_failure_reason: null,
    };
    const report = (check, executor, status, evidence = [], evidenceDigests = {}) => ({
      target_digest: zeros, executor, check, status, evidence, limitations: [], evidence_digests: evidenceDigests,
    });
    const caseOf = (id, check, procedure, covers, steps = []) => ({
      id, check, procedure, expected: { value: true }, covers, assertions: [], steps,
    });
    const docManifest = {
      schema_version: 3, id: 'signoff-prd', kind: 'document', path: 'pm/artifacts/signoff-prd.md', input_digests: {},
      artifact_digest: sha(prd), verification_digest: '', file_digests: { 'pm/artifacts/signoff-prd.md': sha(prd) },
      prototype_pages: {}, required_checks: ['content', 'business_review'],
      reports: [
        report('content', 'pm-studio', 'passed'),
        report('business_review', 'lead-model-self-review', 'passed'),
      ],
      verification_cases: [caseOf('case-prd', 'business_review', '逐条阅读 PRD 的家长确认要求并引用原文', ['rule:R01'])],
      business_rules: [rule], rule_contract: 'pm/artifacts/signoff.rules.json',
    };
    const protoManifest = {
      schema_version: 3, id: 'signoff-proto', kind: 'prototype', path: 'pm/artifacts/signoff-proto/home.html', input_digests: {},
      artifact_digest: zeros, verification_digest: '',
      file_digests: {
        'pm/artifacts/signoff-proto/home.html': sha(fs.readFileSync(path.join(proto, 'home.html'))),
        'pm/artifacts/signoff-proto/confirm.html': sha(fs.readFileSync(path.join(proto, 'confirm.html'))),
      },
      prototype_pages: { 'home.html': 'pm/artifacts/signoff-proto/home.html', 'confirm.html': 'pm/artifacts/signoff-proto/confirm.html' },
      required_checks: ['content', 'browser_interaction', 'layout', 'accessibility', 'visual'],
      reports: [
        report('content', 'pm-studio', 'passed'),
        report('browser_interaction', 'pm-studio-browser', 'passed'),
        report('layout', 'pm-studio-browser', 'passed'),
        report('accessibility', 'pm-studio-browser', 'passed'),
        report('visual', 'lead-model-self-review', 'passed', [], { [shotRel]: shotHash }),
      ],
      verification_cases: [
        caseOf('case-confirm', 'browser_interaction', '打开确认详情，确认家长确认按钮与提示文案可见', ['rule:R01', 'page:confirm.html'], [{ action: 'open', page: 'confirm.html' }]),
        caseOf('case-visual', 'visual', '逐屏审阅视觉层级与对比度', ['page:confirm.html']),
      ],
      business_rules: [rule], rule_contract: 'pm/artifacts/signoff.rules.json',
    };
    const unrelatedManifest = {
      schema_version: 3, id: 'unrelated', kind: 'document', path: 'pm/artifacts/unrelated.md', input_digests: {},
      artifact_digest: sha('unrelated'), verification_digest: '', file_digests: { 'pm/artifacts/unrelated.md': sha('unrelated') },
      prototype_pages: {}, required_checks: ['content'],
      reports: [report('content', 'pm-studio', 'failed')], verification_cases: [], business_rules: [], rule_contract: null,
    };
    fs.mkdirSync(path.join(root, 'pm/manifests'), { recursive: true });
    fs.writeFileSync(path.join(root, 'pm/manifests/signoff-prd.json'), JSON.stringify(docManifest));
    fs.writeFileSync(path.join(root, 'pm/manifests/signoff-proto.json'), JSON.stringify(protoManifest));
    fs.writeFileSync(path.join(root, 'pm/manifests/unrelated.json'), JSON.stringify(unrelatedManifest));
    seedSignoffSource(root);

    const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const loaded = await post('open', { path: root });
    await page.goto(studio + '#open=' + loaded.key);
    await page.locator('.project-name').filter({ hasText: '签收测试' }).waitFor();
    await page.getByRole('button', { name: '验收', exact: true }).click();
    await page.locator('.verify-signoff-banner').waitFor();

    const banner = page.locator('.verify-signoff-banner');
    assert.match(await banner.innerText(), /机器实测/);
    assert.match(await banner.innerText(), /通过 5 项 · 失败 1 项/);
    assert.match(await banner.innerText(), /待复核 3 项 · 已通过 0 项 · 已打回 0 项/);
    assert.match(await banner.innerText(), /待人工签收/);
    assert.equal(await page.locator('.verify-ai-review-item').count(), 2);
    assert.equal(await page.locator('.verify-ai-review-item .verify-human-review').count(), 2);

    const row = page.locator('.verify-rule-row[data-rule="R01"]');
    await row.waitFor();
    assert.match(await row.innerText(), /学生离校前必须家长确认/);
    assert.equal((await row.innerText()).includes('项失败'), false, '失败数只能统计当前规则所属 artifact');
    assert.equal((await row.innerText()).includes('验收获缺'), false);
    const protoButton = row.getByRole('button', { name: '查看原型', exact: true });
    assert.equal(await protoButton.getAttribute('data-board-id'), 'confirm.html');
    await protoButton.click();
    await page.locator('.prototype-view').waitFor();
    assert.equal((await page.evaluate(() => history.state)).board, 'confirm.html');
    await page.getByRole('button', { name: '验收', exact: true }).click();
    await page.locator('.verify-rule-row[data-rule="R01"]').waitFor();

    const shotButton = page.locator('.verify-shot').first();
    assert.equal(await shotButton.locator('.small').innerText(), '任务列表');
    assert.equal(await shotButton.getAttribute('title'), '任务列表');
    assert.doesNotMatch(await shotButton.getAttribute('aria-label'), /\.png|artifacts\//);

    // 逐项「✓ 通过」：规则签收落到 signoff-proto，并同步进度统计。
    let human = page.locator('.verify-rule-row[data-rule="R01"] .verify-human-review');
    assert.match(await human.innerText(), /验什么[\s\S]*学生离校前必须家长确认[\s\S]*看哪里/);
    assert.match(await human.innerText(), /看哪里/);
    await human.getByRole('button', { name: '✓ 通过', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.verify-signoff-banner')?.innerText.includes('待复核 2 项 · 已通过 1 项 · 已打回 0 项'));
    assert.match(await page.locator('.verify-rule-row[data-rule="R01"] .verify-human-review').innerText(), /人工已通过/);

    // 逐项「✗ 打回修改」：空原因被拒；填写快捷标签与意见后写签收并入变更篮，不即时弹唤醒条。
    const visualItem = page.locator('.verify-ai-review-item').filter({ hasText: '视觉自评' });
    await visualItem.locator('.verify-signoff-reject').click();
    await visualItem.locator('.verify-reject-submit').click();
    await page.locator('[role=alert]').filter({ hasText: '打回修改必须填写具体原因' }).waitFor();
    const reason = page.locator('.verify-ai-review-item').filter({ hasText: '视觉自评' }).locator('.verify-reject-reason');
    await reason.waitFor();
    await reason.fill('视觉层级不清，主按钮对比不足，请改后再验');
    await page.locator('.verify-reject-tag').filter({ hasText: '视觉风格偏离' }).locator('input').check();
    await page.locator('.verify-reject-submit').click();
    await page.waitForFunction(() => document.querySelector('.verify-signoff-banner')?.innerText.includes('待复核 1 项 · 已通过 1 项 · 已打回 1 项'));
    const wake = page.locator('.handoff-wake-bar');
    assert.equal(await wake.count(), 0);
    const allReqs = call(root, 'workbench_requests', { action: 'list', scope: 'project' });
    assert.equal(allReqs.requests.some((item) => item.source_plugin === 'pm-verify' && item.prompt.includes('视觉自评')), false);
    const cartAfterReject = await post('review_cart_read', { key: loaded.key });
    const rejectItem = cartAfterReject.items.find((item) => item.kind === 'verify_reject' && item.summary.includes('视觉层级不清'));
    assert.ok(rejectItem, '打回意见自动加入评审变更篮：' + JSON.stringify(cartAfterReject).slice(0, 2000));
    assert.ok(rejectItem.tags.includes('视觉风格偏离'));
    const stored = JSON.parse(fs.readFileSync(path.join(root, 'pm/signoffs/signoff-proto.json'), 'utf8'));
    const rejected = stored.items.find((item) => item.scope === 'check:visual');
    assert.equal(rejected.decision, 'rejected');
    assert.equal(rejected.comment, '视觉层级不清，主按钮对比不足，请改后再验');
    assert.equal(stored.items.some((item) => item.scope === 'rule:R01' && item.decision === 'approved'), true);
    await page.waitForFunction(() => document.querySelector('.verify-signoff-banner')?.innerText.includes('待复核 1 项 · 已通过 1 项 · 已打回 1 项'));
    assert.match(await page.locator('.verify-signoff-banner').innerText(), /待复核 1 项 · 已通过 1 项 · 已打回 1 项/);
    assert.match(await page.locator('.verify-signoff-banner').innerText(), /有打回待修改/);

    // 最后一条 AI 自评也通过。
    const businessItem = page.locator('.verify-ai-review-item').filter({ hasText: '业务审阅' });
    await businessItem.locator('.verify-signoff-pass').click();
    await page.waitForFunction(() => document.querySelector('.verify-signoff-banner')?.innerText.includes('待复核 0 项 · 已通过 2 项 · 已打回 1 项'));

    // 有未处理失败 / 打回时整包签收需风险确认；确认后写 overall=approved。
    let dialogText = '';
    page.once('dialog', async (dialog) => { dialogText = dialog.message(); await dialog.accept(); });
    await page.locator('.verify-approve-overall').click();
    await page.getByText(/上次总签收/).first().waitFor();
    assert.match(dialogText, /未处理|打回/);
    const afterOverall = JSON.parse(fs.readFileSync(path.join(root, 'pm/signoffs/signoff-proto.json'), 'utf8'));
    assert.equal(afterOverall.overall.decision, 'approved');
    assert.equal(afterOverall.overall.scope, 'artifact');
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'pm/signoffs/signoff-prd.json'), 'utf8')).overall.decision, 'approved');
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'pm/signoffs/unrelated.json'), 'utf8')).overall.decision, 'approved');

    // 导出人话版交付验收单：剪贴板为同源 UI 的复制通道，内容应含五段关键信息。
    await page.evaluate(() => {
      window.__copiedSignoff = '';
      navigator.clipboard.writeText = async (value) => { window.__copiedSignoff = String(value); };
    });
    await page.locator('.verify-export-signoff').click();
    const markdown = await page.evaluate(() => window.__copiedSignoff);
    for (const heading of ['# 交付验收单', '## 机器实测结果', '## 人工复核结论', '## 打回意见', '## 实拍截图清单', '## 文档／原型路径']) {
      assert.ok(markdown.includes(heading), `missing ${heading}`);
    }
    assert.match(markdown, /视觉层级不清/);
    assert.match(markdown, new RegExp(shotRel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.deepEqual(errors, []);
  },
);

test(
  'v5.1 WP0: top bar drops dual gate pill, legacy strict project opens, 390px has no overflow',
  { timeout: 120000 },
  async (t) => {
    const { studio, root, post } = await start(t);
    install(root, '门禁兼容测试');
    const projectFile = path.join(root, '.pm-studio/project.json');
    const config = JSON.parse(fs.readFileSync(projectFile, 'utf8'));
    config.gate_mode = 'strict';
    fs.writeFileSync(projectFile, JSON.stringify(config, null, 2));
    const loaded = await post('open', { path: root });
    assert.equal(loaded.gateMode, 'strict');
    const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10000);
    const gateRequests = [];
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname === '/api/gate_mode') gateRequests.push(request.postData() || '');
    });
    await page.goto(studio + '#open=' + loaded.key);
    await page.locator('.project-name').filter({ hasText: '门禁兼容测试' }).waitFor();
    assert.equal(await page.locator('.gate-mode-pill').count(), 0);
    assert.equal(await page.locator('[data-gate-mode]').count(), 0);
    const barText = await page.locator('.project-bar').innerText();
    assert.equal(barText.includes('快速迭代'), false);
    assert.equal(barText.includes('严格交付'), false);
    await page.locator('.engine-entry').waitFor();
    assert.deepEqual(gateRequests, []);
    assert.equal(JSON.parse(fs.readFileSync(projectFile, 'utf8')).gate_mode, 'strict');

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await mobile.goto(studio + '#open=' + loaded.key);
    await mobile.locator('.project-name').filter({ hasText: '门禁兼容测试' }).waitFor();
    const metrics = await mobile.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.deepEqual(metrics, { scrollWidth: 390, innerWidth: 390 });
    assert.deepEqual(errors, []);
    await mobile.close();
  },
);

// ───────────────────── v4.9 WP3：清单 Tab 端到端与 390 移动端 7 Tab ─────────────────────

function v49FeatureFixture(root) {
  const proto = path.join(root, 'pm/artifacts/proto');
  fs.mkdirSync(proto, { recursive: true });
  fs.writeFileSync(path.join(proto, 'canvas.json'), JSON.stringify({
    version: 1, title: '作业看护原型',
    pages: [
      { file: 'create.html', title: '创建页', group: 'Web端', states: {} },
      { file: 'h5-checkin.html', title: '现场接单页', group: 'H5端', states: {} },
    ],
  }));
  fs.writeFileSync(path.join(proto, 'create.html'), '<!doctype html><html><head><meta charset="utf-8"><title>创建页</title></head><body><h1>创建作业看护任务</h1><p>等待点选择</p></body></html>');
  fs.writeFileSync(path.join(proto, 'h5-checkin.html'), '<!doctype html><html><head><meta charset="utf-8"><title>现场接单页</title></head><body><h1>现场接单与打卡</h1></body></html>');
  fs.writeFileSync(path.join(root, 'pm/artifacts/work-watch-prd.md'), '# 作业看护 PRD\n\n## 创建作业看护任务\n\n### [R01-create] 创建校验\n- **status**: decided\n- **source_refs**: src-01\n- **actor**: 调度员\n- **precondition**: 已选票\n- **decision**: 选票后可提交\n- **effect**: 创建成功\n- **failure**: 提示缺项\n\n### [R02-wait] 等待点选择\n- **status**: decided\n- **source_refs**: src-02\n- **actor**: 调度员\n- **precondition**: 已进入\n- **decision**: 可在地图选等待点\n- **effect**: 保存\n- **failure**: 重选\n');
}

test('v4.9 清单 Tab：空态骨架 → Scrum/功能表双视角 → 端筛选 → 0-Token 直编 → 新增功能/故事 → 中文胶囊 Lightbox', { timeout: 180000 }, async (t) => {
  const { studio, root, post } = await start(t);
  install(root, '清单测试');
  v49FeatureFixture(root);
  const loaded = await post('open', { path: root });
  const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
  const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(studio + '#/p/' + loaded.key + '/features');
  await page.locator('.project-name').filter({ hasText: '清单测试' }).waitFor();
  assert.equal(await page.locator('.primary-nav [aria-current=page]').innerText(), '清单');
  await page.locator('.features-view .fv-empty').waitFor();
  assert.match(await page.locator('.fv-empty').innerText(), /当前项目还没有独立用户故事与功能清单/);
  assert.doesNotMatch(await page.locator('.fv-empty').innerText(), /\bL[012]\b|pm\/artifacts|\.md\b/);
  assert.ok((await page.getByRole('button', { name: '一键创建标准骨架' }).count()) === 1);
  assert.ok((await page.getByRole('button', { name: '复制提炼指令给 AI' }).count()) === 1);
  await page.getByRole('button', { name: '一键创建标准骨架' }).click();
  await page.locator('.fv-story-card').first().waitFor({ timeout: 15000 });
  assert.doesNotMatch(await page.locator('.fv-hero').innerText(), /\bL[012]\b|pm\/artifacts|\.md\b/);
  assert.equal(fs.existsSync(path.join(root, 'pm/artifacts/feature-list.md')), true);
  assert.equal(await page.locator('.fv-story-card[data-story="US01"]').count(), 1);
  assert.match(await page.locator('.fv-story-card[data-story="US01"]').innerText(), /作为调度员/);
  assert.match(await page.locator('.fv-story-card[data-story="US01"]').innerText(), /验收标准（AC）/);
  assert.equal(await page.locator('.fv-view-button.active').innerText(), '按用户故事（Scrum）');

  await page.getByRole('button', { name: '全部功能表', exact: true }).click();
  await page.locator('.fv-table').waitFor();
  assert.equal(await page.locator('.fv-table tbody tr').count(), 3);
  await page.locator('.fv-platform-chip[data-platform="H5"]').click();
  assert.equal(await page.locator('.fv-table tbody tr').count(), 1);
  assert.match(await page.locator('.fv-table').innerText(), /现场接单与打卡/);
  await page.locator('.fv-platform-chip[data-platform="Web"]').click();
  assert.equal(await page.locator('.fv-table tbody tr').count(), 2);
  await page.locator('.fv-platform-chip[data-platform="全部"]').click();
  assert.equal(await page.locator('.fv-table tbody tr').count(), 3);
  await page.getByRole('button', { name: '按用户故事（Scrum）', exact: true }).click();
  await Promise.all([
    page.waitForResponse((res) => res.url().includes('/api/review_cart_add') && res.status() === 200),
    page.locator('.fv-feature-row[data-feature="F01"] .fv-add-cart').click(),
  ]);
  const featureCart = await post('review_cart_read', { key: loaded.key });
  assert.ok(featureCart.items.some((item) => item.kind === 'feature_note'));
  assert.ok(featureCart.groups.some((group) => group.key === 'feature' && group.label === '功能清单意见' && group.items.length >= 1));

  const statusCell = page.locator('.fv-feature-row[data-feature="F01"] [data-edit-field="status"]');
  assert.equal(await statusCell.innerText(), '待开始');
  await statusCell.click();
  const inline = page.locator('.fv-feature-row[data-feature="F01"] .fv-inline-input');
  await inline.fill('进行中');
  await inline.press('Enter');
  await page.waitForFunction(() => document.querySelector('.fv-feature-row[data-feature="F01"] [data-edit-field="status"]')?.textContent === '进行中');
  const fc = fs.readFileSync(path.join(root, 'pm/artifacts/feature-list.md'), 'utf8');
  assert.match(fc.split('\n').find((line) => line.includes('| F01 ') && line.includes('待') || line.includes('| F01 |')), /进行中/);
  // 原地保存后不刷新页面立即切「文档」：data.docs 已同步，不是旧的正文。
  await page.getByRole('button', { name: '文档', exact: true }).click();
  await page.locator('.prd-view').waitFor();
  await page.locator('.prd-doc-select').selectOption('pm/artifacts/feature-list.md');
  await page.waitForFunction(() => document.querySelector('.prd-view')?.innerText.includes('进行中'));
  assert.match(await page.locator('.prd-view').innerText(), /进行中/);
  await page.getByRole('button', { name: '清单', exact: true }).click();
  await page.locator('.fv-feature-row[data-feature="F01"]').waitFor();

  await page.getByRole('button', { name: '新增功能 / 子功能', exact: true }).click();
  let dialog = page.locator('dialog.fv-dialog');
  await dialog.waitFor();
  await dialog.getByLabel('ID', { exact: true }).fill('F01.2');
  await dialog.getByLabel('模块', { exact: true }).fill('作业看护/创建');
  await dialog.getByLabel('功能 / 子功能', { exact: true }).fill('等待点确认');
  await dialog.getByLabel('一句话说明', { exact: true }).fill('确认选择的等待点');
  await dialog.getByLabel('优先级', { exact: true }).fill('P1');
  await dialog.getByLabel('所属用户故事', { exact: true }).selectOption('US01');
  await dialog.getByLabel('关联页面', { exact: true }).selectOption('create.html');
  await dialog.getByRole('button', { name: '保存功能' }).click();
  await page.locator('.fv-feature-row[data-feature="F01.2"]').waitFor();
  assert.ok(fs.readFileSync(path.join(root, 'pm/artifacts/feature-list.md'), 'utf8').includes('F01.2'));

  await page.getByRole('button', { name: '新增用户故事', exact: true }).click();
  dialog = page.locator('dialog.fv-dialog');
  await dialog.waitFor();
  assert.equal(await dialog.getByLabel('故事 ID', { exact: true }).inputValue(), 'US02');
  await dialog.getByLabel('角色', { exact: true }).fill('现场人员');
  await dialog.getByLabel('用户故事', { exact: true }).fill('作为现场人员，我希望接单并打卡，以便完成任务。');
  await dialog.getByLabel('验收标准（AC）', { exact: true }).fill('1. 可以接单 2. 可以打卡');
  await dialog.getByRole('button', { name: '保存用户故事' }).click();
  await page.locator('.fv-story-card[data-story="US02"]').waitFor();

  const visible = await page.locator('.features-view').innerText();
  for (const raw of ['board:', 'rules:', 'story:', 'prev:', 'next:']) assert.equal(visible.includes(raw), false, '不得裸露微语法 ' + raw);
  const boardChip = page.locator('.fv-feature-row[data-feature="F01"] .fv-chip-board').first();
  assert.equal(await boardChip.innerText(), '创建页');
  await boardChip.click();
  await page.locator('dialog.pm-lightbox').waitFor();
  assert.match(await page.locator('dialog.pm-lightbox').innerText(), /创建页/);
  assert.equal(await page.locator('.pm-lightbox-edit').innerText(), '去画布编辑');
  await page.locator('.pm-lightbox-close').click();
  assert.match(await page.locator('.fv-feature-row[data-feature="F01"]').innerText(), /2 条规则/);
  // 用户打开单元格后其他人改动了同一行，旧行号不能覆盖新内容。
  await statusCell.click();
  await inline.fill('过期状态');
  const featureFile = path.join(root, 'pm/artifacts/feature-list.md');
  const external = fs.readFileSync(featureFile, 'utf8').replace(/(\| F01 .*)进行中/, '$1外部状态');
  assert.ok(external.includes('外部状态'));
  fs.writeFileSync(featureFile, external);
  const conflict = page.waitForResponse(response => response.url().endsWith('/api/doc_edit'));
  await inline.press('Enter');
  assert.equal((await conflict).ok(), false);
  await statusCell.filter({ hasText: '外部状态' }).waitFor();
  assert.equal(fs.readFileSync(featureFile, 'utf8'), external);
  assert.deepEqual(errors, []);
});

test('v4.9 流程 Tab：汇集 Mermaid → 缩放/适应画布 → 节点批注进变更篮 → 源码编辑重绘 → 全屏预览', { timeout: 180000 }, async (t) => {
  const { studio, root, post } = await start(t);
  install(root, '流程测试');
  const art = path.join(root, 'pm/artifacts');
  fs.mkdirSync(art, { recursive: true });
  fs.writeFileSync(path.join(art, 'business-flow.md'), `---
doc_type: business-flow
doc_id: business-flow
template: business-flow
---
# 业务流程图

## 主业务流程图
<!-- pm:stories=US01 -->
<!-- pm:boards=create.html,h5-checkin.html -->

\`\`\`mermaid
flowchart LR
  subgraph Web端
    A[创建作业看护任务] --> B[提交校验]
  end
  subgraph H5端
    C[现场接单与打卡] --> D[提交回执]
  end
  B --> C
\`\`\`

## 异常与状态流转

\`\`\`mermaid
stateDiagram-v2
  [*] --> 待接单
  待接单 --> 执行中: 接单
\`\`\`
`);
  fs.writeFileSync(path.join(art, 'prd.md'), '# PRD\n\n## 页面流程\n\n\`\`\`mermaid\nflowchart TD\n  P[打开页面] --> Q[提交表单]\n\`\`\`\n');
  const loaded = await post('open', { path: root });
  const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
  const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(studio + '#/p/' + loaded.key + '/flows');
  await page.locator('.project-name').filter({ hasText: '流程测试' }).waitFor();
  assert.equal(await page.locator('.primary-nav [aria-current=page]').innerText(), '流程');
  // 插件目录就绪后会重绘工作台，等待完整列表，避免在两次渲染之间取到空列表。
  await page.locator('.flow-list-card').nth(2).waitFor();
  await page.locator('.flow-canvas .mermaid-svg').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => document.querySelectorAll('.flow-list-card').length === 3);
  assert.doesNotMatch(await page.locator('.flow-hero').innerText(), /\bL[012]\b|pm\/artifacts|\.md\b/);
  assert.ok((await page.locator('.flow-canvas .mermaid-node').count()) >= 4);
  const before = await page.locator('.flow-zoom-label').innerText();
  await page.getByRole('button', { name: '放大' }).click();
  assert.notEqual(await page.locator('.flow-zoom-label').innerText(), before);
  await page.getByRole('button', { name: '适应画布' }).click();
  await page.getByRole('button', { name: '全屏预览' }).click();
  await page.locator('dialog.pm-lightbox').waitFor();
  await page.locator('.pm-lightbox-close').click();

  const node = page.locator('.flow-canvas .mermaid-node').first();
  const nodeLabel = (await node.locator('title').textContent()).trim();
  await node.click();
  const dialog = page.locator('dialog.flow-annotation-dialog');
  await dialog.waitFor();
  assert.match(await dialog.innerText(), new RegExp(nodeLabel.slice(0, 4)));
  await dialog.locator('textarea').fill('这个节点需要补上异常分支');
  await dialog.getByRole('button', { name: '提交到变更篮' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.locator('dialog.flow-annotation-dialog').waitFor({ state: 'detached' });
  assert.equal(await page.locator('dialog.flow-annotation-dialog').count(), 0, '关闭的批注 dialog 必须从 DOM 移除');
  const cart = await post('review_cart_read', { key: loaded.key });
  assert.ok(cart.items.some((item) => item.kind === 'flow_note' && String(item.title).includes('流程节点意见') && item.summary.includes('异常分支')));
  assert.ok(cart.groups.some((group) => group.key === 'flow' && group.label === '业务流程意见' && group.items.length === 1));

  const details = page.locator('.flow-source-details');
  await details.locator('summary').click();
  const textarea = page.locator('.flow-source-textarea');
  const original = await textarea.inputValue();
  assert.match(original, /flowchart LR/);
  await textarea.fill(original.replace('创建作业看护任务', '新节点验收'));
  await page.getByRole('button', { name: '保存源码' }).click();
  await page.waitForFunction(() => document.querySelector('.flow-canvas')?.textContent.includes('新节点验收'));
  assert.ok(fs.readFileSync(path.join(art, 'business-flow.md'), 'utf8').includes('新节点验收'));
  await details.locator('summary').click();
  const draft = (await textarea.inputValue()).replace('新节点验收', '本地草稿');
  await textarea.fill(draft);
  const file = path.join(art, 'business-flow.md');
  const external = '外部新增行\n' + fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, external);
  await page.getByRole('button', { name: '保存源码' }).click();
  await page.locator('.flow-source-error').filter({ hasText: '流程文档已变化' }).waitFor();
  assert.equal(await textarea.inputValue(), draft);
  assert.equal(fs.readFileSync(file, 'utf8'), external);
  assert.deepEqual(errors, []);
});

test('v4.9 390×844 移动端 7 Tab 零溢出：primary-nav 可横滑且 scrollWidth === innerWidth === 390', { timeout: 60000 }, async (t) => {
  const { studio, root, post } = await start(t);
  install(root, '移动端七标签');
  const loaded = await post('open', { path: root });
  const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
  const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(studio + '#/p/' + loaded.key + '/overview');
  await page.locator('.project-name').filter({ hasText: '移动端七标签' }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.primary-nav button').length === 7);
  assert.deepEqual(await page.locator('.primary-nav button').allInnerTexts(), ['概览', '调研', '清单', '流程', '文档', '原型', '验收']);
  const metrics = await page.evaluate(() => {
    const nav = document.querySelector('.primary-nav');
    const css = getComputedStyle(nav);
    return { innerWidth: window.innerWidth, scrollWidth: document.documentElement.scrollWidth, body: document.body.scrollWidth, navScroll: nav.scrollWidth, navClient: nav.clientWidth, overflowX: css.overflowX, flexWrap: css.flexWrap };
  });
  assert.equal(metrics.innerWidth, 390);
  assert.equal(metrics.scrollWidth, 390);
  assert.equal(metrics.body, 390);
  assert.equal(metrics.overflowX, 'auto');
  assert.equal(metrics.flexWrap, 'nowrap');
  assert.ok(metrics.navScroll >= metrics.navClient, '7 个 Tab 在 390 下不溢出');
});

test('v5.0 WP1: L1 默认可见人类文案不含内部工具名、隐藏路径与工程词', { timeout: 120000 }, async (t) => {
  const { studio, root, post } = await start(t);
  install(root, 'L1 净度');
  fs.mkdirSync(path.join(root, 'pm/artifacts'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'pm/artifacts/prd.md'),
    '# 预约规则\n\n## [R01] 预约时段\n- **status**: decided\n- **source_refs**: rec-user\n- **actor**: 用户\n- **precondition**: 已登录\n- **decision**: 可预约 9:00-18:00\n- **effect**: 选定时间段\n- **failure**: 未选时间不能提交\n',
  );
  const loaded = await post('open', { path: root });

  const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
  const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(12000);
  const banned = ['project_adopt_scan', 'workbench_requests', 'context_search', 'Prompt Token', '.pm-studio/handoffs/', 'action=claim'];
  const visibleText = (selector) => page.locator(selector).evaluate((element) => {
    const clone = element.cloneNode(true);
    clone.querySelectorAll('details, textarea, code, script, style').forEach((node) => node.remove());
    return clone.textContent || '';
  });
  const assertClean = async (selector, label) => {
    const text = await visibleText(selector);
    for (const word of banned) assert.equal(text.includes(word), false, `${label} 不得默认可见 ${word}`);
  };

  await page.goto(studio);
  await page.getByRole('heading', { name: '工作台' }).waitFor();
  await assertClean('#app', '工作台首页');

  const added = await post('review_cart_add', { key: loaded.key, kind: 'prototype_note', title: '标注', summary: '需要补状态' });
  const packed = await post('review_cart_pack', { key: loaded.key, ids: [added.items.find((item) => item.kind === 'prototype_note').id] });
  assert.ok(packed.prompt);

  await page.goto(studio + '#/p/' + loaded.key + '/overview');
  await page.locator('.overview-view').waitFor();
  await assertClean('.overview-view', '概览');

  await page.getByRole('button', { name: '文档', exact: true }).click();
  await page.locator('.prd-view').waitFor();
  await assertClean('.prd-view', 'PRD');
  assert.equal((await page.locator('.prd-view .verify-tech-tag').allInnerTexts()).join('').includes('R01'), false);

  await page.getByRole('button', { name: '验收', exact: true }).click();
  await page.locator('.verify-view').waitFor();
  await assertClean('.verify-view', '验收');

  await page.locator('.review-cart-button').click();
  await page.locator('.review-cart-drawer').waitFor();
  await assertClean('.review-cart-drawer', '变更篮');
});

test('v5.1 WP1: 概览决策分级卡 L3 置顶标红、L2 待确认、L1 折叠日志与 3A 入篮', { timeout: 180000 }, async (t) => {
  const { studio, root, post } = await start(t);
  install(root, '决策分级');
  const decisionRecord = (id, level, options, recommended) => ({
    schema_version: 1, id, title: '决策 ' + id, kind: 'source', status: 'proposed',
    source_refs: [], relations: [], rationale: '', revisit_when: null,
    source: { kind: 'model_inference', locator: 'model://decision-card', captured_at: '2026-12-25', published_at: null, access_status: 'obtained' },
    body: '这是一张决策卡。', domain: 'business', assets: [], template: 'decision-card',
    decision_card: {
      level, question: '问题：' + id,
      options: options.map(([oid, label]) => ({ id: oid, label, summary: label + '摘要' })),
      recommended, rationale: '推荐理由：' + id,
      impact_scope: { pages: ['orders', 'detail'], rules: ['R12'] },
      proceeded_with: level === 'L3' ? null : recommended,
      blocking: level === 'L3', status: level === 'L1' ? 'logged' : 'open',
    },
  });
  const records = [
    decisionRecord('dec-l1a', 'L1', [['A', '筛选条置顶'], ['B', '筛选条置底']], 'A'),
    decisionRecord('dec-l2a', 'L2', [['A', '按支付成功日'], ['B', '按订单创建日']], 'A'),
    decisionRecord('dec-l3', 'L3', [['A', '做小程序'], ['B', '不做小程序']], 'A'),
    decisionRecord('dec-l2b', 'L2', [['A', '按支付成功日'], ['B', '按订单创建日']], 'A'),
    decisionRecord('dec-l1b', 'L1', [['A', '筛选条置顶'], ['B', '筛选条置底']], 'A'),
  ];
  call(root, 'changes_prepare', {
    operation_id: 'seed-v51-decisions', expected_revision: call(root, 'project_open', {}).revision,
    reason: 'v5.1 决策卡夹具', records, artifacts: [], auto_apply: true,
  });
  const loaded = await post('open', { path: root });
  const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
  const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(studio + '#/p/' + loaded.key + '/overview');
  await page.locator('.overview-view').waitFor();
  const cards = page.locator('.overview-decision-card');
  await cards.first().waitFor();
  assert.equal(await cards.count(), 3);
  assert.equal(await cards.nth(0).getAttribute('data-record-id'), 'dec-l3');
  assert.equal(await cards.nth(0).evaluate((node) => node.classList.contains('is-blocking')), true);
  assert.match(await cards.nth(0).innerText(), /需要你拍板 · 已暂停该分支/);
  assert.match(await cards.nth(0).innerText(), /是否做小程序|问题：dec-l3/);
  const l2a = page.locator('.overview-decision-card[data-record-id="dec-l2a"]');
  assert.match(await l2a.innerText(), /已按推荐推进 · 待你确认/);
  assert.match(await l2a.innerText(), /当前已按【按支付成功日】继续推进/);
  assert.match(await l2a.innerText(), /影响 2 个页面 · 1 条规则/);
  const log = page.locator('details.overview-decision-log');
  assert.equal(await log.evaluate((node) => node.open), false);
  assert.match(await log.locator('summary').innerText(), /AI 自决决策日志（2 项）/);
  assert.equal(/L[123]/.test(await page.locator('.overview-view').innerText()), false);
  const metrics = await page.evaluate(() => ({ innerWidth, scrollWidth: document.documentElement.scrollWidth }));
  assert.ok(metrics.scrollWidth <= metrics.innerWidth, JSON.stringify(metrics));

  // 调研页 L1 logged 卡用 levelBadge 的中文徽章，不再误贴「待你拍板」
  await page.getByRole('button', { name: '调研', exact: true }).click();
  await page.locator('.discovery-cards').waitFor();
  const l1Discovery = page.locator('.discovery-card[data-record-id="dec-l1a"]');
  assert.equal((await l1Discovery.innerText()).includes('待你拍板'), false);
  assert.match(await l1Discovery.innerText(), /AI 已自决 · 可随时推翻/);
  await page.getByRole('button', { name: '概览', exact: true }).click();
  await page.locator('.overview-view').waitFor();
  await page.locator('.overview-decision-card').first().waitFor();

  // L2 点与 proceeded_with 一致项：直接回写 A 面、不入变更篮
  await l2a.locator('.overview-choice').first().click();
  await page.waitForFunction(() => !document.querySelector('.overview-decision-card[data-record-id="dec-l2a"]'));
  let stored = call(root, 'context_read', { id: 'dec-l2a' }).record;
  assert.equal(stored.decision_card.status, 'answered');
  assert.equal(stored.decision_card.answer, 'A');
  assert.equal(stored.decision_card.answered_by, 'human');
  assert.equal(stored.status, 'accepted');
  let cart = await post('review_cart_read', { key: loaded.key });
  assert.equal(cart.items.some((item) => item.record_id === 'dec-l2a'), false);
  assert.equal(cart.items.length, 0);

  // L2 改选：自动入变更篮（含 record_id/choice/proceeded_with/impact_scope）
  await page.locator('.overview-decision-card[data-record-id="dec-l2b"] .overview-choice').nth(1).click();
  await page.waitForFunction(() => !document.querySelector('.overview-decision-card[data-record-id="dec-l2b"]'));
  for (let i = 0; i < 40; i++) { cart = await post('review_cart_read', { key: loaded.key }); if (cart.items.some((item) => item.record_id === 'dec-l2b')) break; await page.waitForTimeout(100); }
  const changed = cart.items.find((item) => item.record_id === 'dec-l2b');
  assert.ok(changed, JSON.stringify(cart.items));
  assert.equal(changed.kind, 'decision_choice');
  assert.equal(changed.choice, 'B');
  assert.equal(changed.proceeded_with, 'A');
  assert.deepEqual(changed.impact_scope, { pages: ['orders', 'detail'], sections: [], rules: ['R12'] });
  assert.equal(call(root, 'context_read', { id: 'dec-l2b' }).record.decision_card.answer, 'B');

  // L3 任一作答解除阻塞并把选择入篮
  await page.locator('.overview-decision-card[data-record-id="dec-l3"] .overview-choice').first().click();
  await page.waitForFunction(() => !document.querySelector('.overview-decision-card[data-record-id="dec-l3"]'));
  assert.equal(call(root, 'context_read', { id: 'dec-l3' }).record.decision_card.status, 'answered');
  assert.equal(call(root, 'context_read', { id: 'dec-l3' }).record.decision_card.answer, 'A');
  for (let i = 0; i < 40; i++) { cart = await post('review_cart_read', { key: loaded.key }); if (cart.items.some((item) => item.record_id === 'dec-l3')) break; await page.waitForTimeout(100); }
  assert.ok(cart.items.some((item) => item.record_id === 'dec-l3' && item.kind === 'decision_choice'));

  // L1 折叠日志：展开，认可不入篮；推翻改选入篮
  const logAfter = page.locator('details.overview-decision-log');
  await logAfter.locator('summary').click();
  await page.locator('.overview-decision-log-item[data-record-id="dec-l1a"] .overview-decision-ack').click();
  await page.waitForTimeout(600);
  assert.equal(call(root, 'context_read', { id: 'dec-l1a' }).record.decision_card.status, 'answered');
  cart = await post('review_cart_read', { key: loaded.key });
  assert.equal(cart.items.some((item) => item.record_id === 'dec-l1a'), false);

  const logAgain = page.locator('details.overview-decision-log');
  if (!(await logAgain.evaluate((node) => node.open))) await logAgain.locator('summary').click();
  await page.locator('.overview-decision-log-item[data-record-id="dec-l1b"] .overview-decision-overturn').click();
  const l1bItem = page.locator('.overview-decision-log-item[data-record-id="dec-l1b"]');
  await l1bItem.locator('.overview-alt-text').fill('改成底部筛选条');
  await l1bItem.getByRole('button', { name: '确认我的方案', exact: true }).click();
  await page.waitForTimeout(600);
  assert.equal(call(root, 'context_read', { id: 'dec-l1b' }).record.decision_card.answer, 'custom');
  const logAfterCustom = page.locator('details.overview-decision-log');
  if (!(await logAfterCustom.evaluate((node) => node.open))) await logAfterCustom.locator('summary').click();
  const l1bAnsweredText = await page.locator('.overview-decision-log-item[data-record-id="dec-l1b"]').innerText();
  assert.match(l1bAnsweredText, /你已拍板：自定义方案：改成底部筛选条/);
  assert.match(l1bAnsweredText, /备注：改成底部筛选条/);
  assert.equal(/custom|accept/.test(l1bAnsweredText), false);
  for (let i = 0; i < 40; i++) { cart = await post('review_cart_read', { key: loaded.key }); if (cart.items.some((item) => item.record_id === 'dec-l1b')) break; await page.waitForTimeout(100); }
  assert.ok(cart.items.some((item) => item.record_id === 'dec-l1b' && item.kind === 'decision_choice'));

  // 调研视图读取同一份 decision_card：已作答卡片显示「你已拍板：...」
  await page.getByRole('button', { name: '调研', exact: true }).click();
  await page.locator('.discovery-cards').waitFor();
  assert.match(await page.locator('.discovery-card[data-record-id="dec-l2a"]').innerText(), /你已拍板：/);
  assert.equal(/L[123]/.test(await page.locator('.discovery-view').innerText()), false);

  // 390×844 无横向溢出
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  const narrow = await page.evaluate(() => ({ innerWidth, scrollWidth: document.documentElement.scrollWidth }));
  assert.ok(narrow.scrollWidth <= narrow.innerWidth, JSON.stringify(narrow));
  assert.deepEqual(errors, []);
});

test(
  'v5.1 WP0-B: onboarding dialog previews, creates and adopts an HTML project with L1 adoption bar',
  { timeout: 240000 },
  async (t) => {
    const { studio, dir, post } = await start(t);
    const source = path.join(dir, '存量 HTML 原型');
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(
      path.join(source, 'index.html'),
      '<!doctype html><html><head><meta charset="utf-8"><title>控制台首页</title><script src="https://cdn.tailwindcss.com"></script><link rel="stylesheet" href="styles.css"></head><body><h1>控制台首页</h1><a href="orders.html">订单</a></body></html>',
    );
    fs.writeFileSync(
      path.join(source, 'orders.html'),
      '<!doctype html><html><head><meta charset="utf-8"><title>订单列表</title></head><body><h1>订单列表</h1></body></html>',
    );
    fs.writeFileSync(
      path.join(source, 'settings.html'),
      '<!doctype html><html><head><meta charset="utf-8"><title>设置</title></head><body><h1>设置</h1></body></html>',
    );
    fs.writeFileSync(path.join(source, 'styles.css'), ':root{--color-brand:#0055ff}');
    const preview = await post('onboard_preview', { source_root: source });
    assert.equal(preview.detected_kind, 'html_prototype');
    assert.equal(preview.page_count, 3);
    assert.equal(preview.external_dep_count, 1);
    assert.equal(preview.suggested_name, '存量 HTML 原型');
    assert.equal(preview.codegraph_available, false);
    assert.match(preview.summary.text, /静态 HTML 原型/);
    const target = path.join(dir, '纳管后项目');
    await post('onboard_create', { mode: 'adopt', name: 'x', target_root: 'relative/path', source_root: source }, 400);

    const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(() => {
      navigator.clipboard.writeText = async (value) => {
        window.copied = value;
      };
    });
    await page.goto(studio);
    await page.getByRole('heading', { name: '工作台' }).waitFor();
    await page.getByRole('button', { name: '项目', exact: true }).click();
    await page.getByRole('heading', { name: '我的项目' }).waitFor();
    await page.locator('.onboarding-open').waitFor();
    const order = await page.locator('.library-bar .button').allInnerTexts();
    assert.ok(order.indexOf('新建 / 纳管项目') >= 0);
    assert.ok(order.indexOf('新建 / 纳管项目') < order.indexOf('打开本地项目'));
    await page.locator('.onboarding-open').click();
    await page.locator('.onboarding-view').waitFor();
    await page.locator('.onboarding-source').fill(source);
    await page.locator('.onboarding-source').blur();
    await page.locator('.onboarding-preview .chip').waitFor();
    const previewText = await page.locator('.onboarding-preview').innerText();
    assert.match(previewText, /已识别：静态 HTML 原型/);
    assert.match(previewText, /3 个页面/);
    assert.match(previewText, /发现 1 处外链资源提醒/);
    assert.equal(previewText.includes('html_prototype'), false);
    assert.equal(await page.locator('.onboarding-ingest').isVisible(), true);
    assert.equal(await page.locator('.onboarding-ingest').isChecked(), true);
    assert.equal(await page.locator('.onboarding-target').inputValue(), path.join(dir, '存量 HTML 原型-pm'));
    assert.equal(await page.locator('.onboarding-name').inputValue(), '存量 HTML 原型');
    await page.locator('.onboarding-target').fill(target);
    await page.locator('.onboarding-target').blur();
    await page.locator('.onboarding-name').fill('纳管后项目');
    await page.locator('.onboarding-submit').click();
    await page.locator('.project-name').filter({ hasText: '纳管后项目' }).waitFor({ timeout: 120000 });
    await page.locator('.overview-adoption').waitFor();
    const bar = await page.locator('.overview-adoption').innerText();
    assert.match(bar, /HTML 原型 · 画布基线已收编/);
    assert.match(bar, /已收编 3 页/);
    assert.match(bar, /发现 1 处外链资源，建议离线化处理以防验收白屏/);
    for (const banned of ['html_prototype', 'project_adopt_scan', 'project_open', 'adoption.json', '.pm-studio', 'baseline_ingested', 'L1', 'L2', 'L3']) {
      assert.equal(bar.includes(banned), false, banned);
    }
    assert.equal(await page.locator('.overview-adoption-details').evaluate((node) => node.open), false);
    assert.match(await page.locator('.overview-adoption-details').textContent(), /存量 HTML 原型/);
    await page.locator('.overview-adoption-copy').click();
    const copied = await page.evaluate(() => window.copied || '');
    assert.match(copied, /references\/reverse\.md/);
    assert.match(copied, /summary\.adoption/);

    assert.ok(fs.existsSync(path.join(target, '.pm-studio/adoption.json')));
    assert.ok(fs.existsSync(path.join(target, '.pm-studio/setup.json')));
    assert.ok(fs.existsSync(path.join(target, '.agents/skills/pm-studio/SKILL.md')));
    assert.ok(fs.existsSync(path.join(target, 'pm/artifacts/prototype/canvas.json')));
    assert.match(fs.readFileSync(path.join(target, '.gitignore'), 'utf8'), /^\.pm-studio\/adoption\.json$/m);
    const listed = await post('list');
    assert.ok(listed.paths.some((item) => item.path === fs.realpathSync(target)));
    const opened = await post('open', { path: target });
    assert.equal(opened.adoption.stage, 'baseline_ingested');
    assert.equal(opened.adoption.ingested_boards, 3);
    assert.equal(opened.adoption.external_dep_warnings, 1);
    assert.deepEqual(errors, []);
  },
);

test('v5.2 DSH 02: answer succeeded but cart add failed → notice, reload recovery, retry仅补入篮', { timeout: 180000 }, async (t) => {
  const { studio, root, post } = await start(t);
  install(root, 'F6 恢复');
  const record = {
    schema_version: 1, id: 'f6-l2', title: '决策 f6-l2', kind: 'source', status: 'proposed',
    source_refs: [], relations: [], rationale: '', revisit_when: null,
    source: { kind: 'model_inference', locator: 'model://decision-card', captured_at: '2026-12-25', published_at: null, access_status: 'obtained' },
    body: '这是一张决策卡。', domain: 'business', assets: [], template: 'decision-card',
    decision_card: {
      level: 'L2', question: '问题：f6-l2', options: [{ id: 'A', label: '方案 A', summary: 'A 摘要' }, { id: 'B', label: '方案 B', summary: 'B 摘要' }],
      recommended: 'A', rationale: '推荐理由', impact_scope: { pages: ['orders'] },
      proceeded_with: 'A', blocking: false, status: 'open',
    },
  };
  call(root, 'changes_prepare', {
    operation_id: 'seed-f6', expected_revision: call(root, 'project_open', {}).revision,
    reason: 'F6 夹具', records: [record], artifacts: [], auto_apply: true,
  });
  const loaded = await post('open', { path: root });
  const { chromium } = createRequire(import.meta.url)(process.env.PM_STUDIO_PLAYWRIGHT || 'playwright');
  const browser = await chromium.launch({ channel: process.env.PM_STUDIO_BROWSER || 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  await page.goto(studio + '#/p/' + loaded.key + '/overview');
  await page.locator('.overview-decision-card[data-record-id="f6-l2"]').waitFor();

  let failed = 0;
  await page.route('**/api/review_cart_add', async (route) => {
    if (failed === 0) {
      failed += 1;
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '模拟变更篮写入失败' }) });
    } else {
      await route.continue();
    }
  });
  const card = page.locator('.overview-decision-card[data-record-id="f6-l2"]');
  await card.locator('.overview-choice').nth(1).click();
  await page.locator('.overview-notice').filter({ hasText: '已记录你的选择，加入变更篮失败' }).waitFor();
  const answered = call(root, 'context_read', { id: 'f6-l2' }).record.decision_card;
  assert.equal(answered.answer, 'B');
  assert.equal(answered.answered_by, 'human');
  let cart = await post('review_cart_read', { key: loaded.key });
  assert.equal(cart.items.length, 0, '失败时不得假装已入篮');
  assert.equal(await page.locator('.overview-retry-cart').count(), 1);

  // 跨会话恢复：刷新页面后从本地待重试状态恢复，仍可只补入篮
  await page.reload();
  await page.locator('.overview-view').waitFor();
  await page.locator('.overview-notice').filter({ hasText: '已记录你的选择，加入变更篮失败' }).waitFor();
  let refreshFail = true;
  await page.route('**/api/refresh', async (route) => {
    if (refreshFail) { refreshFail = false; await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '模拟刷新失败' }) }); }
    else await route.continue();
  });
  await page.locator('.overview-retry-cart').click();
  await page.getByText('刷新失败，已保留你的选择，请稍后重试').waitFor();
  assert.equal(await page.locator('.overview-retry-cart').count(), 1, '刷新失败不得清掉重试记录');
  assert.equal((await post('review_cart_read', { key: loaded.key })).items.length, 0);
  await page.unroute('**/api/refresh');
  await page.locator('.overview-retry-cart').click();
  for (let i = 0; i < 60; i += 1) {
    cart = await post('review_cart_read', { key: loaded.key });
    if (cart.items.some((item) => item.record_id === 'f6-l2')) break;
    await page.waitForTimeout(100);
  }
  const hits = cart.items.filter((item) => item.record_id === 'f6-l2');
  assert.equal(hits.length, 1, '重试只生成一个有效待办');
  assert.equal(hits[0].kind, 'decision_choice');
  assert.ok(String(hits[0].id).startsWith('decision-choice-'));
  const still = call(root, 'context_read', { id: 'f6-l2' }).record.decision_card;
  assert.equal(still.answer, 'B');
  assert.equal(still.answered_at, answered.answered_at, '重试不得再次作答');
  assert.equal(await page.locator('.overview-retry-cart').count(), 0);
  assert.equal(failed, 1);
});
