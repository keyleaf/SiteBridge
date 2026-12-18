<script setup>
import { createCardDragPreview } from "../core/card-drag-preview.js";
import TextTooltip from "../components/TextTooltip.vue";
import { inject, ref, reactive, computed, onUnmounted } from "vue";
import { ElMessage } from "element-plus";
import { Grid, MoreFilled, CopyDocument, Lock } from "@element-plus/icons-vue";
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
const drag = ref(null),
  drop = reactive({ id: "", side: "", vertical: false });
let clearDragPreview = () => {};
function endDrag() {
  drag.value = null;
  drop.id = "";
  clearDragPreview();
}
onUnmounted(endDrag);
function start(event, space) {
  if (
    c.busy.has("reorder-spaces") ||
    event.target.closest("button,a,input,.el-dropdown")
  ) {
    event.preventDefault();
    return;
  }
  drag.value = space;
  event.dataTransfer.setData("text/plain", space.id);
  event.dataTransfer.effectAllowed = "move";
  clearDragPreview();
  clearDragPreview = createCardDragPreview(event, space.name);
}
function over(event, space) {
  if (!drag.value || drag.value.id === space.id) {
    drop.id = "";
    return;
  }
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  const rect = event.currentTarget.getBoundingClientRect();
  drop.vertical =
    getComputedStyle(
      event.currentTarget.parentElement,
    ).gridTemplateColumns.split(" ").length === 1;
  const ratio = drop.vertical
    ? (event.clientY - rect.top) / rect.height
    : (event.clientX - rect.left) / rect.width;
  drop.id = space.id;
  drop.side = ratio < 0.5 ? "before" : "after";
}
async function dropped(event, space) {
  event.preventDefault();
  const source = drag.value,
    side = drop.side;
  endDrag();
  if (!source || source.id === space.id || !side) return;
  await c.run("reorder-spaces", async () => {
    const ids = data.value.workspaces
      .map((w) => w.id)
      .filter((id) => id !== source.id);
    const index = ids.indexOf(space.id);
    if (index < 0) return;
    ids.splice(index + (side === "after" ? 1 : 0), 0, source.id);
    await c.manage("reorder_workspaces", { workspaceIds: ids });
    await c.refresh();
    ElMessage.success(t("已保存"));
  });
}
function openCard(event, space) {
  if (event.target.closest("button,a,input,.el-dropdown")) return;
  void c.run("navigation", () => c.go("sites", "", "tools", space.id));
}
function stats(space) {
  const items = data.value.siteItems.filter(
    (item) => item.workspaceId === space.id,
  );
  return {
    sites: items.filter((item) => item.type === "site").length,
    groups: items.filter((item) => item.type === "group").length,
    tools: Object.values(
      data.value.configsByWorkspace?.[space.id] || {},
    ).reduce((sum, config) => sum + (config.tools?.length || 0), 0),
  };
}
async function copyLocation(space) {
  await navigator.clipboard.writeText(
    t("ai.workspaceLocation", {
      workspace: space.name,
      coordinates: JSON.stringify({ workspaceId: space.id }, null, 2),
    }),
  );
  ElMessage.success(t("已复制 AI 定位信息"));
}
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
const isLocked = (id) => data.value.lockedWorkspaceIds.includes(id);
async function action(command, space) {
  if (command === "lock") {
    const locked = !isLocked(space.id);
    await c.manage("set_workspace_lock", { workspaceId: space.id, locked });
    await c.refresh();
    ElMessage.success(t(locked ? "配置已锁定" : "配置已解锁"));
  }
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
      :class="{
        'drop-target': drop.id === space.id,
        'drag-source': drag?.id === space.id,
      }"
      :draggable="!c.busy.has('reorder-spaces')"
      @dragstart="(event) => start(event, space)"
      @dragover="(event) => over(event, space)"
      @dragleave="
        (event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) drop.id = '';
        }
      "
      @drop.stop="(event) => dropped(event, space)"
      @dragend="endDrag"
      tabindex="0"
      role="link"
      :aria-label="space.name"
      @click="(event) => openCard(event, space)"
      @keydown.enter.self.prevent="(event) => openCard(event, space)"
      @keydown.space.self.prevent="(event) => openCard(event, space)"
    >
      <span class="card-corner" />
      <div
        v-if="drop.id === space.id"
        class="drop-zones workspace-drop-zones"
        :class="{ 'drop-zones-vertical': drop.vertical }"
        aria-hidden="true"
      >
        <span
          v-for="side in ['before', 'after']"
          :key="side"
          class="drop-zone"
          :class="{ 'is-active': drop.side === side }"
        >
          <span v-if="drop.side === side" class="drop-label">{{
            t(side === "before" ? "排在前面" : "排在后面")
          }}</span>
          <span v-if="drop.side === side" class="drop-zone-emoji">{{
            side === "before" ? "👈" : "👉"
          }}</span>
        </span>
      </div>
      <div class="card-top">
        <div class="card-title">
          <el-icon size="22"><Grid /></el-icon>
          <TextTooltip overflow-only :content="space.name" :disabled="!!drag"
            ><h3>{{ space.name }}</h3></TextTooltip
          >
        </div>
        <div class="card-actions">
          <TextTooltip
            v-if="isLocked(space.id)"
            :content="t('配置已锁定')"
            :disabled="!!drag"
          >
            <el-icon
              class="workspace-lock-icon"
              role="img"
              :aria-label="t('配置已锁定')"
              ><Lock
            /></el-icon>
          </TextTooltip>
          <TextTooltip :content="t('复制 AI 定位信息')">
            <el-button
              text
              :icon="CopyDocument"
              :aria-label="t('复制 AI 定位信息')"
              :loading="c.busy.has('copy-space:' + space.id)"
              @click.stop="
                c.run('copy-space:' + space.id, () => copyLocation(space))
              "
            />
          </TextTooltip>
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
                ><el-dropdown-item
                  command="rename"
                  :disabled="isLocked(space.id)"
                  >{{ t("重命名") }}</el-dropdown-item
                ><el-dropdown-item
                  command="default"
                  :disabled="space.id === data.defaultWorkspaceId"
                  >{{ t("设为 AI 默认空间") }}</el-dropdown-item
                ><el-dropdown-item command="lock">{{
                  t(isLocked(space.id) ? "解锁配置" : "锁定配置")
                }}</el-dropdown-item
                ><el-dropdown-item command="export">{{
                  t("导出")
                }}</el-dropdown-item
                ><el-dropdown-item
                  command="delete"
                  :disabled="isLocked(space.id)"
                  divided
                  >{{ t("删除") }}</el-dropdown-item
                ></el-dropdown-menu
              ></template
            ></el-dropdown
          >
        </div>
      </div>
      <p class="muted workspace-statistics">
        <span>{{ stats(space).sites }} {{ t("站点") }}</span>
        <span>{{ stats(space).groups }} {{ t("分组") }}</span>
        <span>{{ stats(space).tools }} {{ t("工具") }}</span>
      </p>
      <div class="card-meta">
        <TextTooltip
          v-if="space.id === data.defaultWorkspaceId"
          :content="t('AI 默认空间')"
        >
          <el-tag size="small" type="success" :aria-label="t('AI 默认空间')"
            >AI</el-tag
          >
        </TextTooltip>
        <TextTooltip
          v-if="subscriptionForWorkspace(data.subscriptions, space.id)"
          :content="subscriptionForWorkspace(data.subscriptions, space.id).name"
        >
          <a
            class="subscription-link"
            :href="
              '#sharing/' +
              encodeURIComponent(
                subscriptionForWorkspace(data.subscriptions, space.id).id,
              ) +
              '/subscriptions?workspaceId=' +
              encodeURIComponent(space.id)
            "
            :aria-label="
              t('查看订阅') +
              ': ' +
              subscriptionForWorkspace(data.subscriptions, space.id).name
            "
            @click.prevent.stop="
              c.run('navigation', () =>
                c.go(
                  'sharing',
                  subscriptionForWorkspace(data.subscriptions, space.id).id,
                  'subscriptions',
                  space.id,
                ),
              )
            "
          >
            <el-tag size="small"
              >{{ t("订阅") }} ·
              {{
                subscriptionForWorkspace(data.subscriptions, space.id).name
              }}</el-tag
            >
          </a>
        </TextTooltip>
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
