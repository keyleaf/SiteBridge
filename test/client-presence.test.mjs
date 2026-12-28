import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {setTimeout as pause} from "node:timers/promises";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StdioClientTransport} from "@modelcontextprotocol/sdk/client/stdio.js";
import {encodeFrame,frameDecoder} from "../src/frames.mjs";
import {registerClientPresence,clientPresenceSummary} from "../src/client-presence.mjs";

async function until(predicate) {
  const deadline=Date.now()+8000;
  while(Date.now()<deadline) { if(predicate()) return; await pause(20); }
  assert.fail("客户端状态未在期限内更新");
}
async function startHost(work, reports, onPresence = () => {}) {
  const host=spawn(process.execPath,["src/native-host.mjs"],{cwd:process.cwd(),env:{...process.env,CHROME_MCP_BRIDGE_DIR:work},stdio:["pipe","pipe","pipe"]});
  let errors="";host.stderr.on("data",chunk=>{errors+=chunk;});
  host.stdout.on("data",frameDecoder(message=>{
    if(message.action==="client_presence") { reports.push(message.params); onPresence(message); }
    else host.stdin.write(encodeFrame({id:message.id,result:message.action==="list_tools"?{tools:[],managementTools:[]}:{connected:true}}));
  }));
  await until(()=>reports.length>0||host.exitCode!==null);
  assert.equal(host.exitCode,null,errors);
  return host;
}
async function stopHost(host) {
  if(!host||host.exitCode!==null) return;
  const exited=once(host,"exit");host.kill("SIGTERM");await exited;
}

test("应用按握手 name 合并，会话数独立；未识别客户端不错误合并",()=>{
  const summary=clientPresenceSummary(new Map([
    [1,{name:"ChatGPT",version:"1"}],[2,{name:"chatgpt",version:"2"}],
    [3,{name:"WorkBuddy",version:"1"}],[{},{}],[{},{}],
  ]));
  assert.equal(summary.count,4);assert.equal(summary.sessionCount,5);
  const app=summary.clients.find(app=>app.name==="ChatGPT");
  assert.equal(app.sessionCount,2);assert.deepEqual(app.versions,["1","2"]);
});

test("真实 MCP 握手登记、普通请求不增加计数、应用去重、断开及桥接重启",{timeout:30000},async t=>{
  const work=await fs.mkdtemp(path.join(os.tmpdir(),"cmb-presence-"));
  let reports=[],host=await startHost(work,reports);
  const clients=[];
  t.after(async()=>{await Promise.all(clients.map(client=>client.close().catch(()=>{})));await stopHost(host);await fs.rm(work,{recursive:true,force:true});});
  async function open(name) {
    const client=new Client({name,version:"1.0"}); clients.push(client);
    await client.connect(new StdioClientTransport({command:process.execPath,args:["src/mcp.mjs"],env:{...process.env,CHROME_MCP_BRIDGE_DIR:work}}));return client;
  }
  const [chatA,chatB,buddy]=await Promise.all([open("ChatGPT"),open("ChatGPT"),open("WorkBuddy")]);
  await until(()=>reports.at(-1)?.sessionCount===3);
  assert.equal(reports.at(-1).count,2);
  assert.equal(reports.at(-1).clients.find(client=>client.name==="ChatGPT").sessionCount,2);
  await chatA.listTools();await chatB.listTools();await buddy.listTools();
  assert.equal(reports.at(-1).count,2);assert.equal(reports.at(-1).sessionCount,3);
  await chatA.close();await until(()=>reports.at(-1)?.sessionCount===2);assert.equal(reports.at(-1).count,2);
  await stopHost(host);reports=[];host=await startHost(work,reports);
  await until(()=>reports.at(-1)?.sessionCount===2);assert.equal(reports.at(-1).count,2);
  await chatB.close();await until(()=>reports.at(-1)?.count===1);assert.equal(reports.at(-1).clients[0].name,"WorkBuddy");
  await buddy.close();await until(()=>reports.at(-1)?.count===0);
});

test("桥接未就绪时重试、关闭后停止重试，登记不依赖调用工具",{timeout:15000},async t=>{
  const work=await fs.mkdtemp(path.join(os.tmpdir(),"cmb-presence-retry-")),reports=[];
  const stop=registerClientPresence({name:"idle-client",version:"1"},{path:path.join(work,"bridge.sock"),retryMs:40});
  let host;
  t.after(async()=>{stop();await stopHost(host);await fs.rm(work,{recursive:true,force:true});});
  await pause(80);host=await startHost(work,reports);
  await until(()=>reports.at(-1)?.count===1);stop();await until(()=>reports.at(-1)?.count===0);
  await pause(120);assert.equal(reports.at(-1).count,0);
  // A short-lived request connection isn't a client registration.
  await new Promise((resolve,reject)=>{
    const socket=net.createConnection(path.join(work,"bridge.sock"));
    socket.on("connect",()=>socket.write(encodeFrame({action:"status",params:{}})));
    socket.on("data",()=>{});socket.on("end",resolve);socket.on("error",reject);
  });
  assert.equal(reports.at(-1).count,0);
});

test("MCP stdin 结束立即移除在线登记，不留下常驻连接",{timeout:15000},async t=>{
  const work=await fs.mkdtemp(path.join(os.tmpdir(),"cmb-presence-eof-")),reports=[];
  const host=await startHost(work,reports);
  const child=spawn(process.execPath,["src/mcp.mjs"],{env:{...process.env,CHROME_MCP_BRIDGE_DIR:work},stdio:["pipe","pipe","pipe"]});
  child.stderr.resume();
  t.after(async()=>{if(child.exitCode===null)child.kill("SIGTERM");await stopHost(host);await fs.rm(work,{recursive:true,force:true});});
  let buffer="";
  child.stdout.on("data",chunk=>{
    buffer+=chunk;
    while(buffer.includes("\n")) {
      const i=buffer.indexOf("\n"),line=buffer.slice(0,i);buffer=buffer.slice(i+1);
      const message=JSON.parse(line);
      if(message.id===1)child.stdin.write(JSON.stringify({jsonrpc:"2.0",method:"notifications/initialized"})+"\n");
    }
  });
  child.stdin.write(JSON.stringify({jsonrpc:"2.0",id:1,method:"initialize",params:{protocolVersion:"2025-03-26",capabilities:{},clientInfo:{name:"EOF fixture",version:"1"}}})+"\n");
  await until(()=>reports.at(-1)?.count===1);child.stdin.end();
  await until(()=>reports.at(-1)?.count===0);await until(()=>child.exitCode!==null);
});

test("手动检查连接可在没有 MCP 客户端时取得带请求 ID 的实时回复", async t => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), "sb-check-"));
  const messages = [];
  const host = await startHost(work, [], message => messages.push(message));
  t.after(async () => {
    await stopHost(host);
    await fs.rm(work, {recursive:true, force:true});
  });
  host.stdin.write(encodeFrame({action:"check_connection", id:"check-1"}));
  await until(() => messages.some(message => message.id === "check-1"));
  assert.equal(messages.find(message => message.id === "check-1").params.count, 0);
});

test("本地服务就绪和 MCP 新连接均可独立触发过期日志清理", async t => {
  const { createMcpCallLog } = await import("../src/mcp-call-log.mjs");
  const { DatabaseSync } = await import("node:sqlite");
  const work = await fs.mkdtemp(path.join(os.tmpdir(), "sb-log-"));
  const log = createMcpCallLog(path.join(work, "logs"), { now: () => 1 });
  let host, stop, db;
  t.after(async () => {
    stop?.();
    await stopHost(host);
    db?.close();
    await log.close();
    await fs.rm(work, { recursive: true, force: true });
  });
  await log.start({ tool: "before_start" });
  db = new DatabaseSync((await log.settings()).file);
  const count = db.prepare("SELECT COUNT(*) AS n FROM mcp_calls");
  host = await startHost(work, []);
  await until(() => count.get().n === 0);
  // Simulate a new local day without restarting the native host.
  db.exec("UPDATE mcp_log_settings SET cleanupDay='2000-1-1'");
  await log.start({ tool: "before_connect" });
  assert.equal(count.get().n, 1);
  stop = registerClientPresence({ name: "cleanup-test" }, { path: path.join(work, "bridge.sock") });
  await until(() => count.get().n === 0);
});
