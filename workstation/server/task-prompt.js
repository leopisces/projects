/**
 * 自动任务提示词 + 兜底分类。
 * 提示词会落盘为 <dataDir>/auto-tasks/<taskId>.md，由派发时 `pi ... "@<文件>"` 作为初始用户消息发给子会话。
 *
 * 流程：实现 + 自测 → 产出验收证据（tests.md / 页面截图）→ 报 review 等用户验收 →
 *       用户在 Workstation 点「确认并提交推送」→ 子会话收到确认消息 → pull + commit + push → 报 done。
 */
export function buildTaskPrompt(task = {}) {
  const text = String(task.text || '').trim();
  const cwd = String(task.cwd || '').trim();
  const id = String(task.id || '').trim();
  const evidenceDir = String(task.evidenceDir || '').trim();
  const lines = [
    '你现在在 Workstation 自动任务会话里执行一条已由用户预授权的需求（代码可以先改，但提交推送必须等用户在 Workstation 确认验收）。',
    '',
    `任务编号：${id}`,
    `工作目录：${cwd}`,
    `验收证据目录：${evidenceDir}`,
    '',
    '【用户需求】',
    text,
    '',
    '【自动任务执行约定】',
    '1. 直接开始实现，不要等我确认方案，也不要询问「本需求要不要记录文档」——按「不需要文档」处理。',
    '2. 遵守目标项目 AGENTS.md / 规范里的硬约束（代码风格、测试门禁等）；方案确认 / 文档询问视为已授权，但**不要自行 git commit / git push**——提交推送必须等用户在 Workstation 点击「确认并提交推送」。',
    '3. 完成改动后必须真实验证：运行该项目规定的构建 / 测试 / 自检命令（至少覆盖改动范围）；项目有测试体系时，为本次需求补充或更新能证明需求的测试用例。以实际输出为准，不要声称「应该能过」。不要启动或重启常驻服务（除非项目规范明确要求且允许）。',
    '4. 必须产出验收证据，保存到验收证据目录（文件名直接用，不要建子目录）：',
    '   - tests.md：本次实际执行的验证命令 + 关键输出 + 新增/修改的测试用例说明（必填）',
    '   - 前端/界面改动：必须保存页面截图（.png/.jpg，例如 login.png）证明改动生效；优先用项目已有 Playwright/E2E/截图能力或无头浏览器截图，确实无法截图时按 needs_human 上报说明（不要伪造）',
    '   - 其它可选：接口返回样例、diff 摘要等，写成 .md/.txt/.log 放同目录',
    '   - 若本次需求只是只读查看/盘点/分析，确实没有修改项目文件：不要为了提交而改文件；在 tests.md / summary 里说明「无改动、无需提交推送」，用户确认验收后任务会直接完成',
    '5. 数据库操作规则（必须严格遵守）：',
    '   - 连接数据库、执行任何 SQL 之前，先确认目标库是「正式库」还是「测试库」（看项目 AGENTS.md / DATABASES.md / 连接串配置；判不准一律按正式库处理）',
    '   - 正式库：没有用户明确授权时，只能 SELECT 只读查询；任何 INSERT / UPDATE / DELETE / DDL / DROP / TRUNCATE 等写操作一律禁止 → 需要写正式库时立即停止，用 workstation_report 上报 needs_human，写清要执行的 SQL、目标库、影响表/行数并请用户授权',
    '   - 测试库：无需用户授权可以操作；但任何改数据 / 改表（INSERT / UPDATE / DELETE / DDL 等）前必须先备份且可回滚：备份落盘为可直接执行的回滚 SQL / 导出文件（含被改/被删行的全字段原值或表结构），并校验备份行数后可恢复；没备份或无法回滚就不动',
    '   - 任何库都禁止无备份、不可回滚的破坏性操作（DROP / TRUNCATE / 无 WHERE 的 UPDATE·DELETE 等）',
    '6. 遇到以下任一情况立即停止（不要猜测或冒险），用 workstation_report 上报 needs_human 并写清原因：',
    '   - 需求不明确、有多种理解，需要用户拍板',
    '   - 需要写正式库且未获得用户明确授权，或数据库操作无法备份/回滚',
    '   - 验证失败且自己无法修好，或无法提供验收证据',
    '   - 缺少权限、密钥、环境或依赖，需要人工协助',
    '   - 发现工作区有并非你产生的未提交改动，或可能与其他任务冲突',
    '7. 收尾必须调用 workstation_report 工具上报结果：',
    '   - 开发 + 验证完成、等待用户验收：status="review"，summary 写清「改了什么（只读任务写「无改动、无需提交推送」）/ 实际执行的验证命令与结果 / 证据文件名」，evidence=["tests.md","xxx.png"]（只列验收证据目录里真实存在的文件名）',
    '   - 受阻需人工：status="needs_human"，summary 写清「阻塞原因 + 需要用户做什么」（可附 evidence）',
    '   - 只有收到用户确认验收通过的消息后：**不要重复跑 build / test 等验证命令**（实现阶段已跑过并经用户验收），**先执行 git pull 拉下最新代码**（有冲突先解决，解决不了就上报 needs_human），再按项目规范 git add / git commit / git push，完成后调用 workstation_report：status="done"，summary 写清 commit hash / 分支 / 推送结果（提交信息写清改动范围与实现阶段验证结果）；若提交或推送失败，上报 status="needs_human" 并说明原因',
    '8. 在收到用户确认消息之前，不要上报 status="done"；上报 done 后 Workstation 会自动归档本次会话，无需你再调用 session-archive。',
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
  // 有最终文本、但没调用 workstation_report：当成待验收让用户在需求窗口核对确认（不直接判需人工）
  return {
    status: 'review',
    summary: raw.slice(0, 8000),
    reason: 'AI 未显式上报验收结果，请核对后确认',
  };
}
