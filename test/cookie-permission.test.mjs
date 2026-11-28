import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { hasCookiePermission, requestCookiePermission, removeCookiePermission } from "../extension/cookie-permission.js";

test("Cookie 读取是可选权限，不随扩展安装强制授予", async () => {
  const manifest = JSON.parse(await fs.readFile(new URL("../extension/manifest.json", import.meta.url)));
  assert.ok(manifest.optional_permissions.includes("cookies"));
  assert.ok(!manifest.permissions.includes("cookies"));
});

test("权限申请同步进入 Chrome API，保留用户点击激活且不扩大网站授权", async () => {
  let called = false;
  const result = requestCookiePermission({ permissions: { request(input) {
    called = true;
    assert.deepEqual(input, { permissions: ["cookies"] });
    return Promise.resolve(true);
  } } });
  assert.equal(called, true);
  assert.equal(await result, true);
});

test("拒绝和 API 错误不会被当作授权成功", async () => {
  assert.equal(await requestCookiePermission({ permissions: { request: async () => false } }), false);
  await assert.rejects(() => requestCookiePermission({ permissions: { request: async () => { throw new Error("Chrome rejected"); } } }), /Chrome rejected/);
});

test("查询实际授权状态，不保存模拟授权标记、不读取 Cookie", async () => {
  let granted = false;
  const api = { permissions: { contains: async input => {
    assert.deepEqual(input, { permissions: ["cookies"] });
    return granted;
  } } };
  assert.equal(await hasCookiePermission(api), false);
  granted = true;
  assert.equal(await hasCookiePermission(api), true);
  granted = false;
  assert.equal(await hasCookiePermission(api), false);
});


test("撤销只移除 cookies 权限，保留网站授权，查询反映开关完整生命周期", async () => {
  const permissions = new Set(["https://example.test/*"]);
  const api = { permissions: {
    request: async ({ permissions: names }) => { names.forEach(name => permissions.add(name)); return true; },
    remove: async input => {
      assert.deepEqual(input, { permissions: ["cookies"] });
      input.permissions.forEach(name => permissions.delete(name)); return true;
    },
    contains: async ({ permissions: names }) => names.every(name => permissions.has(name)),
  } };
  assert.equal(await hasCookiePermission(api), false);
  await requestCookiePermission(api);
  assert.equal(await hasCookiePermission(api), true);
  await removeCookiePermission(api);
  assert.equal(await hasCookiePermission(api), false);
  assert.ok(permissions.has("https://example.test/*"));
});
