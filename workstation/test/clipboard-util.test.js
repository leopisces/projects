import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  IMAGE_EXT,
  parseFileUriList,
  saveImageBytes,
  readClipboardFilePaths,
  readClipboardImagePath,
  readClipboardPaste,
} = require('../electron/clipboard-util.cjs');

const winPath = (...parts) => path.join('D:\\', ...parts);

test('parseFileUriList：解析 text/uri-list 的 file:// URI（含空格/中文百分号编码），忽略注释、去重、只保留存在文件', () => {
  const uriText = [
    '# comment',
    'file:///D:/Codes/AGENTS.md',
    'file:///D:/Codes/AGENTS.md',
    'file:///D:/Codes/Sessions/2026-12-17/1407_Workstation%20%E9%9C%80%E6%B1%82%E6%A1%86%20Alt%2BV%20%E7%B2%98%E8%B4%B4/a%20b.png',
    '',
  ].join('\r\n');
  const exists = new Set([winPath('Codes', 'AGENTS.md'), winPath('Codes', 'Sessions', '2026-12-17', '1407_Workstation 需求框 Alt+V 粘贴', 'a b.png')]);
  const paths = parseFileUriList(uriText, { existsSync: (p) => exists.has(p) });
  assert.deepEqual(paths, [
    winPath('Codes', 'AGENTS.md'),
    winPath('Codes', 'Sessions', '2026-12-17', '1407_Workstation 需求框 Alt+V 粘贴', 'a b.png'),
  ]);
});

test('parseFileUriList：不存在的文件过滤掉，非 file URI 忽略，裸盘符路径也支持', () => {
  const paths = parseFileUriList('file:///D:/nope.txt\r\nhttps://example.com/x\r\nD:\\Codes\\a.txt\r\n', {
    existsSync: (p) => p.toLowerCase() === 'd:\\codes\\a.txt',
  });
  assert.deepEqual(paths, ['D:\\Codes\\a.txt']);
  assert.deepEqual(parseFileUriList('', { existsSync: () => true }), []);
  assert.deepEqual(parseFileUriList(null, { existsSync: () => true }), []);
});

test('saveImageBytes：按 MIME 选扩展名写临时文件；空字节 / 写失败返回空串', () => {
  const written = [];
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const p = saveImageBytes(png, 'image/png', {
    tmpdir: () => 'C:\\Temp',
    randomUUID: () => 'fixed-uuid',
    writeFileSync: (fp, bytes) => written.push({ fp, bytes }),
  });
  assert.equal(p, path.join('C:\\Temp', 'workstation-clipboard-fixed-uuid.png'));
  assert.equal(written.length, 1);
  assert.equal(written[0].fp, p);
  assert.equal(written[0].bytes, png);

  const jpg = saveImageBytes(new Uint8Array([1, 2, 3]), 'image/jpeg', {
    tmpdir: () => 'C:\\Temp',
    randomUUID: () => 'u2',
    writeFileSync: () => {},
  });
  assert.equal(jpg, path.join('C:\\Temp', 'workstation-clipboard-u2.jpg'));
  assert.equal(IMAGE_EXT['image/webp'], 'webp');

  // 未知 MIME 回退 png
  const other = saveImageBytes([1], 'application/octet-stream', {
    tmpdir: () => 'C:\\Temp',
    randomUUID: () => 'u3',
    writeFileSync: () => {},
  });
  assert.equal(other, path.join('C:\\Temp', 'workstation-clipboard-u3.png'));

  assert.equal(saveImageBytes(Buffer.alloc(0), 'image/png'), '');
  assert.equal(
    saveImageBytes(png, 'image/png', {
      tmpdir: () => 'C:\\Temp',
      randomUUID: () => 'u',
      writeFileSync: () => {
        throw new Error('disk full');
      },
    }),
    ''
  );
});

function fakeItemsClipboard(items, { readText = '', rejectRead = false } = {}) {
  return {
    read: async () => {
      if (rejectRead) throw new Error('clipboard unavailable');
      return items;
    },
    readText: async () => readText,
  };
}

function uriListItem(uriText) {
  return {
    types: ['text/uri-list', 'electron application/osclipboard;format="FileName"'],
    getType: async (t) => (t === 'text/uri-list' ? { text: async () => uriText } : null),
  };
}

function imageItem(mime, bytes) {
  return {
    types: [mime, 'electron application/osclipboard;format="System.Drawing.Bitmap"'],
    getType: async (t) => (t === mime ? { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } : null),
  };
}

test('readClipboardFilePaths：从 text/uri-list 读真实路径（Electron 45 异步剪贴板 API）', async () => {
  const uriText = 'file:///D:/a.txt\r\nfile:///D:/My%20Docs/b%20c.docx';
  const clipboard = fakeItemsClipboard([uriListItem(uriText)]);
  const paths = await readClipboardFilePaths(clipboard, {
    existsSync: (p) => [winPath('a.txt'), winPath('My Docs', 'b c.docx')].includes(p),
  });
  assert.deepEqual(paths, [winPath('a.txt'), winPath('My Docs', 'b c.docx')]);

  assert.deepEqual(await readClipboardFilePaths(fakeItemsClipboard([])), []);
  assert.deepEqual(await readClipboardFilePaths(fakeItemsClipboard([], { rejectRead: true })), []);
  assert.deepEqual(await readClipboardFilePaths(null), []);
});

test('readClipboardImagePath：从 image/png 读位图字节并写临时 PNG 文件', async () => {
  const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2]);
  const written = [];
  const clipboard = fakeItemsClipboard([imageItem('image/png', bytes)]);
  const p = await readClipboardImagePath(clipboard, {
    tmpdir: () => 'C:\\Temp',
    randomUUID: () => 'img-uuid',
    writeFileSync: (fp, buf) => written.push({ fp, buf }),
  });
  assert.equal(p, path.join('C:\\Temp', 'workstation-clipboard-img-uuid.png'));
  assert.equal(written.length, 1);
  assert.equal(written[0].fp, p);
  assert.deepEqual(Array.from(written[0].buf), Array.from(bytes));

  // 只有文本时返回空
  assert.equal(await readClipboardImagePath(fakeItemsClipboard([], { readText: 'hi' })), '');
});

test('readClipboardPaste：优先级 文件路径 > 图片 > 文本 > null（与 pi 会话 Alt+V 一致）', async () => {
  const deps = {
    existsSync: (p) => p === winPath('a.txt'),
    tmpdir: () => 'C:\\Temp',
    randomUUID: () => 'u',
    writeFileSync: () => {},
  };

  // 1) 文件路径优先于图片和文本
  assert.deepEqual(
    await readClipboardPaste(
      fakeItemsClipboard([uriListItem('file:///D:/a.txt'), imageItem('image/png', Uint8Array.from([1]))], {
        readText: 'hello',
      }),
      deps
    ),
    { kind: 'files', paths: [winPath('a.txt')] }
  );

  // 2) 没有文件路径但有图片 → 存临时 PNG
  assert.deepEqual(
    await readClipboardPaste(
      fakeItemsClipboard([imageItem('image/png', Uint8Array.from([1, 2]))], { readText: 'hello' }),
      deps
    ),
    { kind: 'image', path: path.join('C:\\Temp', 'workstation-clipboard-u.png') }
  );

  // 3) 只有文本
  assert.deepEqual(await readClipboardPaste(fakeItemsClipboard([], { readText: 'hello 文本' }), deps), {
    kind: 'text',
    text: 'hello 文本',
  });

  // 4) 什么都没有
  assert.equal(await readClipboardPaste(fakeItemsClipboard([], { readText: '' }), deps), null);
  // 剪贴板异常也不抛
  assert.equal(await readClipboardPaste(fakeItemsClipboard([], { rejectRead: true }), deps), null);
});
