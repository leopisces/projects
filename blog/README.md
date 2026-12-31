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
- **宠物小恐龙**：页面上一共 3 只 22px 的 Google 风像素小恐龙（淡墨灰 / 蓝 / 赭）到处溜达，碰面会打招呼、三只凑一块儿会「密谋」一下；**手机访问只放 1 只**（UA / 触点数 / 视口 ≤ 720px 判为手机访问，见 `src/lib/pet-device.js`）；（两帧交替迈腿、转身、偶尔撒欢），在整个可视窗口里溜达（让开顶栏），淡墨灰不抢正文；点它跳一下并喊一声，鼠标凑近会受惊跑一小段，歇久了偶尔挖洞钻走再从远处冒出来。**勿扰**：右下角 AI 按钮上面那枚带斜杠的铃铛图标，点一下小恐龙直接隐藏、一只都不显示（再点一下放回来，开关记在浏览器里）
- **AI 助手**：右下角 AI 图标按钮（纯星芒图标、无文字，悬停显示提示）打开右侧抽屉。选中文里的一段话再打开（自动带入「引用片段」），或粘贴一段笔记，让它**总结 / 解释 / 出题 / 答疑**；上下文可以带上《当前笔记》整篇 + 按问题在 `notes/` 里检索相关片段 + **联网搜索**（服务端代搜 Bing RSS，不依赖额外 Key），流式回答，回答下方列出参考笔记与网页。**知道当前日期 / 星期**（服务端把北京时间写进系统提示）；模型 `deepseek-flash`，密钥只放本地 `blog/.env`（不入库）；**访问密码**（`AI_ACCESS_PASSWORD`，开放公网必填）：打开抽屉先输入密码解锁，没配密码 = AI 助手锁定不可用

## 配色主题

顶栏右侧调色盘按钮可以随时换配色：**默认（克莱因蓝）+ A 墨夜 / B 暖纸 / C 莫兰迪 / D 黑白橘 / E 赛博霓虹 / F 清爽蓝白 / G 樱花粉 / H 美拉德棕 / J 极光紫**，点一下整站实时换并记住（localStorage `blog-theme`）；地址栏 `?theme=A`（A~J）也能直接指定。

## 快速开始

```bash
cd blog
npm install
cp .env.example .env   # 填 DEEPSEEK_API_KEY + AI_ACCESS_PASSWORD（AI 助手用；不入库）
npm run dev        # http://localhost:5179   开发预览（实时读 notes/）
npm run build      # → dist/（含 content.json 快照）
npm start          # http://localhost:5180   生产：静态站 + 实时 API
npm test           # node:test 单元测试
npm run new -- "我的新文章" --tags 随笔,技术 --dir SaaS   # 生成一篇新笔记
```

## 本地部署（Windows 服务 + frp）

生产模式是单进程 Node 服务：静态托管 `dist/` + 实时 API（默认 `:5180`）。

```powershell
cd blog
npm install
npm test
npm run build
# 管理员 PowerShell：装成 NSSM Windows 服务，开机自启（不登录也跑）
powershell -ExecutionPolicy Bypass -File scripts\install-service.ps1
# 无管理员权限时的备选：登录后自动启动的计划任务
# powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
```

frp 侧在 `frpc.toml` 追加子域名代理（frps `subDomainHost = yaowoo.top` → `http://blog.yaowoo.top`）：

```toml
[[proxies]]
name = "blog"
type = "http"
localIP = "127.0.0.1"
localPort = 5180
subdomain = "blog"
```

改完 `frpc.exe reload -c frpc.toml` 热生效。完整步骤、验证清单与排障见笔记：`notes/Server/部署/blog 本地部署与 frp 内网穿透.md`。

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

## AI 助手

右下角 AI 图标按钮（纯星芒图标、无文字，aria-label「AI 助手」） → 右侧抽屉。两种用法：

1. **问笔记里的问题**：在文章页打开抽屉，默认勾着「当前笔记」+「检索全部笔记」+「联网搜索」，直接问（例如「额度校验在哪一步？」）；回答下方会列出参考的 `[[笔记]]` 链接与网页链接。
2. **总结 / 解答一段话**：在正文里选中一段再点开抽屉（自动填进「引用片段」），也可以手粘到「引用片段」；点「总结 / 解释 / 出题」或自己写问题，AI 就基于这段话回答。

几个内置能力：

- **联网搜索**：默认开（抽屉里可关）。服务端抓 Bing RSS（`https://www.bing.com/search?format=rss&q=...`）取前 5 条标题 / 链接 / 摘要，拼进提示词并作为来源返回；搜索失败不影响回答（只是没有网页参考）。问「今天星期几」这类不搜网。
- **当前时间**：每次请求把服务器当前时间（北京时间，`2026-12-29 星期二 15:13（北京时间）`）放进 system 提示，问日期 / 星期不会答不出。
- 联网搜索不需要额外的 Key；只依赖本机能不能访问 `www.bing.com`（国内可达；访问不了就自动降级为仅笔记 + 粘贴片段）。
- **回答按 Markdown 渲染**（标题 / 粗体 / 列表 / 表格 / 代码块，走 `markdown.js` 的安全渲染：原始 HTML 一律转义，链接自动新窗口）；**会话记录存在浏览器 `localStorage['blog-ai-chat']`**（最多 40 条），刷新页面 / 关抽屉不丢，点「清空对话」才清。

- **访问密码（开放公网防别人蹭用）**：服务端配了 `AI_ACCESS_PASSWORD` 时，抽屉先显示锁屏，输入密码 → `POST /api/ai/auth` 换访问令牌（HMAC 签名，7 天有效，存 `localStorage['blog-ai-token']`）→ 后续 `/api/ai/chat` 带 `Authorization: Bearer <token>`；令牌过期 / 改密码 / 手动点「锁定」后回到锁屏。**没配 `AI_ACCESS_PASSWORD` 时 AI 助手直接锁定不可用**（fail-closed）；同一 IP 连续输错 8 次会被临时限流（10 分钟）。

配置（`blog/.env`，已在 `.gitignore` 里，**绝不入库**）：

```ini
DEEPSEEK_API_KEY=sk-...        # 必填
DEEPSEEK_MODEL=deepseek-flash  # 默认就是 deepseek-flash
AI_ACCESS_PASSWORD=你的访问密码  # 必填（开放公网）；留空 = AI 助手锁定不可用
# DEEPSEEK_API_BASE=https://api.deepseek.com
```

改完不用重启：`/api/ai/*` 每次请求都会重新读 `.env`。接口：`GET /api/ai/status`（`{ available, passwordRequired, unlocked, model }`，不返回密钥 / 密码）、`POST /api/ai/auth`（`{ password }` → `{ ok, token, expiresAt }`）、`POST /api/ai/chat`（需要 `Authorization: Bearer <token>`；SSE：`sources` → `delta` → `done`）。**AI 助手需要本地服务**（`npm run dev` / `npm start`），纯静态快照模式下抽屉会提示不可用。

## 目录

```text
notes/      内容目录（文件夹=分类，.md=文章，全部入库）
server/     扫盘 / API（/api/site、/api/events、/api/asset、/api/ai/*）/ 生产静态服务器
  ai.mjs     AI 助手后端：读 .env 密钥、现扫 notes/ 挑上下文、带当前时间、拼联网搜索结果、代理 DeepSeek 流式回答
  search.mjs 联网搜索：Bing RSS（format=rss）解析 + 超时失败降级
  env.mjs    极简 .env 解析（不引依赖）
src/lib/    纯函数：frontmatter、markdown、posts、tree、wiki、naming、highlight、router、ai
src/        Vue 3 界面（App + FolderTree / DirView / PostView / PostList / AiAssistant）+ styles.css（纸墨令牌）
  ai.js     AI 助手前端请求层（/api/ai/status、/api/ai/auth 换令牌、/api/ai/chat → SSE）
tests/      node:test
.env.example  AI 密钥 / 访问密码模板（真实值写 .env，不入库）
```

开发约定与坑见 [`AGENTS.md`](./AGENTS.md)。
