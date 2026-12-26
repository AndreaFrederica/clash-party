/* eslint-disable @typescript-eslint/explicit-function-return-type */
const state = {
  csrf: '',
  username: '',
  listeners: [],
  proxies: [],
  status: null,
  tab: 'overview',
  statusTimer: null,
  toastTimer: null
}

const $ = (id) => document.getElementById(id)
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]
  )
const bytes = (value) => {
  const n = Number(value || 0)
  if (!Number.isFinite(n) || n <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1)
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 2)} ${units[i]}`
}
const toast = (message, error = false) => {
  const el = $('toast')
  el.textContent = message
  el.className = `toast${error ? ' error' : ''}`
  el.hidden = false
  clearTimeout(state.toastTimer)
  state.toastTimer = setTimeout(() => (el.hidden = true), 5000)
}

async function api(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase()
  const headers = { ...(options.headers || {}) }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  if (method !== 'GET' && state.csrf) headers['X-CSRF-Token'] = state.csrf
  let response
  try {
    response = await fetch(url, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      credentials: 'same-origin'
    })
  } catch (error) {
    throw new Error(`无法连接控制台：${error.message}`)
  }
  let data = null
  try {
    data = await response.json()
  } catch {
    data = null
  }
  if (response.status === 401 && url !== '/api/login') {
    showLogin()
    throw new Error(data?.error || '未登录或会话已过期')
  }
  if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`)
  return data
}

function showLogin() {
  clearInterval(state.statusTimer)
  state.statusTimer = null
  state.csrf = ''
  $('appView').hidden = true
  $('boot').hidden = true
  $('loginView').hidden = false
  $('loginPass').value = ''
  setTimeout(() => $('loginPass').focus(), 0)
}

function showApp(session) {
  state.csrf = session.csrfToken
  state.username = session.username
  $('boot').hidden = true
  $('loginView').hidden = true
  $('appView').hidden = false
  $('userName').textContent = session.username
  void refreshStatus()
  state.statusTimer = setInterval(() => void refreshStatus(), 3500)
  void refreshProxies()
}

function setTab(name) {
  state.tab = name
  document
    .querySelectorAll('.nav-item')
    .forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === name))
  document
    .querySelectorAll('.tab-panel')
    .forEach((panel) => (panel.hidden = panel.id !== `tab-${name}`))
  if (name === 'listeners') void loadListeners()
  if (name === 'proxies') void refreshProxies()
  if (name === 'connections') void refreshConnections()
}

function renderStatus() {
  const s = state.status || {}
  $('statusDot').className = `dot ${s.running ? 'online' : 'offline'}`
  $('statusText').textContent = s.running ? `Mihomo 运行中 · PID ${s.pid}` : 'Mihomo 未运行'
  $('coreStatus').textContent = s.running ? '运行中' : '未运行'
  $('corePid').textContent = s.running ? `PID ${s.pid}` : s.lastError || '核心不可用'
  $('coreVersion').textContent = s.version || '—'
  $('activeConnections').textContent = String(s.connections || 0)
  $('uploadTotal').textContent = bytes(s.uploadTotal)
  $('downloadTotal').textContent = bytes(s.downloadTotal)
  $('listenerStat').textContent = `${s.listenersEnabled || 0} / ${s.listenersTotal || 0}`
  $('navListenerCount').textContent = String(s.listenersTotal || 0)
  $('statusLogs').textContent = (s.logs || []).join('\n') || '暂无日志'
  $('statusLogs').scrollTop = $('statusLogs').scrollHeight
}

async function refreshStatus() {
  try {
    state.status = await api('/api/status')
    renderStatus()
  } catch (error) {
    if (state.csrf) {
      $('statusDot').className = 'dot offline'
      $('statusText').textContent = error.message
    }
  }
}

function newId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID()
  return `l-${Date.now()}-${Math.random().toString(16).slice(2)}`
}
function randomPassword() {
  const bytes = new Uint8Array(18)
  if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  return Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('')
}

async function refreshProxies() {
  try {
    const data = await api('/api/proxies')
    state.proxies = data.entries || []
    if (state.tab === 'proxies') renderProxies()
    if (state.tab === 'listeners') renderListeners()
  } catch (error) {
    if (state.tab === 'proxies')
      $('proxyList').innerHTML = `<div class="empty">${esc(error.message)}</div>`
  }
}

async function loadListeners() {
  try {
    const data = await api('/api/listeners')
    state.listeners = data.listeners || []
    renderListeners()
    if (!state.proxies.length) void refreshProxies()
  } catch (error) {
    toast(error.message, true)
  }
}

function proxyOptions(current) {
  const groups = state.proxies.filter((p) => p.group)
  const nodes = state.proxies.filter(
    (p) => !p.group && p.name !== 'GLOBAL' && p.name !== 'COMPATIBLE'
  )
  const option = (p) =>
    `<option value="${esc(p.name)}" ${p.name === current ? 'selected' : ''}>${esc(p.name)}${p.group ? ` · ${esc(p.type)}` : ''}${p.alive === false ? ' (离线)' : ''}</option>`
  return `<option value="">— 选择出口目标 —</option><optgroup label="代理组">${groups.map(option).join('')}</optgroup><optgroup label="节点">${nodes.map(option).join('')}</optgroup>${current && !state.proxies.some((p) => p.name === current) ? `<option value="${esc(current)}" selected>${esc(current)}（当前配置中不存在）</option>` : ''}`
}

function listenerUrl(listener, socks = false) {
  const host =
    listener.listen === '0.0.0.0' || listener.listen === '::' ? '127.0.0.1' : listener.listen
  const auth =
    listener.username && listener.password ? `${listener.username}:${listener.password}@` : ''
  return `${socks ? 'socks5h' : 'http'}://${auth}${host}:${listener.port}`
}

function renderListeners() {
  const list = $('listenerList')
  if (!state.listeners.length) {
    list.innerHTML = `<div class="empty">还没有代理入口。点击「新增入口」为 sub2api 创建一个独立出口端口。</div>`
    return
  }
  list.innerHTML = state.listeners
    .map((l, i) => {
      const invalidTarget =
        state.proxies.length > 0 && !state.proxies.some((p) => p.name === l.proxy)
      return `<article class="listener-card ${l.enabled ? '' : 'disabled'}">
        <div class="listener-head">
          <input type="checkbox" data-field="enabled" data-i="${i}" ${l.enabled ? 'checked' : ''} aria-label="启用入口" />
          <span class="pill ${l.enabled ? 'green' : ''}">${l.enabled ? '已启用' : '已停用'}</span>
          <span class="muted mono">#${i + 1}</span><strong>${esc(l.name || '(未命名入口)')}</strong>
          <button class="danger small" data-action="delete" data-i="${i}">删除</button>
        </div>
        <div class="field-grid">
          <label class="field">入口名称<input data-field="name" data-i="${i}" value="${esc(l.name)}" /></label>
          <label class="field">协议<select data-field="type" data-i="${i}">${['mixed', 'http', 'socks'].map((t) => `<option value="${t}" ${l.type === t ? 'selected' : ''}>${t === 'mixed' ? 'Mixed（HTTP+SOCKS）' : t.toUpperCase()}</option>`).join('')}</select></label>
          <label class="field">监听地址<input data-field="listen" data-i="${i}" value="${esc(l.listen)}" /></label>
          <label class="field">端口<input data-field="port" data-i="${i}" type="number" min="1" max="65535" value="${esc(l.port)}" /></label>
        </div>
        <label class="field">出口目标（标准代理组 / 节点）<select data-field="proxy" data-i="${i}" class="${invalidTarget ? 'invalid' : ''}">${proxyOptions(l.proxy)}</select></label>
        <div class="field-grid two">
          <label class="field">用户名（可选）<input data-field="username" data-i="${i}" value="${esc(l.username)}" /></label>
          <label class="field">密码（可选）<input data-field="password" data-i="${i}" value="${esc(l.password)}" /></label>
          <label class="inline"><input type="checkbox" data-field="udp" data-i="${i}" ${l.udp ? 'checked' : ''} ${l.type === 'http' ? 'disabled' : ''} /> 启用 UDP（SOCKS / Mixed）</label>
        </div>
        ${l.enabled && l.proxy ? `<div class="url-box" data-url="${i}"><span class="muted">sub2api 代理 URL：</span>\n${esc(listenerUrl(l))}${l.type !== 'http' ? `\n${esc(listenerUrl(l, true))}` : ''}</div>` : ''}
      </article>`
    })
    .join('')
  list.querySelectorAll('[data-field]').forEach((el) => {
    el.addEventListener('change', () => {
      const i = Number(el.dataset.i)
      const field = el.dataset.field
      let value = el.type === 'checkbox' ? el.checked : el.value
      if (field === 'port') value = Number(value)
      state.listeners[i][field] = value
      if (field === 'type') renderListeners()
      const url = list.querySelector(`[data-url="${i}"]`)
      if (url)
        url.innerHTML = `<span class="muted">sub2api 代理 URL：</span>\n${esc(listenerUrl(state.listeners[i]))}${state.listeners[i].type !== 'http' ? `\n${esc(listenerUrl(state.listeners[i], true))}` : ''}`
      const card = el.closest('.listener-card')
      if (card && field === 'enabled') card.classList.toggle('disabled', !el.checked)
    })
  })
  list.querySelectorAll('[data-action="delete"]').forEach((el) =>
    el.addEventListener('click', () => {
      state.listeners.splice(Number(el.dataset.i), 1)
      renderListeners()
    })
  )
}

$('addListener').addEventListener('click', () => {
  const ports = new Set(state.listeners.map((l) => Number(l.port)))
  let port = 11080
  while (ports.has(port)) port++
  const group = state.proxies.find((p) => p.group && p.name !== 'GLOBAL' && p.name !== 'COMPATIBLE')
  state.listeners.push({
    id: newId(),
    name: `sub2api-${state.listeners.length + 1}`,
    enabled: true,
    type: 'mixed',
    listen: '127.0.0.1',
    port,
    proxy: group?.name || '',
    username: `s2a_${state.listeners.length + 1}`,
    password: randomPassword(),
    udp: true
  })
  renderListeners()
})

$('saveListeners').addEventListener('click', async () => {
  const button = $('saveListeners')
  button.disabled = true
  try {
    const result = await api('/api/listeners', {
      method: 'PUT',
      body: { listeners: state.listeners }
    })
    state.listeners = result.listeners || state.listeners
    renderListeners()
    toast(
      result.warning ? `已保存，但核心重载失败：${result.warning}` : '已保存并应用，Mihomo 已重载',
      Boolean(result.warning)
    )
    await refreshStatus()
    await refreshProxies()
  } catch (error) {
    toast(`保存失败：${error.message}`, true)
  } finally {
    button.disabled = false
  }
})

function renderProxies() {
  const groups = state.proxies.filter(
    (p) => p.group && p.name !== 'GLOBAL' && p.name !== 'COMPATIBLE'
  )
  if (!groups.length) {
    $('proxyList').innerHTML = '<div class="empty">暂无可用代理组</div>'
    return
  }
  $('proxyList').innerHTML = groups
    .map((g) => {
      const members = g.all || []
      return `<details class="group-card" ${g.name === groups[0].name ? 'open' : ''}>
        <summary><strong>${esc(g.name)}</strong><span class="pill">${esc(g.type)}</span><small>当前：${esc(g.now || '—')}</small><span class="muted">${g.alive === false ? '离线' : '在线'}</span></summary>
        <div class="members">${members.map((member) => `<button class="member-btn ${member === g.now ? 'selected' : ''}" data-group="${esc(g.name)}" data-proxy="${esc(member)}" ${g.selectable ? '' : 'disabled'} title="${g.selectable ? '点击切换' : '该组类型不可手动切换'}">${esc(member)}</button>`).join('')}</div>
      </details>`
    })
    .join('')
  $('proxyList')
    .querySelectorAll('.member-btn:not(:disabled)')
    .forEach((btn) =>
      btn.addEventListener('click', async () => {
        btn.disabled = true
        try {
          await api('/api/proxies/select', {
            method: 'POST',
            body: { group: btn.dataset.group, proxy: btn.dataset.proxy }
          })
          toast(`已将 ${btn.dataset.group} 切换到 ${btn.dataset.proxy}`)
          await refreshProxies()
          await refreshStatus()
        } catch (error) {
          toast(error.message, true)
          btn.disabled = false
        }
      })
    )
}

async function refreshConnections() {
  try {
    const data = await api('/api/connections')
    const list = data.connections || []
    if (!list.length) {
      $('connectionList').innerHTML = '<div class="empty">当前没有活动连接</div>'
      return
    }
    $('connectionList').innerHTML = list
      .map((c) => {
        const m = c.metadata || {}
        const host = m.host || m.sniffHost || m.destinationIP || m.remoteDestination || 'unknown'
        const processName = (m.process || m.sourceIP || 'unknown').replace(/\.exe$/i, '')
        return `<article class="connection-card"><div class="conn-title"><strong>${esc(processName)} → ${esc(host)}</strong></div>
          <div class="conn-meta"><span class="pill">${esc(m.type || '')}(${esc(String(m.network || '').toUpperCase())})</span><span class="pill">${esc((c.chains || []).join(' ← '))}</span><span class="pill">↑ ${bytes(c.upload)} ↓ ${bytes(c.download)}</span><span class="pill">${esc(m.sourceIP || '')}:${esc(m.sourcePort || '')}</span></div></article>`
      })
      .join('')
  } catch (error) {
    $('connectionList').innerHTML = `<div class="empty">${esc(error.message)}</div>`
  }
}

$('loginForm').addEventListener('submit', async (event) => {
  event.preventDefault()
  $('loginError').textContent = ''
  const button = event.submitter || $('loginForm').querySelector('button[type="submit"]')
  button.disabled = true
  try {
    const session = await api('/api/login', {
      method: 'POST',
      body: { username: $('loginUser').value, password: $('loginPass').value }
    })
    showApp(session)
  } catch (error) {
    $('loginError').textContent = error.message
  } finally {
    button.disabled = false
  }
})
$('logoutBtn').addEventListener('click', async () => {
  try {
    await api('/api/logout', { method: 'POST' })
  } catch {
    // clearing local UI regardless
  }
  showLogin()
})
document
  .querySelectorAll('.nav-item')
  .forEach((btn) => btn.addEventListener('click', () => setTab(btn.dataset.tab)))
$('refreshOverview').addEventListener('click', () => void refreshStatus())
$('refreshStatusBtn').addEventListener('click', () => void refreshStatus())
$('refreshProxies').addEventListener('click', () => void refreshProxies())
$('refreshConnections').addEventListener('click', () => void refreshConnections())

async function boot() {
  try {
    const session = await api('/api/session')
    showApp(session)
  } catch {
    // api() already switches to login
  }
}
void boot()
