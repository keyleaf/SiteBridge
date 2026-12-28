<script setup>
import {
  computed,
  onMounted,
  onUnmounted,
  provide,
  ref,
  defineAsyncComponent,
} from "vue";
import SiteBatchDialog from "./components/SiteBatchDialog.vue";
import AppLayout from "./components/AppLayout.vue";
import { version } from "../../shared/version.js";
import { isBridgeConnected } from "../../extension/i18n.js";
import AppearanceControls from "./components/AppearanceControls.vue";
import TextTooltip from "./components/TextTooltip.vue";
import zhCn from "element-plus/es/locale/lang/zh-cn";
import en from "element-plus/es/locale/lang/en";
import {
  Grid,
  Folder,
  Link,
  Tools,
  Cloudy,
  Share,
  Setting,
  Menu,
  Monitor,
  Connection,
} from "@element-plus/icons-vue";
import { builtinCatalog } from "../../shared/builtin-system.js";
import { Context, createContext } from "./core/context.js";
const Overview = defineAsyncComponent(() => import("./views/Overview.vue"));
const Workspaces = defineAsyncComponent(() => import("./views/Workspaces.vue"));
const Sites = defineAsyncComponent(() => import("./views/Sites.vue"));
const SiteDetail = defineAsyncComponent(() => import("./views/SiteDetail.vue"));
const ToolsView = defineAsyncComponent(() => import("./views/ToolsView.vue"));
const CallLogs = defineAsyncComponent(() => import("./views/CallLogs.vue"));
const Capture = defineAsyncComponent(() => import("./views/Capture.vue"));
const Settings = defineAsyncComponent(() => import("./views/Settings.vue"));
const Cloud = defineAsyncComponent(() => import("./views/Cloud.vue"));

const c = createContext();
const batchDialog = ref();
c.batch = batchDialog;
provide(Context, c);
const { route, data, workspaceId, preferences, currentSpace, t, run, go } = c;
const menu = computed(() => [
  ["overview", "概览", Monitor],
  ["workspaces", "工作空间", Grid],
  ["sites", "站点管理", Folder],
  ["tools", "站点工具", Tools],
  ["logs", "调用日志", Monitor],
  ["capture", "接口观察", Connection],
  ["builtin", "内置工具", Menu],
  ["cloud", "云同步", Cloudy],
  ["sharing", "分享", Share],
  ["settings", "设置", Setting],
]);
const title = computed(() =>
  route.value.view === "site"
    ? c.sites.value.find((s) => s.id === route.value.id)?.name
    : route.value.view === "group"
      ? "站点管理"
      : menu.value.find((m) => m[0] === route.value.view)?.[1] || "SiteBridge",
);
const currentComponent = computed(
  () =>
    ({
      overview: Overview,
      workspaces: Workspaces,
      sites: Sites,
      group: Sites,
      site: SiteDetail,
      tools: ToolsView,
      builtin: ToolsView,
      capture: Capture,
      logs: CallLogs,
      settings: Settings,
      cloud: Cloud,
      sharing: Cloud,
    })[route.value.view] || Sites,
);
const toolCount = computed(() =>
  Object.values(c.configs.value).reduce((n, v) => n + v.tools.length, 0),
);
function switchWorkspace(wid) {
  if (wid === workspaceId.value) return;
  const view = ["site", "group"].includes(route.value.view)
    ? "sites"
    : route.value.view;
  return go(view, "", "tools", wid);
}
function selectMenu(view) {
  void run("navigation", () => go(view));
}
onMounted(() => run("init", c.init));
onUnmounted(c.cleanup);
</script>
<template>
  <el-config-provider :locale="preferences.language === 'en' ? en : zhCn"
    ><AppLayout v-loading="c.busy.has('init')">
      <template #navigation>
        <a class="brand" href="#overview"
          ><el-icon><Link /></el-icon><span>SiteBridge</span></a
        >
        <el-menu
          :default-active="
            ['site', 'group'].includes(route.view) ? 'sites' : route.view
          "
          @select="selectMenu"
          ><el-menu-item
            v-for="[key, label, icon] in menu"
            :key="key"
            :index="key"
            ><el-icon><component :is="icon" /></el-icon
            ><span>{{ t(label) }}</span
            ><i v-if="key === 'sharing' && c.subscriptionIndicator.value" class="subscription-dot" :class="c.subscriptionIndicator.value" aria-hidden="true"></i
            ><el-tag
              v-if="key === 'tools' || key === 'builtin'"
              size="small"
              round
              >{{
                key === "builtin" ? builtinCatalog().length : toolCount
              }}</el-tag
            ></el-menu-item
          ></el-menu
        >
        <div class="sidebar-bottom">
          <el-dropdown
            trigger="click"
            placement="top-start"
            @command="(wid) => run('navigation', () => switchWorkspace(wid))"
            ><button class="space-trigger" :disabled="!data.workspaces.length">
              <el-icon><Grid /></el-icon
              ><TextTooltip :content="currentSpace?.name || t('暂无工作空间')"
                ><span class="ellipsis">{{
                  currentSpace?.name || t("暂无工作空间")
                }}</span></TextTooltip
              ><TextTooltip
                v-if="
                  currentSpace && currentSpace.id === data.defaultWorkspaceId
                "
                :content="t('AI 默认空间')"
                ><el-tag
                  size="small"
                  type="success"
                  :aria-label="t('AI 默认空间')"
                  >AI</el-tag
                ></TextTooltip
              ><el-tag
                v-if="c.subscription.value"
                size="small"
                :title="c.subscription.value.name"
                >{{ t("订阅") }}</el-tag
              ><span class="space-trigger-arrow">⌃</span></button
            ><template #dropdown
              ><el-dropdown-menu
                ><el-dropdown-item
                  v-for="space in data.workspaces"
                  :key="space.id"
                  :command="space.id"
                  ><span>{{ space.name }}</span
                  ><TextTooltip
                    v-if="space.id === data.defaultWorkspaceId"
                    :content="t('AI 默认空间')"
                    ><el-tag
                      size="small"
                      type="success"
                      :aria-label="t('AI 默认空间')"
                      >AI</el-tag
                    ></TextTooltip
                  ><el-tag
                    v-if="
                      Object.values(data.subscriptions || {}).some((s) =>
                        Object.values(s.spaces).some(
                          (w) => w.workspaceId === space.id,
                        ),
                      )
                    "
                    size="small"
                    >{{ t("订阅") }}</el-tag
                  ><span v-if="space.id === workspaceId"
                    >✓</span
                  ></el-dropdown-item
                ></el-dropdown-menu
              ></template
            ></el-dropdown
          >
        </div>
      </template>
      <template #header>
        <div>
          <span class="eyebrow">SITEBRIDGE</span>
          <h1>{{ t(title) }}</h1>
        </div>
        <AppearanceControls />
      </template>
      <section
        class="page-content"
        :class="'page-' + route.view"
        :key="route.view === 'site' ? route.id : route.view"
      >
        <component :is="currentComponent" />
      </section>
      <template #footer>
        <span>SiteBridge · v{{ version }}</span>
        <span
          class="connection-state"
          :class="{ connected: isBridgeConnected(c.status.value.bridgeStatus) }"
        >
          <span class="connection-dot" aria-hidden="true" />{{
            t(c.status.value.bridgeStatus || "未连接")
          }}
        </span>
      </template>
    </AppLayout>
    <SiteBatchDialog ref="batchDialog" />
  </el-config-provider
  >
</template>
