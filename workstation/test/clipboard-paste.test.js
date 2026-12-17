import test from 'node:test';
import assert from 'node:assert/strict';
import { isAltVPaste, clipboardPayloadText, isImageFile } from '../web/src/clipboard-paste.js';

test('isAltVPaste：只认 Alt+V（含 Shift 组合外的修饰键组合不误触）', () => {
  assert.equal(isAltVPaste({ altKey: true, key: 'v' }), true);
  assert.equal(isAltVPaste({ altKey: true, key: 'V' }), true);
  assert.equal(isAltVPaste({ altKey: true, key: '', code: 'KeyV' }), true);
  assert.equal(isAltVPaste({ altKey: true, key: 'x' }), false);
  assert.equal(isAltVPaste({ altKey: true, ctrlKey: true, key: 'v' }), false);
  assert.equal(isAltVPaste({ altKey: true, metaKey: true, key: 'v' }), false);
  assert.equal(isAltVPaste({ ctrlKey: true, key: 'v' }), false);
  assert.equal(isAltVPaste(null), false);
});

test('clipboardPayloadText：文件路径 / 图片路径按拖入规则格式化，文本原样返回', () => {
  assert.equal(clipboardPayloadText({ kind: 'files', paths: ['D:\\a.txt', 'D:\\My Docs\\b c.docx'] }), 'D:\\a.txt "D:\\My Docs\\b c.docx"');
  assert.equal(
    clipboardPayloadText({ kind: 'image', path: 'C:\\Users\\me\\AppData\\Local\\Temp\\workstation-clipboard-u.png' }),
    'C:\\Users\\me\\AppData\\Local\\Temp\\workstation-clipboard-u.png'
  );
  assert.equal(clipboardPayloadText({ kind: 'image', path: 'C:\\My Temp\\x.png' }), '"C:\\My Temp\\x.png"');
  assert.equal(clipboardPayloadText({ kind: 'text', text: '普通文本\n第二行' }), '普通文本\n第二行');
  assert.equal(clipboardPayloadText({ kind: 'text', text: 123 }), '');
  assert.equal(clipboardPayloadText({ kind: 'files', paths: [] }), '');
  assert.equal(clipboardPayloadText(null), '');
});

test('isImageFile：按 MIME 或扩展名识别图片 File', () => {
  assert.equal(isImageFile({ type: 'image/png', name: 'image.png' }), true);
  assert.equal(isImageFile({ type: '', name: 'screenshot.PNG' }), true);
  assert.equal(isImageFile({ type: 'application/octet-stream', name: 'a.jpg' }), true);
  assert.equal(isImageFile({ type: 'text/plain', name: 'note.txt' }), false);
  assert.equal(isImageFile(null), false);
});
