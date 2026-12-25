/** 液态玻璃：指针镜面光斑（只更新折射光坐标，文字零位移）。 */

/** 把指针坐标换算成相对玻璃卡片的偏移（像素，四舍五入）。 */
export function specularSpot(rect, clientX, clientY) {
  // `|| 0` 把 Math.round(-0.4) 得到的 -0 归零，避免出现 "-0px"
  return {
    x: Math.round(clientX - rect.left) || 0,
    y: Math.round(clientY - rect.top) || 0,
  }
}

/**
 * 给 `.glass-specular` 容器挂指针跟随光斑；返回解绑函数。
 * `prefers-reduced-motion: reduce` 时直接不启用（CSS 里也已把 ::after 关掉）。
 */
export function attachGlassSpecular(root = document) {
  if (typeof window === 'undefined') return () => {}
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return () => {}

  const onMove = (event) => {
    const target = event.target instanceof Element ? event.target.closest('.glass-specular') : null
    if (!target) return
    const { x, y } = specularSpot(target.getBoundingClientRect(), event.clientX, event.clientY)
    target.style.setProperty('--gx', `${x}px`)
    target.style.setProperty('--gy', `${y}px`)
  }

  root.addEventListener('pointermove', onMove, { passive: true })
  return () => root.removeEventListener('pointermove', onMove)
}
