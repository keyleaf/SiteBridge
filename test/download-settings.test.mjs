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

test("首次启动没有下载权限时可正常注册后台，授权和重新授权后仅监听一次", () => {
  let grant;
  const api = {permissions: {onAdded: {addListener(fn) { grant = fn; }}}};
  assert.doesNotThrow(() => registerDownloadDirectory(api));
  const listeners = [];
  const event = () => ({
    hasListener: fn => listeners.includes(fn),
    addListener: fn => listeners.push(fn),
  });
  api.downloads = {onDeterminingFilename: event(), onChanged: event()};
  grant({permissions:["cookies"]});
  assert.equal(listeners.length, 0);
  grant({permissions:["downloads"]});
  grant({permissions:["downloads"]});
  assert.equal(listeners.length, 2);
  listeners.length = 0;
  grant({permissions:["downloads"]});
  assert.equal(listeners.length, 2);
});
