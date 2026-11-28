<script setup>
import {
  computed,
  onMounted,
  onUnmounted,
  provide,
  defineAsyncComponent,
} from "vue";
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
  Sunny,
  Moon,
} from "@element-plus/icons-vue";
import { builtinCatalog } from "../../shared/builtin-system.js";
import { Context, createContext } from "./core/context.js";
const Overview = defineAsyncComponent(() => import("./views/Overview.vue"));
const Workspaces = defineAsyncComponent(() => import("./views/Workspaces.vue"));
const Sites = defineAsyncComponent(() => import("./views/Sites.vue"));
const SiteDetail = defineAsyncComponent(() => import("./views/SiteDetail.vue"));
const ToolsView = defineAsyncComponent(() => import("./views/ToolsView.vue"));
const Settings = defineAsyncComponent(() => import("./views/Settings.vue"));
const Cloud = defineAsyncComponent(() => import("./views/Cloud.vue"));

const c = createContext();
provide(Context, c);
const { route, data, workspaceId, preferences, currentSpace, t, run, go } = c;
const menu = computed(() => [
  ["overview", "概览", Monitor],
  ["workspaces", "工作空间", Grid],
  ["sites", "站点管理", Folder],
  ["tools", "站点工具", Tools],
  ["builtin", "内置工具", Menu],
  ["cloud", "云同步", Cloudy],
  ["sharing", "分享", Share],
  ["settings", "设置", Setting],
]);
const title = computed(() =>
  route.value.view === "site"
    ? c.sites.value.find((s) => s.id === route.value.id)?.name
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
      settings: Settings,
      cloud: Cloud,
      sharing: Cloud,
    })[route.value.view] || Sites,
);
const toolCount = computed(() =>
  Object.values(c.configs.value).reduce((n, v) => n + v.tools.length, 0),
);
function selectMenu(view) {
  void run("navigation", () => go(view));
}
onMounted(() => run("init", c.init));
onUnmounted(c.cleanup);
</script>
<template>
  <el-config-provider :locale="preferences.language === 'en' ? en : zhCn"
    ><div class="app-layout" v-loading="c.busy.has('init')">
      <aside class="sidebar">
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
            @command="
              (wid) => run('navigation', () => go('sites', '', 'tools', wid))
            "
            ><button class="space-trigger" :disabled="!data.workspaces.length">
              <el-icon><Grid /></el-icon
              ><span class="ellipsis">{{
                currentSpace?.name || t("暂无工作空间")
              }}</span
              ><el-tag
                v-if="c.subscription.value"
                size="small"
                :title="c.subscription.value.name"
                >{{ t("订阅") }}</el-tag
              ><span>⌃</span></button
            ><template #dropdown
              ><el-dropdown-menu
                ><el-dropdown-item
                  v-for="space in data.workspaces"
                  :key="space.id"
                  :command="space.id"
                  ><span>{{ space.name }}</span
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
      </aside>
      <main>
        <header class="page-header">
          <div>
            <span class="eyebrow">SITEBRIDGE</span>
            <h1>{{ t(title) }}</h1>
          </div>
          <div class="header-controls">
            <el-select
              v-model="preferences.theme"
              :aria-label="t('主题')"
              @change="run('preferences', c.savePreferences)"
              ><el-option value="system" :label="t('跟随系统')" /><el-option
                value="light"
                :label="t('浅色')" /><el-option
                value="dark"
                :label="t('深色')" /></el-select
            ><el-select
              v-model="preferences.language"
              :aria-label="t('语言')"
              @change="run('preferences', c.savePreferences)"
              ><el-option value="zh-CN" label="简体中文" /><el-option
                value="en"
                label="English"
            /></el-select>
          </div>
        </header>
        <component
          :is="currentComponent"
          :key="route.view === 'site' ? route.id : route.view"
        />
      </main></div
  ></el-config-provider>
</template>
