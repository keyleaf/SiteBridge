import os from "node:os";
import path from "node:path";

export const hostName = "com.chrome_mcp_bridge.host";
export const runtimeDir = process.env.CHROME_MCP_BRIDGE_DIR || path.join(os.homedir(), ".site-bridge");
export const socketPath = path.join(runtimeDir, "bridge.sock");
