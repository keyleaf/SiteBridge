import { createSiteOpener } from "./site-opener.js";
import { permissionPattern } from "./site-config.js";

const pendingKey = "pendingHostAuthorization";

export function createHostAuthorization(api, store) {
  const openSite = createSiteOpener(() => api);
  let queue = Promise.resolve();
  function serial(fn) {
    const job = queue.then(fn);
    queue = job.catch(() => {});
    return job;
  }

  async function pending() {
    const saved = (await api.storage.session.get(pendingKey))[pendingKey] || {};
    return Object.fromEntries(Object.entries(saved).map(([id, requests]) => [id, Array.isArray(requests) ? requests : [requests]]));
  }

  async function requestForTab(tabId, tab) {
    return serial(async () => {
      const requests = await pending(), entries = requests[tabId];
      if (!entries?.length || tab.status !== "complete") return;
      const remaining = [];
      for (const request of entries) {
        if (await api.permissions.contains({ origins: [permissionPattern(request.baseUrl)] })) {
          await (request.workspaceId&&store.forWorkspace?store.forWorkspace(request.workspaceId):store).enablePending(request.siteId, request.baseUrl);
        } else remaining.push(request);
      }
      if (remaining.length) requests[tabId] = remaining;
      else delete requests[tabId];
      await api.storage.session.set({ [pendingKey]: requests });
      if (!remaining.length) return;
      const request = remaining[0];
      if (remaining.some(item => item.requested)) return;
      try {
        await api.permissions.addHostAccessRequest({ tabId, pattern: permissionPattern(request.baseUrl) });
        for (const item of remaining) item.requested = true;
        await api.storage.session.set({ [pendingKey]: requests });
      } catch {
        // Consume the failed request before opening the fallback to avoid duplicate pages.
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
      for (const [tabId, entries] of Object.entries(requests)) {
        const remaining = [];
        for (const request of entries) {
          if (!await api.permissions.contains({ origins: [permissionPattern(request.baseUrl)] })) {remaining.push(request);continue;}
          await (request.workspaceId&&store.forWorkspace?store.forWorkspace(request.workspaceId):store).enablePending(request.siteId, request.baseUrl);
        }
        if (remaining.length) requests[tabId] = remaining;
        else delete requests[tabId];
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
      const {tabId} = await openSite(site);
      const tab = {id: tabId};
      await serial(async () => {
        const requests = await pending();
        const entries = requests[tab.id] || [];
        if (!entries.some(request => request.siteId === site.id && request.workspaceId === site.workspaceId && request.baseUrl === site.baseUrl))
          entries.push({ siteId: site.id, workspaceId:site.workspaceId, baseUrl: site.baseUrl, requested: entries.some(request => request.requested) });
        requests[tab.id] = entries;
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
