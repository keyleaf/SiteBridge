import { shareInfoSchema } from "./share-info.js";
import {CONFIG_FILES,readConfigFile,serializeConfigFile} from './config-file.js';
import {subscriptionRecordsSchema} from './subscriptions.js';
import { z } from 'zod';
import { exportTransfer, parseTransfer, serializeTransfer } from './transfer.js';
import { fixedTokenSchema } from './auth.js';

export const BACKUP_FILE = CONFIG_FILES.backup;
export const SHARE_FILE = CONFIG_FILES.share;
export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
export const equal = (a,b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const identifier = z.string().min(1).max(80).refine(x=>!['__proto__','prototype','constructor'].includes(x));
const lockIds = z.array(identifier).optional();
const shareRecords=z.array(z.object({
  id:z.string().regex(/^[a-f0-9]{1,64}$/i),
  name:z.string().min(1).max(100),
  url:z.url().refine(value=>new URL(value).origin==='https://gist.github.com').optional(),
  version:z.string().min(1),
  updatedAt:z.string(),
  encrypted:z.boolean().default(false),
  password:z.string().min(8).max(256).optional(),
  shareInfo:shareInfoSchema.optional(),
  data:z.unknown(),
}).strict().transform(share=>({...share,data:serializeTransfer(parseTransfer(share.data))})))
  .refine(shares=>new Set(shares.map(share=>share.id)).size===shares.length)
  .optional();
const envelope = z.object({shares:shareRecords,lockedWorkspaceIds:lockIds,subscriptions:subscriptionRecordsSchema.default({}),format:z.literal('site-bridge-backup'),version:z.literal(1),data:z.unknown(),defaultWorkspaceId:z.string().max(80),preferences:z.object({theme:z.enum(['system','light','dark']),language:z.enum(['zh-CN','en'])}).strict(),credentials:z.array(z.object({workspaceId:identifier,siteId:identifier,baseUrl:z.string(),value:fixedTokenSchema}).strict())}).strict();
export function validateBackup(input) {
  if(input?.meta){
    const payload=backupPayloadSchema.parse(readConfigFile(input,['backup']).payload);
    input={format:'site-bridge-backup',version:1,data:{format:'site-bridge',version:4,workspaces:payload.workspaces,siteItems:payload.siteItems},defaultWorkspaceId:payload.defaultWorkspaceId,preferences:payload.preferences,credentials:payload.credentials,subscriptions:payload.subscriptions,shares:payload.shares,lockedWorkspaceIds:payload.lockedWorkspaceIds};
  }
  const result=envelope.parse(input),data=parseTransfer(result.data);
  if(result.defaultWorkspaceId&&!data.workspaces.some(x=>x.id===result.defaultWorkspaceId))throw new Error('备份的默认空间不存在');
  if(data.workspaces.length&&!result.defaultWorkspaceId)throw new Error('备份缺少默认空间');
  const subscriptionWorkspaces=new Set();
  for(const [id,record] of Object.entries(result.subscriptions)){if(id!==record.id)throw new Error('订阅标识无效');for(const mapping of Object.values(record.spaces)){if(subscriptionWorkspaces.has(mapping.workspaceId))throw new Error('订阅空间标识冲突');subscriptionWorkspaces.add(mapping.workspaceId);}}
  const keys=new Set();
  for(const c of result.credentials){const key=JSON.stringify([c.workspaceId,c.siteId]);if(keys.has(key))throw new Error('备份包含重复凭据');keys.add(key);const site=data.sites.find(s=>s.workspaceId===c.workspaceId&&s.id===c.siteId);if(!site||site.baseUrl!==c.baseUrl||site.auth?.source.type!=='fixed')throw new Error('备份凭据与站点认证规则不匹配');}
  const locked = [...new Set(result.lockedWorkspaceIds || [])].sort();
  if(locked.some(id=>!data.workspaces.some(w=>w.id===id)))throw new Error('备份包含不存在的锁定空间');
  delete result.lockedWorkspaceIds;
  if(result.shares===undefined)delete result.shares;
  return {...result,...(locked.length?{lockedWorkspaceIds:locked}:{}),data:serializeTransfer(data),credentials:result.credentials.sort((a,b)=>JSON.stringify([a.workspaceId,a.siteId]).localeCompare(JSON.stringify([b.workspaceId,b.siteId])))};
}
export function makeBackup(state,raw) {
  const credentials=[];
  for(const s of state.sites){const c=raw.siteCredentials?.[s.workspaceId]?.[s.id];if(c&&c.baseUrl===s.baseUrl&&(state.configsByWorkspace?.[s.workspaceId]||state.configs)[s.id].auth?.source.type==='fixed')credentials.push({workspaceId:s.workspaceId,siteId:s.id,...c});}
  return validateBackup({format:'site-bridge-backup',version:1,data:serializeTransfer(exportTransfer(state)),defaultWorkspaceId:state.defaultWorkspaceId||'',preferences:{theme:raw.uiPreferences?.theme||'system',language:raw.uiPreferences?.language||'zh-CN'},credentials,shares:raw.cloudSync?.shares,lockedWorkspaceIds:raw.lockedWorkspaceIds,subscriptions:raw.subscriptions||{}});
}
// Merge independently addressable entities; tools use their site-local name.
function records(snapshot) {
  const b=validateBackup(snapshot),data=parseTransfer(b.data),r=new Map();
  const add=(key,value)=>r.set(JSON.stringify(key),value);
  for(const share of b.shares||[])add(['share',share.id],share);
  for(const id of b.lockedWorkspaceIds||[])add(['lock',id],id);
  for(const w of data.workspaces)add(['space',w.id],w);
  for(const g of data.groups)add(['group',g.workspaceId,g.id],g);
  for(const s of data.sites){const {tools,...meta}=s;add(['site',s.workspaceId,s.id],meta);for(const tool of tools)add(['tool',s.workspaceId,s.id,tool.name],tool);add(['toolOrder',s.workspaceId,s.id],tools.map(t=>t.name));}
  for(const c of b.credentials)add(['credential',c.workspaceId,c.siteId],c);
  for(const record of Object.values(b.subscriptions))add(['subscription',record.id],record);
  add(['spaceOrder'],data.workspaces.map(w=>w.id));add(['itemOrder'],data.itemOrder);add(['default'],b.defaultWorkspaceId);add(['preferences'],b.preferences);
  return r;
}
export function mergeBackups(base,local,remote,choices={}) {
  const a=base?records(base):new Map(),l=records(local),r=records(remote),out=new Map(),conflicts=[];
  // Backups created before share records were included cannot express share deletions.
  for(const [snapshot, target] of [[local,l],[remote,r]]){
    if(snapshot.shares!==undefined)continue;
    for(const [key,value] of a)if(JSON.parse(key)[0]==='share')target.set(key,value);
  }
  for(const key of new Set([...a.keys(),...l.keys(),...r.keys()])){
    const old=a.get(key),left=l.get(key),right=r.get(key);let value;
    if(equal(left,right))value=left;
    else if(equal(left,old))value=right;
    else if(equal(right,old))value=left;
    else if(choices[key]==='local')value=left;
    else if(choices[key]==='remote')value=right;
    else {
      const parts=JSON.parse(key),lookup=k=>l.get(JSON.stringify(k))||r.get(JSON.stringify(k))||a.get(JSON.stringify(k));
      const space=lookup(['space',parts[1]])?.name||parts[1],site=lookup(['site',parts[1],parts[2]])?.name||parts[2];
      const label=parts[0]==='space'?(left?.name||right?.name):parts[0]==='group'?[space,left?.name||right?.name].join(' / '):parts.length>=3?[space,site,...(parts[0]==='tool'?[parts[3]]:[])].join(' / '):'';
      conflicts.push({key,kind:parts[0],label,localDeleted:left===undefined,remoteDeleted:right===undefined});continue;
    }
    if(value!==undefined)out.set(key,value);
  }
  if(conflicts.length)return {conflicts};
  const entries=kind=>[...out].filter(([k])=>JSON.parse(k)[0]===kind).map(([,v])=>v),get=key=>out.get(JSON.stringify(key));
  const ordered=(items,order,key)=>{const position=new Map((order||[]).map((id,i)=>[id,i]));return items.sort((a,b)=>(position.get(key(a))??Infinity)-(position.get(key(b))??Infinity));};
  const workspaces=ordered(entries('space'),get(['spaceOrder']),x=>x.id),groups=entries('group'),sites=entries('site').map(s=>({...s,tools:ordered([...out].filter(([k])=>{const p=JSON.parse(k);return p[0]==='tool'&&p[1]===s.workspaceId&&p[2]===s.id;}).map(([,v])=>v),get(['toolOrder',s.workspaceId,s.id]),x=>x.name)}));
  // A delete-vs-descendant edit must be resolved explicitly, never silently discard data.
  const orphan=[...out.keys()].find(k=>{const p=JSON.parse(k);return ['tool','credential'].includes(p[0])&&!get(['site',p[1],p[2]]);});
  if(orphan)throw new Error('合并涉及站点删除与子项修改，请选择整份本地或云端配置，或先调整相关条目');
  const ids=[...groups,...sites].map(x=>JSON.stringify([x.workspaceId,x.id]));
  const itemOrder=[...new Set([...(get(['itemOrder'])||[]).filter(id=>ids.includes(id)),...ids])];
  const data=parseTransfer({workspaces,groups,sites,itemOrder});
  return {conflicts:[],backup:validateBackup({format:'site-bridge-backup',version:1,data:serializeTransfer(data),defaultWorkspaceId:get(['default'])||'',preferences:get(['preferences']),credentials:entries('credential'),shares:local.shares!==undefined||remote.shares!==undefined?entries('share'):undefined,lockedWorkspaceIds:entries('lock').filter(id=>workspaces.some(w=>w.id===id)),subscriptions:Object.fromEntries(entries('subscription').map(r=>[r.id,r]))})};
}

const backupPayloadSchema=z.object({shares:shareRecords,lockedWorkspaceIds:lockIds,subscriptions:subscriptionRecordsSchema.default({}),workspaces:z.array(z.unknown()),siteItems:z.array(z.unknown()),defaultWorkspaceId:z.string().max(80),credentials:z.array(z.unknown()),preferences:z.unknown()}).strict();
export function serializeBackup(snapshot,metadata){
  const backup=validateBackup(snapshot),data=backup.data;
  return serializeConfigFile('backup','SiteBridge personal backup',backupPayloadSchema.parse({workspaces:data.workspaces,siteItems:data.siteItems,defaultWorkspaceId:backup.defaultWorkspaceId,credentials:backup.credentials,preferences:backup.preferences,subscriptions:backup.subscriptions,shares:backup.shares,lockedWorkspaceIds:backup.lockedWorkspaceIds}),metadata);
}
export function readBackupMetadata(input){
 const file=readConfigFile(input,['backup']);backupPayloadSchema.parse(file.payload);return file.meta;
}

export function restoreBackup(localSnapshot,historicalSnapshot,strategy){
  if(!['merge','replace'].includes(strategy))throw new Error('无效的恢复策略');
  const historical=validateBackup(historicalSnapshot);
  if(strategy==='replace')return historical;
  const local=validateBackup(localSnapshot),key=item=>JSON.stringify([item.workspaceId,item.id]);
  const workspaces=new Map(historical.data.workspaces.map(w=>[w.id,w]));
  for(const space of local.data.workspaces)if(!workspaces.has(space.id))workspaces.set(space.id,space);
  const localItems=new Map(local.data.siteItems.map(item=>[key(item),item])),historicalKeys=new Set(historical.data.siteItems.map(key));
  const siteItems=historical.data.siteItems.map(item=>{
    const previous=localItems.get(key(item));
    if(item.type!=='site'||previous?.type!=='site')return item;
    const tools=new Map(item.tools.map(tool=>[tool.name,tool]));
    for(const tool of previous.tools)if(!tools.has(tool.name))tools.set(tool.name,tool);
    return {...item,tools:[...tools.values()]};
  });
  for(const item of local.data.siteItems)if(!historicalKeys.has(key(item)))siteItems.push(item);
  const credentials=[...historical.credentials,...local.credentials.filter(c=>!historicalKeys.has(JSON.stringify([c.workspaceId,c.siteId])))];
  const shares=historical.shares===undefined?local.shares:
    [...new Map([...(local.shares||[]),...historical.shares].map(share=>[share.id,share])).values()];
  return validateBackup({...historical,shares,data:{format:'site-bridge',version:4,workspaces:[...workspaces.values()],siteItems},defaultWorkspaceId:historical.defaultWorkspaceId||local.defaultWorkspaceId||workspaces.keys().next().value||'',credentials,lockedWorkspaceIds:[...(historical.lockedWorkspaceIds||[]),...(local.lockedWorkspaceIds||[]).filter(id=>!historical.data.workspaces.some(w=>w.id===id))],subscriptions:{...local.subscriptions,...historical.subscriptions}});
}

export function assertWorkspaceUnlocked(state, id) {
  if (!state.lockedWorkspaceIds?.includes(id)) return;
  const space = (state.workspaces || state.data.workspaces).find(w => w.id === id);
  throw new Error('工作空间已锁定，请先解锁：' + (space?.name || id));
}

export function assertCloudPreservesLocks(local, incoming) {
  for (const id of local.lockedWorkspaceIds || []) {
    const contents = snapshot => ({
      workspace: snapshot.data.workspaces.find(w => w.id === id),
      items: snapshot.data.siteItems.filter(item => item.workspaceId === id),
      credentials: snapshot.credentials.filter(item => item.workspaceId === id),
      subscription: Object.values(snapshot.subscriptions || {}).find(record =>
        Object.values(record.spaces).some(space => space.workspaceId === id)
      )?.id,
    });
    if (!incoming.lockedWorkspaceIds?.includes(id) || !equal(contents(local), contents(incoming)))
      assertWorkspaceUnlocked(local, id);
  }
}
