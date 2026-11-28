import test from 'node:test';
import assert from 'node:assert/strict';
import {createToolHandler} from '../extension/handlers.js';
import {createSiteStore} from '../extension/site-store.js';
import {builtinCatalog,builtinSystem} from '../shared/builtin-system.js';

function fixture(t) {
  const data={sites:[]},stopped=[];let granted=false;
  const api={runtime:{getURL:p=>'chrome-extension://fixture/'+p},storage:{local:{get:async()=>structuredClone(data),set:async v=>Object.assign(data,structuredClone(v))}},permissions:{contains:async()=>granted},tabs:{query:async()=>{throw new Error('must not access website');}}};
  globalThis.chrome=api;t.after(()=>{delete globalThis.chrome;});
  const store=createSiteStore(()=>api,[]);
  return {data,store,stopped,grant:()=>{granted=true;},handler:createToolHandler([],()=>({stop:async site=>stopped.push(site.id)}),undefined,store)};
}
test('MCP 重命名待授权站点，仅更新名称，不改变工具、认证、归属和启停状态',async t=>{
  const h=fixture(t);const group=await h.store.saveGroup({name:'测试'});
  const {site}=await h.store.createPending({name:'错误名称',baseUrl:'https://fixture.test/dashboard/home',groupId:group.id});
  await h.store.saveGuide(site.id,(await h.store.load()).configs[site.id].revision,'用户说明');
  h.data.siteCredentials.default = {[site.id]:'private-token'};
  const before=structuredClone(h.data);
  const result=await h.handler('update_site',{siteId:site.id,changes:{name:'  Rancher  '}});
  assert.equal(result.name,'Rancher');assert.equal(result.updated,true);
  before.siteItems.filter(item=>item.type==="site").find(x=>x.id===site.id).name='Rancher';assert.deepEqual(h.data,before);
  assert(builtinCatalog(false).find(x=>x.tool.name==='update_site').active);
  assert((await h.handler('list_tools')).managementTools.some(x=>x.name==='update_site'));
  await h.handler('update_site',{siteId:site.id,changes:{name:'Rancher'}});assert.deepEqual(h.data,before);
});
test('重命名入口验证参数与目标，并始终提供调用入口',async t=>{
  const h=fixture(t);const {site}=await h.store.createPending({name:'站点',baseUrl:'https://fixture.test'});
  for(const args of [{siteId:site.id,changes:{}},{siteId:site.id,changes:{name:''}},{siteId:site.id,changes:{name:'   '}},{siteId:site.id,changes:{name:'a'.repeat(81)}},{siteId:site.id,changes:{name:'名称',unexpected:true}},{siteId:'missing',changes:{name:'名称'}},{siteId:builtinSystem.id,changes:{name:'名称'}}])await assert.rejects(h.handler('update_site',args));
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].name,'站点');
  assert((await h.handler('list_tools')).managementTools.some(x=>x.name==='update_site'));
  await h.handler('update_site',{siteId:site.id,changes:{name:'名称'}});
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].name,'名称');
});

test('地址变更保留站点身份，清理旧认证、凭据和历史恢复，停用工具并停止捕获',async t=>{
  const h=fixture(t);const {site}=await h.store.createPending({name:'Rancher',baseUrl:'https://fixture.test/dashboard/home'});
  const revision=()=>h.data.siteConfigs.default[site.id].revision;
  await h.store.saveTool(site.id,revision(),undefined,{name:'query',description:'用户工具',enabled:true,inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},request:{method:'GET',path:'/v3'},response:{format:'json'}});
  await h.store.saveAuth(site.id,revision(),{kind:'token',source:{type:'fixed'},target:{type:'header',name:'Authorization',prefix:'Bearer '}},'secret-value');
  h.data.siteItems.filter(item=>item.type==="site")[0].enabled=true;h.data.siteItems.filter(item=>item.type==="site")[0].pendingAuthorization=false;
  const beforeRevision=revision();
  const result=await h.handler('update_site',{siteId:site.id,changes:{baseUrl:'https://fixture.test/'}});
  assert.equal(result.siteId,site.id);assert.equal(result.name,'Rancher');assert.equal(result.baseUrl,'https://fixture.test');
  assert.equal(result.addressChanged,true);assert.equal(result.enabled,false);assert.equal(result.pendingAuthorization,true);assert.equal(result.needsUserAction,true);
  assert.equal(revision(),beforeRevision+1);assert.equal(h.data.siteConfigs.default[site.id].auth,null);
  assert.equal(h.data.siteConfigs.default[site.id].tools[0].enabled,false);assert.equal(h.data.siteConfigs.default[site.id].tools[0].name,'query');
  assert.equal(h.data.siteCredentials.default[site.id],undefined);assert.equal(h.data.siteConfigPrevious,undefined);
  assert.deepEqual(h.stopped,[site.id]);
  const after=structuredClone(h.data);await h.handler('update_site',{siteId:site.id,changes:{baseUrl:'https://fixture.test/'}});
  assert.deepEqual(h.data,after);assert.deepEqual(h.stopped,[site.id]);
});

test('名称与分组按字段合并，未知分组、重复地址与非法地址均不更改配置或停止捕获',async t=>{
  const h=fixture(t);const {site}=await h.store.createPending({name:'旧名',baseUrl:'https://fixture.test/app'});
  const group=await h.store.saveGroup({name:'组'});
  await Promise.all([h.handler('update_site',{siteId:site.id,changes:{name:'新名'}}),h.handler('update_site',{siteId:site.id,changes:{groupId:group.id}})]);
  assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].name,'新名');assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].parentId,group.id);
  await h.store.createPending({name:'另一站点',baseUrl:'https://other.test'});const before=structuredClone(h.data);
  for(const changes of [{groupId:'missing'},{baseUrl:'https://other.test'},{baseUrl:'javascript:alert(1)'},{baseUrl:'https://user:password@other.test'},{guide:'不可通过基本信息修改'}])await assert.rejects(h.handler('update_site',{siteId:site.id,changes}));
  assert.deepEqual(h.data,before);assert.deepEqual(h.stopped,[]);
  await h.handler('update_site',{siteId:site.id,changes:{groupId:''}});assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].parentId,'');
});

test('启用必须已有权限，主动停用清除待启用标记，停用站点换地址后不擅自启用',async t=>{
  const h=fixture(t);const {site}=await h.store.createPending({name:'站点',baseUrl:'https://fixture.test/app'});
  const before=structuredClone(h.data);
  await assert.rejects(h.handler('update_site',{siteId:site.id,changes:{enabled:true}}),/权限/);assert.deepEqual(h.data,before);
  await h.handler('update_site',{siteId:site.id,changes:{enabled:false}});assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].pendingAuthorization,false);
  await h.handler('update_site',{siteId:site.id,changes:{baseUrl:'https://fixture.test/'}});assert.equal(h.data.siteItems.filter(item=>item.type==="site")[0].pendingAuthorization,false);
  h.grant();const state=await h.handler('manage',{operation:'workspace'});assert.equal(state.sites[0].enabled,false);
  const result=await h.handler('update_site',{siteId:site.id,changes:{enabled:true}});assert.equal(result.enabled,true);assert.equal(result.accessReady,true);
  assert.equal(result.pendingAuthorization,false);
});
