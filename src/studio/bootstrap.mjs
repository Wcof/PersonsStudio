// 编译时收集资源，在本次进程独占的目录内运行。无需向任何被打开的项目安装程序。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const executable = process.argv[1];
const args = process.argv.slice(2);
const noOpen = args.includes("--no-open");
const requested = args.filter((item) => item !== "--no-open" && !item.startsWith("--"));
const stateRoot = process.env.PM_STUDIO_HOME || path.join(os.homedir(), ".pm-studio");
const workbench = path.join(stateRoot, "workbench");
const instanceFile = path.join(workbench, "studio-instance.json");
const instanceLock = path.join(workbench, "studio-instance.lock");

function fileDigest(file) {
  const hash = createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    let count;
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0)
      hash.update(buffer.subarray(0, count));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function openBrowser(url) {
  const child = spawn(
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "explorer.exe"
        : "xdg-open",
    [url],
    { stdio: "ignore" },
  );
  child.on("error", () => console.error("请在浏览器打开 " + url));
  child.unref();
}

/**
 * 跨进程的 studio-instance.lock 是带 PID 的非阻塞锁：持有者已退出立即回收，
 * 内容损坏的文件 30 秒后回退回收，等待上限 2 秒。只有确认属于本进程才删除。
 */
async function withInstanceLock(run) {
  fs.mkdirSync(workbench, { recursive: true, mode: 0o700 });
  const deadline = Date.now() + 2000;
  let descriptor = null;
  while (descriptor === null) {
    try {
      descriptor = fs.openSync(instanceLock, "wx", 0o600);
      fs.writeFileSync(descriptor, String(process.pid));
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let owner = NaN;
      let age = 0;
      try {
        const content = fs.readFileSync(instanceLock, "utf8").trim();
        if (/^\d+$/.test(content)) owner = Number(content);
        age = Date.now() - fs.statSync(instanceLock).mtimeMs;
      } catch {
        /* 文件也可能刚被释放 */
      }
      const stale = Number.isInteger(owner) && owner > 0 ? !alive(owner) : age > 30000;
      if (stale) {
        try {
          fs.unlinkSync(instanceLock);
        } catch {
          /* 另一个等待者已经回收 */
        }
        continue;
      }
      if (Date.now() > deadline) throw Error("另一个 PM Studio 正在启动，请稍后重试");
      await sleep(20);
    }
  }
  try {
    return await run();
  } finally {
    try {
      if (fs.readFileSync(instanceLock, "utf8").trim() === String(process.pid))
        fs.unlinkSync(instanceLock);
    } catch {
      /* 锁已被回收 */
    }
    try {
      fs.closeSync(descriptor);
    } catch {
      /* 已关闭 */
    }
  }
}

function readInstance() {
  try {
    const value = JSON.parse(fs.readFileSync(instanceFile, "utf8"));
    if (
      value?.schema_version !== 1 ||
      !Number.isInteger(value.pid) ||
      value.pid <= 0 ||
      !Number.isInteger(value.port) ||
      value.port <= 0 ||
      value.port > 65535 ||
      typeof value.origin !== "string" ||
      !/^http:\/\/127\.0\.0\.1:\d+$/.test(value.origin) ||
      typeof value.version !== "string" ||
      !/^[a-f0-9]{64}$/.test(value.binary_sha256) ||
      !/^[a-f0-9]{32}$/.test(value.instance_token) ||
      !Number.isFinite(value.started_at)
    )
      return null;
    return value;
  } catch {
    return null;
  }
}

async function probe(record) {
  try {
    const response = await fetch(record.origin + "/api/health", {
      signal: AbortSignal.timeout(800),
    });
    if (!response.ok) return null;
    const health = await response.json();
    if (
      health?.ok !== true ||
      health.pid !== record.pid ||
      health.version !== record.version ||
      health.binary_sha256 !== record.binary_sha256 ||
      health.origin !== record.origin ||
      !alive(record.pid)
    )
      return null;
    return health;
  } catch {
    return null;
  }
}

const version = execFileSync(executable, ["--version"], { encoding: "utf8" })
  .trim()
  .replace(/^pm-studio\s+/, "");
const binarySha256 = fileDigest(executable);

let reused = null;
if (process.env.PM_STUDIO_SINGLETON !== "0") {
  await withInstanceLock(async () => {
    const record = readInstance();
    if (!record) return;
    const health = await probe(record);
    if (!health) {
      try {
        fs.unlinkSync(instanceFile);
      } catch {
        /* 已回收 */
      }
      return;
    }
    if (health.version === version && health.binary_sha256 === binarySha256) {
      reused = record;
      return;
    }
    // 异版本或旧构建：在原端口原地接管，保证已打开的浏览器标签刷新即用。
    try {
      process.kill(record.pid, "SIGTERM");
    } catch {
      /* 已退出 */
    }
    const deadline = Date.now() + 3000;
    while (alive(record.pid) && Date.now() < deadline) await sleep(50);
    if (alive(record.pid)) {
      try {
        process.kill(record.pid, "SIGKILL");
      } catch {
        /* 已退出 */
      }
    }
    try {
      fs.unlinkSync(instanceFile);
    } catch {
      /* 已回收 */
    }
    if (!process.env.PM_STUDIO_PORT) process.env.PM_STUDIO_PORT = String(record.port);
  });
}

if (reused) {
  if (requested.length) {
    const roots = [...new Set(requested.map((item) => path.resolve(item)))];
    try {
      const response = await fetch(reused.origin + "/api/register_roots", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-PM-Studio-Instance-Token": reused.instance_token,
        },
        body: JSON.stringify({ roots }),
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) console.error("新项目未能登记到运行中的 PM Studio：" + response.status);
    } catch (error) {
      console.error("新项目未能登记到运行中的 PM Studio：" + error.message);
    }
  }
  fs.writeSync(
    1,
    JSON.stringify({ studio: reused.origin + "/", reused: true, pid: reused.pid }) + "\n",
  );
  if (!noOpen) {
    let url = reused.origin + "/";
    if (requested.length === 1) {
      try {
        const root = fs.realpathSync(path.resolve(requested[0]));
        url += "#open=" + createHash("sha256").update(root).digest("hex").slice(0, 24);
      } catch {
        /* 非法的项目路径由使用中的工作台判断 */
      }
    }
    openBrowser(url);
  }
  process.exit(0);
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), "pm-studio-"));
process.once("exit", () => fs.rmSync(home, { recursive: true, force: true }));
// 网页和核心共用本次启动的版本，避免构建目录被清理或程序升级后读写失效。
const binary = path.join(
  home,
  process.platform === "win32" ? "pm-studio.exe" : "pm-studio",
);
fs.copyFileSync(
  process.argv[1],
  binary,
  fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE,
);
const files = JSON.parse(
  execFileSync(binary, ["studio-assets"], { maxBuffer: 8 * 1024 * 1024 }),
);
fs.mkdirSync(path.join(home, "canvas"));
for (const [name, source] of Object.entries(files)) {
  if (!/^(canvas\/)?[a-z][a-z0-9_-]*\.(json|mjs|html|css|js)$/.test(name))
    throw Error("应用资源名无效");
  fs.writeFileSync(path.join(home, name), source, { flag: "wx" });
}
const { start } = await import(pathToFileURL(path.join(home, "server.mjs")));
await start(binary, process.argv.slice(2), {
  version,
  binarySha256,
  instanceToken: randomBytes(16).toString("hex"),
});
