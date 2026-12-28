/**
 * 滚动入场（scroll reveal）：正文里还在视口下方的块，滚进视口时淡入上浮。
 *
 * 约定：
 * - 类名由 JS 自己加，HTML 里不写死 —— JS 没跑 / 不支持 IntersectionObserver /
 *   用户开了「减弱动效」时，内容就是普通可见状态，不会被藏起来。
 * - 首屏已经在视口里的块不参与（直接可见，进场不闪）。
 * - 只动 opacity / transform（样式见 styles.css 的 .reveal）；滚过去就不再回收，滚回来不再闪。
 */

export const REVEAL_SELECTOR = '.markdown-body > *'
export const REVEAL_CLASS = 'reveal'
export const VISIBLE_CLASS = 'is-visible'

/** 块是否已经在视口里（底部留 8% 提前量，免得贴边才动） */
export function isInView(rect, viewportHeight) {
  if (!rect) return true
  return rect.top < viewportHeight * 0.92
}

/** 用户是否开了「减弱动效」 */
export function prefersReducedMotion(win = typeof window === 'undefined' ? null : window) {
  return Boolean(
    win && typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches,
  )
}

/**
 * 给容器里的子块挂滚动入场。
 *
 * @param {Element|null} root 容器（例如文章正文 .markdown-body）
 * @param {object} [options]
 * @param {string} [options.selector] 要观察的子块选择器
 * @param {typeof IntersectionObserver} [options.Observer] 注入用（测试）
 * @param {number} [options.viewportHeight] 视口高度（测试）
 * @param {boolean} [options.reducedMotion] 是否减弱动效（测试）
 * @returns {() => void} 清理函数（组件卸载 / 换文章时调用）
 */
export function setupReveal(root, options = {}) {
  const {
    selector = REVEAL_SELECTOR,
    Observer = globalThis.IntersectionObserver,
    viewportHeight = typeof window === 'undefined' ? 0 : window.innerHeight,
    reducedMotion = prefersReducedMotion(),
  } = options
  const noop = () => {}
  if (!root || typeof root.querySelectorAll !== 'function') return noop
  if (reducedMotion || typeof Observer !== 'function') return noop

  const targets = [...root.querySelectorAll(selector)].filter(
    (el) => !isInView(el.getBoundingClientRect(), viewportHeight),
  )
  if (targets.length === 0) return noop

  const observer = new Observer(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        entry.target.classList.add(VISIBLE_CLASS)
        observer.unobserve(entry.target)
      }
    },
    { rootMargin: '0px 0px -10% 0px', threshold: 0 },
  )

  for (const el of targets) {
    el.classList.add(REVEAL_CLASS)
    observer.observe(el)
  }

  return () => observer.disconnect()
}
