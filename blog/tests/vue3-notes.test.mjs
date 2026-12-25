import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseFrontmatter } from '../src/lib/frontmatter.js'
import { slugify } from '../src/lib/naming.js'
import { parsePost, slugFromPath } from '../src/lib/posts.js'
import { buildWikiIndex } from '../src/lib/wiki.js'
import { readSiteContent, scanNotesDir } from '../server/content.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const notesDir = path.join(projectRoot, 'notes')

/**
 * Vue 3 官方中文文档（vuejs-translations/docs-zh-cn）搬运到 notes/Web/Vue3/：
 *   指南/  9 组 51 篇（照官方 sidebar 顺序）
 *   API/   6 组 28 篇
 *   术语表.md + 导览《Vue3 教程推荐.md》
 */
const VUE_DIR = 'Web/Vue3'
const GUIDE_GROUPS = ['开始', '基础', '深入组件', '逻辑复用', '内置组件', '应用规模化', '最佳实践', 'TypeScript', '进阶主题']
const API_GROUPS = ['全局 API', '组合式 API', '选项式 API', '内置内容', '单文件组件', '进阶 API']
const GUIDE_COUNT = 51
const API_COUNT = 28

// 真实 notes/ 目录扫一遍就够（这个文件的测试共用），别每条都重扫三百多篇
const { files, dirs } = scanNotesDir(notesDir)
const content = readSiteContent(notesDir)
const vueFiles = files.filter((file) => file.path.startsWith(`${VUE_DIR}/`))
const guideFiles = vueFiles.filter((file) => file.path.startsWith(`${VUE_DIR}/指南/`))
const apiFiles = vueFiles.filter((file) => file.path.startsWith(`${VUE_DIR}/API/`))
const overviewFile = files.find((file) => file.path === `${VUE_DIR}/Vue3 教程推荐.md`)
const glossaryFile = files.find((file) => file.path === `${VUE_DIR}/术语表.md`)

const posts = new Map(vueFiles.map((file) => [file.path, parsePost(file.path, file.raw)]))
const postOf = (file) => posts.get(file.path)

const stubs = files.map((file) => {
  const { data } = parseFrontmatter(file.raw)
  const fileName = file.path.split('/').pop() || ''
  const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : fileName.replace(/\.(md|markdown)$/i, '')
  return { slug: slugFromPath(file.path), path: file.path, title }
})
const wikiIndex = buildWikiIndex(stubs)

const findDir = (node, name) => (node.children || []).find((c) => c.type === 'dir' && c.name === name)

test('notes/Web/Vue3 结构：指南 9 组 51 篇 + API 6 组 28 篇 + 术语表 + 导览', () => {
  assert.ok(dirs.includes(VUE_DIR), '缺少目录：notes/Web/Vue3')
  for (const group of GUIDE_GROUPS) {
    assert.ok(dirs.includes(`${VUE_DIR}/指南/${group}`), `缺指南分组：${group}`)
  }
  for (const group of API_GROUPS) {
    assert.ok(dirs.includes(`${VUE_DIR}/API/${group}`), `缺 API 分组：${group}`)
  }
  assert.equal(guideFiles.length, GUIDE_COUNT, '指南章节数不对')
  assert.equal(apiFiles.length, API_COUNT, 'API 章节数不对')
  assert.equal(vueFiles.length, GUIDE_COUNT + API_COUNT + 2, 'Vue3 目录下文件数不对（80 章 + 导览 + 术语表）')
  assert.ok(overviewFile, '缺少导览：Web/Vue3/Vue3 教程推荐.md')
  assert.ok(glossaryFile, '缺少术语表：Web/Vue3/术语表.md')
})

test('搬运来的每篇笔记 frontmatter 齐、渲染正常、有来源标注、无站点语法残留', () => {
  const copied = vueFiles.filter((file) => file !== overviewFile)
  for (const file of copied) {
    const post = postOf(file)
    const doc = content.docs[post.slug]
    assert.ok(doc, `笔记没进站点数据：${file.path}`)
    assert.ok(post.title.trim().length > 0, `缺标题：${file.path}`)
    assert.match(post.date, /^\d{4}-\d{2}-\d{2}$/, `日期不合法：${file.path}`)
    assert.ok(post.tags.includes('Vue3'), `缺「Vue3」标签：${file.path}`)
    assert.ok(post.tags.includes('官方文档'), `缺「官方文档」标签：${file.path}`)
    assert.ok(post.order !== null, `缺 order：${file.path}`)
    assert.ok(post.summary && post.summary.trim().length > 0, `缺摘要：${file.path}`)
    assert.ok(doc.html.length > 200, `正文渲染为空：${file.path}`)
    assert.ok(!doc.html.includes('wikilink-missing'), `出现死链：${file.path}`)
    // 标题已提到 frontmatter，正文首行不该还留着一级标题
    assert.ok(!file.raw.startsWith('# '), `正文首行不该有一级标题：${file.path}`)
    // 统一一行 `> 搬运自 https://cn.vuejs.org/…` 来源标注
    assert.match(file.raw, /> 搬运自 \[https:\/\/cn\.vuejs\.org\//, `来源标注格式不对：${file.path}`)
    // 站点专用语法不该漏进笔记（只查围栏外的行）
    const prose = file.raw
      .split('\n')
      .filter((line) => !/^\s*(```|~~~)/.test(line))
      .join('\n')
    assert.ok(!/^\s*:{3,}/m.test(prose), `残留 ::: 容器：${file.path}`)
    assert.ok(!prose.includes('play.vuejs.org/#'), `残留演练场大链接：${file.path}`)
  }
})

test('站内链接都变成双链，锚点对得上目标页的目录 id', () => {
  let total = 0
  let withAnchor = 0
  for (const file of vueFiles) {
    const post = postOf(file)
    for (const link of post.wikiLinks || []) {
      total += 1
      const slug = wikiIndex.resolve(link.target)
      assert.ok(slug, `双链解析不到：${file.path} -> [[${link.target}]]`)
      const targetDoc = content.docs[slug]
      assert.ok(targetDoc, `双链目标不在站点数据里：${link.target}`)
      if (link.anchor) {
        withAnchor += 1
        const want = slugify(link.anchor)
        const hit = (targetDoc.toc || []).some((item) => item.id === want)
        assert.ok(hit, `双链锚点对不上：${file.path} -> [[${link.target}#${link.anchor}]]（期望 #${want}）`)
      }
    }
  }
  assert.ok(total > 300, `双链数量太少：${total}`)
  assert.ok(withAnchor > 100, `带锚点的双链数量太少：${withAnchor}`)
})

test('目录树里 Web/Vue3 齐、章节按 order 排、配图在本地', () => {
  const web = findDir(content.tree, 'Web')
  assert.ok(web, '目录树里没有 Web')
  const vue = findDir(web, 'Vue3')
  assert.ok(vue, '目录树里 Web 下没有 Vue3')
  const guide = findDir(vue, '指南')
  const api = findDir(vue, 'API')
  assert.ok(guide && api, 'Vue3 下缺 指南 / API 目录')
  for (const group of GUIDE_GROUPS) {
    assert.ok(findDir(guide, group), `指南下缺分组：${group}`)
  }
  for (const group of API_GROUPS) {
    assert.ok(findDir(api, group), `API 下缺分组：${group}`)
  }
  // 章节按 order 排：指南「基础」第一课 = 创建一个 Vue 应用
  const basics = findDir(guide, '基础')
  assert.equal(basics.children[0].title, '创建一个 Vue 应用')
  // 导览排在 Vue3 文件列表最前（order: 0），其次是术语表
  const rootFiles = vue.children.filter((c) => c.type === 'file').map((c) => c.title)
  assert.deepEqual(rootFiles.slice(0, 2), ['Vue3 教程推荐', '术语表'])

  // 配图跟着笔记放平级（不放 images/ 子目录 —— notes/ 下的子目录都会进导航树）
  for (const rel of [
    'Web/Vue3/指南/基础/lifecycle_zh-CN.png',
    'Web/Vue3/指南/深入组件/provide-inject.png',
    'Web/Vue3/指南/进阶主题/CompositionApiFolderAfter.png',
  ]) {
    assert.ok(fs.existsSync(path.join(notesDir, rel)), `缺配图：notes/${rel}`)
  }
  assert.ok(!dirs.includes(`${VUE_DIR}/指南/基础/images`), '图片不应单独建 images/ 子目录')
})
