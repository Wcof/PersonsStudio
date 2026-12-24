// 只有本机进程管理项目目录和最近列表。浏览器通过项目键操作已打开的项目。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { digest, designSnapshot, ensure } from './canvas/catalog.mjs';
import { projectStatus } from './status.mjs';
import { discover, installation } from './discovery.mjs';
import { render } from './canvas/export.mjs';
import { acquireCanvas, configureCanvasHost, releaseCanvas, stopCanvasHost } from './plugin_host.mjs';
import { evidenceAsset } from './evidence_asset.mjs';
import { createPluginEnabledCache } from './plugin_cache.mjs';
import { handoffPrompt } from './handoff_bar.mjs';

const run = promisify(execFile);
const pluginEnabledCache = createPluginEnabledCache(() => workbenchData());
const home = process.env.PM_STUDIO_HOME || path.join(os.homedir(), '.pm-studio');
const file = path.join(home, 'recent.json');
const limit = 20;

/** 曾由命令行显式指定的根允许留在最近列表；旧 .tmp 夹具残留不得进入产品首页。 */
let explicitlyRequested = new Set();
function temporaryPath(value) {
  let resolved = path.resolve(value);
  let real = resolved;
  try {
    real = fs.realpathSync(value);
  } catch {}
  let tmpReal = path.resolve(os.tmpdir());
  try {
    tmpReal = fs.realpathSync(tmpReal);
  } catch {}
  return [resolved, real].some(
    (item) =>
      item.split(path.sep).includes('.tmp') ||
      item === '/tmp' ||
      item.startsWith('/tmp/') ||
      item === path.resolve(os.tmpdir()) ||
      item.startsWith(path.resolve(os.tmpdir()) + path.sep) ||
      item === tmpReal ||
      item.startsWith(tmpReal + path.sep),
  );
}
function admissible(value) {
  return !temporaryPath(value) || explicitlyRequested.has(path.resolve(value));
}
function recent() {
  if (!fs.existsSync(file)) return [];
  const s = fs.lstatSync(file);
  ensure(s.isFile() && s.size < 128 * 1024, '最近项目文件无效，已保留原文件');
  const { version, paths } = JSON.parse(fs.readFileSync(file, 'utf8'));
  ensure(
    version === 1 && Array.isArray(paths) && paths.every((v) => typeof v === 'string' && path.isAbsolute(v)),
    '最近项目格式不兼容',
  );
  return paths.filter(admissible).slice(0, limit);
}
function remember(paths) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const tmp = file + '.' + randomUUID();
  try {
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, paths: paths.filter(admissible).slice(0, limit) }), {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
function directory(value) {
  ensure(
    typeof value === 'string' && value.length <= 4096 && path.isAbsolute(value) && !value.includes('\0'),
    '请填写本机项目的绝对路径',
  );
  const root = fs.realpathSync(value);
  ensure(fs.statSync(root).isDirectory() && root !== path.parse(root).root, '请选择一个项目目录');
  return root;
}
const identifier = (root) => digest(root).slice(0, 24);

/** 单实例复用：把外部进程传来的项目根并入最近列表，只接受已完整安装的目录。 */
export function registerRoots(values) {
  ensure(
    Array.isArray(values) && values.length <= limit && values.every((value) => typeof value === 'string'),
    '请求无效',
  );
  const roots = [];
  for (const value of values) {
    const root = directory(value);
    ensure(installation(root), '指定目录未安装 PM Studio');
    if (!roots.includes(root)) roots.push(root);
  }
  for (const root of roots) explicitlyRequested.add(root);
  if (roots.length) remember([...roots, ...recent().filter((item) => !roots.includes(item))]);
  return roots;
}
const active = new Map();
const running = new Set();
let program, studioOrigin;
export function stop() {
  for (const proc of running) proc.kill();
  stopCanvasHost();
}

async function core(root) {
  return runCore(['--root', root, 'studio-data']);
}
async function runCore(args, timeout = 30000) {
  ensure(running.size < 6, '有多个操作在进行，请稍后重试');
  const job = run(program, args, {
    env: {
      PATH: process.env.PATH,
      PM_STUDIO_HOST: 'cli',
      ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
      ...(process.env.USERPROFILE ? { USERPROFILE: process.env.USERPROFILE } : {}),
      ...(process.env.PM_STUDIO_HOME ? { PM_STUDIO_HOME: process.env.PM_STUDIO_HOME } : {}),
    },
    maxBuffer: 32 * 1024 * 1024,
    timeout,
  });
  running.add(job.child);
  try {
    return JSON.parse((await job).stdout);
  } catch (e) {
    if (e.code === 'ENOENT') throw Error('工作台核心程序已丢失，请重新启动 PM Studio');
    if (e.code === 'EACCES' || e.code === 'EPERM')
      throw Error('工作台核心程序无法执行，请检查程序的执行权限后重新启动 PM Studio');
    if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
      throw Error('项目返回的数据量过大，请检查项目记录大小');
    if (e.killed) throw Error('工作台核心程序响应超时或被中断，请刷新后重试');
    let code, message;
    try {
      const parsed = JSON.parse(e.stderr);
      code = parsed.code;
      message = parsed.message;
    } catch {
      throw Error('工作台核心程序未返回有效结果，请重新启动 PM Studio');
    }
    const hint = {
      WORKSPACE_BUSY: '项目正在写入，请稍后刷新',
      RECOVERY_REQUIRED: '发现未完成提交，请先在原宿主恢复项目',
      SCHEMA_UNSUPPORTED: '当前版本无法读取该项目，请核对程序版本',
      REVISION_CONFLICT: '项目内容已变化，请刷新后重试',
      SIZE_LIMIT: '超过工作空间容量，请检查项目文件大小',
      PATH_REJECTED: '项目路径存在异常，请检查符号链接或目录权限',
      INVALID_INPUT: '项目记录的格式异常，请检查配置、任务和交付文件',
      PLUGIN_EXISTS: '已存在同名插件，先移除后再安装',
      PLUGIN_NOT_FOUND: '未找到插件，请刷新插件列表',
      PLUGIN_PROTOCOL_UNSUPPORTED: '插件协议版本不受支持，请按接入协议修正',
      PLUGIN_INVALID: '插件清单或数据文件无效，请核对后重试',
      PLUGIN_DISABLED: '插件已禁用，请先启用',
      PLUGIN_TOOL_NOT_FOUND: '插件未声明该工具',
      PLUGIN_ACTION_FAILED: '插件执行失败，请检查插件实现',
      TODO_NOT_FOUND: '待办不存在或已变化，请刷新后重试',
    };
    throw Error(hint[code] || message || '项目操作失败（' + code + '）');
  } finally {
    running.delete(job.child);
  }
}
function coreEnv() {
  return {
    PATH: process.env.PATH,
    PM_STUDIO_HOST: 'cli',
    ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
    ...(process.env.USERPROFILE ? { USERPROFILE: process.env.USERPROFILE } : {}),
    ...(process.env.PM_STUDIO_HOME ? { PM_STUDIO_HOME: process.env.PM_STUDIO_HOME } : {}),
  };
}
export const CORE_INPUT_LIMITS = { timeout: 30000, maxBuffer: 32 * 1024 * 1024 };
/** 通过 stdin 传 JSON 给核心（doc_edit 可达 512 KiB，避免命令行参数上限）。 */
export function runCoreInput(args, input, timeout = CORE_INPUT_LIMITS.timeout) {
  return new Promise((resolve, reject) => {
    if (running.size >= 6) return reject(Error('有多个操作在进行，请稍后重试'));
    const child = spawn(program, args, { env: coreEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    running.add(child);
    const out = [];
    const err = [];
    let settled = false;
    let bytes = 0;
    let timer;
    const finish = (failure, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      running.delete(child);
      if (failure) reject(failure);
      else resolve(value);
    };
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(Error('工作台核心程序响应超时，请刷新后重试'));
    }, timeout);
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > CORE_INPUT_LIMITS.maxBuffer) {
        child.kill('SIGKILL');
        finish(Error('项目返回的数据量过大，请检查项目记录大小'));
      } else out.push(chunk);
    });
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', (error) => finish(error));
    child.on('close', (code) => {
      if (settled) return;
      if (code === 0) {
        try {
          finish(null, JSON.parse(Buffer.concat(out).toString('utf8')));
        } catch {
          finish(Error('工作台核心程序未返回有效结果，请重新启动 PM Studio'));
        }
        return;
      }
      let parsed = null;
      try {
        parsed = JSON.parse(Buffer.concat(err).toString('utf8'));
      } catch {
        /* fallthrough */
      }
      finish(Error(parsed?.message || parsed?.code || '文档操作失败'));
    });
    child.stdin.end(JSON.stringify(input));
  });
}

// ─────────────────────────── 评审变更篮（B 面本地侧车） ───────────────────────────
// 仅记录 PM 的意图引用，不进 artifacts、不改 M4 验收状态、不触发修订。打包时生成结构化交接单。
const reviewCartKinds = new Set(['prd_comment', 'decision_choice', 'prototype_note', 'verify_reject', 'feature_note', 'flow_note']);
const reviewCartGroups = [
  ['decisions', '已拍板决策'],
  ['prd', 'PRD 改动与批注'],
  ['prototype', '原型标注'],
  ['feature', '功能清单意见'],
  ['flow', '业务流程意见'],
  ['verify', '验收修改意见'],
  ['research', '待补研问题'],
];
function reviewCartFile(root) {
  return path.join(root, '.pm-studio', 'review-cart.json');
}
function emptyReviewCart() {
  return { schema_version: 1, updated_at: 0, items: [] };
}
function loadReviewCart(root) {
  const file = reviewCartFile(root);
  if (!fs.existsSync(file)) return emptyReviewCart();
  const stat = fs.lstatSync(file);
  ensure(stat.isFile() && stat.size <= 2 * 1024 * 1024, '评审变更篮文件无效');
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  ensure(value?.schema_version === 1 && Array.isArray(value.items), '评审变更篮格式不兼容');
  return value;
}
function saveReviewCart(root, state) {
  const file = reviewCartFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  state.updated_at = Date.now();
  const temporary = file + '.' + randomUUID();
  try {
    fs.writeFileSync(temporary, JSON.stringify(state), { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
function reviewCartGroup(item) {
  if (item.kind === 'decision_choice') {
    if ([item.action, item.choice, item.mode, item.decision, item.research].some((v) => v === 'research' || v === true))
      return 'research';
    return 'decisions';
  }
  if (item.kind === 'prd_comment' || item.kind === 'prd_diff') return 'prd';
  if (item.kind === 'prototype_note') return 'prototype';
  if (item.kind === 'feature_note') return 'feature';
  if (item.kind === 'flow_note') return 'flow';
  if (item.kind === 'verify_reject') return 'verify';
  return 'other';
}
function normalizeReviewCartItem(input) {
  const raw = input.item && typeof input.item === 'object' && !Array.isArray(input.item) ? input.item : input;
  const kind = raw.kind || input.kind;
  ensure(reviewCartKinds.has(kind), '未知的变更篮类别');
  const copy = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key !== 'item' && key !== 'key' && key !== 'kind' && key !== 'id' && value !== undefined) copy[key] = value;
  }
  const id = typeof raw.id === 'string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(raw.id)
    ? raw.id
    : `rc-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const title = String(raw.title || raw.label || '').trim() || {
    decision_choice: '已拍板决策',
    prd_comment: 'PRD 批注',
    prototype_note: '原型标注',
    feature_note: '功能清单意见',
    flow_note: '业务流程意见',
    verify_reject: '验收修改意见',
  }[kind];
  const summary = String(raw.summary || raw.text || raw.comment || raw.note || '').trim().slice(0, 2000);
  const item = { id, kind, title: title.slice(0, 200), summary, created_at: raw.created_at || Date.now(), ...copy };
  item.id = id;
  item.kind = kind;
  item.title = title.slice(0, 200);
  item.summary = summary;
  ensure(JSON.stringify(item).length <= 128 * 1024, '变更篮条目过大');
  return item;
}
async function docDiff(root, docPath) {
  return runCoreInput(['--root', root, 'studio-doc-diff', '--input', '-'], { path: docPath });
}
async function docDiffs(root) {
  const result = await runCore(['--root', root, 'studio-doc-diffs']);
  return Array.isArray(result?.diffs) ? result.diffs : [];
}
async function reviewCartView(root, record) {
  const state = loadReviewCart(root);
  const diffs = [];
  const docsByPath = new Map((record.docs || []).map((doc) => [doc.path, doc]));
  for (const diff of await docDiffs(root).catch(() => [])) {
    if (!diff.has_diff) continue;
    const doc = docsByPath.get(diff.path) || { path: diff.path, title: '' };
    const changed = diff.changed_sections.length;
    diffs.push({
      id: `prd_diff:${doc.path}`,
      kind: 'prd_diff',
      synthetic: true,
      title: doc.title || path.basename(doc.path),
      summary: `${changed} 个章节待同步 · +${diff.added_lines} −${diff.removed_lines} 行`,
      doc_path: doc.path,
      anchor: diff.changed_sections[0]?.anchor || '',
      diff,
      created_at: 0,
    });
  }
  const all = [...diffs, ...state.items];
  return {
    schema_version: 1,
    updated_at: state.updated_at || 0,
    items: all,
    stored_count: state.items.length,
    count: all.length,
    groups: reviewCartGroups.map(([key, label]) => ({ key, label, items: all.filter((item) => reviewCartGroup(item) === key) })),
  };
}
function handoffLocationLine(item) {
  const bits = [];
  for (const field of ['doc_path', 'file', 'path', 'anchor', 'selector', 'board', 'page', 'rule_id', 'ref', 'target']) {
    if (item[field] !== undefined && item[field] !== null && item[field] !== '') bits.push(`${field}: ${typeof item[field] === 'string' ? item[field] : JSON.stringify(item[field])}`);
  }
  return bits.join(' · ') || '未绑定具体位置';
}
function diffHunks(diff) {
  const lines = [];
  for (const section of diff.changed_sections || []) {
    lines.push(`#### 章节 ${section.anchor || '（无锚点）'} · ${section.title || ''}`);
    for (const hunk of section.hunks || []) {
      lines.push('```diff');
      for (const line of String(hunk.before || '').split('\n')) lines.push('- ' + line);
      for (const line of String(hunk.after || '').split('\n')) lines.push('+ ' + line);
      lines.push('```');
    }
  }
  return lines.join('\n');
}
function appendHandoffItem(lines, item) {
  lines.push(`### ${item.title || item.kind}`);
  lines.push(`- 类别：${item.kind}`);
  if (item.summary) lines.push(`- 说明：${item.summary}`);
  lines.push(`- 定位：${handoffLocationLine(item)}`);
  if (item.kind === 'prd_diff' && item.diff) {
    lines.push(`- 文件：${item.doc_path}`);
    lines.push(`- 变更统计：+${item.diff.added_lines} −${item.diff.removed_lines} 行`);
    lines.push(diffHunks(item.diff));
  } else if (item.detail || item.rationale || item.tags || item.comment) {
    if (item.rationale) lines.push(`- 理由：${String(item.rationale)}`);
    if (item.tags) lines.push(`- 标签：${Array.isArray(item.tags) ? item.tags.join('、') : item.tags}`);
    if (item.comment) lines.push(`- 补充：${String(item.comment)}`);
    if (item.detail) lines.push('```json', JSON.stringify(item.detail, null, 2), '```');
  }
  lines.push('');
}

function handoffDocument(items) {
  const lines = ['# PM Studio 评审变更篮交接单', '', `共 ${items.length} 项。以下按 A 面定位索引组织，请逐项落实并回写处理结果。`, ''];
  for (const [group, label] of reviewCartGroups) {
    const own = items.filter((item) => reviewCartGroup(item) === group);
    if (!own.length) continue;
    lines.push(`## ${label}`, '');
    for (const item of own) appendHandoffItem(lines, item);
  }
  return lines.join('\n');
}
async function packReviewCart(root, record, input) {
  const state = loadReviewCart(root);
  const view = await reviewCartView(root, record);
  const ids = Array.isArray(input.ids) ? new Set(input.ids.filter((id) => typeof id === 'string')) : null;
  const selected = ids ? view.items.filter((item) => ids.has(item.id)) : view.items;
  ensure(selected.length > 0, '变更篮是空的，请先勾选要打包的条目');
  const handoffId = `handoff-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const handoffRel = `.pm-studio/handoffs/${handoffId}.md`;
  const handoffAbs = path.join(root, handoffRel);
  fs.mkdirSync(path.dirname(handoffAbs), { recursive: true, mode: 0o700 });
  fs.writeFileSync(handoffAbs, handoffDocument(selected), { mode: 0o600 });
  const summary = `评审变更篮 ${selected.length} 项 · ${handoffRel}`;
  const requestResult = await workbenchAction('workbench_requests', {
    action: 'create',
    scope: 'project',
    project_root: root,
    kind: 'workbench',
    prompt: `PM Studio 评审变更篮已打包（${selected.length} 项）。请先读取 ${handoffRel} 的完整变更单，再按 A 面定位逐项处理并回写结果。`,
    source_plugin: 'pm-workbench',
    target: { file: handoffRel, snippet: summary },
  });
  const request = requestResult?.request || requestResult;
  ensure(request?.id, '派单创建失败');
  // 打包后推进已打包文档基线；未打包条目仍留在变更篮。
  const docPaths = new Set();
  for (const item of selected) {
    if (typeof item.doc_path === 'string' && item.doc_path) docPaths.add(item.doc_path);
    if (typeof item.path === 'string' && item.path.endsWith('.md')) docPaths.add(item.path);
  }
  for (const docPath of docPaths) {
    try { await runCoreInput(['--root', root, 'studio-doc-baseline-reset', '--input', '-'], { path: docPath }); } catch {}
  }
  const packedStoredIds = new Set(selected.filter((item) => !item.synthetic).map((item) => item.id));
  state.items = state.items.filter((item) => !packedStoredIds.has(item.id));
  saveReviewCart(root, state);
  const prompt = handoffPrompt(request.id, `评审变更篮 ${selected.length} 项`, { handoffFile: handoffRel });
  return { request, handoff_file: handoffRel, prompt };
}

const workbenchTools = new Set([
  'workbench_plugin_install',
  'workbench_plugin_set_enabled',
  'workbench_plugin_remove',
  'workbench_plugin_call',
  'workbench_plugin_tools',
  'workbench_plugin_skill_read',
  'workbench_requests',
  'workbench_todo_create',
  'workbench_todo_update',
  'workbench_notification_action',
  'workbench_message_add',
]);
function workbenchRoots() {
  const paths = new Set([...listed.values()].map((entry) => entry.path));
  try {
    for (const item of recent()) {
      try {
        if (installation(item)) paths.add(item);
      } catch {
        /* 单个最近目录失效不影响工作台 */
      }
    }
  } catch {
    /* 最近记录不可用时只使用已发现项目 */
  }
  return [...paths];
}
async function workbenchData(initial = []) {
  if (!listed.size) {
    try {
      await projectList(initial);
    } catch {
      /* 会话索引不可用时核心仍可读取个人作用域与最近项目 */
    }
  }
  return runCore([
    'workbench-data',
    '--input',
    JSON.stringify({ projects: workbenchRoots() }),
  ]);
}
async function workbenchAction(tool, input) {
  try {
    return await runCore(['workbench-action', tool, '--input', JSON.stringify(input)]);
  } finally {
    pluginEnabledCache.invalidate();
  }
}
async function load(root) {
  ensure(installation(root), '未找到与此目录匹配的完整 PM Studio 安装，请在原宿主检查插件安装。');
  const data = await core(root);
  const key = identifier(root);
  const warnings = data.warnings;
  const designs = [];
  const shots = new Map();
  for (const item of data.artifacts) {
    for (const [name, hash] of item.screenshots || []) {
      if (!/^[a-f0-9]{64}$/.test(hash)) continue;
      shots.set(hash, name);
    }
    // 报告摘要中的 PNG 也是真实截图索引；不能再受列表前 24 张截断。
    for (const report of item.reports || []) {
      for (const [name, hash] of Object.entries(report.evidence_digests || {})) {
        if (!/\.png$/i.test(name) || !/^[a-f0-9]{64}$/.test(hash)) continue;
        shots.set(hash, name);
      }
    }
  }
  for (const dir of data.directories) {
    try {
      const { boards, links, title, feedback, pending_count, revision, fingerprint } = designSnapshot(
        root,
        dir,
      );
      designs.push({
        dir,
        fingerprint,
        title,
        boards,
        links,
        feedback,
        pending: pending_count,
        revision,
      });
    } catch (e) {
      warnings.push('画布 ' + dir + ' 未能载入，请检查清单、资源和工作区版本。');
    }
  }
  if (!active.has(key) && active.size >= limit) active.delete(active.keys().next().value);
  const prior = active.get(key)?.cover;
  const cover =
    prior && designs.find((d) => d.dir === prior.dir)?.fingerprint === prior.fingerprint ? prior : null;
  active.set(key, {
    root,
    dataRoot: data.dataRoot,
    docs: (data.docs || []).map((doc) => ({ path: doc.path, title: doc.title || '' })),
    cover,
    candidates: coverShots(data),
    dirs: new Set(designs.map((d) => d.dir)),
    shots,
  });
  return { ...data, root, key, designs, cover: cover && { dir: cover.dir, id: cover.id } };
}
function current(key) {
  const item = active.get(key);
  ensure(
    item && directory(item.root) === item.root && installation(item.root),
    '项目已移动或安装已失效，请返回项目列表',
  );
  return item;
}
/** 取得已启用第三方插件的规范目录；不存在或已禁用时返回 null（/plugin-view 调用）。 */
export async function pluginViewRoot(pluginId) {
  if (typeof pluginId !== 'string' || !/^[a-z0-9-]{1,64}$/.test(pluginId)) return null;
  try {
    const data = await workbenchData();
    const plugin = (data.plugins || []).find((item) => item.id === pluginId);
    if (!plugin || !plugin.enabled || plugin.source === 'builtin' || !plugin.path) return null;
    return fs.realpathSync(plugin.path);
  } catch {
    return null;
  }
}
export function screenshot(key, hash) {
  const { root, shots, dataRoot } = current(key);
  return readShot(root, shots.get(hash), hash, dataRoot);
}

/** 调研参考图同源静态读取：拒绝符号链接、路径穿越、SVG 与伪造扩展名。 */
export function sourceAsset(key, recordId, filename) {
  const item = current(key);
  ensure(/^[A-Za-z0-9_-]{1,100}$/.test(recordId || ''), '参考图记录标识无效');
  ensure(
    typeof filename === 'string' &&
      filename.length <= 180 &&
      /^[A-Za-z0-9._-]+$/.test(filename) &&
      !filename.startsWith('.') &&
      /\.(?:png|jpe?g|webp)$/i.test(filename) &&
      !/\.svg$/i.test(filename),
    '参考图文件名无效',
  );
  const assets = path.join(item.root, item.dataRoot || 'pm', 'sources', 'assets');
  const dir = path.join(assets, recordId);
  const target = path.join(dir, filename);
  for (const entry of [assets, dir, target]) {
    const stat = fs.lstatSync(entry);
    ensure(!stat.isSymbolicLink(), '参考图路径无效');
    if (entry === target) ensure(stat.isFile(), '参考图不存在');
    else ensure(stat.isDirectory(), '参考图不存在');
  }
  const rootReal = fs.realpathSync(assets);
  const real = fs.realpathSync(target);
  ensure(real.startsWith(rootReal + path.sep), '参考图路径无效');
  const stat = fs.statSync(real);
  ensure(stat.size > 0 && stat.size <= 4 * 1024 * 1024, '参考图超过 4 MiB');
  const bytes = fs.readFileSync(real);
  let type = '';
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') type = 'image/png';
  else if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') type = 'image/jpeg';
  else if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP')
    type = 'image/webp';
  ensure(type, '参考图不是受支持的 PNG/JPG/WebP');
  return { bytes, type };
}

function readShot(root, name, hash, dataRoot = 'pm') {
  const file = evidenceAsset(root, name, dataRoot);
  ensure(fs.statSync(file).size <= 4 * 1024 * 1024);
  const bytes = fs.readFileSync(file);
  ensure(digest(bytes) === hash && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', '截图已变更');
  return bytes;
}
function coverShots(data) {
  return data.artifacts
    .filter((a) => a.kind === 'prototype')
    .flatMap((a) => {
      const entry = Object.keys(a.pages).find((id) => a.pages[id] === a.path);
      const priority = ([file]) =>
        file
          .split('/')
          .pop()
          .replace(/^shot-\d+-/, '') ===
        entry + '.png';
      return a.screenshots.toSorted((a, b) => Number(priority(b)) - Number(priority(a)));
    })
    .slice(0, 12);
}

// 列表只下发摘要。缩略图和状态复用一次核心读取，按需打开项目时再读取全文。
let listed = new Map();
const readers = new Set();
function summary(key) {
  const entry = listed.get(key);
  ensure(entry && installation(entry.path), '项目已移除或安装已失效，请刷新列表');
  if (!entry.read)
    entry.read = (async () => {
      while (readers.size >= 3) await Promise.race(readers);
      const job = runCore(['--root', entry.path, 'studio-project-summary']);
      const slot = job.catch(() => null);
      readers.add(slot);
      try {
        const data = await job;
        entry.dataRoot = data.dataRoot;
        entry.shots = data.cover_candidates || [];
        return {
          status: projectStatus(data.status_data),
          updated: Math.max(entry.updated, data.updated || 0),
        };
      } finally {
        readers.delete(slot);
      }
    })();
  return entry.read;
}
const pending = new Map();
export async function thumbnail(key) {
  const entry = listed.get(key);
  ensure(entry || active.has(key));
  if (pending.has(key)) return pending.get(key);
  const task = async () => {
    const item = active.has(key) && current(key);
    const root = item ? item.root : directory(entry.path);
    ensure(installation(root));
    if (item?.cover) return item.cover.bytes;
    if (!item && !entry.shots) await summary(key);
    const candidates = item ? item.candidates : entry.shots;
    for (const [name, hash] of candidates) {
      try {
        return readShot(root, name, hash, item?.dataRoot || entry?.dataRoot || 'pm');
      } catch {
        // 该张留图已过期或移除，尝试下一张有摘要的留图。
      }
    }
    return null;
  };
  const promise = task().finally(() => pending.delete(key));
  pending.set(key, promise);
  return promise;
}

let capturing = false;
async function captureCover({ key, dir, id }) {
  const item = current(key);
  ensure(!capturing, '请等待缩略图生成完成');
  capturing = true;
  try {
    const { url } = await acquireCanvas({ key, dir, owner: 'cover', root: item.root });
    const state = await (await fetch(url + 'state', { signal: AbortSignal.timeout(10000) })).json();
    ensure(
      state.boards.some((b) => b.id === id),
      '画板已变化，请刷新后重试',
    );
    // 工作台只加载自己的浏览器依赖，绝不从被打开的项目查找 Node 模块。
    const { bytes } = await render(
      import.meta.dirname,
      state.preview,
      state,
      { id, format: 'png' },
      null,
      640,
    );
    ensure(bytes.length <= 4 * 1024 * 1024, '缩略图超过 4 MiB');
    ensure(
      current(key) === item && designSnapshot(item.root, dir).fingerprint === state.fingerprint,
      '原稿已变化，请刷新后重试',
    );
    item.cover = { dir, id, bytes, fingerprint: state.fingerprint };
    return { dir, id };
  } finally {
    releaseCanvas(key, dir, 'cover');
    capturing = false;
  }
}
async function chooseDirectory() {
  ensure(process.platform === 'darwin', '请粘贴本地项目路径');
  try {
    return {
      path: (
        await run(
          'osascript',
          ['-e', 'POSIX path of (choose folder with prompt "选择 PM Studio 项目目录")'],
          { timeout: 90000 },
        )
      ).stdout.trimEnd(),
    };
  } catch (e) {
    if (e.stderr?.includes('(-128)')) return { path: null };
    throw Error('目录选择器不可用，可粘贴目录路径');
  }
}

async function projectList(initial) {
  const warnings = [],
    paths = new Map();
  const explicit = new Set((initial || []).map((p) => path.resolve(p)));
  let saved = [];
  try {
    saved = recent();
  } catch {
    warnings.push('最近项目记录不可用，仍可检索宿主会话。');
  }
  try {
    const { projects, unavailable } = await discover();
    for (const project of projects) {
      if (temporaryPath(project.path) && !explicit.has(project.path)) continue;
      paths.set(project.path, project);
    }
    if (unavailable.length) warnings.push(unavailable.join('、') + ' 的会话索引暂不可用。');
  } catch {
    warnings.push('会话检索暂不可用，请刷新或打开本地项目。');
  }
  for (const p of [...initial, ...saved]) {
    try {
      const root = directory(p);
      const name = installation(root);
      if (!name) throw Error();
      if (!paths.has(root)) paths.set(root, { path: root, name, hosts: [], updated: 0 });
    } catch {
      if (initial.includes(p)) warnings.push('指定目录不可用或未完整安装 PM Studio。');
    }
  }
  const result = [...paths.values()].map((p) => ({ ...p, key: identifier(p.path) }));
  listed = new Map(result.map((p) => [p.key, { ...p }]));
  return { mac: process.platform === 'darwin', warning: [...new Set(warnings)].join(''), paths: result };
}

const fields = {
  list: [],
  workbench: [],
  workbench_action: ['tool', 'input'],
  open: ['path'],
  forget: ['path'],
  refresh: ['key'],
  canvas: ['key', 'dir', 'embedded'],
  release: ['key', 'dir', 'owner'],
  cover: ['key', 'dir', 'id'],
  pick: [],
  summary: ['key'],
  doc_read: ['key', 'path', 'mode', 'anchors', 'anchor', 'line_range', 'platform', 'include_shared', 'module', 'priority', 'story_id', 'feature_id', 'feature_doc'],
  doc_create_scaffold: ['key', 'template'],
  doc_edit: ['key', 'path', 'action', 'anchor', 'new_anchor', 'title', 'level', 'content', 'own_only', 'position', 'relative_to', 'before', 'after', 'expected_digest', 'run_id', 'group_id', 'actor_id', 'owner', 'summary', 'rule', 'rule_id', 'source_refs', 'status', 'decision', 'actor', 'precondition', 'effect', 'failure', 'table_index', 'row', 'column', 'value', 'values', 'cells', 'row_values', 'locked', 'comment_id', 'text', 'comment_text', 'author', 'ops'],
  doc_compile_contract: ['key', 'path', 'write', 'rule_contract_path'],
  doc_bundle: ['key', 'path'],
  source_asset_upload: ['key', 'record_id', 'id', 'filename', 'name', 'data', 'data_base64'],
  source_asset_remove: ['key', 'record_id', 'id', 'asset', 'path'],
  'studio-doc-diff': ['key', 'path'],
  'studio-doc-diffs': ['key'],
  'studio-docs-meta': ['key'],
  'studio-doc-baseline-reset': ['key', 'path'],
  review_cart_read: ['key'],
  review_cart_add: ['key', 'item', 'kind', 'title', 'summary', 'detail', 'source', 'doc_path', 'anchor', 'text', 'comment', 'note', 'board', 'page', 'rule_id', 'ref', 'rationale', 'decision', 'choice', 'mode', 'action', 'tags', 'target', 'path', 'file', 'selector', 'label', 'research', 'created_at', 'options', 'meta', 'reason', 'status', 'artifact', 'artifact_id', 'rule', 'ruleId', 'severity', 'record_id', 'source_ref', 'directory', 'artifact_title', 'question', 'description'],
  review_cart_remove: ['key', 'id'],
  review_cart_clear: ['key', 'ids'],
  review_cart_pack: ['key', 'ids'],
  record_decide: ['key', 'id', 'decision', 'rationale'],
  artifact_signoff: ['key', 'artifact_id', 'scope', 'decision', 'comment', 'request_id'],
  retro_record: ['key', 'title', 'body'],
  gate_mode: ['key', 'gate_mode'],
};
export function setup(binary, paths, origin) {
  program = binary;
  studioOrigin = origin;
  configureCanvasHost({
    studioOrigin: origin,
    isPrototypeEnabled: async () => {
      try { return await pluginEnabledCache.get('pm-prototypes'); } catch { return false; }
    },
  });
  const explicit = [...new Set(paths.map((p) => path.resolve(p)))].slice(0, limit);
  explicitlyRequested = new Set(explicit);
  return explicit;
}
const studioCommands = {
  retro_record: ['studio-retro-record'],
  record_decide: ['studio-record-decide'],
  artifact_signoff: ['studio-artifact-signoff'],
  doc_bundle: ['studio-doc-bundle'],
  doc_create_scaffold: ['studio-doc-scaffold'],
  source_asset_upload: ['studio-source-asset-upload'],
  source_asset_remove: ['studio-source-asset-remove'],
  doc_edit: ['doc-edit-ui'],
  doc_read: ['studio-doc-read'],
  doc_compile_contract: ['call', 'doc_compile_contract'],
  'studio-doc-diff': ['studio-doc-diff'],
  'studio-doc-baseline-reset': ['studio-doc-baseline-reset'],
};

function studioCommand(method, { key, ...payload }) {
  const { root } = current(key);
  if (method === 'doc_create_scaffold') {
    ensure(
      payload.template === 'feature-list' || payload.template === 'business-flow',
      '请选择要创建的标准骨架',
    );
  }
  return runCoreInput(['--root', root, ...studioCommands[method], '--input', '-'], payload);
}

function cartRequest(method, input) {
  const item = current(input.key);
  if (method === 'review_cart_pack') return packReviewCart(item.root, item, input);
  if (method === 'review_cart_read') return reviewCartView(item.root, item);
  const state = loadReviewCart(item.root);
  if (method === 'review_cart_add') {
    const next = normalizeReviewCartItem(input);
    const index = state.items.findIndex((old) => old.id === next.id);
    if (index >= 0) state.items[index] = next;
    else state.items.push(next);
  } else if (method === 'review_cart_remove') {
    state.items = state.items.filter((old) => old.id !== input.id);
  } else {
    ensure(method === 'review_cart_clear', '请求无效');
    if (Array.isArray(input.ids)) {
      const ids = new Set(input.ids);
      state.items = state.items.filter((old) => !ids.has(old.id));
    } else state.items = [];
  }
  saveReviewCart(item.root, state);
  return reviewCartView(item.root, item);
}

async function canvasRequest(input) {
  const { root, dirs } = current(input.key);
  ensure(dirs.has(input.dir), '请选择当前项目的原型');
  if (input.embedded === undefined) {
    return acquireCanvas({ key: input.key, dir: input.dir, owner: 'window', root });
  }
  ensure(input.embedded === true);
  const owner = randomUUID();
  const acquired = await acquireCanvas({ key: input.key, dir: input.dir, owner, root });
  let preview = null;
  try {
    const state = await (await fetch(acquired.url + 'state', { signal: AbortSignal.timeout(10000) })).json();
    if (typeof state.preview === 'string' && /^http:\/\/127\.0\.0\.1:\d+(?:\/|$)/.test(state.preview))
      preview = state.preview.endsWith('/') ? state.preview : state.preview + '/';
  } catch {}
  return { ...acquired, owner, preview };
}

async function runWorkbenchAction(input) {
  ensure(
    typeof input.tool === 'string' && workbenchTools.has(input.tool),
    '请求无效',
  );
  ensure(
    input.input &&
      typeof input.input === 'object' &&
      !Array.isArray(input.input) &&
      JSON.stringify(input.input).length <= 256 * 1024,
    '请求无效',
  );
  const result = await workbenchAction(input.tool, input.input);
  pluginEnabledCache.invalidate();
  return result;
}

export async function request(method, input, initial) {
  ensure(
    Object.hasOwn(fields, method) &&
      input &&
      typeof input === 'object' &&
      !Array.isArray(input) &&
      Object.keys(input).every((k) => fields[method].includes(k)),
    '请求无效',
  );
  if (method === 'list') return projectList(initial);
  if (method === 'gate_mode') return setGateMode(input.key, input.gate_mode);
  if (method === 'workbench') {
    const result = await workbenchData(initial);
    pluginEnabledCache.update(result);
    return result;
  }
  if (method === 'studio-doc-diffs') return docDiffs(current(input.key).root);
  if (method === 'studio-docs-meta')
    return runCore(['--root', current(input.key).root, 'studio-docs-meta']);
  if (Object.hasOwn(studioCommands, method)) return studioCommand(method, input);
  if (method.startsWith('review_cart_')) return cartRequest(method, input);
  if (method === 'workbench_action') return runWorkbenchAction(input);
  if (method === 'summary') return summary(input.key);
  if (method === 'pick') return chooseDirectory();
  if (method === 'forget') {
    const saved = recent().filter((p) => p !== input.path);
    remember(saved);
    const i = initial.indexOf(input.path);
    if (i >= 0) initial.splice(i, 1);
    const item = active.get(identifier(input.path));
    if (item) item.cover = null;
    return { ok: true };
  }
  if (method === 'release') {
    ensure(typeof input.owner === 'string' && /^[a-f0-9-]{36}$/.test(input.owner));
    releaseCanvas(input.key, input.dir, input.owner);
    return { ok: true };
  }
  if (method === 'canvas') return canvasRequest(input);
  if (method === 'cover') return captureCover(input);
  if (method === 'refresh') return load(current(input.key).root);
  const root = directory(input.path);
  const result = await load(root);
  if (listed.get(result.key)?.hosts.length) return result;
  try {
    remember([root, ...recent().filter((p) => p !== root)]);
  } catch {
    result.warnings.push('最近项目列表未保存。');
  }
  return result;
}

/** 项目级双速开关：只经 studio-set-gate-mode 的 M1 事务写入，再刷新项目快照。 */
export async function setGateMode(key, gateMode) {
  ensure(gateMode === 'fast' || gateMode === 'strict', '请求无效');
  const item = current(key);
  await runCoreInput(['--root', item.root, 'studio-set-gate-mode', '--input', '-'], {
    gate_mode: gateMode,
  });
  return load(item.root);
}
