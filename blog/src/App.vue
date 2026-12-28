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

const route = ref(parseHash(typeof location === 'undefined' ? '' : location.hash))
const query = ref('')
const searchInput = ref(null)
const sidebarOpen = ref(false)
const justSynced = ref(false)
const showTop = ref(false)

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
  showTop.value = window.scrollY > 520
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
  document.addEventListener('visibilitychange', onVisible)
  const loaded = await loadSite()
  if (loaded === 'live') unsubscribe = subscribeSiteChanges(flashSynced)
})

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', onHashChange)
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('scroll', onWindowScroll)
  document.removeEventListener('visibilitychange', onVisible)
  if (unsubscribe) unsubscribe()
  if (syncTimer) clearTimeout(syncTimer)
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
              <section v-if="route.name === 'home' && !query.trim()" class="hero">
                <h1>{{ SITE.title }}</h1>
                <p class="hero-meta">
                  <span class="hero-stat tone-blue">
                    <svg class="meta-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M14 3H7a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7z" />
                      <path d="M14 3v4h4" />
                    </svg>
                    {{ site.total }} 篇文章
                  </span>
                  <span class="hero-stat tone-teal">
                    <svg class="meta-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
                      <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                    </svg>
                    {{ countDirs(tree) }} 个文件夹
                  </span>
                  <span class="hero-stat tone-ochre">
                    <svg class="meta-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M13 2L4.5 13.5H11l-1 8.5 9-12h-6.5z" />
                    </svg>
                    内容目录 <code>notes/</code> 实时读取
                  </span>
                </p>
                <span class="hero-rule" aria-hidden="true" />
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

    <footer class="site-footer">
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
