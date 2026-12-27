<script setup>
import { computed, inject, ref } from "vue";
import { ElBadge, ElMessage, ElTooltip } from "element-plus";
import { Context } from "../core/context.js";
const c = inject(Context);
const { t, status } = c;
const visible = ref(false);
function open() {
  visible.value = true;
  if (!updating.value) void update("check");
}
const version = c.api?.runtime?.getManifest?.().version;
const release = computed(() => {
  const info = status.value.releaseStatus;
  return info?.current === version ? info : {};
});
const updating = computed(
  () =>
    c.busy.has("install") ||
    c.busy.has("check") ||
    c.busy.has("confirm-update"),
);
async function dismissReconnect() {
  const { releaseStatus } = await c.api.storage.local.get(["releaseStatus"]);
  if (releaseStatus?.current === version && releaseStatus.reconnect)
    await c.api.storage.local.set({
      releaseStatus: { ...releaseStatus, reconnect: false },
    });
}
function confirmUpdate() {
  const { version, digest } = release.value;
  return c.run("confirm-update", async () => {
    await c.confirm(
      [
        t("update.confirm", { version }),
        c.dirty.value && t("放弃尚未保存的修改？"),
      ]
        .filter(Boolean)
        .join(" "),
    );
    return update("install", { version, digest });
  });
}
function update(operation, expected) {
  return c.run(operation, async () => {
    const response = await c.api.runtime.sendMessage({
      action: "release_update",
      operation,
      expected,
    });
    if (!response?.ok) throw Error(response?.error || "update.failed");
    if (response.result.installed) return ElMessage.success(t("update.reload"));
    await c.refreshStatus();
  });
}
</script>
<template>
  <el-tooltip
    placement="bottom"
    :show-after="250"
    :disabled="visible"
    :content="
      release.reconnect && !release.available
        ? t('update.reconnect')
        : t('检查更新')
    "
  >
    <el-button
      class="update-trigger"
      text
      :aria-label="t('检查更新')"
      @click="open"
    >
      <el-badge
        is-dot
        :hidden="!release.available && !release.reconnect"
        :type="release.available ? 'danger' : 'warning'"
      >
        <svg
          width="23"
          height="23"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M5.5 16.5A7.2 7.2 0 1 1 16.9 8a5 5 0 0 1 2 9.6" />
          <path d="M12 12v10m-4-4 4 4 4-4" />
        </svg>
      </el-badge>
    </el-button>
  </el-tooltip>
  <el-dialog
    v-model="visible"
    append-to-body
    :title="t('检查更新')"
    width="min(440px, 92vw)"
    :close-on-click-modal="!c.busy.has('install')"
    :close-on-press-escape="!c.busy.has('install')"
    :show-close="!c.busy.has('install')"
  >
    <div class="versions">
      <span>{{ t("update.local") }}</span><strong>v{{ version }}</strong>
      <span>{{ t("update.latest") }}</span>
      <strong>{{ release.version ? "v" + release.version : "—" }}</strong>
    </div>
    <p v-if="c.busy.has('check')" class="muted">{{ t("正在检查更新…") }}</p>
    <p v-else-if="!release.error && release.version && !release.available">
      {{ t("update.current") }}
    </p>
    <el-alert
      v-if="release.error"
      :title="t(release.error)"
      type="warning"
      :closable="false"
    />
    <el-alert
      v-if="release.manual"
      :title="t('update.manual')"
      type="warning"
      :closable="false"
    >
      <code style="overflow-wrap: anywhere">{{ release.manual }}</code>
    </el-alert>
    <el-alert
      v-if="release.reconnect"
      :title="t('update.reconnect')"
      type="success"
      @close="dismissReconnect"
    />
    <template #footer>
      <el-button :disabled="c.busy.has('install')" @click="visible = false">{{
        t("关闭")
      }}</el-button>
      <el-button
        v-if="release.available && !release.manual"
        type="primary"
        :disabled="updating"
        :loading="c.busy.has('install')"
        @click="confirmUpdate"
      >
        {{ t(c.busy.has("install") ? "update.progress" : "update.install") }}
      </el-button>
      <el-button
        v-else-if="release.error"
        type="primary"
        :disabled="updating"
        @click="update('check')"
        >{{ t("检查更新") }}</el-button
      >
    </template>
  </el-dialog>
</template>
<style scoped>
.update-trigger {
  width: 32px;
  height: 32px;
  padding: 3px;
  color: var(--el-text-color-primary);
}
.update-trigger :deep(.el-badge) {
  display: flex;
}
.versions {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 14px;
  margin-bottom: 16px;
}
.versions strong {
  color: var(--el-text-color-primary);
  font-variant-numeric: tabular-nums;
}
</style>
