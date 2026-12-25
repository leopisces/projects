<script setup>
import { computed } from 'vue'
import { highlightHtml } from '../lib/highlight.js'
import { groupByYear } from '../lib/posts.js'
import { toneOf, toneOfPath } from '../lib/palette.js'
import { buildDocHref } from '../lib/router.js'

const props = defineProps({
  posts: { type: Array, required: true },
  /** 是否按年份分组（首页「最近更新」用；文件夹页按原顺序平铺） */
  grouped: { type: Boolean, default: true },
  /** 搜索关键词（命中片段会高亮） */
  query: { type: String, default: '' },
})

const groups = computed(() => {
  if (!props.grouped) return [{ year: '', posts: props.posts }]
  return groupByYear(props.posts)
})

/** 错落入场的序号（封顶，长列表不再一直延迟） */
function stagger(index) {
  return Math.min(index, 14)
}
</script>

<template>
  <section class="post-list" aria-label="文章列表">
    <div v-if="posts.length === 0" class="empty-state">
      <p class="empty-title">这里还没有文章</p>
      <p class="empty-hint">往 <code>notes/</code> 里放一个 <code>.md</code> 文件，页面会自动出现。</p>
    </div>

    <template v-for="group in groups" :key="group.year || 'flat'">
      <div v-if="grouped" class="year-group" :class="`tone-${toneOf(group.year || 'flat')}`">
        <h2 class="year-title">
          <span>{{ group.year }}</span>
          <span class="year-count">{{ group.posts.length }} 篇</span>
        </h2>
        <article
          v-for="(post, index) in group.posts"
          :key="post.slug"
          class="post-card"
          :class="[`tone-${toneOfPath(post.path)}`, { 'post-card-in': !query }]"
          :style="{ '--i': stagger(index) }"
        >
          <a class="post-link" :href="buildDocHref(post.slug)">
            <time v-if="post.date" class="post-date" :datetime="post.date">{{ post.date }}</time>
            <span v-else class="post-date" />
            <div class="post-body">
              <div class="post-head">
                <h3 class="post-title" v-html="highlightHtml(post.title, query)" />
                <svg class="post-arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M5 12h14M13 6l6 6-6 6" />
                </svg>
              </div>
              <p v-if="post.summary" class="post-summary" v-html="highlightHtml(post.summary, query)" />
              <div class="post-foot">
                <span class="post-reading">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="9" />
                    <path d="M12 7.5V12l3 1.8" />
                  </svg>
                  {{ post.readingMinutes }} 分钟
                </span>
                <span v-for="tag in post.tags" :key="tag" class="tag tag-small" :class="`tone-${toneOf(tag)}`">{{ tag }}</span>
              </div>
            </div>
          </a>
        </article>
      </div>

      <div v-else class="flat-group">
        <article
          v-for="(post, index) in group.posts"
          :key="post.slug"
          class="post-card"
          :class="[`tone-${toneOfPath(post.path)}`, { 'post-card-in': !query }]"
          :style="{ '--i': stagger(index) }"
        >
          <a class="post-link" :href="buildDocHref(post.slug)">
            <time v-if="post.date" class="post-date" :datetime="post.date">{{ post.date }}</time>
            <span v-else class="post-date" />
            <div class="post-body">
              <div class="post-head">
                <h3 class="post-title" v-html="highlightHtml(post.title, query)" />
                <svg class="post-arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M5 12h14M13 6l6 6-6 6" />
                </svg>
              </div>
              <p v-if="post.summary" class="post-summary" v-html="highlightHtml(post.summary, query)" />
              <div class="post-foot">
                <span class="post-reading">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="9" />
                    <path d="M12 7.5V12l3 1.8" />
                  </svg>
                  {{ post.readingMinutes }} 分钟
                </span>
                <span v-for="tag in post.tags" :key="tag" class="tag tag-small" :class="`tone-${toneOf(tag)}`">{{ tag }}</span>
              </div>
            </div>
          </a>
        </article>
      </div>
    </template>
  </section>
</template>
