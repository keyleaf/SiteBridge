import test from "node:test";
import assert from "node:assert/strict";
import { createHostAuthorization } from "../extension/host-authorization.js";

function event() {
  let listener;
  return { addListener: fn => { listener = fn; }, emit: (...args) => listener(...args) };
}

test("目标页面加载后请求授权，确认后只启用对应的待授权站点", async () => {
  const data = {}, requested = [], enabled = [];
  let allowed = false;
  const onUpdated = event(), onRemoved = event(), onAdded = event();
  const api = {
    storage: { session: { get: async key => ({ [key]: data[key] }), set: async value => Object.assign(data, structuredClone(value)) } },
    permissions: {
      contains: async () => allowed,
      addHostAccessRequest: async request => requested.push(request),
      onAdded,
    },
    tabs: { query: async () => [], create: async () => ({ id: 42 }), get: async () => ({ status: "loading" }), onUpdated, onRemoved },
  };
  const auth = createHostAuthorization(api, { enablePending: async (...args) => enabled.push(args) });
  auth.register();
  await new Promise(resolve => setImmediate(resolve));
  await auth.start({ id: "site-a", baseUrl: "https://example.test/app" });
  onUpdated.emit(42, { status: "complete" }, { status: "complete" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requested, [{ tabId: 42, pattern: "https://example.test/*" }]);
  assert.deepEqual(enabled, []);
  allowed = true;
  onAdded.emit({ origins: ["https://example.test/*"] });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(enabled, [["site-a", "https://example.test/app"]]);
  assert.deepEqual(data.pendingHostAuthorization, {});
});


const settle = () => new Promise(resolve => setImmediate(resolve));
function harness({ allowed = false, fail = false, support = true, grantOnCreate = false } = {}) {
  const data = {}, opened = [], enabled = [], requested = [];
  const onUpdated = event(), onRemoved = event(), onAdded = event();
  const api = {
    runtime: { getURL: path => "chrome-extension://fixture/" + path },
    storage: { session: { get: async key => ({ [key]: structuredClone(data[key]) }), set: async value => Object.assign(data, structuredClone(value)) } },
    permissions: { contains: async () => allowed, onAdded },
    tabs: { query: async () => [], create: async input => { opened.push(input.url); if (grantOnCreate) { allowed = true; onAdded.emit({}); } return { id: 42 }; },
      get: async () => ({ status: "loading" }), onUpdated, onRemoved },
  };
  if (support) api.permissions.addHostAccessRequest = async request => { requested.push(request); if (fail) throw new Error("请求失败"); };
  const auth = createHostAuthorization(api, { enablePending: async (...args) => { enabled.push(args); return true; } });
  auth.register();
  return { data, opened, enabled, requested, auth, onUpdated, grant: () => { allowed = true; onAdded.emit({}); } };
}
const target = { id: "site-a", baseUrl: "https://example.test/app" };
test("已有权限即启用，不等待 onAdded，也不要求新授权 API", async () => {
  const h = harness({ allowed: true, support: false }); await settle();
  assert.equal(await h.auth.start(target), undefined);
  assert.deepEqual(h.enabled, [[target.id, target.baseUrl]]);
  assert.deepEqual(h.opened, []); assert.deepEqual(h.requested, []);
});
test("创建标签页期间权限授予，事件早于待处理记录也能启用", async () => {
  const h = harness({ grantOnCreate: true }); await settle();
  await h.auth.start(target);
  assert.deepEqual(h.enabled, [[target.id, target.baseUrl]]);
  assert.deepEqual(h.data.pendingHostAuthorization, {}); assert.deepEqual(h.requested, []);
});
test("授权请求失败只打开一次备用页，并发加载和刷新不重复", async () => {
  const h = harness({ fail: true }); await settle(); await h.auth.start(target);
  for (let i = 0; i < 3; i++) h.onUpdated.emit(42, { status: "complete" }, { status: "complete" });
  await settle(); await settle();
  assert.equal(h.requested.length, 1);
  assert.deepEqual(h.opened, [target.baseUrl, "chrome-extension://fixture/options.html#site/site-a/basic"]);
  assert.deepEqual(h.data.pendingHostAuthorization, {}); assert.deepEqual(h.enabled, []);
  h.grant(); await settle(); assert.deepEqual(h.enabled, []);
});

test('授权复用已加载页面，跨空间重复添加不新开页签，授权后分别启用', async () => {
  const session={},opened=[],updated=[],requested=[],enabled=[];
  let allowed=false;
  const tabs=[{id:7,url:'https://example.test/app/job/demo',active:false,status:'complete'}];
  const onUpdated=event(),onRemoved=event(),onAdded=event();
  const api={runtime:{getURL:path=>'chrome-extension://fixture/'+path},
    storage:{session:{get:async()=>structuredClone(session),set:async value=>Object.assign(session,structuredClone(value))}},
    permissions:{contains:async()=>allowed,addHostAccessRequest:async value=>requested.push(value),onAdded},
    tabs:{query:async()=>structuredClone(tabs),get:async()=>structuredClone(tabs[0]),
      create:async value=>{opened.push(value);throw new Error('不应新建');},
      update:async(id,value)=>{updated.push({id,...value});Object.assign(tabs[0],value);return tabs[0];},onUpdated,onRemoved}};
  const auth=createHostAuthorization(api,{forWorkspace:wid=>({enablePending:async(id,url)=>enabled.push({wid,id,url})})});
  auth.register();await settle();
  const one={id:'jenkins',workspaceId:'one',baseUrl:'https://example.test/app'},two={...one,workspaceId:'two'};
  assert.deepEqual(await Promise.all([auth.start(one),auth.start(two)]),[7,7]);
  await auth.start(two);
  assert.deepEqual(opened,[]);
  assert.deepEqual(updated,[{id:7,active:true}]);
  assert.deepEqual(requested,[{tabId:7,pattern:'https://example.test/*'}]);
  assert.equal(session.pendingHostAuthorization[7].length,2);
  assert.equal(tabs[0].url,'https://example.test/app/job/demo');
  allowed=true;onAdded.emit({});await settle();await settle();
  assert.deepEqual(enabled.map(item=>item.wid).sort(),['one','two']);
  assert.deepEqual(session.pendingHostAuthorization,{});
});

test('无匹配页面的并发授权只创建一个页签，加载完成后申请权限', async () => {
  const session={},tabs=[],opened=[],requested=[];
  const onUpdated=event(),onRemoved=event(),onAdded=event();
  const api={storage:{session:{get:async()=>structuredClone(session),set:async value=>Object.assign(session,structuredClone(value))}},
    permissions:{contains:async()=>false,addHostAccessRequest:async value=>requested.push(value),onAdded},
    tabs:{query:async()=>structuredClone(tabs),get:async()=>structuredClone(tabs[0]),
      create:async value=>{opened.push(value);const tab={id:9,pendingUrl:value.url,active:true,status:'loading'};tabs.push(tab);return tab;},onUpdated,onRemoved}};
  const auth=createHostAuthorization(api,{});auth.register();await settle();
  await Promise.all([auth.start({...target,workspaceId:'one'}),auth.start({...target,workspaceId:'two'})]);
  assert.equal(opened.length,1);assert.deepEqual(requested,[]);
  onUpdated.emit(9,{status:'complete'},{...tabs[0],status:'complete'});await settle();
  assert.deepEqual(requested,[{tabId:9,pattern:'https://example.test/*'}]);
  assert.equal(session.pendingHostAuthorization[9].length,2);
});
