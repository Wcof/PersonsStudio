// WP1：统一「派单唤醒宿主」闭环。PM Studio 不内置大模型，只负责把待认领派单变成
// 一段可直接粘贴给外部 AI 宿主的指令，避免提交派单后静默悬空。
import { el, btn } from './elements.mjs';

export function handoffRequestId(response) {
  return response?.request?.id || response?.id || null;
}

export function handoffPrompt(id, targetSummary = '', options = {}) {
  const target = String(targetSummary || '按派单说明处理').replace(/\s+/g, ' ').trim().slice(0, 160);
  const handoff = options.handoffFile
    ? `并读取 ${options.handoffFile} 的完整评审变更单；`
    : '';
  return `请调用 pm-studio 的 workbench_requests 工具认领并处理派单 ${id}（目标：${target}），${handoff}完成后回写结果。`;
}

let activeBar = null;

export function dismissHandoffBar() {
  activeBar?.remove();
  activeBar = null;
}

export function showHandoffBar(response, options = {}) {
  const id = handoffRequestId(response);
  if (!id) return null;
  dismissHandoffBar();
  const prompt = handoffPrompt(id, options.targetSummary || options.summary || '');
  const feedback = el('span', 'handoff-wake-feedback', { role: 'status' });
  const field = el('textarea', {
    className: 'handoff-wake-text',
    readOnly: true,
    rows: 2,
    'aria-label': '唤醒指令（可手动复制）',
  });
  field.value = prompt;
  field.hidden = true;
  const copy = btn('一键复制唤醒指令', async () => {
    try {
      if (!navigator.clipboard?.writeText) throw Error('clipboard unavailable');
      await navigator.clipboard.writeText(prompt);
      feedback.textContent = '已复制，粘贴到宿主即可执行';
    } catch {
      field.hidden = false;
      field.focus();
      field.select();
      feedback.textContent = '请按 ⌘C 复制上方指令，粘贴到宿主即可执行';
    }
  }, 'button handoff-wake-copy');
  const close = btn('关闭', dismissHandoffBar, 'link handoff-wake-close');
  const bar = el(
    'aside',
    { className: 'handoff-wake-bar', role: 'region', 'aria-label': '派单唤醒宿主' },
    el('div', 'handoff-wake-head',
      el('strong', '', '待认领派单已就绪'),
      close,
    ),
    el('p', '', `已写入待认领派单 #${id}。PM Studio 不内置大模型，请复制下方指令发送给你的 AI 宿主（DSH / Claude Code / Codex）即可开始执行：`),
    el('code', 'handoff-wake-prompt', prompt),
    field,
    el('div', 'handoff-wake-actions', copy, feedback),
  );
  document.body.append(bar);
  activeBar = bar;
  return bar;
}
