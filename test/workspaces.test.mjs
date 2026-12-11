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
  assert.deepEqual((await search({workspaceId:space.id})).sites.map(item => item.siteId),[site.id]);
  assert.equal((await handle("search_sites",{q:"Nacos"})).total,2);
  await assert.rejects(store.deleteWorkspace(initial.defaultWorkspaceId,undefined,async () => {}),/新的 AI 默认/);
  await store.deleteWorkspace(initial.defaultWorkspaceId,space.id,async () => {});
  assert.equal((await search({})).sites[0].siteId,site.id);
  await store.deleteWorkspace(space.id,undefined,async () => {});
  assert.deepEqual((await store.load()).workspaces,[]);
  assert.equal((await search({})).nextAction,"请先创建工作空间");
});

test('工作空间排序通过管理入口持久保存，校验完整列表且保留隔离与 AI 默认', async t => {
  const data={workspaces:[{id:'default',name:'默认'},{id:'team',name:'团队'},{id:'sub',name:'订阅'}],defaultWorkspaceId:'team',siteItems:[]};
  const api={storage:{local:{get:async()=>structuredClone(data),set:async values=>Object.assign(data,structuredClone(values))}},permissions:{contains:async()=>true}};
  globalThis.chrome=api;t.after(()=>{delete globalThis.chrome;});
  const store=createSiteStore(()=>api,[]),handle=createToolHandler([],undefined,undefined,store);
  await store.load();
  const initial=structuredClone(data);
  await handle('manage',{operation:'reorder_workspaces',workspaceIds:['sub','default','team']});
  assert.deepEqual((await store.directory()).workspaces.map(w=>w.id),['sub','default','team']);
  assert.equal(data.defaultWorkspaceId,'team');
  assert.deepEqual(data.siteItems,initial.siteItems);
  assert.deepEqual(data.siteConfigs,initial.siteConfigs);
  for(const ids of [['sub','sub','team'],['default','team'],['sub','default','unknown']])
    await assert.rejects(handle('manage',{operation:'reorder_workspaces',workspaceIds:ids}),/列表已变化/);
  assert.deepEqual(data.workspaces.map(w=>w.id),['sub','default','team']);
});

test('配置锁拦截管理和导入写入，仅个人备份携带锁状态', async () => {
  const { exportTransfer, serializeTransfer } = await import('../shared/transfer.js');
  const { validateBackup, serializeBackup } = await import('../shared/cloud-sync.js');
  const data = {};
  const api = {storage:{local:{
    get:async()=>structuredClone(data),
    set:async values=>Object.assign(data,structuredClone(values)),
  }}};
  const store = createSiteStore(()=>api,[]);
  await store.load();
  await store.setWorkspaceLock('default',true);
  const scoped = store.forWorkspace('default');
  assert.equal((await scoped.load()).defaultWorkspaceId,'default');
  await assert.rejects(scoped.saveGroup({name:'New'}),/请先解锁/);
  await assert.rejects(store.deleteWorkspace('default'),/请先解锁/);
  const exported = serializeTransfer(exportTransfer(await store.load()));
  assert.equal(exported.lockedWorkspaceIds,undefined);
  await assert.rejects(store.importTransfer(exported,'default'),/请先解锁/);
  const snapshot = await store.cloudSnapshot();
  const backup = validateBackup(serializeBackup(snapshot));
  assert.deepEqual(backup.lockedWorkspaceIds,['default']);
  const {lockedWorkspaceIds,...unlocked} = backup;
  await assert.rejects(store.applyCloudSnapshot(unlocked,snapshot),/请先解锁/);
  await store.setWorkspaceLock('default',false);
  await store.applyCloudSnapshot(backup,await store.cloudSnapshot());
  assert.deepEqual((await store.load()).lockedWorkspaceIds,['default']);
});
