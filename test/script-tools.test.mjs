import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import http from "node:http";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { toolSchema, validateToolDefinition } from "../shared/packages.js";
import { createToolHandler } from "../extension/handlers.js";
import { siteToolSchema, publicToolName } from "../shared/sites.js";

const generated = (await import("../extension/script-worker.generated.js")).default;
const workerPrefix = `const { parentPort } = require("node:worker_threads");
const self = { postMessage: value => parentPort.postMessage(value) };
parentPort.on("message", data => self.onmessage({data}));
`;
function emulateWorker(message, request) {
  return new Promise(resolve => {
    const worker = new Worker(workerPrefix + generated, { eval: true });
    const timer = setTimeout(() => finish({ error: "脚本执行超时" }), message.timeoutMs);
    function finish(value) { clearTimeout(timer); void worker.terminate(); resolve(value); }
    worker.on("error", error => finish({ error: error.message }));
    worker.on("message", async data => {
      if (data.kind === "request") {
        const result = await request(data.options);
        worker.postMessage({ kind: "reply", id: data.id, ...result });
      } else if (data.kind === "result") finish({ result: data.result });
      else if (data.kind === "error") finish({ error: data.error });
    });
    worker.postMessage({ kind: "run", code: message.code, input: message.input });
  });
}
const template = { name: "extract", description: "提取页面", enabled: true,
  inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
  execution: { type: "javascript", timeoutMs: 3000, code: "function main() { return {}; }" } };

test("脚本工具与请求模式互斥，必须显式配置执行代码", () => {
  assert.doesNotThrow(() => validateToolDefinition(siteToolSchema.parse(template)));
  assert.throws(() => validateToolDefinition(siteToolSchema.parse({ ...template, request: { method: "GET", path: "/" } })));
  assert.throws(() => siteToolSchema.parse({ ...template, execution: { ...template.execution, code: " " } }));
  assert.throws(() => validateToolDefinition(siteToolSchema.parse({ ...template, execution: undefined })));
});

test("脚本经保存发现及受控请求执行，多步提取大 HTML，只返回业务结果并检查授权边界", async t => {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    assert.equal(req.headers["x-private-token"],"script-private-fixture");
    if (req.url === "/app/page") return res.end('<!doctype html><html><body><!--' + 'x'.repeat(2 * 1024 * 1024) + '--><ul><li data-rank="2">B</li><li data-rank="1">A</li></ul></body></html>');
    if(revokeOnResponse) permission=false;
    res.end(JSON.stringify({ value: "done" }));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening"); t.after(() => server.close());
  const baseUrl = "http://127.0.0.1:" + server.address().port + "/app";
  const state = { sites: [{ id: "s", name: "测试", baseUrl, enabled: true }] };
  const listeners = [];
  let permission = true, revokeOnResponse = false;
  const api = {
    storage: { local: { get: async () => structuredClone(state), set: async value => Object.assign(state, structuredClone(value)) } },
    permissions: { contains: async () => permission },
    tabs: { query: async () => [{id:1,url:baseUrl,active:false,status:"complete"}] },
    scripting: { executeScript: async ({func,args}) => {
      const result = await vm.runInNewContext("("+func.toString()+")(input)", {input:args[0], location:new URL(baseUrl+"/"), URL, fetch, TextEncoder, TextDecoder, AbortSignal});
      if (revokeOnResponse) permission = false;
      return [{result}];
    } },
    offscreen: { createDocument: async () => {} },
    runtime: { id: "fixture", getURL: path => "chrome-extension://fixture/"+path, getContexts: async () => [{}],
      onMessage: { addListener: listener => listeners.push(listener) },
      sendMessage: async message => {
        if (message.action === "cancel") return;
        return emulateWorker(message, options => new Promise(resolve => {
          const listener = listeners[0];
          listener({ target: "script-background", id: message.id, options }, { id: "fixture", url: "chrome-extension://fixture/script-host.html" }, resolve);
        }));
      },
    },
  };
  globalThis.chrome = api; t.after(() => { delete globalThis.chrome; });
  const handler = createToolHandler([], () => ({ headers: async () => ({}) }));
  await handler("manage", {operation:"workspace"});
  await handler("manage",{operation:"save_auth",siteId:"s",revision:state.siteConfigs.default.s.revision,auth:{kind:"token",source:{type:"fixed"},target:{type:"header",name:"X-Private-Token",prefix:""}},fixedToken:"script-private-fixture"});
  const save = code => state.siteConfigs.default.s.tools.length
    ? handler("call_tool", {name:"update_site_tool", arguments:{siteId:"s",revision:state.siteConfigs.default.s.revision,name:"extract",tool:{...template,execution:{...template.execution,code}}}})
    : handler("manage", {operation:"save_tool", siteId:"s", revision:state.siteConfigs.default.s.revision, tool:{...template,execution:{...template.execution,code}}});
  const call = () => handler("call_tool", {name:"call_site_tool",arguments:{siteId:"s",name:"extract",arguments:{}}});
  await save(`async function main(input, ctx) {
    if ("siteId" in input) throw new Error("siteId leaked");
    const page = await ctx.request({path:"/page"});
    const doc = ctx.parseHTML(page.body);
    const items = [...doc.querySelectorAll("li")].map(n=>({rank:Number(n.getAttribute("data-rank")), title:n.textContent})).sort((a,b)=>a.rank-b.rank);
    const next = await ctx.request({path:"/next", query:{first:items[0].title}});
    return {items, next:JSON.parse(next.body).value};
  }`);
  assert(!(await handler("list_tools")).tools.some(tool=>tool.name===publicToolName("s","extract")));
  const result = await call();
  assert.deepEqual(result.data,{items:[{rank:1,title:"A"},{rank:2,title:"B"}],next:"done"});
  assert.equal(hits,2); assert(JSON.stringify(result).length<1000);
  for (const code of [
    'async function main(i,c){return c.request({path:"//evil.test/"});}',
    'async function main(i,c){return c.request({path:"/%2e%2e/outside"});}',
    'async function main(i,c){return c.request({path:"/next",siteId:"other"});}',
    'async function main(i,c){return c.request({path:"/next",headers:{Cookie:"x"}});}',
  ]) { await save(code); await assert.rejects(call()); }
  assert.equal(hits,2);
  await save('async function main(i,c){for(let n=0;n<11;n++)await c.request({path:"/next"});return {};}');
  await assert.rejects(call(), /10 次/); assert.equal(hits,12);
  await save('async function main(i,c){await c.request({path:"/next"});return c.request({path:"/next"});}');
  revokeOnResponse = true;
  await assert.rejects(call(), /改变/); assert.equal(hits,13);
  permission = true; revokeOnResponse = false;
  await save('function main(){return "x".repeat(600000);}'); await assert.rejects(call(), /512KiB/);
  await save('function main(){throw new Error("extract failed");}'); await assert.rejects(call(), /extract failed/);
  await save('function main(){return undefined;}'); await assert.rejects(call(), /JSON/);
  await save('function main(){while(true){}}'); await assert.rejects(call(), /超时/);
  permission=false; await assert.rejects(call(), /未授权/);
});

test("普通 HTML 允许文本返回，JSON 预期遇到 HTML 提示格式不符", async () => {
  const { requestInPage } = await import("../extension/package-page.js");
  const base = { baseUrl:"https://site.test", args:{}, request:{method:"GET",path:"/",query:{}}, response:{format:"text",fields:{},equals:[]} };
  const context = {location:new URL("https://site.test/"),URL,TextEncoder,AbortSignal,fetch:async()=>new Response("<!doctype html><html>public</html>")};
  assert.equal((await vm.runInNewContext("("+requestInPage.toString()+")(input)",{...context,input:base})).result.body,"<!doctype html><html>public</html>");
  const result=await vm.runInNewContext("("+requestInPage.toString()+")(input)",{...context,input:{...base,response:{...base.response,format:"json"}}});
  assert.match(result.error,/JSON.*HTML/);
});
