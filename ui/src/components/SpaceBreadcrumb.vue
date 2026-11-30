<script setup>
import { computed, inject } from "vue";
import { Grid, Folder, Link, Lock } from "@element-plus/icons-vue";
import TextTooltip from "./TextTooltip.vue";
import { Context } from "../core/context.js";
import { groupChain } from "../../../shared/groups.js";
const props = defineProps({
  groupId: { default: "" },
  site: { default: null },
});
const c = inject(Context);
const chain = computed(() =>
  props.groupId ? groupChain(c.groups.value, props.groupId) : [],
);
const { t } = c;
const subscriptionHref = computed(() =>
  c.subscription.value
    ? "#sharing/" +
      encodeURIComponent(c.subscription.value.id) +
      "/subscriptions?workspaceId=" +
      encodeURIComponent(c.workspaceId.value)
    : "#sharing",
);
</script>
<template>
  <el-breadcrumb separator="/"
    ><el-breadcrumb-item
      ><span class="crumb-label"
        ><el-icon><Grid /></el-icon
        ><a
          v-if="groupId || site"
          href="#"
          @click.prevent="c.run('navigation', () => c.go('sites'))"
          >{{ c.currentSpace.value?.name || t("工作空间") }}</a
        ><span v-else>{{ c.currentSpace.value?.name || t("工作空间") }}</span
        ><TextTooltip
          v-if="
            c.currentSpace.value &&
            c.workspaceId.value === c.data.value.defaultWorkspaceId
          "
          :content="t('AI 默认空间')"
          ><el-tag size="small" type="success" :aria-label="t('AI 默认空间')"
            >AI</el-tag
          ></TextTooltip
        ><TextTooltip
          v-if="c.data.value.lockedWorkspaceIds.includes(c.workspaceId.value)"
          :content="t('配置已锁定')"
        >
          <el-icon
            class="workspace-lock-icon"
            role="img"
            :aria-label="t('配置已锁定')"
            ><Lock
          /></el-icon> </TextTooltip
        ><a
          v-if="c.subscription.value"
          class="subscription-link"
          :href="subscriptionHref"
          :aria-label="t('查看订阅') + ': ' + c.subscription.value.name"
          @click.prevent="
            c.run('navigation', () =>
              c.go('sharing', c.subscription.value.id, 'subscriptions'),
            )
          "
          ><el-tag size="small"
            >{{ t("订阅") }} · {{ c.subscription.value.name }}</el-tag
          ></a
        ></span
      ></el-breadcrumb-item
    ><el-breadcrumb-item v-for="group in chain" :key="group.id"
      ><span class="crumb-label"
        ><el-icon><Folder /></el-icon
        ><span v-if="!site && group.id === groupId">{{ group.name }}</span
        ><a
          v-else
          href="#"
          @click.prevent="c.run('navigation', () => c.go('group', group.id))"
          >{{ group.name }}</a
        ></span
      ></el-breadcrumb-item
    ><el-breadcrumb-item v-if="site"
      ><span class="crumb-label"
        ><el-icon><Link /></el-icon>{{ site.name }}</span
      ></el-breadcrumb-item
    ></el-breadcrumb
  >
</template>
