import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const HOST = process.env.PARTY_WEB_HOST || '127.0.0.1'
const PORT = Number(process.env.PARTY_WEB_PORT || 8790)
const DATA_DIR = path.resolve(process.env.PARTY_WEB_DATA || path.join(ROOT, 'data'))
const SOURCE_CONFIG = path.resolve(process.env.MIHOMO_CONFIG || path.join(DATA_DIR, 'config.yaml'))
const MIHOMO_BIN = process.env.MIHOMO_BIN || 'mihomo'
const MIHOMO_HOME = path.resolve(
  process.env.MIHOMO_HOME || process.env.MIHOMO_DIR || path.dirname(SOURCE_CONFIG)
)
const ADMIN_USERNAME = process.env.PARTY_WEB_ADMIN_USERNAME || 'admin'
const INITIAL_PASSWORD = process.env.PARTY_WEB_ADMIN_PASSWORD || ''
const COOKIE_SECURE = process.env.PARTY_WEB_COOKIE_SECURE === '1'
const SESSION_TTL = 12 * 60 * 60 * 1000
const MAX_BODY = 1024 * 1024
const PUBLIC_DIR = path.join(ROOT, 'public')
const LISTENER_TYPES = new Set(['mixed', 'http', 'socks'])
const GROUP_TYPES = new Set(['Selector', 'URLTest', 'Fallback', 'LoadBalance', 'Relay'])

let mihomoChild = null
let controllerPort = 0
const controllerSecret = crypto.randomBytes(24).toString('hex')
let lastError = ''
let mihomoStartedAt = 0
let stopping = false
const logLines = []
const sessions = new Map()
const loginFailures = new Map()

const randomToken = () => crypto.randomBytes(32).toString('base64url')
const safeEqual = (a, b) => {
  const left = Buffer.from(String(a))
  const right = Buffer.from(String(b))
  return left.length === right.length && crypto.timingSafeEqual(left, right)
}

async function ensureDataDir() {
  await fsp.mkdir(DATA_DIR, { recursive: true })
}

const authPath = () => path.join(DATA_DIR, 'web-auth.json')
const statePath = () => path.join(DATA_DIR, 'web-state.json')
const runtimeConfigPath = () => path.join(DATA_DIR, 'runtime.yaml')
const logPath = () => path.join(DATA_DIR, 'mihomo.log')

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex')
}

async function prepareAuth() {
  await ensureDataDir()
  let stored = null
  try {
    stored = JSON.parse(await fsp.readFile(authPath(), 'utf8'))
  } catch {
    stored = null
  }
  const force = process.env.PARTY_WEB_RESET_PASSWORD === '1'
  if (!stored || force) {
    if (!INITIAL_PASSWORD) {
      throw new Error(
        '首次启动必须设置环境变量 PARTY_WEB_ADMIN_PASSWORD。浏览器不能使用默认空密码或固定默认密码。'
      )
    }
    if (INITIAL_PASSWORD.length < 12) {
      throw new Error('PARTY_WEB_ADMIN_PASSWORD 至少需要 12 个字符。')
    }
    const salt = crypto.randomBytes(16).toString('hex')
    stored = {
      username: ADMIN_USERNAME,
      salt,
      hash: hashPassword(INITIAL_PASSWORD, salt)
    }
    await fsp.writeFile(authPath(), `${JSON.stringify(stored)}\n`, { mode: 0o600 })
    log(`已初始化 Web 管理员 ${stored.username}`)
  }
  return stored
}

let authConfig = null

function log(line) {
  const entry = `${new Date().toISOString()} ${line}`
  logLines.push(entry)
  if (logLines.length > 300) logLines.shift()
  console.log(entry)
}

function appendMihomoLog(chunk) {
  for (const line of chunk.toString('utf8').split(/\r?\n/)) {
    if (!line.trim()) continue
    logLines.push(line)
    if (logLines.length > 300) logLines.shift()
  }
  try {
    fs.appendFileSync(logPath(), chunk)
  } catch {
    // diagnostic only
  }
}

async function loadState() {
  try {
    const raw = JSON.parse(await fsp.readFile(statePath(), 'utf8'))
    return {
      listeners: normalizeListeners(Array.isArray(raw.listeners) ? raw.listeners : []),
      controllerPort: Number(raw.controllerPort) || 0
    }
  } catch {
    return null
  }
}

async function saveState(state) {
  await ensureDataDir()
  await fsp.writeFile(statePath(), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
}

function normalizeListeners(list) {
  return list.map((raw, index) => ({
    id: typeof raw?.id === 'string' && raw.id ? raw.id : crypto.randomUUID(),
    name: typeof raw?.name === 'string' ? raw.name.trim() : `sub2api-${index + 1}`,
    enabled: raw?.enabled !== false,
    type: LISTENER_TYPES.has(raw?.type) ? raw.type : 'mixed',
    listen: typeof raw?.listen === 'string' && raw.listen.trim() ? raw.listen.trim() : '127.0.0.1',
    port: Number(raw?.port),
    proxy: typeof raw?.proxy === 'string' ? raw.proxy.trim() : '',
    username: typeof raw?.username === 'string' ? raw.username : '',
    password: typeof raw?.password === 'string' ? raw.password : '',
    udp: raw?.udp !== false
  }))
}

function validateListeners(listeners, source) {
  const names = new Set()
  const ports = new Set()
  const known = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS'])
  for (const item of [...(source.proxies || []), ...(source['proxy-groups'] || [])]) {
    if (typeof item?.name === 'string') known.add(item.name)
  }
  for (const listener of listeners) {
    if (!listener.enabled) continue
    if (!listener.name || !/^[a-zA-Z0-9][a-zA-Z0-9_. -]*$/.test(listener.name)) {
      throw new HttpError(400, `监听器名称无效：${listener.name || '(空)'}`)
    }
    if (names.has(listener.name)) throw new HttpError(400, `监听器名称重复：${listener.name}`)
    names.add(listener.name)
    if (net.isIP(listener.listen) === 0) {
      throw new HttpError(400, `${listener.name}: 监听地址必须是 IPv4 或 IPv6 地址`)
    }
    if (!Number.isInteger(listener.port) || listener.port < 1 || listener.port > 65535) {
      throw new HttpError(400, `${listener.name}: 端口必须在 1–65535 之间`)
    }
    if (ports.has(listener.port)) throw new HttpError(400, `监听端口重复：${listener.port}`)
    ports.add(listener.port)
    if (!known.has(listener.proxy)) {
      throw new HttpError(400, `${listener.name}: 出口目标不存在：${listener.proxy || '(空)'}`)
    }
    if (Boolean(listener.username) !== Boolean(listener.password)) {
      throw new HttpError(400, `${listener.name}: 用户名和密码必须同时填写或同时留空`)
    }
    if (
      !['127.0.0.1', '::1'].includes(listener.listen) &&
      (!listener.username || !listener.password)
    ) {
      throw new HttpError(400, `${listener.name}: 非回环监听地址必须设置独立用户名和密码`)
    }
  }
}

function buildRuntimeObject(source, listeners, secret) {
  const runtime = structuredClone(source)
  runtime['external-controller'] = `127.0.0.1:${controllerPort}`
  runtime.secret = secret
  runtime.listeners = runtime.listeners || []
  const enabled = listeners.filter((listener) => listener.enabled)
  const names = new Set(enabled.map((listener) => listener.name))
  const ports = new Set(enabled.map((listener) => listener.port))
  runtime.listeners = runtime.listeners.filter(
    (item) => !names.has(item?.name) && !ports.has(Number(item?.port))
  )
  for (const listener of enabled) {
    const entry = {
      name: listener.name,
      type: listener.type,
      listen: listener.listen,
      port: listener.port,
      proxy: listener.proxy
    }
    if (listener.type !== 'http') entry.udp = listener.udp
    if (listener.username && listener.password) {
      entry.users = [{ username: listener.username, password: listener.password }]
    }
    runtime.listeners.push(entry)
  }
  return runtime
}

async function readSourceConfig() {
  const text = await fsp.readFile(SOURCE_CONFIG, 'utf8')
  const doc = YAML.parseDocument(text)
  if (doc.errors.length > 0) throw new Error(`Mihomo 配置解析失败: ${doc.errors[0].message}`)
  const value = doc.toJS()
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Mihomo 配置必须是 YAML 对象')
  }
  return value
}

async function allocateControllerPort(preferred) {
  if (preferred) {
    const probe = net.createServer()
    const free = await new Promise((resolve) => {
      probe.once('error', () => resolve(false))
      probe.listen(preferred, '127.0.0.1', () => probe.close(() => resolve(true)))
    })
    if (free) return preferred
  }
  return await new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

async function controller(pathname, options = {}) {
  if (!mihomoChild || mihomoChild.exitCode !== null) {
    throw new HttpError(503, 'Mihomo 核心未运行')
  }
  let response
  try {
    response = await fetch(`http://127.0.0.1:${controllerPort}${pathname}`, {
      method: options.method || 'GET',
      headers: {
        Authorization: `Bearer ${controllerSecret}`,
        ...(options.body ? { 'Content-Type': 'application/json' } : {})
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(4000)
    })
  } catch (error) {
    throw new HttpError(502, `Mihomo 控制器请求失败: ${error.message}`)
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new HttpError(502, `Mihomo 控制器返回 ${response.status}: ${text.slice(0, 300)}`)
  }
  if (response.status === 204) return null
  const text = await response.text()
  try {
    return text ? JSON.parse(text) : null
  } catch {
    return text
  }
}

async function waitForController(timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!mihomoChild || mihomoChild.exitCode !== null) return false
    try {
      const response = await fetch(`http://127.0.0.1:${controllerPort}/version`, {
        headers: { Authorization: `Bearer ${controllerSecret}` },
        signal: AbortSignal.timeout(700)
      })
      if (response.ok) return true
    } catch {
      // still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return false
}

async function stopMihomo() {
  const child = mihomoChild
  mihomoChild = null
  if (!child || child.exitCode !== null) return
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // ignore
      }
      resolve()
    }, 3000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    try {
      child.kill('SIGTERM')
    } catch {
      clearTimeout(timer)
      resolve()
    }
  })
}

async function startMihomo(listeners) {
  const source = await readSourceConfig()
  validateListeners(listeners, source)
  const runtime = buildRuntimeObject(source, listeners, controllerSecret)
  await ensureDataDir()
  await fsp.writeFile(
    runtimeConfigPath(),
    `# Generated by Clash Party Web Console. Source config is never modified.\n${YAML.stringify(runtime)}`,
    { mode: 0o600 }
  )
  try {
    fs.writeFileSync(logPath(), '')
  } catch {
    // ignore
  }
  lastError = ''
  const child = spawn(MIHOMO_BIN, ['-d', MIHOMO_HOME, '-f', runtimeConfigPath()], {
    cwd: MIHOMO_HOME,
    env: { ...process.env },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  mihomoChild = child
  mihomoStartedAt = Date.now()
  child.stdout?.on('data', appendMihomoLog)
  child.stderr?.on('data', appendMihomoLog)
  child.once('error', (error) => {
    lastError = `Mihomo 启动失败: ${error.message}`
    if (mihomoChild === child) mihomoChild = null
    log(lastError)
  })
  child.once('exit', (code, signal) => {
    if (mihomoChild === child) mihomoChild = null
    if (!stopping && code !== 0) {
      lastError = `Mihomo 退出 code=${code} signal=${signal || ''}`
      log(lastError)
    }
  })
  const ready = await waitForController()
  if (!ready) {
    const tail = logLines.slice(-8).join(' | ')
    lastError = `Mihomo 控制器未就绪。${tail}`
    await stopMihomo()
    throw new Error(lastError)
  }
  log(`Mihomo 已启动 pid=${child.pid} controller=127.0.0.1:${controllerPort}`)
  return { pid: child.pid, ready }
}

async function restartMihomo(listeners) {
  const previous = mihomoChild
  stopping = true
  await stopMihomo()
  stopping = false
  try {
    return await startMihomo(listeners)
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error)
    log(lastError)
    if (previous && previous.exitCode === null) {
      // caller may retry
    }
    throw error
  }
}

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function parseCookies(header = '') {
  const out = {}
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index > 0)
      out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim())
  }
  return out
}

function getSession(req) {
  const token = parseCookies(req.headers.cookie).cp_web_session
  if (!token) return null
  const session = sessions.get(token)
  if (!session) return null
  if (session.expires < Date.now()) {
    sessions.delete(token)
    return null
  }
  session.expires = Date.now() + SESSION_TTL
  return session
}

function setCookieHeader(req, token, maxAge) {
  const secure = COOKIE_SECURE || req.headers['x-forwarded-proto'] === 'https'
  return `cp_web_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`
}

function securityHeaders(extra = {}) {
  return {
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    ...extra
  }
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    ...securityHeaders(),
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text)
  })
  res.end(text)
}

async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new HttpError(413, '请求体过大')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not object')
    }
    return parsed
  } catch {
    throw new HttpError(400, 'JSON 请求体格式错误')
  }
}

function checkOrigin(req) {
  const origin = req.headers.origin
  if (!origin) return true
  const forwarded = process.env.PARTY_WEB_TRUST_PROXY === '1'
  const proto = forwarded ? req.headers['x-forwarded-proto'] || 'http' : 'http'
  const host = (forwarded ? req.headers['x-forwarded-host'] : null) || req.headers.host
  return origin === `${proto}://${host}`
}

function requireAuth(req, write = false) {
  const session = getSession(req)
  if (!session) throw new HttpError(401, '未登录或会话已过期')
  if (write) {
    if (!checkOrigin(req)) throw new HttpError(403, 'Origin 校验失败')
    const csrf = req.headers['x-csrf-token']
    if (!csrf || !safeEqual(csrf, session.csrf)) throw new HttpError(403, 'CSRF token 无效')
  }
  return session
}

function clientIp(req) {
  return process.env.PARTY_WEB_TRUST_PROXY === '1'
    ? String(req.headers['x-forwarded-for'] || '')
        .split(',')[0]
        .trim() || req.socket.remoteAddress
    : req.socket.remoteAddress
}

function cleanExpiredSessions() {
  const now = Date.now()
  for (const [token, session] of sessions) if (session.expires < now) sessions.delete(token)
}

async function handleApi(req, res, url) {
  const route = `${req.method} ${url.pathname}`
  if (route === 'GET /api/health') {
    return sendJson(res, 200, { ok: true })
  }
  if (route === 'POST /api/login') {
    if (!checkOrigin(req)) throw new HttpError(403, 'Origin 校验失败')
    const ip = clientIp(req)
    const failures = loginFailures.get(ip)
    if (failures && failures.resetAt > Date.now() && failures.count >= 8) {
      throw new HttpError(429, '登录失败次数过多，请稍后重试')
    }
    const body = await readJson(req)
    const salt = authConfig.salt
    const supplied = hashPassword(String(body.password || ''), salt)
    if (
      String(body.username || '') !== authConfig.username ||
      !safeEqual(supplied, authConfig.hash)
    ) {
      const next =
        failures && failures.resetAt > Date.now()
          ? failures
          : { count: 0, resetAt: Date.now() + 15 * 60 * 1000 }
      next.count++
      loginFailures.set(ip, next)
      await new Promise((resolve) => setTimeout(resolve, 300))
      throw new HttpError(401, '用户名或密码错误')
    }
    loginFailures.delete(ip)
    cleanExpiredSessions()
    const token = randomToken()
    const session = {
      username: authConfig.username,
      csrf: randomToken(),
      expires: Date.now() + SESSION_TTL
    }
    sessions.set(token, session)
    res.setHeader('Set-Cookie', setCookieHeader(req, token, Math.floor(SESSION_TTL / 1000)))
    return sendJson(res, 200, {
      authenticated: true,
      username: session.username,
      csrfToken: session.csrf
    })
  }
  if (route === 'GET /api/session') {
    const session = requireAuth(req)
    return sendJson(res, 200, {
      authenticated: true,
      username: session.username,
      csrfToken: session.csrf
    })
  }
  if (route === 'POST /api/logout') {
    requireAuth(req, true)
    const token = parseCookies(req.headers.cookie).cp_web_session
    if (token) sessions.delete(token)
    res.setHeader('Set-Cookie', setCookieHeader(req, '', 0))
    return sendJson(res, 200, { ok: true })
  }
  if (!url.pathname.startsWith('/api/')) throw new HttpError(404, 'Not found')
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(req.method)
  requireAuth(req, write)
  const state = await getEffectiveState()
  if (route === 'GET /api/listeners') {
    return sendJson(res, 200, { listeners: state.listeners })
  }
  if (route === 'PUT /api/listeners') {
    const body = await readJson(req)
    if (!Array.isArray(body.listeners)) throw new HttpError(400, 'listeners 必须是数组')
    const listeners = normalizeListeners(body.listeners)
    const source = await readSourceConfig()
    validateListeners(listeners, source)
    state.listeners = listeners
    await saveState({ ...state, listeners })
    let warning = ''
    try {
      await restartMihomo(listeners)
    } catch (error) {
      warning = error.message
    }
    return sendJson(res, 200, { listeners, warning })
  }
  if (route === 'GET /api/status') {
    const running = Boolean(mihomoChild && mihomoChild.exitCode === null)
    const result = {
      running,
      pid: running ? mihomoChild.pid : null,
      startedAt: running ? mihomoStartedAt : null,
      lastError,
      listenersEnabled: state.listeners.filter((item) => item.enabled).length,
      listenersTotal: state.listeners.length,
      logs: logLines.slice(-80)
    }
    if (running) {
      try {
        const [version, connections] = await Promise.all([
          controller('/version'),
          controller('/connections')
        ])
        Object.assign(result, {
          version: version?.version || '',
          connections: connections?.connections?.length || 0,
          uploadTotal: connections?.uploadTotal || 0,
          downloadTotal: connections?.downloadTotal || 0
        })
      } catch (error) {
        result.lastError = error.message
      }
    }
    return sendJson(res, 200, result)
  }
  if (route === 'GET /api/proxies') {
    const data = await controller('/proxies')
    const all = data?.proxies || {}
    const entries = Object.entries(all).map(([name, raw]) => ({
      name,
      type: raw?.type || '',
      now: raw?.now || '',
      all: Array.isArray(raw?.all) ? raw.all : undefined,
      alive: raw?.alive !== false,
      group: GROUP_TYPES.has(raw?.type),
      selectable: raw?.type === 'Selector'
    }))
    return sendJson(res, 200, { entries })
  }
  if (route === 'POST /api/proxies/select') {
    const body = await readJson(req)
    const group = String(body.group || '')
    const proxy = String(body.proxy || '')
    if (!group || !proxy) throw new HttpError(400, 'group 和 proxy 必填')
    const data = await controller('/proxies')
    const target = data?.proxies?.[group]
    if (!target || target.type !== 'Selector') throw new HttpError(400, '只能切换 Selector 代理组')
    if (!Array.isArray(target.all) || !target.all.includes(proxy)) {
      throw new HttpError(400, '该节点不在代理组中')
    }
    await controller(`/proxies/${encodeURIComponent(group)}`, {
      method: 'PUT',
      body: { name: proxy }
    })
    return sendJson(res, 200, { ok: true, group, proxy })
  }
  if (route === 'GET /api/connections') {
    const data = await controller('/connections')
    return sendJson(res, 200, data || {})
  }
  throw new HttpError(404, 'API 不存在')
}

async function getEffectiveState() {
  if (stateCache) return stateCache
  const loaded = await loadState()
  controllerPort = loaded?.controllerPort || (await allocateControllerPort())
  stateCache = {
    listeners: loaded?.listeners || [],
    controllerPort
  }
  await saveState(stateCache)
  return stateCache
}

let stateCache = null

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8'
}

async function serveStatic(req, res, pathname) {
  const requested = pathname === '/' ? '/index.html' : pathname
  if (!['/index.html', '/app.js', '/styles.css'].includes(requested)) {
    res.writeHead(404, securityHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }))
    res.end('Not found')
    return
  }
  const file = path.join(PUBLIC_DIR, requested.slice(1))
  const content = await fsp.readFile(file)
  res.writeHead(200, {
    ...securityHeaders(),
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': requested === '/index.html' ? 'no-store' : 'public, max-age=3600'
  })
  res.end(content)
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url)
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      throw new HttpError(405, 'Method not allowed')
    }
    await serveStatic(req, res, url.pathname)
  } catch (error) {
    if (res.headersSent) {
      res.end()
      return
    }
    const status = error instanceof HttpError ? error.status : 500
    const message = error instanceof Error ? error.message : String(error)
    if (status >= 500) log(`HTTP ${status}: ${message}`)
    sendJson(res, status, { error: message })
  }
})

async function main() {
  authConfig = await prepareAuth()
  await getEffectiveState()
  try {
    const source = await readSourceConfig()
    validateListeners(stateCache.listeners, source)
    await startMihomo(stateCache.listeners)
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error)
    log(`Mihomo 初始启动失败（Web 控制台仍可登录）: ${lastError}`)
  }
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(PORT, HOST, resolve)
  })
  log(`Web Console 已监听 http://${HOST}:${PORT}`)
}

async function shutdown() {
  stopping = true
  server.close()
  await stopMihomo()
  process.exit(0)
}

process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : error)
  process.exit(1)
})
