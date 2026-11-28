export const itemKey = item => JSON.stringify([item.workspaceId,item.id]);
// The sole persisted directory model. Array order is the mixed sibling order.
export function toSiteItems(sites, groups) {
  return [...groups.map(group=>({...group,type:'group',parentId:group.parentId||''})),...sites.map(({groupId,...site})=>({...site,type:'site',parentId:groupId||''}))];
}
export function splitSiteItems(items) {
  const sites=[],groups=[];
  for(const {type,parentId,...item} of items) {
    if(type==='group')groups.push({...item,parentId});
    else if(type==='site')sites.push({...item,groupId:parentId});
    else throw new Error('未知站点条目类型');
  }
  return {sites,groups};
}
export function validateSiteItems(items) {
  if(!Array.isArray(items))throw new Error('siteItems 必须为数组');
  const ids=new Set();
  for(const item of items){
    if(!item||typeof item.id!=='string'||!item.id||['__proto__','constructor','prototype'].includes(item.id)||['__proto__','constructor','prototype'].includes(item.workspaceId)||ids.has(itemKey(item)))throw new Error('站点条目 ID 无效或重复');
    ids.add(itemKey(item));
    if(!['site','group'].includes(item.type)||typeof item.parentId!=='string'||typeof item.workspaceId!=='string')throw new Error('站点条目结构无效');
  }
  const byId=new Map(items.map(x=>[itemKey(x),x]));
  for(const item of items){const seen=new Set([item.id]);let current=item;while(current.parentId){const parent=byId.get(itemKey({workspaceId:item.workspaceId,id:current.parentId}));if(!parent||parent.type!=='group'||parent.workspaceId!==item.workspaceId)throw new Error('父级必须是同空间内的分组');if(seen.has(parent.id))throw new Error('不能循环嵌套分组');seen.add(parent.id);current=parent;}}
  return items;
}
// Apply typed projections to the unified list, preserving mixed positions.
export function patchSiteItems(items,{sites,siteGroups}) {
  let next=[...items];
  for(const [type,list] of [['group',siteGroups],['site',sites]]){
    if(list===undefined)continue;
    const converted=toSiteItems(type==='site'?list:[],type==='group'?list:[]),remaining=[...converted];
    const oldIds=next.filter(x=>x.type===type&&converted.some(y=>itemKey(y)===itemKey(x))).map(itemKey);
    const retained=converted.filter(x=>next.some(y=>itemKey(y)===itemKey(x))).map(itemKey);
    if(oldIds.every((id,index)=>id===retained[index])){
      const byId=new Map(converted.map(x=>[itemKey(x),x])),known=new Set(next.map(itemKey));
      next=next.flatMap(item=>item.type!==type?[item]:byId.has(itemKey(item))?[byId.get(itemKey(item))]:[]);
      next.push(...converted.filter(x=>!known.has(itemKey(x))));
    }else{
      next=next.flatMap(item=>item.type!==type?[item]:remaining.length?[remaining.shift()]:[]);
      next.push(...remaining);
    }
  }
  return validateSiteItems(next);
}
