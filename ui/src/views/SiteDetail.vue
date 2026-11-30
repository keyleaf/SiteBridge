<script setup>
import ToolLocationCopy from "../components/ToolLocationCopy.vue";
import { inject, computed, ref, reactive, watch } from "vue";
import { ElMessage } from "element-plus";
import { Context } from "../core/context.js";
import SpaceBreadcrumb from "../components/SpaceBreadcrumb.vue";
import GroupSelect from "../components/GroupSelect.vue";
import ToolEditor from "../components/ToolEditor.vue";
import AuthForm from "../components/AuthForm.vue";
import {
  permissionPattern,
  normalizeBaseUrl,
} from "../../../extension/site-config.js";
const c = inject(Context),
  { t } = c,
  site = computed(() => c.sites.value.find((s) => s.id === c.route.value.id)),
  config = computed(() => c.configs.value[site.value?.id]),
  configLocked = computed(() =>
    c.data.value.lockedWorkspaceIds.includes(c.workspaceId.value),
  ),
  locked = computed(() => configLocked.value || !!c.subscription.value),
  tab = ref(c.route.value.tab || "tools"),
  search = ref(""),
  selection = ref(null),
  newTool = ref(false),
  capture = ref(null),
  basic = reactive({
    name: "",
    baseUrl: "",
    groupId: "",
    guide: "",
    enabled: false,
  }),
  loaded = ref(false);
watch(
  () => [site.value, config.value],
  () => {
    if (!site.value) return;
    loaded.value = false;
    Object.assign(basic, {
      name: site.value.name,
      baseUrl: site.value.baseUrl,
      groupId: site.value.groupId || "",
      guide: config.value.guide,
      enabled: site.value.enabled,
    });
    if (selection.value && !newTool.value)
      selection.value =
        config.value.tools.find((t) => t.name === selection.value.name) || null;
    queueMicrotask(() => (loaded.value = true));
  },
  { immediate: true },
);
watch(basic, () => {
  if (loaded.value) c.dirty.value = true;
});
const tools = computed(
  () =>
    config.value?.tools.filter((tool) =>
      [tool.name, tool.description, tool.notes || ""].some((v) =>
        v.toLowerCase().includes(search.value.toLowerCase()),
      ),
    ) || [],
);
function authorize() {
  const request = c.api.permissions.request({
    origins: [permissionPattern(site.value.baseUrl)],
  });
  void c.run("authorize", async () => {
    if (!(await request)) return;
    await c.manage("upsert_site", {
      site: {
        id: site.value.id,
        name: site.value.name,
        baseUrl: site.value.baseUrl,
        enabled: true,
        allowWrite: false,
      },
    });
    await c.refresh();
  });
}
function saveBasic() {
  let baseUrl;
  try {
    baseUrl = normalizeBaseUrl(basic.baseUrl);
  } catch (e) {
    ElMessage.error(t(e.message));
    return;
  }
  const request = basic.enabled
    ? c.api.permissions.request({ origins: [permissionPattern(baseUrl)] })
    : Promise.resolve(true);
  void c.run("save-basic", async () => {
    if (!(await request)) throw new Error(t("未获得站点授权"));
    await c.manage("upsert_site", {
      site: {
        id: site.value.id,
        name: basic.name,
        baseUrl,
        enabled: basic.enabled,
        allowWrite: false,
        groupId: basic.groupId,
      },
      revision: config.value.revision,
      ...(!locked.value ? { guide: basic.guide } : {}),
    });
    c.dirty.value = false;
    await c.refresh();
    ElMessage.success(t("已保存"));
  });
}
async function selectTool(tool) {
  if (c.dirty.value) {
    await c.confirm(t("放弃尚未保存的修改？"));
    c.dirty.value = false;
  }
  newTool.value = false;
  selection.value = tool;
}
async function addTool() {
  await selectTool({
    name: "new_tool",
    description: "",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    request: { method: "GET", path: "/", query: {} },
    response: { format: "json", fields: {}, equals: [] },
    enabled: true,
  });
  newTool.value = true;
}
async function toggle(tool, value) {
  await c.manage("save_tool", {
    siteId: site.value.id,
    revision: config.value.revision,
    originalName: tool.name,
    tool: { ...tool, enabled: value },
  });
  await c.refresh();
}
async function observe(operation) {
  capture.value = await c.manage(operation, { siteId: site.value.id });
}
async function copyPrompt() {
  await navigator.clipboard.writeText(
    `${t("analysis.prompt", { name: site.value.name, siteId: site.value.id })}\nworkspaceId: ${c.workspaceId.value}`,
  );
  ElMessage.success(t("已复制"));
}
</script>
<template>
  <template v-if="site && config"
    ><div class="toolbar">
      <div class="breadcrumb-row">
        <SpaceBreadcrumb :group-id="site.groupId" :site="site" />
      </div>
    </div>
    <el-alert
      class="site-auth-alert"
      v-if="
        !configLocked &&
        !c.data.value.allowedSitesByWorkspace?.[c.workspaceId.value]?.includes(
          site.id,
        )
      "
      type="info"
      :closable="false"
      ><template #title
        ><div class="site-auth-row">
          <span>{{ t("此站点尚未完成访问授权") }}</span><el-button
            type="primary"
            :loading="c.busy.has('authorize')"
            @click="authorize"
            >{{ t("授权并启用") }}</el-button
          >
        </div></template
      ></el-alert
    ><el-tabs
      v-model="tab"
      :before-leave="
        async () => {
          if (!c.dirty.value) return true;
          try {
            await c.confirm(t('放弃尚未保存的修改？'));
            c.dirty.value = false;
            return true;
          } catch {
            return false;
          }
        }
      "
      ><el-tab-pane :label="t('基本信息')" name="basic"
        ><section class="panel">
          <el-form label-position="top"
            ><el-form-item :label="t('站点名称')"
              ><el-input
                v-model="basic.name"
                :readonly="locked"
                maxlength="80" /></el-form-item
            ><el-form-item :label="t('站点地址')"
              ><el-input
                v-model="basic.baseUrl"
                :readonly="locked" /></el-form-item
            ><el-form-item :label="t('所属分组')"
              ><GroupSelect
                v-model="basic.groupId"
                :disabled="locked" /></el-form-item
            ><el-form-item :label="t('启用站点')"
              ><el-switch
                v-model="basic.enabled"
                :disabled="configLocked" /></el-form-item
            ><el-form-item :label="t('网站说明')"
              ><el-input
                v-model="basic.guide"
                type="textarea"
                :rows="5"
                :readonly="locked" /></el-form-item></el-form
          ><el-button
            type="primary"
            :disabled="configLocked"
            :loading="c.busy.has('save-basic')"
            @click="saveBasic"
            >{{ t("保存基本信息") }}</el-button
          >
        </section></el-tab-pane
      ><el-tab-pane
        :label="t('MCP 工具') + ' ' + config.tools.length"
        name="tools"
        class="site-tools-tab"
        ><div class="toolbar">
          <el-input
            v-model="search"
            clearable
            :placeholder="t('搜索工具名称或说明')"
          />
          <div v-if="!locked" class="actions">
            <el-button @click="c.run('copy-prompt', copyPrompt)">{{
              t("让 AI 分析网站")
            }}</el-button><el-button
              type="primary"
              @click="c.run('new-tool', addTool)"
              >＋ {{ t("手动添加工具") }}</el-button
            >
          </div>
          <el-tag v-else>{{
            t(configLocked ? "配置已锁定" : "订阅内容只读")
          }}</el-tag>
        </div>
        <div class="editor-layout">
          <el-table
            height="100%"
            :data="tools"
            highlight-current-row
            :row-class-name="
              ({ row }) => (row.name === selection?.name ? 'selected-row' : '')
            "
            @row-click="(tool) => c.run('select-tool', () => selectTool(tool))"
            ><el-table-column prop="name" :label="t('名称')" min-width="160"
              ><template #default="{ row }"
                ><div class="tool-name-line">
                  <strong>{{ row.name }}</strong><ToolLocationCopy
                    :site="site"
                    :tool="row"
                  />
                </div>
                <p class="muted">{{ row.description }}</p></template
              ></el-table-column
            ><el-table-column prop="notes" :label="t('备注')" /><el-table-column
              :label="t('状态')"
              width="86"
              ><template #default="{ row }"
                ><el-switch
                  :model-value="row.enabled !== false"
                  :disabled="locked"
                  @click.stop
                  @change="
                    (value) => c.run('toggle-tool', () => toggle(row, value))
                  " /></template></el-table-column></el-table
          ><ToolEditor
            class="tool-detail-panel"
            v-if="selection"
            :tool="selection"
            :site-id="site.id"
            :revision="config.revision"
            :readonly="locked"
            :is-new="newTool"
            @saved="
              (name) => {
                newTool = false;
                selection = config.tools.find((t) => t.name === name);
              }
            "
            @deleted="selection = null"
          /><el-empty
            v-else
            :description="t('选择一个工具，查看或编辑定义。')"
          />
        </div>
        <el-collapse
          class="capture-panel"
          v-if="!locked"
          style="margin-top: 24px"
          ><el-collapse-item :title="t('网站分析与接口观察')" name="capture"
            ><div class="actions">
              <el-button
                @click="c.run('capture', () => observe('capture_start'))"
                >{{ t("开始捕获") }}</el-button><el-button
                @click="c.run('capture', () => observe('capture_list'))"
                >{{ t("刷新") }}</el-button
              ><el-button
                @click="c.run('capture', () => observe('capture_stop'))"
                >{{ t("停止捕获") }}</el-button
              >
            </div>
            <el-input
              v-if="capture"
              :model-value="JSON.stringify(capture, null, 2)"
              type="textarea"
              :rows="12"
              readonly
              class="code-input" /></el-collapse-item></el-collapse></el-tab-pane
      ><el-tab-pane :label="t('认证配置')" name="auth"
        ><AuthForm
          v-if="!configLocked"
          :site-id="site.id"
          :config="config"
        /><el-tag v-else type="warning">{{
          t("配置已锁定")
        }}</el-tag></el-tab-pane
      ></el-tabs
    ></template
  ><el-empty v-else :description="t('站点不存在或已删除')" />
</template>
