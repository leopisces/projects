<script setup>
import { onMounted, ref } from 'vue'
import { petDnd, readPetDnd, setPetDnd, storePetDnd } from '../lib/pet-zone.js'

/**
 * 小恐龙的「勿扰」开关：右下角一枚方形纯图标按钮（AI 助手按钮上面）。
 * 点一下 → 小恐龙只在右下角那块地方（236×160，让开浮动按钮）活动，不再跑满屏；
 * 再点一下 → 放它们回整个可视窗口。开关记在 localStorage（blog-pet-dnd），刷新还在。
 */
const on = ref(petDnd.on)

function storage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function toggle() {
  on.value = setPetDnd(!on.value, window)
  storePetDnd(storage(), on.value)
}

onMounted(() => {
  // 上次点过勿扰：挂载时先同步给已经存在的共享状态，小恐龙一上来就待在右下角
  const stored = readPetDnd(storage())
  if (stored !== petDnd.on) on.value = setPetDnd(stored, window)
})
</script>

<template>
  <button
    class="pet-dnd"
    :class="{ on }"
    type="button"
    :aria-pressed="on ? 'true' : 'false'"
    aria-label="勿扰：小恐龙只在右下角活动"
    :title="on ? '勿扰中：小恐龙只在右下角活动（点一下放它们出来）' : '勿扰：点一下，小恐龙只在右下角活动'"
    @click="toggle"
  >
    <svg class="pet-dnd-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M6.2 9.2a5.8 5.8 0 0 1 11.6 0c0 4.6 1.7 5.6 1.7 6.6H4.5c0-1 1.7-2 1.7-6.6z" />
      <path d="M10.4 18.8a1.7 1.7 0 0 0 3.2 0" />
      <path d="M4.2 4.2l15.6 15.6" />
    </svg>
  </button>
</template>
