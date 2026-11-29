<script setup>
import { ElTooltip } from "element-plus";
defineProps({ content: { type: String, required: true }, disabled: Boolean });
</script>
<template>
  <ElTooltip
    :content="content"
    :disabled="disabled"
    :show-after="100"
    :hide-after="0"
    :enterable="false"
    placement="top"
    popper-class="full-text-tooltip"
  >
    <slot />
  </ElTooltip>
</template>
