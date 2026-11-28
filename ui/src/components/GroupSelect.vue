<script setup>
import { computed, inject } from "vue";
import { Context } from "../core/context.js";
import { groupBranch } from "../../../shared/groups.js";
const c = inject(Context);
const props = defineProps({
  modelValue: { default: "" },
  exclude: { default: "" },
  disabled: Boolean,
});
const emit = defineEmits(["update:modelValue"]);
const tree = computed(() => {
  const exclude = props.exclude
    ? groupBranch(c.groups.value, props.exclude)
    : new Set();
  function build(parentId = "") {
    return c.groups.value
      .filter((g) => g.parentId === parentId && !exclude.has(g.id))
      .map((g) => ({ value: g.id, label: g.name, children: build(g.id) }));
  }
  return build();
});
</script>
<template>
  <el-tree-select
    :model-value="modelValue || undefined"
    :data="tree"
    clearable
    check-strictly
    :render-after-expand="false"
    :disabled="disabled"
    :placeholder="' '"
    class="full-width"
    @update:model-value="(value) => emit('update:modelValue', value || '')"
  />
</template>
