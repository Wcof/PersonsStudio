// Node 侧：内置 pm-prototypes 画布进程宿主。严禁被浏览器资产导入或下发。
import { spawn } from 'node:child_process';
import path from 'node:path';

let canvasConfig = null;
const canvasProcesses = new Map();

export function configureCanvasHost(config) {
  canvasConfig = config;
}

export function releaseCanvas(key, dir, owner) {
  const name = key + ':' + dir;
  const child = canvasProcesses.get(name);
  if (child?.owners.delete(owner) && !child.owners.size) {
    canvasProcesses.delete(name);
    child.kill();
  }
}

export function stopCanvasHost() {
  for (const child of canvasProcesses.values()) child.kill();
  canvasProcesses.clear();
}

export function canvasHostCount() {
  return canvasProcesses.size;
}

/**
 * 启动或复用同一目录的嵌入画布进程。调用前 projects.mjs 已确认项目与目录有效；
 * 这里在 spawn 之前核对 pm-prototypes 插件当前启用状态（禁用则 PLUGIN_DISABLED）。
 */
export async function acquireCanvas({ key, dir, owner = 'window', root }) {
  if (!canvasConfig) throw Error('画布插件宿主未初始化');
  if (!(await canvasConfig.isPrototypeEnabled())) {
    throw Error('PLUGIN_DISABLED：插件 pm-prototypes 已禁用，请在插件管理中启用后重试');
  }
  const id = key + ':' + dir;
  const open = canvasProcesses.get(id);
  if (open) {
    open.owners.add(owner);
    return open.ready;
  }
  if (canvasProcesses.size >= 8) throw Error('同时打开的画布过多，请关闭其他画布后重试');
  const child = spawn(
    process.execPath,
    [
      path.join(import.meta.dirname, '../canvas/server.mjs'),
      '--root',
      root,
      '--studio-origin',
      canvasConfig.studioOrigin,
      '--no-open',
      '--',
      dir,
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  child.owners = new Set([owner]);
  canvasProcesses.set(id, child);
  child.ready = new Promise((resolve, reject) => {
    const timer = setTimeout(fail, 12000);
    function fail() {
      clearTimeout(timer);
      child.kill();
      reject(Error('画布启动失败，请检查原型文件后重试'));
    }
    child.once('error', fail);
    child.once('exit', () => {
      if (canvasProcesses.get(id) === child) canvasProcesses.delete(id);
      clearTimeout(timer);
      reject(Error('画布已关闭，请重新打开'));
    });
    let line = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      line += chunk;
      if (line.length > 4096) return fail();
      if (!line.includes('\n')) return;
      try {
        const result = JSON.parse(line);
        if (!/^http:\/\/127\.0\.0\.1:\d+\/$/.test(result.canvas)) throw Error('bad url');
        clearTimeout(timer);
        resolve({ url: result.canvas });
      } catch {
        fail();
      }
    });
  });
  return child.ready;
}
