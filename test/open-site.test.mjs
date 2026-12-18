import test from "node:test";
import assert from "node:assert/strict";
import { createToolHandler } from "../extension/handlers.js";
import { builtinCatalog } from "../shared/builtin-system.js";

function fixture(t) {
  const data = {sites:[{id:"s",name:"测试",baseUrl:"https://site.test:8443/app",enabled:true}]};
  const tabs=[], created=[], activated=[];
  let permission=true, nextId=1;
  globalThis.chrome={
    runtime:{getURL:path=>"chrome-extension://fixture/"+path},
    storage:{local:{get:async()=>structuredClone(data),set:async next=>Object.assign(data,structuredClone(next))}},
    permissions:{contains:async()=>permission,request:async()=>{throw new Error("不应自动授权");}},
    scripting:{executeScript:async()=>{throw new Error("open_site 不应注入页面");}},
    tabs:{query:async()=>structuredClone(tabs),create:async options=>{created.push(options);const tab={id:nextId++,pendingUrl:options.url,active:options.active,status:"loading"};tabs.push(tab);return tab;},
      update:async(id,options)=>{activated.push({id,...options});const tab=tabs.find(t=>t.id===id);Object.assign(tab,options);return tab;}},
  };
  t.after(()=>{delete globalThis.chrome;});
  const handler=createToolHandler([]);
  return {data,tabs,created,activated,handler,revoke:()=>{permission=false;}};
}

test("open_site 新建并复用页面，支持后台打开且不导航已有页面",async t=>{
  const h=fixture(t);
  const first=await h.handler("open_site",{siteId:"s",active:false});
  assert.equal(first.reused,false);assert.equal(first.loading,true);assert.equal(first.loginStatus,"unknown");
  assert.equal(first.needsUserAction,false);assert.deepEqual(h.created,[{url:"https://site.test:8443/app",active:false}]);
  const results=await Promise.all([h.handler("open_site",{siteId:"s",active:false}),h.handler("open_site",{siteId:"s",active:false})]);
  assert(results.every(r=>r.reused));assert.equal(h.created.length,1);assert.equal(h.activated.length,0);
  await h.handler("open_site",{siteId:"s"});assert.equal(h.activated.length,1);
  Object.assign(h.tabs[0],{pendingUrl:undefined,url:"https://site.test:8443/app/#/existing?token=private",status:"complete"});
  const complete=await h.handler("open_site",{siteId:"s"});assert.equal(complete.loading,false);
  assert(!JSON.stringify(complete).includes("private"));assert.equal(h.created.length,1);
});

test("open_site 严格匹配端口和站点路径，不接受任意地址或不存在站点",async t=>{
  const h=fixture(t);
  h.tabs.push({id:40,url:"https://site.test/app",active:true},{id:41,url:"https://site.test:8443/app-other",active:true});
  await assert.rejects(h.handler("open_site",{siteId:"missing"}),/不存在/);
  await assert.rejects(h.handler("open_site",{siteId:"s",url:"https://other.test"}));
  assert.equal(h.created.length,0);
  const result=await h.handler("open_site",{siteId:"s"});assert.equal(result.reused,false);assert.equal(h.created.length,1);
});

test("open_site 可打开未授权或停用站点，但不擅自申请权限或启用，不等待登录",async t=>{
  const h=fixture(t);h.revoke();h.data.sites[0].enabled=false;h.data.sites[0].pendingAuthorization=true;
  const result=await h.handler("open_site",{siteId:"s"});
  assert.equal(result.accessGranted,false);assert.equal(result.needsUserAction,true);assert.match(result.message,/授权/);
  assert.equal(h.data.sites[0].enabled,false);assert.equal(h.data.sites[0].pendingAuthorization,true);
  assert(builtinCatalog(false).find(item=>item.tool.name==="open_site").active);
  assert((await h.handler("list_tools")).managementTools.some(tool=>tool.name==="open_site"));
  assert.equal(h.created.length,1);
});

test("缺少标签页时自动后台打开，页面跳出范围时停止",async t=>{
  const h=fixture(t);globalThis.chrome.tabs.get=async()=>({id:1,url:"https://login.other.test",status:"complete"});const state=await h.handler("manage",{operation:"workspace"});
  await h.handler("manage",{operation:"save_tool",siteId:"s",revision:state.configs.s.revision,tool:{name:"query",description:"查询",enabled:true,inputSchema:{type:"object",properties:{},required:[],additionalProperties:false},request:{method:"GET",path:"/"},response:{format:"text"}}});
  await h.handler("manage",{operation:"save_auth",siteId:"s",revision:state.configs.s.revision+1,auth:{kind:"token",source:{type:"storage",area:"localStorage",key:"token",valueType:"raw"},target:{type:"header",name:"Authorization"}}});
  const context=await h.handler("call_tool",{name:"get_site_context",arguments:{siteId:"s"}});
  const name="call_site_tool";
  await assert.rejects(h.handler("call_tool",{name,arguments:{siteId:"s",name:"query",arguments:{}}}),error=>error.message.includes("配置范围之外"));
  assert.equal(h.created.length,1);assert.equal(h.created[0].active,false);
});
