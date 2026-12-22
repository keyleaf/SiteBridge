import { permissionPattern } from "./site-config.js";

const singleLine = value => value.replace(/\s+/gu, " ").trim();

export async function siteOverview(directory, permissions) {
  const groups = new Map(directory.workspaces.map(({ id, name }) => [
    id, { workspaceId: id, name, sites: [] },
  ]));
  const sites = directory.sites.filter(site => site.enabled);
  const origins = new Set(sites.map(site => permissionPattern(site.baseUrl)));
  const allowed = new Map(await Promise.all([...origins].map(async origin => [
    origin, await permissions.contains({ origins: [origin] }),
  ])));
  let total = 0;
  for (const site of sites) {
    if (!allowed.get(permissionPattern(site.baseUrl))) continue;
    const group = groups.get(site.workspaceId);
    const config = directory.configsByWorkspace[site.workspaceId][site.id];
    const url = new URL(site.baseUrl);
    group.sites.push({
      siteId: site.id,
      name: site.name,
      baseUrl: url.origin + (url.pathname === "/" ? "" : url.pathname),
      purpose: singleLine(config.guide),
    });
    total++;
  }
  const workspaces = [...groups.values()].filter(group => group.sites.length);
  const index = workspaces.findIndex(group => group.workspaceId === directory.defaultWorkspaceId);
  if (index > 0) {
    const [preferred] = workspaces.splice(index, 1);
    workspaces.unshift(preferred);
  }
  return {
    defaultWorkspaceId: directory.defaultWorkspaceId,
    total,
    workspaces,
  };
}

export function describeOverview(tool, overview) {
  const lines = [tool.description];
  if (!overview.total) lines.push("暂无已授权且启用的站点。");
  for (const workspace of overview.workspaces) {
    const marker = workspace.workspaceId === overview.defaultWorkspaceId ? "（AI 默认工作空间）" : "";
    lines.push("", "【" + singleLine(workspace.name) + "】" + marker);
    for (const site of workspace.sites) {
      lines.push("- " + singleLine(site.name), "  地址：" + site.baseUrl, "  用途：" + (site.purpose || "未填写"));
    }
  }
  return { ...tool, description: lines.join("\n") };
}
