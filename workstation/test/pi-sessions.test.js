import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  encodeCwdDirName,
  sessionsDirForCwd,
  findSessionFile,
  readFirstUserText,
  readSessionName,
  parsePiSessionIdFromFile,
  findPiSessionFileById,
  piSessionsRoot,
} from '../server/pi-sessions.js';

test('encodeCwdDirName：与 pi 的目录命名一致（Windows 路径）', { skip: process.platform !== 'win32' }, () => {
  assert.equal(encodeCwdDirName('D:\\Codes'), '--D--Codes--');
  assert.equal(encodeCwdDirName('D:\\'), '--D----');
  assert.equal(encodeCwdDirName('D:\\Codes\\FortooSIS-EE'), '--D--Codes-FortooSIS-EE--');
  assert.equal(encodeCwdDirName('C:\\Users\\19098'), '--C--Users-19098--');
});

test('sessionsDirForCwd：命名目录优先，找不到时用 jsonl 首行 cwd 兜底', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-pihome-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = piSessionsRoot(home);
  const cwd = process.platform === 'win32' ? 'D:\\Codes\\proj-x' : '/tmp/proj-x';

  // 只有命名不匹配的目录 → 用 jsonl 首行 cwd 兜底
  const weird = path.join(root, '--weird-dir--');
  fs.mkdirSync(weird, { recursive: true });
  fs.writeFileSync(path.join(weird, 's.jsonl'), `${JSON.stringify({ type: 'session', cwd })}\n`);
  assert.equal(sessionsDirForCwd(cwd, home), weird);

  // 命名规则目录存在后优先用它
  const named = path.join(root, encodeCwdDirName(cwd));
  fs.mkdirSync(named, { recursive: true });
  assert.equal(sessionsDirForCwd(cwd, home), named);

  // 都没有时返回按规则算出的路径（pi 首次开会话时才会创建）
  const missing = path.join(home, 'no-such-project');
  assert.equal(sessionsDirForCwd(missing, home), path.join(root, encodeCwdDirName(missing)));
});

test('findSessionFile：只挑 startedAt 之后创建的，且取最早的那个', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-pifiles-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mk = (iso, id) => {
    const f = path.join(dir, `${iso.replace(/[:.]/g, '-')}_${id}.jsonl`);
    fs.writeFileSync(f, '{}\n');
    return f;
  };
  mk('2026-12-15T05:00:00.000Z', 'old');
  const started = Date.parse('2026-12-15T06:00:00.000Z');
  const first = mk('2026-12-15T06:00:05.000Z', 'a');
  mk('2026-12-15T06:01:00.000Z', 'b');
  fs.writeFileSync(path.join(dir, 'x.jsonl.acp.json'), '{}\n');

  assert.equal(findSessionFile(dir, started), first);
  assert.equal(findSessionFile(dir, Date.parse('2026-12-15T07:00:00.000Z')), null);
  assert.equal(findSessionFile(path.join(dir, 'nope'), started), null);
});

test('readFirstUserText / readSessionName 解析 pi 会话 jsonl', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-piread-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 's.jsonl');
  const lines = [
    JSON.stringify({ type: 'session', version: 3, id: 's', timestamp: 'x', cwd: 'D:\\Codes' }),
    JSON.stringify({ type: 'message', message: { role: 'system', content: 'sys' } }),
    JSON.stringify({
      type: 'message',
      message: { role: 'user', content: [{ type: 'text', text: '帮我把登录页改好看点' }] },
    }),
    JSON.stringify({
      type: 'message',
      message: { role: 'assistant', content: [{ type: 'text', text: '好的' }] },
    }),
    JSON.stringify({ type: 'session_info', id: 'n1', name: '旧名字' }),
    JSON.stringify({ type: 'session_info', id: 'n2', name: '登录页美化' }),
  ];
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  assert.equal(readFirstUserText(file), '帮我把登录页改好看点');
  assert.equal(readSessionName(file), '登录页美化');

  const strContent = path.join(dir, 'str.jsonl');
  fs.writeFileSync(
    strContent,
    `${JSON.stringify({ type: 'message', message: { role: 'user', content: '  纯字符串消息  ' } })}\n`
  );
  assert.equal(readFirstUserText(strContent), '纯字符串消息');

  const bare = path.join(dir, 'bare.jsonl');
  fs.writeFileSync(bare, `${JSON.stringify({ type: 'session', cwd: 'D:\\Codes' })}\n`);
  assert.equal(readFirstUserText(bare), null);
  assert.equal(readSessionName(bare), null);
});

test('parsePiSessionIdFromFile / findPiSessionFileById', (t) => {
  const id = '01a27829-396e-7143-9923-6761b2ece95b';
  assert.equal(parsePiSessionIdFromFile(`C:\\x\\2026-12-15T05-24-57-326Z_${id}.jsonl`), id);
  assert.equal(parsePiSessionIdFromFile('random.jsonl'), null);
  assert.equal(parsePiSessionIdFromFile(''), null);

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-piid-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dirA = path.join(piSessionsRoot(home), '--D--Codes--');
  fs.mkdirSync(dirA, { recursive: true });
  const file = path.join(dirA, `2026-12-15T05-24-57-326Z_${id}.jsonl`);
  fs.writeFileSync(file, '{}\n');

  assert.equal(findPiSessionFileById(id, home), file);
  assert.equal(findPiSessionFileById(id.toUpperCase(), home), file);
  assert.equal(findPiSessionFileById('deadbeef-0000-0000-0000-000000000000', home), null);
  assert.equal(findPiSessionFileById('', home), null);
});
