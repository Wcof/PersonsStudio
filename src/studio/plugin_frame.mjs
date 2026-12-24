// 浏览器侧插件视图宿主：pm-studio-plugin-v2 postMessage 桥接（沙箱 iframe，无 allow-same-origin）。
// 严禁在本文件导入任何 node:* 模块。

export function enabledPluginViews(plugins, slot) {
  return (plugins || [])
    .filter((plugin) => plugin.enabled !== false)
    .flatMap((plugin) =>
      (plugin.contributes?.views || [])
        .filter((view) => view.slot === slot)
        .map((view) => ({
          ...view,
          pluginId: plugin.id,
          pluginName: plugin.name,
          plugin,
        })),
    )
    .toSorted((a, b) => (a.order ?? 100) - (b.order ?? 100));
}

export function pluginPermissionLabel(plugin) {
  return plugin?.permission_label ||
    (['process', 'mcp'].includes(plugin?.runtime_kind) ? '本地进程 · 宿主同权限' : '只读/沙箱视图');
}

function frameUrl(view, token) {
  const safe = String(view.entry).split('/').map(encodeURIComponent).join('/');
  return `/plugin-view/${encodeURIComponent(view.pluginId)}/${safe}#pm_channel=${encodeURIComponent(token)}`;
}

export function createPluginFrame(view, options = {}) {
  const frame = document.createElement('iframe');
  const token = Array.from(crypto.getRandomValues(new Uint32Array(4)))
    .map((value) => value.toString(16).padStart(8, '0'))
    .join('');
  frame.className = 'plugin-frame ' + (options.className || '');
  frame.setAttribute('sandbox', 'allow-scripts allow-forms');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('loading', 'lazy');
  frame.title = `${view.title} · ${view.pluginName || view.pluginId} 插件视图`;
  frame.src = frameUrl(view, token);
  let destroyed = false;
  let lastHeight = 0;
  const context = () => ({
    project: options.project
      ? { key: options.project.key || null, name: options.project.name || null }
      : null,
    theme: options.theme || document.documentElement.dataset.theme || 'light',
    plugin: {
      id: view.pluginId,
      name: view.pluginName,
      version: view.plugin?.version || '',
      view: { id: view.id, title: view.title, slot: view.slot },
    },
  });
  const reply = (msg, ok, result, error) => {
    if (destroyed) return;
    frame.contentWindow?.postMessage(
      {
        protocol: 'pm-studio-plugin-v2',
        channel: token,
        request_id: msg.request_id ?? null,
        ok,
        result: ok ? result ?? null : undefined,
        error: ok ? undefined : String(error || '操作失败'),
      },
      '*',
    );
  };
  async function handlePluginAction(msg, payload) {
    if (msg.action === 'dispatchRequest') {
      const result = await options.dispatchRequest?.({
        prompt: String(payload.prompt || payload.text || '').slice(0, 4000),
        kind: payload.kind || 'workbench',
        target: payload.target || null,
      });
      return reply(msg, true, result ?? { dispatched: true });
    }
    if (msg.action === 'callPluginTool') {
      const tool = String(payload.tool || payload.name || '');
      const input = payload.input || payload.arguments || {};
      const result = await options.callPluginTool?.(tool, input);
      return reply(msg, true, result ?? null);
    }
    if (msg.action === 'navigate') {
      options.navigate?.({ page: payload.page || '', id: payload.id || '', anchor: payload.anchor || '' });
      return reply(msg, true, { navigated: true });
    }
    return reply(msg, false, null, '未知的插件桥接动作');
  }
  const receive = async (event) => {
    if (destroyed || event.source !== frame.contentWindow) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.protocol !== 'pm-studio-plugin-v2' || msg.channel !== token) return;
    const payload = msg.payload && typeof msg.payload === 'object' ? msg.payload : {};
    try {
      if (msg.action === 'getContext') {
        return reply(msg, true, context());
      }
      if (msg.action === 'notify') {
        options.notify?.(String(payload.text || payload.message || '').slice(0, 500));
        return reply(msg, true, { shown: true });
      }
      if (msg.action === 'resize') {
        const height = Math.max(120, Math.min(2400, Math.round(Number(payload.height) || 0)));
        lastHeight = height;
        frame.style.height = height + 'px';
        return reply(msg, true, { height });
      }
      return await handlePluginAction(msg, payload);
    } catch (error) {
      reply(msg, false, null, error?.message || error);
    }
  };
  window.addEventListener('message', receive);
  const observer =
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => {
          if (!destroyed && lastHeight === 0) frame.style.minHeight = '120px';
        });
  observer?.observe(frame);
  return {
    element: frame,
    token,
    destroy() {
      destroyed = true;
      window.removeEventListener('message', receive);
      observer?.disconnect();
      frame.remove();
    },
  };
}
