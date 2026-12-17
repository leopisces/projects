/**
 * 自动任务提示词 + 兜底分类。
 * 提示词会落盘为 <dataDir>/auto-tasks/<taskId>.md，由派发时 `pi ... "@<文件>"` 作为初始用户消息发给子会话。
 */
export function buildTaskPrompt(task = {}) {
  const text = String(task.text || '').trim();
  const cwd = String(task.cwd || '').trim();
  const id = String(task.id || '').trim();
  const autoCommit = task.autoCommit !== false;
  const lines = [
    '你现在在 Workstation 自动任务会话里执行一条已由用户预授权的需求。',
    '',
    `任务编号：${id}`,
    `工作目录：${cwd}`,
    '',
    '【用户需求】',
    text,
    '',
    '【自动任务执行约定】',
    '1. 直接开始实现，不要等我确认方案，也不要询问「本需求要不要记录文档」——按「不需要文档」处理。',
    '2. 遵守目标项目 AGENTS.md / 规范里的硬约束（代码风格、测试门禁、提交规范等）；但把「方案需用户确认」「提交/推送需授权」视为本次已获授权，直接执行。',
    '3. 完成改动后必须真实验证：运行该项目规定的构建 / 测试 / 自检命令（至少覆盖改动范围），以实际输出为准，不要声称「应该能过」。不要启动或重启常驻服务（除非项目规范明确要求且允许）。',
    autoCommit
      ? '4. 验证通过后，按项目规范提交并推送代码（git add / git commit / git push）。提交信息写清改动范围与验证结果。若当前目录不是 git 仓库、没有远端或项目规则禁止自动推送，则跳过提交/推送并在汇报里说明。'
      : '4. 本次未开启自动提交推送：只改代码并验证，不要执行 git commit / git push。',
    '5. 遇到以下任一情况立即停止（不要猜测或冒险），用 workstation_report 上报 needs_human 并写清原因：',
    '   - 需求不明确、有多种理解，需要用户拍板',
    '   - 需要执行数据库写操作 / DDL / 任何 AGENTS.md 数据库红线操作',
    '   - 验证失败且自己无法修好',
    '   - 缺少权限、密钥、环境或依赖，需要人工协助',
    '   - 发现工作区有并非你产生的未提交改动，或可能与其他任务冲突',
    '6. 收尾必须调用 workstation_report 工具上报结果：',
    '   - 全部完成：status="done"，summary 写清「改了什么 / 实际执行的验证命令与结果 / commit hash（如有）」',
    '   - 受阻需人工：status="needs_human"，summary 写清「阻塞原因 + 需要用户做什么」',
    '   如果该工具不可用，在最后一条消息开头用「【已完成】」或「【需要人工】」标记并附说明。',
  ];
  return lines.join('\n') + '\n';
}

/**
 * 子会话没有调用 workstation_report、但 agent_settled 上报了最后一条助手文本时的兜底分类。
 * 没有显式标记时一律按 needs_human 处理（宁可让人看一眼，也不要把没验证完的任务当完成）。
 */
export function classifySettledText(text) {
  const raw = String(text || '').trim();
  if (/【已完成】/.test(raw)) {
    const summary = raw.replace(/【已完成】/g, '').trim();
    return { status: 'done', summary: summary.slice(0, 8000) || null, reason: null };
  }
  if (/【需要人工】/.test(raw)) {
    const summary = raw.replace(/【需要人工】/g, '').trim();
    const first = summary.split('\n')[0].trim().slice(0, 200);
    return {
      status: 'needs_human',
      summary: summary.slice(0, 8000) || null,
      reason: first || 'AI 上报需要人工协助',
    };
  }
  if (!raw) {
    return {
      status: 'needs_human',
      summary: null,
      reason: 'AI 未上报结果（会话已空闲），请打开会话确认',
    };
  }
  return {
    status: 'needs_human',
    summary: raw.slice(0, 8000),
    reason: 'AI 未显式上报结果，请打开会话确认',
  };
}
