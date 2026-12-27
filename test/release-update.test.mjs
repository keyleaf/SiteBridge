import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { connectionChecks, releaseUpdates } from "../extension/release-update.js";
import { createReleaseUpdater, selectRelease } from "../src/release-update.mjs";

const version = "0.30.0",
  digest = "sha256:" + "a".repeat(64);
const offer = { version, digest, available: true };
function metadata(target, suffix = "tar.gz") {
  return {
    tag_name: "v" + version,
    assets: [
      {
        state: "uploaded",
        size: 1,
        digest,
        name: "SiteBridge-v" + version + "-" + target + "." + suffix,
      },
    ],
  };
}

test("更新只选择当前平台的较新正式版，缺包、无摘要、预发布均拒绝", () => {
  const release = metadata("windows-x64", "zip");
  assert.equal(
    selectRelease(release, "0.9.9", "win32", "x64").name,
    release.assets[0].name,
  );
  for (const current of [version, "1.0.0"])
    assert.equal(selectRelease(release, current).available, false);
  assert.throws(
    () => selectRelease(release, "0.29.0", "darwin", "arm64"),
    /missing/,
  );
  assert.throws(
    () => selectRelease({ ...release, prerelease: true }, "0.29.0"),
    /invalid/,
  );
  delete release.assets[0].digest;
  assert.throws(
    () => selectRelease(release, "0.29.0", "win32", "x64"),
    /invalid/,
  );
});

test("每个本地连接首次就绪和新增 MCP 会话触发检查，断开及重复状态不触发", () => {
  let calls = 0;
  const check = () => calls++;
  const observe = connectionChecks(check);
  const send = sessionCount => observe({count: 1, sessionCount});
  send(1);
  send(1);
  assert.equal(calls, 1);
  send(2);
  send(1);
  assert.equal(calls, 2);
  send(2);
  assert.equal(calls, 3);
  connectionChecks(check)({sessionCount: 0});
  assert.equal(calls, 4);
});

test("重连和失败共享五分钟防抖，跨午夜不重置，手动检查可重试，安装成功后重载", async () => {
  const state = {},
    calls = [];
  let time = new Date(2026, 11, 1, 23, 59).getTime(),
    reloads = 0,
    failed = true;
  const api = {
    storage: {
      local: {
        get: async () => state,
        set: async (v) => Object.assign(state, v),
      },
    },
    runtime: {
      getManifest: () => ({ version: "0.29.0" }),
      reload: () => reloads++,
    },
  };
  const make = () =>
    releaseUpdates(
      api,
      async (msg) => {
        calls.push(msg.operation);
        if (failed) throw Error("update.network");
        return msg.operation === "check"
          ? offer
          : { installed: version, reconnect: true };
      },
      () => time,
    );
  const updates = make();
  await Promise.all([updates.check(), updates.check()]);
  time += 60000;
  await make().check();
  assert.equal(state.releaseStatus.error, "update.network");
  assert.deepEqual(calls, ["check"]);
  failed = false;
  await updates.check(true);
  time += 299999;
  await make().check();
  assert.deepEqual(calls, ["check", "check"]);
  time++;
  await make().check();
  assert.deepEqual(calls, ["check", "check", "check"]);
  await assert.rejects(
    updates.install({ ...offer, digest: "other" }),
    /changed/,
  );
  await updates.install(offer);
  assert.equal(state.releaseStatus.reconnect, true);
  assert.equal(calls.filter((x) => x === "install").length, 1);
  await new Promise((resolve) => setTimeout(resolve, 550));
  assert.equal(reloads, 1);
});

test("实际解包和差量安装，拒绝包替换和校验失败，保留配置及未变化的文件", async (t) => {
  const home = await fs.mkdtemp(
    path.join(os.tmpdir(), "SiteBridge 更新 'test' -"),
  );
  t.after(() => fs.rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const windows = process.platform === "win32";
  const platform = { darwin: "macos", win32: "windows", linux: "linux" }[
    process.platform
  ];
  const release = metadata(
    platform + "-" + process.arch,
    windows ? "zip" : "tar.gz",
  );
  const asset = release.assets[0];
  const folder = asset.name.replace(/\.(tar\.gz|zip)$/, "");
  const root = path.join(home, folder),
    dir = path.join(home, ".site-bridge");
  const exe = windows ? "node.exe" : "node";
  const save = (name, value) =>
    fs.writeFile(path.join(root, name), JSON.stringify(value));
  const details = {
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
  };
  for (const d of ["extension", "runtime"])
    await fs.mkdir(path.join(root, d), { recursive: true });
  await save("release.json", details);
  await save("extension/manifest.json", { version: "0.29.0", key: "fixture" });
  await save("runtime/mcp.mjs", "mcp");
  await save("runtime/native-host.mjs", "host");
  if (windows) {
    await fs.copyFile(process.execPath, path.join(root, exe));
    await save("install.cmd", "manual");
  } else
    await fs.writeFile(
      path.join(root, exe),
      "#!/bin/sh\necho " + process.version + "\n",
      { mode: 0o755 },
    );
  const { installHost } = await import("../scripts/installer.mjs");
  await installHost({ releaseRoot: root, home, register: async () => {} });
  const binary = path.join(dir, "bin", exe),
    config = path.join(dir, "config/mcp-config.json");
  await fs.writeFile(config, "custom");
  const before = await fs.stat(binary);
  const key = () => fs.readFile(path.join(dir, "config/pipe.key"), "utf8");
  const originalKey = windows && (await key());
  await save("extension/manifest.json", { version, key: "fixture" });
  let body,
    downloads = 0;
  async function pack() {
    if (windows)
      execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Compress-Archive -Path " +
            folder +
            " -DestinationPath " +
            asset.name +
            " -Force -ErrorAction Stop",
        ],
        { cwd: home },
      );
    else
      execFileSync("/usr/bin/tar", ["-czf", asset.name, folder], { cwd: home });
    body = await fs.readFile(path.join(home, asset.name));
    asset.size = body.length;
    asset.digest = "sha256:" + createHash("sha256").update(body).digest("hex");
  }
  const update = createReleaseUpdater(dir, async (url) => {
    if (url.startsWith("https://api.github.com/"))
      return Response.json(release);
    downloads++;
    assert(url.endsWith("/" + asset.name));
    return new Response(body);
  });
  if (windows) {
    await save("release.json", { ...details, nodeVersion: "v99.0.0" });
    await pack();
    const manual = await update("install", await update("check"));
    assert.equal(
      await fs.readFile(manual.manual, "utf8"),
      JSON.stringify("manual"),
    );
    await save("release.json", details);
    downloads = 0;
  }
  await pack();
  const check = await update("check");
  await assert.rejects(update("install", offer), /changed/);
  assert.equal(downloads, 0);
  body[0] ^= 1;
  await assert.rejects(update("install", check), /invalid/);
  assert.equal((await update("check")).available, true);
  body[0] ^= 1;
  assert.deepEqual(await update("install", check), {
    installed: version,
    reconnect: false,
  });
  assert.equal((await update("check")).available, false);
  // Repeat from an older installation whose MCP entry also differs.
  await fs.writeFile(
    path.join(dir, "extension/manifest.json"),
    JSON.stringify({ version: "0.29.0", key: "fixture" }),
  );
  await fs.writeFile(path.join(dir, "runtime/mcp.mjs"), "previous");
  assert.deepEqual(await update("install", await update("check")), {
    installed: version,
    reconnect: true,
  });
  assert.equal((await fs.stat(binary)).ino, before.ino);
  assert.equal(await fs.readFile(config, "utf8"), "custom");
  if (windows) assert.equal(await key(), originalKey);
  assert(!(await fs.readdir(dir)).some((n) => n.startsWith(".update-")));
});
