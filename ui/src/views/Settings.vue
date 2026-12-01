<script setup>
import { inject } from "vue";
import { Context } from "../core/context.js";
const c = inject(Context),
  { t } = c;
</script>
<template>
  <section class="panel">
    <h2>{{ t("权限管理") }}</h2>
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
  </section>
</template>
