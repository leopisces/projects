<script setup>
import { ref, watch } from 'vue'
import { buildDirHref, buildDocHref } from '../lib/router.js'
import { countFiles } from '../lib/tree.js'
import { toneOf } from '../lib/palette.js'

const props = defineProps({
  node: { type: Object, required: true },
  activeSlug: { type: String, default: '' },
  activeDir: { type: String, default: '' },
  /** 当前正在看的那篇文档的目录（或当前目录），用来保证所在分支是展开的 */
  expandPath: { type: String, default: '' },
})

// 目录默认匐叠：只展开当前文章 / 目录所在的那条分支（由 expandPath 自动打开）
const open = ref(false)

watch(
  () => props.expandPath,
  (path) => {
    if (props.node.type !== 'dir' || !props.node.path) return
    if (path === props.node.path || path.startsWith(props.node.path + '/')) open.value = true
  },
  { immediate: true },
)
</script>

<template>
  <li v-if="node.type === 'file'" class="tree-item">
    <a
      class="tree-link tree-file"
      :class="{ active: node.slug === activeSlug }"
      :href="buildDocHref(node.slug)"
      :title="node.title"
    >
      <svg class="tree-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
        <path d="M14 3H7a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7z" />
        <path d="M14 3v4h4" />
      </svg>
      <span class="tree-label">{{ node.title }}</span>
    </a>
  </li>

  <li v-else class="tree-item" :class="`tone-${toneOf(node.name)}`">
    <div class="tree-row">
      <button
        class="tree-toggle"
        type="button"
        :aria-expanded="open"
        :aria-label="open ? '折叠文件夹' : '展开文件夹'"
        @click="open = !open"
      >
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M9 6l6 6-6 6" />
        </svg>
      </button>
      <a
        class="tree-link tree-dir"
        :class="{ active: node.path === activeDir }"
        :href="buildDirHref(node.path)"
        :title="node.path"
      >
        <svg class="tree-folder" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        </svg>
        <span class="tree-label">{{ node.name }}</span>
        <span class="tree-count">{{ countFiles(node) }}</span>
      </a>
    </div>
    <ul v-show="open" class="tree-children">
      <FolderTree
        v-for="child in node.children"
        :key="child.path"
        :node="child"
        :active-slug="activeSlug"
        :active-dir="activeDir"
        :expand-path="expandPath"
      />
    </ul>
  </li>
</template>
