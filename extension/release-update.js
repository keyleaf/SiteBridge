// The native port keeps the worker alive. On reconnection, catch up after sleep or Chrome shutdown.
export function releaseUpdates(api, request, now = () => new Date()) {
  let checking,
    installing = false;
  const current = api.runtime.getManifest().version;
  const storage = api.storage.local;
  function check(manual = false) {
    if (installing) return Promise.reject(Error("update.busy"));
    if (!checking)
      checking = (async () => {
        const { releaseStatus: previous } = await storage.get("releaseStatus");
        const day = now().toDateString();
        const last = previous?.current === current ? previous : {};
        if (!manual && last.day === day) return last;
        await storage.set({ releaseStatus: { ...last, current, day } });
        let status;
        try {
          const result = await request(
            { action: "release_update", operation: "check" },
            25000,
            "update.network",
          );
          status = { current, day, ...result, reconnect: !!last.reconnect };
          if (last.digest && last.digest === result.digest)
            status.manual = last.manual;
        } catch (error) {
          status = { ...last, current, day, error: error.message };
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
            day: now().toDateString(),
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
