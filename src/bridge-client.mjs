import {BridgeError} from "../shared/errors.js";
import net from "node:net";
import { socketPath, pipeKey } from "./paths.mjs";
import { encodeFrame, frameDecoder, maxResponseFrameBytes } from "./frames.mjs";

export function callBrowser(action, params = {}, client) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let settled = false;
    function finish(error, result) {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve(result);
    }
    socket.setTimeout(30000, () => finish(new BridgeError("BRIDGE_TIMEOUT","浏览器响应超时，请检查扩展连接",{phase:"transport",outcome:"unknown",nextAction:"先核对保存或业务执行结果，不盲目重试"})));
    socket.on("connect", () => socket.write(encodeFrame({ action, params, client, pipeKey })));
    const decode = frameDecoder(response => {
      if (response.error) finish(new BridgeError(response.errorDetails?.code||"TOOL_ERROR",response.errorDetails?.message||response.error,response.errorDetails||{}));
      else finish(null, response.result);
    }, maxResponseFrameBytes);
    socket.on("data", chunk => {
      try { decode(chunk); }
      catch { finish(new Error("本地桥接响应无效")); }
    });
    socket.on("error", () => finish(new BridgeError("BRIDGE_DISCONNECTED","扩展尚未连接，请安装 Native Host 后点击扩展中的重新连接",{phase:"transport",outcome:"not_executed"})));
    socket.on("close", () => {
      if (!settled) finish(new BridgeError("BRIDGE_DISCONNECTED","Chrome 连接已断开",{phase:"transport",outcome:"unknown"}));
    });
  });
}
