---
title: Go 教程推荐
date: 2026-12-30
tags: [Go, 教程推荐]
summary: Go 教材怎么选：《Go 语言圣经》中文版最值得通读，已整本搬进本目录（13 章 + 附录，116 篇）；想边跑边学先看官方 Go 语言之旅，查语法例子配 Go by Example 中文版。
order: 0
---

> 整理日期：2026-12-30 ｜ 写给想系统学 Go 的人；下面「首选」那本书已经整本搬进本目录。

## 一句话结论

**首选《Go 语言圣经》（The Go Programming Language 中文版）** —— Go 领域公认的经典教材：两位作者是 Go 核心团队成员（Alan A. A. Donovan 与 K&R 的 Brian W. Kernighan），Go 核心团队参与校对；中文版由 Go 语言中国社区（柴树杉等）协作翻译，术语统一、示例扎实。从基础语法一路讲到 Goroutines/Channels、测试、反射、cgo/汇编，**一本书把 Go 讲全**。
刚上手想先在浏览器里跑代码，用 **官方 Go 语言之旅** 热手；平时查某个语法点的最小例子，翻 **Go by Example 中文版**。

## 对比一下

| 教程 | 形式 | 适合谁 | 评价 | 链接 |
|---|---|---|---|---|
| **《Go 语言圣经》中文版** | 开源电子书（CC BY-NC-SA 4.0） | 有编程基础、想系统学透 | 经典中的经典：13 章 103 节，示例贴近实战，并发 / 接口 / 测试 / 反射 / 底层编程都讲得很细 | <https://github.com/gopl-zh/gopl-zh.github.com> ｜ 在线阅读 <https://gopl-zh.github.io/> |
| 《Go 入门指南》（The Way to Go 中文版） | 开源电子书 | 零基础、嫌圣经太难 | 3.5 万 Star，篇幅长、更像手把手教程；出版年代较早，部分示例较老 | <https://github.com/Unknwon/the-way-to-go_ZH_CN> |
| Go by Example 中文版 | 示例教程 | 想快速查某个语法 / 标准库用法 | 每个知识点配一个带注释的可运行例子，适合当工具书，不成体系 | <https://gobyexample-cn.github.io/> |
| Go 官方教程 / Go 语言之旅 | 官方文档 + 在线练习 | 刚上手、想边跑边学 | 官方维护、最权威；语言之旅几十步，在浏览器里直接改代码看效果 | <https://go.dev/doc/tutorial/> ｜ 中文 <https://tour.go-zh.org/> |
| 《Go 语言高级编程》 | 开源进阶书 | 学完圣经想深入底层 / Web | 讲 cgo、Go 汇编、RPC、测试、分布式等进阶主题 | <https://github.com/chai2010/advanced-go-programming-book> |

**建议顺序**：《Go 语言之旅》（先把语法跑一遍）→ 本目录《Go 语言圣经》第 1~8 章（基础 + 并发）→ 第 9~13 章按需读（并发进阶 / 包与工具 / 测试 / 反射 / 底层）→ 遇到问题查 Go by Example 或官方文档。

## 这次搬了什么

把 [gopl-zh/gopl-zh.github.com](https://github.com/gopl-zh/gopl-zh.github.com) 的正文搬进 `notes/Server/Go/`，章节顺序照仓库 `SUMMARY.md`：

| 目录 | 内容 | 篇数 |
|---|---|---|
| `Go/` | 译者序、前言 | 2 |
| `Go/第1章 入门` ~ `Go/第13章 底层编程` | 13 章（每章 1 篇章首导语 + 各小节，共 103 节） | 116 |
| `Go/附录/` | 附录 A 原文勘误、B 作者/译者、C 译文授权、D 其它语言、附录导语 | 5 |

共 **13 章 + 附录 + 译者序/前言 = 123 篇** + 本页导览，配图 37 张（和笔记 md 放在同一级目录，随笔记实时读取）。

**没搬的**：仓库首页 `index.md`、`README.md`、`CONTRIBUTORS.md`、索引页 `appendix-z-index*.md`、示例源码 `.go` 与站点样式。

### 搬运时按笔记语法做的转换

- 去掉每篇首行的章节标题（页面标题由 frontmatter 渲染）；小节内部标题层级对齐到 `##` 起，不出现正文 H1。
- 站内章节互链 → 笔记双链（如 `[[2.6. 包和文件]]`、`[[10.7. 工具|10.7 节]]`）。
- 原文图片引用（`../images/...`）复制到笔记同目录，md 里改成同目录文件名。
- 原文里的 `<u><i>gopl.io/ch1/helloworld</i></u>` → 行内代码 `` `gopl.io/ch1/helloworld` ``；`<sup>n-1</sup>` → `^(n-1)`（笔记不渲染原始 HTML，留着会显示成标签文本）。
- 代码块语言名统一小写（`Go` → `go`）。
- `date` 取**原文最后一次更新日期**（源仓库该文件的最后一次 git 提交），不是搬运日期。

### 来源与许可

- 原文：<https://github.com/gopl-zh/gopl-zh.github.com>（《The Go Programming Language》中文版，柴树杉 / Xargin / CrazySssst / foreversmart 译）
- 许可：译文 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)（仅供学习交流，严禁商业使用）；仓库代码文件为 BSD-3-Clause
- 搬运日期：2026-12-30；每篇开头一行来源标注指明对应源文件
