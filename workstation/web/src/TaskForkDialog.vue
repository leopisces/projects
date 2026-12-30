<template>
  <div class="modal-mask" @mousedown.self="$emit('close')">
    <div class="modal">
      <div class="modal-title">继续对话（fork 新会话）</div>
      <div class="fork-note">
        输入一条<strong>新的需求</strong>：会带上原会话的历史记录 fork 一个新会话来做它（新会话的话题 / 卡片正文用这条新需求）；
        原会话保持「已完成」不动。
      </div>
      <div class="fork-note">原需求：</div>
      <div class="fork-old-text">{{ task.text }}</div>
      <label class="field">
        <span>新的需求</span>
        <textarea
          ref="inputEl"
          v-model="text"
          rows="4"
          spellcheck="false"
          placeholder="输入新的需求…（新会话会带着上一轮对话的历史接着做）"
          @keydown.ctrl.enter.prevent="submit"
          @keydown.meta.enter.prevent="submit"
        ></textarea>
      </label>
      <div v-if="error" class="fork-error">{{ error }}</div>
      <div class="modal-actions">
        <button class="btn" @click="$emit('close')">取消</button>
        <button class="btn primary" :disabled="!text.trim() || busy" @click="submit">
          {{ busy ? 'fork 中…' : '开始继续对话' }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { forkTask } from './client.js';

const props = defineProps({ task: { type: Object, required: true } });
const emit = defineEmits(['close']);

const text = ref('');
const error = ref('');
const busy = ref(false);
const inputEl = ref(null);

async function submit() {
  const v = text.value.trim();
  if (!v || busy.value) return;
  busy.value = true;
  error.value = '';
  const r = await forkTask(props.task.id, v);
  busy.value = false;
  if (r && r.ok) {
    emit('close');
    return;
  }
  error.value = (r && r.error) || 'fork 失败，请稍后再试';
}

function onKey(ev) {
  if (ev.key === 'Escape') emit('close');
}

onMounted(async () => {
  window.addEventListener('keydown', onKey);
  await nextTick();
  inputEl.value?.focus();
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
});
</script>
