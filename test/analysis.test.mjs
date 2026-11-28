import test from "node:test";
import assert from "node:assert/strict";
import { pageContextInPage } from "../extension/page-context.js";

test("页面模块线索保留 hash 路由并过滤跨站链接、查询参数和存储值", () => {
  globalThis.location = new URL("https://site.test/app/next/#/skills?token=secret");
  const links = [
    { href: "https://site.test/app/next/#/namespace?accessToken=secret", textContent: "命名空间", getAttribute: () => "" },
    { href: "https://other.test/doc", textContent: "外站", getAttribute: () => "" },
  ];
  globalThis.document = { title: "测试", scripts: [], querySelectorAll: selector => selector === "a[href]" ? links : [] };
  globalThis.localStorage = { length: 1, key: () => "token", getItem: () => JSON.stringify({ accessToken: "secret" }) };
  globalThis.sessionStorage = { length: 0 };
  try {
    const result = pageContextInPage({ baseUrl: "https://site.test/app" }).result;
    assert.equal(result.navigationLinks.length, 1);
    assert.equal(result.navigationLinks[0].url, "https://site.test/app/next/#/namespace");
    assert(!JSON.stringify(result).includes("secret"));
    assert.deepEqual(result.storageStructure[0].fields, ["accessToken"]);
  } finally {
    for (const key of ["location", "document", "localStorage", "sessionStorage"]) delete globalThis[key];
  }
});
