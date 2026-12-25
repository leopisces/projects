# blog · 个人知识库

把 `notes/` 里的 Markdown 文件夹**原样变成网站**：文件夹怎么建，页面就怎么显示；改了文件页面马上跟着变。

## 特点

- **目录结构 = 页面结构**：左侧目录树、文件夹页、面包屑全部实时读自 `notes/`（含空文件夹）
- **实时**：`fs.watch` 监听 + SSE 推送，运行中新增 / 修改 / 删除 `.md` 或文件夹，页面自动更新
- **知识库**：`[[文档名]]` 双向链接 + 反向链接；全文搜索高亮；标签筛选；目录（TOC）；代码高亮；任务列表
- **图片**：可直接放 md 旁边，自动走 `/api/asset` 实时读取
- **零数据库 / 零账号**：内容就是磁盘上的 `.md`；`dist/` 打包后还能当静态站用（构建时快照）
- **纸墨 × 苹果液态玻璃**：反泛白纸底 + 四色光学弥散光场，顶栏 / 侧栏 / 正文 / 目录都是半透玻璃（`backdrop-filter` 折射 + 镜面光泽 + 指针光斑）；标题衬线（Newsreader，本地打包）+ 中文系统字体，编辑式文章列表与横线表

## 快速开始

```bash
cd blog
npm install
npm run dev        # http://localhost:5179   开发预览（实时读 notes/）
npm run build      # → dist/（含 content.json 快照）
npm start          # http://localhost:5180   生产：静态站 + 实时 API
npm test           # node:test 单元测试
npm run new -- "我的新文章" --tags 随笔,技术 --dir SaaS   # 生成一篇新笔记
```

## 写一篇笔记

`notes/` 是长期记笔记的地方：在里任意建文件夹（主题），再把 `.md` 放进去即可（也可以直接 `npm run new` 生成）：

```markdown
---
title: 文章标题
date: 2026-12-24
tags: [随笔, 技术]
summary: 列表里显示的一句话摘要
order: 1
---

正文用 Markdown 写，可以引用其它笔记：[[另一篇笔记]]、[[SaaS/SaaS期初期末数据5张表逻辑说明|别名]]。
```

| frontmatter | 说明 |
|---|---|
| `title` | 标题；缺省用文件名 |
| `date` | `YYYY-MM-DD`；缺省用文件名日期前缀，再缺省用文件修改时间 |
| `tags` | `[a, b]` / `a, b` / 逐行 `- a` |
| `summary` | 摘要；缺省自动截取正文前 80 字 |
| `order` | 同级排序权重（小的在前），缺省按文件名自然排序 |
| `draft` | `true` 时隐藏 |

## 目录

```text
notes/      内容目录（文件夹=分类，.md=文章，全部入库）
server/     扫盘 / API（/api/site、/api/events、/api/asset）/ 生产静态服务器
src/lib/    纯函数：frontmatter、markdown、posts、tree、wiki、naming、highlight、router
src/        Vue 3 界面（App + FolderTree / DirView / PostView / PostList）+ glass.js（指针镜面光斑）
tests/      node:test（75 条）
```

开发约定与坑见 [`AGENTS.md`](./AGENTS.md)。
