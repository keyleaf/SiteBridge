export function normalizeBaseUrl(value) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("请输入不含账号、参数和片段的 HTTP 或 HTTPS 地址");
  }
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.href.replace(/\/$/, "");
}

export function permissionPattern(baseUrl) {
  const url = new URL(baseUrl);
  // Chrome 的 Host Permission 不区分端口，执行层仍严格校验 origin 和服务路径。
  return url.protocol + "//" + url.hostname + "/*";
}

export function matchesSite(tabUrl, baseUrl) {
  try {
    const tab = new URL(tabUrl), site = new URL(baseUrl);
    const prefix = site.pathname.replace(/\/$/, "");
    return tab.origin === site.origin && (tab.pathname === prefix || tab.pathname.startsWith(prefix + "/"));
  } catch { return false; }
}
