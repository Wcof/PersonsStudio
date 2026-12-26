#!/usr/bin/env node
// Persons Studio (B-side) 独立启动入口：连接到 PM Agent (A-side) 的 pm-studio 二进制。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { start } from "../src/studio/server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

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

function resolveBinary() {
  const exeName = process.platform === "win32" ? "pm-studio.exe" : "pm-studio";
  const candidates = [
    process.env.PM_AGENT_BIN,
    path.resolve(repoRoot, "..", "Agent", "PM", "target", "release", exeName),
    path.resolve(repoRoot, "..", "Agent", "PM", "target", "debug", exeName),
    path.join(process.env.PM_STUDIO_HOME || path.join(os.homedir(), ".pm-studio"), "runtime", "bin", exeName),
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

const binary = resolveBinary();
let version = "unknown";
try {
  version = execFileSync(binary, ["--version"], { encoding: "utf8" }).trim().split(/\s+/).pop() || "unknown";
} catch {
  /* ignore version probe failure */
}

const args = process.argv.slice(2);
const instanceToken = randomBytes(24).toString("hex");
const binarySha256 = fileDigest(binary);

await start(binary, args, {
  version,
  binarySha256,
  instanceToken,
});
