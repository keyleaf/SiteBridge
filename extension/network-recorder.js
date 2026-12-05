import { itemKey } from '../shared/site-items.js';
import { requestDiagnostics } from "./request-diagnostics.js";
import { matchesSite, permissionPattern } from "./site-config.js";

const ttl = 10 * 60 * 1000;
const captureByteBudget = 6 * 1024 * 1024;
const eventByteBudget = 4 * 1024 * 1024;
const jsonBytes = value => new TextEncoder().encode(JSON.stringify(value)).byteLength;

// Chrome supplies ArrayBuffers, which JSON would otherwise silently turn into {}.
function transportValue(value) {
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer,value.byteOffset,value.byteLength);
    if (bytes.length > eventByteBudget) return {encoding:"base64",byteLength:bytes.length,omitted:true,reason:"capture_event_size_limit"};
    let binary="";
    for(let i=0;i<bytes.length;i+=16384) binary+=String.fromCharCode(...bytes.subarray(i,i+16384));
    const result={encoding:"base64",byteLength:bytes.length,data:btoa(binary)};
    try { result.text=new TextDecoder("utf-8",{fatal:true}).decode(bytes); } catch {}
    return result;
  }
  if(Array.isArray(value)) return value.map(transportValue);
  if(value && typeof value==="object") return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,transportValue(item)]));
  return value;
}
// Transform only known byte fields in Chrome event structures, never an
// arbitrary JSON body whose own keys happen to resemble this representation.
function presentEvents(events,format) {
  return events.map(event=>{
    const details=structuredClone(event.details);
    const present=bytes=>{
      if(!bytes || bytes.encoding!=="base64" || !bytes.data) return bytes;
      const {data,text,...meta}=bytes;
      if(format==="raw") return {...meta,data};
      return {...meta,encoding:text===undefined?"binary":"utf-8",...(text===undefined?{}:{text}),rawAvailable:true};
    };
    for(const part of details.requestBody?.raw||[]) if(part.bytes) part.bytes=present(part.bytes);
    for(const values of Object.values(details.requestBody?.formData||{})) {
      for(let i=0;i<values.length;i++) if(typeof values[i]==="object") values[i]=present(values[i]);
    }
    return {...event,details};
  });
}
const eventNames={before:"onBeforeRequest",headers:"onSendHeaders",response:"onHeadersReceived",redirect:"onBeforeRedirect",complete:"onCompleted",error:"onErrorOccurred"};
function captureEvent(stage,details) {
  const converted=transportValue(details), bytes=jsonBytes(converted);
  if(bytes>eventByteBudget) return {event:eventNames[stage],details:{requestId:details.requestId,tabId:details.tabId,timeStamp:details.timeStamp},omitted:true,originalBytes:bytes,reason:"capture_event_size_limit"};
  return {event:eventNames[stage],details:converted};
}

export function bodyShape(body) {
  if (!body) return undefined;
  if (body.formData) return { kind: "form", fields: Object.keys(body.formData).slice(0, 100) };
  const parts = body.raw || [];
  const size = parts.reduce((sum, item) => sum + (item.bytes?.byteLength || 0), 0);
  if (!size || size > 65536 || parts.some(item => !item.bytes)) return { kind: "unavailable" };
  const combined = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { combined.set(new Uint8Array(part.bytes), offset); offset += part.bytes.byteLength; }
  const text = new TextDecoder().decode(combined);
  try {
    const fields = [];
    function walk(value, path = "", depth = 0) {
      if (fields.length >= 100 || depth > 4) return;
      const type = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
      if (path) fields.push({ path: path.slice(0, 256), type });
      if (type === "object") for (const [key, item] of Object.entries(value)) walk(item, path ? path + "." + key : key, depth + 1);
      if (type === "array" && value.length) walk(value[0], path + "[]", depth + 1);
    }
    walk(JSON.parse(text));
    return { kind: "json", fields };
  } catch { return { kind: "text", bytes: size }; }
}

export function createNetworkRecorder(api, now = Date.now) {
  let queue = Promise.resolve();
  let installed = false;
  let listenerQueue = Promise.resolve();
  let registeredOrigins = "";
  const listeners = [
    [api.webRequest?.onBeforeRequest, d => { void observe("before", d).catch(() => {}); }, ["requestBody"]],
    [api.webRequest?.onSendHeaders, d => { void observe("headers", d).catch(() => {}); }, ["requestHeaders", "extraHeaders"]],
    [api.webRequest?.onHeadersReceived, d => { void observe("response", d).catch(() => {}); }, ["responseHeaders", "extraHeaders"]],
    [api.webRequest?.onBeforeRedirect, d => { void observe("redirect", d).catch(() => {}); }, ["responseHeaders", "extraHeaders"]],
    [api.webRequest?.onCompleted, d => { void observe("complete", d).catch(() => {}); }],
    [api.webRequest?.onErrorOccurred, d => { void observe("error", d).catch(() => {}); }],
  ].filter(([event])=>event);
  function refreshListeners() {
    const job = listenerQueue.then(async () => {
      const { origins = [] } = await api.permissions.getAll();
      const urls = [...new Set(origins.flatMap(origin => {
        if (origin === "<all_urls>") return ["http://*/*", "https://*/*"];
        return /^(https?|\*):\/\//.test(origin) ? [origin] : [];
      }))].sort();
      const signature = JSON.stringify(urls);
      if (signature === registeredOrigins) return;
      for (const [event, listener] of listeners) event.removeListener(listener);
      registeredOrigins = "";
      if (!urls.length) { registeredOrigins = signature; return; }
      try {
        for (const [event, listener, extras] of listeners) {
          if (extras) event.addListener(listener, { urls, types: ["xmlhttprequest"] }, extras);
          else event.addListener(listener, { urls, types: ["xmlhttprequest"] });
        }
        registeredOrigins = signature;
      } catch (error) {
        for (const [event, listener] of listeners) event.removeListener(listener);
        throw error;
      }
    });
    listenerQueue = job.catch(() => {});
    return job;
  }
  function serial(fn) {
    const job = queue.then(fn);
    queue = job.catch(() => {});
    return job;
  }
  async function load() {
    const { networkCaptures = {} } = await api.storage.session.get("networkCaptures");
    for (const [id, capture] of Object.entries(networkCaptures)) {
      if (capture.expiresAt <= now()) capture.active = false;
      {const key=itemKey({workspaceId:capture.site.workspaceId||'default',id:capture.site.id});if(id!==key){networkCaptures[key]??=capture;delete networkCaptures[id];}}
    }
    return networkCaptures;
  }
  function discardOldest(captures,notice) {
    const candidates=Object.values(captures).filter(c=>c.requests.length);
    if(!candidates.length) return false;
    const oldest=candidates.sort((a,b)=>a.requests[0].time-b.requests[0].time)[0];
    oldest.requests.shift();oldest.droppedRequests=(oldest.droppedRequests||0)+1;
    oldest.retentionNotice=notice;
    return true;
  }
  const save = async captures => {
    // Bound session storage without silently presenting an incomplete capture.
    while(jsonBytes(captures)>captureByteBudget) {
      if(!discardOldest(captures,"捕获容量已满，最早记录已移除。请及时读取捕获记录。")) break;
    }
    for(;;) {
      try { await api.storage.session.set({networkCaptures:captures});return; }
      catch(error) {
        if(!/quota|exceed.*storage/i.test(error.message)||!discardOldest(captures,"浏览器会话存储容量已满，最早捕获记录已移除。")) throw error;
      }
    }
  };
  const summary = (capture,{format="readable",requestId}={}) => capture ? {
    active: capture.active, totalRequests: capture.totalRequests || 0, startedAt: capture.startedAt, expiresAt: capture.expiresAt,
    requests: capture.requests.filter(item=>!requestId||item.requestId===requestId).map(item=>({...item,events:presentEvents(item.events||[],format)})),
    ...(capture.droppedRequests ? {droppedRequests:capture.droppedRequests,retentionNotice:capture.retentionNotice} : {}),
    limits:{maxRequests:100,sessionBytes:captureByteBudget,eventBytes:eventByteBudget},
  } : { active: false, requests: [] };

  async function authorized(site, tabId) {
    const state = await api.storage.local.get(["siteItems","sites"]);
    const sites = state.siteItems ? state.siteItems.filter(item=>item.type==='site') : state.sites || [];
    if (!sites.some(item => item.id === site.id && (item.workspaceId||"default")===(site.workspaceId||"default") && item.enabled && item.baseUrl === site.baseUrl)) return false;
    if (!await api.permissions.contains({ origins: [permissionPattern(site.baseUrl)] })) return false;
    if (tabId === undefined) return true;
    try { return matchesSite((await api.tabs.get(tabId)).url, site.baseUrl); }
    catch { return false; }
  }

  function observe(stage, details) {
    requestDiagnostics.observe(stage,details);
    return serial(async () => {
      const captures = await load();
      for (const [id, capture] of Object.entries(captures)) {
        if (!capture.active || details.tabId < 0 || details.frameId !== 0) continue;
        if (!await authorized(capture.site)) { delete captures[id]; continue; }
        if (!await authorized(capture.site, details.tabId)) continue;
        if (Number.isFinite(details.timeStamp) && details.timeStamp < capture.startedAt) continue;
        if (!matchesSite(details.url, capture.site.baseUrl)) continue;
        if (details.documentUrl && !matchesSite(details.documentUrl, capture.site.baseUrl)) continue;
        let item = capture.requests.find(item => item.requestId === details.requestId && item.tabId === details.tabId);
        const url = new URL(details.url), prefix = new URL(capture.site.baseUrl).pathname.replace(/\/$/, "");
        if (stage === "before") {
          if(!item) {
            capture.totalRequests = (capture.totalRequests || 0) + 1;
            item = {
              sequence: capture.totalRequests,
              tabId: details.tabId, incognito: Boolean((await api.tabs.get(details.tabId)).incognito),
              requestId: details.requestId, method: details.method, path: url.pathname.slice(prefix.length) || "/",
              queryParameters: [...new Set(url.searchParams.keys())],
              body: bodyShape(details.requestBody), headerNames: [], time: details.timeStamp ?? now(), events:[],
            };
            capture.requests.push(item);
            if(capture.requests.length>100) {
              capture.requests.shift();capture.droppedRequests=(capture.droppedRequests||0)+1;
              capture.retentionNotice="仅保留最近 100 条请求，最早记录已移除。";
            }
          } else {
            // A redirect reuses requestId. Keep every hop's original event.
            item.method=details.method;item.path=url.pathname.slice(prefix.length)||"/";
          }
        }
        if(item) {
          item.events ||= [];
          item.events.push(captureEvent(stage,details));
          if(stage==="headers") {
            item.headerNames=(details.requestHeaders||[]).map(header=>header.name.toLowerCase());
            item.requiresSignature=item.headerNames.some(name=>/^x-(body-sign|sign-)/.test(name));
          }
          if(stage==="complete"||stage==="error") {
            item.status=details.statusCode;item.failed=stage==="error";
          }
        }
      }
      await save(captures);
    });
  }

  return {
    observe,
    register() {
      if (installed) return;
      installed = true;
      const changed = () => { void refreshListeners().catch(console.error); };
      api.permissions.onAdded.addListener(changed);
      api.permissions.onRemoved.addListener(changed);
      api.tabs.onRemoved.addListener(tabId => {
        void serial(async () => {
          const captures = await load();
          for (const capture of Object.values(captures)) capture.requests = capture.requests.filter(item => item.tabId !== tabId);
          await save(captures);
        }).catch(() => {});
      });
      return refreshListeners();
    },
    start: (site, tabId) => serial(async () => {
      if (!await authorized(site, tabId)) throw new Error("捕获标签页不属于已授权站点");
      if (installed) await refreshListeners();
      const captures = await load();
      if (!captures[itemKey({workspaceId:site.workspaceId||"default",id:site.id})] && Object.keys(captures).length >= 4) throw new Error("最多同时保留 4 个站点的捕获记录，请先停止并清空其他站点");
      captures[itemKey({workspaceId:site.workspaceId||"default",id:site.id})] = { site, active: true, totalRequests: 0, startedAt: now(), expiresAt: now() + ttl, requests: [] };
      await save(captures);
      return { ...summary(captures[itemKey({workspaceId:site.workspaceId||"default",id:site.id})]), message: "开始捕获后续接口请求。请在本站点任意标签页打开功能或刷新页面（含已允许扩展访问的无痕页），然后读取捕获记录。" };
    }),
    list: (site,options={}) => serial(async () => {
      const captures = await load();
      const capture = captures[itemKey({workspaceId:site.workspaceId||"default",id:site.id})];
      if (capture && !await authorized(site)) delete captures[itemKey({workspaceId:site.workspaceId||"default",id:site.id})];
      else if (capture) {
        const validTabs = new Set();
        for (const tabId of new Set(capture.requests.map(item => item.tabId))) {
          if (tabId !== undefined && await authorized(site, tabId)) validTabs.add(tabId);
        }
        capture.requests = capture.requests.filter(item => validTabs.has(item.tabId));
      }
      await save(captures);
      return summary(captures[itemKey({workspaceId:site.workspaceId||"default",id:site.id})],options);
    }),
    clear: site => serial(async () => {
      if (!await authorized(site)) throw new Error("捕获标签页不属于已授权站点");
      const captures = await load();
      const key = itemKey({workspaceId:site.workspaceId||"default",id:site.id});
      const capture = captures[key];
      if (capture) {
        capture.requests = [];
        capture.totalRequests = 0;
        delete capture.droppedRequests;
        delete capture.retentionNotice;
      }
      await save(captures);
      return summary(captures[key]);
    }),
    stop: (site, clear = true) => serial(async () => {
      const captures = await load();
      if (clear) delete captures[itemKey({workspaceId:site.workspaceId||"default",id:site.id})];
      else if (captures[itemKey({workspaceId:site.workspaceId||"default",id:site.id})]) captures[itemKey({workspaceId:site.workspaceId||"default",id:site.id})].active = false;
      await save(captures);
      return summary(captures[itemKey({workspaceId:site.workspaceId||"default",id:site.id})]);
    }),
    headers: (site, tabId, method, requestPath, requestId) => serial(async () => {
      const captures = await load();
      await save(captures);
      const capture = captures[itemKey({workspaceId:site.workspaceId||"default",id:site.id})];
      const valid = capture && capture.site.baseUrl === site.baseUrl && await authorized(site, tabId);
      const item = valid && [...capture.requests].reverse().sort((a,b) => b.time-a.time).find(item =>
        item.tabId === tabId && item.method === method && item.path === requestPath && (!requestId || item.requestId === requestId));
      if (requestId && !item) throw new Error("捕获样本已失效，或与当前标签页、接口路径和方法不匹配");
      if (item?.requiresSignature) throw new Error("该接口包含动态请求签名，不能直接复用，请添加签名适配");
      const sent=item?.events?.findLast(event=>event.event==="onSendHeaders");
      return Object.fromEntries((sent?.details.requestHeaders||[]).filter(header=>typeof header.value==="string").map(header=>[header.name.toLowerCase(),header.value]));
    }),
  };
}

let recorder;
export function getNetworkRecorder() {
  return recorder ||= createNetworkRecorder(globalThis.chrome);
}
