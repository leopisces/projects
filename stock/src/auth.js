/**
 * 登录状态（单用户为主，账号在服务端 users 表里）：
 *   GET  /api/session → { authed, user }   查当前会话
 *   POST /api/login   → { ok, user } | { ok:false, error }   换 HttpOnly 会话 Cookie（30 天）
 *   POST /api/logout  → 清 Cookie
 * 前端只记「是否已登录 / 用户名 / 是否正在登录 / 错误提示」——Cookie 由服务端下发，JS 拿不到也不存 token。
 */
import { reactive } from 'vue'

export const auth = reactive({
  checked: false, // 有没有问过服务端
  authed: false,
  user: '',
  busy: false,
  error: '',
})

async function readJson(res) {
  try {
    return await res.json()
  } catch {
    return null
  }
}

export async function checkSession() {
  try {
    const res = await fetch('/api/session', { headers: { accept: 'application/json' }, credentials: 'same-origin' })
    const data = await readJson(res)
    auth.authed = !!(data && data.authed)
    auth.user = (data && data.user) || ''
  } catch {
    auth.authed = false
    auth.user = ''
  } finally {
    auth.checked = true
  }
  return auth.authed
}

export async function login(username, password) {
  if (auth.busy) return false
  auth.busy = true
  auth.error = ''
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ username: String(username || '').trim(), password: String(password || '') }),
    })
    const data = await readJson(res)
    if (!res.ok || !data || data.ok === false) {
      auth.error = (data && data.error) || `登录失败（${res.status}）`
      auth.authed = false
      return false
    }
    auth.authed = true
    auth.user = data.user || ''
    auth.error = ''
    return true
  } catch (e) {
    auth.error = '网络错误，登录失败，请稍后再试'
    auth.authed = false
    return false
  } finally {
    auth.busy = false
    auth.checked = true
  }
}

export async function logout() {
  try {
    await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' })
  } catch {
    /* 网络失败也照本地登出 */
  }
  auth.authed = false
  auth.user = ''
  auth.error = ''
}
