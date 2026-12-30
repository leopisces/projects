/**
 * 手机访问 / 远程访问的纯函数（配对地址、frpc 配置片段、状态文案），
 * 与 server/remote-access.js 的口径保持一致，方便单测。
 */

export const DEFAULT_REMOTE_PORT = 7790;

export function stripTrailingSlash(url) {
  return String(url ?? '').trim().replace(/\/+$/, '');
}

/** 配对地址：base 去掉尾部斜杠后拼 /?token=...（token 做 URL 编码） */
export function buildPairUrl(base, token) {
  const b = stripTrailingSlash(base);
  const t = String(token ?? '').trim();
  if (!b || !t) return '';
  return `${b}/?token=${encodeURIComponent(t)}`;
}

/**
 * frpc 配置片段（用户已有 frps：serverAddr 8.216.52.134，subDomainHost = yaowoo.top）：
 * 子域名 workstation → workstation.yaowoo.top，转发到本机 127.0.0.1:<port>。
 * port 用远程访问实际监听端口（frpc 只连本机回环）。
 */
export function frpcSnippet({ port = DEFAULT_REMOTE_PORT, subdomain = 'workstation' } = {}) {
  const p = Number.isFinite(Number(port)) && Number(port) > 0 ? Number(port) : DEFAULT_REMOTE_PORT;
  const sub = String(subdomain || 'workstation').trim() || 'workstation';
  return `[[proxies]]
name = "workstation-mobile"
type = "http"
localIP = "127.0.0.1"
localPort = ${p}
subdomain = "${sub}"`;
}

/** 侧栏底部 / 弹窗里的状态短文案 */
export function remoteStatusSummary(remote) {
  const r = remote && typeof remote === 'object' ? remote : null;
  if (!r || !r.enabled) return '手机访问未开启';
  if (r.error) return '手机访问异常';
  if (r.actualPort) return `手机访问已开启 · :${r.actualPort}`;
  return '手机访问开启中…';
}

/** 把服务端下发的 remote 状态归一化成前端稳定结构（缺字段 / 脏数据兜底） */
export function normalizeRemoteState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  const lanUrls = Array.isArray(src.lanUrls)
    ? src.lanUrls
        .filter((x) => x && typeof x.url === 'string' && x.url)
        .map((x) => ({
          host: String(x.host || ''),
          iface: String(x.iface || ''),
          kind: String(x.kind || 'lan'),
          url: x.url,
        }))
    : [];
  return {
    enabled: src.enabled === true,
    lan: src.lan !== false,
    port: num(src.port, DEFAULT_REMOTE_PORT),
    actualPort: Number.isFinite(Number(src.actualPort)) && Number(src.actualPort) > 0 ? Number(src.actualPort) : null,
    token: typeof src.token === 'string' ? src.token : '',
    hasPassword: src.hasPassword === true,
    publicUrl: typeof src.publicUrl === 'string' ? src.publicUrl : '',
    publicPairUrl: typeof src.publicPairUrl === 'string' ? src.publicPairUrl : '',
    localBase: typeof src.localBase === 'string' ? src.localBase : '',
    lanUrls,
    primaryUrl: typeof src.primaryUrl === 'string' ? src.primaryUrl : '',
    error: typeof src.error === 'string' ? src.error : '',
  };
}
