<script setup>
/**
 * 登录页（单用户）：用户名 + 密码 → POST /api/login，成功后服务端下发 HttpOnly 会话 Cookie（30 天）。
 * 版式跟全站一套「券商晨报」：纸底 + 白纸面 + 衬线刊名 + 发丝线 + 墨色主按钮。
 */
import { nextTick, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import BrandMark from './BrandMark.vue'
import { auth, login } from '../auth.js'

const username = ref('')
const password = ref('')
const showPass = ref(false)
const userInput = ref(null)
const passInput = ref(null)

onMounted(async () => {
  await nextTick()
  if (userInput.value && !username.value) userInput.value.focus()
})

async function onSubmit() {
  if (auth.busy) return
  auth.error = ''
  if (!username.value.trim()) {
    auth.error = '请填用户名'
    userInput.value?.focus()
    return
  }
  if (!password.value) {
    auth.error = '请填密码'
    passInput.value?.focus()
    return
  }
  const ok = await login(username.value, password.value)
  password.value = ''
  if (!ok) passInput.value?.focus()
}
</script>

<template>
  <div class="login-page">
    <form class="login-sheet" novalidate @submit.prevent="onSubmit">
      <header class="login-head">
        <span class="login-mark" aria-hidden="true"><BrandMark :size="36" /></span>
        <div>
          <h1>工作台</h1>
          <p>研究与复盘工作台</p>
        </div>
      </header>

      <p class="login-lede">这个是私人工具，先登录再看。</p>

      <label class="login-field">
        <span>用户名</span>
        <input
          ref="userInput"
          v-model="username"
          type="text"
          name="username"
          autocomplete="username"
          autocapitalize="off"
          spellcheck="false"
          placeholder="用户名"
          :disabled="auth.busy"
        />
      </label>

      <label class="login-field">
        <span>密码</span>
        <span class="login-pass">
          <input
            ref="passInput"
            v-model="password"
            :type="showPass ? 'text' : 'password'"
            name="password"
            autocomplete="current-password"
            placeholder="密码"
            :disabled="auth.busy"
          />
          <button
            class="login-eye"
            type="button"
            :aria-pressed="showPass"
            :aria-label="showPass ? '隐藏密码' : '显示密码'"
            :title="showPass ? '隐藏密码' : '显示密码'"
            @click="showPass = !showPass"
          >{{ showPass ? '隐藏' : '显示' }}</button>
        </span>
      </label>

      <p class="login-err" role="alert" v-if="auth.error">{{ auth.error }}</p>

      <button class="login-submit" type="submit" :disabled="auth.busy">
        <Icon name="back" :size="15" />
        {{ auth.busy ? '登录中…' : '登录' }}
      </button>

      <p class="login-foot">登录状态保持 30 天 · 账号与口令存在本机 PostgreSQL（users 表）</p>
    </form>
  </div>
</template>
