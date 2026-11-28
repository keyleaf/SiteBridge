import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import vm from "node:vm";
import { createToolHandler } from "../extension/handlers.js";
import { publicToolName, describeSiteTool } from "../shared/sites.js";

test("站点工具通过正常入口执行新增编辑删除和多种请求体，停用后阻止调用", async t => {
  const hits = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    hits.push({ method: req.method, path: req.url, body, contentType: req.headers["content-type"] });
    if (req.method === "DELETE" || req.method === "HEAD") return res.writeHead(204).end();
    if (req.method === "PATCH") return res.end("ok");
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ success: true }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const baseUrl = "http://127.0.0.1:" + server.address().port + "/app";
  const data = { sites: [{ id: "test", name: "测试", baseUrl, enabled: true, allowWrite: false }] };
  const usedMethods = [];
  globalThis.chrome = {
    permissions: { contains: async () => true },
    storage: { local: { get: async () => structuredClone(data), set: async value => Object.assign(data, structuredClone(value)) } },
    tabs: { query: async () => [{ id: 1, active: true, url: baseUrl + "/" }] },
    scripting: { executeScript: async ({ func, args }) => {
      const context = vm.createContext({ location: new URL(baseUrl + "/"), URL, URLSearchParams, fetch, TextEncoder, AbortSignal });
      context.input = args[0];
      return [{ result: await vm.runInContext("(" + func.toString() + ")(input)", context) }];
    } },
  };
  t.after(() => { delete globalThis.chrome; });
  const handler = createToolHandler([], () => ({ headers: async (site, tab, method) => { usedMethods.push(method); return {}; } }));
  const template = {
    name: "create_item", description: "新增", enabled: true,
    inputSchema: { type: "object", properties: { id: { type: "string" }, payload: { type: "object", additionalProperties: true } }, required: ["id", "payload"], additionalProperties: false },
    request: { method: "POST", path: "/items/{id}", query: {}, body: { parameter: "payload" }, contentType: "application/json" },
    response: { fields: { success: "success" }, equals: [] },
  };
  const tools = ["POST", "PUT", "PATCH", "DELETE", "HEAD"].map(method => ({
    ...structuredClone(template), name: "item_" + method.toLowerCase(),
    request: {
      ...template.request, method,
      ...(method === "DELETE" || method === "HEAD" ? { body: undefined } : {}),
      ...(method === "PUT" ? { contentType: "application/x-www-form-urlencoded", body: { fields: { value: { value: "中文 & =" } } } } : {}),
      ...(method === "PATCH" ? { contentType: "text/plain", body: { value: "hello" } } : {}),
    },
    response: method === "PATCH" ? { format: "text", fields: {} } : method === "DELETE" || method === "HEAD" ? { format: "empty", fields: {} } : template.response,
  }));
  await handler("manage", { operation: "workspace" });
  for (const tool of tools) {
    await handler("manage", { operation: "save_tool", siteId: "test", revision: data.siteConfigs.default.test.revision, tool });
    const config = data.siteConfigs.default.test;
    const result = await handler("call_tool", { name: publicToolName("test", tool.name), arguments: { siteId: "test", id: "中文", payload: { nested: [1, true] } } });
    assert(result);
    assert.equal(describeSiteTool(data.sites[0], config, tool).annotations, undefined);
  }
  assert.deepEqual(hits.map(hit => hit.method), ["POST", "PUT", "PATCH", "DELETE", "HEAD"]);
  assert.deepEqual(usedMethods, []);
  assert.equal(hits[0].path, "/app/items/" + encodeURIComponent("中文"));
  assert.deepEqual(JSON.parse(hits[0].body), { nested: [1, true] });
  assert.equal(new URLSearchParams(hits[1].body).get("value"), "中文 & =");
  assert.equal(hits[2].body, "hello");
  assert.equal(hits[3].body, "");
  await handler("manage", { operation: "save_tool", siteId: "test", revision: data.siteConfigs.default.test.revision, originalName: tools[0].name, tool: { ...tools[0], enabled: false } });
  await assert.rejects(handler("call_tool", { name: publicToolName("test", tools[0].name), arguments: { siteId: "test", id: "x", payload: {} } }), /已停用/);
  assert.equal(hits.length, 5);
  await assert.rejects(handler("manage", { operation: "save_tool", siteId: "test", revision: data.siteConfigs.default.test.revision, tool: { ...template, name: "bad", request: { ...template.request, method: "GET" } } }), /GET\/HEAD/);
});

test("网站工具发布定义不包含副作用注解", () => {
  const site = { id: "test", name: "测试" }, config = {};
  const tool = { name: "operation", description: "接口", inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false }, request: { method: "GET" }, annotations: { readOnlyHint: true } };
  assert.equal(describeSiteTool(site, config, tool).annotations, undefined);
});
