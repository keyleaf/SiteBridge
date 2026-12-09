import { BridgeError } from '../shared/errors.js';

const methods = new Set(['GET','HEAD','POST','PUT','PATCH','DELETE']);
const forbiddenHeaders = /^(?:accept-charset|accept-encoding|access-control-request-headers|access-control-request-method|connection|content-length|cookie|cookie2|date|dnt|expect|host|keep-alive|origin|permissions-policy|referer|te|trailer|transfer-encoding|upgrade|via|user-agent|proxy-.*|sec-.*)$/i;
export function validateFinalRequest(baseUrl, request) {
  const fail = message => { throw new BridgeError('INVALID_FINAL_REQUEST',message,{phase:'validation',outcome:'not_executed'}); };
  if (!request || typeof request !== 'object' || Array.isArray(request)) fail('钩子必须返回请求对象');
  if (Object.keys(request).some(key=>!['url','method','headers','body','timeoutMs'].includes(key))) fail('最终请求含不支持的字段');
  let url;
  try { url = new URL(request.url); } catch { fail('最终请求 URL 无效'); }
  const base = new URL(baseUrl), prefix = base.pathname.replace(/\/$/,'');
  if (url.origin !== base.origin || url.username || url.password || url.hash
    || !(url.pathname === prefix || url.pathname.startsWith(prefix+'/'))
    || /%(?:2e|2f|5c|25)/i.test(url.pathname)) fail('最终请求越出站点授权范围');
  if (!methods.has(request.method)) fail('不支持的请求方法');
  if (!Number.isInteger(request.timeoutMs) || request.timeoutMs<100 || request.timeoutMs>12000) fail('请求超时须为100至12000毫秒');
  if (request.body !== null && typeof request.body !== 'string') fail('请求体必须是已序列化文本或 null');
  if (['GET','HEAD'].includes(request.method) && request.body !== null) fail('GET/HEAD 不能包含请求体');
  if (new TextEncoder().encode(request.body||'').length > 65536) fail('最终请求体超过64KiB');
  if (!request.headers || typeof request.headers!=='object' || Array.isArray(request.headers)) fail('请求头无效');
  for (const [key,value] of Object.entries(request.headers)) {
    if (forbiddenHeaders.test(key) || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key)
      || typeof value!=='string' || /[\r\n\0]/.test(value)) fail('请求头不可设置或格式无效：'+key);
    if (/^x-http-method(?:-override)?$|^x-method-override$/i.test(key) && /connect|trace|track/i.test(value)) fail('请求头方法不受支持');
  }
  if (new TextEncoder().encode(JSON.stringify(request.headers)).length > 65536) fail('请求头超过64KiB');
  return {...request,url:url.href};
}
export function buildToolRequest(baseUrl, tool, args, auth) {
  const definition=tool.request, read=binding=>'parameter' in binding?args[binding.parameter]:binding.value;
  const path=definition.path.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g,(_,key)=>{
    const value=String(args[key]);
    if(args[key]===undefined||value==='.'||value==='..'||/[\/\\]/.test(value))throw new Error('路径参数无效');
    return encodeURIComponent(value);
  });
  const url=new URL(baseUrl.replace(/\/$/,'')+path);
  for(const [key,binding] of Object.entries(definition.query)) {const value=read(binding);if(value!==undefined)url.searchParams.set(key,String(value));}
  for(const [key,value] of Object.entries(auth.query))url.searchParams.set(key,value);
  const headers={...auth.headers};
  if(tool.response.format==='json'&&!Object.keys(headers).some(key=>key.toLowerCase()==='accept'))headers.Accept='application/json';
  let body=null;
  if(definition.body!==undefined){
    const binding=definition.body;
    const value='parameter' in binding||'value' in binding?read(binding):Object.fromEntries(Object.entries(binding.fields).map(([k,v])=>[k,read(v)]).filter(([,v])=>v!==undefined));
    headers['Content-Type']=definition.contentType;
    body=definition.contentType==='application/json'?JSON.stringify(value):definition.contentType==='application/x-www-form-urlencoded'?new URLSearchParams(Object.entries(value).map(([k,v])=>[k,String(v)])).toString():String(value??'');
    body??=null;
  }
  return {url:url.href,method:definition.method,headers,body,timeoutMs:12000};
}
export function formatToolResponse(response, definition, args) {
  if(!response.ok) {
    let reason=response.body.slice(0,1000);
    try {const data=JSON.parse(response.body);reason=String(data.code||data.reason||'')+' '+String(data.message||'');}catch{}
    throw new BridgeError('HTTP_ERROR','HTTP '+response.status+': '+reason,{phase:'http',httpStatus:response.status,outcome:'response_received'});
  }
  if(definition.format==='image') {
    if(!response.image) throw new BridgeError('RESPONSE_FORMAT_ERROR','接口未返回图片',{phase:'response'});
    return {image:response.image,status:response.status};
  }
  if(definition.format==='empty'||response.status===204)return {status:response.status};
  if(definition.format==='text')return {status:response.status,body:response.body};
  let data;
  try{data=JSON.parse(response.body);}catch{throw new BridgeError('RESPONSE_FORMAT_ERROR','接口响应不是有效 JSON，请核对响应格式',{phase:'response',outcome:'response_received'});}
  const read=path=>path.split('.').reduce((value,key)=>value?.[key],data);
  for(const match of definition.equals)if(read(match.path)!==args[match.parameter])throw new Error('接口返回资源与查询参数不符');
  if(!Object.keys(definition.fields).length)return {data};
  return Object.fromEntries(Object.entries(definition.fields).map(([key,path])=>{const value=read(path);if(value===undefined)throw new Error('接口返回结构不匹配');return [key,value];}));
}
export async function runRequestPipeline({baseUrl,request,hooks,args,run,capability,send}) {
  if(hooks?.beforeRequest){
    try{request=await run({...hooks.beforeRequest,hookStage:'beforeRequest'},{request,arguments:args},capability);}
    catch(error){throw new BridgeError('HOOK_BEFORE_FAILED','请求前钩子失败，未发送请求：'+error.message,{phase:'before_request',outcome:'not_executed'});}
  }
  request=validateFinalRequest(baseUrl,request);
  const response=await send(request);
  if(hooks?.afterResponse){
    try{return {request,response,data:await run({...hooks.afterResponse,hookStage:'afterResponse'},{request,response,arguments:args},capability),transformed:true};}
    catch(error){throw new BridgeError('HOOK_AFTER_FAILED','请求已完成，但响应后钩子失败：'+error.message+'；请核对执行结果，勿直接重试修改请求',{phase:'after_response',httpStatus:response.status,outcome:'response_received'});}
  }
  return {request,response,transformed:false};
}

// Injected into a matching page only when a hook explicitly asks for page storage.
export function readHookStorage({baseUrl,area,key}) {
  const base=new URL(baseUrl),prefix=base.pathname.replace(/\/$/,'');
  if(location.origin!==base.origin||!(location.pathname===prefix||location.pathname.startsWith(prefix+'/')))return {error:'页面越出站点范围'};
  try{return {result:(area==='localStorage'?localStorage:sessionStorage).getItem(key)};}
  catch{return {error:'无法读取本站页面存储'};}
}
