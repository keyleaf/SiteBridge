import test from 'node:test';
import assert from 'node:assert/strict';
import {createSiteStore} from '../extension/site-store.js';
import {createSubscriptions} from '../extension/subscriptions.js';
import {serializeTransferFile} from '../shared/transfer.js';
import {selectSubscription} from '../shared/subscriptions.js';
const tool=name=>({name,description:name,inputSchema:{type:'object'},request:{method:'GET',path:'/'},response:{format:'json'}});
const initial=()=>({format:'site-bridge',version:4,workspaces:[{id:'default',name:'Team'}],siteItems:[{type:'group',id:'g',workspaceId:'default',parentId:'',name:'Group'},{type:'site',id:'s',workspaceId:'default',parentId:'g',name:'Service',baseUrl:'https://service.test',guide:'Source',auth:null,tools:[tool('one'),tool('two')]}]});
function fixture(){const data={workspaces:[{id:'default',name:'Local'}],defaultWorkspaceId:'default',siteItems:[]};const api={storage:{local:{get:async()=>structuredClone(data),set:async v=>Object.assign(data,structuredClone(v)),remove:async keys=>{for(const k of [].concat(keys))delete data[k];}}},permissions:{contains:async()=>true}};const store=createSiteStore(()=>api);let source=initial(),version='v1',reads=0;const controller=createSubscriptions(api,store,{readShare:async()=>{reads++;return {id:'abc',content:serializeTransferFile(source,{kind:'share',name:'Team'}),version};}});return {data,store,controller,source,value:()=>source,set:s=>{source=s;version+='x';},reads:()=>reads};}
const full={spaces:['default'],groups:[],sites:[],tools:[],excludedSpaces:[]};
async function subscribe(h,scope=full){const read=await h.controller.handle('subscriptionRead',{gist:'abc'}),plan=await h.controller.handle('subscriptionPlan',{previewKey:read.key,name:'Team source',scope});await h.controller.handle('subscriptionApply',{key:plan.key});return (await h.controller.list())[0];}
test('subscriptions isolate default space, enforce readonly, preserve aliases and local auth across updates',async()=>{
 const h=fixture(),record=await subscribe(h),wid=record.spaces.default.workspaceId;assert.notEqual(wid,'default');assert.equal(h.data.workspaces.find(w=>w.id==='default').name,'Local');
 await h.store.saveWorkspace({id:wid,name:'My team'});const scoped=h.store.forWorkspace(wid);await scoped.saveAuth('s',1,{kind:'token',source:{type:'fixed'},target:{type:'header',name:'Authorization',prefix:''}},'local-secret');
 for(const [method,args] of [['saveTool',['s',2,undefined,tool('three')]],['saveGuide',['s',2,'edit']],['remove',['s']],['saveGroup',[{name:'bad'}]],['updateSite',['s',{name:'bad'}]]])await assert.rejects(scoped[method](...args),/只读/);
 await assert.rejects(h.store.importTransfer({format:'site-bridge',version:4,workspaces:[{id:wid,name:'Overwrite'}],siteItems:[]},undefined,async()=>{}),/只读/);
 const next=initial();next.workspaces[0].name='Renamed source';next.siteItems[1].tools=[tool('one'),tool('new')];next.siteItems[1].guide='Updated';h.set(next);
 const plan=await h.controller.handle('subscriptionPlan',{id:record.id});assert.equal(plan.summary.tools.added,1);assert.equal(plan.summary.tools.removed,1);const calls=h.reads();await h.controller.handle('subscriptionApply',{key:plan.key});assert.equal(h.reads(),calls);
 assert.equal(h.data.workspaces.find(w=>w.id===wid).name,'My team');assert.equal(h.data.siteConfigs[wid].s.guide,'Updated');assert.equal(h.data.siteConfigs[wid].s.auth.source.type,'fixed');assert.equal(h.data.siteCredentials[wid].s.value,'local-secret');assert.equal(h.data.subscriptions[record.id].spaces.default.workspaceId,wid);
 await h.store.saveWorkspace({id:wid,name:'My team',clearAlias:true});assert.equal(h.data.workspaces.find(w=>w.id===wid).name,'Renamed source');
});
test('full folders follow additions while partial tool selection does not expand',()=>{
 const source=initial(),scope={spaces:[],groups:['["default","g"]'],sites:[],tools:[]};source.siteItems.push({...source.siteItems[1],id:'s2',tools:[tool('new')]});assert.equal(selectSubscription(source,scope).siteItems.filter(x=>x.type==='site').length,2);
 const chosen=selectSubscription(source,{spaces:[],groups:[],sites:[],selectedSites:['["default","s"]'],tools:['["default","s"]\0one']});assert.equal(chosen.siteItems.filter(x=>x.type==='site').length,1);assert.deepEqual(chosen.siteItems.find(x=>x.type==='site').tools.map(t=>t.name),['one']);
});
test('deleted subscribed space stays excluded, scope adjustment restores its stable identity',async()=>{
 const h=fixture(),record=await subscribe(h),wid=record.spaces.default.workspaceId;await h.store.deleteWorkspace(wid,'default',async()=>{});let plan=await h.controller.handle('subscriptionPlan',{id:record.id});await h.controller.handle('subscriptionApply',{key:plan.key});assert(!h.data.workspaces.some(w=>w.id===wid));
 const read=await h.controller.handle('subscriptionRead',{id:record.id});plan=await h.controller.handle('subscriptionPlan',{id:record.id,previewKey:read.key,scope:full});await h.controller.handle('subscriptionApply',{key:plan.key});assert(h.data.workspaces.some(w=>w.id===wid));
});
test('source removals require applying a plan, cancel can keep editable content and copy creates local spaces',async()=>{
 const h=fixture(),record=await subscribe(h),wid=record.spaces.default.workspaceId;
 await h.controller.handle('subscriptionCopy',{id:record.id});assert.equal(h.data.workspaces.length,3);assert(h.data.subscriptions[record.id]);
 const next=initial();next.siteItems=[];h.set(next);const plan=await h.controller.handle('subscriptionPlan',{id:record.id});assert.equal(plan.summary.sites.removed,1);assert(h.data.siteConfigs[wid].s);await h.controller.handle('subscriptionApply',{key:plan.key});assert.equal(h.data.siteConfigs[wid].s,undefined);
 await h.controller.handle('subscriptionCancel',{id:record.id,mode:'keep'});assert(h.data.workspaces.some(w=>w.id===wid));assert.equal(h.data.subscriptions[record.id],undefined);await h.store.forWorkspace(wid).saveGroup({name:'Editable'});
});
test('local changes during preview reject apply atomically; deleting subscription preserves unrelated spaces',async()=>{
 const h=fixture(),record=await subscribe(h);const plan=await h.controller.handle('subscriptionPlan',{id:record.id});await h.store.saveWorkspace({id:'default',name:'Changed'});await assert.rejects(h.controller.handle('subscriptionApply',{key:plan.key}),/本机配置已变化/);await h.controller.handle('subscriptionCancel',{id:record.id,mode:'delete'});assert.deepEqual(h.data.workspaces,[{id:'default',name:'Changed'}]);
});

test('source address changes clear local credentials and require authorization again',async()=>{
 const h=fixture(),record=await subscribe(h),wid=record.spaces.default.workspaceId;await h.store.forWorkspace(wid).saveAuth('s',1,{kind:'token',source:{type:'fixed'},target:{type:'header',name:'Authorization',prefix:''}},'local-secret');const next=initial();next.siteItems[1].baseUrl='https://other.test';h.set(next);const plan=await h.controller.handle('subscriptionPlan',{id:record.id});await h.controller.handle('subscriptionApply',{key:plan.key});assert.equal(h.data.siteCredentials[wid].s,undefined);assert.equal(h.data.siteConfigs[wid].s.auth,null);assert.equal(h.data.siteItems.find(i=>i.workspaceId===wid&&i.id==='s').enabled,false);assert.equal(h.data.siteItems.find(i=>i.workspaceId===wid&&i.id==='s').pendingAuthorization,true);
});
test('backup roundtrip retains subscription identity and readonly ownership without changing AI parameters',async t=>{
 const h=fixture(),record=await subscribe(h),wid=record.spaces.default.workspaceId,backup=await h.store.cloudSnapshot();assert.equal(backup.subscriptions[record.id].spaces.default.workspaceId,wid);
 const restored=fixture();await restored.store.applyCloudSnapshot(backup,await restored.store.cloudSnapshot(),undefined,async()=>{});assert.equal((await restored.controller.list())[0].id,record.id);await assert.rejects(restored.store.forWorkspace(wid).saveGuide('s',1,'edit'),/只读/);
 const {createToolHandler}=await import('../extension/handlers.js'),previous=globalThis.chrome;globalThis.chrome={permissions:{contains:async()=>true}};t.after(()=>{globalThis.chrome=previous;});const handle=createToolHandler(undefined,undefined,restored.store);const list=await handle('list_sites',{workspaceId:wid});assert.equal(list.workspaceId,wid);assert.equal(list.configurationReadOnly,true);assert.equal(list.sites[0].siteId,'s');const tools=await handle('call_tool',{name:'list_site_tools',arguments:{siteId:'s',workspaceId:wid}});assert.equal(tools.tools.length,2);
});

test("订阅批量操作只允许本地启停，授权提示指向映射后的工作空间",async()=>{
  const h=fixture();
  const preview=await h.controller.handle("subscriptionRead",{gist:"abc"});
  const plan=await h.controller.handle("subscriptionPlan",{previewKey:preview.key,name:"Team",scope:full});
  const result=await h.controller.handle("subscriptionApply",{key:plan.key});
  const [record]=await h.controller.list(), wid=record.spaces.default.workspaceId;
  assert.deepEqual(result.imported,[{id:"s",workspaceId:wid}]);
  const scoped=h.store.forWorkspace(wid);
  const target={id:"s",name:"Service",baseUrl:"https://service.test",groupId:"g",enabled:false,revision:1};
  const batch=(mode,enabled=false)=>scoped.batchSites({mode,targets:[{...target,enabled}]},async()=>{});
  for(const mode of ["move","delete"])await assert.rejects(batch(mode),/只读/);
  await batch("enable");
  await batch("disable",true);
  assert.equal((await scoped.load()).sites[0].enabled,false);
});
