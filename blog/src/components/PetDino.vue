<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { DINO_COLS, DINO_PATHS, DINO_ROWS } from '../lib/dino.js'
import { centroid, isHuddled, joinPack, leavePack, nearestMate, nextPetId, pack, packState } from '../lib/pet-group.js'
import { clampToBounds, pickWanderTarget, stepToward, viewportBounds } from '../lib/pet.js'
import { dndBounds, petDnd } from '../lib/pet-zone.js'

/**
 * 宠物小恐龙：Google Chrome 离线那只像素 T-Rex 的像素风复刻（22×24 点阵，照参考图逐格扒的，见 lib/dino.js）。
 * - 可以养好几只（App 挂了 3 只）：props `start` 起始横向位置 / `tone` 配色（空 = 淡墨灰）/ `delay` 起步延迟 /
 *   `pace` 快慢倍率 / `rest` 减弱动效时往左让开的像素；每只各自走路、受惊、钻洞、说话。
 * - 尺寸 22×24（1px/格点阵，正好 1:1）；fixed 层 z-index 18：正文之上、顶栏之下。
 * - 可以在**整个可视窗口**里溜达（viewportBounds：顶边让开吸顶栏 84px，左右下留余量）。
 * - 开了「勿扰」（右下角那枚图标，`pet:dnd` 事件）→ 活动区换成右下角那一小块（lib/pet-zone.js 的 dndBounds），
 *   手头的事（钻洞 / 密谋）都放下，往角落里跑；关掉就放回整个窗口。
 * - 动作：平时慢慢溜达（speed 10~20，腿也慢慢迈）；一被鼠标盯上 / 点到才加速窜（speed 120，步频跟着变快）；
 *   小短手一直上下挥（跑起来更快），下颚每 2.4s 啃一下（张嘴 1px）；
 *   两条腿两帧交替（`frame-a` / `frame-b`）、转身镜像、偶尔自己蹦一下。
 * - 互动：点它 → 跳一下 + 叫一声（嗷呜~ / 咔咔~ / 嗷!）；**鼠标朝它移动**（170px 内越靠越近）或贴太近（70px 内）
 *   → 受惊往反方向窜一小段（80~150px，speed 230，冷却 2.2 秒，不是一直跑）；悬停变深色。
 * - 钻洞（别太频繁 + 慢动作 + 有细节）：开局先等 25~55s 冷却，之后每歇够一次只有 12% 概率钻，钻完再冷却 45~90s；
 *   五个阶段：`dig` 原地刨土（腿使劲蹬 `gait += dt*7` + 身体抖 + 顿一顿 + 泥点甩三阵，0.55s）→
 *   `in` 慢慢沉进洞里（0.72s）→ `hidden` 洞里待 0.55s → `out` 从远处洞**使劲往上蹬**升上来（中间顿一下，0.72s）→
 *   `settle` 甩甩土、洞口合上（0.42s）。
 *   洞口 `pet-hole` 椭圆、泥点 `pet-dirt`（6 颗小方渣按 `--dx/--dy` 四散）。
 *   控制台 `window.dispatchEvent(new CustomEvent('pet:burrow'))` 可以手动叫它钻一次。
 * - 三只之间的社交（`lib/pet-group.js` 共享成员表）：
 *   碰面（42px 内）→ 停下来面向对方、蹦一下、打个招呼（嗨~ / 嗷? / 哟~…，各自 6~11s 冷却）；
 *   三只凑一块儿（两两 ≤ 84px）→ **密谋** 2.6s（站住看向彼此、嘟囔「密谋中… / 嘘… / 小声点～」，偶尔蹦一下），
 *   散会各跑各的；全组 26s 才会再密谋一次；平时挑落点有 35% 概率往同伴那边凑（不然碰不上）；
 *   控制台 `window.dispatchEvent(new CustomEvent('pet:rally'))` 一声令下三只往彼此靠拢。
 * - 减弱动效：不跑（CSS 把它放在右下角待着）。
 * - 逐帧只改 DOM 的 transform / class，不走 Vue 响应式；卸载时停掉 rAF。
 */
const props = defineProps({
  /** 起始横向位置（0~1 占视口宽度的比例） */
  start: { type: Number, default: 0.62 },
  /** 配色：'' = 淡墨灰；'blue' / 'ochre' / 'rose' … → 用对应色签 */
  tone: { type: String, default: '' },
  /** 起步前多歇几秒（错开几只的节奏） */
  delay: { type: Number, default: 0 },
  /** 快慢倍率（0.9 慢一点 / 1.15 快一点） */
  pace: { type: Number, default: 1 },
  /** 减弱动效时蹲右下角，往左让开多少 px（多只别叠一起） */
  rest: { type: Number, default: 0 },
})

const DINO_W = 22
const DINO_H = 24
const LINES = ['嗷呜~', '咔哒咔哒~', '嗷!']
const SCARED_LINES = ['嗷!']
const GREET_LINES = ['嗨~', '嗷?', '哟~', '你也在这儿~', '嗷呜~']
const CONSPIRE_LINES = ['密谋中…', '嘘…', '小声点～', '嗯嗯…']
/** 碰面打招呼：离这么近就打个招呼（px） */
const GREET_DIST = 42
/** 三只凑一块儿（两两距离都 ≤ 这个）就开始密谋（px） */
const CONSPIRE_RADIUS = 84
/** 密谋持续多久 / 全组隔多久才会再密谋一次（ms） */
const CONSPIRE_MS = 2600
const CONSPIRE_COOLDOWN = 26000
/** 贴这么近就别管方向了，直接跑（px） */
const NEAR_RADIUS = 70
/** 鼠标在这圈里并且越靠越近 → 它先跑了（px） */
const ALERT_RADIUS = 170
/** 钻洞：钻下去 / 冒出来各 0.26s，洞里待 0.28s */
const DIG_TIME = 0.55
const IN_TIME = 0.72
const HIDDEN_TIME = 0.55
const OUT_TIME = 0.72
const SETTLE_TIME = 0.42
const HOLE_W = 26
const HOLE_H = 9

const dinoRef = ref(null)
const innerRef = ref(null)
const holeRef = ref(null)
const dirtRef = ref(null)
const bubble = ref('')
let raf = 0
let bubbleTimer = null
let started = false
const pointer = { x: -9999, y: -9999, vx: 0, vy: 0, seen: false }
/** 群聊成员：位置每帧报给同伴（打招呼 / 密谋用） */
const me = { id: nextPetId(), x: 0, y: 0, hidden: false, conspireUntil: 0 }

const state = {
  x: 0,
  y: 0,
  facing: 1,
  target: null,
  idle: 1.4,
  speed: 15,
  hop: 0,
  gait: 0,
  last: 0,
  walking: false,
  phase: 0,
  fleeCooldown: 0,
  sink: 0,
  hidden: false,
  burrow: null,
  /** 钻洞冷却（秒）：平时慢慢走不轻易钻 */
  burrowCooldown: 25 + Math.random() * 30,
  /** 打招呼冷却（秒） / 这次密谋有没有嘟囔过 */
  greetCooldown: 2 + Math.random() * 3,
  conspireSaid: false,
}

function pick(list) {
  return list[Math.floor(Math.random() * list.length)]
}

function say(text, ms = 900) {
  bubble.value = text
  if (bubbleTimer) clearTimeout(bubbleTimer)
  bubbleTimer = setTimeout(() => {
    bubble.value = ''
    bubbleTimer = null
  }, ms)
}

/** 洞口：在脚下把椭圆拉出来；hideHole 把它收回去（CSS 有过渡） */
function showHole(x, y) {
  const el = holeRef.value
  if (!el) return
  el.style.transform = `translate3d(${(x + DINO_W / 2 - HOLE_W / 2).toFixed(1)}px, ${(y + DINO_H - HOLE_H + 1).toFixed(1)}px, 0) scaleX(1)`
  el.classList.add('on')
}

function hideHole() {
  const el = holeRef.value
  if (!el) return
  el.classList.remove('on')
}

/** 受惊 / 被点：只往反方向窜一小段（80~150px，撞到边界就掉头），不跑遍全屏 */
function dashTarget(dir) {
  const b = bounds()
  const span = 80 + Math.random() * 70
  let tx = Math.min(b.right, Math.max(b.left, state.x + dir * span))
  if (Math.abs(tx - state.x) < 36) {
    tx = Math.min(b.right, Math.max(b.left, state.x - dir * span))
  }
  // y 也夹一下：勿扰时人可能还在区外，别停在区外不动
  return clampToBounds(tx, state.y, b)
}

/** 刨土：脚下甩出 6 颗小泥渣（CSS 动画按 --dx/--dy 四散，重新加 .on 就重放） */
function puffDirt(x, y) {
  const el = dirtRef.value
  if (!el) return
  el.style.transform = `translate3d(${(x + DINO_W / 2).toFixed(1)}px, ${(y + DINO_H - 2).toFixed(1)}px, 0)`
  el.classList.remove('on')
  void el.offsetWidth
  el.classList.add('on')
}

/** 开始钻洞：先在原地刨土 → 沉下去 → 洞里待一会儿 → 从远处冒出来 → 甩土收洞 */
function startBurrow() {
  if (state.burrow) return
  const b = bounds()
  const farRight = state.x < (b.left + b.right) / 2
  const toX = farRight
    ? Math.min(b.right, state.x + 260 + Math.random() * Math.max(0, b.right - state.x - 260))
    : Math.max(b.left, state.x - 260 - Math.random() * Math.max(0, state.x - b.left - 260))
  state.walking = false
  state.target = null
  state.burrowCooldown = 45 + Math.random() * 45
  state.burrow = {
    stage: 'dig',
    t: 0,
    puffs: 0,
    from: { x: state.x, y: state.y },
    to: { x: toX, y: b.top + Math.random() * (b.bottom - b.top) },
  }
  puffDirt(state.x, state.y)
}

/** 集合点：三只各自按 id 错开 26px 站到集合点附近（别叠在同一点上） */
function rallySpot() {
  const point = packState.rallyPoint
  if (!point) return null
  const idx = Number(String(me.id).replace('pet-', '')) || 1
  return clampToBounds(point.x - DINO_W / 2 + (idx - 2) * 26, point.y - DINO_H / 2, bounds())
}

/** 集合令：三只朝同一个集合点靠拢，聚齐了就会打招呼 + 密谋（控制台 / 测试 `dispatchEvent(new CustomEvent('pet:rally'))`） */
function onRally() {
  if (state.burrow) return
  const nowMs = performance.now()
  if (!packState.rallyPoint || nowMs - packState.rallyAt > 400) {
    packState.rallyPoint = centroid(pack)
    packState.rallyAt = nowMs
  }
  packState.rallyUntil = nowMs + 9000
  const spot = rallySpot()
  if (!spot) return
  state.target = spot
  state.speed = 150 * props.pace
  me.conspireUntil = 0
  state.conspireSaid = false
  state.idle = 0
  state.greetCooldown = 0
  state.fleeCooldown = 0
}

/** 勿扰开关切换（window 上的 `pet:dnd`）：开 → 手头的事都放下，跑进右下角那块地方；关 → 放回整个窗口 */
function onZoneChange(event) {
  const on = Boolean(event && event.detail && event.detail.on)
  me.conspireUntil = 0
  state.conspireSaid = false
  if (state.burrow) {
    // 钻到一半切换：先把洞收了、站回原地，再按新的活动区走
    state.burrow = null
    state.hidden = false
    state.sink = 0
    hideHole()
  }
  const b = bounds()
  if (on) {
    state.target = pickWanderTarget(Math.random, b, { x: state.x, y: state.y }, 60)
    state.speed = 260 * props.pace
    state.walking = true
    state.idle = 0
    state.fleeCooldown = 0.8
  } else {
    state.target = pickWanderTarget(Math.random, b, { x: state.x, y: state.y }, 200)
    state.speed = (10 + Math.random() * 10) * props.pace
    state.idle = 0.6 + Math.random() * 1.2
  }
}

function onPointerMove(event) {
  if (pointer.seen) {
    pointer.vx = event.clientX - pointer.x
    pointer.vy = event.clientY - pointer.y
  }
  pointer.x = event.clientX
  pointer.y = event.clientY
  pointer.seen = true
}

function reduced() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** 活动区：平时整个可视窗口（lib/pet.js 的 viewportBounds）；勿扰时只剩右下角一小块（lib/pet-zone.js 的 dndBounds） */
function bounds() {
  if (petDnd.on) return dndBounds(window.innerWidth, window.innerHeight, DINO_W, DINO_H)
  return viewportBounds(window.innerWidth, window.innerHeight, DINO_W, DINO_H)
}

function render() {
  const el = dinoRef.value
  const inner = innerRef.value
  if (!el || !inner) return
  const lift = Math.sin(Math.min(1, Math.max(0, state.hop)) * Math.PI) * 22
  // 跑动时身体轻轻颠一下（两帧各颠 1px，看着像踩地）
  const bob = state.walking ? 1 : 0
  const sink = state.sink || 0
  el.style.transform = `translate3d(${state.x.toFixed(1)}px, ${(state.y - lift - bob + sink).toFixed(1)}px, 0)`
  // 点阵本身朝右：往左跑就镜像
  inner.style.transform = `scaleX(${state.facing < 0 ? -1 : 1})`
  el.classList.toggle('walking', state.walking)
  el.classList.toggle('frame-a', state.walking && state.phase === 0)
  el.classList.toggle('frame-b', state.walking && state.phase === 1)
  el.classList.toggle('hidden', state.hidden)
}

function tick(now) {
  raf = requestAnimationFrame(tick)
  const dt = Math.min(0.06, (now - state.last) / 1000 || 0)
  state.last = now
  if (state.hop > 0) state.hop = Math.max(0, state.hop - dt * 2.4)
  if (state.fleeCooldown > 0) state.fleeCooldown = Math.max(0, state.fleeCooldown - dt)
  if (state.burrowCooldown > 0) state.burrowCooldown = Math.max(0, state.burrowCooldown - dt)

  // 钻洞五段：dig 刨土 → in 慢慢沉下去 → hidden 洞里待着 → out 从远处慢慢升上来 → settle 甩土收洞
  if (state.burrow) {
    const b = state.burrow
    b.t += dt
    if (b.stage === 'dig') {
      // 原地刨土：腿使劲蹬（两帧快切）+ 身体左右抖 + 往下一顿一顿 + 泥点甩三阵
      state.walking = true
      state.gait += dt * 7
      state.phase = Math.floor(state.gait) % 2
      state.x = b.from.x + Math.sin(b.t * 42) * 1.6
      state.y = b.from.y
      state.sink = Math.abs(Math.sin(b.t * 9)) * 1.5
      showHole(b.from.x, b.from.y)
      if (b.puffs < 3 && b.t >= 0.17 * (b.puffs + 1)) {
        b.puffs += 1
        puffDirt(b.from.x, b.from.y)
      }
      if (b.t >= DIG_TIME) {
        b.stage = 'in'
        b.t = 0
        state.walking = false
        state.x = b.from.x
        state.sink = 0
        puffDirt(b.from.x, b.from.y)
      }
    } else if (b.stage === 'in') {
      // 慢慢沉进洞里（越沉越快，像滑下去）
      const k = Math.min(1, b.t / IN_TIME)
      state.x = b.from.x
      state.y = b.from.y
      state.sink = k * k * (DINO_H + 4)
      showHole(b.from.x, b.from.y)
      if (k >= 1) {
        b.stage = 'hidden'
        b.t = 0
        state.hidden = true
        hideHole()
      }
    } else if (b.stage === 'hidden') {
      if (b.t >= HIDDEN_TIME) {
        b.stage = 'out'
        b.t = 0
        state.hidden = false
        state.x = b.to.x
        state.y = b.to.y
        state.facing = -state.facing
        puffDirt(b.to.x, b.to.y)
      }
    } else if (b.stage === 'out') {
      // 从另一个洞使劲往上蹬：腿也蹬（两帧快切），升到一半顿一下再接着出来
      const k = Math.min(1, b.t / OUT_TIME)
      state.walking = true
      state.gait += dt * 6
      state.phase = Math.floor(state.gait) % 2
      const eased =
        k < 0.45 ? (k / 0.45) * 0.42 : k < 0.62 ? 0.42 : 0.42 + ((k - 0.62) / 0.38) * 0.58
      state.x = b.to.x
      state.y = b.to.y
      state.sink = (1 - eased) * (DINO_H + 4)
      showHole(b.to.x, b.to.y)
      if (k >= 1) {
        b.stage = 'settle'
        b.t = 0
        state.walking = false
        state.sink = 0
        hideHole()
      }
    } else {
      // 甩甩身上的土，洞合上
      const k = Math.min(1, b.t / SETTLE_TIME)
      state.walking = false
      state.x = b.to.x + Math.sin(b.t * 46) * 1.2 * (1 - k)
      state.y = b.to.y
      if (k >= 1) {
        state.x = b.to.x
        state.burrow = null
        state.idle = 0.6 + Math.random() * 1.2
      }
    }
    render()
    return
  }

  // 先跟同伴报到：我现在在哪（打招呼 / 密谋都看这个）
  me.x = state.x + DINO_W / 2
  me.y = state.y + DINO_H / 2
  me.hidden = state.hidden

  // 密谋中：站住看向同伴、嘟囔一句、偶尔蹦一下；时间到就散会各跑各的
  if (me.conspireUntil) {
    if (now < me.conspireUntil) {
      state.target = null
      state.walking = false
      if (!state.conspireSaid) {
        state.conspireSaid = true
        say(pick(CONSPIRE_LINES), 1300)
      }
      const center = centroid(pack)
      if (center) state.facing = center.x >= me.x ? 1 : -1
      if (state.hop === 0 && Math.random() < 0.006) state.hop = 1
      render()
      return
    }
    me.conspireUntil = 0
    state.conspireSaid = false
    const center = centroid(pack) || { x: me.x, y: me.y }
    state.target = dashTarget(center.x >= me.x ? -1 : 1)
    state.speed = 120 * props.pace
    state.fleeCooldown = 1.4
    state.idle = 0.4
  }

  // 社交：碰到同伴 → 停下来面向它、蹦一下、打个招呼（各自有冷却）
  if (state.greetCooldown > 0) state.greetCooldown = Math.max(0, state.greetCooldown - dt)
  if (state.greetCooldown === 0 && state.hop === 0) {
    const near = nearestMate(me, pack)
    if (near && near.dist < GREET_DIST) {
      state.target = null
      state.walking = false
      state.facing = near.mate.x >= me.x ? 1 : -1
      state.greetCooldown = 6 + Math.random() * 5
      state.hop = 1
      state.idle = 1.6
      say(pick(GREET_LINES), 1000)
    }
  }

  // 互动：鼠标朝它过来（越靠越近）或贴太近 → 受惊往反方向撒腿就跑（冷却 2.2 秒）
  if (pointer.seen && state.fleeCooldown === 0) {
    const cx = state.x + DINO_W / 2
    const cy = state.y + DINO_H / 2
    const dx = cx - pointer.x
    const dy = cy - pointer.y
    const dist = Math.hypot(dx, dy)
    // 鼠标这次移动的方向是不是指向小恐龙（速度矢量与「鼠标→恐龙」同向）
    const approaching = pointer.vx * dx + pointer.vy * dy > 0 && Math.hypot(pointer.vx, pointer.vy) > 1
    if (dist < NEAR_RADIUS || (dist < ALERT_RADIUS && approaching)) {
      state.target = dashTarget(pointer.x < cx ? 1 : -1)
      state.speed = 120 * props.pace
      state.fleeCooldown = 2.2
      if (Math.random() < 0.6) say(pick(SCARED_LINES), 700)
    }
  }

  if (state.target) {
    const next = stepToward(state, state.target, state.speed, dt)
    state.x = next.x
    state.y = next.y
    state.facing = next.facing
    state.walking = !next.arrived
    // 步频跟着速度：speed 42→~0.5 步/秒，speed 180→~2.2 步/秒
    state.gait += dt * (state.speed / 12)
    state.phase = Math.floor(state.gait) % 2
    if (next.arrived) {
      state.target = null
      state.walking = false
      state.idle = 0.9 + Math.random() * 2.4
    }
  } else {
    state.idle -= dt
    if (state.idle <= 0) {
      // 歇够了：冷却好了才有 12% 概率挖个洞钻走（不常钻），其余接着慢慢溜达
      if (state.burrowCooldown === 0 && Math.random() < 0.12) {
        startBurrow()
        render()
        return
      }
      // 集合令期间：先回集合点（打个招呼后还会再聚回来，聚齐了就密谋）
      const rally = now < packState.rallyUntil ? rallySpot() : null
      if (rally) {
        state.target = rally
      } else if (pack.filter((m) => m !== me && !m.hidden).length > 0 && Math.random() < 0.35) {
        // 35% 概率往同伴那边凑（凑近了才会打招呼 / 密谋），其余随机溜达
        const mates = pack.filter((m) => m !== me && !m.hidden)
        const buddy = pick(mates)
        state.target = clampToBounds(
          buddy.x - DINO_W / 2 + (Math.random() * 60 - 30),
          buddy.y - DINO_H / 2 + (Math.random() * 44 - 22),
          bounds(),
        )
      } else {
        state.target = pickWanderTarget(Math.random, bounds(), { x: state.x, y: state.y }, 120)
      }
      // 平时慢慢走（speed 10~20）
      state.speed = (10 + Math.random() * 10) * props.pace
    } else if (state.hop === 0 && Math.random() < 0.01) {
      state.hop = 1
    }
  }

  // 三只凑一块儿（两两 ≤ 84px）→ 密谋一下（全组 26s 才会再来一次）
  if (!me.conspireUntil && pack.length >= 3) {
    if (now - packState.lastConspireAt > CONSPIRE_COOLDOWN && isHuddled(pack, CONSPIRE_RADIUS, 3)) {
      packState.lastConspireAt = now
      for (const m of pack) m.conspireUntil = now + CONSPIRE_MS
    }
  }
  render()
}

/** 点它 → 跳一下 + 叫一声，然后立刻加速跑开 */
function onDinoClick() {
  state.hop = 1
  say(pick(LINES), 900)
  const cx = state.x + DINO_W / 2
  const dir = pointer.seen && pointer.x < cx ? 1 : -1
  state.target = dashTarget(dir)
  state.speed = 120 * props.pace
  state.fleeCooldown = 2.2
}

function onResize() {
  const b = bounds()
  state.x = Math.min(b.right, Math.max(b.left, state.x))
  state.y = Math.min(b.bottom, Math.max(b.top, state.y))
  render()
}

onMounted(() => {
  if (reduced() || typeof requestAnimationFrame !== 'function') return
  const b = bounds()
  state.x = Math.min(b.right, Math.max(b.left, window.innerWidth * props.start))
  state.y = b.top + Math.random() * (b.bottom - b.top)
  state.idle = 1.4 + props.delay
  state.last = performance.now()
  started = true
  window.addEventListener('resize', onResize)
  window.addEventListener('pointermove', onPointerMove, { passive: true })
  window.addEventListener('pet:burrow', startBurrow)
  window.addEventListener('pet:rally', onRally)
  window.addEventListener('pet:dnd', onZoneChange)
  me.x = state.x + DINO_W / 2
  me.y = state.y + DINO_H / 2
  joinPack(me)
  render()
  raf = requestAnimationFrame(tick)
})

onBeforeUnmount(() => {
  if (!started) return
  cancelAnimationFrame(raf)
  window.removeEventListener('resize', onResize)
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pet:burrow', startBurrow)
  window.removeEventListener('pet:rally', onRally)
  window.removeEventListener('pet:dnd', onZoneChange)
  leavePack(me)
  if (bubbleTimer) clearTimeout(bubbleTimer)
})
</script>

<template>
  <div class="pet-layer" aria-hidden="true" :style="{ '--pet-rest': rest + 'px' }">
    <!-- 洞口：钻进去 / 钻出来时在脚下拉出来 -->
    <span ref="holeRef" class="pet-hole" />
    <!-- 刨土甩出来的 6 颗泥渣 -->
    <span ref="dirtRef" class="pet-dirt">
      <i class="dirt d1" /><i class="dirt d2" /><i class="dirt d3" />
      <i class="dirt d4" /><i class="dirt d5" /><i class="dirt d6" />
    </span>
    <div
      ref="dinoRef"
      class="pet-dino"
      :class="[tone ? `tone-${tone}` : '']"
      role="img"
      aria-label="在页面上跑来跑去的小恐龙（点它一下会跳）"
      @click="onDinoClick"
    >
      <div ref="innerRef" class="pet-dino-inner">
        <svg
          class="pet-dino-svg"
          :viewBox="`0 0 ${DINO_COLS} ${DINO_ROWS}`"
          shape-rendering="crispEdges"
          aria-hidden="true"
        >
          <ellipse class="dino-shadow" cx="11" cy="23.4" rx="7.5" ry="1" />
          <path class="dino-body" :d="DINO_PATHS.body" />
          <path class="dino-jaw" :d="DINO_PATHS.jaw" />
          <path class="dino-arm" :d="DINO_PATHS.arm" />
          <path class="dino-legs-stand" :d="DINO_PATHS.stand" />
          <path class="dino-legs-a" :d="DINO_PATHS.runA" />
          <path class="dino-legs-b" :d="DINO_PATHS.runB" />
        </svg>
      </div>
      <span v-if="bubble" class="pet-bubble">{{ bubble }}</span>
    </div>
  </div>
</template>
