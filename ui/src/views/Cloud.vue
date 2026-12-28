<script setup>
import { sourceUnavailable } from "../../../extension/subscription-updates.js";
import ShareNotes from "../components/ShareNotes.vue";
import { requestTransferPassword } from "../core/transfer-password.js";
import {
  inject,
  ref,
  computed,
  onMounted,
  onUnmounted,
  reactive,
  watch,
  nextTick,
} from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  Refresh,
  Clock,
  SwitchButton,
  CopyDocument,
} from "@element-plus/icons-vue";
import { Context } from "../core/context.js";
import TransferDialog from "../components/TransferDialog.vue";
import { exportTransfer, serializeTransfer } from "../../../shared/transfer.js";
const c = inject(Context),
  { t, cloudState: state } = c,
  sharing = computed(() => c.route.value.view === "sharing"),
  tab = ref(c.route.value.tab === "subscriptions" ? "subscriptions" : "shares"),
  transfer = ref(),
  candidates = ref(false),
  backupId = ref(""),
  historyOpen = ref(false),
  history = ref([]),
  detailOpen = ref(false),
  details = ref(null),
  version = ref(null),
  restoreOpen = ref(false),
  restoreStrategy = ref("merge"),
  syncOpen = ref(false),
  syncPlan = ref(null),
  syncMode = ref("merge"),
  choices = reactive({}),
  shareOpen = ref(false),
  shareForm = reactive({ id: "", name: "", link: "", description: "" }),
  historyOpenForShare = ref(false),
  shareHistory = ref(),
  subscriptionOpen = ref(false),
  subForm = reactive({ name: "", link: "" }),
  subscriptionPlan = ref(null),
  subscriptionReview = ref(false),
  cancelOpen = ref(false),
  cancelTarget = ref(null),
  cancelMode = ref("keep"),
  authPaused = ref(false);
let timer,
  polling = false,
  alive = true;
const origins = {
  origins: [
    "https://github.com/*",
    "https://api.github.com/*",
    "https://gist.githubusercontent.com/*",
  ],
};
function copy(text) {
  return navigator.clipboard.writeText(text);
}
function requestPermissions() {
  return c.api.permissions.request(origins);
}
async function refresh() {
  await c.refreshCloud();
  schedule();
}
async function load() {
  await refresh();
  if (
    state.value.connected &&
    !state.value.gistId &&
    !state.value.backupDiscoveryComplete &&
    !state.value.discoveryError
  ) {
    await c.cloud("discoverBackup");
    await refresh();
  }
}
function schedule() {
  clearTimeout(timer);
  const p = state.value.oauth?.pending;
  if (alive && p && !authPaused.value && !polling)
    timer = setTimeout(poll, Math.max(500, p.nextPollAt - Date.now()));
}
async function poll() {
  if (polling || !alive) return;
  polling = true;
  try {
    const pending = state.value.oauth?.pending;
    if (!pending) return;
    await c.cloud("oauth_poll", { attemptId: pending.attemptId });
    await refresh();
  } catch (e) {
    authPaused.value = true;
    ElMessage.error(t(e.message));
  } finally {
    polling = false;
    schedule();
  }
}
function connect() {
  const request = requestPermissions();
  void c.run("oauth", async () => {
    if (!(await request)) throw new Error(t("未授予 GitHub 访问权限"));
    authPaused.value = false;
    await c.cloud("oauth_start");
    await refresh();
  });
}
async function disconnect() {
  await c.confirm(
    t(
      "移除本机连接凭据和同步记录，云端备份与本机配置保持不变。重新连接同一账号后会自动查找原备份。",
    ),
  );
  clearTimeout(timer);
  await c.cloud("disconnect");
  await refresh();
}
async function saveStrategy(key, value) {
  await c.cloud(
    key === "syncStrategy" ? "saveSyncStrategy" : "saveRestoreStrategy",
    { strategy: value },
  );
  await refresh();
}
async function executeSync(plan, mode, conflictChoices = {}) {
  await c.cloud("execute", { key: plan.key, mode, choices: conflictChoices });
  syncOpen.value = false;
  await c.refresh();
  await refresh();
  ElMessage.success(t("同步完成"));
}
async function backupPassword(enable) {
  const title = t(enable ? "设置备份密码" : "解锁备份");
  const { value: password } = await ElMessageBox.prompt(
    t(
      enable
        ? "设置至少 8 个字符的密码。下次点击「立即同步」时将新建加密备份。"
        : "输入备份密码以在当前浏览器会话解锁。",
    ),
    title,
    {
      inputType: "password",
      inputValidator: (value) =>
        !!value && value.length <= 256 && (!enable || value.length >= 8),
      inputErrorMessage: t("请输入有效的备份密码"),
      confirmButtonText: t("确认"),
      cancelButtonText: t("取消"),
    },
  );
  if (enable) {
    const { value } = await ElMessageBox.prompt(t("再次输入备份密码"), title, {
      inputType: "password",
      inputValidator: (value) => value === password,
      inputErrorMessage: t("两次输入的密码不一致"),
      confirmButtonText: t("确认"),
      cancelButtonText: t("取消"),
    });
    await c.cloud("enableBackupEncryption", { password: value });
    ElMessage.success(t("加密设置已保存，点击「立即同步」创建加密备份。"));
  } else await c.cloud("unlockBackup", { password });
  await refresh();
}
async function bindBackup() {
  const { value } = await ElMessageBox.prompt(
    t("输入本账号的备份 Gist 链接"),
    t("绑定备份"),
    {
      inputValidator: (value) => !!value?.trim(),
      confirmButtonText: t("确认"),
      cancelButtonText: t("取消"),
    },
  );
  state.value = await c.cloud("bindBackup", { link: value.trim() });
  ElMessage.success(t("备份已绑定。可在「历史版本」中选择要恢复的版本。"));
}
async function sync() {
  let plan = await c.cloud("plan");
  if (plan.encryptionPasswordRequired) {
    await backupPassword(true);
    plan = await c.cloud("plan");
  }
  if (plan.unlockRequired) {
    await backupPassword(false);
    plan = await c.cloud("plan");
  }
  if (plan.chooseBackup) {
    backupId.value = "";
    candidates.value = true;
    return;
  }
  if (
    (plan.strategy === "merge" || (plan.encrypted && plan.first)) &&
    !plan.empty &&
    (plan.first || plan.conflicts.length || plan.mergeError)
  ) {
    syncPlan.value = plan;
    syncMode.value = "merge";
    for (const key of Object.keys(choices)) delete choices[key];
    syncOpen.value = true;
  } else await executeSync(plan, plan.strategy);
}
async function selectBackup() {
  if (!backupId.value) throw new Error(t("请选择备份"));
  await c.cloud("selectBackup", { id: backupId.value });
  candidates.value = false;
  await refresh();
  ElMessage.success(t("备份已绑定。可在「历史版本」中选择要恢复的版本。"));
}
async function openHistory() {
  if (state.value.backupEncrypted && !state.value.backupUnlocked)
    await backupPassword(false);
  historyOpen.value = true;
  history.value = [];
  await c.run("history", async () => {
    history.value = await c.cloud("history");
  });
}
async function viewVersion(row) {
  version.value = row;
  details.value = null;
  detailOpen.value = true;
  await c.run("details", async () => {
    details.value = await c.cloud("versionDetails", { version: row.version });
  });
}
async function restore() {
  const plan = await c.cloud("restoreVersion", {
    version: version.value.version,
    strategy: restoreStrategy.value,
  });
  await c.cloud("execute", { key: plan.key, mode: "remote" });
  await c.refresh();
  await refresh();
  restoreOpen.value = detailOpen.value = historyOpen.value = false;
  ElMessage.success(t("恢复完成"));
}
function editShare(record) {
  Object.assign(shareForm, {
    id: record?.id || "",
    name: record?.name || "SiteBridge",
    description: record?.shareInfo?.description || "",
    link: "",
  });
  shareOpen.value = true;
}
async function chooseShare() {
  if (!shareForm.name.trim()) throw new Error(t("请填写分享名称"));
  const id = shareForm.id,
    name = shareForm.name.trim(),
    description = shareForm.description.trim(),
    selection = id ? await c.cloud("shareData", { id }) : undefined;
  shareOpen.value = false;
  await transfer.value.choose(serializeTransfer(exportTransfer(c.data.value)), {
    title: t("选择分享内容"),
    submit: t("发布分享"),
    selection,
    allowEncryption: !id,
    publishing: true,
    onSubmit: async (data, { encrypt, notes }) => {
      const existing = state.value.shares?.find((share) => share.id === id);
      const password = encrypt
        ? await requestTransferPassword(t, "设置分享密码", true)
        : existing?.encrypted
          ? await requestTransferPassword(t, "解锁分享")
          : undefined;
      await c.cloud("publish", { id: id || undefined, name, data, password, description, notes });
      await refresh();
      ElMessage.success(t("分享已发布"));
    },
  });
}
async function copyShare(share) {
  const { url, password } = await c.cloud("copyShare", { id: share.id });
  await copy(
    password === undefined ? url : url + "\n" + t("密码") + "：" + password,
  );
}
async function deleteShare(record) {
  await c.confirm(t("删除云端 Gist 和本机记录，原分享链接将失效。"));
  const result = await c.cloud("deleteShare", { id: record.id });
  if (result.localRemovalRequired) {
    await c.confirm(
      t(
        result.reason === "not_found"
          ? "云端分享不存在或当前账号无权访问。是否仅移除本机分享记录？不会删除云端内容。"
          : "Gist 中没有新版分享文件。是否仅移除本机分享记录？云端内容将保留。",
      ),
    );
    await c.cloud("forgetShare", { id: record.id });
    ElMessage.success(t("本机分享记录已移除"));
  }
  await refresh();
}
async function readWithSharePassword(operation, params) {
  const result = await c.cloud(operation, params);
  if (!result.passwordRequired) return result;
  const password = await requestTransferPassword(t, "解锁分享");
  return c.cloud(operation, { ...params, password });
}
async function importShare() {
  const data = await readWithSharePassword("readShare", {
    gist: shareForm.link,
  });
  shareOpen.value = false;
  await transfer.value.importData(data);
}
function addSubscription() {
  Object.assign(subForm, { name: "", link: "" });
  subscriptionOpen.value = true;
}
function chooseSubscription(record) {
  if (!record && (!subForm.name.trim() || !subForm.link.trim())) {
    ElMessage.error(t("请填写订阅名称和链接"));
    return;
  }
  const permission = requestPermissions();
  void c.run("subscription-read", async () => {
    if (!(await permission)) throw new Error(t("未授予 GitHub 访问权限"));
    const result = await readWithSharePassword(
      "subscriptionRead",
      record ? { id: record.id } : { gist: subForm.link },
    );
    if (!record && !subscriptionOpen.value) return;
    subscriptionOpen.value = false;
    await transfer.value.choose(result.data, {
      title: t("选择订阅内容"),
      submit: t("确认订阅范围"),
      selection: result.selection,
      description: result.description,
      onSubmit: async (data, { scope }) => {
        subscriptionPlan.value = await c.cloud("subscriptionPlan", {
          id: record?.id,
          name: record?.name || subForm.name,
          previewKey: result.key,
          scope,
        });
        subscriptionReview.value = true;
      },
    });
  });
}
function checkSubscription(record) {
  const permission = requestPermissions();
  subscriptionPlan.value = null;
  void c.run("subscription-check", async () => {
    if (!(await permission)) throw new Error(t("未授予 GitHub 访问权限"));
    subscriptionPlan.value = await readWithSharePassword("subscriptionPlan", {
      id: record.id,
    });
    subscriptionReview.value = true;
  });
}
async function applySubscription() {
  const result = await c.cloud("subscriptionApply", { key: subscriptionPlan.value.key });
  await c.refreshDirectory();
  subscriptionReview.value = false;
  await c.refresh();
  await refresh();
  ElMessage.success(t("订阅已更新"));
  c.batch.value.offer(result.imported);
}
async function cancelSubscription() {
  await c.cloud("subscriptionCancel", {
    id: cancelTarget.value.id,
    mode: cancelMode.value,
  });
  cancelOpen.value = false;
  await c.refresh();
  await refresh();
}
const syncHint = computed(() =>
  t(
    state.value.syncStrategy === "local"
      ? "用本机完整配置覆盖云端。"
      : state.value.syncStrategy === "remote"
        ? "用云端完整配置替换本机；云端没有备份时不执行。"
        : "合并两端变更；同一项存在冲突时由你选择。",
  ),
);
const summaryRows = computed(() =>
  subscriptionPlan.value
    ? Object.entries(subscriptionPlan.value.summary).map(([kind, s]) => ({
        kind: t(
          {
            workspaces: "工作空间",
            groups: "分组",
            sites: "站点",
            tools: "工具",
          }[kind],
        ),
        ...s,
      }))
    : [],
);
watch(
  () => [
    c.route.value.view,
    c.route.value.id,
    c.route.value.tab,
    state.value.subscriptions,
  ],
  async () => {
    if (!sharing.value || c.route.value.tab !== "subscriptions") return;
    tab.value = "subscriptions";
    await nextTick();
    const target = document.getElementById("subscription-" + c.route.value.id);
    target?.scrollIntoView({ block: "nearest" });
    target?.focus({ preventScroll: true });
  },
  { immediate: true },
);
onMounted(() => c.run("cloud-load", load));
onUnmounted(() => {
  alive = false;
  clearTimeout(timer);
});
</script>
<template>
  <template v-if="!sharing"
    ><section class="panel">
      <div class="cloud-row">
        <div>
          <h2>GitHub Gist</h2>
          <span class="muted"
            >{{ state.connected ? state.account : t("未连接")
            }}<template v-if="state.lastSync">
              · {{ new Date(state.lastSync).toLocaleString() }}</template
            ></span
          >
        </div>
        <div class="actions">
          <el-button
            v-if="!state.connected"
            type="primary"
            :loading="c.busy.has('oauth')"
            @click="connect"
            >{{
              t(state.needsReauth ? "重新授权" : "连接 GitHub")
            }}</el-button><template v-else
            ><el-button
              :icon="Refresh"
              :loading="c.busy.has('sync')"
              @click="c.run('sync', sync)"
              >{{ t("立即同步") }}</el-button
            ><el-button
              :icon="Clock"
              :disabled="!state.backupEncrypted"
              @click="c.run('open-history', openHistory)"
              >{{ t("历史版本") }}</el-button
            ><el-button
              :icon="SwitchButton"
              @click="c.run('disconnect', disconnect)"
              >{{ t("断开连接") }}</el-button
            ></template
          >
        </div>
      </div>
      <div v-if="state.connected" class="actions" style="margin-top: 20px">
        <el-button
          v-if="!state.backupEncrypted && !state.backupEncryptionPending"
          :loading="c.busy.has('backup-password')"
          @click="c.run('backup-password', () => backupPassword(true))"
        >
          {{ t("设置备份密码") }}
        </el-button>
        <el-tag v-if="state.backupEncryptionPending" type="info">{{
          t("待同步加密备份")
        }}</el-tag>
        <el-tag
          v-else-if="state.backupEncrypted"
          :type="state.backupUnlocked ? 'success' : 'warning'"
        >
          {{ t(state.backupUnlocked ? "备份已加密" : "备份待解锁") }}
        </el-tag>
        <el-button
          v-if="state.backupEncrypted && !state.backupUnlocked"
          :loading="c.busy.has('backup-password')"
          @click="c.run('backup-password', () => backupPassword(false))"
        >
          {{ t("解锁备份") }}
        </el-button>
        <el-link
          v-if="state.backupUrl"
          :href="state.backupUrl"
          target="_blank"
          rel="noopener noreferrer"
          >{{ t("备份链接") }}</el-link
        >
        <el-button
          text
          :loading="c.busy.has('bind-backup')"
          @click="c.run('bind-backup', bindBackup)"
          >{{ t("绑定备份") }}</el-button
        >
      </div>
      <el-alert
        v-if="state.discoveryError"
        :title="state.discoveryError"
        type="error"
        :closable="false"
        ><el-button
          @click="
            c.run('discover', async () => {
              await c.cloud('discoverBackup');
              await refresh();
            })
          "
          >{{ t("重试") }}</el-button
        ></el-alert
      ><el-button
        v-if="state.backupCandidates?.length > 1"
        @click="candidates = true"
        >{{ t("选择备份") }}</el-button
      >
      <fieldset v-if="state.oauth?.pending" class="form-section">
        <legend>{{ t("GitHub 授权") }}</legend>
        <p>{{ t("在 GitHub 授权页输入下方验证码并确认，连接将自动完成。") }}</p>
        <div class="actions">
          <strong style="font-family: monospace; font-size: 24px">{{
            state.oauth.pending.userCode
          }}</strong><el-button
            :icon="CopyDocument"
            @click="
              c.run('copy-code', () => copy(state.oauth.pending.userCode))
            "
            >{{ t("复制验证码") }}</el-button
          ><el-link
            :href="state.oauth.pending.verificationUri"
            target="_blank"
            rel="noopener noreferrer"
            >{{ t("打开授权页") }}</el-link
          ><el-button
            v-if="authPaused"
            @click="
              authPaused = false;
              poll();
            "
            >{{ t("继续检查") }}</el-button
          ><el-button
            @click="
              c.run('oauth-cancel', async () => {
                await c.cloud('oauth_cancel', {
                  attemptId: state.oauth.pending.attemptId,
                });
                await refresh();
              })
            "
            >{{ t("取消授权") }}</el-button
          >
        </div>
      </fieldset>
    </section>
    <section class="panel">
      <div class="section-heading">
        <label>{{ t("同步策略") }}</label><el-select
          :model-value="state.syncStrategy || 'merge'"
          :disabled="c.busy.has('sync-strategy')"
          style="width: 260px"
          @change="
            (value) =>
              c.run('sync-strategy', () => saveStrategy('syncStrategy', value))
          "
          ><el-option value="merge" :label="t('合并同步')" /><el-option
            value="local"
            :label="t('以本机为准')" /><el-option
            value="remote"
            :label="t('以云端为准')"
        /></el-select>
      </div>
      <p class="muted">{{ syncHint }}</p>
    </section>
    <section class="panel">
      <div class="section-heading">
        <label>{{ t("恢复策略") }}</label><el-select
          :model-value="state.restoreStrategy || 'merge'"
          style="width: 260px"
          @change="
            (value) =>
              c.run('restore-strategy', () =>
                saveStrategy('restoreStrategy', value),
              )
          "
          ><el-option
            value="merge"
            :label="t('合并并保留本机新增内容')" /><el-option
            value="replace"
            :label="t('完整恢复')"
        /></el-select>
      </div></section
  ></template>
  <el-tabs v-else v-model="tab"
    ><el-tab-pane :label="t('我的分享')" name="shares"
      ><div class="toolbar">
        <span></span>
        <div class="actions">
          <el-button
            :disabled="!state.connected"
            @click="
              Object.assign(shareForm, { id: 'import', name: '', link: '' });
              shareOpen = true;
            "
            >{{ t("从分享导入") }}</el-button><el-button
            type="primary"
            :disabled="!state.connected"
            @click="editShare()"
            >{{ t("创建分享") }}</el-button
          >
        </div>
      </div>
      <el-alert
        v-if="!state.connected"
        :title="t('请先连接 GitHub')"
        type="info"
        :closable="false"
        ><el-link @click="c.go('cloud')">{{
          t("连接 GitHub")
        }}</el-link></el-alert
      >
      <div
        v-for="share in state.shares"
        :key="share.id"
        class="cloud-item cloud-row"
      >
        <a
          :href="'https://gist.github.com/' + share.id"
          target="_blank"
          rel="noopener noreferrer"
          >{{ share.name }}</a
        >
        <div class="actions">
          <el-button
            :icon="CopyDocument"
            :loading="c.busy.has('copy-share')"
            @click="c.run('copy-share', () => copyShare(share))"
            >{{ t("复制链接") }}</el-button><el-button
            @click="editShare(share)"
            >{{ t("编辑分享") }}</el-button
          ><el-button
            type="danger"
            plain
            @click="c.run('delete-share', () => deleteShare(share))"
            >{{ t("删除") }}</el-button
          >
        </div>
      </div>
      <el-empty
        v-if="!state.shares?.length"
        :description="t('暂无分享')" /></el-tab-pane
    ><el-tab-pane name="subscriptions">
      <template #label>
        {{ t("我的订阅") }}
        <i v-if="c.subscriptionIndicator.value" class="subscription-dot" :class="c.subscriptionIndicator.value" aria-hidden="true"></i>
      </template>
      <div class="toolbar">
        <span></span
        ><el-button type="primary" @click="addSubscription">{{
          t("添加订阅")
        }}</el-button>
      </div>
      <div
        v-for="subscription in state.subscriptions"
        :key="subscription.id"
        :id="'subscription-' + subscription.id"
        class="cloud-item"
        :class="{
          'subscription-highlight': c.route.value.id === subscription.id,
        }"
        tabindex="-1"
      >
        <div class="cloud-row">
          <a
            :href="'https://gist.github.com/' + subscription.gistId"
            target="_blank"
            rel="noopener noreferrer"
            >{{ subscription.name }}</a
          >
          <div class="actions">
            <el-button
              :loading="c.busy.has('subscription-check')"
              @click="checkSubscription(subscription)"
              :type="c.pendingSubscriptions.value.has(subscription.id) ? 'primary' : 'default'"
              >{{ t(c.pendingSubscriptions.value.has(subscription.id) ? "有更新" : "检查更新") }}</el-button><el-button
              @click="chooseSubscription(subscription)"
              >{{ t("调整范围") }}</el-button
            ><el-button
              @click="
                c.run('subscription-copy', async () => {
                  await c.cloud('subscriptionCopy', { id: subscription.id });
                  await c.refresh();
                  await refresh();
                })
              "
              >{{ t("复制为本地内容") }}</el-button
            ><el-button
              @click="
                cancelTarget = subscription;
                cancelMode = 'keep';
                cancelOpen = true;
              "
              >{{ t("取消订阅") }}</el-button
            >
          </div>
        </div>
        <p class="muted" style="margin: 12px 0 0">
          <el-tag v-if="sourceUnavailable(subscription, c.status.value.subscriptionStatus)"
            type="warning" size="small">{{ t("订阅源不可用") }}</el-tag>
          {{ new Date(subscription.updatedAt).toLocaleString() }} ·
          {{ subscription.version?.slice(0, 8) }}
          <el-button v-if="subscription.shareInfo" link type="primary"
            @click="shareHistory = subscription; historyOpenForShare = true">
            {{ t("更新记录") }}
          </el-button>
        </p>
      </div>
      <el-empty
        v-if="!state.subscriptions?.length"
        :description="t('暂无订阅')" /></el-tab-pane
  ></el-tabs>
  <el-dialog v-model="candidates" :title="t('选择备份')" width="520px"
    ><el-radio-group v-model="backupId"
      ><el-radio
        v-for="item in state.backupCandidates"
        :key="item.id"
        :value="item.id"
        >{{ item.name }} · {{ item.id.slice(0, 8) }}</el-radio
      ></el-radio-group
    ><template #footer
      ><el-button @click="candidates = false">{{ t("取消") }}</el-button
      ><el-button
        type="primary"
        :loading="c.busy.has('select-backup')"
        @click="c.run('select-backup', selectBackup)"
        >{{ t("确认") }}</el-button
      ></template
    ></el-dialog
  >
  <el-dialog v-model="syncOpen" :title="t('同步预览')" width="650px"
    ><el-select v-model="syncMode" class="full-width"
      ><el-option value="merge" :label="t('合并同步')" /><el-option
        value="local"
        :label="t('以本机为准')" /><el-option
        value="remote"
        :label="t('以云端为准')" /></el-select
    ><el-alert
      v-if="syncPlan?.mergeError"
      type="warning"
      :title="syncPlan.mergeError"
      :closable="false"
      style="margin-top: 16px"
    /><el-form v-if="syncMode === 'merge'" label-position="top"
      ><el-form-item
        v-for="conflict in syncPlan?.conflicts"
        :key="conflict.key"
        :label="conflict.label || conflict.kind"
        ><el-select v-model="choices[conflict.key]"
          ><el-option
            value="local"
            :label="
              t(conflict.localDeleted ? '本机：删除' : '使用本机')
            " /><el-option
            value="remote"
            :label="
              t(conflict.remoteDeleted ? '云端：删除' : '使用云端')
            " /></el-select></el-form-item></el-form
    ><template #footer
      ><el-button @click="syncOpen = false">{{ t("取消") }}</el-button
      ><el-button
        type="primary"
        :loading="c.busy.has('sync')"
        :disabled="
          syncMode === 'merge' &&
          (!!syncPlan?.mergeError ||
            syncPlan?.conflicts.some((conflict) => !choices[conflict.key]))
        "
        @click="c.run('sync', () => executeSync(syncPlan, syncMode, choices))"
        >{{ t("确认") }}</el-button
      ></template
    ></el-dialog
  >
  <el-dialog v-model="historyOpen" :title="t('历史版本')" width="760px"
    ><el-table
      :data="history"
      v-loading="c.busy.has('history')"
      @row-click="viewVersion"
      ><el-table-column :label="t('时间')"
        ><template #default="{ row }">{{
          new Date(row.time).toLocaleString()
        }}</template></el-table-column
      ><el-table-column :label="t('版本')"
        ><template #default="{ row }"
          >{{ row.version.slice(0, 8) }}
          <el-tag v-if="row.current" size="small">{{
            t("最新")
          }}</el-tag></template
        ></el-table-column
      ><el-table-column width="80"
        ><template #default="{ row }"
          ><el-button link type="primary" @click.stop="viewVersion(row)">{{
            t("查看")
          }}</el-button></template
        ></el-table-column
      ></el-table
    ></el-dialog
  >
  <el-dialog
    v-model="detailOpen"
    :title="t('版本概要')"
    width="900px"
    append-to-body
    ><div v-loading="c.busy.has('details')" style="min-height: 170px">
      <template v-if="details"
        ><p>
          {{ new Date(version.time).toLocaleString() }} ·
          {{ version.version.slice(0, 8) }}
        </p>
        <p class="muted">
          {{ details.meta?.deviceName }} · {{ details.meta?.appVersion }}
        </p>
        <div class="stat-grid">
          <el-card
            v-for="[key, label] in [
              ['workspaces', '工作空间'],
              ['groups', '分组'],
              ['sites', '站点'],
              ['tools', '工具'],
            ]"
            :key="key"
            shadow="never"
            ><span>{{ t(label) }}</span>
            <div class="stat-value">{{ details.counts[key] }}</div></el-card
          >
        </div>
        <el-table :data="details.workspaces"
          ><el-table-column
            prop="name"
            :label="t('工作空间')" /><el-table-column
            v-for="[key, label] in [
              ['groups', '分组'],
              ['sites', '站点'],
              ['tools', '工具'],
            ]"
            :key="key"
            :prop="key"
            :label="t(label)" /></el-table
      ></template>
    </div>
    <template #footer
      ><el-button
        type="primary"
        :disabled="!details"
        @click="
          restoreStrategy = state.restoreStrategy || 'merge';
          restoreOpen = true;
        "
        >{{ t("恢复此版本") }}</el-button
      ></template
    ></el-dialog
  >
  <el-dialog
    v-model="restoreOpen"
    :title="t('恢复历史版本')"
    width="520px"
    append-to-body
    :close-on-click-modal="!c.busy.has('restore')"
    :show-close="!c.busy.has('restore')"
    ><el-select v-model="restoreStrategy" class="full-width"
      ><el-option
        value="merge"
        :label="t('合并并保留本机新增内容')" /><el-option
        value="replace"
        :label="t('完整恢复')" /></el-select
    ><template #footer
      ><el-button
        :disabled="c.busy.has('restore')"
        @click="restoreOpen = false"
        >{{ t("取消") }}</el-button
      ><el-button
        type="primary"
        :loading="c.busy.has('restore')"
        @click="c.run('restore', restore)"
        >{{ t("确认恢复") }}</el-button
      ></template
    ></el-dialog
  >
  <el-dialog
    v-model="shareOpen"
    :title="
      t(
        shareForm.id === 'import'
          ? '从分享导入'
          : shareForm.id
            ? '编辑分享'
            : '创建分享',
      )
    "
    width="520px"
    ><el-form label-position="top"
      ><el-form-item v-if="shareForm.id === 'import'" :label="t('分享链接')"
        ><el-input v-model="shareForm.link" /></el-form-item
      ><el-form-item v-else :label="t('分享名称')"
        ><el-input
          v-model="shareForm.name"
          maxlength="100" /></el-form-item>
      <el-form-item v-if="shareForm.id !== 'import'" :label="t('分享说明')">
        <el-input v-model="shareForm.description" type="textarea" :rows="3"
          maxlength="500" show-word-limit :placeholder="t('选填，介绍分享内容和使用注意事项')" />
      </el-form-item></el-form
    ><template #footer
      ><el-button @click="shareOpen = false">{{ t("取消") }}</el-button
      ><el-button
        type="primary"
        :loading="c.busy.has('share-choose')"
        @click="
          c.run(
            'share-choose',
            shareForm.id === 'import' ? importShare : chooseShare,
          )
        "
        >{{ t("选择内容") }}</el-button
      ></template
    ></el-dialog
  >
  <el-dialog v-model="historyOpenForShare" :title="t('更新记录')" width="min(620px, 94vw)">
    <h3>{{ shareHistory?.name }}</h3>
    <ShareNotes :description="shareHistory?.shareInfo?.description" :notes="shareHistory?.shareInfo?.history" />
    <p v-if="!shareHistory?.shareInfo?.history?.length" class="muted">{{ t("暂无更新说明") }}</p>
  </el-dialog>
  <el-dialog v-model="subscriptionOpen" :title="t('添加订阅')" width="520px"
    ><el-form label-position="top"
      ><el-form-item :label="t('订阅名称')"
        ><el-input v-model="subForm.name" maxlength="100" /></el-form-item
      ><el-form-item :label="t('分享链接')"
        ><el-input v-model="subForm.link" /></el-form-item></el-form
    ><template #footer
      ><el-button @click="subscriptionOpen = false">{{ t("取消") }}</el-button
      ><el-button
        type="primary"
        :loading="c.busy.has('subscription-read')"
        @click="chooseSubscription()"
        >{{ t("选择订阅内容") }}</el-button
      ></template
    ></el-dialog
  >
  <el-dialog
    v-model="subscriptionReview"
    :title="t('订阅更新预览')"
    width="650px"
    ><div v-loading="c.busy.has('subscription-check')">
      <ShareNotes :description="subscriptionPlan?.description" :notes="subscriptionPlan?.notes" />
      <el-table :data="summaryRows"
        ><el-table-column prop="kind" :label="t('内容')" /><el-table-column
          v-for="[key, label] in [
            ['added', '新增'],
            ['changed', '更新'],
            ['removed', '移除'],
          ]"
          :key="key"
          :prop="key"
          :label="t(label)"
      /></el-table>
      <p class="muted">
        {{ t("确认后应用来源变更，包括移除项；保留本地别名和认证配置。") }}
      </p>
    </div>
    <template #footer
      ><el-button @click="subscriptionReview = false">{{ t("取消") }}</el-button
      ><el-button
        type="primary"
        :disabled="!subscriptionPlan"
        :loading="c.busy.has('subscription-apply')"
        @click="c.run('subscription-apply', applySubscription)"
        >{{ t("应用更新") }}</el-button
      ></template
    ></el-dialog
  >
  <el-dialog v-model="cancelOpen" :title="t('取消订阅')" width="520px"
    ><p>{{ cancelTarget?.name }}</p>
    <el-radio-group v-model="cancelMode"
      ><el-radio value="keep">{{ t("转为本地内容") }}</el-radio
      ><el-radio value="delete">{{
        t("删除订阅内容")
      }}</el-radio></el-radio-group
    ><template #footer
      ><el-button @click="cancelOpen = false">{{ t("取消") }}</el-button
      ><el-button
        :type="cancelMode === 'delete' ? 'danger' : 'primary'"
        :loading="c.busy.has('subscription-cancel')"
        @click="c.run('subscription-cancel', cancelSubscription)"
        >{{ t("确认") }}</el-button
      ></template
    ></el-dialog
  ><TransferDialog ref="transfer" />
</template>
