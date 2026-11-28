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
    tabs: { create: async () => ({ id: 42 }), get: async () => ({ status: "loading" }), onUpdated, onRemoved },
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
    tabs: { create: async input => { opened.push(input.url); if (grantOnCreate) { allowed = true; onAdded.emit({}); } return { id: 42 }; },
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
