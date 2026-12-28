<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { THEMES, applyTheme, initialTheme, storeTheme } from '../theme.js'

/**
 * 主题切换（顶栏右侧一枚调色盘按钮 → 下拉 11 套配色）：
 * 点一下立刻换（改 html[data-theme]），并存到 localStorage，下次打开还在；
 * 点外面 / 按 Esc 收起；`?theme=A` 这种地址参数优先于存的（见 theme.js）。
 */
const open = ref(false)
const active = ref(initialTheme(typeof location === 'undefined' ? '' : location.search))
const rootRef = ref(null)

function choose(key) {
  active.value = applyTheme(key)
  storeTheme(active.value)
  open.value = false
}

function onDocPointerDown(event) {
  if (!open.value) return
  const root = rootRef.value
  if (root && event.target instanceof Node && !root.contains(event.target)) open.value = false
}

function onKeydown(event) {
  if (event.key === 'Escape') open.value = false
}

onMounted(() => {
  active.value = applyTheme(active.value)
  document.addEventListener('pointerdown', onDocPointerDown)
  document.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerDown)
  document.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div ref="rootRef" class="theme-picker">
    <button
      class="theme-btn"
      type="button"
      aria-label="切换配色主题"
      title="切换配色主题"
      :aria-expanded="open"
      @click="open = !open"
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 3a9 9 0 1 0 0 18c1.4 0 2-0.9 2-1.8 0-1.6-1.1-1.9-1.1-3 0-0.9 0.8-1.5 1.9-1.5h1.7A4.5 4.5 0 0 0 21 10.2C21 6.2 17 3 12 3z" />
        <circle cx="7.6" cy="11" r="1" />
        <circle cx="11" cy="7.6" r="1" />
        <circle cx="15.4" cy="8.6" r="1" />
      </svg>
    </button>

    <Transition name="fade">
      <div v-if="open" class="theme-menu" role="listbox" aria-label="配色主题">
        <p class="theme-menu-title">配色主题</p>
        <button
          v-for="t in THEMES"
          :key="t.key || 'default'"
          type="button"
          class="theme-item"
          :class="{ active: active === t.key }"
          role="option"
          :aria-selected="active === t.key"
          @click="choose(t.key)"
        >
          <span class="theme-swatch" aria-hidden="true">
            <i :style="{ background: t.swatch[0] }" /><i :style="{ background: t.swatch[1] }" /><i :style="{ background: t.swatch[2] }" />
          </span>
          <span class="theme-name">{{ t.label }}</span>
          <span class="theme-hint">{{ t.hint }}</span>
        </button>
      </div>
    </Transition>
  </div>
</template>
