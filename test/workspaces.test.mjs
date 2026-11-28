import test from "node:test";
import assert from "node:assert/strict";
import { createSiteStore } from "../extension/site-store.js";
import { createToolHandler } from "../extension/handlers.js";

test("旧站点归入默认空间，跨空间同地址独立，删除末个空间后保持为空", async t => {
  const data = {sites:[{id:"old",name:"Nacos",baseUrl:"https://local.test",enabled:true,allowWrite:false}]};
  const api = {storage:{local:{
    get:async () => structuredClone(data),
    set:async values => Object.assign(data,structuredClone(values)),
  }},permissions:{contains:async () => true}};
  globalThis.chrome = api;
  t.after(() => { delete globalThis.chrome; });
  const store = createSiteStore(() => api,[]);
  const handle = createToolHandler([],undefined,undefined,store);
  const search = args => handle("list_sites",args);
  const initial = await store.load();
  assert.equal(initial.sites[0].workspaceId, initial.defaultWorkspaceId);
  const space = await store.saveWorkspace({name:"测试"});
  const {site} = await store.createPending({name:"测试 Nacos",baseUrl:"https://local.test",workspaceId:space.id});
  await store.enablePending(site.id,site.baseUrl);
  assert.deepEqual((await search({})).sites.map(item => item.siteId),["old"]);
  assert.deepEqual((await search({workspace:"测试"})).sites.map(item => item.siteId),[site.id]);
  assert.equal((await search({allWorkspaces:true})).total,2);
  await assert.rejects(store.deleteWorkspace(initial.defaultWorkspaceId,undefined,async () => {}),/新的 AI 默认/);
  await store.deleteWorkspace(initial.defaultWorkspaceId,space.id,async () => {});
  assert.equal((await search({})).sites[0].siteId,site.id);
  await store.deleteWorkspace(space.id,undefined,async () => {});
  assert.deepEqual((await store.load()).workspaces,[]);
  assert.equal((await search({})).nextAction,"请先创建工作空间");
});
