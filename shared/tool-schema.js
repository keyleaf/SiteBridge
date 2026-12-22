import { compileInputSchema } from "./input-schema.js";
import { z } from "zod";

const binding = z.union([
  z.object({ parameter: z.string().min(1) }).strict(),
  z.object({ value: z.json() }).strict(),
]);
const hookScript = z.object({ code: z.string().trim().min(1).max(60000), timeoutMs: z.number().int().min(100).max(12000).default(10000) }).strict();
const inputSchema = z.json().superRefine(schema => { compileInputSchema(schema); });
export const toolSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]*$/),
  description: z.string().min(1),
  inputSchema,
  hooks: z.object({ beforeRequest: hookScript.optional(), afterResponse: hookScript.optional() }).strict().optional(),
  execution: z.object({
    type: z.literal("javascript"), code: z.string().trim().min(1).max(60000),
    timeoutMs: z.number().int().min(100).max(12000).default(10000),
  }).strict().optional(),
  request: z.object({
    method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]),
    path: z.string().regex(/^\/[a-zA-Z0-9_/.{}-]*$/),
    query: z.record(z.string(), binding).default({}),
    body: z.union([binding, z.object({ fields: z.record(z.string(), binding) }).strict()]).optional(),
    contentType: z.enum(["application/json", "application/x-www-form-urlencoded", "text/plain"]).default("application/json"),
  }).strict().optional(),
  response: z.object({
    format: z.enum(["json", "text", "empty", "image", "file"]).default("json"),
    fields: z.record(z.string(), z.string().regex(/^[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)*$/)).default({}),
    equals: z.array(z.object({ path: z.string(), parameter: z.string() }).strict()).default([]),
  }).strict().optional(),
}).strict();

export function validateToolDefinition(tool, auth) {
  compileInputSchema(tool.inputSchema);
  if(["image","file"].includes(tool.response?.format) && tool.hooks?.afterResponse) throw new Error("图片响应不支持响应后钩子");
  if ("siteId" in (tool.inputSchema.properties||{})) throw new Error("siteId 由框架提供");
  const properties = tool.inputSchema.properties||{};
  if (tool.execution) {
    if (tool.hooks) throw new Error("脚本模式不使用 hooks；请在 main 中通过 ctx 自行处理");
    if (tool.request || tool.response) throw new Error("脚本模式不能同时配置 request/response");
    return;
  }
  if (!tool.request || !tool.response) throw new Error("请求模式必须配置 request 和 response");
  const body = tool.request.body;
  const bodyBindings = body ? ("parameter" in body || "value" in body ? [body] : Object.values(body.fields)) : [];
  for (const item of [...Object.values(tool.request.query), ...bodyBindings, ...tool.response.equals]) {
    if ("parameter" in item && !(item.parameter in properties)) throw new Error("引用了未定义参数 " + item.parameter);
  }
  if (["GET", "HEAD"].includes(tool.request.method) && body !== undefined) throw new Error("GET/HEAD 不能包含请求体");
  for (const match of tool.request.path.matchAll(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g)) {
    if (!(match[1] in properties) || !(tool.inputSchema.required||[]).includes(match[1])) {
      throw new Error("路径参数必须定义为必填参数");
    }
  }
  if (/[{}]/.test(tool.request.path.replace(/\{[a-zA-Z][a-zA-Z0-9_]*\}/g, ""))) throw new Error("路径参数格式无效");
  if (tool.request.path.split("/").some(part => part === "." || part === "..")) throw new Error("接口不能越出站点路径");
  if (auth?.target?.type === "query" && auth.target.name in tool.request.query) throw new Error("认证字段不能由工具参数覆盖");
}

export function toolInputSchema(tool) {
  // siteId is framework routing metadata, not a business-schema property.
  return structuredClone(tool.inputSchema);
}
