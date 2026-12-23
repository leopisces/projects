import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureWheelKeybindings } from '../server/pi-keybindings.js';

function tmpHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-pi-kb-'));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
  });
  return dir;
}

function kbFile(home) {
  return path.join(home, '.pi', 'agent', 'keybindings.json');
}

test('ensureWheelKeybindings：文件不存在时创建并写入 f9/f10 逐行滚动绑定', (t) => {
  const home = tmpHome(t);
  const res = ensureWheelKeybindings(home);
  assert.equal(res.changed, true);
  assert.deepEqual(res.added.sort(), ['tui.altScreen.lineDown', 'tui.altScreen.lineUp']);
  const cfg = JSON.parse(fs.readFileSync(kbFile(home), 'utf8'));
  assert.deepEqual(cfg['tui.altScreen.lineUp'], ['f9']);
  assert.deepEqual(cfg['tui.altScreen.lineDown'], ['f10']);
  // 幂等：再跑一次不改文件
  const res2 = ensureWheelKeybindings(home);
  assert.equal(res2.changed, false);
});

test('ensureWheelKeybindings：保留其它既有绑定 / $schema，只补缺失或空数组的项', (t) => {
  const home = tmpHome(t);
  fs.mkdirSync(path.dirname(kbFile(home)), { recursive: true });
  fs.writeFileSync(
    kbFile(home),
    JSON.stringify(
      {
        $schema: 'https://pi.dev/schemas/keybindings.schema.json',
        'app.message.followUp': ['alt+enter', 'ctrl+shift+enter'],
        'tui.altScreen.lineUp': [],
        'tui.altScreen.lineDown': ['f8'],
      },
      null,
      2
    ),
    'utf8'
  );
  const res = ensureWheelKeybindings(home);
  assert.equal(res.changed, true);
  assert.deepEqual(res.added, ['tui.altScreen.lineUp']);
  const cfg = JSON.parse(fs.readFileSync(kbFile(home), 'utf8'));
  assert.equal(cfg.$schema, 'https://pi.dev/schemas/keybindings.schema.json');
  assert.deepEqual(cfg['app.message.followUp'], ['alt+enter', 'ctrl+shift+enter']);
  assert.deepEqual(cfg['tui.altScreen.lineUp'], ['f9']);
  // 用户自定义的 f8 不覆盖
  assert.deepEqual(cfg['tui.altScreen.lineDown'], ['f8']);
});

test('ensureWheelKeybindings：JSON 损坏时不覆盖原文件，返回 error', (t) => {
  const home = tmpHome(t);
  fs.mkdirSync(path.dirname(kbFile(home)), { recursive: true });
  fs.writeFileSync(kbFile(home), '{ not valid json', 'utf8');
  const res = ensureWheelKeybindings(home);
  assert.equal(res.changed, false);
  assert.match(res.error || '', /解析失败/);
  assert.equal(fs.readFileSync(kbFile(home), 'utf8'), '{ not valid json');
});
