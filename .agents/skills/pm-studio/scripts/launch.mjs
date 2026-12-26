#!/usr/bin/env node
// v5.2 DSH-08：最小启动器。argv 数组直接 spawn、不经 shell；只接受显式选中的可信配置。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function fail(code, hint) { console.log(JSON.stringify({ ok: false, code, hint })); process.exit(1); }
const arg = (name) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : '';
const root = arg('--root');
const name = arg('--name');
const prompt = arg('--prompt') || '';
if (!root || !name) fail('INVALID_INPUT', '需要 --root 与 --name（明确选择的可信 launcher）');
const file = path.join(root, '.pm-studio/launchers.json');
let config;
try { config = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { fail('LAUNCHER_NOT_CONFIGURED', '未配置 .pm-studio/launchers.json；可手工接续'); }
if (config?.schema_version !== 1 || !config.launchers?.[name]) fail('LAUNCHER_NOT_CONFIGURED', '未配置该名称的 launcher；可手工接续');
const item = config.launchers[name];
if (!Array.isArray(item.argv) || !item.argv.length || !['author', 'reviewer'].includes(item.role)) fail('LAUNCHER_INVALID', 'argv[] 与 role(author/reviewer) 必填');
if (!Number.isFinite(item.limits?.max_minutes) || item.limits.max_minutes <= 0) fail('LAUNCHER_INVALID', 'limits.max_minutes 必填');
const args = item.argv.map((value) => String(value).split('{root}').join(root).split('{prompt}').join(prompt));
const id = 'launch-' + Date.now();
const result = spawnSync(args[0], args.slice(1), { cwd: root, shell: false, timeout: Math.min(item.limits.max_minutes * 60000, 30 * 60000), encoding: 'utf8', maxBuffer: 1024 * 1024 });
const status = result.error?.code === 'ETIMEDOUT' ? 'timeout' : (result.status === 0 ? 'succeeded' : 'failed');
const record = { kind: 'launch', schema_version: 1, launch_id: id, name, role: item.role, declared_model: item.declared_model || 'unknown', started_at: new Date(Date.now() - (result.signal ? 0 : 1)).toISOString(), ended_at: new Date().toISOString(), exit_code: result.status, status };
const out = path.join(root, '.pm-studio/runs', id + '.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(record, null, 2));
console.log(JSON.stringify({ ok: status === 'succeeded', launch_id: id, status, exit_code: result.status }));
process.exit(status === 'succeeded' ? 0 : 1);
