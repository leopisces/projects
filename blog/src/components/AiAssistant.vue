<script setup>
/**
 * AI 助手（侧边抽屉）：
 * - 右下角浮动按钮打开；右侧抽屉里提问，流式回答；
 * - 可以把「当前笔记」整篇、粘贴 / 选中的片段、「检索全部笔记」的相关片段、
 *   以及「联网搜索」（Bing RSS，服务端代搜）的结果当上下文；
 * - 回答用 markdown.js 渲染成 HTML（html:false，安全）——不再裸奔 `**` / `- `；
 * - 对话缓存在 localStorage（`blog-ai-chat`），刷新 / 关抽屉不丢，点「清空对话」才清；
 * - 参考笔记给跳转链接、网页结果给外链；
 * - 请求走本地 /api/ai/chat（密钥在服务端 blog/.env），静态快照模式下会提示不可用；
 * - 访问密码：服务端配了 AI_ACCESS_PASSWORD 时面板先就是锁屏（输入密码 → /api/ai/auth 换令牌，
 *   存 localStorage['blog-ai-token']，请求带 Authorization: Bearer <token>），可随时「锁定」。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { fetchAiStatus, streamChat, unlockAi } from '../ai.js'
import {
  AI_MAX_QUOTE,
  AI_QUICK_PROMPTS,
  buildChatPayload,
  canAsk,
  clearStoredMessages,
  clearStoredToken,
  clipText,
  effectiveQuestion,
  loadStoredMessages,
  loadStoredToken,
  renderAnswerHtml,
  saveStoredMessages,
  saveStoredToken,
} from '../lib/ai.js'
import { buildDocHref } from '../lib/router.js'

const props = defineProps({
  /** 当前文章（不在文章页时为 null） */
  doc: { type: Object, default: null },
})

const open = ref(false)
const status = ref({ state: 'checking', model: '', passwordRequired: false })
const messages = ref([])
const question = ref('')
const quote = ref('')
const quoteOpen = ref(false)
const useCurrentNote = ref(true)
const searchNotes = ref(true)
const webSearch = ref(true)
const busy = ref(false)
const hint = ref('')
const pendingSelection = ref('')
const password = ref('')
const unlocking = ref(false)
const authError = ref('')
const bodyEl = ref(null)
const inputEl = ref(null)
const passwordEl = ref(null)
let controller = null
let hintTimer = null
let seq = 0

const hasDoc = computed(() => Boolean(props.doc && props.doc.slug))
const docSlug = computed(() => (useCurrentNote.value && hasDoc.value ? props.doc.slug : ''))
const statusLabel = computed(() => {
  if (status.value.state === 'ready') return status.value.model || 'deepseek-flash'
  if (status.value.state === 'locked') return '已锁定'
  if (status.value.state === 'nopass') return '未设访问密码'
  if (status.value.state === 'missing') return '未配置密钥'
  if (status.value.state === 'offline') return '需要本地服务'
  return '检查中'
})
const canLock = computed(() => status.value.state === 'ready' && status.value.passwordRequired)
const canSend = computed(
  () =>
    status.value.state === 'ready' &&
    !busy.value &&
    canAsk({
      question: question.value,
      quote: quote.value,
      docSlug: hasDoc.value ? props.doc.slug : '',
      useCurrentNote: useCurrentNote.value,
    }),
)

const scrollSignal = computed(() => {
  const list = messages.value
  const last = list[list.length - 1]
  return `${list.length}:${last ? last.content.length : 0}:${last && last.sources ? last.sources.length : 0}`
})

watch(scrollSignal, async () => {
  await nextTick()
  scrollToBottom()
})

/** 会话缓存：本地 localStorage（隐私模式下读写失败也不影响使用） */
function chatStorage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function persistChat() {
  saveStoredMessages(chatStorage(), messages.value)
}

watch(
  messages,
  () => {
    if (busy.value) return
    if (messages.value.some((m) => m.streaming)) return
    persistChat()
  },
  { deep: true },
)

/** 访问令牌：存 localStorage['blog-ai-token']（隐私模式下读写失败也不影响使用） */
function tokenStorage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function readToken() {
  return loadStoredToken(tokenStorage())
}

function restoreChat() {
  const stored = loadStoredMessages(chatStorage())
  if (stored.length === 0) return
  messages.value = stored.map((m) => ({ ...m, id: nextId(), streaming: false, error: '' }))
}

function scrollToBottom() {
  const el = bodyEl.value
  if (el) el.scrollTop = el.scrollHeight
}

function setHint(text) {
  hint.value = text
  if (hintTimer) clearTimeout(hintTimer)
  hintTimer = setTimeout(() => {
    hint.value = ''
    hintTimer = null
  }, 3200)
}

async function checkStatus() {
  status.value = await fetchAiStatus(readToken())
}

/** 锁屏提交：用访问密码换令牌（成功就存起来并刷新状态） */
async function unlock() {
  if (unlocking.value) return
  const pwd = password.value.trim()
  if (!pwd) {
    authError.value = '请输入访问密码'
    return
  }
  unlocking.value = true
  authError.value = ''
  const result = await unlockAi(pwd)
  unlocking.value = false
  if (!result.ok) {
    authError.value = result.error || '解锁失败，再试一次'
    return
  }
  saveStoredToken(tokenStorage(), result.token)
  password.value = ''
  await checkStatus()
  nextTick(() => {
    scrollToBottom()
    inputEl.value?.focus()
  })
}

/** 手动锁定：丢掉本机令牌，面板回到锁屏 */
function lock() {
  if (busy.value) stop()
  clearStoredToken(tokenStorage())
  password.value = ''
  authError.value = ''
  status.value = { ...status.value, state: 'locked', unlocked: false }
}

function readSelection() {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return ''
  const sel = window.getSelection()
  return sel ? String(sel).trim() : ''
}

/** 面板关着时留心正文里最近一次选中，打开面板就自动带进「引用片段」 */
function onSelectionChange() {
  if (open.value || busy.value) return
  const sel = typeof window !== 'undefined' && typeof window.getSelection === 'function' ? window.getSelection() : null
  if (!sel || sel.rangeCount === 0) return
  const text = String(sel).trim()
  if (text.length < 4) return
  const node = sel.anchorNode
  const el = node && node.nodeType === 1 ? node : node && node.parentElement
  if (!el || typeof el.closest !== 'function') return
  if (!el.closest('.markdown-body, .post-view')) return
  pendingSelection.value = clipText(text, AI_MAX_QUOTE)
}

function togglePanel() {
  if (open.value) {
    closePanel()
    return
  }
  open.value = true
  if (pendingSelection.value && !quote.value) {
    quote.value = pendingSelection.value
    quoteOpen.value = true
    setHint(`已带入刚选中的 ${quote.value.length} 字`)
  }
  pendingSelection.value = ''
  if (status.value.state === 'checking') checkStatus()
  else if (status.value.state === 'offline') checkStatus()
  nextTick(() => {
    scrollToBottom()
    if (status.value.state === 'locked') passwordEl.value?.focus()
    else inputEl.value?.focus()
  })
}

function closePanel() {
  open.value = false
}

function grabSelection() {
  const text = readSelection()
  if (!text) {
    setHint('先在正文里选中一段文字，再点「读取选中」')
    return
  }
  quote.value = clipText(text, AI_MAX_QUOTE)
  quoteOpen.value = true
  setHint(`已读取选中的 ${quote.value.length} 字`)
  nextTick(() => inputEl.value?.focus())
}

function clearQuote() {
  quote.value = ''
  quoteOpen.value = false
}

function toggleQuote() {
  quoteOpen.value = quote.value ? true : !quoteOpen.value
}

function useQuick(item) {
  question.value = item.prompt
  nextTick(() => inputEl.value?.focus())
}

function onKeydown(event) {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    send()
  }
}

const nextId = () => `ai-${++seq}`

async function send() {
  if (busy.value) return
  if (status.value.state === 'locked') {
    setHint('先输入访问密码解锁')
    return
  }
  if (status.value.state !== 'ready') {
    const hints = {
      missing: '还没配置密钥：在 blog/.env 写 DEEPSEEK_API_KEY',
      nopass: '还没设置访问密码：在 blog/.env 写 AI_ACCESS_PASSWORD=你的密码',
    }
    setHint(hints[status.value.state] || 'AI 助手需要本地服务（npm run dev / npm start）')
    return
  }
  const typed = question.value.trim()
  const quoteText = quote.value.trim()
  const slug = docSlug.value
  const effective = effectiveQuestion({
    question: typed,
    quote: quoteText,
    docSlug: hasDoc.value ? props.doc.slug : '',
    useCurrentNote: useCurrentNote.value,
  })
  if (!effective) {
    setHint('写个问题，或者选中 / 粘贴一段笔记再问')
    return
  }
  const history = messages.value.map((m) => ({ role: m.role, content: m.content, quote: m.quote || '', error: m.error }))
  const payload = buildChatPayload({
    question: effective,
    quote: quoteText,
    docSlug: slug,
    searchNotes: searchNotes.value,
    webSearch: webSearch.value,
    messages: history,
  })

  messages.value.push({ id: nextId(), role: 'user', content: typed || effective, quote: quoteText, sources: [], web: null, streaming: false, error: '' })
  messages.value.push({ id: nextId(), role: 'assistant', content: '', quote: '', sources: [], web: null, streaming: true, error: '' })
  const reply = messages.value[messages.value.length - 1]
  question.value = ''
  quote.value = ''
  quoteOpen.value = false
  hint.value = ''
  busy.value = true
  controller = new AbortController()
  try {
    const result = await streamChat(payload, {
      signal: controller.signal,
      token: readToken(),
      onSources: (data) => {
        reply.sources = Array.isArray(data.sources) ? data.sources : []
        reply.web = data.web || null
      },
      onDelta: (text) => {
        reply.content += text
      },
      onError: (message) => {
        reply.error = message
      },
    })
    if (result.aborted) {
      if (!reply.content) reply.content = '（已停止）'
    } else if (result.unauthorized) {
      clearStoredToken(tokenStorage())
      status.value = { ...status.value, state: 'locked', unlocked: false }
      authError.value = ''
      reply.error = '访问密码已失效，请重新输入'
    } else if (result.error) {
      if (!reply.error) reply.error = result.message || 'AI 回复出错了'
    } else if (!reply.content) {
      reply.error = reply.error || 'AI 没有返回内容，再试一次'
    }
  } finally {
    reply.streaming = false
    busy.value = false
    controller = null
    persistChat()
  }
}

function stop() {
  if (controller) controller.abort()
}

function clearChat() {
  if (busy.value) stop()
  messages.value = []
  hint.value = ''
  clearStoredMessages(chatStorage())
}

onMounted(() => {
  restoreChat()
  checkStatus()
  document.addEventListener('selectionchange', onSelectionChange)
})

onBeforeUnmount(() => {
  document.removeEventListener('selectionchange', onSelectionChange)
  if (controller) controller.abort()
  if (hintTimer) clearTimeout(hintTimer)
})
</script>

<template>
  <button
    class="ai-fab"
    :class="{ active: open }"
    type="button"
    aria-controls="ai-panel"
    :aria-expanded="open"
    aria-label="AI 助手"
    title="AI 助手：解答笔记里的问题"
    @click="togglePanel"
  >
    <svg class="ai-fab-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
      <path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" />
    </svg>
  </button>

  <aside
    id="ai-panel"
    class="ai-panel"
    :class="{ open }"
    role="dialog"
    aria-label="AI 助手"
    :aria-hidden="open ? 'false' : 'true'"
    :inert="!open"
    @keydown.esc="closePanel"
  >
    <header class="ai-head">
      <span class="ai-mark" aria-hidden="true">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
        </svg>
      </span>
      <h2 class="ai-title">AI 助手</h2>
      <span class="ai-status" :class="`ai-status-${status.state}`">
        <span class="ai-status-dot" aria-hidden="true" />
        {{ statusLabel }}
      </span>
      <button class="ai-close" type="button" aria-label="收起 AI 助手" @click="closePanel">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </header>

    <form v-if="status.state === 'locked'" class="ai-lock" @submit.prevent="unlock()">
      <span class="ai-lock-mark" aria-hidden="true">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <rect x="5" y="11" width="14" height="9" rx="1.5" />
          <path d="M8 11V8a4 4 0 018 0v3" />
          <path d="M12 15v2" />
        </svg>
      </span>
      <h3 class="ai-lock-title">输入访问密码</h3>
      <p class="ai-lock-text">AI 助手已加锁，输入访问密码后才能提问。</p>
      <div class="ai-lock-row">
        <input
          ref="passwordEl"
          v-model="password"
          class="ai-lock-input"
          type="password"
          name="ai-password"
          autocomplete="current-password"
          aria-label="访问密码"
          placeholder="访问密码"
        />
        <button class="ai-lock-submit" type="submit" :disabled="unlocking || !password.trim()">
          {{ unlocking ? '校验中…' : '解锁' }}
        </button>
      </div>
      <p v-if="authError" class="ai-lock-error" role="alert">{{ authError }}</p>
    </form>

    <template v-else>
    <div ref="bodyEl" class="ai-body">
      <p v-if="status.state === 'missing'" class="ai-banner">
        还没配置密钥：在 <code>blog/.env</code> 里写 <code>DEEPSEEK_API_KEY=...</code>（模板见 <code>.env.example</code>），保存后刷新即可。
      </p>
      <p v-else-if="status.state === 'nopass'" class="ai-banner">
        AI 助手已锁定：还没设置访问密码。在 <code>blog/.env</code> 里写 <code>AI_ACCESS_PASSWORD=你的密码</code>（保存即生效，不用重启），刷新后输入密码即可使用。
      </p>
      <p v-else-if="status.state === 'offline'" class="ai-banner">
        AI 助手需要本地服务（<code>npm run dev</code> / <code>npm start</code>）；静态快照模式下不可用。
      </p>

      <template v-if="messages.length === 0">
        <p class="ai-intro">
          <strong>把笔记里的内容交给我：</strong>选中正文里的一段话再打开我，或者把复制的内容粘到「引用片段」，我帮你<strong>总结</strong>、<strong>解释</strong>、<strong>出题</strong>，也能回答笔记里的问题。
        </p>
        <ul class="ai-intro-list">
          <li>在文章页提问时，默认带上《当前笔记》当上下文</li>
          <li>勾了「检索全部笔记」，我会先在你的 notes/ 里找相关片段</li>
          <li>勾了「联网搜索」，笔记里没有的内容我去网上查（并标明来源）</li>
          <li>回答下方会列出参考的笔记与网页，可直接点开</li>
        </ul>
      </template>

      <div v-for="msg in messages" :key="msg.id" class="ai-msg" :class="`ai-msg-${msg.role}`">
        <span class="ai-msg-role">{{ msg.role === 'user' ? '你' : 'AI' }}</span>
        <div class="ai-msg-main">
          <details v-if="msg.quote" class="ai-msg-quote">
            <summary>引用片段 · {{ msg.quote.length }} 字</summary>
            <p>{{ msg.quote }}</p>
          </details>
          <template v-if="msg.role === 'assistant'">
            <!-- 回答走 markdown.js 渲染（html:false，已转义原始 HTML），是全站第三个允许 v-html 的地方 -->
            <div v-if="msg.content" class="ai-msg-md ai-md markdown-body" v-html="renderAnswerHtml(msg.content)" />
            <p v-if="msg.streaming && !msg.content" class="ai-thinking">
              正在读你的笔记
              <span class="ai-dots" aria-hidden="true"><i /><i /><i /></span>
            </p>
            <span v-if="msg.streaming && msg.content" class="ai-caret" aria-hidden="true" />
          </template>
          <p v-else class="ai-msg-text">{{ msg.content }}</p>
          <p v-if="msg.error" class="ai-msg-error">{{ msg.error }}</p>
          <p v-if="msg.web" class="ai-web">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" />
            </svg>
            联网检索：{{ msg.web.query }} · {{ msg.web.count ? `${msg.web.count} 条结果` : '暂无结果' }}
          </p>
          <p v-if="msg.sources && msg.sources.length" class="ai-sources">
            <span>参考：</span>
            <a
              v-for="src in msg.sources"
              :key="src.url || src.slug"
              :href="src.url || buildDocHref(src.slug)"
              :target="src.url ? '_blank' : undefined"
              :rel="src.url ? 'noopener noreferrer' : undefined"
            >{{ src.title }}<span v-if="src.url" class="ai-src-web">网络</span></a>
          </p>
        </div>
      </div>
    </div>

    <form class="ai-composer" @submit.prevent="send()">
      <div class="ai-context">
        <label class="ai-check" :class="{ 'is-off': !hasDoc }">
          <input v-model="useCurrentNote" type="checkbox" :disabled="!hasDoc" />
          <span>当前笔记</span>
          <span v-if="hasDoc" class="ai-check-hint">{{ doc.title }}</span>
          <span v-else class="ai-check-hint">（不在文章页）</span>
        </label>
        <label class="ai-check">
          <input v-model="searchNotes" type="checkbox" />
          <span>检索全部笔记</span>
        </label>
        <label class="ai-check">
          <input v-model="webSearch" type="checkbox" />
          <span>联网搜索</span>
        </label>
      </div>

      <div class="ai-quote">
        <div class="ai-quote-head">
          <button class="ai-quote-toggle" type="button" :aria-expanded="quoteOpen || !!quote" @click="toggleQuote">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M10 7H6v5h4V9.5" />
              <path d="M19 7h-4v5h4V9.5" />
              <path d="M10 12c0 2.5-1.4 4-4 4.5M19 12c0 2.5-1.4 4-4 4.5" />
            </svg>
            引用片段{{ quote ? ` · ${quote.length} 字` : '（可选）' }}
          </button>
          <button v-if="quote" class="ai-quote-grab" type="button" @click="clearQuote">清空</button>
          <button class="ai-quote-grab" type="button" @click="grabSelection">读取选中</button>
        </div>
        <textarea
          v-if="quoteOpen || quote"
          v-model="quote"
          class="ai-quote-input"
          rows="3"
          aria-label="引用笔记片段"
          placeholder="粘贴一段笔记，我会基于它来回答 / 总结…"
        />
      </div>

      <div class="ai-chips">
        <button v-for="item in AI_QUICK_PROMPTS" :key="item.label" class="ai-chip" type="button" @click="useQuick(item)">
          {{ item.label }}
        </button>
      </div>

      <div class="ai-input-row">
        <textarea
          ref="inputEl"
          v-model="question"
          class="ai-input"
          rows="2"
          aria-label="向 AI 助手提问"
          placeholder="问点什么，比如：帮我总结这段 / 这里的业务逻辑是什么"
          @keydown="onKeydown"
        />
        <button v-if="!busy" class="ai-send" type="submit" :disabled="!canSend">发送</button>
        <button v-else class="ai-send ai-stop" type="button" @click="stop">停止</button>
      </div>
      <p v-if="hint" class="ai-hint-line" role="status">{{ hint }}</p>
      <div class="ai-foot">
        <span class="ai-hint">Ctrl + Enter 发送</span>
        <button v-if="canLock" class="ai-clear ai-lock-now" type="button" @click="lock">锁定</button>
        <button v-if="messages.length" class="ai-clear" type="button" @click="clearChat">清空对话</button>
      </div>
    </form>
    </template>
  </aside>
</template>
