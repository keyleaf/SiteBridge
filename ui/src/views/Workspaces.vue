<script setup>
import TextTooltip from "../components/TextTooltip.vue";
import { inject, ref, reactive, computed } from "vue";
import { ElMessage } from "element-plus";
import { Grid, MoreFilled } from "@element-plus/icons-vue";
import { Context } from "../core/context.js";
import { subscriptionForWorkspace } from "../../../shared/subscriptions.js";
import TransferDialog from "../components/TransferDialog.vue";
const c = inject(Context),
  { t, data } = c,
  edit = ref(false),
  removing = ref(false),
  form = ref(),
  draft = reactive({ id: "", name: "" }),
  deletion = reactive({ space: null, replacement: "" }),
  transfer = ref();
const subscription = computed(() =>
  subscriptionForWorkspace(data.value.subscriptions, draft.id),
);
function open(space) {
  Object.assign(draft, { id: space?.id || "", name: space?.name || "" });
  edit.value = true;
}
async function save(clearAlias = false) {
  await form.value.validate();
  await c.manage("save_workspace", {
    workspace: {
      ...(draft.id ? { id: draft.id } : {}),
      name: draft.name,
      ...(clearAlias ? { clearAlias: true } : {}),
    },
  });
  edit.value = false;
  await c.refresh();
}
function remove(space) {
  deletion.space = space;
  deletion.replacement =
    data.value.workspaces.find((w) => w.id !== space.id)?.id || "";
  removing.value = true;
}
async function confirmDelete() {
  await c.manage("delete_workspace", {
    workspaceId: deletion.space.id,
    replacement: deletion.replacement,
  });
  removing.value = false;
  await c.refresh();
}
async function action(command, space) {
  if (command === "rename") open(space);
  if (command === "delete") remove(space);
  if (command === "default") {
    await c.manage("set_default_workspace", { workspaceId: space.id });
    await c.refresh();
  }
  if (command === "export") transfer.value.export("workspace", space.id);
}
</script>
<template>
  <div class="toolbar">
    <span></span>
    <div class="actions">
      <el-button @click="transfer.importFile()">{{
        t("导入")
      }}</el-button><el-button @click="transfer.export()">{{
        t("导出")
      }}</el-button
      ><el-button type="primary" @click="open()"
        >＋ {{ t("新建工作空间") }}</el-button
      >
    </div>
  </div>
  <div class="cards">
    <el-card
      v-for="space in data.workspaces"
      :key="space.id"
      shadow="never"
      class="directory-card"
      ><div class="card-top">
        <div
          class="card-title"
          @click="
            c.run('navigation', () => c.go('sites', '', 'tools', space.id))
          "
        >
          <el-icon><Grid /></el-icon>
          <TextTooltip :content="space.name"
            ><h3>{{ space.name }}</h3></TextTooltip
          >
        </div>
        <el-dropdown
          trigger="click"
          @command="
            (command) => c.run('space-action', () => action(command, space))
          "
          ><el-button
            text
            class="more-button"
            :icon="MoreFilled"
            :aria-label="t('更多操作')"
          /><template #dropdown
            ><el-dropdown-menu
              ><el-dropdown-item command="rename">{{
                t("重命名")
              }}</el-dropdown-item
              ><el-dropdown-item command="default">{{
                t("设为 AI 默认空间")
              }}</el-dropdown-item
              ><el-dropdown-item command="export">{{
                t("导出")
              }}</el-dropdown-item
              ><el-dropdown-item command="delete" divided>{{
                t("删除")
              }}</el-dropdown-item></el-dropdown-menu
            ></template
          ></el-dropdown
        >
      </div>
      <p class="muted">
        {{ data.sites.filter((s) => s.workspaceId === space.id).length }}
        {{ t("站点") }}
      </p>
      <div class="card-meta">
        <el-tag v-if="space.id === data.defaultWorkspaceId">{{
          t("AI 默认空间")
        }}</el-tag><el-tag
          v-if="subscriptionForWorkspace(data.subscriptions, space.id)"
          type="info"
          >{{ t("订阅") }} ·
          {{
            subscriptionForWorkspace(data.subscriptions, space.id).name
          }}</el-tag
        >
      </div></el-card
    >
  </div>
  <el-empty v-if="!data.workspaces.length" :description="t('暂无工作空间')"
    ><el-button type="primary" @click="open()">{{
      t("新建工作空间")
    }}</el-button></el-empty
  >
  <el-dialog
    v-model="edit"
    :title="t(draft.id ? '重命名' : '新建工作空间')"
    width="480px"
    destroy-on-close
    ><el-form
      ref="form"
      :model="draft"
      label-position="top"
      @submit.prevent="c.run('save-space', () => save())"
      ><el-form-item
        :label="t('工作空间名称')"
        prop="name"
        :rules="[{ required: true, message: t('工作空间名称不能为空') }]"
        ><el-input
          v-model="draft.name"
          maxlength="80"
          autofocus
          @keyup.enter="
            c.run('save-space', () => save())
          " /></el-form-item></el-form
    ><template #footer
      ><div class="dialog-footer">
        <el-button
          v-if="subscription"
          @click="c.run('save-space', () => save(true))"
          >{{ t("使用来源名称") }}</el-button><el-button
          @click="edit = false"
          >{{ t("取消") }}</el-button
        ><el-button
          type="primary"
          :loading="c.busy.has('save-space')"
          @click="c.run('save-space', () => save())"
          >{{ t("保存") }}</el-button
        >
      </div></template
    ></el-dialog
  >
  <el-dialog v-model="removing" :title="t('删除工作空间')" width="500px"
    ><el-alert :closable="false" type="warning" :title="deletion.space?.name" />
    <p>
      {{ t("将同时删除空间内的分组、站点、工具、认证配置，此操作不可恢复。") }}
    </p>
    <el-form
      v-if="
        deletion.space?.id === data.defaultWorkspaceId &&
        data.workspaces.length > 1
      "
      label-position="top"
      ><el-form-item :label="t('新的 AI 默认空间')"
        ><el-select v-model="deletion.replacement"
          ><el-option
            v-for="space in data.workspaces.filter(
              (s) => s.id !== deletion.space.id,
            )"
            :key="space.id"
            :value="space.id"
            :label="space.name" /></el-select></el-form-item></el-form
    ><template #footer
      ><el-button @click="removing = false">{{ t("取消") }}</el-button
      ><el-button
        type="danger"
        :loading="c.busy.has('delete-space')"
        @click="c.run('delete-space', confirmDelete)"
        >{{ t("删除") }}</el-button
      ></template
    ></el-dialog
  ><TransferDialog ref="transfer" />
</template>
