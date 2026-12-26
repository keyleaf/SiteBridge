import net from "node:net";
import { socketPath, pipeKey } from "./paths.mjs";
import { encodeFrame, frameDecoder } from "./frames.mjs";

// A dedicated local connection represents the lifetime of one initialized MCP session.
export function registerClientPresence(info, { path = socketPath, retryMs = 1500 } = {}) {
  let socket, timer, stopped = false;
  function connect() {
    if (stopped) return;
    const current = net.createConnection(path); socket = current;
    current.unref();
    current.on("connect", () => {
      try { current.write(encodeFrame({pipeKey,action:"register_client",params:{name:info?.name,title:info?.title,version:info?.version}})); }
      catch { current.destroy(); }
    });
    const decode = frameDecoder(response => { if (response.error) current.destroy(); });
    current.on("data", chunk => { try { decode(chunk); } catch { current.destroy(); } });
    current.on("error", () => current.destroy());
    current.on("close", () => {
      if (socket === current) socket = undefined;
      if (!stopped) { timer = setTimeout(connect, retryMs); timer.unref(); }
    });
  }
  connect();
  return () => { stopped = true; clearTimeout(timer); socket?.destroy(); };
}

export function clientPresenceSummary(entries) {
  const apps = new Map();
  for (const [id, item] of entries) {
    const key = item.name ? item.name.toLowerCase() : id;
    if (!apps.has(key)) apps.set(key, {name:item.title || item.name || "未知客户端",versions:new Set(),sessionCount:0});
    const app = apps.get(key); app.sessionCount++;
    if (item.version) app.versions.add(item.version);
  }
  const clients = [...apps.values()].map(app => ({...app,versions:[...app.versions].sort()})).sort((a,b)=>a.name.localeCompare(b.name));
  return {count:clients.length,sessionCount:entries.size,clients};
}
