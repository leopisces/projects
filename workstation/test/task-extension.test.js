import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import workstationAutoTask from '../server/pi-ext/workstation-auto-task.js';

function waitFor(predicate, timeoutMs = 3000, label = 'condition') {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      let v = false;
      try {
        v = predicate();
      } catch {}
      if (v) return resolve(v);
      if (Date.now() - start > timeoutMs) return reject(new Error(`timeout waiting for ${label}`));
      setTimeout(tick, 20);
    };
    tick();
  });
}

function startSink() {
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      try {
        received.push(JSON.parse(body || '{}'));
      } catch {
        received.push({ raw: body });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        received,
        url: `http://127.0.0.1:${server.address().port}/api/task-event?token=t`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function makeFakePi() {
  const handlers = new Map();
  const tools = new Map();
  return {
    handlers,
    tools,
    on(ev, fn) {
      const list = handlers.get(ev) || [];
      list.push(fn);
      handlers.set(ev, list);
    },
    registerTool(tool) {
      tools.set(tool.name, tool);
    },
    async emit(ev, ...args) {
      for (const fn of handlers.get(ev) || []) await fn(...args);
    },
  };
}

test('自动任务扩展：注册 workstation_report 工具（review/done/needs_human + evidence）+ 事件上报', async (t) => {
  const sink = await startSink();
  t.after(() => sink.close());
  const prevId = process.env.WORKSTATION_TASK_ID;
  const prevUrl = process.env.WORKSTATION_TASK_EVENT_URL;
  t.after(() => {
    if (prevId === undefined) delete process.env.WORKSTATION_TASK_ID;
    else process.env.WORKSTATION_TASK_ID = prevId;
    if (prevUrl === undefined) delete process.env.WORKSTATION_TASK_EVENT_URL;
    else process.env.WORKSTATION_TASK_EVENT_URL = prevUrl;
  });

  process.env.WORKSTATION_TASK_ID = 'task-1';
  process.env.WORKSTATION_TASK_EVENT_URL = sink.url;

  const pi = makeFakePi();
  workstationAutoTask(pi);

  const tool = pi.tools.get('workstation_report');
  assert.ok(tool, 'registers workstation_report');
  assert.equal(tool.parameters.type, 'object');
  assert.deepEqual(tool.parameters.properties.status.enum, ['review', 'done', 'needs_human']);
  assert.equal(tool.parameters.properties.evidence.type, 'array');
  assert.deepEqual(tool.parameters.required, ['status', 'summary']);

  // 显式 report（review + 证据）→ POST report；随后 agent_settled 不重复上报
  const res = await tool.execute('call-1', {
    status: 'review',
    summary: '改完，npm test 全绿，附截图',
    evidence: ['tests.md', 'login.png', '  '],
  });
  assert.match(res.content[0].text, /等待用户验收/);
  await waitFor(() => sink.received.some((x) => x.event === 'report'), 3000, 'report event');
  const rep = sink.received.find((x) => x.event === 'report');
  assert.equal(rep.taskId, 'task-1');
  assert.equal(rep.status, 'review');
  assert.equal(rep.summary, '改完，npm test 全绿，附截图');
  assert.deepEqual(rep.evidence, ['tests.md', 'login.png']);

  await pi.emit('agent_settled', {}, { sessionManager: { getBranch: () => [] } });
  assert.equal(sink.received.some((x) => x.event === 'settled'), false);

  // 新一轮：agent_start 重置 reported → 未 report 的 settled 带最后一条助手文本上报
  await pi.emit('agent_start', {}, {});
  await waitFor(() => sink.received.some((x) => x.event === 'agent_start'), 3000, 'agent_start');
  const ctx = {
    sessionManager: {
      getBranch: () => [
        { type: 'message', message: { role: 'user', content: 'x' } },
        { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: '【需要人工】需要确认字段' }] } },
      ],
    },
  };
  await pi.emit('agent_settled', {}, ctx);
  await waitFor(() => sink.received.some((x) => x.event === 'settled'), 3000, 'settled');
  assert.equal(sink.received.find((x) => x.event === 'settled').text, '【需要人工】需要确认字段');

  // done 上报（用户确认后才用）
  await tool.execute('call-2', { status: 'done', summary: 'commit abc1234 已推送', evidence: ['tests.md'] });
  await waitFor(() => sink.received.filter((x) => x.event === 'report').length >= 2, 3000, 'done report');
  const rep2 = sink.received.filter((x) => x.event === 'report')[1];
  assert.equal(rep2.status, 'done');
  assert.deepEqual(rep2.evidence, ['tests.md']);

  // 非法 status → needs_human
  await tool.execute('call-3', { status: 'weird', summary: 'x' });
  await waitFor(() => sink.received.filter((x) => x.event === 'report').length >= 3, 3000, 'fallback report');
  assert.equal(sink.received.filter((x) => x.event === 'report')[2].status, 'needs_human');

  // UI 交互提示 → 等待人工
  await pi.emit('ui_prompt_start', { title: '确认执行？', kind: 'confirm' }, {});
  await waitFor(() => sink.received.some((x) => x.event === 'ui_prompt'), 3000, 'ui_prompt');
  assert.equal(sink.received.find((x) => x.event === 'ui_prompt').title, '确认执行？');
  await pi.emit('ui_prompt_end', {}, {});
  await waitFor(() => sink.received.some((x) => x.event === 'ui_prompt_end'), 3000, 'ui_prompt_end');

  // 无 env 的普通 pi 会话：不注册工具、不监听事件
  delete process.env.WORKSTATION_TASK_ID;
  delete process.env.WORKSTATION_TASK_EVENT_URL;
  const plain = makeFakePi();
  workstationAutoTask(plain);
  assert.equal(plain.tools.size, 0);
  assert.equal(plain.handlers.size, 0);
});
