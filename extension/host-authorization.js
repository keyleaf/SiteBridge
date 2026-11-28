import { permissionPattern } from "./site-config.js";

const pendingKey = "pendingHostAuthorization";

export function createHostAuthorization(api, store) {
  let queue = Promise.resolve();
  function serial(fn) {
    const job = queue.then(fn);
    queue = job.catch(() => {});
    return job;
  }

  async function pending() {
    return (await api.storage.session.get(pendingKey))[pendingKey] || {};
  }

  async function requestForTab(tabId, tab) {
    return serial(async () => {
      const requests = await pending(), request = requests[tabId];
      if (!request || tab.status !== "complete") return;
      if (await api.permissions.contains({ origins: [permissionPattern(request.baseUrl)] })) {
        await (request.workspaceId&&store.forWorkspace?store.forWorkspace(request.workspaceId):store).enablePending(request.siteId, request.baseUrl);
        delete requests[tabId];
        await api.storage.session.set({ [pendingKey]: requests });
        return;
      }
      try {
        await api.permissions.addHostAccessRequest({ tabId, pattern: permissionPattern(request.baseUrl) });
      } catch {
        // 先消费失败记录，避免并发加载事件或刷新重复打开备用页面。
        delete requests[tabId];
        await api.storage.session.set({ [pendingKey]: requests });
        const url = api.runtime.getURL("options.html#site/" + encodeURIComponent(request.siteId) + "/basic" + (request.workspaceId?"?workspaceId="+encodeURIComponent(request.workspaceId):""));
        await api.tabs.create({ url });
      }
    });
  }

  async function reconcile() {
    return serial(async () => {
      const requests = await pending();
      for (const [tabId, request] of Object.entries(requests)) {
        if (!await api.permissions.contains({ origins: [permissionPattern(request.baseUrl)] })) continue;
        await (request.workspaceId&&store.forWorkspace?store.forWorkspace(request.workspaceId):store).enablePending(request.siteId, request.baseUrl);
        delete requests[tabId];
      }
      await api.storage.session.set({ [pendingKey]: requests });
    });
  }

  return {
    async start(site) {
      // 已有授权无需新权限事件；仍由存储层核对待授权状态、地址与实际权限。
      if (await api.permissions.contains({ origins: [permissionPattern(site.baseUrl)] })) {
        await (site.workspaceId&&store.forWorkspace?store.forWorkspace(site.workspaceId):store).enablePending(site.id, site.baseUrl);
        return;
      }
      if (typeof api.permissions.addHostAccessRequest !== "function") throw new Error("当前 Chrome 不支持页面授权请求");
      const tab = await api.tabs.create({ url: site.baseUrl });
      if (typeof tab.id !== "number") throw new Error("无法打开站点标签页");
      await serial(async () => {
        const requests = await pending();
        requests[tab.id] = { siteId: site.id, workspaceId:site.workspaceId, baseUrl: site.baseUrl };
        await api.storage.session.set({ [pendingKey]: requests });
      });
      // 覆盖创建标签页期间权限已经授予、onAdded 早于记录写入的竞态。
      await reconcile();
      let current;
      try { current = await api.tabs.get(tab.id); }
      catch (error) {
        await serial(async () => {
          const requests = await pending(); delete requests[tab.id];
          await api.storage.session.set({ [pendingKey]: requests });
        });
        throw error;
      }
      await requestForTab(tab.id, current);
      return tab.id;
    },
    register() {
      api.tabs.onUpdated.addListener((tabId, change, tab) => {
        if (change.status === "complete") requestForTab(tabId, tab).catch(console.error);
      });
      api.tabs.onRemoved.addListener(tabId => serial(async () => {
        const requests = await pending();
        if (!requests[tabId]) return;
        delete requests[tabId];
        await api.storage.session.set({ [pendingKey]: requests });
      }).catch(console.error));
      api.permissions.onAdded.addListener(() => reconcile().catch(console.error));
      reconcile().catch(console.error);
    },
  };
}
