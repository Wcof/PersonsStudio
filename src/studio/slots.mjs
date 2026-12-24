// 项目页通用插槽宿主：顶栏导航、第三方 project-tab 沙箱 iframe 与 sidebar-panel 全部由
// workbench_plugins 返回的已启用插件 contributes 动态装配，不在 app.mjs 硬编码。
import { el, btn } from './elements.mjs';
import { enabledPluginViews, createPluginFrame } from './plugin_frame.mjs';

// 仅插件目录尚未读回时的首帧降级（与内置默认权限一致）；数据到达后立即由真实 contributes 替换。
export const FALLBACK_PROJECT_TABS = [
  { id: 'overview', title: '概览', slot: 'project-tab', entry: 'builtin:pm-overview', order: 5, page: 'overview' },
  { id: 'discovery', title: '调研', slot: 'project-tab', entry: 'builtin:pm-discovery', order: 10, page: 'discovery' },
  { id: 'features', title: '清单', slot: 'project-tab', entry: 'builtin:pm-features', order: 14, page: 'features' },
  { id: 'flows', title: '流程', slot: 'project-tab', entry: 'builtin:pm-flows', order: 17, page: 'flows' },
  { id: 'docs', title: '文档', slot: 'project-tab', entry: 'builtin:pm-documents', order: 20, page: 'docs' },
  { id: 'designs', title: '原型', slot: 'project-tab', entry: 'builtin:pm-prototypes', order: 30, page: 'designs' },
  { id: 'verify', title: '验收', slot: 'project-tab', entry: 'builtin:pm-verify', order: 40, page: 'verify' },
];

export function tabPage(view) {
  return view.entry?.startsWith('builtin:') ? view.id : `plugin:${view.pluginId}:${view.id}`;
}

export function projectTabs(plugins) {
  if (!Array.isArray(plugins) || !plugins.length) return FALLBACK_PROJECT_TABS;
  const tabs = enabledPluginViews(plugins, 'project-tab').map((view) => ({
    ...view,
    page: tabPage(view),
  }));
  return tabs.length ? tabs : FALLBACK_PROJECT_TABS;
}

// 引擎态视图（任务状态机、运行诊断）不进入人类主导航，只由顶栏次级「引擎 / 调试」入口进入。
export function engineViews(plugins) {
  if (!Array.isArray(plugins) || !plugins.length) return [];
  return enabledPluginViews(plugins, 'project-engine').map((view) => ({
    ...view,
    page: tabPage(view),
  }));
}

export function projectNav(tabs, selected, onGo) {
  const nav = el('nav', { 'aria-label': '项目导航', className: 'primary-nav' });
  for (const tab of tabs) {
    const item = btn(tab.title, () => onGo(tab.page), 'nav-item', null);
    if (tab.page === selected) item.setAttribute('aria-current', 'page');
    if (tab.pluginName) item.title = `${tab.title} · ${tab.pluginName} · ${tab.entry?.startsWith('builtin:') ? '内置' : '插件'}`;
    nav.append(item);
  }
  return nav;
}

export function isBuiltinTab(tab) {
  return Boolean(tab?.entry?.startsWith('builtin:'));
}

export function pluginTabFrame(tab, options) {
  return createPluginFrame(tab, options);
}

export function sidebarPanelViews(plugins) {
  return enabledPluginViews(plugins, 'sidebar-panel');
}
