// Keep remote hints separate from the subscription snapshot used by preview/apply.
export function pendingSubscriptions(records, status) {
  const pending = new Set();
  for (const record of Object.values(records || {})) {
    const hint = status?.updates?.[record.id];
    if (
      !sourceUnavailable(record, status) &&
      hint &&
      hint.gistId === record.gistId &&
      hint.version === record.version
    )
      pending.add(record.id);
  }
  return pending;
}

export function sourceUnavailable(record, status) {
  const failure = status?.missing?.[record.id];
  return failure?.gistId === record.gistId && failure?.count >= 2;
}

// Manual and background checks can finish together. Merge their results without
// changing the automatic cooldown for a manual check.
let writes = Promise.resolve();
function saveResults(api, results, checkedAt) {
  const task = writes.then(async () => {
    const storage = api.storage.local;
    const { subscriptions, subscriptionStatus: last } = await storage.get([
      "subscriptions",
      "subscriptionStatus",
    ]);
    const updates = new Map(),
      missing = new Map();
    for (const record of Object.values(subscriptions || {})) {
      const { id, gistId, version } = record;
      const source = results.get(gistId);
      const result = source?.versions.get(id) === version ? source : undefined;
      const old = last?.missing?.[id];
      const count = old?.gistId === gistId ? old.count : 0;
      let failures = count;
      if (result) {
        if (result.notFound) failures = Math.min(2, count + 1);
        else if (result.head || count < 2) failures = 0;
      }
      if (failures) missing.set(id, { gistId, count: failures });
      const hint = last?.updates?.[id];
      const pending = result?.head
        ? result.head !== version
        : hint?.gistId === gistId && hint.version === version;
      if (pending && failures < 2) updates.set(id, { gistId, version });
    }
    await storage.set({
      subscriptionStatus: {
        checkedAt: checkedAt ?? last?.checkedAt,
        updates: Object.fromEntries(updates),
        missing: Object.fromEntries(missing),
      },
    });
  });
  writes = task.catch(() => {});
  return task;
}

export async function checkSubscriptionSource(api, gistId, read) {
  const { subscriptions } = await api.storage.local.get("subscriptions");
  const versions = new Map(
    Object.values(subscriptions || {})
      .filter((record) => record.gistId === gistId)
      .map((record) => [record.id, record.version]),
  );
  if (!versions.size) return read();
  const result = { versions };
  try {
    const remote = await read();
    result.head = remote.version;
    return remote;
  } catch (error) {
    result.notFound = error.status === 404;
    throw error;
  } finally {
    await saveResults(api, new Map([[gistId, result]])).catch(() => {});
  }
}

export function subscriptionChecks(api, latestVersion, now = Date.now) {
  let running;
  async function check() {
    const storage = api.storage.local;
    const { subscriptions, subscriptionStatus: last } = await storage.get([
      "subscriptions",
      "subscriptionStatus",
    ]);
    const checkedAt = now();
    const elapsed = checkedAt - last?.checkedAt;
    if (elapsed >= 0 && elapsed < 5 * 60 * 1000) return;
    const records = Object.values(subscriptions || {});
    if (!records.length) {
      if (last) await storage.remove("subscriptionStatus");
      return;
    }
    if (
      !(await api.permissions.contains({
        origins: ["https://api.github.com/*"],
      }))
    )
      return;

    const results = new Map();
    const sources = new Map();
    for (const record of records) {
      if (!sources.has(record.gistId)) sources.set(record.gistId, []);
      sources.get(record.gistId).push(record);
    }
    // Limit concurrent requests even for large subscription lists.
    const queue = sources.entries();
    async function worker() {
      for (const [gistId, group] of queue) {
        const result = {
          versions: new Map(group.map((record) => [record.id, record.version])),
        };
        try {
          result.head = await latestVersion(gistId);
        } catch (error) {
          result.notFound = error.status === 404;
        }
        results.set(gistId, result);
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(3, sources.size) }, worker),
    );
    await saveResults(api, results, checkedAt);
  }
  return () => {
    running ??= check().finally(() => {
      running = undefined;
    });
    return running;
  };
}
