import test from "node:test";
import assert from "node:assert/strict";
import definitions from "../extension/packages.generated.js";
import { createSiteStore } from "../extension/site-store.js";
import { createToolHandler } from "../extension/handlers.js";
import { describeSiteTool, publicToolName, cleanToolNotes, newSiteConfig } from "../shared/sites.js";

const site = (id, packageId = "nacos") => ({ id, name: id, baseUrl: "https://" + id + ".test/nacos", packageId, enabled: true, allowWrite: false });
function harness(sites = [site("a"), site("b")]) {
  const data = { sites }, calls = [];
  let permitted = true;
  const api = {
    storage: { local: { get: async () => structuredClone(data), set: async values => { calls.push(structuredClone(values)); Object.assign(data, structuredClone(values)); }, remove:async keys=>{for(const key of keys)delete data[key];} } },
    permissions: { contains: async () => permitted },
    tabs: { query: async () => (data.siteItems?.filter(x=>x.type==="site")||data.sites).map((s, i) => ({ id: i + 1, url: s.baseUrl + "/", active: i === 0 })) },
    scripting: { executeScript: async () => [{ result: { result: { title: "Fixture", content: "ok" } } }] },
  };
  const store = createSiteStore(() => api, definitions);
  return { data, api, store, calls, revoke: () => { permitted = false; } };
}
test("迁移保留实际覆盖与认证规则，同包站点形成独立副本且迁移可重复", async () => {
  const h = harness();
  h.data.packageOverrides = { nacos: { guide: "用户现有说明", tools: structuredClone(definitions[0].tools) } };
  h.data.packageOverrides.nacos.tools[0].description = "用户本地修改";
  const state = await h.store.load();
  assert.equal(state.configs.a.guide, "用户现有说明");
  assert.equal(state.configs.a.tools[0].description, "用户本地修改");
  assert.equal(state.configs.a.auth.target.name, "accessToken");
  assert.equal(state.configs.a.namespace, undefined);
  assert.equal(state.configs.b.namespace, undefined);
  assert(h.data.legacyMigrationBackup.packageOverrides.nacos);
  assert.equal(h.calls.length, 2);
  await h.store.load();
  assert.equal(h.calls.length, 2);
  const tool = { ...state.configs.a.tools[0], description: "只改 A" };
  await h.store.saveTool("a", 1, tool.name, tool);
  const current = await h.store.load();
  assert.equal(current.configs.b.tools[0].description, "用户本地修改");
  assert.equal(current.configs.a.tools[0].description, "只改 A");
  assert.equal(current.configs.b.revision, 1);
  await assert.rejects(h.store.saveGuide("a", 1, "过期编辑"), /已更新/);
  const restarted = createSiteStore(() => h.api, definitions);
  assert.equal((await restarted.load()).configs.a.tools[0].description, "只改 A");
});
test("非法旧定义不产生半迁移，新站点不继承 Nacos 工具", async () => {
  const h = harness(); h.data.packageOverrides = { nacos: { tools: [{ name: "invalid" }] } };
  await assert.rejects(h.store.load());
  assert.deepEqual(h.data.siteConfigs.default, {}); assert.equal(h.data.legacyMigrationBackup, undefined);
  delete h.data.packageOverrides;
  const newInput = { id: "new", name: "新网站", baseUrl: "https://new.test", enabled: true, allowWrite: false };
  await h.store.upsert(newInput);
  const state = await h.store.load();
  assert.equal(state.configs.new.tools.length, 0); assert.equal(state.configs.new.auth, null);
  assert.equal(state.configs.new.source.kind, "manual");
});
test("AI 工具直接显示为启用且待验证，冲突和非法请求不覆盖现有配置", async () => {
  const h = harness([site("a", "__generic__")]);
  const config = (await h.store.load()).configs.a;
  const tool = structuredClone(definitions[0].tools[0]); tool.name = "read_config";
  await h.store.saveDraft("a", config.revision, { tools: [tool], guide: "AI 说明", summary: "实际接口已观察" });
  let current = (await h.store.load()).configs.a;
  assert.equal(current.tools.length, 1); assert.equal(current.tools[0].pendingVerification, undefined);
  assert.equal(current.tools[0].enabled, true); assert.equal(current.guide, "AI 说明"); assert.equal(current.draft, undefined);
  const before = structuredClone(h.data.siteConfigs);
  const invalid = structuredClone(tool); invalid.request.path = "/../admin";
  await assert.rejects(h.store.saveTool("a", 2, tool.name, invalid));
  await assert.rejects(h.store.saveDraft("a", 2, { tools: [tool], guide: "不覆盖说明", summary: "重名" }), /重名/);
  await assert.rejects(h.store.saveDraft("a", 2, { tools: [invalid], guide: "", summary: "非法" }));
  assert.deepEqual(h.data.siteConfigs, before);
  await h.store.saveTool("a", 2, tool.name, { ...current.tools[0], enabled: true });
  current = (await h.store.load()).configs.a;
  assert.equal(current.tools[0].enabled, true); assert.equal(current.tools[0].pendingVerification, undefined);
});
test("旧草稿自动迁入列表，重名保留原工具且重启不重复迁移", async () => {
  const h = harness([site("a", "__generic__")]);
  await h.store.load();
  const tool = { ...structuredClone(definitions[0].tools[0]), enabled: true };
  h.data.siteConfigs.default.a.tools = [tool];
  h.data.siteConfigs.default.a.draft = { tools: [tool], guide: "旧说明", summary: "旧草稿", createdAt: new Date().toISOString() };
  const old = structuredClone(h.data.siteConfigs.default.a);
  let config = (await h.store.load()).configs.a;
  assert.equal(config.tools.length, 2); assert.deepEqual(config.tools[0], tool);
  assert.equal(config.tools[1].name, tool.name + "_ai_1"); assert.equal(config.tools[1].pendingVerification, undefined); assert.equal(config.tools[1].enabled, false);
  assert.equal(config.draft, undefined); assert.equal(config.guide, "旧说明");
  assert.equal(h.data.siteConfigPrevious,undefined);
  const migrated = structuredClone(config);
  config = (await createSiteStore(() => h.api, definitions).load()).configs.a;
  assert.deepEqual(config, migrated);
});
test("站点工具标识稳定且调用隔离，删除和停用后旧工具无法执行", async t => {
  const h = harness(); globalThis.chrome = h.api; t.after(() => { delete globalThis.chrome; });
  const recorder = { headers: async () => ({}), stop: async () => ({}) };
  const handler = createToolHandler(definitions, () => recorder);
  const workspace = await handler("manage", { operation: "workspace" });
  const a = workspace.configs.a, b = workspace.configs.b;
  const name = publicToolName("a", a.tools[1].name);
  assert.notEqual(name, publicToolName("b", b.tools[1].name));
  await assert.rejects(handler("call_tool", { name, arguments: { siteId: "b" } }), /不属于/);
  await handler("manage", { operation: "delete_tool", siteId: "a", revision: 1, name: a.tools[0].name });
  const after = await handler("manage", { operation: "workspace" });
  assert.equal(publicToolName("a", a.tools[1].name), name);
  await handler("manage", { operation: "save_tool", siteId: "a", revision: 2, originalName: a.tools[1].name, tool: { ...a.tools[1], enabled: false } });
  await assert.rejects(handler("call_tool", { name, arguments: { siteId: "a" } }), /已停用/);
  await assert.rejects(handler("get_site_guide", { packageId: "nacos" }));
  await handler("manage", { operation: "delete_site", siteId: "a" });
  assert.equal(h.data.siteConfigs.default.a, undefined);
  await assert.rejects(handler("call_tool", { name, arguments: { siteId: "a" } }), /未授权/);
});
test("地址变更清除旧认证、停用工具并阻止恢复旧地址配置；撤权不影响停用站点", async () => {
  const h = harness([site("a")]);
  await h.store.load(); await h.store.saveGuide("a", 1, "更新说明");
  const input = { id: "a", name: "a", baseUrl: "https://changed.test", enabled: true, allowWrite: false };
  await h.store.upsert(input);
  const config = (await h.store.load()).configs.a;
  assert.equal(config.auth, null); assert(config.tools.every(t => !t.enabled));
  h.revoke();
  await h.store.upsert({ ...input, enabled: false });
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].enabled, false);
});
test("AI 上下文和草稿工具绑定网站与修订，不触发业务写入", async t => {
  const h = harness([site("a", "__generic__")]); globalThis.chrome = h.api; t.after(() => { delete globalThis.chrome; });
  h.api.runtime = { getURL: path => "chrome-extension://fixture/" + path };
  let scripts = 0;
  h.api.scripting.executeScript = async () => { scripts++; return [{ result: { result: { title: "目标站点", documentationLinks: [] } } }]; };
  const recorder = { list: async () => ({ active: false, requests: [] }) };
  const handler = createToolHandler(definitions, () => recorder);
  const context = await handler("call_tool", { name: "get_site_context", arguments: { siteId: "a", sections:["page"] } });
  assert.equal(context.page.title, "目标站点"); assert.equal(context.revision, 1);
  const tool = structuredClone(definitions[0].tools[0]); tool.name = "read_config";
  await handler("call_tool", { name: "save_site_tools", arguments: { siteId: "a", revision: 1, tools: [tool], guide: "说明" } });
  assert.equal(scripts, 1); assert.equal(h.data.siteConfigs.default.a.tools.length, 1); assert.equal(h.data.siteConfigs.default.a.tools[0].pendingVerification, undefined); assert.equal(h.data.siteConfigs.default.a.tools[0].enabled, true); assert.equal(h.data.siteConfigs.default.a.draft, undefined);
  await assert.rejects(handler("call_tool", { name: "save_site_tools", arguments: { siteId: "a", revision: 1, tools: [tool] } }), /已更新/);
});

test("排序保存并跨实例保留，拒绝过期与重复列表，不覆盖网站配置和最新基本信息", async () => {
  const h = harness([site("a"), site("b"), site("c")]);
  const original = await h.store.load();
  await h.store.reorder(["c", "a", "b"]);
  assert.deepEqual(h.data.siteItems.filter(item=>item.type==="site").map(site => site.id), ["c", "a", "b"]);
  assert.deepEqual(h.data.siteConfigs.default, original.configs);
  h.data.siteItems.filter(item=>item.type==="site")[0].name = "其他窗口更新的名称";
  const restarted = createSiteStore(() => h.api, definitions);
  assert.deepEqual((await restarted.load()).sites.map(site => site.id), ["c", "a", "b"]);
  await restarted.reorder(["a", "b", "c"]);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[2].name, "其他窗口更新的名称");
  for (const ids of [["a", "a", "c"], ["a", "b"], ["a", "b", "missing"], ["a", "b", "c", "builtin"]]) {
    const before = structuredClone(h.data.siteItems.filter(item=>item.type==="site"));
    await assert.rejects(restarted.reorder(ids), /排序无效/);
    assert.deepEqual(h.data.siteItems.filter(item=>item.type==="site"), before);
  }
  await restarted.upsert({ id: "d", name: "新增", baseUrl: "https://d.test", enabled: true, allowWrite: false });
  await assert.rejects(restarted.reorder(["c", "b", "a"]), /站点列表已变化/);
  assert.deepEqual(h.data.siteItems.filter(item=>item.type==="site").map(site => site.id), ["a", "b", "c", "d"]);
});

test("旧验证字段自动清理，启用和停用状态均保留", async () => {
  const h = harness([site("a", "__generic__")]);
  await h.store.load();
  const tool = structuredClone(definitions[0].tools[0]);
  h.data.siteConfigs.default.a.tools = [
    { ...tool, name: "enabled_tool", enabled: true, pendingVerification: true, annotations: { readOnlyHint: true } },
    { ...tool, name: "disabled_tool", enabled: false, pendingVerification: false },
  ];
  const config = (await h.store.load()).configs.a;
  assert.equal(config.tools[0].enabled, true);
  assert.equal(config.tools[1].enabled, false);
  assert(config.tools.every(tool => !("pendingVerification" in tool)));
  assert(h.data.siteConfigs.default.a.tools.every(tool => !("pendingVerification" in tool) && !("annotations" in tool)));
});

test("认证规则可独立保存且非法更新不影响现有配置，备注不进入 MCP 定义", async () => {
  const h = harness([site("a", "__generic__")]);
  await h.store.load();
  const auth = structuredClone(definitions[0].auth);
  const tool = { ...structuredClone(definitions[0].tools[0]), notes: "仅适用于 Nacos 2.x" };
  await h.store.saveDraft("a", 1, { tools: [tool], auth, guide: "", summary: "认证及备注" });
  let config = (await h.store.load()).configs.a;
  assert.deepEqual(config.auth, auth);
  assert.equal(config.tools[0].notes, tool.notes);
  assert(!JSON.stringify(describeSiteTool(site("a"), config, config.tools[0])).includes(tool.notes));
  const before = structuredClone(h.data.siteConfigs);
  await assert.rejects(h.store.saveDraft("a", 2, { tools: [], auth: { ...auth, source: {...auth.source, key:"[", match:"pattern"} }, guide: "", summary: "" }));
  assert.deepEqual(h.data.siteConfigs, before);
  await h.store.saveDraft("a", 2, { tools: [], auth: null, guide: "", summary: "清除规则" });
  config = (await h.store.load()).configs.a;
  assert.equal(config.auth, null);
  assert.equal(config.tools[0].notes, tool.notes);
});

test("认证管理入口支持保存清除并检查修订和规则格式", async t => {
  const h = harness([site("a", "__generic__")]);
  globalThis.chrome = h.api;
  t.after(() => { delete globalThis.chrome; });
  const handler = createToolHandler(definitions);
  await handler("manage", { operation: "workspace" });
  const auth = structuredClone(definitions[0].auth);
  await handler("manage", { operation: "save_auth", siteId: "a", revision: 1, auth });
  assert.deepEqual(h.data.siteConfigs.default.a.auth, auth);
  await assert.rejects(handler("manage", { operation: "save_auth", siteId: "a", revision: 1, auth: null }), /已更新/);
  await assert.rejects(handler("manage", { operation: "save_auth", siteId: "a", revision: 2, auth: { ...auth, source: {...auth.source, key:"[", match:"pattern"} } }));
  assert.deepEqual(h.data.siteConfigs.default.a.auth, auth);
  await handler("manage", { operation: "save_auth", siteId: "a", revision: 2, auth: null });
  assert.equal(h.data.siteConfigs.default.a.auth, null);
});

test("清理旧分析进度、配置历史及快照，保存仅保留当前配置", async () => {
  const h = harness([site("a", "__generic__")]);
  await h.store.load();
  const config = h.data.siteConfigs.default.a;
  config.analysis = { modules: [{ id: "wrong", status: "completed" }] };
  config.guide = "用户说明";
  h.data.siteConfigPrevious = {default:{a:structuredClone(config)}};
  config.history = [{ time: new Date().toISOString(), type: "analysis", summary: "错误分析结论" }];
  const loaded = (await h.store.load()).configs.a;
  assert.equal(loaded.analysis, undefined);
  assert.equal(h.data.siteConfigs.default.a.analysis, undefined);
  assert.equal(loaded.guide, "用户说明");
  assert.equal(loaded.history, undefined);
  assert.equal(h.data.siteConfigs.default.a.history, undefined);
  assert.equal(h.data.siteConfigPrevious, undefined);
  const tool = { ...structuredClone(definitions[0].tools[0]), notes: "可修改备注" };
  await h.store.saveDraft("a", 1, { tools: [tool], summary: "错误覆盖结论" });
  assert.equal(h.data.siteConfigs.default.a.guide, "用户说明");
  assert.equal(h.data.siteConfigs.default.a.tools[0].notes, "可修改备注");
  assert.equal(h.data.siteConfigs.default.a.history, undefined);
  await h.store.saveDraft("a", 2, { tools: [], guide: "AI 更新说明", summary: "" });
  assert.equal(h.data.siteConfigs.default.a.guide, "AI 更新说明");
  await h.store.saveDraft("a", 3, { tools: [], guide: "", summary: "" });
  assert.equal(h.data.siteConfigs.default.a.guide, "");
  assert.equal(h.data.siteConfigs.default.a.analysis, undefined);
});


test("MCP 更新现有工具保留启停备注，不重复新增，冲突及过期修订不修改配置", async t => {
  const h = harness([site("a", "__generic__"), site("b", "__generic__")]);
  h.api.runtime = {getURL:path=>"chrome-extension://fixture/"+path};
  h.api.scripting.executeScript = async () => { throw new Error("更新工具不应请求网站"); };
  globalThis.chrome = h.api; t.after(() => { delete globalThis.chrome; });
  const handler = createToolHandler(definitions);
  await handler("manage", {operation:"workspace"});
  const code = "function main(){return {items:[1,2,3,4,5]};}";
  const tool = {name:"hot_list",description:"热搜",inputSchema:{type:"object",properties:{},required:[],additionalProperties:false},execution:{type:"javascript",code},enabled:false,notes:"用户备注"};
  await handler("manage", {operation:"save_tool",siteId:"a",revision:1,tool});
  const originalName = publicToolName("a","hot_list");
  h.revoke();
  assert((await handler("list_tools")).tools.some(tool=>tool.name==="update_site_tool"));
  const {enabled,notes,...replacement} = structuredClone(tool);
  replacement.description = "前五条热搜";
  const result = await handler("call_tool", {name:"update_site_tool",arguments:{siteId:"a",revision:2,name:"hot_list",tool:replacement}});
  assert.equal(result.mcpName,originalName);
  assert.equal(h.data.siteConfigs.default.a.tools.length,1);
  assert.equal(h.data.siteConfigs.default.a.tools[0].enabled,false);
  assert.equal(h.data.siteConfigs.default.a.tools[0].notes,"用户备注");
  const snapshot = structuredClone(h.data.siteConfigs);
  for (const args of [
    {siteId:"a",revision:2,name:"hot_list",tool:replacement},
    {siteId:"b",revision:1,name:"hot_list",tool:replacement},
    {siteId:"a",revision:3,name:"missing",tool:replacement},
    {siteId:"a",revision:3,name:"hot_list",tool:{...replacement,execution:{...replacement.execution,code:""}}},
  ]) await assert.rejects(handler("call_tool",{name:"update_site_tool",arguments:args}));
  assert.deepEqual(h.data.siteConfigs,snapshot);
  await handler("manage",{operation:"save_tool",siteId:"a",revision:3,tool:{...tool,name:"other"}});
  await assert.rejects(handler("call_tool",{name:"update_site_tool",arguments:{siteId:"a",revision:4,name:"hot_list",tool:{...replacement,name:"other"}}}),/存在/);
  await handler("call_tool",{name:"update_site_tool",arguments:{siteId:"a",revision:4,name:"hot_list",tool:{...replacement,enabled:true,notes:""}}});
  assert.equal(h.data.siteConfigs.default.a.tools[0].enabled,true); assert.equal(h.data.siteConfigs.default.a.tools[0].notes,"");
  assert((await handler("list_tools")).tools.some(tool=>tool.name==="update_site_tool"));
});


test("MCP 名称直接使用 siteId，清理独立命名空间且不接受旧名称", async t => {
  const id = "0369e0af-e5a2-4033-866e-bc1f103dd94c";
  const otherId = "1369e0af-e5a2-4033-866e-bc1f103dd94c";
  const h = harness([{...site(id,"__generic__"),baseUrl:"https://baidu.test"}]);
  globalThis.chrome=h.api; t.after(()=>{delete globalThis.chrome;});
  await h.store.load();
  const tool = {...structuredClone(definitions[0].tools[1]),name:"get_homepage_hot_searches"};
  await h.store.saveTool(id,1,undefined,tool);
  const current=h.data.siteConfigs.default[id];
  current.namespace="8194481423cc4523bf1e00c8e0d45ee6";
  const handler=createToolHandler(definitions,()=>({headers:async()=>({})}));
  const listed=await handler("list_tools");
  const expected=publicToolName(id,tool.name);
  assert(expected.startsWith("s_0369e0afe5a24033866ebc1f103dd94c_"));
  assert(expected.length<=64);
  assert.notEqual(expected,publicToolName(otherId,tool.name));
  assert.notEqual(publicToolName("a-b",tool.name),publicToolName("ab",tool.name));
  assert(!listed.tools.some(tool=>tool.name===expected));
  assert.equal(h.data.siteConfigs.default[id].namespace,undefined);
  assert.equal(h.data.siteConfigPrevious,undefined);
  assert.equal(h.data.siteConfigs.default[id].tools[0].name,tool.name);
  const old=expected.replace("0369e0afe5a24033866ebc1f103dd94c","8194481423cc4523bf1e00c8e0d45ee6");
  await assert.rejects(handler("call_tool",{name:old,arguments:{siteId:id}}),/不存在|不属于/);
  assert.equal(h.data.siteConfigs.default[id].namespace,undefined);
  assert.equal(publicToolName(id,tool.name),expected);
});


test("基本信息与网站说明一起保存，过期修订或非法说明不部分覆盖", async t => {
  const h=harness([site("a","__generic__")]); globalThis.chrome=h.api; t.after(()=>{delete globalThis.chrome;});
  h.api.runtime = { getURL: path => "chrome-extension://fixture/" + path };
  const handler=createToolHandler(definitions); await handler("manage",{operation:"workspace"});
  const original={id:"a",name:"a",baseUrl:h.data.siteItems.filter(item=>item.type==="site")[0].baseUrl,enabled:true,allowWrite:false};
  const save=(revision,guide,name="new name")=>handler("manage",{operation:"upsert_site",site:{...original,name},revision,guide});
  await save(1,"网站用途与约定");
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].name,"new name"); assert.equal(h.data.siteConfigs.default.a.guide,"网站用途与约定");
  assert.equal(h.data.siteConfigs.default.a.revision,2); assert.equal(h.data.siteConfigPrevious,undefined);
  const snapshot=structuredClone(h.data);
  await assert.rejects(save(1,"旧说明","不应保存"),/更新/); assert.deepEqual(h.data,snapshot);
  await assert.rejects(save(2,"字".repeat(301),"不应保存")); assert.deepEqual(h.data,snapshot);
  const write = guide => handler("call_tool", {name:"save_site_tools", arguments:{siteId:"a",revision:2,tools:[],guide}});
  await assert.rejects(write("字".repeat(301)));
  await assert.rejects(handler("manage",{operation:"save_guide",siteId:"a",revision:2,guide:"字".repeat(301)}));
  assert.deepEqual(h.data,snapshot);
  await write("字".repeat(300));
  assert.equal((await handler("list_sites",{})).sites[0].purpose,"字".repeat(300));
  await save(3,""); assert.equal(h.data.siteConfigs.default.a.guide,"");
});

test("清理过时的验证备注时保留稳定使用条件", () => {
  assert.equal(cleanToolNotes("尚未通过 MCP 实际调用。需要管理员权限。"), "需要管理员权限");
  assert.equal(cleanToolNotes("根据 Nacos 2.2.3 文档生成，尚未在此环境调用实测。"), "根据 Nacos 2.2.3 文档生成");
  assert.equal(cleanToolNotes("Bridge 调用尚未实测。"), "");
  assert.equal(cleanToolNotes("未通过审批时不要发布配置"), "未通过审批时不要发布配置");
});

test("固定目录始终发布，离线可查配置且固定调用遵守站点和工具启停", async t => {
  const h=harness([site("a","__generic__")]); globalThis.chrome=h.api; t.after(()=>{delete globalThis.chrome;});
  const handler=createToolHandler(definitions);
  await handler("manage",{operation:"workspace"});
  const tool={...structuredClone(definitions[0].tools[0]),name:"get_value",enabled:false};
  await h.store.saveTool("a",1,undefined,tool);
  const call=(name,args={siteId:"a"})=>handler("call_tool",{name,arguments:args});
  assert.equal((await call("list_site_tools")).tools[0].name,"get_value");
  await assert.rejects(call("call_site_tool",{siteId:"a",name:"get_value"}),/停用/);
  h.revoke();
  const catalog=await call("list_site_tools"); assert.equal(catalog.accessReady,false); assert.equal(catalog.tools.length,1);
  const names=(await handler("list_tools")).tools.map(tool=>tool.name);
  for(const name of ["list_site_tools","call_site_tool","site_request"]) assert(names.includes(name));
  await assert.rejects(call("call_site_tool",{siteId:"a",name:"get_value"}),/未授权/);
  assert.equal((await call("list_site_tools")).tools.length,1);
});

test("千级工具按站点分页检索，定义按需读取，概览不触发页面读取或返回全量", async t=>{
  const h=harness([site("a","__generic__"),site("b","__generic__"),site("c","__generic__")]);
  globalThis.chrome=h.api; t.after(()=>{delete globalThis.chrome;});
  let pageReads=0; h.api.scripting.executeScript=async()=>{pageReads++;throw new Error("不应读取页面");};
  const tools=Array.from({length:1001},(_,i)=>({...structuredClone(definitions[0].tools[0]),name:"query_"+i,description:"读取第"+i+"项",enabled:true}));
  h.data.siteConfigs={a:newSiteConfig({tools}),b:newSiteConfig({guide:"支付服务"}),c:newSiteConfig()};
  const handler=createToolHandler(definitions),call=(name,args={})=>handler("call_tool",{name,arguments:{siteId:"a",...args}});
  const before=(await handler("list_tools")).tools.map(tool=>tool.name);
  assert(before.includes("get_site_tool"));assert(!before.some(name=>name.startsWith("s_a_")));
  const sites=await handler("list_sites",{limit:1}); assert.equal(sites.total,3); assert.equal(sites.hasMore,true); assert.equal(sites.sites.length,1);assert.equal(sites.sites[0].tools,undefined);
  assert.equal((await handler("list_sites",{q:"支付"})).sites[0].siteId,"b");
  const page=await call("list_site_tools");assert.equal(page.total,1001);assert.equal(page.tools.length,20);assert(page.hasMore);assert.equal(page.tools[0].inputSchema,undefined);
  const next=await call("list_site_tools",{offset:20,limit:50});assert.equal(next.tools[0].name,"query_20");assert.equal(next.tools.length,50);
  assert.equal((await call("list_site_tools",{q:"query_1000"})).tools.length,1);
  assert.equal((await call("list_site_tools",{offset:1001})).hasMore,false);
  await assert.rejects(call("list_site_tools",{limit:100}));
  const single=await call("get_site_tool",{name:"query_1000"});assert.equal(single.tool.name,"query_1000");assert(single.tool.inputSchema);
  await assert.rejects(call("get_site_tool",{name:"missing"}),/不存在/);
  const overview=await call("get_site_context");assert.equal(overview.toolCount,1001);
  for(const key of ["tools","publishedTools","guide","auth","page","capture","toolTemplate","scriptTemplate"]) assert.equal(overview[key],undefined);
  assert.equal(pageReads,0);assert(JSON.stringify(overview).length<2500);
  assert.deepEqual((await handler("list_tools")).tools.map(tool=>tool.name),before);
});

test("加载与历史恢复清理已移除的请求方式配置",async()=>{
  const h=harness([site("a","__generic__")]);await h.store.load();
  h.data.siteConfigs.default.a.requestMode="page";
  const loaded=await h.store.load();assert.equal(loaded.configs.a.requestMode,undefined);
  assert.equal(h.data.siteConfigs.default.a.requestMode,undefined);assert.equal(h.data.siteConfigPrevious,undefined);
});
