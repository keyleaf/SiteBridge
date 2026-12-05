<script setup>
import { computed, inject } from "vue";
import { Context } from "../core/context.js";
const c = inject(Context),
  { t, status } = c;
const clients = computed(() =>
  (status.value.clientPresence?.clients || []).map((client) => ({
    ...client,
    version: client.versions?.join(" / ") || client.version || "",
  })),
);
const stats = computed(() => [
  ["桥接状态", status.value.bridgeStatus || t("未连接")],
  [
    "已授权站点",
    c.data.value.allowedSitesByWorkspace?.[c.workspaceId.value]?.length || 0,
  ],
  [
    "站点工具",
    Object.values(c.configs.value).reduce((n, x) => n + x.tools.length, 0),
  ],
  ["已连接客户端", clients.value.length],
]);
</script>
<template>
  <div class="stat-grid">
    <el-card v-for="[label, value] in stats" :key="label" shadow="never"
      ><span class="muted">{{ t(label) }}</span>
      <div
        class="stat-value"
        :style="typeof value === 'string' ? 'font-size:20px' : ''"
      >
        {{ value }}
      </div></el-card
    >
  </div>
  <section class="panel">
    <div class="section-heading">
      <h2>{{ t("已连接客户端") }}</h2>
      <div class="actions">
        <el-link
          href="https://github.com/keyleaf/SiteBridge/releases"
          target="_blank"
          rel="noopener noreferrer"
          type="primary"
          >{{ t("下载本地桥接") }}</el-link
        >
        <el-button
          :loading="c.busy.has('reconnect')"
          @click="
            c.run('reconnect', async () => {
              await c.api.runtime.sendMessage({ action: 'reconnect' });
              await c.refreshStatus();
            })
          "
          >{{ t("检查连接") }}</el-button
        >
      </div>
    </div>
    <el-table :data="clients"
      ><el-table-column prop="name" :label="t('名称')" /><el-table-column
        prop="version"
        :label="t('版本')"
    /></el-table>
  </section>
</template>
