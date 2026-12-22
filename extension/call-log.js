import { errorInfo } from "../shared/errors.js";

export function createCallLog(request, directory) {
  async function begin(action, params = {}, client = {}) {
    const state = await directory();
    const requested =
      params.workspaceId ?? params.arguments?.workspaceId ?? params.workspace;
    const global = ["status", "search_bookmarks", "list_tools"].includes(action);
    const crossWorkspace = action === "search_sites" || action === "site_overview";
    const space =
      global || crossWorkspace
        ? undefined
        : requested === undefined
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
      search_sites: "search_authorized_sites",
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
      siteToolName:
        action === "call_tool" && params.name === "call_site_tool"
          ? String(params.arguments?.name || "").slice(0, 200)
          : "",
      clientName: client.name,
      clientTitle: client.title,
      clientVersion: client.version,
      clientSessionId: client.sessionId,
      workspaceId: space?.id || "",
      workspace: crossWorkspace ? "跨工作空间" : space?.name || "",
      siteId: site?.id || "",
      site: site?.name || "",
      arguments: structuredClone(
        action === "call_tool" ? (params.arguments ?? {}) : params,
      ),
    };
    return request("start", row);
  }
  function finish(id, duration, error) {
    const detail = error ? errorInfo(error) : undefined;
    return request("finish", {
      id,
      duration,
      ...(error
        ? {
            errorMessage: String(detail.message || "").slice(0, 8000),
            nextAction: String(detail.nextAction || "").slice(0, 2000),
            httpStatus: detail.httpStatus,
            fields:
              error.issues?.slice(0, 20).map((issue) => ({
                path: issue.path,
                message: issue.message,
                keyword: issue.code,
              })) ||
              detail.fields ||
              [],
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
