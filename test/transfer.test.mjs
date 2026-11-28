import test from 'node:test';
import assert from 'node:assert/strict';
import {exportTransfer,mergeTransfer,parseTransfer,serializeTransfer} from '../shared/transfer.js';
import {newSiteConfig} from '../shared/sites.js';
const tool=name=>({name,description:name,inputSchema:{type:'object',properties:{}},request:{method:'GET',path:'/'},response:{format:'json'},enabled:true});
const state=()=>({workspaces:[{id:'w',name:'Space'}],defaultWorkspaceId:'w',groups:[{id:'g',name:'Group',parentId:'',workspaceId:'w'}],sites:[{id:'s',name:'Site',baseUrl:'https://example.com',workspaceId:'w',groupId:'g',enabled:true,allowWrite:false}],configs:{s:newSiteConfig({tools:[tool('first'),tool('local_only')]})}});
test('export excludes history, credentials and browser authorization',()=>{const s=state();s.siteCredentials={s:{value:'secret'}};const data=exportTransfer(s,'spaces');assert.equal(JSON.stringify(data).includes('secret'),false);assert.equal('history' in data.sites[0],false);assert.equal('enabled' in data.sites[0],false);assert.equal(parseTransfer(data).sites.length,1);});
test('repeated import merges by identity and name, retaining local tools and state',()=>{const s=state(),data=exportTransfer(s,'spaces');data.sites[0].tools=[{...tool('first'),description:'updated'},tool('new_tool')];const {next}=mergeTransfer(s,data);assert.equal(next.sites[0].enabled,true);assert.deepEqual(next.configs.s.tools.map(t=>t.name),['first','local_only','new_tool']);assert.equal(next.configs.s.tools[0].description,'updated');assert.equal(mergeTransfer(next,data).next.configs.s.tools.length,3);});
test('new and relocated sites stay pending; invalid trees rejected before write',()=>{const s=state(),data=exportTransfer(s,'sites');s.sites=[];s.configs={};assert.equal(mergeTransfer(s,data,'w').next.sites[0].enabled,false);assert.throws(()=>parseTransfer({...data,groups:[]}),/层级/);assert.throws(()=>mergeTransfer(s,data,'missing'),/目标工作空间/);});

test('one file imports to separate spaces or flattens multiple source spaces into current space',()=>{
 const source=state();source.workspaces.push({id:'other',name:'Other'});source.groups.push({id:'g2',name:'Group',parentId:'',workspaceId:'other'},{id:'child',name:'Child',parentId:'g2',workspaceId:'other'});source.sites.push({id:'s2',name:'Second',baseUrl:'https://second.test',workspaceId:'other',groupId:'child',enabled:true});source.configs.s2=newSiteConfig({tools:[tool('query')]});
 const data=exportTransfer(source,'spaces');
 const empty={workspaces:[{id:'target',name:'Target'}],defaultWorkspaceId:'target',sites:[],groups:[],configs:{},siteItems:[]};
 const flattened=mergeTransfer(empty,data,'target').next;
 assert.deepEqual(flattened.workspaces,empty.workspaces);assert(flattened.sites.every(s=>s.workspaceId==='target'));assert(flattened.groups.every(g=>g.workspaceId==='target'));assert.equal(flattened.sites.find(s=>s.id==='s2').groupId,'child');assert.equal(flattened.groups.find(g=>g.id==='child').parentId,'g2');
 assert.equal(flattened.groups.filter(g=>g.name==='Group').length,2);
 const separate=mergeTransfer(empty,data).next;
 assert.equal(separate.workspaces.length,3);assert.equal(separate.sites.find(s=>s.id==='s2').workspaceId,'other');
});
test('importing local other-space entries copies without moving originals and repeated imports do not duplicate',()=>{
 const source=state();source.workspaces.push({id:'target',name:'Target'});
 const payload=exportTransfer(source,'spaces');
 const first=mergeTransfer(source,payload,'target').next;
 assert.equal(first.sites.find(s=>s.id==='s').workspaceId,'w');
 const copy=first.sites.find(s=>s.workspaceId==='target');assert(copy);assert.equal(copy.id,'s');assert.equal(copy.groupId,'g');
 const second=mergeTransfer(first,payload,'target').next;
 assert.equal(second.sites.length,first.sites.length);assert.equal(second.groups.length,first.groups.length);assert.equal(second.sites.find(s=>s.workspaceId==='target').id,copy.id);
});

test('internal snapshot has no import mode and rejects obsolete schema variants',()=>{
 const file=serializeTransfer(exportTransfer(state()));assert.equal(file.version,4);assert.equal('type' in file,false);assert.equal(parseTransfer(file).sites.length,1);

 for(const version of [1,2,3])assert.throws(()=>parseTransfer({...file,version}));assert.throws(()=>parseTransfer({...file,type:'sites'}));
});
