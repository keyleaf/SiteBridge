import { createReleaseUpdater } from "./release-update.mjs";
import { z } from "zod";
import { managementTools } from "../shared/management-tools.js";
import path from "node:path";
import { createMcpCallLog } from "./mcp-call-log.mjs";
import { clientPresenceSummary } from "./client-presence.mjs";
import fs from "node:fs/promises";
import net from "node:net";
import { randomUUID } from "node:crypto";
import { socketPath, runtimeDir, windows, pipeKey } from "./paths.mjs";
import { encodeFrame, frameDecoder, maxResponseFrameBytes } from "./frames.mjs";

await fs.mkdir(runtimeDir, { recursive: true, mode: 0o700 });
if (!windows) await fs.chmod(runtimeDir, 0o700);
const callLogs = createMcpCallLog(path.join(runtimeDir, "logs"));
const pending = new Map();
const connections = new Set();
const clients = new Map();
function cleanupLogsOnConnect() {
  void callLogs.cleanupOnConnect().then(deleted => {
    if (deleted && !closing) process.stdout.write(encodeFrame({action:"mcp_call_log_changed"}));
  }).catch(error => console.error("Call log cleanup failed", error));
}
function publishClients(id) {
  if (!closing) process.stdout.write(encodeFrame({action:"client_presence",id,params:clientPresenceSummary(clients)}));
}
const actions = new Set(["site_overview", "search_bookmarks", "status", "list_sites", "search_sites", "list_groups", "list_tools", "get_site_guide", "create_site", "delete_site", "update_site", "open_site", "call_tool"]);
let closing = false;

function reply(socket, response) {
  if (socket.destroyed) return;
  try { socket.end(encodeFrame(response, maxResponseFrameBytes)); }
  catch { socket.end(encodeFrame({ error: "响应编码后超过 8MiB 桥接消息限制" })); }
}

const updateRelease = createReleaseUpdater(runtimeDir);
const decodeChrome = frameDecoder(response => {
  // Only Native Messaging accepts updates. No socket/MCP action forwards them.
  if (response.action === "release_update") {
    const send = payload => process.stdout.write(encodeFrame({action:"release_result",id:response.id,...payload}));
    void updateRelease(response.operation,response.expected,response.id).then(
      result => {
        if (!result.handedOff) return send({result});
        shutdown();
      },
      error => send({error:/^update\.[a-z]+$/.test(error.message) ? error.message :
        response.operation === "check" ? "update.network" : "update.failed"})
    );
    return;
  }
  if (response.action === "check_connection") {
    if (server.listening) publishClients(response.id);
    else server.once("listening", () => publishClients(response.id));
    return;
  }
  if (response.action === "mcp_call_log") {
    const operations = { start: callLogs.start, finish: callLogs.finish, list: callLogs.list, clear: callLogs.clear, settings: callLogs.settings, configure: callLogs.configure };
    const operation = operations[response.operation];
    if (!operation) return;
    void operation(response.params || {}).then(result => {
      process.stdout.write(encodeFrame({action:"mcp_call_log_result",id:response.id,result}));
      if (response.operation !== "list") process.stdout.write(encodeFrame({action:"mcp_call_log_changed"}));
    }, () => process.stdout.write(encodeFrame({action:"mcp_call_log_result",id:response.id,error:"调用日志文件操作失败"})));
    return;
  }
  const item = pending.get(response.id);
  if (!item) return;
  pending.delete(response.id);
  clearTimeout(item.timer);
  reply(item.socket, { result: response.result, error: response.error, errorDetails:response.errorDetails });
}, maxResponseFrameBytes);
process.stdin.on("data", chunk => {
  try { decodeChrome(chunk); }
  catch { shutdown(); }
});

const server = net.createServer(socket => {
  connections.add(socket);
  socket.on("error", () => socket.destroy());
  socket.on("close", () => {
    connections.delete(socket);
    if (clients.delete(socket)) publishClients();
    for (const [id, item] of pending) {
      if (item.socket === socket) {
        clearTimeout(item.timer);
        pending.delete(id);
      }
    }
  });
  let dispatched = false;
  const decode = frameDecoder(request => {
    if (dispatched) return;
    dispatched = true;
    if (windows && request.pipeKey !== pipeKey) return socket.destroy();
    if (request.action === "register_client") {
      const params = request.params || {};
      const clean = (value, max) => typeof value === "string" ? value.trim().slice(0,max) : "";
      // Bound the report sent through Native Messaging independently of tool traffic.
      if (clients.size >= 1000) return reply(socket, {error:"客户端会话数量已达上限"});
      clients.set(socket, {name:clean(params.name,120),title:clean(params.title,120),version:clean(params.version,80)});
      socket.setTimeout(0);
      socket.write(encodeFrame({result:{registered:true}})); publishClients(); cleanupLogsOnConnect(); return;
    }
    if (request.action === "query_call_logs") {
      void (async () => {
        const schema = managementTools.find(tool => tool.name === "query_call_logs").inputSchema;
        const params = z.fromJSONSchema(schema).parse(request.params || {});
        if (params.startTime !== undefined && params.endTime !== undefined && params.startTime > params.endTime) throw new Error("startTime 不能晚于 endTime");
        const offset = params.offset ?? 0, limit = params.limit ?? 20;
        const {rows,total} = await callLogs.list({...params,offset,limit,includeArguments:params.includeArguments ?? false});
        reply(socket,{result:{rows,total,offset,limit,hasMore:offset+rows.length<total,durationUnit:"ms",timeUnit:"unix_ms"}});
      })().catch(error => reply(socket,{error:error.message}));
      return;
    }
    if (!actions.has(request.action)) return reply(socket, { error: "不支持的工具" });
    const id = randomUUID();
    const timer = setTimeout(() => {
      pending.delete(id);
      reply(socket, { error: "浏览器响应超时",errorDetails:{code:"BRIDGE_TIMEOUT",message:"浏览器响应超时",phase:"transport",outcome:"unknown",nextAction:"无法确认执行结果，先核对已保存配置或业务结果，不自动重试"} });
    }, 28000);
    pending.set(id, { socket, timer });
    process.stdout.write(encodeFrame({ id, action: request.action, params: request.params, client: request.client }));
  });
  socket.on("data", chunk => {
    try { decode(chunk); }
    catch { reply(socket, { error: "请求格式无效" }); }
  });
  socket.setTimeout(30000, () => socket.destroy());
});

// 活跃的其他浏览器实例不能被后启动的实例抢占。
async function removeStaleSocket() {
  try { await fs.lstat(socketPath); }
  catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  await new Promise((resolve, reject) => {
    const probe = net.createConnection(socketPath);
    probe.on("connect", () => {
      probe.destroy();
      reject(new Error("另一个 Chrome 已连接此桥接实例"));
    });
    probe.on("error", async error => {
      if (error.code !== "ECONNREFUSED" && error.code !== "ENOENT") return reject(error);
      try { await fs.unlink(socketPath); resolve(); }
      catch (unlinkError) {
        if (unlinkError.code === "ENOENT") resolve();
        else reject(unlinkError);
      }
    });
  });
}
if (!windows) await removeStaleSocket();
server.listen(socketPath, async () => {
  try { if (!windows) await fs.chmod(socketPath, 0o600); publishClients(); cleanupLogsOnConnect(); }
  catch { shutdown(); }
});
server.on("error", shutdown);

function shutdown() {
  if (closing) return;
  closing = true;
  for (const item of pending.values()) clearTimeout(item.timer);
  for (const socket of connections) socket.destroy();
  server.close(() => { void callLogs.close().finally(() => process.exit(0)); });
  process.stdin.destroy();
}
process.stdin.on("end", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
