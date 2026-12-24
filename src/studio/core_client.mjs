// 常驻 studio-worker JSON-RPC 2.0 IPC 客户端（纯 Node，严禁下发至浏览器）。
// 支持：单进程复用、并发请求隔离、单请求超时、崩溃有限退避重启与 stop() 优雅退出。
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 10000;

export const WORKER_METHODS = new Set([
  'studio-data',
  'studio-project-summary',
  'studio-doc-diffs',
  'studio-docs-meta',
  'studio-review-cart',
  'workbench-data',
  'workbench-action',
  'studio-doc-read',
  'studio-doc-scaffold',
  'studio-set-gate-mode',
  'doc-edit-ui',
  'studio-doc-diff',
  'studio-doc-bundle',
  'studio-doc-baseline-reset',
  'studio-record-decide',
  'studio-source-asset-upload',
  'studio-source-asset-remove',
  'studio-artifact-signoff',
  'studio-retro-record',
  'ping',
]);

export function parseCoreArgs(args, input) {
  let root = '';
  let inlineInput;
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--root' && i + 1 < args.length) {
      root = args[++i];
      continue;
    }
    if (args[i] === '--input' && i + 1 < args.length) {
      const raw = args[++i];
      if (raw !== '-' && input === undefined) {
        try {
          inlineInput = JSON.parse(raw);
        } catch {
          return null;
        }
      }
      continue;
    }
    rest.push(args[i]);
  }
  const method = rest[0] || '';
  if (!WORKER_METHODS.has(method)) return null;
  const resolvedInput = input !== undefined ? input : inlineInput ?? {};
  if (method === 'workbench-action') {
    const tool = rest[1] || '';
    return { method, params: { root, tool, input: resolvedInput } };
  }
  return { method, params: { root, input: resolvedInput } };
}

export function createCoreClient(getProgram, getEnv = () => process.env) {
  let child = null;
  let childProgram = '';
  let buffer = '';
  let seq = 0;
  let stopping = false;
  let restarts = [];
  let spawns = 0;
  let calls = 0;
  const pending = new Map();

  const rejectAll = (reason) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(reason);
    }
    pending.clear();
  };

  const ensureChild = () => {
    if (stopping) throw Error('工作台正在关闭');
    const program = getProgram();
    if (!program) throw Error('工作台核心程序未初始化');
    if (!fs.existsSync(program)) {
      if (child) {
        try { child.kill('SIGTERM'); } catch {}
        child = null;
      }
      const err = Error('ENOENT');
      err.code = 'ENOENT';
      throw err;
    }
    if (child && childProgram === program && child.exitCode === null && !child.killed) {
      return child;
    }
    if (stopping) throw Error('工作台正在关闭');
    const now = Date.now();
    restarts = restarts.filter((t) => now - t < RESTART_WINDOW_MS);
    if (restarts.length >= MAX_RESTARTS) {
      throw Error('工作台核心进程连续异常退出，请重新启动 PM Studio');
    }
    if (spawns > 0) restarts.push(now);
    buffer = '';
    childProgram = program;
    const proc = spawn(program, ['studio-worker'], {
      env: getEnv(),
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    spawns++;
    child = proc;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      if (child !== proc) return;
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (!line.trim()) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        const entry = pending.get(msg.id);
        if (!entry) continue;
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          const data = msg.error.data || {};
          const err = Error(data.message || msg.error.message || '工作台操作失败');
          err.code = data.code || 'WORKER_ERROR';
          err.stderr = JSON.stringify({ code: err.code, message: err.message });
          entry.reject(err);
        } else {
          entry.resolve(msg.result);
        }
      }
    });
    proc.stdin.on('error', () => {});
    const onDown = () => {
      if (child !== proc) return;
      child = null;
      rejectAll(Error('工作台核心进程已退出，请重试'));
    };
    proc.once('exit', onDown);
    proc.once('error', onDown);
    return proc;
  };

  function call(method, params = {}, timeout = 30000) {
    calls++;
    return new Promise((resolve, reject) => {
      let proc;
      try {
        proc = ensureChild();
      } catch (err) {
        return reject(err);
      }
      const id = ++seq;
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        const err = Error('工作台核心程序响应超时或被中断，请刷新后重试');
        err.killed = true;
        reject(err);
      }, timeout);
      pending.set(id, { resolve, reject, timer });
      try {
        proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      } catch (err) {
        pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  function stop() {
    stopping = true;
    const proc = child;
    child = null;
    if (proc) {
      try { proc.stdout?.removeAllListeners('data'); } catch {}
      try { proc.stdout?.destroy(); } catch {}
      try { proc.stdin?.end(); } catch {}
      try { proc.stdin?.destroy(); } catch {}
      try { proc.removeAllListeners('exit'); } catch {}
      try { proc.removeAllListeners('error'); } catch {}
      try { proc.kill('SIGTERM'); } catch {}
      const forceKill = setTimeout(() => {
        if (proc.exitCode === null && proc.signalCode === null) {
          try { proc.kill('SIGKILL'); } catch {}
        }
      }, 300);
      forceKill.unref?.();
      try { proc.unref(); } catch {}
    }
    rejectAll(Error('工作台已关闭'));
  }

  function resetForTest() {
    stopping = false;
  }

  return {
    call,
    stop,
    resetForTest,
    stats: () => ({ spawns, calls, pending: pending.size, alive: Boolean(child && child.exitCode === null) }),
    // 仅测试用：强制杀掉底层 worker 模拟崩溃。
    _killForTest: () => {
      if (child) {
        child.kill('SIGKILL');
      }
    },
  };
}
