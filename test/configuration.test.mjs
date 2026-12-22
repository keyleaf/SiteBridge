import test from "node:test";
import assert from "node:assert/strict";
import { fixture as sampleConfig } from "./site-fixture.mjs";
import { createToolHandler } from "../extension/handlers.js";

test("同一个执行器即时使用编辑后的工具说明、请求映射和站点说明", async t => {
  const localData = { siteConfigs: { s: structuredClone(sampleConfig) }, sites: [{ id: "s", name: "test", enabled: true, baseUrl: "https://site.test/nacos" }] };
  localData.siteConfigs.s.source = { kind: "legacy", packageId: "nacos", packageVersion: "0.2.0" };
  const inputs = [];
  globalThis.chrome = {
    storage: { local: { get: async () => structuredClone(localData), set: async values => Object.assign(localData, structuredClone(values)) } },
    permissions: { contains: async () => true },
    tabs: { query: async () => [{ id: 1, url: "https://site.test/nacos/" }] },
    scripting: { executeScript: async input => { if(input.func.name === "readTokenInPage") return [{result:{result:{token:"fixture"}}}]; inputs.push(input.args[0]); return [{ result: { result: { content: "fixture" } } }]; } },
  };
  t.after(() => { delete globalThis.chrome; });
  const handler = createToolHandler(() => ({ headers: async () => ({}) }));
  const tool = structuredClone(sampleConfig.tools.find(tool => tool.name === "nacos_read_config"));
  tool.description = "本地编辑后的描述";
  tool.request.path = "/v1/cs/custom";
  await handler("list_sites");
  await handler("manage", { operation: "save_tool", siteId: "s", revision: localData.siteConfigs.default.s.revision, originalName: tool.name, tool });
  await handler("manage", { operation: "save_guide", siteId: "s", revision: localData.siteConfigs.default.s.revision, guide: "本地接口使用说明" });
  const listed = (await handler("call_tool",{name:"list_site_tools",arguments:{siteId:"s",q:tool.description}})).tools.find(item=>item.description.includes(tool.description));
  assert(listed);
  assert.equal((await handler("get_site_guide", { siteId: "s" })).guide, "本地接口使用说明");
  await handler("call_tool", { name: "call_site_tool", arguments: { siteId: "s", name: tool.name, arguments: { dataId: "config.yml" } } });
  assert.equal(inputs[0].request.path, "/v1/cs/custom");
  const original = structuredClone(sampleConfig.tools.find(item => item.name === tool.name));
  await handler("manage", { operation: "save_tool", siteId: "s", revision: localData.siteConfigs.default.s.revision, originalName: tool.name, tool: original });
  await handler("call_tool", { name: "call_site_tool", arguments: { siteId: "s", name: tool.name, arguments: { dataId: "config.yml" } } });
  assert.equal(inputs[1].request.path, "/v1/cs/configs");
});
