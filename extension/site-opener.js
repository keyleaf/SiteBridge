import { matchesSite, normalizeBaseUrl } from "./site-config.js";

const groupTitle = "SiteBridge";

async function groupBackgroundTab(api, tab) {
  try {
    const [group] = await api.tabGroups.query({
      title: groupTitle,
      windowId: tab.windowId,
    });
    if (group) {
      await api.tabs.group({ tabIds: tab.id, groupId: group.id });
      return;
    }
    const groupId = await api.tabs.group({
      tabIds: tab.id,
      createProperties: { windowId: tab.windowId },
    });
    await api.tabGroups.update(groupId, { title: groupTitle, collapsed: true });
  } catch {
    // Grouping is optional for the request. Keep the new tab usable.
  }
}

export function createSiteOpener(apiProvider) {
  // Serialize lookup + create so concurrent calls don't create duplicate tabs.
  let queue = Promise.resolve();
  return function open(site, active = true, { groupBackground = false } = {}) {
    const job = queue.then(async () => {
      const api = apiProvider(), baseUrl = normalizeBaseUrl(site.baseUrl);
      const tabs = (await api.tabs.query({})).filter(tab => Number.isInteger(tab.id) && matchesSite(tab.pendingUrl || tab.url, baseUrl));
      let tab = tabs.find(tab => tab.active) || tabs[0];
      const reused = Boolean(tab);
      if (tab) {
        if (active && !tab.active) tab = { ...tab, ...await api.tabs.update(tab.id, { active: true }) };
      } else tab = await api.tabs.create({ url: baseUrl, active });
      if (!Number.isInteger(tab?.id)) throw new Error("打开站点未返回标签页 ID，请检查 Chrome 状态");
      if (!reused && !active && groupBackground) await groupBackgroundTab(api, tab);
      return { tabId: tab.id, reused, loading: tab.status !== "complete" };
    });
    queue = job.catch(() => {});
    return job;
  };
}
