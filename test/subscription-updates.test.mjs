import test from "node:test";
import assert from "node:assert/strict";
import {
  subscriptionChecks,
  sourceUnavailable,
  checkSubscriptionSource,
  pendingSubscriptions,
} from "../extension/subscription-updates.js";
import { connectionChecks } from "../extension/release-update.js";
import { createGistClient } from "../extension/gist-sync.js";

function fixture() {
  const data = {
    subscriptions: {
      a: { id: "a", gistId: "a1", version: "v1" },
      b: { id: "b", gistId: "a1", version: "v2" },
      c: { id: "c", gistId: "c1", version: "v1" },
    },
    releaseStatus: { checkedAt: 1000 },
  };
  const api = {
    storage: {
      local: {
        get: async () => structuredClone(data),
        set: async (v) => Object.assign(data, v),
        remove: async (key) => delete data[key],
      },
    },
    permissions: { contains: async () => true },
  };
  const pending = () => [
    ...pendingSubscriptions(data.subscriptions, data.subscriptionStatus),
  ];
  return { api, data, pending };
}

test("连接事件共享订阅检查间隔，同源仅读一次提交版本，不使用密码或软件更新时间", async () => {
  const { api, data, pending } = fixture();
  let time = 1000;
  const requests = [];
  const github = createGistClient(undefined, async (url, options) => {
    assert.equal(options.headers.Authorization, undefined);
    requests.push(url);
    return Response.json([{ version: "v2" }]);
  });
  const create = () =>
    subscriptionChecks(api, github.latestVersion, () => time);
  const check = create();
  const presence = connectionChecks(check);
  await Promise.all([
    presence({ sessionCount: 0 }),
    presence({ sessionCount: 1 }),
  ]);
  assert.deepEqual(
    requests,
    ["a1", "c1"].map(
      (id) => "https://api.github.com/gists/" + id + "/commits?per_page=1",
    ),
  );
  assert.deepEqual(pending(), ["a", "c"]);
  time += 299999;
  await create()();
  assert.equal(requests.length, 2);
  time++;
  await presence({ sessionCount: 0 });
  assert.equal(requests.length, 2);
  await presence({ sessionCount: 1 });
  assert.equal(requests.length, 4);
  assert.equal(data.releaseStatus.checkedAt, 1000);
  data.subscriptions.a.version = "v2";
  delete data.subscriptions.c;
  assert.deepEqual(pending(), []);
});

test("单源失败保留原提醒，不影响其他来源，检查期间替换的订阅不误报", async () => {
  const { api, data, pending } = fixture();
  await subscriptionChecks(
    api,
    async () => "v2",
    () => 0,
  )();
  await subscriptionChecks(
    api,
    async (id) => {
      if (id === "c1") throw Error("network");
      return "v1";
    },
    () => 300000,
  )();
  assert.deepEqual(pending(), ["b", "c"]);
  await subscriptionChecks(
    api,
    async () => {
      data.subscriptions.a.gistId = "abc";
      return "v2";
    },
    () => 600000,
  )();
  assert.deepEqual(pending(), ["c"]);
});

test("无权限或无订阅时不发送请求", async () => {
  const { api, data } = fixture();
  let calls = 0;
  const check = subscriptionChecks(api, async () => calls++);
  api.permissions.contains = async () => false;
  await check();
  data.subscriptions = {};
  api.permissions.contains = async () => true;
  await check();
  assert.equal(calls, 0);
  assert.equal(data.subscriptionStatus, undefined);
});

test("同源自动及手动检查连续两次 404 才标记，恢复后清除，不改订阅", async () => {
  const { api, data, pending } = fixture();
  const original = structuredClone(data.subscriptions);
  let time = 0;
  const unavailable = () =>
    sourceUnavailable(data.subscriptions.a, data.subscriptionStatus);
  const fail = (status) => {
    throw Object.assign(Error("request failed"), { status });
  };
  const manual = (status) =>
    assert.rejects(
      checkSubscriptionSource(api, "a1", () => fail(status)),
      /request failed/,
    );
  const auto = subscriptionChecks(
    api,
    async (id) => (id === "a1" ? fail(404) : "v2"),
    () => time,
  );
  await manual(404);
  await manual(403);
  await auto();
  assert.equal(unavailable(), false);
  await manual(404);
  assert.equal(unavailable(), true);
  assert.equal(
    sourceUnavailable(data.subscriptions.b, data.subscriptionStatus),
    true,
  );
  assert.equal(data.subscriptionStatus.checkedAt, 0);
  assert.deepEqual(pending(), ["c"]);
  await manual(500);
  assert.equal(unavailable(), true);
  await checkSubscriptionSource(api, "a1", async () => ({ version: "v2" }));
  assert.equal(unavailable(), false);
  assert.deepEqual(pending(), ["a", "c"]);
  time += 300000;
  await auto();
  assert.deepEqual(pending(), ["a", "c"]);
  time += 300000;
  await auto();
  assert.equal(unavailable(), true);
  assert.deepEqual(pending(), ["c"]);
  assert.deepEqual(data.subscriptions, original);
  time += 300000;
  await subscriptionChecks(
    api,
    async () => "v1",
    () => time,
  )();
  assert.equal(unavailable(), false);
  assert.deepEqual(pending(), ["b"]);
});
