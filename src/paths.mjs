import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

export const hostName = "com.chrome_mcp_bridge.host";
export const runtimeDir = process.env.CHROME_MCP_BRIDGE_DIR || path.join(os.homedir(), ".site-bridge");
export const windows = process.platform === "win32";

export function bridgeEndpoint(directory, key) {
  if (key === undefined) return path.join(directory, "bridge.sock");
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error("本地桥接配置无效，请重新安装 SiteBridge");
  const id = createHash("sha256").update(key).digest("hex");
  return String.raw`\\.\pipe\SiteBridge-${id}`;
}

// Pipe names are visible outside the user profile. Keep the actual key out of the name.
export const pipeKey = windows ? readFileSync(path.join(runtimeDir, "config", "pipe.key"), "utf8") : undefined;
export const socketPath = bridgeEndpoint(runtimeDir, pipeKey);
