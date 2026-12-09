import { DOMParser } from "linkedom";

// Runs in a disposable Worker inside the sandbox, never in the website or extension world.
export function installScriptWorker(scope) {
  const send = scope.postMessage.bind(scope);
  const pending = new Map();
  let sequence = 0, started = false;
  scope.onmessage = async ({ data }) => {
    if (data?.kind === "reply") {
      const item = pending.get(data.id);
      if (!item) return;
      pending.delete(data.id);
      if (data.error) { const error=new Error(data.error); if(data.errorInfo)error.bridgeInfo=data.errorInfo; item.reject(error); } else item.resolve(data.result);
      return;
    }
    if (data?.kind !== "run" || started) return;
    started = true;
    try {
      const ctx = Object.freeze({
        request: options => new Promise((resolve, reject) => {
          const id = ++sequence;
          pending.set(id, { resolve, reject });
          try { send({ kind: "request", id, options }); }
          catch (error) { pending.delete(id); reject(error); }
        }),
        download: options => ctx.request({capability:"download",options}),
        cookies: Object.freeze({ get: (name, path) => ctx.request({capability:"cookie",name,...(path === undefined ? {} : {path})}) }),
        storage: Object.freeze({ get: (area, key) => ctx.request({capability:"storage",area,key}) }),
        parseHTML: text => {
          if (typeof text !== "string") throw new Error("parseHTML 需要 HTML 字符串");
          return new DOMParser().parseFromString(text, "text/html");
        },
      });
      let value;
      if (data.hookStage) {
        const freeze = value => {
          if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
          return value;
        };
        const context = Object.freeze({
          arguments: freeze(structuredClone(data.input.arguments)),
          cookies: Object.freeze({ get: name => ctx.request({ capability: "cookie", name }) }),
          storage: Object.freeze({ get: (area, key) => ctx.request({ capability: "storage", area, key }) }),
          parseHTML: ctx.parseHTML,
          ...(data.hookStage === "afterResponse" ? { request: freeze(structuredClone(data.input.request)) } : {}),
        });
        if (data.hookStage === "beforeRequest") {
          const request = { ...data.input.request, headers: new Headers(data.input.request.headers) };
          const run = new Function("request", "context", '"use strict";\n' + data.code + '\nif(typeof beforeRequest!=="function")throw new Error("必须定义 beforeRequest(request, context)");return beforeRequest(request, context);');
          const result = await run(request, context);
          if (!result || !(result.headers instanceof Headers)) throw new Error("beforeRequest 必须返回含 Headers 的 request");
          value = { ...result, headers: Object.fromEntries(result.headers) };
        } else if (data.hookStage === "afterResponse") {
          const raw = data.input.response;
          const response = new Response([101,204,205,304].includes(raw.status) ? null : raw.body, { status: raw.status, headers: raw.headers });
          Object.defineProperty(response, "url", { value: data.input.request.url });
          const run = new Function("response", "context", '"use strict";\n' + data.code + '\nif(typeof afterResponse!=="function")throw new Error("必须定义 afterResponse(response, context)");return afterResponse(response, context);');
          value = await run(response, context);
        } else throw new Error("不支持的钩子阶段");
      } else {
        const run = new Function("input", "ctx", '\"use strict\";\n' + data.code + '\nif (typeof main !== "function") throw new Error("脚本必须定义 main(input, ctx)");\nreturn main(input, ctx);');
        value = await run(data.input, ctx);
      }
      if (value === undefined) throw new Error("main 必须返回 JSON 结果");
      const json = JSON.stringify(value, (_, item) => {
        if (["undefined", "function", "symbol", "bigint"].includes(typeof item) || (typeof item === "number" && !Number.isFinite(item))) throw new Error("脚本结果必须是有效 JSON");
        return item;
      });
      if (new TextEncoder().encode(json).length > 512 * 1024) throw new Error("脚本结果超过 512KiB，请筛选或分页返回");
      send({ kind: "result", result: JSON.parse(json) });
    } catch (error) { send({ kind: "error", error: String(error?.message || error).slice(0, 2000), ...(error?.bridgeInfo ? {errorInfo:error.bridgeInfo} : {}) }); }
  };
}
if (typeof self !== "undefined" && typeof document === "undefined") installScriptWorker(self);
