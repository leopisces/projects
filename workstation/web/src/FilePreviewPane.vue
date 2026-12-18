<template>
  <div class="file-preview-pane">
    <div class="files-head preview-head">
      <Icon name="file" :size="13" />
      <span class="preview-path" :title="relPath">{{ relPath }}</span>
      <span v-if="!loading && !error && !data.binary && !editing" class="file-size">{{ sizeText }}</span>
      <span v-if="editing" class="edit-flag" :class="{ dirty }" :title="dirty ? '有未保存的修改' : '没有修改'">
        <i class="edit-dot"></i>{{ dirty ? '未保存' : '编辑中' }}
      </span>
      <template v-if="editing">
        <button
          class="btn tiny primary"
          :disabled="saving || !dirty"
          title="保存（Ctrl + S）"
          @click="saveEdit"
        >
          <Icon name="check" :size="11" />{{ saving ? '保存中…' : '保存' }}
        </button>
        <button class="btn tiny" title="放弃修改并退出编辑（Esc）" @click="cancelEdit">取消</button>
      </template>
      <template v-else>
        <button v-if="canEdit" class="btn tiny" title="编辑这个文件（保存写回磁盘）" @click="enterEdit">
          <Icon name="edit" :size="11" />编辑
        </button>
        <button class="btn tiny" title="复制完整路径" @click="copyPath">复制路径</button>
        <button class="btn tiny" title="用系统默认程序打开" @click="openFile">打开文件</button>
        <button class="btn tiny" :title="'返回日志（Esc）'" @click="closePane">返回日志</button>
      </template>
    </div>

    <div
      ref="bodyEl"
      class="preview-body"
      :class="{ editing }"
      @mouseup="onPreviewMouseUp"
    >
      <div v-if="loading" class="diff-state">加载中…</div>
      <div v-else-if="error" class="diff-state err">{{ error }}</div>
      <div v-else-if="data.binary" class="diff-state">二进制文件，不支持文本预览（可点右上「打开文件」）</div>
      <div v-else-if="editing" class="edit-wrap">
        <!-- 叠层编辑：下层 pre 放高亮后的 HTML，上层 textarea 透明字只露光标（两份字体/行高/内边距完全一致，滚动同步） -->
        <div class="edit-stage" :class="{ composing }">
          <pre ref="hlEl" class="edit-hl hl-code" aria-hidden="true" v-html="editHtml"></pre>
          <textarea
            ref="editEl"
            v-model="editText"
            class="edit-area"
            spellcheck="false"
            wrap="off"
            aria-label="编辑文件内容"
            @keydown="onEditKeydown"
            @scroll="syncScroll"
            @compositionstart="composing = true"
            @compositionend="composing = false"
          ></textarea>
        </div>
        <div class="edit-foot">
          <span>Ctrl + S 保存 · Esc 取消 · Tab 插 2 空格</span>
          <span class="edit-count">{{ editLines }} 行 · {{ editSize }}</span>
        </div>
      </div>
      <div v-else-if="!lines.length" class="diff-state">空文件</div>
      <div v-else class="diff-lines hl-code">
        <div v-for="(l, i) in lines" :key="i" class="diff-line">
          <span class="diff-no">{{ l.no }}</span>
          <span class="diff-text" v-html="l.html"></span>
        </div>
      </div>
      <div v-if="data.truncated && !editing" class="diff-trunc">文件过大，只显示前 1MB（不支持编辑）</div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import Icon from './Icon.vue';
import { fetchProjectFile, saveProjectFile, showMessage } from './client.js';
import { languageOf, highlightLines, escapeHtml } from './syntax.js';

const props = defineProps({
  projectId: { type: String, required: true },
  relPath: { type: String, required: true },
  projectDir: { type: String, default: '' },
});

const emit = defineEmits(['close']);

const loading = ref(true);
const error = ref('');
const data = ref({});

/* ---------- 编辑（预览 → textarea → 保存写回磁盘） ---------- */
const editing = ref(false);
const editText = ref('');
const baseline = ref('');
const saving = ref(false);
const editEl = ref(null);
const hlEl = ref(null);
/** 输入法组合输入中（这时要让 textarea 自己的文字可见，先藏起高亮底层） */
const composing = ref(false);
/** 原文件的换行符 / BOM：编辑时统一成 \n 无 BOM，保存时按原样还原，避免整文件换行符被改掉 */
const origin = ref({ eol: '\n', bom: false });

const dirty = computed(() => editing.value && editText.value !== baseline.value);
const editLines = computed(() => editText.value.split('\n').length);
const editSize = computed(() => fmtBytes(new TextEncoder().encode(editText.value).length));

/** 编辑态的高亮底层（跟预览用同一套 syntax.js；末尾补 \n 先保证最后一行的行盒存在） */
const editHtml = computed(() => {
  const text = editText.value || '';
  const html = highlightLines(text, languageOf(props.relPath)).join('\n');
  return `${html}\n`;
});

/** 滚动同步：textarea 滚滚 → 底层 pre 跟着滚 */
function syncScroll() {
  const ta = editEl.value;
  const hl = hlEl.value;
  if (!ta || !hl) return;
  hl.scrollTop = ta.scrollTop;
  hl.scrollLeft = ta.scrollLeft;
}

const fullPath = computed(() => {
  const dir = String(props.projectDir || '').replace(/[\\/]+$/, '');
  const rel = String(props.relPath || '').replace(/\//g, '\\');
  return dir ? `${dir}\\${rel}` : rel;
});

function fmtBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '';
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / 1024 / 1024).toFixed(1)} MB`;
}

const sizeText = computed(() => fmtBytes(data.value && data.value.size));

const rawText = computed(() => String((data.value && data.value.text) || '').replace(/\r\n?/g, '\n'));

const lines = computed(() => {
  const raw = rawText.value;
  if (!raw) return [];
  const arr = raw.split('\n');
  if (arr.length && arr[arr.length - 1] === '') arr.pop();
  // 语法着色（按扩展名猜语言；猜不到就只有 HTML 转义）
  const html = highlightLines(raw, languageOf(props.relPath));
  return arr.map((text, i) => ({ no: String(i + 1).padStart(4), text, html: html[i] ?? escapeHtml(text) }));
});

/** 能编辑：已读到文本、不是二进制、没被 1MB 截断 */
const canEdit = computed(
  () => !loading.value && !error.value && !data.value.binary && !data.value.truncated && data.value.text != null
);

/* ---------- 「鼠标在哪就从哪开始编辑」：记下预览里点过的位置、保住滚动位置 ---------- */
const bodyEl = ref(null);
/** 预览里单击过的字符位置 { line, col }（仅单击、非拖选时记录） */
let pendingCaret = null;
/** 进编辑前的预览滚动位置（退出编辑时抖回来） */
let previewScroll = 0;

/** 屏幕坐标 → 预览里的 { line, col }（靠浏览器自带的 hit-test 拿光标点） */
function caretFromPoint(x, y) {
  const doc = document;
  let range = null;
  try {
    if (typeof doc.caretRangeFromPoint === 'function') range = doc.caretRangeFromPoint(x, y);
    else if (typeof doc.caretPositionFromPoint === 'function') {
      const pos = doc.caretPositionFromPoint(x, y);
      if (pos) {
        range = doc.createRange();
        range.setStart(pos.offsetNode, pos.offset);
      }
    }
  } catch {}
  if (!range) return null;
  const startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  const lineEl = startEl && startEl.closest ? startEl.closest('.diff-line') : null;
  const body = bodyEl.value;
  if (!lineEl || !body) return null;
  const lineEls = [...body.querySelectorAll('.diff-line')];
  const line = lineEls.indexOf(lineEl);
  if (line < 0) return null;
  // 行内字符偏移：从 .diff-text（正文，不含行号列）开头到光标点之间的文本长度
  let col = 0;
  try {
    const textEl = lineEl.querySelector('.diff-text') || lineEl;
    const r = doc.createRange();
    r.setStart(textEl, 0);
    r.setEnd(range.startContainer, range.startOffset);
    col = r.toString().length;
  } catch {}
  return { line, col };
}

/** 预览里单击（没拖选文本）→ 记住光标位；拖选/双击选词（为了复制）不干扰 */
function onPreviewMouseUp(ev) {
  if (editing.value || ev.button !== 0) return;
  const sel = window.getSelection ? window.getSelection() : null;
  if (sel && !sel.isCollapsed) return;
  const pos = caretFromPoint(ev.clientX, ev.clientY);
  if (pos) pendingCaret = pos;
}

/** 预览当前视野最上面那一行（没点过预览时，编辑就从这个位置继续） */
function firstVisibleLine() {
  const body = bodyEl.value;
  if (!body) return null;
  const els = [...body.querySelectorAll('.diff-line')];
  if (!els.length) return null;
  const top = body.getBoundingClientRect().top + 2;
  const idx = els.findIndex((el) => el.getBoundingClientRect().bottom > top + 1);
  return idx >= 0 ? idx : null;
}

function lineStartOffsets(text) {
  const arr = text.split('\n');
  const out = [];
  let off = 0;
  for (let i = 0; i < arr.length; i += 1) {
    out.push(off);
    off += arr[i].length + 1;
  }
  return { starts: out, lens: arr.map((s) => s.length) };
}

function enterEdit() {
  if (!canEdit.value) return;
  const raw = String(data.value.text || '');
  const bom = raw.charCodeAt(0) === 0xfeff;
  const body = bom ? raw.slice(1) : raw;
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  origin.value = { eol, bom };
  baseline.value = body.replace(/\r\n?/g, '\n');
  editText.value = baseline.value;
  // 先算好光标位置（预览里点过的位置优先；没点过就取当前视野第一行）
  const { starts, lens } = lineStartOffsets(baseline.value);
  let target = null;
  if (pendingCaret && pendingCaret.line < lens.length) {
    target = { line: pendingCaret.line, col: Math.min(pendingCaret.col, lens[pendingCaret.line]) };
  } else {
    const idx = firstVisibleLine();
    if (idx != null && idx < lens.length) target = { line: idx, col: 0 };
  }
  previewScroll = bodyEl.value ? bodyEl.value.scrollTop : 0;
  editing.value = true;
  composing.value = false;
  nextTick(() => {
    try {
      const el = editEl.value;
      if (!el) return;
      el.focus();
      const lh = parseFloat(window.getComputedStyle(el).lineHeight) || 18.6;
      if (target) {
        const off = starts[target.line] + target.col;
        el.setSelectionRange(off, off);
        // 目标行放到视野靠上位置（少滚几下就能看到上下文）
        el.scrollTop = Math.max(0, target.line * lh - lh * 4);
      } else {
        el.setSelectionRange(0, 0);
        el.scrollTop = 0;
      }
      syncScroll();
    } catch {}
  });
}

/** 退出编辑后把预览滚回原来位置（编辑期间预览 DOM 不在了，scrollTop 会丢） */
function restorePreviewScroll() {
  const top = previewScroll;
  nextTick(() => {
    if (bodyEl.value) bodyEl.value.scrollTop = top;
  });
}

function cancelEdit() {
  if (dirty.value && !window.confirm('放弃未保存的修改？')) return;
  editing.value = false;
  editText.value = '';
  baseline.value = '';
  restorePreviewScroll();
}

async function saveEdit() {
  if (!editing.value || saving.value) return;
  if (!dirty.value) {
    editing.value = false;
    restorePreviewScroll();
    return;
  }
  saving.value = true;
  try {
    const { eol, bom } = origin.value;
    const text = (editText.value || '').replace(/\n/g, eol);
    const content = (bom ? '\ufeff' : '') + text;
    const res = await saveProjectFile({
      id: props.projectId,
      path: props.relPath,
      content,
      baseMtimeMs: data.value.mtimeMs,
    });
    if (!res || res.error) {
      showMessage(res && res.error ? res.error : '保存失败');
      return;
    }
    data.value = { ...data.value, text: content, size: res.size, mtimeMs: res.mtimeMs };
    baseline.value = editText.value;
    editing.value = false;
    restorePreviewScroll();
    showMessage(`已保存：${props.relPath}`);
  } finally {
    saving.value = false;
  }
}

/** Tab 插 2 空格（编辑 JSON 缩进不用手打空格） */
function onEditKeydown(ev) {
  if (ev.key !== 'Tab' || ev.ctrlKey || ev.altKey || ev.metaKey) return;
  ev.preventDefault();
  const el = ev.target;
  const start = typeof el.selectionStart === 'number' ? el.selectionStart : editText.value.length;
  const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : start;
  const v = editText.value;
  editText.value = `${v.slice(0, start)}  ${v.slice(end)}`;
  nextTick(() => {
    try {
      el.selectionStart = el.selectionEnd = start + 2;
      syncScroll();
    } catch {}
  });
}

function copyPath() {
  navigator.clipboard
    ?.writeText(fullPath.value)
    .then(() => showMessage(`已复制：${fullPath.value}`))
    .catch(() => {});
}

function openFile() {
  const api = typeof window !== 'undefined' ? window.workstation : null;
  if (!api || typeof api.openPath !== 'function') return;
  api.openPath(props.relPath, props.projectDir).catch(() => {});
}

function closePane() {
  if (editing.value) {
    if (dirty.value && !window.confirm('放弃未保存的修改？')) return;
    editing.value = false;
  }
  emit('close');
}

function onKey(ev) {
  if (editing.value) {
    if ((ev.ctrlKey || ev.metaKey) && String(ev.key).toLowerCase() === 's') {
      ev.preventDefault();
      saveEdit();
      return;
    }
    if (ev.key === 'Escape') {
      ev.preventDefault();
      cancelEdit();
    }
    return;
  }
  if (ev.key === 'Escape') emit('close');
}

/** 有未保存修改时关窗口/刷新要拦一下 */
function onBeforeUnload(ev) {
  if (!dirty.value) return;
  ev.preventDefault();
  ev.returnValue = '';
}

onMounted(async () => {
  window.addEventListener('keydown', onKey);
  window.addEventListener('beforeunload', onBeforeUnload);
  const res = await fetchProjectFile(props.projectId, props.relPath);
  if (res && res.error) error.value = res.error;
  else data.value = res || {};
  loading.value = false;
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('beforeunload', onBeforeUnload);
});
</script>
