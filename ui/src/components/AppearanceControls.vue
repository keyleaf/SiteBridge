<script setup>
import ReleaseUpdate from "./ReleaseUpdate.vue";
import { ElTooltip } from "element-plus";
import { computed, inject, onUnmounted, ref } from "vue";
import { Check, Moon, Sunny } from "@element-plus/icons-vue";
import { Context } from "../core/context.js";
const c = inject(Context);
const languageOpen = ref(false);
const { t, preferences } = c;
const media = matchMedia("(prefers-color-scheme: dark)");
const systemDark = ref(media.matches);
const updateSystem = (event) => (systemDark.value = event.matches);
media.addEventListener("change", updateSystem);
onUnmounted(() => media.removeEventListener("change", updateSystem));
const dark = computed(() =>
  preferences.theme === "system"
    ? systemDark.value
    : preferences.theme === "dark",
);
function setTheme(value) {
  preferences.theme = value ? "dark" : "light";
  void c.run("preferences", c.savePreferences);
}
function setLanguage(value) {
  preferences.language = value;
  void c.run("preferences", c.savePreferences);
}
</script>
<template>
  <div class="appearance-controls">
    <ReleaseUpdate />
    <el-tooltip
      placement="bottom"
      :show-after="250"
      :content="t(dark ? '切换到浅色' : '切换到深色')"
    >
      <el-switch
        class="theme-toggle"
        :model-value="dark"
        :aria-label="t('主题')"
        :active-action-icon="Moon"
        :inactive-action-icon="Sunny"
        @change="setTheme"
      />
    </el-tooltip>
    <el-tooltip
      placement="bottom"
      :show-after="250"
      :content="t('语言')"
      :disabled="languageOpen"
    >
      <span class="language-control">
        <el-dropdown
          trigger="click"
          @visible-change="languageOpen = $event"
          placement="bottom-end"
          @command="setLanguage"
        >
          <el-button class="language-trigger" text :aria-label="t('语言')">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="m12.87 15.07-2.54-2.51.03-.03A17.52 17.52 0 0 0 14.07 6H17V4h-7V2H8v2H1v2h11.17A15.65 15.65 0 0 1 9 11.35 15.6 15.6 0 0 1 6.69 8h-2a17.58 17.58 0 0 0 3 4.56L2.6 17.58 4 19l5-5 3.11 3.11.76-2.04ZM18.5 10h-2L12 22h2l1.12-3h4.75L21 22h2l-4.5-12Zm-2.62 7 1.62-4.33L19.12 17h-3.24Z"
              />
            </svg>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item
                v-for="language in [
                  { value: 'zh-CN', label: '中文' },
                  { value: 'en', label: 'English' },
                ]"
                :key="language.value"
                :command="language.value"
              >
                <span>{{ language.label }}</span>
                <el-icon v-if="preferences.language === language.value"
                  ><Check
                /></el-icon>
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </span>
    </el-tooltip>
    <el-link
      href="https://github.com/keyleaf/SiteBridge"
      target="_blank"
      rel="noopener noreferrer"
      >GitHub</el-link
    >
  </div>
</template>
<style scoped>
.appearance-controls {
  display: flex;
  align-items: center;
  gap: 24px;
  flex-shrink: 0;
}
.theme-toggle {
  --el-switch-on-color: var(--el-fill-color-dark);
  --el-switch-off-color: var(--el-fill-color-light);
  --el-switch-border-color: var(--el-border-color);
}
.theme-toggle :deep(.el-switch__action) {
  background: var(--el-bg-color);
  color: var(--el-text-color-primary);
}
.theme-toggle :deep(.el-switch__action .el-icon) {
  width: 14px;
  height: 14px;
  font-size: 14px;
}
.language-control {
  display: flex;
}
.language-trigger {
  width: 32px;
  height: 32px;
  padding: 3px;
  color: var(--el-text-color-primary);
}
.language-trigger svg {
  width: 24px;
  height: 24px;
  fill: currentColor;
}
@media (max-width: 760px) {
  .appearance-controls {
    gap: 14px;
  }
}
</style>
