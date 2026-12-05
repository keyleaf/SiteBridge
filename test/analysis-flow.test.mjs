import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createToolHandler} from '../extension/handlers.js';
import {BridgeError,errorInfo,executionResult} from '../shared/errors.js';
import {requestInPage} from '../extension/package-page.js';
import {requestOnPage} from '../extension/request-page.js';

test('分析证据可复用，分批保存返回确认与新修订，冲突不误报等待或部分保存',async t=>{
  const baseUrl='https://site.test/app';let reads=0;
  const data={sites:[{id:'s',name:'test',baseUrl,enabled:true,allowWrite:false}]};
  globalThis.chrome={runtime:{getURL:p=>'chrome-extension://fixture/'+p},storage:{local:{get:async()=>structuredClone(data),set:async value=>Object.assign(data,structuredClone(value))}},permissions:{contains:async()=>true},tabs:{query:async()=>[{id:1,url:baseUrl+'/',active:true}]},scripting:{executeScript:async()=>{reads++;return [{result:{result:{url:baseUrl+'/',storageStructure:[]}}}];}}};t.after(()=>{delete globalThis.chrome;});
  const handler=createToolHandler([],()=>({list:async()=>({active:false,requests:[]})}));
  const call=(name,args={})=>handler('call_tool',{name,arguments:{siteId:'s',...args}});
  const overview=await call('analyze_site');assert.equal(reads,0);assert.equal(overview.evidence.revision,1);assert.equal(overview.loginStatus,'unknown');assert(overview.instruction.includes('TLS_CERTIFICATE_ERROR'));assert(overview.instruction.includes('部分结果当作总数'));assert(overview.instruction.includes('临时查询不默认触发保存工具'));
  const evidence=await call('get_site_context',{sections:['page','auth','templates']});
  assert(overview.instruction.includes('优先 API 配置'));
  assert(evidence.definitionNotes.includes('仅一次 ctx.request'));
  assert(evidence.definitionNotes.includes('钩子没有 ctx.request/fetch 能力'));
  assert.equal(evidence.toolTemplate.execution,undefined);
  assert.equal(evidence.toolTemplate.request.method,'GET');
  const requests=[];
  const scripted=vm.runInNewContext('('+evidence.scriptTemplate.execution.code+')') ;
  const example=await scripted({}, {request:async request=>{
    requests.push(request);
    return {ok:true,status:200,body:requests.length===1?JSON.stringify({id:'example-id'}):JSON.stringify({name:'Example'})};
  }});
  assert.equal(requests.length,2);
  assert.equal(requests[1].query.id,'example-id');
  assert.equal(example.details.name,'Example');

  assert.equal(reads,1);assert.equal(evidence.evidence.page.url,baseUrl+'/');assert(Number.isFinite(Date.parse(evidence.evidence.page.capturedAt)));assert.equal(evidence.loginStatus,'unknown');
  const definition={name:'first_query',description:'query',inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},request:{method:'GET',path:'/query'},response:{format:'json'}};
  const first=await call('save_site_tools',{revision:evidence.revision,tools:[definition]});
  assert.equal(first.saved,true);assert.equal(first.savedCount,1);assert.deepEqual(first.savedNames,['first_query']);assert.equal(first.revision,2);
  const second=await call('save_site_tools',{revision:first.revision,tools:[{...definition,name:'second_query'}]});assert.equal(second.revision,3);assert.equal(reads,1);
  assert.equal((await call('list_site_tools')).total,2);assert.equal(reads,1);
  const before=structuredClone(data);
  await assert.rejects(call('save_site_tools',{revision:3,tools:[{...definition,name:'third_query'},definition]}),error=>errorInfo(error).code==='TOOL_NAME_CONFLICT');assert.deepEqual(data,before);
  await assert.rejects(call('save_site_tools',{revision:1,tools:[]}),error=>errorInfo(error).code==='REVISION_CONFLICT');
  const target={name:'first_query',revision:3,workspaceId:'default'};
  await assert.rejects(call('delete_site_tool',{...target,revision:2}),error=>errorInfo(error).code==='REVISION_CONFLICT');
  data.lockedWorkspaceIds=['default'];
  await assert.rejects(call('delete_site_tool',target),/请先解锁/);
  data.lockedWorkspaceIds=[];
  data.siteItems[0].enabled=false;
  const deleted=await call('delete_site_tool',target);
  assert.equal(deleted.deleted,true);
  assert.equal(deleted.revision,4);
  assert.deepEqual((await call('list_site_tools')).tools.map(tool=>tool.name),['second_query']);
  const batch = { workspaceId:'default', revision:4, names:['second_query','third_query'] };
  await assert.rejects(call('delete_site_tools',batch),/third_query/);
  assert.equal((await call('list_site_tools')).revision,4);
  const more = await call('save_site_tools',{revision:4,tools:[{...definition,name:'third_query'}]});
  const removed = await call('delete_site_tools',{...batch,revision:more.revision});
  assert.deepEqual(removed.deletedNames,batch.names);
  assert.equal(removed.revision,more.revision+1);
  assert.equal((await call('list_site_tools')).total,0);
  assert.equal(reads,1);
});

test('结构化错误区分 HTTP、响应格式、网络超时与 Token 缺失，不靠文案猜测',async()=>{
  const base={baseUrl:'https://site.test/app',executionContext:'background',args:{},request:{method:'GET',path:'/query',query:{}},response:{format:'json',fields:{},equals:[]}};
  const invoke=(fn,input,fetch)=>vm.runInNewContext('('+fn.toString()+')(input)',{input,fetch,URL,TextEncoder,TextDecoder,AbortSignal});
  for(const [status,code] of [[401,'HTTP_UNAUTHORIZED'],[403,'HTTP_FORBIDDEN'],[404,'HTTP_NOT_FOUND'],[500,'HTTP_ERROR']]) {
    const response=await invoke(requestInPage,base,async()=>new Response('{}',{status}));
    assert.throws(()=>executionResult(response),error=>{const info=errorInfo(error);return info.code===code&&info.httpStatus===status&&info.phase==='http';});
  }
  const malformed=await invoke(requestInPage,base,async()=>new Response('not-json'));assert.equal(malformed.errorCode,'RESPONSE_FORMAT_ERROR');
  const html=await invoke(requestInPage,base,async()=>new Response('<html>public website</html>'));assert.equal(html.errorCode,'RESPONSE_FORMAT_ERROR');
  for(const fn of [requestInPage,requestOnPage]) {
    const input=fn===requestInPage?base:{baseUrl:base.baseUrl,endpoint:base.baseUrl+'/query',method:'POST',body:'{}',executionContext:'background'};
    const timeout=await invoke(fn,input,async()=>{const error=new Error('fixture');error.name='TimeoutError';throw error;});
    assert.throws(()=>executionResult(timeout),error=>errorInfo(error).code==='REQUEST_TIMEOUT'&&errorInfo(error).outcome==='unknown');
  }
  const missing=errorInfo(new BridgeError('TOKEN_MISSING','未找到 Token',{phase:'authentication',outcome:'not_executed'}));assert.equal(missing.outcome,'not_executed');assert.equal(missing.httpStatus,undefined);
  assert.equal(errorInfo(new Error('未登录')).code,'TOOL_ERROR');
});
