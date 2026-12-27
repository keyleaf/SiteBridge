const cooldownMs = 5 * 60 * 1000;

// Keep one observer per native port. Status probes and disconnects also send presence snapshots.
export function connectionChecks(check) {
  let previous;
  return ({ sessionCount = 0 } = {}) => {
    const connected = previous === undefined || sessionCount > previous;
    previous = sessionCount;
    if (connected) return check();
  };
}

export function releaseUpdates(api, request, now = Date.now) {
  let checking,
    installing = false;
  const current = api.runtime.getManifest().version;
  const storage = api.storage.local;
  function check(manual = false) {
    if (installing) return Promise.reject(Error("update.busy"));
    if (!checking)
      checking = (async () => {
        const { releaseStatus: previous } = await storage.get("releaseStatus");
        const checkedAt = now();
        const last = previous?.current === current ? previous : {};
        const elapsed = checkedAt - last.checkedAt;
        if (!manual && elapsed >= 0 && elapsed < cooldownMs) return last;
        await storage.set({ releaseStatus: { ...last, current, checkedAt } });
        let status;
        try {
          const result = await request(
            { action: "release_update", operation: "check" },
            25000,
            "update.network",
          );
          status = { current, checkedAt, ...result, reconnect: !!last.reconnect };
          if (last.digest && last.digest === result.digest)
            status.manual = last.manual;
        } catch (error) {
          status = { ...last, current, checkedAt, error: error.message };
        }
        await storage.set({ releaseStatus: status });
        return status;
      })().finally(() => {
        checking = undefined;
      });
    return checking;
  }
  async function install(expected) {
    if (checking || installing) throw Error("update.busy");
    installing = true;
    try {
      const { releaseStatus: last } = await storage.get("releaseStatus");
      if (
        !last?.available ||
        last.current !== current ||
        last.version !== expected?.version ||
        last.digest !== expected.digest
      )
        throw Error("update.changed");
      const result = await request(
        {
          action: "release_update",
          operation: "install",
          expected: { version: last.version, digest: last.digest },
        },
        480000,
        "update.failed",
      );
      if (result.manual) {
        await storage.set({
          releaseStatus: { ...last, manual: result.manual },
        });
      } else if (result.installed === last.version) {
        await storage.set({
          releaseStatus: {
            current: result.installed,
            checkedAt: now(),
            version: result.installed,
            available: false,
            reconnect: result.reconnect,
          },
        });
        setTimeout(() => api.runtime.reload(), 500);
      } else throw Error("update.failed");
      return result;
    } finally {
      installing = false;
    }
  }
  return { check, install };
}
