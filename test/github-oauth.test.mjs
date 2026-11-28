import test from 'node:test';
import assert from 'node:assert/strict';
import {createGitHubOAuth} from '../extension/github-oauth.js';
import {createCloudSync} from '../extension/gist-sync.js';
import {createSiteStore} from '../extension/site-store.js';
const CLIENT='Ov23testApplicationID';
function fixture(){
 const local={},session={},tabs=[];
 const storage=data=>({get:async key=>key===null?structuredClone(data):{[key]:structuredClone(data[key])},set:async value=>Object.assign(data,structuredClone(value)),remove:async key=>{delete data[key];}});
 return {local,session,tabs,api:{storage:{local:storage(local),session:storage(session)},tabs:{create:async tab=>{tabs.push(tab);}}}};
}
const codes={device_code:'device-secret',user_code:'ABCD-EFGH',verification_uri:'https://github.com/login/device',expires_in:900,interval:5};
test('device authorization only requests gist, stores sensitive code in session, and exposes user code only',async()=>{
 const h=fixture(),calls=[];const oauth=createGitHubOAuth(h.api,{clientId:CLIENT,now:()=>1000,fetcher:async(url,options)=>{calls.push({url,options});return Response.json(codes);}});
 const pending=await oauth.start();assert.equal(pending.userCode,'ABCD-EFGH');assert.doesNotMatch(JSON.stringify(pending),/device-secret/);assert.equal(h.session.githubDeviceAuthorization.deviceCode,'device-secret');assert.equal(h.tabs[0].url,'https://github.com/login/device');assert.deepEqual([...new URLSearchParams(calls[0].options.body)],[['client_id',CLIENT],['scope','gist']]);assert.equal(calls[0].options.headers.Authorization,undefined);assert.equal(JSON.stringify(h.local),'{}');
});
test('poll respects interval, slow_down adds delay, Worker restart resumes, expiration clears session',async()=>{
 const h=fixture();let time=0,count=0;const fetcher=async url=>{count++;return Response.json(url.endsWith('/code')?codes:{error:'slow_down'});};
 let oauth=createGitHubOAuth(h.api,{clientId:CLIENT,now:()=>time,fetcher});const started=await oauth.start();await oauth.poll(started.attemptId);assert.equal(count,1);
 time=5000;let result=await oauth.poll(started.attemptId);assert.equal(result.pending.nextPollAt,15000);assert.equal(count,2);time=14000;
 oauth=createGitHubOAuth(h.api,{clientId:CLIENT,now:()=>time,fetcher});await oauth.poll(started.attemptId);assert.equal(count,2);time=900001;await assert.rejects(oauth.poll(started.attemptId),/已过期/);assert.equal(h.session.githubDeviceAuthorization,undefined);
});
test('cancel while device-code request is pending cannot resurrect authorization',async()=>{
 const h=fixture();let complete;const oauth=createGitHubOAuth(h.api,{clientId:CLIENT,fetcher:()=>new Promise(resolve=>{complete=resolve;})});
 const starting=oauth.start();while(!complete)await new Promise(setImmediate);await oauth.cancel();complete(Response.json(codes));await assert.rejects(starting,/已取消/);assert.equal(h.session.githubDeviceAuthorization,undefined);assert.equal(h.tabs.length,0);
});
test('denial, missing gist scope, disabled app and unsafe verification URL fail without leaking tokens',async()=>{
 for(const result of [{error:'access_denied'},{access_token:'oauth-secret',scope:'repo'}]){
  const h=fixture();let time=0;const oauth=createGitHubOAuth(h.api,{clientId:CLIENT,now:()=>time,fetcher:async url=>Response.json(url.endsWith('/code')?codes:result)});const pending=await oauth.start();time=5000;await assert.rejects(oauth.poll(pending.attemptId),e=>!e.message.includes('oauth-secret'));assert.equal(h.session.githubDeviceAuthorization,undefined);
 }
 for(const result of [{error:'device_flow_disabled'},{...codes,verification_uri:'https://evil.test/login/device'}]){
  const h=fixture(),oauth=createGitHubOAuth(h.api,{clientId:CLIENT,fetcher:async()=>Response.json(result)});await assert.rejects(oauth.start());assert.equal(h.tabs.length,0);assert.equal(h.session.githubDeviceAuthorization,undefined);
 }
});
test('OAuth result connects through cloud service, expires and refreshes without Client Secret; credentials stay local',async()=>{
 const h=fixture();Object.assign(h.local,{workspaces:[{id:'default',name:'Default'}],defaultWorkspaceId:'default',siteItems:[]});const calls=[];
 const fetcher=async(url,options={})=>{
  calls.push({url,options});if(url.endsWith('/device/code'))return Response.json(codes);
  if(url.endsWith('/access_token')){const form=new URLSearchParams(options.body);assert.equal(form.has('client_secret'),false);return Response.json(form.get('grant_type')==='refresh_token'?{access_token:'new-oauth-secret',refresh_token:'new-refresh-secret',expires_in:28800,refresh_token_expires_in:100000,scope:'gist'}:{access_token:'oauth-secret',refresh_token:'refresh-secret',expires_in:28800,refresh_token_expires_in:100000,scope:'gist'});}
  if(url==='https://api.github.com/user')return Response.json({login:'same-user',id:123});if(url.startsWith('https://api.github.com/gists?'))return Response.json([]);throw new Error('Unexpected URL');
 };
 const sync=createCloudSync(h.api,createSiteStore(()=>h.api,[]),{fetcher});const pending=await sync('oauth_start',{});h.session.githubDeviceAuthorization.nextPollAt=0;assert.deepEqual(await sync('oauth_poll',{attemptId:pending.attemptId}),{connected:true});
 assert.equal(h.local.cloudSync.token,'oauth-secret');assert.equal(h.local.cloudSync.refreshToken,'refresh-secret');assert.equal(h.local.cloudSync.authMethod,'oauth');assert.equal(h.session.githubDeviceAuthorization,undefined);
 const status=await sync('status');assert.doesNotMatch(JSON.stringify(status),/oauth-secret|refresh-secret|device-secret/);h.local.cloudSync.tokenExpiresAt=Date.now()-1;await sync('plan');assert.equal(h.local.cloudSync.token,'new-oauth-secret');assert.equal(h.local.cloudSync.refreshToken,'new-refresh-secret');
 const backup=await createSiteStore(()=>h.api,[]).cloudSnapshot();assert.doesNotMatch(JSON.stringify(backup),/oauth-secret|refresh-secret/);assert.ok(calls.some(c=>new URLSearchParams(c.options.body).get('grant_type')==='refresh_token'));
});
test('cancellation during account verification keeps old connection intact',async()=>{
 const h=fixture();h.local.cloudSync={token:'old-token',account:'old-user'};let completeUser;
 const sync=createCloudSync(h.api,{}, {fetcher:async(url)=>{if(url.endsWith('/device/code'))return Response.json(codes);if(url.endsWith('/access_token'))return Response.json({access_token:'new-token',scope:'gist'});if(url.endsWith('/user'))return new Promise(resolve=>{completeUser=resolve;});throw new Error('Unexpected URL');}});
 const pending=await sync('oauth_start',{});h.session.githubDeviceAuthorization.nextPollAt=0;const polling=sync('oauth_poll',{attemptId:pending.attemptId});while(!completeUser)await new Promise(setImmediate);await sync('oauth_cancel');completeUser(Response.json({login:'new-user'}));await assert.rejects(polling,/已取消/);assert.equal(h.local.cloudSync.token,'old-token');
});
test('expired refresh token requires reauthorization and never sends it to the Gist API',async()=>{
 const h=fixture();h.local.cloudSync={token:'expired-token',account:'user',authMethod:'oauth',oauthClientId:CLIENT,tokenExpiresAt:Date.now()-1,refreshToken:'expired-refresh',refreshExpiresAt:Date.now()-1};let called=false;const sync=createCloudSync(h.api,{}, {fetcher:async()=>{called=true;throw new Error('Unexpected network');}});assert.equal((await sync('status')).needsReauth,true);await assert.rejects(sync('plan'),/重新连接/);assert.equal(called,false);
});
test('manual token connection is unavailable and cannot replace an existing OAuth connection',async()=>{
 const h=fixture();h.local.cloudSync={token:'oauth-token',authMethod:'oauth',account:'user',gistId:'abc',shares:[]};let calls=0;const sync=createCloudSync(h.api,{}, {fetcher:async()=>{calls++;throw new Error('Unexpected network');}});
 await assert.rejects(sync('connect',{token:'manual-token'}),/未知云同步操作/);assert.equal(h.local.cloudSync.token,'oauth-token');assert.equal((await sync('status')).connected,true);assert.equal(calls,0);
 h.local.cloudSync.authMethod='manual';assert.equal((await sync('status')).connected,false);await assert.rejects(sync('plan'),/请先连接 GitHub/);assert.equal(calls,0);
});
