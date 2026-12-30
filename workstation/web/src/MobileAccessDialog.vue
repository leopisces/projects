<template>
  <div class="modal-mask" @mousedown.self="$emit('close')">
    <div class="modal mobile-dialog" role="dialog" aria-label="手机访问">
      <div class="ma-head">
        <div class="ma-title"><Icon name="phone" :size="15" /><span>手机访问（远程操作 Workstation）</span></div>
        <button type="button" class="icon-btn" title="关闭" @click="$emit('close')"><Icon name="close" :size="12" /></button>
      </div>

      <p class="ma-lead">
        手机 APK 加载的就是电脑上的这套 Workstation 界面：提交需求、看进度、确认验收、看会话终端都能用。
        <b>访问必须先通过授权</b>：手机端只需输入<b>访问密码</b>（自动换取访问令牌）；所有页面 / 接口 / WebSocket 都必须带令牌或密码登录后的 Cookie。
      </p>

      <!-- 开关 + 状态 -->
      <section class="ma-card">
        <div class="ma-row">
          <div class="ma-row-main">
            <div class="ma-label">远程访问服务</div>
            <div class="ma-desc">
              <template v-if="state.remote.enabled">
                已开启{{ state.remote.actualPort ? ` · 监听端口 ${state.remote.actualPort}` : '' }}
                <span v-if="!state.remote.lan" class="ma-chip">仅本机</span>
                <span v-else class="ma-chip">局域网可直连</span>
              </template>
              <template v-else>未开启。开启后本机固定监听 {{ state.remote.port }} 端口（供 frp / 局域网连接）</template>
            </div>
          </div>
          <button
            type="button"
            class="btn"
            :class="{ primary: !state.remote.enabled, danger: state.remote.enabled }"
            :disabled="busy || !state.connected"
            @click="toggleEnabled"
          >
            {{ state.remote.enabled ? '关闭远程访问' : '开启远程访问' }}
          </button>
        </div>
        <div v-if="state.remote.error" class="ma-err"><Icon name="alert" :size="11" />{{ state.remote.error }}</div>
        <div class="ma-row ma-row-sub">
          <div class="ma-row-main">
            <div class="ma-label">监听范围</div>
            <div class="ma-desc">
              {{ state.remote.lan ? '0.0.0.0（同一 Wi-Fi 的手机可直接连）' : '127.0.0.1（只给 frp 等隧道转发，不暴露局域网）' }}
            </div>
          </div>
          <button
            type="button"
            class="btn tiny"
            :disabled="busy || !state.connected"
            :title="state.remote.lan ? '改成只监听 127.0.0.1（走 frp 隧道时更安全）' : '改成监听 0.0.0.0（局域网可直连）'"
            @click="toggleLan"
          >
            {{ state.remote.lan ? '改为仅本机' : '允许局域网' }}
          </button>
        </div>
        <div class="ma-row ma-row-sub">
          <div class="ma-row-main">
            <div class="ma-label">监听端口</div>
            <div class="ma-desc">frpc 的 localPort 填这个端口（默认 7790）</div>
          </div>
          <div class="ma-inline">
            <input v-model="portDraft" class="ma-input short" type="number" min="1024" max="65535" step="1" :disabled="busy" />
            <button type="button" class="btn tiny" :disabled="busy || !state.connected" @click="savePort">保存</button>
          </div>
        </div>
      </section>

      <!-- 访问密码（手机端只需输密码） -->
      <section class="ma-card">
        <div class="ma-card-title"><Icon name="key" :size="12" />访问密码（手机端登录用）</div>
        <div class="ma-row">
          <div class="ma-row-main">
            <div class="ma-desc" style="margin-top: 0">
              {{ state.remote.hasPassword ? '已设置：手机 APK / 浏览器只需输入密码，自动换取访问令牌' : '未设置：只能靠下面的访问令牌 / 配对链接登录' }}
            </div>
          </div>
        </div>
        <div class="ma-inline ma-public-row" style="margin-top: 8px">
          <input
            v-model="passwordDraft"
            class="ma-input"
            type="password"
            placeholder="设置访问密码（至少 4 位）"
            autocomplete="new-password"
            :disabled="busy"
            @keydown.enter.prevent="savePassword"
          />
          <button type="button" class="btn tiny primary" :disabled="busy || !state.connected" @click="savePassword">
            保存密码
          </button>
          <button
            v-if="state.remote.hasPassword"
            type="button"
            class="btn tiny"
            :disabled="busy || !state.connected"
            @click="clearPassword"
          >
            清除
          </button>
        </div>
        <p class="ma-note">
          密码只保存 scrypt 加盐哈希（不落明文）在电脑本地；连续输错 20 次会被限速 1 分钟。
          验证通过后手机自动拿到访问令牌并记住，下次不用再输。
        </p>
      </section>

      <!-- 访问令牌 -->
      <section class="ma-card">
        <div class="ma-card-title"><Icon name="key" :size="12" />访问令牌（备用 / 二维码链接用）</div>
        <div class="ma-token-row">
          <code class="ma-token">{{ state.remote.token || '—' }}</code>
          <button type="button" class="btn tiny" :disabled="!state.remote.token" @click="copy(state.remote.token, '令牌')">
            <Icon name="copy" :size="11" />复制
          </button>
          <button type="button" class="btn tiny danger" :disabled="busy || !state.connected" @click="rotateToken">
            重置令牌
          </button>
        </div>
        <p class="ma-note">
          手机和 frp 是两个不同的密钥：frp 的 <code>auth.token</code> 只管隧道；这里的令牌决定谁能操作 Workstation。
          令牌重启不变；重置后旧手机 / 旧链接立即失效（远程连接会被踢下线）。
        </p>
      </section>

      <!-- 配对链接 / 二维码 -->
      <section class="ma-card">
        <div class="ma-card-title"><Icon name="phone" :size="12" />手机配对（二维码 / 配对链接）</div>
        <div v-if="primaryUrl" class="ma-pair">
          <div v-if="qrSvg" class="ma-qr" title="手机扫码打开（浏览器也能直接用）" v-html="qrSvg"></div>
          <div class="ma-pair-side">
            <div class="ma-url">{{ primaryUrl }}</div>
            <div class="ma-inline">
              <button type="button" class="btn primary tiny" @click="copy(primaryUrl, '配对链接')">
                <Icon name="copy" :size="11" />复制配对链接
              </button>
              <button type="button" class="btn tiny" @click="copy(state.remote.token, '令牌')">复制令牌</button>
            </div>
            <p class="ma-note">
              手机装 <b>WorkstationMobile.apk</b> → 首次打开只需输入<b>访问密码</b>即可（服务器地址默认
              <code>workstation.yaowoo.top</code>，自动换取令牌）；也可以把整条配对链接粘进「高级设置」的服务器地址框，
              或用手机相机扫码直接在浏览器里打开（PWA）。
            </p>
          </div>
        </div>
        <p v-else class="ma-empty">
          还没有可用的配对地址：开启远程访问后会生成局域网地址；外网使用请在下面填写公网地址（如 frp 的
          <code>https://workstation.yaowoo.top</code>）。
        </p>
        <div v-if="state.remote.lanUrls.length" class="ma-lan-list">
          <div v-for="l in state.remote.lanUrls" :key="l.url" class="ma-lan-row">
            <span class="ma-lan-kind">{{ l.kind === 'tailscale' ? 'Tailscale' : '局域网' }}</span>
            <code class="ma-url">{{ l.url }}</code>
            <button type="button" class="btn tiny" @click="copy(l.url, '局域网地址')"><Icon name="copy" :size="11" />复制</button>
          </div>
        </div>
      </section>

      <!-- 公网访问（frp） -->
      <section class="ma-card">
        <div class="ma-card-title"><Icon name="external" :size="12" />公网地址（frp / 隧道）</div>
        <div class="ma-inline ma-public-row">
          <input
            v-model="publicDraft"
            class="ma-input"
            type="text"
            placeholder="https://workstation.yaowoo.top"
            spellcheck="false"
            :disabled="busy"
          />
          <button type="button" class="btn tiny primary" :disabled="busy || !state.connected" @click="savePublic">
            保存
          </button>
          <button
            v-if="state.remote.publicUrl"
            type="button"
            class="btn tiny"
            :disabled="busy || !state.connected"
            @click="clearPublic"
          >
            清除
          </button>
        </div>
        <p class="ma-note">
          在电脑的 <code>frpc.toml</code> 里加下面这段（你的 frps 子域名是 yaowoo.top，这里子域名 <code>workstation</code> →
          <code>workstation.yaowoo.top</code>），保存后 <code>frpc.exe reload -c frpc.toml</code>；
          再把公网地址填到上面（建议 HTTPS，填 <code>https://…</code>）。若只走 frp 不连局域网，可点上面「改为仅本机」。
        </p>
        <pre class="ma-snippet">{{ snippet }}</pre>
        <div class="ma-inline">
          <button type="button" class="btn tiny" @click="copy(snippet, 'frpc 配置')"><Icon name="copy" :size="11" />复制配置</button>
          <span v-if="state.remote.localBase" class="ma-note-inline">本机服务：{{ state.remote.localBase }}</span>
        </div>
      </section>

      <div class="ma-foot">
        <span class="ma-foot-tip">建议公网使用 HTTPS；令牌在 HTTP 下是明文传输</span>
        <button type="button" class="btn" @click="$emit('close')">关闭</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import qrcode from 'qrcode-generator';
import { state, updateRemote, remotePrimaryUrl, showMessage } from './client.js';
import { frpcSnippet } from './remote-access.js';

const emit = defineEmits(['close']);

const busy = ref(false);
const portDraft = ref(String(state.remote.port));
const publicDraft = ref(state.remote.publicUrl || '');
const passwordDraft = ref('');

watch(
  () => state.remote.port,
  (p) => {
    if (Number(portDraft.value) !== Number(p)) portDraft.value = String(p);
  }
);
watch(
  () => state.remote.publicUrl,
  (u) => {
    if ((publicDraft.value || '') !== (u || '')) publicDraft.value = u || '';
  }
);

const primaryUrl = computed(() => remotePrimaryUrl());
const snippet = computed(() =>
  frpcSnippet({ port: state.remote.actualPort || state.remote.port, subdomain: 'workstation' })
);

const qrSvg = computed(() => {
  const url = primaryUrl.value;
  if (!url) return '';
  try {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    return qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
  } catch {
    return '';
  }
});

async function apply(patch, okMsg) {
  if (busy.value) return null;
  busy.value = true;
  try {
    const res = await updateRemote(patch);
    if (!res) return null;
    if (res.ok === false && res.error) {
      showMessage(res.error);
    } else if (res.remote && res.remote.error) {
      showMessage(res.remote.error);
    } else if (okMsg) {
      showMessage(okMsg);
    }
    return res;
  } finally {
    busy.value = false;
  }
}

function toggleEnabled() {
  apply({ enabled: !state.remote.enabled }, state.remote.enabled ? '已关闭远程访问' : '已开启远程访问');
}

function toggleLan() {
  apply({ lan: !state.remote.lan }, state.remote.lan ? '已改为仅本机监听（供 frp 转发）' : '已允许局域网直连');
}

function savePort() {
  const n = Math.floor(Number(portDraft.value));
  if (!Number.isFinite(n) || n < 1024 || n > 65535) {
    portDraft.value = String(state.remote.port);
    showMessage('端口需为 1024~65535 的整数');
    return;
  }
  apply({ port: n }, `监听端口已设为 ${n}`);
}

function savePassword() {
  const pwd = String(passwordDraft.value || '');
  if (pwd.length < 4) {
    showMessage('访问密码至少 4 位');
    return;
  }
  apply({ password: pwd }, '访问密码已保存（手机端输入密码即可登录）').then((res) => {
    if (res && res.ok !== false) passwordDraft.value = '';
  });
}

function clearPassword() {
  if (!window.confirm('清除访问密码？之后手机端只能用访问令牌 / 配对链接登录。')) return;
  apply({ password: '' }, '已清除访问密码');
}

function savePublic() {
  const v = String(publicDraft.value || '').trim();
  apply({ publicUrl: v }, v ? '公网地址已保存' : '已清除公网地址');
}

function clearPublic() {
  publicDraft.value = '';
  apply({ publicUrl: '' }, '已清除公网地址');
}

function rotateToken() {
  if (!window.confirm('重置访问令牌？旧令牌和旧手机连接会立即失效，需要重新配对。')) return;
  apply({ rotateToken: true }, '已重置访问令牌');
}

async function copy(text, label = '内容') {
  const value = String(text || '');
  if (!value) return;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(value);
      showMessage(`已复制${label}`);
      return;
    }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showMessage(`已复制${label}`);
  } catch {
    showMessage('复制失败，请手动选择文本复制');
  }
}

function onKey(ev) {
  if (ev.key === 'Escape') {
    ev.preventDefault();
    emit('close');
  }
}

onMounted(() => {
  document.addEventListener('keydown', onKey);
});
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey);
});
</script>
