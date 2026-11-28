const frame = document.querySelector("#sandbox");
const ready = new Promise(resolve => frame.addEventListener("load", resolve, { once: true }));
frame.src = "script-sandbox.html";
const runs = new Map();
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || message.target !== "script-host") return;
  if (message.action === "cancel") { runs.get(message.id)?.postMessage({ kind: "cancel" }); return; }
  if (message.action !== "run") return;
  void (async () => {
    await ready;
    if (runs.size >= 4) throw new Error("同时最多运行四个脚本任务（含钩子），请稍后重试");
    const channel = new MessageChannel(), port = channel.port1;
    runs.set(message.id, port);
    let finished = false;
    const finish = value => {
      if (finished) return;
      finished = true; clearTimeout(timer); runs.delete(message.id); port.close(); reply(value);
    };
    const timer = setTimeout(() => {
      port.postMessage({ kind: "cancel" });
      finish({ error: "脚本执行超时；请核对已发出的请求结果" });
    }, message.timeoutMs + 500);
    port.onmessage = async ({ data }) => {
      if (finished) return;
      if (data?.kind === "request") {
        let answer;
        try { answer = await chrome.runtime.sendMessage({ target: "script-background", id: message.id, options: data.options }); }
        catch { answer = { error: "请求代理已断开" }; }
        if (!finished) port.postMessage({ kind: "reply", id: data.id, ...answer });
      } else if (data?.kind === "result") finish({ result: data.result });
      else if (data?.kind === "error") finish({ error: data.error, errorInfo: data.errorInfo });
    };
    port.start();
    frame.contentWindow.postMessage({ kind: "run-script", code: message.code, input: message.input, timeoutMs: message.timeoutMs, hookStage: message.hookStage }, "*", [channel.port2]);
  })().catch(error => reply({ error: error.message }));
  return true;
});
