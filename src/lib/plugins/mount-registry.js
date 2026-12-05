import { writable, get } from 'svelte/store';

const registry = writable(new Map());

let handleCounter = 0;

export { registry as mountedContent };

export function registerMount(mountPoint, item) {
  const handle = { id: ++handleCounter, mountPoint, ...item };
  registry.update(map => {
    const next = new Map(map);
    const list = next.get(mountPoint) ? [...next.get(mountPoint)] : [];
    list.push(handle);
    next.set(mountPoint, list);
    return next;
  });
  return handle;
}

if (typeof window !== 'undefined') {
  window.__mxpRegisterMount = registerMount;
  window.__mxpUnregisterMount = unregisterMount;
}

export function unregisterMount(handle) {
  if (!handle) return;
  registry.update(map => {
    const next = new Map(map);
    const list = next.get(handle.mountPoint);
    if (list) {
      next.set(handle.mountPoint, list.filter(h => h.id !== handle.id));
    }
    return next;
  });
}

export function getMountItems(mountPoint) {
  return get(registry).get(mountPoint) || [];
}

export function getMountStore(mountPoint) {
  return {
    subscribe(cb) {
      return registry.subscribe(map => cb(map.get(mountPoint) || []));
    }
  };
}

const settingsRegistry = writable(new Map());
export { settingsRegistry as pluginSettingsRegistry };

export function registerPluginSettingsHandler(pluginId, handler) {
  if (!pluginId || typeof handler !== 'function') return;
  settingsRegistry.update(map => {
    const next = new Map(map);
    next.set(pluginId, handler);
    return next;
  });
}

export function unregisterPluginSettingsHandler(pluginId) {
  if (!pluginId) return;
  settingsRegistry.update(map => {
    if (!map.has(pluginId)) return map;
    const next = new Map(map);
    next.delete(pluginId);
    return next;
  });
}
