export const maxFrameBytes = 900 * 1024; // 发往 Chrome 的请求，低于其 1MiB 上限。
export const maxResponseFrameBytes = 8 * 1024 * 1024; // Chrome 返回本地，再转给 MCP。

// Chrome Native Messaging 使用四字节本机长度头，macOS 的长度头为小端。
export function encodeFrame(message, limit = maxFrameBytes) {
  const body = Buffer.from(JSON.stringify(message));
  if (body.length > limit) throw new Error("消息超过当前方向的大小上限");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}

export function frameDecoder(onMessage, limit = maxFrameBytes) {
  let buffer = Buffer.alloc(0);
  return chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE();
      if (length > limit) throw new Error("消息超过当前方向的大小上限");
      if (buffer.length < length + 4) return;
      const body = buffer.subarray(4, length + 4);
      buffer = buffer.subarray(length + 4);
      onMessage(JSON.parse(body.toString("utf8")));
    }
  };
}
