/**
 * Workstation 自动任务扩展
 *
 * 由 Workstation 服务在派发需求时通过 `pi -a -e <本文件> "@<prompt.md>"` 加载。
 * 需求提示词走 CLI 的 `@<file>` 作为初始用户消息，本扩展只负责「把结果/状态报回 Workstation」：
 *   1. 注册 workstation_report 工具：子会话收尾时显式上报 done / needs_human + 摘要
 *   2. 监听 agent_start / agent_settled / ui_prompt_start / ui_prompt_end 兜底上报
 *
 * 仅在环境变量 WORKSTATION_TASK_ID + WORKSTATION_TASK_EVENT_URL 同时存在时激活（普通 pi 会话不受影响）。
 * 只用 Node 内置能力（fetch / 环境变量），不要引入额外依赖。
 */
function postEvent(url, payload, timeoutMs = 3000) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
      .catch(() => null)
      .finally(() => clearTimeout(timer));
  } catch {
    return Promise.resolve(null);
  }
}

function lastAssistantText(ctx) {
  try {
    const entries =
      (ctx && ctx.sessionManager && ctx.sessionManager.getBranch && ctx.sessionManager.getBranch()) ||
      (ctx && ctx.sessionManager && ctx.sessionManager.getEntries && ctx.sessionManager.getEntries()) ||
      [];
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (!e || e.type !== 'message' || !e.message || e.message.role !== 'assistant') continue;
      const content = e.message.content;
      if (typeof content === 'string') return content.trim();
      if (Array.isArray(content)) {
        const text = content
          .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
          .map((c) => c.text)
          .join('\n')
          .trim();
        if (text) return text;
      }
      return '';
    }
  } catch {}
  return '';
}

export default function workstationAutoTask(pi) {
  const taskId = process.env.WORKSTATION_TASK_ID || '';
  const eventUrl = process.env.WORKSTATION_TASK_EVENT_URL || '';
  if (!taskId || !eventUrl) return;

  let reported = false;
  const send = (event, extra = {}) => postEvent(eventUrl, { taskId, event, ...extra });

  pi.registerTool({
    name: 'workstation_report',
    label: 'Workstation 任务上报',
    description:
      '向 Workstation 自动任务调度台上报本次需求的最终结果。status 只能是 "done"（已完成并验证通过）或 "needs_human"（受阻，需要人工协助）。每条自动任务结束时必须调用一次。',
    promptSnippet: 'workstation_report: 上报自动任务最终状态（done | needs_human）与结果摘要',
    promptGuidelines: [
      '完成或受阻时必须调用 workstation_report 上报 status（done 或 needs_human）与 summary；不要只用普通回复代替上报。',
    ],
    parameters: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['done', 'needs_human'],
          description: 'done=已完成并验证通过；needs_human=受阻需要人工协助',
        },
        summary: {
          type: 'string',
          description:
            '结果摘要：done 时写清改了什么 / 实际执行的验证命令与结果 / commit hash；needs_human 时写清阻塞原因与需要用户做什么',
        },
      },
      required: ['status', 'summary'],
      additionalProperties: false,
    },
    async execute(toolCallId, params) {
      const status = params && params.status === 'done' ? 'done' : 'needs_human';
      const summary = String((params && params.summary) || '').trim().slice(0, 8000);
      reported = true;
      await send('report', { status, summary });
      return {
        content: [
          { type: 'text', text: status === 'done' ? '已上报 Workstation：已完成' : '已上报 Workstation：需要人工协助' },
        ],
        details: { status, summary },
      };
    },
  });

  pi.on('agent_start', () => {
    reported = false;
    void send('agent_start');
  });

  pi.on('agent_settled', async (_event, ctx) => {
    if (reported) return;
    const text = lastAssistantText(ctx);
    await send('settled', { text });
  });

  pi.on('ui_prompt_start', (event) => {
    const title = (event && typeof event.title === 'string' && event.title) || (event && event.kind) || '';
    void send('ui_prompt', { title: String(title).slice(0, 120) });
  });

  pi.on('ui_prompt_end', () => {
    void send('ui_prompt_end');
  });
}
