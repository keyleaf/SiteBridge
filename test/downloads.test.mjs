import test from "node:test";
import assert from "node:assert/strict";
import {createDownloads} from "../extension/downloads.js";
test("Chrome 下载返回任务与完成路径，限制站点和会话归属",async()=>{
 const saved={};let options;
 const api={runtime:{id:"extension"},permissions:{contains:async()=>true},
 storage:{session:{get:async key=>({[key]:saved[key]}),set:async value=>Object.assign(saved,value)}},
 downloads:{download:async input=>{options=input;return 7;},search:async()=>[{id:7,byExtensionId:"extension",state:"complete",filename:"/Downloads/file.zip",fileSize:999,bytesReceived:999,totalBytes:999,mime:"application/zip",exists:true}]}};
 const downloads=createDownloads(api),site={id:"s",workspaceId:"w",baseUrl:"https://example.test/app"};
 await downloads.start(site,"https://example.test/app/file?token=signed",{"Authorization":"Bearer test"});
 assert.equal(options.url,"https://example.test/app/file?token=signed");
 assert.equal(options.conflictAction,"uniquify");
 assert.equal((await downloads.status(site,7)).path,"/Downloads/file.zip");
 await assert.rejects(downloads.status({...site,workspaceId:"other"},7));
 await assert.rejects(downloads.start(site,"https://elsewhere.test/file"));
 await assert.rejects(downloads.start(site,"https://example.test/app/%2e%2e/file"));
 await downloads.start(site,"https://example.test/app/export",{"Content-Type":"application/json"},{method:"POST",body:'{"ids":[1]}',filename:"report.zip"});
 assert.equal(options.method,"POST");
 assert.equal(options.body,'{"ids":[1]}');
 assert.equal(options.filename,"report.zip");
 await assert.rejects(downloads.start(site,"https://example.test/app/file",{}, {method:"GET",body:"bad"}));
 await assert.rejects(downloads.start(site,"https://example.test/app/file",{}, {filename:"../bad"}));
 await assert.rejects(downloads.start(site,"https://example.test/app/file",{"Cookie":"secret"}));
 api.permissions.contains=async()=>false;
 await assert.rejects(downloads.start(site,"https://example.test/app/file"));
});
