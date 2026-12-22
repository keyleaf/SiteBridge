import test from "node:test";
import assert from "node:assert/strict";
import { toolSchema, validateToolDefinition } from "../shared/tool-schema.js";

test("站点工具允许根路径，仍拒绝越界路径", () => {
  const definition = {
    name: "homepage", description: "读取首页",
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    request: { method: "GET", path: "/" }, response: { format: "text" },
  };
  const tool = toolSchema.parse(definition);
  assert.doesNotThrow(() => validateToolDefinition(tool));
  for (const path of ["", "https://example.com/", "/../outside"]) {
    assert.throws(() => validateToolDefinition(toolSchema.parse({ ...definition, request: { method: "GET", path } })));
  }
});
