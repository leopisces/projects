/* 赚点钱 · 买卖点提醒（手机端 UI）
   数据来自 /api/alerts（原生壳通过 AndroidBridge.refresh() 同步取；浏览器预览走 window.__MOBILE_PREVIEW__ mock）
   提醒写成能照着做的一句话：买/卖方向 · 多少股 · 大概多少钱 · 止损 · 目标 · 最多亏多少 · 依据 */
(function () {
  'use strict'

  var $ = function (id) { return document.getElementById(id) }
  var bridge = window.AndroidBridge || null

  // ---------- 状态 ----------
  var cfg = { serverUrl: 'http://stock.yaowoo.top', intervalSec: 60, watching: false, versionName: '', canNotify: true }
  var lastData = null
  var loading = false
  var timer = null

  // ---------- 工具 ----------
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    })
  }
  function n2(v) { var x = Number(v); return isFinite(x) ? x.toFixed(2) : '—' }
  function n3(v) { var x = Number(v); return isFinite(x) ? String(Math.round(x * 1000) / 1000) : '—' }
  function clockOf(ms) {
    var d = new Date(ms)
    var p = function (n) { return (n < 10 ? '0' : '') + n }
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
  }
  function hhmm(ms) {
    var d = new Date(ms)
    var p = function (n) { return (n < 10 ? '0' : '') + n }
    return p(d.getHours()) + ':' + p(d.getMinutes())
  }
  function money(v) {
    var x = Number(v)
    if (!isFinite(x)) return '—'
    if (Math.abs(x) >= 10000) return (Math.round(x / 100) / 100).toFixed(2) + ' 万'
    return x % 1 === 0 ? String(x) : (Math.round(x * 100) / 100).toFixed(2)
  }
  function yuan(v) {
    var x = Number(v)
    if (!isFinite(x)) return '—'
    return Math.abs(x) >= 10000 ? '约 ' + (Math.round(x / 100) / 100).toFixed(2) + ' 万元' : '约 ' + (Math.round(x * 100) / 100).toFixed(2) + ' 元'
  }
  function loadScript(src) {
    return new Promise(function (resolve) {
      var el = document.createElement('script')
      el.src = src
      el.onload = function () { resolve(true) }
      el.onerror = function () { resolve(false) }
      document.head.appendChild(el)
    })
  }

  // ---------- 桥接（原生 / 预览） ----------
  function callBridge(name, args) {
    if (!bridge || typeof bridge[name] !== 'function') return null
    try { return bridge[name].apply(bridge, args || []) } catch (e) { return JSON.stringify({ ok: false, error: String(e && e.message || e) }) }
  }
  function parseMaybe(res) {
    if (res == null) return null
    if (typeof res === 'object') return res
    try { return JSON.parse(String(res)) } catch (e) { return null }
  }

  function getConfig() {
    var r = parseMaybe(callBridge('getConfig'))
    if (r && typeof r === 'object') {
      cfg.serverUrl = r.serverUrl || cfg.serverUrl
      cfg.intervalSec = Number(r.intervalSec) || 60
      cfg.watching = !!r.watching
      cfg.versionName = r.versionName || ''
      if (r.canNotify === false) cfg.canNotify = false
    }
    return cfg
  }

  function fetchAlerts() {
    if (bridge) {
      var r = parseMaybe(callBridge('refresh'))
      if (!r) return { ok: false, error: '原生桥没有返回数据' }
      if (r.ok === false) return { ok: false, error: r.error || '获取失败' }
      if (r.data && typeof r.data === 'object') return r.data
      return r
    }
    // 浏览器预览：外部注入的 mock（没有就报错，让错误态也能预览）
    if (window.__MOBILE_PREVIEW__) return window.__MOBILE_PREVIEW__
    return { ok: false, error: '预览模式：没有注入模拟数据（window.__MOBILE_PREVIEW__）' }
  }

  // ---------- 渲染 ----------
  function setState(on, text) {
    var chip = $('stateChip')
    chip.classList.toggle('on', !!on)
    $('stateText').textContent = text || (on ? '盯盘中' : '已停止')
    chip.setAttribute('aria-pressed', on ? 'true' : 'false')
  }

  function renderTape(d) {
    var tape = $('tape')
    if (!d) { tape.hidden = true; return }
    var bits = []
    if (d.session) bits.push((d.canOrder ? '' : '休市 · ') + d.session)
    if (Number(d.capital) > 0) bits.push('本金 ' + money(d.capital) + ' 元')
    if (Array.isArray(d.holdings)) bits.push('持仓 ' + d.holdings.length + ' 只')
    if (!bits.length) { tape.hidden = true; return }
    tape.innerHTML = esc(bits.join(' · '))
    tape.hidden = false
  }

  /** 价位标尺（签名细节）：止损 / 现价 / 目标 1 / 目标 2 画在同一根轴上，买入区用浅蓝带标出来 */
  function ladderSvg(item) {
    var W = 330, pad = 12
    var now = Number(item.price)
    var stop = Number(item.stopLoss) || 0
    var t1 = Array.isArray(item.targets) && Number(item.targets[0]) > 0 ? Number(item.targets[0]) : Number(item.target1) || 0
    var t2 = Array.isArray(item.targets) && Number(item.targets[1]) > 0 ? Number(item.targets[1]) : 0
    var zone = Array.isArray(item.buyZone) && item.buyZone.length === 2 ? item.buyZone.map(Number) : null
    var pts = [now]
    if (stop > 0) pts.push(stop)
    if (t1 > 0) pts.push(t1)
    if (t2 > 0) pts.push(t2)
    if (zone) pts = pts.concat(zone)
    var lo = Math.min.apply(null, pts)
    var hi = Math.max.apply(null, pts)
    if (!(hi > lo)) { hi = lo * 1.02; lo = lo * 0.98 }
    var span = hi - lo
    lo -= span * 0.04
    hi += span * 0.04
    var x = function (v) { return pad + ((v - lo) / (hi - lo)) * (W - pad * 2) }
    var axisY = 26
    var out = []
    out.push('<svg class="ladder" viewBox="0 0 ' + W + ' 38" width="100%" height="38" role="img" aria-label="价位标尺：止损 ' + n2(stop || now) + '，现价 ' + n2(now) + '，目标 ' + n2(t1 || now) + '">')
    out.push('<line class="axis" x1="' + pad + '" y1="' + axisY + '" x2="' + (W - pad) + '" y2="' + axisY + '"/>')
    if (zone) {
      var zx1 = x(Math.min(zone[0], zone[1]))
      var zx2 = x(Math.max(zone[0], zone[1]))
      out.push('<rect class="band" x="' + zx1.toFixed(1) + '" y="' + (axisY - 3) + '" width="' + Math.max(2, zx2 - zx1).toFixed(1) + '" height="6" rx="3"/>')
    }
    if (stop > 0) {
      var sx = x(stop)
      out.push('<line class="tick stop" x1="' + sx.toFixed(1) + '" y1="' + (axisY - 5) + '" x2="' + sx.toFixed(1) + '" y2="' + (axisY + 5) + '"/>')
    }
    if (t1 > 0) {
      var x1 = x(t1)
      out.push('<line class="tick target" x1="' + x1.toFixed(1) + '" y1="' + (axisY - 5) + '" x2="' + x1.toFixed(1) + '" y2="' + (axisY + 5) + '"/>')
    }
    if (t2 > 0) {
      var x2 = x(t2)
      out.push('<line class="tick target" x1="' + x2.toFixed(1) + '" y1="' + (axisY - 5) + '" x2="' + x2.toFixed(1) + '" y2="' + (axisY + 5) + '"/>')
    }
    var nx = x(now)
    out.push('<path class="now-tri" d="M' + nx.toFixed(1) + ' 14 L' + (nx - 4.5).toFixed(1) + ' 23 L' + (nx + 4.5).toFixed(1) + ' 23 Z"/>')
    out.push('<text class="now-label" x="' + Math.max(16, Math.min(W - 16, nx)).toFixed(1) + '" y="10" text-anchor="middle">' + n2(now) + '</text>')
    out.push('</svg>')
    return out.join('')
  }

  function fact(k, v, cls) {
    return '<div class="fact' + (cls ? ' ' + cls : '') + '"><span class="k">' + esc(k) + '</span><span class="v num">' + esc(v) + '</span></div>'
  }

  /** 动作行里的金额：>= 1 万写成「约 x.xx 万元」，读起来不费劲 */
  function actionText(item) {
    if (item.type === 'buy') return '买入 ' + item.qty + ' 股（' + yuan(item.estCost != null ? item.estCost : item.amount) + '）'
    var all = item.all ? '清仓' : '卖出'
    return all + ' ' + item.shares + ' 股（' + yuan(item.proceeds != null ? item.proceeds : Number(item.price) * Number(item.shares)) + '）'
  }

  function cardHtml(item, i) {
    var isBuy = item.type === 'buy'
    var tagCls = isBuy ? 'buy' : (item.kind === 'sell-stop' ? 'sell' : 'sell')
    var tagText = isBuy ? '买入' : (item.kind === 'sell-stop' ? '止损' : item.kind === 'sell-target1' ? '减半止盈' : '清仓')
    var chg = Number(item.changePct)
    var chgHtml = (item.changePct !== null && item.changePct !== undefined && isFinite(chg))
      ? '<span class="chg num ' + (chg > 0 ? 'up' : chg < 0 ? 'down' : 'flat') + '">' + (chg > 0 ? '+' : '') + chg.toFixed(2) + '%</span>'
      : ''
    var pnlCls = item.pnl != null && Number(item.pnl) < 0 ? 'down' : item.pnl != null && Number(item.pnl) > 0 ? 'up' : 'risk'
    var facts
    if (isBuy) {
      facts = fact('止损', item.stopLoss ? n2(item.stopLoss) : '—', 'stop') +
        fact('目标 1', n2(item.target1), 'target') +
        fact('目标 2', item.targets && item.targets[1] ? n2(item.targets[1]) : '—', 'target') +
        fact('最多亏', item.riskAmount != null ? money(item.riskAmount) + ' 元' : '—', 'risk')
    } else {
      facts = fact('成本', item.avgCost ? n3(item.avgCost) : '—') +
        fact('止损', item.stopLoss ? n2(item.stopLoss) : '—', 'stop') +
        fact('目标 1', item.targets && item.targets[0] ? n2(item.targets[0]) : '—', 'target') +
        fact('预计盈亏', item.pnl != null ? (item.pnl >= 0 ? '+' : '') + money(item.pnl) + ' 元' : '—', pnlCls)
    }
    var basis = isBuy ? (item.stanceLabel + (item.score ? ' · 评分 ' + n2(item.score) : '')) : (item.shares ? item.shares + ' 股' : '')
    return [
      '<article class="card" tabindex="0" style="animation-delay:' + (i * 45) + 'ms" aria-label="' + esc(item.title) + '">',
      '  <div class="card-head">',
      '    <span class="tag ' + tagCls + '">' + esc(tagText) + '</span>',
      '    <span class="name">' + esc(item.name || item.code || item.symbol) + '</span>',
      '    <span class="code num">' + esc(item.code || '') + '</span>',
      '    <span class="spacer"></span>',
      '  </div>',
      '  <div class="quote"><span class="price num">' + n2(item.price) + '</span>' + chgHtml + '</div>',
      '  <p class="action">' + esc(actionText(item)) + '</p>',
      ladderSvg(item),
      '  <div class="facts">' + facts + '</div>',
      '  <div class="card-foot"><span class="why">' + esc(item.why || basis) + '</span><span class="at num">' + hhmm(item.at || Date.now()) + '</span></div>',
      '</article>',
    ].join('\n')
  }

  function show(id, on) { $(id).hidden = !on }

  function render() {
    var stack = $('stack')
    if (loading && !lastData) {
      stack.innerHTML = ''
      show('loading', true); show('empty', false); show('error', false)
      return
    }
    show('loading', false)
    if (!lastData) { stack.innerHTML = ''; return }
    if (lastData.ok === false) {
      stack.innerHTML = ''
      show('empty', false); show('error', true)
      $('errorText').textContent = '连不上服务器：' + (lastData.error || '网络错误') + '（检查服务器地址 / 手机与电脑在同一网络或在公网可达）'
      $('count').textContent = '—'
      return
    }
    var items = Array.isArray(lastData.items) ? lastData.items : []
    $('count').textContent = items.length + ' 条'
    if (!items.length) {
      stack.innerHTML = ''
      show('error', false); show('empty', true)
      $('empty').innerHTML = '<span class="lead">现在没有到点的买卖点</span>' +
        '价格进了买入区、站上突破触发价，或者持仓跌到止损、涨到目标位，这里就会出现一条能照着做的指引，手机也会弹通知。' +
        '<p class="hint">盘中每 ' + cfg.intervalSec + ' 秒查一次；休市时用收盘价，开盘后接着盯。</p>'
    } else {
      show('error', false); show('empty', false)
      stack.innerHTML = items.map(cardHtml).join('\n')
    }
    var stamp = []
    if (lastData.at) stamp.push('刷新 ' + clockOf(lastData.at))
    if (lastData.priceRefreshed) stamp.push('现价已用实时行情刷新')
    else if (lastData.stale) stamp.push('快照较旧')
    if (cfg.versionName) stamp.push('v' + cfg.versionName)
    $('stamp').textContent = stamp.join(' · ')
    renderTape(lastData)
  }

  function reload() {
    if (loading) return
    loading = true
    if (!lastData) render()
    try {
      var d = fetchAlerts()
      lastData = d || { ok: false, error: '没有返回数据' }
    } catch (e) {
      lastData = { ok: false, error: String(e && e.message || e) }
    }
    loading = false
    render()
  }

  // ---------- 交互 ----------
  function syncSettingsUi() {
    $('serverUrl').value = cfg.serverUrl
    $('intervalSec').value = cfg.intervalSec
    setState(cfg.watching, cfg.watching ? '盯盘中 · ' + cfg.intervalSec + 's' : '已停止')
    var perm = $('permHint')
    if (!cfg.canNotify) {
      perm.hidden = false
      perm.className = 'hint warn'
      perm.textContent = '通知权限没开：到系统设置 → 应用 → 赚点钱 → 通知 里允许，不然到点也收不到提醒。'
    } else {
      perm.hidden = true
    }
  }

  $('stateChip').addEventListener('click', function () {
    var want = !cfg.watching
    var r = parseMaybe(callBridge(want ? 'startWatch' : 'stopWatch'))
    cfg.watching = r && typeof r.watching === 'boolean' ? r.watching : want
    if (bridge && !cfg.watching && want) {
      cfg.canNotify = false
    } else if (bridge) {
      getConfig()
    }
    syncSettingsUi()
    if (!bridge) { cfg.watching = want; syncSettingsUi() }
  })

  $('toggleSettings').addEventListener('click', function () {
    var panel = $('settings')
    var open = panel.hidden
    panel.hidden = !open
    this.textContent = open ? '收起' : '展开'
    this.setAttribute('aria-expanded', open ? 'true' : 'false')
  })

  $('saveBtn').addEventListener('click', function () {
    var url = String($('serverUrl').value || '').trim().replace(/\/+$/, '')
    var sec = Math.max(15, Math.min(1800, Math.round(Number($('intervalSec').value) || 60)))
    if (!/^https?:\/\//.test(url)) { alert('服务器地址要以 http:// 或 https:// 开头'); return }
    $('serverUrl').value = url
    $('intervalSec').value = sec
    cfg.serverUrl = url
    cfg.intervalSec = sec
    parseMaybe(callBridge('saveConfig', [url, sec]))
    getConfig()
    syncSettingsUi()
    reload()
  })

  $('testBtn').addEventListener('click', function () {
    var r = parseMaybe(callBridge('testNotify'))
    if (r && r.ok === false) alert('发通知失败：' + (r.error || '可能没给通知权限'))
    else if (!bridge) alert('预览模式：这里在真机上会弹一条测试通知')
  })

  $('retryBtn').addEventListener('click', function () { reload() })

  // 页面可见时每 30 秒刷新一次列表（后台提醒由原生常驻服务负责，不依赖这一页开着）
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') { syncSettingsUi(); reload() }
  })

  // 原生壳回到前台时会调它（WebView 里不一定触发 visibilitychange）
  window.__refresh = function () { getConfig(); syncSettingsUi(); reload() } // 回前台：先重新读一遍配置（盯盘中状态），再刷列表

  // ---------- 启动 ----------
  async function boot() {
    if (!bridge) {
      await loadScript('preview.js')
      // 浏览器预览用：?demo=empty|error|watching|settings 看各种状态（真机（有 bridge）不生效）
      var demo = ''
      try { demo = new URLSearchParams(location.search).get('demo') || '' } catch (e) { demo = '' }
      if (demo === 'empty' && window.__MOBILE_PREVIEW__) window.__MOBILE_PREVIEW__.items = []
      if (demo === 'error') window.__MOBILE_PREVIEW__ = { ok: false, error: '连接超时（10 秒）' }
      if (demo === 'watching') cfg.watching = true
      if (demo === 'settings') { $('settings').hidden = false; $('toggleSettings').textContent = '收起'; $('toggleSettings').setAttribute('aria-expanded', 'true') }
    }
    getConfig()
    syncSettingsUi()
    reload()
    if (timer) clearInterval(timer)
    timer = setInterval(function () {
      if (document.visibilityState === 'visible') reload()
    }, 30000)
  }
  boot()
})()
