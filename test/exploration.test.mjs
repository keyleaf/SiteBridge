import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import vm from "node:vm";
import { createNetworkRecorder, bodyShape } from "../extension/network-recorder.js";
import { createToolHandler } from "../extension/handlers.js";
import { resolveEndpoint, parseExploration, explorationTools } from "../shared/exploration.js";

function browser(site) {
  const session = {}, local = { sites: [site] };
  let allowed = true;
  let currentUrl = site.baseUrl + "/page";
  const api = {
    storage: {
      local: { get: async () => structuredClone(local), set: async values => Object.assign(local, structuredClone(values)) },
      session: {
        get: async key => ({ [key]: structuredClone(session[key]) }),
        set: async value => { Object.assign(session, structuredClone(value)); },
      },
    },
    permissions: { contains: async () => allowed },
    tabs: {
      query: async () => [{ id: 12, url: currentUrl, active: true }],
      get: async id => { assert.equal(id, 12); return { id, url: currentUrl }; },
    },
    scripting: { executeScript: async ({ func, args }) => {
      const context = vm.createContext({
        URL, location: new URL(currentUrl), fetch, TextDecoder, TextEncoder, AbortSignal, input: args[0],
      });
      return [{ result: await vm.runInContext("(" + func.toString() + ")(input)", context) }];
    } },
  };
  return { api, revoke: () => { allowed = false; }, navigate: url => { currentUrl = url; } };
}

test("通用请求拒绝跨域、目录穿越、凭据参数及未定义参数", () => {
  for (const path of ["https://evil.test/read", "//evil.test/read", "/../read", "/%2e%2e/read", "/%252e%252e/read", "/a\\b", "/a?x=1", "/a#x"]) {
    assert.throws(() => resolveEndpoint("https://site.test/app", path));
  }
  assert.throws(() => resolveEndpoint("https://site.test", "/api", { accessToken: "secret" }));
  assert.equal(resolveEndpoint("https://site.test/app", "/api", { q: "中文" }), "https://site.test/app/api?q=%E4%B8%AD%E6%96%87");
  assert.throws(() => parseExploration("site_request", { siteId: "a", path: "/api", headers: { cookie: "secret" } }));
  assert.equal(parseExploration("site_request", { siteId: "a", path: "/api" }).method, "GET");
  assert.equal(parseExploration("list_network_requests",{siteId:"a"}).format,"readable");
  assert.equal(parseExploration("list_network_requests",{siteId:"a",requestId:"sample",format:"raw"}).requestId,"sample");
  assert.throws(()=>parseExploration("list_network_requests",{siteId:"a",format:"invalid"}));
});

test("捕获跨刷新保留完整请求，过滤越界请求，原始字节可还原，到期停止并保留最近 100 条记录", async () => {
  const site = { id: "generic", enabled: true, baseUrl: "https://site.test/app" };
  const b = browser(site);
  let clock = 1000;
  let recorder = createNetworkRecorder(b.api, () => clock);
  await recorder.start(site, 12);
  const detail = {
    tabId: 12, frameId: 0, requestId: "one", url: site.baseUrl + "/api?token=fixture-token&q=fixture-private-query",
    method: "POST", timeStamp: 1000,
    requestBody: { raw: [{ bytes: new TextEncoder().encode(JSON.stringify({ password: "fixture-private-body", data: { name: "value" } })).buffer }] },
  };
  await recorder.observe("before", detail);
  await recorder.observe("headers", { ...detail, requestHeaders: [{ name: "Authorization", value: "Bearer fixture-token" }, { name: "Cookie", value: "fixture-cookie" }] });
  await recorder.observe("complete", { ...detail, statusCode: 200 });
  // 新实例模拟 worker 恢复；同一标签页刷新后仍可接收后续事件。
  recorder = createNetworkRecorder(b.api, () => clock);
  const logs = await recorder.list(site,{format:"raw"});
  assert.equal(logs.requests[0].status, 200);
  assert.equal(logs.requests[0].path, "/api");
  assert(logs.requests[0].body.fields.some(field => field.path === "data.name"));
  assert(logs.requests[0].events[0].details.url.includes("fixture-private-query"));
  const raw=logs.requests[0].events[0].details.requestBody.raw[0].bytes;
  assert(Buffer.from(raw.data,"base64").toString().includes("fixture-private-body"));
  assert.equal(raw.text,undefined);
  assert.equal(logs.requests[0].events[1].details.requestHeaders[1].value,"fixture-cookie");
  assert.deepEqual(await recorder.headers(site, 12, "POST", "/api", "one"), { authorization: "Bearer fixture-token", cookie:"fixture-cookie" });
  await assert.rejects(recorder.headers(site, 12, "GET", "/api", "one"));
  await assert.rejects(recorder.headers(site, 99, "POST", "/api", "one"));
  await recorder.observe("before", { ...detail, requestId: "wrong-domain", url: "https://evil.test/api" });
  await recorder.observe("before", { ...detail, requestId: "wrong-path", url: "https://site.test/other/api" });
  await recorder.observe("before", { ...detail, requestId: "wrong-tab", tabId: 99 });
  assert.equal((await recorder.list(site)).requests.length, 1);
  for (let i = 0; i < 105; i++) await recorder.observe("before", { ...detail, requestId: "request" + i });
  const beforeExpiry = await recorder.list(site);
  assert.equal(beforeExpiry.active, true);
  assert.equal(beforeExpiry.requests.length, 100);
  assert.equal(beforeExpiry.droppedRequests, 6);
  clock += 10 * 60 * 1000;
  const expired = await recorder.list(site);
  assert.equal(expired.active, false);
  assert.deepEqual(expired.requests, beforeExpiry.requests);
  assert.equal(expired.droppedRequests, beforeExpiry.droppedRequests);
  await recorder.start(site, 12);
  b.navigate("https://site.test/other/page");
  await recorder.observe("before", detail);
  assert.equal((await recorder.list(site)).active,true);
  assert.deepEqual((await recorder.list(site)).requests, []);
});

test("捕获停止、签名样本与权限撤销均阻止错误复用", async () => {
  const site = { id: "site", enabled: true, baseUrl: "https://site.test/app" };
  const b = browser(site), recorder = createNetworkRecorder(b.api);
  const detail = { tabId: 12, frameId: 0, requestId: "signed", url: site.baseUrl + "/api", method: "GET" };
  await recorder.start(site, 12);
  await recorder.observe("before", detail);
  await recorder.observe("headers", { ...detail, requestHeaders: [{ name: "X-Body-Sign", value: "private-sign" }] });
  await assert.rejects(recorder.headers(site, 12, "GET", "/api"), /动态请求签名/);
  await recorder.stop(site, false);
  await recorder.observe("before", { ...detail, requestId: "later" });
  assert.equal((await recorder.list(site)).requests.length, 1);
  await recorder.stop(site);
  assert.equal((await recorder.list(site)).requests.length, 0);
  await recorder.start(site, 12);
  b.revoke();
  await recorder.observe("before", detail);
  assert.equal((await recorder.list(site)).requests.length, 0);
  assert.equal(bodyShape({ raw: [{ bytes: new Uint8Array(70000).buffer }] }).kind, "unavailable");
});

test("通用站点可捕获并实际请求接口，支持修改请求、跨源重定向与响应大小限制", async t => {
  const hits = [];
  const target = http.createServer(async (req,res) => {
    let body = "";
    for await (const part of req) body += part;
    hits.push({path:req.url,method:req.method,body});
    res.end("redirected");
  });
  target.listen(0, "127.0.0.1");
  await once(target, "listening");
  t.after(() => target.close());
  const fixture = http.createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    hits.push({ path: req.url, method: req.method, body, authorization: req.headers.authorization });
    if (req.url === "/app/redirect") return res.writeHead(307, { Location: "http://127.0.0.1:"+target.address().port+"/outside" }).end();
    if (req.url === "/app/large") return res.end("x".repeat(2 * 1024 * 1024));
    if (req.url === "/app/too-large") return res.end("x".repeat(4 * 1024 * 1024 + 1));
    if (req.headers.authorization !== "Bearer fixture-token") return res.writeHead(401).end();
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ found: 3 }));
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  t.after(() => fixture.close());
  const site = { id: "test", name: "通用站点", enabled: true,
    baseUrl: "http://127.0.0.1:" + fixture.address().port + "/app" };
  const b = browser(site), recorder = createNetworkRecorder(b.api);
  const handler = createToolHandler(() => recorder);
  globalThis.chrome = b.api;
  t.after(() => { delete globalThis.chrome; });
  const call = (name, args = {}) => handler("call_tool", { name, arguments: { siteId: site.id, ...args } });
  assert.equal((await handler("list_sites")).sites[0].siteId, site.id);
  assert.deepEqual((await handler("list_tools")).tools, explorationTools);
  assert.equal((await call("list_site_tools")).total, 0);
  await assert.rejects(call("nacos_read_config", { dataId: "a" }));
  await call("start_network_capture");
  const detail = { tabId: 12, frameId: 0, requestId: "auth", url: site.baseUrl + "/api", method: "GET" };
  await recorder.observe("before", detail);
  await recorder.observe("headers", { ...detail, requestHeaders: [{ name: "Authorization", value: "Bearer fixture-token" }] });
  const single=await call("list_network_requests",{requestId:"auth",format:"raw"});
  assert.equal(single.requests.length,1);assert.equal(single.requests[0].requestId,"auth");
  assert.equal((await call("list_network_requests",{requestId:"missing"})).requests.length,0);
  const state=await handler("manage",{operation:"workspace"});
  await handler("manage",{operation:"save_auth",siteId:site.id,revision:state.configs[site.id].revision,auth:{kind:"token",source:{type:"capture",headerName:"Authorization"},target:{type:"header",name:"Authorization"}}});
  // Another same-site tab is now active and first in query results. Captured
  // credentials must still execute in the tab where they were observed.
  b.api.tabs.query = async () => [
    { id: 99, url: site.baseUrl + "/other", active: true },
    { id: 12, url: site.baseUrl + "/page", active: false },
  ];
  let expectedTab=12;
  const execute = b.api.scripting.executeScript;
  b.api.scripting.executeScript = async input => {
    assert.equal(input.target.tabId, expectedTab);
    return execute(input);
  };
  assert.equal(hits.length, 0);
  const result = await call("site_request", { path: "/api" });
  assert.equal(result.status, 200);
  assert.equal(JSON.parse(result.body).found, 3);
  assert.equal(hits[0].authorization, "Bearer fixture-token");
  await assert.rejects(call("site_request", { path: "/api", method: "POST", body: "{}" }), /有效 Token/);
  assert.equal(hits.length, 1);
  await recorder.observe("before", { ...detail, requestId: "auth-post", method: "POST" });
  await recorder.observe("headers", { ...detail, requestId: "auth-post", method: "POST", requestHeaders: [{ name: "Authorization", value: "Bearer fixture-token" }] });
  assert.equal((await call("site_request", { path: "/api", method: "POST", body: '{"query":"name"}' })).status, 200);
  assert.equal(hits[1].body, '{"query":"name"}');
  await handler("manage", { operation:"save_tool", siteId:site.id,
    revision:(await handler("manage",{operation:"workspace"})).configs[site.id].revision,
    tool:{name:"captured_api",description:"测试捕获认证",enabled:true,
      inputSchema:{type:"object",properties:{},required:[],additionalProperties:false},
      request:{method:"GET",path:"/api"},response:{format:"json"}} });
  await call("call_site_tool", {name:"captured_api",arguments:{}});
  assert.equal(hits[2].authorization,"Bearer fixture-token");
  // A newly opened incognito tab supplies the latest matching sample. The
  // request must execute there, rather than in the active normal tab.
  b.api.tabs.get = async id => ({id,url:site.baseUrl+"/page",incognito:id===77});
  b.api.tabs.query = async () => [
    {id:12,url:site.baseUrl+"/page",active:true},
    {id:77,url:site.baseUrl+"/page",active:false,incognito:true},
  ];
  const privateDetail={...detail,tabId:77,requestId:"incognito",timeStamp:Date.now()+1};
  await recorder.observe("before",privateDetail);
  await recorder.observe("headers",{...privateDetail,requestHeaders:[{name:"Authorization",value:"Bearer fixture-token"}]});
  expectedTab=77;
  await call("call_site_tool", {name:"captured_api",arguments:{}});
  assert.equal(hits[3].authorization,"Bearer fixture-token");


  await handler("manage",{operation:"save_auth",siteId:site.id,revision:(await handler("manage",{operation:"workspace"})).configs[site.id].revision,auth:null});
  expectedTab = 12; // 清除捕获认证后使用当前活动页签。
  for (const method of ["POST","PUT","PATCH","DELETE"]) {
    const body = JSON.stringify({method});
    assert.equal((await call("site_request", {path:"/redirect",method,body})).body,"redirected");
    assert.deepEqual(hits.at(-1),{path:"/outside",method,body});
  }
  assert.equal((await call("site_request", {path:"/redirect"})).body, "redirected");
  assert.equal((await call("site_request", {path:"/redirect",method:"HEAD"})).status, 200);
  assert.deepEqual(hits.filter(hit=>hit.path==="/outside").map(hit=>hit.method),["POST","PUT","PATCH","DELETE","GET","HEAD"]);
  assert.equal((await call("site_request", { path: "/large" })).body.length, 2 * 1024 * 1024);
  await assert.rejects(call("site_request", { path: "/too-large" }), /4MiB/);
  await call("stop_network_capture");
  assert.equal((await call("list_network_requests")).requests.length, 0);
  b.revoke();
  await assert.rejects(call("site_request", { path: "/api" }), /未授权/);
});
