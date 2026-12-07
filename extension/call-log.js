export function createCallLog(request, directory) {
  async function begin(action, params = {}) {
    const state = await directory();
    const requested =
      params.workspaceId ?? params.arguments?.workspaceId ?? params.workspace;
    const space =
      requested === undefined
        ? state.workspaces.find((item) => item.id === state.defaultWorkspaceId)
        : state.workspaces.find((item) => item.id === requested) ||
          state.workspaces.find(
            (item) =>
              item.name.toLowerCase() ===
              String(requested).trim().toLowerCase(),
          );
    const siteId = params.siteId ?? params.arguments?.siteId;
    const site = state.siteItems.find(
      (item) =>
        item.type === "site" &&
        item.workspaceId === space?.id &&
        item.id === siteId,
    );
    const names = {
      status: "bridge_status",
      list_sites: "list_authorized_sites",
      list_groups: "list_site_groups",
    };
    const row = {
      id: crypto.randomUUID(),
      time: Date.now(),
      status: "running",
      tool:
        action === "call_tool"
          ? String(params.name || "").slice(0, 200)
          : names[action] || action,
      workspaceId: space?.id || "",
      workspace: space?.name || "",
      siteId: site?.id || "",
      site: site?.name || "",
      arguments: structuredClone(
        action === "call_tool" ? (params.arguments ?? {}) : params,
      ),
    };
    return request("start", row);
  }
  function finish(id, duration, error) {
    return request("finish", {
      id,
      duration,
      ...(error
        ? {
            errorCode: /^[A-Z_]{1,80}$/.test(error.code || "")
              ? error.code
              : "TOOL_ERROR",
            phase: /^[a-z_]{1,40}$/.test(error.details?.phase || "")
              ? error.details.phase
              : "unknown",
          }
        : {}),
    });
  }
  return {
    begin,
    finish,
    list: (options) => request("list", options),
    clear: () => request("clear", {}),
  };
}
