// WP0：仅缓存极轻的插件启用布尔映射。业务数据（待办、派单、任务、变更篮等）永远不缓存。
export function createPluginEnabledCache(load, options = {}) {
  const ttlMs = options.ttlMs ?? 5000;
  const now = options.now ?? Date.now;
  let values = null;
  let checkedAt = 0;
  let pending = null;
  let version = 0;

  function fromData(data) {
    values = new Map((data?.plugins || []).map((plugin) => [plugin.id, plugin.enabled === true]));
    checkedAt = now();
    return values;
  }

  async function get(id) {
    if (values && now() - checkedAt < ttlMs) return values.get(id) === true;
    if (pending) return (await pending).get(id) === true;
    const current = version;
    pending = (async () => {
      try {
        const data = await load();
        if (current === version) return fromData(data);
        return values || new Map();
      } finally {
        if (current === version) pending = null;
      }
    })();
    return (await pending).get(id) === true;
  }

  function update(data) {
    version++;
    pending = null;
    return fromData(data);
  }

  function invalidate() {
    version++;
    values = null;
    checkedAt = 0;
    pending = null;
  }

  return { get, update, invalidate };
}
