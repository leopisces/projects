#!/usr/bin/env node
/**
 * 新建一篇文章：npm run new -- "标题" [--tags 随笔,技术] [--dir 技术/前端] [--slug 自定义slug] [--date 2026-12-24]
 * 落在 notes/ 目录下（--dir 会在 notes/ 里再建子目录）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildPostFileName, todayKey } from '../src/lib/naming.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const notesDir = path.resolve(here, '../notes')

function parseArgs(argv) {
  const args = { title: '', tags: '', slug: '', date: '', dir: '' }
  const titleParts = []
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i]
    if (item === '--tags' || item === '--slug' || item === '--date' || item === '--dir') {
      args[item.slice(2)] = argv[++i] ?? ''
      continue
    }
    const eq = /^--(tags|slug|date|dir)=(.*)$/.exec(item)
    if (eq) {
      args[eq[1]] = eq[2]
      continue
    }
    if (item.startsWith('--')) continue
    titleParts.push(item)
  }
  args.title = titleParts.join(' ').trim()
  return args
}

function buildTemplate({ title, date, tags }) {
  const tagList = tags
    .split(/[,，]/)
    .map((tag) => tag.trim())
    .filter(Boolean)
  const tagsLine = tagList.length ? `[${tagList.join(', ')}]` : '[]'
  return [
    '---',
    `title: ${title}`,
    `date: ${date}`,
    `tags: ${tagsLine}`,
    'summary: ',
    '---',
    '',
    '从这里开始写正文。',
    '',
  ].join('\n')
}

const args = parseArgs(process.argv.slice(2))
if (!args.title) {
  console.error(
    '用法：npm run new -- "文章标题" [--tags 随笔,技术] [--dir 技术/前端] [--slug 自定义slug] [--date 2026-12-24]',
  )
  process.exit(1)
}

const date = /^\d{4}-\d{2}-\d{2}$/.test(args.date) ? args.date : todayKey()
const fileName = buildPostFileName(args.title, date, args.slug)

// --dir 只能是 notes/ 里的相对路径，禁止跑出去
const subDir = String(args.dir || '')
  .replace(/\\/g, '/')
  .split('/')
  .filter((segment) => segment && segment !== '.' && segment !== '..')
  .join('/')
const targetDir = path.join(notesDir, subDir)
const relativeDir = path.relative(notesDir, targetDir)
if (relativeDir.startsWith('..') || path.isAbsolute(relativeDir)) {
  console.error('--dir 必须是 notes/ 里面的文件夹')
  process.exit(1)
}

const target = path.join(targetDir, fileName)
const displayPath = path.relative(path.resolve(here, '..'), target).replace(/\\/g, '/')

if (fs.existsSync(target)) {
  console.error(`已存在同名文章：${displayPath}`)
  process.exit(1)
}

fs.mkdirSync(targetDir, { recursive: true })
fs.writeFileSync(target, buildTemplate({ title: args.title, date, tags: args.tags }), 'utf8')
console.log(`已创建：${displayPath}`)
console.log('跑 npm run dev 就能在目录树里看到它。')
