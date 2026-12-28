import { shareInfoSchema, unseenNotes } from "../shared/share-info.js";
import {parseTransfer,parseTransferFile,serializeTransfer,exportTransfer} from '../shared/transfer.js';
import {selectSubscription,scopeSchema,subscriptionSummary,remapSubscription} from '../shared/subscriptions.js';
const empty={format:'site-bridge',version:4,workspaces:[],siteItems:[]};
export function createSubscriptions(api,store,{readShare,stop=async()=>{}}){
 const plans=new Map(),previews=new Map();
 const snapshot=async()=>{const raw=await store.directory();return Object.fromEntries(['workspaces','siteItems','siteConfigs','siteCredentials','subscriptions'].map(k=>[k,raw[k]]));};
 async function records(){return (await api.storage.local.get('subscriptions')).subscriptions||{};}
 async function get(id){const record=(await records())[id];if(!record)throw new Error('订阅不存在');return record;}
 async function preview(gist,password){const remote=await readShare(gist,password),data=serializeTransfer(parseTransferFile(remote.content,['share'])),key=crypto.randomUUID();previews.clear();previews.set(key,{...remote,data,createdAt:Date.now()});return {key,data,version:remote.version,description:remote.content.payload.shareInfo?.description||""};}
 return {
  list:async()=>Object.values(await records()).map(({source,scope,localAuth,...record})=>record),
  async handle(operation,p={}){
   if(operation==='subscriptionRead'){
    const record=p.id?await get(p.id):undefined,result=await preview(record?.gistId||p.gist,p.password);
    return {...result,selection:record?selectSubscription(result.data,record.scope):undefined,name:record?.name||'SiteBridge'};
   }
   if(operation==='subscriptionPlan'){
    const expected=await snapshot(),previous=p.id?expected.subscriptions?.[p.id]:undefined,remote=p.previewKey?previews.get(p.previewKey):undefined;
    if(p.id&&!previous)throw new Error('订阅不存在');
    if(p.previewKey&&(!remote||Date.now()-remote.createdAt>15*60*1000))throw new Error('订阅预览已过期，请重新检查');
    const fetched=remote||await readShare(previous?.gistId||p.gist,p.password),source=serializeTransfer((fetched.data?parseTransfer(fetched.data):parseTransferFile(fetched.content,['share'])));
    if(previous&&previous.gistId!==fetched.id)throw new Error('订阅来源不一致');
    const scope=scopeSchema.parse(p.scope||previous?.scope),selected=selectSubscription(source,scope),record={...previous,id:previous?.id||crypto.randomUUID(),gistId:fetched.id,name:String(p.name||previous?.name||'SiteBridge').trim().slice(0,100),version:fetched.version,scope,source,spaces:structuredClone(previous?.spaces||{}),updatedAt:new Date().toISOString()};
    if(!record.name)throw new Error('请填写订阅名称');
    for(const w of selected.workspaces)record.spaces[w.id]??={workspaceId:crypto.randomUUID()};
    const info=shareInfoSchema.optional().parse(fetched.content.payload.shareInfo);
    if(info)record.shareInfo=info;
    else delete record.shareInfo;
    const key=crypto.randomUUID(),summary=subscriptionSummary(previous?selectSubscription(previous.source,previous.scope):empty,selected);
    plans.clear();plans.set(key,{record,selected,expected,createdAt:Date.now()});
    return {key,summary,version:record.version,description:info?.description||"",notes:unseenNotes(previous?.shareInfo,info)};
   }
   if(operation==='subscriptionApply'){
    const plan=plans.get(p.key);if(!plan||Date.now()-plan.createdAt>15*60*1000)throw new Error('订阅预览已过期，请重新检查');
    await store.applySubscription(plan.record,plan.selected,plan.expected,stop);plans.delete(p.key);return {saved:true, imported:plan.selected.siteItems.filter(s=>s.type==="site").map(s=>({workspaceId:plan.record.spaces[s.workspaceId].workspaceId,id:s.id}))};
   }
   if(operation==='subscriptionCancel'){
    if(!['keep','delete'].includes(p.mode))throw new Error('请选择取消订阅后的处理方式');
    const record=await get(p.id);await store.applySubscription(record,p.mode,await snapshot(),stop,true);return {saved:true};
   }
   if(operation==='subscriptionCopy'){
    const record=await get(p.id),state=await store.load(),ids=new Set(Object.values(record.spaces).map(w=>w.workspaceId)),data=exportTransfer({...state,workspaces:state.workspaces.filter(w=>ids.has(w.id)),sites:state.sites.filter(s=>ids.has(s.workspaceId)),groups:state.groups.filter(g=>ids.has(g.workspaceId)),siteItems:state.siteItems.filter(i=>ids.has(i.workspaceId))});
    const mapping=Object.fromEntries(data.workspaces.map(w=>[w.id,{workspaceId:crypto.randomUUID()}])),copy=remapSubscription(data,{spaces:mapping});copy.workspaces=copy.workspaces.map(w=>({...w,name:(w.name.slice(0,60)+' · '+crypto.randomUUID().slice(0,6))}));await store.importTransfer(copy,undefined,stop);return {saved:true};
   }
   throw new Error('未知订阅操作');
  }
 };
}
