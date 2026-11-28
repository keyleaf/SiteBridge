<script setup>
import { inject, reactive, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { Context } from "../core/context.js";
const c = inject(Context),
  { t } = c,
  props = defineProps({ siteId: String, config: Object }),
  form = reactive({
    mode: "none",
    source: "storage",
    area: "localStorage",
    key: "",
    valueType: "raw",
    field: "",
    headerName: "Authorization",
    stripPrefix: "",
    target: "header",
    name: "Authorization",
    prefix: "",
    fixedToken: "",
  }),
  loaded = ref(false);
function reset(auth) {
  loaded.value = false;
  Object.assign(form, {
    mode: auth ? "token" : "none",
    source: auth?.source.type || "storage",
    area: auth?.source.area || "localStorage",
    key: auth?.source.key || "",
    valueType: auth?.source.valueType || "raw",
    field: auth?.source.field || "",
    headerName: auth?.source.headerName || "Authorization",
    stripPrefix: auth?.source.stripPrefix || "",
    target: auth?.target.type || "header",
    name: auth?.target.name || "Authorization",
    prefix: auth?.target.prefix || "",
    fixedToken: "",
  });
  queueMicrotask(() => (loaded.value = true));
}
watch(
  () => props.config,
  (config) => reset(config?.auth),
  { immediate: true },
);
watch(form, () => {
  if (loaded.value) c.dirty.value = true;
});
async function save() {
  const auth =
    form.mode === "none"
      ? null
      : {
          kind: "token",
          source:
            form.source === "fixed"
              ? { type: "fixed" }
              : form.source === "capture"
                ? {
                    type: "capture",
                    headerName: form.headerName,
                    stripPrefix: form.stripPrefix,
                  }
                : {
                    type: "storage",
                    area: form.area,
                    key: form.key,
                    match: "exact",
                    valueType: form.valueType,
                    field: form.valueType === "json" ? form.field : "",
                  },
          target: { type: form.target, name: form.name, prefix: form.prefix },
        };
  await c.manage("save_auth", {
    siteId: props.siteId,
    revision: props.config.revision,
    auth,
    ...(form.source === "fixed" && form.fixedToken
      ? { fixedToken: form.fixedToken }
      : {}),
  });
  c.dirty.value = false;
  await c.refresh();
  ElMessage.success(t("已保存"));
}
</script>
<template>
  <section class="panel">
    <h2>{{ t("认证配置") }}</h2>
    <p class="muted">{{ t("浏览器 Cookie 始终允许携带。") }}</p>
    <el-form label-position="top"
      ><el-form-item :label="t('认证方式')"
        ><el-select v-model="form.mode"
          ><el-option value="none" label="Cookie" /><el-option
            value="token"
            label="Cookie + Token" /></el-select></el-form-item
      ><template v-if="form.mode === 'token'"
        ><fieldset class="form-section">
          <legend>{{ t("获取 Token") }}</legend>
          <el-form-item :label="t('Token 提供方式')"
            ><el-select v-model="form.source"
              ><el-option value="fixed" :label="t('固定 Token')" /><el-option
                value="storage"
                :label="t('动态读取')" /><el-option
                value="capture"
                :label="t('从捕获请求头读取')" /></el-select></el-form-item
          ><el-form-item v-if="form.source === 'fixed'" :label="t('Token')"
            ><el-input
              v-model="form.fixedToken"
              type="password"
              show-password
              autocomplete="off"
              :placeholder="
                c.data.value.fixedTokensByWorkspace?.[c.workspaceId.value]?.[
                  siteId
                ]
                  ? t('已配置；留空保留，填写则替换')
                  : t('填写 Token；保存后不回显')
              " /></el-form-item
          ><template v-if="form.source === 'storage'"
            ><el-form-item :label="t('读取位置')"
              ><el-select v-model="form.area"
                ><el-option
                  v-for="area in ['localStorage', 'sessionStorage', 'auto']"
                  :key="area"
                  :value="area"
                  :label="area" /></el-select></el-form-item
            ><el-form-item :label="t('存储键')"
              ><el-input v-model="form.key" /></el-form-item
            ><el-form-item :label="t('存储值格式')"
              ><el-select v-model="form.valueType"
                ><el-option value="raw" :label="t('原始文本')" /><el-option
                  value="json"
                  :label="t('提取 JSON 字段')" /></el-select></el-form-item
            ><el-form-item
              v-if="form.valueType === 'json'"
              :label="t('JSON 字段路径')"
              ><el-input
                v-model="form.field"
                placeholder="accessToken" /></el-form-item></template
          ><template v-if="form.source === 'capture'"
            ><el-form-item :label="t('请求头名称')"
              ><el-input v-model="form.headerName" /></el-form-item
            ><el-form-item :label="t('移除前缀')"
              ><el-input v-model="form.stripPrefix" /></el-form-item
          ></template>
        </fieldset>
        <fieldset class="form-section">
          <legend>{{ t("附加 Token") }}</legend>
          <el-form-item :label="t('附加位置')"
            ><el-select v-model="form.target"
              ><el-option value="header" :label="t('请求头')" /><el-option
                value="query"
                :label="t('查询参数')" /></el-select></el-form-item
          ><el-form-item :label="t('参数名称')"
            ><el-input v-model="form.name" /></el-form-item
          ><el-form-item :label="t('附加值前缀')"
            ><el-input v-model="form.prefix" placeholder="Bearer "
          /></el-form-item></fieldset></template
    ></el-form>
    <div class="actions">
      <el-button
        type="primary"
        :loading="c.busy.has('save-auth')"
        @click="c.run('save-auth', save)"
        >{{ t("保存认证配置") }}</el-button><el-button
        @click="
          reset(null);
          c.dirty.value = true;
        "
        >{{ t("重置认证配置") }}</el-button
      >
    </div>
  </section>
</template>
