import test from 'node:test';
import assert from 'node:assert/strict';
import {createSiteStore} from '../extension/site-store.js';
import {validateSiteItems,splitSiteItems,patchSiteItems} from '../shared/site-items.js';
import {exportTransfer,serializeTransfer,parseTransfer,mergeTransfer} from '../shared/transfer.js';
const group=(id,parentId='',workspaceId='w')=>({id,name:id,type:'group',parentId,workspaceId});
const site=(id,parentId='',workspaceId='w')=>({id,name:id,type:'site',parentId,workspaceId,baseUrl:'https://'+id+'.test',enabled:false,allowWrite:false});
function harness(data){const api={storage:{local:{get:async()=>structuredClone(data),set:async values=>Object.assign(data,structuredClone(values)),remove:async keys=>{for(const k of keys)delete data[k];}}},permissions:{contains:async()=>false}};return createSiteStore(()=>api,[]);}
test('migration preserves IDs, tree, credentials and order; old keys removed, restart uses siteItems',async()=>{
 const data={sites:[{id:'s',name:'S',baseUrl:'https://s.test',enabled:false,groupId:'g'}],siteGroups:[{id:'g',name:'G'}],siteCredentials:{s:{value:'secret'}}};
 const store=harness(data),state=await store.load();assert.deepEqual(data.siteItems.map(x=>[x.id,x.type,x.parentId]),[['g','group',''],['s','site','g']]);assert.equal(data.sites,undefined);assert.equal(data.siteGroups,undefined);assert.equal(data.siteCredentials.default.s.value,'secret');assert.deepEqual((await harness(data).load()).siteItems,state.siteItems);
});
test('mixed reorder persists across restart and rejects stale or cross-directory lists',async()=>{
 const data={siteItems:[group('g'),site('s'),group('nested','g'),site('other','nested')],workspaces:[{id:'w',name:'W'}],defaultWorkspaceId:'w'};
 const store=harness(data);await store.load();await store.reorderItems(['s','g'],'w','');assert.deepEqual(data.siteItems.map(x=>x.id),['s','g','nested','other']);assert.deepEqual((await harness(data).load()).siteItems.map(x=>x.id),['s','g','nested','other']);
 await assert.rejects(store.reorderItems(['s','nested'],'w',''));await store.renameSite({siteId:'s',name:'renamed'});assert.equal(data.siteItems[0].name,'renamed');assert.equal(data.sites,undefined);
});
test('unified tree rejects cycles, site parents, cross-workspace parents and duplicate IDs',()=>{
 for(const items of [[group('g','g')],[site('s'),group('g','s')],[group('g'),site('s','g','other')],[group('g'),site('g')]])assert.throws(()=>validateSiteItems(items));
});
test('ordinary updates and deletions keep other mixed positions',()=>{
 const items=[site('a'),group('g'),site('b')];const {sites}=splitSiteItems(items);
 assert.deepEqual(patchSiteItems(items,{sites:sites.filter(x=>x.id!=='a')}).map(x=>x.id),['g','b']);
});
test('unified export and import retain mixed order and omit credentials/history',async()=>{
 const data={siteItems:[site('a'),group('g'),site('b')],workspaces:[{id:'w',name:'W'}],defaultWorkspaceId:'w'};const state=await harness(data).load();
 const file=serializeTransfer(exportTransfer(state,'spaces'));assert.equal(file.version,4);assert.equal(file.sites,undefined);assert.deepEqual(file.siteItems.map(x=>x.id),['a','g','b']);
 const empty={sites:[],groups:[],siteItems:[],configs:{},workspaces:[],defaultWorkspaceId:''};const merged=mergeTransfer(empty,parseTransfer(JSON.parse(JSON.stringify(file)))).next;assert.deepEqual(merged.siteItems.map(x=>x.id),['a','g','b']);
});
