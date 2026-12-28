# blog · 个人知识库

把 `notes/` 里的 Markdown 文件夹**原样变成网站**：文件夹怎么建，页面就怎么显示；改了文件页面马上跟着变。

## 特点

- **目录结构 = 页面结构**：左侧目录树、文件夹页、面包屑全部实时读自 `notes/`（含空文件夹）
- **实时**：`fs.watch` 监听 + SSE 推送，运行中新增 / 修改 / 删除 `.md` 或文件夹，页面自动更新
- **知识库**：`[[文档名]]` 双向链接 + 反向链接；全文搜索高亮；标签筛选；目录（TOC）；代码高亮；任务列表
- **图片**：可直接放 md 旁边，自动走 `/api/asset` 实时读取
- **零数据库 / 零账号**：内容就是磁盘上的 `.md`；`dist/` 打包后还能当静态站用（构建时快照）
- **纸墨 × 索引卡**：冷白纸底 + 白色纸面卡片 + 发丝线，无玻璃无阴影；单一墨蓝作强调色；圆角 4px；标题衬线（Newsreader，本地打包）+ 中文宋体栈 + 等宽数字，日期在页边的编辑式文章清单与横线表，刊头一道版心刻度尺
- **动效**：首屏墨幕揭幕、刊名逐字彩字（六色：蓝 / 靛 / 紫 / 梅 / 玫 / 赭）+ 手绘墨线、`notes` 巨型水印视差、标签双向跑马灯、三团彩墨漂浮、指针墨晕随位置换色、粒子墨场（点击炸粒子）、统计数字滚动、打字机标语、正文滚动入场、章节墨线、页脚六色色标、顶栏 / 页脚六色流线、进度条流动；一律只做平面位移 / 颜色 / 阴影（不做 3D 倾斜、跟随光标、换场特效、首字下沉 —— 会糊字或不好看），`prefers-reduced-motion` 下全部关掉
- **宠物小恐龙**：页面下方一只 22px 的 Google 风像素小恐龙来回跑（两帧交替迈腿、转身、偶尔撒欢），在整个可视窗口里溜达（让开顶栏），淡墨灰不抢正文；点它跳一下并喊一声，鼠标凑近会受惊跑一小段，歇久了偶尔挖洞钻走再从远处冒出来

## 配色主题

顶栏右侧调色盘按钮可以随时换配色：**默认（克莱因蓝）+ A 墨夜 / B 暖纸 / C 莫兰迪 / D 黑白橘 / E 赛博霓虹 / F 清爽蓝白 / G 樱花粉 / H 美拉德棕 / J 极光紫**，点一下整站实时换并记住（localStorage `blog-theme`）；地址栏 `?theme=A`（A~J）也能直接指定。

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
src/        Vue 3 界面（App + FolderTree / DirView / PostView / PostList）+ styles.css（纸墨令牌）
tests/      node:test
```

开发约定与坑见 [`AGENTS.md`](./AGENTS.md)。
