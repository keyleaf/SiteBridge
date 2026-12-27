import { build } from "esbuild";
import fs from "node:fs/promises";
import {build as buildUI} from "vite";

// The package bundles the Node executable running this build.
if (Number(process.versions.node.split(".")[0]) < 24) {
  throw new Error("构建 SiteBridge 需要 Node.js 24 或更高版本");
}

await fs.rm("dist/extension",{recursive:true,force:true});
await fs.mkdir("dist/extension", { recursive: true });
for (const file of ["manifest.json", "script-host.html", "script-sandbox.html"]) {
  await fs.copyFile("extension/" + file, "dist/extension/" + file);
}
const worker = await build({ entryPoints: ["extension/script-worker.js"], bundle: true, write: false, format: "iife", platform: "browser", target: "chrome120" });
await fs.writeFile("extension/script-worker.generated.js", "export default " + JSON.stringify(worker.outputFiles[0].text) + ";\n");
await build({
  entryPoints: ["extension/background.js", "extension/script-host.js", "extension/script-sandbox.js"],
  outdir: "dist/extension", bundle: true, format: "esm",
  platform: "browser", target: "chrome120",
});
await buildUI();
await fs.rename("dist/extension/index.html","dist/extension/options.html");
console.log("扩展构建到 dist/extension");

// 运行时依赖全部打包；分发及安装后无需源码目录、node_modules 或 nvm。
await fs.rm("dist/runtime",{recursive:true,force:true});
await build({outExtension:{".js":".mjs"},entryPoints:["src/mcp.mjs","src/native-host.mjs","src/windows-update-worker.mjs"],outdir:"dist/runtime",bundle:true,format:"esm",platform:"node",target:"node24",banner:{js:'import { createRequire as __bridgeCreateRequire } from "node:module"; const require = __bridgeCreateRequire(import.meta.url);'}});
const windows = process.platform === "win32";
if (windows && process.arch !== "x64") throw new Error("Windows 分发包需要 x64 Node.js");
const executable = windows ? "dist/node.exe" : "dist/node";
await fs.copyFile(process.execPath, executable, fs.constants.COPYFILE_FICLONE);
await build({entryPoints:["scripts/install-host.mjs"],outfile:"dist/install.mjs",bundle:true,format:"esm",platform:"node",target:"node24"});
if (windows) {
  await fs.writeFile("dist/install.cmd", [
    "@echo off", "setlocal DisableDelayedExpansion", "chcp 65001 >nul",
    '"%~dp0node.exe" "%~dp0install.mjs"',
    'set "status=%errorlevel%"',
    'if not "%status%"=="0" echo Installation failed. Close Chrome and MCP clients before retrying.',
    'if /i not "%~1"=="--no-pause" pause', 'exit /b %status%', ""
  ].join("\r\n"));
} else {
  await fs.chmod(executable,0o700);
  await fs.writeFile("dist/install.sh",'#!/bin/sh\nset -eu\nbridge_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"\nexec "$bridge_dir/node" "$bridge_dir/install.mjs"\n',{mode:0o700});
  await fs.chmod("dist/install.sh",0o700);
}
await fs.writeFile("dist/release.json",JSON.stringify({platform:process.platform,arch:process.arch,nodeVersion:process.version},null,2)+"\n");
console.log("分发包已生成到 dist，可直接运行 "+(windows?"install.cmd":"./install.sh")+"（"+process.platform+"/"+process.arch+"）");
