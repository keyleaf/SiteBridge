import test from 'node:test';
import assert from 'node:assert/strict';
import {selectRequestTab} from '../extension/request-tab.js';
import {createSiteOpener} from '../extension/site-opener.js';
const site={baseUrl:'https://site.test/app'};

test('并发请求只创建一个后台页签并等待加载，复用时不激活',async()=>{
 const tabs=[];let created=0;let reads=0;
 const api={tabs:{query:async()=>tabs,create:async options=>{created++;assert.equal(options.active,false);const tab={id:1,pendingUrl:options.url,status:'loading',active:false};tabs.push(tab);return tab;},get:async()=>{reads++;if(reads>2)Object.assign(tabs[0],{url:site.baseUrl,status:'complete',pendingUrl:undefined});return {...tabs[0]};}}};
 const open=createSiteOpener(()=>api);
 const result=await Promise.all([selectRequestTab(api,site,open),selectRequestTab(api,site,open)]);
 assert.equal(created,1);assert.ok(result.every(tab=>tab.status==='complete'));
 await selectRequestTab(api,site,open);assert.equal(created,1);
});

test('捕获认证来源页签消失时不借用其他页签或新建',async()=>{
 let created=false;
 await assert.rejects(selectRequestTab({tabs:{query:async()=>[{id:2,url:site.baseUrl}]}},site,async()=>{created=true;},1),error=>error.code==='PAGE_REQUIRED');
 assert.equal(created,false);
});

test('加载后跳到外部登录地址，或加载中被关闭，均停止执行',async()=>{
 for(const closed of [false,true]){
  const api={tabs:{query:async()=>[{id:1,pendingUrl:site.baseUrl,status:'loading'}],get:async()=>{if(closed)throw Error('closed');return {id:1,url:'https://other.test',status:'complete'};}}};
  await assert.rejects(selectRequestTab(api,site,()=>{throw Error('unexpected');}),error=>error.code==='PAGE_REQUIRED'&&error.details.outcome==='not_executed');
 }
});
