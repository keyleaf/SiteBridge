import { matchesSite } from "./site-config.js";

function validateUrl(site, value) {
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    /%(?:2e|2f|5c|25)/i.test(url.pathname) ||
    !matchesSite(url.href, site.baseUrl)
  ) {
    throw new Error("下载地址必须位于已授权站点范围内");
  }
  return url.href;
}
export function createDownloads(api) {
  async function status(site, id) {
    const saved = (await api.storage.session.get("siteDownload:" + id))[
      "siteDownload:" + id
    ];
    if (
      !saved ||
      saved.siteId !== site.id ||
      saved.workspaceId !== (site.workspaceId || "default") ||
      saved.baseUrl !== site.baseUrl
    )
      throw new Error("下载记录不属于当前站点或已失效");
    const [item] = await api.downloads.search({ id });
    if (!item || item.byExtensionId !== api.runtime.id)
      throw new Error("下载记录不存在");
    return {
      downloadId: id,
      state: item.state,
      paused: item.paused,
      bytesReceived: item.bytesReceived,
      totalBytes: item.totalBytes,
      mime: item.mime,
      danger: item.danger,
      ...(item.state === "complete"
        ? { path: item.filename, size: item.fileSize, exists: item.exists }
        : {}),
      ...(item.error ? { error: item.error } : {}),
    };
  }
  return {
    async start(site, url, headers = {}) {
      if (!(await api.permissions.contains({ permissions: ["downloads"] })))
        throw new Error("请先在设置中开启文件下载权限");
      const endpoint = validateUrl(site, url);
      const id = await api.downloads.download({
        url: endpoint,
        saveAs: false,
        conflictAction: "uniquify",
        headers: Object.entries(headers).map(([name, value]) => ({
          name,
          value,
        })),
      });
      // The worker can process several downloads concurrently.
      const key = String(id);
      await api.storage.session.set({
        ["siteDownload:" + key]: {
          siteId: site.id,
          workspaceId: site.workspaceId || "default",
          baseUrl: site.baseUrl,
        },
      });
      return {
        downloadId: id,
        state: "in_progress",
        nextAction:
          "使用 get_download_status 查询，完成后读取 path；不要重复发起下载",
      };
    },
    status,
  };
}
