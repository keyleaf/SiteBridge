import test from "node:test";
import assert from "node:assert/strict";
import {registerDownloadDirectory,validateDownloadFolder} from "../extension/download-settings.js";
test("下载子目录验证与 Chrome 文件名建议",async()=>{
 for(const value of ["","SiteBridge","SiteBridge/images"])assert.equal(validateDownloadFolder(value),value);
 for(const value of ["../x","/tmp/x","C:\\temp","x/../y","x//y"])assert.throws(()=>validateDownloadFolder(value));
 let listener;
 const api={runtime:{id:"self"},storage:{local:{get:async()=>({downloadSubdirectory:"SiteBridge"}),set:async()=>{}}},
 downloads:{onDeterminingFilename:{addListener:fn=>listener=fn},onChanged:{addListener:()=>{}}}};
 registerDownloadDirectory(api);
 const suggestion=await new Promise(resolve=>assert.equal(listener({byExtensionId:"self",filename:"text2.png"},resolve),true));
 assert.deepEqual(suggestion,{filename:"SiteBridge/text2.png",conflictAction:"uniquify"});
 assert.equal(listener({byExtensionId:"other"},()=>assert.fail()),undefined);
});
