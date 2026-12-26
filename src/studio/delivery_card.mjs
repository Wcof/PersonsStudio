// v5.2 DSH-09：A 面 latest_delivery 的展示归一化（旧项目缺报告时正常打开）。
export function deliveryCard(data) {
  const latest = data?.latest_delivery;
  if (!latest || typeof latest !== 'object') return { state: 'none', title: '暂无本轮交付摘要', items: [] };
  if (latest.error) return { state: 'error', title: '交付摘要读取失败', error: latest.error, items: [] };
  if (latest.waiting) return { state: 'waiting', title: latest.waiting, items: latest.items || [] };
  if (latest.stale) return { state: 'stale', title: '已过期，需复验', items: latest.items || [] };
  return { state: 'ok', title: latest.title || '本轮交付', items: latest.items || [] };
}
