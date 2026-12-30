---
title: Python 教程推荐
date: 2026-12-30
tags: [Python, 教程推荐]
summary: Python 教材怎么选：《小白学 Python》（walter201230/Python）最值得通读，已整本搬进本目录（5 部分 58 章）；官方教程中文版适合当权威对照，廖雪峰适合查实战例子。
order: 0
---

> 整理日期：2026-12-30 ｜ 写给想系统学 Python 的人；下面「首选」那本书已经整本搬进本目录。

## 一句话结论

**首选《小白学 Python》（水哥，walter201230/Python）** —— 中文开源电子书，CC BY 4.0，近 3 万 Star；从零基础一直写到工程化、爬虫和数据分析，一条线学下来不用换来换去。2026 年还补了 uv / ruff / pytest / Pydantic / async 等现代工程章节，内容不过时。
需要权威定义或查标准库用法时，对照 **Python 官方教程中文版**；已经会写基础、想多看实战小例子，翻 **廖雪峰 Python 教程**。

## 对比一下

| 教程 | 形式 | 适合谁 | 评价 | 链接 |
|---|---|---|---|---|
| **《小白学 Python》** | 开源电子书（CC BY 4.0） | 零基础、想系统学一遍 | 五个部分：基础 → 进阶 → 工程化 → 爬虫 → 数据分析；每章配实战，例子能跟着敲；2026 年补了新章节 | <https://github.com/walter201230/Python> ｜ 在线阅读 <https://learn-py.org/> |
| Python 官方教程（中文） | 官方文档 | 想对照权威说法 / 查标准用法 | 最准确、随版本更新；16 章偏精简，翻译腔稍重，例子少一点 | <https://docs.python.org/zh-cn/3/tutorial/> |
| 廖雪峰 Python 教程 | 在线教程 | 有编程基础、想快速上手做项目 | 中文互联网最经典的 Python 入门教程之一，实战例子多；网站分节，不是一本书的章节结构 | <https://www.liaoxuefeng.com/wiki/1016959663602400> |
| 菜鸟教程 Python3 | 网页教程 | 只想快速查某个语法 / API 的写法 | 入门例子简单，但章节浅、不成体系，不建议当主线 | <https://www.runoob.com/python3/> |

**建议顺序**：本目录《小白学 Python · 01 Python 基础》从头读（重点 1~9 章 + 实战）→ 《02 Python 进阶》按需看（闭包 / 装饰器 / 类型注解 / 异步）→ 用到工程化或爬虫、数据分析再翻对应部分 → 卡壳时查官方教程。

## 这次搬了什么

把 [walter201230/Python](https://github.com/walter201230/Python) 的 `tutorials/` 正文搬进 `notes/Server/Python/`，章节顺序照仓库 `mkdocs.yml` 的导航：

| 目录 | 内容 | 篇数 |
|---|---|---|
| `Python/01 Python 基础/` | 第 0~9 章 + 6 节实战（代码规范、基础语法、列表/字典、函数、迭代器、面向对象、模块） | 17 |
| `Python/02 Python 进阶/` | 第 10~22 章（魔术方法、元类、线程与进程、正则、闭包、装饰器、类型注解、pathlib、异常组、dataclass/Pydantic、上下文管理器、async） | 13 |
| `Python/03 工程化与发布/` | 第 23~28 章（pyproject/uv、ruff、pytest、logging、PyPI/typer、学习路线） | 6 |
| `Python/04 Python 爬虫/` | 爬虫第 1~12 章（HTTP、BeautifulSoup、翻页、接口、存储、登录、并发） | 12 |
| `Python/05 Python 数据分析/` | 数据分析第 1~10 章（pandas、清洗、分组汇总、合并、画图、两个综合项目） | 10 |

共 **5 个部分 · 58 章** + 本页导览，配图 27 张（和笔记 md 放在同一级目录，随笔记实时读取）。

**没搬的**：仓库首页 `index.md`、`examples/` 示例工程、`datasets/` 数据集、`images/` 里首页用的截图；正文里指向 `examples/` 的链接改成了 GitHub 原链接。

### 搬运时按笔记语法做的转换

- 去掉每章首行的 `# 第 N 章 ...` 一级标题（页面标题由 frontmatter 渲染）；原文里用来分节的一级标题整体降级，保证正文从 `##` 开始，层级不乱。
- 站内章节互链 → 笔记双链（如 `[[第 5 章 条件与循环]]`）；仓库内 `examples/` 等站外链接 → GitHub 绝对链接。
- 原文图片引用（`../assets/...`）下载到笔记同目录，md 里改成同目录文件名。
- 去掉 `<!-- skip-ci -->` 这类 HTML 注释（笔记不渲染原始 HTML，留着会显示成文本）；代码块语言名统一小写（`Python` → `python`）。
- `date` 取**原文最后一次更新日期**（源仓库该文件的最后一次 git 提交），不是搬运日期。

### 来源与许可

- 原文：<https://github.com/walter201230/Python>（水哥《小白学 Python》）
- 许可：[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)（仓库 LICENSE）
- 搬运日期：2026-12-30；每篇开头一行来源标注指明对应源文件
