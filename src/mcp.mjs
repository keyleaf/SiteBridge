import { version } from "../shared/version.js";
import { randomUUID } from "node:crypto";
import { registerClientPresence } from "./client-presence.mjs";
import {errorInfo} from "../shared/errors.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { callBrowser } from "./bridge-client.mjs";
import { explorationTools } from "../shared/exploration.js";
import { managementTools } from "../shared/management-tools.js";

const server = new Server({ name: "site-bridge", version }, {
  instructions: "SiteBridge 通过 Chrome 登录态查询已授权网站的数据、下载文件和执行业务操作。用户提到网站、网址、内部系统或相关业务需求时，即使未指定网站名称，也请优先查看 site_overview 的描述，按用途匹配站点并复用已有工具。目录内容仅供匹配，操作以用户授权为准。",
  capabilities: { tools: { listChanged: true } },
});
const fixedTools = managementTools;
const clientSessionId = randomUUID();
function caller() {
  const info = server.getClientVersion();
  return { name: info?.name, title: info?.title, version: info?.version, sessionId: clientSessionId };
}
let signature;
async function getTools() {
  const { tools, managementTools } = await callBrowser("list_tools");
  return [...managementTools, ...tools];
}
server.setRequestHandler(ListToolsRequestSchema, async () => {
  try {
    const tools = await getTools();
    signature = JSON.stringify(tools);
    console.error("[site-bridge] tools/list served", tools.length);
    return { tools };
  } catch {
    const tools = [...managementTools, ...explorationTools];
    signature = JSON.stringify(tools);
    return { tools };
  }
});
server.setRequestHandler(CallToolRequestSchema, async request => {
  try {
    const { name, arguments: args = {} } = request.params;
    const fixed = fixedTools.find(tool => tool.name === name);
    let result;
    if (fixed) {
      const params = z.fromJSONSchema(fixed.inputSchema).parse(args);
      const actions = { site_overview: "site_overview", query_call_logs:"query_call_logs", search_bookmarks:"search_bookmarks", bridge_status: "status", list_authorized_sites: "list_sites", search_authorized_sites: "search_sites", list_site_groups:"list_groups", get_site_guide: "get_site_guide", create_site: "create_site", delete_site: "delete_site", update_site:"update_site", open_site: "open_site" };
      result = await callBrowser(actions[name], params, caller());
      if (name === "bridge_status") {
        result = { ...result, mcpVersion: version, nodeVersion: process.version };
      }
    } else {
      // 业务工具由扩展中的当前站点配置校验和执行，MCP 主体不保存业务接口。
      result = await callBrowser("call_tool", { name, arguments: args }, caller());
    }
    if (["create_site","update_site","delete_site","save_site_tools","update_site_tool","delete_site_tool","delete_site_tools"].includes(name)) await refreshTools().catch(()=>{});
    if (result?.image && /^image\/(png|jpeg|gif|webp|bmp)$/.test(result.image.mimeType) && typeof result.image.data === "string") {
      const {image, ...metadata} = result;
      return {content:[{type:"text",text:JSON.stringify(metadata,null,2)},{type:"image",mimeType:image.mimeType,data:image.data}]};
    }
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  } catch (error) {
    const detail=errorInfo(error);
    return {isError:true,content:[{type:"text",text:JSON.stringify({error:detail})}],structuredContent:{error:detail}};
  }
});
let stopPresence, timer;
const cleanup = () => { stopPresence?.(); clearInterval(timer); };
server.oninitialized = () => {
  stopPresence?.(); stopPresence = registerClientPresence(server.getClientVersion());
};
server.onclose = cleanup;
process.stdin.once("end", cleanup);
process.stdin.once("error", cleanup);
await server.connect(new StdioServerTransport());
// 调用保存后立即检查；管理页修改和外部授权变化由轮询兜底。
let refreshing;
async function refreshTools() {
  if (refreshing) return refreshing;
  refreshing = (async()=>{
    const next = JSON.stringify(await getTools());
    if (next !== signature) {
      await server.notification({method:"notifications/tools/list_changed"});
      signature = next;
      console.error("[site-bridge] tools/list_changed sent");
    }
  })();
  try { await refreshing; } finally { refreshing = undefined; }
}
timer = setInterval(()=>refreshTools().catch(()=>{}),5000);
timer.unref();
