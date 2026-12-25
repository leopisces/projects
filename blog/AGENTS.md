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
│   │   └── router.js            # hash 路由：#/、#/doc/<slug>[?to=锚点]、#/dir/<path>、#/tag/<tag>
│   ├── content.js               # 加载：/api/site → 退回 ./content.json 快照；subscribeSiteChanges(SSE)
│   ├── site.js                  # 站点标题 / 标语 / 作者
│   ├── App.vue                  # 壳：顶栏 + 目录树侧栏 + 路由视图 + 实时状态灯
│   ├── components/              # FolderTree（递归树）/ DirView（文件夹页）/ PostView（文章页+TOC+反向链接）/ PostList
│   ├── glass.js                 # 液态玻璃：指针镜面光斑（specularSpot / attachGlassSpecular）
│   └── styles.css               # 单文件样式：纸墨 × 苹果液态玻璃（:root 令牌 + .ambient-mesh + .glass-specular）
├── scripts/new-post.mjs         # npm run new -- "标题" [--tags a,b] [--dir 技术/前端]
├── tests/                       # node:test，9 个文件 75 条（含临时目录扫描、API、SSE 实时推送、液态玻璃令牌守卫）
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
- **视觉只改令牌**：材质/颜色/圆角一律走 `:root` 的 `--glass-*` / `--mesh-*` 令牌，禁止在组件里写死新的玻璃色；`tests/glass.test.mjs` 会守卫（令牌齐全、骨架面板都有 `backdrop-filter`、sticky 不被 `.glass-specular` 顶掉、降级与 reduced-motion 都在）。

## COMMANDS
```powershell
cd blog
npm install
npm run dev      # :5179  开发预览（Vite dev + /api/site 实时扫盘 + SSE）
npm test         # node --test tests/*.test.mjs（75 条）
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
| `src/App.vue` | `expandPath` 保证当前文档/目录所在分支自动展开；搜索框在 doc/dir 页输入会跳回 `#/`；`document.title` 跟随路由 |
| `vite.config.js` | `blogContentPlugin`：`configureServer` / `configurePreviewServer` 挂 `createSiteApi`；`generateBundle` emit `content.json`（静态托管的离线快照） |
| `src/components/PostView.vue` | TOC 锚点用 `@click.prevent` + `scrollIntoView`（不能改 location.hash，否则会触发路由）；`scrollTo` 在 `nextTick` 后滚动；**宽屏（≥1240px）目录固定在右侧 sticky 栏**（`.toc-rail`），滚动用 rAF 节流的 scroll-spy 高亮当前章节（`activeId`，滚到底兜底最后一条），窄屏回退到折叠式 `<details class="toc-inline">` |
| 视觉主题 | 纸墨 × 苹果液态玻璃（2026-12-25）：墨字 + 黛青 + 反泛白纸底 `#E6E3D9`；四色光学弥散光场 `.ambient-mesh`（fixed / z-index -1 / blur 44px / 52s 极慢漂移）铺在 `html` 底色上，`body` 必须透明；骨架面板（顶栏 / 侧栏 / 正文卡 / 列表 / 右侧目录 / hero / 文件夹卡 / 标签）都是玻璃材质：`--glass-fill(-strong/-lite)` + `--glass-sheen`(132°) + `backdrop-filter: var(--glass-blur)` + `--glass-stroke` 白边 + 内外双层高光阴影；20% 宝石色场只给品牌标（`--gem-emerald`）与 hero 内的翡翠/琥珀柔光；宽玻璃卡挂 `.glass-specular`（`src/glass.js` 跟指针写 `--gx/--gy`，`::after` 径向光斑，`.glass-specular` 本身不写 `position` 以免顶掉 `.toc-rail` 的 sticky）。衬线 `Newsreader Variable` 只作用于拉丁字母；表格为无竖线的编辑式横线表；**内容区铺满视口宽度**（左树 250px + 正文 + 右侧 sticky 目录卡片 `clamp(238px, 16.5vw, 286px)`）；不支持 `backdrop-filter` 时 `@supports not` 回退不透明纸白，`prefers-reduced-motion` 关动效与光斑 |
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
