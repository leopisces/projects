<script setup>
import Icon from './Icon.vue'
/**
 * 栏目报头（编辑式）：`01 · 选股 ──────── 右侧信息` 报头线 → 衬线大标题 → 导语。
 * 一页一份「晨报」，每个栏目一个 SectionHead；不再用 tab 切换。
 */
defineProps({
  no: { type: String, default: '' },
  label: { type: String, required: true },
  title: { type: String, default: '' },
  icon: { type: String, default: '' },
})
</script>

<template>
  <header class="sec-head">
    <div class="sec-dateline">
      <span class="sec-no num">{{ no }}</span>
      <span class="sec-dl-mid"><Icon v-if="icon" :name="icon" :size="15" class="sec-ic" />{{ label }}</span>
      <span class="sec-dl-right"><slot name="right" /></span>
    </div>
    <h2 class="sec-title" v-if="title || $slots.title"><slot name="title">{{ title }}</slot></h2>
    <div class="sec-deck" v-if="$slots.default"><slot /></div>
  </header>
</template>
