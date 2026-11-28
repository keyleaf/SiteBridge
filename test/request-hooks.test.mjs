import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {Worker} from 'node:worker_threads';
import {runRequestPipeline,validateFinalRequest} from '../extension/request-hooks.js';
import {toolSchema,validateToolDefinition} from '../shared/packages.js';
import {createToolHandler} from '../extension/handlers.js';
import {errorInfo} from '../shared/errors.js';
import {explorationTools} from '../shared/exploration.js';
const generated=(await import('../extension/script-worker.generated.js')).default;
const prefix=`const {parentPort}=require('node:worker_threads');const self={postMessage:v=>parentPort.postMessage(v)};parentPort.on('message',data=>self.onmessage({data}));`;
function workerRun(message,request){
  return new Promise(resolve=>{
    const worker=new Worker(prefix+generated,{eval:true});
    const timer=setTimeout(()=>finish({error:'脚本超时'}),message.timeoutMs);
    function finish(value){clearTimeout(timer);void worker.terminate();resolve(value);}
    worker.on('error',e=>finish({error:e.message}));
    worker.on('message',async data=>{
      if(data.kind==='request'){
        let answer;try{answer=await request(data.options);}catch(e){answer={error:e.message};}
        worker.postMessage({kind:'reply',id:data.id,...answer});
      }else if(data.kind==='result')finish({result:data.result});
      else if(data.kind==='error')finish({error:data.error,errorInfo:data.errorInfo});
    });
    worker.postMessage({kind:'run',code:message.code,input:message.input,hookStage:message.hookStage});
  });
}
async function run(execution,input,request){
  const answer=await workerRun({...execution,input},async options=>({result:await request(options)}));
  if(answer.error)throw new Error(answer.error);return answer.result;
}
const base='https://example.test/app';
const request={url:base+'/items',method:'POST',headers:{'Content-Type':'application/json'},body:'{}',timeoutMs:1000};
const before={code:`async function beforeRequest(request,context){request.headers.set('X-Csrf',await context.cookies.get('CSRF'));const url=new URL(request.url);url.searchParams.set('limit',context.arguments.limit);request.url=url.href;return request;}`,timeoutMs:1000};
const after={code:`async function afterResponse(response,context){const data=await response.json();return {status:response.status,code:data.code,path:new URL(context.request.url).pathname};}`,timeoutMs:1000};

test('钩子 Schema 随工具保存，并向 AI 暴露参数结构和分析说明',()=>{
  const tool=toolSchema.parse({name:'probe',description:'probe',inputSchema:{type:'object'},request:{method:'POST',path:'/items'},response:{},hooks:{beforeRequest:before,afterResponse:after}});
  validateToolDefinition(tool);
  assert.equal(tool.hooks.beforeRequest.code,before.code);
  assert.throws(()=>toolSchema.parse({...tool,hooks:{beforeRequest:{...before,other:true}}}));
  const save=explorationTools.find(t=>t.name==='save_site_tools');
  assert.ok(save.inputSchema.properties.tools.items.properties.hooks);
  assert.match(save.description,/context.cookies.get/);
});

test('完整请求经 before 修改，4xx 响应仍进入 after，使用标准 Headers/Response',async()=>{
  const sent=[];
  const result=await runRequestPipeline({baseUrl:base,request,hooks:{beforeRequest:before,afterResponse:after},args:{limit:5},run,
    capability:async o=>{assert.deepEqual(o,{capability:'cookie',name:'CSRF'});return 'fixture';},
    send:async req=>{sent.push(req);return {status:422,ok:false,headers:{'Content-Type':'application/json'},body:'{"code":"InvalidCSRFToken"}'};}});
  assert.equal(sent.length,1);assert.equal(sent[0].headers['x-csrf'],'fixture');
  assert.equal(new URL(sent[0].url).searchParams.get('limit'),'5');
  assert.deepEqual(result.data,{status:422,code:'InvalidCSRFToken',path:'/app/items'});
});

test('最终请求集中校验：拒绝跨站/端口/路径、危险请求头和过大请求；钩子失败不发送',async()=>{
  for(const changed of [{url:'https://evil.test/app/items'},{url:'https://example.test:9443/app/items'},{url:'https://example.test/other'},
    {headers:{Cookie:'x'}},{headers:{Origin:'https://example.test'}},{headers:{'Sec-Fetch-Site':'same-origin'}},{body:'x'.repeat(65537)},{timeoutMs:99999},{method:'GET'}]){
    assert.throws(()=>validateFinalRequest(base,{...request,...changed}));
  }
  let hits=0;
  for(const code of ['async function beforeRequest(r,c){throw new Error("missing");}', 'async function beforeRequest(r,c){r.url="https://evil.test/";return r;}', 'async function beforeRequest(r,c){r.headers.set("Cookie","x");return r;}']){
    await assert.rejects(runRequestPipeline({baseUrl:base,request,hooks:{beforeRequest:{code,timeoutMs:1000}},args:{},run,capability:async()=>null,send:async()=>{hits++;}}));
  }
  assert.equal(hits,0);
});

test('响应后异常明确标识请求已完成，不自动重试；网络失败不执行 after',async()=>{
  let hits=0;
  await assert.rejects(runRequestPipeline({baseUrl:base,request,hooks:{afterResponse:{code:'async function afterResponse(r,c){throw new Error("bad result");}',timeoutMs:1000}},args:{},run,capability:async()=>null,
    send:async()=>{hits++;return {status:201,ok:true,headers:{},body:'{}'};}}),e=>{
      assert.equal(errorInfo(e).code,'HOOK_AFTER_FAILED');assert.equal(errorInfo(e).outcome,'response_received');assert.equal(errorInfo(e).httpStatus,201);return true;
    });
  assert.equal(hits,1);
  await assert.rejects(runRequestPipeline({baseUrl:base,request,hooks:{afterResponse:after},args:{},run:()=>{throw new Error('must not run');},send:async()=>{throw new Error('network');}}),/network/);
});

test('真实处理入口：Cookie 读取权限、同一身份、API 与脚本请求共用钩子、撤权即停止',async t=>{
  const seen=[];
  const server=http.createServer((req,res)=>{
    seen.push({url:req.url,csrf:req.headers['x-api-csrf']});
    res.writeHead(req.headers['x-api-csrf']==='csrf-fixture'?200:422,{'Content-Type':'application/json'});
    res.end(JSON.stringify({items:[1,2],code:'test'}));
  });server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const baseUrl='http://127.0.0.1:'+server.address().port+'/app';
  const state={sites:[{id:'s',name:'test',baseUrl,enabled:true}]},listeners=[];
  let cookieAllowed=true,hostAllowed=true,cookieReads=0;
  const api={storage:{local:{get:async()=>structuredClone(state),set:async v=>Object.assign(state,structuredClone(v))}},
    permissions:{contains:async o=>o.permissions?cookieAllowed:hostAllowed},
    tabs:{query:async()=>[{id:4,active:true,url:baseUrl+'/page',incognito:true}]},
    cookies:{getAllCookieStores:async()=>[{id:'1',tabIds:[4]}],get:async o=>{cookieReads++;assert.equal(o.storeId,'1');assert.ok([baseUrl+'/items',baseUrl+'/'].includes(o.url));return {value:'csrf-fixture'};}},
    scripting:{executeScript:async ({func,args})=>{
      if(func.name==='readHookStorage'){assert.deepEqual(args[0],{baseUrl,area:'localStorage',key:'token'});return [{result:{result:'csrf-fixture'}}];}
      assert.equal(func.name,'requestOnPage');return [{result:await func({...args[0],executionContext:'background'})}];
    }},
    runtime:{id:'hook-fixture' ,getURL:p=>'chrome-extension://hook-fixture/'+p,getContexts:async()=>[{}],onMessage:{addListener:l=>listeners.push(l)},sendMessage:async message=>{
      if(message.action==='cancel')return;
      return workerRun(message,options=>new Promise(resolve=>listeners[0]({target:'script-background',id:message.id,options},{id:'hook-fixture',url:'chrome-extension://hook-fixture/script-host.html'},resolve)));
    }},offscreen:{createDocument:async()=>{}},
  };
  globalThis.chrome=api;t.after(()=>{delete globalThis.chrome;});
  const handler=createToolHandler([],()=>({headers:async()=>({})}));
  await handler('manage',{operation:'workspace'});
  const hooks={beforeRequest:{code:`async function beforeRequest(r,c){r.headers.set('X-Api-Csrf',await c.cookies.get('CSRF'));return r;}`,timeoutMs:2000},
    afterResponse:{code:`async function afterResponse(r,c){if(!r.ok)throw new Error('HTTP '+r.status);return (await r.json()).items;}`,timeoutMs:2000}};
  const apiTool={name:'items',description:'test',inputSchema:{type:'object'},request:{method:'GET',path:'/items'},response:{format:'json'},hooks,enabled:true};
  const save=tool=>handler('manage',{operation:'save_tool',siteId:'s',revision:state.siteConfigs.default.s.revision,tool});
  const call=name=>handler('call_tool',{name:'call_site_tool',arguments:{siteId:'s',name,arguments:{}}});
  await save(apiTool);
  assert.deepEqual((await call('items')).data,[1,2]);assert.equal(seen.length,1);
  await save({name:'script',description:'test',inputSchema:{type:'object'},enabled:true,
    execution:{type:'javascript',timeoutMs:8000,code:`async function main(i,c){const csrf=await c.cookies.get('CSRF','/items');const a=await c.request({path:'/items',headers:{'X-Api-Csrf':csrf}});const token=await c.storage.get('localStorage','token');const b=await c.request({path:'/items',headers:{'X-Api-Csrf':token}});if(!a.ok||!b.ok||typeof a.body!=='string'||!a.headers)throw new Error('request contract');return {a:JSON.parse(a.body).items,b:JSON.parse(b.body).items};}`}});
  assert.deepEqual((await call('script')).data,{a:[1,2],b:[1,2]});assert.equal(seen.length,3);
  const noAfter={...apiTool,name:'default_response',hooks:{beforeRequest:hooks.beforeRequest},response:{format:'json',fields:{list:'items'}}};
  await save(noAfter);assert.deepEqual((await call('default_response')).list,[1,2]);
  const badAfter={...apiTool,name:'after_failure',hooks:{...hooks,afterResponse:{code:'async function afterResponse(r,c){throw new Error("bad parse");}',timeoutMs:2000}}};
  await assert.rejects(save({...badAfter,execution:{type:'javascript',code:'async function main(i,c){return 1;}',timeoutMs:8000},request:undefined,response:undefined}),/不使用 hooks/);
  await save(badAfter);
  await assert.rejects(call('after_failure'),e=>e.code==='HOOK_AFTER_FAILED'&&e.details.outcome==='response_received');
  // A storage read forces the request into that page context, rather than mixing identities.
  const existingExecute=api.scripting.executeScript;
  api.scripting.executeScript=async spec=>{
    if(spec.func.name==='readHookStorage')return existingExecute(spec);
    assert.equal(spec.func.name,'requestOnPage');assert.equal(spec.target.tabId,4);
    return [{result:await spec.func({...spec.args[0],executionContext:'background'})}];
  };
  await save({...apiTool,name:'storage_hook',hooks:{...hooks,beforeRequest:{code:'async function beforeRequest(r,c){r.headers.set("X-Api-Csrf",await c.storage.get("localStorage","token"));return r;}',timeoutMs:2000}}});
  assert.deepEqual((await call('storage_hook')).data,[1,2]);
  const beforeCompute=seen.length;
  await save({name:'compute',description:'compute',inputSchema:{type:'object'},enabled:true,execution:{type:'javascript',timeoutMs:1000,code:'async function main(input,ctx){return {value:2+2};}'}});
  assert.deepEqual((await call('compute')).data,{value:4});assert.equal(seen.length,beforeCompute);
  await save({name:'blocked_header',description:'test',inputSchema:{type:'object'},enabled:true,execution:{type:'javascript',timeoutMs:2000,code:'async function main(i,c){return c.request({path:"/items",headers:{Cookie:"x"}});}'}});
  await assert.rejects(call('blocked_header'),/请求头/);assert.equal(seen.length,beforeCompute);
  const count=seen.length,reads=cookieReads;
  cookieAllowed=false;
  await assert.rejects(call('items'),e=>e.code==='HOOK_BEFORE_FAILED'&&/COOKIE_PERMISSION_REQUIRED/.test(e.message));assert.equal(seen.length,count);
  assert.equal(cookieReads,reads);
  cookieAllowed=true;hostAllowed=false;
  await assert.rejects(call('items'),/未授权/);assert.equal(cookieReads,reads);
});
