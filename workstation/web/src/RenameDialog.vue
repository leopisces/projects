<template>
  <div class="modal-mask" @mousedown.self="$emit('close')">
    <div class="modal small">
      <div class="modal-title">重命名会话</div>
      <label class="field">
        <span>名称</span>
        <input ref="inputEl" v-model="name" maxlength="80" @keyup.enter="submit" />
      </label>
      <div class="modal-actions">
        <button class="btn" @click="$emit('close')">取消</button>
        <button class="btn primary" :disabled="!name.trim()" @click="submit">保存</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { renameSession } from './client.js';

const props = defineProps({ session: { type: Object, required: true } });
const emit = defineEmits(['close']);

const name = ref(props.session.name);
const inputEl = ref(null);

function submit() {
  const v = name.value.trim();
  if (!v) return;
  renameSession(props.session.id, v);
  emit('close');
}

function onKey(ev) {
  if (ev.key === 'Escape') emit('close');
}

onMounted(async () => {
  window.addEventListener('keydown', onKey);
  await nextTick();
  inputEl.value?.select();
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
});
</script>
