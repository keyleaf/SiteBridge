<script setup>
import { inject } from "vue";
import { CopyDocument } from "@element-plus/icons-vue";
import { ElMessage } from "element-plus";
import TextTooltip from "./TextTooltip.vue";
import { Context } from "../core/context.js";
const props = defineProps({
  site: { type: Object, required: true },
  tool: { type: Object, required: true },
});
const c = inject(Context),
  { t } = c;
async function copyLocation() {
  const workspaceId = props.site.workspaceId;
  const space = c.data.value.workspaces.find(
    (space) => space.id === workspaceId,
  );
  await navigator.clipboard.writeText(
    t("ai.toolLocation", {
      workspace: space?.name || workspaceId,
      site: props.site.name,
      name: props.tool.name,
      description: props.tool.description,
      coordinates: JSON.stringify(
        { workspaceId, siteId: props.site.id, name: props.tool.name },
        null,
        2,
      ),
    }),
  );
  ElMessage.success(t("已复制 AI 定位信息"));
}
</script>
<template>
  <TextTooltip :content="t('复制 AI 定位信息')">
    <el-button
      class="tool-location-copy"
      text
      :icon="CopyDocument"
      :aria-label="t('复制 AI 定位信息')"
      :loading="
        c.busy.has(
          'copy-tool:' + site.workspaceId + ':' + site.id + ':' + tool.name,
        )
      "
      @click.stop="
        c.run(
          'copy-tool:' + site.workspaceId + ':' + site.id + ':' + tool.name,
          copyLocation,
        )
      "
    />
  </TextTooltip>
</template>
