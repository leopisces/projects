/**
 * 手机访问识别 + 小恐龙只数：**手机访问只放 1 只**，桌面还是 3 只。
 * 纯数据 + 纯函数，node:test 直接测。
 *
 * 判定顺序（任一命中就算手机访问）：
 * 1. UA 里有手机特征词（Android / iPhone / iPad / HarmonyOS / Mobile …）
 * 2. iPadOS 13+ 的 Safari 报自己是 Macintosh → 靠触点数（maxTouchPoints > 1）认出来
 * 3. 视口窄到手机宽度（≤ 720px，跟 styles.css 的窄屏断点同一条线）
 */

/** 手机 / 平板 UA 的特征词（macOS 上的 Safari 不含 Mobile，不会误判） */
export const MOBILE_UA_RE =
  /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Windows Phone|HarmonyOS|OpenHarmony|Mobile/i

/** 窄到这个宽度也算手机访问（与 styles.css 的 @media (max-width: 720px) 对齐） */
export const MOBILE_MAX_WIDTH = 720

/** 桌面养几只 / 手机限几只 */
export const PET_COUNT_DESKTOP = 3
export const PET_COUNT_MOBILE = 1

/** 这次访问算不算手机：env = { userAgent, viewportWidth, maxTouchPoints }，缺字段就不靠它判 */
export function isMobileDevice(env = {}) {
  const info = env && typeof env === 'object' ? env : {}
  const ua = String(info.userAgent || '')
  if (ua && MOBILE_UA_RE.test(ua)) return true
  // iPadOS 13+ 的 Safari 伪装成 Mac，靠触点数认出来（Mac 没有触点）
  if (/Macintosh/i.test(ua) && Number(info.maxTouchPoints) > 1) return true
  const width = Number(info.viewportWidth) || 0
  return width > 0 && width <= MOBILE_MAX_WIDTH
}

/** 小恐龙只数：勿扰（点过「勿扰」）→ 0 只（一只都不显示）；手机访问 1 只；桌面 3 只 */
export function petCountFor(mobile, hidden = false) {
  if (hidden) return 0
  return mobile ? PET_COUNT_MOBILE : PET_COUNT_DESKTOP
}

/** 从 window / navigator 取判断要用的三个值（取不到的给空值，不抛错） */
export function readDeviceEnv(win = typeof window === 'undefined' ? null : window) {
  if (!win || typeof win !== 'object') return {}
  const nav = win.navigator || {}
  return {
    userAgent: String(nav.userAgent || ''),
    maxTouchPoints: Number(nav.maxTouchPoints) || 0,
    viewportWidth: Number(win.innerWidth) || 0,
  }
}
