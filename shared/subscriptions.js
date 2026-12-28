import { shareInfoSchema } from "./share-info.js";
import {z} from 'zod';
import {parseTransfer,serializeTransfer} from './transfer.js';
import {itemKey} from './site-items.js';
const key=z.string().min(1).max(500),list=z.array(key).max(10000);
export const scopeSchema=z.object({spaces:list,groups:list,sites:list,selectedSites:list.default([]),tools:list,excludedSpaces:list.default([])}).strict();
export function subscriptionForWorkspace(records,id){return Object.values(records||{}).find(s=>Object.values(s.spaces).some(w=>w.workspaceId===id));}
export function selectSubscription(input,scope){
 const data=parseTransfer(input),rules=scopeSchema.parse(scope),spaces=new Set(rules.spaces),groups=new Set(rules.groups),sites=new Set(rules.sites),selectedSiteIds=new Set(rules.selectedSites),tools=new Set(rules.tools),excluded=new Set(rules.excludedSpaces);
 const selectedGroups=new Set(),selectedSites=[];
 function groupSelected(wid,id){let g=data.groups.find(g=>g.workspaceId===wid&&g.id===id);while(g){if(groups.has(itemKey(g)))return true;g=data.groups.find(p=>p.workspaceId===wid&&p.id===g.parentId);}return false;}
 for(const g of data.groups)if(!excluded.has(g.workspaceId)&&(spaces.has(g.workspaceId)||groupSelected(g.workspaceId,g.id)))selectedGroups.add(itemKey(g));
 for(const s of data.sites){if(excluded.has(s.workspaceId))continue;const full=spaces.has(s.workspaceId)||groupSelected(s.workspaceId,s.groupId)||sites.has(itemKey(s));const chosen=s.tools.filter(t=>full||tools.has(itemKey(s)+'\0'+t.name));if(full||chosen.length||selectedSiteIds.has(itemKey(s)))selectedSites.push({...s,tools:chosen});}
 function ancestors(wid,id){let g=data.groups.find(g=>g.workspaceId===wid&&g.id===id);while(g){selectedGroups.add(itemKey(g));g=data.groups.find(p=>p.workspaceId===wid&&p.id===g.parentId);}}
 for(const s of selectedSites)ancestors(s.workspaceId,s.groupId);for(const g of data.groups.filter(g=>selectedGroups.has(itemKey(g))))ancestors(g.workspaceId,g.parentId);
 const chosenGroups=data.groups.filter(g=>selectedGroups.has(itemKey(g))),wids=new Set([...selectedSites,...chosenGroups].map(x=>x.workspaceId));for(const wid of spaces)if(!excluded.has(wid))wids.add(wid);
 const ids=new Set([...chosenGroups,...selectedSites].map(itemKey));return serializeTransfer({...data,workspaces:data.workspaces.filter(w=>wids.has(w.id)),groups:chosenGroups,sites:selectedSites,itemOrder:data.itemOrder?.filter(id=>ids.has(id))});
}
export function remapSubscription(input,record){
 const data=serializeTransfer(parseTransfer(input));
 const mapped=wid=>record.spaces[wid].workspaceId;
 return {...data,workspaces:data.workspaces.map(w=>({id:mapped(w.id),name:record.spaces[w.id].alias||w.name})),siteItems:data.siteItems.map(i=>({...i,workspaceId:mapped(i.workspaceId)}))};
}
export function subscriptionSummary(oldInput,newInput){
 const old=parseTransfer(oldInput),next=parseTransfer(newInput),summary={};
 for(const [kind,a,b,getKey] of [['workspaces',old.workspaces,next.workspaces,x=>x.id],['groups',old.groups,next.groups,itemKey],['sites',old.sites,next.sites,itemKey],['tools',old.sites.flatMap(s=>s.tools.map(t=>({...t,key:itemKey(s)+'\0'+t.name}))),next.sites.flatMap(s=>s.tools.map(t=>({...t,key:itemKey(s)+'\0'+t.name}))),x=>x.key]]){
  const before=new Map(a.map(x=>[getKey(x),x])),after=new Map(b.map(x=>[getKey(x),x]));summary[kind]={added:[...after.keys()].filter(k=>!before.has(k)).length,removed:[...before.keys()].filter(k=>!after.has(k)).length,changed:[...after].filter(([k,v])=>before.has(k)&&JSON.stringify(v)!==JSON.stringify(before.get(k))).length};
 }return summary;
}

export const subscriptionRecordsSchema=z.record(z.string(),z.object({id:key,gistId:key,name:z.string().min(1).max(100),version:key,shareInfo:shareInfoSchema.optional(),scope:scopeSchema,source:z.unknown().transform(value=>serializeTransfer(parseTransfer(value))),spaces:z.record(z.string(),z.object({workspaceId:key,alias:z.string().min(1).max(80).optional()}).strict()),localAuth:z.record(z.string(),list).optional(),updatedAt:z.string()}).strict());
