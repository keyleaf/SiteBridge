import test from 'node:test';
import assert from 'node:assert/strict';
import {searchBookmarks} from '../extension/bookmarks.js';
import {createToolHandler} from '../extension/handlers.js';
import {managementTools} from '../shared/management-tools.js';
const tree=[{id:'0',title:'',children:[{id:'1',title:'Work',children:[{id:'2',title:'Ops',children:[{id:'3',parentId:'2',title:'Rancher',url:'https://rancher.test/dashboard?x=1#home'}]},{id:'4',parentId:'1',title:'Nacos',url:'http://nacos.test/nacos'},{id:'5',parentId:'1',title:'Rancher script',url:'javascript:alert(1)'}]},{id:'6',title:'Personal',children:[{id:'7',parentId:'6',title:'RANCHER docs',url:'https://docs.test'}]}]}];
function fixture(granted=true){let reads=0;return {api:{permissions:{contains:async p=>{assert.deepEqual(p,{permissions:['bookmarks']});return granted;}},bookmarks:{getTree:async()=>{reads++;return tree;}}},reads:()=>reads};}
test('bookmark permission denial never reads bookmarks',async()=>{
 const h=fixture(false);await assert.rejects(searchBookmarks(h.api,{q:'rancher'}),e=>e.code==='BOOKMARK_PERMISSION_REQUIRED');assert.equal(h.reads(),0);
});
test('bookmark search matches title and URL, paginates and filters nested folders',async()=>{
 const h=fixture();let result=await searchBookmarks(h.api,{q:'rancher',limit:1});assert.equal(result.total,2);assert.equal(result.hasMore,true);assert.deepEqual(result.bookmarks[0].folderPath,['Work','Ops']);assert.equal(result.bookmarks[0].url,'https://rancher.test/dashboard?x=1#home');
 result=await searchBookmarks(h.api,{q:'rancher',offset:1,limit:1});assert.equal(result.bookmarks[0].id,'7');assert.equal(result.hasMore,false);
 result=await searchBookmarks(h.api,{q:'rancher',folderId:'1'});assert.deepEqual(result.bookmarks.map(x=>x.id),['3']);
 result=await searchBookmarks(h.api,{q:'nacos.test',folderId:'1'});assert.equal(result.bookmarks[0].title,'Nacos');
 await assert.rejects(searchBookmarks(h.api,{q:'rancher',folderId:'missing'}),/目录不存在/);
});
test('bookmark inputs reject invalid limits and empty queries before reading',async()=>{
 const h=fixture();for(const input of [{q:''},{q:'   '},{q:'x',limit:51},{q:'x',offset:-1}])await assert.rejects(searchBookmarks(h.api,input));assert.equal(h.reads(),0);
});
test('bookmark built-in works without a workspace and is published as read-only',async t=>{
 const h=fixture();const original=globalThis.chrome;globalThis.chrome=h.api;t.after(()=>{globalThis.chrome=original;});
 const handler=createToolHandler([],undefined,undefined,{forWorkspace(){throw new Error('not needed');},directory(){throw new Error('not needed');}});
 assert.equal((await handler('search_bookmarks',{q:'nacos'})).total,1);assert.equal(managementTools.find(t=>t.name==='search_bookmarks').annotations.readOnlyHint,true);
});
