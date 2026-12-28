import { shareInfoSchema } from "./share-info.js";
import {readConfigFile,serializeConfigFile} from './config-file.js';
import { toSiteItems, patchSiteItems, validateSiteItems, itemKey } from "./site-items.js";
import { z } from 'zod';
import { validateSiteConfig, newSiteConfig } from './sites.js';
import { normalizeBaseUrl } from '../extension/site-config.js';
import { groupChain } from './groups.js';
const id = z.string().min(1).max(80).refine(value => !['__proto__','constructor','prototype'].includes(value), '无效 ID');
const group = z.object({id,name:z.string().min(1).max(80),parentId:z.string().max(80),workspaceId:id}).strict();
const site = z.object({id,name:z.string().min(1).max(80),baseUrl:z.string(),workspaceId:id,groupId:z.string().max(80),tools:z.array(z.unknown()),guide:z.string().max(100000),auth:z.unknown()}).strict();
const schema = z.object({workspaces:z.array(z.object({id,name:z.string().min(1).max(80)}).strict()),groups:z.array(group),sites:z.array(site),itemOrder:z.array(z.string()).optional()}).strict();
export function parseTransfer(input) {
  // Two active in-memory representations: the item snapshot and the editing projection.
  // Files are accepted only by parseTransferFile, never through a legacy format fallback.
  if(input?.version===4){
    const snapshot=z.object({format:z.literal('site-bridge'),version:z.literal(4),workspaces:z.array(z.object({id,name:z.string().min(1).max(80)}).strict()),siteItems:z.array(z.unknown())}).strict().parse(input);
    validateSiteItems(snapshot.siteItems);
    const groups=[],sites=[];
    for(const {type,parentId,...item} of snapshot.siteItems){if(type==='group')groups.push({...item,parentId});else sites.push({...item,groupId:parentId});}
    input={workspaces:snapshot.workspaces,groups,sites,itemOrder:snapshot.siteItems.map(itemKey)};
  }
  const data = schema.parse(input);
  for (const list of [data.workspaces]) if(new Set(list.map(x=>x.id)).size!==list.length) throw new Error('文件包含重复 ID');
  const allIds=[...data.groups,...data.sites].map(itemKey);
  if(new Set(allIds).size!==allIds.length)throw new Error('站点和分组 ID 不得重复');
  if(data.itemOrder&&(data.itemOrder.length!==allIds.length||new Set(data.itemOrder).size!==allIds.length||data.itemOrder.some(id=>!allIds.includes(id))))throw new Error('条目顺序无效');
  const spaces = new Set(data.workspaces.map(x=>x.id));
  for(const g of data.groups) {
    if(!spaces.has(g.workspaceId)) throw new Error('分组缺少所属空间');
    if(g.parentId&&!data.groups.some(p=>p.id===g.parentId&&p.workspaceId===g.workspaceId)) throw new Error('分组层级不完整');
    groupChain(data.groups.filter(x=>x.workspaceId===g.workspaceId),g.id);
  }
  for(const s of data.sites) {
    if(!spaces.has(s.workspaceId)||s.groupId&&!data.groups.some(g=>g.id===s.groupId&&g.workspaceId===s.workspaceId)) throw new Error('站点层级不完整');
    s.baseUrl=normalizeBaseUrl(s.baseUrl);
    const config=newSiteConfig({guide:s.guide,auth:s.auth,tools:s.tools});
    s.auth=config.auth;s.tools=config.tools;
  }
  return data;
}
export function exportTransfer(state) {
  return parseTransfer({itemOrder:state.siteItems?.map(itemKey),workspaces:state.workspaces,groups:state.groups,sites:state.sites.map(s=>({id:s.id,name:s.name,baseUrl:s.baseUrl,workspaceId:s.workspaceId,groupId:s.groupId||'',guide:configFor(state,s).guide,auth:configFor(state,s).auth,tools:configFor(state,s).tools}))});
}
export function mergeTransfer(state,input,targetWorkspaceId) {
  const data=prepareTransfer(state,input,targetWorkspaceId), next=structuredClone(state);
  next.configsByWorkspace??=Object.fromEntries(state.workspaces.map(w=>[w.id,Object.fromEntries(state.sites.filter(s=>s.workspaceId===w.id).map(s=>[s.id,state.configs[s.id]]))]));
  const intoCurrent=targetWorkspaceId!==undefined;
  const upsert=(list,item)=>{const index=list.findIndex(x=>x.id===item.id&&(!item.workspaceId||x.workspaceId===item.workspaceId));if(index<0)list.push(item);else list[index]=item;};
  if(intoCurrent&&!next.workspaces.some(x=>x.id===targetWorkspaceId)) throw new Error('请选择目标工作空间');
  if(!intoCurrent) for(const w of data.workspaces) upsert(next.workspaces,w);
  const target=original=>intoCurrent?targetWorkspaceId:original;
  for(const g of data.groups) {
    const old=next.groups.find(x=>x.id===g.id&&x.workspaceId===target(g.workspaceId));
    if(old&&old.workspaceId!==target(g.workspaceId)) throw new Error('分组 ID 已属于其他空间，请选择其所属空间导入');
    upsert(next.groups,{...g,workspaceId:target(g.workspaceId)});
  }
  const changedAddresses=[];
  for(const s of data.sites) {
    const old=next.sites.find(x=>x.id===s.id&&x.workspaceId===target(s.workspaceId)), workspaceId=target(s.workspaceId);
    if(old&&old.workspaceId!==workspaceId) throw new Error('站点 ID 已属于其他空间，请选择其所属空间导入');
    const addressChanged=old&&old.baseUrl!==s.baseUrl;
    if(addressChanged) changedAddresses.push(s.id);
    upsert(next.sites,{...old,id:s.id,name:s.name,baseUrl:s.baseUrl,workspaceId,groupId:s.groupId,enabled:old&&!addressChanged?old.enabled:false,pendingAuthorization:old&&!addressChanged?old.pendingAuthorization:true,allowWrite:old?.allowWrite??false});
    next.configsByWorkspace[workspaceId]??={};
    const config=next.configsByWorkspace[workspaceId][s.id]||newSiteConfig(), tools=[...config.tools];
    for(const tool of s.tools) {const index=tools.findIndex(x=>x.name===tool.name);if(index<0)tools.push(tool);else tools[index]=tool;}
    next.configsByWorkspace[workspaceId][s.id]=validateSiteConfig({...config,guide:s.guide,auth:s.auth,tools,revision:config.revision+1,updatedAt:new Date().toISOString()});
  }
  if(!next.defaultWorkspaceId) next.defaultWorkspaceId=next.workspaces[0]?.id||'';
  next.configs=next.configsByWorkspace[next.defaultWorkspaceId]||{};
  const previousItems=state.siteItems||toSiteItems(state.sites,state.groups);
  const merged=patchSiteItems(previousItems,{sites:next.sites,siteGroups:next.groups});
  const order=(data.itemOrder||[...data.groups,...data.sites].map(itemKey)).map(key=>{const [workspaceId,id]=JSON.parse(key);return itemKey({id,workspaceId:target(workspaceId)});}),imported=new Set(order);
  const ordered=[...new Set(order)].map(id=>merged.find(x=>itemKey(x)===id));
  // Replace imported slots in file order; retain local-only entries.
  next.siteItems=merged.map(item=>imported.has(itemKey(item))?ordered.shift():item);
  return {next,changedAddresses,data};
}

export function serializeTransfer(input){
  const data=parseTransfer(input),byId=new Map(toSiteItems(data.sites,data.groups).map(x=>[itemKey(x),x]));
  const order=data.itemOrder||[...byId.keys()];
  return {format:'site-bridge',version:4,workspaces:data.workspaces,siteItems:order.map(id=>byId.get(id)).filter(Boolean)};
}

function configFor(state,site){return (state.configsByWorkspace?.[site.workspaceId]||state.configs)[site.id];}
export function prepareTransfer(state,input,targetWorkspaceId){
  const data=parseTransfer(input);
  if(targetWorkspaceId!==undefined&&!state.workspaces.some(w=>w.id===targetWorkspaceId))throw new Error('请选择目标工作空间');
  return data;
}

// Internal transfers stay normalized; only files written outside the plugin use this envelope.
export function serializeTransferFile(input,{kind='export',name='SiteBridge export',shareInfo,...metadata}={}){
 if(!['share','export'].includes(kind))throw new Error('配置文件用途不匹配');
 const data=serializeTransfer(input);
 const payload={workspaces:data.workspaces,siteItems:data.siteItems};
 if(kind==='share' && shareInfo)payload.shareInfo=shareInfoSchema.parse(shareInfo);
 return serializeConfigFile(kind,name,payload,metadata);
}

export function parseTransferFile(input,kinds=['share','export']){
 const {payload,meta}=readConfigFile(input,kinds);
 const fields={workspaces:z.array(z.unknown()),siteItems:z.array(z.unknown())};
 if(meta.kind==='share')fields.shareInfo=shareInfoSchema.optional();
 const {shareInfo,...contents}=z.object(fields).strict().parse(payload);
 return parseTransfer({format:'site-bridge',version:4,...contents});
}
