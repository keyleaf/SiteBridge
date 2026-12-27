// 此函数运行在网页 MAIN world，执行经过校验的站点请求。
export async function requestInPage(input) {
  const base = new URL(input.baseUrl);
  const prefix = base.pathname.replace(/\/$/, "");
  if (input.executionContext !== "background" && (location.origin !== base.origin || !(location.pathname === prefix || location.pathname.startsWith(prefix + "/")))) {
    return { error: "页面地址已改变，请重新打开已授权站点" };
  }
  const { request, args } = input;
  let path;
  try {
    path = request.path.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (_, key) => {
      const value = String(args[key]);
      if (args[key] === undefined || value === "." || value === ".." || /[\/\\]/.test(value)) throw new Error("路径参数无效");
      return encodeURIComponent(value);
    });
  } catch { return { error: "路径参数无效" }; }
  const endpoint = new URL(base.href.replace(/\/$/, "") + path);
  if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(request.method) || endpoint.origin !== base.origin || !endpoint.pathname.startsWith(prefix + "/")) {
    return { error: "站点工具请求越出授权范围" };
  }
  for (const [key, item] of Object.entries(request.query)) {
    const value = "parameter" in item ? args[item.parameter] : item.value;
    if (value !== undefined) endpoint.searchParams.set(key, String(value));
  }
  for (const [key, value] of Object.entries(input.authQuery || {})) endpoint.searchParams.set(key, value);
  const redirectPolicy = "follow";
  const startedAt=Date.now();
  let stage="fetch",responseStatus;
  const failureDiagnostics=error=>{
    const secrets=[...Object.values(input.authQuery||{}),...Object.values(input.authHeaders||{})].filter(value=>typeof value==="string"&&value);
    const clean=value=>secrets.reduce((text,secret)=>text.split(secret).join("[Token]"),String(value||""));
    const cause=error?.cause;
    return {executionContext:input.executionContext||"page",credentials:input.executionContext==="background"?"include":"same-origin",redirectPolicy,stage,elapsedMs:Date.now()-startedAt,
      request:{method:request.method,url:endpoint.origin+endpoint.pathname,queryParameters:[...new Set(endpoint.searchParams.keys())]},
      ...(responseStatus===undefined?{}:{httpStatus:responseStatus}),
      exception:{name:clean(error?.name),message:clean(error?.message),...(cause?{cause:{name:clean(cause.name),code:clean(cause.code),message:clean(cause.message)}}:{})}};
  };
  try {
    const readBinding = item => "parameter" in item ? args[item.parameter] : item.value;
    const headers = { ...input.authHeaders };
    const format = input.response.format || "json";
    if (format === "json" && !Object.keys(headers).some(name => name.toLowerCase() === "accept")) {
      headers.Accept = "application/json";
    }
    let body;
    if (request.body !== undefined) {
      if (["GET", "HEAD"].includes(request.method)) return { error: "GET/HEAD 不能包含请求体" };
      const definition = request.body;
      const value = "parameter" in definition || "value" in definition ? readBinding(definition)
        : Object.fromEntries(Object.entries(definition.fields).map(([key, item]) => [key, readBinding(item)]).filter(([, item]) => item !== undefined));
      const contentType = request.contentType || "application/json";
      headers["Content-Type"] = contentType;
      if (contentType === "application/json") body = JSON.stringify(value);
      else if (contentType === "application/x-www-form-urlencoded") {
        body = new URLSearchParams(Object.entries(value).map(([key, item]) => [key, String(item)])).toString();
      } else body = String(value ?? "");
    }
    const response = await fetch(endpoint.href, {
      method: request.method, body, headers, credentials: input.executionContext === "background" ? "include" : "same-origin", redirect: redirectPolicy, signal: AbortSignal.timeout(12000),
    });
    stage="response_body";responseStatus=response.status;
    if (response.status === 401 || response.status === 403) return {errorCode:response.status===401?"HTTP_UNAUTHORIZED":"HTTP_FORBIDDEN",phase:"http",httpStatus:response.status,error:"接口返回 HTTP "+response.status+"，请核对认证配置与账号权限，尚不能确定登录是否失效"};
    if (response.status === 404) return {errorCode:"HTTP_NOT_FOUND",phase:"http",httpStatus:404,error:"未找到目标资源，请检查接口版本及查询参数"};
    if (!response.ok) return {errorCode:"HTTP_ERROR",phase:"http",httpStatus:response.status,error:"站点请求失败，HTTP "+response.status};
    if (format === "image") {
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
    const raw = await response.text();
    if (new TextEncoder().encode(raw).length > 512 * 1024) return { error: "响应超过原型支持的 512KB 大小" };
    if (format === "empty" || response.status === 204 || request.method === "HEAD") return { result: { status: response.status } };
    if (format === "text") return { result: { status: response.status, body: raw } };
    if (/^\s*(?:<!doctype|<html)/i.test(raw)) return {errorCode:"RESPONSE_FORMAT_ERROR",phase:"response",error:"工具预期 JSON，但站点返回 HTML；请检查响应格式及认证配置，不能直接断定返回的是登录页"};
    let data;
    try {data=JSON.parse(raw);} catch {return {errorCode:"RESPONSE_FORMAT_ERROR",phase:"response",error:"接口响应不是有效 JSON，请核对工具响应格式"};}
    const readPath = path => path.split(".").reduce((value, key) => value?.[key], data);
    for (const match of input.response.equals) {
      if (readPath(match.path) !== args[match.parameter]) return { error: "接口返回资源与查询参数不符" };
    }
    if (!Object.keys(input.response.fields).length) return { result: { data } };
    const result = {};
    for (const [key, path] of Object.entries(input.response.fields)) {
      const value = readPath(path);
      if (value === undefined) return { error: "接口返回结构与本站点工具定义不匹配，请核对版本" };
      result[key] = value;
    }
    return { result };
  } catch(error) {
    return {errorCode:["TimeoutError","AbortError"].includes(error?.name)?"REQUEST_TIMEOUT":"REQUEST_FAILED",phase:stage==="fetch"?"network":"response",outcome:"unknown",diagnostics:failureDiagnostics(error),error:["TimeoutError","AbortError"].includes(error?.name)?"接口请求超时，执行结果未知；不要自动重试修改请求":"无法读取接口，请检查站点连接和接口兼容性，登录状态尚未确认"};
  }
}
