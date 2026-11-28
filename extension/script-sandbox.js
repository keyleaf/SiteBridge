import workerSource from "./script-worker.generated.js";

// Each invocation gets its own Worker: terminate() stops synchronous infinite loops too.
window.addEventListener("message", event => {
  if (event.source !== parent || event.data?.kind !== "run-script" || !event.ports[0]) return;
  const port = event.ports[0];
  const blob = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
  const worker = new Worker(blob);
  URL.revokeObjectURL(blob);
  let finished = false;
  const finish = message => {
    if (finished) return;
    finished = true; clearTimeout(timer); worker.terminate();
    port.postMessage(message); port.close();
  };
  const timer = setTimeout(() => finish({ kind: "error", error: "脚本执行超时，已终止；已发出的请求可能仍在完成，修改操作请先核对结果，勿直接重试" }), event.data.timeoutMs);
  worker.onmessage = ({ data }) => {
    if (finished) return;
    if (data?.kind === "request") port.postMessage(data);
    else if (["result", "error"].includes(data?.kind)) finish(data);
  };
  worker.onerror = () => finish({ kind: "error", error: "脚本执行失败，请检查代码" });
  port.onmessage = ({ data }) => {
    if (data?.kind === "cancel") finish({ kind: "error", error: "脚本执行已取消" });
    else if (!finished && data?.kind === "reply") worker.postMessage(data);
  };
  port.start();
  worker.postMessage({ kind: "run", code: event.data.code, input: event.data.input, hookStage: event.data.hookStage });
});
