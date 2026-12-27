<script setup>
import { computed, inject, ref, shallowRef } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { Context } from "../core/context.js";
import { itemKey } from "../../../shared/site-items.js";
import { groupPath } from "../../../shared/groups.js";
import { permissionPattern } from "../../../extension/site-config.js";

const c = inject(Context),
  { t } = c;
const visible = ref(false),
  mode = ref("authorize"),
  destination = ref(null);
const snapshot = shallowRef([]),
  selected = ref(new Set()),
  spaces = shallowRef([]);
const groups = shallowRef([]),
  report = ref("");
const authorizing = computed(() => mode.value === "authorize");
const busy = computed(() => c.busy.has("site-batch"));
const chosen = computed(() =>
  snapshot.value.filter((s) => selected.value.has(s.key)),
);
const origins = computed(() => new Set(chosen.value.map((s) => s.origin)));
const canSubmit = computed(
  () =>
    chosen.value.length > 0 &&
    (mode.value !== "move" ||
      (destination.value !== null &&
        chosen.value.some((s) => s.groupId !== destination.value))),
);

function candidates(action, scope) {
  return c.data.value.sites.filter((s) => {
    if (scope ? !scope.has(itemKey(s)) : s.workspaceId !== c.workspaceId.value)
      return false;
    if (action === "authorize") return !c.hasAccess(s);
    if (action === "enable") return !s.enabled && c.hasAccess(s);
    if (action === "disable") return s.enabled;
    return true;
  });
}
function open(action, scope) {
  const sites = candidates(action, scope);
  if (!sites.length) return ElMessage.info(t("batch.empty"));
  mode.value = action;
  report.value = "";
  destination.value = null;
  const ids = new Set(sites.map((s) => s.workspaceId));
  spaces.value = c.data.value.workspaces.filter((w) => ids.has(w.id));
  groups.value = c.data.value.groups.filter((g) => ids.has(g.workspaceId));
  snapshot.value = sites.map((s) => ({
    id: s.id,
    name: s.name,
    baseUrl: s.baseUrl,
    enabled: s.enabled,
    groupId: s.groupId || "",
    revision: c.data.value.configsByWorkspace[s.workspaceId][s.id].revision,
    key: itemKey(s),
    workspaceId: s.workspaceId,
    origin: permissionPattern(s.baseUrl),
  }));
  selected.value = new Set(
    authorizing.value ? snapshot.value.map((s) => s.key) : [],
  );
  visible.value = true;
}
function offer(imported = []) {
  const scope = new Set(imported.map(itemKey));
  const count = candidates("authorize", scope).length;
  if (!count) return;
  ElMessageBox.confirm(t("batch.offer", { count }), t("batch.authorize"), {
    confirmButtonText: t("batch.now"),
    cancelButtonText: t("batch.later"),
  }).then(
    () => open("authorize", scope),
    () => {},
  );
}
defineExpose({ open, offer });

const tree = computed(() => {
  const children = new Map();
  function add(item, parent) {
    const key = JSON.stringify([item.workspaceId, parent]);
    if (!children.has(key)) children.set(key, []);
    children.get(key).push(item);
  }
  for (const g of groups.value) add(g, g.parentId || "");
  for (const s of snapshot.value) add(s, s.groupId);
  function branch(space, id, name) {
    const nodes = (children.get(JSON.stringify([space, id])) || [])
      .map((item) =>
        item.key
          ? { name: item.name, url: item.baseUrl, sites: [item] }
          : branch(space, item.id, item.name),
      )
      .filter((n) => n.sites.length);
    return { name, children: nodes, sites: nodes.flatMap((n) => n.sites) };
  }
  return spaces.value.map((w) => branch(w.id, "", w.name));
});
function toggle(sites, checked) {
  const linked = new Set(sites.map((s) => s.origin));
  for (const site of authorizing.value
    ? snapshot.value.filter((s) => linked.has(s.origin))
    : sites) {
    if (checked) selected.value.add(site.key);
    else selected.value.delete(site.key);
  }
}
function state(sites) {
  const n = sites.filter((s) => selected.value.has(s.key)).length;
  return {
    modelValue: n === sites.length,
    indeterminate: n > 0 && n < sites.length,
  };
}
async function authorize(sites) {
  // Request synchronously in the click handler, before any asynchronous refresh.
  let failure;
  try {
    await c.api.permissions.request({ origins: [...origins.value] });
  } catch (error) {
    failure = error;
  }
  await c.refresh();
  const remaining = sites.filter((site) => !c.hasAccess(site));
  report.value = t("batch.result", {
    ok: sites.length - remaining.length,
    left: remaining.length,
  });
  if (remaining.length) {
    const retry = new Set(remaining.map((s) => s.key));
    snapshot.value = snapshot.value.filter((s) => !c.hasAccess(s));
    selected.value = retry;
    if (failure) ElMessage.error(failure.message);
  } else {
    visible.value = false;
    ElMessage.success(report.value);
  }
}
function submit() {
  if (!canSubmit.value) return;
  void c.run("site-batch", async () => {
    const sites = chosen.value;
    if (authorizing.value) return authorize(sites);
    if (mode.value === "delete") {
      await ElMessageBox.confirm(
        t("batch.warning", { count: sites.length }),
        t("batch.delete"),
        {
          type: "warning",
          confirmButtonText: t("batch.confirmDelete"),
          confirmButtonClass: "el-button--danger",
          cancelButtonText: t("取消"),
          closeOnClickModal: false,
        },
      );
    }
    const targets = sites.map(
      ({ id, name, baseUrl, enabled, groupId, revision }) => ({
        id,
        name,
        baseUrl,
        enabled,
        groupId,
        revision,
      }),
    );
    const batch = { mode: mode.value, targets };
    if (mode.value === "move") batch.groupId = destination.value;
    await c.manage("batch_sites", { workspaceId: sites[0].workspaceId, batch });
    visible.value = false;
    await c.refresh();
    ElMessage.success(t("batch.done", { count: sites.length }));
  });
}
</script>
<template>
  <el-dialog
    v-model="visible"
    :title="t('batch.' + mode)"
    width="min(610px, 94vw)"
    destroy-on-close
    :close-on-click-modal="false"
    :close-on-press-escape="!busy"
    :show-close="!busy"
  >
    <div class="batch-head">
      <el-checkbox
        v-bind="state(snapshot)"
        :disabled="busy"
        @change="toggle(snapshot, $event)"
      >
        {{ t("全选") }} ({{ snapshot.length }})
      </el-checkbox>
      <span>{{ t("batch.selected", { count: chosen.length }) }}</span>
    </div>
    <div class="batch-list">
      <el-tree :data="tree" default-expand-all :expand-on-click-node="false">
        <template #default="{ data }">
          <el-checkbox
            v-bind="state(data.sites)"
            :disabled="busy"
            @click.stop
            @change="toggle(data.sites, $event)"
          >
            <span :class="{ group: !data.url }">{{ data.name }}</span>
            <small v-if="data.url">{{ data.url }}</small>
            <span v-else> ({{ data.sites.length }})</span>
          </el-checkbox>
        </template>
      </el-tree>
    </div>
    <p v-if="authorizing && report" role="status">{{ report }}</p>
    <el-select
      v-if="mode === 'move'"
      v-model="destination"
      class="destination"
      :placeholder="t('batch.destination')"
      :disabled="busy"
    >
      <el-option :label="t('未分组')" value="" />
      <el-option
        v-for="g in groups"
        :key="g.id"
        :value="g.id"
        :label="groupPath(groups, g.id)"
      />
    </el-select>
    <template #footer>
      <el-button :disabled="busy" @click="visible = false">{{
        t("取消")
      }}</el-button>
      <el-button
        :type="mode === 'delete' ? 'danger' : 'primary'"
        :loading="busy"
        :disabled="!canSubmit"
        @click="submit"
      >
        {{
          t(
            authorizing
              ? report
                ? "batch.retry"
                : "batch.confirm"
              : "batch." + mode,
          )
        }}
      </el-button>
    </template>
  </el-dialog>
</template>
<style scoped>
.batch-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.batch-list {
  max-height: 38vh;
  overflow: auto;
  border: 1px solid var(--el-border-color);
  border-radius: 8px;
  padding: 6px;
}
.batch-list :deep(.el-tree-node__content),
.batch-list .el-checkbox {
  height: auto;
  min-height: 34px;
}
.batch-list :deep(.el-checkbox__label) {
  white-space: normal;
  overflow-wrap: anywhere;
}
.batch-list .el-checkbox {
  min-width: 0;
  flex: 1;
  padding: 5px 8px 5px 0;
}
.group {
  font-weight: 600;
}
small {
  display: block;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.destination {
  margin-top: 16px;
  width: 100%;
}
</style>
