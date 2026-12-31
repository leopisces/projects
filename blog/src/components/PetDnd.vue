<script setup>
import { onMounted, ref } from 'vue'
import { browserStorage, petDnd, readPetDnd, setPetDnd, storePetDnd } from '../lib/pet-zone.js'

/**
 * 小恐龙的「勿扰」开关：右下角一枚方形纯图标按钮（AI 助手按钮上面）。
 * 点一下 → 小恐龙**直接不显示**（App 听 pet:dnd 把 <PetDino> 全下掉，不再出现在页面上）；
 * 再点一下 → 放它们回整个可视窗口。开关记在 localStorage（blog-pet-dnd），刷新还在。
 */
const on = ref(petDnd.on)

function toggle() {
  on.value = setPetDnd(!on.value, window)
  storePetDnd(browserStorage(), on.value)
}

onMounted(() => {
  // 上次点过勿扰：挂载时先同步给共享状态（App 也已经按 localStorage 把 dndOn 读回去了）
  const stored = readPetDnd(browserStorage())
  if (stored !== petDnd.on) on.value = setPetDnd(stored, window)
})
</script>

<template>
  <button
    class="pet-dnd"
    :class="{ on }"
    type="button"
    :aria-pressed="on ? 'true' : 'false'"
    aria-label="勿扰：隐藏小恐龙"
    :title="on ? '勿扰中：小恐龙已隐藏（点一下放出来）' : '勿扰：点一下，小恐龙就不显示了'"
    @click="toggle"
  >
    <svg class="pet-dnd-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M6.2 9.2a5.8 5.8 0 0 1 11.6 0c0 4.6 1.7 5.6 1.7 6.6H4.5c0-1 1.7-2 1.7-6.6z" />
      <path d="M10.4 18.8a1.7 1.7 0 0 0 3.2 0" />
      <path d="M4.2 4.2l15.6 15.6" />
    </svg>
  </button>
</template>
