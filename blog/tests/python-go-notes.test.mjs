import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseFrontmatter } from '../src/lib/frontmatter.js'
import { parsePost, slugFromPath } from '../src/lib/posts.js'
import { buildWikiIndex } from '../src/lib/wiki.js'
import { readSiteContent, scanNotesDir } from '../server/content.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const notesDir = path.join(projectRoot, 'notes')

/**
 * notes/Server 下新增的两本教材（与 C 语言 并列）：
 *   Server/Python/  水哥《小白学 Python》(walter201230/Python) 5 部分 58 章 + 导览
 *   Server/Go/      《Go 语言圣经》中文版 (gopl-zh) 13 章 + 附录 + 译者序/前言 + 导览
 */
const PY_DIR = 'Server/Python'
const GO_DIR = 'Server/Go'
const PY_OVERVIEW = `${PY_DIR}/Python 教程推荐.md`
const GO_OVERVIEW = `${GO_DIR}/Go 教程推荐.md`
const PY_SECTIONS = [
  ['01 Python 基础', 17],
  ['02 Python 进阶', 13],
  ['03 工程化与发布', 6],
  ['04 Python 爬虫', 12],
  ['05 Python 数据分析', 10],
]
const GO_DIRS = [
  ['第1章 入门', 9],
  ['第2章 程序结构', 8],
  ['第3章 基础数据类型', 7],
  ['第4章 复合数据类型', 7],
  ['第5章 函数', 11],
  ['第6章 方法', 7],
  ['第7章 接口', 16],
  ['第8章 Goroutines和Channels', 11],
  ['第9章 基于共享变量的并发', 9],
  ['第10章 包和工具', 8],
  ['第11章 测试', 7],
  ['第12章 反射', 10],
  ['第13章 底层编程', 6],
  ['附录', 5],
]
const PY_CHAPTERS = PY_SECTIONS.reduce((sum, [, n]) => sum + n, 0) // 58
const GO_IN_DIRS = GO_DIRS.reduce((sum, [, n]) => sum + n, 0) // 121
const GO_CHAPTERS = GO_IN_DIRS + 2 // 123（另加 译者序 / 前言）

// 真实 notes/ 目录扫一遍就够（整个文件的几条测试共用），别每条都重扫三百多篇
const { files, dirs } = scanNotesDir(notesDir)
const content = readSiteContent(notesDir)
const pyFiles = files.filter((file) => file.path.startsWith(`${PY_DIR}/`))
const goFiles = files.filter((file) => file.path.startsWith(`${GO_DIR}/`))
const targetFiles = [...pyFiles, ...goFiles]
const copiedFiles = targetFiles.filter((file) => file.path !== PY_OVERVIEW && file.path !== GO_OVERVIEW)
const posts = new Map(targetFiles.map((file) => [file.path, parsePost(file.path, file.raw)]))
const postOf = (file) => posts.get(file.path)

const stubs = files.map((file) => {
  const { data } = parseFrontmatter(file.raw)
  const fileName = file.path.split('/').pop() || ''
  const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : fileName.replace(/\.(md|markdown)$/i, '')
  return { slug: slugFromPath(file.path), path: file.path, title }
})
const wikiIndex = buildWikiIndex(stubs)
const findDir = (node, name) => (node.children || []).find((c) => c.type === 'dir' && c.name === name)

/** 逐行遍历围栏代码块之外的正文。 */
function eachProseLine(raw, fn) {
  const body = raw.replace(/^---\n[\s\S]*?\n---\n/, '')
  let fence = false
  const lines = body.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence
      continue
    }
    if (!fence) fn(line, i, body)
  }
}

test('notes/Server/Python 与 notes/Server/Go 结构齐：分组 / 章节目录 / 导览 + 图片本地', () => {
  assert.ok(dirs.includes(PY_DIR), '缺少目录：notes/Server/Python')
  assert.ok(dirs.includes(GO_DIR), '缺少目录：notes/Server/Go')

  for (const [name, count] of PY_SECTIONS) {
    assert.ok(dirs.includes(`${PY_DIR}/${name}`), `缺少 Python 分组：${name}`)
    const n = pyFiles.filter((file) => file.path.startsWith(`${PY_DIR}/${name}/`)).length
    assert.equal(n, count, `Python 分组 ${name} 章节数不对`)
  }
  for (const [name, count] of GO_DIRS) {
    assert.ok(dirs.includes(`${GO_DIR}/${name}`), `缺少 Go 章节目录：${name}`)
    const n = goFiles.filter((file) => file.path.startsWith(`${GO_DIR}/${name}/`)).length
    assert.equal(n, count, `Go 目录 ${name} 章节数不对`)
  }

  assert.equal(pyFiles.length, PY_CHAPTERS + 1, 'Python 目录下文件数不对（58 章 + 导览）')
  assert.equal(goFiles.length, GO_CHAPTERS + 1, 'Go 目录下文件数不对（123 篇 + 导览）')
  assert.ok(pyFiles.some((file) => file.path === PY_OVERVIEW), '缺少 Python 导览')
  assert.ok(goFiles.some((file) => file.path === GO_OVERVIEW), '缺少 Go 导览')

  // 配图放 md 同级，不放 images/ assets/ 子目录（否则导航树多出空目录）
  for (const dir of dirs.filter((d) => d.startsWith(`${PY_DIR}/`) || d.startsWith(`${GO_DIR}/`))) {
    assert.ok(!/\/(images|assets)$/.test(dir), `笔记里不该出现图片子目录：notes/${dir}`)
  }
  const countImages = (dir) => {
    let n = 0
    for (const entry of fs.readdirSync(path.join(notesDir, dir), { recursive: true, withFileTypes: true })) {
      if (entry.isFile() && !/\.md$/i.test(entry.name)) n += 1
    }
    return n
  }
  assert.equal(countImages(PY_DIR), 27, 'Python 配图数量不对')
  assert.equal(countImages(GO_DIR), 37, 'Go 配图数量不对')
})

test('搬运来的每篇笔记：frontmatter 齐、title 对齐文件名、来源标注、正文渲染正常、无站点语法残留', () => {
  assert.equal(copiedFiles.length, PY_CHAPTERS + GO_CHAPTERS)
  for (const file of copiedFiles) {
    const post = postOf(file)
    const doc = content.docs[post.slug]
    assert.ok(doc, `笔记没进站点数据：${file.path}`)

    const base = path.basename(file.path, '.md')
    assert.equal(post.title, base, `title 没对齐文件名：${file.path}`)
    assert.match(post.date, /^\d{4}-\d{2}-\d{2}$/, `日期不合法：${file.path}`)
    assert.ok(post.order !== null, `缺 order：${file.path}`)
    assert.ok(post.summary && post.summary.trim().length > 0, `缺摘要：${file.path}`)
    assert.ok(doc.html.length > 200, `正文渲染为空：${file.path}`)
    assert.ok(!doc.html.includes('wikilink-missing'), `出现死链：${file.path}`)

    if (file.path.startsWith(`${PY_DIR}/`)) {
      assert.ok(post.tags.includes('Python'), `缺「Python」标签：${file.path}`)
      assert.ok(post.tags.includes('小白学 Python'), `缺「小白学 Python」标签：${file.path}`)
    } else {
      assert.ok(post.tags.includes('Go'), `缺「Go」标签：${file.path}`)
      assert.ok(post.tags.includes('Go 语言圣经'), `缺「Go 语言圣经」标签：${file.path}`)
    }

    // 统一一行 `> 搬运自 https://github.com/…` 来源标注
    assert.match(
      file.raw,
      /> 搬运自 \[https:\/\/github\.com\/(walter201230\/Python|gopl-zh\/gopl-zh\.github\.com)\/blob\/master\//,
      `来源标注格式不对：${file.path}`,
    )

    eachProseLine(file.raw, (line) => {
      assert.ok(!/^# /.test(line), `正文里不该留一级标题：${file.path} -> ${line}`)
      // blog 不渲染原始 HTML，搬运时已把 <u><i>/<sup> 换成 Markdown/代码、HTML 注释去掉
      const stripped = line.replace(/`[^`]*`/g, '')
      assert.ok(!/<\/?(u|i|sup)>/.test(stripped), `残留 HTML 标记：${file.path} -> ${line.slice(0, 60)}`)
      assert.ok(!stripped.includes('<!--'), `残留 HTML 注释：${file.path} -> ${line.slice(0, 60)}`)
      // 站内章节链接应已转成 [[双链]]，不该留相对 .md 链接
      for (const m of stripped.matchAll(/(?<!!)\[[^\]]*\]\(([^)\s]+)\)/g)) {
        const href = m[1]
        assert.ok(!(/\.md(#|$)/.test(href) && !/^https?:|^mailto:|^#|^\//.test(href)), `残留相对 .md 链接：${file.path} -> ${href}`)
      }
    })
  }
})

test('两本导览：frontmatter 齐、说明了来源与许可、排在本目录最前（order 0）', () => {
  for (const filePath of [PY_OVERVIEW, GO_OVERVIEW]) {
    const file = targetFiles.find((f) => f.path === filePath)
    assert.ok(file, `缺少导览：${filePath}`)
    const post = postOf(file)
    assert.equal(post.title, path.basename(filePath, '.md'))
    assert.match(post.date, /^\d{4}-\d{2}-\d{2}$/)
    assert.ok(post.tags.includes('教程推荐'))
    assert.equal(post.order, 0)
    assert.ok(post.summary && post.summary.length > 20)
    assert.match(file.raw, /## 一句话结论/)
    assert.match(file.raw, /### 来源与许可/)
    assert.match(file.raw, /## 这次搬了什么/)
  }
})

test('站内互链都是双链且能解析到本批/站内文档，图片都留在本地且文件存在', () => {
  let wikiTotal = 0
  let imageRefs = 0
  for (const file of copiedFiles) {
    const post = postOf(file)
    for (const link of post.wikiLinks || []) {
      wikiTotal += 1
      const slug = wikiIndex.resolve(link.target)
      assert.ok(slug, `双链解析不到：${file.path} -> [[${link.target}]]`)
      assert.ok(content.docs[slug], `双链目标不在站点数据里：${file.path} -> [[${link.target}]]`)
    }
    eachProseLine(file.raw, (line) => {
      for (const m of line.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)) {
        const src = m[1]
        if (/^(https?:|data:|\/)/.test(src)) continue
        imageRefs += 1
        const abs = path.join(notesDir, path.dirname(file.path), src)
        assert.ok(fs.existsSync(abs), `图片不存在：${file.path} -> ${src}`)
        assert.ok(!src.includes('/') && !src.includes('\\'), `图片应放 md 同级目录：${file.path} -> ${src}`)
      }
    })
  }
  assert.ok(wikiTotal >= 45, `双链数量太少：${wikiTotal}`)
  assert.ok(imageRefs >= 60, `图片引用数量太少：${imageRefs}`)
})

test('目录树：Server 下 C 语言 / Go / Python 并列，章节按 order 排', () => {
  const server = findDir(content.tree, 'Server')
  assert.ok(server, '目录树里没有 Server')
  for (const name of ['C 语言', 'Go', 'Python']) {
    assert.ok(findDir(server, name), `目录树里 Server 下没有 ${name}`)
  }

  const python = findDir(server, 'Python')
  assert.deepEqual(
    python.children.filter((c) => c.type === 'dir').map((c) => c.name),
    PY_SECTIONS.map(([name]) => name),
    'Python 五个分组应排成基础 → 进阶 → 工程化 → 爬虫 → 数据分析',
  )
  const pyBasics = findDir(python, '01 Python 基础')
  assert.equal(pyBasics.children[0].title, '第 0 章 为什么学 Python')
  assert.equal(pyBasics.children[1].title, 'Python 代码规范')

  const go = findDir(server, 'Go')
  const goDirs = go.children.filter((c) => c.type === 'dir').map((c) => c.name)
  assert.deepEqual(goDirs, GO_DIRS.map(([name]) => name), 'Go 章节文件夹顺序不对')
  const goCh1 = findDir(go, '第1章 入门')
  assert.equal(goCh1.children[0].title, '第1章 入门')
  assert.equal(goCh1.children[1].title, '1.1. Hello, World')
  const goCh13 = findDir(go, '第13章 底层编程')
  assert.equal(goCh13.children.at(-1).title, '13.5. 几点忠告')
})
