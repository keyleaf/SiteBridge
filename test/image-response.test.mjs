import test from "node:test";
import assert from "node:assert/strict";
import {requestOnPage} from "../extension/request-page.js";
import {requestInPage} from "../extension/package-page.js";
import {formatToolResponse} from "../extension/request-hooks.js";

test("图片请求保留原始字节，支持请求钩子的响应转换",async()=>{
 const fetchBefore=globalThis.fetch;
 const bytes=Uint8Array.from([137,80,78,71,13,10,26,10,0,255,128]);
 globalThis.fetch=async()=>new Response(bytes,{headers:{"content-type":"image/png"}});
 try{
  const base={baseUrl:"https://example.test",executionContext:"background"};
  const result=await requestOnPage({...base,endpoint:"https://example.test/image",method:"GET",responseFormat:"image"});
  assert.equal(result.result.ok,true);
  assert.deepEqual(Buffer.from(result.result.image.data,"base64"),Buffer.from(bytes));
  assert.equal(formatToolResponse(result.result,{format:"image"},{}).image.mimeType,"image/png");
  const direct=await requestInPage({...base,args:{},request:{method:"GET",path:"/image",query:{}},response:{format:"image"}});
  assert.deepEqual(direct.result.image,result.result.image);
  globalThis.fetch=async()=>new Response("login",{headers:{"content-type":"text/html"}});
  assert.equal((await requestOnPage({...base,endpoint:"https://example.test/image",method:"GET",responseFormat:"image"})).errorCode,"RESPONSE_FORMAT_ERROR");
  globalThis.fetch=async()=>new Response(new Uint8Array(4*1024*1024+1),{headers:{"content-type":"image/png"}});
  assert.equal((await requestOnPage({...base,endpoint:"https://example.test/image",method:"GET",responseFormat:"image"})).errorCode,"RESPONSE_TOO_LARGE");
 }finally{globalThis.fetch=fetchBefore;}
});
