<script setup>
import { inject, ref } from "vue";
import { ElMessage } from "element-plus";
import { validateDownloadFolder } from "../../../extension/download-settings.js";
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
const downloadFolder = ref("");
const downloadBase = ref("");
async function loadDownloadSettings() {
  const saved = await c.api.storage.local.get([
    "downloadSubdirectory",
    "downloadBaseDirectory",
  ]);
  downloadFolder.value = saved.downloadSubdirectory || "";
  downloadBase.value = saved.downloadBaseDirectory || "";
  if (!downloadBase.value && c.permissions.downloads) {
    const items = await c.api.downloads.search({
      state: "complete",
      orderBy: ["-startTime"],
      limit: 100,
    });
    const item = items.find((item) => item.byExtensionId === c.api.runtime.id);
    if (item && !downloadFolder.value)
      downloadBase.value = item.filename
        .replaceAll("\\", "/")
        .split("/")
        .slice(0, -1)
        .join("/");
  }
}
async function saveDownloadSettings() {
  const folder = validateDownloadFolder(downloadFolder.value);
  await c.api.storage.local.set({ downloadSubdirectory: folder });
  ElMessage.success(t("已保存"));
}
function selectTab(name) {
  if (name === "downloads")
    void c.run("load-download-settings", loadDownloadSettings);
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
            'downloads',
            '文件下载权限',
            '允许下载站点文件',
            '通过 Chrome 下载已授权站点附件，完成后向 AI 返回本地文件路径。',
          ],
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
    <el-tab-pane :label="t('文件下载')" name="downloads" class="log-settings">
      <fieldset class="form-section">
        <legend>{{ t("下载目录") }}</legend>
        <el-form label-position="top">
          <el-form-item :label="t('下载目录')">
            <el-input
              v-model="downloadFolder"
              clearable
              :placeholder="t('子目录，例如：SiteBridge')"
            >
              <template #prepend>{{
                downloadBase
                  ? downloadBase + "/"
                  : t("Chrome 默认下载目录") + "/"
              }}</template>
            </el-input>
          </el-form-item>
          <div class="actions log-settings-actions">
            <el-button
              type="primary"
              @click="c.run('save-download-settings', saveDownloadSettings)"
              >{{ t("保存") }}</el-button
            >
          </div>
        </el-form>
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
            {{ t("本地服务或 MCP 客户端连接时，每天清理一次过期日志。修改保留天数后立即清理。") }}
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
.permissions-settings > .form-section,
.log-settings > .form-section {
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
