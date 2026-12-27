import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {execFile,spawn} from "node:child_process";
import {setTimeout as pause} from "node:timers/promises";
import {frameDecoder,encodeFrame} from "../src/frames.mjs";
import {managementTools} from "../shared/management-tools.js";
import {explorationTools} from "../shared/exploration.js";
import {promisify} from "node:util";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StdioClientTransport} from "@modelcontextprotocol/sdk/client/stdio.js";
import {installHost,chromeHostDirectory} from "../scripts/install-host.mjs";
const run=promisify(execFile);

test("安装器选择对应系统的 Chrome 用户目录，未支持的平台明确拒绝",()=>{
  assert.equal(chromeHostDirectory('/fixture','darwin'),path.normalize('/fixture/Library/Application Support/Google/Chrome/NativeMessagingHosts'));
  assert.equal(chromeHostDirectory('/fixture','linux'),path.normalize('/fixture/.config/google-chrome/NativeMessagingHosts'));
  assert.equal(chromeHostDirectory('/fixture','win32'),path.join('/fixture','.site-bridge','config'));
  assert.throws(()=>chromeHostDirectory('/fixture','other'),/不支持/);
});

test("分发包安装后无需源码、原分发目录、node_modules 或 nvm，失败更新保持原安装",{skip:process.platform==="win32"},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'bridge-install-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const payload=path.join(root,'source payload'),home=path.join(root,"user's home with spaces");
  await fs.mkdir(payload,{recursive:true});
  for(const name of ['runtime','extension']) await fs.cp(path.resolve('dist',name),path.join(payload,name),{recursive:true});
  await fs.copyFile(path.resolve('dist/release.json'),path.join(payload,'release.json'));
  await fs.copyFile(process.execPath,path.join(payload,'node'),fs.constants.COPYFILE_FICLONE);
  await fs.chmod(path.join(payload,'node'),0o700);
  const result=await installHost({releaseRoot:payload,home});
  assert.deepEqual(Object.keys(result.config.mcpServers),['site-bridge']);
  assert.equal(result.migrated,false);
  assert.equal(result.mcpLauncher,path.join(home,'.site-bridge/bin/mcp.sh'));
  assert.equal(result.nativeLauncher,path.join(home,'.site-bridge/bin/native-host.sh'));
  assert.equal(result.configFile,path.join(home,'.site-bridge/config/mcp-config.json'));
  assert.equal(JSON.parse(await fs.readFile(result.configFile,'utf8')).mcpServers['site-bridge'].command,result.mcpLauncher);
  assert.equal(result.extension,path.join(home,'.site-bridge/extension'));
  assert(!(await fs.lstat(result.extension)).isSymbolicLink());
  assert((await fs.readdir(result.extension)).includes('manifest.json'));
  await fs.writeFile(path.join(payload,'extension','options.html'),'updated-extension');
  await installHost({releaseRoot:payload,home});
  assert.equal(await fs.readFile(path.join(result.extension,'options.html'),'utf8'),'updated-extension');
  const host=JSON.parse(await fs.readFile(path.join(chromeHostDirectory(home),'com.chrome_mcp_bridge.host.json'),'utf8'));
  assert.equal(host.path,result.nativeLauncher);assert.deepEqual(host.allowed_origins,['chrome-extension://'+result.id+'/']);
  const launcher=await fs.readFile(result.mcpLauncher,'utf8');assert(!launcher.includes(payload));assert(!launcher.includes(process.execPath));
  const installed=path.join(home,'.site-bridge'),before=await fs.readFile(path.join(installed,'bin/node'));
  assert(!launcher.includes('/current/'));
  assert(!launcher.includes('/releases/'));
  await fs.symlink('releases/old',path.join(installed,'current'));
  await fs.mkdir(path.join(installed,'releases','old'),{recursive:true});
  await fs.writeFile(path.join(installed,'extension','obsolete.js'),'old');
  const metadata=JSON.parse(await fs.readFile(path.join(payload,'release.json'),'utf8'));
  await fs.writeFile(path.join(payload,'release.json'),JSON.stringify({...metadata,arch:'wrong-architecture'}));
  await assert.rejects(installHost({releaseRoot:payload,home}),/架构/);assert.deepEqual(await fs.readFile(path.join(installed,'bin/node')),before);
  await fs.writeFile(path.join(payload,'release.json'),JSON.stringify(metadata));
  await fs.writeFile(path.join(payload,'node'),'#!/bin/sh\necho v22.14.0\n');
  await assert.rejects(installHost({releaseRoot:payload,home}),/需要 24/);
  assert.deepEqual(await fs.readFile(path.join(installed,'bin/node')),before);
  await fs.writeFile(path.join(payload,'node'),'#!/bin/sh\nexit 1\n');
  await assert.rejects(installHost({releaseRoot:payload,home}));assert.deepEqual(await fs.readFile(path.join(installed,'bin/node')),before);
  await fs.copyFile(process.execPath,path.join(payload,'node'));
  // Force final registration to fail after replacement, then verify rollback.
  const hostPath=path.join(chromeHostDirectory(home),'com.chrome_mcp_bridge.host.json');
  await fs.rm(hostPath);await fs.mkdir(hostPath);
  await fs.writeFile(path.join(payload,'extension','options.html'),'must-rollback');
  await assert.rejects(installHost({releaseRoot:payload,home}));
  assert.equal(await fs.readFile(path.join(result.extension,'options.html'),'utf8'),'updated-extension');
  assert.equal(await fs.readFile(path.join(result.extension,'obsolete.js'),'utf8'),'old');
  assert.equal(await fs.readFile(result.mcpLauncher,'utf8'),launcher);
  await fs.rm(hostPath,{recursive:true});
  await installHost({releaseRoot:payload,home});
  for(const name of ['current','releases','extension/obsolete.js']) await assert.rejects(fs.lstat(path.join(installed,name)),{code:'ENOENT'});
  assert(!(await fs.readdir(installed)).some(name=>name.startsWith('.install-')));
  await fs.rm(payload,{recursive:true,force:true});
  assert.equal((await run(path.join(installed,'bin/node'),['--version'],{cwd:root,env:{PATH:''}})).stdout.trim(),process.version);
  const client=new Client({name:'portable-install-test',version:'1'});
  const transport=new StdioClientTransport({command:result.mcpLauncher,args:[],cwd:root,env:{HOME:home,PATH:'',CHROME_MCP_BRIDGE_DIR:path.join(root,'disconnected')}});
  t.after(()=>client.close());await client.connect(transport);
  const tools=await client.listTools();
  assert(tools.tools.some(tool=>tool.name==='call_site_tool'));assert(tools.tools.some(tool=>tool.name==='list_authorized_sites'));
  // 验证安装后的 Native Host 也能独立启动并完成 MCP → Socket → Native Messaging 往返。
  const runtimeDir=path.join(root,'disconnected');
  const native=spawn(result.nativeLauncher,[],{cwd:root,env:{HOME:home,PATH:'',CHROME_MCP_BRIDGE_DIR:runtimeDir},stdio:['pipe','pipe','pipe']});
  let nativeError='';native.stderr.on('data',chunk=>{nativeError+=chunk;});t.after(()=>native.kill());
  const decode=frameDecoder(message=>native.stdin.write(encodeFrame({id:message.id,result:message.action==='list_tools'?{managementTools,tools:explorationTools}:{connected:true,version:"0.0.1",workspaceId:"fixture"}})));
  native.stdout.on('data',decode);
  let ready=false;
  for(let i=0;i<80;i++){try{await fs.access(path.join(runtimeDir,'bridge.sock'));ready=true;break;}catch{await pause(25);}}
  assert(ready,nativeError);
  assert((await client.listTools()).tools.some(tool=>tool.name==='get_site_tool'));
  const status=await client.callTool({name:'bridge_status',arguments:{}});
  assert.deepEqual(JSON.parse(status.content[0].text), {connected:true,version:"0.0.1",workspaceId:"fixture",mcpVersion:client.getServerVersion().version,nodeVersion:process.version});
  assert(!(await fs.readFile(path.join(home,'.site-bridge/config/mcp-config.json'),'utf8')).includes(payload));
});

test("旧版根目录升级失败可回滚，成功后保留 socket、日志及用户文件",{skip:process.platform==="win32"},async t=>{
  const home=await fs.mkdtemp(path.join(os.tmpdir(),"bridge-upgrade-"));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const dir=path.join(home,".site-bridge");
  const install=()=>installHost({home,releaseRoot:path.resolve("dist")});
  const legacy=["mcp.sh","native-host.sh","node","mcp-config.json"];
  const keep=["bridge.sock","logs/mcp-calls.sqlite","config/custom.json","bin/custom"];
  for(const name of ["logs","config","bin","extension","runtime"]) {
    await fs.mkdir(path.join(dir,name),{recursive:true});
  }
  for(const name of [...legacy,...keep,"extension/old","runtime/old"]) {
    await fs.writeFile(path.join(dir,name),name);
  }
  const registration=path.join(chromeHostDirectory(home),"com.chrome_mcp_bridge.host.json");
  await fs.mkdir(registration,{recursive:true});
  await assert.rejects(install());
  for(const name of [...legacy,...keep,"extension/old","runtime/old"]) {
    assert.equal(await fs.readFile(path.join(dir,name),"utf8"),name);
  }
  await fs.rmdir(registration);
  const result=await install();
  assert.equal(result.migrated,true);
  for(const name of legacy) await assert.rejects(fs.lstat(path.join(dir,name)),{code:"ENOENT"});
  for(const name of keep) assert.equal(await fs.readFile(path.join(dir,name),"utf8"),name);
  assert.equal(JSON.parse(await fs.readFile(registration,"utf8")).path,path.join(dir,"bin/native-host.sh"));
  assert.equal(JSON.parse(await fs.readFile(result.configFile,"utf8")).mcpServers["site-bridge"].command,path.join(dir,"bin/mcp.sh"));
});

test("从符号链接目录运行分发包安装脚本会实际安装", {skip:process.platform==="win32"}, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sitebridge-release-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const link = path.join(root, "release link");
  await fs.symlink(path.resolve("dist"), link, "dir");
  await run(path.join(link, "install.sh"), [], { env: { ...process.env, HOME: home } });
  await fs.access(path.join(home, ".site-bridge/bin/mcp.sh"), fs.constants.X_OK);
});

test("Windows x64 安装保留路径、注册失败回滚、MCP 和 Native Host 通过命名管道通信",
  {skip: process.platform !== "win32", timeout: 45000}, async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "SiteBridge 测试 "));
  const releaseRoot = path.resolve("dist");
  const dir = path.join(home, ".site-bridge");
  const keyFile = path.join(dir, "config/pipe.key");
  const register = async file => {
    const manifest = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(manifest.path, path.join(dir, "bin/native-host.cmd"));
    assert.equal(manifest.type, "stdio");
    assert.equal(manifest.allowed_origins.length, 1);
  };
  t.after(() => fs.rm(home, {recursive:true, force:true, maxRetries:5}));
  const result = await installHost({home, releaseRoot, register});
  const key = await fs.readFile(keyFile, "utf8");
  assert.match(key, /^[0-9a-f]{64}$/);
  const fail = async () => { throw new Error("registry failure"); };
  await assert.rejects(installHost({home, releaseRoot, register:fail}), /registry failure/);
  assert.equal(await fs.readFile(keyFile, "utf8"), key);
  const {command, args} = JSON.parse(await fs.readFile(result.configFile,"utf8")).mcpServers["site-bridge"];
  assert.equal(command, path.join(dir, "bin/node.exe"));
  assert.deepEqual(args, [path.join(dir, "runtime/mcp.mjs")]);
  const env = {...process.env, CHROME_MCP_BRIDGE_DIR:dir};
  const host = spawn(process.env.ComSpec, ["/d","/c","native-host.cmd"], {
    cwd:path.dirname(result.nativeLauncher), env, windowsHide:true, stdio:["pipe","pipe","inherit"]
  });
  const closed = new Promise(resolve => host.once("close", resolve));
  const client = new Client({name:"windows-install-test",version:"1"});
  try {
    let ready = false;
    host.stdout.on("data",frameDecoder(message => {
      assert(!Object.hasOwn(message,"pipeKey"));
      if(message.action==="client_presence") { ready=true; return; }
      const result = message.action==="list_tools" ? {managementTools,tools:explorationTools} : {connected:true,version:"0.0.1",workspaceId:"fixture"};
      host.stdin.write(encodeFrame({id:message.id,result}));
    }));
    for(let i=0; i<100 && !ready && host.exitCode===null; i++) await pause(50);
    assert(ready,"Native Host 未发出就绪消息");
    await client.connect(new StdioClientTransport({command,args,env}));
    const status = await client.callTool({name:"bridge_status",arguments:{}});
    assert.deepEqual(JSON.parse(status.content[0].text), {connected:true,version:"0.0.1",workspaceId:"fixture",mcpVersion:client.getServerVersion().version,nodeVersion:process.version});
  } finally {
    await client.close();
    host.stdin.end();
    await closed;
  }
});

test("Windows 独立更新程序释放旧 MCP、保护无关脚本并向原通道返回结果",
  {skip:process.platform!=="win32",timeout:90000},async t=>{
  const home=await fs.mkdtemp(path.join(os.tmpdir(),"SiteBridge 更新 "));
  const releaseRoot=path.resolve("dist");
  const {installDir:dir}=await installHost({home,releaseRoot,register:async()=>{}});
  const exe=path.join(dir,"bin/node.exe");
  const entry=path.join(dir,"runtime/mcp.mjs");
  const unrelated=path.join(home,"other.mjs");
  const fixture='console.log("ready"); setInterval(()=>{},1000);';
  await fs.writeFile(entry,fixture);
  await fs.writeFile(unrelated,fixture);
  const {once}=await import("node:events");
  const {pathToFileURL}=await import("node:url");
  const module=pathToFileURL(path.resolve("src/windows-update.mjs")).href;
  const version=JSON.parse(await fs.readFile("dist/extension/manifest.json","utf8")).version;
  t.after(()=>fs.rm(home,{recursive:true,force:true,maxRetries:5}));
  async function attempt(script) {
    const temp=await fs.mkdtemp(path.join(dir,".update-"));
    const root=path.join(temp,"package");
    await fs.cp(releaseRoot,root,{recursive:true});
    const owner=spawn(exe,[script],{windowsHide:true});
    try {
      await once(owner.stdout,"data");
      const code='import {startWindowsUpdate} from '+JSON.stringify(module)+
        ';await startWindowsUpdate(...process.argv.slice(1));';
      const parent=spawn(process.execPath,["--input-type=module","-e",code,dir,root,version,process.version,"test"],
        {stdio:["ignore","pipe","inherit"],windowsHide:true});
      const replies=[];
      parent.stdout.on("data",frameDecoder(msg=>replies.push(msg)));
      assert.equal((await once(parent,"close"))[0],0);
      assert.equal(replies.length,1);
      assert.equal(replies[0].id,"test");
      await assert.rejects(fs.access(temp),{code:"ENOENT"});
      return {reply:replies[0],alive:owner.exitCode===null && owner.signalCode===null};
    } finally {
      if(owner.exitCode===null && owner.signalCode===null) {owner.kill();await once(owner,"exit");}
    }
  }
  const refused=await attempt(unrelated);
  assert.equal(refused.alive,true);
  assert.equal(refused.reply.error,"update.failed");
  assert.equal(await fs.readFile(entry,"utf8"),fixture);
  const updated=await attempt(entry);
  assert.equal(updated.alive,false);
  assert.deepEqual(updated.reply.result,{installed:version,reconnect:true});
  assert.deepEqual(await fs.readFile(entry),await fs.readFile("dist/runtime/mcp.mjs"));
});
