<script setup>
import { computed, inject, onUnmounted, ref, watch } from "vue";
import { Context } from "../core/context.js";
const c = inject(Context);
const { t } = c;
const rows = ref([]);
const search = ref("");
const status = ref("");
const selectedId = ref("");
const selected = computed(() =>
  rows.value.find((row) => row.id === selectedId.value),
);
const total = ref(0);
const page = ref(1);
const error = ref("");
const workspaceText = (row) =>
  !row.workspaceId && row.workspace === "跨工作空间"
    ? t("跨工作空间")
    : row.workspace || "—";
const statusText = (value) =>
  t(
    {
      running: "执行中",
      success: "成功",
      failed: "失败",
      interrupted: "已中断",
    }[value],
  );
const timeText = (value) =>
  new Date(value).toLocaleString(
    c.preferences.language === "en" ? "en-US" : "zh-CN",
  );
let disposed = false;
let revision = 0;
async function load() {
  const current = ++revision;
  try {
    const result = await c.manage("list_call_logs", {
      search: search.value,
      status: status.value,
      offset: (page.value - 1) * 50,
      limit: 50,
    });
    if (!disposed && current === revision) {
      rows.value = result.rows;
      total.value = result.total;
      error.value = "";
      if (page.value > 1 && (page.value - 1) * 50 >= result.total) {
        page.value = Math.max(1, Math.ceil(result.total / 50));
      }
    }
  } catch (failure) {
    if (!disposed && current === revision) {
      error.value = failure.message;
      rows.value = [];
    }
  }
}
let refreshTimer;
function scheduleLoad() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(load, 150);
}
function onStorage(changes, area) {
  if (
    area === "session" &&
    (changes.mcpCallLogRevision || changes.bridgeStatus)
  )
    scheduleLoad();
}
watch([search, status], () => {
  page.value = 1;
  scheduleLoad();
});
watch(page, scheduleLoad);
c.api.storage.onChanged.addListener(onStorage);
void c.run("load-call-logs", load);
onUnmounted(() => {
  disposed = true;
  clearTimeout(refreshTimer);
  c.api.storage.onChanged.removeListener(onStorage);
});
async function clear() {
  await c.confirm(t("清空所有调用日志？"));
  await c.manage("clear_call_logs");
  page.value = 1;
  await load();
}
</script>
<template>
  <div class="toolbar">
    <div class="actions">
      <el-input
        v-model="search"
        clearable
        :placeholder="t('搜索客户端、工具、工作空间或站点')"
        style="width: 300px"
      />
      <el-select
        v-model="status"
        clearable
        :placeholder="t('状态')"
        style="width: 140px"
      >
        <el-option
          v-for="value in ['running', 'success', 'failed', 'interrupted']"
          :key="value"
          :value="value"
          :label="statusText(value)"
        />
      </el-select>
      <span class="muted">{{ t("日志总数") }} {{ total }}</span>
    </div>
    <el-button
      :disabled="c.busy.has('clear-call-logs')"
      @click="c.run('clear-call-logs', clear)"
      >{{ t("清空日志") }}</el-button
    >
  </div>
  <el-alert v-if="error" :title="error" type="warning" :closable="false" />
  <div class="editor-layout call-log-layout">
    <el-table
      :data="rows"
      row-key="id"
      height="100%"
      highlight-current-row
      @row-click="(row) => (selectedId = row.id)"
    >
      <el-table-column :label="t('时间')" width="175"
        ><template #default="{ row }">{{
          timeText(row.time)
        }}</template></el-table-column
      >
      <el-table-column :label="t('客户端')" min-width="160" show-overflow-tooltip>
        <template #default="{ row }">{{ row.clientTitle || row.clientName || t('未知客户端') }}</template>
      </el-table-column>
      <el-table-column
        prop="tool"
        :label="t('工具')"
        min-width="180"
        show-overflow-tooltip
      />
      <el-table-column
        prop="siteToolName"
        :label="t('站点工具')"
        min-width="190"
        show-overflow-tooltip
      >
        <template #default="{ row }">{{ row.siteToolName || "—" }}</template>
      </el-table-column>
      <el-table-column
        prop="workspace"
        :label="t('工作空间')"
        min-width="120"
        show-overflow-tooltip
      >
        <template #default="{ row }">{{ workspaceText(row) }}</template>
      </el-table-column>
      <el-table-column
        prop="site"
        :label="t('站点')"
        min-width="120"
        show-overflow-tooltip
      >
        <template #default="{ row }">{{ row.site || "—" }}</template>
      </el-table-column>
      <el-table-column :label="t('状态')" width="90"
        ><template #default="{ row }"
          ><el-tag
            :type="
              row.status === 'failed'
                ? 'danger'
                : row.status === 'success'
                  ? 'success'
                  : 'info'
            "
            >{{ statusText(row.status) }}</el-tag
          ></template
        ></el-table-column
      >
      <el-table-column :label="t('耗时')" width="95"
        ><template #default="{ row }">{{
          row.duration === undefined ? "—" : row.duration + " ms"
        }}</template></el-table-column
      >
    </el-table>
    <el-card>
      <template #header>{{ t("调用详情") }}</template>
      <el-descriptions v-if="selected" :column="1" border>
        <el-descriptions-item :label="t('客户端')">{{ selected.clientTitle || selected.clientName || t('未知客户端') }}</el-descriptions-item>
        <el-descriptions-item :label="t('客户端版本')">{{ selected.clientVersion || '—' }}</el-descriptions-item>
        <el-descriptions-item :label="t('客户端会话 ID')">{{ selected.clientSessionId || '—' }}</el-descriptions-item>
        <el-descriptions-item :label="t('工具')">{{
          selected.tool
        }}</el-descriptions-item>
        <el-descriptions-item :label="t('站点工具')">{{
          selected.siteToolName || "—"
        }}</el-descriptions-item>
        <el-descriptions-item :label="t('时间')">{{
          timeText(selected.time)
        }}</el-descriptions-item>
        <el-descriptions-item :label="t('工作空间')">{{
          workspaceText(selected)
        }}</el-descriptions-item>
        <el-descriptions-item label="workspaceId">{{
          selected.workspaceId || "—"
        }}</el-descriptions-item>
        <el-descriptions-item :label="t('站点')">{{
          selected.site || "—"
        }}</el-descriptions-item>
        <el-descriptions-item label="siteId">{{
          selected.siteId || "—"
        }}</el-descriptions-item>
        <el-descriptions-item :label="t('状态')">{{
          statusText(selected.status)
        }}</el-descriptions-item>
        <el-descriptions-item :label="t('耗时')">{{
          selected.duration === undefined ? "—" : selected.duration + " ms"
        }}</el-descriptions-item>
        <el-descriptions-item v-if="selected.errorCode" :label="t('错误码')">{{
          selected.errorCode
        }}</el-descriptions-item>
        <el-descriptions-item v-if="selected.phase" :label="t('阶段')">{{
          selected.phase
        }}</el-descriptions-item>
        <el-descriptions-item
          v-if="selected.errorMessage"
          :label="t('失败原因')"
          >{{ selected.errorMessage }}</el-descriptions-item
        >
        <el-descriptions-item v-if="selected.httpStatus" label="HTTP">{{
          selected.httpStatus
        }}</el-descriptions-item>
        <el-descriptions-item
          v-if="selected.nextAction"
          :label="t('处理建议')"
          >{{ selected.nextAction }}</el-descriptions-item
        >
        <el-descriptions-item
          v-if="selected.fields?.length"
          :label="t('参数问题')"
        >
          <pre style="white-space: pre-wrap; overflow-wrap: anywhere">{{
            JSON.stringify(selected.fields, null, 2)
          }}</pre>
        </el-descriptions-item>
      </el-descriptions>
      <template v-if="selected">
        <h3>{{ t("调用参数") }}</h3>
        <el-input
          :model-value="JSON.stringify(selected.arguments ?? {}, null, 2)"
          type="textarea"
          :rows="14"
          readonly
          class="code-input"
        />
      </template>
      <el-empty v-else :description="t('选择一条调用查看详情')" />
    </el-card>
  </div>
  <el-pagination
    v-model:current-page="page"
    :page-size="50"
    :total="total"
    layout="prev, pager, next"
    style="margin-top: 16px"
  />
</template>
<style scoped>
.call-log-layout {
  min-height: 400px;
  height: min(65vh, 700px);
  grid-template-columns: minmax(0, 2fr) minmax(280px, 1fr);
}
.call-log-layout > .el-card {
  overflow: auto;
}
@media (max-width: 1000px) {
  .call-log-layout {
    grid-template-columns: minmax(0, 1fr);
    height: auto;
  }
  .call-log-layout > .el-table {
    height: 400px !important;
  }
}
</style>
