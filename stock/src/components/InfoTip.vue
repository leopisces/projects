<script setup>
// 小圆点 i：点一下展开说明（描述不占页面，想看再点）
import { ref } from 'vue'

defineProps({
  text: { type: String, default: '' },
  label: { type: String, default: '说明' },
  align: { type: String, default: 'left' }, // 气泡往哪边对齐：left / right
})
const open = ref(false)
</script>

<template>
  <span class="info-tip" :class="'at-' + align">
    <button
      type="button"
      class="info-btn"
      :aria-label="label"
      :aria-expanded="open"
      :title="label"
      @click.stop="open = !open"
      @keydown.esc="open = false"
    >i</button>
    <span v-if="open" class="info-pop" role="note">{{ text }}</span>
  </span>
</template>
