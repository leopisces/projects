# blog · 个人知识库 / 博客

**Updated:** 2026-12-24
**版本:** 0.1.0

## OVERVIEW
**把 Markdown 文件夹原样变成网站**的个人知识库：`notes/` 里怎么建文件夹，页面就怎么显示；
文件增删改**实时生效**（服务端扫盘 + SSE 推送，不用重启、不用重新 build）。
定位是长期积累知识的地方 —— 纯前端 + 一个极小的 Node 服务，**无数据库、无账号、无登录**（只有 AI 助手有访问密码 `AI_ACCESS_PASSWORD`，开放公网防别人蹭用），内容就是磁盘上的 `.md`。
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
│   ├── api.mjs                  # /api/site、/api/events(SSE)、/api/asset?path=、/api/ai/*（status/auth/chat）；createSiteApi 中间件（dev/preview/prod 共用）
│   ├── ai.mjs                   # AI 助手后端：resolveAiConfig（读 env / .env）、passwordMatches / createAiToken / verifyAiToken、loadNotesIndex、selectContext、buildMessages、describeNow、buildSearchQuery、readDeltaStream、createAiHandler（handleStatus / handleAuth / handleChat）
│   ├── search.mjs               # 极简联网搜索：parseBingRss / decodeXmlEntities / webSearch（Bing RSS，超时/失败返回 []）
│   ├── env.mjs                  # 极简 .env 解析（parseDotEnv / loadDotEnv）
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
│   │   ├── palette.js           # toneOf / toneOfPath：名字 → 六色色签（blue/indigo/violet/plum/rose/ochre）
│   │   ├── countup.js           # easeOutCubic / countAt：刊头统计的数字滚动（CountUp.vue 用）
│   │   ├── pet.js               # clampToBounds / bottomBandBounds / pickWanderTarget / stepToward：宠物走位纯函数
│   │   ├── pet-zone.js          # 宠物「勿扰」：petDnd 开关 / readPetDnd / storePetDnd / setPetDnd（广播 pet:dnd）/ browserStorage —— 勿扰 = 小恐龙直接不显示
│   │   ├── pet-device.js        # 手机访问识别 isMobileDevice（UA / iPadOS 触点 / 视口 ≤ 720）/ petCountFor（手机 1 只、桌面 3 只）/ readDeviceEnv
│   │   ├── dino.js              # 像素小恐龙点阵（22×24）+ dinoPath：点阵 → SVG path（躯干 + stand/runA/runB 三套腿）
│   │   ├── ai.js                # AI 助手纯函数：buildChatPayload / buildHistory / extractSseEvents / canAsk / effectiveQuestion / 快捷指令
│   │   └── router.js            # hash 路由：#/、#/doc/<slug>[?to=锚点]、#/dir/<path>、#/tag/<tag>
│   ├── content.js               # 加载：/api/site → 退回 ./content.json 快照；subscribeSiteChanges(SSE)
│   ├── ai.js                    # AI 助手前端请求层：fetchAiStatus()、streamChat()（读 SSE 回调 delta / sources / error）
│   ├── reveal.js                # 滚动入场 setupReveal：IntersectionObserver，类名自己加（JS 没跑 / 减弱动效就不藏内容）
│   ├── site.js                  # 站点标题 / 标语 / 作者
│   ├── App.vue                  # 壳：顶栏 + 目录树侧栏 + 路由视图 + 实时状态灯
│   ├── components/              # FolderTree（递归树）/ DirView（文件夹页）/ PostView（文章页+TOC+反向链接）/ PostList / CountUp（数字滚动）/ FxLayer（粒子墨场）/ PetDino（像素小恐龙） / PetDnd（宠物勿扰开关） / ThemePicker（配色选择器） / AiAssistant（AI 助手抽屉）
│   └── styles.css               # 单文件样式：纸墨 × 索引卡（:root 纸墨令牌 + 发丝线 + 版心刻度尺）
├── scripts/new-post.mjs         # npm run new -- "标题" [--tags a,b] [--dir 技术/前端]
├── scripts/serve.ps1            # 生产启动包装（日志转录 + 缺 dist 自动 build；计划任务/手动用）
├── scripts/install-service.ps1  # 注册 NSSM Windows 服务 blog（:5180，LocalSystem，开机自启；需管理员）
├── scripts/install-autostart.ps1# 无管理员备选：登录时计划任务 BLOG（需先停用 blog 服务避让 5180）
├── tests/                       # node:test（含临时目录扫描、API、SSE 实时推送、AI 助手、纸墨主题 / 动效 / 色签守卫）
├── .env.example                 # AI 密钥模板（DEEPSEEK_API_KEY / DEEPSEEK_MODEL=deepseek-flash）；真实 .env 不入库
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
        ├─ GET /api/asset  笔记旁边的图片（只允许图片扩展名 + 防目录穿越）
        └─ GET /api/ai/status + POST /api/ai/auth（密码换令牌）+ POST /api/ai/chat（带 Bearer 令牌）
                读 blog/.env 的 DEEPSEEK_API_KEY（每次请求现读）→ 现扫 notes/ 选上下文（当前笔记 + 按问题检索的相关笔记）
                → 默认联网搜索（Bing RSS，buildSearchQuery 问日期不搜）+ 把当前时间（北京时间）写进 system
                → DeepSeek `deepseek-flash`（thinking disabled, stream）→ SSE：event: sources（含 sources + web）→ delta… → done（出错 event: error）

前端 content.js → loadSite()：先 /api/site（live 模式 + SSE 订阅）；失败再 ./content.json（snapshot 模式）
App.vue → hash 路由切换 Doc / Dir / Home / Tag；SSE change → refreshSite() + 顶栏「已同步」闪一下
```

## HARD RULES
- **`notes/` 是内容唯一来源**：站点不存任何第二份内容数据；改内容 = 改 `notes/` 里的文件（别在代码里写死文章）。
- **`notes/` 必须全部入库**（`.md` 是内容，不是生成物）；`node_modules/`、`dist/` 不入库。
- **原始 HTML 一律按文本显示**（markdown-it `html: false`）：`[[双链]]` 的 href 由 `router.js` 生成，禁止放开原始 HTML。
- **`v-html` 只允许三处**：`markdown.js` 的渲染结果（文章正文、AI 回答 `renderAnswerHtml()`）、`highlightHtml()` 的输出（先 escape 再包 `<mark>`）。
- **实时性不能退化**：`/api/site` 不缓存；SSE 断线由 EventSource 自动重连，重连 `ready` 时补拉一次。
- **`.gitignore` 里的 `notes/` 不要加忽略规则**（只忽略 `~` / `~$` 临时文件）。
- **不改用户原有笔记文件名**：文章 slug = 相对 `notes/` 的路径去掉 `.md`，改名会让旧链接/双链失效。
- **`notes/` 是用户真实笔记**（2026-12-24 起）：不再放演示/示例文章；用户说「记到笔记里 / 写份 markdown 记录在笔记中」时写到 `notes/`（按主题选文件夹，frontmatter 见 README）。
- **字体只用本地打包**：`@fontsource-variable/newsreader`（拉丁/标题衬线，由 `main.js` import），中文走系统字体栈；**禁止 Google Fonts CDN**（国内不可达，页面会卡住）。
- **AI 密钥只进 gitignored 的 `blog/.env`**（模板 `.env.example`，只写占位）：任何入库文件（源码 / 测试 / 文档 / `.env.example`）里一律不写 `sk-` 真密钥；`/api/ai/status` 与错误响应也不得回传密钥。
- **AI 助手访问密码（2026-12-31）**：开放公网防别人蹭用 —— 密码只进 `blog/.env` 的 `AI_ACCESS_PASSWORD`（模板 `.env.example` 只写空占位，**不入库**）；没配密码 = AI 助手 fail-closed 锁定不可用（status `nopass`，chat/auth 一律 503）。`POST /api/ai/auth` 用密码换无状态 HMAC 令牌（7 天有效，key 就是密码，改密码旧令牌自动失效），`POST /api/ai/chat` 只认 `Authorization: Bearer <token>`（没令牌 / 过期 → 401）；同一 IP 10 分钟内输错 8 次 → 429 + `Retry-After`。前端令牌存 `localStorage['blog-ai-token']`，未解锁只渲染 `.ai-lock` 锁屏（不渲染对话与输入区），可随时点「锁定」清令牌。`/api/ai/status` 可以回 `{ available, passwordRequired, unlocked, model }`，**不得回传密码或令牌**。
- **AI 回答的 Markdown 渲染与缓存**：`AiAssistant.vue` 只允许一处 `v-html="renderAnswerHtml(msg.content)"`（走 `markdown.js`，`html:false`，原始 HTML 一律转义；「javascript:」链接被 markdown-it 拦，外链自动 `_blank + noopener`），不许 `innerHTML`；会话缓存在 `localStorage['blog-ai-chat']`（`loadStoredMessages` / `saveStoredMessages` / `clearStoredMessages`，最多 40 条、去掉出错/空消息、坏数据不报错），刷新 / 关抽屉不丢，点「清空对话」才清。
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
npm run dev      # :5179  开发预览（Vite dev + /api/site 实时扫盘 + SSE + /api/ai/*）
npm test         # node --test tests/*.test.mjs（含 tests/ai.test.mjs：假上游，不花真 token）
npm run build    # → dist/（含 content.json 快照）
npm start        # :5180  生产：dist/ 静态托管 + 实时 API（PORT 可改）
npm run preview  # 预览 dist/（也挂了 API 中间件）
npm run new -- "我的新文章" --tags 随笔,技术 --dir 技术/前端

# 部署（详见 notes/Server/部署/blog 本地部署与 frp 内网穿透.md）
# 管理员 PowerShell：NSSM 服务 blog（:5180，开机自启）+ frp 子域名 blog -> http://blog.yaowoo.top
powershell -ExecutionPolicy Bypass -File scripts\install-service.ps1
```

## KEY POINTS
| 位置 | 要点 |
|------|------|
| `server/content.mjs` | `readSiteContent` 两遍解析：先 stub 建双链索引，再完整渲染；`rewriteAssetUrls` 把相对图片改写为 `/api/asset?path=`；`DIRS` 里的空文件夹也进树 |
| `server/api.mjs` | `createSiteApi({ rootDir, rootName, debounceMs, ...aiOptions })` 返回 `{ middleware, close, clientCount, ai }`；SSE 客户端集合 + 懒启动 `fs.watch(recursive)`，全部断开就释放 watcher / 心跳；路由：`/api/site`、`/api/events`、`/api/asset`、`/api/ai/status`、`/api/ai/auth`（非 POST → 405）、`/api/ai/chat`（非 POST → 405） |
| `server/ai.mjs` | `resolveAiConfig`（进程 env → `blog/.env`：`DEEPSEEK_API_KEY` / `DEEPSEEK_MODEL`（默认 `deepseek-flash`）/ `DEEPSEEK_API_BASE`（默认 `https://api.deepseek.com`）/ `AI_ACCESS_PASSWORD`）、`loadNotesIndex`（现扫 notes/ 取纯文本，草稿不进）、`selectContext`（当前笔记全文节选 ≤6000 字 + 按中文二元组 / 英文词打分取前 3 篇相关笔记片段 ≤1400 字）、`describeNow`（服务器时间 → `2026-12-29 星期二 15:13（北京时间）`，写进 system）、`buildSearchQuery`（问日期不搜网；只让总结片段就搜片段；否则搜问题，≤100 字）、`normalizeWebResults` / `formatWebResults`、`buildMessages`（system（含当前时间）+ 最近 8 条历史 + 带上下文的 user 消息）、`readDeltaStream`（跨 chunk 拼 SSE）、`createAiHandler`（`handleStatus` / `handleAuth` / `handleChat`；请求体 ≤256KB；默认联网搜索，`webSearch !== false`；搜索抛错 / 超时不影响回答；请求 DeepSeek 时 `stream: true, thinking: { type: 'disabled' }`，客户端断开 / `close()` 就 abort 上游；无密钥 / 没设访问密码 → 503；没令牌 / 令牌无效 → 401；输错密码过多 → 429；上游非 2xx → 502/429 中文提示） |
| `server/search.mjs` | `webSearch(query, { fetchImpl, limit, timeoutMs })`：抓 Bing RSS（`https://www.bing.com/search?format=rss&q=...`，带浏览器 UA、8s 超时），`parseBingRss` 解 `<item>` → `{ title, url, snippet, site }`（过滤非 http(s) / 重复）；任何失败返回 `[]`；测试可直接注 `fetchImpl` |
| `server/env.mjs` | `parseDotEnv` / `readDotEnvFile` / `loadDotEnv`：不引依赖的 .env 解析（`export` 前缀 / 引号 / 行内注释），`loadDotEnv` 不覆盖已有环境变量 |
| `src/components/AiAssistant.vue` | 右下角 `.ai-fab`（**纯图标方形按钮 38×38、无文字**，`aria-label="AI 助手"` + `title` 提示；bottom 82px，mobile 60px 且 34×34）+ 右侧 `.ai-panel` 抽屉（`transform: translateX(102%) → none`，`inert` 收起）：面板关着时 `selectionchange` 记下正文最近选中，打开时自动填进「引用片段」；「读取选中」/ 粘贴 / 当前笔记 / 检索全部笔记 / 联网搜索 五个上下文开关；快捷指令「总结 / 解释 / 出题」只填提问框不直接发；`Ctrl+Enter` 发送、流式期间可「停止」；助手回答用 `.ai-msg-md.ai-md.markdown-body` 渲染 markdown（渲染中尾部光标 `.ai-caret`），用户消息纯文本 pre-wrap；挂载时 `restoreChat()` 读回 `blog-ai-chat`、变化 / 结束时 `persistChat()` 写入、清空时 `clearStoredMessages()`；来源里笔记链接跳 `#/doc/`、网页来源带 `网络` 标记 + `target=_blank`；`.ai-web` 一行显示「联网检索：<query> · N 条结果 / 暂无结果」（`msg.web` 来自 SSE `sources` 事件）；状态 `ready/locked/nopass/missing/offline`（`fetchAiStatus(token)`）决定能否发送；`locked` 时只渲染 `.ai-lock` 锁屏（`type="password"` 输入框 + 解锁按钮，提交走 `unlockAi(password)`，成功存 `localStorage['blog-ai-token']`），`ready` 且有密码保护时底部显示「锁定」（`lock()` 清令牌 + 回到锁屏）；`send()` 带 `token: readToken()`，收到 401 清令牌并回到锁屏 |
| `src/ai.js` / `src/lib/ai.js` | `fetchAiStatus(token)`（GET `/api/ai/status` → ready/locked/nopass/missing/offline，带 Bearer 令牌）、`unlockAi(password)`（POST `/api/ai/auth` → `{ ok, token }` / 中文错误）、`streamChat(payload, { onSources, onDelta, onError, signal, token })`（带 Bearer 令牌；`response.body.getReader()` 读 SSE；`onSources({ sources, web })`；返回 `unauthorized` 标记 401）；纯函数：`buildChatPayload`（带 `searchNotes` / `webSearch`）、`buildHistory`（最近 6 条 × 1500 字，滤掉 error/空消息）、`extractSseEvents`（按 `\n\n` 切事件、半截留到下次）、`canAsk`、`effectiveQuestion`（没写问题 → 总结片段 / 总结当前笔记）、`describeAiError`、`aiStateFromStatus`、`renderAnswerHtml`（AI 回答 markdown → 安全 HTML，带浅缓存）、`pruneStoredMessages` / `loadStoredMessages` / `saveStoredMessages` / `clearStoredMessages`（`blog-ai-chat` 会话缓存）、`loadStoredToken` / `saveStoredToken` / `clearStoredToken`（`blog-ai-token` 访问令牌） |
| `.env` / `.env.example` | 真实密钥 / 访问密码写 `blog/.env`（**不入库**，`.gitignore` 里 `.env` + `.env.*` 但 `!.env.example`）；`.env.example` 只放空占位（`DEEPSEEK_API_KEY=` / `AI_ACCESS_PASSWORD=`）；改 `.env` 不用重启（每次请求现读） |
| `src/lib/tree.js` | `buildTree(posts, { rootName, dirs })`：文件夹在前文件在后，同级 `order` 优先→自然序；文件节点带 `{slug,path,title,date,tags,summary,readingMinutes,order}` |
| `src/lib/wiki.js` | 解析顺序：完整路径 → 路径后缀 → 文件名（不含 .md）→ 标题；**只对标题/文件名 NFKC+lowercase**，`collectBacklinks` 自引用不计 |
| `src/lib/markdown.js` | `wikilink` 行内规则插在 `link` 之前（代码块/行内代码/转义里的 `[[..]]` 不受影响）；未解析 → `<span class="wikilink-missing">`；锚点用 `slugify(anchor)` 与标题 id 对齐 |
| `src/lib/markdown.js` fence | 代码块外面包 `<div class="code-block">` + 右上角语言标签；highlight.js 只注册按需语言（bash/csharp/css/go/js/json/md/plaintext/python/sql/ts/xml/yaml） |
| `src/content.js` | `mode`：`loading / live / snapshot / error`；`refreshSite()` 只在 live 模式拉 `/api/site`，失败保留旧内容 |
| `src/App.vue` | `expandPath` 保证当前文档/目录所在分支自动展开；**目录树默认折叠**（`FolderTree` 的 `open = ref(false)`，只有 expandPath 上的分支会被打开）；路由视图包在 `<Transition name="page" mode="out-in">` 里，`:key="viewKey"` 变了才换场（搜索输入不换场）；搜索框在 doc/dir 页输入会跳回 `#/`；`document.title` 跟随路由 |
| `vite.config.js` | `blogContentPlugin`：`configureServer` / `configurePreviewServer` 挂 `createSiteApi`；`generateBundle` emit `content.json`（静态托管的离线快照） |
| `src/components/PostView.vue` | TOC 锚点用 `@click.prevent` + `scrollIntoView`（不能改 location.hash，否则会触发路由）；`scrollTo` 在 `nextTick` 后滚动；**宽屏（≥1240px）目录固定在右侧 sticky 栏**（`.toc-rail`），滚动用 rAF 节流的 scroll-spy 高亮当前章节（`activeId`，滚到底兜底最后一条），窄屏回退到折叠式 `<details class="toc-inline">` |
| 视觉主题 | 纸墨 × 索引卡（2026-12-25 改造，替换液态玻璃；同日二次换色为冷白纸 + 墨蓝）：冷白纸底 `#F5F6F4` + 纸面卡 `#FFFFFF` + 墨 `#16181D` + 单一墨蓝 `#1F5F8B`（2026-12-25 二次换色，原暖米纸+砖红）；**无玻璃 / 无光斑 / 无浮动阴影**，层级只靠 1px 发丝线（`--rule`/`--rule-strong`）与字阶；圆角只有 `--r-xs`(2px) / `--r-sm`(4px)；正文版心 `--measure: 50em`（表格/图片/代码块不受限）；**签名细节 = 版心刻度尺**（`.hero-rule, .post-header::after` 共用的 repeating-linear-gradient 刻度线，只出现这两处）；文章列表日期进页边 92px 列（`.post-link` 两列栅格，窄屏堆叠）；标签不再是胶囊（等宽小字 + 下划线）；侧栏是带右发丝线的索引列不是卡片；宽度布局不变（左树 236px + 正文 + ≥1240px 右侧 sticky 目录 `clamp(212px, 14.5vw, 250px)`）；衬线 `Newsreader Variable` 只作用于拉丁字母，中文走宋体栈；`prefers-reduced-motion` 关动效；**默认配色 = 克莱因蓝（2026-12-28 按用户选定）**：`:root` 直接写死为 白底 `#f7f8fb` / 纸面 `#ffffff` / 墨 `#0a0f1f` / 强调 `#002fa7`，六色色签 `--c-{blue,indigo,violet,plum,rose,ochre}` = `#002fa7 / #3a3fb0 / #5b3fbf / #7a3f9a / #b03a6a / #7d6210`（文件夹 / 标签 / 年份 / 动效共用，按名字取色见 palette.js）；**主题选择器**：`src/theme.js`（`THEMES` 10 套：默认=克莱因蓝 + A 墨夜 / B 暖纸 / C 莫兰迪 / D 黑白橘 / E 赛博霓虹 / F 清爽蓝白 / G 樱花粉 / H 美拉德棕 / J 极光紫；`normalizeTheme` / `applyTheme` / `readStoredTheme` / `storeTheme` / `initialTheme`，存 `localStorage['blog-theme']`，`?theme=A~J` 优先）+ `components/ThemePicker.vue`（顶栏 sync 右边一枚调色盘按钮 → 下拉 10 项带三格色板；点一下换 + 存；Esc / 点外面收起）；styles.css 里 `:root[data-theme='A'..'J']` 只覆盖令牌（A/E 深色各带一套亮色 hljs）；`main.js` 挂载前 `applyTheme(initialTheme(...))`、`index.html` 内联脚本先按 localStorage 套 `data-theme` 防闪色；`tests/theme-picker.test.mjs` 守着十套令牌齐全 + 对比度 ≥ 4.5 + 选择器接线。顶栏 / 页脚六色发丝线（两遍循环渐变 + `header-flow` 往左流，`background-size: 200% 100%`）、阅读进度条与目录竖进度六色流动（`progress-flow`）、引文六色竖条（`blockquote::before`）、h2 墨线淡彩尾巴、收尾方印、叠印硬边墨影 + hover 辉光、代码块「复制」交叉淡入、正文滚动入场（`src/reveal.js`，reduced-motion 必须显式解除隐藏）、刊名逐字彩字揭幕（`TONE_ORDER` 六色循环，垫底态不写 transform）、六色手绘墨线（`ink-draw`，全站唯一碰 `stroke-dashoffset` 的 keyframes）、`notes` 巨型水印视差（`onWindowScroll` 直接写 DOM 不走响应式）、首屏墨幕 `.curtain`（reduced-motion `display:none`）、刊头标签双向跑马灯 `.ticker-track`（两遍 `translateX(-50%)` 无缝、悬停暂停）、三团彩墨 `hero-blob-a/b/c`（`blob-drift`）、指针墨晕 `.hero-ink-wash` 按横向位置在六色里换色（`washTone`）、统计数字滚动 `CountUp.vue`、打字机标语 `.hero-typing`、粒子墨场 `FxLayer.vue` + `lib/particles.js`（canvas 墨点 + 连线 + 点击炸粒子 + 冲击波、指针推墨点）；**宠物（Google 风像素小恐龙，桌面 3 只 / 手机访问限 1 只）**：App 用名册 `PET_DINOS`（3 条：`key` + props `start` 0.62/0.24/0.86、`tone` 淡墨灰/blue/ochre、`delay` 1.2/2.4、`pace` 0.9/1.15、`rest` 0/34/68）配一份 `<PetDino v-for="pet in visiblePets">` 铺开；`visiblePets = computed(() => PET_DINOS.slice(0, petCountFor(mobileDevice.value)))` —— **手机访问只放 1 只**（淡墨灰那只）：`lib/pet-device.js` 的 `isMobileDevice(env)`（UA 特征词 / iPadOS `maxTouchPoints > 1` / 视口宽 ≤ 720 与 styles.css 窄屏断点同线）+ `petCountFor(mobile)`（1 / 3），`readDeviceEnv()` 从 window 取值，App 的 `onDeviceChange` 挂在 `resize` 上重判（`tests/pet-mobile.test.mjs` 守着）；+ `lib/pet-group.js` 共享成员表（`pack` / `packState` / `joinPack` / `leavePack` / `nearestMate` / `isHuddled` / `centroid`）：碰面（42px `GREET_DIST`）停下来面向对方蹦一下打招呼（`GREET_LINES`，各自 6~11s 冷却）；三只凑一块儿（两两 ≤ 84px `CONSPIRE_RADIUS`）→ 密谋 2.6s（`CONSPIRE_MS`，站住看向彼此嘟囔 `CONSPIRE_LINES`，散会各跑各的，全组 26s `CONSPIRE_COOLDOWN` 冷却）；平时挑落点 35% 概率往同伴那边凑；`window.dispatchEvent(new CustomEvent('pet:rally'))` 集合令（同一集合点按 id 错开 26px，9s 内聚齐打招呼/密谋）。`components/PetDino.vue` + `lib/dino.js`（22×24 点阵逐格扒自 Chrome 离线那只 T-Rex → `dinoPath()` 转 SVG path：躯干 + `stand` / `runA` / `runB` 三套腿）+ `lib/pet.js` 走位纯函数（`clampToBounds` / `viewportBounds` / `pickWanderTarget` / `stepToward`）—— **可在整个可视窗口活动**（`viewportBounds`：顶边让开吸顶栏 84px，左右下留 12~14px 余量）；**平时慢慢溜达**（`state.speed = 10 + Math.random() * 10`，步频 `state.gait += dt * (speed/12)`），被鼠标盯上 / 点到才**加速窜**（speed 120）；跑动时 `frame-a` / `frame-b` 两帧交替腿（JS 切 class，步频跟速度走 `state.gait += dt * (speed/12)`）、转身镜像 `scaleX`、脚下一层淡影；`lib/dino.js` 另外从躯干拆出 `arm`（小短手：一直上下挥 `dino-arm`，走路 0.6s / 跑 0.3s）与 `jaw`（下颚：每 2.4s 啃一下 `dino-jaw`，translate 1px 就是张嘴），动画只动 `translate`（像素不糊）；点它 → 跳一下 + 立刻跑开（`state.hop`）；尺寸 **22×24**（1px/格点阵，正好 1:1；洞口 26×9、泥渣 3px）、颜色用 `--ink-faint` 淡墨灰（不要纯黑），悬停深一点；互动：点它 → 跳一下 + 气泡叫一声（`LINES` = 嗷呜~ / 咔哒咔哒~ / 嗷!，`.pet-bubble`；不喊「别点我」这种话），鼠标朝它移动（170px 内、速度矢量指向它 `approaching`）或贴太近（70px 内 `NEAR_RADIUS`）→ 受惊往反方向只窜**一小段**（`dashTarget(dir)`：80~150px、撞边掉头，speed 120、`fleeCooldown` 2.2s，不是一直跑；跑时 60% 概率「嗷!」一声）；钻洞（`startBurrow` / `showHole` / `hideHole`：原地沉下 `sink` → `.hidden` 在洞里待 0.28s → 从远处另一个洞冒出来，`pet-hole` 洞口椭圆）**别太频繁**：开局冷却 25~55s，之后每次歇够只有 12% 概率钻、钻完再冷却 45~90s；控制台 `window.dispatchEvent(new CustomEvent('pet:burrow'))` 可手动触发；受惊 / 被点只窜一小段（`dashTarget` 80~150px）；fixed 层 `z-index 18`（正文之上、顶栏之下）；减弱动效不启动 JS、CSS 把它放到右下角（`right:78px; bottom:18px`，让开回到顶部按钮）。**勿扰（2026-12-31 改成直接隐藏，不再限制到右下角）**：右下角 AI 按钮上面多一枚方形纯图标按钮（`PetDnd.vue`，bell-slash 内联 SVG 18px、`aria-pressed`、`bottom:134px` 窄屏 104、减弱动效不显）→ 点一下 `setPetDnd(true, window)` 改 `petDnd.on` + 广播 `pet:dnd` + 写 `localStorage['blog-pet-dnd']`；`App.vue` 的 `dndOn = ref(readPetDnd(browserStorage()))` 听 `pet:dnd`（挂载前先按 localStorage 读回，刷新不闪），`visiblePets = computed(() => PET_DINOS.slice(0, petCountFor(mobileDevice.value, dndOn.value)))` —— 开着勿扰时 `petCountFor` 返回 **0 只**，`<PetDino>` 直接不渲染（卸载停 rAF / 离群），页面上一只都不显示，按钮自己一直在；再点一下放回来（重新挂载，从起点开始溜达）；`PetDino` 不再认勿扰（`bounds()` 只有 `viewportBounds`）；`tests/pet-dnd.test.mjs` 守着。**2026-12-28 按用户反馈删掉 / 不做**：跟随鼠标的圈、换场特效（扇扫 / 墨滴涟漪）、文章首字下沉、卡片与文章行的 3D 倾斜、图标 / 印章的旋转缩放、**标题悬停的「错位彩影」text-shadow**（用户说像虚影难看）—— **旋转 / 透视会让文字发虚（用户说「模糊难看」），动效只做平面位移 / 颜色 / 阴影** |
| `notes/` | 用户自己的笔记（2026-12-24 起，示例文章已移除）：文件夹=分类；笔记用 frontmatter（`title/date/tags/summary/order`），文件名尽量与标题一致方便 `[[双链]]` 按文件名解析 |
| 部署 | 生产服务 `blog`（NSSM，`node server/index.mjs`，默认 `:5180`，LocalSystem 开机自启）；frpc.toml 子域名 `blog` → `http://blog.yaowoo.top`；服务日志 `data/logs/service.log`；完整步骤见 `notes/Server/部署/blog 本地部署与 frp 内网穿透.md` |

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
