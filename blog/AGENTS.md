# blog · 个人知识库 / 博客

**Updated:** 2026-12-24
**版本:** 0.1.0

## OVERVIEW
**把 Markdown 文件夹原样变成网站**的个人知识库：`notes/` 里怎么建文件夹，页面就怎么显示；
文件增删改**实时生效**（服务端扫盘 + SSE 推送，不用重启、不用重新 build）。
定位是长期积累知识的地方 —— 纯前端 + 一个极小的 Node 服务，**无数据库、无账号、无登录**，内容就是磁盘上的 `.md`。
**`notes/` 是用户从 2026-12-24 起的长期笔记本**（真实内容目录，不是演示项目）：新笔记直接放进对应的主题文件夹（如 `SaaS/`）。

- 目录结构 = 页面导航（左侧目录树 / 文件夹页 / 面包屑全部由 `notes/` 真实结构生成）
- 每篇文章可写 `[[文档名]]` 双向链接，被引用方自动出现「反向链接」
- 全文搜索（标题 / 摘要 / 标签 / 正文 / 双链文字）+ 关键词高亮
- 图片可以直接放在 md 旁边（实时模式自动改写成本地资源接口 `/api/asset`）

## STRUCTURE
```text
blog/
├── notes/                       # ★ 内容目录（唯一事实来源）：文件夹=分类，.md=文章
│   └── SaaS/                    # 用户自己的笔记（按主题建文件夹，可多级）
│       └── SaaS期初期末数据5张表逻辑说明.md
├── server/
│   ├── content.mjs              # scanNotesDir（递归扫盘）/ readSiteContent（两遍解析+双链索引+反向链接+图片改写）/ watchNotesDir
│   ├── api.mjs                  # /api/site、/api/events(SSE)、/api/asset?path=；createSiteApi 中间件（dev/preview/prod 共用）
│   └── index.mjs                # 生产入口：dist/ 静态托管 + API（npm start，默认 :5180）
├── src/
│   ├── lib/                     # 纯函数（浏览器 + node:test 共用）
│   │   ├── frontmatter.js       # YAML 子集：标量 / 内联数组 / 块级列表 / 布尔数字
│   │   ├── markdown.js          # markdown-it + highlight.js + 任务列表 + [[wikilink]] + 目录(TOC)
│   │   ├── posts.js             # parsePost / buildPosts / searchPosts / collectTags / groupByYear ...
│   │   ├── tree.js              # buildTree（镜像文件夹）/ findDir / flattenFiles / breadcrumb / 计数
│   │   ├── wiki.js              # buildWikiIndex（路径/后缀/文件名/标题解析）/ collectBacklinks
│   │   ├── naming.js            # slugify / naturalCompare / buildPostFileName
│   │   ├── highlight.js         # 搜索高亮（先转义再包 <mark>，可安全 v-html）
│   │   ├── palette.js           # toneOf / toneOfPath：名字 → 六色色签（blue/teal/green/ochre/red/plum）
│   │   └── router.js            # hash 路由：#/、#/doc/<slug>[?to=锚点]、#/dir/<path>、#/tag/<tag>
│   ├── content.js               # 加载：/api/site → 退回 ./content.json 快照；subscribeSiteChanges(SSE)
│   ├── reveal.js                # 滚动入场 setupReveal：IntersectionObserver，类名自己加（JS 没跑 / 减弱动效就不藏内容）
│   ├── site.js                  # 站点标题 / 标语 / 作者
│   ├── App.vue                  # 壳：顶栏 + 目录树侧栏 + 路由视图 + 实时状态灯
│   ├── components/              # FolderTree（递归树）/ DirView（文件夹页）/ PostView（文章页+TOC+反向链接）/ PostList
│   └── styles.css               # 单文件样式：纸墨 × 索引卡（:root 纸墨令牌 + 发丝线 + 版心刻度尺）
├── scripts/new-post.mjs         # npm run new -- "标题" [--tags a,b] [--dir 技术/前端]
├── tests/                       # node:test（含临时目录扫描、API、SSE 实时推送、纸墨主题 / 动效 / 色签守卫）
├── vite.config.js               # blogContentPlugin：dev/preview 挂 API 中间件；build 产出 dist/content.json 快照
└── .gitignore                   # node_modules/ dist/ 不入库；notes/ 全部入库
```

## 数据流
```text
notes/（磁盘）
  → scanNotesDir 递归扫盘（忽略 . 开头 / node_modules / 非 .md；空文件夹也保留）
  → 第一遍 stub（frontmatter+标题）→ buildWikiIndex 建 [[双链]] 索引
  → 第二遍 buildPosts（含 html / toc / plainText / wikiLinks）→ buildTree + collectBacklinks
  → readSiteContent：{ generatedAt, rootName, total, tree, docs{slug}, recent[] }
        ├─ GET /api/site   每次请求都重新扫盘（无缓存）
        ├─ GET /api/events  fs.watch(recursive) 防抖 250ms → SSE `event: change`
        └─ GET /api/asset  笔记旁边的图片（只允许图片扩展名 + 防目录穿越）

前端 content.js → loadSite()：先 /api/site（live 模式 + SSE 订阅）；失败再 ./content.json（snapshot 模式）
App.vue → hash 路由切换 Doc / Dir / Home / Tag；SSE change → refreshSite() + 顶栏「已同步」闪一下
```

## HARD RULES
- **`notes/` 是内容唯一来源**：站点不存任何第二份内容数据；改内容 = 改 `notes/` 里的文件（别在代码里写死文章）。
- **`notes/` 必须全部入库**（`.md` 是内容，不是生成物）；`node_modules/`、`dist/` 不入库。
- **原始 HTML 一律按文本显示**（markdown-it `html: false`）：`[[双链]]` 的 href 由 `router.js` 生成，禁止放开原始 HTML。
- **`v-html` 只允许两处**：`markdown.js` 的渲染结果、`highlightHtml()` 的输出（先 escape 再包 `<mark>`）。
- **实时性不能退化**：`/api/site` 不缓存；SSE 断线由 EventSource 自动重连，重连 `ready` 时补拉一次。
- **`.gitignore` 里的 `notes/` 不要加忽略规则**（只忽略 `~` / `~$` 临时文件）。
- **不改用户原有笔记文件名**：文章 slug = 相对 `notes/` 的路径去掉 `.md`，改名会让旧链接/双链失效。
- **`notes/` 是用户真实笔记**（2026-12-24 起）：不再放演示/示例文章；用户说「记到笔记里 / 写份 markdown 记录在笔记中」时写到 `notes/`（按主题选文件夹，frontmatter 见 README）。
- **字体只用本地打包**：`@fontsource-variable/newsreader`（拉丁/标题衬线，由 `main.js` import），中文走系统字体栈；**禁止 Google Fonts CDN**（国内不可达，页面会卡住）。
- **图标用内联 SVG**（stroke 1.7，随文字色），不用 emoji / 字符画当图标。
- **视觉只改令牌**：纸/墨/发丝线/印泥红/圆角一律走 `:root` 的 `--paper-*` / `--ink-*` / `--rule*` / `--accent*` / `--r-*` 令牌，组件里不写死新色；`tests/theme.test.mjs` 会守卫（令牌齐全、对比度 ≥ 4.5:1、没有 `backdrop-filter` 玻璃残留、圆角只用 `--r-*`/50%/0、`overflow-x: clip`、focus-visible、reduced-motion、index.html 底色一致）。
- **色签（tone）**：文件夹 / 标签 / 年份按名字稳定取六色之一（`src/lib/palette.js` 的 `toneOf()`，组件只写 `class="tone-<名>"`，样式里只认 `var(--tone)` / `--tone-wash` / `--tone-line`，色值只在 `:root` 的 `--c-*` 令牌）；`tests/palette.test.mjs` 守卫色值对比度 ≥ 4.5:1 与六色齐全。

## 用户笔记偏好（2026-12-28 定）
- **SaaS 功能页面笔记统一按「功能页面讲解 + 业务逻辑」两段式写**（已按此重写 `notes/SaaS/出货管理/下面单-淮北.md`）：
  1. `## 1. 功能页面讲解`：先讲页面怎么用 —— 页面结构（筛选条件栏 / 工具区 / 列表列）、操作列按钮表现、弹窗字段、打印与页面反馈、页面操作动线；偏 UI 与操作视角。
  2. `## 2. 业务逻辑`：单独开一节专讲业务 —— 业务定位、业务主线分步骤、每条校验规则及其业务原因、逆向操作（取消/再次下单）、分支差异、业务规则速查表；用连贯叙事，不堆零碎字段。
  3. 需要时末尾 `## 3. 实现索引`：页面 / 菜单 / 接口 / 表 / 后端链路 / 已知遗留压成一张表，改代码时再查。
- 原则：**用户最想知道的是业务逻辑，不是零星杂碎**；菜单 id、代码行号、接口清单等技术细节收进实现索引，不散落在正文。

## COMMANDS
```powershell
cd blog
npm install
npm run dev      # :5179  开发预览（Vite dev + /api/site 实时扫盘 + SSE）
npm test         # node --test tests/*.test.mjs
npm run build    # → dist/（含 content.json 快照）
npm start        # :5180  生产：dist/ 静态托管 + 实时 API（PORT 可改）
npm run preview  # 预览 dist/（也挂了 API 中间件）
npm run new -- "我的新文章" --tags 随笔,技术 --dir 技术/前端
```

## KEY POINTS
| 位置 | 要点 |
|------|------|
| `server/content.mjs` | `readSiteContent` 两遍解析：先 stub 建双链索引，再完整渲染；`rewriteAssetUrls` 把相对图片改写为 `/api/asset?path=`；`DIRS` 里的空文件夹也进树 |
| `server/api.mjs` | `createSiteApi({ rootDir, rootName, debounceMs })` 返回 `{ middleware, close }`；SSE 客户端集合 + 懒启动 `fs.watch(recursive)`，全部断开就释放 watcher / 心跳 |
| `src/lib/tree.js` | `buildTree(posts, { rootName, dirs })`：文件夹在前文件在后，同级 `order` 优先→自然序；文件节点带 `{slug,path,title,date,tags,summary,readingMinutes,order}` |
| `src/lib/wiki.js` | 解析顺序：完整路径 → 路径后缀 → 文件名（不含 .md）→ 标题；**只对标题/文件名 NFKC+lowercase**，`collectBacklinks` 自引用不计 |
| `src/lib/markdown.js` | `wikilink` 行内规则插在 `link` 之前（代码块/行内代码/转义里的 `[[..]]` 不受影响）；未解析 → `<span class="wikilink-missing">`；锚点用 `slugify(anchor)` 与标题 id 对齐 |
| `src/lib/markdown.js` fence | 代码块外面包 `<div class="code-block">` + 右上角语言标签；highlight.js 只注册按需语言（bash/csharp/css/go/js/json/md/plaintext/python/sql/ts/xml/yaml） |
| `src/content.js` | `mode`：`loading / live / snapshot / error`；`refreshSite()` 只在 live 模式拉 `/api/site`，失败保留旧内容 |
| `src/App.vue` | `expandPath` 保证当前文档/目录所在分支自动展开；**目录树默认折叠**（`FolderTree` 的 `open = ref(false)`，只有 expandPath 上的分支会被打开）；路由视图包在 `<Transition name="page" mode="out-in">` 里，`:key="viewKey"` 变了才换场（搜索输入不换场）；搜索框在 doc/dir 页输入会跳回 `#/`；`document.title` 跟随路由 |
| `vite.config.js` | `blogContentPlugin`：`configureServer` / `configurePreviewServer` 挂 `createSiteApi`；`generateBundle` emit `content.json`（静态托管的离线快照） |
| `src/components/PostView.vue` | TOC 锚点用 `@click.prevent` + `scrollIntoView`（不能改 location.hash，否则会触发路由）；`scrollTo` 在 `nextTick` 后滚动；**宽屏（≥1240px）目录固定在右侧 sticky 栏**（`.toc-rail`），滚动用 rAF 节流的 scroll-spy 高亮当前章节（`activeId`，滚到底兜底最后一条），窄屏回退到折叠式 `<details class="toc-inline">` |
| 视觉主题 | 纸墨 × 索引卡（2026-12-25 改造，替换液态玻璃；同日二次换色为冷白纸 + 墨蓝）：冷白纸底 `#F5F6F4` + 纸面卡 `#FFFFFF` + 墨 `#16181D` + 单一墨蓝 `#1F5F8B`（2026-12-25 二次换色，原暖米纸+砖红）；**无玻璃 / 无光斑 / 无浮动阴影**，层级只靠 1px 发丝线（`--rule`/`--rule-strong`）与字阶；圆角只有 `--r-xs`(2px) / `--r-sm`(4px)；正文版心 `--measure: 50em`（表格/图片/代码块不受限）；**签名细节 = 版心刻度尺**（`.hero-rule, .post-header::after` 共用的 repeating-linear-gradient 刻度线，只出现这两处）；文章列表日期进页边 92px 列（`.post-link` 两列栅格，窄屏堆叠）；标签不再是胶囊（等宽小字 + 下划线）；侧栏是带右发丝线的索引列不是卡片；宽度布局不变（左树 236px + 正文 + ≥1240px 右侧 sticky 目录 `clamp(212px, 14.5vw, 250px)`）；衬线 `Newsreader Variable` 只作用于拉丁字母，中文走宋体栈；`prefers-reduced-motion` 关动效；**2026-12-26 起加色 + 动效**：六色色签 `--c-{blue,teal,green,ochre,red,plum}`（文件夹 / 标签 / 年份按名字取色，见 palette.js）、顶栏一道六色渐变发丝线、阅读进度条渐变、换场 / 入场 / 悬停动效（令牌 `--dur-*` / `--ease-out`，只动 opacity·transform）；**2026-12-28 补动效**：正文块滚动入场（`src/reveal.js` 加 `.reveal` / `.is-visible`）、顶栏六色线载入画入、文件夹卡错落入场、文章行悬停色签竖线、右侧目录竖进度条、代码块悬停「复制」交叉淡入、文章收尾方印；reduced-motion 下 `.reveal` 必须显式解除隐藏 |
| `notes/` | 用户自己的笔记（2026-12-24 起，示例文章已移除）：文件夹=分类；笔记用 frontmatter（`title/date/tags/summary/order`），文件名尽量与标题一致方便 `[[双链]]` 按文件名解析 |

## ANTI-PATTERNS
- 把文章内容 import 进 bundle（旧做法 `import.meta.glob`）—— 那就不是实时读取了，必须走 `/api/site`。
- `/api/site` 加缓存或改成启动时只扫一次 —— 违背「文件夹怎么建页面就怎么显示」。
- 在 `notes/` 里用 `#` 开头或 `~` 结尾的临时文件做正文（`~` 临时文件被 .gitignore 忽略）。
- 在 markdown 里写原生 HTML 期待它生效（`html:false` 会转义）。
- 双链写成 `[[文档|别名]]` 时把 `|` 写进锚点；正确顺序是 `[[文档#锚点|别名]]`。
- 图片用绝对路径 `/images/x.png` 引用 notes 旁边的文件（不会走 `/api/asset` 改写）。
- 往 `notes/` 加 `.gitignore` 规则忽略某些 `.md` —— 内容会悄悄丢。
- 在 `App.vue` 里直接 `fetch('/api/site')` 绕过 `content.js`（会丢掉 snapshot 回退与 SSE 重连）。
- 改 `notes/` 结构后忘记空文件夹：`buildTree` 必须带 `dirs` 参数，否则空文件夹在页面上消失。
