<script setup>
/**
 * 单色线性图标（24×24 栅格、1.75 描边、currentColor）。
 * 一处定义一套：导航、按钮、栏目标题都用它，颜色跟着文字走。
 */
const ICONS = {
  screen: 'M4 5h16l-6 7v6l-4 2v-8L4 5z',
  system: 'M5 5h9a4 4 0 0 1 4 4v11H8a3 3 0 0 1-3-3V5zM9 9h6M9 13h6',
  paper: 'M3 8h18v11H3V8zM3 8l2-4h11l2 4M15 13h3',
  predictions: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  review: 'M4 19V5M4 19h16M8 15l4-5 3 3 5-7',
  watch: 'M12 4l2.4 5 5.6.8-4 4 1 5.6L12 16.8 7 19.4l1-5.6-4-4 5.6-.8L12 4z',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.7M20 4v4h-4',
  filter: 'M4 6h16M7 12h10M10 18h4',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 8h.01',
  plus: 'M12 5v14M5 12h14',
  warn: 'M12 4l9 16H3L12 4zM12 10v4M12 17h.01',
  back: 'M15 6l-6 6 6 6',
  predict: 'M6 4h12v16l-6-4-6 4V4zM12 8v5M9.5 10.5h5',
  predicted: 'M5 13l4 4L19 7',
}
defineProps({
  name: { type: String, required: true },
  size: { type: [Number, String], default: 16 },
})
</script>

<template>
  <svg
    class="ic"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path :d="ICONS[name] || ICONS.info" />
  </svg>
</template>
