import test from 'node:test';
import assert from 'node:assert/strict';
import { findPathLinks, trimPathTail } from '../web/src/file-links.js';

test('trimPathTail：截掉路径尾部的标点与空白', () => {
  assert.equal(trimPathTail('D:/a/b.png'), 'D:/a/b.png');
  assert.equal(trimPathTail('D:/a/b.png.'), 'D:/a/b.png');
  assert.equal(trimPathTail('D:/a/b.png)'), 'D:/a/b.png');
  assert.equal(trimPathTail('D:/a/b.png '), 'D:/a/b.png');
  assert.equal(trimPathTail('D:/路径/文件.png，'), 'D:/路径/文件.png');
  assert.equal(trimPathTail('C:\\program files (x86)\\app'), 'C:\\program files (x86)\\app');
});

test('findPathLinks：识别绝对路径 / ~ 路径（含空格与中文）', () => {
  const line =
    'read D:/Codes/Sessions/2026-12-15/1737_智能办公 eepro 界面美化/artifacts/smoke/03-feature-menu.png';
  const links = findPathLinks(line);
  assert.equal(links.length, 1);
  assert.equal(links[0].index, 5);
  assert.equal(
    links[0].text,
    'D:/Codes/Sessions/2026-12-15/1737_智能办公 eepro 界面美化/artifacts/smoke/03-feature-menu.png'
  );

  const tilde = findPathLinks('read ~\\AppData\\Local\\Temp\\pi-clipboard-89af.png');
  assert.equal(tilde.length, 1);
  assert.equal(tilde[0].text, '~\\AppData\\Local\\Temp\\pi-clipboard-89af.png');

  // 反斜杠盘符路径
  const win = findPathLinks('打开 "C:\\Users\\19098\\Desktop\\a.txt" 看下');
  assert.equal(win.length, 1);
  assert.equal(win[0].text, 'C:\\Users\\19098\\Desktop\\a.txt');

  // 同一行两个路径（两个以上空格分隔）
  const two = findPathLinks('D:/x/a.png  E:/y/b.png');
  assert.equal(two.length, 2);
  assert.equal(two[0].text, 'D:/x/a.png');
  assert.equal(two[1].text, 'E:/y/b.png');
  assert.equal(two[1].index, 'D:/x/a.png  '.length);
});

test('findPathLinks：不误伤普通文本与 URL', () => {
  assert.deepEqual(findPathLinks('https://example.com/a/b'), []);
  assert.deepEqual(findPathLinks('只有普通中文文本，没有路径'), []);
  assert.deepEqual(findPathLinks('比例 1:2 不是路径'), []);
  assert.deepEqual(findPathLinks('时间 12:30:45 也不是'), []);
  assert.deepEqual(findPathLinks(''), []);
});
