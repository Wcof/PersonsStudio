#!/usr/bin/env node
// Persons Studio (B-side) 独立启动入口：
// 1. 解析并快照拷贝 PM Agent 核心二进制（避免运行期升级或构建目录清理影响正在运行的工作台）；
// 2. 沿用 studio-instance.lock / studio-instance.json 实现单实例复用、项目登记与异版本原端口接管；
// 3. 通过 src/studio/server.mjs 启动工作台 HTTP 服务。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { start } from "../src/studio/server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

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
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, count));
    }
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

function resolveBinary() {
  const exeName = process.platform === "win32" ? "pm-studio.exe" : "pm-studio";
  const candidates = [
    process.env.PM_AGENT_BIN,
    process.env.PM_STUDIO_BIN,
    path.resolve(repoRoot, "..", "Agent", "PM", "target", "release", exeName),
    path.resolve(repoRoot, "..", "Agent", "PM", "target", "debug", exeName),
    path.join(stateRoot, "runtime", "bin", exeName),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }

  try {
    const found = execFileSync(
      process.platform === "win32" ? "where" : "which",
      ["pm-studio"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    )
      .trim()
      .split(/\r?\n/)[0];
    if (found && fs.existsSync(found)) return found;
  } catch {
    /* not on PATH */
  }

  console.error(
    "找不到 PM Agent 核心程序 pm-studio。\n" +
      "请先构建 PM Agent（https://github.com/Wcof/pm-agent），或通过 PM_AGENT_BIN=/path/to/pm-studio 指定。",
  );
  process.exit(1);
}

async function withInstanceLock(run) {
  fs.mkdirSync(workbench, { recursive: true, mode: 0o700 });
  const deadline = Date.now() + 20000;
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
        /* 文件可能刚被释放 */
      }
      const stale = Number.isInteger(owner) && owner > 0 ? !alive(owner) : age > 30000;
      if (stale) {
        try {
          fs.unlinkSync(instanceLock);
        } catch {
          /* 另一个等待者已回收 */
        }
        continue;
      }
      if (Date.now() > deadline) throw Error("另一个 Persons Studio 正在启动，请稍后重试");
      await sleep(20);
    }
  }
  try {
    return await run();
  } finally {
    try {
      if (fs.readFileSync(instanceLock, "utf8").trim() === String(process.pid)) {
        fs.unlinkSync(instanceLock);
      }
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
    ) {
      return null;
    }
    return value;
  } catch {
    return null;
  }
}

async function probeInstance(record) {
  if (!alive(record.pid)) return { state: "dead" };
  try {
    const response = await fetch(record.origin + "/api/health", {
      signal: AbortSignal.timeout(800),
    });
    if (!response.ok) {
      return alive(record.pid)
        ? { state: "unresponsive", reason: "HTTP " + response.status }
        : { state: "dead" };
    }
    const health = await response.json();
    if (
      health?.ok === true &&
      health.pid === record.pid &&
      health.version === record.version &&
      health.binary_sha256 === record.binary_sha256 &&
      health.origin === record.origin
    ) {
      return alive(record.pid) ? { state: "healthy", health } : { state: "dead" };
    }
    return { state: "mismatch", health };
  } catch (error) {
    if (!alive(record.pid)) return { state: "dead" };
    return { state: "unresponsive", reason: error?.message || "timeout" };
  }
}

async function inspectInstanceWithRetry(record, { maxWaitMs = 2500, retryDelayMs = 250 } = {}) {
  const deadline = Date.now() + maxWaitMs;
  let last = await probeInstance(record);
  while (last.state === "unresponsive" && Date.now() < deadline) {
    const remaining = deadline - Date.now();
    await sleep(Math.min(retryDelayMs, Math.max(20, remaining)));
    last = await probeInstance(record);
  }
  return last;
}

const executable = resolveBinary();
const version = execFileSync(executable, ["--version"], { encoding: "utf8" })
  .trim()
  .replace(/^pm-studio\s+/, "");
const binarySha256 = fileDigest(executable);

let reused = null;
let runtimeHome = null;
function cleanupRuntimeHome() {
  if (!runtimeHome) return;
  const target = runtimeHome;
  runtimeHome = null;
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {
    /* 清理失败不影响退出 */
  }
}

async function launchWithSnapshot() {
  // 运行期使用独立临时快照二进制，避免原构建产物被删除或覆盖时读写失效。
  runtimeHome = fs.mkdtempSync(path.join(os.tmpdir(), "persons-studio-"));
  process.once("exit", cleanupRuntimeHome);
  const binary = path.join(
    runtimeHome,
    process.platform === "win32" ? "pm-studio.exe" : "pm-studio",
  );
  try {
    fs.copyFileSync(
      executable,
      binary,
      fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE,
    );
    await start(binary, args, {
      version,
      binarySha256,
      instanceToken: randomBytes(16).toString("hex"),
      originalBinary: executable,
      onReady: async ({ origin, pid }) => {
        const result = await inspectInstanceWithRetry(
          { origin, pid, version, binary_sha256: binarySha256 },
          { maxWaitMs: 2000, retryDelayMs: 100 },
        );
        if (result.state !== "healthy") {
          throw Error("工作台启动后健康检查未通过");
        }
      },
    });
  } catch (error) {
    cleanupRuntimeHome();
    throw error;
  }
}

if (process.env.PM_STUDIO_SINGLETON !== "0") {
  await withInstanceLock(async () => {
    const record = readInstance();
    if (record) {
      const checked = await inspectInstanceWithRetry(record);
      if (checked.state === "dead") {
        try {
          fs.unlinkSync(instanceFile);
        } catch {
          /* 已回收 */
        }
      } else if (checked.state === "unresponsive") {
        // 进程仍存活但短暂/持续无响应：保留登记，禁止误杀或启动第二个实例。
        throw Error(
          `运行中的 Persons Studio (PID ${record.pid}) 暂时无响应，已保留原实例登记，请稍后重试`,
        );
      } else if (checked.state === "mismatch") {
        // 实例身份无法确认：禁止误杀或覆盖。
        throw Error("实例登记与当前监听服务身份不一致，已拒绝覆盖或重启");
      } else if (
        checked.health.version === version &&
        checked.health.binary_sha256 === binarySha256
      ) {
        reused = record;
        return;
      } else {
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
      }
    }
    // 仍在互斥锁内完成监听、实例登记与健康确认，彻底消除冷启动竞争窗口。
    await launchWithSnapshot();
  });
} else {
  await launchWithSnapshot();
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
      if (!response.ok) console.error("新项目未能登记到运行中的 Persons Studio：" + response.status);
    } catch (error) {
      console.error("新项目未能登记到运行中的 Persons Studio：" + error.message);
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
