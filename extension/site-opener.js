import { matchesSite, normalizeBaseUrl } from "./site-config.js";

export function createSiteOpener(apiProvider) {
  // Serialize lookup + create so concurrent calls don't create duplicate tabs.
  let queue = Promise.resolve();
  return function open(site, active = true) {
    const job = queue.then(async () => {
      const api = apiProvider(), baseUrl = normalizeBaseUrl(site.baseUrl);
      const tabs = (await api.tabs.query({})).filter(tab => Number.isInteger(tab.id) && matchesSite(tab.pendingUrl || tab.url, baseUrl));
      let tab = tabs.find(tab => tab.active) || tabs[0];
      const reused = Boolean(tab);
      if (tab) {
        if (active && !tab.active) tab = { ...tab, ...await api.tabs.update(tab.id, { active: true }) };
      } else tab = await api.tabs.create({ url: baseUrl, active });
      if (!Number.isInteger(tab?.id)) throw new Error("打开站点未返回标签页 ID，请检查 Chrome 状态");
      return { tabId: tab.id, reused, loading: tab.status !== "complete" };
    });
    queue = job.catch(() => {});
    return job;
  };
}
