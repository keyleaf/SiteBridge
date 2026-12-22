import test from "node:test";
import assert from "node:assert/strict";
import { createToolHandler } from "../extension/handlers.js";
import { managementTools } from "../shared/management-tools.js";

function harness(t, { permission = false, openFails = false } = {}) {
  const data = { sites: [] }, opened = [];
  let permissionChecks = 0, websiteExecutions = 0;
  const api = {
    runtime: { getURL: path => "chrome-extension://fixture/" + path },
    storage: { local: { get: async () => structuredClone(data), set: async value => Object.assign(data, structuredClone(value)) } },
    permissions: { contains: async () => { permissionChecks++; return permission; }, request: async () => { throw new Error("不能由 MCP 自动发起授权"); } },
    tabs: { create: async input => { if (openFails) throw new Error("fixture error"); opened.push(input.url); }, query: async () => [] },
    scripting: { executeScript: async () => { websiteExecutions++; throw new Error("不应访问网站"); } },
  };
  globalThis.chrome = api; t.after(() => { delete globalThis.chrome; });
  const stopped = [];
  const handler = createToolHandler([], () => ({ stop: async site => { stopped.push(site.id); } }));
  return { data, opened, stopped, handler, allow: () => { permission = true; }, counters: () => ({ permissionChecks, websiteExecutions }) };
}

test("无已有站点也能经 MCP 创建待授权记录，不申请权限、不访问网站", async t => {
  const h = harness(t);
  assert(managementTools.some(tool => tool.name === "create_site"));
  const result = await h.handler("create_site", { name: "测试", baseUrl: "https://new.test/app/" });
  assert.equal(result.nextStep, "analyze_site");
  assert.match(result.setupNotice, /登录 Token/);
  assert.match(result.setupNotice, /不执行业务修改/);
  assert.match(result.instruction, /save_site_tools.*guide/);
  assert.equal(result.setupScope.confirmationRequired, true);
  assert.equal(result.setupScope.executesBusinessChanges, false);
  assert.match(result.message, /授权/);
  assert.match(result.message, /继续分析并生成 MCP 工具/);
  assert.equal(result.created, true); assert.equal(result.pendingAuthorization, true); assert.equal(result.accessReady, false);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].enabled, false); assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].allowWrite, false); assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].baseUrl, "https://new.test/app");
  assert.equal(h.data.siteConfigs.default[result.siteId].tools.length, 0); assert.equal(h.data.siteConfigs.default[result.siteId].auth, null);
  assert.equal(h.opened.length, 1); assert.equal(h.opened[0], result.managementUrl);
  assert.equal((await h.handler("list_sites")).sites.length, 0);
  const context = await h.handler("call_tool", { name: "get_site_context", arguments: { siteId: result.siteId, sections:["auth","page","templates"] } });
  assert.equal(context.analysisMode, "offline"); assert.equal(context.page, null); assert.equal(context.capture, null);
  assert.equal(context.revision, result.revision);
  assert((await h.handler("list_tools")).tools.some(tool => tool.name === "save_site_tools"));
  await h.handler("call_tool", { name: "save_site_tools", arguments: { siteId: result.siteId, revision: context.revision,
    tools: [{ ...context.toolTemplate, description: "文档提供的查询接口，待验证" }], summary: "依据文档生成，待验证" } });
  assert.equal(h.data.siteConfigs.default[result.siteId].draft, undefined);
  assert.equal(h.data.siteConfigs.default[result.siteId].tools.length, 1);
  assert.equal(h.data.siteConfigs.default[result.siteId].tools[0].pendingVerification, undefined);
  assert.equal(h.data.siteConfigs.default[result.siteId].tools[0].enabled, true);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].enabled, false);
  await assert.rejects(h.handler("call_tool", { name: "save_site_tools", arguments: { siteId: result.siteId, revision: context.revision, tools: [] } }), /修订|更新|刷新|版本/);
  for (const name of ["site_request", "start_network_capture", "list_network_requests", "stop_network_capture"]) {
    await assert.rejects(h.handler("call_tool", { name, arguments: { siteId: result.siteId, ...(name === "site_request" ? { path: "/api/example" } : {}) } }), /未授权/);
  }
  h.data.siteItems.filter(item=>item.type==="site")[0].pendingAuthorization = false;
  assert.equal((await h.handler("call_tool", { name: "get_site_context", arguments: { siteId: result.siteId, sections:["auth","page","templates"] } })).analysisMode, "offline");
  await h.handler("call_tool", { name: "save_site_tools", arguments: { siteId: result.siteId, revision: 2, tools: [] } });
  assert.equal(h.counters().websiteExecutions, 0);
  await assert.rejects(h.handler("create_site", { name: "非法", baseUrl: "https://new.test", enabled: true }));
  await assert.rejects(h.handler("create_site", { name: "非法", baseUrl: "https://user:password@new.test" }));
  assert.equal(h.data.siteItems.filter(item=>item.type==="site").length, 1);
});

test("重复及并发创建不会覆盖已有配置，授权只能经管理页启用", async t => {
  const h = harness(t);
  const [first, second] = await Promise.all([
    h.handler("create_site", { name: "保留名称", baseUrl: "https://new.test", openAuthorizationPage: false }),
    h.handler("create_site", { name: "不得覆盖", baseUrl: "https://new.test/", openAuthorizationPage: false }),
  ]);
  assert.equal(first.siteId, second.siteId); assert.equal(h.data.siteItems.filter(item=>item.type==="site").length, 1); assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].name, "保留名称");
  assert.equal(h.opened.length, 0);
  await assert.rejects(h.handler("manage", { operation: "upsert_site", site: { id: first.siteId, name: "保留名称", baseUrl: "https://new.test", enabled: true, allowWrite: false } }), /未获得站点访问权限/);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].pendingAuthorization, true);
  h.allow();
  await h.handler("manage", { operation: "upsert_site", site: { id: first.siteId, name: "保留名称", baseUrl: "https://new.test", enabled: true, allowWrite: false } });
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].pendingAuthorization, false); assert.equal((await h.handler("list_sites")).sites.length, 1);
  const configBefore = structuredClone(h.data.siteConfigs);
  const duplicate = await h.handler("create_site", { name: "覆盖尝试", baseUrl: "https://new.test" });
  assert.match(duplicate.message, /访问权限已就绪/);
  assert.match(duplicate.message, /继续分析并生成 MCP 工具/);
  assert.equal(duplicate.created, false); assert.equal(duplicate.accessReady, true); assert.equal(h.opened.length, 0);
  assert.deepEqual(h.data.siteConfigs, configBefore);
  h.data.siteItems.filter(item=>item.type==="site")[0].enabled = false;
  const disabled = await h.handler("create_site", { name: "覆盖尝试", baseUrl: "https://new.test", openAuthorizationPage: false });
  assert.match(disabled.message, /站点目前已停用/);
  assert.equal(disabled.enabled, false); assert.equal(disabled.pendingAuthorization, false); assert.equal(disabled.needsUserAction, true);
});

test("打开确认页失败仍保留已创建站点并返回可用入口", async t => {
  const h = harness(t, { openFails: true });
  const result = await h.handler("create_site", { name: "测试", baseUrl: "https://new.test" });
  assert.equal(h.data.siteItems.filter(item=>item.type==="site").length, 1); assert.equal(result.authorizationPageOpened, false); assert(result.warning);
  assert(result.managementUrl.startsWith("chrome-extension://fixture/options.html#site/"));
});


test("删除核对 ID、名称和地址，只清理本站点并停止捕获；重复调用安全", async t => {
  const h = harness(t);
  const a = await h.handler("create_site", { name: "待删除", baseUrl: "https://new.test/a", openAuthorizationPage: false });
  const b = await h.handler("create_site", { name: "保留", baseUrl: "https://new.test/b", openAuthorizationPage: false });
  const expected = { siteId: a.siteId, name: a.name, baseUrl: a.baseUrl };
  await assert.rejects(h.handler("delete_site", { ...expected, name: b.name }), /不匹配/);
  await assert.rejects(h.handler("delete_site", { ...expected, baseUrl: b.baseUrl }), /不匹配/);
  await assert.rejects(h.handler("delete_site", { siteId: a.siteId }));
  assert.equal(h.stopped.length, 0); assert.equal(h.data.siteItems.filter(item=>item.type==="site").length, 2);
  const keep = structuredClone(h.data.siteConfigs.default[b.siteId]);
  const result = await h.handler("delete_site", { ...expected, baseUrl: a.baseUrl + "/" });
  assert.equal(result.deleted, true); assert.deepEqual(h.stopped, [a.siteId]);
  assert.deepEqual(h.data.siteItems.filter(item=>item.type==="site").map(site => site.id), [b.siteId]);
  assert.equal(h.data.siteConfigs.default[a.siteId], undefined); assert.equal(h.data.siteConfigPrevious,undefined);
  assert.deepEqual(h.data.siteConfigs.default[b.siteId], keep); assert.equal(h.data.siteConfigPrevious,undefined);
  assert.equal((await h.handler("delete_site", expected)).deleted, false);
  assert.equal(h.stopped.length, 1); assert.equal(h.counters().websiteExecutions, 0);
  assert.equal((await h.handler("delete_site", { siteId: "__builtin__", name: "内置站点", baseUrl: "https://new.test" })).deleted, false);
});

test("添加与分析分开，授权前分析被拒绝，授权后返回上下文", async t => {
  const h = harness(t);
  const result = await h.handler("create_site", { name: "分步", baseUrl: "https://step.test", openAuthorizationPage: false });
  assert.equal(result.nextStep, "analyze_site");
  assert.match(result.setupNotice, /登录 Token/);
  assert.match(result.setupNotice, /不执行业务修改/);
  assert.match(result.instruction, /save_site_tools.*guide/);
  assert.equal(result.setupScope.confirmationRequired, true);
  assert.equal(result.setupScope.executesBusinessChanges, false);
  assert.equal(h.data.siteConfigs.default[result.siteId].tools.length, 0);
  await assert.rejects(h.handler("call_tool", { name: "analyze_site", arguments: { siteId: result.siteId } }), /先完成站点授权/);
  h.allow();
  const analysis = await h.handler("call_tool", { name: "analyze_site", arguments: { siteId: result.siteId } });
  assert.match(analysis.instruction, /首批工具.*guide/);
  assert.match(analysis.instruction, /查询测试环境的构建日志/);
  const save = (await h.handler("list_tools")).tools.find(tool => tool.name === "save_site_tools");
  assert.equal(save.inputSchema.properties.guide.maxLength, 300);
  for (const guidance of [analysis.instruction, save.description, save.inputSchema.properties.guide.description]) {
    assert.match(guidance, /300 字/);
    assert.match(guidance, /业务关键词、常用别称和缩写/);
  }
  assert.equal(analysis.accessReady, true);
  assert.equal(analysis.toolCount,0);
  assert.equal(h.data.siteConfigs.default[result.siteId].tools.length, 0);
});

test("授权事件遗漏时读取列表会重新核对实际权限并启用待授权站点", async t => {
  const h = harness(t);
  const result = await h.handler("create_site", { name: "授权回归", baseUrl: "https://permission.test", openAuthorizationPage: false });
  assert.equal((await h.handler("list_sites")).sites.length, 0);
  h.allow();
  assert.equal((await h.handler("list_sites")).sites[0].siteId, result.siteId);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].pendingAuthorization, false);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].enabled, true);
  h.data.siteItems.filter(item=>item.type==="site")[0].enabled = false;
  assert.equal((await h.handler("list_sites")).sites.length, 0);
});

test("已授权但页面不可读取时返回本地上下文，仍可保存工具", async t => {
  const h = harness(t);
  const result = await h.handler("create_site", { name: "页面异常", baseUrl: "https://missing-tab.test", openAuthorizationPage: false });
  h.allow();
  const context = await h.handler("call_tool", { name: "get_site_context", arguments: { siteId: result.siteId, sections:["auth","page","templates"] } });
  assert.equal(context.accessReady, true);
  assert.equal(context.page, null);
  assert(context.contextError);
  const saved = await h.handler("call_tool", { name: "save_site_tools", arguments: {
    siteId: result.siteId, revision: context.revision, tools: [context.toolTemplate],
  } });
  assert.equal(saved.revision, context.revision + 1);
  assert.equal(h.data.siteConfigs.default[result.siteId].tools.length, 1);
});
