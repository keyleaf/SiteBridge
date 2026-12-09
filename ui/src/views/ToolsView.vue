<script setup>
import ToolLocationCopy from "../components/ToolLocationCopy.vue";
import { computed, inject, ref, watch } from "vue";
import { Context } from "../core/context.js";
import { builtinCatalog } from "../../../shared/builtin-system.js";
const c = inject(Context),
  { t } = c,
  builtin = computed(() => c.route.value.view === "builtin"),
  search = ref(""),
  selected = ref(null),
  siteIds = ref([]);
watch(
  () => c.workspaceId.value,
  () => {
    siteIds.value = [];
  },
);
watch(
  () => c.sites.value.map((site) => site.id),
  (ids) => {
    siteIds.value = siteIds.value.filter((id) => ids.includes(id));
  },
);
const rows = computed(() => {
  const entries = builtin.value
    ? builtinCatalog()
    : c.sites.value
        .filter(
          (site) => !siteIds.value.length || siteIds.value.includes(site.id),
        )
        .flatMap((site) =>
          (c.configs.value[site.id]?.tools || []).map((tool) => ({
            tool,
            site,
            source: site.name,
            notes: tool.notes || "",
          })),
        );
  return entries.filter((entry) =>
    [entry.tool.name, entry.tool.description, entry.notes || ""].some((v) =>
      v.toLowerCase().includes(search.value.toLowerCase()),
    ),
  );
});
</script>
<template>
  <div class="toolbar tools-filter-toolbar">
    <el-input
      v-model="search"
      clearable
      :placeholder="t('搜索工具名称或说明')"
    />
    <el-select
      v-if="!builtin"
      v-model="siteIds"
      multiple
      filterable
      clearable
      collapse-tags
      collapse-tags-tooltip
      :max-collapse-tags="2"
      :placeholder="t('筛选站点')"
      :aria-label="t('筛选站点')"
      style="width: 320px"
    >
      <el-option
        v-for="site in c.sites.value"
        :key="site.id"
        :label="site.name"
        :value="site.id"
      />
    </el-select>
  </div>
  <div :class="builtin ? 'tools-layout editor-layout' : 'tools-layout'">
    <el-table
      height="100%"
      :data="rows"
      highlight-current-row
      @row-click="
        (row) => {
          if (builtin) selected = row;
          else c.run('navigation', () => c.go('site', row.site.id, 'tools'));
        }
      "
      ><el-table-column :label="t('名称')" min-width="190"
        ><template #default="{ row }"
          ><div class="tool-name-line">
            <strong>{{ row.tool.name }}</strong><ToolLocationCopy
              v-if="!builtin"
              :site="row.site"
              :tool="row.tool"
            />
          </div>
          <p class="muted">{{ row.tool.description }}</p></template
        ></el-table-column
      ><el-table-column :label="t('备注')" prop="notes" /><el-table-column
        v-if="!builtin"
        :label="t('状态')"
        width="90"
        ><template #default="{ row }"
          ><el-tag size="small" :type="row.tool.enabled ? 'success' : 'info'">{{
            t(row.tool.enabled ? "已启用" : "已停用")
          }}</el-tag></template
        ></el-table-column
      ><el-table-column v-if="!builtin" :label="t('所属站点')"
        ><template #default="{ row }"
          ><el-link
            type="primary"
            @click.stop="c.run('navigation', () => c.go('site', row.site.id))"
            >{{ row.source }}</el-link
          ></template
        ></el-table-column
      ></el-table
    >
    <section
      v-if="builtin && selected"
      class="panel builtin-tool-detail tool-detail-panel"
    >
      <h2>{{ selected.tool.name }}</h2>
      <el-input
        :model-value="JSON.stringify(selected.tool, null, 2)"
        type="textarea"
        readonly
        :rows="24"
        class="code-input"
      />
    </section>
    <el-empty
      v-else-if="builtin"
      :description="t('选择一个内置工具，查看参数与定义。')"
    />
  </div>
</template>

<style scoped>
.tools-filter-toolbar {
  justify-content: flex-start;
}
</style>
