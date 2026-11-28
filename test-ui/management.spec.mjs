import { test, expect } from "@playwright/test";
import { createSiteStore } from "../extension/site-store.js";
import { createToolHandler } from "../extension/handlers.js";
import { createCloudSync } from "../extension/gist-sync.js";
async function setup(page) {
  const data = {
      uiPreferences: { theme: "dark", language: "zh-CN" },
      workspaces: [
        { id: "default", name: "默认工作空间" },
        { id: "team", name: "团队环境" },
      ],
      defaultWorkspaceId: "default",
      siteItems: [],
    },
    session = {
      bridgeStatus: "本地服务已连接",
      clientPresence: {
        count: 1,
        clients: [{ name: "Codex", versions: ["0.171.0"], sessionCount: 1 }],
      },
    },
    permissions = new Set();
  const storage = {
    local: {
      get: async () => structuredClone(data),
      set: async (value) => Object.assign(data, structuredClone(value)),
      remove: async (keys) => {
        for (const key of [].concat(keys)) delete data[key];
      },
    },
    session: {
      get: async () => structuredClone(session),
      set: async (value) => Object.assign(session, structuredClone(value)),
      remove: async (keys) => {
        for (const key of [].concat(keys)) delete session[key];
      },
    },
  };
  const api = {
    storage,
    permissions: {
      contains: async (p) =>
        p.origins ? true : p.permissions.every((p) => permissions.has(p)),
      request: async (p) => {
        for (const key of p.permissions || []) permissions.add(key);
        return true;
      },
      remove: async (p) => {
        for (const key of p.permissions || []) permissions.delete(key);
        return true;
      },
    },
    runtime: {
      getURL: (p) => "chrome-extension://fixture/" + p,
      getManifest: () => ({ version: "0.28.0" }),
    },
    tabs: { query: async () => [], create: async () => ({ id: 1 }) },
  };
  globalThis.chrome = api;
  const store = createSiteStore(() => api, []);
  const group = await store.saveGroup({ name: "LCRJ", workspaceId: "default" });
  await store.upsert({
    id: "s",
    name: "本地 Nacos",
    baseUrl: "https://nacos.test/nacos",
    workspaceId: "default",
    groupId: group.id,
    enabled: true,
    allowWrite: false,
  });
  await store.saveTool("s", 1, undefined, {
    name: "list_configs",
    description: "查询配置列表",
    inputSchema: { type: "object", properties: {} },
    request: { method: "GET", path: "/v1/cs/configs" },
    response: { format: "json" },
    enabled: true,
  });
  await store.saveWorkspace({ id: "team", name: "团队环境" });
  const handle = createToolHandler(
      [],
      () => ({
        stop: async () => {},
        start: async () => ({ active: true }),
        list: async () => ({ requests: [] }),
      }),
      undefined,
      store,
    ),
    cloud = createCloudSync(api, store);
  await page.exposeFunction("__bridge", async (msg) => {
    try {
      if (msg.action === "manage")
        return { ok: true, result: await handle("manage", msg.params) };
      if (msg.action === "cloud_sync")
        return {
          ok: true,
          result: await cloud(msg.operation, msg.params || {}),
        };
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  await page.exposeFunction("__storage", async (area, method, value) =>
    storage[area][method](value),
  );
  await page.exposeFunction("__permission", async (method, value) =>
    api.permissions[method](value),
  );
  await page.addInitScript(() => {
    window.chrome = {
      runtime: {
        sendMessage: (msg) => window.__bridge(msg),
        getManifest: () => ({ version: "0.28.0" }),
      },
      storage: {
        local: {
          get: (keys) => window.__storage("local", "get", keys),
          set: (value) => window.__storage("local", "set", value),
        },
        session: { get: (keys) => window.__storage("session", "get", keys) },
        onChanged: { addListener() {}, removeListener() {} },
      },
      permissions: {
        contains: (value) => window.__permission("contains", value),
        request: (value) => window.__permission("request", value),
        remove: (value) => window.__permission("remove", value),
      },
    };
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/options.html#sites");
  await expect(
    page.getByRole("heading", { name: "站点管理", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "LCRJ", exact: true }),
  ).toBeVisible();
  return { data, store, api, errors };
}
test("Vue management navigates directories, edits tools and uses real backend validation", async ({
  page,
}) => {
  const h = await setup(page);
  await page.getByRole("heading", { name: "LCRJ", exact: true }).click();
  await page.getByRole("heading", { name: "本地 Nacos", exact: true }).click();
  await expect(page.getByRole("tab", { name: "MCP 工具 1" })).toBeVisible();
  await page.getByText("list_configs", { exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "list_configs" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "基本信息", exact: true }).click();
  await page.getByLabel("站点名称", { exact: true }).fill("Nacos renamed");
  await page.getByRole("button", { name: "保存基本信息" }).click();
  await expect(
    page.getByRole("heading", { name: "Nacos renamed" }),
  ).toBeVisible();
  expect(h.data.siteItems.find((s) => s.id === "s").name).toBe("Nacos renamed");
  await page.screenshot({
    path: "/tmp/sitebridge-vue-preview.png",
    fullPage: true,
  });
  expect(h.errors).toEqual([]);
});
test("Element Plus dialogs cancel cleanly, workspace creation is isolated and theme/language remain reactive", async ({
  page,
}) => {
  const h = await setup(page);
  await page.getByRole("menuitem", { name: "工作空间", exact: true }).click();
  await page.getByRole("button", { name: "新建工作空间" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "新建工作空间" }).click();
  await page.getByRole("dialog").getByLabel("工作空间名称").fill("新空间");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "保存", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "新空间", exact: true }),
  ).toBeVisible();
  expect(h.data.workspaces.some((s) => s.name === "新空间")).toBe(true);
  await page
    .getByRole("combobox", { name: "主题" })
    .locator('xpath=ancestor::div[contains(@class,"el-select__wrapper")]')
    .click();
  await page.getByRole("option", { name: "浅色", exact: true }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page
    .getByRole("combobox", { name: "语言" })
    .locator('xpath=ancestor::div[contains(@class,"el-select__wrapper")]')
    .click();
  await page.getByRole("option", { name: "English", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Workspace", exact: true }),
  ).toBeVisible();
  expect(h.errors).toEqual([]);
});
test("subscription tabs remain usable after cancel, and global permissions are reusable Element switches", async ({
  page,
}) => {
  const h = await setup(page);
  await page.getByRole("menuitem", { name: "分享", exact: true }).click();
  await page.getByRole("tab", { name: "我的订阅" }).click();
  await page.getByRole("button", { name: "添加订阅" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await page.getByRole("tab", { name: "我的分享" }).click();
  await page.getByRole("tab", { name: "我的订阅" }).click();
  await expect(page.getByRole("button", { name: "添加订阅" })).toBeEnabled();
  await page.getByRole("menuitem", { name: "设置", exact: true }).click();
  await page
    .getByRole("switch", { name: "允许检索浏览器书签" })
    .locator("..")
    .click();
  await expect(
    page.getByRole("switch", { name: "允许检索浏览器书签" }),
  ).toBeChecked();
  expect(h.errors).toEqual([]);
});
test("JSON export preview uses tree and table without losing nested sites", async ({
  page,
}) => {
  const h = await setup(page);
  await page.getByRole("button", { name: "导出", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("本地 Nacos", { exact: true })).toBeVisible();
  await dialog.getByText("本地 Nacos", { exact: true }).click();
  await expect(dialog.getByText("list_configs", { exact: true })).toBeVisible();
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "导出", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("sitebridge.export.json");
  expect(h.errors).toEqual([]);
});

test("tool edits preserve JSON Schema and request hooks independently", async ({
  page,
}) => {
  const h = await setup(page);
  await page.getByRole("heading", { name: "LCRJ", exact: true }).click();
  await page.getByRole("heading", { name: "本地 Nacos", exact: true }).click();
  await page.getByText("list_configs", { exact: true }).click();
  await page.getByLabel("备注", { exact: true }).fill("Browser verified");
  await page.getByRole("button", { name: "钩子配置" }).click();
  await page
    .getByRole("textbox", { name: "请求前钩子", exact: true })
    .fill("function beforeRequest(request, context) { return request; }");
  await page.getByRole("button", { name: "保存工具", exact: true }).click();
  await expect(page.getByText("已保存", { exact: true })).toBeVisible();
  const config = (await h.store.loadAll()).configsByWorkspace.default.s;
  expect(config.tools[0].notes).toBe("Browser verified");
  expect(config.tools[0].hooks.beforeRequest.code).toContain("return request");
  expect(config.tools[0].inputSchema).toEqual({
    type: "object",
    properties: {},
  });
  expect(h.errors).toEqual([]);
});
