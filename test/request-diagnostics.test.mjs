import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {requestOnPage} from '../extension/request-page.js';
import {requestInPage} from '../extension/package-page.js';
import {createRequestDiagnostics} from '../extension/request-diagnostics.js';
import {executionResult,errorInfo} from '../shared/errors.js';

const generic={baseUrl:'https://fixture.test',endpoint:'https://fixture.test/api?filter=one',method:'GET',executionContext:'background',authQuery:{token:'fixture-token'},authHeaders:{Authorization:'fixture-header'}};
const dedicated={baseUrl:'https://fixture.test',executionContext:'background',args:{},request:{method:'GET',path:'/api',query:{}},response:{format:'json',fields:{},equals:[]},authQuery:generic.authQuery,authHeaders:generic.authHeaders};
function invoke(func,input,fetch) {
  const context=vm.createContext({URL,URLSearchParams,AbortSignal,TextEncoder,TextDecoder,location:new URL('https://fixture.test/page'),fetch});
  return vm.runInContext('('+func.toString()+')',context)(input);
}

test('通用与专用请求保留原始异常和执行位置，诊断透传且失败仅发送一次',async()=>{
  for(const [func,input] of [[requestOnPage,generic],[requestInPage,dedicated]]) {
    let count=0;
    const data=await invoke(func,input,async()=>{count++;throw new TypeError('Failed to fetch fixture-token',{cause:Object.assign(new Error('TLS fixture-header'),{code:'CERT_HAS_EXPIRED'})});});
    assert.equal(count,1);assert.equal(data.errorCode,'REQUEST_FAILED');assert.equal(data.phase,'network');assert.equal(data.outcome,'unknown');
    assert.equal(data.diagnostics.executionContext,'background');assert.equal(data.diagnostics.request.url,'https://fixture.test/api');
    assert.equal(data.diagnostics.exception.name,'TypeError');assert.equal(data.diagnostics.exception.cause.code,'CERT_HAS_EXPIRED');
    assert(!JSON.stringify(data.diagnostics).includes('fixture-token'));assert(!JSON.stringify(data.diagnostics).includes('fixture-header'));
    assert.throws(()=>executionResult(data),e=>{const detail=errorInfo(e);assert.deepEqual(detail.diagnostics,data.diagnostics);return true;});
  }
});

test('页面执行、超时和响应读取失败正确区分，不误报登录失效',async()=>{
  const page=await invoke(requestOnPage,{...generic,executionContext:undefined},async()=>{throw new TypeError('Failed to fetch');});
  assert.equal(page.diagnostics.executionContext,'page');assert.equal(page.diagnostics.stage,'fetch');
  const timeout=await invoke(requestOnPage,generic,async()=>{throw Object.assign(new Error('timeout'),{name:'TimeoutError'});});
  assert.equal(timeout.errorCode,'REQUEST_TIMEOUT');
  const body=await invoke(requestOnPage,generic,async()=>({status:200,ok:true,body:{getReader:()=>({read:async()=>{throw new Error('stream interrupted');}})}}));
  assert.equal(body.phase,'response');assert.equal(body.diagnostics.httpStatus,200);assert.equal(body.diagnostics.stage,'response_body');
});

test('浏览器网络事件仅短时按请求地址、方法和执行环境关联；保留歧义、不改变请求',()=>{
  let clock=1000;const d=createRequestDiagnostics(()=>clock);
  const background=d.begin({url:'https://fixture.test/api',method:'GET',mode:'background',initiator:'chrome-extension://own'});
  const details={url:'https://fixture.test/api',method:'GET',tabId:-1,initiator:'chrome-extension://own',requestId:'one',timeStamp:1001,error:'net::ERR_CERT_AUTHORITY_INVALID'};
  d.observe('error',{...details,tabId:4});d.observe('error',{...details,initiator:'chrome-extension://other'});d.observe('error',{...details,method:'POST'});d.observe('error',{...details,timeStamp:999});
  d.observe('error',details);
  const result=background.finish();assert.equal(result.matches.length,1);assert.equal(result.matches[0].error,details.error);assert.equal(result.ambiguous,false);
  const ambiguous=d.begin({url:details.url,method:'GET',mode:'background',initiator:details.initiator});
  d.observe('error',details);d.observe('error',{...details,requestId:'two'});assert(ambiguous.finish().ambiguous);
  const page=d.begin({url:details.url,method:'GET',mode:'page',tabId:4});
  d.observe('error',{...details,tabId:4,frameId:0});assert.equal(page.finish().matches.length,1);
  const expired=d.begin({url:details.url,method:'GET',mode:'background',initiator:details.initiator});clock+=21000;
  d.observe('error',{...details,timeStamp:clock});assert.equal(expired.finish(),undefined);
});

test('仅唯一、明确的浏览器证书错误升级为 origin 范围 TLS 故障，不改变未知结果或封禁后续请求',async()=>{
  const {BridgeError,classifyRequestFailure}=await import('../shared/errors.js');
  const make=(code='net::ERR_CERT_AUTHORITY_INVALID',ambiguous=false)=>new BridgeError('REQUEST_FAILED','failed',{phase:'network',outcome:'unknown',diagnostics:{executionContext:'background',request:{url:'https://fixture.test:8443/api'},browserNetwork:{ambiguous,matches:[{error:code}]}}});
  const e=classifyRequestFailure(make()),detail=errorInfo(e);
  assert.equal(detail.code,'TLS_CERTIFICATE_ERROR');assert.equal(detail.phase,'tls');assert.equal(detail.outcome,'unknown');
  assert.deepEqual(detail.failureScope,{kind:'origin',origin:'https://fixture.test:8443',executionContext:'background'});
  assert(detail.nextAction.includes('换路径'));assert(detail.nextAction.includes('明确重试'));
  for(const original of [make('net::ERR_CONNECTION_RESET'),make('net::ERR_CERT_DATE_INVALID',true),new BridgeError('REQUEST_FAILED','Failed to fetch',{phase:'network'})]) {
    assert.equal(classifyRequestFailure(original).code,'REQUEST_FAILED');
  }
  const multiple=make();multiple.details.diagnostics.browserNetwork.matches.push({error:'net::ERR_CERT_AUTHORITY_INVALID'});
  assert.equal(classifyRequestFailure(multiple).code,'REQUEST_FAILED');
  const response=make();response.details.phase='response';assert.equal(classifyRequestFailure(response).code,'REQUEST_FAILED');
});

test('实际请求入口返回 TLS 分类，后续显式请求仍可正常执行，无自动重试',async t=>{
  const {createToolHandler}=await import('../extension/handlers.js');
  const {requestDiagnostics}=await import('../extension/request-diagnostics.js');
  const previousChrome=globalThis.chrome,previousFetch=globalThis.fetch;let calls=0;
  const data={sites:[{id:'s',name:'test',baseUrl:'https://fixture.test',enabled:true}]};
  globalThis.chrome={runtime:{getURL:()=> 'chrome-extension://own/'},storage:{local:{get:async()=>structuredClone(data),set:async v=>Object.assign(data,structuredClone(v))}},permissions:{contains:async()=>true},tabs:{query:async()=>[{id:1,url:'https://fixture.test',status:'complete'}]},scripting:{executeScript:async({func,args})=>[{result:await vm.runInNewContext('('+func.toString()+')(input)',{input:args[0],location:new URL('https://fixture.test'),URL,fetch:globalThis.fetch,TextEncoder,TextDecoder,AbortSignal})}]}};
  t.after(()=>{globalThis.chrome=previousChrome;globalThis.fetch=previousFetch;});
  globalThis.fetch=async(url,options)=>{
    calls++;
    if(calls===1){requestDiagnostics.observe('error',{url:String(url),method:options.method,tabId:1,frameId:0,initiator:'https://fixture.test',requestId:'cert',timeStamp:Date.now(),error:'net::ERR_CERT_DATE_INVALID'});throw new TypeError('Failed to fetch');}
    return new Response('{}',{status:200});
  };
  const handler=createToolHandler([]),call=()=>handler('call_tool',{name:'site_request',arguments:{siteId:'s',path:'/api'}});
  await assert.rejects(call(),error=>errorInfo(error).code==='TLS_CERTIFICATE_ERROR');assert.equal(calls,1);
  assert.equal((await call()).status,200);assert.equal(calls,2);
});
