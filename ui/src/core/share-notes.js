import { equal } from "../../../shared/cloud-sync.js";
import { itemKey } from "../../../shared/site-items.js";

// Compare the selected projection, not the full workspace. Only names enter the draft.
export function generateShareNotes(before, after, t) {
  function index(data) {
    const spaces = new Map(data.workspaces.map((w) => [w.id, w.name]));
    return new Map(
      data.sites.map(({ tools, ...site }) => [
        itemKey(site),
        {
          site,
          label: spaces.get(site.workspaceId) + " / " + site.name,
          tools: new Map(tools.map((tool) => [tool.name, tool])),
        },
      ]),
    );
  }
  const old = index(before),
    next = index(after),
    lines = [];
  for (const key of new Set([...next.keys(), ...old.keys()])) {
    const a = old.get(key),
      b = next.get(key);
    const label = (b || a).label;
    if (!a || !b || !equal(a.site, b.site) || a.label !== b.label) {
      const action = !a ? "新增站点" : !b ? "移除站点" : "修改站点";
      lines.push(
        t(action) +
          " · " +
          (a && b && a.label !== b.label ? a.label + " → " : "") +
          label,
      );
    }
    const prev = a?.tools ?? new Map(),
      current = b?.tools ?? new Map();
    const changes = new Map();
    for (const name of new Set([...current.keys(), ...prev.keys()])) {
      if (equal(prev.get(name), current.get(name))) continue;
      const action = !prev.has(name)
        ? "新增工具"
        : !current.has(name)
          ? "移除工具"
          : "修改工具";
      if (!changes.has(action)) changes.set(action, []);
      changes.get(action).push(name);
    }
    for (const [action, names] of changes)
      lines.push([t(action), label, names.join(", ")].join(" · "));
  }
  const text = lines.join("\n");
  if (text.length <= 1000) return text;
  const suffix = "\n… " + t("内容较多，请补充重点变更");
  return (
    text.slice(0, 1000 - suffix.length).replace(/[\uD800-\uDBFF]$/, "") + suffix
  );
}
