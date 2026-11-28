<script setup>
import { inject, reactive, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { Context } from "../core/context.js";
const c = inject(Context),
  { t } = c,
  props = defineProps({
    tool: Object,
    siteId: String,
    revision: Number,
    readonly: Boolean,
    isNew: Boolean,
  }),
  emit = defineEmits(["saved", "deleted"]),
  form = reactive({
    definition: "",
    mode: "request",
    notes: "",
    script: "",
    timeout: 10000,
    before: "",
    after: "",
    beforeTimeout: 10000,
    afterTimeout: 10000,
  }),
  loaded = ref(false);
watch(
  () => props.tool,
  (tool) => {
    loaded.value = false;
    const { notes = "", execution, hooks, ...definition } = tool || {};
    Object.assign(form, {
      definition: JSON.stringify(definition, null, 2),
      mode: execution ? "javascript" : "request",
      notes,
      script:
        execution?.code ||
        'async function main(input, ctx) {\n  const response = await ctx.request({method: "GET", path: "/"});\n  return response.body;\n}',
      timeout: execution?.timeoutMs || 10000,
      before: hooks?.beforeRequest?.code || "",
      after: hooks?.afterResponse?.code || "",
      beforeTimeout: hooks?.beforeRequest?.timeoutMs || 10000,
      afterTimeout: hooks?.afterResponse?.timeoutMs || 10000,
    });
    queueMicrotask(() => (loaded.value = true));
  },
  { immediate: true },
);
watch(form, () => {
  if (loaded.value && !props.readonly) c.dirty.value = true;
});
function changeMode() {
  const definition = JSON.parse(form.definition);
  delete definition.execution;
  if (form.mode === "javascript") {
    delete definition.request;
    delete definition.response;
  } else {
    definition.request ||= { method: "GET", path: "/", query: {} };
    definition.response ||= { format: "json", fields: {}, equals: [] };
  }
  form.definition = JSON.stringify(definition, null, 2);
}
async function save() {
  let tool;
  try {
    tool = JSON.parse(form.definition);
  } catch {
    throw new Error(t("工具 JSON 格式不正确"));
  }
  delete tool.execution;
  delete tool.hooks;
  if (form.mode === "javascript") {
    delete tool.request;
    delete tool.response;
    tool.execution = {
      type: "javascript",
      code: form.script,
      timeoutMs: form.timeout,
    };
  } else {
    const hooks = {};
    if (form.before.trim())
      hooks.beforeRequest = {
        code: form.before,
        timeoutMs: form.beforeTimeout,
      };
    if (form.after.trim())
      hooks.afterResponse = { code: form.after, timeoutMs: form.afterTimeout };
    if (Object.keys(hooks).length) tool.hooks = hooks;
  }
  tool.notes = form.notes;
  await c.manage("save_tool", {
    siteId: props.siteId,
    revision: props.revision,
    originalName: props.isNew ? undefined : props.tool.name,
    tool,
  });
  c.dirty.value = false;
  await c.refresh();
  emit("saved", tool.name);
  ElMessage.success(t("已保存"));
}
async function remove() {
  await c.confirm(t("删除工具") + " " + props.tool.name + "？");
  await c.manage("delete_tool", {
    siteId: props.siteId,
    revision: props.revision,
    name: props.tool.name,
  });
  c.dirty.value = false;
  await c.refresh();
  emit("deleted");
}
</script>
<template>
  <section class="panel">
    <h2>{{ tool?.name || t("工具配置") }}</h2>
    <el-tag v-if="readonly">{{ t("只读") }}</el-tag><el-form
      label-position="top"
      ><el-form-item :label="t('执行方式')"
        ><el-select
          v-model="form.mode"
          :disabled="readonly"
          @change="c.run('tool-mode', changeMode)"
          ><el-option value="request" :label="t('API 请求')" /><el-option
            value="javascript"
            :label="t('JavaScript 脚本')" /></el-select></el-form-item
      ><el-form-item :label="t('原始定义')"
        ><el-input
          v-model="form.definition"
          class="code-input"
          type="textarea"
          :rows="16"
          :readonly="readonly"
          spellcheck="false" /></el-form-item
      ><template v-if="form.mode === 'javascript'"
        ><el-form-item label="main(input, ctx)"
          ><el-input
            v-model="form.script"
            class="code-input"
            type="textarea"
            :rows="12"
            :readonly="readonly"
            spellcheck="false" /></el-form-item
        ><el-form-item :label="t('超时（毫秒）')"
          ><el-input-number
            v-model="form.timeout"
            :min="100"
            :max="30000"
            :disabled="readonly" /></el-form-item></template
      ><el-collapse v-else
        ><el-collapse-item :title="t('钩子配置')" name="hooks"
          ><el-form-item
            v-for="[field, label, timeout] in [
              ['before', '请求前钩子', 'beforeTimeout'],
              ['after', '响应后钩子', 'afterTimeout'],
            ]"
            :key="field"
            :label="t(label)"
            ><el-input
              v-model="form[field]"
              :aria-label="t(label)"
              type="textarea"
              class="code-input"
              :rows="7"
              :readonly="readonly"
              spellcheck="false" /><el-input-number
              v-model="form[timeout]"
              :min="100"
              :max="30000"
              :disabled="readonly"
              style="
                margin-top: 10px;
              " /></el-form-item></el-collapse-item></el-collapse
      ><el-form-item :label="t('备注')" style="margin-top: 18px"
        ><el-input
          v-model="form.notes"
          type="textarea"
          :rows="3"
          :readonly="readonly" /></el-form-item
    ></el-form>
    <div v-if="!readonly" class="actions">
      <el-button
        type="primary"
        :loading="c.busy.has('save-tool')"
        @click="c.run('save-tool', save)"
        >{{ t("保存工具") }}</el-button><el-button
        v-if="!isNew"
        type="danger"
        plain
        @click="c.run('delete-tool', remove)"
        >{{ t("删除工具") }}</el-button
      >
    </div>
  </section>
</template>
