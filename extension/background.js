import { registerDownloadDirectory } from "./download-settings.js";
import { createCallLog } from "./call-log.js";
import { createCloudSync } from './gist-sync.js';
import {errorInfo} from "../shared/errors.js";
import { createDefaultHandler } from "./handlers.js";
import { createHostAuthorization } from "./host-authorization.js";
import { createSiteStore } from "./site-store.js";
import definitions from "./packages.generated.js";

void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).catch(() => {});

const store = createSiteStore(() => chrome, definitions);
const cloudSync=createCloudSync(chrome,store,{stop:site=>getNetworkRecorder().stop(site)});
const authorization = createHostAuthorization(chrome, store);
authorization.register();
const callLog = createCallLog(requestCallLog, () => store.directory());
const handleTool = createDefaultHandler(authorization, store);
import { getNetworkRecorder } from "./network-recorder.js";

getNetworkRecorder().register().catch(console.error);
registerDownloadDirectory(chrome);

const hostName = "com.chrome_mcp_bridge.host";
let port;
let reconnectTimer;
const logRequests = new Map();
function requestCallLog(operation, params = {}) {
  if (!port) return Promise.reject(new Error("本地服务未连接"));
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      logRequests.delete(id);
      reject(new Error("读取调用日志超时"));
    }, 15000);
    logRequests.set(id, { resolve, reject, timer });
    port.postMessage({action:"mcp_call_log",id,operation,params});
  });
}


function connect() {
  clearTimeout(reconnectTimer);
  if (port) return;
  chrome.storage.session.set({ bridgeStatus: "正在连接本地服务", clientPresence:null });
  try {
    port = chrome.runtime.connectNative(hostName);
    port.onMessage.addListener(async message => {
      if (message.action === "mcp_call_log_result") {
        const pending = logRequests.get(message.id);
        if (pending) {
          clearTimeout(pending.timer);
          logRequests.delete(message.id);
          if (message.error) pending.reject(new Error(message.error));
          else pending.resolve(message.result);
        }
        return;
      }
      if (message.action === "mcp_call_log_changed") {
        void chrome.storage.session.set({mcpCallLogRevision:crypto.randomUUID()});
        return;
      }
      if (message.action === "client_presence") {
        await chrome.storage.session.set({clientPresence:message.params}); return;
      }
      const started = performance.now();
      let logId;
      if (message.action !== "list_tools") {
        try { logId = await callLog.begin(message.action, message.params, message.client); }
        catch (error) { console.error("Call log write failed", error); }
      }
      try {
        const result = await handleTool(message.action, message.params);
        if (logId) await callLog.finish(logId, Math.round(performance.now() - started)).catch(console.error);
        port?.postMessage({ id: message.id, result });
      } catch (error) {
        if (logId) await callLog.finish(logId, Math.round(performance.now() - started), error).catch(console.error);
        port?.postMessage({ id: message.id, error: error.message,errorDetails:errorInfo(error) });
      }
    });
    port.onDisconnect.addListener(() => {
      const reason = chrome.runtime.lastError?.message || "本地服务已断开";
      port = null;
      for (const pending of logRequests.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("本地服务未连接"));
      }
      logRequests.clear();
      chrome.storage.session.set({ bridgeStatus: reason, clientPresence:null });
      reconnectTimer = setTimeout(connect, 5000);
    });
    chrome.storage.session.set({ bridgeStatus: "本地服务已连接" });
  } catch {
    port = null;
    chrome.storage.session.set({ bridgeStatus: "连接失败，请检查 Native Host 安装", clientPresence:null });
  }
}
chrome.runtime.onInstalled.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if(message.action==='cloud_sync'){
    // Credentials and snapshots are restricted to our own settings page, never exposed as MCP tools.
    if(sender.url?.split(/[?#]/)[0]!==chrome.runtime.getURL('options.html'))return;
    cloudSync(message.operation,message.params||{}).then(result=>reply({ok:true,result}),error=>reply({ok:false,error:error.message}));return true;
  }
  if (message.action === "manage") {
    const params = message.params || {};
    if (["list_call_logs", "clear_call_logs", "get_call_log_settings", "save_call_log_settings"].includes(params.operation)) {
      if (sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL("options.html")) return;
      const methods = {
        list_call_logs: () => callLog.list(params),
        clear_call_logs: () => callLog.clear(),
        get_call_log_settings: () => requestCallLog("settings"),
        save_call_log_settings: () => requestCallLog("configure", {retentionDays:params.retentionDays}),
      };
      const job = methods[params.operation]();
      job.then(result => reply({ok:true,result}), error => reply({ok:false,error:error.message}));
      return true;
    }
    if (params.operation === "set_workspace_lock" && sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL("options.html")) return;
    const result = params.operation === "set_workspace_lock"
      ? store.setWorkspaceLock(params.workspaceId, params.locked)
      : handleTool("manage", params);
    result.then(
      result => reply({ ok: true, result }), error => reply({ ok: false, error: error.issues ? error.issues.slice(0, 3).map(i => i.path.join(".") + ": " + i.message).join("；") : error.message }),
    );
    return true;
  }
  if (message.action === "clear_capture" && typeof message.siteId === "string" && typeof message.workspaceId === "string") {
    getNetworkRecorder().stop({ id: message.siteId, workspaceId:message.workspaceId }).then(
      () => reply({ ok: true }), error => reply({ ok: false, error: error.message }),
    );
    return true;
  }
  if (message.action !== "reconnect") return;
  const alreadyConnected = Boolean(port);
  connect();
  reply({ ok: true, alreadyConnected });
});
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
connect();
