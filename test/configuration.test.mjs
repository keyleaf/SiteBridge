import test from "node:test";
import assert from "node:assert/strict";
import definitions from "../extension/packages.generated.js";
import { createConfiguredRegistry, updateTool } from "../shared/configuration.js";
import { createToolHandler } from "../extension/handlers.js";

test("本地工具覆盖使用站点包校验，新增与恢复不改变打包定义", () => {
  const before = JSON.stringify(definitions);
  const tool = structuredClone(definitions[0].tools[0]);
  tool.name = "nacos_custom_query";
  tool.description = "自定义配置查询";
  const next = updateTool(definitions, {}, "nacos", undefined, tool);
  assert(createConfiguredRegistry(definitions, next).tools.has(tool.name));
  assert(!createConfiguredRegistry(definitions, {}).tools.has(tool.name));
  assert.equal(JSON.stringify(definitions), before);
  assert.throws(() => updateTool(definitions, next, "nacos", undefined, tool), /名称已存在/);
  assert.throws(() => createConfiguredRegistry(definitions, { missing: { guide: "a" } }), /未安装/);
  assert.throws(() => createConfiguredRegistry(definitions, { nacos: { auth: { kind: "fake" } } }));
  tool.request.method = "TRACE";
  assert.throws(() => updateTool(definitions, next, "nacos", "nacos_custom_query", tool));
  tool.request.method = "GET";
  tool.request.path = "/../admin";
  assert.throws(() => updateTool(definitions, next, "nacos", "nacos_custom_query", tool));
});

test("同一个执行器即时使用编辑后的工具说明、请求映射和站点说明", async t => {
  const localData = { sites: [{ id: "s", name: "test", enabled: true, packageId: "nacos", baseUrl: "https://site.test/nacos" }] };
  const inputs = [];
  globalThis.chrome = {
    storage: { local: { get: async () => structuredClone(localData), set: async values => Object.assign(localData, structuredClone(values)) } },
    permissions: { contains: async () => true },
    tabs: { query: async () => [{ id: 1, url: "https://site.test/nacos/" }] },
    scripting: { executeScript: async input => { if(input.func.name === "readTokenInPage") return [{result:{result:{token:"fixture"}}}]; inputs.push(input.args[0]); return [{ result: { result: { content: "fixture" } } }]; } },
  };
  t.after(() => { delete globalThis.chrome; });
  const handler = createToolHandler(definitions, () => ({ headers: async () => ({}) }));
  const tool = structuredClone(definitions[0].tools.find(tool => tool.name === "nacos_read_config"));
  tool.description = "本地编辑后的描述";
  tool.request.path = "/v1/cs/custom";
  await handler("list_sites");
  await handler("manage", { operation: "save_tool", siteId: "s", revision: localData.siteConfigs.default.s.revision, originalName: tool.name, tool });
  await handler("manage", { operation: "save_guide", siteId: "s", revision: localData.siteConfigs.default.s.revision, guide: "本地接口使用说明" });
  const listed = (await handler("call_tool",{name:"list_site_tools",arguments:{siteId:"s",q:tool.description}})).tools.find(item=>item.description.includes(tool.description));
  assert(listed);
  assert.equal((await handler("get_site_guide", { siteId: "s" })).guide, "本地接口使用说明");
  await handler("call_tool", { name: tool.name, arguments: { siteId: "s", dataId: "config.yml" } });
  assert.equal(inputs[0].request.path, "/v1/cs/custom");
  const original = structuredClone(definitions[0].tools.find(item => item.name === tool.name));
  await handler("manage", { operation: "save_tool", siteId: "s", revision: localData.siteConfigs.default.s.revision, originalName: tool.name, tool: original });
  await handler("call_tool", { name: tool.name, arguments: { siteId: "s", dataId: "config.yml" } });
  assert.equal(inputs[1].request.path, "/v1/cs/configs");
});
