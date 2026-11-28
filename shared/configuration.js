import { z } from "zod";
import { createRegistry } from "./packages.js";

const overridesSchema = z.record(z.string(), z.object({
  tools: z.array(z.unknown()).optional(),
  guide: z.string().min(1).max(100000).optional(),
}).strict());

// 管理页与执行层使用同一校验，页面编辑只存为浏览器本地覆盖。
export function createConfiguredRegistry(definitions, input = {}) {
  const overrides = overridesSchema.parse(input);
  if (JSON.stringify(overrides).length > 250000) throw new Error("本地工具配置超过 250KB，请精简定义");
  const ids = new Set(definitions.map(pkg => pkg.id));
  for (const id of Object.keys(overrides)) if (!ids.has(id)) throw new Error("无法覆盖未安装的站点包 " + id);
  return createRegistry(definitions.map(pkg => ({ ...pkg, ...overrides[pkg.id] })));
}

export function updateTool(definitions, input, packageId, originalName, tool) {
  const registry = createConfiguredRegistry(definitions, input);
  const pkg = registry.packages.find(pkg => pkg.id === packageId);
  if (!pkg) throw new Error("站点包不存在");
  if (originalName && !pkg.tools.some(item => item.name === originalName)) throw new Error("工具已变更，请重新选择");
  if (pkg.tools.some(item => item.name === tool.name && item.name !== originalName)) throw new Error("工具名称已存在");
  const tools = originalName ? pkg.tools.map(item => item.name === originalName ? tool : item) : [...pkg.tools, tool];
  const next = { ...input, [packageId]: { ...input[packageId], tools } };
  createConfiguredRegistry(definitions, next);
  return next;
}
