<script setup>
import ShareNotes from "./ShareNotes.vue";
import { generateShareNotes } from "../core/share-notes.js";
import { requestTransferPassword } from "../core/transfer-password.js";
import {
  decryptConfig,
  encryptConfig,
} from "../../../shared/backup-encryption.js";
import TextTooltip from "./TextTooltip.vue";
import { computed, inject, ref, nextTick } from "vue";
import { ElMessage } from "element-plus";
import { Grid, Folder, Link, Tools } from "@element-plus/icons-vue";
import { Context } from "../core/context.js";
import {
  exportTransfer,
  parseTransfer,
  parseTransferFile,
  serializeTransfer,
  serializeTransferFile,
} from "../../../shared/transfer.js";
import { itemKey } from "../../../shared/site-items.js";
import { groupBranch } from "../../../shared/groups.js";
import { CONFIG_FILES } from "../../../shared/config-file.js";
const c = inject(Context),
  { t } = c,
  open = ref(false),
  tree = ref(),
  file = ref(),
  data = ref({ workspaces: [], groups: [], sites: [] }),
  active = ref(null),
  filter = ref(""),
  mode = ref("export"),
  title = ref(""),
  submitText = ref(""),
  callback = ref(null),
  allowEncryption = ref(false),
  encryptSelection = ref(false),
  publishing = ref(false),
  previousShare = ref(),
  description = ref(""),
  notes = ref(""),
  generated = ref(""),
  enabledSites = ref(new Set()),
  selectedTools = ref(new Set()),
  selectedNodes = ref(new Set()),
  initialKeys = ref([]),
  allContent = ref(false),
  someContent = ref(false),
  targetWorkspaceId = ref();
const nodeKey = (kind, item) =>
    kind === "space"
      ? "w:" + item.id
      : (kind === "site" ? "s:" : "g:") + itemKey(item),
  toolKey = (site, name) => itemKey(site) + "\0" + name;
const nodes = computed(() => {
  function children(wid, pid = "") {
    const entries = [
      ...data.value.groups
        .filter((g) => g.workspaceId === wid && g.parentId === pid)
        .map((item) => ({ kind: "group", item })),
      ...data.value.sites
        .filter((s) => s.workspaceId === wid && s.groupId === pid)
        .map((item) => ({ kind: "site", item })),
    ];
    const positions = new Map(
      (data.value.itemOrder || []).map((key, i) => [key, i]),
    );
    entries.sort(
      (a, b) =>
        (positions.get(itemKey(a.item)) ?? Infinity) -
        (positions.get(itemKey(b.item)) ?? Infinity),
    );
    return entries.map(({ kind, item }) => ({
      key: nodeKey(kind, item),
      label: item.name,
      kind,
      item,
      children: kind === "group" ? children(wid, item.id) : [],
    }));
  }
  return data.value.workspaces.map((w) => ({
    key: nodeKey("space", w),
    label: w.name,
    kind: "space",
    item: w,
    children: children(w.id),
  }));
});
const activeSite = computed(() =>
    active.value?.kind === "site"
      ? data.value.sites.find((s) => itemKey(s) === itemKey(active.value.item))
      : null,
  ),
  visibleTools = computed(
    () =>
      activeSite.value?.tools.filter((tool) =>
        [tool.name, tool.description].some((v) =>
          (v || "").toLowerCase().includes(filter.value.toLowerCase()),
        ),
      ) || [],
  ),
  allTools = computed(
    () =>
      visibleTools.value.length > 0 &&
      visibleTools.value.every((tool) =>
        selectedTools.value.has(toolKey(activeSite.value, tool.name)),
      ),
  ),
  someTools = computed(
    () =>
      visibleTools.value.some((tool) =>
        selectedTools.value.has(toolKey(activeSite.value, tool.name)),
      ) && !allTools.value,
  );
function descendants(node) {
  const result = [node];
  for (const child of node.children) result.push(...descendants(child));
  return result;
}
function updateTree() {
  function walk(node) {
    const model = tree.value?.getNode(node.key);
    if (!model) return;
    if (node.kind === "site") {
      const enabled = enabledSites.value.has(itemKey(node.item)),
        all = node.item.tools.every((tool) =>
          selectedTools.value.has(toolKey(node.item, tool.name)),
        );
      model.checked = enabled && all;
      model.indeterminate = enabled && !all;
    } else if (node.children.length) {
      node.children.forEach(walk);
      const children = node.children.map((n) => tree.value.getNode(n.key));
      model.checked = children.every((n) => n.checked && !n.indeterminate);
      model.indeterminate =
        !model.checked && children.some((n) => n.checked || n.indeterminate);
    } else {
      model.checked = selectedNodes.value.has(node.key);
      model.indeterminate = false;
    }
  }
  nodes.value.forEach(walk);
  const roots = nodes.value
    .map((node) => tree.value?.getNode(node.key))
    .filter(Boolean);
  allContent.value =
    roots.length > 0 &&
    roots.every((node) => node.checked && !node.indeterminate);
  someContent.value =
    !allContent.value &&
    roots.some((node) => node.checked || node.indeterminate);
}
function toggleContent(value) {
  enabledSites.value.clear();
  selectedTools.value.clear();
  selectedNodes.value.clear();
  if (value) {
    for (const node of nodes.value.flatMap(descendants)) {
      selectedNodes.value.add(node.key);
      if (node.kind === "site") {
        enabledSites.value.add(itemKey(node.item));
        for (const tool of node.item.tools)
          selectedTools.value.add(toolKey(node.item, tool.name));
      }
    }
  }
  tree.value?.setCheckedKeys(value ? [...selectedNodes.value] : []);
  updateTree();
}
function check(node) {
  const checked = tree.value.getNode(node.key).checked;
  for (const n of descendants(node)) {
    if (checked) selectedNodes.value.add(n.key);
    else selectedNodes.value.delete(n.key);
    if (n.kind === "site") {
      const key = itemKey(n.item);
      if (checked) enabledSites.value.add(key);
      else enabledSites.value.delete(key);
      for (const tool of n.item.tools) {
        if (checked) selectedTools.value.add(toolKey(n.item, tool.name));
        else selectedTools.value.delete(toolKey(n.item, tool.name));
      }
    }
  }
  updateTree();
}
function selectTool(tool, value) {
  const key = toolKey(activeSite.value, tool.name);
  if (value) selectedTools.value.add(key);
  else selectedTools.value.delete(key);
  enabledSites.value.add(itemKey(activeSite.value));
  updateTree();
}
function toggleAll(value) {
  for (const tool of visibleTools.value) {
    const key = toolKey(activeSite.value, tool.name);
    if (value) selectedTools.value.add(key);
    else selectedTools.value.delete(key);
  }
  enabledSites.value.add(itemKey(activeSite.value));
  updateTree();
}
function chosen() {
  const sites = data.value.sites
      .filter((s) => enabledSites.value.has(itemKey(s)))
      .map((s) => ({
        ...s,
        tools: s.tools.filter((tool) =>
          selectedTools.value.has(toolKey(s, tool.name)),
        ),
      })),
    groupIds = new Set(
      data.value.groups
        .filter((g) => {
          const node = tree.value?.getNode(nodeKey("group", g));
          return node?.checked || node?.indeterminate;
        })
        .map(itemKey),
    );
  function ancestors(wid, id) {
    let g = data.value.groups.find((g) => g.workspaceId === wid && g.id === id);
    while (g) {
      groupIds.add(itemKey(g));
      g = data.value.groups.find(
        (x) => x.workspaceId === wid && x.id === g.parentId,
      );
    }
  }
  for (const s of sites) ancestors(s.workspaceId, s.groupId);
  for (const g of data.value.groups.filter((g) => groupIds.has(itemKey(g))))
    ancestors(g.workspaceId, g.parentId);
  const groups = data.value.groups.filter((g) => groupIds.has(itemKey(g))),
    wids = new Set([...sites, ...groups].map((i) => i.workspaceId));
  for (const w of data.value.workspaces) {
    const n = tree.value?.getNode(nodeKey("space", w));
    if (n?.checked || n?.indeterminate) wids.add(w.id);
  }
  const ids = new Set([...sites, ...groups].map(itemKey));
  return {
    ...data.value,
    workspaces: data.value.workspaces.filter((w) => wids.has(w.id)),
    groups,
    sites,
    itemOrder: data.value.itemOrder?.filter((id) => ids.has(id)),
  };
}
function scope() {
  const full = (kind, list) =>
    list.filter((item) => {
      const node = tree.value?.getNode(nodeKey(kind, item));
      return node?.checked && !node?.indeterminate;
    });
  return {
    spaces: full("space", data.value.workspaces).map((w) => w.id),
    groups: full("group", data.value.groups).map(itemKey),
    sites: full("site", data.value.sites).map(itemKey),
    selectedSites: [...enabledSites.value],
    tools: [...selectedTools.value],
    excludedSpaces: [],
  };
}
async function choose(payload, custom = {}) {
  data.value = parseTransfer(payload);
  mode.value = custom.importing ? "import" : "custom";
  title.value = custom.title || t("选择内容");
  submitText.value = custom.submit || t("确认");
  callback.value = custom.onSubmit || null;
  allowEncryption.value = !!custom.allowEncryption;
  encryptSelection.value = false;
  filter.value = "";
  const selection = custom.selection
    ? parseTransfer(custom.selection)
    : data.value;
  publishing.value = !!custom.publishing;
  description.value = custom.description || "";
  notes.value = generated.value = "";
  previousShare.value = custom.selection ? selection : { workspaces: [], sites: [] };
  enabledSites.value = new Set(selection.sites.map(itemKey));
  selectedTools.value = new Set(
    selection.sites.flatMap((s) =>
      s.tools.map((tool) => toolKey(s, tool.name)),
    ),
  );
  selectedNodes.value = new Set([
    ...selection.workspaces.map((w) => nodeKey("space", w)),
    ...selection.groups.map((g) => nodeKey("group", g)),
    ...selection.sites.map((s) => nodeKey("site", s)),
  ]);
  initialKeys.value = [...selectedNodes.value];
  active.value = null;
  open.value = true;
  await nextTick();
  updateTree();
}
function exportData(kind, id) {
  let snapshot = exportTransfer(c.data.value);
  if (kind === "workspace") {
    snapshot.workspaces = snapshot.workspaces.filter((w) => w.id === id);
    snapshot.groups = snapshot.groups.filter((g) => g.workspaceId === id);
    snapshot.sites = snapshot.sites.filter((s) => s.workspaceId === id);
  } else if (c.route.value.view !== "workspaces") {
    const wid = c.workspaceId.value;
    snapshot.workspaces = snapshot.workspaces.filter((w) => w.id === wid);
    snapshot.groups = snapshot.groups.filter((g) => g.workspaceId === wid);
    snapshot.sites = snapshot.sites.filter((s) => s.workspaceId === wid);
    if (kind === "site")
      snapshot.sites = snapshot.sites.filter((s) => s.id === id);
    if (kind === "group") {
      const branch = groupBranch(snapshot.groups, id);
      snapshot.sites = snapshot.sites.filter((s) => branch.has(s.groupId));
      snapshot.groups = snapshot.groups.filter((g) => branch.has(g.id));
    }
    if (kind) {
      const needed = new Set(snapshot.groups.map((g) => g.id));
      for (const s of snapshot.sites) {
        let gid = s.groupId;
        while (gid) {
          needed.add(gid);
          gid = c.groups.value.find((g) => g.id === gid)?.parentId;
        }
      }
      for (const g of [...snapshot.groups]) {
        let pid = g.parentId;
        while (pid) {
          needed.add(pid);
          pid = c.groups.value.find((x) => x.id === pid)?.parentId;
        }
      }
      snapshot.groups = c.groups.value.filter((g) => needed.has(g.id));
    }
  }
  const ids = new Set([...snapshot.groups, ...snapshot.sites].map(itemKey));
  snapshot.itemOrder = snapshot.itemOrder?.filter((key) => ids.has(key));
  void choose(snapshot, {
    title: t("导出配置"),
    submit: t("导出"),
    allowEncryption: true,
    onSubmit: async (selected, { encrypt }) => {
      let content = serializeTransferFile(selected, {
        name:
          selected.workspaces.length === 1
            ? selected.workspaces[0].name
            : "SiteBridge export",
        appVersion: c.api.runtime.getManifest().version,
      });
      if (encrypt) {
        const password = await requestTransferPassword(t, "设置导出密码", true);
        content = await encryptConfig(content, password, "export");
      }
      const blob = new Blob([JSON.stringify(content, null, 2)], {
        type: "application/json",
      });
      if (blob.size > 32 * 1024 * 1024) throw new Error(t("文件超过 32MiB"));
      const url = URL.createObjectURL(blob),
        a = document.createElement("a");
      a.href = url;
      a.download = CONFIG_FILES.export;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  });
}
function importFile() {
  targetWorkspaceId.value =
    c.route.value.view === "workspaces" ? undefined : c.workspaceId.value;
  file.value.click();
}
async function onFile(event) {
  const input = event.target;
  try {
    const selected = input.files[0];
    if (!selected) return;
    if (selected.size > 32 * 1024 * 1024) throw new Error(t("文件超过 32MiB"));
    let content = JSON.parse(await selected.text());
    if (content?.meta?.encrypted === true) {
      const kind = content.meta.kind;
      if (kind !== "export" && kind !== "share")
        throw new Error(t("配置文件用途不匹配"));
      const password = await requestTransferPassword(
        t,
        kind === "share" ? "解锁分享" : "解锁导出文件",
      );
      content = await decryptConfig(content, password, kind);
    }
    await choose(parseTransferFile(content), {
      title: t("导入预览"),
      submit: t("确认导入"),
      importing: true,
      onSubmit: async (payload) => {
        const result = await c.manage("import_transfer", {
          data: payload,
          targetWorkspaceId: targetWorkspaceId.value,
        });
        await c.refresh();
        ElMessage.success(t("导入完成"));
        c.batch.value.offer(result.imported);
      },
    });
  } catch (e) {
    if (e !== "cancel" && e !== "close") ElMessage.error(t(e.message));
  } finally {
    input.value = "";
  }
}
async function generateNotes() {
  const draft = generateShareNotes(previousShare.value, chosen(), t);
  if (!draft) return ElMessage.info(t("未检测到站点或工具变更"));
  if (notes.value && notes.value !== generated.value)
    await c.confirm(t("替换已填写的更新说明？"));
  notes.value = generated.value = draft;
}
async function submit() {
  const selected = chosen();
  if (!selected.workspaces.length) throw new Error(t("请至少选择一项"));
  if (publishing.value && generated.value && notes.value === generated.value &&
      generateShareNotes(previousShare.value, selected, t) !== generated.value)
    await c.confirm(t("分享范围已变化，仍使用当前更新说明？"));
  await callback.value?.(serializeTransfer(selected), {
    notes: notes.value,
    scope: scope(),
    encrypt: encryptSelection.value,
  });
  open.value = false;
}
function count(node) {
  const sites = descendants(node)
    .filter((n) => n.kind === "site")
    .map((n) => n.item);
  return node.kind === "site"
    ? `${node.item.tools.filter((tool) => selectedTools.value.has(toolKey(node.item, tool.name))).length}/${node.item.tools.length}`
    : `${sites.filter((s) => enabledSites.value.has(itemKey(s))).length}/${sites.length}`;
}
defineExpose({
  choose,
  export: exportData,
  importFile,
  importData: (payload) =>
    choose(payload, {
      title: t("导入预览"),
      submit: t("确认导入"),
      importing: true,
      onSubmit: async (data) => {
        const result = await c.manage("import_transfer", {
          data,
          targetWorkspaceId: undefined,
        });
        await c.refresh();
        c.batch.value.offer(result.imported);
      },
    }),
});
</script>
<template>
  <input
    ref="file"
    type="file"
    accept=".json"
    hidden
    @change="onFile"
  /><el-dialog
    v-model="open"
    :title="title"
    class="transfer-dialog"
    width="min(1060px,94vw)"
    destroy-on-close
    ><ShareNotes :description="description" />
    <div class="transfer-grid" :class="{ 'share-grid': publishing || description }">
      <div class="transfer-pane transfer-tree-pane">
        <div class="transfer-tree-toolbar">
          <el-checkbox
            :model-value="allContent"
            :indeterminate="someContent"
            :disabled="!nodes.length"
            :aria-label="t('全选内容')"
            @change="toggleContent"
            >{{ t("全选") }}</el-checkbox
          >
        </div>
        <div class="transfer-tree-scroll">
          <el-tree
            ref="tree"
            :data="nodes"
            node-key="key"
            show-checkbox
            default-expand-all
            :default-checked-keys="initialKeys"
            :expand-on-click-node="false"
            :check-on-click-node="false"
            :check-on-click-leaf="false"
            @check="check"
            @node-click="
              (node) => {
                active = node;
                filter = '';
              }
            "
            ><template #default="{ data: node }"
              ><span class="transfer-tree-label"
                ><el-icon
                  ><component
                    :is="
                      node.kind === 'space'
                        ? Grid
                        : node.kind === 'group'
                          ? Folder
                          : Link
                    " /></el-icon
                ><TextTooltip :content="node.label"
                  ><span class="transfer-tree-name">{{
                    node.label
                  }}</span></TextTooltip
                ><span class="transfer-count"
                  ><el-icon
                    ><component :is="node.kind === 'site' ? Tools : Link"
                  /></el-icon>
                  {{ count(node) }}</span
                ></span
              ></template
            ></el-tree
          >
        </div>
      </div>
      <div class="transfer-pane transfer-tools-pane">
        <template v-if="activeSite"
          ><el-input
            v-model="filter"
            clearable
            :placeholder="t('搜索工具名称或说明')"
            class="transfer-search" />
          <div class="transfer-tools-list">
            <el-table height="100%" :data="visibleTools" row-key="name"
              ><el-table-column width="48"
                ><template #header
                  ><el-checkbox
                    :model-value="allTools"
                    :indeterminate="someTools"
                    :aria-label="t('全选工具')"
                    @change="toggleAll" /></template
                ><template #default="{ row }"
                  ><el-checkbox
                    :model-value="
                      selectedTools.has(toolKey(activeSite, row.name))
                    "
                    :aria-label="row.name"
                    @change="
                      (value) => selectTool(row, value)
                    " /></template></el-table-column
              ><el-table-column
                prop="name"
                :label="t('名称')"
                min-width="170" /><el-table-column
                prop="description"
                :label="t('说明')"
                min-width="200"
            /></el-table></div></template
        ><el-empty v-else :description="t('请选择左侧站点查看工具')" />
      </div>
    </div>
    <div v-if="publishing" class="notes-editor">
      <div class="toolbar">
        <strong>{{ t("更新说明") }}</strong>
        <el-button link type="primary" @click="c.run('generate-notes', generateNotes)">
          {{ t("自动生成更新说明") }}
        </el-button>
      </div>
      <el-input v-model="notes" type="textarea" :rows="3" maxlength="1000" show-word-limit
        :aria-label="t('更新说明')" :placeholder="t('选填，向订阅者介绍本次变更')" />
    </div>
    <template #footer
      ><el-checkbox v-if="allowEncryption" v-model="encryptSelection">{{
        t("加密配置")
      }}</el-checkbox
      ><el-button @click="open = false">{{ t("取消") }}</el-button
      ><el-button
        type="primary"
        :loading="c.busy.has('transfer')"
        @click="c.run('transfer', submit)"
        >{{ submitText }}</el-button
      ></template
    ></el-dialog
  >
</template>
