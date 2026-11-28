<script setup>
import { computed, inject, ref } from "vue";
import { Context } from "../core/context.js";
import {
  builtinCatalog,
  builtinSystem,
} from "../../../shared/builtin-system.js";
const c = inject(Context),
  { t } = c,
  builtin = computed(() => c.route.value.view === "builtin"),
  search = ref(""),
  selected = ref(null),
  tab = ref("tools");
const rows = computed(() => {
  const entries = builtin.value
    ? builtinCatalog()
    : c.sites.value.flatMap((site) =>
        (c.configs.value[site.id]?.tools || []).map((tool) => ({
          tool,
          site,
          source: site.name,
        })),
      );
  return entries.filter((entry) =>
    [entry.tool.name, entry.tool.description, entry.tool.notes || ""].some(
      (v) => v.toLowerCase().includes(search.value.toLowerCase()),
    ),
  );
});
</script>
<template>
  <el-tabs v-model="tab"
    ><el-tab-pane :label="t('MCP 工具')" name="tools"
      ><div class="toolbar">
        <el-input
          v-model="search"
          clearable
          :placeholder="t('搜索工具名称或说明')"
        />
      </div>
      <div :class="builtin ? 'editor-layout' : ''">
        <el-table
          :data="rows"
          highlight-current-row
          @row-click="
            (row) => {
              if (builtin) selected = row;
              else
                c.run('navigation', () => c.go('site', row.site.id, 'tools'));
            }
          "
          ><el-table-column :label="t('名称')" min-width="190"
            ><template #default="{ row }"
              ><strong>{{ row.tool.name }}</strong>
              <p class="muted">{{ row.tool.description }}</p></template
            ></el-table-column
          ><el-table-column
            :label="t('备注')"
            prop="tool.notes"
          /><el-table-column v-if="!builtin" :label="t('状态')" width="90"
            ><template #default="{ row }"
              ><el-tag
                size="small"
                :type="row.tool.enabled ? 'success' : 'info'"
                >{{ t(row.tool.enabled ? "已启用" : "已停用") }}</el-tag
              ></template
            ></el-table-column
          ><el-table-column v-if="!builtin" :label="t('所属站点')"
            ><template #default="{ row }"
              ><el-link
                type="primary"
                @click.stop="
                  c.run('navigation', () => c.go('site', row.site.id))
                "
                >{{ row.source }}</el-link
              ></template
            ></el-table-column
          ></el-table
        >
        <section v-if="builtin && selected" class="panel">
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
        /></div></el-tab-pane
    ><el-tab-pane v-if="builtin" :label="t('使用说明')" name="guide"
      ><fieldset class="form-section">
        <legend>{{ t("系统工具说明") }}</legend>
        <el-input
          :model-value="
            c.preferences.language === 'en'
              ? t('builtin.guide')
              : builtinSystem.guide
          "
          type="textarea"
          :rows="25"
          readonly
        /></fieldset></el-tab-pane
  ></el-tabs>
</template>
