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
const handleTool = createDefaultHandler(authorization, store);
import { getNetworkRecorder } from "./network-recorder.js";

getNetworkRecorder().register().catch(console.error);

const hostName = "com.chrome_mcp_bridge.host";
let port;
let reconnectTimer;

function connect() {
  clearTimeout(reconnectTimer);
  if (port) return;
  chrome.storage.session.set({ bridgeStatus: "正在连接本地服务", clientPresence:null });
  try {
    port = chrome.runtime.connectNative(hostName);
    port.onMessage.addListener(async message => {
      if (message.action === "client_presence") {
        await chrome.storage.session.set({clientPresence:message.params}); return;
      }
      try {
        const result = await handleTool(message.action, message.params);
        port?.postMessage({ id: message.id, result });
      } catch (error) {
        port?.postMessage({ id: message.id, error: error.message,errorDetails:errorInfo(error) });
      }
    });
    port.onDisconnect.addListener(() => {
      const reason = chrome.runtime.lastError?.message || "本地服务已断开";
      port = null;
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
