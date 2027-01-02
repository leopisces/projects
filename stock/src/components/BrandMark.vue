<script setup>
/**
 * 工作台图标（2027-01-03 用户：「用上升指标 类似apk应用的那个比较好看」）
 * 跟安卓 APK 的图标同一套：深墨蓝渐变底 + 三根淡白 K 线柱 + 金色上升折线 + 右上箭头。
 * 用在刊头、登录页；public/icon.svg（favicon）是同一张图。
 */
defineProps({
  size: { type: [Number, String], default: 34 },
})
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 64 64" role="img" aria-label="工作台">
    <defs>
      <linearGradient id="wm-bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#1d3350" />
        <stop offset="1" stop-color="#0b1526" />
      </linearGradient>
      <radialGradient id="wm-glow" cx="0.35" cy="0.28" r="0.8">
        <stop offset="0" stop-color="#ffffff" stop-opacity="0.2" />
        <stop offset="1" stop-color="#ffffff" stop-opacity="0" />
      </radialGradient>
    </defs>
    <rect width="64" height="64" rx="14" fill="url(#wm-bg)" />
    <rect width="64" height="64" rx="14" fill="url(#wm-glow)" />
    <!-- 三根 K 线柱（淡白，垫在折线后面） -->
    <g fill="#ffffff" opacity="0.18">
      <rect x="17" y="37" width="5" height="15" rx="1" />
      <rect x="25" y="32" width="5" height="20" rx="1" />
      <rect x="33" y="26" width="5" height="26" rx="1" />
    </g>
    <!-- 金色上升折线 -->
    <path
      d="M17 44 L26 36 L32 40 L41 26"
      fill="none"
      stroke="#f4c14e"
      stroke-width="4.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <!-- 箭头（指向右上） -->
    <path d="M46.6 19.1 L47.1 28.6 L37.4 22.1 Z" fill="#ffd86e" />
  </svg>
</template>
