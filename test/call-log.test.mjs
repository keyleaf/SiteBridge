import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createMcpCallLog } from "../src/mcp-call-log.mjs";
import { createCallLog } from "../extension/call-log.js";

test("日志区分全局、默认空间、指定空间与跨空间调用", async () => {
  const rows = [];
  const directory = {
    defaultWorkspaceId: "a",
    workspaces: [{ id: "a", name: "默认空间" }, { id: "b", name: "指定空间" }],
    siteItems: [{ type: "site", workspaceId: "b", id: "site", name: "目标站点" }],
  };
  const writer = createCallLog(async (_, row) => rows.push(row), async () => directory);
  for (const action of ["status", "search_bookmarks", "list_tools"]) {
    await writer.begin(action);
    assert.equal(rows.at(-1).workspaceId, "");
    assert.equal(rows.at(-1).workspace, "");
  }
  await writer.begin("list_sites");
  assert.equal(rows.at(-1).workspaceId, "a");
  await writer.begin("list_sites", { workspaceId: "b" });
  assert.equal(rows.at(-1).workspaceId, "b");
  await writer.begin("call_tool", { name: "site_request", arguments: { workspaceId: "b", siteId: "site" } });
  assert.equal(rows.at(-1).workspaceId, "b");
  assert.equal(rows.at(-1).site, "目标站点");
  await writer.begin("search_sites", { q: "目标" });
  assert.equal(rows.at(-1).workspaceId, "");
  assert.equal(rows.at(-1).workspace, "跨工作空间");
  await writer.begin("list_sites", { workspaceId: "missing" });
  assert.equal(rows.at(-1).workspaceId, "");
  assert.equal(rows.at(-1).workspace, "");
});

test("调用方身份独立于业务参数保存、检索并在重启后保留", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-log-caller-"));
  let log = createMcpCallLog(dir);
  const caller = { name: "opencode", title: "OpenCode", version: "1.2.3", sessionId: "session-a" };
  const args = { name: "query", clientName: "business-value" };
  try {
    const writer = createCallLog((operation, row) => log[operation](row), async () => ({ workspaces: [], siteItems: [] }));
    await writer.begin("call_tool", { name: "call_site_tool", arguments: args }, caller);
    await writer.begin("status", {}, { ...caller, sessionId: "session-b" });
    await writer.begin("status");
    assert.equal((await log.list({ search: "OPENCODE" })).total, 2);
    assert.equal((await log.list({ search: "session-b" })).total, 1);
    await log.close();
    log = createMcpCallLog(dir);
    const { rows } = await log.list({ search: "session-a" });
    assert.equal(rows[0].clientName, caller.name);
    assert.equal(rows[0].clientTitle, caller.title);
    assert.equal(rows[0].clientVersion, caller.version);
    assert.equal(rows[0].clientSessionId, caller.sessionId);
    assert.deepEqual(rows[0].arguments, args);
    assert.equal((await log.list()).rows.find(row => !row.clientName).clientSessionId, "");
  } finally {
    await log.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("SQLite 调用记录更新、分页筛选、重启恢复和清空", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-log-"));
  let log = createMcpCallLog(dir);
  try {
    const args = {
      password: "secret",
      nested: { values: [1, false, "hello"] },
    };
    const ids = await Promise.all(
      Array.from({ length: 55 }, (_, i) =>
        log.start({
          tool: "tool_" + i,
          workspace: "Space",
          site: "站点",
          arguments: args,
        }),
      ),
    );
    await log.finish({
      id: ids[0],
      duration: 42,
      errorCode: "REQUEST_FAILED",
      phase: "network",
      errorMessage: "接口返回 HTTP 403",
      nextAction: "检查权限",
      httpStatus: 403,
      fields: ["taskUuid"],
    });
    assert.equal((await log.list()).rows.length, 50);
    assert.equal((await log.list({ offset: 50 })).rows.length, 5);
    assert.equal((await log.list({ search: "站点" })).total, 55);
    assert.equal((await log.list({ search: "SPACE" })).total, 55);
    assert.equal((await log.list({ search: "' OR 1=1 --" })).total, 0);
    const failed = await log.list({ status: "failed", search: "tool_0" });
    assert.equal(failed.total, 1);
    assert.equal(failed.rows[0].duration, 42);
    assert.equal(failed.rows[0].errorMessage, "接口返回 HTTP 403");
    assert.equal(failed.rows[0].httpStatus, 403);
    assert.deepEqual(failed.rows[0].fields, ["taskUuid"]);
    assert.deepEqual(failed.rows[0].arguments, args);
    const connection = new DatabaseSync(failed.file);
    assert.equal(
      connection.prepare("SELECT count(*) AS n FROM mcp_calls").get().n,
      55,
    );
    connection.close();
    await log.close();
    log = createMcpCallLog(dir);
    assert.equal((await log.list({ status: "interrupted" })).total, 54);
    await log.clear();
    await log.finish({ id: ids[1], duration: 8 });
    assert.equal((await log.list()).total, 0);
    const id = await log.start({ tool: "after_clear" });
    await log.finish({ id, duration: 1 });
    assert.equal((await log.list()).rows[0].status, "success");
  } finally {
    await log.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("连接清理按自然日去重，跨重启持久化，修改保留天数立即清理", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-log-retention-"));
  let time = new Date(2026, 11, 7, 12).getTime();
  let log = createMcpCallLog(dir, { now: () => time });
  try {
    assert.equal((await log.settings()).retentionDays, 30);
    const first = await log.start({ tool: "first" });
    time += 2 * 86400000;
    assert.equal(await log.cleanupOnConnect(), 0);
    await log.configure({ retentionDays: 1 });
    assert.equal((await log.list()).total, 0);
    await log.start({ tool: "second" });
    await log.finish({ id: first, duration: 1 });
    assert.equal((await log.list()).total, 1);
    await assert.rejects(log.configure({ retentionDays: 0 }));
    const connection = new DatabaseSync((await log.list()).file);
    connection.exec("UPDATE mcp_calls SET time=0");
    connection.close();
    await log.close();
    log = createMcpCallLog(dir, { now: () => time });
    assert.equal((await log.settings()).retentionDays, 1);
    assert.equal(await log.cleanupOnConnect(), 0);
    await log.configure({ retentionDays: 1 });
    await log.start({ tool: "same_day" });
    assert.equal((await log.list()).total, 2);
    time += 86400000;
    await log.start({ tool: "next_day" });
    assert.equal((await log.list()).total, 3);
    assert.equal(await log.cleanupOnConnect(), 1);
    time += 1;
    assert.equal(await log.cleanupOnConnect(), 0);
    assert.equal((await log.list()).total, 2);
    await log.configure({ retentionDays: 2 });
    await log.start({ tool: "after_config" });
    assert.equal((await log.list()).total, 3);
  } finally {
    await log.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("站点工具独立检索与清空，不回填历史参数", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-log-tools-"));
  const log = createMcpCallLog(dir);
  try {
    await log.start({
      tool: "call_site_tool",
      siteToolName: "download_build_artifact",
      arguments: { name: "download_build_artifact" },
    });
    await log.start({
      tool: "call_site_tool",
      arguments: { name: "old_tool" },
    });
    const result = await log.list({ search: "download_build_artifact" });
    assert.equal(result.total, 1);
    assert.equal(result.rows[0].tool, "call_site_tool");
    assert.equal(result.rows[0].siteToolName, "download_build_artifact");
    assert.equal((await log.list({ search: "old_tool" })).total, 0);
    await log.configure({ retentionDays: 7 });
    await log.clear();
    assert.equal((await log.list()).total, 0);
    assert.equal((await log.settings()).retentionDays, 7);
  } finally {
    await log.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
