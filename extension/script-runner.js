import { BridgeError, errorInfo } from "../shared/errors.js";
const jobs = new Map();
let creating, registered = false;
async function ensureHost(api) {
  const documentUrl = api.runtime.getURL("script-host.html");
  if ((await api.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [documentUrl] })).length) return;
  if (!creating) creating = api.offscreen.createDocument({ url: "script-host.html", reasons: ["WORKERS", "IFRAME_SCRIPTING"], justification: "在隔离的可终止 Worker 中执行用户维护的站点工具脚本" }).finally(() => { creating = undefined; });
  await creating;
}
export function registerScriptRequests(api = chrome) {
  if (registered) return;
  registered = true;
  api.runtime.onMessage.addListener((message, sender, reply) => {
    if (message.target !== "script-background") return;
    if (sender.id !== api.runtime.id || sender.url !== api.runtime.getURL("script-host.html")) return;
    const job = jobs.get(message.id);
    if (!job || Date.now() > job.deadline) { reply({ error: "脚本调用已结束或超时" }); return; }
    if (++job.requests > 10) { reply({ error: "单次脚本最多请求 10 次" }); return; }
    job.request(message.options).then(result => reply({ result }), error => reply({ error: error.message, errorInfo: errorInfo(error) }));
    return true;
  });
}
export async function runScript(execution, input, request, api = chrome) {
  registerScriptRequests(api);
  if (jobs.size >= 4) throw new Error("同时最多运行四个脚本任务（含钩子），请稍后重试");
  await ensureHost(api);
  const id = crypto.randomUUID(), timeoutMs = execution.timeoutMs;
  let timer;
  jobs.set(id, { request, requests: 0, deadline: Date.now() + timeoutMs });
  try {
    const answer = await Promise.race([
      api.runtime.sendMessage({ target: "script-host", action: "run", id, code: execution.code, input, timeoutMs, hookStage: execution.hookStage }),
      new Promise((_, reject) => { timer = setTimeout(() => {
        void api.runtime.sendMessage({ target: "script-host", action: "cancel", id }).catch(() => {});
        reject(new Error("脚本执行超时；已发出的修改请求请先核对结果，勿直接重试"));
      }, timeoutMs + 1000); }),
    ]);
    if (!answer || answer.error) {
      if (answer?.errorInfo && ["HOOK_BEFORE_FAILED","HOOK_AFTER_FAILED","INVALID_FINAL_REQUEST"].includes(answer.errorInfo.code)) {
        const {code,message,...details}=answer.errorInfo;
        throw new BridgeError(code,answer.error,details);
      }
      throw new Error(answer?.error || "脚本执行器未返回结果");
    }
    const json = JSON.stringify(answer.result);
    if (json === undefined || new TextEncoder().encode(json).length > 512 * 1024) throw new Error("脚本结果无效或超过 512KiB");
    return answer.result;
  } finally { clearTimeout(timer); jobs.delete(id); }
}
