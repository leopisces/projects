/**
 * Workstation 自动任务扩展
 *
 * 由 Workstation 服务在派发需求时通过 `pi -a -e <本文件> "@<prompt.md>"` 加载。
 * 需求提示词走 CLI 的 `@<file>` 作为初始用户消息，本扩展只负责「把结果/状态/验收证据报回 Workstation」：
 *   1. 注册 workstation_report 工具：
 *      - status=review：开发+验证完成，附验收证据，等待用户确认提交
 *      - status=done  ：用户已确认验收，已 pull + commit + push
 *      - status=needs_human：受阻需要人工协助
 *      - evidence：验收证据文件名列表（保存在验收证据目录里的文件）
 *   2. 监听 agent_start / agent_settled / ui_prompt_start / ui_prompt_end 兜底上报
 *   3. 已完成任务的会话里用户又发了新消息（input 钩子）→ 报 reopen 给 Workstation：
 *      由它 fork 一个新会话（带上原会话历史）接管这句话，原会话 / 原任务保持「已完成」不动；
 *      服务端回 forked=true 时这里返回 handled（这句话不在旧会话里跑）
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
      .then((res) => (res && typeof res.json === 'function' ? res.json().catch(() => null) : null))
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
      '向 Workstation 自动任务调度台上报本次需求的结果。status：review=开发+验证完成、附验收证据、等待用户验收确认（首次完成用这个）；done=用户已确认验收并完成 git pull+commit+push 后的最终上报；needs_human=受阻需要人工协助。',
    promptSnippet: 'workstation_report: 上报自动任务状态（review | done | needs_human）、摘要与验收证据文件',
    promptGuidelines: [
      '完成开发与验证、等待用户验收时必须调用 workstation_report：status="review"、summary 与 evidence（验收证据目录里的文件名列表）。',
      '只有收到用户确认验收通过的消息并完成 git pull+commit+push 后，才调用 workstation_report：status="done"。',
      '受阻需要人工协助时调用 workstation_report：status="needs_human" 并写清阻塞原因与需要用户做什么。',
    ],
    parameters: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['review', 'done', 'needs_human'],
          description:
            'review=开发+验证完成、等待用户验收确认（首次完成用这个）；done=用户已确认验收并完成 git pull+commit+push 后的最终上报；needs_human=受阻需要人工协助',
        },
        summary: {
          type: 'string',
          description:
            '结果摘要：review 时写清改了什么 / 实际执行的验证命令与结果 / 证据文件名；done 时写清 commit hash / 分支 / 推送结果（提交前已 git pull 拉取最新代码）；needs_human 时写清阻塞原因与需要用户做什么',
        },
        evidence: {
          type: 'array',
          items: { type: 'string' },
          description: '验收证据文件名列表（保存在验收证据目录里的文件名，如 tests.md、login.png）；没有可不传',
        },
      },
      required: ['status', 'summary'],
      additionalProperties: false,
    },
    async execute(toolCallId, params) {
      const raw = String((params && params.status) || '');
      const status = ['review', 'done', 'needs_human'].includes(raw) ? raw : 'needs_human';
      const summary = String((params && params.summary) || '').trim().slice(0, 8000);
      const evidence = Array.isArray(params && params.evidence)
        ? params.evidence
            .filter((x) => typeof x === 'string' && x.trim())
            .map((x) => x.trim())
            .slice(0, 24)
        : [];
      reported = true;
      await send('report', { status, summary, evidence });
      const label =
        status === 'review'
          ? '已完成，等待用户验收确认'
          : status === 'done'
            ? '已完成并提交推送'
            : '需要人工协助';
      return {
        content: [{ type: 'text', text: `已上报 Workstation：${label}` }],
        details: { status, summary, evidence },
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

  // 已完成任务的会话里用户又发了新消息：交给 Workstation fork 一个新会话（带原会话历史）接管这句话；
  // 正在进行的任务（没 fork）照旧 return continue，让这句话在当前会话里正常跑。
  pi.on('input', async (event) => {
    if (!event || event.source === 'extension') return { action: 'continue' };
    const text = typeof event.text === 'string' ? event.text : '';
    if (!text.trim()) return { action: 'continue' };
    const res = await send('reopen', { text });
    if (res && res.forked) return { action: 'handled' };
    return { action: 'continue' };
  });
}
