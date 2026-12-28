<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { buildDirHref, buildDocHref, buildTagHref } from '../lib/router.js'
import { toneOf } from '../lib/palette.js'
import { setupReveal } from '../reveal.js'

const props = defineProps({
  doc: { type: Object, required: true },
  rootName: { type: String, default: 'notes' },
  crumbs: { type: Array, default: () => [] },
  previous: { type: Object, default: null },
  next: { type: Object, default: null },
  /** 从 `[[文档#小标题]]` 跳过来时要滚到的标题 id */
  scrollTo: { type: String, default: '' },
})

/* ---------- 目录（只列 h2 / h3；右侧固定栏 + 窄屏折叠版） ---------- */
const tocItems = computed(() => props.doc.toc.filter((item) => item.level >= 2 && item.level <= 3))
const activeId = ref('')
const tocOpen = ref(false)
/** 阅读进度 0~1（顶部细线 + 右侧目录的竖进度） */
const progress = ref(0)

/* ---------- 正文增强：滚动入场 + 代码块复制（都在渲染好的 DOM 上做，不改 markdown 输出） ---------- */
const bodyEl = ref(null)
let stopReveal = () => {}
let copyTimers = []
const COPY_LABEL = '复制'
const COPIED_LABEL = '已复制'

function enhanceBody() {
  stopReveal()
  stopReveal = setupReveal(bodyEl.value)
  attachCodeCopy()
}

/** 每个代码块右上角挂一枚「复制」按钮（v-html 重渲染后要重挂） */
function attachCodeCopy() {
  const blocks = bodyEl.value ? bodyEl.value.querySelectorAll('.code-block') : []
  for (const block of blocks) {
    if (block.querySelector('.code-copy')) continue
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'code-copy'
    button.textContent = COPY_LABEL
    button.setAttribute('aria-label', '复制代码')
    button.addEventListener('click', () => copyBlock(block, button))
    block.appendChild(button)
  }
}

async function copyBlock(block, button) {
  const code = block.querySelector('pre code')
  const ok = await writeClipboard(code ? code.textContent : '')
  button.textContent = ok ? COPIED_LABEL : '复制失败'
  button.classList.toggle('is-copied', ok)
  const timer = setTimeout(() => {
    button.textContent = COPY_LABEL
    button.classList.remove('is-copied')
    copyTimers = copyTimers.filter((item) => item !== timer)
  }, 1600)
  copyTimers.push(timer)
}

/** 剪贴板：优先 navigator.clipboard（https / localhost），不行再退回 execCommand */
async function writeClipboard(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* 没权限 / 非安全上下文 → 走下面的兜底 */
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

function jumpTo(id) {
  const el = document.getElementById(id)
  if (!el) return
  activeId.value = id
  el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

/** 滚动高亮：取最后一个已经滚过阈值线的标题 */
function updateActive() {
  const items = tocItems.value
  if (items.length === 0) {
    activeId.value = ''
    return
  }
  const threshold = 120
  let current = items[0].id
  for (const item of items) {
    const el = document.getElementById(item.id)
    if (el && el.getBoundingClientRect().top <= threshold) current = item.id
  }
  // 滚到底时最后一段可能还没越过阈值线，兜底高亮最后一条
  const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4
  if (atBottom) current = items[items.length - 1].id
  activeId.value = current
}

let ticking = false
function onScroll() {
  if (ticking) return
  ticking = true
  requestAnimationFrame(() => {
    ticking = false
    updateActive()
    updateProgress()
  })
}

/** 阅读进度：已滚距离 / 可滚总距离（页面不够长时恒为 0） */
function updateProgress() {
  const max = document.documentElement.scrollHeight - window.innerHeight
  const ratio = max > 0 ? window.scrollY / max : 0
  progress.value = Math.min(1, Math.max(0, ratio))
}

onMounted(() => {
  window.addEventListener('scroll', onScroll, { passive: true })
  window.addEventListener('resize', onScroll)
  nextTick(() => {
    updateActive()
    updateProgress()
    enhanceBody()
  })
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', onScroll)
  window.removeEventListener('resize', onScroll)
  stopReveal()
  for (const timer of copyTimers) clearTimeout(timer)
  copyTimers = []
})

// 实时同步（SSE）后 v-html 会整块重渲染 → 复制按钮与滚动入场要重挂
watch(
  () => [props.doc.slug, props.doc.html],
  async () => {
    await nextTick()
    enhanceBody()
  },
)

watch(
  () => props.doc.slug,
  async () => {
    activeId.value = ''
    progress.value = 0
    await nextTick()
    updateActive()
    updateProgress()
  },
)

watch(
  () => [props.doc.slug, props.scrollTo],
  async ([, anchor]) => {
    if (!anchor) return
    await nextTick()
    const el = document.getElementById(anchor)
    if (el) {
      el.scrollIntoView({ behavior: 'auto', block: 'start' })
      activeId.value = anchor
    }
  },
  { immediate: true },
)
</script>

<template>
  <article class="post-view">
    <!-- 顶部阅读进度：随滚动拉长的墨蓝细线 -->
    <div class="read-progress" aria-hidden="true">
      <span class="read-progress-bar" :style="{ transform: `scaleX(${progress})` }" />
    </div>

    <div class="post-main">
      <nav class="breadcrumb" aria-label="路径">
        <a :href="buildDirHref('')">{{ rootName }}</a>
        <template v-for="crumb in crumbs" :key="crumb.path">
          <span class="crumb-sep">/</span>
          <a :href="buildDirHref(crumb.path)">{{ crumb.name }}</a>
        </template>
        <span class="crumb-sep">/</span>
        <span class="crumb-current">{{ doc.title }}</span>
      </nav>

      <header class="post-header">
        <h1 class="post-title">{{ doc.title }}</h1>
        <div class="post-meta">
          <template v-if="doc.date">
            <span class="meta-item">
              <svg class="meta-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="5" width="18" height="16" rx="2" />
                <path d="M3 10h18M8 3v4M16 3v4" />
              </svg>
              <time :datetime="doc.date">{{ doc.date }}</time>
            </span>
            <span class="dot">·</span>
          </template>
          <span class="meta-item">
            <svg class="meta-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 7.5V12l3 1.8" />
            </svg>
            约 {{ doc.readingMinutes }} 分钟
          </span>
          <template v-if="doc.tags.length">
            <span class="dot">·</span>
            <span class="meta-item meta-tags">
              <svg class="meta-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M20.5 13.5L12 22l-9-9V4a1 1 0 0 1 1-1h9z" />
                <circle cx="7.5" cy="7.5" r="1.2" />
              </svg>
              <a v-for="tag in doc.tags" :key="tag" class="tag tag-small" :class="`tone-${toneOf(tag)}`" :href="buildTagHref(tag)">{{ tag }}</a>
            </span>
          </template>
        </div>
      </header>

      <!-- 窄屏：折叠式目录（宽屏由右侧固定栏替代） -->
      <details v-if="tocItems.length >= 2" class="toc toc-inline" :open="tocOpen" @toggle="tocOpen = $event.target.open">
        <summary class="toc-title">本页目录</summary>
        <ul class="toc-list">
          <li v-for="item in tocItems" :key="item.id" :class="`toc-l${item.level}`">
            <a :href="`#${item.id}`" @click.prevent="jumpTo(item.id)">{{ item.text }}</a>
          </li>
        </ul>
      </details>

      <!-- 渲染结果来自 src/lib/markdown.js（html:false，原文里的 HTML 已被转义） -->
      <div ref="bodyEl" class="markdown-body" v-html="doc.html" />
      <!-- 收尾方印（印刷上的 end mark） -->
      <span class="article-end" aria-hidden="true" />

      <section v-if="doc.backlinks && doc.backlinks.length" class="backlinks">
        <h2 class="backlinks-title">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1" />
            <path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1" />
          </svg>
          反向链接
          <span class="backlinks-count">{{ doc.backlinks.length }}</span>
        </h2>
        <ul class="backlinks-list">
          <li v-for="ref in doc.backlinks" :key="ref.slug">
            <a :href="buildDocHref(ref.slug)">{{ ref.title }}</a>
          </li>
        </ul>
      </section>

      <nav v-if="previous || next" class="post-nav" aria-label="相邻文章">
        <a v-if="previous" class="post-nav-item" :href="buildDocHref(previous.slug)">
          <span class="post-nav-label">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M19 12H5M11 6l-6 6 6 6" />
            </svg>
            上一篇
          </span>
          <span class="post-nav-title">{{ previous.title }}</span>
        </a>
        <span v-else />
        <a v-if="next" class="post-nav-item post-nav-next" :href="buildDocHref(next.slug)">
          <span class="post-nav-label">
            下一篇
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M5 12h14M13 6l6 6-6 6" />
            </svg>
          </span>
          <span class="post-nav-title">{{ next.title }}</span>
        </a>
      </nav>
    </div>

    <!-- 宽屏：右侧固定目录（sticky），滚动时高亮当前章节 -->
    <aside v-if="tocItems.length >= 2" class="toc-rail" aria-label="本页目录">
      <!-- 竖进度：随阅读进度向下长的墨线 -->
      <span class="toc-rail-bar" aria-hidden="true" :style="{ transform: `scaleY(${progress})` }" />
      <p class="toc-rail-title">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
          <path d="M4 6h16M4 12h16M4 18h10" />
        </svg>
        本页目录
      </p>
      <ul class="toc-list">
        <li
          v-for="item in tocItems"
          :key="item.id"
          :class="[`toc-l${item.level}`, { active: item.id === activeId }]"
        >
          <a :href="`#${item.id}`" @click.prevent="jumpTo(item.id)">{{ item.text }}</a>
        </li>
      </ul>
    </aside>
  </article>
</template>
