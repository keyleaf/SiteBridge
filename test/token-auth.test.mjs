import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import vm from "node:vm";
import { createToolHandler } from "../extension/handlers.js";
import { readTokenInPage } from "../extension/token-reader.js";
import { newSiteConfig } from "../shared/sites.js";
import { authSchema, normalizeAuth, validateAuth } from "../shared/auth.js";
import { parseExploration } from "../shared/exploration.js";

const fixed = (type="header",name="Authorization",prefix="Bearer ") => ({kind:"token",source:{type:"fixed"},target:{type,name,prefix}});
function storage(values) {return {length:Object.keys(values).length,key:i=>Object.keys(values)[i],getItem:key=>values[key]??null};}
function read(source,local={},session={}) {return vm.runInNewContext("("+readTokenInPage.toString()+")(input)",{input:{baseUrl:"https://site.test/app",source},location:new URL("https://site.test/app/"),URL,localStorage:storage(local),sessionStorage:storage(session)});}

test("动态读取精确来源、JSON 路径、原值与多值冲突，旧 Nacos 规则可转换",()=>{
  const source={type:"storage",area:"localStorage",key:"user",match:"exact",valueType:"json",field:"data.token"};
  assert.equal(read(source,{user:JSON.stringify({data:{token:"local"}})},{user:JSON.stringify({data:{token:"session"}})}).result.token,"local");
  assert.equal(read({...source,area:"sessionStorage"},{},{user:JSON.stringify({data:{token:"session"}})}).result.token,"session");
  assert.equal(read({...source,key:"token",valueType:"raw"},{token:"raw"}).result.token,"raw");
  assert.match(read({...source,area:"auto"},{user:JSON.stringify({data:{token:"one"}})},{user:JSON.stringify({data:{token:"two"}})}).error,/多个/);
  assert.match(read(source,{}).error,/未找到/);
  assert.match(read(source,{user:"plain-token"}).error,/未找到/);
  assert.throws(()=>authSchema.parse({kind:"token",source:{...source,valueType:"auto"},target:{type:"header",name:"Authorization"}}));
  const old={kind:"browser-storage-query-token",keyPattern:"token|user",field:"accessToken",rawKey:"token",queryParameter:"accessToken"};
  const auth=authSchema.parse(normalizeAuth(old)); validateAuth(auth);
  assert.equal(read(auth.source,{user:JSON.stringify({accessToken:"legacy"})}).result.token,"legacy");
  assert.equal(newSiteConfig({auth:old}).auth.kind,"token");
});

test("认证规则禁止内嵌固定值、非法头及无效 JSON 路径",()=>{
  assert.throws(()=>authSchema.parse({...fixed(),source:{type:"fixed",value:"secret"}}));
  assert.throws(()=>validateAuth(authSchema.parse(fixed("header","Cookie"))));
  assert.throws(()=>validateAuth(authSchema.parse({...fixed(),source:{type:"storage",area:"localStorage",key:"x",valueType:"json",field:""}})));
  assert.throws(()=>parseExploration("save_site_tools",{siteId:"s",revision:1,tools:[],auth:{...fixed(),source:{type:"fixed",value:"not allowed"}}}));
  assert.throws(()=>parseExploration("save_site_tools",{siteId:"s",revision:1,tools:[],fixedToken:"not allowed"}));
});

test("固定值独立保存，通用及专用请求附加正确，AI 上下文和历史不返回凭据，清除地址变更与删除清理",async t=>{
  const hits=[];
  const server=http.createServer((req,res)=>{const url=new URL(req.url,"http://localhost");hits.push({headers:req.headers,query:Object.fromEntries(url.searchParams)});res.setHeader("Content-Type","application/json");res.end(JSON.stringify({authorization:req.headers.authorization||"",custom:req.headers["x-private"]||"",query:Object.fromEntries(url.searchParams)}));});
  server.listen(0,"127.0.0.1");await once(server,"listening");t.after(()=>server.close());
  const baseUrl="http://127.0.0.1:"+server.address().port+"/app";
  const data={sites:[{id:"s",name:"test",baseUrl,enabled:true,allowWrite:false}]};
  let localValues={user:JSON.stringify({data:{token:"dynamic-test"}})},sessionValues={token:"session-test"};
  const api={runtime:{getURL:p=>"chrome-extension://fixture/"+p},storage:{local:{get:async()=>structuredClone(data),set:async v=>Object.assign(data,structuredClone(v))}},permissions:{contains:async()=>true},tabs:{query:async()=>[{id:1,url:(data.siteItems?.find(item=>item.id==="s")?.baseUrl||data.sites[0].baseUrl)+"/",active:true}]},scripting:{executeScript:async({func,args})=>func.name==="pageContextInPage"?[{result:{result:{title:"fixture",storageStructure:[]}}}]:[{result:await vm.runInNewContext("("+func.toString()+")(input)",{input:args[0],location:new URL((data.siteItems?.find(item=>item.id==="s")?.baseUrl||data.sites[0].baseUrl)+"/"),URL,fetch,TextEncoder,TextDecoder,AbortSignal,localStorage:storage(localValues),sessionStorage:storage(sessionValues)})}]}};
  globalThis.chrome=api;t.after(()=>{delete globalThis.chrome;});
  const recorder={headers:async()=>{throw new Error("无需认证不应隐式复用捕获身份");},stop:async()=>({})};
  const handler=createToolHandler([],()=>recorder);
  await handler("manage",{operation:"workspace"});
  const revision=()=>data.siteConfigs.default.s.revision;
  const save=(auth,value)=>handler("manage",{operation:"save_auth",siteId:"s",revision:revision(),auth,...(value===undefined?{}:{fixedToken:value})});
  const call=()=>handler("call_tool",{name:"site_request",arguments:{siteId:"s",path:"/echo"}});
  await save(fixed(),"fixed-private-test");
  assert.equal(data.siteCredentials.default.s.value,"fixed-private-test");
  assert(!JSON.stringify(data.siteConfigs).includes("fixed-private-test"));assert.equal(data.siteConfigPrevious,undefined);
  const context=await handler("call_tool",{name:"get_site_context",arguments:{siteId:"s",sections:["auth"]}});
  const workspace=await handler("manage",{operation:"workspace"});
  assert(context.fixedTokenConfigured);assert(workspace.fixedTokenConfigured.s);
  assert(!JSON.stringify(context).includes("fixed-private-test"));assert(!JSON.stringify(workspace).includes("fixed-private-test"));
  const response=await call();assert.equal(hits.at(-1).headers.authorization,"Bearer fixed-private-test");assert(!JSON.stringify(response).includes("fixed-private-test"));
  await save(fixed("query","api_key",""));await call();assert.equal(hits.at(-1).query.api_key,"fixed-private-test");
  const tool={name:"echo",description:"echo",inputSchema:{type:"object",properties:{},required:[],additionalProperties:false},request:{method:"GET",path:"/echo"},response:{format:"json"},enabled:true};
  await handler("manage",{operation:"save_tool",siteId:"s",revision:revision(),tool});
  const publicName="call_site_tool";
  const dedicated=await handler("call_tool",{name:publicName,arguments:{siteId:"s",name:"echo",arguments:{}}});assert.equal(hits.at(-1).query.api_key,"fixed-private-test");assert(!JSON.stringify(dedicated).includes("fixed-private-test"));
  const snapshot=structuredClone(data);
  await assert.rejects(handler("manage",{operation:"save_auth",siteId:"s",revision:1,auth:fixed(),fixedToken:"wrong"}),/更新/);assert.deepEqual(data,snapshot);
  await save(fixed(),"replacement-private");assert.equal(data.siteCredentials.default.s.value,"replacement-private");
  await save(null);assert.equal(data.siteCredentials.default.s,undefined);await call();assert.equal(hits.at(-1).headers.authorization,undefined);assert.deepEqual(hits.at(-1).query,{});
  await save({kind:"token",source:{type:"storage",area:"localStorage",key:"user",match:"exact",valueType:"json",field:"data.token"},target:{type:"header",name:"X-Private",prefix:""}});
  await call();assert.equal(hits.at(-1).headers["x-private"],"dynamic-test");
  localValues.user=JSON.stringify({data:{token:"rotated-test"}});await call();assert.equal(hits.at(-1).headers["x-private"],"rotated-test");
  localValues={};await assert.rejects(call(),/未找到/);
  await save(fixed(),"bound-secret");
  await handler("manage",{operation:"upsert_site",site:{...data.sites[0],baseUrl:baseUrl+"/new"}});assert.equal(data.siteCredentials.default.s,undefined);
  await save(fixed());await assert.rejects(call(),/尚未配置/);
  await save(fixed(),"delete-secret");await handler("manage",{operation:"delete_site",siteId:"s"});assert.equal(data.siteCredentials.default.s,undefined);
});

test("精确读取不扫描存储，Token 位于第 101 项后也可读取",()=>{
  const values=Object.fromEntries(Array.from({length:200},(_,i)=>["setting_"+i,"value"]));
  values.token=JSON.stringify({accessToken:"last-token"});
  const source={type:"storage",area:"localStorage",key:"token",match:"exact",valueType:"json",field:"accessToken"};
  assert.equal(read(source,values).result.token,"last-token");
  assert.equal(read({...source,area:"sessionStorage"},{},values).result.token,"last-token");
  const store={getItem:key=>key==="token"?values.token:null,get length(){throw new Error("不应扫描存储");},key(){throw new Error("不应扫描存储");}};
  const result=vm.runInNewContext("("+readTokenInPage.toString()+")(input)",{input:{baseUrl:"https://site.test/app",source},location:new URL("https://site.test/app/"),URL,localStorage:store,sessionStorage:store});
  assert.equal(result.result.token,"last-token");
});
