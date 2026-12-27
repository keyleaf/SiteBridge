// 注入网页 MAIN world；不依赖扩展全局对象或外部函数。
export async function requestOnPage(input) {
  const base = new URL(input.baseUrl), endpoint = new URL(input.endpoint);
  const prefix = base.pathname.replace(/\/$/, "");
  const within = url => url.origin === base.origin && (url.pathname === prefix || url.pathname.startsWith(prefix + "/"));
  if ((input.executionContext !== "background" && !within(new URL(location.href))) || !within(endpoint)) return { error: "页面或接口已越出站点授权范围" };
  const method = input.method;
  if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(method)) return { error: "不支持的请求方法" };
  for (const [key, value] of Object.entries(input.authQuery || {})) endpoint.searchParams.set(key, value);
  const redirectPolicy = "follow";
  const startedAt=Date.now();
  let stage="fetch",responseStatus;
  const failureDiagnostics=error=>{
    const secrets=[...Object.values(input.authQuery||{}),...Object.values(input.authHeaders||{})].filter(value=>typeof value==="string"&&value);
    const clean=value=>secrets.reduce((text,secret)=>text.split(secret).join("[Token]"),String(value||""));
    const cause=error?.cause;
    return {executionContext:input.executionContext||"page",credentials:input.executionContext==="background"?"include":"same-origin",redirectPolicy,stage,elapsedMs:Date.now()-startedAt,
      request:{method:method,url:endpoint.origin+endpoint.pathname,queryParameters:[...new Set(endpoint.searchParams.keys())]},
      ...(responseStatus===undefined?{}:{httpStatus:responseStatus}),
      exception:{name:clean(error?.name),message:clean(error?.message),...(cause?{cause:{name:clean(cause.name),code:clean(cause.code),message:clean(cause.message)}}:{})}};
  };
  try {
    const response = await fetch(endpoint.href, {
      method, headers: { ...input.authHeaders, ...(input.body !== undefined ? { "Content-Type": input.contentType } : {}) },
      body: input.body, credentials: input.executionContext === "background" ? "include" : "same-origin", redirect: redirectPolicy, signal: AbortSignal.timeout(input.timeoutMs || 12000),
    });
    stage="response_body";responseStatus=response.status;
    if (!input.deferHttpErrors && [401, 403].includes(response.status)) return {errorCode:response.status===401?"HTTP_UNAUTHORIZED":"HTTP_FORBIDDEN",phase:"http",httpStatus:response.status,error:"接口返回 HTTP "+response.status+"，请核对认证规则、身份及账号权限；不能仅凭此结果断定登录已失效"};
    if (input.responseFormat === "image" && response.ok) {
      const mimeType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (!/^image\/(png|jpeg|gif|webp|bmp)$/.test(mimeType)) return {errorCode:"RESPONSE_FORMAT_ERROR",phase:"response",error:"接口未返回支持的图片类型"};
      const reader = response.body?.getReader();
      const chunks = [];
      let size = 0;
      if (reader) for (;;) {
        const {done,value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 4 * 1024 * 1024) {
          await reader.cancel();
          return {errorCode:"RESPONSE_TOO_LARGE",phase:"response",error:"图片超过 4MiB 限制"};
        }
        chunks.push(value);
      }
      if (!size) return {errorCode:"RESPONSE_FORMAT_ERROR",phase:"response",error:"图片响应为空"};
      let binary = "";
      for (const chunk of chunks) for (let offset=0;offset<chunk.length;offset+=8192)
        binary += String.fromCharCode(...chunk.subarray(offset,offset+8192));
      return {result:{image:{mimeType,data:btoa(binary)},status:response.status,ok:true}};
    }
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let bytes = 0, body = "";
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 4 * 1024 * 1024) { await reader.cancel(); return { error: "响应超过通用请求支持的 4MiB" }; }
        body += decoder.decode(value, { stream: true });
      }
      body += decoder.decode();
    }
    const result = { ...(input.includeHeaders ? { headers: Object.fromEntries(response.headers) } : {}), status: response.status, ok: response.ok, contentType: response.headers.get("content-type") || "", body };
    if (new TextEncoder().encode(JSON.stringify(result)).length > 8 * 1024 * 1024) return { error: "响应编码后超过 8MiB 桥接消息限制" };
    if(!response.ok) result.error={code:"HTTP_ERROR",phase:"http",httpStatus:response.status,message:"接口返回 HTTP "+response.status};
    return { result };
  } catch(error) { return {errorCode:["TimeoutError","AbortError"].includes(error?.name)?"REQUEST_TIMEOUT":"REQUEST_FAILED",phase:stage==="fetch"?"network":"response",outcome:"unknown",diagnostics:failureDiagnostics(error),error:["TimeoutError","AbortError"].includes(error?.name)?"接口请求超时，执行结果未知；不要自动重试修改请求":"接口请求失败，请检查连接或重定向；不能据此判定未登录，执行结果未知"}; }
}
