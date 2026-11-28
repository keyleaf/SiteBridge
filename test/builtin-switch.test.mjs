import test from "node:test";
import assert from "node:assert/strict";
import { createToolHandler } from "../extension/handlers.js";
import { builtinCatalog } from "../shared/builtin-system.js";

test("内置工具始终提供入口，历史停用记录不再隐藏或拦截工具", async t => {
  const data = { sites: [], disabledBuiltinTools: ["bridge_status", "save_site_tools"] };
  globalThis.chrome = { storage: { local: {
    get: async () => structuredClone(data), set: async value => Object.assign(data, structuredClone(value)),
  } } };
  t.after(() => { delete globalThis.chrome; });
  const handler = createToolHandler([]);
  const list = await handler("list_tools");
  assert(list.managementTools.some(tool => tool.name === "bridge_status"));
  assert(list.tools.some(tool => tool.name === "save_site_tools"));
  assert.equal((await handler("status")).connected, true);
  assert(builtinCatalog().every(item => item.active && !("enabled" in item.tool)));
  await assert.rejects(handler("manage", {operation:"set_builtin_enabled",name:"bridge_status",enabled:false}), /未知管理操作/);
  assert.equal((await handler("status")).connected, true);
});
