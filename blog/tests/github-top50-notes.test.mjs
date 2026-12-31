import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parsePost } from '../src/lib/posts.js'
import { readSiteContent, scanNotesDir } from '../server/content.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const notesDir = path.join(projectRoot, 'notes')

/**
 * notes/AI工具/2026年GitHub最火的50大开源项目.md ——
 * 技术爬爬虾 2026-12-28《盘点2026年GitHub最火的50大开源项目》的 50 个仓库（按 2026 年净增 Star 排序）。
 * 这份表是榜单的「事实源」：名次 → 仓库，一个都不能错、一个都不能少。
 */
const NOTE_PATH = 'AI工具/2026年GitHub最火的50大开源项目.md'
const NOTE_SLUG = 'AI工具/2026年GitHub最火的50大开源项目'
const SKILL_NOTE_SLUG = 'AI工具/20个最好用的网页设计Skill'

const RANKED = [
  [1, 'morluto/rea'],
  [2, 'openclaw/openclaw'],
  [3, 'mattpocock/skills'],
  [4, 'obra/superpowers'],
  [5, 'affaan-m/ECC'],
  [6, 'deepseek-ai/deepseek-harness'],
  [7, 'NousResearch/hermes-agent'],
  [8, 'multica-ai/andrej-karpathy-skills'],
  [9, 'DietrichGebert/ponytail'],
  [10, 'stablyai/orca'],
  [11, 'ultraworkers/claw-code'],
  [12, 'anomalyco/opencode'],
  [13, 'anthropics/skills'],
  [14, 'msitarzewski/agency-agents'],
  [15, 'nextlevelbuilder/ui-ux-pro-max-skill'],
  [16, 'Graphify-Labs/graphify'],
  [17, 'farion1231/cc-switch'],
  [18, 'firecrawl/firecrawl'],
  [19, 'VoltAgent/awesome-design-md'],
  [20, 'garrytan/gstack'],
  [21, 'sindresorhus/awesome'],
  [22, 'debpalash/VoiceStudio'],
  [23, 'Leonxlnx/taste-skill'],
  [24, 'pbakaus/impeccable'],
  [25, 'JuliusBrussee/caveman'],
  [26, 'earendil-works/pi'],
  [27, 'codecrafters-io/build-your-own-x'],
  [28, 'addyosmani/agent-skills'],
  [29, 'public-apis/public-apis'],
  [30, 'paperclipai/paperclip'],
  [31, 'Panniantong/Agent-Reach'],
  [32, 'microsoft/markitdown'],
  [33, 'thedotmack/claude-mem'],
  [34, 'tt-a1i/archify'],
  [35, 'nexu-io/open-design'],
  [36, 'heygen-com/hyperframes'],
  [37, 'anthropics/claude-code'],
  [38, 'pingdotgg/t3code'],
  [39, 'ruvnet/RuView'],
  [40, 'harry0703/MoneyPrinterTurbo'],
  [41, 'karpathy/autoresearch'],
  [42, 'D4Vinci/Scrapling'],
  [43, 'TauricResearch/TradingAgents'],
  [44, 'github/spec-kit'],
  [45, 'KnowifyLab/Understand-Anything'],
  [46, 'odysseus-dev/odysseus'],
  [47, 'koala73/worldmonitor'],
  [48, 'cheaper-inference/OmniRoute'],
  [49, 'rtk-ai/rtk'],
  [50, 'OpenMontageInc/OpenMontage'],
]

// 八个分组里各有多少条（1–50 正好分完，不重不漏）
const GROUP_COUNTS = [
  ['一、Agent 本体与运行框架（8）', 8],
  ['二、多 Agent 编排 / 远程控制台 / 自托管工作台（3）', 3],
  ['三、给编程 Agent 的 Skill 包：工程流程与行为约束（10）', 10],
  ['四、设计 / 前端 / 图解类 Skill 与工作台（6）', 6],
  ['五、代码理解 · 知识图谱 · 记忆 · 省 token（6）', 6],
  ['六、网关 / 切换器 / 抓取 / 格式转换（6）', 6],
  ['七、内容生产：语音 / 视频（4）', 4],
  ['八、学习资料、索引与其他（7）', 7],
]

// 真实 notes/ 目录扫一遍就够（整个文件的测试共用），别每条都重扫三百多篇
const { files } = scanNotesDir(notesDir)
const content = readSiteContent(notesDir)
const noteFile = files.find((file) => file.path === NOTE_PATH)
const raw = noteFile?.raw ?? ''
const post = noteFile ? parsePost(noteFile.path, noteFile.raw) : null
const doc = content.docs[NOTE_SLUG]

/** 表格里的排名行：`| 1 | [REA](https://github.com/morluto/rea) · ... | +51.6 万 / 51.6 万 | ... |` */
const rows = [...raw.matchAll(/^\|\s*(\d+)\s*\|\s*\[([^\]]+)\]\((https:\/\/github\.com\/[^)]+)\)([^\n]*)$/gm)].map((m) => ({
  rank: Number(m[1]),
  name: m[2].trim(),
  url: m[3].trim(),
  rest: m[4],
}))

test('notes/AI工具 下新增《2026年GitHub最火的50大开源项目》，frontmatter 齐、渲染正常', () => {
  assert.ok(noteFile, `缺少笔记：notes/${NOTE_PATH}`)
  assert.equal(post.title, '2026年GitHub最火的50大开源项目')
  assert.match(post.date, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(post.date, '2026-12-31')
  assert.equal(post.order, 2)
  for (const tag of ['AI', '开源', 'GitHub', 'Agent', 'Skill', '工具']) {
    assert.ok(post.tags.includes(tag), `缺标签：${tag}`)
  }
  assert.match(post.summary, /50/, '摘要里应写明 50 个项目')
  assert.ok(!noteFile.raw.startsWith('# '), '正文首行不该再写一级标题（标题已在 frontmatter）')
  assert.ok(doc, '笔记没进站点数据')
  assert.ok(doc.html.length > 2000, `正文渲染太短：${doc.html.length}`)
  assert.ok(!doc.html.includes('wikilink-missing'), '出现死链（wikilink-missing）')
})

test('榜单 50 条：名次 1–50 不重不漏，仓库链接与榜单一一对应', () => {
  assert.equal(rows.length, 50, `表格里的排名行应正好 50 条，实际 ${rows.length}`)

  const ranks = rows.map((row) => row.rank).sort((a, b) => a - b)
  assert.deepEqual(ranks, Array.from({ length: 50 }, (_, i) => i + 1), '名次必须是 1–50 且不重复')

  const byRank = new Map(rows.map((row) => [row.rank, row.url]))
  for (const [rank, repo] of RANKED) {
    assert.equal(byRank.get(rank), `https://github.com/${repo}`, `第 ${rank} 名的仓库不对`)
  }

  const urls = new Set(rows.map((row) => row.url))
  assert.equal(urls.size, 50, '50 个仓库链接不能重复')
  assert.equal(new Set(RANKED.map(([, repo]) => repo)).size, 50, '测试表里的仓库名不能重复')
})

test('每条都写了「2026 净增 / 总星」、「是什么」和「点评」', () => {
  for (const row of rows) {
    // rest = ` · 语言 · 许可 | +净增/总星 万 | 是什么 | 点评 |`
    const cells = row.rest.split('|')
    assert.ok(cells.length >= 5, `第 ${row.rank} 名（${row.name}）列数不够：${cells.length}`)
    const [, stars, what, comment] = cells
    assert.match(stars, /^\s*\+\d+\.\d\/\d+\.\d 万\s*$/, `第 ${row.rank} 名（${row.name}）缺「+净增/总星 万」：${stars}`)
    assert.ok(what.trim().length >= 20, `第 ${row.rank} 名（${row.name}）「是什么」太短`)
    assert.ok(comment.trim().length >= 10, `第 ${row.rank} 名（${row.name}）缺「点评」`)
  }
})

test('八个分组的分节标题与条目数对得上', () => {
  const sections = raw.split(/^## /m).slice(1)
  for (const [title, count] of GROUP_COUNTS) {
    const section = sections.find((s) => s.split('\n')[0].trim() === title)
    assert.ok(section, `缺少分组：${title}`)
    const rowsInSection = section.match(/^\|\s*\d+\s*\|/gm) || []
    assert.equal(rowsInSection.length, count, `「${title}」条目数不对`)
  }
  assert.equal(
    GROUP_COUNTS.reduce((sum, [, count]) => sum + count, 0),
    50,
    '八个分组的条目数合计应为 50',
  )
  for (const heading of ['一句话看榜', '几个看点', '按场景怎么挑', '我的备注']) {
    assert.ok(sections.some((s) => s.split('\n')[0].trim() === heading), `缺少章节：${heading}`)
  }
})

test('出处与口径写清楚：出处、净增 Star 口径、整理日期', () => {
  assert.match(raw, /技术爬爬虾/, '缺视频出处')
  assert.match(raw, /2026-12-28/, '缺视频发布日期')
  assert.match(raw, /2026 年净增 Star/, '缺榜单口径说明')
  assert.match(raw, /2026-12-31/, '缺整理日期')
})

test('双链：指向《20个最好用的网页设计Skill》，对方能收到反向链接', () => {
  assert.ok(post.wikiLinks.some((link) => link.target === '20个最好用的网页设计Skill'), '缺少指向 20 个设计 Skill 那篇的双链')
  const skillDoc = content.docs[SKILL_NOTE_SLUG]
  assert.ok(skillDoc, '被引用的 20 个设计 Skill 那篇不见了')
  assert.ok(
    skillDoc.backlinks.some((item) => item.slug === NOTE_SLUG),
    '20 个设计 Skill 那篇没有收到反向链接',
  )
})

test('目录树：AI工具 下两篇笔记按 order 排，新的这篇排第二', () => {
  const aiDir = (content.tree.children || []).find((c) => c.type === 'dir' && c.name === 'AI工具')
  assert.ok(aiDir, '目录树里没有 AI工具')
  const titles = aiDir.children.map((c) => c.title)
  assert.deepEqual(titles, ['20个最好用的网页设计Skill', '2026年GitHub最火的50大开源项目'])
})
