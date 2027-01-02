---
title: 20个最好用的网页设计Skill
date: 2026-12-25
tags: [AI, 前端, 设计, Skill, 工具]
summary: 社区里 20 个网页设计方向的 Agent Skill，按「定方向 → 搭页面 → 审细节 → 去 AI 味 → 进阶」分组，附仓库地址、星标与组合建议。
order: 1
---

> 出处：<https://www.meowtool.com/best-ai-web-design-skills/>（2026-11-18，作者 cheng）
> 整理日期：2026-12-25 ｜ 星标数整理自社区榜单（不同榜单口径不一）；个别仓库包含多个技能，进去按目录找。

## 一句话

用 AI 做网页的痛点是「满屏紫渐变、发光球、圆角卡片，客户一眼认出来是 AI 做的」。
这批 Skill 分成五组，对应**定方向 → 搭页面 → 审细节 → 去 AI 味 → 进阶**五个环节。

## 一、先定方向，再动手

| Skill | 星标 | 仓库 | 干什么 |
|---|---|---|---|
| frontend-design-direction | 288k | [affaan-m/ECC](https://github.com/affaan-m/ECC) | 榜单第一名：先确认设计方向（风格、气质、参考对象），定了才允许写页面 |
| Design OS | 1k 以下 | [buildermethods/design-os](https://github.com/buildermethods/design-os) | 先定视觉方向，再把字体、色彩、组件、动效统一成一套页面语言 |
| reference-design-contract | 104k | [nexu-io/open-design](https://github.com/nexu-io/open-design) | 甩给它一张参考图，整理成可执行的设计规范 |

## 二、搭页面

| Skill | 星标 | 仓库 | 干什么 |
|---|---|---|---|
| frontend-design | 184k · 官方 | [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) | Anthropic 官方 Skill：网页排版、字体、视觉风格；很多 Skill 的底子 |
| ui-ux-pro-max | 90k–140k | [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) | UIUX 知识库：配色、字体、布局、交互动效的规则 |
| shadcn | 126k | [shadcn-ui/ui](https://github.com/shadcn-ui/ui) | 组合现成组件搭界面，搭出来还能改 |
| frontend-ui-engineering | 110k | [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills) | 响应式页面 + 补齐 hover / loading / 空状态这些容易漏的交互状态 |

## 三、审细节、做打磨

| Skill | 星标 | 仓库 | 干什么 |
|---|---|---|---|
| design-review | 138k | [garrytan/gstack](https://github.com/garrytan/gstack) | 拿现成网页找视觉问题；改版老站先过一遍 |
| Impeccable | 87k 以上 | [pbakaus/impeccable](https://github.com/pbakaus/impeccable) | 官方 frontend-design 加 20+ 细分命令，把「禁止卡片套卡片」这类反模式写死 |
| make-interfaces-feel-better | 2k | [jakubkrehel/make-interfaces-feel-better](https://github.com/jakubkrehel/make-interfaces-feel-better) | 专磨交互细节、间距、界面质感（小而美） |
| emil-design-eng | 49k | [emilkowalski/skills](https://github.com/emilkowalski/skills) | 按钮、弹窗、微交互（Sonner / vaul 的作者 Emil Kowalski） |
| huashi-design | 24k | [alchaincyf/huashu-design](https://github.com/alchaincyf/huashu-design) | 设计 + 审查一条龙，改完自带视觉 QA |

## 四、治「AI 味」

| Skill | 星标 | 仓库 | 干什么 |
|---|---|---|---|
| taste-skill | 41k–102k | [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill) | 提升 AI 的视觉品味和审美判断，从参考图出发去模板感 |
| hallmark | 6k 以上 | [nutlope/hallmark](https://github.com/nutlope/hallmark) | 反 AI 味设计，**58 道检测关卡**（Together AI 工程师写的） |
| unslop | 12k | [heydamir/unslop](https://github.com/heydamir/unslop) | 先审计再动手改；和 hallmark 定位重叠，**选一个用** |
| web-design-guidelines | 34k | [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) | 247 条网页设计规范，偏硬规则 |

**核心观点**：去 AI 味没有魔法，本质是把「AI 默认会犯的错」提前拦住 —— 紫渐变、清一色圆角卡片、莫名其妙的发光装饰。这几个 Skill 就是把这类坑写成了检查清单。

## 五、进阶和兜底

| Skill | 星标 | 仓库 | 干什么 |
|---|---|---|---|
| scroll-world | 4.6k | [attentiondotnet/scroll-world](https://github.com/attentiondotnet/scroll-world) | 高级 3D 滚动 Landing Page，连续镜头式体验（作品集 / 发布页） |
| MengTo Skills | 6.1k | [MengTo/Skills](https://github.com/MengTo/Skills) | 面向设计师与开发者的 Skills 合集，当补充包 |
| designer-skills | 1.6k | [julianoczkowski/designer-skills](https://github.com/julianoczkowski/designer-skills) | 视觉方向 → UI → 新产品设计的输出链路 |
| awesome-design-skills | 1.3k | [bergside/awesome-design-skills](https://github.com/bergside/awesome-design-skills) | 设计类 Skills 的索引仓库，上面 19 个不够用来这里翻 |

## 怎么组合（文章建议）

- **新项目**：`frontend-design-direction` 定方向 → `frontend-design` 或 `ui-ux-pro-max` 打底 → 写完跑 `design-review` → 最后用 `hallmark` 或 `unslop` 过一遍 AI 味。
- **老站改版**：第一步换成 `reference-design-contract`，从参考图入手。
- 不用全装，按场景选三四个就够。

> 「工具只是把常识固化下来，审美还是得自己养。Skill 能拦住紫渐变，拦不住你不知道什么是好。」

## 我的备注

- 本机已装的同类技能：`frontend-design`（Anthropic 官方）、`ui-ux-pro-max`、`web-craft-pro`（滚动 / 液态玻璃）。
- 2026-12-25 已按这篇文章做了本机技能 `frontend-page-design`（四阶段流水线 + `slop_scan.py` 静态扫描器，25 条规则）。
- 2027-01-02 又整理了一个速查版技能 `ai-frontend-design`（`~/.pi/agent/skills/ai-frontend-design/`）：五步流程 + 方向卡/令牌模板 + 去 AI 味 16 条 + 截图验法 + 交付汇报格式，并带 `references/20-skills.md`（20 个技能全表 + 本机已装标注）。
