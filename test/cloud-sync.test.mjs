import { encryptBackup, decryptBackup, encryptConfig, decryptConfig } from '../shared/backup-encryption.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createSiteStore} from '../extension/site-store.js';
import {createCloudSync,createGistClient,gistId} from '../extension/gist-sync.js';
import {validateBackup,mergeBackups,serializeBackup,readBackupMetadata,BACKUP_FILE,SHARE_FILE} from '../shared/cloud-sync.js';
import {exportTransfer,serializeTransfer,serializeTransferFile} from '../shared/transfer.js';
const TEST_PASSWORD='fixture-backup-password';
const encrypt = file => encryptBackup(file,TEST_PASSWORD);
const decrypt = file => decryptBackup(JSON.parse(file),TEST_PASSWORD);
const setupEncryption = sync => sync('enableBackupEncryption',{password:TEST_PASSWORD});
const tool=(name,description=name)=>({name,description,inputSchema:{type:'object',properties:{}},request:{method:'GET',path:'/'},response:{format:'json'},enabled:true});
function fixture(){
 const data={workspaces:[{id:'a',name:'A'},{id:'b',name:'B'}],defaultWorkspaceId:'a',siteItems:[]};
 const api={storage:{local:{get:async()=>structuredClone(data),set:async v=>Object.assign(data,structuredClone(v)),remove:async k=>{for(const key of Array.isArray(k)?k:[k])delete data[key];}}},permissions:{contains:async()=>true}};
 const session={};
 api.storage.session={get:async()=>structuredClone(session),set:async v=>Object.assign(session,structuredClone(v)),remove:async k=>{delete session[k];}};
 const store=createSiteStore(()=>api);return {data,api,store};
}
async function seed(h){for(const workspaceId of ['a','b']){const s=h.store.forWorkspace(workspaceId);await s.upsert({id:'same',workspaceId,name:workspaceId,baseUrl:'https://same.test',enabled:true,allowWrite:false});await s.saveTool('same',1,undefined,tool('query'));await s.saveAuth('same',2,{kind:'token',source:{type:'fixed'},target:{type:'header',name:'Authorization',prefix:'Bearer '}},workspaceId+'-secret');}}
function fakeGitHub(){
 const gists=new Map(),calls=[];let counter=0;
 const revision=()=> (++counter).toString(16).padStart(40,'0');
 function save(id,files,description){const previous=gists.get(id),version=revision(),item={id,html_url:'https://gist.github.com/tester/'+id,description,owner:{login:'tester'},files,history:[{version,committed_at:new Date().toISOString()},...(previous?.history||[])]};const versions=previous?.versions||new Map();versions.set(version,structuredClone(item));item.versions=versions;gists.set(id,item);return item;}
 const fetcher=async(url,options={})=>{
  calls.push({url,options});const u=new URL(url),method=options.method||'GET';
  if(u.pathname==='/user')return Response.json({login:'tester'});
  if(u.pathname==='/gists'&&method==='GET'){const page=Number(u.searchParams.get('page')||1);return Response.json([...gists.values()].slice((page-1)*100,page*100));}
  if(u.pathname==='/gists'&&method==='POST'){const body=JSON.parse(options.body);assert.equal(body.public,false);return Response.json(save((counter+1).toString(16),body.files,body.description));}
  const [, ,id,version]=u.pathname.split('/'),current=gists.get(id);if(!current)return Response.json({}, {status:404});
  if(version==='commits')return Response.json(current.history);
  if(method==='PATCH'){const body=JSON.parse(options.body);return Response.json(save(id,Object.fromEntries(Object.entries({...current.files,...body.files}).filter(([,file])=>file!==null)),body.description));}
  if(version){const old=current.versions.get(version);return old?Response.json(old):Response.json({}, {status:404});}
  return Response.json(current);
 };
 return {gists,calls,fetcher,save};
}
test('backup contains all spaces and fixed credentials, excludes GitHub token/history/browser state',async()=>{
 const h=fixture();await seed(h);h.data.cloudSync={token:'github-secret'};h.data.networkCaptures={token:'capture-secret'};
 const backup=await h.store.cloudSnapshot();assert.equal(backup.credentials.length,2);assert.equal(backup.data.siteItems.length,2);assert.equal(backup.credentials[0].value,'a-secret');assert.doesNotMatch(JSON.stringify(backup),/github-secret|capture-secret|history|revision/);
 assert.throws(()=>validateBackup({...backup,credentials:[{...backup.credentials[0],baseUrl:'https://other.test'}]}));
 const changed=structuredClone(backup);changed.data.siteItems[0].auth=null;assert.throws(()=>validateBackup(changed));
});
test('three-way sync preserves deletions and unrelated edits; conflicts never reveal token values',async()=>{
 const h=fixture();await seed(h);const base=await h.store.cloudSnapshot(),local=structuredClone(base),remote=structuredClone(base);
 local.data.siteItems[0].tools.push(tool('local'));remote.data.siteItems[1].tools.push(tool('remote'));
 let result=mergeBackups(base,local,remote);assert.equal(result.conflicts.length,0);assert.equal(result.backup.data.siteItems[0].tools.length,2);assert.equal(result.backup.data.siteItems[1].tools.length,2);
 const deleted=structuredClone(base);deleted.data.siteItems=deleted.data.siteItems.filter(s=>s.workspaceId!=='b');deleted.credentials=deleted.credentials.filter(s=>s.workspaceId!=='b');result=mergeBackups(base,deleted,base);assert.equal(result.backup.data.siteItems.length,1);
 local.credentials[0].value='local-secret';remote.credentials[0].value='remote-secret';result=mergeBackups(base,local,remote);assert.equal(result.conflicts.length,1);assert.doesNotMatch(JSON.stringify(result.conflicts),/local-secret|remote-secret/);
 const resolved=mergeBackups(base,local,remote,{[result.conflicts[0].key]:'remote'});assert.equal(resolved.backup.credentials[0].value,'remote-secret');
});
test('applying snapshot isolates duplicate IDs, keeps same-address local enabled state, new sites pending, stale apply rejected',async()=>{
 const source=fixture();await seed(source);const snapshot=await source.store.cloudSnapshot(),dest=fixture();await dest.store.forWorkspace('a').upsert({id:'same',name:'old',workspaceId:'a',baseUrl:'https://same.test',enabled:true,allowWrite:false});
 const expected=await dest.store.cloudSnapshot();await dest.store.applyCloudSnapshot(snapshot,expected,{token:'local-github'},async()=>{});
 assert.equal(dest.data.siteCredentials.a.same.value,'a-secret');assert.equal(dest.data.siteCredentials.b.same.value,'b-secret');assert.equal(dest.data.siteItems[0].enabled,true);assert.equal(dest.data.siteItems[1].enabled,false);assert.equal(dest.data.siteItems[1].pendingAuthorization,true);
 await assert.rejects(dest.store.applyCloudSnapshot(snapshot,expected,{},async()=>{}),/本机配置已变化/);
});
test('Gist backup/create, remote-only sync, history restore and independent token-free share use real store',async()=>{
 const h=fixture();await seed(h);const gh=fakeGitHub(),sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher});
 h.data.cloudSync={token:'github-secret',account:'tester',authMethod:'oauth',shares:[]};await setupEncryption(sync);let plan=await sync('plan');assert.equal(plan.empty,true);let state=await sync('execute',{key:plan.key,mode:'local'});const backupId=state.gistId;
 assert.equal(state.backupUrl,'https://gist.github.com/tester/'+backupId);assert.equal(state.connected,true);assert.doesNotMatch(JSON.stringify(state),/github-secret|a-secret/);
 const saved=(await decrypt(gh.gists.get(backupId).files[BACKUP_FILE].content));saved.payload.siteItems[0].guide='remote guide';gh.save(backupId,{[BACKUP_FILE]:{content:JSON.stringify(await encrypt(saved))}},'remote');
 plan=await sync('plan');assert.equal(plan.first,false);await sync('execute',{key:plan.key,mode:'merge'});assert.equal(h.data.siteConfigs.a.same.guide,'remote guide');
 const history=await sync('history'),oldVersion=history.at(-1).version;await sync('versionDetails',{version:oldVersion});plan=await sync('restoreVersion',{version:oldVersion});await sync('execute',{key:plan.key,mode:'remote'});assert.equal(h.data.siteConfigs.a.same.guide,'');assert.equal((await decrypt(gh.gists.get(backupId).files[BACKUP_FILE].content)).payload.siteItems[0].guide,'remote guide');assert.equal(gh.gists.get(backupId).history.length,3);
 const before=gh.calls.filter(c=>c.options.method==='PATCH').length;await sync('versionDetails',{version:oldVersion});plan=await sync('restoreVersion',{version:oldVersion});await sync('execute',{key:plan.key,mode:'remote'});assert.equal(gh.calls.filter(c=>c.options.method==='PATCH').length,before);plan=await sync('plan');assert.equal(plan.conflicts.length,0);await sync('execute',{key:plan.key,mode:'merge'});assert.equal((await decrypt(gh.gists.get(backupId).files[BACKUP_FILE].content)).payload.siteItems[0].guide,'');
 const share=serializeTransfer(exportTransfer(await h.store.load()));state=await sync('publish',{name:'Team',data:share});assert.equal(state.shares.length,1);const sharedFile=JSON.parse(gh.gists.get(state.shares[0].id).files[SHARE_FILE].content);assert.equal(sharedFile.meta.kind,'share');assert.equal(sharedFile.meta.name,'Team');assert.equal(sharedFile.payload.credentials,undefined);assert.notEqual(state.shares[0].id,backupId);assert.doesNotMatch(gh.gists.get(state.shares[0].id).files[SHARE_FILE].content,/a-secret|b-secret|github-secret/);
 await sync('disconnect');assert.equal((await sync('status')).connected,false);assert.equal(h.data.siteCredentials.a.same.value,'a-secret');assert.ok(gh.gists.has(backupId));
});
test('cloud changed since preview rejects writes; local changed rejects execute; bad network cannot mutate local data',async()=>{
 const h=fixture();await seed(h);const gh=fakeGitHub(),sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher});h.data.cloudSync={token:'gh',account:'tester',authMethod:'oauth',shares:[]};await setupEncryption(sync);let plan=await sync('plan');const state=await sync('execute',{key:plan.key,mode:'local'});
 plan=await sync('plan');const old=gh.gists.get(state.gistId);gh.save(state.gistId,old.files,'other device');const writes=gh.calls.filter(c=>c.options.method==='PATCH').length;await assert.rejects(sync('execute',{key:plan.key,mode:'merge'}),/云端已被其他设备更新/);assert.equal(gh.calls.filter(c=>c.options.method==='PATCH').length,writes);
 plan=await sync('plan');await h.store.forWorkspace('a').saveGuide('same',3,'changed');await assert.rejects(sync('execute',{key:plan.key,mode:'merge'}),/本机配置已变化/);
 const before=await h.store.cloudSnapshot(),failed=createCloudSync(h.api,h.store,{fetcher:async()=>Response.json({}, {status:503})});await assert.rejects(failed('plan'),/HTTP 503/);assert.deepEqual(await h.store.cloudSnapshot(),before);
});
test('Gist URL validation and truncated raw content do not forward GitHub credentials',async()=>{
 assert.equal(gistId('https://gist.github.com/person/abcdef'),'abcdef');for(const bad of ['https://evil.test/abcdef','https://gist.github.com.evil.test/abcdef','../secret'])assert.throws(()=>gistId(bad));
 const calls=[],c=createGistClient('secret',async(url,o)=>{calls.push({url,o});return url.startsWith('https://api.github.com')?Response.json({id:'abc',history:[{version:'v'}],files:{[SHARE_FILE]:{truncated:true,raw_url:'https://gist.githubusercontent.com/user/raw/file'}}}):new Response(JSON.stringify(serializeTransferFile({workspaces:[],groups:[],sites:[]},{kind:'share',name:'Test'})));});
 assert.equal((await c.read('abc',SHARE_FILE)).content.meta.kind,'share');assert.equal(calls[1].o.headers.Authorization,undefined);
});
test('DELETE handles 204, stale share revisions cannot delete, API errors do not echo credential bodies',async()=>{
 let deleted=false;const client=createGistClient('secret',async(url,o)=>{
  if(o.method==='DELETE'){deleted=true;return new Response(null,{status:204});}
  return Response.json({id:'abc',history:[{version:'latest'}],files:{[SHARE_FILE]:{content:JSON.stringify(serializeTransferFile({workspaces:[],groups:[],sites:[]},{kind:'share',name:'Test'}))}}});
 });
 await assert.rejects(client.remove('abc',SHARE_FILE,'stale'),/云端分享已变化/);assert.equal(deleted,false);await client.remove('abc',SHARE_FILE,'latest');assert.equal(deleted,true);
 const bad=createGistClient('secret',async()=>new Response('token=secret',{status:401}));await assert.rejects(bad.user(),e=>/HTTP 401/.test(e.message)&&!e.message.includes('secret'));
});
test('delete-vs-modified tool produces a conflict and never silently revives a deleted site',async()=>{
 const h=fixture();await seed(h);const base=await h.store.cloudSnapshot(),local=structuredClone(base),remote=structuredClone(base);local.data.siteItems=local.data.siteItems.filter(s=>s.workspaceId!=='a');local.credentials=local.credentials.filter(c=>c.workspaceId!=='a');remote.data.siteItems[0].tools[0].description='Changed';
 const result=mergeBackups(base,local,remote);assert.equal(result.conflicts.length,1);assert.equal(result.conflicts[0].kind,'tool');assert.equal(result.conflicts[0].localDeleted,true);
 const deleted=mergeBackups(base,local,remote,{[result.conflicts[0].key]:'local'});assert.equal(deleted.backup.data.siteItems.some(s=>s.workspaceId==='a'),false);
 assert.throws(()=>mergeBackups(base,local,remote,{[result.conflicts[0].key]:'remote'}),/站点删除与子项修改/);
});
test('preview survives service worker restart, disconnect clears the pending snapshot',async()=>{
 const h=fixture(),session={};h.api.storage.session={set:async v=>Object.assign(session,structuredClone(v)),get:async()=>structuredClone(session),remove:async k=>{delete session[k];}};await seed(h);const gh=fakeGitHub();let sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher});h.data.cloudSync={token:'github',account:'tester',authMethod:'oauth',shares:[]};await setupEncryption(sync);const plan=await sync('plan');assert.ok(session.cloudSyncPlan);
 sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher});await sync('execute',{key:plan.key,mode:'local'});assert.equal(session.cloudSyncPlan,undefined);
 await sync('plan');await sync('disconnect');assert.equal(session.cloudSyncPlan,undefined);
});
test('automatic discovery reuses backup after disconnect, ignores shares, and never creates another backup',async()=>{
 const h=fixture();await seed(h);const gh=fakeGitHub();let sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher});h.data.cloudSync={token:'gh',account:'tester',authMethod:'oauth',shares:[]};await setupEncryption(sync);let plan=await sync('plan');const saved=await sync('execute',{key:plan.key,mode:'local'});await sync('disconnect');
 h.data.cloudSync={token:'new-gh',account:'tester',authMethod:'oauth',shares:[]};gh.save('abc',{[SHARE_FILE]:{content:JSON.stringify(serializeTransferFile({workspaces:[],groups:[],sites:[]},{kind:'share',name:'Test'}))}},'SiteBridge personal backup');sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher});const state=await sync('discoverBackup');assert.equal(state.gistId,saved.gistId);assert.equal(state.backupCandidates.length,0);assert.equal(gh.calls.filter(c=>c.options.method==='POST').length,1);plan=await sync('plan');assert.equal(plan.unlockRequired,true);
});
test('multiple backups require explicit choice and invalid candidate cannot be selected',async()=>{
 const h=fixture();await seed(h);const gh=fakeGitHub(),backup=await h.store.cloudSnapshot();for(const id of ['a1','b2'])gh.save(id,{[BACKUP_FILE]:{content:JSON.stringify(await encrypt(serializeBackup(backup)))}},'SiteBridge encrypted backup');h.data.cloudSync={token:'gh',account:'tester',authMethod:'oauth',shares:[]};const sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher});let state=await sync('discoverBackup');assert.equal(state.backupCandidates.length,2);assert.equal(state.gistId,'');assert.equal((await sync('plan')).chooseBackup,true);await assert.rejects(sync('selectBackup',{id:'dead'}),/请选择/);state=await sync('selectBackup',{id:'b2'});assert.equal(state.gistId,'b2');assert.equal((await sync('plan')).unlockRequired,true);assert.equal(gh.calls.filter(c=>c.options.method==='POST').length,0);
});
test('backup discovery paginates and network failure cannot be treated as an empty account',async()=>{
 const calls=[],f=async url=>{calls.push(url);return Response.json(new URL(url).searchParams.get('page')==='1'?Array.from({length:100},(_,i)=>({id:(i+1).toString(16),description:'unrelated',files:{}})):[{id:'abc',description:'SiteBridge encrypted backup',files:{[BACKUP_FILE]:{}}}]);};const found=await createGistClient('gh',f).findBackups();assert.equal(found[0].id,'abc');assert.equal(calls.length,2);
 const h=fixture();await seed(h);h.data.cloudSync={token:'gh',account:'tester',authMethod:'oauth'};const sync=createCloudSync(h.api,h.store,{fetcher:async()=>Response.json({}, {status:503})});await assert.rejects(sync('plan'),/HTTP 503/);assert.equal(h.data.cloudSync.gistId,undefined);
});

test('backup file uses meta and payload; metadata does not affect merge and device identity stays local',async()=>{
 const h=fixture();await seed(h);const snapshot=await h.store.cloudSnapshot(),meta={updatedAt:123,deviceId:'device-a',deviceName:'My Mac',appVersion:'0.23.4'},file=serializeBackup(snapshot,meta);
 assert.deepEqual(Object.keys(file),['meta','payload']);assert.equal(file.meta.encrypted,false);assert.equal(file.meta.schemaVersion,1);assert.equal(file.payload.workspaces.length,2);assert.deepEqual(validateBackup(file),snapshot);assert.deepEqual(readBackupMetadata(file),{format:'site-bridge',schemaVersion:1,kind:'backup',name:'SiteBridge personal backup',...meta,encrypted:false});
 assert.deepEqual(mergeBackups(snapshot,snapshot,{...file,meta:{...file.meta,updatedAt:456,deviceId:'device-b'}}).backup,snapshot);
 assert.throws(()=>validateBackup({...file,meta:{...file.meta,encrypted:true}}));assert.throws(()=>validateBackup({...file,meta:{...file.meta,schemaVersion:99}}));
 const gh=fakeGitHub(),sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher});h.data.cloudSync={token:'gh',account:'tester',authMethod:'oauth'};await setupEncryption(sync);let plan=await sync('plan');const state=await sync('execute',{key:plan.key,mode:'local'});const first=(await decrypt(gh.gists.get(state.gistId).files[BACKUP_FILE].content));await h.store.forWorkspace('a').saveGuide('same',3,'new guide');plan=await sync('plan');await sync('execute',{key:plan.key,mode:'merge'});const second=(await decrypt(gh.gists.get(state.gistId).files[BACKUP_FILE].content));assert.equal(first.meta.deviceId,second.meta.deviceId);assert.equal(second.meta.deviceId,h.data.cloudDevice.id);assert.equal(second.payload.cloudDevice,undefined);
});
test('history bypasses cache and includes latest head even if commits endpoint lags',async()=>{
 const requests=[];const client=createGistClient('token',async(url,options)=>{requests.push(options);return Response.json(url.includes('/commits?')?[{version:'older',committed_at:'2026-11-26T00:00:00Z'}]:{history:[{version:'latest',committed_at:'2026-11-27T00:00:00Z'}]});});
 const history=await client.history('abc');assert.deepEqual(history.map(x=>x.version),['latest','older']);assert.equal(history[0].current,true);assert.equal(history[1].current,false);assert.ok(requests.every(x=>x.cache==='no-store'));
});
test('each successful sync uploads a fresh snapshot even when configurations are unchanged',async()=>{
 const h=fixture();await seed(h);const gh=fakeGitHub(),sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher});h.data.cloudSync={token:'gh',account:'tester',authMethod:'oauth'};
 await setupEncryption(sync);let plan=await sync('plan');const state=await sync('execute',{key:plan.key,mode:'local'}),first=(await decrypt(gh.gists.get(state.gistId).files[BACKUP_FILE].content));
 plan=await sync('plan');assert.equal(plan.changed,false);await sync('execute',{key:plan.key,mode:'merge'});
 const current=gh.gists.get(state.gistId),second=await decrypt(current.files[BACKUP_FILE].content);assert.equal(current.history.length,2);assert.equal(gh.calls.filter(c=>c.options.method==='PATCH').length,1);assert.deepEqual(second.payload,first.payload);assert.ok(second.meta.updatedAt>=first.meta.updatedAt);
});
test('version details report workspace and tool counts without exposing credentials or writing cloud data',async()=>{
 const h=fixture();await seed(h);const gh=fakeGitHub(),backup=await h.store.cloudSnapshot(),file=serializeBackup(backup,{updatedAt:123,deviceId:'device',deviceName:'My Mac',appVersion:'0.23.4'});const gist=gh.save('abc',{[BACKUP_FILE]:{content:JSON.stringify(await encrypt(file))}},'SiteBridge encrypted backup');h.data.cloudSync={token:'gh',account:'tester',authMethod:'oauth',gistId:'abc',backupEncrypted:true};await h.api.storage.session.set({cloudBackupUnlock:{id:'abc',password:TEST_PASSWORD}});const sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher});const details=await sync('versionDetails',{version:gist.history[0].version});assert.deepEqual(details.counts,{workspaces:2,groups:0,sites:2,tools:2});assert.equal(details.workspaces[0].tools,1);assert.equal(details.meta.deviceName,'My Mac');assert.doesNotMatch(JSON.stringify(details),/a-secret|b-secret|deviceId|credentials/);assert.equal(gh.calls.filter(c=>c.options.method).length,0);
});

test('restoring the inspected version makes no network calls, including with an expired access token',async()=>{
 const h=fixture();await seed(h);const gh=fakeGitHub(),backup=await h.store.cloudSnapshot(),saved=gh.save('abc',{[BACKUP_FILE]:{content:JSON.stringify(await encrypt(serializeBackup(backup)))}},'SiteBridge encrypted backup');h.data.cloudSync={token:'gh',account:'tester',authMethod:'oauth',gistId:'abc',backupEncrypted:true};await h.api.storage.session.set({cloudBackupUnlock:{id:'abc',password:TEST_PASSWORD}});const sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher}),version=saved.history[0].version;
 await sync('versionDetails',{version});const calls=gh.calls.length;h.data.cloudSync.tokenExpiresAt=Date.now()-1;const plan=await sync('restoreVersion',{version});await sync('execute',{key:plan.key,mode:'remote'});assert.equal(gh.calls.length,calls);
 await assert.rejects(sync('restoreVersion',{version:'f'.repeat(40)}),/预览已过期/);assert.equal(gh.calls.length,calls);
});
test('saved restore strategy preserves local additions in merge mode and removes them in complete mode without network',async()=>{
 const h=fixture();await seed(h);const gh=fakeGitHub(),historical=await h.store.cloudSnapshot(),gist=gh.save('abc',{[BACKUP_FILE]:{content:JSON.stringify(await encrypt(serializeBackup(historical)))}},'SiteBridge encrypted backup');h.data.cloudSync={token:'gh',account:'tester',authMethod:'oauth',gistId:'abc',backupEncrypted:true};await h.api.storage.session.set({cloudBackupUnlock:{id:'abc',password:TEST_PASSWORD}});const sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher}),version=gist.history[0].version;
 const a=h.store.forWorkspace('a');await a.upsert({id:'new-site',name:'Local new',baseUrl:'https://new.test',enabled:true,allowWrite:false,workspaceId:'a'});await a.saveTool('same',3,undefined,tool('local_only'));await a.saveGuide('same',4,'local edit');
 assert.equal((await sync('status')).restoreStrategy,'merge');await sync('versionDetails',{version});const calls=gh.calls.length;let plan=await sync('restoreVersion',{version,strategy:'merge'});await sync('execute',{key:plan.key,mode:'remote'});let local=await h.store.load();assert.ok(local.sites.find(s=>s.id==='new-site'));assert.equal(local.configsByWorkspace.a.same.guide,'');assert.ok(local.configsByWorkspace.a.same.tools.find(t=>t.name==='local_only'));assert.equal(gh.calls.length,calls);
 await assert.rejects(sync('restoreVersion',{version,strategy:'invalid'}),/无效/);plan=await sync('restoreVersion',{version,strategy:'replace'});assert.equal((await sync('status')).restoreStrategy,'merge');await sync('execute',{key:plan.key,mode:'remote'});local=await h.store.load();assert.equal(local.sites.some(s=>s.id==='new-site'),false);assert.equal(local.configsByWorkspace.a.same.tools.some(t=>t.name==='local_only'),false);assert.equal(gh.calls.length,calls);
 await sync('saveRestoreStrategy',{strategy:'replace'});await sync('restoreVersion',{version,strategy:'merge'});assert.equal((await sync('status')).restoreStrategy,'replace');await sync('disconnect');assert.equal((await sync('status')).restoreStrategy,'replace');await assert.rejects(sync('saveRestoreStrategy',{strategy:'invalid'}),/无效/);
});
test('restore merge keeps workspace-scoped identities and local-only credentials; historical tools and credentials win',async()=>{
 const {restoreBackup}=await import('../shared/cloud-sync.js');const h=fixture();await seed(h);const history=await h.store.cloudSnapshot(),local=structuredClone(history);local.credentials[0].value='new local secret';local.data.siteItems[0].tools[0].description='local changed';local.data.siteItems[1].tools.push(tool('local_new'));
 local.data.workspaces.push({id:'new',name:'Local workspace'});local.data.siteItems.push({...structuredClone(local.data.siteItems[0]),workspaceId:'new'});local.credentials.push({...structuredClone(local.credentials[0]),workspaceId:'new'});
 const result=restoreBackup(local,history,'merge');assert.equal(result.data.workspaces.length,3);assert.equal(result.credentials.find(c=>c.workspaceId==='a').value,'a-secret');assert.equal(result.credentials.find(c=>c.workspaceId==='new').value,'new local secret');assert.equal(result.data.siteItems.find(s=>s.workspaceId==='a').tools[0].description,'query');assert.ok(result.data.siteItems.find(s=>s.workspaceId==='b').tools.find(t=>t.name==='local_new'));
 assert.deepEqual(restoreBackup(local,history,'replace'),history);
});

test('sync strategy preference saves locally without running sync',async()=>{
 const h=fixture();const gh=fakeGitHub(),sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher});
 assert.equal((await sync('status')).syncStrategy,'merge');
 await sync('saveSyncStrategy',{strategy:'local'});assert.equal((await sync('status')).syncStrategy,'local');assert.equal(gh.calls.length,0);
 await assert.rejects(sync('saveSyncStrategy',{strategy:'invalid'}),/无效/);
});
test('Gist readers only accept current filenames and envelopes, without fallback or migration writes',async()=>{
 const h=fixture();await seed(h);const gh=fakeGitHub(),backup=await h.store.cloudSnapshot();gh.save('abc',{'sitebridge.backup.json':{content:JSON.stringify(serializeBackup(backup))}},'SiteBridge personal backup');gh.save('def',{'sitebridge.sitebridge':{content:'{}'}},'SiteBridge · Old');
 const client=createGistClient('gh',gh.fetcher);assert.deepEqual(await client.findBackups(),[]);await assert.rejects(client.read('abc',BACKUP_FILE),/没有/);await assert.rejects(client.read('def',SHARE_FILE),/没有/);await assert.rejects(client.write('abc',BACKUP_FILE,await encrypt(serializeBackup(backup)),'v','Backup'),/没有/);
 gh.save('aaa',{[BACKUP_FILE]:{content:JSON.stringify(backup)}},'SiteBridge personal backup');gh.save('ddd',{[SHARE_FILE]:{content:JSON.stringify(serializeTransfer(exportTransfer(await h.store.load())))}},'SiteBridge · Flat');await assert.rejects(client.read('aaa',BACKUP_FILE));await assert.rejects(client.read('ddd',SHARE_FILE));assert.equal(gh.calls.some(c=>c.options.method==='PATCH'),false);
});
test('published JSON share is consumed by subscriptions and updates on the same Gist link',async()=>{
 const h=fixture();await seed(h);const gh=fakeGitHub(),sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher});h.data.cloudSync={token:'gh',account:'tester',authMethod:'oauth'};const shared=await sync('publish',{name:'Team JSON',data:serializeTransfer(exportTransfer(await h.store.load()))}),id=shared.shares[0].id;
 const preview=await sync('subscriptionRead',{gist:'https://gist.github.com/tester/'+id}),plan=await sync('subscriptionPlan',{previewKey:preview.key,name:'Subscribed team',scope:{spaces:['a'],groups:[],sites:[],tools:[]}});await sync('subscriptionApply',{key:plan.key});const sub=(await sync('status')).subscriptions[0],wid=sub.spaces.a.workspaceId;assert.notEqual(wid,'a');assert.equal(h.data.siteConfigs[wid].same.tools.length,1);assert.equal(h.data.siteCredentials[wid].same,undefined);
 await h.store.forWorkspace('a').saveGuide('same',3,'New source guide');await sync('publish',{id,name:'Renamed JSON',data:serializeTransfer(exportTransfer({...await h.store.load(),workspaces:(await h.store.load()).workspaces.filter(w=>w.id!==wid),sites:(await h.store.load()).sites.filter(s=>s.workspaceId!==wid),groups:[],siteItems:(await h.store.load()).siteItems.filter(i=>i.workspaceId!==wid)}))});const update=await sync('subscriptionPlan',{id:sub.id});await sync('subscriptionApply',{key:update.key});assert.equal(h.data.siteConfigs[wid].same.guide,'New source guide');assert.equal((await sync('status')).shares[0].id,id);assert.equal(JSON.parse(gh.gists.get(id).files[SHARE_FILE].content).meta.name,'Renamed JSON');
});
test('saved local and remote strategies control full sync, and the plan freezes the selected strategy',async()=>{
 const h=fixture();await seed(h);const gh=fakeGitHub(),base=await h.store.cloudSnapshot(),remote=structuredClone(base);remote.data.siteItems[0].guide='Remote guide';gh.save('abc',{[BACKUP_FILE]:{content:JSON.stringify(await encrypt(serializeBackup(remote)))}},'SiteBridge encrypted backup');h.data.cloudSync={token:'gh',account:'tester',authMethod:'oauth',gistId:'abc',backupEncrypted:true,base,baseGistId:'abc'};await h.api.storage.session.set({cloudBackupUnlock:{id:'abc',password:TEST_PASSWORD}});const sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher});
 await h.store.forWorkspace('a').saveGuide('same',3,'Local guide');await h.store.forWorkspace('a').upsert({id:'local-only',workspaceId:'a',name:'Local extra',baseUrl:'https://extra.test',enabled:true,allowWrite:false});await sync('saveSyncStrategy',{strategy:'local'});
 let plan=await sync('plan');assert.equal(plan.strategy,'local');await sync('saveSyncStrategy',{strategy:'remote'});await sync('execute',{key:plan.key});let saved=(await decrypt(gh.gists.get('abc').files[BACKUP_FILE].content));assert.equal(saved.payload.siteItems[0].guide,'Local guide');assert(saved.payload.siteItems.some(i=>i.id==='local-only'));assert.equal((await sync('status')).syncStrategy,'remote');
 gh.save('abc',{[BACKUP_FILE]:{content:JSON.stringify(await encrypt(serializeBackup(remote)))}},'SiteBridge encrypted backup');plan=await sync('plan');assert.equal(plan.strategy,'remote');await sync('execute',{key:plan.key});const local=await h.store.load();assert.equal(local.configsByWorkspace.a.same.guide,'Remote guide');assert.equal(local.sites.some(s=>s.id==='local-only'),false);
});
test('saved merge strategy requires conflict resolution and explicit override does not change the default',async()=>{
 const h=fixture();await seed(h);const gh=fakeGitHub(),base=await h.store.cloudSnapshot(),remote=structuredClone(base);remote.data.siteItems[0].guide='Remote edit';gh.save('abc',{[BACKUP_FILE]:{content:JSON.stringify(await encrypt(serializeBackup(remote)))}},'SiteBridge encrypted backup');h.data.cloudSync={token:'gh',account:'tester',authMethod:'oauth',gistId:'abc',backupEncrypted:true,base,baseGistId:'abc'};await h.store.forWorkspace('a').saveGuide('same',3,'Local edit');await h.api.storage.session.set({cloudBackupUnlock:{id:'abc',password:TEST_PASSWORD}});const sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher}),plan=await sync('plan');assert.equal(plan.strategy,'merge');assert.equal(plan.conflicts.length,1);await assert.rejects(sync('execute',{key:plan.key}),/全部冲突/);assert.equal(gh.calls.some(c=>c.options.method==='PATCH'),false);await sync('execute',{key:plan.key,mode:'local'});assert.equal((await sync('status')).syncStrategy,'merge');assert.equal((await decrypt(gh.gists.get('abc').files[BACKUP_FILE].content)).payload.siteItems[0].guide,'Local edit');
});
test('first sync requires encryption and rejects invalid execution modes',async()=>{
 const h=fixture(),gh=fakeGitHub();
 h.data.cloudSync={token:'gh',account:'tester',authMethod:'oauth'};
 const sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher});
 assert.equal((await sync('plan')).encryptionPasswordRequired,true);
 await setupEncryption(sync);
 const plan=await sync('plan');
 await assert.rejects(sync('execute',{key:plan.key,mode:'bad'}),/无效的同步策略/);
 assert.equal(gh.gists.size,0);
 await sync('execute',{key:plan.key});
 assert.equal(gh.gists.size,1);
});


test('missing or renamed share requires explicit local removal; other failures preserve record',async()=>{
 for(const scenario of ['404','renamed','403','network']){
  const h=fixture(),calls=[];h.data.cloudSync={token:'gh',account:'tester',authMethod:'oauth',gistId:'def',shares:[{id:'abc',name:'Old',version:'v1'}]};
  const fetcher=async(url,options={})=>{calls.push({url,options});if(scenario==='network')throw new Error('offline');if(scenario==='renamed')return Response.json({id:'abc',history:[{version:'v1'}],files:{'sitebridge.sitebridge':{content:'old'}}});return Response.json({}, {status:Number(scenario)});};
  const sync=createCloudSync(h.api,h.store,{fetcher});
  if(['404','renamed'].includes(scenario)){const result=await sync('deleteShare',{id:'abc'});assert.equal(result.localRemovalRequired,true);assert.equal(result.reason,scenario==='404'?'not_found':'file_missing');}
  else await assert.rejects(sync('deleteShare',{id:'abc'}),scenario==='403'?/HTTP 403/:/offline/);
  assert.equal(h.data.cloudSync.shares.length,1);assert(!calls.some(c=>c.options.method==='DELETE'));
  const before=calls.length;h.data.cloudSync.tokenExpiresAt=1;delete h.data.cloudSync.token;
  await sync('forgetShare',{id:'abc'});assert.equal(h.data.cloudSync.shares.length,0);assert.equal(calls.length,before);
 }
});

test('encrypted backup migrates to a new Gist, survives session restart and restores through history', async () => {
 const gh=fakeGitHub(), source=fixture(), dest=fixture(), password='test-passphrase-1234';
 const connect=h=>{
  const session={};
  h.api.storage.session={
   get:async key=>({[key]:structuredClone(session[key])}),
   set:async values=>Object.assign(session,structuredClone(values)),
   remove:async key=>{delete session[key];},
  };
  h.data.cloudSync={token:'fixture-token',authMethod:'oauth',account:'tester'};
  return createCloudSync(h.api,h.store,{fetcher:gh.fetcher});
 };
 await seed(source);
 await source.store.setWorkspaceLock('a',true);
 const sync=connect(source);
 let plan;
 const oldFile=JSON.stringify(serializeBackup(await source.store.cloudSnapshot()));
 const old=gh.save('abc',{[BACKUP_FILE]:{content:oldFile}},'SiteBridge personal backup');
 await assert.rejects(sync('bindBackup',{link:old.id}),/请选择/);
 await assert.rejects(createGistClient('gh',gh.fetcher).read(old.id,BACKUP_FILE),/仅支持加密/);
 const pending=await sync('enableBackupEncryption',{password});
 assert.equal(pending.gistId,'');
 assert.equal(pending.backupEncryptionPending,true);
 assert.equal(gh.gists.size,1);
 await source.api.storage.session.remove('cloudBackupUnlock');
 assert.equal((await sync('plan')).encryptionPasswordRequired,true);
 await sync('enableBackupEncryption',{password});
 plan=await sync('plan');
 assert.equal(gh.gists.size,1);
 const encrypted=await sync('execute',{key:plan.key,mode:'local'});
 assert.equal(encrypted.backupEncryptionPending,false);
 assert.notEqual(encrypted.gistId,old.id);
 assert.equal(gh.gists.get(old.id).files[BACKUP_FILE].content,oldFile);
 const cloudFile=()=>JSON.parse(gh.gists.get(encrypted.gistId).files[BACKUP_FILE].content);
 const first=cloudFile();
 assert.equal(first.meta.encrypted,true);
 assert.doesNotMatch(JSON.stringify(first),/a-secret|same\.test|workspaces|test-passphrase/);
 assert.doesNotMatch(JSON.stringify(source.data),/test-passphrase/);
 plan=await sync('plan');
 await sync('execute',{key:plan.key,mode:'local'});
 assert.notEqual(cloudFile().meta.iv,first.meta.iv);
 await source.api.storage.session.remove('cloudBackupUnlock');
 assert.equal((await sync('plan')).unlockRequired,true);
 const restore=connect(dest);
 await restore('bindBackup',{link:'https://gist.github.com/'+encrypted.gistId});
 assert.equal((await restore('status')).backupUrl,'https://gist.github.com/tester/'+encrypted.gistId);
 assert.equal((await restore('status')).backupUnlocked,false);
 await assert.rejects(restore('unlockBackup',{password:'wrong'}),/密码错误/);
 await restore('unlockBackup',{password});
 const [head]=await restore('history');
 const details=await restore('versionDetails',{version:head.version});
 assert.equal(details.counts.sites,2);
 plan=await restore('restoreVersion',{version:head.version,strategy:'replace'});
 const calls=gh.calls.length;
 await restore('execute',{key:plan.key,mode:'remote'});
 assert.equal(gh.calls.length,calls);
 assert.equal(dest.data.siteCredentials.a.same.value,'a-secret');
 assert.deepEqual(dest.data.lockedWorkspaceIds,['a']);
});

test('encrypted shares unlock before import or subscription, and updates retain encryption', async () => {
 const h=fixture(), recipient=fixture(), gh=fakeGitHub();
 await seed(h);
 await h.store.setWorkspaceLock('a',true);
 const publisher=createCloudSync(h.api,h.store,{fetcher:gh.fetcher});
 const subscriber=createCloudSync(recipient.api,recipient.store,{fetcher:gh.fetcher});
 h.data.cloudSync={token:'fixture-token',account:'tester',authMethod:'oauth'};
 recipient.data.cloudSync={token:'fixture-token',account:'tester',authMethod:'oauth'};
 const data=serializeTransfer(exportTransfer(await h.store.load()));
 const password='example-share-password';
 const {shares:[share]}=await publisher('publish',{name:'Team',data,password,description:'private-description',notes:'private-notes'});
 assert.deepEqual(await publisher('copyShare',{id:share.id}),{url:share.url,password});
 await h.api.storage.session.remove('shareUnlocks');
 assert.deepEqual(await publisher('copyShare',{id:share.id}),{url:share.url,password});
 assert.doesNotMatch(JSON.stringify(await publisher('status')),/example-share-password/);
 const snapshot=await h.store.cloudSnapshot();
 const restored=validateBackup(await decryptConfig(await encryptConfig(serializeBackup(snapshot),TEST_PASSWORD,'backup'),TEST_PASSWORD,'backup'));
 await recipient.store.applyCloudSnapshot(restored,await recipient.store.cloudSnapshot(),recipient.data.cloudSync,async()=>{});
 assert.deepEqual(await subscriber('copyShare',{id:share.id}),{url:share.url,password});
 await subscriber('forgetShare',{id:share.id});
 assert.equal((await recipient.store.cloudSnapshot()).shares.length,0);
 const stored=JSON.parse(gh.gists.get(share.id).files[SHARE_FILE].content);
 assert.equal(stored.meta.encrypted,true);
 const decoded=await decryptConfig(stored,password,'share');
 assert.equal(decoded.payload.shareInfo.description,'private-description');
 assert.equal(decoded.payload.shareInfo.history[0].notes,'private-notes');
 assert.doesNotMatch(JSON.stringify(stored),/private-description|private-notes/);
 assert.equal(decoded.payload.credentials,undefined);
 assert.equal(decoded.payload.lockedWorkspaceIds,undefined);
 assert.doesNotMatch(JSON.stringify(stored),/same\.test|example-share-password/);
 assert.deepEqual(await subscriber('readShare',{gist:share.id}),{passwordRequired:true});
 await assert.rejects(subscriber('readShare',{gist:share.id,password:'wrong-password'}),/密码错误/);
 assert.deepEqual(await subscriber('readShare',{gist:share.id,password}),data);
 const preview=await subscriber('subscriptionRead',{gist:share.id});
 const plan=await subscriber('subscriptionPlan',{previewKey:preview.key,name:'Team',scope:{spaces:['a'],groups:[],sites:[],tools:[]}});
 await subscriber('subscriptionApply',{key:plan.key});
 const [subscription]=(await subscriber('status')).subscriptions;
 await assert.rejects(publisher('publish',{id:share.id,name:'Updated',data}),/请输入分享密码/);
 await publisher('publish',{id:share.id,name:'Updated',data,password});
 assert.equal(JSON.parse(gh.gists.get(share.id).files[SHARE_FILE].content).meta.encrypted,true);
 const updated=await subscriber('subscriptionPlan',{id:subscription.id});
 assert.ok(updated.key);
 assert.equal(updated.description,'private-description');
 assert.deepEqual(updated.notes,[]);
 await recipient.api.storage.session.remove('shareUnlocks');
 assert.deepEqual(await subscriber('subscriptionPlan',{id:subscription.id}),{passwordRequired:true});
});

test('encrypted export round trips and cannot be opened as a share',async()=>{
 const h=fixture();await seed(h);
 const data=serializeTransferFile(exportTransfer(await h.store.load()),{kind:'export'});
 const file=await encryptConfig(data,'export-password','export');
 assert.equal(file.meta.encrypted,true);
 assert.deepEqual(await decryptConfig(file,'export-password','export'),data);
 await assert.rejects(decryptConfig(file,'export-password','share'),/用途不匹配/);
 const tampered={...file,meta:{...file.meta,kind:'share'}};
 await assert.rejects(decryptConfig(tampered,'export-password','share'),/密码错误或文件已损坏/);
});

test("订阅跨版本预览，仅确认后保存说明，历史最多十条并随备份恢复", async () => {
  const h=fixture(), recipient=fixture(), gh=fakeGitHub();
  await seed(h);
  h.data.cloudSync={token:"fixture",account:"tester",authMethod:"oauth"};
  const publish=createCloudSync(h.api,h.store,{fetcher:gh.fetcher});
  const read=createCloudSync(recipient.api,recipient.store,{fetcher:gh.fetcher});
  const data=serializeTransfer(exportTransfer(await h.store.load()));
  const params={name:"Team",data};
  const {shares:[{id}]}=await publish("publish",{...params,description:"Team docs",notes:"First"});
  const preview=await read("subscriptionRead",{gist:id});
  assert.equal(preview.description,"Team docs");
  const scope={spaces:["a"],groups:[],sites:[],tools:[]};
  const first=await read("subscriptionPlan",{name:"local",scope,previewKey:preview.key});
  await read("subscriptionApply",{key:first.key});
  const [record]=(await read("status")).subscriptions;
  for(let n=1;n<=2;n++) await publish("publish",{...params,id,notes:"Update "+n});
  const check=()=>read("subscriptionPlan",{id:record.id});
  const next=await check();
  assert.deepEqual(next.notes.map(n=>n.notes),["Update 2","Update 1"]);
  assert.equal((await read("status")).subscriptions[0].shareInfo.history.length,1);
  await read("subscriptionApply",{key:next.key});
  assert.deepEqual((await check()).notes,[]);
  for(let n=3;n<=12;n++) await publish("publish",{...params,id,notes:"Update "+n});
  await publish("publish",{...params,id,description:"New docs",notes:"  "});
  const latest=await check();
  assert.equal(latest.notes.length,10);
  assert.equal(latest.notes.at(-1).notes,"Update 3");
  await read("subscriptionApply",{key:latest.key});
  const restored=validateBackup(serializeBackup(await recipient.store.cloudSnapshot()));
  assert.equal(restored.subscriptions[record.id].shareInfo.description,"New docs");
  assert.deepEqual(restored.subscriptions[record.id].shareInfo.history,latest.notes);
  await assert.rejects(publish("publish",{...params,id,notes:"x".repeat(1001)}));
  await assert.rejects(publish("publish",{...params,id,description:"x".repeat(501)}));
});

test("手动检查已删除的分享，重试成功后恢复订阅状态", async () => {
  const h=fixture(), gh=fakeGitHub();
  await seed(h);
  const sync=createCloudSync(h.api,h.store,{fetcher:gh.fetcher});
  const files={[SHARE_FILE]:{content:JSON.stringify(serializeTransferFile(exportTransfer(await h.store.load()),{kind:"share"}))}};
  gh.save("abc",files,"Team");
  const preview=await sync("subscriptionRead",{gist:"abc"});
  const plan=await sync("subscriptionPlan",{previewKey:preview.key,name:"Team",scope:{spaces:["a"],groups:[],sites:[],tools:[]}});
  await sync("subscriptionApply",{key:plan.key});
  const [record]=(await sync("status")).subscriptions;
  gh.gists.delete("abc");
  const check=()=>sync("subscriptionPlan",{id:record.id});
  for(const count of [1,2]) {
    await assert.rejects(check(),/404/);
    assert.equal(h.data.subscriptionStatus.missing[record.id].count,count);
  }
  assert.deepEqual((await sync("status")).subscriptions,[record]);
  gh.save("abc",files,"Team");
  assert.ok((await check()).key);
  assert.deepEqual(h.data.subscriptionStatus.missing,{});
});
