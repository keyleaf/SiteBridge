<script setup>
import { inject, ref } from "vue";
import { ElMessage } from "element-plus";
import { Context } from "../core/context.js";
const c = inject(Context),
  { t } = c;
const activeTab = ref("permissions");
const retentionDays = ref(30);
const logFile = ref("");
const logSettingsReady = ref(false);
async function loadLogSettings() {
  const settings = await c.manage("get_call_log_settings");
  retentionDays.value = settings.retentionDays;
  logFile.value = settings.file;
  logSettingsReady.value = true;
}
async function saveLogSettings() {
  await c.manage("save_call_log_settings", {
    retentionDays: retentionDays.value,
  });
  ElMessage.success(t("已保存"));
}
function selectTab(name) {
  if (name === "logs" && !logSettingsReady.value)
    void c.run("load-log-settings", loadLogSettings);
}
</script>
<template>
  <el-tabs v-model="activeTab" @tab-change="selectTab">
    <el-tab-pane
      :label="t('权限管理')"
      name="permissions"
      class="permissions-settings"
    >
      <fieldset
        class="form-section"
        v-for="[key, title, label, description] in [
          [
            'cookies',
            'Cookie 读取权限',
            '允许脚本读取 Cookie',
            '供 API 请求钩子和工具脚本读取 Cookie 使用。',
          ],
          [
            'tabs',
            '页签地址读取权限',
            '允许查找并复用已有页签',
            '添加未授权站点时，用页签地址查找已打开的网站。网站访问仍需单独授权。',
          ],
          [
            'bookmarks',
            '书签读取权限',
            '允许检索浏览器书签',
            '供内置工具搜索书签并辅助创建站点，不修改书签；网站访问仍需单独授权。',
          ],
        ]"
        :key="key"
      >
        <legend>{{ t(title) }}</legend>
        <div class="permission-row">
          <span>{{ t(label) }}</span><el-switch
            :model-value="c.permissions[key]"
            :loading="c.busy.has('permission:' + key)"
            :aria-label="t(label)"
            @change="(value) => c.setPermission(key, value)"
          />
        </div>
        <p class="muted" style="margin-top: 18px">
          {{ t(description)
          }}<template v-if="key === 'cookies'"
            ><br />{{ t("此权限适用于整个扩展，实际访问仍受网站授权限制。")
            }}<br />{{ t("浏览器自动携带 Cookie 无需此权限。") }}</template
          >
        </p>
      </fieldset>
    </el-tab-pane>
    <el-tab-pane :label="t('调用日志')" name="logs" class="log-settings">
      <fieldset class="form-section">
        <legend>{{ t("日志保留") }}</legend>
        <el-form label-position="top">
          <el-form-item v-if="logFile" :label="t('日志文件')">
            <el-input :model-value="logFile" readonly />
          </el-form-item>
          <el-form-item :label="t('日志保留天数')">
            <el-input-number
              v-model="retentionDays"
              :min="1"
              :max="3650"
              :precision="0"
              :disabled="!logSettingsReady"
            />
          </el-form-item>
          <p class="muted">
            {{ t("每天首次调用时清理过期日志，修改后于下一次调用生效。") }}
          </p>
          <div class="actions log-settings-actions">
            <el-button
              type="primary"
              :disabled="!logSettingsReady || !retentionDays"
              :loading="c.busy.has('save-log-settings')"
              @click="c.run('save-log-settings', saveLogSettings)"
              >{{ t("保存") }}</el-button
            >
            <el-button
              v-if="!logSettingsReady"
              @click="c.run('load-log-settings', loadLogSettings)"
              >{{ t("重试") }}</el-button
            >
          </div>
        </el-form>
      </fieldset>
    </el-tab-pane>
  </el-tabs>
</template>

<style scoped>
.permissions-settings,
.log-settings {
  max-width: 680px;
}
.log-settings-actions {
  justify-content: flex-end;
  margin-top: 18px;
}
.permissions-settings .permission-row > span,
.log-settings :deep(.el-form-item__label) {
  font-size: var(--el-font-size-base);
}
</style>
