import { build } from "esbuild";
import fs from "node:fs/promises";
import {build as buildUI} from "vite";
import { loadPackages } from "./package-loader.mjs";

const packages = await loadPackages("site-packages");
await fs.writeFile("extension/packages.generated.js", "export default " + JSON.stringify(packages, null, 2) + ";\n");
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
console.log("已加载 " + packages.length + " 个站点包，扩展构建到 dist/extension");

// 运行时依赖全部打包；分发及安装后无需源码目录、node_modules 或 nvm。
await fs.rm("dist/runtime",{recursive:true,force:true});
await build({outExtension:{".js":".mjs"},entryPoints:["src/mcp.mjs","src/native-host.mjs"],outdir:"dist/runtime",bundle:true,format:"esm",platform:"node",target:"node22",banner:{js:'import { createRequire as __bridgeCreateRequire } from "node:module"; const require = __bridgeCreateRequire(import.meta.url);'}});
await fs.copyFile(process.execPath,"dist/node",fs.constants.COPYFILE_FICLONE);
await fs.chmod("dist/node",0o700);
await fs.copyFile("scripts/install-host.mjs","dist/install.mjs");
await fs.writeFile("dist/install.sh",'#!/bin/sh\nset -eu\nbridge_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"\nexec "$bridge_dir/node" "$bridge_dir/install.mjs"\n',{mode:0o700});
await fs.chmod("dist/install.sh",0o700);
await fs.writeFile("dist/release.json",JSON.stringify({platform:process.platform,arch:process.arch,nodeVersion:process.version},null,2)+"\n");
console.log("分发包已生成到 dist，可直接运行 ./install.sh（"+process.platform+"/"+process.arch+"）");
