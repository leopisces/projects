import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createSiteApi } from '../server/api.mjs'
import { parsePost } from '../src/lib/posts.js'
import {
  readSiteContent,
  resolveRelPath,
  rewriteAssetUrls,
  scanNotesDir,
} from '../server/content.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function makeTempNotes() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-content-'))
  const write = (rel, content) => {
    const abs = path.join(dir, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content, 'utf8')
    return abs
  }

  write('说明/开始使用.md', '---\ntitle: 开始使用\ndate: 2026-12-24\ntags: [说明]\n---\n\n先看 [[Markdown 速查]]。\n')
  write(
    '技术/Markdown 速查.md',
    '---\ntitle: Markdown 速查\ndate: 2026-12-20\ntags: [参考]\n---\n\n## 标题\n\n正文，引用 [[开始使用]] 和 [[不存在的文档]]。\n',
  )
  write('技术/前端/Vite 笔记.md', '---\ntitle: Vite 笔记\norder: 1\n---\n\n![图](./shot.png)\n\n![外链](https://example.com/a.png)\n')
  write('技术/前端/shot.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  write('技术/草稿.md', '---\ndraft: true\ntitle: 草稿\n---\n\n草稿内容')
  write('技术/无关文件.txt', '不该被读成文章')
  write('.obsidian/隐藏.md', '---\ntitle: 隐藏\n---\n\n隐藏目录')
  write('.hidden.md', '---\ntitle: 隐藏文件\n---\n\n隐藏文件')
  fs.mkdirSync(path.join(dir, '空文件夹'), { recursive: true })

  return { dir, write }
}

test('scanNotesDir: 递归扫描 md，忽略隐藏目录/非 md，保留空文件夹', () => {
  const { dir } = makeTempNotes()
  try {
    const { files, dirs } = scanNotesDir(dir)
    assert.deepEqual(
      files.map((f) => f.path),
      ['技术/Markdown 速查.md', '技术/前端/Vite 笔记.md', '技术/草稿.md', '说明/开始使用.md'],
    )
    assert.deepEqual(dirs, ['技术', '技术/前端', '空文件夹', '说明'])
    assert.equal(files.every((f) => /^\d{4}-\d{2}-\d{2}$/.test(f.mtime)), true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('readSiteContent: 目录树 + 文档 + 双向链接 + 反向链接', () => {
  const { dir } = makeTempNotes()
  try {
    const content = readSiteContent(dir, { rootName: 'notes' })
    assert.equal(content.rootName, 'notes')
    assert.equal(content.total, 3) // 草稿不算

    // 目录树镜像磁盘结构（含空文件夹）
    const rootNames = content.tree.children.map((child) => `${child.type}:${child.name}`)
    assert.deepEqual(rootNames, ['dir:技术', 'dir:空文件夹', 'dir:说明'])

    const tech = content.tree.children.find((child) => child.name === '技术')
    assert.deepEqual(
      tech.children.map((child) => `${child.type}:${child.name}`),
      ['dir:前端', 'file:Markdown 速查.md'],
    )

    // 文档内容与元信息
    const doc = content.docs['说明/开始使用']
    assert.equal(doc.title, '开始使用')
    assert.equal(doc.date, '2026-12-24')
    assert.deepEqual(doc.tags, ['说明'])
    assert.match(doc.html, /class="wikilink"/)
    assert.match(doc.html, /href="#\/doc\/[^"]*"/)

    // 反向链接：谁引用了我
    assert.deepEqual(content.docs['技术/Markdown 速查'].backlinks, [
      { slug: '说明/开始使用', title: '开始使用' },
    ])
    assert.deepEqual(content.docs['说明/开始使用'].backlinks, [
      { slug: '技术/Markdown 速查', title: 'Markdown 速查' },
    ])

    // recent 覆盖所有文档（没写日期的用 mtime 兜底）
    assert.equal(content.recent.length, 3)
    assert.ok(content.recent.includes('说明/开始使用'))
    assert.equal(content.docs['技术/前端/Vite 笔记'].date.length, 10)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('readSiteContent: 图片相对路径改写成本地资源接口，外链保留', () => {
  const { dir } = makeTempNotes()
  try {
    const content = readSiteContent(dir)
    const html = content.docs['技术/前端/Vite 笔记'].html
    assert.match(html, /src="\/api\/asset\?path=%E6%8A%80%E6%9C%AF%2F%E5%89%8D%E7%AB%AF%2Fshot\.png"/)
    assert.match(html, /src="https:\/\/example\.com\/a\.png"/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('readSiteContent: 实时反映文件改动（改内容 / 新增文件夹）', () => {
  const { dir, write } = makeTempNotes()
  try {
    const before = readSiteContent(dir)
    assert.equal(before.docs['说明/开始使用'].title, '开始使用')

    write('说明/开始使用.md', '---\ntitle: 开始使用（改过）\ndate: 2026-12-25\n---\n\n新正文')
    write('新文件夹/新笔记.md', '---\ntitle: 新笔记\ndate: 2026-12-26\n---\n\n刚写的')

    const after = readSiteContent(dir)
    assert.equal(after.docs['说明/开始使用'].title, '开始使用（改过）')
    assert.match(after.docs['说明/开始使用'].html, /新正文/)
    assert.ok(after.tree.children.some((child) => child.name === '新文件夹'))
    assert.equal(after.docs['新文件夹/新笔记'].title, '新笔记')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('文件 mtime 作为日期兜底', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-mtime-'))
  try {
    const abs = path.join(dir, '无日期.md')
    fs.writeFileSync(abs, '---\ntitle: 无日期\n---\n\n正文', 'utf8')
    const stamp = new Date(2026, 4, 6, 10, 0, 0)
    fs.utimesSync(abs, stamp, stamp)
    const content = readSiteContent(dir)
    assert.equal(content.docs['无日期'].date, '2026-05-06')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveRelPath / rewriteAssetUrls: 相对路径解析与越界拦截', () => {
  assert.equal(resolveRelPath('技术/前端', './a.png'), '技术/前端/a.png')
  assert.equal(resolveRelPath('技术/前端', '../b.png'), '技术/b.png')
  assert.equal(resolveRelPath('技术', '../../c.png'), null)
  assert.equal(resolveRelPath('', 'd.png'), 'd.png')

  const html = '<p><img src="./x.png"></p><img src="/abs.png"><img src="http://e.com/y.png">'
  const out = rewriteAssetUrls(html, '技术/前端/doc.md')
  assert.match(out, /\/api\/asset\?path=%E6%8A%80%E6%9C%AF%2F%E5%89%8D%E7%AB%AF%2Fx\.png/)
  assert.match(out, /src="\/abs\.png"/)
  assert.match(out, /src="http:\/\/e\.com\/y\.png"/)
  assert.equal(rewriteAssetUrls('<img src="../../逃出去.png">', '技术/doc.md'), '<img src="../../逃出去.png">')
})

test('真实 notes/ 目录：页面数据与磁盘上的笔记一一对应（不依赖示例文章）', () => {
  const notesDir = path.join(projectRoot, 'notes')
  const { files, dirs } = scanNotesDir(notesDir)
  const content = readSiteContent(notesDir)

  assert.equal(content.rootName, 'notes')

  // 磁盘上每个非 draft 的 .md 都成为一篇文档，slug = 相对路径去掉 .md
  const expectedSlugs = files
    .map((file) => parsePost(file.path, file.raw))
    .filter((post) => !post.draft)
    .map((post) => post.slug)
  assert.deepEqual(Object.keys(content.docs).sort(), [...expectedSlugs].sort())
  assert.equal(content.total, expectedSlugs.length)

  // 目录结构 = 磁盘结构：所有子文件夹（含空文件夹）都出现在目录树里
  const collectDirPaths = (node, base = '') => {
    const out = []
    for (const child of node.children || []) {
      if (child.type !== 'dir') continue
      const rel = base ? `${base}/${child.name}` : child.name
      out.push(rel)
      out.push(...collectDirPaths(child, rel))
    }
    return out
  }
  const treeDirs = collectDirPaths(content.tree).sort()
  assert.deepEqual(treeDirs, [...dirs].sort())

  // 文档标题 / 摘要都应来自文件内容（有则用 frontmatter，缺省用文件名 / 正文）
  for (const post of files.map((file) => parsePost(file.path, file.raw)).filter((p) => !p.draft)) {
    const doc = content.docs[post.slug]
    assert.equal(doc.title, post.title)
    assert.ok(doc.html.length > 0)
  }
})

/* ---------------- API：/api/site、/api/asset、SSE ---------------- */

function startTestServer(rootDir) {
  const api = createSiteApi({ rootDir, rootName: 'notes', debounceMs: 80 })
  const server = http.createServer((req, res) => {
    api.middleware(req, res, () => {
      res.statusCode = 404
      res.end('not found')
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            api.close()
            server.close(() => done())
          }),
      })
    })
  })
}

test('API /api/site 与 /api/asset', async () => {
  const { dir } = makeTempNotes()
  const server = await startTestServer(dir)
  try {
    const res = await fetch(`${server.baseUrl}/api/site`)
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type'), /application\/json/)
    const data = await res.json()
    assert.equal(data.rootName, 'notes')
    assert.ok(data.docs['说明/开始使用'])
    assert.equal(data.tree.type, 'dir')

    const img = await fetch(
      `${server.baseUrl}/api/asset?path=${encodeURIComponent('技术/前端/shot.png')}`,
    )
    assert.equal(img.status, 200)
    assert.equal(img.headers.get('content-type'), 'image/png')
    assert.equal((await img.arrayBuffer()).byteLength, 4)

    const traversal = await fetch(`${server.baseUrl}/api/asset?path=${encodeURIComponent('../../package.json')}`)
    assert.equal(traversal.status, 404)

    const nonAsset = await fetch(`${server.baseUrl}/api/asset?path=${encodeURIComponent('说明/开始使用.md')}`)
    assert.equal(nonAsset.status, 404)

    const missing = await fetch(`${server.baseUrl}/api/nope`)
    assert.equal(missing.status, 404)

    // 实时：改了文件后再拉 /api/site 立刻能拿到新内容
    fs.writeFileSync(path.join(dir, '说明/开始使用.md'), '---\ntitle: 改过的标题\n---\n\n新内容', 'utf8')
    const again = await (await fetch(`${server.baseUrl}/api/site`)).json()
    assert.equal(again.docs['说明/开始使用'].title, '改过的标题')
  } finally {
    await server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('API /api/events：文件变动时推送 SSE change 事件', async () => {
  const { dir, write } = makeTempNotes()
  const server = await startTestServer(dir)
  try {
    const received = await new Promise((resolve, reject) => {
      const req = http.get(`${server.baseUrl}/api/events`, (res) => {
        assert.equal(res.statusCode, 200)
        assert.match(res.headers['content-type'], /text\/event-stream/)
        let buffer = ''
        const timer = setTimeout(() => {
          req.destroy()
          reject(new Error(`等待 change 事件超时，已收到：${buffer.slice(0, 200)}`))
        }, 8000)
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          buffer += chunk
          if (buffer.includes('event: ready') && buffer.includes('event: change')) {
            clearTimeout(timer)
            req.destroy()
            resolve(buffer)
          }
        })
        // 收到 ready 之后模拟用户改文件
        setTimeout(() => {
          if (!buffer.includes('event: ready')) return
          write('说明/开始使用.md', '---\ntitle: 触发变化的改动\n---\n\n改了')
        }, 100)
      })
      req.on('error', (err) => {
        if (err.code !== 'ECONNRESET') reject(err)
      })
    })
    assert.match(received, /event: change/)
  } finally {
    await server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
