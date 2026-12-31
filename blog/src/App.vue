<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { SITE } from './site.js'
import { lastSyncAt, loadSite, mode, refreshSite, site, subscribeSiteChanges } from './content.js'
import { collectTags, filterByTag, searchPosts } from './lib/posts.js'
import { toneOf } from './lib/palette.js'
import { buildDirHref, parseHash } from './lib/router.js'
import { breadcrumb, countDirs, countFiles, findDir, flattenFiles, treeNeighbors } from './lib/tree.js'
import DirView from './components/DirView.vue'
import FolderTree from './components/FolderTree.vue'
import PostList from './components/PostList.vue'
import PostView from './components/PostView.vue'
import CountUp from './components/CountUp.vue'
import FxLayer from './components/FxLayer.vue'
import PetDino from './components/PetDino.vue'
import PetDnd from './components/PetDnd.vue'
import { isMobileDevice, petCountFor, readDeviceEnv } from './lib/pet-device.js'
import { browserStorage, petDnd, readPetDnd } from './lib/pet-zone.js'
import ThemePicker from './components/ThemePicker.vue'
import AiAssistant from './components/AiAssistant.vue'

/* ---------- 宠物小恐龙名册：桌面 3 只，手机访问只放 1 只（lib/pet-device.js 的 isMobileDevice / petCountFor） ---------- */
/** 3 只的走位参数：起点 / 配色 / 错峰延迟 / 快慢倍率 / 减弱动效往左让位 */
const PET_DINOS = [
  { key: 'ink', start: 0.62, tone: '', delay: 0, pace: 1, rest: 0 },
  { key: 'blue', start: 0.24, tone: 'blue', delay: 1.2, pace: 0.9, rest: 34 },
  { key: 'ochre', start: 0.86, tone: 'ochre', delay: 2.4, pace: 1.15, rest: 68 },
]
/** 这次访问算不算手机（UA / 触点 / 视口宽；窗口宽窄变了会重判） */
const mobileDevice = ref(isMobileDevice(readDeviceEnv()))
/** 「勿扰」开着没有：开着就一只小恐龙都不渲染（localStorage 先读回，刷新不闪） */
const dndOn = ref(readPetDnd(browserStorage()))
/** 实际放出来的小恐龙：勿扰 0 只、手机 1 只（淡墨灰那只）、桌面 3 只 */
const visiblePets = computed(() => PET_DINOS.slice(0, petCountFor(mobileDevice.value, dndOn.value)))

function onDeviceChange() {
  mobileDevice.value = isMobileDevice(readDeviceEnv())
}

/** 勿扰开关切换（window 上的 `pet:dnd`）：开着 → 小恐龙组件全下掉（一只不显示）；关 → 放回来 */
function onPetDndChange(event) {
  dndOn.value = Boolean(event && event.detail && event.detail.on)
}

const route = ref(parseHash(typeof location === 'undefined' ? '' : location.hash))
const query = ref('')
const searchInput = ref(null)
const sidebarOpen = ref(false)
const justSynced = ref(false)
const showTop = ref(false)
/* ---------- 刊头特效：逐字揭幕 / 巨型水印视差 / 彩色墨晕 ---------- */
/** 六色色签的固定顺序（刊名逐字取色、页脚色标、墨晕都按它循环） */
const TONE_ORDER = ['blue', 'indigo', 'violet', 'plum', 'rose', 'ochre']
const watermarkEl = ref(null)
/** 刊名拆成单字，每个字按序拿一个色签，逐字从下方滑上来 */
const heroChars = computed(() =>
  [...SITE.title].map((ch, i) => ({ ch, tone: TONE_ORDER[i % TONE_ORDER.length], index: i })),
)
const washOn = ref(false)
const washX = ref(0)
const washY = ref(0)
/** 墨晕的颜色随指针横向位置在六色里走 */
const washTone = ref(TONE_ORDER[0])

function onHeroMove(event) {
  if (event.pointerType === 'touch') return
  const el = event.currentTarget
  if (!(el instanceof HTMLElement)) return
  const rect = el.getBoundingClientRect()
  washX.value = event.clientX - rect.left
  washY.value = event.clientY - rect.top
  const ratio = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0
  washTone.value = TONE_ORDER[Math.min(TONE_ORDER.length - 1, Math.max(0, Math.floor(ratio * TONE_ORDER.length)))]
  washOn.value = true
}

function onHeroLeave() {
  washOn.value = false
}

/* ---------- 刊头打字机：三句轮着打（减弱动效时只显示第一句） ---------- */
const TYPE_LINES = [SITE.tagline, '实时扫盘 · 双链 · 全文搜索', '纸墨 × 索引卡 · 六色色签']
const typedText = ref(TYPE_LINES[0])
let typeTimer = null
const typer = { line: 0, len: TYPE_LINES[0].length, phase: 'hold' }

function typeTick() {
  const current = TYPE_LINES[typer.line]
  if (typer.phase === 'hold') {
    typer.phase = 'delete'
    typeTimer = setTimeout(typeTick, 2600)
    return
  }
  if (typer.phase === 'delete') {
    typer.len = Math.max(0, typer.len - 1)
    typedText.value = current.slice(0, typer.len)
    if (typer.len === 0) {
      typer.line = (typer.line + 1) % TYPE_LINES.length
      typer.phase = 'type'
      typeTimer = setTimeout(typeTick, 320)
    } else {
      typeTimer = setTimeout(typeTick, 26)
    }
    return
  }
  const next = TYPE_LINES[typer.line]
  typer.len = Math.min(next.length, typer.len + 1)
  typedText.value = next.slice(0, typer.len)
  if (typer.len >= next.length) {
    typer.phase = 'hold'
    typeTimer = setTimeout(typeTick, 2600)
  } else {
    typeTimer = setTimeout(typeTick, 64)
  }
}

let unsubscribe = null
let syncTimer = null

function onHashChange() {
  route.value = parseHash(location.hash)
  sidebarOpen.value = false
  window.scrollTo({ top: 0, behavior: 'auto' })
}

function onKeydown(event) {
  const target = event.target
  const typing =
    target instanceof HTMLElement &&
    (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
  if (event.key === '/' && !typing) {
    event.preventDefault()
    searchInput.value?.focus()
  }
  if (event.key === 'Escape' && target === searchInput.value) {
    query.value = ''
    searchInput.value?.blur()
  }
}

async function onVisible() {
  if (document.visibilityState !== 'visible') return
  if (mode.value !== 'live') return
  const ok = await refreshSite()
  if (ok) flashSynced()
}

function flashSynced() {
  justSynced.value = true
  if (syncTimer) clearTimeout(syncTimer)
  syncTimer = setTimeout(() => {
    justSynced.value = false
  }, 1800)
}

function onSidebarClick(event) {
  const target = event.target
  if (target instanceof HTMLElement && target.closest('a')) sidebarOpen.value = false
}

function onWindowScroll() {
  const y = window.scrollY
  showTop.value = y > 520
  // 刊头巨型水印的视差：直接改 DOM，不走响应式（滚一下不用重渲染整棵目录树）
  const el = watermarkEl.value
  if (el) el.style.transform = `translate3d(0, ${Math.min(y, 1200) * 0.18}px, 0)`
}

/** 文件夹卡的错落入场序号（封顶 8，长列表不再一直等） */
function stagger(index) {
  return Math.min(index, 8)
}

/** 回到顶部：交给 CSS 的 scroll-behavior（reduced-motion 下自动变成立即跳转） */
function toTop() {
  window.scrollTo({ top: 0 })
}

onMounted(async () => {
  window.addEventListener('hashchange', onHashChange)
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('scroll', onWindowScroll, { passive: true })
  window.addEventListener('resize', onDeviceChange)
  window.addEventListener('pet:dnd', onPetDndChange)
  document.addEventListener('visibilitychange', onVisible)
  onDeviceChange()
  dndOn.value = petDnd.on
  if (typeof window.matchMedia === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    typeTimer = setTimeout(typeTick, 2600)
  }
  const loaded = await loadSite()
  if (loaded === 'live') unsubscribe = subscribeSiteChanges(flashSynced)
})

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', onHashChange)
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('scroll', onWindowScroll)
  window.removeEventListener('resize', onDeviceChange)
  window.removeEventListener('pet:dnd', onPetDndChange)
  document.removeEventListener('visibilitychange', onVisible)
  if (unsubscribe) unsubscribe()
  if (syncTimer) clearTimeout(syncTimer)
  if (typeTimer) clearTimeout(typeTimer)
})

/* ---------- 数据派生 ---------- */
const tree = computed(() => site.value.tree)
const allDocs = computed(() => Object.values(site.value.docs))
const recentDocs = computed(() =>
  site.value.recent.map((slug) => site.value.docs[slug]).filter(Boolean),
)
const files = computed(() => flattenFiles(tree.value))
const rootDirs = computed(() => tree.value.children.filter((child) => child.type === 'dir'))

const activeTag = computed(() => (route.value.name === 'tag' ? route.value.tag : ''))

const currentDoc = computed(() =>
  route.value.name === 'doc' ? site.value.docs[route.value.slug] || null : null,
)
const docCrumbs = computed(() => {
  if (!currentDoc.value) return []
  const dirPath = currentDoc.value.path.split('/').slice(0, -1).join('/')
  return breadcrumb(dirPath)
})
const docNav = computed(() =>
  currentDoc.value ? treeNeighbors(files.value, currentDoc.value.slug) : { previous: null, next: null },
)

const currentDir = computed(() =>
  route.value.name === 'dir' ? findDir(tree.value, route.value.path) : null,
)
const dirCrumbs = computed(() => (route.value.name === 'dir' ? breadcrumb(route.value.path) : []))

const expandPath = computed(() => {
  if (currentDoc.value) return currentDoc.value.path.split('/').slice(0, -1).join('/')
  if (route.value.name === 'dir') return route.value.path
  return ''
})

const tags = computed(() => collectTags(allDocs.value))

/** 刊头跑马灯：取常用的前 22 个标签，铺够一遍宽度；轨道放两遍 → translateX(-50%) 正好无缝循环 */
const tickerTags = computed(() => {
  const top = tags.value.slice(0, 22)
  if (top.length === 0) return []
  const times = Math.max(1, Math.ceil(20 / top.length))
  const half = Array.from({ length: times }, () => top).flat()
  return [...half, ...half]
})

/** 第二条跑马灯（反向）：顶层文件夹名 */
const tickerDirs = computed(() => {
  const dirs = rootDirs.value
  if (dirs.length === 0) return []
  const times = Math.max(1, Math.ceil(10 / dirs.length))
  const half = Array.from({ length: times }, () => dirs).flat()
  return [...half, ...half]
})

const filtered = computed(() => {
  const byTag = filterByTag(recentDocs.value, activeTag.value)
  return searchPosts(byTag, query.value)
})

const heading = computed(() => {
  if (route.value.name === 'tag') return `# ${activeTag.value}`
  return `搜索：${query.value.trim()}`
})

const notFound = computed(
  () =>
    route.value.name === 'notfound' ||
    (route.value.name === 'doc' && !currentDoc.value) ||
    (route.value.name === 'dir' && !currentDir.value),
)

/** 视图身份：变了才触发换场动画（搜索输入不换场，避免每敲一个字都闪） */
const viewKey = computed(() => {
  if (mode.value === 'loading') return 'loading'
  if (mode.value === 'error') return 'error'
  if (currentDoc.value) return `doc:${currentDoc.value.slug}`
  if (currentDir.value) return `dir:${currentDir.value.path}`
  if (notFound.value) return 'notfound'
  if (route.value.name === 'tag') return `tag:${route.value.tag}`
  return 'home'
})

/* ---------- 小交互 ---------- */
// 在文章页 / 目录页里敲搜索框 → 回到列表看结果
watch(query, (value) => {
  if (!value.trim()) return
  if (route.value.name !== 'home' && route.value.name !== 'tag') location.hash = '#/'
})

const statusText = computed(() => {
  if (mode.value === 'loading') return '正在读取 notes/'
  if (mode.value === 'live') return '实时同步 notes/'
  if (mode.value === 'snapshot') return '静态快照（构建时生成）'
  return '内容源不可用'
})

const statusTitle = computed(() => {
  const time = lastSyncAt.value
  const hhmmss = time
    ? [time.getHours(), time.getMinutes(), time.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
    : '—'
  return `${statusText.value} · 上次同步 ${hhmmss}`
})

watch(
  [() => route.value, currentDoc, currentDir],
  () => {
    if (route.value.name === 'doc' && currentDoc.value) document.title = `${currentDoc.value.title} · ${SITE.title}`
    else if (route.value.name === 'dir' && currentDir.value) document.title = `${currentDir.value.name} · ${SITE.title}`
    else if (route.value.name === 'tag') document.title = `#${route.value.tag} · ${SITE.title}`
    else document.title = SITE.title
  },
  { immediate: true },
)
</script>

<template>
  <div class="app">
    <!-- 首屏墨幕：载入时整幅纸面往上揭起（一次性，放完就停在屏外；减弱动效直接不显） -->
    <div class="curtain" aria-hidden="true">
      <span class="curtain-mark">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 19.5V6a2 2 0 0 1 2-2h13v15H6a2 2 0 0 0-2 2z" />
          <path d="M8 8.5h7M8 12.5h5" />
        </svg>
      </span>
      <span class="curtain-title">{{ SITE.title }}</span>
      <span class="curtain-rule" />
    </div>

    <!-- 炫酷层：粒子墨场（点击炸粒子） -->
    <FxLayer />
    <!-- 宠物勿扰：右下角一枚图标按钮，点一下小恐龙就不显示了（再点放回来） -->
    <PetDnd />
    <!-- 宠物：Google 风像素小恐龙（淡墨灰 / 蓝 / 赭），满窗溜达，点它跳；手机访问只放 1 只（lib/pet-device.js） -->
    <PetDino
      v-for="pet in visiblePets"
      :key="pet.key"
      :start="pet.start"
      :tone="pet.tone"
      :delay="pet.delay"
      :pace="pet.pace"
      :rest="pet.rest"
    />
    <!-- AI 助手：右下角浮动按钮 + 右侧抽屉（总结 / 解释 / 答疑，上下文取当前笔记与 notes/ 检索） -->
    <AiAssistant :doc="currentDoc" />

    <header class="site-header">
      <div class="header-inner">
        <button
          class="menu-btn"
          type="button"
          aria-label="打开目录"
          :aria-expanded="sidebarOpen"
          @click="sidebarOpen = !sidebarOpen"
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
            <path d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        </button>

        <a class="brand" href="#/">
          <span class="brand-mark" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 19.5V6a2 2 0 0 1 2-2h13v15H6a2 2 0 0 0-2 2z" />
              <path d="M8 8.5h7M8 12.5h5" />
            </svg>
          </span>
          <span class="brand-text">{{ SITE.title }}</span>
        </a>

        <div class="search">
          <span class="search-icon" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-3.6-3.6" />
            </svg>
          </span>
          <input
            ref="searchInput"
            v-model="query"
            class="search-input"
            type="search"
            placeholder="搜索标题 / 标签 / 正文"
            aria-label="搜索文章"
          />
          <button v-if="query" class="search-clear" type="button" aria-label="清空搜索" @click="query = ''">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
          <kbd v-else class="search-kbd">/</kbd>
        </div>

        <span class="sync" :class="[`sync-${mode}`, { 'sync-flash': justSynced }]" :title="statusTitle">
          <span class="sync-dot" />
          <span class="sync-text">{{ justSynced ? '已同步' : statusText }}</span>
        </span>

        <!-- 配色主题切换（默认 + A~J 共 11 套，选了记在 localStorage） -->
        <ThemePicker />
      </div>
    </header>

    <div class="shell">
      <div v-if="sidebarOpen" class="sidebar-mask" @click="sidebarOpen = false" />

      <aside class="sidebar" :class="{ open: sidebarOpen }" @click="onSidebarClick">
        <div class="sidebar-head">
          <a class="tree-root" :href="buildDirHref('')">
            <svg class="tree-folder" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            </svg>
            <span class="tree-label">{{ site.rootName }}</span>
            <span class="tree-count">{{ site.total }}</span>
          </a>
        </div>
        <ul class="tree">
          <FolderTree
            v-for="child in tree.children"
            :key="child.path"
            :node="child"
            :active-slug="currentDoc ? currentDoc.slug : ''"
            :active-dir="route.name === 'dir' ? route.path : ''"
            :expand-path="expandPath"
          />
        </ul>
      </aside>

      <main class="content" :class="{ 'content-wide': !!currentDoc }">
        <!-- 换场：路由视图切换（doc / dir / home / tag）时整块淡入上浮 -->
        <Transition name="page" mode="out-in">
          <div :key="viewKey" class="view">
            <div v-if="mode === 'loading'" class="state-box">正在读取内容…</div>

            <div v-else-if="mode === 'error'" class="state-box state-error">
              <h2>读取不到内容</h2>
              <p>{{ statusTitle }}</p>
              <p class="state-hint">请确认 notes/ 目录存在，或者用 <code>npm run dev</code> / <code>npm start</code> 启动。</p>
            </div>

            <template v-else-if="currentDoc">
              <PostView
                :doc="currentDoc"
                :root-name="site.rootName"
                :crumbs="docCrumbs"
                :previous="docNav.previous"
                :next="docNav.next"
                :scroll-to="route.anchor || ''"
              />
            </template>

            <template v-else-if="currentDir">
              <DirView :dir="currentDir" :root-name="site.rootName" :crumbs="dirCrumbs" />
            </template>

            <section v-else-if="notFound" class="empty">
              <h1>页面走丢了</h1>
              <p>没有找到对应的文章或文件夹，可能改名或删掉了。</p>
              <a class="back-link" href="#/">← 回到首页</a>
            </section>

            <template v-else>
              <section v-if="route.name === 'home' && !query.trim()" class="hero" @pointermove="onHeroMove" @pointerleave="onHeroLeave">
                <!-- 巨型水印（outlined 目录名）：随滚动慢慢往下漂 -->
                <span ref="watermarkEl" class="hero-watermark" aria-hidden="true">{{ site.rootName }}</span>
                <!-- 背景漂浮的三团彩色墨晕（蓝 / 赭 / 紫） -->
                <span class="hero-blob hero-blob-a tone-blue" aria-hidden="true" />
                <span class="hero-blob hero-blob-b tone-ochre" aria-hidden="true" />
                <span class="hero-blob hero-blob-c tone-plum" aria-hidden="true" />
                <!-- 鼠标墨晕：颜色随指针横向位置在六色里走，跟着指针晕开 -->
                <span
                  class="hero-ink-wash"
                  :class="[`tone-${washTone}`, { on: washOn }]"
                  aria-hidden="true"
                  :style="{ transform: `translate3d(${washX}px, ${washY}px, 0)` }"
                />

                <h1 class="hero-title" :aria-label="SITE.title">
                  <span
                    v-for="(item, i) in heroChars"
                    :key="i"
                    class="hero-char"
                    :class="`tone-${item.tone}`"
                    :style="{ '--ci': i }"
                    aria-hidden="true"
                  >
                    <span class="hero-char-inner">{{ item.ch === ' ' ? '\u00a0' : item.ch }}</span>
                  </span>
                </h1>
                <!-- 刊名下一笔手绘墨线（六色渐变的 stroke 描边动画） -->
                <span class="hero-swash" aria-hidden="true">
                  <svg viewBox="0 0 320 16" preserveAspectRatio="none" aria-hidden="true">
                    <defs>
                      <linearGradient id="swash-ink" x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" stop-color="var(--c-blue)" />
                        <stop offset="20%" stop-color="var(--c-indigo)" />
                        <stop offset="40%" stop-color="var(--c-violet)" />
                        <stop offset="60%" stop-color="var(--c-plum)" />
                        <stop offset="80%" stop-color="var(--c-rose)" />
                        <stop offset="100%" stop-color="var(--c-ochre)" />
                      </linearGradient>
                    </defs>
                    <path pathLength="1" d="M3 11 C 58 3, 118 15, 176 8 S 268 3, 317 10" />
                  </svg>
                </span>

                <!-- 打字机标语：三句轮着打 -->
                <p class="hero-typeline">
                  <span class="hero-typing">{{ typedText }}</span><span class="typing-caret" aria-hidden="true" />
                </p>

                <p class="hero-meta">
                  <span class="hero-stat tone-blue">
                    <svg class="meta-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M14 3H7a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7z" />
                      <path d="M14 3v4h4" />
                    </svg>
                    <CountUp :value="site.total" :delay="820" /> 篇文章
                  </span>
                  <span class="hero-stat tone-indigo">
                    <svg class="meta-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
                      <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                    </svg>
                    <CountUp :value="countDirs(tree)" :delay="900" /> 个文件夹
                  </span>
                  <span class="hero-stat tone-ochre">
                    <svg class="meta-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M13 2L4.5 13.5H11l-1 8.5 9-12h-6.5z" />
                    </svg>
                    内容目录 <code>notes/</code> 实时读取
                  </span>
                </p>
                <span class="hero-rule" aria-hidden="true" />

                <!-- 刊头跑马灯：常用标签横着走（装饰，暂停在悬停时；真标签仍在下面 tag-bar） -->
                <div v-if="tickerTags.length" class="ticker" aria-hidden="true">
                  <div class="ticker-track">
                    <span
                      v-for="(tag, i) in tickerTags"
                      :key="`${tag.name}-${i}`"
                      class="ticker-item"
                      :class="`tone-${toneOf(tag.name)}`"
                    >
                      {{ tag.name }}<span class="ticker-count">{{ tag.count }}</span>
                    </span>
                  </div>
                </div>

                <!-- 第二条跑马灯：反向走顶层文件夹 -->
                <div v-if="tickerDirs.length" class="ticker ticker-reverse" aria-hidden="true">
                  <div class="ticker-track ticker-track-reverse">
                    <span
                      v-for="(dir, i) in tickerDirs"
                      :key="`${dir.path}-${i}`"
                      class="ticker-item"
                      :class="`tone-${toneOf(dir.name)}`"
                    >
                      {{ dir.name }}<span class="ticker-count">{{ countFiles(dir) }}</span>
                    </span>
                  </div>
                </div>
              </section>

              <section v-else class="list-head">
                <h1>{{ heading }}</h1>
                <p class="list-count">{{ filtered.length }} 篇</p>
              </section>

              <div v-if="route.name === 'home' && !query.trim() && rootDirs.length" class="folder-section">
                <h2 class="section-title tone-blue">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
                    <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                  </svg>
                  文件夹
                </h2>
                <div class="dir-cards">
                  <a v-for="(dir, index) in rootDirs" :key="dir.path" class="dir-card dir-card-in" :class="`tone-${toneOf(dir.name)}`" :style="{ '--i': stagger(index) }" :href="buildDirHref(dir.path)">
                    <svg class="dir-card-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
                      <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                    </svg>
                    <span class="dir-card-name">{{ dir.name }}</span>
                    <span class="dir-card-count">{{ countFiles(dir) }} 篇</span>
                    <svg class="dir-card-arrow" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M9 6l6 6-6 6" />
                    </svg>
                  </a>
                </div>
              </div>

              <nav v-if="tags.length" class="tag-bar" aria-label="标签">
                <a class="tag tone-blue" :class="{ active: !activeTag }" href="#/">全部</a>
                <a
                  v-for="tag in tags"
                  :key="tag.name"
                  class="tag"
                  :class="[`tone-${toneOf(tag.name)}`, { active: activeTag === tag.name }]"
                  :href="`#/tag/${encodeURIComponent(tag.name)}`"
                >
                  {{ tag.name }}<span class="tag-count">{{ tag.count }}</span>
                </a>
              </nav>

              <h2 v-if="route.name === 'home' && !query.trim()" class="section-title tone-ochre">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M20 12a8 8 0 1 0-3.2 6.4" />
                  <path d="M20 7v5h-5" />
                  <path d="M12 8.5V12l2.5 1.6" />
                </svg>
                最近更新
              </h2>
              <PostList :posts="filtered" :query="query" />
            </template>
          </div>
        </Transition>
      </main>
    </div>

    <!-- 页脚：六色色标（印刷套印的色标条）+ 作者 -->
    <footer class="site-footer">
      <span class="footer-strip" aria-hidden="true">
        <span v-for="tone in TONE_ORDER" :key="tone" class="footer-chip" :class="`tone-${tone}`" />
      </span>
      <p>{{ SITE.author }}</p>
    </footer>

    <!-- 回到顶部：滚过去才浮现 -->
    <Transition name="fade">
      <button v-if="showTop" class="to-top" type="button" aria-label="回到顶部" title="回到顶部" @click="toTop">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 19V5M6 11l6-6 6 6" />
        </svg>
      </button>
    </Transition>
  </div>
</template>
