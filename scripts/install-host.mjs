import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installHost } from "./installer.mjs";
export * from "./installer.mjs";

async function main(){
  const here=path.dirname(fileURLToPath(import.meta.url));
  let releaseRoot;
  for(const candidate of [here,path.resolve(here,"../dist")]) {
    try {await fs.access(path.join(candidate,"release.json"));releaseRoot=candidate;break;}catch{}
  }
  if(!releaseRoot) throw new Error("未找到分发文件，请先执行 npm run build");
  const result=await installHost({releaseRoot});
  console.log("Native Host 已注册，扩展 ID："+result.id);
  console.log("请在 chrome://extensions 加载固定目录："+result.extension);
  console.log("MCP 启动命令："+result.mcpLauncher);
  if(process.platform==="win32") console.log("MCP 启动参数："+result.config.mcpServers["site-bridge"].args[0]);
  console.log("配置示例文件："+result.configFile);
  if(result.migrated) console.log("旧版升级：请将各 MCP 客户端的启动命令从 ~/.site-bridge/mcp.sh 改为 "+result.mcpLauncher+"，然后重连。");
  console.log("客户端配置：\n"+JSON.stringify(result.config,null,2));
  console.log("安装文件已独立复制，可移动或删除原分发目录。更新时重新安装，重载扩展并重连 MCP。安装目录直接更新，不保留历史运行副本。");
}
// Node resolves the entry module through symlinks, including macOS /var → /private/var.
if (process.argv[1] && await fs.realpath(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
