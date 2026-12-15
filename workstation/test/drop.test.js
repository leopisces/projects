import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDroppedPaths } from '../web/src/drop.js';

test('formatDroppedPaths：含空格加引号，多个用空格连接', () => {
  assert.equal(formatDroppedPaths(['D:\\Codes\\a.txt']), 'D:\\Codes\\a.txt');
  assert.equal(formatDroppedPaths(['D:\\My Docs\\a b.docx']), '"D:\\My Docs\\a b.docx"');
  assert.equal(formatDroppedPaths(['D:\\a.txt', 'D:\\b c.txt']), 'D:\\a.txt "D:\\b c.txt"');
  assert.equal(formatDroppedPaths(['C:\\Program Files\\x\\y.exe']), '"C:\\Program Files\\x\\y.exe"');
  assert.equal(formatDroppedPaths([]), '');
  assert.equal(formatDroppedPaths(['', null, undefined, 123]), '');
});
