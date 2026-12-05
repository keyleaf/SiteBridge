<script setup>
import { computed, inject, ref, watch, onUnmounted } from "vue";
import { Context } from "../core/context.js";

const c = inject(Context);
const { t } = c;
const sites = computed(() =>
  c.sites.value.filter(
    (site) =>
      site.enabled &&
      c.data.value.allowedSitesByWorkspace?.[c.workspaceId.value]?.includes(
        site.id,
      ),
  ),
);
const siteId = ref("");
const capture = ref(null);
const selected = ref(null);
const busy = computed(() => c.busy.has("capture"));
const requests = computed(() => capture.value?.requests || []);

const activeSites = ref([]);
let statusTimer;
let disposed = false;
function updateCaptureStatus(captures = {}) {
  clearTimeout(statusTimer);
  const active = Object.values(captures).filter(
    (entry) => entry.active && entry.expiresAt > Date.now(),
  );
  activeSites.value = active.map((entry) => ({
    workspaceId: entry.site.workspaceId || "default",
    siteId: entry.site.id,
    expiresAt: entry.expiresAt,
  }));
  if (active.length)
    statusTimer = setTimeout(
      () => {
        activeSites.value = activeSites.value.filter(
          (entry) => entry.expiresAt > Date.now(),
        );
        void loadCaptureStatus();
      },
      Math.max(
        0,
        Math.min(...active.map((entry) => entry.expiresAt)) - Date.now(),
      ),
    );
}
async function loadCaptureStatus() {
  const { networkCaptures } =
    await c.api.storage.session.get("networkCaptures");
  if (!disposed) updateCaptureStatus(networkCaptures);
}
function isCapturing(id) {
  return activeSites.value.some(
    (entry) => entry.workspaceId === c.workspaceId.value && entry.siteId === id,
  );
}
void loadCaptureStatus().catch(console.error);

const clock = ref(Date.now());
const remaining = computed(() => {
  const seconds = Math.max(
    0,
    Math.ceil(((capture.value?.expiresAt || 0) - clock.value) / 1000),
  );
  return (
    String(Math.floor(seconds / 60)).padStart(2, "0") +
    ":" +
    String(seconds % 60).padStart(2, "0")
  );
});
let countdownTimer;
watch(
  () => capture.value?.active,
  (active) => {
    clearInterval(countdownTimer);
    clock.value = Date.now();
    if (active)
      countdownTimer = setInterval(() => {
        clock.value = Date.now();
      }, 1000);
  },
);

async function observe(operation) {
  const workspaceId = c.workspaceId.value;
  const targetSiteId = siteId.value;
  if (!targetSiteId) return;
  const result = await c.manage(operation, {
    siteId: targetSiteId,
    ...(operation === "capture_stop" ? { clear: false } : {}),
  });
  if (workspaceId !== c.workspaceId.value || targetSiteId !== siteId.value)
    return;
  capture.value = result;
  selected.value =
    requests.value.find(
      (row) =>
        row.requestId === selected.value?.requestId &&
        row.tabId === selected.value?.tabId,
    ) || null;
}

let refreshTimer;
let expiryTimer;
function onCaptureChanged(changes, area) {
  const change = changes.networkCaptures;
  if (
    area !== "session" ||
    !change ||
    JSON.stringify(change.oldValue) === JSON.stringify(change.newValue)
  )
    return;
  updateCaptureStatus(change.newValue);
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    if (siteId.value)
      void observe("capture_list").catch((error) => console.error(error));
  }, 150);
}
c.api.storage.onChanged.addListener(onCaptureChanged);
watch(
  () => (capture.value?.active ? capture.value.expiresAt : null),
  (expiresAt) => {
    clearTimeout(expiryTimer);
    if (expiresAt)
      expiryTimer = setTimeout(
        () => {
          if (siteId.value)
            void observe("capture_list").catch((error) => console.error(error));
        },
        Math.max(0, expiresAt - Date.now()),
      );
  },
);
onUnmounted(() => {
  disposed = true;
  clearTimeout(statusTimer);
  c.api.storage.onChanged.removeListener(onCaptureChanged);
  clearTimeout(refreshTimer);
  clearTimeout(expiryTimer);
  clearInterval(countdownTimer);
});

watch(
  [() => c.workspaceId.value, () => c.route.value.id, sites],
  ([workspaceId, routeId, available], previous) => {
    const preferred =
      previous?.[0] === workspaceId && previous?.[1] === routeId
        ? siteId.value || routeId
        : routeId;
    siteId.value =
      available.find((site) => site.id === preferred)?.id ||
      available[0]?.id ||
      "";
  },
  { immediate: true },
);
watch(
  [() => c.workspaceId.value, siteId],
  () => {
    capture.value = null;
    selected.value = null;
    if (siteId.value)
      void c.run(
        JSON.stringify(["capture-read", c.workspaceId.value, siteId.value]),
        () => observe("capture_list"),
      );
  },
  { immediate: true },
);
</script>

<template>
  <div class="toolbar">
    <div class="actions">
      <el-tag>{{ c.currentSpace.value?.name || t("暂无工作空间") }}</el-tag>
      <el-select
        v-model="siteId"
        :aria-label="t('选择站点')"
        :placeholder="t('选择站点')"
        :disabled="busy"
        style="width: 250px"
      >
        <el-option
          v-for="site in sites"
          :key="site.id"
          :label="site.name"
          :value="site.id"
        >
          <span class="capture-site-option">
            <span
              class="capture-status-dot"
              :class="{ active: isCapturing(site.id) }"
              :aria-label="isCapturing(site.id) ? t('捕获中') : undefined"
            />
            <span>{{ site.name }}</span>
          </span>
        </el-option>
      </el-select>
      <el-tag v-if="capture"
        >{{ t("累计捕获") }} {{ capture.totalRequests || 0 }} · {{ t("保留") }}
        {{ requests.length }}/100</el-tag
      >
      <el-tag v-if="capture?.active" type="success"
        >{{ t("捕获中") }} · {{ t("剩余") }} {{ remaining }}</el-tag
      >
    </div>
    <div class="actions">
      <el-button
        type="primary"
        :disabled="!siteId || busy || capture?.active"
        @click="c.run('capture', () => observe('capture_start'))"
        >{{ t("开始捕获") }}</el-button
      >
      <el-button
        :disabled="!siteId || busy || !requests.length"
        @click="c.run('capture', () => observe('capture_clear'))"
        >{{ t("清空") }}</el-button
      >
      <el-button
        :disabled="!siteId || busy || !capture?.active"
        @click="c.run('capture', () => observe('capture_stop'))"
        >{{ t("停止捕获") }}</el-button
      >
    </div>
  </div>
  <el-empty
    v-if="!sites.length"
    :description="t('当前工作空间没有已授权并启用的站点')"
  />
  <template v-else>
    <p v-if="capture?.active" class="muted">
      {{ t("在目标网站操作后，请求记录会自动更新。停止捕获后保留记录。") }}
    </p>
    <p v-if="capture?.retentionNotice" class="muted">
      {{ t(capture.retentionNotice) }}
    </p>
    <div class="editor-layout capture-layout">
      <el-table
        :data="requests"
        :default-sort="{ prop: 'sequence', order: 'ascending' }"
        height="100%"
        highlight-current-row
        @row-click="(row) => (selected = row)"
      >
        <el-table-column
          prop="sequence"
          :label="t('序号')"
          width="100"
          sortable
          :sort-orders="['ascending', 'descending']"
        />
        <el-table-column prop="method" :label="t('方法')" width="90" />
        <el-table-column
          prop="path"
          :label="t('路径')"
          min-width="140"
          show-overflow-tooltip
        />
        <el-table-column prop="status" :label="t('状态')" width="80">
          <template #default="{ row }">{{
            row.failed ? t("失败") : (row.status ?? "—")
          }}</template>
        </el-table-column>
      </el-table>
      <el-card>
        <template #header>{{ t("请求详情") }}</template>
        <el-input
          v-if="selected"
          :model-value="JSON.stringify(selected, null, 2)"
          type="textarea"
          :rows="18"
          readonly
          class="code-input"
        />
        <el-empty v-else :description="t('选择一条请求查看详情')" />
      </el-card>
    </div>
  </template>
</template>

<style scoped>
.capture-site-option {
  display: flex;
  align-items: center;
  gap: 8px;
}
.capture-status-dot {
  width: 7px;
  height: 7px;
  flex: 0 0 7px;
  border-radius: 50%;
}
.capture-status-dot.active {
  background: var(--el-color-success);
}
.capture-layout {
  min-height: 420px;
  height: min(60vh, 640px);
}
.capture-layout > .el-card {
  overflow: auto;
}
</style>
