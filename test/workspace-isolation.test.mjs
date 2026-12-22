import test from 'node:test';
import assert from 'node:assert/strict';
import {createSiteStore} from '../extension/site-store.js';
import {createToolHandler} from '../extension/handlers.js';
import {createNetworkRecorder} from '../extension/network-recorder.js';
import {exportTransfer,serializeTransfer,parseTransfer} from '../shared/transfer.js';
import {itemKey} from '../shared/site-items.js';
function fixture(t){
 const data={workspaces:[{id:'a',name:'A'},{id:'b',name:'B'}],defaultWorkspaceId:'a',siteItems:[]},session={};
 const api={runtime:{getURL:p=>'chrome-extension://fixture/'+p},permissions:{contains:async()=>true},storage:{local:{get:async()=>structuredClone(data),set:async v=>Object.assign(data,structuredClone(v)),remove:async keys=>{for(const k of keys)delete data[k];}},session:{get:async k=>({[k]:structuredClone(session[k])}),set:async v=>Object.assign(session,structuredClone(v))}},tabs:{query:async()=>[],get:async()=>({url:'https://same.test'})}};
 globalThis.chrome=api;t.after(()=>delete globalThis.chrome);
 const store=createSiteStore(()=>api,[]),recorder=createNetworkRecorder(api),handle=createToolHandler([],()=>recorder,undefined,store);
 return {data,api,store,recorder,handle};
}
const tool=description=>({name:'query',description,enabled:true,inputSchema:{type:'object',properties:{}},request:{method:'GET',path:'/'},response:{format:'json'}});
async function seed(h){for(const wid of ['a','b']){const store=h.store.forWorkspace(wid);await store.saveGroup({id:undefined,name:'Group'}).then(async g=>{await store.deleteGroup(g.id);});await store.upsert({id:'same',name:wid,baseUrl:'https://same.test',workspaceId:wid,enabled:true,allowWrite:false});await store.saveTool('same',1,undefined,tool(wid));await store.saveAuth('same',2,{kind:'token',source:{type:'fixed'},target:{type:'header',name:'Authorization',prefix:''}},wid+'-secret');}}
test('same IDs in different spaces isolate tools, credentials, revisions, delete',async t=>{
 const h=fixture(t);await seed(h);assert.equal(h.data.siteCredentials.a.same.value,'a-secret');assert.equal(h.data.siteCredentials.b.same.value,'b-secret');
 assert.equal((await h.handle('call_tool',{name:'get_site_tool',arguments:{siteId:'same',workspaceId:'b',name:'query'}})).tool.description,'b');
 await h.handle('manage',{operation:'save_guide',workspaceId:'a',siteId:'same',revision:3,guide:'A guide'});
 assert.equal((await h.store.forWorkspace('b').load()).configs.same.revision,3);
 assert.equal((await h.store.forWorkspace('b').load()).configs.same.guide,'');
 await h.handle('delete_site',{workspaceId:'a',siteId:'same',name:'a',baseUrl:'https://same.test'});
 assert.equal((await h.store.forWorkspace('b').load()).sites[0].id,'same');assert.equal(h.data.siteCredentials.b.same.value,'b-secret');
});
test('default search and explicit scope remain deterministic when same IDs exist',async t=>{
 const h=fixture(t);await seed(h);
 assert.deepEqual((await h.handle('list_sites',{})).sites.map(s=>s.workspaceId),['a']);
 const all=await h.handle('search_sites',{q:'same.test'});assert.equal(all.total,2);
 assert.equal((await h.handle('list_sites',{})).workspaceId,'a');
 assert.deepEqual((await h.handle('list_sites',{workspaceId:'b'})).sites.map(s=>s.workspaceId),['b']);
 const page=await h.handle('search_sites',{q:'same.test',offset:1,limit:1});
 assert.equal(page.total,2);assert.equal(page.sites.length,1);assert.equal(page.sites[0].workspaceId,'b');assert.equal(page.hasMore,false);
 for(const args of [{allWorkspaces:true},{workspace:'A'}])await assert.rejects(h.handle('list_sites',args));
 for(const args of [{},{q:''},{q:'same',workspaceId:'a'},{q:'same',allWorkspaces:true},{q:'same',limit:0}])await assert.rejects(h.handle('search_sites',args));
 await assert.rejects(h.handle('list_sites',{workspaceId:'B'}),/找不到/);
 await h.store.setDefaultWorkspace('b');
 assert.equal((await h.handle('call_tool',{name:'get_site_tool',arguments:{workspaceId:'a',siteId:'same',name:'query'}})).tool.description,'a');
 assert.equal((await h.handle('call_tool',{name:'get_site_tool',arguments:{siteId:'same',name:'query'}})).tool.description,'b');
 await assert.rejects(h.handle('call_tool',{name:'get_site_tool',arguments:{workspaceId:'missing',siteId:'same',name:'query'}}));
});
test('import preserves original IDs and parents, overwrites only destination, repeated imports update',async t=>{
 const h=fixture(t);await seed(h);const state=await h.store.load();const file=serializeTransfer(exportTransfer(state));
 assert.equal(file.siteItems.filter(x=>x.id==='same').length,2);parseTransfer(file);
 const source={...file,workspaces:file.workspaces.filter(w=>w.id==='a'),siteItems:file.siteItems.filter(x=>x.workspaceId==='a')};
 await h.store.importTransfer(source,'b',async()=>{});
 assert.equal(h.data.siteConfigs.a.same.tools[0].description,'a');assert.equal(h.data.siteConfigs.b.same.tools[0].description,'a');
 assert.equal(h.data.siteCredentials.b.same.value,'b-secret');
 await h.store.importTransfer(source,'b',async()=>{});assert.equal(h.data.siteItems.filter(x=>x.id==='same').length,2);
});
test('capture of identical site IDs is independent by workspace',async t=>{
 const h=fixture(t);await seed(h);const a=(await h.store.forWorkspace('a').load()).sites[0],b=(await h.store.forWorkspace('b').load()).sites[0];
 await h.recorder.start(a);await h.recorder.start(b);await h.recorder.stop(a);
 assert.equal((await h.recorder.list(a)).active,false);assert.equal((await h.recorder.list(b)).active,true);
 assert.notEqual(itemKey(a),itemKey(b));
});
test('repeated group IDs and parent references stay within their workspace during import and deletion',async t=>{
 const h=fixture(t);
 const file={format:'site-bridge',version:4,workspaces:[{id:'a',name:'A'},{id:'b',name:'B'}],siteItems:[]};
 for(const workspaceId of ['a','b'])file.siteItems.push({id:'g',type:'group',name:'Parent',workspaceId,parentId:''},{id:'child',type:'group',name:'Child',workspaceId,parentId:'g'},{id:'same',type:'site',name:workspaceId,workspaceId,parentId:'child',baseUrl:'https://same.test',guide:workspaceId,auth:null,tools:[]});
 await h.store.importTransfer(file,undefined,async()=>{});
 assert.equal(h.data.siteItems.length,6);assert.equal(h.data.siteConfigs.a.same.guide,'a');assert.equal(h.data.siteConfigs.b.same.guide,'b');
 const a=h.store.forWorkspace('a');await a.deleteGroup('g');
 assert.equal(h.data.siteItems.find(x=>x.workspaceId==='b'&&x.id==='child').parentId,'g');
 const exported=serializeTransfer(exportTransfer(await h.store.load()));assert.equal(exported.siteItems.filter(x=>x.id==='child').length,2);parseTransfer(exported);
});
test('migration moves flat credentials/config and removes old snapshots into their original workspace without changing IDs',async t=>{
 const h=fixture(t);h.data.siteItems=[{id:'a-site',type:'site',name:'A',workspaceId:'a',parentId:'',baseUrl:'https://same.test',enabled:false},{id:'b-site',type:'site',name:'B',workspaceId:'b',parentId:'',baseUrl:'https://same.test',enabled:false}];
 h.data.siteCredentials={'a-site':{value:'a-secret'},'b-site':{value:'b-secret'}};
 h.data.siteConfigPrevious={'b-site':{revision:7}};
 await h.store.load();
 assert.equal(h.data.siteCredentials.a['a-site'].value,'a-secret');assert.equal(h.data.siteCredentials.b['b-site'].value,'b-secret');assert.equal(h.data.siteConfigPrevious,undefined);assert.equal(h.data.siteCredentials.a['b-site'],undefined);
 await h.store.load();assert.equal(h.data.siteCredentials.b['b-site'].value,'b-secret');
});
test('management refresh batches shared-origin permissions while retaining scoped token status and pending enablement',async t=>{
 const h=fixture(t);await seed(h);let queries=0;h.api.permissions.contains=async()=>{queries++;return true;};
 const state=await h.handle('manage',{operation:'workspace'});assert.equal(queries,1);assert.deepEqual(state.allowedSitesByWorkspace,{a:['same'],b:['same']});assert.equal(state.fixedTokensByWorkspace.a.same,true);assert.equal(state.fixedTokensByWorkspace.b.same,true);assert.equal(state.siteCredentials,undefined);
});

test('site_overview groups scoped IDs, refreshes descriptions and respects permissions', async t => {
  const h = fixture(t);
  await seed(h);
  const describe = async () => (await h.handle('list_tools')).managementTools[0].description;
  const overview = await h.handle('site_overview');
  assert.equal(overview.total, 2);
  assert.deepEqual(overview.workspaces.map(w => [w.workspaceId, w.sites[0].siteId]), [['a','same'],['b','same']]);
  const before = await describe();
  assert.match(before, /【A】（AI 默认工作空间）/);
  assert.doesNotMatch(before + JSON.stringify(overview), /-secret/);
  await h.store.forWorkspace('a').saveGuide('same', 3, '查询日志\n下载制品');
  const after = await describe();
  assert.notEqual(after, before);
  assert.match(after, /- a\n  地址：https:\/\/same.test\n  用途：查询日志 下载制品/);
  assert.match(after, /- b\n  地址：https:\/\/same.test\n  用途：未填写/);
  await h.handle('update_site', {siteId:'same',workspaceId:'a',changes:{enabled:false}});
  assert.doesNotMatch(await describe(), /查询日志|【A】/);
  h.api.permissions.contains = async () => false;
  assert.equal((await h.handle('site_overview')).total, 0);
  assert.doesNotMatch(await describe(), /same.test/);
});

test('site_overview returns the full existing guide beyond the editing limit', async t => {
  const h = fixture(t);
  await seed(h);
  const guide = '说明'.repeat(150) + '末尾内容';
  h.data.siteConfigs.a.same.guide = guide;
  const overview = await h.handle('site_overview');
  assert.equal(overview.workspaces[0].sites[0].purpose, guide);
  const { managementTools } = await h.handle('list_tools');
  assert.ok(managementTools[0].description.includes('用途：' + guide));
});

test('site_overview puts the AI default first without reordering other workspaces', async t => {
  const h = fixture(t);
  h.data.workspaces.push({id:'c',name:'C'});
  await seed(h);
  await h.store.forWorkspace('c').upsert({id:'same',name:'c',baseUrl:'https://same.test',workspaceId:'c',enabled:true,allowWrite:false});
  await h.store.setDefaultWorkspace('c');
  const overview = await h.handle('site_overview');
  assert.deepEqual(overview.workspaces.map(w => w.workspaceId), ['c','a','b']);
  const { managementTools } = await h.handle('list_tools');
  assert.match(managementTools[0].description, /【C】（AI 默认工作空间）.*【A】.*【B】/s);
  assert.deepEqual(h.data.workspaces.map(w => w.id), ['a','b','c']);
});
