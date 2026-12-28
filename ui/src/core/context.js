import { reactive, computed, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { t as translate, setLanguage } from "../../../extension/i18n.js";
import {
  readPreferences,
  writePreferences,
} from "../../../extension/preferences.js";
import { permissionPattern } from "../../../extension/site-config.js";
import { pendingSubscriptions, sourceUnavailable } from "../../../extension/subscription-updates.js";
import { subscriptionForWorkspace } from "../../../shared/subscriptions.js";
export const Context = Symbol("SiteBridge");
const defaultTab = view => view === "site" ? "basic" : "tools";
export function readRoute(hash = location.hash) {
  const [path, query = ""] = hash.replace(/^#/, "").split("?"),
    [view = "overview", id, tab = defaultTab(view)] = path.split("/");
  return {
    view: view || "overview",
    id: decodeURIComponent(id || ""),
    tab,
    workspaceId: new URLSearchParams(query).get("workspaceId"),
  };
}
export function createContext(api = globalThis.chrome) {
  const route = ref(readRoute()),
    data = ref({
      workspaces: [],
      sites: [],
      groups: [],
      siteItems: [],
      configsByWorkspace: {},
      subscriptions: {},
      lockedWorkspaceIds: [],
      allowedSitesByWorkspace: {},
    }),
    workspaceId = ref(route.value.workspaceId || ""),
    preferences = reactive({ theme: "system", language: "zh-CN" }),
    busy = reactive(new Set()),
    dirty = ref(false),
    status = ref({}),
    cloudState = ref({ shares: [], subscriptions: [] }),
    permissions = reactive({
      cookies: false,
      bookmarks: false,
      tabs: false,
      downloads: false,
    });
  const currentSpace = computed(() =>
      data.value.workspaces.find((w) => w.id === workspaceId.value),
    ),
    sites = computed(() =>
      data.value.sites.filter((s) => s.workspaceId === workspaceId.value),
    ),
    groups = computed(() =>
      data.value.groups.filter((g) => g.workspaceId === workspaceId.value),
    ),
    configs = computed(
      () => data.value.configsByWorkspace?.[workspaceId.value] || {},
    ),
    subscription = computed(() =>
      subscriptionForWorkspace(data.value.subscriptions, workspaceId.value),
    );
  const pending = computed(() =>
    pendingSubscriptions(data.value.subscriptions, status.value.subscriptionStatus),
  );
  const subscriptionIndicator = computed(() => {
    if (pending.value.size) return "success";
    const unavailable = Object.values(data.value.subscriptions || {}).some(
      record => sourceUnavailable(record, status.value.subscriptionStatus),
    );
    return unavailable ? "warning" : "";
  });
  const granted = computed(() => new Set(data.value.grantedOrigins || []));
  const hasAccess = site => granted.value.has(permissionPattern(site.baseUrl));
  const extraEnglish = {
    切换到浅色: "Switch to light mode",
    切换到深色: "Switch to dark mode",
    同步与恢复: "Sync and restore",
    新建分享: "New share",
    订阅来源: "Subscription source",
    订阅内容只读: "Subscribed content is read-only",
    保存并关闭: "Save and close",
    使用来源名称: "Use source name",
    将子项一并删除: "Delete children too",
    移动到: "Move to",
    登录认证: "Authentication",
    工具配置: "Tool configuration",
    请求前钩子: "Before request",
    响应后钩子: "After response",
    创建分组: "Create group",
    显示名称: "Display name",
    放入分组: "Move into group",
    排在前面: "Place before",
    排在后面: "Place after",
    暂无数据: "No data",
    选择内容: "Select content",
    来源: "Source",
    全选: "Select all",
    本地名称: "Local name",
    重置表单: "Reset form",
    复制为本地内容: "Copy to local content",
    原始定义: "Raw definition",
    "请输入有效的 JSON": "Enter valid JSON",
    未选择空间: "No workspace selected",
    网络访问权限: "Network access",
    "正在加载…": "Loading…",
  };
  function t(key, params) {
    preferences.language;
    return preferences.language === "en" && extraEnglish[key]
      ? extraEnglish[key]
      : translate(key, params);
  }
  async function rpc(action, params = {}) {
    if (!api?.runtime?.sendMessage)
      throw new Error(t("请在 SiteBridge 扩展管理页使用此功能"));
    const reply = await api.runtime.sendMessage(
      action === "manage"
        ? { action, params }
        : { action: "cloud_sync", operation: action, params },
    );
    if (!reply?.ok) throw new Error(reply?.error || "Request failed");
    return reply.result;
  }
  const manage = (operation, params = {}) =>
    rpc("manage", { workspaceId: workspaceId.value, ...params, operation });
  const cloud = (operation, params = {}) => rpc(operation, params);
  async function run(key, fn) {
    if (busy.has(key)) return;
    busy.add(key);
    try {
      return await fn();
    } catch (error) {
      if (error !== "cancel" && error !== "close")
        ElMessage.error(t(error.message || String(error)));
      return undefined;
    } finally {
      busy.delete(key);
    }
  }
  async function confirm(message) {
    await ElMessageBox.confirm(message, t("确认"), {
      confirmButtonText: t("确认"),
      cancelButtonText: t("取消"),
      type: "warning",
      closeOnClickModal: false,
    });
  }
  async function go(view, id = "", tab = defaultTab(view), wid = workspaceId.value) {
    if (dirty.value) {
      await confirm(t("放弃尚未保存的修改？"));
      dirty.value = false;
    }
    const path = [view, id ? encodeURIComponent(id) : "", id ? tab : ""]
      .filter(Boolean)
      .join("/");
    const hash =
      "#" + path + (wid ? "?workspaceId=" + encodeURIComponent(wid) : "");
    workspaceId.value = wid;
    location.hash = hash;
    route.value = readRoute(hash);
  }
  let refreshPromise,
    dataRevision = 0,
    appliedRevision = 0;
  async function refreshDirectory() {
    const raw = await api.storage.local.get([
      "workspaces",
      "defaultWorkspaceId",
      "subscriptions",
      "lockedWorkspaceIds",
    ]);
    if (!Array.isArray(raw.workspaces)) return;
    data.value = {
      ...data.value,
      workspaces: raw.workspaces,
      defaultWorkspaceId: raw.defaultWorkspaceId || "",
      subscriptions: raw.subscriptions || {},
      lockedWorkspaceIds: raw.lockedWorkspaceIds || [],
    };
    if (!raw.workspaces.some((w) => w.id === workspaceId.value))
      workspaceId.value = raw.defaultWorkspaceId || "";
  }
  function refresh() {
    if (!refreshPromise)
      refreshPromise = (async () => {
        for (;;) {
          const revision = dataRevision;
          await refreshDirectory();
          const next = await manage("workspace");
          if (revision !== dataRevision) continue;
          data.value = next;
          appliedRevision = revision;
          if (!next.workspaces.some((w) => w.id === workspaceId.value))
            workspaceId.value = next.defaultWorkspaceId || "";
          return next;
        }
      })().finally(() => {
        refreshPromise = undefined;
      });
    return refreshPromise;
  }
  async function refreshCloud() {
    cloudState.value = await cloud("status");
    return cloudState.value;
  }
  async function refreshStatus() {
    const values = await api.storage.session.get([
      "bridgeStatus",
      "clientPresence",
    ]);
    const {releaseStatus, subscriptionStatus} = await api.storage.local.get(["releaseStatus", "subscriptionStatus"]);
    status.value = {...values,releaseStatus,subscriptionStatus};
  }
  async function refreshPermissions() {
    for (const name of ["cookies", "bookmarks", "tabs", "downloads"])
      permissions[name] = await api.permissions.contains({
        permissions: [name],
      });
  }
  async function setPermission(name, value) {
    const request = api.permissions[value ? "request" : "remove"]({
      permissions: [name],
    });
    await run("permission:" + name, async () => {
      await request;
      await refreshPermissions();
    });
  }
  const media = matchMedia("(prefers-color-scheme: dark)");
  function applyTheme() {
    const dark =
      preferences.theme === "dark" ||
      (preferences.theme === "system" && media.matches);
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.lang = preferences.language;
  }
  let preferenceQueue = Promise.resolve();
  function savePreferences() {
    setLanguage(preferences.language);
    applyTheme();
    const next = { ...preferences };
    preferenceQueue = preferenceQueue
      .catch(() => {})
      .then(() => writePreferences(api, next));
    return preferenceQueue;
  }
  async function init() {
    Object.assign(preferences, await readPreferences(api));
    setLanguage(preferences.language);
    applyTheme();
    await Promise.all([refresh(), refreshStatus(), refreshPermissions()]);
  }
  const onHash = () => {
    route.value = readRoute();
    if (route.value.workspaceId) workspaceId.value = route.value.workspaceId;
  };
  window.addEventListener("hashchange", onHash);
  media.addEventListener("change", applyTheme);
  const onStorage = (changes, area) => {
    if ((area === "session" && (changes.bridgeStatus || changes.clientPresence)) || (area === "local" && (changes.releaseStatus || changes.subscriptionStatus)))
      void run("status", refreshStatus);
    if (
      area === "local" &&
      [
        "workspaces",
        "defaultWorkspaceId",
        "subscriptions",
        "lockedWorkspaceIds",
        "siteItems",
        "siteConfigs",
        "siteCredentials",
      ].some((key) => Object.hasOwn(changes, key))
    ) {
      dataRevision++;
      void run("directory-refresh", async () => {
        await refreshDirectory();
        if (!dirty.value) await refresh();
      });
    }
  };
  const stopDeferredRefresh = watch(dirty, (isDirty) => {
    if (!isDirty && appliedRevision !== dataRevision)
      void run("deferred-directory-refresh", refresh);
  });
  api?.storage?.onChanged?.addListener(onStorage);
  const onPermissions = change => {
    void run("permissions", refreshPermissions);
    if (change.origins?.length) {
      dataRevision++;
      if (!dirty.value) void run("host-access", refresh);
    }
  };
  const onBeforeUnload = (event) => {
    if (dirty.value) {
      event.preventDefault();
      event.returnValue = "";
    }
  };
  window.addEventListener("focus", onPermissions);
  window.addEventListener("beforeunload", onBeforeUnload);
  api?.permissions?.onAdded?.addListener(onPermissions);
  api?.permissions?.onRemoved?.addListener(onPermissions);
  const cleanup = () => {
    stopDeferredRefresh();
    window.removeEventListener("focus", onPermissions);
    window.removeEventListener("beforeunload", onBeforeUnload);
    api?.permissions?.onAdded?.removeListener(onPermissions);
    api?.permissions?.onRemoved?.removeListener(onPermissions);
    window.removeEventListener("hashchange", onHash);
    media.removeEventListener("change", applyTheme);
    api?.storage?.onChanged?.removeListener(onStorage);
  };
  return {
    api,
    route,
    data,
    workspaceId,
    preferences,
    busy,
    dirty,
    status,
    cloudState,
    pendingSubscriptions: pending,
    subscriptionIndicator,
    permissions,
    currentSpace,
    hasAccess,
    sites,
    groups,
    configs,
    subscription,
    t,
    rpc,
    manage,
    cloud,
    run,
    confirm,
    go,
    refresh,
    refreshDirectory,
    refreshCloud,
    refreshStatus,
    refreshPermissions,
    setPermission,
    savePreferences,
    init,
    cleanup,
  };
}
