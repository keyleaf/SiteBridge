import {readConfigFile} from '../shared/config-file.js';
import {createSubscriptions} from './subscriptions.js';
import {createGitHubOAuth} from './github-oauth.js';
import { assertCloudPreservesLocks, BACKUP_FILE, SHARE_FILE, validateBackup, mergeBackups, equal, serializeBackup, readBackupMetadata, restoreBackup } from '../shared/cloud-sync.js';
import { parseTransfer, parseTransferFile, serializeTransfer, serializeTransferFile } from '../shared/transfer.js';
const BACKUP_DESCRIPTION='SiteBridge personal backup';
const API='https://api.github.com',MAX=32*1024*1024,MAX_FILE=8*1024*1024;
export function gistId(value) {
  const text=String(value||'').trim();if(/^[a-f0-9]{1,64}$/i.test(text))return text;
  try{const url=new URL(text);if(url.protocol==='https:'&&url.hostname==='gist.github.com'){const id=url.pathname.split('/').filter(Boolean).at(-1);if(/^[a-f0-9]{1,64}$/i.test(id))return id;}}catch{}
  throw new Error('请填写有效的 GitHub Gist 链接或 ID');
}
export function createGistClient(token,fetcher=fetch) {
  async function request(path,options={},raw=false){
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),25000);
    try {
      const response=await fetcher(raw?path:API+path,{...options,cache:'no-store',redirect:'error',signal:controller.signal,headers:raw?{}:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28',...(token?{Authorization:'Bearer '+token}:{}),...(options.body?{'Content-Type':'application/json'}:{}),...options.headers}});
      if(!response.ok)throw Object.assign(new Error('GitHub 请求失败（HTTP '+response.status+'）'+(response.status===401?'：请检查 GitHub Token':response.status===403?'：请检查权限或 API 调用额度':response.status===404?'：Gist 不存在或无权访问':'')),{status:response.status});
      if(response.status===204)return undefined;
      const chunks=[];let size=0;const reader=response.body?.getReader();if(!reader)throw new Error('GitHub 返回空响应');
      while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>(raw?MAX_FILE:MAX)){await reader.cancel();throw new Error('云端内容超过大小限制');}chunks.push(value);}
      const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}const text=new TextDecoder().decode(bytes);
      return raw?text:text?JSON.parse(text):undefined;
    }catch(error){if(controller.signal.aborted)throw new Error('GitHub 请求超时，请稍后重试');throw error;}finally{clearTimeout(timer);}
  }
  async function read(id,filename,version){
    const gist=await request('/gists/'+gistId(id)+(version?'/'+version:'')),file=gist.files?.[filename];if(!file)throw Object.assign(new Error('Gist 中没有 SiteBridge 对应文件'),{code:'GIST_FILE_MISSING'});
    let content=file.content;
    if(file.truncated){const url=new URL(file.raw_url);if(url.protocol!=='https:'||url.hostname!=='gist.githubusercontent.com')throw new Error('Gist 原始文件地址无效');content=await request(url.href,{},true);}
    if(typeof content!=='string'||new TextEncoder().encode(content).length>MAX_FILE)throw new Error('云端文件为空或超过 8MiB');
    const parsed=JSON.parse(content);readConfigFile(parsed,[filename===BACKUP_FILE?'backup':'share']);
    return {id:gist.id,filename,version:gist.history?.[0]?.version||version,url:gist.html_url,owner:gist.owner?.login,content:parsed};
  }
  async function write(id,filename,value,expectedVersion,description){
    const content=JSON.stringify(value,null,2);if(new TextEncoder().encode(content).length>MAX_FILE)throw new Error('备份超过 8MiB');
    if(id){const current=await read(id,filename);if(current.version!==expectedVersion)throw new Error('云端已被其他设备更新，请重新同步');}
    const gist=await request(id?'/gists/'+gistId(id):'/gists',{method:id?'PATCH':'POST',body:JSON.stringify({...(id?{}:{public:false}),description,files:{[filename]:{content}}})});
    return {id:gist.id,version:gist.history?.[0]?.version,url:gist.html_url};
  }
  async function findBackups(){
    const found=[];
    for(let page=1;page<=100;page++){
      const list=await request('/gists?per_page=100&page='+page);if(!Array.isArray(list))throw new Error('GitHub 备份列表响应无效');
      for(const gist of list)if(gist.description===BACKUP_DESCRIPTION&&gist.files?.[BACKUP_FILE])found.push({id:gistId(gist.id),name:gist.description,createdAt:gist.created_at||'',updatedAt:gist.updated_at||''});
      if(list.length<100)return found;
    }
    throw new Error('GitHub 文件数量过多，未能完成备份查找，请稍后重试');
  }
  return {read,write,findBackups,remove:async(id,filename,version)=>{const current=await read(id,filename);if(current.version!==version)throw new Error('云端分享已变化，请先更新记录');await request('/gists/'+gistId(id),{method:'DELETE'});},user:()=>request('/user'),history:async id=>{
    const current=await request('/gists/'+gistId(id));
    const commits=await request('/gists/'+gistId(id)+'/commits?per_page=30');
    const head=current.history?.[0],seen=new Set();
    return [...(head?[head]:[]),...commits].filter(x=>{if(seen.has(x.version))return false;seen.add(x.version);return true;}).slice(0,30).map(x=>({...x,current:x.version===head?.version}));
  }};
}
export function createCloudSync(api,store,{fetcher=fetch,stop=async()=>{}}={}) {
  const subscriptions=createSubscriptions(api,store,{readShare:async value=>createGistClient(undefined,fetcher).read(gistId(value),SHARE_FILE),stop});
  let queue=Promise.resolve();const plans=new Map(),versionSnapshots=new Map(),oauth=createGitHubOAuth(api,{fetcher});
  async function clearPlans(){plans.clear();await api.storage.session?.remove('cloudSyncPlan');}
  async function savePlan(plan){const key=crypto.randomUUID(),record={...plan,key,createdAt:Date.now()};plans.clear();plans.set(key,record);await api.storage.session?.set({cloudSyncPlan:record});return key;}
  async function loadPlan(key){const record=plans.get(key)||(await api.storage.session?.get('cloudSyncPlan'))?.cloudSyncPlan;return record?.key===key&&Date.now()-record.createdAt<15*60*1000?record:undefined;}
  const readState=async()=>({shares:[],...((await api.storage.local.get('cloudSync')).cloudSync||{})});
  const readSyncStrategy=async()=>{const value=(await api.storage.local.get('cloudPreferences')).cloudPreferences?.syncStrategy;return ['merge','local','remote'].includes(value)?value:'merge';};
  const readRestoreStrategy=async()=>((await api.storage.local.get('cloudPreferences')).cloudPreferences?.restoreStrategy==='replace'?'replace':'merge');
  const saveState=state=>api.storage.local.set({cloudSync:state});
  async function backupFile(snapshot){
    const raw=await api.storage.local.get('cloudDevice');let device=raw.cloudDevice;
    if(!device?.id){device={id:crypto.randomUUID(),name:'SiteBridge ('+(globalThis.navigator?.userAgentData?.platform||globalThis.navigator?.platform||'Browser')+')'};await api.storage.local.set({cloudDevice:device});}
    return serializeBackup(snapshot,{updatedAt:Date.now(),deviceId:device.id,deviceName:device.name,appVersion:api.runtime?.getManifest?.().version||'development'});
  }
  const client=state=>createGistClient(state.token,fetcher);
  function requireToken(state){if(!state.token||state.authMethod!=='oauth')throw new Error('请先连接 GitHub');}
  async function status(){const s=await readState();const needsReauth=s.authMethod==='oauth'&&s.tokenExpiresAt<=Date.now()&&(!s.refreshToken||s.refreshExpiresAt<=Date.now());return {subscriptions:await subscriptions.list(),connected:!!s.token&&s.authMethod==='oauth'&&!needsReauth,needsReauth,restoreStrategy:await readRestoreStrategy(),syncStrategy:await readSyncStrategy(),oauth:await oauth.status(),account:s.account||'',gistId:s.gistId||'',backupDiscoveryComplete:!!s.backupDiscoveryComplete,backupCandidates:s.backupCandidates||[],discoveryError:s.discoveryError||'',lastSync:s.lastSync||'',shares:(s.shares||[]).map(({data,...meta})=>meta)};}
  async function connectOAuth(result){
    const {token:value,attemptId}=result,credentials=Object.fromEntries(['refreshToken','tokenExpiresAt','refreshExpiresAt','oauthClientId'].filter(k=>result[k]!==undefined).map(k=>[k,result[k]]));
    const state=await readState(),token=String(value||'').trim();if(!token||token.length>4096||/[\r\n]/.test(token))throw new Error('请填写有效的 GitHub Token');
    const user=await createGistClient(token,fetcher).user();
    if(typeof user.login!=='string'||!user.login)throw new Error('GitHub 账号信息无效');
    if(!await oauth.current(attemptId))throw new Error('GitHub 授权已取消');
    const sameAccount=state.accountId&&user.id?state.accountId===user.id:state.account===user.login,changed=!!state.account&&!sameAccount,next={...(changed?{shares:[]}:state),token,account:user.login,gistId:sameAccount?state.gistId||'':'',authMethod:'oauth'};
    if(changed||next.gistId!==state.gistId){delete next.base;delete next.version;delete next.lastSync;delete next.baseGistId;}
    for(const key of ['refreshToken','tokenExpiresAt','refreshExpiresAt','oauthClientId','accountId'])delete next[key];
    Object.assign(next,credentials,...(Number.isSafeInteger(user.id)?[{accountId:user.id}]:[]));
    next.discoveryError='';next.backupCandidates=[];next.backupDiscoveryComplete=!!next.gistId;
    await saveState(next);await clearPlans();return status();
  }
  async function discoverBackup(state){
    const candidates=await client(state).findBackups();
    const next={...state,backupCandidates:candidates,discoveryError:'',backupDiscoveryComplete:true};
    if(candidates.length===1){await selectBackup(next,candidates[0].id);return readState();}
    await saveState(next);return next;
  }
  async function selectBackup(state,id){
    const candidate=(state.backupCandidates||[]).find(x=>x.id===id);if(!candidate)throw new Error('请选择已发现的备份');
    validateBackup((await client(state).read(id,BACKUP_FILE)).content);
    const next={...state,gistId:id,backupCandidates:[],discoveryError:'',backupDiscoveryComplete:true};
    if(id!==state.gistId){delete next.base;delete next.baseGistId;delete next.version;delete next.lastSync;}
    await saveState(next);await clearPlans();return next;
  }
  async function handle(operation,p={}){
    let state=await readState();
    if(operation==='status')return status();
    if(operation==='forgetShare'){state.shares=state.shares.filter(x=>x.id!==p.id);await saveState(state);return status();}

    if(operation.startsWith('subscription'))return subscriptions.handle(operation,p);
    if(operation==='saveSyncStrategy'){
      if(!['merge','local','remote'].includes(p.strategy))throw new Error('无效的同步策略');
      const raw=await api.storage.local.get('cloudPreferences');await api.storage.local.set({cloudPreferences:{...raw.cloudPreferences,syncStrategy:p.strategy}});return status();
    }
    if(operation==='saveRestoreStrategy'){
      if(!['merge','replace'].includes(p.strategy))throw new Error('无效的恢复策略');
      const raw=await api.storage.local.get('cloudPreferences');await api.storage.local.set({cloudPreferences:{...raw.cloudPreferences,restoreStrategy:p.strategy}});return status();
    }
    if(operation==='oauth_start')return oauth.start();
    if(operation==='oauth_poll'){
      const result=await oauth.poll(p.attemptId);if(result.pending)return result;
      await connectOAuth(result);await oauth.cancel();return {connected:true};
    }
    if(operation==='disconnect'){versionSnapshots.clear();await api.storage.session?.remove('cloudVersionSnapshot');await oauth.cancel();await api.storage.local.remove('cloudSync');await clearPlans();return status();}
    requireToken(state);
    if(operation!=='restoreVersion'&&!(operation==='execute'&&(await loadPlan(p.key))?.restored)&&state.authMethod==='oauth'&&state.tokenExpiresAt&&state.tokenExpiresAt<=Date.now()+60000){
      const renewed=await oauth.refresh(state),user=await createGistClient(renewed.token,fetcher).user();
      if(state.accountId?user.id!==state.accountId:user.login!==state.account)throw new Error('GitHub 授权账号不一致，请重新连接');
      for(const key of ['refreshToken','tokenExpiresAt','refreshExpiresAt','oauthClientId'])delete state[key];
      state={...state,...renewed,account:user.login};await saveState(state);
    }
    if(operation==='discoverBackup'){
      try{await discoverBackup(state);}catch(error){await saveState({...state,discoveryError:error.message});throw error;}
      return status();
    }
    if(operation==='selectBackup'){await selectBackup(state,gistId(p.id));return status();}
    if(operation==='plan'){
      const strategy=await readSyncStrategy();
      if(!state.gistId)state=await discoverBackup(state);
      if(!state.gistId&&state.backupCandidates?.length>1)return {chooseBackup:true,candidates:state.backupCandidates};
      const local=await store.cloudSnapshot();
      if(!state.gistId){const key=await savePlan({local,remote:null,remoteVersion:null,gistId:'',base:state.base,strategy});return {key,strategy,first:true,empty:true,conflicts:[],changed:true};}
      const remote=await client(state).read(state.gistId,BACKUP_FILE),backup=validateBackup(remote.content);
      const base=state.base&&state.gistId===state.baseGistId?state.base:null;
      let merged,error;try{merged=mergeBackups(base,local,backup);}catch(e){error=e.message;}
      const key=await savePlan({local,remote:backup,remoteVersion:remote.version,gistId:state.gistId,base,strategy});
      return {key,strategy,first:!base,empty:false,conflicts:merged?.conflicts||[],mergeError:error,changed:!equal(local,backup)};
    }
    if(operation==='execute'){
      const plan=await loadPlan(p.key);if(!plan||plan.gistId!==(state.gistId||''))throw new Error('同步预览已失效，请重新同步');
      if(plan.restored){
        // Keep the observed cloud head as the merge base: the restored snapshot is a local edit.
        const next={...state,baseGistId:state.gistId,base:plan.remote,version:plan.remoteVersion};
        await store.applyCloudSnapshot(plan.restored,plan.local,next,stop);await clearPlans();return status();
      }
      const mode=p.mode??plan.strategy;
      if(!['merge','local','remote'].includes(mode))throw new Error('无效的同步策略');
      if(mode==='remote'&&!plan.remote)throw new Error('云端尚无备份，请先选择合并同步或以本机为准');
      if(!equal(await store.cloudSnapshot(),plan.local))throw new Error('本机配置已变化，请重新同步');
      let backup;
      if(mode==='local'||!plan.remote)backup=plan.local;
      else if(mode==='remote')backup=plan.remote;
      else {const result=mergeBackups(plan.base,plan.local,plan.remote,p.choices||{});if(result.conflicts.length)throw new Error('请处理全部冲突');backup=result.backup;}
      assertCloudPreservesLocks(validateBackup(plan.local),validateBackup(backup));
      let remote={id:state.gistId,version:plan.remoteVersion};
      if(plan.remote){const latest=await client(state).read(state.gistId,BACKUP_FILE);if(latest.version!==plan.remoteVersion)throw new Error('云端已被其他设备更新，请重新同步');}
      if(!plan.remote){
        state=await discoverBackup(state);
        if(state.gistId||state.backupCandidates?.length)throw new Error('发现云端已有备份，请重新同步');
      }
      remote=await client(state).write(state.gistId,BACKUP_FILE,await backupFile(backup),plan.remoteVersion,BACKUP_DESCRIPTION);
      if(!state.gistId){state={...state,gistId:remote.id,backupCandidates:[],discoveryError:''};await saveState(state);}
      const next={...state,gistId:remote.id,version:remote.version,baseGistId:remote.id,base:backup,lastSync:new Date().toISOString()};
      // Atomic local revision check and snapshot/baseline update. Do not silently overwrite concurrent local edits.
      await store.applyCloudSnapshot(backup,plan.local,next,stop);await clearPlans();return status();
    }
    if(operation==='history'){if(!state.gistId)throw new Error('请先创建备份');return (await client(state).history(state.gistId)).map(x=>({version:x.version,time:x.committed_at,current:!!x.current}));}
    if(operation==='versionDetails'){
      if(!state.gistId||!/^[a-f0-9]{40}$/i.test(p.version||''))throw new Error('历史版本无效');
      const [remote,old]=await Promise.all([client(state).read(state.gistId,BACKUP_FILE),client(state).read(state.gistId,BACKUP_FILE,p.version)]);
      const backup=validateBackup(old.content),data=parseTransfer(backup.data),meta=readBackupMetadata(old.content);
      const cached={gistId:state.gistId,version:p.version,backup,remote:validateBackup(remote.content),remoteVersion:remote.version,createdAt:Date.now()};
      versionSnapshots.clear();versionSnapshots.set(p.version,cached);await api.storage.session?.set({cloudVersionSnapshot:cached});
      const counts=sites=>({sites:sites.length,tools:sites.reduce((n,s)=>n+s.tools.length,0)});
      return {version:p.version,meta:meta?{updatedAt:meta.updatedAt,deviceName:meta.deviceName,appVersion:meta.appVersion}:null,counts:{workspaces:data.workspaces.length,groups:data.groups.length,...counts(data.sites)},workspaces:data.workspaces.map(w=>({name:w.name,groups:data.groups.filter(g=>g.workspaceId===w.id).length,...counts(data.sites.filter(s=>s.workspaceId===w.id))}))};
    }
    if(operation==='restoreVersion'){
      if(!/^[a-f0-9]{40}$/i.test(p.version||''))throw new Error('历史版本无效');
      const cached=versionSnapshots.get(p.version)||(await api.storage.session?.get('cloudVersionSnapshot'))?.cloudVersionSnapshot;
      if(!cached||cached.version!==p.version||cached.gistId!==state.gistId||Date.now()-cached.createdAt>15*60*1000)throw new Error('版本预览已过期，请重新查看该版本');
      const strategy=p.strategy??await readRestoreStrategy();
      if(!['merge','replace'].includes(strategy))throw new Error('无效的恢复策略');
      const local=await store.cloudSnapshot(),restored=restoreBackup(local,cached.backup,strategy),key=await savePlan({local,remote:cached.remote,restored,restoreStrategy:strategy,remoteVersion:cached.remoteVersion,gistId:state.gistId,base:null});
      return {key,first:true,empty:false,conflicts:[],restore:true};
    }
    if(operation==='publish'){
      const data=serializeTransfer(parseTransfer(p.data)),existing=(state.shares||[]).find(x=>x.id===p.id);
      if(p.id&&!existing)throw new Error('请从本机分享列表选择要更新的分享');
      const name=String(p.name||'SiteBridge').trim().slice(0,100);if(!name)throw new Error('请填写分享名称');
      const result=await client(state).write(existing?.id,SHARE_FILE,serializeTransferFile(data,{kind:'share',name,appVersion:api.runtime?.getManifest?.().version||'development'}),existing?.version,'SiteBridge · '+name);
      const record={...result,name,updatedAt:new Date().toISOString(),data};state.shares=[...(state.shares||[]).filter(x=>x.id!==record.id),record];await saveState(state);return status();
    }
    if(operation==='shareData'){const share=state.shares.find(x=>x.id===p.id);if(!share)throw new Error('分享不存在');return share.data;}
    if(operation==='deleteShare'){
      const share=state.shares.find(x=>x.id===p.id);if(!share)throw new Error('分享不存在');
      try {await client(state).remove(share.id,SHARE_FILE,share.version);}
      catch(error){
        if(error.status===404||error.code==='GIST_FILE_MISSING')return {localRemovalRequired:true,reason:error.status===404?'not_found':'file_missing'};
        throw error;
      }
      state.shares=state.shares.filter(x=>x.id!==p.id);await saveState(state);return status();
    }
    if(operation==='readShare'){const remote=await client(state).read(gistId(p.gist),SHARE_FILE);return serializeTransfer(parseTransferFile(remote.content,['share']));}
    throw new Error('未知云同步操作');
  }
  return (operation,p)=>{if(operation==='oauth_cancel')return oauth.cancel().then(()=>({cancelled:true}));const job=queue.catch(()=>{}).then(()=>handle(operation,p));queue=job.catch(()=>{});return job;};
}
