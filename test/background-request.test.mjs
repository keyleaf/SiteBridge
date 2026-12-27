import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import vm from 'node:vm';
import {createToolHandler} from '../extension/handlers.js';

test('所有认证类型经页签请求，缺少页签自动后台打开，不失败切换重试',async t=>{
  const hits=[];const server=http.createServer((req,res)=>{
    hits.push({url:req.url,method:req.method,token:req.headers.authorization,custom:req.headers['x-token']});
    if(req.url==='/app/redirect'){res.writeHead(302,{Location:'/app/echo'});return res.end();}
    if(req.url==='/app/denied'){res.writeHead(403);return res.end('denied');}
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:true}));
  });server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const baseUrl='http://127.0.0.1:'+server.address().port+'/app';
  const data={sites:[{id:'s',name:'test',baseUrl,enabled:true,allowWrite:false}]};
  let tabReads=0,injections=0,hasTab=false,permitted=true,created=0;
  globalThis.chrome={runtime:{getURL:p=>'chrome-extension://fixture/'+p},storage:{local:{get:async()=>structuredClone(data),set:async value=>Object.assign(data,structuredClone(value))}},permissions:{contains:async()=>permitted},tabs:{query:async()=>{tabReads++;return hasTab?[{id:1,url:baseUrl+'/',active:true}]:[];},create:async options=>{assert.equal(options.active,false);hasTab=true;created++;return {id:1,url:baseUrl+'/',status:'complete'};},get:async()=>({id:1,url:baseUrl+'/',status:'complete'})},scripting:{executeScript:async({func,args})=>{
    injections++;
    return [{result:await vm.runInNewContext('('+func.toString()+')(input)',{input:args[0],location:new URL(baseUrl+'/'),URL,URLSearchParams,fetch,TextEncoder,TextDecoder,AbortSignal,localStorage:{getItem:()=>JSON.stringify({accessToken:'dynamic'}),length:1,key:()=> 'token'}})}];
  }}};t.after(()=>{delete globalThis.chrome;});
  const handler=createToolHandler(()=>({headers:async()=>{throw new Error('不应隐式复用捕获');}}));
  await handler('manage',{operation:'workspace'});
  const revision=()=>data.siteConfigs.default.s.revision;
  const call=(path='/echo',extra={})=>handler('call_tool',{name:'site_request',arguments:{siteId:'s',path,...extra}});
  const save=(auth,fixedToken)=>handler('manage',{operation:'save_auth',siteId:'s',revision:revision(),auth,...(fixedToken?{fixedToken}:{})});
  assert.equal((await call()).status,200);assert.equal(created,1);assert.equal(injections,1);
  const fixed={kind:'token',source:{type:'fixed'},target:{type:'header',name:'Authorization',prefix:'Bearer '}};
  await save(fixed,'fixture');assert.equal((await call()).status,200);assert.equal(hits.at(-1).token,'Bearer fixture');assert.equal(created,1);
  const tool={name:'echo',description:'echo',inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},request:{method:'GET',path:'/echo'},response:{format:'json'},enabled:true};
  await handler('manage',{operation:'save_tool',siteId:'s',revision:revision(),tool});
  assert.equal((await handler('call_tool',{name:'call_site_tool',arguments:{siteId:'s',name:'echo'}})).data.ok,true);assert.equal(created,1);
  const redirectTool = {...tool,name:'redirect_test',request:{...tool.request,path:'/redirect'}};
  await handler('manage',{operation:'save_tool',siteId:'s',revision:revision(),tool:redirectTool});
  const invoke = ()=>handler('call_tool',{name:'call_site_tool',arguments:{siteId:'s',name:'redirect_test'}});
  await save({...fixed,target:{type:'header',name:'X-Token'}},'fixture');
  const start=hits.length;
  assert.equal((await call('/redirect')).status,200);
  assert.equal((await invoke()).data.ok,true);
  assert.deepEqual(hits.slice(start).map(h=>h.custom),Array(4).fill('fixture'));
  await save(null);
  assert.equal((await invoke()).data.ok,true);
  const before=hits.length;
  assert.equal((await call('/redirect',{method:'POST',body:'{}'})).status,200);
  assert.deepEqual(hits.slice(before).map(h=>h.method),['POST','GET']);
  await assert.rejects(call('/denied'),/认证|登录|权限|无权/);assert.equal(hits.length,before+3);assert.ok(injections>0);
  hasTab=true;
  await save({kind:'token',source:{type:'storage',area:'localStorage',key:'token',valueType:'json',field:'accessToken'},target:{type:'header',name:'Authorization',prefix:'Bearer '}});
  assert.equal((await call()).status,200);assert.equal(hits.at(-1).token,'Bearer dynamic');assert.ok(injections>=2);
  hasTab=false;assert.equal((await call()).status,200);assert.equal(created,2);
  const count=hits.length;permitted=false;await assert.rejects(call(),/未授权/);assert.equal(hits.length,count);
  permitted=true;const snapshot=structuredClone(data);await assert.rejects(save({kind:'invalid'}));assert.deepEqual(data,snapshot);
});

test('后台请求允许浏览器携带 Cookie，页面请求仍用同源 Cookie，后台不读 location',async()=>{
  const {requestOnPage}=await import('../extension/request-page.js');
  let options;
  const common={baseUrl:'https://site.test/app',endpoint:'https://site.test/app/echo',method:'GET',executionContext:'background'};
  const result=await vm.runInNewContext('('+requestOnPage.toString()+')(input)',{input:common,URL,TextEncoder,TextDecoder,AbortSignal,fetch:async(url,opts)=>{options=opts;return new Response('{}');}});
  assert.equal(result.result.status,200);assert.equal(options.credentials,'include');assert.equal(options.redirect,'follow');
  const escaped=await vm.runInNewContext('('+requestOnPage.toString()+')(input)',{input:{...common,endpoint:'https://other.test/app/echo'},URL});assert.match(escaped.error,/越出/);
});
