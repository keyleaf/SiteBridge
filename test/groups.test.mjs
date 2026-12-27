import test from "node:test";
import assert from "node:assert/strict";
import { fixture as sampleConfig } from "./site-fixture.mjs";
import { createSiteStore } from "../extension/site-store.js";
import { createToolHandler } from "../extension/handlers.js";

function harness(t) {
  const data = { siteItems: [] }, stopped = [];
  let granted = false;
  const api = {
    runtime: { getURL: path => "chrome-extension://fixture/" + path },
    storage: { local: { get: async () => structuredClone(data), set: async values => Object.assign(data, structuredClone(values)), remove:async keys=>{for(const key of [].concat(keys))delete data[key];} } },
    permissions: { contains: async () => granted },
    tabs: { query: async () => [] },
  };
  globalThis.chrome = api;
  t.after(() => { delete globalThis.chrome; });
  return { data, stopped, store: createSiteStore(() => api), handler: createToolHandler(() => ({ stop: async site => { stopped.push(site.id); } })), grant: () => { granted = true; } };
}

test("分组新增、重命名与排序校验；旧站点默认为未分组", async t => {
  const h = harness(t);
  h.data.siteItems.push({ type:"site",parentId:"",workspaceId:"default",id: "legacy", name: "旧站点", baseUrl: "https://legacy.test", enabled: false, allowWrite: false });
  const initial = await h.store.load();
  assert.deepEqual(initial.groups, []);
  assert.equal(initial.sites[0].groupId, "");
  const [a, b] = await Promise.all([h.store.saveGroup({ name: " 测试环境 " }), h.store.saveGroup({ name: "生产环境" })]);
  assert.equal(a.name, "测试环境");
  await assert.rejects(h.store.saveGroup({ name: "测试环境" }), /已存在/);
  await h.store.saveGroup({ name: "未分组" }).then(g => h.store.deleteGroup(g.id));
  await assert.rejects(h.store.saveGroup({ name: "  " }));
  await assert.rejects(h.store.saveGroup({ id: "missing", name: "不存在" }), /已删除/);
  await h.store.saveGroup({ id: a.id, name: "IAP 测试" });
  await h.store.reorderGroups([b.id, a.id]);
  const before = structuredClone(h.data.siteItems.filter(item=>item.type==="group"));
  await assert.rejects(h.store.reorderGroups([a.id, a.id]));
  await assert.rejects(h.store.reorderGroups([a.id]));
  assert.deepEqual(h.data.siteItems.filter(item=>item.type==="group"), before);
  assert.deepEqual(before.map(group => group.name), ["生产环境", "IAP 测试"]);
});

test("站点归组与删除分组保留工具、认证、启用状态与配置历史", async t => {
  const h = harness(t);
  const a = await h.store.saveGroup({ name: "开发" }), b = await h.store.saveGroup({ name: "测试" });
  const { site } = await h.store.createPending({ name: "Nacos", baseUrl: "https://nacos.test", groupId: a.id });
  assert.equal(site.enabled, false);
  const duplicate = await h.store.createPending({ name: "不覆盖", baseUrl: site.baseUrl, groupId: b.id });
  assert.equal(duplicate.site.groupId, a.id);
  await assert.rejects(h.store.createPending({ name: "非法分组", baseUrl: "https://invalid.test", groupId: "missing" }));
  h.grant();
  const { pendingAuthorization, ...input } = site;
  await h.store.upsert({ ...input, enabled: true });
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].parentId, a.id);
  const { parentId, ...withoutGroup } = h.data.siteItems.filter(item=>item.type==="site")[0];
  delete withoutGroup.pendingAuthorization;delete withoutGroup.type;
  await h.store.upsert(withoutGroup);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].parentId, a.id);
  h.data.siteCredentials.default = { [site.id]: { value: "fixture-only", baseUrl: site.baseUrl } };
  const configs = structuredClone(h.data.siteConfigs), credentials = structuredClone(h.data.siteCredentials), previous = structuredClone(h.data.siteConfigPrevious);
  await h.store.upsert({ ...withoutGroup, groupId: b.id });
  const result = await h.store.deleteGroup(b.id);
  assert.equal(result.movedCount, 1);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].parentId, "");
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].enabled, true);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].pendingAuthorization, false);
  assert.deepEqual(h.data.siteConfigs, configs);
  assert.deepEqual(h.data.siteCredentials, credentials);
  assert.equal(h.data.siteConfigPrevious,undefined);
  await assert.rejects(h.store.deleteGroup(""), /不能删除/);
});

test("固定 MCP 分组列表和站点筛选分页，分组不授予站点访问权限", async t => {
  const h = harness(t);
  const group = await h.handler("manage", { operation: "save_group", group: { name: "IAP 测试" } });
  const a = await h.handler("create_site", { name: "Nacos", baseUrl: "https://nacos.test", groupId: group.id, openAuthorizationPage: false });
  await h.handler("create_site", { name: "Jenkins", baseUrl: "https://jenkins.test", openAuthorizationPage: false });
  assert.equal((await h.handler("list_sites", { groupId: group.id })).total, 0);
  const pending = await h.handler("list_groups", { q: "IAP" });
  assert.equal(pending.groups[0].siteCount, 1);
  assert.equal(pending.groups[0].authorizedSiteCount, 0);
  h.grant();
  const filtered = await h.handler("list_sites", { groupId: group.id });
  assert.equal(filtered.total, 1);
  assert.equal(filtered.sites[0].siteId, a.siteId);
  assert.equal(filtered.sites[0].groupName, "IAP 测试");
  assert.equal((await h.handler("list_sites", { q: "IAP" })).total, 1);
  assert.equal((await h.handler("list_sites", { groupId: "" })).sites[0].name, "Jenkins");
  const first = await h.handler("list_groups", { limit: 1 });
  assert.equal(first.total, 2); assert.equal(first.hasMore, true);
  assert.equal((await h.handler("list_groups", { limit: 1, offset: 1 })).groups[0].groupId, group.id);
  const tools = await h.handler("list_tools");
  assert(tools.managementTools.some(tool => tool.name === "list_site_groups"));
  assert.equal((await h.handler("list_groups")).total,2);
});

test("拖拽归组只修改归属；无效目标和已删除站点不会覆盖数据", async t => {
  const h = harness(t), group = await h.store.saveGroup({name:"测试"});
  const {site} = await h.store.createPending({name:"未授权站点",baseUrl:"https://pending.test"});
  const before=structuredClone(h.data);
  await h.handler("manage",{operation:"move_site_group",siteId:site.id,groupId:group.id});
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].parentId,group.id);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].enabled,false);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].pendingAuthorization,true);
  assert.deepEqual(h.data.siteConfigs,before.siteConfigs);
  const moved=structuredClone(h.data);
  await assert.rejects(h.store.moveToGroup({siteId:site.id,groupId:"deleted"}),/分组已删除/);
  await assert.rejects(h.store.moveToGroup({siteId:"deleted",groupId:group.id}),/站点已删除/);
  assert.deepEqual(h.data,moved);
  assert.equal((await h.store.moveToGroup({siteId:site.id,groupId:group.id})).moved,false);
});

test("多级分组移动保留子树，拒绝自身、后代、无效父级和同级重名", async t => {
  const h=harness(t), a=await h.store.saveGroup({name:"产品A"}), b=await h.store.saveGroup({name:"产品B"});
  const child=await h.store.saveGroup({name:"测试",parentId:a.id});
  const leaf=await h.store.saveGroup({name:"Nacos",parentId:child.id});
  const {site}=await h.store.createPending({name:"环境",baseUrl:"https://nested.test",groupId:leaf.id});
  await h.store.saveGroup({name:"测试",parentId:b.id});
  const before=structuredClone(h.data);
  for (const parentId of [a.id,child.id,leaf.id,"missing"]) await assert.rejects(h.store.moveGroup({groupId:a.id,parentId}));
  await assert.rejects(h.store.saveGroup({id:a.id,name:a.name,parentId:leaf.id}),/自身|子分组/);
  await assert.rejects(h.store.moveGroup({groupId:child.id,parentId:b.id}),/同名/);
  assert.deepEqual(h.data,before);
  await h.store.moveGroup({groupId:a.id,parentId:b.id});
  const state=await h.store.load();
  assert.equal(state.groups.find(item=>item.id===a.id).parentId,b.id);
  assert.equal(state.groups.find(item=>item.id===leaf.id).parentId,child.id);
  assert.equal(state.sites.find(item=>item.id===site.id).groupId,leaf.id);
  assert.deepEqual(h.data.siteConfigs,before.siteConfigs);
  const listed=await h.handler("list_groups",{q:"产品B / 产品A / 测试 / Nacos"});
  assert.equal(listed.groups[0].groupId,leaf.id);
  assert.equal(listed.groups[0].parentId,child.id);
  await h.store.moveGroup({groupId:a.id,parentId:""});
  assert.equal((await h.store.load()).groups.find(item=>item.id===a.id).parentId,"");
});

test("默认删除仅提升直接子项，保留后代结构、工具和凭据", async t => {
  const h=harness(t), root=await h.store.saveGroup({name:"根"}), mid=await h.store.saveGroup({name:"中",parentId:root.id});
  const child=await h.store.saveGroup({name:"子",parentId:mid.id}), leaf=await h.store.saveGroup({name:"孙",parentId:child.id});
  const {site:a}=await h.store.createPending({name:"直接站点",baseUrl:"https://direct.test",groupId:mid.id});
  const {site:b}=await h.store.createPending({name:"后代站点",baseUrl:"https://leaf.test",groupId:leaf.id});
  h.data.siteCredentials.default = {[a.id]:{value:"fixture"}};
  const configs=structuredClone(h.data.siteConfigs);
  await h.store.deleteGroup(mid.id);
  assert.equal(h.data.siteItems.filter(item=>item.type==="group").find(item=>item.id===child.id).parentId,root.id);
  assert.equal(h.data.siteItems.filter(item=>item.type==="group").find(item=>item.id===leaf.id).parentId,child.id);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site").find(item=>item.id===a.id).parentId,root.id);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site").find(item=>item.id===b.id).parentId,leaf.id);
  assert.deepEqual(h.data.siteConfigs,configs);
  assert.equal(h.data.siteCredentials.default[a.id].value,"fixture");
});

test("全部删除核对名称和影响快照，只清理目标子树并停止捕获", async t => {
  const h=harness(t), root=await h.store.saveGroup({name:"待删"}), child=await h.store.saveGroup({name:"子",parentId:root.id}), keep=await h.store.saveGroup({name:"保留"});
  const {site:a}=await h.store.createPending({name:"待删站点",baseUrl:"https://remove.test",groupId:child.id});
  const {site:b}=await h.store.createPending({name:"保留站点",baseUrl:"https://keep.test",groupId:keep.id});
  h.data.siteCredentials.default = {[a.id]:{value:"remove"},[b.id]:{value:"keep"}};
  h.data.siteConfigs.default[a.id].tools=[structuredClone(sampleConfig.tools[0])];
  h.data.siteConfigPrevious=structuredClone(h.data.siteConfigs);
  const preview=await h.store.previewDeleteGroup(root.id);
  assert.equal(preview.groupCount,2); assert.equal(preview.siteCount,1); assert.equal(preview.toolCount,1);
  const before=structuredClone(h.data);
  await assert.rejects(h.store.deleteGroup(root.id,{cascade:true,confirmation:"错误",snapshot:preview.snapshot}),/准确/);
  await assert.rejects(h.store.deleteGroup(root.id,{cascade:true,confirmation:root.name}),/变化/);
  assert.deepEqual(h.data,before);
  await h.store.createPending({name:"新加入",baseUrl:"https://added.test",groupId:root.id});
  await assert.rejects(h.store.deleteGroup(root.id,{cascade:true,confirmation:root.name,snapshot:preview.snapshot}),/变化/);
  const updated=await h.store.previewDeleteGroup(root.id);
  await assert.rejects(h.store.deleteGroup(root.id,{cascade:true,confirmation:root.name,snapshot:updated.snapshot},async()=>{throw new Error("停止失败");}),/停止失败/);
  assert(h.data.siteConfigs.default[a.id]);
  const result=await h.handler("manage",{operation:"delete_group",groupId:root.id,options:{cascade:true,confirmation:root.name,snapshot:updated.snapshot}});
  assert.equal(result.siteCount,2); assert.equal(h.stopped.length,2); assert.equal(result.toolCount,1);
  assert.deepEqual(h.data.siteItems.filter(item=>item.type==="group").map(group=>group.id),[keep.id]);
  assert.deepEqual(h.data.siteItems.filter(item=>item.type==="site").map(site=>site.id),[b.id]);
  assert.equal(h.data.siteConfigs.default[a.id],undefined); assert.equal(h.data.siteConfigPrevious,undefined); assert.equal(h.data.siteCredentials.default[a.id],undefined);
  assert.deepEqual(h.data.siteConfigs.default[b.id],before.siteConfigs.default[b.id]);
  assert.equal(h.data.siteCredentials.default[b.id].value,"keep");
});

test("已有分组迁移为根分组，深层树无固定层数限制，损坏循环拒绝读取", async t => {
  const h=harness(t);
  delete h.data.siteItems;h.data.siteGroups=[{id:"old",name:"旧分组"}];
  assert.equal((await h.store.load()).groups[0].parentId,"");
  h.data.siteItems=Array.from({length:180},(_,i)=>({type:"group",workspaceId:"default",id:"g"+i,name:"层"+i,parentId:i?"g"+(i-1):""}));
  assert.equal((await h.store.load()).groups.length,180);
  const preview=await h.store.previewDeleteGroup("g0"); assert.equal(preview.groupCount,180);
  h.data.siteItems.filter(item=>item.type==="group")[0].parentId="g179";
  await assert.rejects(h.store.load(),/循环/);
});

test("两个站点创建新分组一次保存，保留工具、凭据、历史及授权状态", async t => {
  const h=harness(t), parent=await h.store.saveGroup({name:"父级"});
  const {site:a}=await h.store.createPending({name:"站点A",baseUrl:"https://card-a.test",groupId:parent.id});
  const {site:b}=await h.store.createPending({name:"站点B",baseUrl:"https://card-b.test",groupId:parent.id});
  const {site:keep}=await h.store.createPending({name:"保留",baseUrl:"https://card-keep.test"});
  h.data.siteConfigs.default[a.id].tools=[structuredClone(sampleConfig.tools[0])];
  h.data.siteCredentials.default = {[a.id]:{value:"fixture"}};
  h.data.siteConfigPrevious=structuredClone(h.data.siteConfigs);
  const before=structuredClone(h.data);
  const group=await h.handler("manage",{operation:"group_cards",grouping:{source:{kind:"site",id:a.id},targetSiteId:b.id,parentId:parent.id,name:"  新分组  "}});
  assert.equal(group.name,"新分组");assert.equal(group.parentId,parent.id);
  for (const id of [a.id,b.id]) {
    const site=h.data.siteItems.filter(item=>item.type==="site").find(site=>site.id===id);
    assert.equal(site.parentId,group.groupId);assert.equal(site.enabled,false);assert.equal(site.pendingAuthorization,true);
  }
  assert.deepEqual(h.data.siteConfigs,before.siteConfigs);
  assert.deepEqual(h.data.siteCredentials,before.siteCredentials);
  assert.equal(h.data.siteConfigPrevious,undefined);
  assert.deepEqual(h.data.siteItems.filter(item=>item.type==="site").find(site=>site.id===keep.id),before.siteItems.filter(item=>item.type==="site").find(site=>site.id===keep.id));
});

test("目录拖到站点上创建分组时保留整个子树", async t => {
  const h=harness(t), source=await h.store.saveGroup({name:"源目录"}), child=await h.store.saveGroup({name:"子目录",parentId:source.id});
  const {site:inside}=await h.store.createPending({name:"内部站点",baseUrl:"https://inside-card.test",groupId:child.id});
  const {site:target}=await h.store.createPending({name:"目标站点",baseUrl:"https://target-card.test"});
  const result=await h.store.groupCards({source:{kind:"group",id:source.id},targetSiteId:target.id,parentId:"",name:"新目录"});
  assert.equal(h.data.siteItems.filter(item=>item.type==="group").find(group=>group.id===source.id).parentId,result.groupId);
  assert.equal(h.data.siteItems.filter(item=>item.type==="group").find(group=>group.id===child.id).parentId,source.id);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site").find(site=>site.id===inside.id).parentId,child.id);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site").find(site=>site.id===target.id).parentId,result.groupId);
});

test("新建分组失败或卡片已变化时不产生空目录，并发重复提交只成功一次", async t => {
  const h=harness(t), {site:a}=await h.store.createPending({name:"A",baseUrl:"https://stale-a.test"}), {site:b}=await h.store.createPending({name:"B",baseUrl:"https://stale-b.test"});
  const other=await h.store.saveGroup({name:"已有"});
  const input={source:{kind:"site",id:a.id},targetSiteId:b.id,parentId:"",name:"新分组"};
  const before=structuredClone(h.data);
  for (const invalid of [{name:"已有"},{name:" "},{targetSiteId:a.id},{targetSiteId:"missing"},{parentId:other.id},{source:{kind:"group",id:"missing"}}]) await assert.rejects(h.store.groupCards({...input,...invalid}));
  assert.deepEqual(h.data,before);
  const results=await Promise.allSettled([h.store.groupCards(input),h.store.groupCards(input)]);
  assert.equal(results.filter(result=>result.status==="fulfilled").length,1);
  assert.equal(h.data.siteItems.filter(item=>item.type==="group").length,before.siteItems.filter(item=>item.type==="group").length+1);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].parentId,h.data.siteItems.filter(item=>item.type==="site")[1].parentId);
});

test("卡片重命名仅更新站点名称，不改变认证、工具、归属和启用状态", async t => {
  const h=harness(t), group=await h.store.saveGroup({name:"归属"});
  const {site}=await h.store.createPending({name:"原名称",baseUrl:"https://rename-card.test",groupId:group.id});
  h.data.siteConfigs.default[site.id].tools=[structuredClone(sampleConfig.tools[0])];
  h.data.siteCredentials.default = {[site.id]:{value:"fixture"}};
  h.data.siteConfigPrevious=structuredClone(h.data.siteConfigs);
  const before=structuredClone(h.data);
  await h.handler("manage",{operation:"rename_site",siteId:site.id,name:"  新名称  "});
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].name,"新名称");
  assert.deepEqual({...h.data.siteItems.filter(item=>item.type==="site")[0],name:before.siteItems.filter(item=>item.type==="site")[0].name},before.siteItems.filter(item=>item.type==="site")[0]);
  assert.deepEqual(h.data.siteConfigs,before.siteConfigs);
  assert.deepEqual(h.data.siteCredentials,before.siteCredentials);
  assert.equal(h.data.siteConfigPrevious,undefined);
  await assert.rejects(h.store.renameSite({siteId:site.id,name:"  "}));
  await assert.rejects(h.store.renameSite({siteId:"missing",name:"名称"}),/已删除/);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].name,"新名称");
});

test("批量操作校验整批快照并隔离同 ID 站点、凭据与采集", async t => {
  const h = harness(t);
  await h.store.load();
  h.data.workspaces = [{id:"default",name:"Default"},{id:"other",name:"Other"}];
  const call = (mode, targets, groupId) => h.handler("manage", {
    workspaceId:"default",operation:"batch_sites",batch:{mode,targets,groupId},
  });
  const targets = ["x","y"].map(id=>({id,name:id,baseUrl:"https://"+id+".test",groupId:"",enabled:false,revision:1}));
  for (const workspaceId of ["default","other"]) {
    for (const {revision,...site} of targets)
      await h.store.forWorkspace(workspaceId).upsert({...site,workspaceId,allowWrite:false});
    h.data.siteCredentials[workspaceId].x={value:"fixture"};
  }
  const stale = [targets[0],{...targets[1],revision:2}];
  await assert.rejects(call("delete",stale),/batch.stale/);
  await assert.rejects(call("enable",targets),/batch.needAccess/);
  await assert.rejects(call("move",targets,"unknown"),/batch.stale/);
  assert.deepEqual(h.stopped,[]);
  h.grant();
  const group = await h.store.saveGroup({name:"Parent",workspaceId:"default"});
  await call("move",targets,group.id);
  const moved = targets.map(s=>({...s,groupId:group.id}));
  await call("enable",moved);
  assert(h.data.siteItems.filter(s=>s.workspaceId==="default"&&s.type==="site").every(s=>s.enabled));
  assert(h.data.siteItems.filter(s=>s.workspaceId==="other").every(s=>!s.enabled));
  await call("disable",moved.map(s=>({...s,enabled:true})));
  assert.deepEqual(h.stopped,["x","y"]);
  await call("delete",moved);
  assert.deepEqual(h.data.siteConfigs.default,{});
  assert.deepEqual(h.data.siteCredentials.default,{});
  assert.equal(h.data.siteCredentials.other.x.value,"fixture");
  assert.equal(h.data.siteConfigs.other.x.revision,1);
  assert(h.data.siteItems.some(item=>item.id===group.id));
});
