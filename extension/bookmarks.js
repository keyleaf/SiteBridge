import { z } from 'zod';
import { BridgeError } from '../shared/errors.js';
const querySchema=z.object({q:z.string().trim().min(1).max(200),folderId:z.string().min(1).max(200).optional(),offset:z.number().int().min(0).default(0),limit:z.number().int().min(1).max(50).default(20)}).strict();
export async function searchBookmarks(api,input){
  const {q,folderId,offset,limit}=querySchema.parse(input);
  if(!await api.permissions.contains({permissions:['bookmarks']}))throw new BridgeError('BOOKMARK_PERMISSION_REQUIRED','请在 SiteBridge 设置 → 权限管理中开启书签读取权限，然后重试。',{phase:'authorization',outcome:'not_executed'});
  const tree=await api.bookmarks.getTree(),matches=[];let foundFolder=!folderId;
  const query=q.toLocaleLowerCase();
  function visit(nodes,path=[],inScope=!folderId){for(const node of nodes){
    const folder=!node.url;
    const selected=folder&&node.id===folderId;if(selected)foundFolder=true;
    const scope=inScope||selected;
    if(folder)visit(node.children||[],node.title?[...path,node.title]:path,scope);
    else if(scope&&/^https?:\/\//i.test(node.url)&&[node.title||'',node.url].some(v=>v.toLocaleLowerCase().includes(query)))matches.push({id:node.id,title:node.title||'',url:node.url,folderPath:path,folderId:node.parentId});
  }}
  visit(tree);
  if(!foundFolder)throw new Error('书签目录不存在');
  return {total:matches.length,offset,limit,hasMore:offset+limit<matches.length,bookmarks:matches.slice(offset,offset+limit),nextAction:'使用选中的标题和地址调用 create_site；地址需要去掉查询参数和片段，并按站点实际 API 范围确认路径。读取书签不代表获得网站访问授权。'};
}
