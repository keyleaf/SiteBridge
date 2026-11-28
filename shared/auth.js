import { z } from "zod";
const headerName = z.string().min(1).max(128).regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/);
export const authSchema = z.object({
  kind: z.literal("token"),
  source: z.discriminatedUnion("type", [
    z.object({ type: z.literal("fixed") }).strict(),
    z.object({ type: z.literal("storage"), area: z.enum(["localStorage", "sessionStorage", "auto"]),
      key: z.string().min(1).max(256), match: z.enum(["exact", "pattern"]).default("exact"),
      valueType: z.enum(["raw", "json"]).default("raw"),
      field: z.string().max(256).default("") }).strict(),
    z.object({ type: z.literal("capture"), headerName, stripPrefix: z.string().max(128).regex(/^[^\r\n]*$/).default("") }).strict(),
  ]),
  target: z.object({ type: z.enum(["header", "query"]), name: z.string().min(1).max(128), prefix: z.string().max(128).regex(/^[^\r\n]*$/).default("") }).strict(),
}).strict();
export function normalizeAuth(auth) {
  if (auth?.kind === "token" && auth.source?.type === "storage") {
    const { rawKey, ...source } = auth.source;
    if (source.valueType === "auto") source.valueType = source.field ? "json" : "raw";
    return { ...auth, source };
  }
  if (auth?.kind !== "browser-storage-query-token") return auth;
  const { kind, keyPattern, field, rawKey, queryParameter, ...rest } = auth;
  if (Object.keys(rest).length) throw new Error("认证配置含不支持的字段");
  return { kind: "token", source: { type: "storage", area: "auto", key: keyPattern, match: "pattern", valueType: field ? "json" : "raw", field }, target: { type: "query", name: queryParameter, prefix: "" } };
}
export function validateAuth(auth) {
  if (!auth) return;
  const { source, target } = auth;
  if (source.type === "storage") {
    if (source.match === "pattern") new RegExp(source.key, "i");
    if (source.valueType === "json" && !source.field.trim()) throw new Error("请填写 Token 的 JSON 字段路径");
    if (source.field && !/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(source.field)) throw new Error("JSON 字段路径格式无效");
  }
  if (target.type === "header") {
    headerName.parse(target.name);
    if (/^(?:cookie|host|origin|referer|connection|content-length|content-type|proxy-.*|sec-.*)$/i.test(target.name)) throw new Error("不能用 Token 配置覆盖该请求头");
  } else if (!/^[a-zA-Z][a-zA-Z0-9_.-]*$/.test(target.name)) throw new Error("查询参数名称格式无效");
}
export const fixedTokenSchema = z.string().trim().min(1).max(8192).regex(/^[^\r\n\u0000]*$/);
