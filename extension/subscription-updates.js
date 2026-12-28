// Keep remote hints separate from the subscription snapshot used by preview/apply.
export function pendingSubscriptions(records, status) {
  const pending = new Set();
  for (const record of Object.values(records || {})) {
    const hint = status?.updates?.[record.id];
    if (
      hint &&
      hint.gistId === record.gistId &&
      hint.version === record.version
    )
      pending.add(record.id);
  }
  return pending;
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

    const previous = pendingSubscriptions(subscriptions, last);
    const updates = new Map();
    const sources = new Map();
    for (const record of records) {
      if (!sources.has(record.gistId)) sources.set(record.gistId, []);
      sources.get(record.gistId).push(record);
    }
    // Limit concurrent requests even for large subscription lists.
    const queue = sources.entries();
    async function worker() {
      for (const [gistId, group] of queue) {
        let head;
        try {
          head = await latestVersion(gistId);
        } catch {
          // A failed check must not dismiss an existing update reminder.
        }
        for (const { id, version } of group) {
          if (head ? head !== version : previous.has(id))
            updates.set(id, { gistId, version });
        }
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(3, sources.size) }, worker),
    );
    await storage.set({
      subscriptionStatus: { checkedAt, updates: Object.fromEntries(updates) },
    });
  }
  return () => {
    running ??= check().finally(() => {
      running = undefined;
    });
    return running;
  };
}
