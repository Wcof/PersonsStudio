// v5.2 DSH-09：打回归因五类，统一界面、协议与交接单。
export const REJECT_CATEGORIES = [
  { id: 'missing_info', label: '缺信息' },
  { id: 'wrong_judgment', label: '判断不对' },
  { id: 'method_issue', label: '方法问题' },
  { id: 'not_as_requested', label: '没按要求做' },
  { id: 'quality', label: '质量不行' },
];
export const REJECT_TAGS = REJECT_CATEGORIES.map((item) => item.label);
export const LEGACY_REJECT_TAGS = ['布局/间距不对', '文案/字段不符 PRD', '缺少交互状态', '视觉风格偏离', '功能缺失'];
export function rejectCategoryOf(tag) {
  const value = String(tag || '').trim();
  if (/^(missing_info|缺信息)/.test(value)) return 'missing_info';
  if (/^(wrong_judgment|判断不对)/.test(value)) return 'wrong_judgment';
  if (/^(method_issue|方法问题)/.test(value)) return 'method_issue';
  if (/^(not_as_requested|没按要求做|文案\/字段不符|缺少交互状态|功能缺失)/.test(value)) return 'not_as_requested';
  return 'quality';
}
export function rejectCategoryLabel(category) {
  return REJECT_CATEGORIES.find((item) => item.id === category)?.label || '质量不行';
}
