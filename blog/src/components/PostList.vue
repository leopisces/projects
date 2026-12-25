<script setup>
import { computed } from 'vue'
import { highlightHtml } from '../lib/highlight.js'
import { groupByYear } from '../lib/posts.js'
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
</script>

<template>
  <section class="post-list" aria-label="文章列表">
    <div v-if="posts.length === 0" class="empty-state">
      <p class="empty-title">这里还没有文章</p>
      <p class="empty-hint">往 <code>notes/</code> 里放一个 <code>.md</code> 文件，页面会自动出现。</p>
    </div>

    <template v-for="group in groups" :key="group.year || 'flat'">
      <div v-if="grouped" class="year-group">
        <h2 class="year-title">
          <span>{{ group.year }}</span>
          <span class="year-count">{{ group.posts.length }} 篇</span>
        </h2>
        <article v-for="post in group.posts" :key="post.slug" class="post-card">
          <a class="post-link" :href="buildDocHref(post.slug)">
            <time v-if="post.date" class="post-date" :datetime="post.date">{{ post.date }}</time>
            <span v-else class="post-date" />
            <div class="post-body">
              <div class="post-head">
                <h3 class="post-title" v-html="highlightHtml(post.title, query)" />
              </div>
              <p v-if="post.summary" class="post-summary" v-html="highlightHtml(post.summary, query)" />
              <div class="post-foot">
                <span class="post-reading">{{ post.readingMinutes }} 分钟</span>
                <span v-for="tag in post.tags" :key="tag" class="tag tag-small">{{ tag }}</span>
              </div>
            </div>
          </a>
        </article>
      </div>

      <div v-else class="flat-group">
        <article v-for="post in group.posts" :key="post.slug" class="post-card">
          <a class="post-link" :href="buildDocHref(post.slug)">
            <time v-if="post.date" class="post-date" :datetime="post.date">{{ post.date }}</time>
            <span v-else class="post-date" />
            <div class="post-body">
              <div class="post-head">
                <h3 class="post-title" v-html="highlightHtml(post.title, query)" />
              </div>
              <p v-if="post.summary" class="post-summary" v-html="highlightHtml(post.summary, query)" />
              <div class="post-foot">
                <span class="post-reading">{{ post.readingMinutes }} 分钟</span>
                <span v-for="tag in post.tags" :key="tag" class="tag tag-small">{{ tag }}</span>
              </div>
            </div>
          </a>
        </article>
      </div>
    </template>
  </section>
</template>
