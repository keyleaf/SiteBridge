import { version as projectVersion } from "../shared/version.js";
import { test, expect } from "@playwright/test";
import { createSiteStore } from "../extension/site-store.js";
import { createToolHandler } from "../extension/handlers.js";
import { serializeTransferFile } from "../shared/transfer.js";
import { createCloudSync } from "../extension/gist-sync.js";
async function setup(page, cloudOptions = {}) {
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
  const store = createSiteStore(() => api);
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
      () => ({
        stop: async () => {},
        start: async () => ({ active: true }),
        list: async () => ({ requests: [] }),
      }),
      undefined,
      store,
    ),
    cloud = createCloudSync(api, store, cloudOptions);
  await page.exposeFunction("__bridge", async (msg) => {
    try {
      if (msg.action === "release_update" && cloudOptions.releaseUpdate)
        return cloudOptions.releaseUpdate(msg,data);
      if (msg.action === "reconnect" && cloudOptions.checkConnection)
        return cloudOptions.checkConnection(session);
      if (msg.action === "manage") {
        if (
          msg.params.operation === "workspace" &&
          cloudOptions.workspaceDelayMs
        )
          await new Promise((resolve) =>
            setTimeout(resolve, cloudOptions.workspaceDelayMs),
          );
        return { ok: true, result: await handle("manage", msg.params) };
      }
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
    const storageListeners = new Set();
    window.chrome = {
      runtime: {
        sendMessage: (msg) => window.__bridge(msg),
        getPlatformInfo: async () => ({ os: "mac" }),
        getManifest: () => ({ version: "0.28.0" }),
      },
      storage: {
        local: {
          get: (keys) => window.__storage("local", "get", keys),
          set: (value) => window.__storage("local", "set", value),
        },
        session: { get: (keys) => window.__storage("session", "get", keys) },
        onChanged: {
          addListener(fn) {
            storageListeners.add(fn);
          },
          removeListener(fn) {
            storageListeners.delete(fn);
          },
          __dispatch(changes, area) {
            for (const fn of storageListeners) fn(changes, area);
          },
        },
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
  await expect(page.getByRole("tab", { name: "基本信息", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: /^MCP 工具/ }).click();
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
  const footerButtons = page
    .getByRole("dialog")
    .locator(".el-dialog__footer .el-button");
  const cancelRect = await footerButtons.nth(0).boundingBox();
  const saveRect = await footerButtons.nth(1).boundingBox();
  expect(saveRect.x - cancelRect.x - cancelRect.width).toBeGreaterThanOrEqual(
    9,
  );
  await page.screenshot({
    path: "/tmp/sitebridge-dialog-button-spacing.png",
    animations: "disabled",
  });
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
    .getByRole("switch", { name: "主题", exact: true })
    .locator("..")
    .click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page.getByRole("button", { name: "语言", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "English", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: "/tmp/sitebridge-appearance-controls.png",
    animations: "disabled",
  });
  await page.getByRole("menuitem", { name: "English", exact: true }).click();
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
  await page.getByRole("tab", { name: /^MCP 工具/ }).click();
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

test("shared page heading stays anchored when switching sidebar menus", async ({
  page,
}) => {
  await setup(page);
  const top = (await page.locator("main h1").boundingBox()).y;
  const footerTop = (await page.locator(".app-footer").boundingBox()).y;
  for (const name of [
    "概览",
    "工作空间",
    "站点管理",
    "站点工具",
    "内置工具",
    "云同步",
    "分享",
    "设置",
  ]) {
    await page
      .getByRole("menuitem", { name: new RegExp("^" + name + "(?: \\d+)?$") })
      .click();
    await expect(page.locator("main h1")).toHaveText(name);
    await expect
      .poll(async () => (await page.locator("main h1").boundingBox()).y)
      .toBe(top);
    expect((await page.locator(".app-footer").boundingBox()).y).toBe(footerTop);
    await expect(page.locator(".app-footer")).toContainText(
      "SiteBridge · v" + projectVersion,
    );
  }
});

test("drag targets show quarter-half-quarter zones and support ordering and moving into a group", async ({
  page,
}) => {
  const h = await setup(page);
  await h.store.upsert({
    id: "outside",
    name: "Outside",
    allowWrite: false,
    baseUrl: "https://outside.test/",
    workspaceId: "default",
    enabled: false,
  });
  await page.reload();
  const source = page.locator(".directory-card").filter({
    has: page.getByRole("heading", { name: "Outside", exact: true }),
  });
  const target = page
    .locator(".directory-card")
    .filter({ has: page.getByRole("heading", { name: "LCRJ", exact: true }) });
  await expect(source).toBeVisible();
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await source.dispatchEvent("dragstart", { dataTransfer: transfer });
  let rect = await target.boundingBox();
  for (const [ratio, side] of [
    [0.1, "排在前面"],
    [0.5, "放入分组"],
    [0.9, "排在后面"],
  ]) {
    await target.dispatchEvent("dragover", {
      dataTransfer: transfer,
      clientX: rect.x + rect.width * ratio,
      clientY: rect.y + rect.height / 2,
    });
    await expect(target.locator(".drop-zone")).toHaveCount(3);
    expect(
      (await target.locator(".drop-zone").first().boundingBox()).height,
    ).toBeGreaterThan(rect.height - 16);
    await expect(
      target.locator(".drop-zone.is-active .drop-zone-emoji"),
    ).toHaveText(
      side === "排在前面" ? "👈" : side === "排在后面" ? "👉" : "👇",
    );
    await expect(target.locator(".drop-zone:not(.is-active)")).toHaveText([
      "",
      "",
    ]);
    await expect(target.locator(".drop-label")).toHaveText(side);
    const activeRect = await target
      .locator(".drop-zone.is-active")
      .boundingBox();
    const labelRect = await target.locator(".drop-label").boundingBox();
    expect(
      Math.abs(
        labelRect.x + labelRect.width / 2 - activeRect.x - activeRect.width / 2,
      ),
    ).toBeLessThan(1);
    expect(labelRect.y + labelRect.height).toBeLessThan(activeRect.y);
    const gridRect = await page.locator(".page-content > .cards").boundingBox();
    expect(labelRect.y).toBeGreaterThanOrEqual(gridRect.y + 4);
  }
  await page.screenshot({
    path: "/tmp/sitebridge-drag-zones.png",
    animations: "disabled",
  });
  await target.dispatchEvent("dragover", {
    dataTransfer: transfer,
    clientX: rect.x + rect.width * 0.1,
    clientY: rect.y + rect.height / 2,
  });
  await target.dispatchEvent("drop", { dataTransfer: transfer });
  await expect
    .poll(() => h.data.siteItems.filter((i) => !i.parentId).map((i) => i.id)[0])
    .toBe("outside");
  await expect(target.locator(".drop-zones")).toHaveCount(0);
  await page.setViewportSize({ width: 750, height: 1000 });
  await source.dispatchEvent("dragstart", { dataTransfer: transfer });
  rect = await target.boundingBox();
  for (const [ratio, side] of [
    [0.1, "排在前面"],
    [0.5, "放入分组"],
    [0.9, "排在后面"],
  ]) {
    await target.dispatchEvent("dragover", {
      dataTransfer: transfer,
      clientX: rect.x + rect.width / 2,
      clientY: rect.y + rect.height * ratio,
    });
    await expect(target.locator(".drop-zones-vertical")).toHaveCount(1);
    await expect(
      target.locator(".drop-zone.is-active .drop-zone-emoji"),
    ).toHaveText(
      side === "排在前面" ? "👈" : side === "排在后面" ? "👉" : "👇",
    );
    await expect(target.locator(".drop-zone:not(.is-active)")).toHaveText([
      "",
      "",
    ]);
    await expect(target.locator(".drop-label")).toHaveText(side);
    const activeRect = await target
      .locator(".drop-zone.is-active")
      .boundingBox();
    const labelRect = await target.locator(".drop-label").boundingBox();
    expect(
      Math.abs(
        labelRect.x + labelRect.width / 2 - activeRect.x - activeRect.width / 2,
      ),
    ).toBeLessThan(1);
    expect(labelRect.y + labelRect.height).toBeLessThan(activeRect.y);
    const gridRect = await page.locator(".page-content > .cards").boundingBox();
    expect(labelRect.y).toBeGreaterThanOrEqual(gridRect.y + 4);
  }
  await target.dispatchEvent("dragover", {
    dataTransfer: transfer,
    clientX: rect.x + rect.width / 2,
    clientY: rect.y + rect.height * 0.5,
  });
  await target.dispatchEvent("drop", { dataTransfer: transfer });
  await expect(source).toHaveCount(0);
  expect(h.data.siteItems.find((i) => i.id === "outside").parentId).toBe(
    h.data.siteItems.find((i) => i.name === "LCRJ").id,
  );
  expect(h.errors).toEqual([]);
});

test("folders open from card whitespace and keyboard, including nested folders", async ({
  page,
}) => {
  const h = await setup(page);
  const parent = h.data.siteItems.find((i) => i.name === "LCRJ");
  await h.store.saveGroup({
    name: "Nested",
    parentId: parent.id,
    workspaceId: "default",
  });
  await page.reload();
  const folder = page
    .locator(".directory-card")
    .filter({ has: page.getByRole("heading", { name: "LCRJ", exact: true }) });
  await folder.click({ position: { x: 15, y: 70 } });
  await expect(
    page.getByRole("heading", { name: "Nested", exact: true }),
  ).toBeVisible();
  await expect(page.locator("main h1")).toHaveText("站点管理");
  await page.getByRole("link", { name: "Nested", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".el-breadcrumb")).toContainText("Nested");
  await expect(page.locator(".directory-card")).toHaveCount(0);
  await page
    .locator(".el-breadcrumb a")
    .filter({ hasText: /^LCRJ$/ })
    .click();
  await expect(
    page.getByRole("heading", { name: "本地 Nacos", exact: true }),
  ).toBeVisible();
  expect(h.errors).toEqual([]);
});

test("long export tree names ellipsize without pushing counts outside the pane", async ({
  page,
}) => {
  const h = await setup(page);
  const name = "141 开发环境 Nacos ".repeat(5).trim();
  await h.store.renameSite({ siteId: "s", name });
  await page.reload();
  await page.getByRole("button", { name: "导出", exact: true }).click();
  const title = page.locator(".transfer-tree-name").filter({ hasText: name });
  await title.hover();
  await expect(page.getByRole("tooltip")).toHaveText(name);
  const metrics = await title.evaluate((el) => {
    const pane = el.closest(".transfer-pane"),
      count = el.parentElement.querySelector(".transfer-count");
    return {
      overflow: el.scrollWidth > el.clientWidth,
      ellipsis: getComputedStyle(el).textOverflow,
      countRight: count.getBoundingClientRect().right,
      paneRight: pane.getBoundingClientRect().right,
    };
  });
  expect(metrics.overflow).toBe(true);
  expect(metrics.ellipsis).toBe("ellipsis");
  expect(metrics.countRight).toBeLessThan(metrics.paneRight);
  await expect(title.locator("..").locator(".transfer-count")).toContainText(
    "1/1",
  );
  await page.screenshot({
    path: "/tmp/sitebridge-long-title.png",
    animations: "disabled",
  });
  expect(h.errors).toEqual([]);
});

test("export tool search stays fixed while the table scrolls", async ({
  page,
}) => {
  const h = await setup(page);
  for (let i = 0; i < 30; i++) {
    const config = (await h.store.loadAll()).configsByWorkspace.default.s;
    await h.store.saveTool("s", config.revision, undefined, {
      ...config.tools[0],
      name: "tool_" + i,
    });
  }
  await page.reload();
  await page.getByRole("button", { name: "导出", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByText("本地 Nacos", { exact: true })
    .click();
  const search = page.getByPlaceholder("搜索工具名称或说明");
  const before = await search.boundingBox();
  const scroller = page.locator(".transfer-tools-list .el-scrollbar__wrap");
  await scroller.evaluate((el) => {
    el.scrollTop = 400;
  });
  await expect
    .poll(() => scroller.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
  const after = await search.boundingBox();
  expect(after.y).toBe(before.y);
  await search.fill("tool_29");
  await expect(page.locator(".transfer-tools-list .el-table__row")).toHaveCount(
    1,
  );
  expect(h.errors).toEqual([]);
});

test("builtin tool details remain visible when scrolling to lower tools", async ({
  page,
}) => {
  const h = await setup(page);
  await page.getByRole("menuitem", { name: /^内置工具/ }).click();
  await page.getByText("bridge_status", { exact: true }).click();
  const panel = page.locator(".builtin-tool-detail");
  const headerTop = (await page.locator(".page-header").boundingBox()).y;
  const searchTop = (
    await page.getByPlaceholder("搜索工具名称或说明").boundingBox()
  ).y;
  await expect(
    panel.getByRole("heading", { name: "bridge_status", exact: true }),
  ).toBeVisible();
  await page.locator(".el-table__row").last().scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      page
        .locator(".tools-layout .el-scrollbar__wrap")
        .evaluate((el) => el.scrollTop),
    )
    .toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect((await page.locator(".page-header").boundingBox()).y).toBe(headerTop);
  expect(
    (await page.getByPlaceholder("搜索工具名称或说明").boundingBox()).y,
  ).toBe(searchTop);
  const rect = await panel.boundingBox();
  expect(rect.y).toBeGreaterThanOrEqual(0);
  expect(rect.y + rect.height).toBeLessThanOrEqual(1000);
  await expect(
    panel.getByRole("heading", { name: "bridge_status", exact: true }),
  ).toBeVisible();
  expect(h.errors).toEqual([]);
});

test("site tool lists scroll independently of header, search and detail editor", async ({
  page,
}) => {
  const h = await setup(page);
  for (let i = 0; i < 25; i++) {
    const config = (await h.store.loadAll()).configsByWorkspace.default.s;
    await h.store.saveTool("s", config.revision, undefined, {
      ...config.tools[0],
      name: "tool_" + i,
    });
  }
  await page.reload();
  await page.getByRole("menuitem", { name: /^站点工具/ }).click();
  const heading = await page.locator(".page-header").boundingBox();
  const search = page.getByPlaceholder("搜索工具名称或说明");
  const searchTop = (await search.boundingBox()).y;
  await page.locator(".el-table__row").last().scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect((await page.locator(".page-header").boundingBox()).y).toBe(heading.y);
  expect((await search.boundingBox()).y).toBe(searchTop);
  await page.getByRole("menuitem", { name: "站点管理", exact: true }).click();
  await page.getByRole("heading", { name: "LCRJ", exact: true }).click();
  await page.getByRole("heading", { name: "本地 Nacos", exact: true }).click();
  await page.getByRole("tab", { name: /^MCP 工具/ }).click();
  await page.getByText("list_configs", { exact: true }).click();
  const siteSearch = page.getByPlaceholder("搜索工具名称或说明");
  const siteSearchTop = (await siteSearch.boundingBox()).y;
  const tabTop = (
    await page
      .getByRole("tab", { name: "MCP 工具 26", exact: true })
      .boundingBox()
  ).y;
  await page
    .locator(".editor-layout .el-table__row")
    .last()
    .scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect((await siteSearch.boundingBox()).y).toBe(siteSearchTop);
  expect(
    (
      await page
        .getByRole("tab", { name: "MCP 工具 26", exact: true })
        .boundingBox()
    ).y,
  ).toBe(tabTop);
  const editor = page.locator(".tool-detail-panel");
  await expect(
    editor.getByRole("heading", { name: "list_configs", exact: true }),
  ).toBeInViewport();
  await editor.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(
    editor.getByRole("button", { name: "保存工具", exact: true }),
  ).toBeInViewport();
  await page.screenshot({
    path: "/tmp/sitebridge-content-scroll.png",
    animations: "disabled",
  });
  expect(h.errors).toEqual([]);
});

test("many directory and workspace cards retain full content height and scroll in their grid", async ({
  page,
}) => {
  const h = await setup(page);
  for (let i = 0; i < 16; i++) {
    await h.store.saveGroup({ name: "Folder " + i, workspaceId: "default" });
    await h.store.saveWorkspace({ name: "Workspace " + i });
  }
  await h.store.upsert({
    id: "long-card",
    name: "141 开发环境 Nacos ".repeat(3).trim(),
    baseUrl: "https://nacos.example.test/",
    workspaceId: "default",
    enabled: false,
    allowWrite: false,
  });
  await page.reload();
  for (const menu of ["站点管理", "工作空间"]) {
    await page.getByRole("menuitem", { name: menu, exact: true }).click();
    const cards = page.locator(".page-content > .cards");
    const metrics = await cards.evaluate((el) => ({
      scroll: el.scrollHeight,
      client: el.clientHeight,
      bodies: [...el.querySelectorAll(".el-card__body")].map((body) => ({
        scroll: body.scrollHeight,
        client: body.clientHeight,
        card: body.parentElement.getBoundingClientRect().height,
        body: body.getBoundingClientRect().height,
      })),
    }));
    expect(metrics.scroll).toBeGreaterThan(metrics.client);
    expect(new Set(metrics.bodies.map((body) => body.card)).size).toBe(1);
    for (const body of metrics.bodies) {
      expect(body.scroll).toBeLessThanOrEqual(body.client + 1);
      expect(body.body).toBeLessThanOrEqual(body.card);
    }
    await cards.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect
      .poll(() => cards.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await expect(page.locator(".page-header")).toBeInViewport();
    await expect(page.locator(".app-footer")).toBeInViewport();
    if (menu === "站点管理")
      await page.screenshot({
        path: "/tmp/sitebridge-full-height-cards.png",
        animations: "disabled",
      });
  }
  expect(h.errors).toEqual([]);
});

test("real mouse drag uses a translucent DOM preview and removes it on drop", async ({
  page,
}) => {
  const h = await setup(page);
  await h.store.upsert({
    id: "outside",
    name: "Outside",
    baseUrl: "https://outside.test/",
    workspaceId: "default",
    enabled: false,
    allowWrite: false,
  });
  await page.reload();
  const source = page.locator(".directory-card").filter({
    has: page.getByRole("heading", { name: "Outside", exact: true }),
  });
  const target = page
    .locator(".directory-card")
    .filter({ has: page.getByRole("heading", { name: "LCRJ", exact: true }) });
  await source.hover();
  const a = await source.boundingBox(),
    b = await target.boundingBox();
  await page.mouse.move(a.x + 30, a.y + 30);
  await page.mouse.down();
  await page.mouse.move(a.x + 60, a.y + 60, { steps: 8 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  const preview = page.locator(".card-drag-preview");
  await expect(preview).toHaveCount(1);
  await expect(preview).toHaveText("Outside");
  const previewRect = await preview.boundingBox();
  expect(previewRect.height).toBeLessThan(80);
  expect(previewRect.width).toBeLessThanOrEqual(280);
  await expect(preview.locator(".card-drag-preview-content")).toHaveCSS(
    "opacity",
    "0.7",
  );
  await expect(preview).toHaveCSS("opacity", "1");
  await expect(preview).toHaveCSS("pointer-events", "none");
  await expect(
    target.locator(".drop-zone.is-active .drop-zone-emoji"),
  ).toHaveText("👇");
  await expect
    .poll(
      async () =>
        (await preview.evaluate((el) => getComputedStyle(el).borderColor)) ===
        (await target.evaluate((el) => getComputedStyle(el).borderColor)),
    )
    .toBe(true);
  await page.screenshot({
    path: "/tmp/sitebridge-real-drag-preview.png",
    animations: "disabled",
  });
  await page.mouse.up();
  await expect(preview).toHaveCount(0);
  await expect(source).toHaveCount(0);
  expect(h.errors).toEqual([]);
});

test("card titles and URLs show their complete text in quick tooltips", async ({
  page,
}) => {
  const h = await setup(page);
  const name = "Long site title ".repeat(4).trim();
  const url = "https://tooltip.example.test/" + "long-path/".repeat(12);
  await h.store.upsert({
    id: "tooltip",
    name,
    baseUrl: url,
    workspaceId: "default",
    enabled: false,
    allowWrite: false,
  });
  await page.reload();
  const card = page
    .locator(".directory-card")
    .filter({ has: page.getByRole("heading", { name, exact: true }) });
  await card.getByRole("heading", { name, exact: true }).hover();
  await expect(page.getByRole("tooltip")).toHaveText(name, { timeout: 1500 });
  await card.locator(".site-url a").hover();
  await expect(
    page
      .getByRole("tooltip")
      .filter({ hasText: "https://tooltip.example.test/" }),
  ).toHaveText(h.data.siteItems.find((i) => i.id === "tooltip").baseUrl, {
    timeout: 1500,
  });
  expect(h.errors).toEqual([]);
});

test("card copy button copies exact workspace/site coordinates without navigating", async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.__copiedText = text;
        },
      },
    }),
  );
  const h = await setup(page);
  await page.getByRole("heading", { name: "LCRJ", exact: true }).click();
  const originalUrl = page.url();
  const button = page.getByRole("button", {
    name: "复制 AI 定位信息",
    exact: true,
  });
  await expect(button).toBeVisible();
  await button.click();
  await expect(
    page.getByText("已复制 AI 定位信息", { exact: true }),
  ).toBeVisible();
  const first = await page.evaluate(() => window.__copiedText);
  expect(first).toContain('"workspaceId": "default"');
  expect(first).toContain('"siteId": "s"');
  expect(first).toContain("工作空间：默认工作空间");
  expect(first).toContain("本地 Nacos");
  expect(first).toContain("https://nacos.test/nacos");
  expect(page.url()).toBe(originalUrl);
  await h.store.upsert({
    id: "s",
    name: "Team Nacos",
    baseUrl: "https://team.test/nacos",
    workspaceId: "team",
    enabled: false,
    allowWrite: false,
  });
  await page.goto("/options.html#sites?workspaceId=team");
  await page.reload();
  await page
    .getByRole("button", { name: "复制 AI 定位信息", exact: true })
    .click();
  const second = await page.evaluate(() => window.__copiedText);
  expect(second).toContain('"workspaceId": "team"');
  expect(second).toContain('"siteId": "s"');
  expect(second).toContain("工作空间：团队环境");
  expect(second).toContain("Team Nacos");
  expect(second).not.toContain('"workspaceId": "default"');
  await page.screenshot({
    path: "/tmp/sitebridge-copy-location.png",
    animations: "disabled",
  });
  expect(h.errors).toEqual([]);
});

test("workspace switch preserves menus and resets only site/group detail routes", async ({
  page,
}) => {
  const h = await setup(page);
  await h.store.upsert({
    id: "s",
    name: "Team Site",
    baseUrl: "https://team.test/",
    workspaceId: "team",
    enabled: false,
    allowWrite: false,
  });
  await h.store.forWorkspace("team").saveTool("s", 1, undefined, {
    name: "team_status",
    description: "Team status",
    inputSchema: { type: "object", properties: {} },
    request: { method: "GET", path: "/status" },
    response: { format: "json" },
    enabled: true,
  });
  await page.reload();
  await page.getByRole("menuitem", { name: /^站点工具/ }).click();
  await expect(page.getByText("list_configs", { exact: true })).toBeVisible();
  await page.locator(".space-trigger").click();
  await page.getByRole("menuitem", { name: "团队环境", exact: true }).click();
  await expect(page.locator("main h1")).toHaveText("站点工具");
  await expect(page.getByText("team_status", { exact: true })).toBeVisible();
  await expect(page.getByText("list_configs", { exact: true })).toHaveCount(0);
  expect(page.url()).toContain("#tools?workspaceId=team");
  expect(h.data.defaultWorkspaceId).toBe("default");
  await page.getByRole("menuitem", { name: "设置", exact: true }).click();
  await page.locator(".space-trigger").click();
  await page.getByRole("menuitem", { name: /^默认工作空间/ }).click();
  await expect(page.locator("main h1")).toHaveText("设置");
  await page.getByRole("menuitem", { name: "站点管理", exact: true }).click();
  await page.getByRole("heading", { name: "LCRJ", exact: true }).click();
  await page.locator(".space-trigger").click();
  await page.getByRole("menuitem", { name: "团队环境", exact: true }).click();
  await expect(page.locator("main h1")).toHaveText("站点管理");
  await expect(
    page.getByRole("heading", { name: "Team Site", exact: true }),
  ).toBeVisible();
  expect(page.url()).toContain("#sites?workspaceId=team");
  expect(h.errors).toEqual([]);
});

test("breadcrumb subscription badge opens and locates its subscription", async ({
  page,
}) => {
  const h = await setup(page);
  h.data.subscriptions = {
    "sub-one": {
      id: "sub-one",
      gistId: "abc",
      name: "Team source",
      version: "v1",
      scope: {
        spaces: ["source"],
        groups: [],
        sites: [],
        tools: [],
        excludedSpaces: [],
      },
      source: {
        format: "site-bridge",
        version: 4,
        workspaces: [{ id: "source", name: "Source space" }],
        siteItems: [],
      },
      spaces: { source: { workspaceId: "default" } },
      updatedAt: new Date().toISOString(),
    },
  };
  h.data.subscriptions.offline = {
    ...h.data.subscriptions["sub-one"], id:"offline", gistId:"def", name:"Unavailable", spaces:{},
  };
  h.data.subscriptionStatus = {
    updates:{"sub-one":{gistId:"abc",version:"v1"}},
    missing:{offline:{gistId:"def",count:2}},
  };
  await page.reload();
  await expect(page.locator(".el-menu .subscription-dot")).toBeVisible();
  await page.getByRole("heading", { name: "LCRJ", exact: true }).click();
  await page.getByRole("heading", { name: "本地 Nacos", exact: true }).click();
  await page.locator(".el-breadcrumb .subscription-link").click();
  await expect(
    page.getByRole("tab", { name: "我的订阅", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  const record = page.locator("#subscription-sub-one");
  await expect(record).toContainText("Team source");
  await expect(page.locator(".subscription-dot.success")).toHaveCount(2);
  await expect(page.getByText("订阅源不可用",{exact:true})).toBeVisible();
  await expect(page.getByRole("tab", {name:"我的订阅"}).locator(".subscription-dot")).toBeVisible();
  await expect(record.getByRole("button", {name:"有更新"})).toBeVisible();
  await expect(record).toHaveClass(/subscription-highlight/);
  await expect(record).toBeInViewport();
  await expect(record).toBeFocused();
  expect(page.url()).toContain("#sharing/sub-one/subscriptions");
  h.data.subscriptions["sub-one"].version = "v2";
  await page.reload();
  await expect(record.getByRole("button", {name:"检查更新"})).toBeVisible();
  await expect(page.locator(".subscription-dot.warning")).toHaveCount(2);
  h.data.subscriptionStatus.missing = {};
  await page.evaluate(() => window.chrome.storage.onChanged.__dispatch({subscriptionStatus:{}}, "local"));
  await expect(page.locator(".subscription-dot")).toHaveCount(0);
  expect(h.errors).toEqual([]);
});

test("cancel subscription delete removes subscribed spaces and preserves independent local copies", async ({
  page,
}) => {
  const h = await setup(page);
  await h.store.upsert({
    id: "team-site",
    name: "Team service",
    baseUrl: "https://team.test/",
    workspaceId: "team",
    enabled: false,
    allowWrite: false,
  });
  h.data.subscriptions = {
    "sub-test": {
      id: "sub-test",
      gistId: "abc",
      name: "Source",
      version: "v1",
      scope: {
        spaces: ["source"],
        groups: [],
        sites: [],
        tools: [],
        excludedSpaces: [],
      },
      source: {
        format: "site-bridge",
        version: 4,
        workspaces: [{ id: "source", name: "Remote" }],
        siteItems: [],
      },
      spaces: { source: { workspaceId: "team" } },
      updatedAt: new Date().toISOString(),
    },
  };
  h.data.subscriptionStatus = {
    updates: {"sub-test": {gistId:"abc", version:"v1"}},
    missing: {"sub-test": {gistId:"abc", count:2}},
  };
  await page.goto("/options.html#sharing/sub-test/subscriptions");
  await page.reload();
  const record = page.locator("#subscription-sub-test");
  await expect(record.getByText("订阅源不可用")).toBeVisible();
  await expect(record.getByRole("button", {name:"检查更新"})).toBeEnabled();
  await expect(page.locator(".subscription-dot.warning")).toHaveCount(2);
  await page
    .getByRole("button", { name: "复制为本地内容", exact: true })
    .click();
  await expect.poll(() => h.data.workspaces.length).toBe(3);
  const copy = h.data.workspaces.find(
    (w) => !["default", "team"].includes(w.id),
  );
  expect(copy.name).toMatch(/^团队环境 · [a-f0-9]{6}$/);
  await page.getByRole("button", { name: "取消订阅", exact: true }).click();
  await page
    .getByRole("radio", { name: "删除订阅内容", exact: true })
    .locator("..")
    .click();
  await expect(
    page.getByRole("radio", { name: "删除订阅内容", exact: true }),
  ).toBeChecked();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "确认", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(h.data.subscriptions["sub-test"]).toBeUndefined();
  expect(h.data.workspaces.some((w) => w.id === "team")).toBe(false);
  expect(h.data.siteItems.some((i) => i.workspaceId === "team")).toBe(false);
  expect(h.data.workspaces.some((w) => w.id === copy.id)).toBe(true);
  expect(h.data.siteItems.some((i) => i.workspaceId === copy.id)).toBe(true);
  expect(h.data.workspaces.some((w) => w.id === "default")).toBe(true);
  expect(h.errors).toEqual([]);
});

test("missing remote share can be removed locally only after confirmation", async ({
  page,
}) => {
  const methods = [];
  const h = await setup(page, {
    fetcher: async (url, options = {}) => {
      methods.push(options.method || "GET");
      return Response.json({}, { status: 404 });
    },
  });
  h.data.cloudSync = {
    token: "fixture-token",
    account: "fixture",
    authMethod: "oauth",
    gistId: "def",
    shares: [{ id: "abc", name: "Old share", version: "v1" }],
  };
  await page.goto("/options.html#sharing");
  await page.reload();
  const message =
    "云端分享不存在或当前账号无权访问。是否仅移除本机分享记录？不会删除云端内容。";
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await page.getByRole("button", { name: "确认", exact: true }).click();
  await expect(page.getByText(message, { exact: true })).toBeVisible();
  const localConfirm = page
    .locator(".el-message-box")
    .filter({ hasText: message });
  await localConfirm.getByRole("button", { name: "取消", exact: true }).click();
  await expect(localConfirm).toHaveCount(0);
  expect(h.data.cloudSync.shares.length).toBe(1);
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await page.getByRole("button", { name: "确认", exact: true }).click();
  await expect(page.getByText(message, { exact: true })).toBeVisible();
  await localConfirm.getByRole("button", { name: "确认", exact: true }).click();
  await expect(
    page.getByText("本机分享记录已移除", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Old share", { exact: true })).toHaveCount(0);
  expect(h.data.cloudSync.shares.length).toBe(0);
  expect(methods).toEqual(["GET", "GET"]);
  expect(h.errors).toEqual([]);
});

test("tree select-all controls all tools and reflects partial tool selection", async ({
  page,
}) => {
  const h = await setup(page);
  const config = (await h.store.loadAll()).configsByWorkspace.default.s;
  await h.store.saveTool("s", config.revision, undefined, {
    ...config.tools[0],
    name: "get_config",
  });
  await page.reload();
  await page.getByRole("button", { name: "导出", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const all = dialog.getByRole("checkbox", { name: "全选内容", exact: true });
  await expect(all).toBeChecked();
  await all.locator("..").click();
  await expect(all).not.toBeChecked();
  await dialog.getByText("本地 Nacos", { exact: true }).click();
  const one = dialog.getByRole("checkbox", {
      name: "list_configs",
      exact: true,
    }),
    two = dialog.getByRole("checkbox", { name: "get_config", exact: true });
  await expect(one).not.toBeChecked();
  await expect(two).not.toBeChecked();
  await one.locator("..").click();
  await expect(all).toHaveJSProperty("indeterminate", true);
  await all.locator("..").click();
  await expect(all).toBeChecked();
  await expect(one).toBeChecked();
  await expect(two).toBeChecked();
  await all.locator("..").click();
  await expect(one).not.toBeChecked();
  await expect(two).not.toBeChecked();
  await expect(all).toHaveJSProperty("indeterminate", false);
  expect(h.errors).toEqual([]);
});

test("new subscription updates the workspace picker before slow tool refresh and external changes stay in sync", async ({
  page,
}) => {
  const share = serializeTransferFile(
    {
      workspaces: [{ id: "source", name: "New subscribed space" }],
      groups: [],
      sites: [],
    },
    { kind: "share", name: "Team source", shareInfo: {
      description: "Shared configuration",
      history: [{id:crypto.randomUUID(),publishedAt:Date.now(),notes:"Added tools"}],
    } },
  );
  const h = await setup(page, {
    workspaceDelayMs: 1000,
    fetcher: async () =>
      Response.json({
        id: "abc",
        history: [{ version: "v1" }],
        files: { "sitebridge.share.json": { content: JSON.stringify(share) } },
      }),
  });
  await page.getByRole("menuitem", { name: "分享", exact: true }).click();
  await page.getByRole("tab", { name: "我的订阅", exact: true }).click();
  await page.getByRole("button", { name: "添加订阅", exact: true }).click();
  await page.getByLabel("订阅名称", { exact: true }).fill("Team subscription");
  await page
    .getByLabel("分享链接", { exact: true })
    .fill("https://gist.github.com/abc");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "选择订阅内容", exact: true })
    .click();
  await expect(page.getByText("Shared configuration")).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "确认订阅范围", exact: true })
    .click();
  await expect(page.getByText("Added tools")).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "应用更新", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.locator(".space-trigger").click();
  await expect(
    page.getByRole("menuitem", {
      name: "New subscribed space 订阅",
      exact: true,
    }),
  ).toBeVisible({ timeout: 600 });
  expect(h.data.defaultWorkspaceId).toBe("default");
  await page.keyboard.press("Escape");
  await page.getByRole("button", {name:"更新记录"}).click();
  const history = page.getByRole("dialog", {name:"更新记录"});
  await expect(history.getByText("Added tools")).toBeVisible();
  await expect(history.getByText("Shared configuration")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(history).toBeHidden();
  h.data.workspaces.push({ id: "external", name: "External workspace" });
  await page.evaluate(() =>
    chrome.storage.onChanged.__dispatch({ workspaces: {} }, "local"),
  );
  await page.locator(".space-trigger").click();
  await expect(
    page.getByRole("menuitem", { name: "External workspace", exact: true }),
  ).toBeVisible({ timeout: 600 });
  expect(h.errors).toEqual([]);
});

test("Chinese and English keep the shared frame and navigation metrics stable", async ({
  page,
}) => {
  const h = await setup(page);
  const metrics = () =>
    page.evaluate(() => {
      const box = (selector) => {
        const r = document.querySelector(selector).getBoundingClientRect();
        return { y: r.y, height: r.height };
      };
      return {
        header: box(".page-header"),
        heading: box("main h1"),
        content: box(".app-business"),
        footer: box(".app-footer"),
        menu: box(".el-menu-item"),
        font: getComputedStyle(document.querySelector(".el-button")).fontFamily,
        bodyFont: getComputedStyle(document.body).fontFamily,
      };
    });
  const before = await metrics();
  expect(before.font).toBe(before.bodyFont);
  await page.locator(".theme-toggle").hover();
  await expect(page.getByRole("tooltip", { name: "切换到浅色" })).toBeVisible();
  await page.locator(".language-trigger").hover();
  await expect(page.getByRole("tooltip", { name: "语言" })).toBeVisible();
  await page.getByRole("button", { name: "语言", exact: true }).click();
  await page.getByRole("menuitem", { name: "English", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  expect(await metrics()).toEqual(before);
  await page.getByRole("button", { name: "Language", exact: true }).click();
  await page.getByRole("menuitem", { name: "中文", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  expect(await metrics()).toEqual(before);
  expect(h.errors).toEqual([]);
});

test("workspace divider stays fixed for Chinese and English names with and without badges", async ({
  page,
}) => {
  const h = await setup(page);
  await h.store.saveWorkspace({ id: "team", name: "test1" });
  await page.reload();
  const metrics = () =>
    page.evaluate(() => {
      const r = document
        .querySelector(".sidebar-bottom")
        .getBoundingClientRect();
      const b = document
        .querySelector(".space-trigger")
        .getBoundingClientRect();
      return { top: r.y, height: r.height, buttonHeight: b.height };
    });
  const before = await metrics();
  await page.locator(".space-trigger").click();
  await page.getByRole("menuitem", { name: "test1", exact: true }).click();
  await expect(page.locator(".space-trigger")).toContainText("test1");
  expect(await metrics()).toEqual(before);
  await page.locator(".space-trigger").click();
  await page.getByRole("menuitem", { name: /^默认工作空间/ }).click();
  await expect(page.locator(".space-trigger")).toContainText("AI");
  expect(await metrics()).toEqual(before);
  expect(h.errors).toEqual([]);
});

test("workspace cards share site card navigation and copy interactions", async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.__copiedText = text;
        },
      },
    }),
  );
  const h = await setup(page);
  await page.getByRole("menuitem", { name: "工作空间", exact: true }).click();
  const card = page.locator(".directory-card").filter({
    has: page.getByRole("heading", { name: "默认工作空间", exact: true }),
  });
  await expect(card.locator(".workspace-statistics")).toContainText("1 站点");
  await expect(card.locator(".workspace-statistics")).toContainText("1 分组");
  await expect(card.locator(".workspace-statistics")).toContainText("1 工具");
  const url = page.url();
  await card
    .getByRole("button", { name: "复制 AI 定位信息", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.__copiedText))
    .toContain('"workspaceId": "default"');
  expect(page.url()).toBe(url);
  await card.getByRole("button", { name: "更多操作", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "设为 AI 默认空间", exact: true }),
  ).toHaveClass(/is-disabled/);
  expect(page.url()).toBe(url);
  await page.keyboard.press("Escape");
  await card.click({ position: { x: 20, y: 130 } });
  await expect(page.locator("main h1")).toHaveText("站点管理");
  await page.getByRole("menuitem", { name: "工作空间", exact: true }).click();
  const team = page.locator(".directory-card").filter({
    has: page.getByRole("heading", { name: "团队环境", exact: true }),
  });
  await team.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("main h1")).toHaveText("站点管理");
  expect(page.url()).toContain("workspaceId=team");
  expect(h.data.defaultWorkspaceId).toBe("default");
  expect(h.errors).toEqual([]);
});

test("workspace cards reorder before and after, persist and update the switcher", async ({
  page,
}) => {
  const h = await setup(page);
  await page.getByRole("menuitem", { name: "工作空间", exact: true }).click();
  const cards = page.locator(".directory-card");
  const source = cards.filter({
    has: page.getByRole("heading", { name: "团队环境", exact: true }),
  });
  const target = cards.filter({
    has: page.getByRole("heading", { name: "默认工作空间", exact: true }),
  });
  let dt = await page.evaluateHandle(() => new DataTransfer());
  await source.dispatchEvent("dragstart", { dataTransfer: dt });
  const rect = await target.boundingBox();
  await target.dispatchEvent("dragover", {
    dataTransfer: dt,
    clientX: rect.x + 8,
    clientY: rect.y + 30,
  });
  await expect(target.locator(".drop-zone")).toHaveCount(2);
  await expect(target.locator(".drop-zone.is-active")).toContainText(
    "排在前面",
  );
  await target.dispatchEvent("drop", { dataTransfer: dt });
  await expect
    .poll(() => h.data.workspaces.map((w) => w.id))
    .toEqual(["team", "default"]);
  await expect(cards.first()).toHaveAttribute("aria-label", "团队环境");
  await expect(page.locator(".card-drag-preview")).toHaveCount(0);
  await page.locator(".space-trigger").click();
  await expect(
    page.locator(".el-dropdown-menu:visible .el-dropdown-menu__item").first(),
  ).toContainText("团队环境");
  await page.keyboard.press("Escape");
  expect(h.data.defaultWorkspaceId).toBe("default");
  await page.reload();
  await expect(cards.first()).toHaveAttribute("aria-label", "团队环境");
  dt = await page.evaluateHandle(() => new DataTransfer());
  await source.dispatchEvent("dragstart", { dataTransfer: dt });
  const r = await target.boundingBox();
  await target.dispatchEvent("dragover", {
    dataTransfer: dt,
    clientX: r.x + r.width - 8,
    clientY: r.y + 30,
  });
  await expect(target.locator(".drop-zone.is-active")).toContainText(
    "排在后面",
  );
  await target.dispatchEvent("drop", { dataTransfer: dt });
  await expect
    .poll(() => h.data.workspaces.map((w) => w.id))
    .toEqual(["default", "team"]);
  expect(h.errors).toEqual([]);
});

test("tool coordinate copy works in both lists without navigating or changing selection", async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.__copiedText = text;
        },
      },
    }),
  );
  const h = await setup(page);
  await h.store.upsert({
    id: "s",
    name: "Team Nacos",
    baseUrl: "https://team.test/nacos",
    workspaceId: "team",
    enabled: false,
    allowWrite: false,
  });
  await h.store.forWorkspace("team").saveTool("s", 1, undefined, {
    name: "team_status",
    description: "查询团队状态",
    inputSchema: { type: "object", properties: {} },
    request: { method: "GET", path: "/status" },
    response: { format: "json" },
    enabled: true,
  });
  await page.goto("/options.html#tools?workspaceId=team");
  await page.reload();
  const url = page.url();
  await page
    .getByRole("button", { name: "复制 AI 定位信息", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.__copiedText))
    .toContain('"workspaceId": "team"');
  const copied = await page.evaluate(() => window.__copiedText);
  expect(copied).toContain('"siteId": "s"');
  expect(copied).toContain('"name": "team_status"');
  expect(copied).toContain("工作空间：团队环境");
  expect(copied).toContain("站点：Team Nacos");
  expect(copied).toContain("用途：查询团队状态");
  expect(copied).toContain("最新参数定义");
  expect(copied).not.toContain("execution");
  expect(page.url()).toBe(url);
  await page.getByText("team_status", { exact: true }).click();
  await expect(page.locator("main h1")).toHaveText("Team Nacos");
  const empty = page.getByText("选择一个工具，查看或编辑定义。", {
    exact: true,
  });
  await expect(empty).toBeVisible();
  const detailUrl = page.url();
  await page
    .getByRole("button", { name: "复制 AI 定位信息", exact: true })
    .click();
  await expect(empty).toBeVisible();
  expect(page.url()).toBe(detailUrl);
  await page.getByText("team_status", { exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "team_status", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "复制 AI 定位信息", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "team_status", exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => window.__copiedText)).toBe(copied);
  expect(h.errors).toEqual([]);
});

test("site management shows a site saved outside the open page", async ({
  page,
}) => {
  const { store } = await setup(page);
  await store.createPending({
    name: "Externally added Jenkins",
    baseUrl: "https://jenkins.test",
    workspaceId: "default",
  });
  await page.evaluate(() =>
    chrome.storage.onChanged.__dispatch(
      { siteItems: {}, siteConfigs: {} },
      "local",
    ),
  );
  await expect(
    page.getByRole("heading", {
      name: "Externally added Jenkins",
      exact: true,
    }),
  ).toBeVisible();
});

test("site URL click area follows text and whitespace opens site details", async ({
  page,
}) => {
  await setup(page);
  await page.getByRole("heading", { name: "LCRJ", exact: true }).click();
  const link = page.locator(".site-url a");
  await expect(link).toBeVisible();
  const sizes = await link.evaluate((a) => {
    const range = document.createRange();
    range.selectNodeContents(a);
    return {
      anchor: a.getBoundingClientRect().toJSON(),
      text: range.getBoundingClientRect().toJSON(),
      row: a.closest(".site-url").getBoundingClientRect().toJSON(),
      html: a.outerHTML,
    };
  });
  await link.hover();
  await page.waitForTimeout(200);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(link).toHaveCSS("cursor", "pointer");
  await expect(link).toHaveCSS("text-decoration-line", "underline");
  expect(sizes.anchor.width).toBeLessThanOrEqual(sizes.text.width + 2);
  expect(sizes.anchor.height).toBeLessThanOrEqual(sizes.text.height + 2);
  await page.mouse.move(0, 0);
  await link.evaluate((a) => {
    a.style.maxWidth = "80px";
  });
  await link.hover();
  await expect(page.getByRole("tooltip")).toBeVisible();
  await page.mouse.move(0, 0);
  await link.evaluate((a) => {
    a.style.maxWidth = "";
  });
  const popups = [];
  page.on("popup", (p) => popups.push(p));
  await page.mouse.click(
    sizes.anchor.x + sizes.anchor.width + 8,
    sizes.anchor.y + sizes.anchor.height / 2,
  );
  await expect(page.getByRole("tab", { name: "基本信息", exact: true })).toHaveAttribute("aria-selected", "true");
  expect(popups).toHaveLength(0);
});

test("overview checks the bridge and shows progress, refreshed clients and errors", async ({ page }) => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  let calls = 0;
  await setup(page, {
    async checkConnection(session) {
      if (++calls > 1) return { ok: false, error: "本地服务未连接" };
      await pending;
      session.clientPresence = { clients: [{ name: "Test Client" }] };
      return { ok: true };
    },
  });
  await page.getByRole("menuitem", { name: "概览", exact: true }).click();
  const check = page.getByRole("button", { name: "检查连接" });
  await check.click();
  await expect(page.getByRole("button", { name: "检查中…" })).toBeVisible();
  finish();
  await expect(page.locator(".el-message--success")).toContainText("本地服务已连接");
  await expect(page.getByText("Test Client", { exact: true })).toBeVisible();
  await check.click();
  await expect(page.locator(".el-message--error")).toContainText("本地服务未连接");
  await expect(check).toBeEnabled();
});

test("batch permissions link hosts, retry and preserve manually disabled sites", async ({page}) => {
  const {store,api,errors} = await setup(page);
  const root = store.forWorkspace("default");
  await root.upsert({id:"another",name:"另一个站点",baseUrl:"https://nacos.test:9000/app",enabled:false,allowWrite:false});
  const calls = [];
  let granted = false;
  api.permissions.contains = async p => p.origins ? granted : false;
  api.permissions.request = async p => {
    calls.push(p);
    granted = calls.length > 1;
    return granted;
  };
  await page.reload();
  await page.getByRole("button",{name:/更多 ▾/}).click();
  await page.getByRole("menuitem",{name:/批量授权.*2/}).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("已选 2 个站点")).toBeVisible();
  await expect(dialog).not.toContainText("项访问权限");
  await expect(dialog).not.toContainText("https://nacos.test/*");
  await expect(dialog.locator("details")).toHaveCount(0);
  await dialog.getByText("LCRJ",{exact:true}).click();
  await expect(dialog.getByText("已选 0 个站点")).toBeVisible();
  await dialog.getByText("另一个站点",{exact:true}).click();
  await dialog.getByRole("button",{name:"确认授权"}).click();
  await expect(dialog.getByRole("status")).toContainText("仍未授权 2 个");
  await dialog.getByRole("button",{name:"重试授权"}).click();
  await expect(dialog).toBeHidden();
  expect(calls).toEqual(Array(2).fill({origins:["https://nacos.test/*"]}));
  await expect(page.getByText("已停用",{exact:true})).toBeVisible();
  expect(errors).toEqual([]);
});

test("batch site operations select explicitly and require a second delete confirmation", async ({page}) => {
  const {data,errors} = await setup(page);
  const dialog = page.locator(".el-overlay-dialog[aria-label^=批量]:visible");
  async function select(mode) {
    await page.getByRole("button",{name:/更多 ▾/}).click();
    await page.getByRole("menuitem",{name:mode,exact:true}).click();
    await expect(dialog.getByRole("button",{name:mode})).toBeDisabled();
    await dialog.getByText("本地 Nacos",{exact:true}).click();
  }
  for (const name of ["批量停用","批量启用","批量移动"]) {
    await select(name);
    if (name === "批量移动") {
      await dialog.locator(".destination .el-select__wrapper").click();
      await page.getByRole("option",{name:"未分组"}).click();
    }
    await dialog.getByRole("button",{name}).click();
    await expect(dialog).toBeHidden();
    const site = data.siteItems.find(s=>s.id==="s");
    expect(site.enabled).toBe(name !== "批量停用");
    if(name==="批量移动") expect(site.parentId).toBe("");
  }
  await select("批量删除");
  await dialog.getByRole("button",{name:"批量删除"}).click();
  await page.locator(".el-message-box").getByRole("button",{name:"取消"}).click();
  expect(data.siteConfigs.default.s).toBeTruthy();
  await dialog.getByRole("button",{name:"批量删除"}).click();
  await page.getByRole("button",{name:"确认删除"}).click();
  await expect(dialog).toBeHidden();
  expect(data.siteConfigs.default.s).toBeUndefined();
  expect(errors).toEqual([]);
});

test("batch authorization after importing only offers imported sites and leaves imports on cancel",async ({page})=>{
  const {api, data, errors} = await setup(page);
  api.permissions.contains = async () => false;
  const payload = serializeTransferFile({
    workspaces:[{id:"source",name:"From"}],groups:[],
    sites:[{id:"remote",workspaceId:"source",groupId:"",name:"Remote site",baseUrl:"https://remote.test",tools:[],auth:null,guide:""}],
  });
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button",{name:"导入",exact:true}).click();
  await (await chooser).setFiles({name:"sitebridge.export.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(payload))});
  await page.getByRole("button",{name:"确认导入"}).click();
  await page.getByRole("button",{name:"立即授权"}).click();
  const dialog = page.getByRole("dialog",{name:"批量授权"});
  await expect(dialog.getByText("Remote site",{exact:true})).toBeVisible();
  await expect(dialog.getByText("本地 Nacos")).toHaveCount(0);
  await dialog.getByRole("button",{name:"取消"}).click();
  expect(data.siteItems.find(s=>s.id==="remote").pendingAuthorization).toBe(true);
  expect(errors).toEqual([]);
});

test("release update checks manually and downloads only after confirmation", async ({page})=>{
  const calls=[];
  const {errors}=await setup(page,{releaseUpdate(msg,data){
    calls.push(msg.operation);
    if(msg.operation==="check"){
      data.releaseStatus={current:"0.28.0",available:true,version:"0.30.0",digest:"pinned"};
      return {ok:true,result:data.releaseStatus};
    }
    expect(msg.expected).toEqual({version:"0.30.0",digest:"pinned"});
    return {ok:true,result:{installed:"0.30.0",reconnect:true}};
  }});
  const trigger=page.locator("header").getByRole("button",{name:"检查更新",exact:true});
  const dot=trigger.locator(".el-badge__content.is-dot");
  const dialog=page.getByRole("dialog",{name:"检查更新"});
  await expect(dot).toBeHidden();
  await trigger.hover();
  await expect(page.getByRole("tooltip",{name:"检查更新"})).toBeVisible();
  await trigger.click();
  await expect(dialog.getByText("v0.28.0",{exact:true})).toBeVisible();
  await expect(dialog.getByText("v0.30.0",{exact:true})).toBeVisible();
  await dialog.getByRole("button",{name:"关闭",exact:true}).last().click();
  await expect(dialog).toBeHidden();
  await expect(dot).toBeVisible();
  await expect(dot).toHaveClass(/el-badge__content--success/);
  await page.getByRole("menuitem",{name:"概览",exact:true}).click();
  await expect(dot).toBeVisible();
  await expect(page.locator(".page-overview")).not.toContainText("v0.30.0");
  await trigger.click();
  const install=dialog.getByRole("button",{name:"立即更新"});
  await install.click();
  const box=page.locator(".el-message-box");
  await expect(page.getByText("正在下载并安装…")).toHaveCount(0);
  await box.getByRole("button",{name:"取消"}).click();
  await expect(box).toBeHidden();
  expect(calls).toEqual(["check","check"]);
  await install.click();
  await box.getByRole("button",{name:"确认"}).click();
  await expect(page.getByText("安装完成，正在重载扩展…")).toBeVisible();
  expect(calls).toEqual(["check","check","install"]);
  expect(errors).toEqual([]);
});

test("share notes are generated from selected tools, editable and reset on republish",async({page})=>{
  let payload;
  const h=await setup(page,{fetcher:async(url,options)=>{
    payload=JSON.parse(options.body);
    return Response.json({id:"abc",html_url:"https://gist.github.com/abc",history:[{version:"v1"}]});
  }});
  h.data.cloudSync={token:"fixture",account:"tester",authMethod:"oauth",shares:[]};
  await page.getByRole("menuitem",{name:"分享",exact:true}).click();
  const button=name=>page.getByRole("button",{name,exact:true});
  await button("创建分享").click();
  await page.getByLabel("分享说明",{exact:true}).fill("Team docs");
  await button("选择内容").click();
  await button("自动生成更新说明").click();
  const notes=page.getByRole("textbox",{name:"更新说明"});
  await expect(notes).toHaveValue(/list_configs/);
  await notes.fill("Ready for review");
  await button("发布分享").click();
  await expect(button("编辑分享")).toBeVisible();
  const info=JSON.parse(payload.files["sitebridge.share.json"].content).payload.shareInfo;
  expect(info.history[0].notes).toBe("Ready for review");
  await button("编辑分享").click();
  await expect(page.getByLabel("分享说明",{exact:true})).toHaveValue("Team docs");
  await button("选择内容").click();
  await expect(notes).toHaveValue("");
  expect(h.errors).toEqual([]);
});
