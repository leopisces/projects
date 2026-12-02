/**
 * 抓取双色球 / 大乐透历史开奖数据 → src/data/lottery-history.json
 *
 * 数据源：500.com 历史开奖表（HTML，GB18030 编码，纯 curl 可过）
 * 体彩官方 API（webapi.sporttery.cn）有反爬墙，本机直连拿不到 JSON，故不用。
 *
 * 用法：node tools/fetch-lottery.mjs
 * 产物随构建打进 bundle（离线可用，APK 内不做任何网络请求）。
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = resolve(ROOT, 'src/data/lottery-history.json')

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

const GAMES = {
  ssq: {
    url: 'https://datachart.500.com/ssq/history/newinc/history.php?start=03001&end=99999',
    main: [1, 33, 6],
    extra: [1, 16, 1],
  },
  dlt: {
    url: 'https://datachart.500.com/dlt/history/newinc/history.php?start=07001&end=99999',
    main: [1, 35, 5],
    extra: [1, 12, 2],
    // 第 9 个 <td>（0 基）= 奖池奖金；大乐透新规三~七等奖要看它
    pool: 8,
  },
}

async function getHtml(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://datachart.500.com/' },
  })
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`)
  const buf = await res.arrayBuffer()
  // 500.com 有的页面是 UTF-8、有的标 GB18030，按能否解出中文表头判定
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buf)
  return utf8.includes('期号') ? utf8 : new TextDecoder('gb18030').decode(buf)
}

const strip = (s) => s.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, '').trim()

function parseRows(html, game) {
  const [mainMin, mainMax, mainCount] = game.main
  const [extraMin, extraMax, extraCount] = game.extra
  const out = []
  const seen = new Set()

  // 注释掉的 <td> 也是 <td>，先清掉，否则 cells[0] 会拿到注释里的序号
  const clean = html.replace(/<!--[\s\S]*?-->/g, '')
  for (const m of clean.matchAll(/<tr class="t_tr1">([\s\S]*?)<\/tr>/g)) {
    const cells = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => strip(c[1]))
    if (cells.length < 8) continue
    const issue = cells[0]
    const date = cells[cells.length - 1]
    if (!/^\d{5}$/.test(issue)) continue
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    if (seen.has(issue)) continue

    const nums = cells.slice(1, 1 + mainCount + extraCount).map((c) => Number(c))
    if (nums.some((n) => !Number.isInteger(n))) continue
    const main = nums.slice(0, mainCount)
    const extra = nums.slice(mainCount)
    const okMain = main.every((n) => n >= mainMin && n <= mainMax) && main.length === mainCount
    const okExtra = extra.every((n) => n >= extraMin && n <= extraMax) && extra.length === extraCount
    if (!okMain || !okExtra) continue

    seen.add(issue)
    const pool = game.pool != null ? Number((cells[game.pool] || '').replace(/,/g, '')) : null
    out.push([issue, date, main, extra, Number(pool) > 0 ? Number(pool) : null])
  }

  // 期号 5 位（YYnnn）按数值升序 = 时间顺序
  out.sort((a, b) => Number(a[0]) - Number(b[0]))
  return out
}

const result = { generatedAt: new Date().toISOString().slice(0, 10), sources: {} }

for (const [key, game] of Object.entries(GAMES)) {
  process.stdout.write(`抓取 ${key} … `)
  const html = await getHtml(game.url)
  const draws = parseRows(html, game)
  if (draws.length < 100) throw new Error(`${key} 只解析到 ${draws.length} 期，疑似页面结构变化`)
  result.sources[key] = game.url
  result[key] = { draws }
  console.log(`${draws.length} 期（${draws[0][0]} ~ ${draws[draws.length - 1][0]}，最新 ${draws[draws.length - 1][1]}）`)
}

mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, `${JSON.stringify(result)}\n`, 'utf8')
console.log(`已写入 ${OUT}（${(JSON.stringify(result).length / 1024).toFixed(0)} KB）`)
