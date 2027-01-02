<script setup>
/**
 * 小圆点 i：说明文字不占版面 —— 鼠标移上去 / 键盘聚焦 / 点一下 都能看，移开或按 Esc 收起。
 * 点一下 = 钉住（再点取消）；纯悬停不钉住，移开就收起（不打扰阅读）。
 */
import { ref } from 'vue'

defineProps({
  text: { type: String, default: '' },
  label: { type: String, default: '说明' },
  align: { type: String, default: 'left' }, // 气泡往哪边对齐：left / right
})

const open = ref(false) // 实际是否显示
const pinned = ref(false) // 点过 = 钉住（移开鼠标也不收）

function show() {
  open.value = true
}
function hide() {
  if (!pinned.value) open.value = false
}
function toggle() {
  pinned.value = !pinned.value
  open.value = pinned.value
  if (!pinned.value) open.value = false
}
function onKeydown(e) {
  if (e.key === 'Escape') {
    pinned.value = false
    open.value = false
  }
}
</script>

<template>
  <span
    class="info-tip"
    :class="['at-' + align, { open }]"
    @mouseenter="show"
    @mouseleave="hide"
    @focusin="show"
    @focusout="hide"
    @keydown="onKeydown"
  >
    <button
      type="button"
      class="info-btn"
      :aria-label="label"
      :aria-expanded="open"
      :aria-pressed="pinned"
      :title="label"
      @click.stop="toggle"
    >i</button>
    <span v-if="open" class="info-pop" role="note">{{ text }}</span>
  </span>
</template>
