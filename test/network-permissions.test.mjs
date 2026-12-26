import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {createNetworkRecorder} from '../extension/network-recorder.js';

function event() {
  const listeners = new Map();
  return {listeners, addListener(fn, filter, extras) { listeners.set(fn, {filter, extras}); },
    removeListener(fn) {listeners.delete(fn);}, emit(...args) {for (const fn of listeners.keys()) fn(...args);} };
}
function fixture(origins = []) {
  const site={id:'site',enabled:true,baseUrl:'https://example.com/app'};
  const session={};
  const webRequest=Object.fromEntries(['onBeforeRequest','onSendHeaders','onHeadersReceived','onBeforeRedirect','onCompleted','onErrorOccurred'].map(k=>[k,event()]));
  const permissions={origins,onAdded:event(),onRemoved:event(),async getAll(){return {origins:this.origins};},async contains(){return this.origins.includes('https://example.com/*');}};
  const api={permissions,webRequest,tabs:{onRemoved:event(),async get(){return {url:site.baseUrl};}},storage:{
    local:{async get(){return {sites:[site]};}},
    session:{async get(){return structuredClone(session);},async set(value){Object.assign(session,structuredClone(value));}},
  }};
  return {api,site,permissions,events:Object.values(webRequest),recorder:createNetworkRecorder(api)};
}

test('新安装无站点授权时不注册 webRequest，后续授权立即启用且不重复注册',async()=>{
  const f=fixture();await f.recorder.register();
  assert(f.events.every(e=>e.listeners.size===0));
  f.permissions.origins=['https://example.com/*'];f.permissions.onAdded.emit();await tick();
  for(const e of f.events){assert.equal(e.listeners.size,1);assert.deepEqual([...e.listeners.values()][0].filter,{urls:['https://example.com/*'],types:['xmlhttprequest']});}
  f.permissions.onAdded.emit();await tick();
  f.recorder.register();assert(f.events.every(e=>e.listeners.size===1));
  await f.recorder.start(f.site,1);
  f.api.webRequest.onBeforeRequest.emit({tabId:1,frameId:0,url:'https://example.com/app/items?name=private',requestId:'r',method:'GET',timeStamp:Date.now()});
  const capture=await f.recorder.list(f.site);
  assert.equal(capture.requests.length,1);assert.deepEqual(capture.requests[0].queryParameters,['name']);
});

test('已有权限启动即可捕获，撤销权限后移除监听并禁止读取旧捕获',async()=>{
  const f=fixture(['https://example.com/*']);await f.recorder.register();await f.recorder.start(f.site,1);
  f.permissions.origins=[];f.permissions.onRemoved.emit();await tick();
  assert(f.events.every(e=>e.listeners.size===0));
  assert.equal((await f.recorder.list(f.site)).active,false);
  await assert.rejects(f.recorder.start(f.site,1),/已授权站点/);
});

test('更新授权仅监听当前 HTTP 范围，忽略非网页权限并保留其他授权',async()=>{
  const f=fixture(['https://example.com/*','file:///*']);await f.recorder.register();
  f.permissions.origins=['http://other.example/*','*://third.example/*'];f.permissions.onAdded.emit();f.permissions.onRemoved.emit();await tick();
  for(const e of f.events){assert.equal(e.listeners.size,1);assert.deepEqual([...e.listeners.values()][0].filter.urls,['*://third.example/*','http://other.example/*']);}
  f.permissions.origins=['<all_urls>'];f.permissions.onAdded.emit();await tick();
  assert.deepEqual([...f.events[0].listeners.values()][0].filter.urls,['http://*/*','https://*/*']);
});

test('监听注册失败会清理部分监听，开始捕获时可重试',async()=>{
  const f=fixture(['https://example.com/*']);const e=f.events[1],add=e.addListener;
  e.addListener=()=>{throw new Error('registration failed');};
  await assert.rejects(f.recorder.register(),/registration failed/);
  assert(f.events.every(e=>e.listeners.size===0));
  e.addListener=add;await f.recorder.start(f.site,1);
  assert(f.events.every(e=>e.listeners.size===1));
});

test('全页签捕获按时间与站点过滤，普通/无痕身份分离，关闭单页不停止站点捕获',async()=>{
  const f=fixture(['https://example.com/*']);let clock=1000;
  const tabs=new Map([[1,{url:f.site.baseUrl,incognito:false}],[2,{url:f.site.baseUrl,incognito:true}],[3,{url:'https://other.test'}]]);
  f.api.tabs.get=async id=>{if(!tabs.has(id))throw new Error('closed');return tabs.get(id);};
  const recorder=createNetworkRecorder(f.api,()=>clock);
  await recorder.register();await recorder.start(f.site);
  const observe=async(tabId,requestId,timeStamp,secret)=>{
    const d={tabId,frameId:0,url:f.site.baseUrl+'/items',method:'GET',requestId,timeStamp};
    await recorder.observe('before',d);
    await recorder.observe('headers',{...d,requestHeaders:[{name:'Authorization',value:secret}]});
  };
  await observe(1,'before-start',999,'old-private');
  await observe(1,'normal',1000,'normal-private');
  await observe(2,'incognito',1001,'incognito-private');
  await observe(3,'outside',1002,'outside-private');
  const data=await recorder.list(f.site);
  assert.equal(data.requests.length,2);assert.equal(data.requests[1].incognito,true);
  assert(JSON.stringify(data).includes('incognito-private'));
  assert.deepEqual(await recorder.headers(f.site,1,'GET','/items'),{authorization:'normal-private'});
  assert.deepEqual(await recorder.headers(f.site,2,'GET','/items'),{authorization:'incognito-private'});
  await assert.rejects(recorder.headers(f.site,1,'GET','/items','incognito'));
  tabs.delete(2);f.api.tabs.onRemoved.emit(2);
  assert.equal((await recorder.list(f.site)).requests.length,1);
  assert.equal((await recorder.list(f.site)).active,true);
  // New tabs are included without restarting capture; out-of-order event
  // delivery must not cause credential selection to favor an older timestamp.
  tabs.set(4,{url:f.site.baseUrl,incognito:true});
  await observe(4,'newer',1010,'new-private');
  await observe(4,'late-older',1005,'older-private');
  assert.deepEqual(await recorder.headers(f.site,4,'GET','/items'),{authorization:'new-private'});
  const beforeExpiry = await recorder.list(f.site);
  assert.equal(beforeExpiry.requests.length, 3);
  clock += 10 * 60 * 1000;
  await observe(1, 'after-expiry', clock, 'ignored');
  const expired = await recorder.list(f.site);
  assert.equal(expired.active, false);
  assert.equal(expired.totalRequests, beforeExpiry.totalRequests);
  assert.deepEqual(expired.requests, beforeExpiry.requests);
  await recorder.clear(f.site);
  assert.deepEqual((await recorder.list(f.site)).requests, []);
});

test('原始事件保留重复参数、完整表单、凭据、未知字段及重定向各阶段',async()=>{
  const f=fixture(['https://example.com/*']),r=f.recorder;await r.start(f.site);
  const d={tabId:1,frameId:0,parentFrameId:-1,requestId:'full',url:f.site.baseUrl+'/items?tag=a&tag=b&token=fixture-secret',method:'POST',timeStamp:Date.now(),futureChromeField:{arbitrary:['value']},requestBody:{formData:{name:['first','second'],password:['fixture-password']}}};
  await r.observe('before',d);
  const headers=[{name:'Cookie',value:'fixture-cookie'},{name:'X-Odd-Identity',value:'fixture-token'},{name:'X-Repeated',value:'a'},{name:'X-Repeated',value:'b'}];
  await r.observe('headers',{...d,requestHeaders:headers});
  await r.observe('redirect',{...d,statusCode:302,redirectUrl:f.site.baseUrl+'/next',responseHeaders:[{name:'Set-Cookie',value:'next=fixture-secret'}]});
  await r.observe('before',{...d,url:f.site.baseUrl+'/next',method:'GET'});
  await r.observe('response',{...d,responseHeaders:[{name:'X-Unknown',value:'complete'}]});
  await r.observe('complete',{...d,statusCode:200,statusLine:'HTTP/2 200',fromCache:false,ip:'192.0.2.1'});
  const row=JSON.parse(JSON.stringify(await r.list(f.site))).requests[0];
  assert.deepEqual(row.events[0].details,d);assert.deepEqual(row.events[1].details.requestHeaders,headers);
  assert.deepEqual(row.events.map(e=>e.event),['onBeforeRequest','onSendHeaders','onBeforeRedirect','onBeforeRequest','onHeadersReceived','onCompleted']);
  assert.equal(row.events[5].details.ip,'192.0.2.1');
  // An arbitrary header can be configured after observation without recapture.
  assert.equal((await r.headers(f.site,1,'GET','/next'))['x-odd-identity'],'fixture-token');
});

test('原始二进制可从 JSON 无损还原，不伪装为文本；请求错误原样保留',async()=>{
  const f=fixture(['https://example.com/*']),r=f.recorder;await r.start(f.site);
  const original=new Uint8Array([0,255,128,10,0]);
  const d={tabId:1,frameId:0,requestId:'bytes',url:f.site.baseUrl+'/upload',method:'POST',requestBody:{raw:[{bytes:original.buffer},{file:'/example/file.bin'}]}};
  await r.observe('before',d);await r.observe('error',{...d,error:'net::ERR_CONNECTION_RESET'});
  const row=(await r.list(f.site,{format:"raw"})).requests[0],raw=row.events[0].details.requestBody.raw;
  assert.deepEqual([...Buffer.from(raw[0].bytes.data,'base64')],[...original]);
  assert(!('text' in raw[0].bytes));assert.equal(raw[1].file,'/example/file.bin');
  assert.equal(row.events[1].details.error,'net::ERR_CONNECTION_RESET');assert(row.failed);
});

test('事件与会话容量超限明确报告遗漏，不返回看似完整的空参数',async()=>{
  const f=fixture(['https://example.com/*']),r=f.recorder;await r.start(f.site);
  const d={tabId:1,frameId:0,requestId:'large',url:f.site.baseUrl+'/upload',method:'POST'};
  await r.observe('before',{...d,futureChromeField:'x'.repeat(4*1024*1024+1)});
  let data=await r.list(f.site);
  assert(data.requests[0].events[0].omitted);assert(data.requests[0].events[0].originalBytes>4*1024*1024);
  for(let i=0;i<4;i++)await r.observe('before',{...d,requestId:'large-'+i,futureChromeField:'x'.repeat(2*1024*1024)});
  data=await r.list(f.site);assert(data.droppedRequests>0);assert(data.retentionNotice);
  assert(data.requests.length>0);assert(data.requests.every(row=>!row.events[0].omitted));
});


test('默认可读结果不重复 Base64，按请求读取原始字节且不改变保留数据',async()=>{
  const f=fixture(['https://example.com/*']),r=f.recorder;await r.start(f.site);
  for(const [id,bytes] of [['text',new TextEncoder().encode('{"name":"中文"}')],['binary',new Uint8Array([255,128,0])]]) {
    await r.observe('before',{tabId:1,frameId:0,requestId:id,url:f.site.baseUrl+'/items',method:'POST',requestBody:{raw:[{bytes:bytes.buffer}]}});
  }
  const readable=await r.list(f.site);
  const text=readable.requests[0].events[0].details.requestBody.raw[0].bytes;
  assert.equal(text.text,'{"name":"中文"}');assert.equal(text.data,undefined);assert.equal(text.rawAvailable,true);
  const binary=readable.requests[1].events[0].details.requestBody.raw[0].bytes;
  assert.equal(binary.encoding,'binary');assert.equal(binary.byteLength,3);assert.equal(binary.data,undefined);assert(binary.rawAvailable);
  const raw=await r.list(f.site,{requestId:'text',format:'raw'});
  assert.equal(raw.requests.length,1);
  const bytes=raw.requests[0].events[0].details.requestBody.raw[0].bytes;
  assert.equal(Buffer.from(bytes.data,'base64').toString(),text.text);assert.equal(bytes.text,undefined);
  assert.deepEqual(await r.list(f.site),readable);
  assert.equal((await r.list(f.site,{requestId:'missing',format:'raw'})).requests.length,0);
});
