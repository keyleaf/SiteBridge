import {toSiteItems,validateSiteItems} from '../shared/site-items.js';
const queues=new WeakMap();
export function serializeStorage(api,fn){const previous=queues.get(api)||Promise.resolve(),job=previous.catch(()=>{}).then(fn);queues.set(api,job.catch(()=>{}));return job;}
const maps=['siteConfigs','siteCredentials'];
export async function migrateWorkspaceData(api){
  const raw=await api.storage.local.get(null);
  if(Object.hasOwn(raw,'siteConfigPrevious')) { await api.storage.local.remove(['siteConfigPrevious']); delete raw.siteConfigPrevious; }
  if(raw.workspaceDataVersion===1)return raw;
  const workspaces=raw.workspaces??[{id:'default',name:'默认工作空间'}];
  const siteItems=raw.siteItems??toSiteItems((raw.sites||[]).map(s=>({...s,workspaceId:s.workspaceId||'default'})),(raw.siteGroups||[]).map(g=>({...g,parentId:g.parentId||'',workspaceId:g.workspaceId||'default'})));
  validateSiteItems(siteItems);
  const next={workspaces,defaultWorkspaceId:raw.defaultWorkspaceId??workspaces[0]?.id??'',siteItems,siteItemsVersion:2,workspaceDataVersion:1};
  for(const key of maps){
    next[key]=Object.fromEntries(workspaces.map(w=>[w.id,{}]));
    for(const site of siteItems.filter(x=>x.type==='site'))if(raw[key]?.[site.id]!==undefined)next[key][site.workspaceId][site.id]=structuredClone(raw[key][site.id]);
  }
  await api.storage.local.set(next);
  if(api.storage.local.remove)await api.storage.local.remove(['sites','siteGroups']);
  return {...raw,...next};
}
export function workspaceAPI(api,workspaceId){
  return {...api,storage:{...api.storage,local:{
    get:async keys=>{
      const raw=await migrateWorkspaceData(api);
      const scoped={...raw,defaultWorkspaceId:workspaceId,siteItems:raw.siteItems.filter(item=>item.workspaceId===workspaceId)};
      delete scoped.sites;delete scoped.siteGroups;
      for(const key of maps)scoped[key]=raw[key]?.[workspaceId]||{};
      if(keys===null||keys===undefined)return scoped;
      return Object.fromEntries((Array.isArray(keys)?keys:[keys]).filter(k=>Object.hasOwn(scoped,k)).map(k=>[k,scoped[k]]));
    },
    set:async values=>{
      const raw=await migrateWorkspaceData(api),next={...values};
      if(values.siteItems){
        if(values.siteItems.some(item=>item.workspaceId!==workspaceId))throw new Error('禁止跨工作空间写入站点条目');
        const remaining=[...values.siteItems];
        next.siteItems=raw.siteItems.flatMap(item=>item.workspaceId!==workspaceId?[item]:remaining.length?[remaining.shift()]:[]);next.siteItems.push(...remaining);validateSiteItems(next.siteItems);next.siteItemsVersion=2;
      }
      for(const key of maps)if(Object.hasOwn(values,key))next[key]={...raw[key],[workspaceId]:values[key]};
      if(values.workspaces){const ids=new Set(values.workspaces.map(x=>x.id));for(const key of maps)next[key]=Object.fromEntries(Object.entries(next[key]||raw[key]||{}).filter(([id])=>ids.has(id)));}
      await api.storage.local.set(next);
    },
    remove:async()=>{},
  }}};
}
