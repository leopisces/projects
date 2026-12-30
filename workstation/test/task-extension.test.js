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

function startSink(respond = null) {
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let payload = {};
      try {
        payload = JSON.parse(body || '{}');
        received.push(payload);
      } catch {
        payload = { raw: body };
        received.push(payload);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify((respond && respond(payload)) || { ok: true }));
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

test('自动任务扩展：已完成任务里又发新消息（input 钩子）→ 上报 reopen，服务端说 forked 就 handled', async (t) => {
  let forked = false;
  const sink = await startSink((payload) => (payload.event === 'reopen' ? { ok: true, forked } : { ok: true }));
  t.after(() => sink.close());
  const prevId = process.env.WORKSTATION_TASK_ID;
  const prevUrl = process.env.WORKSTATION_TASK_EVENT_URL;
  t.after(() => {
    if (prevId === undefined) delete process.env.WORKSTATION_TASK_ID;
    else process.env.WORKSTATION_TASK_ID = prevId;
    if (prevUrl === undefined) delete process.env.WORKSTATION_TASK_EVENT_URL;
    else process.env.WORKSTATION_TASK_EVENT_URL = prevUrl;
  });

  process.env.WORKSTATION_TASK_ID = 'task-2';
  process.env.WORKSTATION_TASK_EVENT_URL = sink.url;
  const pi = makeFakePi();
  workstationAutoTask(pi);
  const inputHandlers = pi.handlers.get('input') || [];
  assert.equal(inputHandlers.length, 1, '注册了 input 钩子');
  const callInput = (event) => inputHandlers[0](event, {});

  // 任务还没验收完（服务端回 forked:false）→ 不拦截，return continue 让这句话在当前会话里正常跑
  forked = false;
  const r1 = await callInput({ text: '继续改一下', source: 'interactive' });
  assert.deepEqual(r1, { action: 'continue' });
  const reopen1 = sink.received.find((x) => x.event === 'reopen');
  assert.ok(reopen1, '上报了 reopen');
  assert.equal(reopen1.taskId, 'task-2');
  assert.equal(reopen1.text, '继续改一下');

  // 任务已完成（服务端 fork 了新会话，回 forked:true）→ handled（这句话不在旧会话里跑）
  forked = true;
  const r2 = await callInput({ text: '那再帮我看下另一个问题', source: 'interactive' });
  assert.deepEqual(r2, { action: 'handled' });
  const reopens = sink.received.filter((x) => x.event === 'reopen');
  assert.equal(reopens.length, 2);
  assert.equal(reopens[1].text, '那再帮我看下另一个问题');

  // 空文本 / 扩展自己发的消息：不拦截也不上报
  const countBefore = sink.received.filter((x) => x.event === 'reopen').length;
  assert.deepEqual(await callInput({ text: '   ', source: 'interactive' }), { action: 'continue' });
  assert.deepEqual(await callInput({ text: '扩展注入的消息', source: 'extension' }), { action: 'continue' });
  assert.equal(sink.received.filter((x) => x.event === 'reopen').length, countBefore);
});
