// v5.1 WP0-B：B 面双目录立项的纯 Node 薄编排（不进浏览器 assets）。
// 全部复用 A 面公共入口：project_open / project_adopt_scan / 随包 setup.mjs；0 新增 studio-* 命令。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

const DEFAULT_HOSTS = 'codex,claude-code,deepseek-harness';
const SETUP_TIMEOUT = 60000;
const CLI_TIMEOUT = 60000;

function ensure(condition, message) {
  if (!condition) throw Error(message);
}

function isRoot(value) {
  return path.dirname(value) === value;
}

function isHome(value) {
  try {
    return Boolean(process.env.HOME) && fs.realpathSync(process.env.HOME) === value;
  } catch {
    return false;
  }
}

/** 外部源目录必须是已存在的绝对目录，拒绝磁盘根与用户主目录根。 */
export function validateSourceRoot(value) {
  ensure(
    typeof value === 'string' && value.trim() && path.isAbsolute(value.trim()) && !value.includes('\0'),
    '请填写源目录的绝对路径',
  );
  let real;
  try {
    real = fs.realpathSync(value.trim());
  } catch {
    throw Error('源目录不存在或不可读');
  }
  ensure(fs.statSync(real).isDirectory(), '源目录必须是文件夹');
  ensure(!isRoot(real), '不能把磁盘根目录作为源目录');
  ensure(!isHome(real), '不能把用户主目录作为源目录');
  return real;
}

function cliInput(root, tool, input, timeout) {
  return [
    ['--root', root, 'call', tool, '--input', '-'],
    input,
    timeout,
  ];
}

/** 预览：只读调用 project_adopt_scan(action:"scan")，绝不写入源目录。 */
export async function onboardPreview(input, deps) {
  const source = validateSourceRoot(input?.source_root);
  const [args, payload, timeout] = cliInput(
    source,
    'project_adopt_scan',
    { action: 'scan', source_root: source },
    CLI_TIMEOUT,
  );
  const scan = await deps.runCoreInput(args, payload, timeout);
  const summary = scan.summary || {};
  return {
    detected_kind: scan.detected_kind || 'unknown',
    summary,
    page_count: summary.page_count ?? (scan.pages || []).length,
    token_count: summary.token_count ?? (scan.design_tokens || []).length,
    backend_clue_count: summary.backend_clue_count ?? (scan.backend_clues || []).length,
    external_dep_count: summary.external_dep_count ?? (scan.external_dep_warnings || []).length,
    spa_risk: Boolean(summary.spa_risk),
    codegraph_available: Boolean(scan.codegraph_available),
    suggested_name: path.basename(source) || '我的项目',
  };
}

function realDir(dir) {
  try {
    const resolved = fs.realpathSync(dir);
    return fs.statSync(resolved).isDirectory() ? resolved : null;
  } catch {
    return null;
  }
}

function insideRoot(file, root) {
  return file === root || file.startsWith(root + path.sep);
}

/**
 * 仅收集显式配置或官方分发/同级仓库的可信安装脚本候选。
 * 绝不把最近项目、目标项目或待纳管来源目录纳入自动执行列表。
 */
export function trustedSetupCandidates(deps = {}) {
  const candidates = [];
  const push = (root, relPath) => {
    const base = realDir(root);
    if (!base) return;
    candidates.push({ root: base, file: path.join(base, relPath) });
  };
  const pushSkillRoot = (root) => push(root, path.join('scripts', 'setup.mjs'));
  const pushRepoRoot = (root) => push(root, path.join('.agents', 'skills', 'pm-studio', 'scripts', 'setup.mjs'));
  const pushFromBinary = (binary) => {
    if (!binary) return;
    let resolved = binary;
    try {
      resolved = fs.realpathSync(binary);
    } catch {
      /* 保留原始路径 */
    }
    const dir = path.dirname(resolved);
    for (const depth of ['../../..', '../../../..']) {
      pushRepoRoot(path.resolve(resolved, depth));
    }
    // 兼容分发包布局：<prefix>/bin/pm-studio + <prefix>/share/pm-agent/.agents/skills/pm-studio
    pushRepoRoot(path.resolve(dir, '..', 'share', 'pm-agent'));
    pushSkillRoot(path.resolve(dir, '..', 'share', 'pm-studio', 'skill'));
  };

  // A 类：用户或宿主显式指定的可信安装来源
  pushSkillRoot(process.env.PM_STUDIO_SKILL_DIR);
  pushRepoRoot(process.env.PM_AGENT_DIR);

  // B 类：官方核心程序相对分发结构与同级 PM Agent 仓库
  pushFromBinary(process.env.PM_AGENT_BIN);
  pushFromBinary(process.env.PM_STUDIO_BIN);
  pushFromBinary(deps.originalProgram);
  pushFromBinary(process.argv[1]);
  pushFromBinary(deps.program);
  const launcherDir = process.argv[1] ? path.dirname(path.resolve(process.argv[1])) : '';
  if (launcherDir) {
    pushRepoRoot(path.resolve(launcherDir, '..', '..', 'Agent', 'PM'));
  }

  const seen = new Set();
  return candidates.filter((entry) => {
    const key = `${entry.root}\0${entry.file}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** setup.mjs 可信定位：校验真实路径未通过符号链接逃逸出对应可信根目录。 */
export function locateSetup(_target, _source, deps = {}) {
  for (const { root, file } of trustedSetupCandidates(deps)) {
    try {
      if (!fs.statSync(file).isFile()) continue;
      const realFile = fs.realpathSync(file);
      if (!insideRoot(realFile, root)) continue;
      return realFile;
    } catch {
      /* 继续下一个可信候选 */
    }
  }
  throw Error(
    '未找到可信的 PM Studio 安装脚本（setup.mjs）：请设置 PM_STUDIO_SKILL_DIR 或 PM_AGENT_DIR（已拒绝自动执行来源项目或最近项目中的脚本）',
  );
}

function runSetup(setupFile, target, hosts, program) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [setupFile, '--root', target, '--hosts', hosts, '--binary', program],
      { env: { ...process.env, PM_STUDIO_HOST: 'cli' }, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const out = [];
    const err = [];
    let settled = false;
    const finish = (failure) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (failure) reject(failure);
      else resolve();
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(Error('安装步骤超过 60 秒上限，请检查本机 Node 与项目目录权限后重试'));
    }, SETUP_TIMEOUT);
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', (error) => finish(Error(`无法启动安装脚本：${error.message}`)));
    child.on('close', (code) => {
      if (settled) return;
      if (code === 0) return finish(null);
      const detail = Buffer.concat(err).toString('utf8').trim().split('\n').slice(-3).join(' ');
      finish(Error(`项目安装未完成${detail ? '：' + detail : ''}`));
    });
  });
}

/** 立项：初始化（如需要）→ setup.mjs → bind/ingest_html → 记住最近项目 → 返回 load 快照。 */
export async function onboardCreate(input, deps) {
  const mode = input?.mode === 'adopt' ? 'adopt' : input?.mode === 'new' ? 'new' : null;
  ensure(mode, '请选择「纳管已有项目」或「从 0 开始新建」');
  const rawTarget = typeof input?.target_root === 'string' ? input.target_root.trim() : '';
  ensure(rawTarget && path.isAbsolute(rawTarget) && !rawTarget.includes('\0'), '请填写目标目录的绝对路径');
  fs.mkdirSync(rawTarget, { recursive: true });
  const target = fs.realpathSync(rawTarget);
  ensure(fs.statSync(target).isDirectory(), '目标目录必须是文件夹');
  ensure(!isRoot(target), '不能把磁盘根目录作为目标目录');
  let source = null;
  if (mode === 'adopt') source = validateSourceRoot(input.source_root);
  const name =
    String(input?.name ?? '').trim().slice(0, 120) || path.basename(source || target) || '我的项目';
  ensure(name, '请填写项目名称');
  const hosts =
    typeof input?.hosts === 'string' && input.hosts.trim() ? input.hosts.trim() : DEFAULT_HOSTS;
  ensure(/^[a-z0-9,-]+$/.test(hosts), '宿主配置无效');
  ensure(deps.program && fs.existsSync(deps.program), '找不到正在运行的 PM Studio 程序');

  // 预检安装脚本，避免 setup.mjs 缺失时先写入半初始化的 .pm-studio/project.json。
  const setupFile = locateSetup(target, source, deps);

  const projectFile = path.join(target, '.pm-studio', 'project.json');
  if (!fs.existsSync(projectFile)) {
    const [args, payload, timeout] = cliInput(
      target,
      'project_open',
      {
        initialize: {
          schema_version: 1,
          id: `project-${createHash('sha256').update(target).digest('hex').slice(0, 12)}`,
          name,
          mode: 'project',
          data_root: 'pm',
          personal_roots: [],
        },
      },
      CLI_TIMEOUT,
    );
    await deps.runCoreInput(args, payload, timeout);
  }

  await runSetup(setupFile, target, hosts, deps.program);

  let detectedKind = null;
  let ingested = false;
  let canvasDir = null;
  if (mode === 'adopt') {
    const [args, payload, timeout] = cliInput(
      target,
      'project_adopt_scan',
      { action: 'bind', source_root: source },
      CLI_TIMEOUT,
    );
    const bind = await deps.runCoreInput(args, payload, timeout);
    detectedKind = bind.detected_kind || null;
    if (input.ingest_html === true && detectedKind === 'html_prototype') {
      const [ingestArgs, ingestPayload, ingestTimeout] = cliInput(
        target,
        'project_adopt_scan',
        { action: 'ingest_html' },
        CLI_TIMEOUT,
      );
      const result = await deps.runCoreInput(ingestArgs, ingestPayload, ingestTimeout);
      ingested = Boolean(result?.ok);
      canvasDir = result?.canvas_dir || null;
    }
  }

  deps.remember([target, ...deps.recent().filter((item) => item !== target)]);
  const loaded = await deps.load(target);
  return {
    ...loaded,
    onboarding: {
      mode,
      detected_kind: detectedKind,
      ingested,
      canvas_dir: canvasDir,
    },
  };
}
