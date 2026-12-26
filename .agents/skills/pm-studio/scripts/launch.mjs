#!/usr/bin/env node
// v5.2 DSH-08：最小启动器。argv 数组直接 spawn、不经 shell、只接受显式选择且 trusted 的 launcher。
// 启动记录在 .pm-studio/launches/<launch_id>.json，不进入任务集合与业务修订。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function report(payload, code = 0) {
  console.log(JSON.stringify(payload));
  process.exit(code);
}
function fail(code, hint) {
  report({ ok: false, code, hint }, 1);
}
const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : '');
const root = arg('--root');
const name = arg('--name');
const prompt = arg('--prompt') || '';
if (!root || !name) fail('INVALID_INPUT', '需要 --root 与 --name（明确选择的可信 launcher）');

const file = path.join(root, '.pm-studio/launchers.json');
let config;
try {
  config = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch {
  fail('LAUNCHER_NOT_CONFIGURED', '未配置 .pm-studio/launchers.json；可手工接续');
}
if (config?.schema_version !== 1 || !config.launchers?.[name]) fail('LAUNCHER_NOT_CONFIGURED', '未配置该名称的 launcher；可手工接续');
const item = config.launchers[name];
if (item.trusted !== true) fail('LAUNCHER_UNTRUSTED', 'launchers.json 该名称未显式标记 trusted:true；默认只给复制继续指令');
if (!Array.isArray(item.argv) || !item.argv.length || !item.argv.every((v) => typeof v === 'string')) fail('LAUNCHER_INVALID', 'argv[] 必填字符串数组');
if (!['author', 'reviewer'].includes(item.role)) fail('LAUNCHER_INVALID', 'role 必填 author 或 reviewer');
if (!Number.isFinite(item.limits?.max_minutes) || item.limits.max_minutes <= 0) fail('LAUNCHER_INVALID', 'limits.max_minutes 必填');
for (const token of item.argv.join(' ').match(/\{[A-Za-z_][A-Za-z0-9_]*\}/g) || []) {
  if (token !== '{root}' && token !== '{prompt}') fail('LAUNCHER_INVALID', '模板只允许 {root} 与 {prompt} 占位符');
}
const args = item.argv.map((value) => String(value).split('{root}').join(root).split('{prompt}').join(prompt));
const launches = path.join(root, '.pm-studio/launches');
fs.mkdirSync(launches, { recursive: true });
const startedMs = Date.now();
const launchId = `launch-${startedMs}-${Math.floor(Math.random() * 1e6).toString(36)}`;
const recordPath = path.join(launches, `${launchId}.json`);
const lockPath = path.join(launches, 'author.lock');
let locked = false;

function acquireAuthorLock() {
  const body = JSON.stringify({ pid: process.pid, launch_id: launchId, started_at: startedMs });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      fs.writeFileSync(fd, body);
      fs.closeSync(fd);
      return true;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      let holder = null;
      try {
        holder = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      } catch {
        holder = null;
      }
      let alive = false;
      if (holder && Number.isInteger(holder.pid)) {
        try {
          process.kill(holder.pid, 0);
          alive = true;
        } catch {
          alive = false;
        }
      }
      if (alive) return false;
      try {
        fs.rmSync(lockPath, { force: true });
      } catch {
        /* retry */
      }
    }
  }
  return false;
}
if (item.role === 'author') {
  if (!acquireAuthorLock()) fail('LAUNCHER_BUSY', '该项目已有 author 运行中的启动器（互斥）；已有运行显示状态，不重复启动');
  locked = true;
}

const record = {
  kind: 'launch',
  schema_version: 1,
  launch_id: launchId,
  name,
  role: item.role,
  declared_model: item.declared_model || 'unknown',
  started_at: new Date(startedMs).toISOString(),
  ended_at: null,
  exit_code: null,
  status: 'running',
  limits: { max_minutes: item.limits.max_minutes },
  prompt_chars: prompt.length,
};
fs.writeFileSync(recordPath, JSON.stringify(record, null, 2));

const maxMs = Math.min(item.limits.max_minutes * 60000, 30 * 60000);
const result = spawnSync(args[0], args.slice(1), { cwd: root, shell: false, timeout: maxMs, encoding: 'utf8', maxBuffer: 1024 * 1024 });
const timedOut = result.error?.code === 'ETIMEDOUT';
const status = timedOut ? 'timeout' : result.status === 0 ? 'succeeded' : 'failed';
Object.assign(record, { ended_at: new Date().toISOString(), exit_code: result.status, status });
fs.writeFileSync(recordPath, JSON.stringify(record, null, 2));
if (locked) {
  try {
    fs.rmSync(lockPath, { force: true });
  } catch {
    /* best effort */
  }
}
console.log(JSON.stringify({ ok: status === 'succeeded', launch_id: launchId, status, exit_code: result.status }));
process.exit(status === 'succeeded' ? 0 : 1);
