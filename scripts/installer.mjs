import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const run = promisify(execFile);
const hostName="com.chrome_mcp_bridge.host";
const quote=value=>"'"+value.replaceAll("'","'\\''")+"'";

const windows = process.platform === "win32";
export const registryKey = String.raw`HKCU\Software\Google\Chrome\NativeMessagingHosts\com.chrome_mcp_bridge.host`;
async function registerChrome(file) {
  await run(path.join(process.env.SystemRoot, "System32", "reg.exe"),
    ["add", registryKey, "/ve", "/t", "REG_SZ", "/d", file, "/f", "/reg:64"], {windowsHide:true});
}
export function chromeHostDirectory(home,platform=process.platform) {
  if(platform==="darwin") return path.join(home,"Library/Application Support/Google/Chrome/NativeMessagingHosts");
  if(platform==="linux") return path.join(home,".config/google-chrome/NativeMessagingHosts");
  if(platform==="win32") return path.join(home,".site-bridge","config");
  throw new Error("不支持该平台");
}
// Compare packaged directories as units so removed files cannot linger after an upgrade.
async function identical(a,b) {
  const [left,right] = await Promise.all([fs.lstat(a),fs.lstat(b)]);
  if (!windows && (left.mode & 0o111) !== (right.mode & 0o111)) return false;
  if (left.isDirectory() && right.isDirectory()) {
    const names = await fs.readdir(a);
    const other = new Set(await fs.readdir(b));
    if (names.length !== other.size) return false;
    for (const name of names) {
      if (!other.has(name) || !await identical(path.join(a,name),path.join(b,name))) return false;
    }
    return true;
  }
  if (!left.isFile() || !right.isFile() || left.size !== right.size) return false;
  const digest = async file => {
    const hash = createHash("sha256");
    const handle = await fs.open(file);
    try {
      for await (const chunk of handle.createReadStream()) hash.update(chunk);
      return hash.digest("hex");
    } finally { await handle.close(); }
  };
  return await digest(a) === await digest(b);
}

export async function installHost({releaseRoot,home=os.homedir(),register=registerChrome,update=false,replaceNode=false}={}) {
  if(windows && process.arch!=="x64") throw new Error("Windows 仅支持 x64");
  const chromeDir=chromeHostDirectory(home);
  const metadata=JSON.parse(await fs.readFile(path.join(releaseRoot,"release.json"),"utf8"));
  if(metadata.platform!==process.platform||metadata.arch!==process.arch) throw new Error("分发包平台或架构与本机不一致，请使用对应系统及架构的安装包");
  const manifest=JSON.parse(await fs.readFile(path.join(releaseRoot,"extension/manifest.json"),"utf8"));
  const id=[...createHash("sha256").update(Buffer.from(manifest.key,"base64")).digest().subarray(0,16)].map(byte=>String.fromCharCode(97+(byte>>4),97+(byte&15))).join("");
  const dir=path.join(home,".site-bridge");
  await fs.mkdir(dir,{recursive:true,mode:0o700});if(!windows) await fs.chmod(dir,0o700);
  const staging=path.join(dir,".install-"+randomUUID());
  await fs.mkdir(staging,{mode:0o700});
  const bin=path.join(dir,"bin");
  const node = windows ? "node.exe" : "node";
  const nativeLauncher=path.join(bin,windows?"native-host.cmd":"native-host.sh");
  const mcpLauncher=path.join(bin,windows?node:"mcp.sh");
  const configFile=path.join(dir,"config","mcp-config.json");
  const extension=path.join(dir,"extension");
  const config={mcpServers:{"site-bridge":{command:mcpLauncher,args:windows?[path.join(dir,"runtime","mcp.mjs")]:[]}}};
  const entries=update ? ["bin/"+node,"runtime","extension"] : ["bin/"+node,"runtime","extension","config/mcp-config.json",windows?"bin/native-host.cmd":"bin/native-host.sh"];
  if(!update && windows) entries.push("config/"+hostName+".json","config/pipe.key");
  else if(!update) entries.push("bin/mcp.sh");
  const legacy=windows||update?[]:["node","native-host.sh","mcp.sh","mcp-config.json"];
  const createdDirs=[];
  const changed=[];
  let preserveStaging=false;
  const hostFile=path.join(chromeDir,hostName+".json");
  const hostTemp=windows?path.join(staging,"config",hostName+".json"):hostFile+".install-"+randomUUID();
  try {
    for(const name of ["bin","config","previous","previous/bin","previous/config"]) {
      await fs.mkdir(path.join(staging,name),{mode:0o700});
    }
    // Validate the complete payload before replacing any installed file.
    for(const name of ["runtime","extension"]) await fs.cp(path.join(releaseRoot,name),path.join(staging,name),{recursive:true});
    if (windows && update && !replaceNode && metadata.nodeVersion === process.version) {
      // Keep the running executable in place. Windows locks it while the host is active.
      entries.splice(entries.indexOf("bin/"+node),1);
    } else {
      await fs.copyFile(path.join(releaseRoot,node),path.join(staging,"bin",node),fs.constants.COPYFILE_FICLONE);
      if(!windows) await fs.chmod(path.join(staging,"bin",node),0o700);
      const {stdout}=await run(path.join(staging,"bin",node),["--version"]);
      const [major,minor]=stdout.trim().slice(1).split(".").map(Number);
      if(!Number.isInteger(major)||!Number.isInteger(minor)||major<24) throw new Error("分发包 Node 版本需要 24 或更高");
      if (update && stdout.trim() !== metadata.nodeVersion) throw Error("update.invalid");
    }
    for(const entry of ["mcp.mjs","native-host.mjs"]) await fs.access(path.join(staging,"runtime",entry));
    if(!update) {
      if(windows) {
        const launcher = '@echo off\r\nsetlocal DisableDelayedExpansion\r\n"%~dp0node.exe" "%~dp0..\\runtime\\native-host.mjs"\r\n';
        await fs.writeFile(path.join(staging,"bin","native-host.cmd"),launcher);
        const keyPath = path.join(dir,"config","pipe.key");
        const key = await fs.readFile(keyPath,"utf8").catch(error => {
          if (error.code !== "ENOENT") throw error;
        });
        if (/^[a-f0-9]{64}$/.test(key)) entries.splice(entries.indexOf("config/pipe.key"),1);
        else await fs.writeFile(path.join(staging,"config","pipe.key"),randomBytes(32).toString("hex"));
      } else {
        const launcher=entry=>"#!/bin/sh\nexec "+quote(path.join(bin,"node"))+" "+quote(path.join(dir,"runtime",entry))+"\n";
        await fs.writeFile(path.join(staging,"bin","native-host.sh"),launcher("native-host.mjs"),{mode:0o700});
        await fs.writeFile(path.join(staging,"bin","mcp.sh"),launcher("mcp.mjs"),{mode:0o700});
      }
      await fs.writeFile(path.join(staging,"config","mcp-config.json"),JSON.stringify(config,null,2)+"\n",{mode:0o600});
      if(!windows) await fs.mkdir(chromeDir,{recursive:true});
      await fs.writeFile(hostTemp,JSON.stringify({name:hostName,description:"SiteBridge local host",path:nativeLauncher,type:"stdio",allowed_origins:["chrome-extension://"+id+"/"]},null,2)+"\n",{mode:0o600});
    }
    try {
      // Only replace managed files inside bin and config. Never follow a directory symlink.
      for(const name of ["bin","config"]) {
        const folder=path.join(dir,name);
        try {
          await fs.mkdir(folder,{mode:0o700});
          createdDirs.push(folder);
        } catch(error) {
          if(error.code!=="EEXIST") throw error;
          if(!(await fs.lstat(folder)).isDirectory()) throw new Error("安装路径不是普通目录："+folder);
        }
      }
      // Retire old root files in the same transaction as Chrome registration.
      for(const name of [...entries,...legacy]) {
        const target=path.join(dir,name),previous=path.join(staging,"previous",name);
        const retiring=legacy.includes(name);
        const existing=await fs.lstat(target).catch(error=>{
          if(error.code!=="ENOENT") throw error;
        });
        if(!existing && retiring) continue;
        if(existing?.isDirectory() && name!=="runtime" && name!=="extension") {
          throw new Error("安装文件路径被目录占用："+target);
        }
        if (existing && !retiring && await identical(target,path.join(staging,name))) continue;
        if(existing) await fs.rename(target,previous);
        changed.push({name,existed:Boolean(existing)});
        if(!retiring) await fs.rename(path.join(staging,name),target);
      }
      if(!update) {
        if(windows) await register(hostFile);
        else await fs.rename(hostTemp,hostFile);
      }
    } catch(error) {
      try {
        for(const {name,existed} of changed.reverse()) {
          await fs.rm(path.join(dir,name),{recursive:true,force:true});
          if(existed) await fs.rename(path.join(staging,"previous",name),path.join(dir,name));
        }
        for(const folder of createdDirs.reverse()) await fs.rmdir(folder);
      } catch(rollbackError) {preserveStaging=true;throw new AggregateError([error,rollbackError],"安装失败，恢复文件保留于 "+staging);}
      throw error;
    }
    // One-time removal of the former versioned layout after successful install.
    if(!windows && !update) await fs.rm(path.join(dir,"current"),{force:true});
    if(!windows && !update) await fs.rm(path.join(dir,"releases"),{recursive:true,force:true});
    return {changed:changed.map(entry=>entry.name),extension,mcpLauncher,nativeLauncher,id,installDir:dir,config,configFile,migrated:changed.some(item=>item.name==="mcp.sh")};
  } finally {
    if(!update) await fs.rm(hostTemp,{force:true});
    if(!preserveStaging) await fs.rm(staging,{recursive:true,force:true});
  }
}
