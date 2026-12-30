/**
 * 小恐龙的「勿扰模式」：右下角一枚勿扰图标一点，小恐龙就只在右下角那一小块地方活动，
 * 不再跑到正文上乱晃；再点一下放它们回整个可视窗口。
 * 纯数据 + 纯函数（活动区边界 / localStorage 读写 / 广播事件），node:test 直接测。
 */

/** localStorage 里的键（跟 blog-theme / blog-ai-chat 一个路子） */
export const PET_DND_KEY = 'blog-pet-dnd'
/** 切换后广播的事件名（`detail: { on }`，PetDino 听它搬家） */
export const PET_DND_EVENT = 'pet:dnd'

/**
 * 勿扰时小恐龙的活动区：屏幕右下角一小块 —— 宽 236 / 高 160，
 * 右边让开 96px（右下角那列浮动按钮：回到顶部 26+38、AI 26+38、勿扰 26+38 都在那一条上）、下边留 18px。
 */
export const PET_DND_ZONE = { width: 236, height: 160, right: 96, bottom: 18 }

/** 勿扰开着没有（按钮改它 + 广播事件；PetDino 每帧读它决定用哪套活动区） */
export const petDnd = { on: false }

/**
 * 勿扰活动区：屏幕右下角那一小块，返回小恐龙左上角的可用范围（跟 pet.js 的 viewportBounds 一个形状）。
 * 小窗口也不会跑出屏幕：左 / 上边至少留 4px，右 / 下边至少留 20px 给浮动按钮。
 */
export function dndBounds(width, height, petW = 22, petH = 24) {
  const rightEdge = Math.max(petW + 20, width - PET_DND_ZONE.right)
  const bottomEdge = Math.max(petH + 20, height - PET_DND_ZONE.bottom)
  const left = Math.max(4, rightEdge - PET_DND_ZONE.width)
  const top = Math.max(4, bottomEdge - PET_DND_ZONE.height)
  return {
    left,
    top,
    right: Math.max(left, rightEdge - petW),
    bottom: Math.max(top, bottomEdge - petH),
  }
}

/** 小恐龙（左上角 x, y）是不是在活动区里（含边界） */
export function isInsideBounds(x, y, bounds) {
  return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom
}

/** 读回「勿扰」开关（键 blog-pet-dnd）；没存 / 坏数据 / 读不了都算关 */
export function readPetDnd(storage) {
  try {
    if (!storage || typeof storage.getItem !== 'function') return false
    return storage.getItem(PET_DND_KEY) === '1'
  } catch {
    return false
  }
}

/** 记住「勿扰」开关（关着就把键删掉）；写不了（隐私模式 / 配额满）返回 false，不影响这次生效 */
export function storePetDnd(storage, on) {
  try {
    if (!storage || typeof storage.setItem !== 'function') return false
    if (on) storage.setItem(PET_DND_KEY, '1')
    else if (typeof storage.removeItem === 'function') storage.removeItem(PET_DND_KEY)
    else storage.setItem(PET_DND_KEY, '0')
    return true
  } catch {
    return false
  }
}

/** 设置勿扰开关：改共享状态 + 往 target（一般传 window）广播 pet:dnd，返回现在开着没有 */
export function setPetDnd(on, target = null) {
  petDnd.on = Boolean(on)
  if (target && typeof target.dispatchEvent === 'function') {
    target.dispatchEvent(new CustomEvent(PET_DND_EVENT, { detail: { on: petDnd.on } }))
  }
  return petDnd.on
}
