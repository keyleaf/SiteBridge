<script setup>
import TextTooltip from "../components/TextTooltip.vue";
import { computed, inject, ref, reactive, onUnmounted } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  Folder,
  Link,
  MoreFilled,
  CopyDocument,
} from "@element-plus/icons-vue";
import { Context } from "../core/context.js";
import {
  normalizeBaseUrl,
  permissionPattern,
} from "../../../extension/site-config.js";
import { groupBranch } from "../../../shared/groups.js";
import SpaceBreadcrumb from "../components/SpaceBreadcrumb.vue";
import GroupSelect from "../components/GroupSelect.vue";
import TransferDialog from "../components/TransferDialog.vue";
const c = inject(Context),
  { t, route } = c,
  parentId = computed(() =>
    route.value.view === "group" ? route.value.id : "",
  ),
  items = computed(() =>
    c.data.value.siteItems.filter(
      (i) =>
        i.workspaceId === c.workspaceId.value && i.parentId === parentId.value,
    ),
  ),
  locked = computed(() => !!c.subscription.value),
  siteOpen = ref(false),
  groupOpen = ref(false),
  formRef = ref(),
  site = reactive({ name: "", baseUrl: "", groupId: "" }),
  group = reactive({ id: "", name: "", parentId: "" }),
  removeOpen = ref(false),
  deletion = reactive({
    item: null,
    preview: null,
    cascade: false,
    confirmation: "",
  }),
  transfer = ref(),
  drag = ref(null),
  drop = reactive({ id: "", side: "", vertical: false });
function openCard(event, item) {
  if (event.target.closest("button,a,input,.el-dropdown")) return;
  void c.run("navigation", () =>
    c.go(item.type === "group" ? "group" : "site", item.id),
  );
}
function copy(text) {
  return navigator.clipboard.writeText(text);
}
async function copyLocation(item) {
  const space = c.data.value.workspaces.find(
    (space) => space.id === item.workspaceId,
  );
  const coordinates = JSON.stringify(
    { workspaceId: item.workspaceId, siteId: item.id },
    null,
    2,
  );
  await copy(
    t("ai.siteLocation", {
      workspace: space?.name || item.workspaceId,
      name: item.name,
      url: item.baseUrl,
      coordinates,
    }),
  );
  ElMessage.success(t("已复制 AI 定位信息"));
}
function newSite() {
  Object.assign(site, { name: "", baseUrl: "", groupId: parentId.value });
  siteOpen.value = true;
}
function editGroup(item) {
  Object.assign(group, {
    id: item?.id || "",
    name: item?.name || "",
    parentId: item?.parentId ?? parentId.value,
  });
  groupOpen.value = true;
}
function createSite() {
  let baseUrl;
  try {
    if (!site.name.trim()) throw new Error(t("请填写站点名称"));
    baseUrl = normalizeBaseUrl(site.baseUrl);
  } catch (e) {
    ElMessage.error(t(e.message));
    return;
  }
  const request = c.api.permissions.request({
    origins: [permissionPattern(baseUrl)],
  });
  void c.run("create-site", async () => {
    const granted = await request;
    await c.manage("upsert_site", {
      site: {
        id: crypto.randomUUID(),
        name: site.name.trim(),
        baseUrl,
        workspaceId: c.workspaceId.value,
        groupId: site.groupId,
        enabled: granted,
        allowWrite: false,
      },
    });
    siteOpen.value = false;
    await c.refresh();
  });
}
async function saveGroup() {
  if (!group.name.trim()) throw new Error(t("分组名称不能为空"));
  await c.manage("save_group", {
    group: {
      ...(group.id ? { id: group.id } : {}),
      workspaceId: c.workspaceId.value,
      name: group.name.trim(),
      parentId: group.parentId,
    },
  });
  groupOpen.value = false;
  await c.refresh();
}
async function action(command, item) {
  if (command === "export")
    return transfer.value.export(
      item.type === "group" ? "group" : "site",
      item.id,
    );
  if (command === "rename") {
    if (item.type === "group") editGroup(item);
    else {
      const { value } = await ElMessageBox.prompt(t("站点名称"), t("重命名"), {
        inputValue: item.name,
        inputValidator: (v) => !!v.trim() && v.length <= 80,
        confirmButtonText: t("保存"),
        cancelButtonText: t("取消"),
      });
      await c.manage("rename_site", { siteId: item.id, name: value.trim() });
      await c.refresh();
    }
  }
  if (command === "delete") {
    Object.assign(deletion, {
      item,
      cascade: false,
      confirmation: "",
      preview: null,
    });
    removeOpen.value = true;
    if (item.type === "group")
      deletion.preview = await c.manage("preview_delete_group", {
        groupId: item.id,
      });
  }
}
async function deleteItem() {
  const item = deletion.item;
  if (item.type === "group") {
    if (!deletion.preview) throw new Error(t("正在加载…"));
    await c.manage("delete_group", {
      groupId: item.id,
      options: {
        cascade: deletion.cascade,
        confirmation: deletion.confirmation,
        snapshot: deletion.preview.snapshot,
      },
    });
  } else
    await c.manage("delete_site", {
      siteId: item.id,
      expected: { name: item.name, baseUrl: item.baseUrl },
    });
  removeOpen.value = false;
  await c.refresh();
}
let clearDragPreview = () => {};
onUnmounted(() => clearDragPreview());
function start(event, item) {
  if (locked.value || event.target.closest("button,a,input")) {
    event.preventDefault();
    return;
  }
  drag.value = item;
  event.dataTransfer.setData("text/plain", item.id);
  event.dataTransfer.effectAllowed = "move";
  clearDragPreview();
  const preview = document.createElement("div");
  preview.className = "card-drag-preview";
  preview.setAttribute("aria-hidden", "true");
  preview.setAttribute("inert", "");
  const content = document.createElement("div");
  content.className = "card-drag-preview-content";
  const icon = event.currentTarget.querySelector(".card-title .el-icon");
  if (icon) content.append(icon.cloneNode(true));
  const title = document.createElement("span");
  title.textContent = item.name;
  content.append(title);
  preview.append(content);
  document.body.append(preview);
  const movePreview = (e) => {
    preview.style.left =
      Math.max(
        8,
        Math.min(window.innerWidth - preview.offsetWidth - 8, e.clientX + 16),
      ) + "px";
    preview.style.top =
      Math.max(
        8,
        Math.min(window.innerHeight - preview.offsetHeight - 8, e.clientY + 16),
      ) + "px";
  };
  movePreview(event);
  // Suppress Chrome's opaque native image; render the translucent preview ourselves.
  const image = document.createElement("canvas");
  image.width = image.height = 1;
  Object.assign(image.style, { position: "fixed", left: "-10000px", top: "0" });
  document.body.append(image);
  event.dataTransfer.setDragImage(image, 0, 0);
  const clear = () => {
    preview.remove();
    image.remove();
    document.removeEventListener("dragover", movePreview, true);
    document.removeEventListener("drop", clear, true);
    document.removeEventListener("dragend", clear, true);
    clearDragPreview = () => {};
  };
  clearDragPreview = clear;
  document.addEventListener("dragover", movePreview, true);
  document.addEventListener("drop", clear, true);
  document.addEventListener("dragend", clear, true);
}
function over(event, item) {
  if (!drag.value || item.id === drag.value.id) {
    drop.id = "";
    return;
  }
  event.preventDefault();
  const rect = event.currentTarget.getBoundingClientRect(),
    columns = getComputedStyle(
      event.currentTarget.parentElement,
    ).gridTemplateColumns.split(" ").length,
    ratio =
      columns > 1
        ? (event.clientX - rect.left) / rect.width
        : (event.clientY - rect.top) / rect.height;
  drop.vertical = columns === 1;
  drop.id = item.id;
  drop.side = ratio < 0.25 ? "before" : ratio > 0.75 ? "after" : "inside";
}
async function dropped(event, item) {
  event.preventDefault();
  const source = drag.value,
    side = drop.side;
  drag.value = null;
  drop.id = "";
  if (!source || source.id === item.id || locked.value) return;
  await c.run("move-card", async () => {
    if (side === "inside") {
      if (item.type === "group") {
        if (
          source.type === "group" &&
          groupBranch(c.groups.value, source.id).has(item.id)
        )
          throw new Error(t("不能移入自身或自己的子分组"));
        await c.manage(
          source.type === "group" ? "move_group" : "move_site_group",
          source.type === "group"
            ? { groupId: source.id, parentId: item.id }
            : { siteId: source.id, groupId: item.id },
        );
      } else {
        const { value } = await ElMessageBox.prompt(
          t("创建分组"),
          t("创建分组"),
          {
            inputValue: t("新建分组"),
            inputValidator: (v) => !!v.trim() && v.length <= 80,
            confirmButtonText: t("确认"),
            cancelButtonText: t("取消"),
          },
        );
        await c.manage("group_cards", {
          grouping: {
            name: value.trim(),
            parentId: parentId.value,
            source: { kind: source.type, id: source.id },
            targetSiteId: item.id,
          },
        });
      }
    } else {
      const ids = items.value.map((x) => x.id).filter((id) => id !== source.id),
        index = ids.indexOf(item.id);
      ids.splice(index + (side === "after" ? 1 : 0), 0, source.id);
      await c.manage("reorder_items", {
        itemIds: ids,
        parentId: parentId.value,
      });
    }
    await c.refresh();
    ElMessage.success(t("已保存"));
  });
}
</script>
<template>
  <div class="toolbar">
    <div class="breadcrumb-row"><SpaceBreadcrumb :group-id="parentId" /></div>
    <div class="actions">
      <el-button :disabled="locked" @click="transfer.importFile()">{{
        t("导入")
      }}</el-button><el-button @click="transfer.export()">{{
        t("导出")
      }}</el-button
      ><el-button
        :disabled="locked || !c.workspaceId.value"
        @click="editGroup()"
        >＋ {{ t("新建分组") }}</el-button
      ><el-button
        type="primary"
        :disabled="locked || !c.workspaceId.value"
        @click="newSite"
        >＋ {{ t("新建站点") }}</el-button
      >
    </div>
  </div>
  <div class="cards">
    <el-card
      v-for="item in items"
      :key="item.id"
      shadow="never"
      class="directory-card"
      :class="{
        'drop-target': drop.id === item.id,
        'drag-source': drag?.id === item.id,
      }"
      tabindex="0"
      role="link"
      :aria-label="item.name"
      @click="(event) => openCard(event, item)"
      @keydown.enter.self.prevent="(event) => openCard(event, item)"
      @keydown.space.self.prevent="(event) => openCard(event, item)"
      :draggable="!locked"
      @dragstart="(event) => start(event, item)"
      @dragover="(event) => over(event, item)"
      @dragleave="
        (event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) drop.id = '';
        }
      "
      @drop.stop="(event) => dropped(event, item)"
      @dragend="
        drag = null;
        drop.id = '';
      "
    >
      <span v-if="!locked" class="card-corner" />
      <div
        v-if="drop.id === item.id"
        class="drop-zones"
        :class="{ 'drop-zones-vertical': drop.vertical }"
        aria-hidden="true"
      >
        <span
          v-for="[side, label] in [
            ['before', '排在前面'],
            ['inside', item.type === 'group' ? '放入分组' : '创建分组'],
            ['after', '排在后面'],
          ]"
          :key="side"
          class="drop-zone"
          :class="{ 'is-active': drop.side === side }"
          ><span v-if="drop.side === side" class="drop-label">{{
            t(label)
          }}</span
          ><span v-if="drop.side === side" class="drop-zone-emoji">{{
            side === "before" ? "👈" : side === "after" ? "👉" : "👇"
          }}</span></span
        >
      </div>
      <div class="card-top">
        <div class="card-title">
          <el-icon size="22"
            ><component :is="item.type === 'group' ? Folder : Link"
          /></el-icon>
          <TextTooltip :content="item.name" :disabled="!!drag"
            ><h3>{{ item.name }}</h3></TextTooltip
          >
        </div>
        <div class="card-actions">
          <TextTooltip
            v-if="item.type === 'site'"
            :content="t('复制 AI 定位信息')"
            :disabled="!!drag"
          >
            <el-button
              text
              :icon="CopyDocument"
              :aria-label="t('复制 AI 定位信息')"
              :loading="c.busy.has('copy-location:' + item.id)"
              @click.stop="
                c.run('copy-location:' + item.id, () => copyLocation(item))
              "
            />
          </TextTooltip>
          <el-dropdown
            trigger="click"
            @command="
              (command) => c.run('card-action', () => action(command, item))
            "
            ><el-button
              text
              class="more-button"
              :icon="MoreFilled"
              :aria-label="t('更多操作')"
            /><template #dropdown
              ><el-dropdown-menu
                ><el-dropdown-item command="export">{{
                  t("导出")
                }}</el-dropdown-item
                ><el-dropdown-item v-if="!locked" command="rename">{{
                  t("重命名")
                }}</el-dropdown-item
                ><el-dropdown-item v-if="!locked" command="delete" divided>{{
                  t("删除")
                }}</el-dropdown-item></el-dropdown-menu
              ></template
            ></el-dropdown
          >
        </div>
      </div>
      <template v-if="item.type === 'site'"
        ><div class="site-url">
          <TextTooltip :content="item.baseUrl" :disabled="!!drag"
            ><a
              :href="item.baseUrl"
              target="_blank"
              rel="noopener noreferrer"
              >{{ item.baseUrl }}</a
            ></TextTooltip
          >
        </div>
        <div class="card-meta">
          <el-tag
            size="small"
            :type="
              c.data.value.allowedSitesByWorkspace?.[
                c.workspaceId.value
              ]?.includes(item.id)
                ? 'success'
                : 'info'
            "
            >{{
              t(
                c.data.value.allowedSitesByWorkspace?.[
                  c.workspaceId.value
                ]?.includes(item.id)
                  ? "已启用"
                  : "未授权",
              )
            }}</el-tag><el-tag size="small" type="info"
            >{{ c.configs.value[item.id]?.tools.length || 0 }}
            {{ t("工具") }}</el-tag
          >
        </div></template
      >
      <p v-else class="muted">
        {{
          c.data.value.siteItems.filter(
            (i) =>
              i.workspaceId === c.workspaceId.value && i.parentId === item.id,
          ).length
        }}
        {{ t("项") }}
      </p></el-card
    >
  </div>
  <el-empty v-if="!items.length" :description="t('暂无数据')" />
  <el-dialog
    v-model="siteOpen"
    :title="t('新建站点')"
    width="560px"
    destroy-on-close
    ><el-form ref="formRef" :model="site" label-position="top"
      ><el-form-item :label="t('站点名称')" required
        ><el-input v-model="site.name" maxlength="80" /></el-form-item
      ><el-form-item :label="t('站点地址')" required
        ><el-input
          v-model="site.baseUrl"
          placeholder="https://example.com" /></el-form-item
      ><el-form-item :label="t('所属分组')"
        ><GroupSelect v-model="site.groupId" /></el-form-item
    ></el-form>
    <p class="muted">
      {{
        t(
          "允许插件访问本站点，分析页面与接口，并按规则使用本站点登录 Token。后续分析可生成查询、新增、修改、删除等工具；生成配置不执行业务修改。",
        )
      }}
    </p>
    <template #footer
      ><el-button @click="siteOpen = false">{{ t("取消") }}</el-button
      ><el-button
        type="primary"
        :loading="c.busy.has('create-site')"
        @click="createSite"
        >{{ t("授权并创建") }}</el-button
      ></template
    ></el-dialog
  >
  <el-dialog
    v-model="groupOpen"
    :title="t(group.id ? '重命名' : '新建分组')"
    width="480px"
    ><el-form label-position="top"
      ><el-form-item :label="t('分组名称')" required
        ><el-input v-model="group.name" maxlength="80" /></el-form-item
      ><el-form-item :label="t('所属分组')"
        ><GroupSelect
          v-model="group.parentId"
          :exclude="group.id" /></el-form-item></el-form
    ><template #footer
      ><el-button @click="groupOpen = false">{{ t("取消") }}</el-button
      ><el-button
        type="primary"
        :loading="c.busy.has('save-group')"
        @click="c.run('save-group', saveGroup)"
        >{{ t("保存") }}</el-button
      ></template
    ></el-dialog
  >
  <el-dialog v-model="removeOpen" :title="t('删除')" width="500px"
    ><el-alert
      :title="deletion.item?.name"
      type="warning"
      :closable="false"
    /><template v-if="deletion.item?.type === 'group'"
      ><p class="muted">
        {{ deletion.preview?.groupCount || 0 }} {{ t("分组") }} ·
        {{ deletion.preview?.siteCount || 0 }} {{ t("站点") }}
      </p>
      <el-checkbox v-model="deletion.cascade">{{
        t("将子项一并删除")
      }}</el-checkbox><el-input
        v-if="deletion.cascade"
        v-model="deletion.confirmation"
        :placeholder="deletion.item?.name"
    /></template>
    <p v-else>
      {{ t("将同时删除本站点的工具、网站说明、认证配置，此操作不可恢复。") }}
    </p>
    <template #footer
      ><el-button @click="removeOpen = false">{{ t("取消") }}</el-button
      ><el-button
        type="danger"
        :loading="c.busy.has('delete-item')"
        @click="c.run('delete-item', deleteItem)"
        >{{ t("删除") }}</el-button
      ></template
    ></el-dialog
  ><TransferDialog ref="transfer" />
</template>
