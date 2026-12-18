<script setup>
import { ref, cloneVNode, defineComponent, useSlots } from "vue";
import { ElTooltip } from "element-plus";
defineProps({
  content: { type: String, required: true },
  disabled: Boolean,
  overflowOnly: Boolean,
});
const overflowing = ref(false);
function checkOverflow(event) {
  const element = event.currentTarget;
  overflowing.value =
    element.scrollWidth > element.clientWidth ||
    element.scrollHeight > element.clientHeight;
}
const slots = useSlots();
const Trigger = defineComponent({
  setup() {
    return () =>
      cloneVNode(slots.default()[0], { onMouseenter: checkOverflow });
  },
});
</script>
<template>
  <ElTooltip
    :content="content"
    :disabled="disabled || (overflowOnly && !overflowing)"
    :show-after="100"
    :hide-after="0"
    :enterable="false"
    placement="top"
    popper-class="full-text-tooltip"
  >
    <Trigger />
  </ElTooltip>
</template>
