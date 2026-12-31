/**
 * 小恐龙的「勿扰」：右下角一枚带斜杠的铃铛图标一点，小恐龙就**直接不显示**（不再出现在页面上）；
 * 再点一下放它们回整个可视窗口。
 * 纯数据 + 纯函数（开关 / localStorage 读写 / 广播事件），node:test 直接测。
 */

/** localStorage 里的键（跟 blog-theme / blog-ai-chat 一个路子） */
export const PET_DND_KEY = 'blog-pet-dnd'
/** 切换后广播的事件名（`detail: { on }`，App 听它决定放不放小恐龙） */
export const PET_DND_EVENT = 'pet:dnd'

/** 勿扰开着没有（按钮改它 + 广播事件；App 的 dndOn 跟它走，开着就不渲染 <PetDino>） */
export const petDnd = { on: false }

/** 浏览器 localStorage（没有 window / 隐私模式读不了时给 null，不抛错） */
export function browserStorage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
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
