import { managementTools } from "../shared/management-tools.js";
import { explorationTools } from "../shared/exploration.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import vm from "node:vm";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as pause } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { encodeFrame, frameDecoder, maxResponseFrameBytes } from "../src/frames.mjs";
import { matchesSite, normalizeBaseUrl } from "../extension/site-config.js";
import { createToolHandler } from "../extension/handlers.js";
import { fixture as sampleConfig } from "./site-fixture.mjs";
import { publicToolName, parseSiteTool, validateSiteConfig } from "../shared/sites.js";
import {errorInfo} from "../shared/errors.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";

test("Native Messaging 处理拆包、多包及非法长度", () => {
  const messages = [], frame = encodeFrame({ id: "中文", value: 1 });
  const decode = frameDecoder(message => messages.push(message));
  decode(frame.subarray(0, 3));
  decode(frame.subarray(3, 8));
  assert.equal(messages.length, 0);
  decode(Buffer.concat([frame.subarray(8), encodeFrame({ value: 2 })]));
  assert.deepEqual(messages, [{ id: "中文", value: 1 }, { value: 2 }]);
  assert.throws(() => frameDecoder(() => {})(Buffer.from([255, 255, 255, 255])));
});

test("大响应允许返回本地，但发往 Chrome 的请求仍限制在 900KiB", () => {
  const value = { body: "x".repeat(2 * 1024 * 1024) };
  assert.throws(() => encodeFrame(value));
  const frame = encodeFrame(value, maxResponseFrameBytes);
  assert.throws(() => frameDecoder(() => {})(frame));
  let decoded;
  frameDecoder(value => { decoded = value; }, maxResponseFrameBytes)(frame);
  assert.deepEqual(decoded, value);
});

test("站点授权严格匹配端口和路径边界", () => {
  const base = normalizeBaseUrl("http://127.0.0.1:8848/nacos/");
  assert.equal(base, "http://127.0.0.1:8848/nacos");
  assert(matchesSite(base + "/#/config", base));
  assert(!matchesSite("http://127.0.0.1:8849/nacos/", base));
  assert(!matchesSite(base + "-fake/", base));
  assert.throws(() => normalizeBaseUrl("https://user:password@example.com/nacos"));
  assert.throws(() => normalizeBaseUrl("javascript:alert(1)"));
});

test("MCP 客户端到 Native Host、扩展处理器及本地 Nacos 接口闭环", async t => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), "cmb-"));
  let requests = 0, mode = "ok", allowPermission = true;
  const stoppedSites = [];
  const handleTool = createToolHandler(() => ({ headers: async () => ({}), stop: async site => { stoppedSites.push(site.id); } }));
  const originalContent = "# 保留注释\nspring:\n  password: [invalid-yaml\n  secret: fixture-password\n";
  const fixture = http.createServer((req, res) => {
    requests++;
    const url = new URL(req.url, "http://localhost");
    assert.equal(req.method, "GET");
    assert.equal(url.pathname, "/nacos/v1/cs/configs");
    if (url.searchParams.get("accessToken") !== "fixture-token") {
      res.writeHead(403).end("authentication required");
      return;
    }
    assert.equal(url.searchParams.get("tenant")??"", "");
    assert.equal(url.searchParams.get("group")??(url.searchParams.get("search")==="blur"?"":"DEFAULT_GROUP"), url.searchParams.get("search") === "blur" ? "" : "DEFAULT_GROUP");
    if (mode === "unauthorized") {
      res.writeHead(403).end("fixture-secret-error");
      return;
    }
    if (mode === "large") return res.end("x".repeat(2 * 1024 * 1024));
    if (mode === "html") {
      res.end("<!doctype html><html>login</html>");
      return;
    }
    res.setHeader("Content-Type", "application/json");
    if (url.searchParams.get("search") === "blur") {
      assert.equal(url.searchParams.get("pageSize")??"10", "10");
      res.end(JSON.stringify({ totalCount: 1, pageNumber: 1, pagesAvailable: 1, pageItems: [{ dataId: "iap-base.yml", group: "DEFAULT_GROUP" }] }));
      return;
    }
    res.end(JSON.stringify({
      dataId: url.searchParams.get("dataId"), group: "DEFAULT_GROUP",
      content: originalContent,
    }));
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const baseUrl = "http://127.0.0.1:" + fixture.address().port + "/nacos";
  const sites = [{ id: "test", name: "测试 Nacos", baseUrl, enabled: true }];
  const storage = {
    get length() { return 1; },
    key() { return "userInfo"; },
    getItem() { return JSON.stringify({ accessToken: "fixture-token" }); },
  };
  const localData = { sites, siteConfigs: { test: structuredClone(sampleConfig) } };
  const openedTabs = [];
  globalThis.chrome = {
    bookmarks:{getTree:async()=>[{id:"1",title:"Work",children:[{id:"2",parentId:"1",title:"Saved Nacos",url:baseUrl}]}]},
    runtime: { getURL: path => "chrome-extension://fixture/" + path },
    storage: { local: { get: async () => structuredClone(localData), set: async values => Object.assign(localData, structuredClone(values)) } },
    permissions: { contains: async ({ origins = [] }) => allowPermission && !origins.some(origin => origin.includes("new-fixture.test")) },
    tabs: { query: async () => [{ id: 7, active: true, url: baseUrl + "/#/config" }], create: async params => { openedTabs.push(params.url); } },
    scripting: {
      executeScript: async ({ func, args, world }) => {
        assert.equal(world, "MAIN");
        const context = vm.createContext({
          location: new URL(baseUrl + "/"), localStorage: storage, sessionStorage: storage,
          URL, URLSearchParams, TextEncoder, TextDecoder, AbortSignal, fetch, input: args[0],
        });
        return [{ result: await vm.runInContext("(" + func.toString() + ")(input)", context) }];
      },
    },
  };
  const child = spawn(process.execPath, ["src/native-host.mjs"], {
    cwd: process.cwd(), env: { ...process.env, CHROME_MCP_BRIDGE_DIR: work },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let nativeError = "";
  const callers = [];
  child.stderr.on("data", chunk => { nativeError += chunk; });
  const decode = frameDecoder(async message => {
    if (message.action !== "list_tools" && message.action !== "client_presence") callers.push(message.client);
    try {
      child.stdin.write(encodeFrame({ id: message.id, result: await handleTool(message.action, message.params) }, maxResponseFrameBytes));
    } catch (error) {
      child.stdin.write(encodeFrame({ id: message.id, error: error.message,errorDetails:errorInfo(error) }));
    }
  });
  child.stdout.on("data", decode);
  const transport = new StdioClientTransport({
    command: process.execPath, args: ["src/mcp.mjs"],
    env: { ...process.env, CHROME_MCP_BRIDGE_DIR: work },
  });
  const client = new Client({ name: "integration-test", version: "1.0.0" });
  t.after(async () => {
    await client.close();
    child.stdin.end();
    child.kill("SIGTERM");
    fixture.close();
    delete globalThis.chrome;
    await fs.rm(work, { recursive: true, force: true });
  });
  const socket = path.join(work, "bridge.sock");
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try { await fs.access(socket); ready = true; break; }
    catch { await pause(25); }
  }
  assert(ready, nativeError);
  assert.equal((await fs.stat(work)).mode & 0o777, 0o700);
  assert.equal((await fs.stat(socket)).mode & 0o777, 0o600);
  await client.connect(transport);
  assert.match(client.getInstructions(), /site_overview/);
  const tools = await client.listTools();
  assert.equal(tools.tools[0].name, "site_overview");
  assert(tools.tools[0].description.includes("地址：" + baseUrl));
  assert.equal(tools.tools.length, managementTools.length + explorationTools.length);
  assert(tools.tools.some(tool => tool.name === "update_site"));
  async function call(name, args = {}) {
    return client.callTool({ name, arguments: args });
  }
  const status = JSON.parse((await call("bridge_status")).content[0].text);
  assert.equal(status.connected, true);
  assert.equal(status.version, (await import("../shared/version.js")).version);
  assert.equal(status.mcpVersion, client.getServerVersion().version);
  assert.equal(status.nodeVersion, process.version);
  assert.equal(JSON.parse((await call("list_authorized_sites")).content[0].text).sites.length, 1);
  assert.equal(callers[0].name, "integration-test");
  assert.equal(callers[0].version, "1.0.0");
  assert.match(callers[0].sessionId, /^[0-9a-f-]{36}$/);
  assert.equal(callers[1].sessionId, callers[0].sessionId);
  const overview = JSON.parse((await call("site_overview")).content[0].text);
  assert.equal(overview.total, 1);
  assert.equal(overview.workspaces[0].sites[0].siteId, "test");
  const bookmarks=await call("search_bookmarks",{q:"Saved Nacos"});assert(!bookmarks.isError,JSON.stringify(bookmarks));assert.equal(JSON.parse(bookmarks.content[0].text).bookmarks[0].url,baseUrl);
  const opened = await call("open_site", {siteId:"test",active:false});
  assert(!opened.isError, JSON.stringify(opened));
  assert.equal(JSON.parse(opened.content[0].text).tabId,7);
  assert.equal(JSON.parse(opened.content[0].text).reused,true);
  const args = { siteId: "test", dataId: "iap-context-service.yml", group: "DEFAULT_GROUP", namespace: "" };
  const callSite = (name, { siteId, ...input }) => call("call_site_tool", { siteId, name, arguments: input });
  const result = await callSite("nacos_read_config", args);
  assert(!result.isError);
  const config = JSON.parse(result.content[0].text);
  assert.equal(config.content, originalContent);
  const catalog = JSON.parse((await call("list_site_tools",{siteId:"test"})).content[0].text);
  assert(catalog.tools.some(tool=>tool.name==="nacos_read_config"));

  assert.equal(config.redacted, false);
  assert(!result.content[0].text.includes("fixture-token"));
  assert.equal(requests, 1);
  const denied = await callSite("nacos_read_config", { ...args, siteId: "not-authorized" });
  assert(denied.isError);
  assert.equal(denied.structuredContent.error.code,"SITE_UNAVAILABLE");
  assert.equal(requests, 1);
  localData.siteItems.find(site => site.id === "test").enabled = false;
  assert((await callSite("nacos_read_config", args)).isError);
  assert.equal(requests, 1);
  localData.siteItems.find(site => site.id === "test").enabled = true;
  allowPermission = false;
  assert((await callSite("nacos_read_config", args)).isError);
  assert.equal(requests, 1);
  allowPermission = true;
  mode = "unauthorized";
  const expired = await callSite("nacos_read_config", args);
  assert(expired.isError);
  assert.equal(expired.structuredContent.error.code,"HTTP_FORBIDDEN");
  assert.equal(expired.structuredContent.error.httpStatus,403);
  assert(expired.content[0].text.includes("登录"));
  assert(!expired.content[0].text.includes("fixture-secret"));
  mode = "html";
  assert((await callSite("nacos_read_config", args)).isError);
  mode = "ok";
  const guide = await call("get_site_guide", { siteId: "test" });
  assert(guide.content[0].text.includes("show=all"));
  assert((await call("get_site_guide", { packageId: "nacos" })).isError);
  assert.equal(JSON.parse((await callSite("nacos_list_configs", { siteId: "test" })).content[0].text).totalCount, 1);
  let notifications = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { notifications++; });
  const newTool = structuredClone(sampleConfig.tools.find(tool => tool.name === "nacos_list_configs"));
  newTool.name = "nacos_find_configs";
  await handleTool("manage", { operation: "save_tool", siteId: "test", revision: localData.siteConfigs.default.test.revision, tool: newTool });
  assert.equal(notifications,0,"站点工具变化不影响固定 MCP 目录");
  const exposed = publicToolName("test", "nacos_find_configs");
  const latest = JSON.parse((await call("list_site_tools",{siteId:"test"})).content[0].text);
  assert(latest.tools.some(tool=>tool.name==="nacos_find_configs"));
  assert(!(await call("call_site_tool",{siteId:"test",name:"nacos_find_configs",arguments:{}})).isError);
  assert((await call("call_site_tool",{siteId:"test",name:"nacos_find_configs",arguments:{siteId:"other"}})).isError);
  const beforeSaveNotification = notifications;
  const savedViaMcp = await call("save_site_tools",{siteId:"test",revision:localData.siteConfigs.default.test.revision,tools:[{...newTool,name:"fresh_config_query"}]});
  assert(!savedViaMcp.isError,JSON.stringify(savedViaMcp));
  assert.equal(notifications,beforeSaveNotification,"保存站点工具不改变固定 MCP 目录");
  // 不调用 client.listTools，直接通过固定入口执行刚创建的工具。
  assert(!(await call("call_site_tool",{siteId:"test",name:"fresh_config_query",arguments:{}})).isError);
  assert(!(await client.listTools()).tools.some(tool=>tool.name===exposed));
  const added = await call(exposed, { siteId: "test" });
  assert(!added.isError);
  assert.equal(JSON.parse(added.content[0].text).totalCount, 1);
  await handleTool("manage", { operation: "delete_tool", siteId: "test", revision: localData.siteConfigs.default.test.revision, name: "nacos_read_config" });
  assert((await callSite("nacos_read_config", args)).isError);
  const authRevision = localData.siteConfigs.default.test.revision;
  assert(!(await call("save_site_tools", { siteId: "test", revision: authRevision, tools: [], auth: null })).isError);
  assert((await call(exposed, { siteId: "test" })).isError);
  assert(!(await call("save_site_tools", { siteId: "test", revision: authRevision + 1, tools: [], auth: sampleConfig.auth })).isError);
  assert(!(await call(exposed, { siteId: "test" })).isError);
  assert((await client.listTools()).tools.some(tool => tool.name === "bridge_status"));
  assert(!(await call("bridge_status")).isError);
  const previousCount = notifications;
  const guideUpdate = await call("save_site_tools", {siteId:"test",revision:localData.siteConfigs.default.test.revision,tools:[],guide:"查询测试环境配置"});
  assert(!guideUpdate.isError);
  assert.equal(notifications, previousCount + 1);
  assert.match((await client.listTools()).tools[0].description, /用途：查询测试环境配置/);
  const requestsBeforeCreate = requests;
  const created = await call("create_site", { name: "由 AI 新建", baseUrl: "https://new-fixture.test/app" });
  assert(!created.isError);
  assert.equal(requests, requestsBeforeCreate);
  mode = "large";
  const largeResult = await call("site_request", { siteId: "test", path: "/v1/cs/configs", query: { group: "DEFAULT_GROUP", tenant: "" } });
  assert(!largeResult.isError, JSON.stringify(largeResult).slice(0, 500));
  assert.equal(JSON.parse(largeResult.content[0].text).body.length, 2 * 1024 * 1024);
  mode = "normal";
  const pending = JSON.parse(created.content[0].text);
  assert.equal(pending.pendingAuthorization, true);
  assert.equal(localData.siteItems.find(site => site.id === pending.siteId).enabled, false);
  assert.equal(openedTabs[0], pending.managementUrl);
  assert.equal(JSON.parse((await call("list_authorized_sites")).content[0].text).sites.length, 1);
  localData.siteItems.find(site => site.id === "test").enabled = false;
  const pendingTools = (await client.listTools()).tools.map(tool => tool.name);
  assert(pendingTools.includes("get_site_context")); assert(pendingTools.includes("save_site_tools"));
  assert(pendingTools.includes("site_request"));
  assert(pendingTools.includes("list_site_tools")); assert(pendingTools.includes("call_site_tool"));
  const pendingContext = await call("get_site_context", { siteId: pending.siteId, sections:["templates"] });
  assert(!pendingContext.isError);
  const offline = JSON.parse(pendingContext.content[0].text);
  assert.equal(offline.analysisMode, "offline");
  assert(!(await call("save_site_tools", { siteId: pending.siteId, revision: offline.revision,
    tools: [{ ...offline.toolTemplate, description: "文档查询，待验证" }], summary: "待验证" })).isError);
  assert.equal(localData.siteConfigs.default[pending.siteId].tools.length, 1);
  const afterBatch = JSON.parse((await call("get_site_context", { siteId: pending.siteId, sections:["templates"] })).content[0].text);
  assert.equal(afterBatch.analysisProgress, undefined);
  assert.equal(afterBatch.analysis, undefined);
  assert.equal(localData.siteConfigs.default[pending.siteId].tools[0].pendingVerification, undefined);
  const replacement = { name: offline.toolTemplate.name, description: "只返回前五条", inputSchema: {type:"object",properties:{},required:[],additionalProperties:false}, execution: {type:"javascript",code:"function main(){return {items: []};}"} };
  const changedTool = await call("update_site_tool", {siteId: pending.siteId, revision: afterBatch.revision, name: offline.toolTemplate.name, tool: replacement});
  assert(!changedTool.isError, JSON.stringify(changedTool));
  assert.equal(localData.siteConfigs.default[pending.siteId].tools.length, 1);
  assert.equal(localData.siteConfigs.default[pending.siteId].tools[0].execution.code, replacement.execution.code);
  assert((await call("update_site_tool", {siteId: pending.siteId, revision: afterBatch.revision, name: offline.toolTemplate.name, tool: replacement})).isError);
  assert(!(await client.listTools()).tools.some(tool => tool.name === publicToolName(pending.siteId, offline.toolTemplate.name)));
  assert((await call("site_request", { siteId: pending.siteId, path: "/api/example" })).isError);
  const requestsBeforeRename = requests;
  const renamedSite = await call("update_site", {siteId:pending.siteId,changes:{name:"已修正站点名称"}});
  assert(!renamedSite.isError,JSON.stringify(renamedSite));
  assert.equal(JSON.parse(renamedSite.content[0].text).name,"已修正站点名称");
  assert.equal(requests,requestsBeforeRename,"重命名不访问目标网站");
  const deleted = await call("delete_site", { siteId: pending.siteId, name: "已修正站点名称", baseUrl: pending.baseUrl });
  assert(!deleted.isError, JSON.stringify(deleted)); assert.equal(JSON.parse(deleted.content[0].text).deleted, true);
  assert(stoppedSites.includes(pending.siteId));
  assert(!localData.sites.some(site => site.id === pending.siteId));
  assert(!localData.siteConfigs.default[pending.siteId]);
  assert((await call("get_site_context", { siteId: pending.siteId, sections:["templates"] })).isError);
  assert.equal(requests, requestsBeforeCreate + 1);
});

test("本地服务未连接时返回可恢复错误", async () => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), "cmb-disconnected-"));
  const client = new Client({ name: "test", version: "1.0" });
  const transport = new StdioClientTransport({
    command: process.execPath, args: ["src/mcp.mjs"],
    env: { ...process.env, CHROME_MCP_BRIDGE_DIR: work },
  });
  try {
    await client.connect(transport);
    const result = await client.callTool({ name: "bridge_status", arguments: {} });
    assert(result.isError);
    assert(result.content[0].text.includes("尚未连接"));
  } finally {
    await client.close();
    await fs.rm(work, { recursive: true, force: true });
  }
});

test("站点工具支持修改方法并拒绝越界地址、工具名冲突和未声明参数", () => {
  function changed(mutator) {
    const copy = structuredClone(sampleConfig);
    mutator(copy.tools[0]);
    return copy;
  }
  assert.doesNotThrow(() => validateSiteConfig(changed(tool => { tool.request.method = "POST"; })));
  assert.throws(() => validateSiteConfig(changed(tool => { tool.request.path = "https://other.example/read"; })));
  assert.throws(() => validateSiteConfig(changed(tool => { tool.request.path = "/../secret"; })));
  assert.throws(() => validateSiteConfig(changed(tool => { tool.name = "bridge_status"; })));
  assert.throws(() => validateSiteConfig(changed(tool => { tool.request.query.accessToken = { parameter: "dataId" }; })));
  assert.throws(() => validateSiteConfig(changed(tool => { tool.request.query.extra = { parameter: "unknown" }; })));
  const copy = structuredClone(sampleConfig);
  copy.tools.push(copy.tools[0]);
  assert.throws(() => validateSiteConfig(copy));
  const list = sampleConfig.tools.find(tool => tool.name === "nacos_list_configs");
  assert.throws(() => parseSiteTool(list, { pageSize: 101 }));
  assert.throws(() => parseSiteTool(list, { unknown: "value" }));
});

test("工具不能借用其他站点授权的连接", async () => {
  const handler = createToolHandler();
  const data = { sites: ["test", "other"].map(id => ({id, name:id, enabled:true, baseUrl:"https://" + id + ".example.com"})),
    siteConfigs: { test: structuredClone(sampleConfig), other: structuredClone(sampleConfig) } };
  data.siteConfigs.other.tools[0].name = "other_read_config";
  globalThis.chrome = {
    storage: { local: { get: async () => structuredClone(data), set: async values => Object.assign(data, structuredClone(values)), remove:async keys=>{for(const key of [].concat(keys))delete data[key];} } },
    permissions: { contains: async () => true },
  };
  try {
    await assert.rejects(handler("call_tool", { name: publicToolName("other", "other_read_config"), arguments: { siteId: "test", dataId: "test.yml" } }), /不属于/);
  } finally { delete globalThis.chrome; }
});
