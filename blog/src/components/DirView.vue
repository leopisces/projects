<script setup>
import { computed } from 'vue'
import { buildDirHref } from '../lib/router.js'
import { countFiles } from '../lib/tree.js'
import { toneOf } from '../lib/palette.js'
import PostList from './PostList.vue'

const props = defineProps({
  dir: { type: Object, required: true },
  rootName: { type: String, default: 'notes' },
  /** 面包屑：[{ name, path }]，含当前目录本身 */
  crumbs: { type: Array, default: () => [] },
})

const subDirs = computed(() => props.dir.children.filter((child) => child.type === 'dir'))
const files = computed(() => props.dir.children.filter((child) => child.type === 'file'))

/** 子文件夹卡的错落入场序号（封顶 8） */
function stagger(index) {
  return Math.min(index, 8)
}
</script>

<template>
  <section class="dir-view">
    <nav class="breadcrumb" aria-label="路径">
      <a :href="buildDirHref('')">{{ rootName }}</a>
      <template v-for="crumb in crumbs" :key="crumb.path">
        <span class="crumb-sep">/</span>
        <a v-if="crumb.path !== dir.path" :href="buildDirHref(crumb.path)">{{ crumb.name }}</a>
        <span v-else class="crumb-current">{{ crumb.name }}</span>
      </template>
    </nav>

    <header class="dir-head">
      <h1 class="dir-title" :class="`tone-${toneOf(dir.name)}`">
        <svg class="dir-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        </svg>
        {{ dir.name }}
      </h1>
      <p class="dir-meta">
        {{ subDirs.length }} 个子文件夹 · {{ countFiles(dir) }} 篇文章
        <span class="dir-path">notes/{{ dir.path }}</span>
      </p>
    </header>

    <div v-if="subDirs.length" class="dir-cards">
      <a v-for="(child, index) in subDirs" :key="child.path" class="dir-card dir-card-in" :class="`tone-${toneOf(child.name)}`" :style="{ '--i': stagger(index) }" :href="buildDirHref(child.path)">
        <svg class="dir-card-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        </svg>
        <span class="dir-card-name">{{ child.name }}</span>
        <span class="dir-card-count">{{ countFiles(child) }} 篇</span>
        <svg class="dir-card-arrow" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M9 6l6 6-6 6" />
        </svg>
      </a>
    </div>

    <PostList v-if="files.length" :posts="files" :grouped="false" />
    <p v-else-if="!subDirs.length" class="dir-empty">这个文件夹还是空的 —— 在 <code>notes/{{ dir.path }}</code> 里放个 .md 文件就会出现在这里。</p>
  </section>
</template>
