import { parseToolArguments } from "./input-schema.js";
import { z } from "zod";
import { authSchema, normalizeAuth, validateAuth } from "./auth.js";
import { toolSchema, toolInputSchema, validateToolDefinition } from "./tool-schema.js";
import { explorationTools } from "./exploration.js";
import { managementTools } from "./management-tools.js";

// Remove obsolete verification-only clauses; retain usage requirements and limitations.
export function cleanToolNotes(notes) {
  if (typeof notes !== "string") return notes;
  const verificationOnly = /^(?:(?:当前|该工具|此工具|本工具|工具|接口|浏览器端|浏览器|Bridge|MCP|端到端|调用|请求|所有工具|均|但|且|仍|在此环境|实际|\s)*)?(?:(?:尚未|未经|未完成|未通过|未在此环境|未)(?:.*(?:实测|验证|实际调用|端到端))|待验证|待实测)$/i;
  const clauses = notes.split(/[，,。；;\n]+/).map(text => text.trim()).filter(Boolean);
  const kept = clauses.filter(text => !verificationOnly.test(text));
  return kept.length === clauses.length ? notes : kept.join("；");
}
const reserved = new Set([...explorationTools, ...managementTools].map(tool => tool.name));
export const siteToolSchema = z.preprocess(input => {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const { annotations, ...tool } = input;
  return tool;
}, toolSchema.extend({
  enabled: z.boolean().default(true),
  notes: z.string().max(4000).optional(),
  pendingVerification: z.boolean().optional(),
}).transform(({ pendingVerification, ...tool }) => tool));
const draftSchema = z.object({ tools: z.array(siteToolSchema).max(5000), guide: z.string().max(100000), summary: z.string().max(2000), createdAt: z.string() }).strict();
const configSchema = z.object({
  schemaVersion: z.literal(1), revision: z.number().int().positive(),
  guide: z.string().max(100000), tools: z.array(siteToolSchema).max(5000), auth: authSchema.nullable(),
  source: z.object({ kind: z.enum(["legacy", "manual"]), packageId: z.string().optional(), packageVersion: z.string().optional() }).strict(),
  updatedAt: z.string(), draft: draftSchema.optional(),
}).strict();
export function validateSiteConfig(input) {
  const { analysis, requestMode, history, ...current } = input;
  const config = configSchema.parse({ ...current, auth: normalizeAuth(current.auth) });
  validateAuth(config.auth);
  if (JSON.stringify(config).length > 4 * 1024 * 1024) throw new Error("本站点配置超过 4MiB，请精简工具或说明");
  for (const list of [config.tools, config.draft?.tools || []]) {
    const names = new Set(), publicNames = new Set();
    for (const tool of list) {
      if (reserved.has(tool.name) || names.has(tool.name)) throw new Error("工具名称重复或与内置工具冲突：" + tool.name);
      names.add(tool.name);
      const externalName = publicToolName("validation", tool.name);
      if (publicNames.has(externalName)) throw new Error("工具标识冲突，请调整工具名称");
      publicNames.add(externalName);
      validateToolDefinition(tool, config.auth);
    }
  }
  return config;
}
export function newSiteConfig(seed = {}) {
  const now = new Date().toISOString();
  return validateSiteConfig({ schemaVersion: 1, revision: 1,
    guide: "", tools: [], auth: null, source: { kind: "manual" }, updatedAt: now, ...seed });
}
export function publicToolName(siteId, name) {
  // 只使用站点 ID 隔离工具；UUID 去掉连字符，最大工具名长度为 64。
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  const id = uuid.test(siteId) ? siteId.replaceAll("-", "") : siteId;
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,32}$/.test(id)) throw new Error("站点 ID 格式无效");
  let hash = 2166136261;
  for (const char of name) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return "s_" + id + "_" + name.slice(0, 20) + "_" + hash.toString(16).padStart(8, "0");
}
export function describeSiteTool(site, config, tool) {
  return {
    name: publicToolName(site.id, tool.name), description: "[" + site.name + "] " + tool.description,
    inputSchema: toolInputSchema(tool),
  };
}
export function parseSiteTool(tool, args) {
  return parseToolArguments(tool.inputSchema,args);
}
