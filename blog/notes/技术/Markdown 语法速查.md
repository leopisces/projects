---
title: Markdown 语法速查
date: 2026-12-24
tags: [Markdown, 参考]
summary: 写笔记时随手翻的语法清单：标题、强调、列表、代码块、表格、任务列表、引用和链接。
---

这篇当作速查表放着，顺便验证渲染效果。

## 标题层级

正文里从 `##` 开始用（`#` 留给文章标题），`##` 到 `####` 都会有目录锚点。

### 这是一个三级标题

#### 这是一个四级标题

## 强调与行内代码

- **加粗**：`**文字**`
- *斜体*：`*文字*`
- ~~删除线~~：`~~文字~~`
- 行内代码：`` `const a = 1` `` → `const a = 1`
- 链接：[Vite 文档](https://vite.dev)（外链自动新窗口打开）

## 列表

有序列表：

1. 先写 Markdown
2. 丢进 `posts/`
3. 刷新页面

无序列表（可嵌套）：

- 一级
  - 二级
  - 二级
- 一级

任务列表：

- [x] 搭建博客骨架
- [x] 写第一篇笔记
- [ ] 整理旧笔记迁进来
- [ ] 配好图片目录

## 代码块

行内代码用反引号，块级代码用三个反引号并标注语言：

```javascript
// 取文章列表并排序
import { POSTS } from './posts.data.js'

const pinned = POSTS.filter((post) => post.pinned)
console.log(`共 ${POSTS.length} 篇，置顶 ${pinned.length} 篇`)
```

```python
from pathlib import Path

posts = sorted(Path('posts').glob('*.md'))
for path in posts:
    print(path.name, len(path.read_text(encoding='utf-8')))
```

```sql
SELECT tag, COUNT(*) AS cnt
FROM post_tags
GROUP BY tag
ORDER BY cnt DESC;
```

```bash
npm run dev
npm run build
```

## 表格

| 语法 | 写法 | 效果 |
| ------ | ------ | ------ |
| 加粗 | `**文字**` | **文字** |
| 斜体 | `*文字*` | *文字* |
| 删除线 | `~~文字~~` | ~~文字~~ |
| 行内代码 | `` `code` `` | `code` |

## 引用

> 写作是把想法从脑子里搬出来的过程。
>
> 笔记不用一次写完美，先记下来，之后再整理。

## 知识库里的双向链接

除了标准 Markdown 链接，还可以用双括号引用其它笔记：

- [[开始使用]] —— 按文件名/标题找
- [[技术/前端/Vite 笔记|前端目录的 Vite 笔记]] —— 按路径找 + 自定义文字
- [[人月神话#Brooks 定律|Brooks 定律]] —— 跳到小标题

## 分隔线

---

大概就是这些。剩下的边写边补。
