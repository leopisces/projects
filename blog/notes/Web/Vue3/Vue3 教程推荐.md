---
title: Vue3 教程推荐
date: 2026-12-25
tags: [Vue3, 教程推荐]
summary: "网上 Vue 3 教程怎么选：官方中文文档最值得通读（已整本搬进本目录），视频跟尚硅谷禹神，想边动手边学先看官方互动教程。"
order: 0
---

> 整理日期：2026-12-25 ｜ 写给想系统学 Vue 3 的人；下面「首选」那本官方文档已经整本搬进本目录。

## 一句话结论

**首选 Vue 3 官方中文文档（cn.vuejs.org）** —— 讲得最准、覆盖最全、示例都能在线改着跑，而且一直跟着版本更新（当前 3.5+）。
社区里的共识基本是「有前端基础直接看官方文档最快，视频课用来打底」。所以这次把官方文档的《深入指南》《API 参考》《术语表》整本搬进了本目录（见下面「这次搬了什么」）。
需要视频带一遍的，看 **尚硅谷 禹神《Vue3 入门到实战》**；想边写边学，先用官方 **互动教程** 热手。

## 对比一下

| 教程 | 形式 | 适合谁 | 评价 | 链接 |
|---|---|---|---|---|
| **Vue 3 官方中文文档** | 文档（免费） | 有 HTML/JS 基础、想系统学 | 权威、体系完整；示例都给出选项式 / 组合式两种写法，配演练场能改代码；3.5+ 新特性跟得最紧 | <https://cn.vuejs.org/guide/introduction.html> |
| 官方互动教程 | 在线练习 | 刚上手、想先跑起来 | 15 步，在浏览器里补全代码看效果，学完再读指南；缺点是要联网 | <https://cn.vuejs.org/tutorial/> |
| 尚硅谷 禹神《Vue3 入门到实战》 | B 站视频（71 集，2023-12） | 零基础 / 喜欢看视频 | 口碑最好的中文视频课之一：全程 `<script setup>` + TypeScript + 组合式 API，不掺 Vue 2 老写法；配套笔记资料齐 | <https://www.bilibili.com/video/BV1Za4y1r7KE/> |
| 小满 zs《Vue3 + vite + Ts + pinia + 实战 + 源码 + electron》 | B 站视频（114 集，2022-02） | 有 Vue 2 / TS 基础、想进阶看源码 | 节奏快、篇篇短，从响应式原理讲到 Pinia、Electron；偏进阶，录制较早 | <https://www.bilibili.com/video/BV1dS4y1y7vd/> |
| 《Vue 3 入门指南与实战案例》（learning-vue3） | 开源在线书（MIT） | 想按「做项目」顺序学工程化 | 实战书：工程化、TS、组件、路由、Pinia、插件一条线；不是文档复述，可当第二本参考书 | <https://vue3.chengpeiquan.com/> |
| 菜鸟教程 Vue3 | 网页教程 | 只想快速查某个 API 的用法 | 入门例子简单，但章节浅、更新慢（混着 Vue 2 时代的写法），不建议当主线 | <https://www.runoob.com/vue3/vue3-tutorial.html> |
| 阮一峰 网道 | 文档 | — | 网道目前**没有** Vue 教程；它的 HTML / JavaScript / ES6 / TypeScript / Web API 已经搬在笔记 `Web/` 下，正好是学 Vue 的前置 | <https://wangdoc.com/> |

**建议顺序**：官方互动教程（热手）→ 本目录《指南》从头读（重点「基础」「深入组件」）→ 卡壳时查《API 参考》→ 想跟视频就配禹神那套。

## 这次搬了什么

把官方中文文档仓库 [vuejs-translations/docs-zh-cn](https://github.com/vuejs-translations/docs-zh-cn) 的正文搬进 `notes/Web/Vue3/`，章节顺序照官方侧边栏（`.vitepress/config.ts` 的 sidebar）：

| 目录 | 内容 | 篇数 |
|---|---|---|
| `Vue3/指南/` | 官方《深入指南》，分 9 组：开始 / 基础 / 深入组件 / 逻辑复用 / 内置组件 / 应用规模化 / 最佳实践 / TypeScript / 进阶主题 | 51 |
| `Vue3/API/` | 官方《API 参考》，分 6 组：全局 API / 组合式 API / 选项式 API / 内置内容 / 单文件组件 / 进阶 API | 28 |
| `Vue3/术语表.md` | 官方术语表 | 1 |

共 **80 篇** + 本页导览，配图 19 张（和笔记 md 放在同一级目录，随笔记实时读取）。

**没搬的**：互动教程（`/tutorial/` 依赖在线编辑器）、示例集、错误码参照表、`about` / `ecosystem` 这类站务页，以及不在 sidebar 里的草稿章节（`extras/reactivity-transform`）。

### 搬运时按笔记语法做的转换

原文档是 VitePress 站点源码，直接放进笔记渲染不出来，所以只动了「站点专用」的部分，**正文不删减**：

- `::: tip / info / warning / danger` 容器 → 引用块 + 加粗标签（**提示** / **说明** / **警告** / **危险**）；`::: code-group` 里并列的 npm / pnpm / yarn / bun 代码块 → 每个代码块上面加一行 **npm** 之类的标签
- 官方的「选项式 API / 组合式 API」切换块 → 两种写法**都保留**，用 `**选项式 API**` / `**组合式 API**` 小标题隔开；行内的切换写法变成 `onMounted（组合式）/ mounted（选项式）`
- 站点专用脚本 / 样式 / 可交互示例（`<script setup>`、`<div class="demo">`、「结果展示」）和 VueSchool / Scrimba 的课程推广链接、「在演练场中尝试一下」的大链接 → 去掉（想点可交互示例回原站）
- 站内互链 → 笔记双链 `[[计算属性]]`、`[[响应式基础#ref()]]`（只有指向本批之外的页面才用 cn.vuejs.org 外链）
- `<sup class="vt-badge ts" />` 这类角标 → `（TS）`、`（3.5+）`、`（开发环境）` 文字
- 代码块语言 `vue-html` / `vue` → `html`，`sh-vue` → `sh`（笔记的高亮器只认 html / js / ts / css 这些）；代码块带 `[文件名]` 的，文件名放到代码块上一行
- 原文里的外链图片（组合式 API 那篇的两张）下载到笔记旁边（和 md 同目录）；正文里字面的 `[[` 做了转义，避免撞上双链语法

### 来源与许可

- 原文：<https://cn.vuejs.org/guide/introduction.html>（英文原版 <https://vuejs.org/>，译文仓库 <https://github.com/vuejs-translations/docs-zh-cn>）
- 许可：[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)（仓库 LICENSE，图片版权归各自作者）
- 搬运日期：2026-12-25；每篇笔记 frontmatter 的 `date` 是**原文该文件最后一次更新日期**（源仓库 git 提交），不是搬运日期
